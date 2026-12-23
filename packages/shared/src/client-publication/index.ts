import type { ProjectProgressReport } from "../progress/index";
import { ok, validationFailed, type DomainResult } from "../result/index";
import { authorizeLeaderApproval, requireLeader, type Actor } from "../roles/index";
import {
  addDays,
  calendarDaysBetween,
  instantToEpochMs,
  toWibCalendarDate,
  type Instant,
} from "../time/index";

// Client Journey publication rules (DEC-024, docs/spec/05): 7-day WIB
// freshness, immutable published progress, strategic publish gate and
// post-archive ShareLink disposition with bounded `Final Handover` expiry.
// The canonical JSON and `contentHash()` of a snapshot live in ./content-hash.
export * from "./content-hash";

export const DEFAULT_PUBLICATION_CADENCE_DAYS = 7;
export const FINAL_HANDOVER_DEFAULT_DAYS = 30;
export const FINAL_HANDOVER_MAX_DAYS = 90;

export type PublicationFreshnessState = "current" | "awaiting_update";

export interface PublicationFreshness {
  readonly state: PublicationFreshnessState;
  /** WIB calendar days since the last approved publication. */
  readonly days_since_publication: number;
  readonly cadence_days: number;
  /** English label; `id-ID` label `Menunggu Pembaruan` is in `AWAITING_UPDATE_LABEL_ID`. */
  readonly label: string | null;
}

export const AWAITING_UPDATE_LABEL = "Awaiting update";
export const AWAITING_UPDATE_LABEL_ID = "Menunggu Pembaruan";

/**
 * `awaiting_update` once more than `cadence_days` WIB calendar days pass since
 * the last approved publication. Never auto-publishes or renews status.
 */
export function computePublicationFreshness(
  last_published_at: Instant,
  now: Instant,
  cadence_days: number = DEFAULT_PUBLICATION_CADENCE_DAYS,
): PublicationFreshness {
  if (!Number.isSafeInteger(cadence_days) || cadence_days < 1) {
    throw new RangeError("publication cadence must be a positive whole number of days.");
  }
  const days = calendarDaysBetween(toWibCalendarDate(last_published_at), toWibCalendarDate(now));
  const awaiting = days > cadence_days;
  return {
    state: awaiting ? "awaiting_update" : "current",
    days_since_publication: days,
    cadence_days,
    label: awaiting ? AWAITING_UPDATE_LABEL : null,
  };
}

/** Publishing a new PublicSnapshot: Director/CTO/owner, owner-only on strategic projects. */
export function authorizeSnapshotPublication(actor: Actor, requiresOwnerApproval: boolean): DomainResult<Actor> {
  return authorizeLeaderApproval(actor, requiresOwnerApproval, "publish a client snapshot");
}

export interface PublishedProgress {
  readonly pub_version: number;
  readonly baseline_version: number | null;
  readonly published_at: Instant;
  readonly progress: ProjectProgressReport;
}

/**
 * Freezes the progress report into an immutable publication. Later baseline
 * revisions never change an earlier publication; a correction is a new one.
 */
export function freezePublishedProgress(
  pub_version: number,
  published_at: Instant,
  progress: ProjectProgressReport,
): PublishedProgress {
  const frozen = freezeProgressReport(progress);
  return Object.freeze({
    pub_version,
    baseline_version: progress.reporting_mode === "finite" ? progress.baseline_version : null,
    published_at,
    progress: frozen,
  });
}

function freezeProgressReport(progress: ProjectProgressReport): ProjectProgressReport {
  if (progress.reporting_mode === "finite") {
    return Object.freeze({ ...progress, progress: Object.freeze({ ...progress.progress }) });
  }
  return Object.freeze({
    ...progress,
    period_kpi_summary: Object.freeze(progress.period_kpi_summary.map((row) => Object.freeze({ ...row }))),
  });
}

export type ShareLinkStatus = "active" | "revoked";

export interface ShareLink {
  readonly id: string;
  readonly status: ShareLinkStatus;
  /** `null` only for an ordinary link on a non-archived project. */
  readonly expires_at: Instant | null;
  readonly final_handover: boolean;
}

/** A link grants access only while `active` and before `expires_at`. Fails closed. */
export function isShareLinkActive(link: ShareLink, now: Instant): boolean {
  if (link.status !== "active") return false;
  return link.expires_at === null || instantToEpochMs(now) < instantToEpochMs(link.expires_at);
}

export interface FinalHandoverRequest {
  readonly link_id: string;
  /** Whole days, default 30, maximum 90. */
  readonly expiry_days?: number;
}

export interface ArchiveShareLinkRequest {
  readonly actor: Actor;
  readonly requiresOwnerApproval: boolean;
  readonly links: readonly ShareLink[];
  readonly now: Instant;
  readonly final_handover?: FinalHandoverRequest;
}

/**
 * Archive disposition: every active link is revoked by default. An authorized
 * leader may retain one frozen `Final Handover` link with a bounded expiry
 * (30 days default, at most 90, never unbounded). Revoked or expired links stay
 * inactive; nothing here (or on reopen) reactivates them.
 */
export function applyArchiveShareLinkDisposition(request: ArchiveShareLinkRequest): DomainResult<readonly ShareLink[]> {
  const leader = requireLeader(request.actor, "archive a project");
  if (!leader.ok) return leader;
  const retain = request.final_handover;
  if (retain === undefined) {
    return ok(request.links.map((link) => (link.status === "active" ? { ...link, status: "revoked" as const } : link)));
  }
  const gate = authorizeLeaderApproval(request.actor, request.requiresOwnerApproval, "retain a Final Handover link");
  if (!gate.ok) return gate;
  const days = retain.expiry_days ?? FINAL_HANDOVER_DEFAULT_DAYS;
  if (!Number.isSafeInteger(days) || days < 1 || days > FINAL_HANDOVER_MAX_DAYS) {
    return validationFailed(
      `Final Handover expiry must be between 1 and ${FINAL_HANDOVER_MAX_DAYS} whole days; unbounded retention is not allowed.`,
    );
  }
  const target = request.links.find((link) => link.id === retain.link_id);
  if (target === undefined || !isShareLinkActive(target, request.now)) {
    return validationFailed("Only a currently active link can be retained as the Final Handover link.");
  }
  const expires_at = addDays(request.now, days);
  return ok(
    request.links.map((link) => {
      if (link.id === target.id) return { ...link, expires_at, final_handover: true };
      return link.status === "active" ? { ...link, status: "revoked" as const } : link;
    }),
  );
}
