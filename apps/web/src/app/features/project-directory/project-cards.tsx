import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { formatCalendarDate } from "../../lib/format";
import { lifecycleLabel, NOT_SET, teamNames } from "./project-display";

// UI-02 card list (< 768 px): one tappable card per project. Long names wrap;
// nothing scrolls sideways.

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
        <li key={project.id} data-row-id={project.id}>
          <button
            type="button"
            data-peek-trigger=""
            onClick={(event) => onOpen(project, event.currentTarget)}
            className="flex min-h-13 w-full flex-col items-start gap-1 px-4 py-3 text-start outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="text-base font-medium break-words text-foreground [overflow-wrap:anywhere]">
              {project.name}
            </span>
            <span className="text-sm text-text-secondary">
              {lifecycleLabel(project.lifecycle)} · {project.owner.name}
              {project.needsOwner ? (
                <span className="font-medium text-warning-text"> · Needs owner</span>
              ) : null}
            </span>
            <span className="text-sm text-text-secondary [overflow-wrap:anywhere]">{teamNames(project)}</span>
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
          </button>
        </li>
      ))}
    </ul>
  );
}
