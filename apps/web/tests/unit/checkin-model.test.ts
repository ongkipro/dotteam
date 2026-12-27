import type { Checkin, CheckinTodayResponse } from "@dotteam/shared/contracts/updates";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import {
  checkinCardState,
  checkinReducer,
  initCheckin,
  isTyped,
  mustStayOpen,
  nextSave,
  noticeAttribute,
  noticeMessage,
  putCheckinInput,
  saveButtonLabel,
  saveFailure,
  storedNoteBeside,
  withConfirmedCheckin,
  type CheckinEvent,
  type CheckinModel,
  type SaveFailure,
} from "../../src/app/features/daily-checkin/checkin-logic";

// REPAIR-UI-LOWS (`ui.daily-checkin-card`): the check-in card's model. Typed
// text is dropped only by Cancel or a confirmed save, an unknown outcome is
// never called a failure, and another window's note is never overwritten
// unseen. The browser proof is in `e2e/repair-ui-screens.spec.ts`.

const DAY = "2026-12-27";
const NEXT_DAY = "2026-12-28";

function stored(note: string, version = 1, wibDate = DAY): Checkin {
  return {
    id: `ci-${wibDate}`,
    user: { id: "u-1", name: "Synthetic Staff" },
    wibDate,
    note,
    tasks: [],
    createdAt: `${wibDate}T09:42:00Z`,
    updatedAt: `${wibDate}T09:42:00Z`,
    version,
  };
}

function day(checkin: Checkin | null = null, wibDate = checkin?.wibDate ?? DAY, promptOpen = false): CheckinTodayResponse {
  return { ok: true, wibDate, promptOpen, autoList: [], autoListTruncated: false, checkin };
}

const LOST: SaveFailure = { kind: "lost" };
/** Proves that nothing was stored. */
const REFUSED: SaveFailure = { kind: "refused", status: 429 };
const SERVER_ERROR: SaveFailure = { kind: "refused", status: 500 };
const MOVED: SaveFailure = { kind: "moved", outcome: "refused" };

/** Drives the reducer the way the card does. */
class Window {
  model: CheckinModel;
  private keys = 0;

  constructor(today: CheckinTodayResponse) {
    this.model = initCheckin(today);
  }

  do(event: CheckinEvent): this {
    this.model = checkinReducer(this.model, event);
    return this;
  }
  type(note: string): this {
    return this.do({ type: "typed", note });
  }
  amend(): this {
    return this.do({ type: "amend-opened" });
  }
  load(today: CheckinTodayResponse, focusInCard = true): this {
    return this.do({ type: "loaded", today, focusInCard });
  }
  send(): this {
    return this.do({ type: "sent", save: nextSave(this.model, () => `key-${++this.keys}`) });
  }
  fail(failure: SaveFailure): this {
    return this.do({ type: "failed", save: this.lastSent, failure });
  }
  /** The API confirms the save in flight with this check-in. */
  confirm(checkin: Checkin): this {
    return this.do({ type: "saved", save: this.lastSent, checkin });
  }
  /** A 409, then the reload it starts. */
  refusedAsMoved(today: CheckinTodayResponse | null): this {
    this.fail(MOVED);
    expect(this.model.busy).toBe("reloading");
    return this.do({ type: "reloaded", today, outcome: "refused" });
  }
  /** The key was already used: a retry after midnight, then the reload it starts. */
  keyWasUsed(today: CheckinTodayResponse | null): this {
    this.fail({ kind: "moved", outcome: "lost" });
    expect(this.model.busy).toBe("reloading");
    return this.do({ type: "reloaded", today, outcome: "lost" });
  }
  get lastSent() {
    return this.model.sent.at(-1)!;
  }
  get message(): string | null {
    return this.model.notice && noticeMessage(this.model, this.model.notice);
  }
  get state() {
    return checkinCardState(this.model, false);
  }
}

describe("saveFailure", () => {
  const apiError = (status: number, code: ApiError["code"], fieldErrors = {}) =>
    new ApiError({ status, code, message: "synthetic", requestId: null, fieldErrors });

  it("R2: status 0, 502, 504, an unreadable 2xx and a non-ApiError are unknown outcomes", () => {
    for (const status of [0, 200, 201, 204, 502, 504]) {
      expect(saveFailure(apiError(status, "TEMPORARILY_UNAVAILABLE")), String(status)).toEqual(LOST);
    }
    expect(saveFailure(new TypeError("Failed to fetch"))).toEqual(LOST);
  });

  it("R2: other statuses are definite refusals; 409 asks for a reload; a note error keeps its text", () => {
    for (const [status, code] of [
      [403, "FORBIDDEN"],
      [429, "RATE_LIMITED"],
      [500, "TEMPORARILY_UNAVAILABLE"],
      [503, "TEMPORARILY_UNAVAILABLE"],
    ] as const) {
      expect(saveFailure(apiError(status, code))).toEqual({ kind: "refused", status });
    }
    // A used key means a stored save: the retry crossed midnight.
    expect(saveFailure(apiError(409, "IDEMPOTENCY_CONFLICT"))).toEqual({ kind: "moved", outcome: "lost" });
    expect(saveFailure(apiError(409, "VERSION_CONFLICT"))).toEqual(MOVED);
    expect(saveFailure(apiError(422, "VALIDATION_FAILED"))).toEqual({ kind: "refused", status: 422 });
    expect(saveFailure(apiError(422, "VALIDATION_FAILED", { note: ["Too long."] }))).toEqual({
      kind: "field",
      message: "Too long.",
    });
  });
});

describe("R1: typed text is dropped only by Cancel or a confirmed save", () => {
  it("survives prompt expiry, a refetch without changes and collapse, and keeps the card open", () => {
    const w = new Window(day(null, DAY, true)).type("draft").load(day(null, DAY, false));
    expect(w.model.note).toBe("draft");
    expect(mustStayOpen(w.model)).toBe(true);
    w.do({ type: "toggled", expanded: false });
    expect(w.model).toMatchObject({ note: "draft", expanded: false });
    expect(w.do({ type: "toggled", expanded: true }).model.note).toBe("draft");
  });

  it("survives every failure, and a reload that fails", () => {
    for (const failure of [LOST, REFUSED, { kind: "field", message: "No." } as const]) {
      expect(new Window(day()).type("draft").send().fail(failure).model).toMatchObject({ note: "draft", busy: null });
    }
    const w = new Window(day(stored("v1"))).amend().type("draft").send().refusedAsMoved(null);
    expect(w.model).toMatchObject({ note: "draft", busy: null, editing: true, notice: { kind: "reload-failed" } });
    expect(w.message).toContain("could not be saved");
  });

  it("Cancel drops it, shows the stored check-in and returns focus to Amend", () => {
    const w = new Window(day(stored("v1"))).amend().type("draft").do({ type: "canceled" });
    expect(w.state).toBe("submitted");
    expect(w.model).toMatchObject({ note: "", notice: null, expanded: true, focus: { on: "amend" } });
    expect(isTyped(w.model)).toBe(false);
  });

  it("a confirmed save closes into the receipt without waiting for a reload", () => {
    const w = new Window(day()).type("note").send().confirm(stored("note"));
    expect(w.state).toBe("submitted");
    expect(w.model).toMatchObject({ note: "", busy: null, expanded: false, focus: { on: "receipt" } });
    expect(w.model.today?.checkin?.note).toBe("note");
    w.amend().type("note 2").send().confirm(stored("note 2", 2));
    expect(w.state).toBe("amended");
    expect(w.model).toMatchObject({ note: "", editing: false, focus: { on: "receipt" } });
  });

  // The field is disabled while a save runs; the model keeps such text anyway.
  it("a confirmed save of other text keeps the text typed since, also into a new day", () => {
    const typing = () => new Window(day()).type("A").send().type("A + more");
    const w = typing().confirm(stored("A"));
    expect(w.state).toBe("amending");
    expect(w.model).toMatchObject({ note: "A + more", busy: null, notice: { kind: "earlier-saved" } });
    expect(putCheckinInput(nextSave(w.model))).toEqual({ note: "A + more", expectedVersion: 1 });

    const newer = typing().load(day(stored("theirs", 2))).confirm(stored("A"));
    expect(newer.model).toMatchObject({ note: "A + more", notice: { kind: "conflict" } });
    expect(storedNoteBeside(newer.model)?.note).toBe("theirs");

    const nextDay = typing().load(day(null, NEXT_DAY)).confirm(stored("A"));
    expect(nextDay.state).toBe("open");
    expect(nextDay.model).toMatchObject({ note: "A + more", notice: { kind: "new-day", outcome: "saved" } });
  });

  it("a prefilled note cleared to nothing, and spaces, are typed text", () => {
    const cleared = new Window(day(stored("v1"))).amend().type("");
    expect(mustStayOpen(cleared.model)).toBe(true);
    cleared.load(day(stored("v2", 2)));
    expect(cleared.model).toMatchObject({ note: "", editing: true, notice: { kind: "conflict" } });
    expect(storedNoteBeside(cleared.model)?.note).toBe("v2");
    const spaces = new Window(day(null, DAY, true)).type("   ").load(day(null, DAY, false));
    expect(mustStayOpen(spaces.model)).toBe(true);
    expect(spaces.load(day(stored("theirs"))).model).toMatchObject({ note: "   ", editing: true });
    expect(spaces.load(day(null, NEXT_DAY)).model.note).toBe("   ");
  });

  it("a confirmed save keeps a newer check-in that was loaded meanwhile", () => {
    const w = new Window(day()).type("note").send().load(day(stored("phone", 2)));
    w.confirm(stored("note"));
    expect(w.state).toBe("amended");
    expect(w.model.today?.checkin?.note).toBe("phone");
  });
});

describe("R2: an unknown outcome", () => {
  it("names the button that is shown", () => {
    const submit = new Window(day()).type("A").send().fail(LOST);
    expect(submit.message).toContain("may already be saved");
    expect(submit.message).toContain("choose Submit check-in to try again.");
    expect(saveButtonLabel(submit.model)).toBe("Submit check-in");
    expect(noticeAttribute(submit.model.notice!)).toBe("form");
    const amend = new Window(day(stored("v1"))).amend().type("A").send().fail(LOST);
    expect(amend.message).toContain("choose Save amendment to try again, or cancel.");
    expect(saveButtonLabel(amend.model)).toBe("Save amendment");
    expect(new Window(day()).type("A").send().fail(REFUSED).message).toContain("could not be saved");
  });

  it("the exact stored note is this window's own save: receipt, no message", () => {
    const submit = new Window(day()).type("A").send().fail(LOST).load(day(stored("A")));
    expect(submit.state).toBe("submitted");
    expect(submit.model).toMatchObject({ notice: null, focus: { on: "receipt" } });
    const amend = new Window(day(stored("v1"))).amend().type("A").send().fail(LOST).load(day(stored("A", 2)));
    expect(amend.state).toBe("amended");
    expect(amend.model).toMatchObject({ note: "", editing: false, notice: null, focus: { on: "receipt" } });
    const empty = new Window(day()).send().fail(LOST).load(day(stored("")));
    expect(empty.state).toBe("submitted");
    expect(empty.model.notice).toBeNull();
  });

  it("a 4xx proves nothing was stored: the same note from another window is not taken for its own", () => {
    for (const note of ["Done", ""]) {
      const w = new Window(day()).type(note).send().refusedAsMoved(day(stored(note)));
      expect(w.state, note).toBe("amending");
      expect(w.message, note).toContain("another window");
    }
    const amend = new Window(day(stored("v1"))).amend().type("Done").send().refusedAsMoved(day(stored("Done", 2)));
    expect(amend.model).toMatchObject({ note: "Done", notice: { kind: "conflict" } });

    const edited = new Window(day()).type("A").send().fail(REFUSED).type("B").send().refusedAsMoved(day(stored("A")));
    expect(edited.model).toMatchObject({ note: "B", notice: { kind: "already-submitted" } });
    expect(storedNoteBeside(edited.model)?.note).toBe("A");
    // The API replays a stored save by its key first, so a 409 on the retry clears the lost attempt too.
    const retried = new Window(day()).type("A").send().fail(LOST).send().refusedAsMoved(day(stored("A")));
    expect(retried.model).toMatchObject({ note: "A", notice: { kind: "already-submitted" } });
  });

  it("a 5xx may follow a commit, and a 429 on the retry says nothing about the lost attempt", () => {
    expect(new Window(day()).type("A").send().fail(SERVER_ERROR).load(day(stored("A"))).state).toBe("submitted");
    const retried = new Window(day()).type("A").send().fail(LOST).send().fail(REFUSED).load(day(stored("A")));
    expect(retried.state).toBe("submitted");
  });

  it("another version, note or check-in id is not its own save", () => {
    const lost = () => new Window(day(stored("v1"))).amend().type("A").send().fail(LOST);
    for (const other of [stored("A", 3), stored("A ", 2), { ...stored("A", 2), id: "ci-other" }]) {
      expect(lost().load(day(other)).model.notice).toEqual({ kind: "conflict" });
    }
    const submit = new Window(day()).type("A").send().fail(LOST).load(day(stored("A", 2)));
    expect(submit.model).toMatchObject({ note: "A", notice: { kind: "already-submitted" } });
  });

  it("finding 3: text edited since becomes an amendment of the own saved version, without a message", () => {
    const w = new Window(day()).type("sent A").send().fail(LOST).type("sent A plus more").load(day(stored("sent A")));
    expect(w.state).toBe("amending");
    expect(w.model).toMatchObject({ note: "sent A plus more", notice: null });
    expect(putCheckinInput(nextSave(w.model))).toEqual({ note: "sent A plus more", expectedVersion: 1 });

    const amend = new Window(day(stored("v1"))).amend().type("v2").send().fail(LOST).type("v2+").load(day(stored("v2", 2)));
    expect(amend.model).toMatchObject({ note: "v2+", editing: true, notice: null });
    expect(putCheckinInput(nextSave(amend.model))).toEqual({ note: "v2+", expectedVersion: 2 });
  });

  it("a field emptied or reverted after a save counts as untouched", () => {
    const emptied = () => new Window(day()).type("bad").send().fail({ kind: "field", message: "No." }).type("");
    expect(mustStayOpen(emptied().model)).toBe(false);
    expect(emptied().load(day(stored("theirs"))).state).toBe("submitted");
    expect(new Window(day()).type("A").send().fail(LOST).type("").load(day(stored("A"))).state).toBe("submitted");

    const reverted = () => new Window(day(stored("v1"))).amend().type("Typo").send().fail(REFUSED).type("v1");
    expect(reverted().load(day(stored("v2", 2))).model).toMatchObject({ note: "v2", notice: { kind: "updated" } });
    expect(reverted().load(day(null, NEXT_DAY)).model).toMatchObject({ note: "", notice: null });
  });

  it("a background load never takes focus from outside the card; the end of a save may", () => {
    const lost = () => new Window(day()).type("A").send().fail(LOST);
    const outside = lost().load(day(stored("A")), false);
    expect(outside.state).toBe("submitted");
    expect(outside.model.focus).toBeNull();
    expect(lost().load(day(stored("A")), true).model.focus).toEqual({ on: "receipt" });
    const ended = new Window(day()).type("A").send().load(day(stored("A")), false).fail(LOST);
    expect(ended.model.focus).toEqual({ on: "receipt" });
  });

  it("waits for the outcome when the check-in is loaded before the save returned", () => {
    const w = new Window(day()).type("A").send().load(day(stored("A")));
    expect(w.state).toBe("open");
    expect(w.model).toMatchObject({ busy: "saving", notice: null, note: "A" });
    w.fail(LOST);
    expect(w.state).toBe("submitted");
    expect(w.model).toMatchObject({ busy: null, notice: null });
  });
});

describe("R3: another window's check-in", () => {
  it("keeps typed text beside the labelled stored note, for a submit and for an amendment", () => {
    const submit = new Window(day()).type("mine").load(day(stored("theirs")));
    expect(submit.state).toBe("amending");
    expect(submit.model).toMatchObject({ note: "mine", notice: { kind: "already-submitted" } });
    expect(submit.message).toContain("another window");
    expect(storedNoteBeside(submit.model)).toEqual({ label: "Saved in another window", note: "theirs" });

    const amend = new Window(day(stored("v1"))).amend().type("mine").load(day(stored("theirs", 2)));
    expect(amend.model).toMatchObject({ note: "mine", notice: { kind: "conflict" } });
    expect(amend.message).toContain("another window");
    expect(storedNoteBeside(amend.model)?.note).toBe("theirs");
    // A third version still finds the typed text.
    expect(amend.load(day(stored("theirs again", 3))).model.note).toBe("mine");
  });

  it("text equal to the other window's note is still typed text", () => {
    const w = new Window(day()).type("same").load(day(stored("same")));
    expect(w.state).toBe("amending");
    expect(w.model).toMatchObject({ note: "same", notice: { kind: "already-submitted" } });
    w.load(day(stored("theirs", 2)));
    expect(w.model).toMatchObject({ note: "same", notice: { kind: "conflict" } });
  });

  it("finding 4: an untouched amend form shows the newest note, so an old text cannot overwrite it", () => {
    const refetched = new Window(day(stored("v1"))).amend().load(day(stored("v2", 2)));
    const refused = new Window(day(stored("v1"))).amend().send().refusedAsMoved(day(stored("v2", 2)));
    for (const w of [refetched, refused]) {
      expect(w.model).toMatchObject({ note: "v2", editing: true, busy: null });
      expect(w.message).toContain("updated in another window");
      expect(putCheckinInput(nextSave(w.model))).toEqual({ note: "v2", expectedVersion: 2 });
      // Still untouched for the next version, and no duplicate of the field.
      expect(storedNoteBeside(w.model)).toBeNull();
      expect(w.load(day(stored("v3", 3))).model.note).toBe("v3");
    }
  });

  it("an untouched submit form gives way to the submitted view; a pending or refused save is answered", () => {
    expect(new Window(day()).load(day(stored("theirs"))).state).toBe("submitted");
    for (const w of [
      new Window(day()).send().fail(LOST).load(day(stored("theirs"))),
      new Window(day()).send().fail(REFUSED).load(day(stored("theirs"))),
      new Window(day()).send().refusedAsMoved(null).load(day(stored("theirs"))),
      new Window(day()).send().load(day(stored("theirs"))).fail(REFUSED),
      new Window(day()).send().refusedAsMoved(day(stored("theirs"))),
    ]) {
      expect(w.state).toBe("amending");
      expect(w.model.note).toBe("theirs");
      expect(w.message).toContain("another window");
    }
  });

  it("the submitted view just follows the newest version", () => {
    const w = new Window(day(stored("v1"))).load(day(stored("v2", 2)));
    expect(w.state).toBe("amended");
    expect(w.model.notice).toBeNull();
  });

  it("a 409 whose reload shows nothing new is a refusal", () => {
    const w = new Window(day()).type("mine").send().refusedAsMoved(day());
    expect(w.model).toMatchObject({ note: "mine", busy: null, notice: { kind: "refused" } });
    const amend = new Window(day(stored("v1"))).amend().type("mine").send().refusedAsMoved(day(stored("v1")));
    expect(amend.model).toMatchObject({ note: "mine", editing: true, busy: null, notice: { kind: "refused" } });
  });
});

describe("R4: every sent save of the day is remembered", () => {
  it("finding 5: lost A, then edited B refused because A is stored, blames no other window", () => {
    const w = new Window(day()).type("A").send().fail(LOST).type("B").send().refusedAsMoved(day(stored("A")));
    expect(w.model).toMatchObject({ note: "B", editing: true, notice: { kind: "earlier-saved" } });
    expect(w.message).not.toContain("another window");
    expect(w.message).toContain("not saved yet");
    expect(putCheckinInput(nextSave(w.model))).toEqual({ note: "B", expectedVersion: 1 });
  });

  it("holds when B was lost or rate limited, and for amendments", () => {
    // Only the refusal still waits for an answer.
    for (const [failure, notice] of [[LOST, null], [REFUSED, { kind: "earlier-saved" }]] as const) {
      const w = new Window(day()).type("A").send().fail(LOST).type("B").send().fail(failure).load(day(stored("A")));
      expect(w.model).toMatchObject({ note: "B", editing: true, notice });
    }
    const amend = new Window(day(stored("v1"))).amend().type("A").send().fail(LOST).type("B").send();
    amend.refusedAsMoved(day(stored("A", 2)));
    expect(amend.model).toMatchObject({ note: "B", editing: true, notice: { kind: "earlier-saved" } });
    expect(putCheckinInput(nextSave(amend.model))).toEqual({ note: "B", expectedVersion: 2 });
  });

  it("still names another window when neither A nor B is what is stored", () => {
    const w = new Window(day()).type("A").send().fail(LOST).type("B").send().refusedAsMoved(day(stored("C")));
    expect(w.model).toMatchObject({ note: "B", editing: true, notice: { kind: "already-submitted" } });
    expect(w.message).toContain("another window");
    expect(storedNoteBeside(w.model)?.note).toBe("C");
  });

  it("text sent and refused is kept beside the own earlier save, also when it equals the prefill", () => {
    const submit = new Window(day()).type("A").send().fail(LOST).type("").send().refusedAsMoved(day(stored("A")));
    expect(submit.model).toMatchObject({ note: "", filled: "A", editing: true, notice: { kind: "earlier-saved" } });
    const amend = new Window(day(stored("A"))).amend().type("B").send().fail(LOST).type("A").send();
    amend.refusedAsMoved(day(stored("B", 2)));
    expect(amend.model).toMatchObject({ note: "A", filled: "B", editing: true, notice: { kind: "earlier-saved" } });
    expect(mustStayOpen(amend.model)).toBe(true);
  });

  it("a refusal settled before the own earlier save is found is still answered, in both forms", () => {
    const refusals: [string, (w: Window) => Window][] = [
      ["429", (w) => w.fail(REFUSED)],
      ["409 and a failed reload", (w) => w.refusedAsMoved(null)],
    ];
    for (const [name, refuse] of refusals) {
      const submit = refuse(new Window(day()).type("A").send().fail(LOST).type("").send()).load(day(stored("A")));
      expect(submit.state, name).toBe("amending");
      expect(submit.model, name).toMatchObject({ note: "", filled: "A", notice: { kind: "earlier-saved" } });
      const amend = new Window(day(stored("A"))).amend().type("B").send().fail(LOST);
      refuse(amend.type("A").send()).load(day(stored("B", 2)));
      expect(amend.model, name).toMatchObject({ note: "A", filled: "B", editing: true, notice: { kind: "earlier-saved" } });
    }
  });

  it("still recognizes a lost amendment after Cancel and a new Amend", () => {
    const w = new Window(day(stored("v1"))).amend().type("A").send().fail(LOST).do({ type: "canceled" }).amend();
    w.load(day(stored("A", 2)));
    expect(w.model).toMatchObject({ note: "A", editing: true, notice: null });
  });
});

describe("R5: a new WIB day", () => {
  it("finding 1: an amendment refused after midnight keeps its text as today's submit", () => {
    const w = new Window(day(stored("yesterday"))).amend().type("typed late").send();
    w.refusedAsMoved(day(null, NEXT_DAY));
    expect(w.state).toBe("open");
    expect(w.model).toMatchObject({ note: "typed late", busy: null });
    expect(mustStayOpen(w.model)).toBe(true);
    expect(w.message).toBe(
      "Your note for Dec 27, 2026 could not be saved. A new WIB day has started. Your note is kept: choose Submit check-in to use it for today.",
    );
    expect(putCheckinInput(nextSave(w.model))).toEqual({ note: "typed late" });
  });

  it("finding 2: a draft becomes an amendment of today's check-in, with today's note visible", () => {
    const idle = new Window(day()).type("draft").load(day(stored("phone", 1, NEXT_DAY)));
    const failed = new Window(day()).type("draft").send().load(day(stored("phone", 1, NEXT_DAY))).fail(REFUSED);
    for (const w of [idle, failed]) {
      expect(w.state).toBe("amending");
      expect(w.model.note).toBe("draft");
      expect(w.message).toContain("A new WIB day has started, and today already has a check-in.");
      expect(w.message).toContain("Save amendment");
      expect(storedNoteBeside(w.model)).toEqual({ label: "Today's saved note", note: "phone" });
    }
  });

  it("finding 6: a save in flight across the day change reports its outcome", () => {
    const sent = (note: string) => new Window(day()).type(note).send().load(day(null, NEXT_DAY));
    expect(sent("A").fail(LOST).message).toContain("your note for Dec 27, 2026 may already be saved. A new WIB day");
    expect(sent("A").fail(REFUSED).message).toContain("Your note for Dec 27, 2026 could not be saved. A new WIB day");
    expect(sent("").fail(LOST).message).toContain("may already be saved. A new WIB day has started.");
    const ok = sent("A").confirm(stored("A"));
    expect(ok.message).toBe("Your note for Dec 27, 2026 was saved. A new WIB day has started.");
    expect(ok.model).toMatchObject({ note: "", focus: null });
    // Without text or a save to repeat, the message does not lock the card open.
    expect(ok.model.expanded).toBe(true);
    expect(mustStayOpen(ok.model)).toBe(false);
  });

  it("finding 7: yesterday's prefilled note does not carry over", () => {
    const open = new Window(day(stored("yesterday"))).amend().load(day(null, NEXT_DAY));
    expect(open.state).toBe("open");
    expect(open.model).toMatchObject({ note: "", notice: null, expanded: null });
    const submitted = new Window(day(stored("yesterday"))).amend().load(day(stored("today", 1, NEXT_DAY)));
    expect(submitted.state).toBe("submitted");
  });

  it("yesterday's messages and stored note go; typed text stays", () => {
    const w = new Window(day()).type("mine").load(day(stored("theirs"))).load(day(null, NEXT_DAY));
    expect(w.model).toMatchObject({ note: "mine", editing: false, notice: { kind: "new-day", outcome: null } });
    expect(storedNoteBeside(w.model)).toBeNull();
    // Clearing the kept draft unlocks the card again.
    expect(mustStayOpen(w.type("").model)).toBe(false);
  });

  it("finding 6: today's check-in from elsewhere stays when yesterday's save ends", () => {
    const phone = day(stored("phone", 1, NEXT_DAY));
    const sent = () => new Window(day()).type("A").send().load(phone);
    const ends = [
      { w: sent().confirm(stored("A")), outcome: "saved", note: "phone", noteKept: false },
      { w: sent().fail(LOST), outcome: "lost", note: "A", noteKept: true },
      { w: sent().refusedAsMoved(phone), outcome: "refused", note: "A", noteKept: true },
    ];
    for (const { w, outcome, note, noteKept } of ends) {
      expect(w.state, outcome).toBe("amending");
      expect(w.model.today, outcome).toEqual(phone);
      expect(w.model, outcome).toMatchObject({ note, notice: { kind: "new-day", outcome, noteKept } });
      expect(storedNoteBeside(w.model)?.note, outcome).toBe(noteKept ? "phone" : undefined);
    }
  });

  it("yesterday's lost save is not taken for the same note another device stores today", () => {
    const w = new Window(day()).type("A").send().fail(LOST).load(day(null, NEXT_DAY));
    expect(w.model.notice).toMatchObject({ kind: "new-day", outcome: null });
    w.load(day(stored("A", 1, NEXT_DAY)));
    expect(w.model).toMatchObject({ note: "A", editing: true, notice: { kind: "already-submitted" } });
  });

  it("a message from yesterday goes when nothing was typed, whatever it was", () => {
    for (const failure of [LOST, REFUSED, { kind: "field", message: "No." } as const]) {
      const w = new Window(day()).send().fail(failure).load(day(null, NEXT_DAY));
      expect(w.model, failure.kind).toMatchObject({ note: "", notice: null });
    }
  });

  it("a retry after midnight reloads today: the note stays as a new intent with a new key", () => {
    const retried = () => new Window(day()).type("A").send().fail(LOST).send();
    const w = retried();
    const { key } = w.lastSent;
    w.keyWasUsed(day(null, NEXT_DAY));
    expect(w.state).toBe("open");
    expect(w.model).toMatchObject({ note: "A", busy: null, notice: { kind: "new-day", outcome: "lost", noteKept: true } });
    expect(nextSave(w.model, () => "fresh")).toMatchObject({ wibDate: NEXT_DAY, key: "fresh", note: "A" });
    // Without a reload the outcome is still only unknown.
    expect(retried().keyWasUsed(null).model).toMatchObject({ note: "A", notice: { kind: "lost" } });
    // An ordinary lost response stays idle on the same key.
    const lost = retried().fail(LOST);
    expect(lost.model.busy).toBeNull();
    expect(nextSave(lost.model).key).toBe(key);
  });

  it("a save sent for yesterday but stored today shows today's receipt", () => {
    const w = new Window(day()).type("A").send().confirm(stored("A", 1, NEXT_DAY));
    expect(w.state).toBe("submitted");
    expect(w.model).toMatchObject({ note: "", notice: null, focus: { on: "receipt" } });
    expect(w.model.today?.wibDate).toBe(NEXT_DAY);
  });

  it("yesterday's task list does not stand beside today's receipt", () => {
    const change = {
      task: { id: "t-1", title: "Yesterday's change" },
      project: { id: "p-1", name: "Synthetic" },
      toStatus: "done" as const,
      changedAt: `${DAY}T09:00:00Z`,
    };
    const yesterday = { ...day(), autoList: [change], autoListTruncated: true };
    const w = new Window(yesterday).type("A").send().confirm(stored("A", 1, NEXT_DAY));
    expect(w.model.today).toMatchObject({ wibDate: NEXT_DAY, autoList: [], autoListTruncated: false });
    const sameDay = new Window(yesterday).type("A").send().confirm(stored("A"));
    expect(sameDay.model.today?.autoList).toEqual([change]);
  });

  it("opens again for the prompt or the new day after the user hid it", () => {
    const hidden = () => new Window(day()).do({ type: "toggled", expanded: false });
    expect(hidden().load(day()).model.expanded).toBe(false);
    expect(hidden().load(day(null, DAY, true)).model.expanded).toBeNull();
    expect(hidden().load(day(null, NEXT_DAY)).model.expanded).toBeNull();
  });
});

describe("event orders around a save in flight", () => {
  const theirs = day(stored("theirs"));
  const ownA = day(stored("A"));
  const lostAThenSentB = () => new Window(day()).type("A").send().fail(LOST).type("B").send();
  it.each<[string, () => Window, Partial<CheckinModel>]>([
    [
      "another check-in loads, then the save is lost",
      () => new Window(day()).type("mine").send().load(theirs).fail(LOST),
      { note: "mine", editing: true, notice: { kind: "already-submitted" } },
    ],
    [
      "another check-in loads, then the save is refused",
      () => new Window(day()).type("mine").send().load(theirs).fail(REFUSED),
      { note: "mine", editing: true, notice: { kind: "already-submitted" } },
    ],
    [
      "another version loads, then the amendment is lost",
      () => new Window(day(stored("v1"))).amend().type("mine").send().load(day(stored("v2", 2))).fail(LOST),
      { note: "mine", editing: true, notice: { kind: "conflict" } },
    ],
    [
      "lost A loads while B runs, then B gets 409",
      () => lostAThenSentB().load(ownA).refusedAsMoved(day(stored("A"))),
      { note: "B", editing: true, notice: { kind: "earlier-saved" } },
    ],
    [
      "lost A loads while B runs, then B is lost",
      () => lostAThenSentB().load(ownA).fail(LOST),
      { note: "B", editing: true, notice: { kind: "earlier-saved" } },
    ],
    [
      "409 on an untouched amendment, text typed during the reload",
      () => {
        const w = new Window(day(stored("v1"))).amend().send().fail(MOVED).type("typed meanwhile");
        return w.do({ type: "reloaded", today: day(stored("v2", 2)), outcome: "refused" });
      },
      { note: "typed meanwhile", editing: true, notice: { kind: "conflict" } },
    ],
    [
      "409 on a submit, then the reload fails",
      () => new Window(day()).type("mine").send().refusedAsMoved(null),
      { note: "mine", editing: false, notice: { kind: "reload-failed" } },
    ],
    [
      "409 on a submit, the reload fails, but the check-in was loaded before",
      () => new Window(day()).type("mine").send().load(theirs).refusedAsMoved(null),
      { note: "mine", editing: true, notice: { kind: "already-submitted" } },
    ],
  ])("%s", (_name, run, expected) => {
    expect(run().model).toMatchObject({ ...expected, busy: null, incoming: null });
  });
});

describe("R6: one Idempotency-Key per intent", () => {
  it("keeps the key after an unknown outcome, a refusal and an edit that was undone", () => {
    const w = new Window(day()).type("A").send().fail(LOST);
    const first = w.lastSent.key;
    expect(w.send().fail(REFUSED).model.sent).toHaveLength(1);
    w.type("B").send().fail(REFUSED);
    expect(w.lastSent.key).not.toBe(first);
    expect(nextSave(w.type("A").model).key).toBe(first);
  });

  it("changes the key with the version and with the day", () => {
    const w = new Window(day()).type("A").send().fail(LOST);
    const first = w.lastSent.key;
    const newDay = new Window(day()).type("A").send().fail(LOST).load(day(null, NEXT_DAY));
    expect(newDay.model.note).toBe("A");
    expect(nextSave(newDay.model, () => "fresh").key).toBe("fresh");
    w.load(day(stored("theirs")));
    expect(nextSave(w.model, () => "fresh")).toMatchObject({ key: "fresh", expectedVersion: 1, note: "A" });
    expect(first).toBe("key-1");
    const amend = new Window(day(stored("v1"))).amend().type("A").send().fail(LOST).load(day(stored("v2", 2)));
    expect(nextSave(amend.model, () => "fresh")).toMatchObject({ key: "fresh", expectedVersion: 2, note: "A" });
  });
});

describe("R7: the model is stable", () => {
  it("ignores a load it already holds, so an effect cannot loop", () => {
    const today = day(stored("v1"));
    const model = initCheckin(today);
    expect(checkinReducer(model, { type: "loaded", today, focusInCard: false })).toBe(model);
  });

  it("a load older than what is known never moves the card back", () => {
    const v2 = () => new Window(day(stored("v1"))).amend().type("v2").send().confirm(stored("v2", 2));
    for (const [name, older] of [
      ["no check-in", day()],
      ["a lower version", day(stored("v1"))],
      ["an earlier day", day(stored("other", 5, "2026-12-26"))],
    ] as const) {
      const idle = v2();
      const { model } = idle;
      expect(idle.load(older).model, name).toEqual(model);

      // The same stale load read while an amendment runs, then lost: message, version and key stay.
      const w = v2().amend().type("C").send();
      const { key } = w.lastSent;
      w.load(older).fail(LOST);
      expect(w.model, name).toMatchObject({ note: "C", editing: true, notice: { kind: "lost" } });
      expect(nextSave(w.model), name).toMatchObject({ key, expectedVersion: 2 });
      expect(v2().amend().type("C").send().refusedAsMoved(older).model.today?.checkin?.version, name).toBe(2);
    }
    // Of two loads held during a save the newer one counts.
    const held = new Window(day()).type("A").send().load(day(stored("theirs"))).load(day()).fail(LOST);
    expect(held.model.notice).toEqual({ kind: "already-submitted" });
  });

  it("the query cache takes a confirmed check-in only over an older one", () => {
    expect(withConfirmedCheckin(day(null, DAY, true), stored("A"))).toEqual(day(stored("A")));
    for (const newer of [day(stored("theirs", 2)), day(null, NEXT_DAY)]) {
      expect(withConfirmedCheckin(newer, stored("A"))).toBe(newer);
    }
  });

  it("an equal load in a new object changes nothing, in every state of the form", () => {
    const v1 = () => day(stored("v1"));
    const states: Record<string, [Window, CheckinTodayResponse]> = {
      submitted: [new Window(v1()), v1()],
      typed: [new Window(v1()).amend().type("mine"), v1()],
      lost: [new Window(v1()).amend().type("mine").send().fail(LOST), v1()],
      conflict: [new Window(day()).type("mine").load(v1()), v1()],
      "new day": [new Window(day()).type("mine").load(day(null, NEXT_DAY)), day(null, NEXT_DAY)],
      receipt: [new Window(day()).type("v1").send().confirm(stored("v1")), v1()],
    };
    for (const [name, [w, equal]] of Object.entries(states)) {
      const before = w.model;
      expect(w.load(equal, false).model, name).toEqual(before);
      // Focus moves once per request object, so a refetch never moves it again.
      expect(w.model.focus, name).toBe(before.focus);
    }
  });

  it("one rule for focus a load takes away: the receipt, else the toggle, else the note field", () => {
    const submit = (promptOpen = false) => new Window(day(null, DAY, promptOpen));
    const view = () => new Window(day(stored("v1")));
    const nextDay = day(null, NEXT_DAY);
    const cases: [string, Window, CheckinTodayResponse, "receipt" | "toggle" | "note"][] = [
      ["another check-in closes the submit form", submit(), day(stored("theirs")), "receipt"],
      ["the prompt ends", submit(true), day(), "toggle"],
      ["new day under a submit form", submit(), nextDay, "toggle"],
      ["new day under an untouched amend form", view().amend(), nextDay, "toggle"],
      ["new day under a typed amend form (Cancel goes, the toggle is disabled)", view().amend().type("mine"), nextDay, "note"],
      ["new day under the submitted view", view(), nextDay, "toggle"],
      ["new day with a check-in under the submitted view", view(), day(stored("today", 1, NEXT_DAY)), "receipt"],
    ];
    for (const [name, w, today, on] of cases) {
      const before = w.model;
      expect(checkinReducer(before, { type: "loaded", today, focusInCard: true }).focus, name).toEqual({ on, ifLost: true });
      expect(checkinReducer(before, { type: "loaded", today, focusInCard: false }).focus, name).toBe(before.focus);
    }
  });

  it("a request to move focus is not repeated by later events", () => {
    const w = new Window(day()).type("A").send().confirm(stored("A"));
    const { focus } = w.model;
    w.do({ type: "toggled", expanded: true }).load(day(stored("theirs", 2)), false);
    expect(w.model.focus).toBe(focus);
  });

  it("starts loading or failed without data, then takes the first load", () => {
    const model = initCheckin(undefined);
    expect(checkinCardState(model, false)).toBe("loading");
    expect(checkinCardState(model, true)).toBe("error");
    expect(checkinCardState(checkinReducer(model, { type: "loaded", today: day(), focusInCard: false }), false)).toBe("open");
  });

  it("the updated message goes once the refilled field is edited", () => {
    const w = new Window(day(stored("v1"))).amend().load(day(stored("v2", 2)));
    expect(w.model.notice).toEqual({ kind: "updated" });
    expect(w.type("v2 and mine").model.notice).toBeNull();
  });

  it("a field message goes when the note is edited; other messages stay", () => {
    const w = new Window(day()).type("A").do({ type: "invalid", message: "Check the note." });
    expect(w.message).toBe("Check the note.");
    expect(w.type("B").model.notice).toBeNull();
    expect(w.send().fail(REFUSED).type("C").model.notice).toEqual({ kind: "refused" });
  });
});
