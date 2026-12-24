import {
  archiveProjectResponseSchema,
  clientJourneyResponseSchema,
  createShareLinkResponseSchema,
  revokeAllShareLinksResponseSchema,
  shareLinkCommandResponseSchema,
  shareLinkListResponseSchema,
  type ArchiveProjectInput,
  type ArchiveProjectResponse,
  type CreateShareLinkInput,
  type CreateShareLinkResponse,
  type PublicationCadenceRequest,
  type RevokeAllShareLinksRequest,
  type RevokeAllShareLinksResponse,
  type RevokeShareLinkInput,
  type ShareLinkCommandResponse,
  type UnarchiveProjectRequest,
} from "@dotteam/shared/contracts/client-journey";
import { projectCommandResponseSchema, type ProjectCommandResponse } from "@dotteam/shared/contracts/projects";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { apiRequest, type ApiError } from "./client";
import { projectQueryKeys } from "./projects";

// Client sharing API of the web client (TASK-104, `ui.client-sharing`): share
// links, revocation, archive, unarchive and publication cadence (TASK-101).
//
// One-time URL rule: `createShareLink` answers with the only copy of a link's
// token, so it is a plain function and must never become a `useMutation` (the
// mutation cache keeps results) or a query. Every other call here carries no
// token and uses the usual hooks.

const CLIENT_SHARING_KEY = ["client-sharing"] as const;

export const clientSharingQueryKeys = {
  project: (projectId: string) => [...CLIENT_SHARING_KEY, projectId] as const,
  links: (projectId: string) => [...CLIENT_SHARING_KEY, projectId, "links"] as const,
  publication: (projectId: string) => [...CLIENT_SHARING_KEY, projectId, "publication"] as const,
};

/** A create that has not answered by then is treated as "outcome unknown" and can be retried with its key. */
const CREATE_TIMEOUT_MS = 30_000;

function projectPath(projectId: string, suffix: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/${suffix}`;
}

/** Every link of the project, newest first; no row carries a token. */
export function useShareLinks(projectId: string) {
  return useQuery({
    queryKey: clientSharingQueryKeys.links(projectId),
    queryFn: ({ signal }) =>
      apiRequest(projectPath(projectId, "share-links"), { schema: shareLinkListResponseSchema, signal }),
  });
}

/** Version of the current publication, which a `Final Handover` link pins; `null` while nothing is published. */
export function useCurrentPubVersion(projectId: string) {
  return useQuery({
    queryKey: clientSharingQueryKeys.publication(projectId),
    queryFn: ({ signal }) =>
      apiRequest(projectPath(projectId, "client"), { schema: clientJourneyResponseSchema, signal }),
    select: ({ journey }) =>
      journey.history.find((publication) => publication.id === journey.currentPublicationId)?.pubVersion ?? null,
  });
}

/** Creates a link. The result holds the one-time token: keep it in component state only. */
export function createShareLink(
  projectId: string,
  input: CreateShareLinkInput,
  idempotencyKey: string,
): Promise<CreateShareLinkResponse> {
  return apiRequest(projectPath(projectId, "share-links"), {
    method: "POST",
    json: input,
    headers: { "Idempotency-Key": idempotencyKey },
    schema: createShareLinkResponseSchema,
    signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
  });
}

/** Refetches what a sharing write can change: links, publication state and every project read. */
export function useRefreshSharing(projectId: string) {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: clientSharingQueryKeys.project(projectId) }),
      queryClient.invalidateQueries({ queryKey: projectQueryKeys.all }),
    ]);
  };
}

interface SharingWriteVariables<Input> {
  input: Input;
  /** One key per open dialog, reused on every retry of that dialog. */
  idempotencyKey: string;
}

function useSharingWrite<Input, Result>(
  projectId: string,
  request: (input: Input) => { method: "POST" | "PUT"; suffix: string; json: unknown },
  schema: z.ZodType<Result>,
) {
  const refresh = useRefreshSharing(projectId);
  return useMutation<Result, ApiError, SharingWriteVariables<Input>>({
    mutationFn: ({ input, idempotencyKey }) => {
      const { method, suffix, json } = request(input);
      return apiRequest(projectPath(projectId, suffix), {
        method,
        json,
        headers: { "Idempotency-Key": idempotencyKey },
        schema,
      });
    },
    onSuccess: refresh,
  });
}

/** `POST …/share-links/:linkId/revoke` at the link's own version. */
export function useRevokeShareLink(projectId: string) {
  return useSharingWrite<RevokeShareLinkInput & { linkId: string }, ShareLinkCommandResponse>(
    projectId,
    ({ linkId, ...json }) => ({
      method: "POST",
      suffix: `share-links/${encodeURIComponent(linkId)}/revoke`,
      json,
    }),
    shareLinkCommandResponseSchema,
  );
}

export function useRevokeAllShareLinks(projectId: string) {
  return useSharingWrite<RevokeAllShareLinksRequest, RevokeAllShareLinksResponse>(
    projectId,
    (json) => ({ method: "POST", suffix: "share-links/revocations", json }),
    revokeAllShareLinksResponseSchema,
  );
}

export function useArchiveProject(projectId: string) {
  return useSharingWrite<ArchiveProjectInput, ArchiveProjectResponse>(
    projectId,
    (json) => ({ method: "POST", suffix: "archive", json }),
    archiveProjectResponseSchema,
  );
}

export function useUnarchiveProject(projectId: string) {
  return useSharingWrite<UnarchiveProjectRequest, ProjectCommandResponse>(
    projectId,
    (json) => ({ method: "POST", suffix: "unarchive", json }),
    projectCommandResponseSchema,
  );
}

export function useSetPublicationCadence(projectId: string) {
  return useSharingWrite<PublicationCadenceRequest, ProjectCommandResponse>(
    projectId,
    (json) => ({ method: "PUT", suffix: "publication-cadence", json }),
    projectCommandResponseSchema,
  );
}
