import { eq, like } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import {
  blocker,
  dailyCheckin,
  mutationReceipt,
  project,
  projectUpdate,
  task,
  taskChecklistItem,
  taskEvidence,
} from "../../db/schema";
import { raiseBlocker, resolveBlocker } from "../blockers/blocker-commands";
import { putTodayCheckin } from "../checkins/checkin-commands";
import { createComment } from "../comments/comment-create";
import type { CommentParent } from "../comments/comment-parent";
import { uploadFileRevision } from "../files/file-upload";
import { createChecklistItem, updateChecklistItem } from "../tasks/task-checklist";
import { assignTask, createTask, updateTask } from "../tasks/task-commands";
import { addTaskEvidence, withdrawTaskEvidence } from "../tasks/task-evidence";
import { transitionTaskCommand } from "../tasks/task-transition";
import { createUpdate, editUpdate, postUpdate } from "../updates/update-commands";
import { seedWibToday } from "./seed-clock";
import { SEED_PROJECTS } from "./seed-dataset";
import {
  SEED_EXECUTION_KEY_PREFIX,
  seedAddDays,
  seedCheckinKey,
  seedTaskCreateKey,
  seedTaskStepKey,
  seedUpdateKey,
  type SeedActor,
  type SeedExecutionPlan,
  type SeedTaskPlan,
  type SeedTaskStep,
  type SeedUpdatePlan,
} from "./seed-execution-dataset";

// Daily-execution part of the synthetic seed (TASK-066, `dev.synthetic-seed`,
// AC-03, AC-04, AC-14). Writes `seedExecutionPlan(today)` only through the
// Batch 02 command functions the Worker routes call (task create, edit,
// assign, transitions, evidence, checklist, blockers, comments, updates and
// the check-in), acting as the persona each step names over transport `cli`.
// It never INSERTs or UPDATEs a domain row itself; the SELECTs below only
// resolve ids and current versions.
//
// Idempotent. Every write carries a deterministic, date-free Idempotency-Key
// (`seed.x.…`). Before a write the seed looks for that key's committed
// receipt for the same actor and, when one exists, reuses its resource id
// and writes nothing; so a second run (also after the 24 h replay window)
// adds no row and an interrupted run resumes. A persona with any check-in
// gets none.
//
// File evidence needs the upload service's streaming R2 write
// (`FixedLengthStream`, `crypto.DigestStream`), which exists only in
// `workerd`. Without a `files` binding (the Node CLI under
// `getPlatformProxy`), `fileEvidence` steps are skipped and the task keeps
// its URL evidence (TASK-066 escalation, Lane 1).

export interface SeedExecutionCreated {
  tasks: number;
  taskWrites: number;
  updateWrites: number;
  comments: number;
  files: number;
  checkins: number;
}

export interface SeedExecutionInput {
  /** Server clock (epoch ms) of the run; decides today's WIB date. */
  now: number;
  /** User id of the owner or a persona. */
  userId(actor: SeedActor): string;
  /** Private R2 bucket for the file evidence upload; omit where the upload cannot stream (Node). */
  files?: R2Bucket;
}

interface StoredReceipt {
  resourceId: string;
  resultJson: string;
}

function refused(step: string, outcome: unknown): Error {
  return new Error(`seed: ${step} was refused: ${JSON.stringify(outcome)}`);
}

/** A minimal valid PDF (the upload service checks the `%PDF-` signature). */
const SEED_PDF_BYTES = new TextEncoder().encode(
  "%PDF-1.7\n% Synthetic seed acceptance notes (example.test)\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n",
);

export class SeedExecutionRun {
  readonly created: SeedExecutionCreated = {
    tasks: 0,
    taskWrites: 0,
    updateWrites: 0,
    comments: 0,
    files: 0,
    checkins: 0,
  };
  private readonly d1: D1Database;
  private readonly db: DotteamDb;
  private readonly input: SeedExecutionInput;
  private readonly today: string;
  private readonly receipts = new Map<string, StoredReceipt>();
  private readonly projectIds = new Map<string, string>();
  private readonly taskIds = new Map<string, string>();

  private constructor(d1: D1Database, input: SeedExecutionInput) {
    this.d1 = d1;
    this.db = createDb(d1);
    this.input = input;
    this.today = seedWibToday(input.now);
  }

  /** Loads the seed's committed receipts and the project ids by name. */
  static async open(d1: D1Database, input: SeedExecutionInput): Promise<SeedExecutionRun> {
    const run = new SeedExecutionRun(d1, input);
    const receipts = await run.db
      .select({
        actorId: mutationReceipt.actorId,
        idempotencyKey: mutationReceipt.idempotencyKey,
        resourceId: mutationReceipt.resourceId,
        resultJson: mutationReceipt.resultJson,
      })
      .from(mutationReceipt)
      .where(like(mutationReceipt.idempotencyKey, `${SEED_EXECUTION_KEY_PREFIX}%`));
    for (const row of receipts) {
      run.receipts.set(receiptKey(row.actorId, row.idempotencyKey), row);
    }
    const projects = await run.db.select({ id: project.id, name: project.name }).from(project);
    const idByName = new Map(projects.map((row) => [row.name, row.id]));
    for (const seedProject of SEED_PROJECTS) {
      const id = idByName.get(seedProject.name);
      if (id !== undefined) {
        run.projectIds.set(seedProject.key, id);
      }
    }
    return run;
  }

  /** The WIB calendar date the plan is built for. */
  get wibToday(): string {
    return this.today;
  }

  /** `true` when `actor` already committed `key` (the step is done). */
  private stored(actor: SeedActor, key: string): StoredReceipt | undefined {
    return this.receipts.get(receiptKey(this.input.userId(actor), key));
  }

  /**
   * Runs `write` as `actor` under `key` unless its receipt exists; returns
   * the written (or stored) resource id.
   */
  private async once(
    actor: SeedActor,
    key: string,
    write: (base: { actorId: string; transport: "cli"; idempotencyKey: string }) => Promise<string>,
  ): Promise<{ id: string; wrote: boolean }> {
    const stored = this.stored(actor, key);
    if (stored !== undefined) {
      return { id: stored.resourceId, wrote: false };
    }
    const actorId = this.input.userId(actor);
    const id = await write({ actorId, transport: "cli", idempotencyKey: key });
    this.receipts.set(receiptKey(actorId, key), { resourceId: id, resultJson: "{}" });
    return { id, wrote: true };
  }

  private projectId(key: string): string {
    const id = this.projectIds.get(key);
    if (id === undefined) {
      throw new Error(`seed: project ${key} is not resolved`);
    }
    return id;
  }

  taskId(key: string): string {
    const id = this.taskIds.get(key);
    if (id === undefined) {
      throw new Error(`seed: task ${key} is not resolved`);
    }
    return id;
  }

  async taskVersion(taskId: string): Promise<number> {
    const [row] = await this.db.select({ version: task.version }).from(task).where(eq(task.id, taskId)).limit(1);
    if (!row) {
      throw new Error(`seed: task ${taskId} disappeared`);
    }
    return row.version;
  }

  async ensureTasks(plans: readonly SeedTaskPlan[]): Promise<void> {
    for (const plan of plans) {
      await this.ensureTask(plan);
    }
  }

  private async ensureTask(plan: SeedTaskPlan): Promise<void> {
    const created = await this.once(plan.creator, seedTaskCreateKey(plan.key), async (base) => {
      const outcome = await createTask(this.d1, {
        ...base,
        projectId: this.projectId(plan.projectKey),
        bodyText: JSON.stringify({
          title: plan.title,
          description: plan.description,
          priority: plan.priority,
          startDate: plan.startDate,
          dueDate: plan.dueDate,
          ...(plan.assignee === null ? {} : { assigneeUserId: this.input.userId(plan.assignee) }),
        }),
      });
      if (!outcome.ok) {
        throw refused(`task ${plan.key} create`, outcome);
      }
      return outcome.task.id;
    });
    this.taskIds.set(plan.key, created.id);
    if (created.wrote) {
      this.created.tasks += 1;
    }
    const refs = new Map<string, string>();
    for (const [index, step] of plan.steps.entries()) {
      const key = seedTaskStepKey(plan.key, index, step.kind);
      const done = await this.ensureTaskStep(plan, created.id, step, key, refs);
      if (done.wrote) {
        this.created.taskWrites += 1;
      }
    }
  }

  private ref(refs: ReadonlyMap<string, string>, plan: SeedTaskPlan, ref: string): string {
    const id = refs.get(ref);
    if (id === undefined) {
      throw new Error(`seed: task ${plan.key} has no ${ref} yet`);
    }
    return id;
  }

  private async ensureTaskStep(
    plan: SeedTaskPlan,
    taskId: string,
    step: SeedTaskStep,
    key: string,
    refs: Map<string, string>,
  ): Promise<{ wrote: boolean }> {
    const now = this.input.now;
    const label = `task ${plan.key} ${step.kind}`;
    switch (step.kind) {
      case "assign":
        return this.once(step.actor, key, async (base) => {
          const outcome = await assignTask(this.d1, {
            ...base,
            taskId,
            bodyText: JSON.stringify({
              assigneeUserId: this.input.userId(step.assignee),
              expectedVersion: await this.taskVersion(taskId),
            }),
          });
          if (!outcome.ok) throw refused(label, outcome);
          return taskId;
        });
      case "setReviewer":
        return this.once(step.actor, key, async (base) => {
          const outcome = await updateTask(this.d1, {
            ...base,
            taskId,
            bodyText: JSON.stringify({
              reviewerUserId: this.input.userId(step.reviewer),
              expectedVersion: await this.taskVersion(taskId),
            }),
          });
          if (!outcome.ok) throw refused(label, outcome);
          return taskId;
        });
      case "transition":
        return this.once(step.actor, key, async (base) => {
          const outcome = await transitionTaskCommand(this.d1, {
            ...base,
            operatorScript: true,
            taskId,
            now,
            bodyText: JSON.stringify({
              to: step.to,
              ...(step.reason === undefined ? {} : { reason: step.reason }),
              expectedVersion: await this.taskVersion(taskId),
            }),
          });
          if (!outcome.ok) throw refused(`${label} to ${step.to}`, outcome);
          return taskId;
        });
      case "urlEvidence": {
        const written = await this.once(step.actor, key, async (base) => {
          const outcome = await addTaskEvidence(this.d1, {
            ...base,
            taskId,
            now,
            bodyText: JSON.stringify({ kind: "external_url", url: step.url, label: step.label }),
          });
          if (!outcome.ok || outcome.itemId === null) throw refused(label, outcome);
          return outcome.itemId;
        });
        refs.set(step.ref, written.id);
        return written;
      }
      case "fileEvidence": {
        const files = this.input.files;
        if (files === undefined) {
          return { wrote: false };
        }
        const revisionId = await this.ensureUpload(step.actor, `${key}.upload`, files, step.filename);
        const written = await this.once(step.actor, key, async (base) => {
          const outcome = await addTaskEvidence(this.d1, {
            ...base,
            taskId,
            now,
            bodyText: JSON.stringify({ kind: "file_revision", fileRevisionId: revisionId, label: step.label }),
          });
          if (!outcome.ok || outcome.itemId === null) throw refused(label, outcome);
          return outcome.itemId;
        });
        refs.set(step.ref, written.id);
        return written;
      }
      case "withdrawEvidence":
        return this.once(step.actor, key, async (base) => {
          const evidenceId = this.ref(refs, plan, step.evidenceRef);
          const [row] = await this.db
            .select({ version: taskEvidence.version })
            .from(taskEvidence)
            .where(eq(taskEvidence.id, evidenceId))
            .limit(1);
          const outcome = await withdrawTaskEvidence(this.d1, {
            ...base,
            taskId,
            evidenceId,
            now,
            bodyText: JSON.stringify({ expectedVersion: row?.version ?? 1 }),
          });
          if (!outcome.ok) throw refused(label, outcome);
          return evidenceId;
        });
      case "checklistItem": {
        const written = await this.once(step.actor, key, async (base) => {
          const outcome = await createChecklistItem(this.d1, {
            ...base,
            taskId,
            now,
            bodyText: JSON.stringify({ label: step.label, required: step.required }),
          });
          if (!outcome.ok || outcome.itemId === null) throw refused(label, outcome);
          return outcome.itemId;
        });
        refs.set(step.ref, written.id);
        return written;
      }
      case "completeChecklistItem":
        return this.once(step.actor, key, async (base) => {
          const itemId = this.ref(refs, plan, step.itemRef);
          const [row] = await this.db
            .select({ version: taskChecklistItem.version })
            .from(taskChecklistItem)
            .where(eq(taskChecklistItem.id, itemId))
            .limit(1);
          const outcome = await updateChecklistItem(this.d1, {
            ...base,
            taskId,
            itemId,
            now,
            bodyText: JSON.stringify({ expectedVersion: row?.version ?? 1, completed: true }),
          });
          if (!outcome.ok) throw refused(label, outcome);
          return itemId;
        });
      case "raiseBlocker": {
        const written = await this.once(step.actor, key, async (base) => {
          const outcome = await raiseBlocker(this.d1, {
            ...base,
            taskId,
            now,
            bodyText: JSON.stringify({
              ownerUserId: this.input.userId(step.owner),
              impact: step.impact,
              nextAction: step.nextAction,
              followUpDate: seedAddDays(this.today, step.followUpInDays),
              required: step.required,
              critical: step.critical,
            }),
          });
          if (!outcome.ok) throw refused(label, outcome);
          return outcome.blocker.id;
        });
        refs.set(step.ref, written.id);
        return written;
      }
      case "resolveBlocker":
        return this.once(step.actor, key, async (base) => {
          const blockerId = this.ref(refs, plan, step.blockerRef);
          const [row] = await this.db
            .select({ version: blocker.version })
            .from(blocker)
            .where(eq(blocker.id, blockerId))
            .limit(1);
          const outcome = await resolveBlocker(this.d1, {
            ...base,
            blockerId,
            now,
            bodyText: JSON.stringify({ expectedVersion: row?.version ?? 1, resolutionReason: step.reason }),
          });
          if (!outcome.ok) throw refused(label, outcome);
          return blockerId;
        });
      case "comment": {
        const written = await this.ensureComment(
          { kind: "task", taskId },
          step.actor,
          key,
          step.body,
          step.mentions,
          step.replyToRef === undefined ? null : this.ref(refs, plan, step.replyToRef),
        );
        refs.set(step.ref, written.id);
        return written;
      }
    }
  }

  private async ensureComment(
    parent: CommentParent,
    actor: SeedActor,
    key: string,
    body: string,
    mentions: readonly SeedActor[],
    replyToCommentId: string | null,
  ): Promise<{ id: string; wrote: boolean }> {
    const written = await this.once(actor, key, async (base) => {
      const outcome = await createComment(this.d1, {
        ...base,
        parent,
        bodyText: JSON.stringify({
          body,
          replyToCommentId,
          mentionUserIds: mentions.map((mention) => this.input.userId(mention)),
        }),
      });
      if (!outcome.ok) throw refused(`comment ${key}`, outcome);
      return outcome.comment.id;
    });
    if (written.wrote) {
      this.created.comments += 1;
    }
    return written;
  }

  /** Uploads the synthetic PDF through the TASK-009 upload service; returns its revision id. */
  private async ensureUpload(actor: SeedActor, key: string, files: R2Bucket, filename: string): Promise<string> {
    const stored = this.stored(actor, key);
    if (stored !== undefined) {
      const result = JSON.parse(stored.resultJson) as { revision?: { id?: unknown } };
      if (typeof result.revision?.id !== "string") {
        throw new Error(`seed: upload receipt ${key} has no revision id`);
      }
      return result.revision.id;
    }
    const outcome = await uploadFileRevision(
      { DB: this.d1, FILES: files },
      {
        userId: this.input.userId(actor),
        transport: "cli",
        idempotencyKey: key,
        filename,
        contentLength: String(SEED_PDF_BYTES.byteLength),
        body: new Blob([SEED_PDF_BYTES]).stream(),
      },
    );
    if (!outcome.ok) {
      throw refused(`upload ${key}`, outcome);
    }
    this.created.files += 1;
    return outcome.revision.id;
  }

  private async updateVersion(updateId: string): Promise<number> {
    const [row] = await this.db
      .select({ version: projectUpdate.version })
      .from(projectUpdate)
      .where(eq(projectUpdate.id, updateId))
      .limit(1);
    if (!row) {
      throw new Error(`seed: update ${updateId} disappeared`);
    }
    return row.version;
  }

  async ensureUpdates(plans: readonly SeedUpdatePlan[]): Promise<void> {
    for (const plan of plans) {
      await this.ensureUpdate(plan);
    }
  }

  private async ensureUpdate(plan: SeedUpdatePlan): Promise<void> {
    const now = this.input.now;
    const steps: { key: string; write: (base: UpdateBase, updateId: string) => Promise<{ ok: boolean }> }[] = [];
    const created = await this.once(plan.author, seedUpdateKey(plan.key, "create"), async (base) => {
      const outcome = await createUpdate(this.d1, {
        ...base,
        projectId: this.projectId(plan.projectKey),
        now,
        bodyText: JSON.stringify({
          periodStart: seedAddDays(this.today, plan.periodStartInDays),
          periodEnd: this.today,
          summary: plan.summary,
          activeWork: plan.activeWork,
          nextSteps: plan.nextSteps,
          completedTaskIds: plan.completedTaskKeys.map((taskKey) => this.taskId(taskKey)),
        }),
      });
      if (!outcome.ok) throw refused(`update ${plan.key} create`, outcome);
      return outcome.update.id;
    });
    if (created.wrote) {
      this.created.updateWrites += 1;
    }
    steps.push({
      key: seedUpdateKey(plan.key, "post"),
      write: async (base, updateId) =>
        postUpdate(this.d1, {
          ...base,
          updateId,
          now,
          bodyText: JSON.stringify({ expectedVersion: await this.updateVersion(updateId) }),
        }),
    });
    if (plan.amendedSummary !== null) {
      const summary = plan.amendedSummary;
      steps.push({
        key: seedUpdateKey(plan.key, "amend"),
        write: async (base, updateId) =>
          editUpdate(this.d1, {
            ...base,
            updateId,
            now,
            bodyText: JSON.stringify({ expectedVersion: await this.updateVersion(updateId), summary }),
          }),
      });
    }
    for (const step of steps) {
      const written = await this.once(plan.author, step.key, async (base) => {
        const outcome = await step.write(base, created.id);
        if (!outcome.ok) throw refused(`update ${step.key}`, outcome);
        return created.id;
      });
      if (written.wrote) {
        this.created.updateWrites += 1;
      }
    }
    for (const comment of plan.comments) {
      await this.ensureComment(
        { kind: "update", updateId: created.id },
        comment.actor,
        seedUpdateKey(plan.key, `comment.${comment.ref}`),
        comment.body,
        comment.mentions,
        null,
      );
    }
  }

  /** One check-in for `persona` today, unless the persona already has any check-in. */
  async ensureCheckin(persona: SeedActor, note: string): Promise<void> {
    const userId = this.input.userId(persona);
    const [existing] = await this.db
      .select({ id: dailyCheckin.id })
      .from(dailyCheckin)
      .where(eq(dailyCheckin.userId, userId))
      .limit(1);
    if (existing) {
      return;
    }
    const written = await this.once(persona, seedCheckinKey(persona), async (base) => {
      const outcome = await putTodayCheckin(this.d1, {
        ...base,
        now: this.input.now,
        bodyText: JSON.stringify({ note }),
      });
      if (!outcome.ok) throw refused(`check-in of ${persona}`, outcome);
      return outcome.checkin.id;
    });
    if (written.wrote) {
      this.created.checkins += 1;
    }
  }

  async ensurePlan(plan: Omit<SeedExecutionPlan, "beforeSuspension">): Promise<void> {
    await this.ensureTasks(plan.tasks);
    await this.ensureUpdates(plan.updates);
    await this.ensureCheckin(plan.checkin.persona, plan.checkin.note);
  }
}

interface UpdateBase {
  actorId: string;
  transport: "cli";
  idempotencyKey: string;
}

function receiptKey(actorId: string, idempotencyKey: string): string {
  return `${actorId}\u0000${idempotencyKey}`;
}
