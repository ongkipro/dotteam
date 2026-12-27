import type { ActivityItem } from "@dotteam/shared/contracts/activity";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatWibInstantWithSeconds } from "../../lib/format";
import {
  ACTIVITY_PRIVACY_NOTE,
  activityFieldLabel,
  NO_DETAILS_RECORDED_COPY,
} from "./activity-actions";
import {
  ACTIVITY_RESOURCE_LABELS,
  activitySentence,
  DELETED_RECORD_COPY,
  formatActivityChangeValue,
  recordDisplay,
  recordLink,
  shownActivityChanges,
  type ActivityRecordLink,
  type ActivityRole,
} from "./activity-logic";
import { TransportBadge } from "./transport-badge";

// Side Peek Drawer for Settings > Activity (`ui.activity-log`, TASK-131):
// readable label/value rows from the server-allowed `changes` list, plain
// GitHub delivery explanation, and technical metadata (action, version,
// mutation ID, event/resource IDs; no Request ID). Stored text always renders
// as plain wrapped text — never HTML or a link.

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[9rem_1fr] sm:items-baseline sm:gap-3">
      <dt className="text-xs font-medium text-text-secondary">{label}</dt>
      <dd className="min-w-0 text-sm break-words text-foreground [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}

function DrawerRecordLink({ link }: { link: ActivityRecordLink }) {
  const buttonClass = "h-11 w-full md:h-9";
  switch (link.to) {
    case "/app/tasks/$taskId":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/tasks/$taskId" params={link.params}>
            {link.label}
          </Link>
        </Button>
      );
    case "/app/projects/$projectId":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/projects/$projectId" params={link.params}>
            {link.label}
          </Link>
        </Button>
      );
    case "/app/projects/$projectId/timeline":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/projects/$projectId/timeline" params={link.params}>
            {link.label}
          </Link>
        </Button>
      );
    case "/app/projects/$projectId/updates":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/projects/$projectId/updates" params={link.params}>
            {link.label}
          </Link>
        </Button>
      );
    case "/app/projects/$projectId/handovers":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/projects/$projectId/handovers" params={link.params}>
            {link.label}
          </Link>
        </Button>
      );
    case "/app/projects/$projectId/client":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/projects/$projectId/client" params={link.params}>
            {link.label}
          </Link>
        </Button>
      );
    case "/app/projects/$projectId/client/sharing":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/projects/$projectId/client/sharing" params={link.params}>
            {link.label}
          </Link>
        </Button>
      );
    case "/app/teams/$teamId":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/teams/$teamId" params={link.params}>
            {link.label}
          </Link>
        </Button>
      );
    case "/app/settings/integrations":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/settings/integrations">{link.label}</Link>
        </Button>
      );
    case "/app/settings/members":
      return (
        <Button asChild variant="outline" className={buttonClass}>
          <Link to="/app/settings/members">{link.label}</Link>
        </Button>
      );
  }
}

function ChangeList({ item }: { item: ActivityItem }) {
  const changes = shownActivityChanges(item);
  if (changes.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        <p
          data-slot="activity-omitted-note"
          className="rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-text-secondary"
        >
          {NO_DETAILS_RECORDED_COPY}
        </p>
        <p className="text-xs text-text-secondary">{ACTIVITY_PRIVACY_NOTE}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <dl
        data-slot="activity-changes"
        className="divide-y divide-border rounded-lg border border-border"
      >
        {changes.map((change, index) => {
          const formatted = formatActivityChangeValue(change.field, change.value);
          return (
            <div key={`${change.field}-${index}`} className="grid gap-1 px-3 py-2.5 sm:grid-cols-[8.25rem_1fr] sm:items-baseline sm:gap-3">
              <dt className="text-xs font-medium text-text-secondary">
                {activityFieldLabel(change.field)}
              </dt>
              <dd className="min-w-0 text-sm whitespace-pre-wrap break-words text-foreground [overflow-wrap:anywhere]">
                {formatted.items ? (
                  <ul className="flex flex-wrap gap-1.5">
                    {formatted.items.map((entry, itemIndex) => (
                      <li
                        key={`${entry}-${itemIndex}`}
                        className="rounded-sm border border-border bg-surface px-1.5 py-0.5 text-xs text-foreground break-words [overflow-wrap:anywhere]"
                      >
                        {entry}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className={formatted.muted ? "text-text-secondary" : undefined}>
                    {formatted.text}
                  </span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="text-xs text-text-secondary">{ACTIVITY_PRIVACY_NOTE}</p>
    </div>
  );
}

export function ActivityDrawer({
  item,
  role,
  open,
  onClose,
  onCloseAutoFocus,
}: {
  item: ActivityItem | null;
  role: ActivityRole;
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const record = item ? recordDisplay(item) : null;
  const link = item ? recordLink(item, role) : null;
  const sentence = item ? activitySentence(item) : null;

  return (
    <Sheet open={open && item !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      {item && record && sentence ? (
        <SheetContent
          side="right"
          data-activity-drawer=""
          onCloseAutoFocus={onCloseAutoFocus}
          className="w-full gap-0 sm:max-w-lg"
        >
          <SheetHeader className="border-b border-border pe-14">
            <SheetTitle className="text-lg leading-6 break-words [overflow-wrap:anywhere]">
              {[item.actor.name, sentence.before, sentence.name, sentence.after]
                .filter(Boolean)
                .join(" ")}
            </SheetTitle>
            <SheetDescription asChild>
              <div className="flex flex-wrap items-center gap-2 pt-1 text-sm text-text-secondary">
                <TransportBadge transport={item.transport} />
                <time dateTime={item.occurredAt} className="tabular-nums">
                  {formatWibInstantWithSeconds(item.occurredAt)}
                </time>
              </div>
            </SheetDescription>
            {item.transport === "github" ? (
              <p data-slot="github-actor-note" className="pt-1 text-xs text-text-secondary">
                Recorded for {item.actor.name}, who set up the GitHub mapping.
              </p>
            ) : null}
          </SheetHeader>

          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
            <section aria-label="Event summary" className="grid gap-3">
              <dl data-slot="activity-summary" className="grid gap-3">
                {record.deleted ? (
                  <DetailRow label="Record">
                    <span className="text-text-secondary">{DELETED_RECORD_COPY}</span>
                  </DetailRow>
                ) : record.name !== null && record.source === "record" ? (
                  <DetailRow label="Record">{record.name}</DetailRow>
                ) : null}
                {item.project && item.resource.type !== "project" ? (
                  <DetailRow label="Project">{item.project.name}</DetailRow>
                ) : null}
                {item.task && item.resource.type !== "task" ? (
                  <DetailRow label="Task">{item.task.title}</DetailRow>
                ) : null}
                <DetailRow label="Record type">
                  {ACTIVITY_RESOURCE_LABELS[item.resource.type]}
                </DetailRow>
              </dl>
            </section>

            <section aria-label="Recorded changes" className="flex flex-col gap-2 border-t border-border pt-5">
              <h3 className="text-sm font-semibold text-foreground">Recorded changes</h3>
              <ChangeList item={item} />
            </section>

            <section aria-label="Technical details" className="flex flex-col gap-3 border-t border-border pt-5">
              <h3 className="text-sm font-semibold text-foreground">Technical details</h3>
              <dl className="grid gap-2.5">
                <DetailRow label="Action">
                  <code className="font-mono text-xs break-all text-foreground">{item.action}</code>
                </DetailRow>
                <DetailRow label="Version">
                  <code className="font-mono text-xs text-foreground tabular-nums">
                    v{item.resource.version}
                  </code>
                </DetailRow>
                <DetailRow label="Mutation ID">
                  <code className="font-mono text-xs break-all text-foreground">
                    {item.mutationId}
                  </code>
                </DetailRow>
                <DetailRow label="Event ID">
                  <code className="font-mono text-xs break-all text-foreground">{item.id}</code>
                </DetailRow>
                <DetailRow label="Resource ID">
                  <code className="font-mono text-xs break-all text-foreground">
                    {item.resource.id}
                  </code>
                </DetailRow>
              </dl>
            </section>
          </div>

          {link ? (
            <SheetFooter className="border-t border-border">
              <DrawerRecordLink link={link} />
            </SheetFooter>
          ) : null}
        </SheetContent>
      ) : null}
    </Sheet>
  );
}
