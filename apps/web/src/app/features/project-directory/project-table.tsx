import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { createColumnHelper, type VisibilityState } from "@tanstack/react-table";
import { useRef, useState } from "react";
import { DataTable } from "@/components/data-table/data-table";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatCalendarDate, formatRoleLabel } from "../../lib/format";
import { lifecycleLabel, NOT_SET, teamNames } from "./project-display";
import { NextMilestoneText, RowHealth } from "./project-plan-cells";

// UI-02 table (>= 768 px): Name, Lifecycle, Health, Accountable owner, Teams,
// Next milestone, Target date (TASK-092). Lifecycle is text, health is the
// kit badge (never color alone), dates are tabular; a long name is truncated
// and its full text is the button's name and, when cut, a tooltip. The name
// button is the row's 24 px keyboard target (WCAG 2.5.8). With Health and
// Next milestone in the row, the Updated instant lives in the peek, so no
// cell crowds another at 1366 px (contract escalation, Lane 2). Lifecycle is
// 100 px wide, the least that holds "Completed" at 1024 px.

/** Marks the control a peek returns focus to. */
export const PEEK_TRIGGER_ATTRIBUTE = "data-peek-trigger";

const column = createColumnHelper<ProjectListItem>();

function ProjectNameButton({ name }: { name: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // Only a name that is actually cut gets the tooltip.
  function changeOpen(next: boolean) {
    const element = ref.current;
    setOpen(
      next &&
        element !== null &&
        (element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1),
    );
  }
  return (
    <Tooltip open={open} onOpenChange={changeOpen}>
      <TooltipTrigger asChild>
        <button
          ref={ref}
          type="button"
          data-peek-trigger=""
          className="-my-0.5 line-clamp-3 w-full rounded-sm py-0.5 text-start font-medium break-words text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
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

/** Accountable owner, with an explained needs-owner flag (no unexplained dot). */
export function OwnerText({ project }: { project: ProjectListItem }) {
  return (
    <>
      <span className="block break-words">{project.owner.name}</span>
      {project.needsOwner ? (
        <span className="block text-xs font-medium text-warning-text">Needs owner</span>
      ) : null}
    </>
  );
}

/** Multi-line health cells: every cell starts at the row's top edge. */
const ROW_TOP = "align-top";

const PROJECT_COLUMNS = [
  column.accessor("name", {
    id: "name",
    header: "Name",
    cell: (info) => (
      <>
        <ProjectNameButton name={info.getValue()} />
        {info.row.original.archivedAt !== null ? (
          <Badge variant="outline" data-slot="archived-badge" className="mt-1">
            Archived
          </Badge>
        ) : null}
      </>
    ),
    meta: { cellClassName: `${ROW_TOP} whitespace-normal` },
  }),
  column.accessor("lifecycle", {
    id: "lifecycle",
    header: "Lifecycle",
    cell: (info) => lifecycleLabel(info.getValue()),
    meta: { headClassName: "w-24", cellClassName: ROW_TOP },
  }),
  column.accessor("health", {
    id: "health",
    header: "Health",
    cell: (info) => <RowHealth health={info.getValue()} />,
    meta: { headClassName: "w-[18%] lg:w-[16%]", cellClassName: `${ROW_TOP} whitespace-normal` },
  }),
  column.accessor((project) => project.owner.name, {
    id: "owner",
    header: () => formatRoleLabel("owner"),
    cell: (info) => <OwnerText project={info.row.original} />,
    meta: {
      headClassName: "w-[18%] lg:w-[13%]",
      headerAriaLabel: "Accountable owner",
      cellClassName: `${ROW_TOP} whitespace-normal`,
    },
  }),
  column.accessor(teamNames, {
    id: "teams",
    header: "Teams",
    cell: (info) => <span className="block break-words [overflow-wrap:anywhere]">{info.getValue()}</span>,
    meta: { headClassName: "w-[11%]", cellClassName: `${ROW_TOP} whitespace-normal` },
  }),
  column.accessor("nextMilestone", {
    id: "nextMilestone",
    header: "Next milestone",
    cell: (info) => <NextMilestoneText milestone={info.getValue()} layout="cell" />,
    meta: { headClassName: "w-[18%] lg:w-[14%]", cellClassName: ROW_TOP },
  }),
  column.accessor("targetDate", {
    id: "targetDate",
    header: "Target date",
    cell: (info) => <DateText value={info.getValue()} format={formatCalendarDate} />,
    meta: { headClassName: "w-[10%]", cellClassName: `${ROW_TOP} whitespace-normal` },
  }),
];

/** The rail (768–1023 px) keeps the priority columns only. */
const RAIL_HIDDEN_COLUMNS: VisibilityState = { teams: false, targetDate: false };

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
