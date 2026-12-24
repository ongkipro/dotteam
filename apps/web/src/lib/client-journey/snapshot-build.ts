import {
  WIB_TIME_ZONE,
  contentHash,
  epochMsToInstant,
  isRequiredBlocker,
  isTerminalTaskStatus,
  toWibCalendarDate,
  type TaskStatus,
} from "@dotteam/shared";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  CLIENT_JOURNEY_REJECTION_REASONS,
  CLIENT_PROGRESS_ROUNDING,
  CLIENT_SNAPSHOT_SCHEMA_VERSION,
  clientJourneyDraftSchema,
  clientSnapshotSchema,
  emptyClientJourneyDraft,
  type ClientDraftDeliverable,
  type ClientJourneyDraft,
  type ClientMilestoneStatus,
  type ClientSnapshot,
  type ClientSnapshotDeliverable,
  type ClientSnapshotProgress,
} from "@dotteam/shared/contracts/client-journey";
import type { ClientAssetKind } from "../../db/client-journey-schema";
import { buildProjectHealthView } from "../health/project-health";
import { baselineProgress } from "../milestones/milestone-progress";
import { canonicalJson } from "../payload-digest";
import { addFieldError, emptyFieldErrors, invalid } from "../projects/plan-command";
import type { ClientJourneyAccess, ClientJourneyFailure } from "./publication-access";
import type { ClientSnapshotSources, SnapshotMilestone } from "./snapshot-sources";

// `buildClientSnapshot()` (`B04-L1-05`, AC-CJ-03, AC-CJ-04): the only
// serializer of a client publication, used by the preview and by publish. The
// DTO is built field by field from the draft and the server-computed sources;
// an internal milestone, task or project name, a person, a reason, a file name
// or an id never enters it, and the strict `clientSnapshotSchema` refuses any
// other key. Field errors are keyed by the draft path the editor shows
// (`draft.latestUpdate.summary`, `draft.milestones.0.publicTitle`).

export const DELIVERABLE_UNAVAILABLE_MESSAGE = "This file is no longer available. Remove it or choose another file.";
export const RISK_NOTE_REQUIRED_MESSAGE = "Explain the risk to the client before publishing.";
export const SNAPSHOT_TOO_LARGE_MESSAGE = "The publication is too large. Shorten the draft.";

/** Task statuses that mean work on a milestone has started. */
const STARTED_TASK_STATUSES: readonly TaskStatus[] = ["in_progress", "in_review", "done"];

/** A deliverable as `client_publication_asset` pins it. */
export interface ClientSnapshotAsset {
  publicId: string;
  kind: ClientAssetKind;
  fileRevisionId: string | null;
  /** The file of the pinned revision, for the preview's session-gated media URL. */
  fileId: string | null;
}

export type ClientSnapshotBuild =
  | { ok: true; snapshot: ClientSnapshot; contentHash: string; assets: ClientSnapshotAsset[] }
  | { ok: false; failure: ClientJourneyFailure };

/** The stored draft, or the empty draft before the first save. */
export function storedClientDraft(access: ClientJourneyAccess): ClientJourneyDraft {
  return access.journey === null
    ? emptyClientJourneyDraft()
    : clientJourneyDraftSchema.parse(JSON.parse(access.journey.draftJson));
}

/**
 * The public id of a deliverable: base64url SHA-256 over the journey id, the
 * kind and the pinned revision id or link URL. Derived, never random, so the
 * preview and the publication hash alike and an unchanged deliverable keeps
 * its id across versions.
 */
export async function deliverablePublicId(journeyId: string, kind: ClientAssetKind, reference: string): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson([journeyId, kind, reference]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `422 asset_unavailable` naming every file deliverable that is not publishable now, or `null`. */
export function unavailableDeliverables(sources: ClientSnapshotSources): ClientJourneyFailure | null {
  const fieldErrors = emptyFieldErrors();
  storedClientDraft(sources.access).deliverables.forEach((item, index) => {
    if (item.kind === "file" && !sources.deliverableFiles.has(item.fileRevisionId)) {
      addFieldError(fieldErrors, `draft.deliverables.${index}.fileRevisionId`, DELIVERABLE_UNAVAILABLE_MESSAGE);
    }
  });
  return Object.keys(fieldErrors).length === 0
    ? null
    : {
        ok: false,
        code: "TRANSITION_REJECTED",
        reason: CLIENT_JOURNEY_REJECTION_REASONS.assetUnavailable,
        fieldErrors,
      };
}

function effectiveHealth(sources: ClientSnapshotSources, nowMs: number) {
  const { access } = sources;
  const clockStarts = [access.projectCreatedAt, sources.lastPostedAt, sources.lastActivatedAt].filter(
    (value): value is string => value !== null,
  );
  return buildProjectHealthView(
    {
      lifecycle: access.lifecycle,
      milestones: sources.milestones.map((row) => ({
        id: row.id,
        name: row.name,
        state: row.status,
        target_date: row.targetDate,
      })),
      tasks: sources.taskLinks.map((link) => ({
        milestone_id: link.milestoneId,
        required: link.required,
        status: link.status,
      })),
      openBlockers: sources.openBlockers,
      updateCadenceDays: access.updateCadenceDays,
      lastUpdateAt: clockStarts.sort().at(-1) ?? access.projectCreatedAt,
      override: sources.override,
    },
    nowMs,
  ).effective;
}

function snapshotProgress(sources: ClientSnapshotSources, computedAt: string): ClientSnapshotProgress {
  if (sources.access.reportingMode === "retainer") {
    return {
      reportingMode: "retainer",
      kpis: sources.periodKpis.map((kpi) => ({
        name: kpi.name,
        periodStart: kpi.periodStart,
        periodEnd: kpi.periodEnd,
        target: kpi.target,
        actual: kpi.actual ?? "Unknown",
        unit: kpi.unit,
        measurementSource: kpi.measurementSource,
      })),
      computedAt,
    };
  }
  const milestoneById = new Map(sources.milestones.map((row) => [row.id, row]));
  const agreed = sources.baseline.flatMap((entry) => {
    const stored = milestoneById.get(entry.milestoneId);
    return stored === undefined
      ? []
      : [{ id: stored.id, name: stored.name, weight: entry.weight, status: stored.status, targetDate: stored.targetDate }];
  });
  const progress = baselineProgress(agreed);
  const [baseline] = sources.baseline;
  const known = baseline !== undefined && progress.kind === "known";
  return {
    reportingMode: "finite",
    basis: known ? { baselineVersion: baseline.version, milestoneCount: agreed.length } : null,
    percent: known ? Math.floor(progress.percent) : null,
    rounding: CLIENT_PROGRESS_ROUNDING,
    computedAt,
  };
}

/**
 * The client-facing stage of a milestone (docs/spec/05): `completed` once
 * verified; `blocked` while a required or critical blocker is open on an
 * unfinished linked task; `active` once a linked task has started or, without
 * linked tasks, once its start date is reached; otherwise `upcoming`.
 */
function milestoneStage(sources: ClientSnapshotSources, milestone: SnapshotMilestone, today: string): ClientMilestoneStatus {
  if (milestone.status === "verified") {
    return "completed";
  }
  const links = sources.taskLinks.filter((link) => link.milestoneId === milestone.id);
  const unfinished = new Set(links.filter((link) => !isTerminalTaskStatus(link.status)).map((link) => link.taskId));
  if (sources.openBlockers.some((blocker) => unfinished.has(blocker.taskId) && isRequiredBlocker(blocker))) {
    return "blocked";
  }
  const started =
    links.length === 0
      ? milestone.startDate !== null && milestone.startDate <= today
      : links.some((link) => STARTED_TASK_STATUSES.includes(link.status));
  return started ? "active" : "upcoming";
}

async function snapshotDeliverable(
  journeyId: string,
  item: ClientDraftDeliverable,
  sources: ClientSnapshotSources,
): Promise<{ deliverable: ClientSnapshotDeliverable; asset: ClientSnapshotAsset }> {
  if (item.kind === "link") {
    const publicId = await deliverablePublicId(journeyId, "link", item.url);
    return {
      deliverable: { kind: "link", assetId: publicId, title: item.title, url: item.url, available: true },
      asset: { publicId, kind: "link", fileRevisionId: null, fileId: null },
    };
  }
  const file = sources.deliverableFiles.get(item.fileRevisionId);
  if (file === undefined) {
    throw new Error("unavailable deliverable reached the serializer");
  }
  const kind = file.contentType === "application/pdf" ? "pdf" : "image";
  const publicId = await deliverablePublicId(journeyId, kind, file.revisionId);
  return {
    deliverable:
      kind === "pdf"
        ? { kind, assetId: publicId, title: item.title, available: true }
        : { kind, assetId: publicId, title: item.title, altText: item.altText, available: true },
    asset: { publicId, kind, fileRevisionId: file.revisionId, fileId: file.fileId },
  };
}

/** Draft text a publication needs and the draft does not have yet. */
function missingDraftFields(draft: ClientJourneyDraft, sources: ClientSnapshotSources): FieldErrors {
  const errors = emptyFieldErrors();
  const need = (value: string, path: string, message: string) => {
    if (value === "") {
      addFieldError(errors, `draft.${path}`, message);
    }
  };
  need(draft.headline, "headline", "Enter a headline.");
  if (draft.latestUpdate.details !== "") {
    need(draft.latestUpdate.summary, "latestUpdate.summary", "Enter a summary for the update.");
  }
  if (draft.nextAction.owner !== "none") {
    need(draft.nextAction.text, "nextAction.text", "Describe the next action.");
  }
  if (draft.contact.channel !== "") {
    need(draft.contact.name, "contact.name", "Enter a contact name.");
  }
  const planned = new Set(sources.milestones.filter((row) => row.status !== "excluded").map((row) => row.id));
  draft.milestones.forEach((row, index) => {
    if (row.visible && planned.has(row.milestoneId)) {
      need(row.publicTitle, `milestones.${index}.publicTitle`, "Enter a client-facing title or hide this milestone.");
    }
  });
  draft.deliverables.forEach((item, index) => {
    need(item.title, `deliverables.${index}.title`, "Enter a title.");
    if (item.kind === "file" && sources.deliverableFiles.get(item.fileRevisionId)?.contentType !== "application/pdf") {
      need(item.altText, `deliverables.${index}.altText`, "Describe the image.");
    }
  });
  return errors;
}

/**
 * The snapshot the stored draft publishes at `nowMs`, its content hash and the
 * assets it pins. Refuses, in order: an unavailable file (`asset_unavailable`),
 * missing text (field errors) and an `At risk` or `Off track` project without
 * a risk note (`risk_explanation_required`).
 */
export async function buildClientSnapshot(sources: ClientSnapshotSources, nowMs: number): Promise<ClientSnapshotBuild> {
  const { access } = sources;
  const draft = storedClientDraft(access);
  const unavailable = unavailableDeliverables(sources);
  if (unavailable !== null) {
    return { ok: false, failure: unavailable };
  }
  const missing = missingDraftFields(draft, sources);
  if (Object.keys(missing).length > 0 || access.journey === null) {
    return { ok: false, failure: invalid(missing) };
  }
  const health = effectiveHealth(sources, nowMs);
  const needsRiskNote = health === "at_risk" || health === "off_track";
  if (needsRiskNote && draft.riskNote === "") {
    return {
      ok: false,
      failure: {
        ok: false,
        code: "TRANSITION_REJECTED",
        reason: CLIENT_JOURNEY_REJECTION_REASONS.riskExplanationRequired,
        fieldErrors: { "draft.riskNote": [RISK_NOTE_REQUIRED_MESSAGE] },
      },
    };
  }

  const computedAt = epochMsToInstant(nowMs);
  const today = toWibCalendarDate(computedAt);
  const journeyId = access.journey.id;
  const deliverables = await Promise.all(draft.deliverables.map((item) => snapshotDeliverable(journeyId, item, sources)));
  const display = new Map(draft.milestones.map((row) => [row.milestoneId, row]));
  const milestones = sources.milestones.flatMap((row) => {
    const shown = display.get(row.id);
    return row.status === "excluded" || shown === undefined || !shown.visible
      ? []
      : [{ title: shown.publicTitle, status: milestoneStage(sources, row, today), targetDate: row.targetDate }];
  });
  const dto: ClientSnapshot = {
    schemaVersion: CLIENT_SNAPSHOT_SCHEMA_VERSION,
    pubVersion: sources.latestPubVersion + 1,
    publishedAt: computedAt,
    headline: draft.headline,
    objective: draft.objective,
    lifecycle: access.lifecycle,
    schedule: { startDate: access.startDate, targetDate: access.targetDate },
    reportingPeriod: draft.reportingPeriod,
    timeZone: WIB_TIME_ZONE,
    health: health === null ? null : { state: health, riskNote: needsRiskNote ? draft.riskNote : null, computedAt },
    progress: snapshotProgress(sources, computedAt),
    milestones,
    latestUpdate:
      draft.latestUpdate.summary === ""
        ? null
        : { summary: draft.latestUpdate.summary, details: draft.latestUpdate.details },
    deliverables: deliverables.map((entry) => entry.deliverable),
    nextAction:
      draft.nextAction.owner === "none"
        ? { owner: "none" }
        : { owner: draft.nextAction.owner, text: draft.nextAction.text, dueDate: draft.nextAction.dueDate },
    contact: draft.contact.name === "" ? null : { name: draft.contact.name, channel: draft.contact.channel },
    releaseLog: sources.releaseLog.map((entry) => ({
      version: entry.version,
      publishedAt: entry.publishedAt,
      headline: entry.headline,
      summary: entry.summary ?? "",
    })),
  };
  const parsed = clientSnapshotSchema.safeParse(dto);
  if (!parsed.success) {
    // Everything the draft can get wrong is refused above except the total size.
    if (parsed.error.issues.every((issue) => issue.path.length === 0)) {
      return { ok: false, failure: invalid({ draft: [SNAPSHOT_TOO_LARGE_MESSAGE] }) };
    }
    throw new Error("client snapshot does not match its schema");
  }
  return {
    ok: true,
    snapshot: parsed.data,
    contentHash: await contentHash(parsed.data),
    assets: deliverables.map((entry) => entry.asset),
  };
}
