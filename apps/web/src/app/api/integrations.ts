import {
  createGithubMappingResponseSchema,
  createPersonalAccessTokenResponseSchema,
  githubMappingCommandResponseSchema,
  githubMappingListResponseSchema,
  personalAccessTokenCommandResponseSchema,
  personalAccessTokenListResponseSchema,
  revealGithubMappingSecretResponseSchema,
  type CreateGithubMappingRequest,
  type CreateGithubMappingResponse,
  type CreatePersonalAccessTokenRequest,
  type CreatePersonalAccessTokenResponse,
  type GithubMappingCommandResponse,
  type PersonalAccessTokenCommandResponse,
  type RevealGithubMappingSecretResponse,
  type RevokeGithubMappingRequest,
  type RevokePersonalAccessTokenRequest,
} from "@dotteam/shared/contracts/integrations";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiRequest } from "./client";

// Integrations API of the web client (TASK-130, `ui.integrations`):
// owner-only personal access tokens and leader-scoped GitHub repository
// mappings (`packages/shared/src/contracts/integrations.ts`).
//
// Secret-bearing endpoints (`createPersonalAccessToken`, `createGithubMapping`,
// `revealGithubMappingSecret`) are plain async functions — never `useMutation`
// or `useQuery` — so neither the query cache nor the mutation cache ever holds
// a plaintext token or webhook secret (matching `createShareLink` in
// `api/client-sharing.ts`).

const TOKENS_PATH = "/api/v1/integrations/tokens";
const MAPPINGS_PATH = "/api/v1/integrations/github-mappings";
const CREATE_TIMEOUT_MS = 30_000;

const INTEGRATIONS_KEY = ["integrations"] as const;

export const integrationQueryKeys = {
  all: INTEGRATIONS_KEY,
  tokens: () => [...INTEGRATIONS_KEY, "tokens"] as const,
  githubMappings: () => [...INTEGRATIONS_KEY, "github-mappings"] as const,
};

function pageQuery(cursor: string | null): string {
  return cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
}

const MAX_READ_RETRIES = 3;

export function shouldRetryIntegrationRead(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && (error.status === 0 || (error.status >= 400 && error.status < 500))) {
    return false;
  }
  return failureCount < MAX_READ_RETRIES;
}

/** Paged owner-only personal access token list; never enabled for non-owners. */
export function usePersonalAccessTokenList({ enabled }: { enabled: boolean }) {
  return useInfiniteQuery({
    queryKey: integrationQueryKeys.tokens(),
    enabled,
    networkMode: "always",
    retry: shouldRetryIntegrationRead,
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${TOKENS_PATH}${pageQuery(pageParam)}`, {
        schema: personalAccessTokenListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** Paged GitHub repository mappings visible to owner, Director or CTO. */
export function useGithubMappingList({ enabled = true }: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: integrationQueryKeys.githubMappings(),
    enabled,
    networkMode: "always",
    retry: shouldRetryIntegrationRead,
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${MAPPINGS_PATH}${pageQuery(pageParam)}`, {
        schema: githubMappingListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** Issues a token once. Keep `response.token` in open dialog state only. */
export function createPersonalAccessToken(
  input: CreatePersonalAccessTokenRequest,
  idempotencyKey: string,
): Promise<CreatePersonalAccessTokenResponse> {
  return apiRequest(TOKENS_PATH, {
    method: "POST",
    json: input,
    headers: { "Idempotency-Key": idempotencyKey },
    schema: createPersonalAccessTokenResponseSchema,
    signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
  });
}

/** Creates a repository mapping once. Keep `response.webhookSecret` in open dialog state only. */
export function createGithubMapping(
  input: CreateGithubMappingRequest,
  idempotencyKey: string,
): Promise<CreateGithubMappingResponse> {
  return apiRequest(MAPPINGS_PATH, {
    method: "POST",
    json: input,
    headers: { "Idempotency-Key": idempotencyKey },
    schema: createGithubMappingResponseSchema,
    signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
  });
}

/**
 * Reveals the derived webhook secret again. Sends no `Idempotency-Key`: every
 * reveal writes its own audit row. Keep the returned secret in open dialog state only.
 */
export function revealGithubMappingSecret(mappingId: string): Promise<RevealGithubMappingSecretResponse> {
  return apiRequest(`${MAPPINGS_PATH}/${encodeURIComponent(mappingId)}/reveal-secret`, {
    method: "POST",
    json: {},
    schema: revealGithubMappingSecretResponseSchema,
    signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
  });
}

export interface RevokeTokenVariables {
  tokenId: string;
  input: RevokePersonalAccessTokenRequest;
  idempotencyKey: string;
}

/** Revokes a personal access token; its next request is refused. */
export function useRevokePersonalAccessToken() {
  const queryClient = useQueryClient();
  return useMutation<PersonalAccessTokenCommandResponse, ApiError, RevokeTokenVariables>({
    networkMode: "always",
    retry: false,
    mutationFn: ({ tokenId, input, idempotencyKey }) =>
      apiRequest(`${TOKENS_PATH}/${encodeURIComponent(tokenId)}/revoke`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: personalAccessTokenCommandResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: integrationQueryKeys.tokens() });
    },
  });
}

export interface RevokeMappingVariables {
  mappingId: string;
  input: RevokeGithubMappingRequest;
  idempotencyKey: string;
}

/** Revokes a GitHub repository mapping; attached evidence stays. */
export function useRevokeGithubMapping() {
  const queryClient = useQueryClient();
  return useMutation<GithubMappingCommandResponse, ApiError, RevokeMappingVariables>({
    networkMode: "always",
    retry: false,
    mutationFn: ({ mappingId, input, idempotencyKey }) =>
      apiRequest(`${MAPPINGS_PATH}/${encodeURIComponent(mappingId)}/revoke`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: githubMappingCommandResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: integrationQueryKeys.githubMappings() });
    },
  });
}
