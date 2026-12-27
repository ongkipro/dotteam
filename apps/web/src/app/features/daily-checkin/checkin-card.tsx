import { CHECKIN_NOTE_MAX_LENGTH, checkinNoteSchema, type CheckinTodayResponse } from "@dotteam/shared/contracts/updates";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ClipboardCheck } from "lucide-react";
import { useEffect, useId, useReducer, useRef, useState, type FormEvent, type RefObject } from "react";
import { DataState } from "@/components/data-state/data-state";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { checkinQueryKeys, usePutTodayCheckin, useTodayCheckin } from "../../api/updates";
import { formatCalendarDate } from "../../lib/format";
import {
  checkinCardState,
  checkinReceipt,
  checkinReducer,
  formatWibTime,
  initCheckin,
  mustStayOpen,
  nextSave,
  noticeAttribute,
  noticeMessage,
  notYetCheckedInTaskIds,
  putCheckinInput,
  saveButtonLabel,
  saveFailure,
  storedNoteBeside,
  withConfirmedCheckin,
  type CheckinModel,
} from "./checkin-logic";

// The daily check-in card on My Work (`ui.daily-checkin`, TASK-071,
// `B02-L2-16`, DEC-022): today's auto list (tasks whose status changed today)
// as read-only links that open the task drawer (the five most recent first,
// the rest behind "Show all task changes"), an optional note, and Submit
// or Amend. From 16:30 WIB on weekdays, before a check-in, the server opens
// the prompt and the card carries the My Work blue border and a prompt line.
// Once submitted it reads "Checked in at HH:mm WIB". No task list is ever
// typed, no count or score is shown, and nothing changes until the API
// confirms. What happens to typed text, refetches, failed saves and a new WIB
// day is decided by `checkinReducer`; this file only renders its model.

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

function CheckinForm({
  model,
  noteRef,
  onTyped,
  onSubmit,
  onCancel,
}: {
  model: CheckinModel;
  noteRef: RefObject<HTMLTextAreaElement | null>;
  onTyped: (note: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const noteId = useId();
  const hintId = useId();
  const errorId = useId();
  const { notice } = model;
  const busy = model.busy !== null;
  const fieldFailure = notice?.kind === "field";
  const beside = storedNoteBeside(model);
  return (
    <form
      noValidate
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!busy) onSubmit();
      }}
      data-slot="checkin-form"
      data-checkin-failure={notice === null ? undefined : noticeAttribute(notice)}
      data-checkin-reloading={model.busy === "reloading" ? "true" : undefined}
      className="flex flex-col gap-2"
    >
      <Label htmlFor={noteId}>Note (optional)</Label>
      <Textarea
        ref={noteRef}
        id={noteId}
        name="note"
        value={model.note}
        maxLength={CHECKIN_NOTE_MAX_LENGTH}
        disabled={busy}
        aria-invalid={fieldFailure ? true : undefined}
        aria-describedby={fieldFailure ? `${hintId} ${errorId}` : hintId}
        onChange={(event) => onTyped(event.target.value)}
        className="min-h-16"
      />
      <p id={hintId} className="text-sm text-text-secondary">
        Today's task changes are included automatically. Add anything they do not show, up to {CHECKIN_NOTE_MAX_LENGTH}{" "}
        characters.
      </p>
      {notice !== null ? (
        <p id={errorId} role="alert" data-slot="checkin-error" className="text-sm text-danger-text">
          {noticeMessage(model, notice)}
        </p>
      ) : null}
      {beside !== null ? (
        <div
          data-slot="checkin-stored-note"
          className="flex flex-col gap-0.5 rounded-md border border-border bg-surface px-3 py-2 text-sm"
        >
          <span className="font-medium text-foreground">{beside.label}</span>
          <p className="break-words whitespace-pre-wrap text-text-secondary [overflow-wrap:anywhere]">
            {beside.note === "" ? "No note." : beside.note}
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button type="submit" className={ACTION_BUTTON_CLASS} disabled={busy}>
          {model.busy === "reloading" ? "Reloading…" : busy ? "Saving…" : saveButtonLabel(model)}
        </Button>
        {model.today?.checkin ? (
          <Button type="button" variant="outline" className={ACTION_BUTTON_CLASS} disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

export function CheckinCard() {
  const queryClient = useQueryClient();
  const query = useTodayCheckin();
  const put = usePutTodayCheckin();
  const [model, dispatch] = useReducer(checkinReducer, query.data, initCheckin);
  const headingId = useId();
  const panelId = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const amendRef = useRef<HTMLButtonElement>(null);
  const receiptRef = useRef<HTMLParagraphElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  /** Set before the next render can disable the form: two quick submits send once. */
  const inFlight = useRef(false);

  const loaded = query.data;
  useEffect(() => {
    if (loaded === undefined) return;
    // Read before the form can unmount and drop the focus it holds.
    const focusInCard = cardRef.current?.contains(document.activeElement) ?? false;
    dispatch({ type: "loaded", today: loaded, focusInCard });
  }, [loaded]);

  const { focus, today } = model;
  useEffect(() => {
    if (focus === null) return;
    // The browser hands focus to the body when the focused control is removed.
    if (focus.ifLost && document.activeElement !== document.body) return;
    const target = { note: noteRef, amend: amendRef, receipt: receiptRef, toggle: toggleRef }[focus.on];
    target.current?.focus();
  }, [focus]);

  // The API never opens the prompt once today has a check-in; the card holds
  // the same rule so a stale or reshaped response cannot show both.
  const promptOpen = today?.promptOpen === true && today.checkin === null;
  const state = checkinCardState(model, query.isError);
  const locked = mustStayOpen(model);
  const expanded = today === null || locked || (model.expanded ?? promptOpen);

  /** A load the card has not rendered yet counts before the outcome of a save does. */
  function takeLatestLoad() {
    const latest = queryClient.getQueryData<CheckinTodayResponse>(checkinQueryKeys.today());
    if (latest !== undefined) dispatch({ type: "loaded", today: latest, focusInCard: false });
  }

  async function submit() {
    if (inFlight.current) return;
    const parsed = checkinNoteSchema.safeParse(model.note);
    if (!parsed.success) {
      dispatch({ type: "invalid", message: parsed.error.issues[0]?.message ?? "Check the note." });
      return;
    }
    const save = nextSave(model);
    inFlight.current = true;
    dispatch({ type: "sent", save });
    try {
      const { checkin } = await put.mutateAsync({ input: putCheckinInput(save), idempotencyKey: save.key });
      // The reload after a save can fail: the cache must not keep the older check-in.
      queryClient.setQueryData<CheckinTodayResponse>(
        checkinQueryKeys.today(),
        (cached) => cached && withConfirmedCheckin(cached, checkin),
      );
      takeLatestLoad();
      dispatch({ type: "saved", save, checkin });
    } catch (error) {
      const failure = saveFailure(error);
      takeLatestLoad();
      dispatch({ type: "failed", save, failure });
      if (failure.kind !== "moved") return;
      // The form stays disabled until today is reloaded: nothing may be sent
      // against the check-in that just turned out to be stale.
      const reload = await query.refetch();
      dispatch({ type: "reloaded", today: reload.isError ? null : (reload.data ?? null), outcome: failure.outcome });
    } finally {
      inFlight.current = false;
    }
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
            model={model}
            noteRef={noteRef}
            onTyped={(note) => dispatch({ type: "typed", note })}
            onSubmit={() => void submit()}
            onCancel={() => dispatch({ type: "canceled" })}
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
              onClick={() => dispatch({ type: "amend-opened" })}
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
      ref={cardRef}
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
          {today !== null ? (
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
        {today !== null ? (
          <Button
            ref={toggleRef}
            type="button"
            variant="outline"
            data-slot="checkin-toggle"
            aria-expanded={expanded}
            aria-controls={panelId}
            disabled={expanded && locked}
            onClick={() => dispatch({ type: "toggled", expanded: !expanded })}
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
