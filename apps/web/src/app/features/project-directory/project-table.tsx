import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { createColumnHelper, type VisibilityState } from "@tanstack/react-table";
import { useRef, useState } from "react";
import { DataTable } from "@/components/data-table/data-table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import { lifecycleLabel, NOT_SET, teamNames } from "./project-display";

// UI-02 table (>= 768 px): Name, Lifecycle, Accountable owner, Teams, Target
// date, Updated (the WIB instant, so its column is the widest after Name).
// Lifecycle is text, dates are tabular; a long name is
// truncated and its full text is the button's name and, when cut, a tooltip.
// The name button is the row's 24 px keyboard target (WCAG 2.5.8).

/** Marks the control a peek returns focus to. */
export const PEEK_TRIGGER_ATTRIBUTE = "data-peek-trigger";

const column = createColumnHelper<ProjectListItem>();

function ProjectNameButton({ name }: { name: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // Only a name that is actually cut gets the tooltip.
  function changeOpen(next: boolean) {
    const element = ref.current;
    setOpen(next && element !== null && element.scrollWidth > element.clientWidth);
  }
  return (
    <Tooltip open={open} onOpenChange={changeOpen}>
      <TooltipTrigger asChild>
        <button
          ref={ref}
          type="button"
          data-peek-trigger=""
          className="-my-0.5 block w-full truncate rounded-sm py-0.5 text-start font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {name}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-sm text-sm">
        {name}
      </TooltipContent>
    </Tooltip>
  );
}

function DateText({ value, format }: { value: string | null; format: (value: string) => string }) {
  if (value === null) {
    return <span className="text-text-muted">{NOT_SET}</span>;
  }
  return (
    <time dateTime={value} className="tabular-nums">
      {format(value)}
    </time>
  );
}

/**
 * The `formatWibInstant` text in the Updated column. It stays on one line
 * where the column is wide enough and wraps only between the date and the
 * time (`Dec 21, 2026,` / `03:19 WIB`) where it is not, such as 1024–1199 px
 * with the sidebar expanded, so the time is never clipped (TASK-059).
 */
function UpdatedText({ value }: { value: string | null }) {
  if (value === null) {
    return <DateText value={null} format={formatWibInstant} />;
  }
  const text = formatWibInstant(value);
  const split = text.lastIndexOf(", ");
  return (
    <time dateTime={value} className="whitespace-normal tabular-nums">
      {split < 0 ? (
        text
      ) : (
        <>
          <span className="whitespace-nowrap">{text.slice(0, split + 1)}</span>{" "}
          <span className="whitespace-nowrap">{text.slice(split + 2)}</span>
        </>
      )}
    </time>
  );
}

/** Accountable owner, with an explained needs-owner flag (no unexplained dot). */
export function OwnerText({ project }: { project: ProjectListItem }) {
  return (
    <>
      <span className="block truncate">{project.owner.name}</span>
      {project.needsOwner ? (
        <span className="block text-xs font-medium text-warning-text">Needs owner</span>
      ) : null}
    </>
  );
}

const PROJECT_COLUMNS = [
  column.accessor("name", {
    id: "name",
    header: "Name",
    cell: (info) => <ProjectNameButton name={info.getValue()} />,
    meta: { headClassName: "w-[31%]" },
  }),
  column.accessor("lifecycle", {
    id: "lifecycle",
    header: "Lifecycle",
    cell: (info) => lifecycleLabel(info.getValue()),
    meta: { headClassName: "w-[9%]" },
  }),
  column.accessor((project) => project.owner.name, {
    id: "owner",
    header: "Accountable owner",
    cell: (info) => <OwnerText project={info.row.original} />,
    meta: { headClassName: "w-[16%]" },
  }),
  column.accessor(teamNames, {
    id: "teams",
    header: "Teams",
    cell: (info) => <span className="block truncate">{info.getValue()}</span>,
    meta: { headClassName: "w-[14%]" },
  }),
  column.accessor("targetDate", {
    id: "targetDate",
    header: "Target date",
    cell: (info) => <DateText value={info.getValue()} format={formatCalendarDate} />,
    meta: { headClassName: "w-[11%]" },
  }),
  column.accessor("updatedAt", {
    id: "updatedAt",
    header: "Updated",
    cell: (info) => <UpdatedText value={info.getValue()} />,
    meta: { headClassName: "w-[19%]" },
  }),
];

/** The rail (768–1023 px) keeps the priority columns only. */
const RAIL_HIDDEN_COLUMNS: VisibilityState = { teams: false, updatedAt: false };

export function ProjectTable({
  projects,
  compact,
  selectedId,
  onOpen,
}: {
  projects: ProjectListItem[];
  /** Narrow (rail) width: priority columns only. */
  compact: boolean;
  selectedId: string | null;
  onOpen: (project: ProjectListItem, trigger: HTMLElement | null) => void;
}) {
  return (
    <DataTable
      label="Projects"
      columns={PROJECT_COLUMNS}
      data={projects}
      getRowId={(project) => project.id}
      columnVisibility={compact ? RAIL_HIDDEN_COLUMNS : undefined}
      selectedRowId={selectedId}
      onRowClick={(project, row) =>
        onOpen(project, row.querySelector<HTMLElement>(`[${PEEK_TRIGGER_ATTRIBUTE}]`))
      }
    />
  );
}
