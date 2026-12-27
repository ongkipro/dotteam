import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { Badge } from "@/components/ui/badge";
import { formatCalendarDate } from "../../lib/format";
import { lifecycleLabel, NOT_SET, teamNames } from "./project-display";
import { NextMilestoneText, RowHealth } from "./project-plan-cells";

// UI-02 card list (< 768 px): one tappable card per project with its live
// health and next milestone (TASK-092). Long names wrap; nothing scrolls
// sideways.

export function ProjectCards({
  projects,
  onOpen,
}: {
  projects: ProjectListItem[];
  onOpen: (project: ProjectListItem, trigger: HTMLElement) => void;
}) {
  return (
    <ul aria-label="Projects" className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
      {projects.map((project) => (
        <li
          key={project.id}
          data-row-id={project.id}
          className="relative flex min-h-13 flex-col items-start gap-1 px-4 py-3 hover:bg-surface has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-inset"
        >
          {/* The name's button stretches over the whole card, so the card is one target. */}
          <button
            type="button"
            data-peek-trigger=""
            onClick={(event) => onOpen(project, event.currentTarget)}
            className="text-start outline-none after:absolute after:inset-0 after:content-['']"
          >
            <span className="text-base font-medium break-words text-foreground [overflow-wrap:anywhere]">
              {project.name}
            </span>
          </button>
          {project.archivedAt !== null ? (
            <Badge variant="outline" data-slot="archived-badge">
              Archived
            </Badge>
          ) : null}
          <span className="text-sm text-text-secondary">
            {lifecycleLabel(project.lifecycle)} · {project.owner.name}
            {project.needsOwner ? <span className="font-medium text-warning-text"> · Needs owner</span> : null}
          </span>
          <span className="text-sm text-text-secondary [overflow-wrap:anywhere]">{teamNames(project)}</span>
          <RowHealth health={project.health} withTooltip={false} className="w-full" />
          <span className="text-sm text-text-secondary">
            Next milestone: <NextMilestoneText milestone={project.nextMilestone} layout="inline" />
          </span>
          <span className="text-sm text-text-secondary">
            Target date:{" "}
            {project.targetDate === null ? (
              NOT_SET
            ) : (
              <time dateTime={project.targetDate} className="tabular-nums">
                {formatCalendarDate(project.targetDate)}
              </time>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
