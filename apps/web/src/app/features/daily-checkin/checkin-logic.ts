import type { Checkin, CheckinTodayResponse, PutCheckinInput } from "@dotteam/shared/contracts/updates";
import { ApiError } from "../../api/client";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";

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

/** Auto-list tasks the stored check-in does not reference yet (an amend adds them). */
export function notYetCheckedInTaskIds(today: CheckinTodayResponse): ReadonlySet<string> {
  if (today.checkin === null) return new Set();
  const stored = new Set(today.checkin.tasks.map((entry) => entry.task.id));
  return new Set(today.autoList.map((entry) => entry.task.id).filter((id) => !stored.has(id)));
}

/** One save this window sent: the intent (day, check-in version, note) and its Idempotency-Key. */
export interface SentSave {
  wibDate: string;
  /** The check-in being amended; both `null` for a first submit. */
  checkinId: string | null;
  expectedVersion: number | null;
  note: string;
  key: string;
  /**
   * An attempt may have been stored: its response was lost, or a 5xx came
   * back, which can follow a commit. Only such a save is ever recognized as
   * this window's own; a 4xx proves that attempt stored nothing.
   */
  mayBeStored: boolean;
}

/** The `PUT /api/v1/checkins/today` body: a note, plus the version when amending. */
export function putCheckinInput(save: SentSave): PutCheckinInput {
  return save.expectedVersion === null
    ? { note: save.note }
    : { note: save.note, expectedVersion: save.expectedVersion };
}

/** True only when the stored check-in is exactly what this save would have stored. */
export function checkinMatchesSentSave(checkin: Checkin, sent: SentSave): boolean {
  return (
    checkin.wibDate === sent.wibDate &&
    checkin.version === (sent.expectedVersion ?? 0) + 1 &&
    checkin.note === sent.note &&
    (sent.checkinId === null || checkin.id === sent.checkinId)
  );
}

/**
 * What a failed save says: `lost` when it may have been stored (network drop,
 * 502/504, unreadable 2xx), `moved` when today is not what it was sent against
 * (reload before anything else; `outcome` says how the save ended), `field` for a note the server names, `refused` for
 * every other refusal.
 */
export type SaveFailure =
  | { kind: "lost" }
  | { kind: "refused"; status: number }
  | { kind: "moved"; outcome: "lost" | "refused" }
  | { kind: "field"; message: string };

export function saveFailure(error: unknown): SaveFailure {
  if (!(error instanceof ApiError)) return { kind: "lost" };
  const { status } = error;
  if (status === 0 || status === 502 || status === 504 || (status >= 200 && status < 300)) return { kind: "lost" };
  // The key belongs to a stored save of another WIB day: a retry after
  // midnight. Only today's reload brings the new day, and with it a new key.
  if (error.code === "IDEMPOTENCY_CONFLICT") return { kind: "moved", outcome: "lost" };
  const noteError = error.fieldErrors.note?.[0];
  if (noteError !== undefined) return { kind: "field", message: noteError };
  return error.code === "VERSION_CONFLICT" ? { kind: "moved", outcome: "refused" } : { kind: "refused", status };
}

/** How the save that was in flight ended. */
type SaveOutcome = "saved" | "lost" | "refused";

/** The one message of the form; its text is `noticeMessage`. */
export type CheckinNotice =
  | { kind: "field"; message: string }
  | { kind: "lost" }
  | { kind: "refused" }
  /** The save was refused and today's check-in could not be reloaded either. */
  | { kind: "reload-failed" }
  /** Another window's check-in arrived; the typed note is kept beside it. */
  | { kind: "already-submitted" }
  | { kind: "conflict" }
  /** Another window's check-in arrived; nothing was typed, so the field shows its note. */
  | { kind: "updated" }
  /** The note differs from this window's own save that is stored now. */
  | { kind: "earlier-saved" }
  /** The WIB day changed; `outcome` of a save for `savedDate` that was in flight meanwhile. */
  | { kind: "new-day"; savedDate: string; outcome: SaveOutcome | null; noteKept: boolean };

/**
 * Everything the card shows. The model changes only through
 * `checkinReducer`; the card renders it and sends what it says.
 */
export interface CheckinModel {
  /** Today as the form is written against it; `null` until the first load. */
  today: CheckinTodayResponse | null;
  /** A load that arrived while `busy`: taken in once the save has its outcome. */
  incoming: CheckinTodayResponse | null;
  busy: "saving" | "reloading" | null;
  /** The amend form is open. Without a check-in the submit form always is. */
  editing: boolean;
  note: string;
  /** The text the field was filled with. */
  filled: string;
  /** Every save sent by this window, oldest first; each keeps its key. */
  sent: readonly SentSave[];
  notice: CheckinNotice | null;
  /** The user's own Hide/Open choice; `null` follows the prompt. */
  expanded: boolean | null;
  /** Where focus goes next; a new object per request. `ifLost`: only when the focused control is gone. */
  focus: { on: "note" | "amend" | "receipt" | "toggle"; ifLost?: true } | null;
}

export type CheckinEvent =
  /** `focusInCard`: only then may a load that closes the form move focus to the receipt. */
  | { type: "loaded"; today: CheckinTodayResponse; focusInCard: boolean }
  | { type: "toggled"; expanded: boolean }
  | { type: "amend-opened" }
  | { type: "canceled" }
  | { type: "typed"; note: string }
  | { type: "invalid"; message: string }
  | { type: "sent"; save: SentSave }
  | { type: "saved"; save: SentSave; checkin: Checkin }
  | { type: "failed"; save: SentSave; failure: SaveFailure }
  /** The reload after a `moved` refusal; `null` when it failed. */
  | { type: "reloaded"; today: CheckinTodayResponse | null; outcome: "lost" | "refused" };

/** No form content: the submitted view, or an empty submit form. */
const EMPTY_FORM = { editing: false, note: "", filled: "", notice: null } as const;

export function initCheckin(today: CheckinTodayResponse | undefined): CheckinModel {
  return { ...EMPTY_FORM, today: today ?? null, incoming: null, busy: null, sent: [], expanded: null, focus: null };
}

/** The field differs from what it was filled with: only Cancel or a confirmed save may drop it. */
export function isTyped(model: CheckinModel): boolean {
  return model.note !== model.filled;
}

/** The save for the current text; an unchanged intent keeps its Idempotency-Key. */
export function nextSave(model: CheckinModel, newKey: () => string = () => crypto.randomUUID()): SentSave {
  const { wibDate, checkin } = model.today!;
  const intent = {
    wibDate,
    checkinId: checkin?.id ?? null,
    expectedVersion: checkin?.version ?? null,
    note: model.note,
  };
  const same = model.sent.find(
    (save) =>
      save.wibDate === intent.wibDate &&
      save.checkinId === intent.checkinId &&
      save.expectedVersion === intent.expectedVersion &&
      save.note === intent.note,
  );
  return same ?? { ...intent, key: newKey(), mayBeStored: false };
}

/** A check-in never goes away or back a version within a day, and days only advance. */
function isOlder(today: CheckinTodayResponse, known: CheckinTodayResponse): boolean {
  if (today.wibDate !== known.wibDate) return today.wibDate < known.wibDate;
  return (today.checkin?.version ?? 0) < (known.checkin?.version ?? 0);
}

/** `today` with a check-in the API confirmed, unless it already holds that version or a later one. */
export function withConfirmedCheckin(today: CheckinTodayResponse, checkin: Checkin): CheckinTodayResponse {
  const confirmed = { ...today, wibDate: checkin.wibDate, promptOpen: false, checkin };
  if (!isOlder(today, confirmed)) return today;
  // Stored after midnight: the task list still held is the previous day's.
  return today.wibDate === checkin.wibDate ? confirmed : { ...confirmed, autoList: [], autoListTruncated: false };
}

/** The save that just ended, or a refusal still on screen, waits for an answer. */
function isUnanswered(model: CheckinModel, outcome: SaveOutcome | null): boolean {
  return outcome !== null || model.notice?.kind === "refused" || model.notice?.kind === "reload-failed";
}

/**
 * Takes in a load; one older than what is known changes nothing. `outcome` is
 * set when it ends a save: then the user is waiting for an answer, so what
 * happened is always said.
 */
function takeToday(model: CheckinModel, today: CheckinTodayResponse, outcome: SaveOutcome | null): CheckinModel {
  const previous = model.today;
  if (previous === null) return { ...model, today };
  if (isOlder(today, previous)) return model;
  if (previous.wibDate !== today.wibDate) return takeNewDay(model, previous.wibDate, today, outcome);

  const next = { ...model, today };
  const stored = today.checkin;
  if (stored === null || (stored.id === previous.checkin?.id && stored.version === previous.checkin.version)) {
    return !previous.promptOpen && today.promptOpen ? { ...next, expanded: null } : next;
  }
  const submitting = previous.checkin === null;
  if (!submitting && !model.editing) return next;

  if (model.sent.some((save) => save.mayBeStored && checkinMatchesSentSave(stored, save))) {
    const unanswered = isUnanswered(model, outcome);
    if (model.note === stored.note || (submitting && !isTyped(model) && !unanswered)) return intoReceipt(next);
    // Text that was sent and refused is kept, also when it equals the prefill.
    return isTyped(model) || unanswered
      ? { ...next, editing: true, filled: stored.note, notice: unanswered ? { kind: "earlier-saved" } : null }
      : { ...next, editing: true, note: stored.note, filled: stored.note, notice: null };
  }
  if (isTyped(model)) {
    return { ...next, editing: true, notice: { kind: submitting ? "already-submitted" : "conflict" } };
  }
  // Nothing typed and nothing to answer for: the submitted view shows it all.
  if (submitting && outcome === null && model.notice === null) return { ...next, ...EMPTY_FORM };
  return { ...next, editing: true, note: stored.note, filled: stored.note, notice: { kind: "updated" } };
}

/** Only typed text and the outcome of a save in flight cross into a new WIB day. */
function takeNewDay(
  model: CheckinModel,
  savedDate: string,
  today: CheckinTodayResponse,
  outcome: SaveOutcome | null,
): CheckinModel {
  const next = { ...model, ...EMPTY_FORM, today, expanded: null };
  const noteKept = isTyped(model) && model.note !== "";
  if (!noteKept && outcome === null) return next;
  const prefill = today.checkin?.note ?? "";
  return {
    ...next,
    editing: today.checkin !== null,
    note: noteKept ? model.note : prefill,
    filled: noteKept ? "" : prefill,
    notice: { kind: "new-day", savedDate, outcome, noteKept },
    expanded: true,
  };
}

/** A confirmed save: the form closes and the receipt takes focus, so it is announced. */
function intoReceipt(model: CheckinModel): CheckinModel {
  return { ...model, ...EMPTY_FORM, expanded: false, focus: { on: "receipt" } };
}

/**
 * The one focus rule of a load: focus it takes away by removing the control
 * goes to the receipt, or without a check-in to the toggle. A card that must
 * stay open disables the toggle; then the note field takes it.
 */
function keepFocusInCard(model: CheckinModel): CheckinModel {
  const on = model.today?.checkin ? "receipt" : mustStayOpen(model) ? "note" : "toggle";
  return { ...model, focus: { on, ifLost: true } };
}

/** Keeps the newest load for when the save in flight has its outcome. */
function hold(model: CheckinModel, today: CheckinTodayResponse): CheckinModel {
  return model.incoming !== null && isOlder(today, model.incoming) ? model : { ...model, incoming: today };
}

/**
 * What a failed attempt says about its save. The API replays a stored save by
 * its key before it answers 409, so a 409 clears earlier attempts too; another
 * 4xx leaves what an earlier lost attempt of the same save may have done.
 */
function noteAttempt(sent: readonly SentSave[], key: string, failure: SaveFailure): readonly SentSave[] {
  const mayBeStored =
    failure.kind === "moved"
      ? failure.outcome === "lost"
      : failure.kind === "lost" || (failure.kind === "refused" && failure.status >= 500)
        ? true
        : null;
  return mayBeStored === null ? sent : sent.map((save) => (save.key === key ? { ...save, mayBeStored } : save));
}

function settle(model: CheckinModel, outcome: "lost" | "refused", notice: CheckinNotice): CheckinModel {
  const settled = { ...model, busy: null, incoming: null, notice };
  return model.incoming === null ? settled : takeToday(settled, model.incoming, outcome);
}

function saved(model: CheckinModel, save: SentSave, checkin: Checkin): CheckinModel {
  const latest = model.incoming ?? model.today!;
  const own = withConfirmedCheckin(model.today!, checkin);
  // Only exactly the sent text is confirmed; the field is disabled meanwhile,
  // but should it hold anything else, that is kept as an amendment.
  const confirmed = model.note === save.note;
  const done = { ...model, ...(confirmed ? EMPTY_FORM : {}), busy: null, incoming: null };
  if (latest.wibDate > checkin.wibDate) return takeToday(done, latest, "saved");
  // The reload after a save can fail; the confirmed check-in still shows.
  const today = withConfirmedCheckin(latest, checkin);
  if (confirmed) return intoReceipt({ ...done, today });
  const amending = { ...done, today: own, editing: true, filled: checkin.note, notice: { kind: "earlier-saved" } as const };
  return takeToday(amending, today, "saved");
}

export function checkinReducer(model: CheckinModel, event: CheckinEvent): CheckinModel {
  switch (event.type) {
    case "loaded": {
      if (event.today === model.today) return model;
      if (model.busy !== null) return hold(model, event.today);
      const next = takeToday(model, event.today, null);
      if (next === model) return model;
      if (!event.focusInCard) return { ...next, focus: model.focus };
      return next.focus === model.focus ? keepFocusInCard(next) : next;
    }
    case "toggled":
      return { ...model, expanded: event.expanded };
    case "amend-opened": {
      const note = model.today?.checkin?.note ?? "";
      return { ...model, editing: true, note, filled: note, notice: null, focus: { on: "note" } };
    }
    case "canceled":
      return { ...model, ...EMPTY_FORM, expanded: true, focus: { on: "amend" } };
    case "typed": {
      // Both speak about what the field held.
      const answered = model.notice?.kind === "field" || model.notice?.kind === "updated";
      return { ...model, note: event.note, notice: answered ? null : model.notice };
    }
    case "invalid":
      return { ...model, notice: { kind: "field", message: event.message } };
    case "sent":
      return {
        ...model,
        busy: "saving",
        notice: null,
        sent: model.sent.some((save) => save.key === event.save.key) ? model.sent : [...model.sent, event.save],
      };
    case "saved":
      return saved(model, event.save, event.checkin);
    case "failed": {
      const { save, failure } = event;
      const noted = { ...model, sent: noteAttempt(model.sent, save.key, failure) };
      if (failure.kind === "moved") return { ...noted, busy: "reloading" };
      if (failure.kind === "refused") return settle(noted, "refused", { kind: "refused" });
      return settle(noted, failure.kind === "lost" ? "lost" : "refused", failure);
    }
    case "reloaded":
      return event.today === null
        ? settle(model, event.outcome, { kind: event.outcome === "lost" ? "lost" : "reload-failed" })
        : settle(hold(model, event.today), event.outcome, { kind: event.outcome });
  }
}

/** `data-checkin-state` of the card. */
export type CheckinCardState = "loading" | "error" | "open" | "submitted" | "amended" | "amending";

export function checkinCardState(model: CheckinModel, isError: boolean): CheckinCardState {
  if (model.today === null) return isError ? "error" : "loading";
  if (model.today.checkin === null) return "open";
  if (model.editing) return "amending";
  return isAmendedCheckin(model.today.checkin) ? "amended" : "submitted";
}

/** The card cannot be hidden over typed text, a save or a message still to act on. */
export function mustStayOpen(model: CheckinModel): boolean {
  return (
    model.editing ||
    model.busy !== null ||
    isTyped(model) ||
    (model.notice !== null && model.notice.kind !== "new-day")
  );
}

/** The submit button at rest; messages name it, so they always name the one shown. */
export function saveButtonLabel(model: CheckinModel): "Submit check-in" | "Save amendment" {
  return model.today?.checkin ? "Save amendment" : "Submit check-in";
}

/** The stored note shown beside a typed one, with whose it is. */
export function storedNoteBeside(model: CheckinModel): { label: string; note: string } | null {
  const stored = model.today?.checkin;
  if (!stored) return null;
  switch (model.notice?.kind) {
    case "already-submitted":
    case "conflict":
      return { label: "Saved in another window", note: stored.note };
    case "new-day":
      return model.notice.noteKept ? { label: "Today's saved note", note: stored.note } : null;
    default:
      return null;
  }
}

/** `data-checkin-failure` of the form. */
export function noticeAttribute(notice: CheckinNotice): string {
  return notice.kind === "lost" || notice.kind === "refused" || notice.kind === "reload-failed" ? "form" : notice.kind;
}

export function noticeMessage(model: CheckinModel, notice: CheckinNotice): string {
  const button = saveButtonLabel(model);
  const amending = button === "Save amendment";
  switch (notice.kind) {
    case "field":
      return notice.message;
    case "lost":
      return `The save response was lost, so your check-in may already be saved. Your note is kept: choose ${button} to try again${amending ? ", or cancel" : ""}.`;
    case "refused":
      return "Your check-in could not be saved. Check your connection, then try again.";
    case "reload-failed":
      return "Your check-in could not be saved: it changed, and the latest version could not be loaded. Check your connection, then try again.";
    case "already-submitted":
      return "You already checked in today in another window. Your note is kept: save it as an amendment, or cancel.";
    case "conflict":
      return `Your check-in changed in another window. The latest version is loaded: choose ${button} to replace it, or cancel.`;
    case "updated":
      return "Your check-in was updated in another window. The field now shows the newest note.";
    case "earlier-saved":
      return `Your earlier save went through, but this note is not saved yet: choose ${button} to save it, or cancel.`;
    case "new-day": {
      const day = formatCalendarDate(notice.savedDate);
      const outcome = {
        saved: `Your note for ${day} was saved. `,
        lost: `The save response was lost, so your note for ${day} may already be saved. `,
        refused: `Your note for ${day} could not be saved. `,
      };
      const started = `${notice.outcome === null ? "" : outcome[notice.outcome]}A new WIB day has started`;
      if (!notice.noteKept) return `${started}.`;
      return amending
        ? `${started}, and today already has a check-in. Your note is kept: choose ${button} to replace today's note, or cancel.`
        : `${started}. Your note is kept: choose ${button} to use it for today.`;
    }
  }
}
