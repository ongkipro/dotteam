import type { CalendarItem } from "@dotteam/shared/contracts/coordination";
import { Link } from "@tanstack/react-router";
import { Flag, ListChecks, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { milestoneStatusLabel } from "@/components/coordination/logic/milestone";
import { personName, taskStatusLabel } from "@/components/execution/logic/task-labels";
import { cn } from "@/lib/utils";

// One calendar entry (`ui.calendar`, TASK-088, `B03-L2-13`): a task by its
// due date or a milestone by its target date, read only. A task links to its
// detail page, a milestone to its project's Timeline tab. The kind is a word
// (and a matching icon), the status a word; neither relies on color. The
// compact form (a month cell) shows the icon and title, and its accessible
// name carries the kind, title, status and project in full.

const KIND_ICONS: Readonly<Record<CalendarItem["kind"], LucideIcon>> = {
  task: ListChecks,
  milestone: Flag,
};

const KIND_LABELS: Readonly<Record<CalendarItem["kind"], string>> = {
  task: "Task",
  milestone: "Milestone",
};

export function calendarItemStatusLabel(item: CalendarItem): string {
  return item.kind === "task" ? taskStatusLabel(item.status) : milestoneStatusLabel(item.status);
}

/** `Task: Draft hero copy · In progress · Shared Brand Launch`. */
export function calendarItemDescription(item: CalendarItem): string {
  return `${KIND_LABELS[item.kind]}: ${item.title} · ${calendarItemStatusLabel(item)} · ${item.project.name}`;
}

function ItemLink({
  item,
  className,
  ...rest
}: {
  item: CalendarItem;
  className: string;
  "aria-label"?: string;
  children: ReactNode;
}) {
  const data = {
    "data-slot": "calendar-item",
    "data-calendar-item": item.id,
    "data-kind": item.kind,
    "data-date": item.date,
    "data-status": item.status,
  } as const;
  if (item.kind === "task") {
    return (
      <Link to="/app/tasks/$taskId" params={{ taskId: item.id }} className={className} {...data} {...rest} />
    );
  }
  return (
    <Link
      to="/app/projects/$projectId/timeline"
      params={{ projectId: item.project.id }}
      className={className}
      {...data}
      {...rest}
    />
  );
}

/** Compact desktop week entry: icon (from lg), title (up to 4 lines, breaking between words) and status word; full description in its accessible name. */
export function CalendarItemWeekCompact({ item, className }: { item: CalendarItem; className?: string }) {
  const Icon = KIND_ICONS[item.kind];
  return (
    <ItemLink
      item={item}
      aria-label={calendarItemDescription(item)}
      className={cn(
        "flex min-h-11 min-w-0 flex-col gap-0.5 rounded-md px-1.5 py-1 text-xs leading-4 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring lg:px-2 lg:py-1.5 lg:text-sm lg:leading-5",
        className,
      )}
    >
      <span className="flex min-w-0 items-start gap-1.5">
        <Icon aria-hidden="true" className="mt-0.5 hidden size-3.5 shrink-0 text-text-secondary lg:block" />
        <span
          data-slot="calendar-item-title"
          className="line-clamp-4 min-w-0 font-medium break-words text-foreground"
        >
          {item.title}
        </span>
      </span>
      <span data-slot="calendar-item-status" className="text-xs text-text-secondary lg:ps-5">
        {calendarItemStatusLabel(item)}
      </span>
    </ItemLink>
  );
}

/** Month cell entry: icon and title on one line; full description as its name. */
export function CalendarItemCompact({ item }: { item: CalendarItem }) {
  const Icon = KIND_ICONS[item.kind];
  return (
    <ItemLink
      item={item}
      aria-label={calendarItemDescription(item)}
      className="flex min-h-6 min-w-0 items-center gap-1.5 rounded-sm px-1 text-xs leading-5 text-foreground outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0 text-text-secondary" />
      <span className="min-w-0 truncate">{item.title}</span>
    </ItemLink>
  );
}

function StatusSeparator() {
  return (
    <span aria-hidden="true" className="w-4 shrink-0 text-center">
      ·
    </span>
  );
}

/** Week column and agenda entry: kind, title, status, project and the task's assignee. */
export function CalendarItemFull({ item, className }: { item: CalendarItem; className?: string }) {
  const Icon = KIND_ICONS[item.kind];
  return (
    <ItemLink
      item={item}
      className={cn(
        "flex min-h-11 min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-sm outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      {/*
        Kind and status wrap in a narrow week column. Each part starts with its
        separator; the row is shifted left by one separator width and clipped,
        so a separator at the start of a line (the first part's, or the
        status's after a wrap) is hidden and no line starts with "·".
      */}
      <span className="overflow-hidden text-xs font-medium text-text-secondary">
        <span className="-ms-4 flex flex-wrap items-center">
          <span className="inline-flex items-center">
            <StatusSeparator />
            <Icon aria-hidden="true" className="me-1.5 size-3.5 shrink-0" />
            <span data-slot="calendar-item-kind">{KIND_LABELS[item.kind]}</span>
          </span>
          <span className="inline-flex min-w-0 items-center">
            <StatusSeparator />
            <span data-slot="calendar-item-status" className="min-w-0 [overflow-wrap:anywhere]">
              {calendarItemStatusLabel(item)}
            </span>
          </span>
        </span>
      </span>
      <span data-slot="calendar-item-title" className="font-medium break-words text-foreground [overflow-wrap:anywhere]">
        {item.title}
      </span>
      <span className="text-text-secondary [overflow-wrap:anywhere]">
        <span data-slot="calendar-item-project">{item.project.name}</span>
        {item.kind === "task" && item.assignee !== null ? ` · ${personName(item.assignee.name)}` : null}
      </span>
    </ItemLink>
  );
}
