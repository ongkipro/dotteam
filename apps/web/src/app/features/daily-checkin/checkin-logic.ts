import {
  CHECKIN_CONFLICT_REASONS,
  type Checkin,
  type CheckinTodayResponse,
  type PutCheckinInput,
} from "@dotteam/shared/contracts/updates";
import { ApiError } from "../../api/client";
import { formatWibInstant } from "../../lib/format";

// Daily check-in rules of the card (`ui.daily-checkin`, TASK-071,
// `B02-L2-16`, DEC-022): one check-in per member and WIB day, submitted or
// amended with a note only. The task list is always the server's auto list
// (tasks whose status changed today), shown as read-only links; the member
// never types a task list. Times are WIB (DEC-013).

/** The `HH:mm WIB` tail of `ui.format`'s WIB instant (`Jan 11, 2027, 16:42 WIB`). */
const WIB_TIME_TAIL = /(\d{2}:\d{2} WIB)$/;

/**
 * UTC instant `2027-01-11T09:42:00Z` → `16:42 WIB`, read from
 * `formatWibInstant` so the time is the one WIB format of `ui.format`;
 * should that format ever change shape, the full instant is shown instead.
 * Throws `RangeError` on anything but a UTC instant.
 */
export function formatWibTime(instant: string): string {
  const full = formatWibInstant(instant);
  return WIB_TIME_TAIL.exec(full)?.[1] ?? full;
}

/** `Checked in at 16:42 WIB`, plus `· Amended at 17:05 WIB` once amended. */
export function checkinReceipt(checkin: Checkin): string {
  const submitted = `Checked in at ${formatWibTime(checkin.createdAt)}`;
  return isAmendedCheckin(checkin) ? `${submitted} · Amended at ${formatWibTime(checkin.updatedAt)}` : submitted;
}

export function isAmendedCheckin(checkin: Checkin): boolean {
  return checkin.version > 1;
}

/** `data-checkin-state` of the card. */
export type CheckinCardState = "loading" | "error" | "open" | "submitted" | "amended" | "amending";

export function checkinCardState(
  today: CheckinTodayResponse | undefined,
  isError: boolean,
  amending: boolean,
): CheckinCardState {
  if (today === undefined) return isError ? "error" : "loading";
  if (today.checkin === null) return "open";
  if (amending) return "amending";
  return isAmendedCheckin(today.checkin) ? "amended" : "submitted";
}

/** Auto-list tasks the stored check-in does not reference yet (an amend adds them). */
export function notYetCheckedInTaskIds(today: CheckinTodayResponse): ReadonlySet<string> {
  if (today.checkin === null) return new Set();
  const stored = new Set(today.checkin.tasks.map((entry) => entry.task.id));
  return new Set(today.autoList.map((entry) => entry.task.id).filter((id) => !stored.has(id)));
}

/** The `PUT /api/v1/checkins/today` body: a note, plus the version when amending. */
export function putCheckinInput(note: string, checkin: Checkin | null): PutCheckinInput {
  return checkin === null ? { note } : { note, expectedVersion: checkin.version };
}

/** What a failed submit or amend shows, and which form the card returns to. */
export type CheckinFailure =
  | { kind: "already-submitted"; message: string }
  | { kind: "conflict"; message: string }
  | { kind: "new-day"; message: string }
  | { kind: "field"; message: string }
  | { kind: "form"; message: string };

export const CHECKIN_SAVE_FAILED_MESSAGE = "Your check-in could not be saved. Check your connection, then try again.";

export const CHECKIN_ALREADY_SUBMITTED_MESSAGE =
  "You already checked in today in another window. Your note is kept: save it as an amendment, or cancel.";

/** A refused save whose reload of today's check-in failed too: nothing to carry the note into yet. */
export const CHECKIN_RELOAD_FAILED_MESSAGE =
  "Your check-in changed, and the latest version could not be loaded. Check your connection, then try again.";

export function checkinFailure(error: unknown): CheckinFailure {
  if (error instanceof ApiError) {
    const noteError = error.fieldErrors.note?.[0];
    if (noteError !== undefined) return { kind: "field", message: noteError };
    if (error.code === "VERSION_CONFLICT") {
      if (error.reason === CHECKIN_CONFLICT_REASONS.alreadySubmitted) {
        return {
          kind: "already-submitted",
          message: CHECKIN_ALREADY_SUBMITTED_MESSAGE,
        };
      }
      if (error.reason === CHECKIN_CONFLICT_REASONS.notSubmitted) {
        return { kind: "new-day", message: "A new WIB day has started. Submit today's check-in." };
      }
      return {
        kind: "conflict",
        message: "Your check-in changed in another window. The latest version is loaded; save again to replace its note.",
      };
    }
  }
  return { kind: "form", message: CHECKIN_SAVE_FAILED_MESSAGE };
}

/**
 * One Idempotency-Key per submit or amend: a retry of the same body reuses
 * it, a changed note or version gets a new one, a success forgets it.
 */
export class CheckinKeys {
  private current: { key: string; body: string } | null = null;

  constructor(private readonly newKey: () => string = () => crypto.randomUUID()) {}

  keyFor(input: PutCheckinInput): string {
    const body = JSON.stringify(input);
    if (this.current?.body === body) return this.current.key;
    this.current = { key: this.newKey(), body };
    return this.current.key;
  }

  succeeded(): void {
    this.current = null;
  }
}
