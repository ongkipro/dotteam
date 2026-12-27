import { CHECKIN_NOTE_MAX_LENGTH, checkinNoteSchema, type CheckinTodayResponse } from "@dotteam/shared/contracts/updates";
import { Link } from "@tanstack/react-router";
import { ClipboardCheck } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { DataState } from "@/components/data-state/data-state";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { usePutTodayCheckin, useTodayCheckin } from "../../api/updates";
import { formatCalendarDate } from "../../lib/format";
import {
  CHECKIN_ALREADY_SUBMITTED_MESSAGE,
  CHECKIN_RELOAD_FAILED_MESSAGE,
  checkinCardState,
  checkinFailure,
  CheckinKeys,
  checkinReceipt,
  formatWibTime,
  notYetCheckedInTaskIds,
  putCheckinInput,
  type CheckinFailure,
} from "./checkin-logic";

// The daily check-in card on My Work (`ui.daily-checkin`, TASK-071,
// `B02-L2-16`, DEC-022): today's auto list (tasks whose status changed today)
// as read-only links that open the task drawer (the five most recent first,
// the rest behind "Show all task changes"), an optional note, and Submit
// or Amend. From 16:30 WIB on weekdays, before a check-in, the server opens
// the prompt and the card carries the My Work blue border and a prompt line.
// Once submitted it reads "Checked in at HH:mm WIB". No task list is ever
// typed, no count or score is shown, and nothing changes until the API
// confirms.

/** Touch target below 768 px, the contract's 36 px from `md`. */
const ACTION_BUTTON_CLASS = "h-11 md:h-9";

/** Most recent auto-list entries shown before "Show all task changes", so the card stays short. */
const AUTO_LIST_PREVIEW = 5;

function AutoList({ today }: { today: CheckinTodayResponse }) {
  const headingId = useId();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const pending = notYetCheckedInTaskIds(today);
  const collapsible = today.autoList.length > AUTO_LIST_PREVIEW;
  const shown = collapsible && !expanded ? today.autoList.slice(0, AUTO_LIST_PREVIEW) : today.autoList;
  return (
    <div className="flex flex-col gap-1">
      <h3 id={headingId} className="text-sm font-medium text-foreground">
        Today's task changes
      </h3>
      {today.autoList.length === 0 ? (
        <p data-slot="checkin-auto-list-empty" className="text-sm text-text-secondary">
          No task changes yet today. Tasks you start, submit or finish are listed here.
        </p>
      ) : (
        <ul id={listId} aria-labelledby={headingId} data-slot="checkin-auto-list" className="flex flex-col">
          {shown.map((entry) => (
            <li
              key={entry.task.id}
              data-slot="checkin-auto-item"
              data-task-id={entry.task.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm"
            >
              <Link
                to="/app/work"
                search={{ task: entry.task.id }}
                resetScroll={false}
                className="inline-flex min-h-11 items-center rounded-sm font-medium break-words text-foreground underline-offset-4 [overflow-wrap:anywhere] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:min-h-9"
              >
                {entry.task.title}
              </Link>
              <span className="text-text-secondary [overflow-wrap:anywhere]">{entry.project.name}</span>
              <TaskStatusLabel status={entry.toStatus} />
              <time dateTime={entry.changedAt} className="text-text-secondary tabular-nums">
                {formatWibTime(entry.changedAt)}
              </time>
              {pending.has(entry.task.id) ? (
                <span data-slot="checkin-not-included" className="text-text-secondary">
                  Not in your check-in yet
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {collapsible ? (
        <Button
          type="button"
          variant="link"
          aria-expanded={expanded}
          aria-controls={listId}
          className="h-11 self-start px-0 md:h-9"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show fewer task changes" : "Show all task changes"}
        </Button>
      ) : null}
      {today.autoListTruncated && shown.length === today.autoList.length ? (
        <p className="text-sm text-text-secondary">Only the most recent changes are listed.</p>
      ) : null}
    </div>
  );
}

/** A refused submit or amend carried into the reloaded form: the typed note and why. */
interface CarriedDraft {
  note: string;
  failure: CheckinFailure;
}

function CheckinForm({
  session,
  today,
  initialNote,
  initialFailure,
  focusOnMount,
  onDraftChange,
  onFailureChange,
  onBusyChange,
  onDone,
  onRefused,
  onCancel,
}: {
  session: number;
  today: CheckinTodayResponse;
  initialNote: string;
  initialFailure: CheckinFailure | null;
  focusOnMount: boolean;
  /** Reports whether the typed note differs from the stored/initial note so the card stays open and preserves drafts. */
  onDraftChange?: (session: number, dirty: boolean, note: string) => void;
  /** Reports whether a validation or server refusal is shown so the card never hides it. */
  onFailureChange?: (session: number, hasFailure: boolean) => void;
  /** Reports whether a save or reload is in flight so a failure is always shown. */
  onBusyChange?: (session: number, busy: boolean) => void;
  /** The API confirmed the submit or amend. */
  onDone: () => void;
  /**
   * The stored check-in moved on (another window, a new WIB day): reload
   * today, keep the note. Settles once the reload did; `false` when it failed.
   */
  onRefused: (draft: CarriedDraft) => Promise<boolean>;
  /** Back to the submitted view; `null` while nothing is submitted. */
  onCancel: (() => void) | null;
}) {
  const put = usePutTodayCheckin();
  const keys = useRef(new CheckinKeys());
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState(initialNote);
  const [failure, setFailure] = useState<CheckinFailure | null>(initialFailure);
  /** A refused save is reloading today's check-in: nothing may be sent against the stale one. */
  const [reloading, setReloading] = useState(false);
  const busy = put.isPending || reloading;
  const noteId = useId();
  const hintId = useId();
  const errorId = useId();
  const amending = today.checkin !== null;

  useEffect(() => {
    if (focusOnMount) noteRef.current?.focus();
  }, [focusOnMount]);

  useEffect(() => {
    onDraftChange?.(session, amending ? note !== initialNote : note.trim() !== "", note);
  }, [session, note, initialNote, amending, onDraftChange]);

  useEffect(() => {
    onFailureChange?.(session, failure !== null);
  }, [session, failure, onFailureChange]);

  useEffect(() => {
    onBusyChange?.(session, busy);
  }, [session, busy, onBusyChange]);

  useEffect(() => {
    return () => {
      onDraftChange?.(session, false, "");
      onFailureChange?.(session, false);
      onBusyChange?.(session, false);
    };
  }, [session, onDraftChange, onFailureChange, onBusyChange]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const parsed = checkinNoteSchema.safeParse(note);
    if (!parsed.success) {
      setFailure({ kind: "field", message: parsed.error.issues[0]?.message ?? "Check the note." });
      return;
    }
    const input = putCheckinInput(note, today.checkin);
    setFailure(null);
    try {
      await put.mutateAsync({ input, idempotencyKey: keys.current.keyFor(input) });
      keys.current.succeeded();
      onDone();
    } catch (error) {
      const next = checkinFailure(error);
      if (next.kind === "field" || next.kind === "form") {
        setFailure(next);
        return;
      }
      // The stored check-in moved on: this body's key is spent. The form
      // stays disabled until today is reloaded, then the card remounts it
      // against the fresh check-in with the note carried over.
      keys.current.succeeded();
      setReloading(true);
      const reloaded = await onRefused({ note, failure: next });
      if (!reloaded) {
        setReloading(false);
        setFailure({ kind: "form", message: CHECKIN_RELOAD_FAILED_MESSAGE });
      }
    }
  }

  const fieldFailure = failure?.kind === "field";
  return (
    <form
      noValidate
      onSubmit={(event) => void submit(event)}
      data-slot="checkin-form"
      data-checkin-failure={failure?.kind}
      data-checkin-reloading={reloading ? "true" : undefined}
      className="flex flex-col gap-2"
    >
      <Label htmlFor={noteId}>Note (optional)</Label>
      <Textarea
        ref={noteRef}
        id={noteId}
        name="note"
        value={note}
        maxLength={CHECKIN_NOTE_MAX_LENGTH}
        disabled={busy}
        aria-invalid={fieldFailure ? true : undefined}
        aria-describedby={fieldFailure ? `${hintId} ${errorId}` : hintId}
        onChange={(event) => {
          setNote(event.target.value);
          if (fieldFailure) setFailure(null);
        }}
        className="min-h-16"
      />
      <p id={hintId} className="text-sm text-text-secondary">
        Today's task changes are included automatically. Add anything they do not show, up to {CHECKIN_NOTE_MAX_LENGTH}{" "}
        characters.
      </p>
      {failure !== null ? (
        <p id={errorId} role="alert" data-slot="checkin-error" className="text-sm text-danger-text">
          {failure.message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button type="submit" className={ACTION_BUTTON_CLASS} disabled={busy}>
          {reloading ? "Reloading…" : put.isPending ? "Saving…" : amending ? "Save amendment" : "Submit check-in"}
        </Button>
        {onCancel !== null ? (
          <Button type="button" variant="outline" className={ACTION_BUTTON_CLASS} disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

export function CheckinCard() {
  const query = useTodayCheckin();
  const headingId = useId();
  const panelId = useId();
  const [amending, setAmending] = useState(false);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  /** Bumped to remount the form (a fresh note, or a carried draft) when the mode changes. */
  const [formSession, setFormSession] = useState(0);
  const [formMeta, setFormMeta] = useState({
    session: 0,
    dirty: false,
    note: "",
    hasFailure: false,
    busy: false,
  });
  const [carried, setCarried] = useState<CarriedDraft | null>(null);
  const [prevToday, setPrevToday] = useState<{ wibDate: string; checkinId: string | null; promptOpen: boolean } | null>(
    null,
  );
  const receiptRef = useRef<HTMLParagraphElement>(null);
  /** Set when a save is confirmed; the receipt takes focus once it has rendered. */
  const receiptFocusPending = useRef(false);
  const amendRef = useRef<HTMLButtonElement>(null);
  /** Set by Cancel; Amend takes focus once it has rendered again. */
  const amendFocusPending = useRef(false);
  const today = query.data;
  const currentCheckinId = today?.checkin?.id ?? null;
  // The API never opens the prompt once today has a check-in; the card holds
  // the same rule so a stale or reshaped response cannot show both.
  const promptOpen = today?.promptOpen === true && today.checkin === null;

  // React to background refetches during render:
  // - R2-3d: auto-open when the prompt turns due or a new WIB day starts even if hidden earlier.
  // - R2-3a: if another window submitted today while the user has an unsaved note, keep the
  //   note as an amendment draft instead of unmounting the form and losing it.
  if (today !== undefined) {
    if (prevToday === null) {
      setPrevToday({ wibDate: today.wibDate, checkinId: currentCheckinId, promptOpen });
    } else if (
      prevToday.wibDate !== today.wibDate ||
      prevToday.checkinId !== currentCheckinId ||
      prevToday.promptOpen !== promptOpen
    ) {
      setPrevToday({ wibDate: today.wibDate, checkinId: currentCheckinId, promptOpen });
      if (prevToday.wibDate !== today.wibDate || (!prevToday.promptOpen && promptOpen)) {
        setUserExpanded(null);
      }
      if (prevToday.checkinId === null && currentCheckinId !== null && !amending && formMeta.dirty) {
        const nextSession = formSession + 1;
        setAmending(true);
        setCarried({
          note: formMeta.note,
          failure: { kind: "already-submitted", message: CHECKIN_ALREADY_SUBMITTED_MESSAGE },
        });
        setFormSession(nextSession);
        setFormMeta({ session: nextSession, dirty: true, note: formMeta.note, hasFailure: true, busy: false });
      }
    }
  }

  const state = checkinCardState(today, query.isError, amending);
  const formMounted = state === "open" || state === "amending";
  const activeMeta = formMounted && formMeta.session === formSession ? formMeta : null;
  const mustStayOpen =
    amending || carried !== null || Boolean(activeMeta && (activeMeta.dirty || activeMeta.hasFailure || activeMeta.busy));
  const expanded = today === undefined ? true : mustStayOpen || (userExpanded ?? promptOpen);

  const handleDraftChange = useCallback((session: number, dirty: boolean, nextNote: string) => {
    setFormMeta((current) =>
      current.session === session && (current.dirty !== dirty || current.note !== nextNote)
        ? { ...current, dirty, note: nextNote }
        : current,
    );
  }, []);

  const handleFailureChange = useCallback((session: number, hasFailure: boolean) => {
    setFormMeta((current) =>
      current.session === session && current.hasFailure !== hasFailure ? { ...current, hasFailure } : current,
    );
  }, []);

  const handleBusyChange = useCallback((session: number, busy: boolean) => {
    setFormMeta((current) => (current.session === session && current.busy !== busy ? { ...current, busy } : current));
  }, []);

  // A first submit renders the receipt only after the refetched check-in
  // reaches this card, which can be a frame after the save resolved.
  useEffect(() => {
    if (!receiptFocusPending.current || receiptRef.current === null) return;
    receiptFocusPending.current = false;
    receiptRef.current.focus();
  }, [state]);

  useEffect(() => {
    if (!amendFocusPending.current || amendRef.current === null) return;
    amendFocusPending.current = false;
    amendRef.current.focus();
  }, [state, expanded]);

  function resetForm(nextSession: number) {
    setFormSession(nextSession);
    setFormMeta({ session: nextSession, dirty: false, note: "", hasFailure: false, busy: false });
  }

  function finish() {
    setAmending(false);
    setCarried(null);
    setUserExpanded(false);
    resetForm(formSession + 1);
    // The form unmounts: the receipt takes focus, so it is announced.
    receiptFocusPending.current = true;
  }

  function toggleExpanded() {
    if (expanded && mustStayOpen) return;
    setUserExpanded(!expanded);
  }

  async function refused(draft: CarriedDraft): Promise<boolean> {
    // The refusing form stays mounted (and disabled) until today's check-in
    // is reloaded, so the stale version is never shown or resent in between.
    // `amending` holds the form branch while the data changes under it: a
    // reloaded check-in reads `amending`, a reloaded empty day reads `open`;
    // neither ever passes through the submitted view.
    setAmending(true);
    setFormMeta((current) => ({ ...current, hasFailure: true }));
    const reload = await query.refetch();
    if (reload.isError) return false;
    // Another window submitted or amended: keep the note as an amendment of
    // the reloaded check-in. A new WIB day: keep it as today's submit.
    setAmending(draft.failure.kind !== "new-day");
    setCarried(draft);
    const nextSession = formSession + 1;
    setFormSession(nextSession);
    setFormMeta({ session: nextSession, dirty: draft.note.trim() !== "", note: draft.note, hasFailure: true, busy: false });
    return true;
  }

  let body;
  switch (state) {
    case "loading":
      body = (
        <DataState
          state="loading"
          label="Loading today's check-in…"
          rows={2}
          className="py-0 [&_[data-slot=skeleton]]:animate-none"
        />
      );
      break;
    case "error":
      body = (
        <DataState
          state="error"
          title="Today's check-in could not be loaded."
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
          className="py-0"
        />
      );
      break;
    case "open":
    case "amending":
      body = (
        <>
          <AutoList today={today!} />
          <CheckinForm
            key={formSession}
            session={formSession}
            today={today!}
            initialNote={carried?.note ?? today!.checkin?.note ?? ""}
            initialFailure={carried?.failure ?? null}
            focusOnMount={state === "amending" && carried === null}
            onDraftChange={handleDraftChange}
            onFailureChange={handleFailureChange}
            onBusyChange={handleBusyChange}
            onDone={finish}
            onRefused={refused}
            onCancel={
              today!.checkin === null
                ? null
                : () => {
                    setAmending(false);
                    setCarried(null);
                    resetForm(formSession + 1);
                    setUserExpanded(true);
                    amendFocusPending.current = true;
                  }
            }
          />
        </>
      );
      break;
    case "submitted":
    case "amended": {
      const checkin = today!.checkin!;
      body = (
        <>
          <AutoList today={today!} />
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-medium text-foreground">Note</h3>
            <p
              data-slot="checkin-note"
              className="text-sm break-words whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
            >
              {checkin.note === "" ? <span className="text-text-secondary">No note.</span> : checkin.note}
            </p>
          </div>
          <div>
            <Button
              ref={amendRef}
              type="button"
              variant="outline"
              className={ACTION_BUTTON_CLASS}
              onClick={() => {
                setCarried(null);
                resetForm(formSession + 1);
                setAmending(true);
              }}
            >
              Amend check-in
            </Button>
          </div>
        </>
      );
      break;
    }
  }

  const changeCount = today?.autoList.length ?? 0;
  return (
    <section
      aria-labelledby={headingId}
      data-slot="daily-checkin"
      data-checkin-state={state}
      data-checkin-expanded={String(expanded)}
      data-prompt-open={promptOpen ? "true" : "false"}
      className={cn(
        "flex flex-col gap-3 rounded-lg border bg-background p-4",
        promptOpen ? "border-blue" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <div className="flex items-center gap-2">
            <ClipboardCheck aria-hidden="true" className="size-4 shrink-0 text-info-text" />
            <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
              Daily check-in
            </h2>
          </div>
          {today !== undefined ? (
            <>
              <time dateTime={today.wibDate} className="text-sm text-text-secondary tabular-nums">
                {formatCalendarDate(today.wibDate)}
              </time>
              {today.checkin ? (
                <p
                  ref={receiptRef}
                  tabIndex={-1}
                  data-slot="checkin-receipt"
                  className="text-sm font-medium text-foreground outline-none"
                >
                  {checkinReceipt(today.checkin)}
                </p>
              ) : (
                <span className={cn("text-sm", promptOpen ? "font-medium text-info-text" : "text-text-secondary")}>
                  {promptOpen ? "Prompt due" : "Not checked in yet"}
                </span>
              )}
              <span data-slot="checkin-change-count" className="text-sm text-text-secondary tabular-nums">
                {changeCount}
                {today.autoListTruncated ? "+" : ""} {changeCount === 1 ? "task change" : "task changes"}
              </span>
            </>
          ) : null}
        </div>
        {today !== undefined ? (
          <Button
            type="button"
            variant="outline"
            data-slot="checkin-toggle"
            aria-expanded={expanded}
            aria-controls={panelId}
            disabled={expanded && mustStayOpen}
            onClick={toggleExpanded}
            className={ACTION_BUTTON_CLASS}
          >
            {expanded ? "Hide check-in" : today.checkin === null ? "Open check-in" : "View check-in"}
          </Button>
        ) : null}
      </div>
      {expanded ? (
        <div id={panelId} className="flex flex-col gap-3">
          {promptOpen ? (
            <p data-slot="checkin-prompt" className="text-sm font-medium text-info-text">
              It is past 16:30 WIB. Check in before you finish today.
            </p>
          ) : null}
          {body}
        </div>
      ) : null}
    </section>
  );
}
