import { calendarDaysBetween, epochMsToInstant, toWibCalendarDate } from "@dotteam/shared";
import {
  CLIENT_JOURNEY_REJECTION_REASONS,
  SHARE_LINK_ACTIVE_MAX,
  SHARE_LINK_EXPIRY_DAYS_MAX,
  type CreateShareLinkRequest,
  type ShareLinkListResponse,
  type ShareLinkView,
} from "@dotteam/shared/contracts/client-journey";
import { ApiError } from "../../api/client";
import { formatWibInstantWithSeconds } from "../../lib/format";

// Pure rules of the Client Sharing page (`ui.client-sharing`, TASK-104).

const MS_PER_DAY = 86_400_000;

/** `Expires in 12 days`, by WIB calendar days, so it agrees with the date shown beside it. */
export function expiryCountdown(expiresAt: string, nowMs: number): string {
  const days = calendarDaysBetween(toWibCalendarDate(epochMsToInstant(nowMs)), toWibCalendarDate(expiresAt));
  if (days <= 0) return "Expires today";
  return days === 1 ? "Expires in 1 day" : `Expires in ${days} days`;
}

export function countLinks(count: number): string {
  return count === 1 ? "1 link" : `${count} links`;
}

/** Whole days typed into a field: `undefined` when empty, `NaN` when not a whole number (the schema refuses it). */
export function parseDays(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  return /^\d{1,6}$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** Links not revoked first, then revoked ones; each part keeps the API's newest-first order. */
export function tableOrder(links: readonly ShareLinkView[]): ShareLinkView[] {
  return [...links.filter((link) => link.status !== "revoked"), ...links.filter((link) => link.status === "revoked")];
}

/** Links a `Final Handover` can keep: usable now, not expired. */
export function retainableLinks(links: readonly ShareLinkView[]): ShareLinkView[] {
  return links.filter((link) => link.status === "active");
}

/** `activeCount` against the limit; it includes expired links, which hold a slot until they are revoked. */
export function linkSlots(list: Pick<ShareLinkListResponse, "items" | "activeCount">) {
  return {
    inUse: list.activeCount,
    expired: list.items.filter((link) => link.status === "expired").length,
    full: list.activeCount >= SHARE_LINK_ACTIVE_MAX,
  };
}

/** Days the replacement of a rotated link starts with: what the old link had left, so access is never extended unasked. */
export function remainingExpiryDays(expiresAt: string | null, nowMs: number): number | undefined {
  if (expiresAt === null) return undefined;
  const days = Math.ceil((Date.parse(expiresAt) - nowMs) / MS_PER_DAY);
  return Math.min(Math.max(days, 1), SHARE_LINK_EXPIRY_DAYS_MAX);
}

const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  [CLIENT_JOURNEY_REJECTION_REASONS.projectArchived]:
    "This project is archived. Links can still be revoked, but nothing else can change until it is unarchived.",
  [CLIENT_JOURNEY_REJECTION_REASONS.projectNotArchived]: "This project is not archived any more.",
  [CLIENT_JOURNEY_REJECTION_REASONS.projectNotClosed]: "Complete or cancel the project before archiving it.",
  [CLIENT_JOURNEY_REJECTION_REASONS.noCurrentPublication]:
    "Nothing is published, so there is no version a Final Handover link could show.",
  [CLIENT_JOURNEY_REJECTION_REASONS.shareLinkLimit]: `All ${SHARE_LINK_ACTIVE_MAX} link slots are in use. Expired links count until they are revoked: revoke one, then try again.`,
};

/** Text of a `422 TRANSITION_REJECTED` on a sharing write, or `undefined` for an unknown reason. */
export function sharingRejectionMessage(reason: string | null): string | undefined {
  return reason === null ? undefined : REJECTION_MESSAGES[reason];
}

/** One create intent: the input, its key and the links that existed before it was first sent. */
export interface CreateAttempt {
  input: CreateShareLinkRequest;
  idempotencyKey: string;
  knownLinkIds: ReadonlySet<string>;
}

/** The same input keeps its attempt (and key) for every retry; a changed input is a new intent. */
export function attemptFor(
  previous: CreateAttempt | null,
  input: CreateShareLinkRequest,
  links: readonly ShareLinkView[],
  newKey: () => string,
): CreateAttempt {
  if (previous !== null && previous.input.label === input.label && previous.input.expiryDays === input.expiryDays) {
    return previous;
  }
  return { input, idempotencyKey: newKey(), knownLinkIds: new Set(links.map((link) => link.id)) };
}

export type CreateFailure =
  /** No usable answer: the link may exist. Only a retry with the same key and input is safe. */
  | { kind: "unknown" }
  /** The link exists; its one-time address was lost with the earlier answer. */
  | { kind: "already-created" }
  /** The key belongs to another request or is too old to replay. */
  | { kind: "key-spent" }
  /** Refused; nothing was created. */
  | { kind: "refused"; message: string; fields: { label?: string; expiryDays?: string } };

export function createFailure(error: unknown): CreateFailure {
  // Anything else is a timeout or an unreadable answer; 2xx here is a success body outside the contract.
  if (!(error instanceof ApiError) || error.status < 400 || error.status >= 500) return { kind: "unknown" };
  // A `4xx` that is no decision of the API, for example a proxy's `408`: the create may have run.
  if (error.code === "TEMPORARILY_UNAVAILABLE") return { kind: "unknown" };
  if (error.reason === CLIENT_JOURNEY_REJECTION_REASONS.shareLinkAlreadyCreated) return { kind: "already-created" };
  if (error.code === "IDEMPOTENCY_CONFLICT") return { kind: "key-spent" };
  const label = error.fieldErrors.label?.[0];
  const expiryDays = error.fieldErrors.expiryDays?.[0];
  const message =
    sharingRejectionMessage(error.reason) ??
    (error.code === "FORBIDDEN"
      ? "Only the owner, or a Director or CTO in one of this project's teams, can create links."
      : error.code === "NOT_FOUND"
        ? "This project is no longer available. It may have been removed, or your access changed."
        : error.message);
  return {
    kind: "refused",
    message,
    fields: { ...(label ? { label } : {}), ...(expiryDays ? { expiryDays } : {}) },
  };
}

/**
 * Links that can be the one a lost create made. The API does not name it, so
 * it is found by what the attempt fixed: absent before the attempt, created by
 * this member, with the same label and the same kind of expiry. Revoked ones
 * are left out only after counting, so `certain` never rests on a guess.
 */
export function createdLinkCandidates(
  attempt: CreateAttempt,
  links: readonly ShareLinkView[],
  memberId: string,
): { links: ShareLinkView[]; certain: boolean } {
  const matches = links.filter(
    (link) =>
      !attempt.knownLinkIds.has(link.id) &&
      link.createdBy.id === memberId &&
      link.label === attempt.input.label &&
      (link.expiresAt === null) === (attempt.input.expiryDays === undefined),
  );
  return { links: matches.filter((link) => link.status !== "revoked"), certain: matches.length === 1 };
}

const LOST_LINK_ID_SUFFIX_LENGTH = 6;

/**
 * Text of one lost-link candidate. Candidates share their label and may be
 * created in the same second, so with more than one the end of the id is
 * added, or the whole id when two of them end alike.
 */
export function formatLostLinkChoice(link: ShareLinkView, candidates: readonly ShareLinkView[]): string {
  const created = `created ${formatWibInstantWithSeconds(link.createdAt)}`;
  if (candidates.length <= 1) return `${link.label}, ${created}`;
  const suffixes = candidates.map((candidate) => candidate.id.slice(-LOST_LINK_ID_SUFFIX_LENGTH));
  const short = link.id.length > LOST_LINK_ID_SUFFIX_LENGTH && new Set(suffixes).size === suffixes.length;
  const id = short ? `…${link.id.slice(-LOST_LINK_ID_SUFFIX_LENGTH)}` : link.id;
  return `${link.label} (ID ${id}), ${created}`;
}
