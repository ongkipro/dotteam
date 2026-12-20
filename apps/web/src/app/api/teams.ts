import {
  teamCommandResponseSchema,
  teamListResponseSchema,
  type TeamCommandResponse,
} from "@dotteam/shared/contracts/teams";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";
import { memberQueryKeys } from "./members";

// Typed TanStack Query hooks over the team API (TASK-040, `identity.teams`).
// Every call goes through `apiRequest`, so responses are validated against the
// shared contract and failures arrive as `ApiError`. Commands are `owner`-only
// and take one idempotency key per open dialog, reused on every retry.

const TEAMS_PATH = "/api/v1/teams";

const TEAMS_KEY = ["teams"] as const;

export const teamQueryKeys = {
  all: TEAMS_KEY,
  list: () => [...TEAMS_KEY, "list"] as const,
};

function pageQuery(cursor: string | null): string {
  return cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
}

/** Paged team list ordered by name; `fetchNextPage` follows `nextCursor`. */
export function useTeamList() {
  return useInfiniteQuery({
    queryKey: teamQueryKeys.list(),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${TEAMS_PATH}${pageQuery(pageParam)}`, { schema: teamListResponseSchema, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

interface TeamCommandRequest {
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  json: unknown;
  idempotencyKey: string;
}

function sendTeamCommand({ method, path, json, idempotencyKey }: TeamCommandRequest) {
  return apiRequest(path, {
    method,
    json,
    headers: { "Idempotency-Key": idempotencyKey },
    schema: teamCommandResponseSchema,
  });
}

function teamPath(teamId: string): string {
  return `${TEAMS_PATH}/${encodeURIComponent(teamId)}`;
}

/** Refreshes team lists and the member directory (team ids and counts change). */
function useTeamCommand<Variables>(toRequest: (variables: Variables) => TeamCommandRequest) {
  const queryClient = useQueryClient();
  return useMutation<TeamCommandResponse, ApiError, Variables>({
    mutationFn: (variables) => sendTeamCommand(toRequest(variables)),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: teamQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: memberQueryKeys.directory() }),
      ]);
    },
  });
}

export interface CreateTeamVariables {
  name: string;
  idempotencyKey: string;
}

/** Creates a team; a duplicate name fails with `VALIDATION_FAILED` on `name`. */
export function useCreateTeam() {
  return useTeamCommand(({ name, idempotencyKey }: CreateTeamVariables) => ({
    method: "POST",
    path: TEAMS_PATH,
    json: { name },
    idempotencyKey,
  }));
}

export interface RenameTeamVariables {
  teamId: string;
  name: string;
  expectedVersion: number;
  idempotencyKey: string;
}

/** Renames a team; a stale `expectedVersion` fails with `VERSION_CONFLICT`. */
export function useRenameTeam() {
  return useTeamCommand(({ teamId, name, expectedVersion, idempotencyKey }: RenameTeamVariables) => ({
    method: "PATCH",
    path: teamPath(teamId),
    json: { name, expectedVersion },
    idempotencyKey,
  }));
}

export interface TeamMemberVariables {
  teamId: string;
  /** The member's user id (the directory `id`). */
  userId: string;
  expectedVersion: number;
  idempotencyKey: string;
}

/** Adds an active member to a team. */
export function useAddTeamMember() {
  return useTeamCommand(({ teamId, userId, expectedVersion, idempotencyKey }: TeamMemberVariables) => ({
    method: "POST",
    path: `${teamPath(teamId)}/members`,
    json: { userId, expectedVersion },
    idempotencyKey,
  }));
}

/**
 * Removes a member from a team. A removal that would leave a project's
 * accountable owner outside its teams fails with `VALIDATION_FAILED` and
 * reason `ACCOUNTABLE_OWNER_OUTSIDE_TEAMS`, naming the projects on `userId`.
 */
export function useRemoveTeamMember() {
  return useTeamCommand(({ teamId, userId, expectedVersion, idempotencyKey }: TeamMemberVariables) => ({
    method: "DELETE",
    path: `${teamPath(teamId)}/members/${encodeURIComponent(userId)}`,
    json: { expectedVersion },
    idempotencyKey,
  }));
}
