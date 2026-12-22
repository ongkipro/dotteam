import {
  calendarResponseSchema,
  coordinationQueryString,
  missingCheckinsResponseSchema,
  teamWorkspaceListResponseSchema,
  teamWorkspaceResponseSchema,
  weeklySummaryResponseSchema,
  type CalendarQueryInput,
} from "@dotteam/shared/contracts/coordination";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "./client";

// Typed TanStack Query hooks over the coordination reads (TASK-084,
// `domain.team-workspace`, `domain.calendar`, `domain.weekly-summary`).
// Every call goes through `apiRequest`, so responses are validated against
// the shared contract and failures arrive as `ApiError`: a team outside the
// reader's scope is `NOT_FOUND` (render a neutral not-found), `Staff` reading
// missing check-ins is `FORBIDDEN` (hide the section), and an out-of-range
// calendar window, a non-Monday or future `weekStart` and a weekend or future
// check-in `date` are `VALIDATION_FAILED` with field errors.

const COORDINATION_KEY = ["coordination"] as const;

export const coordinationQueryKeys = {
  all: COORDINATION_KEY,
  teamWorkspaces: () => [...COORDINATION_KEY, "team-workspaces"] as const,
  teamWorkspace: (teamId: string) => [...COORDINATION_KEY, "team-workspaces", teamId] as const,
  calendar: (query: CalendarQueryInput) =>
    [
      ...COORDINATION_KEY,
      "calendar",
      { from: query.from, to: query.to, projectId: query.projectId ?? null, teamId: query.teamId ?? null },
    ] as const,
  weeklySummary: (weekStart: string | null) => [...COORDINATION_KEY, "weekly-summary", weekStart] as const,
  missingCheckins: (date: string | null) => [...COORDINATION_KEY, "missing-checkins", date] as const,
};

/** Team workspaces the reader may open, ordered by name. */
export function useTeamWorkspaces() {
  return useQuery({
    queryKey: coordinationQueryKeys.teamWorkspaces(),
    queryFn: ({ signal }) =>
      apiRequest("/api/v1/team-workspaces", { schema: teamWorkspaceListResponseSchema, signal }),
  });
}

/** One team's workspace; a team outside the reader's scope fails with `NOT_FOUND`. */
export function useTeamWorkspace(teamId: string) {
  return useQuery({
    queryKey: coordinationQueryKeys.teamWorkspace(teamId),
    queryFn: ({ signal }) =>
      apiRequest(`/api/v1/team-workspaces/${encodeURIComponent(teamId)}`, {
        schema: teamWorkspaceResponseSchema,
        signal,
      }),
  });
}

/** Calendar items between two WIB dates (inclusive, at most 93 days). */
export function useCalendar(query: CalendarQueryInput) {
  return useQuery({
    queryKey: coordinationQueryKeys.calendar(query),
    queryFn: ({ signal }) =>
      apiRequest(
        `/api/v1/calendar${coordinationQueryString({
          from: query.from,
          to: query.to,
          projectId: query.projectId,
          teamId: query.teamId,
        })}`,
        { schema: calendarResponseSchema, signal },
      ),
  });
}

/** The Mon–Sun WIB summary of `weekStart` (a Monday), or of the current week when `null`. */
export function useWeeklySummary(weekStart: string | null) {
  return useQuery({
    queryKey: coordinationQueryKeys.weeklySummary(weekStart),
    queryFn: ({ signal }) =>
      apiRequest(`/api/v1/weekly-summary${coordinationQueryString({ weekStart: weekStart ?? undefined })}`, {
        schema: weeklySummaryResponseSchema,
        signal,
      }),
  });
}

/**
 * Members without a check-in on a WIB workday (today when `null`). Leaders
 * only: pass `enabled: false` for `Staff`, who would get `FORBIDDEN`.
 */
export function useMissingCheckins(date: string | null, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: coordinationQueryKeys.missingCheckins(date),
    queryFn: ({ signal }) =>
      apiRequest(`/api/v1/checkins/missing${coordinationQueryString({ date: date ?? undefined })}`, {
        schema: missingCheckinsResponseSchema,
        signal,
      }),
    enabled: options.enabled ?? true,
  });
}
