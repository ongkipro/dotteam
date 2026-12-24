import { CLIENT_JOURNEY_REJECTION_REASONS, type ClientDraftDeliverable } from "@dotteam/shared/contracts/client-journey";
import { and, eq, inArray } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import { milestone, mutationReceipt, project } from "../../db/schema";
import { listDeliverableCandidates } from "../client-journey/draft-candidates";
import { saveClientDraft } from "../client-journey/draft-commands";
import { previewClientJourney } from "../client-journey/draft-preview";
import { archiveProject } from "../client-journey/project-archive-commands";
import { publishClientJourney, withdrawClientAsset } from "../client-journey/publication-commands";
import { readClientJourney } from "../client-journey/publication-read";
import { createShareLink } from "../client-journey/share-link-commands";
import { createPeriodKpi } from "../milestones/period-kpi-commands";
import { loadActorScope } from "../permissions/actor-scope";
import { changeProjectLifecycle } from "../projects/project-lifecycle";
import {
  SEED_CLIENT_ARCHIVED_KPI,
  SEED_CLIENT_ARCHIVED_PROJECT,
  SEED_CLIENT_COMPLETION_REASON,
  SEED_CLIENT_FINITE_PLAN,
  SEED_CLIENT_JOURNEY_PLANS,
  SEED_CLIENT_WITHDRAWAL_REASON,
  SEED_FINITE_FIRST_PUBLISH_KEY,
  SEED_FINITE_REVISION_KEY,
  seedClientJourneyKey,
  type SeedClientDraft,
  type SeedClientJourneyPlan,
} from "./seed-client-journey-dataset";
import { seedWibToday } from "./seed-clock";
import { SEED_PROJECTS } from "./seed-dataset";
import { SEED_FILE_EVIDENCE_FILENAME, seedAddDays, type SeedActor } from "./seed-execution-dataset";

// Batch 04 client-journey part of the synthetic seed (TASK-107,
// `dev.seed-client-journey`, FR-06, AC-07, AC-09). Writes
// `SEED_CLIENT_JOURNEY_PLANS` only through the command functions the Worker
// routes call (draft save, preview, publish, deliverable withdrawal, share
// link, archive; lifecycle and period KPI for the archived project), each as
// the leader the plan names over transport `cli`. It never INSERTs or UPDATEs
// a row itself, so the guard decides every write.
//
// Idempotent like the coordination part: a write runs only when that actor
// has no committed receipt for its date-free key (`seed.x.client.…`).
//
// A share URL exists in `shareUrls` only, for links this run created; the
// services store its hash, so no later run can show it again. Never put it in
// an error or a log line.

export interface SeedClientJourneyCreated {
  /** Start, period KPI, completion and archive of the archived project. */
  clientProjectWrites: number;
  clientDraftSaves: number;
  clientPublications: number;
  clientWithdrawals: number;
  shareLinks: number;
}

/** The `/p/<token>` URL of a share link this run created. */
export interface SeedShareUrl {
  project: string;
  path: string;
}

export interface SeedClientJourneyInput {
  /** Server clock (epoch ms) of the run. */
  now: number;
  /** User id of the owner or a persona. */
  userId(actor: SeedActor): string;
  /** Whether the run uploaded the seeded file evidence (it had an R2 bucket). */
  hasFileEvidence: boolean;
}

interface CommandBase {
  actorId: string;
  transport: "cli";
  idempotencyKey: string;
  now: number;
}

const MS_PER_DAY = 86_400_000;

function refused(step: string, outcome: unknown): Error {
  return new Error(`seed: ${step} was refused: ${JSON.stringify(outcome)}`);
}

function projectName(projectKey: string): string {
  const seedProject = [...SEED_PROJECTS, SEED_CLIENT_ARCHIVED_PROJECT].find((candidate) => candidate.key === projectKey);
  if (seedProject === undefined) {
    throw new Error(`seed: unknown project ${projectKey}`);
  }
  return seedProject.name;
}

/**
 * Whether `leaderUserId` already revised the finite project's baseline
 * without its `v1` publication: a state seeded before TASK-107, where `v1`
 * can no longer show 50 %.
 */
export async function isSeededBeforeClientJourney(db: DotteamDb, leaderUserId: string): Promise<boolean> {
  const rows = await db
    .select({ key: mutationReceipt.idempotencyKey })
    .from(mutationReceipt)
    .where(
      and(
        eq(mutationReceipt.actorId, leaderUserId),
        inArray(mutationReceipt.idempotencyKey, [SEED_FINITE_REVISION_KEY, SEED_FINITE_FIRST_PUBLISH_KEY]),
      ),
    );
  const keys = rows.map((row) => row.key);
  return keys.includes(SEED_FINITE_REVISION_KEY) && !keys.includes(SEED_FINITE_FIRST_PUBLISH_KEY);
}

export class SeedClientJourneyRun {
  readonly created: SeedClientJourneyCreated = {
    clientProjectWrites: 0,
    clientDraftSaves: 0,
    clientPublications: 0,
    clientWithdrawals: 0,
    shareLinks: 0,
  };
  readonly shareUrls: SeedShareUrl[] = [];
  private readonly d1: D1Database;
  private readonly db: DotteamDb;
  private readonly input: SeedClientJourneyInput;
  private readonly today: string;

  constructor(d1: D1Database, input: SeedClientJourneyInput) {
    this.d1 = d1;
    this.db = createDb(d1);
    this.input = input;
    this.today = seedWibToday(input.now);
  }

  /** The finite project's `v1`; call it after the first baseline and before its revision. */
  async ensureFiniteFirstVersion(): Promise<void> {
    await this.ensureVersion(SEED_CLIENT_FINITE_PLAN, 0);
  }

  /** Everything else; call it after the execution and coordination seeds. */
  async ensurePlans(): Promise<void> {
    await this.ensureCompletedProject();
    for (const plan of SEED_CLIENT_JOURNEY_PLANS) {
      for (const index of plan.versions.keys()) {
        await this.ensureVersion(plan, index);
      }
      if (plan.unpublishedDraft !== null) {
        await this.ensureDraft(plan, "draft", plan.unpublishedDraft);
      }
      await this.ensureWithdrawal(plan);
      await this.ensureShareLink(plan);
    }
    await this.ensureArchive();
  }

  /** The resource id of `actor`'s committed receipt for `key`, or `null`. */
  private async storedResourceId(actor: SeedActor, key: string): Promise<string | null> {
    const [row] = await this.db
      .select({ resourceId: mutationReceipt.resourceId })
      .from(mutationReceipt)
      .where(and(eq(mutationReceipt.actorId, this.input.userId(actor)), eq(mutationReceipt.idempotencyKey, key)))
      .limit(1);
    return row?.resourceId ?? null;
  }

  private base(actor: SeedActor, idempotencyKey: string, daysAgo = 0): CommandBase {
    return {
      actorId: this.input.userId(actor),
      transport: "cli",
      idempotencyKey,
      now: this.input.now - daysAgo * MS_PER_DAY,
    };
  }

  /** Runs `write` as `actor` under `key` unless that receipt exists, and counts it as `counter`. */
  private async once(
    counter: keyof SeedClientJourneyCreated,
    actor: SeedActor,
    key: string,
    write: (base: CommandBase) => Promise<{ ok: boolean }>,
    daysAgo = 0,
  ): Promise<void> {
    if ((await this.storedResourceId(actor, key)) !== null) {
      return;
    }
    const outcome = await write(this.base(actor, key, daysAgo));
    if (!outcome.ok) {
      throw refused(key, outcome);
    }
    this.created[counter] += 1;
  }

  private async projectRow(projectKey: string): Promise<{ id: string; version: number }> {
    const [row] = await this.db
      .select({ id: project.id, version: project.version })
      .from(project)
      .where(eq(project.name, projectName(projectKey)))
      .limit(1);
    if (!row) {
      throw new Error(`seed: project ${projectKey} is not created`);
    }
    return row;
  }

  private async milestoneRow(projectId: string, name: string): Promise<{ id: string; version: number }> {
    const [row] = await this.db
      .select({ id: milestone.id, version: milestone.version })
      .from(milestone)
      .where(and(eq(milestone.projectId, projectId), eq(milestone.name, name)))
      .limit(1);
    if (!row) {
      throw new Error(`seed: milestone ${name} is not created`);
    }
    return row;
  }

  private async journey(actor: SeedActor, projectId: string) {
    const scope = await loadActorScope(this.db, this.input.userId(actor));
    const journey = scope === null ? null : await readClientJourney(this.d1, scope, projectId, this.input.now);
    if (journey === null) {
      throw new Error(`seed: ${actor} does not see project ${projectId}`);
    }
    return journey;
  }

  /** Takes the archived project from `draft` to `completed` with its period KPI. */
  private async ensureCompletedProject(): Promise<void> {
    const { key: projectKey, owner: leader } = SEED_CLIENT_ARCHIVED_PROJECT;
    const { id: projectId } = await this.projectRow(projectKey);
    const lifecycle = (action: "start" | "complete", extra: { reason?: string; deliverablesAccepted?: true } = {}) =>
      this.once("clientProjectWrites", leader, seedClientJourneyKey(projectKey, action), async (base) =>
        changeProjectLifecycle(this.d1, {
          ...base,
          projectId,
          bodyText: JSON.stringify({ action, expectedVersion: (await this.projectRow(projectKey)).version, ...extra }),
        }),
      );
    await lifecycle("start");
    await this.once("clientProjectWrites", leader, seedClientJourneyKey(projectKey, "kpi"), async (base) => {
      const { periodStartInDays, periodEndInDays, ...kpi } = SEED_CLIENT_ARCHIVED_KPI;
      return createPeriodKpi(this.d1, {
        ...base,
        projectId,
        bodyText: JSON.stringify({
          ...kpi,
          periodStart: seedAddDays(this.today, periodStartInDays),
          periodEnd: seedAddDays(this.today, periodEndInDays),
        }),
      });
    });
    await lifecycle("complete", { reason: SEED_CLIENT_COMPLETION_REASON, deliverablesAccepted: true });
  }

  /** The file the seed attached to the project's task, or `link` where the run could not upload it. */
  private async withdrawnDeliverable(
    projectId: string,
    planned: NonNullable<SeedClientJourneyPlan["withdrawn"]>,
  ): Promise<ClientDraftDeliverable> {
    if (!this.input.hasFileEvidence) {
      return { kind: "link", url: planned.link, title: planned.title };
    }
    const candidates = await listDeliverableCandidates(this.d1, projectId);
    const file = candidates.find((candidate) => candidate.fileName === SEED_FILE_EVIDENCE_FILENAME);
    if (file === undefined) {
      throw new Error("seed: the file evidence for the client deliverable is missing");
    }
    return { kind: "file", fileRevisionId: file.fileRevisionId, title: planned.title, altText: "" };
  }

  /** Saves the whole shared draft at its current version. */
  private async ensureDraft(plan: SeedClientJourneyPlan, action: string, draft: SeedClientDraft): Promise<void> {
    await this.once("clientDraftSaves", plan.leader, seedClientJourneyKey(plan.projectKey, action), async (base) => {
      const { id: projectId } = await this.projectRow(plan.projectKey);
      const milestones = [];
      for (const { name, ...shown } of draft.milestones) {
        milestones.push({ milestoneId: (await this.milestoneRow(projectId, name)).id, ...shown });
      }
      const deliverables: ClientDraftDeliverable[] = draft.links.map((link) => ({ kind: "link", ...link }));
      if (plan.withdrawn !== null) {
        deliverables.push(await this.withdrawnDeliverable(projectId, plan.withdrawn));
      }
      const { nextAction } = draft;
      return saveClientDraft(this.d1, {
        ...base,
        projectId,
        bodyText: JSON.stringify({
          expectedVersion: (await this.journey(plan.leader, projectId)).draftVersion,
          draft: {
            headline: draft.headline,
            objective: draft.objective,
            latestUpdate: { summary: draft.summary, details: draft.details },
            nextAction:
              nextAction.owner === "none"
                ? { owner: "none", text: "", dueDate: null }
                : {
                    owner: nextAction.owner,
                    text: nextAction.text,
                    dueDate: seedAddDays(this.today, nextAction.dueInDays - plan.publishedDaysAgo),
                  },
            contact: { name: "Synthetic Project Desk", channel: "project.desk@example.test" },
            riskNote: draft.riskNote,
            milestones,
            deliverables,
            reportingPeriod: null,
          },
        }),
      });
    });
  }

  /** Saves version `index` of `plan` as the draft, previews it and publishes exactly that preview. */
  private async ensureVersion(plan: SeedClientJourneyPlan, index: number): Promise<void> {
    const version = plan.versions[index];
    if (version === undefined) {
      throw new Error(`seed: ${plan.projectKey} has no client version ${index + 1}`);
    }
    await this.ensureDraft(plan, `draft.v${index + 1}`, version.draft);
    await this.once(
      "clientPublications",
      plan.leader,
      seedClientJourneyKey(plan.projectKey, `publish.v${index + 1}`),
      async (base) => {
        const { id: projectId } = await this.projectRow(plan.projectKey);
        const preview = await previewClientJourney(this.d1, { actorId: base.actorId, projectId, now: base.now });
        if (!preview.ok) {
          return preview;
        }
        return publishClientJourney(this.d1, {
          ...base,
          projectId,
          bodyText: JSON.stringify({
            expectedVersion: preview.draftVersion,
            expectedSourceSignature: preview.sourceSignature,
            ...(version.changeNote === null ? {} : { changeNote: version.changeNote }),
          }),
        });
      },
      plan.publishedDaysAgo,
    );
  }

  private async ensureWithdrawal(plan: SeedClientJourneyPlan): Promise<void> {
    const { withdrawn } = plan;
    if (withdrawn === null) {
      return;
    }
    await this.once("clientWithdrawals", plan.leader, seedClientJourneyKey(plan.projectKey, "withdraw"), async (base) => {
      const { id: projectId } = await this.projectRow(plan.projectKey);
      const journey = await this.journey(plan.leader, projectId);
      const current = journey.history.find((entry) => entry.status === "current");
      const deliverable = current?.deliverables.find((entry) => entry.title === withdrawn.title);
      if (current === undefined || deliverable === undefined) {
        throw new Error(`seed: ${plan.projectKey} has no published ${withdrawn.title}`);
      }
      return withdrawClientAsset(this.d1, {
        ...base,
        projectId,
        publicationId: current.id,
        assetId: deliverable.assetId,
        bodyText: JSON.stringify({ expectedVersion: journey.draftVersion, reason: SEED_CLIENT_WITHDRAWAL_REASON }),
      });
    });
  }

  private async ensureShareLink(plan: SeedClientJourneyPlan): Promise<void> {
    const key = seedClientJourneyKey(plan.projectKey, "link");
    if (plan.linkLabel === null || (await this.storedResourceId(plan.leader, key)) !== null) {
      return;
    }
    const outcome = await createShareLink(this.d1, {
      ...this.base(plan.leader, key),
      projectId: (await this.projectRow(plan.projectKey)).id,
      bodyText: JSON.stringify({ label: plan.linkLabel }),
    });
    if (outcome.ok) {
      this.created.shareLinks += 1;
      this.shareUrls.push({ project: projectName(plan.projectKey), path: outcome.path });
      return;
    }
    // Another run committed this link first: its token is gone, and no second link is made.
    if (
      outcome.code === "TRANSITION_REJECTED" &&
      outcome.reason === CLIENT_JOURNEY_REJECTION_REASONS.shareLinkAlreadyCreated
    ) {
      return;
    }
    throw refused(key, outcome);
  }

  /** Archives the completed project and keeps its one link as `Final Handover` (default expiry). */
  private async ensureArchive(): Promise<void> {
    const { key: projectKey, owner: leader } = SEED_CLIENT_ARCHIVED_PROJECT;
    await this.once("clientProjectWrites", leader, seedClientJourneyKey(projectKey, "archive"), async (base) => {
      const target = await this.projectRow(projectKey);
      const linkId = await this.storedResourceId(leader, seedClientJourneyKey(projectKey, "link"));
      if (linkId === null) {
        throw new Error(`seed: ${projectKey} has no share link to retain`);
      }
      return archiveProject(this.d1, {
        ...base,
        projectId: target.id,
        bodyText: JSON.stringify({ expectedVersion: target.version, finalHandover: { linkId } }),
      });
    });
  }
}
