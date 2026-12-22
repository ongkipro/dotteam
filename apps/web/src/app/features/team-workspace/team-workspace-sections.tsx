import type { TeamWorkspace } from "@dotteam/shared/contracts/coordination";
import { Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useId, type ReactNode } from "react";
import { CustodyBadge, HandoverStatusBadge } from "@/components/coordination/handover-badges";
import { ProjectHealthBadge } from "@/components/coordination/project-health-badge";
import { ProjectProgressDisplay } from "@/components/coordination/project-progress-display";
import { WorkloadDisclaimer } from "@/components/coordination/workload-disclaimer";
import { DataState } from "@/components/data-state/data-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsMobile } from "../../hooks/use-mobile";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import { lifecycleLabel, memberRoleLabel } from "./team-workspace-display";

// Sections of one Team Workspace (`ui.team-workspace`, TASK-088, UI-07), in
// the docs/spec/04 UI-07 reading order: the team's open projects (live health
// and progress from the coordination kit), its open handovers, its members
// with their open assigned work, and the latest posted updates. Every row is
// what the server returned for the reader's visible projects; the workload
// counts are coordination signals with `Capacity: Unknown`, never hours,
// utilization or a ranking, so members stay in the API's name order.

const ROW_LINK_CLASS =
  "inline-flex min-h-11 items-center self-start rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:text-brand hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6";

function WorkspaceSection({
  section,
  title,
  description,
  children,
}: {
  /** `data-team-section` hook for tests and the UI gate. */
  section: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-team-section={section} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
          {title}
        </h2>
        {description}
      </div>
      {children}
    </section>
  );
}

function TruncatedNote({ children }: { children: ReactNode }) {
  return (
    <p data-slot="team-section-truncated" className="text-sm text-text-secondary">
      {children}
    </p>
  );
}

function ProjectMeta({ project }: { project: TeamWorkspace["projects"][number] }) {
  return (
    <span className="flex flex-col gap-0.5 text-sm text-text-secondary">
      <span>
        {lifecycleLabel(project.lifecycle)}
        {project.targetDate === null ? null : (
          <>
            {" · Target "}
            <time dateTime={project.targetDate} className="tabular-nums">
              {formatCalendarDate(project.targetDate)}
            </time>
          </>
        )}
      </span>
      {project.nextMilestone === null ? null : (
        <span data-slot="project-next-milestone" className="[overflow-wrap:anywhere]">
          Next milestone: {project.nextMilestone.name} ·{" "}
          <time dateTime={project.nextMilestone.targetDate} className="tabular-nums">
            {formatCalendarDate(project.nextMilestone.targetDate)}
          </time>
        </span>
      )}
    </span>
  );
}

export function TeamProjectsSection({ workspace }: { workspace: TeamWorkspace }) {
  const { projects } = workspace;
  return (
    <WorkspaceSection section="projects" title="Projects">
      {projects.length === 0 ? (
        <DataState
          state="empty"
          title="No open projects"
          description="Draft, active and on-hold projects of this team that you can see appear here."
          className="py-0"
        />
      ) : (
        <ul aria-label="Team projects" className="divide-y divide-border rounded-lg border border-border bg-background">
          {projects.map((project) => (
            <li
              key={project.id}
              data-slot="team-project"
              data-project-id={project.id}
              className="grid min-w-0 gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1.2fr)_minmax(0,1fr)] lg:gap-6"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <Link
                  to="/app/projects/$projectId"
                  params={{ projectId: project.id }}
                  data-slot="team-project-name"
                  className={ROW_LINK_CLASS}
                >
                  {project.name}
                </Link>
                <ProjectMeta project={project} />
              </div>
              <ProjectHealthBadge health={project.health} />
              <ProjectProgressDisplay progress={project.progress} />
            </li>
          ))}
        </ul>
      )}
      {workspace.projectsTruncated ? (
        <TruncatedNote>
          Showing the {projects.length} most recently updated projects. Open Projects to see the rest.
        </TruncatedNote>
      ) : null}
    </WorkspaceSection>
  );
}

/** Feature-local escalation flag: the kit has status and custody badges only. */
function HandoverEscalation({ escalatedAt }: { escalatedAt: string }) {
  return (
    <span data-slot="handover-escalation" className="inline-flex items-center gap-1.5 text-sm font-medium text-warning-text">
      <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
      Escalated{" "}
      <time dateTime={escalatedAt} className="font-normal tabular-nums">
        {formatWibInstant(escalatedAt)}
      </time>
    </span>
  );
}

export function TeamHandoversSection({ workspace }: { workspace: TeamWorkspace }) {
  const { handovers } = workspace;
  return (
    <WorkspaceSection section="handovers" title="Open handovers">
      {handovers.length === 0 ? (
        <DataState
          state="empty"
          title="No open handovers"
          description="Handovers this team sends or receives on projects you can see appear here until they close."
          className="py-0"
        />
      ) : (
        <ul aria-label="Open handovers" className="divide-y divide-border rounded-lg border border-border bg-background">
          {handovers.map((handover) => (
            <li
              key={handover.id}
              data-slot="team-handover"
              data-handover-id={handover.id}
              className="flex min-w-0 flex-col gap-1.5 px-4 py-3"
            >
              <Link
                to="/app/projects/$projectId/handovers"
                params={{ projectId: handover.project.id }}
                data-slot="team-handover-title"
                className={ROW_LINK_CLASS}
              >
                {handover.title}
              </Link>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <HandoverStatusBadge status={handover.status} />
                <CustodyBadge handover={handover} />
                {handover.escalatedAt === null ? null : <HandoverEscalation escalatedAt={handover.escalatedAt} />}
              </div>
              <p className="text-sm text-text-secondary [overflow-wrap:anywhere]">
                {handover.project.name} · From {handover.sendingTeam.name} to {handover.receivingTeam.name}
                {handover.offeredAt === null ? null : (
                  <>
                    {" · Offered "}
                    <time dateTime={handover.offeredAt} className="tabular-nums">
                      {formatWibInstant(handover.offeredAt)}
                    </time>
                  </>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
      {workspace.handoversTruncated ? (
        <TruncatedNote>Showing the {handovers.length} most recently changed open handovers.</TruncatedNote>
      ) : null}
    </WorkspaceSection>
  );
}

type WorkloadRow = TeamWorkspace["workload"]["members"][number] & { role: string };

const WORKLOAD_COLUMNS = [
  { key: "openTaskCount", label: "Open tasks" },
  { key: "inProgressCount", label: "In progress" },
  { key: "inReviewCount", label: "In review" },
  { key: "overdueCount", label: "Overdue" },
  { key: "projectCount", label: "Projects" },
] as const satisfies readonly { key: keyof WorkloadRow; label: string }[];

function WorkloadTable({ rows }: { rows: readonly WorkloadRow[] }) {
  return (
    <Table aria-label="Members and open assigned work" data-workload-view="table">
      <TableHeader>
        <TableRow>
          <TableHead>Member</TableHead>
          <TableHead>Role</TableHead>
          {WORKLOAD_COLUMNS.map((column) => (
            <TableHead key={column.key} className="text-end">
              {column.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.user.id} data-slot="workload-member" data-user-id={row.user.id}>
            <TableCell className="font-medium whitespace-normal text-foreground [overflow-wrap:anywhere]">
              {row.user.name}
            </TableCell>
            <TableCell className="text-text-secondary">{row.role}</TableCell>
            {WORKLOAD_COLUMNS.map((column) => (
              <TableCell key={column.key} data-count={column.key} className="text-end tabular-nums">
                {row[column.key]}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Below 768 px: one stacked row per member, so the page never scrolls sideways. */
function WorkloadList({ rows }: { rows: readonly WorkloadRow[] }) {
  return (
    <ul
      aria-label="Members and open assigned work"
      data-workload-view="list"
      className="divide-y divide-border rounded-lg border border-border bg-background"
    >
      {rows.map((row) => (
        <li key={row.user.id} data-slot="workload-member" data-user-id={row.user.id} className="flex flex-col gap-2 px-4 py-3">
          <span className="flex flex-col">
            <span className="font-medium break-words text-foreground [overflow-wrap:anywhere]">{row.user.name}</span>
            <span className="text-sm text-text-secondary">{row.role}</span>
          </span>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            {WORKLOAD_COLUMNS.map((column) => (
              <div key={column.key} className="flex items-baseline justify-between gap-2">
                <dt className="text-text-secondary">{column.label}</dt>
                <dd data-count={column.key} className="font-medium text-foreground tabular-nums">
                  {row[column.key]}
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

export function TeamMembersWorkloadSection({ workspace }: { workspace: TeamWorkspace }) {
  const mobile = useIsMobile();
  const roles = new Map(workspace.members.map((member) => [member.id, memberRoleLabel(member.role)]));
  const rows: WorkloadRow[] = workspace.workload.members.map((member) => ({
    ...member,
    role: roles.get(member.user.id) ?? "",
  }));
  return (
    <WorkspaceSection
      section="members-workload"
      title="Members and workload"
      description={<WorkloadDisclaimer />}
    >
      {rows.length === 0 ? (
        <DataState
          state="empty"
          title="No active members"
          description="Active members of this team appear here."
          className="py-0"
        />
      ) : mobile ? (
        <WorkloadList rows={rows} />
      ) : (
        <WorkloadTable rows={rows} />
      )}
    </WorkspaceSection>
  );
}

export function TeamUpdatesSection({ workspace }: { workspace: TeamWorkspace }) {
  const { updates } = workspace;
  return (
    <WorkspaceSection section="updates" title="Latest updates">
      {updates.length === 0 ? (
        <DataState
          state="empty"
          title="No posted updates yet"
          description="Updates posted on this team's projects that you can see appear here."
          className="py-0"
        />
      ) : (
        <ul aria-label="Latest updates" className="divide-y divide-border rounded-lg border border-border bg-background">
          {updates.map((update) => (
            <li
              key={update.id}
              data-slot="team-update"
              data-update-id={update.id}
              className="flex min-w-0 flex-col gap-1 px-4 py-3"
            >
              <Link
                to="/app/projects/$projectId/updates"
                params={{ projectId: update.project.id }}
                data-slot="team-update-project"
                className={ROW_LINK_CLASS}
              >
                {update.project.name}
              </Link>
              <p className="text-sm text-text-secondary [overflow-wrap:anywhere]">
                {update.author.name} · Period{" "}
                <time dateTime={update.periodStart} className="tabular-nums">
                  {formatCalendarDate(update.periodStart)}
                </time>
                {" – "}
                <time dateTime={update.periodEnd} className="tabular-nums">
                  {formatCalendarDate(update.periodEnd)}
                </time>
                {" · Posted "}
                <time dateTime={update.postedAt} className="tabular-nums">
                  {formatWibInstant(update.postedAt)}
                </time>
              </p>
              {update.summaryExcerpt === "" ? null : (
                <p data-slot="team-update-excerpt" className="text-sm whitespace-pre-line text-foreground [overflow-wrap:anywhere]">
                  {update.summaryExcerpt}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </WorkspaceSection>
  );
}
