import {
  clientJourneyResponseSchema,
  clientPreviewResponseSchema,
  clientPublicationCommandResponseSchema,
  deliverableCandidatesResponseSchema,
  saveClientDraftResponseSchema,
  type ClientJourneyResponse,
  type ClientPublicationCommandResponse,
  type PublishClientJourneyInput,
  type RecordExternalApprovalInput,
  type SaveClientDraftInput,
  type SaveClientDraftResponse,
  type WithdrawClientPublicationInput,
} from "@dotteam/shared/contracts/client-journey";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";
import { clientSharingQueryKeys } from "./client-sharing";

// Typed TanStack Query hooks over the client-journey API (TASK-100,
// `api.client-journey`) for the `UI-10` publication editor (TASK-103):
// journey state, draft save, exact preview, deliverable candidates, publish,
// withdrawals and external approvals. Failures arrive as `ApiError`; a `409`
// with `reason: "sources_changed"` needs a new preview, one without a reason a
// draft reload. Every write takes its `Idempotency-Key` from the caller.

export const clientPublicationQueryKeys = {
  /** `GET …/client`, one cache entry with the Sharing page, so a publish is visible there at once. */
  journey: clientSharingQueryKeys.publication,
  preview: (projectId: string, draftVersion: number | null) =>
    ["client-publications", "preview", projectId, draftVersion] as const,
  candidates: (projectId: string) => ["client-publications", "candidates", projectId] as const,
};

function clientPath(projectId: string, suffix = ""): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/client${suffix}`;
}

function publicationPath(projectId: string, publicationId: string, suffix: string): string {
  return clientPath(projectId, `/publications/${encodeURIComponent(publicationId)}${suffix}`);
}

/** The saved draft with its version, publication status, history and what the caller may do. */
export function useClientJourney(projectId: string) {
  return useQuery({
    queryKey: clientPublicationQueryKeys.journey(projectId),
    queryFn: ({ signal }) => apiRequest(clientPath(projectId), { schema: clientJourneyResponseSchema, signal }),
    select: (response) => response.journey,
  });
}

/**
 * What the saved draft would publish now. The answer never changes behind the
 * reader (no refetch on focus or reconnect): a publish sends the signature of
 * the preview on screen, so only a new draft version or an explicit
 * `refetch()` replaces it. An unpublishable draft fails with the `422` a
 * publish would get.
 */
export function useClientPreview(projectId: string, draftVersion: number | null) {
  return useQuery({
    queryKey: clientPublicationQueryKeys.preview(projectId, draftVersion),
    enabled: draftVersion !== null,
    queryFn: ({ signal }) =>
      apiRequest(clientPath(projectId, "/preview"), { schema: clientPreviewResponseSchema, signal }),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** Task-evidence files a deliverable may pin, newest first. */
export function useDeliverableCandidates(projectId: string) {
  return useQuery({
    queryKey: clientPublicationQueryKeys.candidates(projectId),
    queryFn: ({ signal }) =>
      apiRequest(clientPath(projectId, "/deliverable-candidates"), {
        schema: deliverableCandidatesResponseSchema,
        signal,
      }),
    select: (response) => response.items,
  });
}

interface ClientWriteVariables<Input> {
  projectId: string;
  input: Input;
  /** One key per intent, reused on every retry of it. */
  idempotencyKey: string;
}

/** `PUT …/client/draft`: the whole draft at `expectedVersion` (`null` only before the first save). */
export function useSaveClientDraft() {
  const queryClient = useQueryClient();
  return useMutation<SaveClientDraftResponse, ApiError, ClientWriteVariables<SaveClientDraftInput>>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(clientPath(projectId, "/draft"), {
        method: "PUT",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: saveClientDraftResponseSchema,
      }),
    onSuccess: (response, { projectId }) => {
      const queryKey = clientPublicationQueryKeys.journey(projectId);
      queryClient.setQueryData<ClientJourneyResponse>(queryKey, (current) =>
        current === undefined
          ? undefined
          : { ...current, journey: { ...current.journey, draft: response.draft, draftVersion: response.version } },
      );
      void queryClient.invalidateQueries({ queryKey });
    },
  });
}

function useJourneyRefresh() {
  const queryClient = useQueryClient();
  return (projectId: string) =>
    queryClient.invalidateQueries({ queryKey: clientPublicationQueryKeys.journey(projectId) });
}

/** `POST …/client/publications` against the previewed draft version and source signature. */
export function usePublishClientJourney() {
  const refresh = useJourneyRefresh();
  return useMutation<ClientPublicationCommandResponse, ApiError, ClientWriteVariables<PublishClientJourneyInput>>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(clientPath(projectId, "/publications"), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: clientPublicationCommandResponseSchema,
      }),
    onSuccess: (_response, { projectId }) => refresh(projectId),
  });
}

export interface WithdrawVariables extends ClientWriteVariables<WithdrawClientPublicationInput> {
  publicationId: string;
  /** One deliverable of the version, or `null` for the whole version. */
  assetId: string | null;
}

/** Withdraws a version, or one deliverable of it (`B04-L2-06`). */
export function useWithdrawClientPublication() {
  const refresh = useJourneyRefresh();
  return useMutation<ClientPublicationCommandResponse, ApiError, WithdrawVariables>({
    mutationFn: ({ projectId, publicationId, assetId, input, idempotencyKey }) =>
      apiRequest(
        publicationPath(
          projectId,
          publicationId,
          assetId === null ? "/withdraw" : `/assets/${encodeURIComponent(assetId)}/withdraw`,
        ),
        {
          method: "POST",
          json: input,
          headers: { "Idempotency-Key": idempotencyKey },
          schema: clientPublicationCommandResponseSchema,
        },
      ),
    onSuccess: (_response, { projectId }) => refresh(projectId),
  });
}

/** `POST …/publications/:publicationId/approvals`: a manually recorded external approval (`B04-L2-10`). */
export function useRecordExternalApproval() {
  const refresh = useJourneyRefresh();
  return useMutation<
    ClientPublicationCommandResponse,
    ApiError,
    ClientWriteVariables<RecordExternalApprovalInput> & { publicationId: string }
  >({
    mutationFn: ({ projectId, publicationId, input, idempotencyKey }) =>
      apiRequest(publicationPath(projectId, publicationId, "/approvals"), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: clientPublicationCommandResponseSchema,
      }),
    onSuccess: (_response, { projectId }) => refresh(projectId),
  });
}
