import type { HandoverStatus, OrgRole } from "@dotteam/shared";
import { teamWorkspaceResponseSchema, type TeamWorkspace } from "@dotteam/shared/contracts/coordination";
import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { HandoverStatusBadge } from "@/components/coordination/handover-badges";
import { HandoverEscalationBadge } from "@/components/coordination/handover-escalation-badge";
import { DataState } from "@/components/data-state/data-state";
import { apiRequest } from "../../api/client";
import { coordinationQueryKeys, useTeamWorkspaces } from "../../api/coordination";
import { formatWibInstant } from "../../lib/format";
import { FAILED_STATE_CLASS, neverRead, readFailed } from "./attention-state";
import { BOUNDED_LOADING_PULSE, OVERVIEW_LIST_LIMIT } from "./overview-definitions";
import { StaleNotice } from "./overview-section";

// UI-01 "Pending handovers" (`ui.workspace-overview`, TASK-092, DEC-022,
// `B03-L2-08`/`09`, AC-15): handovers awaiting the receiving team's
// Acknowledge (`offered`, `changes_requested`; the sending team keeps
// custody) on the teams the reader may open (`owner`: every team; everyone
// else: their own teams, as `GET /api/v1/team-workspaces` answers). There is
// no portfolio handover read, so the section composes the authorized Team
// Workspace reads, shares their cache with UI-07, and dedupes a handover that
// both its sending and receiving team list. A team read that is truncated or
// failed makes the total a lower bound ("At least N"), never an invented
// exact count; each per-team number drills down to that team's workspace,
// whose Open handovers list holds the same rows. The section loads on its
// own, so it never holds back the rest of the Overview.

/** Statuses that wait for the receiving team's Acknowledge. */
const PENDING_STATUSES: ReadonlySet<HandoverStatus> = new Set<HandoverStatus>(["offered", "changes_requested"]);

type WorkspaceHandover = TeamWorkspace["handovers"][number];

export interface TeamPendingCount {
  team: { id: string; name: string };
  count: number;
  /** The team's handover list was cut, so `count` is a lower bound. */
  truncated: boolean;
}

export interface PendingHandovers {
  /** Distinct pending handovers, escalated first, then the longest waiting offer. */
  items: WorkspaceHandover[];
  byTeam: TeamPendingCount[];
  /** A truncated or failed team read: the total is at least `items.length`. */
  lowerBound: boolean;
}

function isPending(handover: WorkspaceHandover): boolean {
  return PENDING_STATUSES.has(handover.status);
}

function waitingOrder(a: WorkspaceHandover, b: WorkspaceHandover): number {
  const escalated = Number(b.escalatedAt !== null) - Number(a.escalatedAt !== null);
  return escalated || (a.offeredAt ?? a.updatedAt).localeCompare(b.offeredAt ?? b.updatedAt) || a.id.localeCompare(b.id);
}

/** Pending handovers over the loaded team workspaces; `failedTeams` reads count toward the lower bound. */
export function pendingHandoversOf(workspaces: readonly TeamWorkspace[], failedTeams: number): PendingHandovers {
  const byId = new Map<string, WorkspaceHandover>();
  const byTeam: TeamPendingCount[] = [];
  let truncated = false;
  for (const workspace of workspaces) {
    const pending = workspace.handovers.filter(isPending);
    for (const handover of pending) byId.set(handover.id, handover);
    truncated ||= workspace.handoversTruncated;
    if (pending.length > 0 || workspace.handoversTruncated) {
      byTeam.push({ team: workspace.team, count: pending.length, truncated: workspace.handoversTruncated });
    }
  }
  return { items: [...byId.values()].sort(waitingOrder), byTeam, lowerBound: truncated || failedTeams > 0 };
}

/** `3 awaiting acknowledgment`, or `At least 20 awaiting acknowledgment` for a lower bound. */
export function pendingTotalText(count: number, lowerBound: boolean): string {
  return `${lowerBound ? "At least " : ""}${count} awaiting acknowledgment`;
}

type PendingSectionState = "loading" | "error" | "empty" | "ready" | "partial" | "stale";

/** The Team Workspace reads behind the section. */
// lazy: one team-workspace read per visible team (<= 10 in the DEC-032 envelope); upgrade = a portfolio handover field on the summary API if TASK-094 shows First Useful View > 3 s.
function usePendingHandovers() {
  const teams = useTeamWorkspaces();
  const teamIds = teams.data?.items.map((team) => team.id) ?? [];
  const reads = useQueries({
    queries: teamIds.map((teamId) => ({
      queryKey: coordinationQueryKeys.teamWorkspace(teamId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiRequest(`/api/v1/team-workspaces/${encodeURIComponent(teamId)}`, {
          schema: teamWorkspaceResponseSchema,
          signal,
        }),
    })),
  });
  const loaded = reads.flatMap((read) => (read.data === undefined ? [] : [read.data.workspace]));
  const failed = reads.filter(neverRead).length;
  const refreshFailed = [teams, ...reads].some((read) => read.data !== undefined && readFailed(read));

  let state: PendingSectionState;
  if (teams.data === undefined) state = neverRead(teams) ? "error" : "loading";
  else if (reads.some((read) => read.data === undefined && !neverRead(read))) state = "loading";
  else if (teamIds.length > 0 && failed === teamIds.length) state = "error";
  else if (failed > 0) state = "partial";
  else if (refreshFailed) state = "stale";
  else state = "ready";

  const pending = pendingHandoversOf(loaded, failed);
  if (state === "ready" && pending.items.length === 0 && !pending.lowerBound) state = "empty";

  return {
    state,
    pending,
    failedTeams: failed,
    teamCount: teamIds.length,
    retrying: teams.isFetching || reads.some((read) => read.isFetching),
    retry: () => {
      if (readFailed(teams)) void teams.refetch();
      for (const read of reads) if (readFailed(read)) void read.refetch();
    },
  };
}

/** Whose teams the section covers, in words. */
export function pendingHandoversScopeLabel(role: OrgRole): string {
  return role === "owner" ? "Handovers of all teams" : "Handovers of your teams";
}

export function PendingHandoversSection({ role }: { role: OrgRole }) {
  const headingId = useId();
  const { state, pending, failedTeams, teamCount, retrying, retry } = usePendingHandovers();

  let content;
  switch (state) {
    case "loading":
      content = (
        <DataState state="loading" label="Loading pending handovers…" rows={3} className={`py-0 ${BOUNDED_LOADING_PULSE}`} />
      );
      break;
    case "error":
      content = (
        <DataState state="error" title="Pending handovers could not be loaded." onRetry={retry} retrying={retrying} className={FAILED_STATE_CLASS} />
      );
      break;
    case "empty":
      content = (
        <DataState
          state="empty"
          title="No handovers waiting"
          description="Handovers your teams send or receive appear here until the receiving team acknowledges them."
          className="py-0"
        />
      );
      break;
    case "ready":
    case "partial":
    case "stale":
      content = (
        <>
          <p data-slot="pending-handovers-total" className="text-sm font-medium text-foreground">
            {pendingTotalText(pending.items.length, pending.lowerBound)}
          </p>
          {pending.items.length > 0 ? (
            <ul aria-labelledby={headingId} className="divide-y divide-border rounded-lg border border-border bg-background">
              {pending.items.slice(0, OVERVIEW_LIST_LIMIT).map((handover) => (
                <li key={handover.id} data-row-id={handover.id} data-handover-status={handover.status}>
                  <Link
                    to="/app/projects/$projectId/handovers"
                    params={{ projectId: handover.project.id }}
                    search={{ handover: handover.id }}
                    className="flex min-h-13 flex-col gap-1 rounded-lg px-4 py-2.5 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:min-h-11"
                  >
                    <span
                      data-slot="overview-handover-title"
                      className="text-base font-medium break-words text-foreground [overflow-wrap:anywhere] md:text-sm"
                    >
                      {handover.title}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-secondary">
                      <HandoverStatusBadge status={handover.status} />
                      {handover.escalatedAt !== null ? <HandoverEscalationBadge escalatedAt={handover.escalatedAt} /> : null}
                      <span className="[overflow-wrap:anywhere]">{handover.project.name}</span>
                      <span className="[overflow-wrap:anywhere]">
                        {handover.sendingTeam.name} to {handover.receivingTeam.name}
                      </span>
                      {handover.offeredAt !== null ? (
                        <span>
                          Offered{" "}
                          <time dateTime={handover.offeredAt} className="tabular-nums">
                            {formatWibInstant(handover.offeredAt)}
                          </time>
                        </span>
                      ) : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          {pending.byTeam.length > 0 ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="text-text-secondary">By team:</span>
              <ul aria-label="Pending handovers by team" className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {pending.byTeam.map((entry) => (
                  <li key={entry.team.id}>
                    <Link
                      to="/app/teams/$teamId"
                      params={{ teamId: entry.team.id }}
                      data-pending-team={entry.team.id}
                      className="inline-flex min-h-11 items-center rounded-md font-medium text-primary underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
                    >
                      {entry.team.name}: {entry.truncated ? "at least " : ""}
                      {entry.count}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {state === "partial" ? (
            <StaleNotice onRetry={retry} retrying={retrying}>
              {`Handovers of ${failedTeams} of ${teamCount} teams could not be loaded, so the total is incomplete.`}
            </StaleNotice>
          ) : null}
          {state === "stale" ? (
            <StaleNotice onRetry={retry} retrying={retrying}>
              Could not refresh. These handovers may be out of date.
            </StaleNotice>
          ) : null}
        </>
      );
      break;
  }

  return (
    <section aria-labelledby={headingId} data-overview-section="pending-handovers" data-section-state={state} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        Pending handovers
      </h2>
      <p data-slot="pending-handovers-scope" className="-mt-2 text-sm text-text-secondary">
        {pendingHandoversScopeLabel(role)} · awaiting the receiving team&apos;s acknowledgment
      </p>
      {content}
    </section>
  );
}
