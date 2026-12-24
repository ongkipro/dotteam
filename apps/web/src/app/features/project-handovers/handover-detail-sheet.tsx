import { TASK_STATUS_LABELS } from "@dotteam/shared";
import type { HandoverDetail, HandoverEvent } from "@dotteam/shared/contracts/handovers";
import { Link } from "@tanstack/react-router";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CustodyBadge, HandoverStatusBadge } from "@/components/coordination/handover-badges";
import { HandoverEscalationBadge } from "@/components/coordination/handover-escalation-badge";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { ApiError } from "../../api/client";
import { useHandover } from "../../api/handovers";
import { formatWibInstant } from "../../lib/format";
import { TOUCH_BUTTON } from "../task-detail/task-command-dialog";
import {
  allowedTransitions,
  HANDOVER_EVENT_LABELS,
  HANDOVER_TRANSITION_COPY,
  handoverRouteText,
  showsEscalation,
  type HandoverTransition,
} from "./handover-display";
import { HandoverTransitionDialog } from "./handover-transition-dialog";

// Handover detail drawer (`ui.project-handovers`, TASK-090, AC-04,
// DEC-022): a right `Sheet` from 768 px, full screen below. Status, custody
// (the server's `custodyTeam` through the kit's `CustodyBadge`) and the
// escalation badge head it; then the actions the server allows this viewer,
// one definition list of the metadata, deliverables, acceptance criteria,
// pending items, linked tasks and the `handover_event` history (oldest
// first) — seven blocks, inside the eight-section limit. The list opens it
// with `?handover=<id>` and closes it by dropping the parameter.

function WibTime({ instant }: { instant: string }) {
  return (
    <time dateTime={instant} className="tabular-nums">
      {formatWibInstant(instant)}
    </time>
  );
}

function DrawerSection({ name, title, children }: { name: string; title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-handover-section={name} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-base leading-6 font-semibold text-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

function PlainText({ text, empty }: { text: string; empty: string }) {
  return text.trim() === "" ? (
    <p className="text-sm text-text-secondary">{empty}</p>
  ) : (
    <p className="text-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{text}</p>
  );
}

function MetadataList({ handover }: { handover: HandoverDetail }) {
  const rows: [term: string, value: ReactNode][] = [
    ["From", `${handover.sendingTeam.name} (sending team)`],
    ["To", `${handover.receivingTeam.name} (receiving team)`],
    ["Created by", personName(handover.createdBy.name)],
    ["Created", <WibTime key="created" instant={handover.createdAt} />],
    ["Offered", handover.offeredAt === null ? "Not offered yet" : <WibTime key="offered" instant={handover.offeredAt} />],
    [
      "Acknowledged",
      handover.acknowledgedAt === null ? "Not acknowledged" : <WibTime key="acknowledged" instant={handover.acknowledgedAt} />,
    ],
  ];
  if (handover.escalatedAt !== null) {
    rows.push(["Escalated", <WibTime key="escalated" instant={handover.escalatedAt} />]);
  }
  return (
    <dl data-handover-section="details" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-text-secondary">{term}</dt>
          <dd className="min-w-0 text-foreground [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function EventRow({ event }: { event: HandoverEvent }) {
  return (
    <li data-handover-event={event.kind} className="flex flex-col gap-0.5 py-2">
      <p className="text-sm text-foreground">
        <span className="font-medium">{HANDOVER_EVENT_LABELS[event.kind]}</span>
        <span className="text-text-secondary">
          {" · "}
          {event.actor === null ? "Scheduled check" : personName(event.actor.name)}
          {" · "}
          <WibTime instant={event.createdAt} />
        </span>
      </p>
      {event.reason !== null ? (
        <p data-slot="handover-event-reason" className="text-sm whitespace-pre-wrap text-text-secondary [overflow-wrap:anywhere]">
          Reason: {event.reason}
        </p>
      ) : null}
    </li>
  );
}

/** The action that moves the handover forward is the primary button; Request changes and Cancel are secondary. */
const FORWARD_ACTIONS: ReadonlySet<HandoverTransition> = new Set(["offer", "acknowledge", "close"]);

function HandoverActions({
  handover,
  onOpen,
}: {
  handover: HandoverDetail;
  onOpen: (action: HandoverTransition) => void;
}) {
  const actions = allowedTransitions(handover.allowedActions);
  if (actions.length === 0) {
    return (
      <p data-slot="handover-no-actions" className="text-sm text-text-secondary">
        You have no actions on this handover.
      </p>
    );
  }
  return (
    <div data-slot="handover-actions" className="flex flex-wrap gap-2">
      {actions.map((action) => {
        const copy = HANDOVER_TRANSITION_COPY[action];
        return (
          <Button
            key={action}
            type="button"
            data-handover-action={action}
            variant={FORWARD_ACTIONS.has(action) ? "default" : "outline"}
            className={TOUCH_BUTTON}
            onClick={() => onOpen(action)}
          >
            {copy.label}
          </Button>
        );
      })}
    </div>
  );
}

function HandoverDetailBody({
  handover,
  notice,
  onOpenAction,
}: {
  handover: HandoverDetail;
  /** What the last confirmed action did (empty before any). */
  notice: string;
  onOpenAction: (action: HandoverTransition) => void;
}) {
  return (
    <div data-handover-detail={handover.id} data-handover-status={handover.status} className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <SheetTitle className="pe-12 text-lg leading-7 font-semibold text-foreground [overflow-wrap:anywhere]">
          {handover.title}
        </SheetTitle>
        <p className="text-sm text-text-secondary">{handoverRouteText(handover)}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <HandoverStatusBadge status={handover.status} />
          <CustodyBadge handover={handover} />
          {showsEscalation(handover) && handover.escalatedAt !== null ? (
            <HandoverEscalationBadge escalatedAt={handover.escalatedAt} />
          ) : null}
        </div>
      </div>
      <p role="status" data-slot="handover-notice" className={notice === "" ? "sr-only" : "text-sm text-text-secondary"}>
        {notice}
      </p>
      <HandoverActions handover={handover} onOpen={onOpenAction} />
      <MetadataList handover={handover} />
      <DrawerSection name="deliverables" title="Deliverables">
        <PlainText text={handover.deliverables} empty="No deliverables listed." />
      </DrawerSection>
      <DrawerSection name="criteria" title="Acceptance criteria">
        <PlainText text={handover.acceptanceCriteria} empty="No acceptance criteria listed." />
      </DrawerSection>
      <DrawerSection name="pending" title="Pending items">
        <PlainText text={handover.pendingItems} empty="No pending items." />
      </DrawerSection>
      <DrawerSection name="tasks" title="Linked tasks">
        {handover.tasks.length === 0 ? (
          <p className="text-sm text-text-secondary">No linked tasks.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {handover.tasks.map((task) => (
              <li key={task.id} data-handover-task={task.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                <Link
                  to="/app/tasks/$taskId"
                  params={{ taskId: task.id }}
                  className="inline-flex min-h-11 items-center rounded-sm text-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
                >
                  {task.title}
                </Link>
                <span className="text-sm text-text-secondary">
                  {TASK_STATUS_LABELS[task.status as keyof typeof TASK_STATUS_LABELS] ?? task.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </DrawerSection>
      <DrawerSection name="history" title="History">
        <ol className="flex flex-col divide-y divide-border">
          {handover.events.map((event) => (
            <EventRow key={event.id} event={event} />
          ))}
        </ol>
      </DrawerSection>
    </div>
  );
}

function HandoverDetailContent({
  handoverId,
  onNotice,
}: {
  handoverId: string;
  onNotice: (text: string) => void;
}) {
  const query = useHandover(handoverId);
  const [action, setAction] = useState<HandoverTransition | null>(null);
  const [notice, setNotice] = useState("");
  const handover = query.data?.handover;

  if (handover === undefined) {
    if (query.error instanceof ApiError && query.error.code === "NOT_FOUND") {
      return (
        <div data-handover-detail-state="not-found">
          <SheetTitle className="pe-12 text-lg font-semibold text-foreground">Handover</SheetTitle>
          <DataState
            state="not-available"
            title="This handover is not available."
            description="It may not exist, or you may not have access to it."
          />
        </div>
      );
    }
    if (query.isError) {
      return (
        <div data-handover-detail-state="error">
          <SheetTitle className="pe-12 text-lg font-semibold text-foreground">Handover</SheetTitle>
          <DataState
            state="error"
            title="This handover could not be loaded."
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      );
    }
    return (
      <div data-handover-detail-state="loading">
        <SheetTitle className="sr-only">Handover</SheetTitle>
        <DataState state="loading" label="Loading handover…" rows={4} className="[&_[data-slot=skeleton]]:animate-none" />
      </div>
    );
  }

  return (
    <>
      <HandoverDetailBody
        handover={handover}
        notice={notice}
        onOpenAction={(next) => {
          setNotice("");
          setAction(next);
        }}
      />
      <HandoverTransitionDialog
        handover={handover}
        action={action}
        onClose={() => setAction(null)}
        onCommitted={(done) => {
          setNotice(HANDOVER_TRANSITION_COPY[done].done);
          onNotice(HANDOVER_TRANSITION_COPY[done].done);
        }}
      />
    </>
  );
}

export function HandoverDetailSheet({
  handoverId,
  onClose,
  onNotice,
}: {
  /** The `?handover=` value; `undefined` closes the drawer. */
  handoverId: string | undefined;
  onClose: () => void;
  onNotice: (text: string) => void;
}) {
  const open = handoverId !== undefined;
  // The handover stays rendered while the drawer animates closed.
  const [shownId, setShownId] = useState(handoverId);
  if (handoverId !== undefined && handoverId !== shownId) {
    setShownId(handoverId);
  }
  const opener = useRef<HTMLElement | null>(null);
  // Layout effects run before the sheet's focus scope moves focus inside it.
  useLayoutEffect(() => {
    if (open && opener.current === null) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
  }, [open]);

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      {shownId !== undefined ? (
        <SheetContent
          side="right"
          data-handover-sheet=""
          onCloseAutoFocus={(event) => {
            const target = opener.current;
            opener.current = null;
            if (target?.isConnected) {
              event.preventDefault();
              target.focus();
            }
          }}
          className={cn(
            "w-full gap-0 border-0 sm:max-w-full md:max-w-xl md:border-s lg:max-w-2xl",
            "[&>button:last-child]:inset-e-2 [&>button:last-child]:top-3 [&>button:last-child]:rounded-md [&>button:last-child]:p-3.5 md:[&>button:last-child]:p-2.5",
          )}
        >
          <SheetDescription className="sr-only">Handover detail</SheetDescription>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-4 pb-8 md:px-6">
            <HandoverDetailContent key={shownId} handoverId={shownId} onNotice={onNotice} />
          </div>
        </SheetContent>
      ) : null}
    </Sheet>
  );
}
