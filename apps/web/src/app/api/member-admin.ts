import {
  memberCommandResponseSchema,
  memberOwnedProjectsResponseSchema,
  reassignProjectOwnerResponseSchema,
  type AssignableMemberRole,
  type MemberCommandResponse,
  type ProjectTransfer,
  type ReassignProjectOwnerResponse,
} from "@dotteam/shared/contracts/member-admin";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";
import { memberQueryKeys } from "./members";
import { projectQueryKeys } from "./projects";
import { teamQueryKeys } from "./teams";

// Typed TanStack Query hooks over the owner-only member administration API
// (TASK-051, `identity.offboarding`, `domain.project-ownership`). Every call
// goes through `apiRequest`, so responses are validated against the shared
// contract and failures arrive as `ApiError`. Commands take one idempotency
// key per open dialog, reused on every retry, and send the version the dialog
// loaded.

const MEMBERS_PATH = "/api/v1/members";
const PROJECTS_PATH = "/api/v1/projects";

export const memberAdminQueryKeys = {
  ownedProjects: (userId: string) => [...memberQueryKeys.all, "owned-projects", userId] as const,
};

function memberPath(userId: string, action: string): string {
  return `${MEMBERS_PATH}/${encodeURIComponent(userId)}/${action}`;
}

/** Open projects a member owns (suspend confirmation, removal and demotion transfers). */
export function useMemberOwnedProjects(userId: string) {
  return useQuery({
    queryKey: memberAdminQueryKeys.ownedProjects(userId),
    queryFn: ({ signal }) =>
      apiRequest(memberPath(userId, "owned-projects"), { schema: memberOwnedProjectsResponseSchema, signal }),
  });
}

/** Refreshes members, owned projects, projects and teams (memberships and owners change). */
function useOwnerCommand<Variables, Response>(send: (variables: Variables) => Promise<Response>) {
  const queryClient = useQueryClient();
  return useMutation<Response, ApiError, Variables>({
    mutationFn: send,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: memberQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: projectQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: teamQueryKeys.all }),
      ]);
    },
  });
}

interface MemberCommandBase {
  /** The member's user id (the directory `id`). */
  userId: string;
  /** The membership `version` the dialog loaded. */
  expectedVersion: number;
  idempotencyKey: string;
}

function sendMemberCommand(
  method: "PUT" | "POST",
  userId: string,
  action: string,
  json: unknown,
  idempotencyKey: string,
): Promise<MemberCommandResponse> {
  return apiRequest(memberPath(userId, action), {
    method,
    json,
    headers: { "Idempotency-Key": idempotencyKey },
    schema: memberCommandResponseSchema,
  });
}

export interface ChangeMemberRoleVariables extends MemberCommandBase {
  role: AssignableMemberRole;
  /** One per open owned project when demoting to Staff; otherwise empty. */
  transfers?: ProjectTransfer[];
}

/**
 * Changes a member's role among Director, CTO and Staff. A demotion to Staff
 * of a project owner without every transfer fails with `VALIDATION_FAILED`
 * and reason `TRANSFER_REQUIRED`.
 */
export function useChangeMemberRole() {
  return useOwnerCommand(({ userId, role, expectedVersion, transfers, idempotencyKey }: ChangeMemberRoleVariables) =>
    sendMemberCommand("PUT", userId, "role", { role, expectedVersion, transfers }, idempotencyKey),
  );
}

export interface SuspendMemberVariables extends MemberCommandBase {
  reason: string;
}

/** Suspends a member: sessions and reset links end; owned open projects need an owner. */
export function useSuspendMember() {
  return useOwnerCommand(({ userId, reason, expectedVersion, idempotencyKey }: SuspendMemberVariables) =>
    sendMemberCommand("POST", userId, "suspend", { reason, expectedVersion }, idempotencyKey),
  );
}

/** Reinstates a suspended member; projects they still own no longer need an owner. */
export function useReinstateMember() {
  return useOwnerCommand(({ userId, expectedVersion, idempotencyKey }: MemberCommandBase) =>
    sendMemberCommand("POST", userId, "reinstate", { expectedVersion }, idempotencyKey),
  );
}

export interface RemoveMemberVariables extends MemberCommandBase {
  reason: string;
  /** One eligible transfer per open project the member owns. */
  transfers: ProjectTransfer[];
}

/** Removes a member for good (terminal); fails with reason `TRANSFER_REQUIRED` while a transfer is missing. */
export function useRemoveMember() {
  return useOwnerCommand(({ userId, reason, expectedVersion, transfers, idempotencyKey }: RemoveMemberVariables) =>
    sendMemberCommand("POST", userId, "remove", { reason, expectedVersion, transfers }, idempotencyKey),
  );
}

export interface ReassignProjectOwnerVariables {
  projectId: string;
  ownerUserId: string;
  /** The project `version` the dialog loaded. */
  expectedVersion: number;
  idempotencyKey: string;
}

/** Hands a non-closed project to an eligible owner and clears its needs-owner flag. */
export function useReassignProjectOwner() {
  return useOwnerCommand(
    ({ projectId, ownerUserId, expectedVersion, idempotencyKey }: ReassignProjectOwnerVariables): Promise<ReassignProjectOwnerResponse> =>
      apiRequest(`${PROJECTS_PATH}/${encodeURIComponent(projectId)}/owner`, {
        method: "PUT",
        json: { ownerUserId, expectedVersion },
        headers: { "Idempotency-Key": idempotencyKey },
        schema: reassignProjectOwnerResponseSchema,
      }),
  );
}
