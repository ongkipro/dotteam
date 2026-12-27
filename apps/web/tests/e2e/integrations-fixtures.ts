import { apiErrorBodySchema, type ApiErrorCode } from "@dotteam/shared/contracts/common";
import {
  GITHUB_WEBHOOK_PATH_PREFIX,
  type GithubEvent,
  type IntegrationReceiptOutcome,
} from "@dotteam/shared/contracts/github-evidence";
import {
  createGithubMappingResponseSchema,
  createPersonalAccessTokenResponseSchema,
  githubMappingCommandResponseSchema,
  githubMappingListResponseSchema,
  PAT_LABEL_MAX_LENGTH,
  personalAccessTokenCommandResponseSchema,
  personalAccessTokenListResponseSchema,
  revealGithubMappingSecretResponseSchema,
  type CreateGithubMappingResponse,
  type CreatePersonalAccessTokenResponse,
  type GithubMapping,
  type GithubMappingCommandResponse,
  type GithubMappingListResponse,
  type PatScope,
  type PatTransportScope,
  type PatViewStatus,
  type PersonalAccessToken,
  type PersonalAccessTokenCommandResponse,
  type PersonalAccessTokenListResponse,
  type RevealGithubMappingSecretResponse,
} from "@dotteam/shared/contracts/integrations";
import type { Page, Route } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";

// Isolated fixture & route-mock helper for `integrations-screen.spec.ts`
// (TASK-130-B). Main journeys run against the real Worker API; this helper is
// used only for states the real server cannot produce on demand (slow loading,
// offline abort, 5xx, 503 without master secret, version conflict, unknown
// webhook event names, and 80-char / long-repo stress rows). Every synthetic
// payload is parsed through `packages/shared/src/contracts/integrations.ts`.

export const TOKENS_API = "/api/v1/integrations/tokens";
export const MAPPINGS_API = "/api/v1/integrations/github-mappings";

/** Exactly `PAT_LABEL_MAX_LENGTH` (80) characters so stored fixture rows obey the shared contract. */
export const STRESS_LABEL_80 =
  "Quarterly Synthetic Release Automation Token For Cross-Team Delivery Platform 01";
if (STRESS_LABEL_80.length !== PAT_LABEL_MAX_LENGTH) {
  throw new Error(`STRESS_LABEL_80 must be ${PAT_LABEL_MAX_LENGTH} chars, got ${STRESS_LABEL_80.length}`);
}

/** Synthetic plaintext token matching `PAT_TOKEN_PATTERN` (`dtp_` + 43 base64url chars). */
export function syntheticPlaintextToken(seed = "A"): string {
  const ch = seed[0] ?? "A";
  return `dtp_${ch}SyntheticToken0123456789abcdef0123456789XY`;
}

/** Synthetic webhook secret (>= 32 chars). */
export function syntheticWebhookSecret(seed = "create"): string {
  return `synthetic-webhook-secret-${seed}-0123456789abcdef`;
}

export function makeTokenRow(overrides: Partial<PersonalAccessToken> & { id: string; label: string }): PersonalAccessToken {
  const prefixSuffix = overrides.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8).padEnd(8, "0");
  return {
    tokenPrefix: `dtp_${prefixSuffix}`,
    user: { id: "synthetic-user-1", name: "Dara Delivery Director" },
    transportScope: "cli" satisfies PatTransportScope,
    scopes: ["projects:read", "tasks:read"] satisfies PatScope[],
    status: "active" satisfies PatViewStatus,
    createdAt: "2026-12-20T02:00:00Z",
    createdBy: { id: "synthetic-owner-1", name: "E2E Owner" },
    expiresAt: "2027-01-20T02:00:00Z",
    lastUsedAt: "2026-12-26T08:30:00Z",
    revokedAt: null,
    revokedBy: null,
    revokeReason: null,
    version: 1,
    ...overrides,
  };
}

export function makeMappingRow(overrides: Partial<GithubMapping> & { id: string; repoFullName: string }): GithubMapping {
  return {
    project: { id: "synthetic-proj-1", name: "Shared Delivery Platform" },
    allowedEvents: ["pull_request", "check_run"] satisfies GithubEvent[],
    status: "active",
    createdAt: "2026-12-18T03:15:00Z",
    createdBy: { id: "synthetic-owner-1", name: "E2E Owner" },
    revokedAt: null,
    revokedBy: null,
    revokeReason: null,
    lastDelivery: null,
    version: 1,
    ...overrides,
  };
}

export function populatedTokensFixture(): PersonalAccessTokenListResponse {
  return personalAccessTokenListResponseSchema.parse({
    ok: true,
    items: [
      makeTokenRow({
        id: "tok-expired-3",
        label: "Old MCP assistant",
        transportScope: "mcp",
        scopes: ["tasks:read"],
        status: "expired",
        expiresAt: "2026-12-01T00:00:00Z",
        lastUsedAt: "2026-11-28T10:15:00Z",
      }),
      makeTokenRow({
        id: "tok-revoked-4",
        label: "Rotated build token",
        transportScope: "cli",
        scopes: ["updates:read", "updates:write"],
        status: "revoked",
        revokedAt: "2026-12-22T05:45:00Z",
        revokedBy: { id: "synthetic-owner-1", name: "E2E Owner" },
        revokeReason: "Replaced after laptop rotation.",
      }),
      makeTokenRow({
        id: "tok-active-1",
        label: "Delivery CLI workstation",
        transportScope: "cli",
        scopes: ["projects:read", "tasks:read", "tasks:write"],
        status: "active",
        lastUsedAt: "2026-12-26T08:30:00Z",
      }),
      makeTokenRow({
        id: "tok-stress-2",
        label: STRESS_LABEL_80,
        user: { id: "synthetic-user-2", name: "Cleo Design Engineering Operations Lead Coordinator" },
        transportScope: "both",
        scopes: ["projects:read", "tasks:read", "updates:read", "reports:read", "client:preview"],
        status: "active",
        lastUsedAt: null,
      }),
    ],
    nextCursor: null,
  });
}

export function populatedMappingsFixture(): GithubMappingListResponse {
  return githubMappingListResponseSchema.parse({
    ok: true,
    items: [
      makeMappingRow({
        id: "map-revoked-3",
        repoFullName: "dotteam-ops/legacy-service",
        project: { id: "synthetic-proj-3", name: "Warehouse Safety Review" },
        status: "revoked",
        revokedAt: "2026-12-21T07:00:00Z",
        revokedBy: { id: "synthetic-owner-1", name: "E2E Owner" },
        revokeReason: "Repository archived on GitHub.",
        lastDelivery: {
          event: "check_run",
          outcome: "ignored",
          receivedAt: "2026-12-20T14:20:00Z",
        },
      }),
      makeMappingRow({
        id: "map-verified-1",
        repoFullName: "dotteam-ops/dotteam-platform",
        project: { id: "synthetic-proj-1", name: "Shared Delivery Platform" },
        allowedEvents: ["pull_request", "check_run"],
        lastDelivery: {
          event: "pull_request",
          outcome: "attached" satisfies IntegrationReceiptOutcome,
          receivedAt: "2026-12-26T09:10:00Z",
        },
      }),
      makeMappingRow({
        id: "map-none-2",
        repoFullName: "dotteam-ops/very-long-synthetic-service-repository-name-for-mobile-wrap-checks",
        project: { id: "synthetic-proj-2", name: "Payment Gateway Upgrade For Cross Region Delivery Rollout" },
        allowedEvents: ["check_run"],
        lastDelivery: null,
      }),
    ],
    nextCursor: null,
  });
}

export function emptyTokensFixture(): PersonalAccessTokenListResponse {
  return personalAccessTokenListResponseSchema.parse({ ok: true, items: [], nextCursor: null });
}

export function emptyMappingsFixture(): GithubMappingListResponse {
  return githubMappingListResponseSchema.parse({ ok: true, items: [], nextCursor: null });
}

export function tokenCreatedFixture(
  token: PersonalAccessToken,
  plaintext = syntheticPlaintextToken(),
): CreatePersonalAccessTokenResponse {
  return createPersonalAccessTokenResponseSchema.parse({
    ok: true,
    personalAccessToken: token,
    token: plaintext,
    mutationId: "mut-pat-create-1",
  });
}

export function tokenCommandFixture(token: PersonalAccessToken): PersonalAccessTokenCommandResponse {
  return personalAccessTokenCommandResponseSchema.parse({
    ok: true,
    personalAccessToken: token,
    mutationId: "mut-pat-cmd-1",
  });
}

export function mappingCreatedFixture(
  mapping: GithubMapping,
  secret = syntheticWebhookSecret("create"),
): CreateGithubMappingResponse {
  return createGithubMappingResponseSchema.parse({
    ok: true,
    mapping,
    webhookUrl: `${E2E_ORIGIN}${GITHUB_WEBHOOK_PATH_PREFIX}${mapping.id}`,
    webhookSecret: secret,
    mutationId: "mut-gh-create-1",
  });
}

export function mappingCommandFixture(mapping: GithubMapping): GithubMappingCommandResponse {
  return githubMappingCommandResponseSchema.parse({
    ok: true,
    mapping,
    mutationId: "mut-gh-cmd-1",
  });
}

export function secretRevealedFixture(secret = syntheticWebhookSecret("reveal")): RevealGithubMappingSecretResponse {
  return revealGithubMappingSecretResponseSchema.parse({
    ok: true,
    webhookSecret: secret,
  });
}

export async function fulfillApiError(
  route: Route,
  status: number,
  error: ApiErrorCode,
  message: string,
  extra: { reason?: string; fieldErrors?: Record<string, string[]> } = {},
): Promise<void> {
  const body = apiErrorBodySchema.parse({
    ok: false,
    error,
    message,
    requestId: "req-synthetic-130",
    ...(extra.reason ? { reason: extra.reason } : {}),
    ...(extra.fieldErrors ? { fieldErrors: extra.fieldErrors } : {}),
  });
  await route.fulfill({
    status,
    contentType: "application/json",
    headers: { "X-Request-Id": "req-synthetic-130" },
    body: JSON.stringify(body),
  });
}

export async function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "private, no-store" },
    body: JSON.stringify(body),
  });
}

export interface IntegrationsMockState {
  tokens: PersonalAccessToken[];
  mappings: GithubMapping[];
  tokenRequests: { method: string; pathname: string; headers: Record<string, string>; body: string }[];
  mappingRequests: { method: string; pathname: string; headers: Record<string, string>; body: string }[];
}

export async function installIntegrationsMocks(
  page: Page,
  initial: {
    tokens?: PersonalAccessToken[];
    mappings?: GithubMapping[];
    onTokensGet?: (route: Route) => Promise<void>;
    onMappingsGet?: (route: Route) => Promise<void>;
    onTokenCreate?: (route: Route) => Promise<void>;
    onTokenRevoke?: (route: Route, tokenId: string) => Promise<void>;
    onMappingCreate?: (route: Route) => Promise<void>;
    onMappingRevoke?: (route: Route, mappingId: string) => Promise<void>;
    onRevealSecret?: (route: Route, mappingId: string) => Promise<void>;
  } = {},
): Promise<IntegrationsMockState> {
  const state: IntegrationsMockState = {
    tokens: [...(initial.tokens ?? populatedTokensFixture().items)],
    mappings: [...(initial.mappings ?? populatedMappingsFixture().items)],
    tokenRequests: [],
    mappingRequests: [],
  };

  await page.route(
    (url) => url.pathname.startsWith("/api/v1/integrations/"),
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      const record = {
        method,
        pathname: url.pathname,
        headers: request.headers(),
        body: request.postData() ?? "",
      };

      if (url.pathname === TOKENS_API) {
        state.tokenRequests.push(record);
        if (method === "GET") {
          if (initial.onTokensGet) return initial.onTokensGet(route);
          const body = personalAccessTokenListResponseSchema.parse({
            ok: true,
            items: state.tokens,
            nextCursor: null,
          });
          return fulfillJson(route, 200, body);
        }
        if (method === "POST") {
          if (initial.onTokenCreate) return initial.onTokenCreate(route);
          const payload = JSON.parse(record.body) as {
            userId: string;
            label: string;
            scopes: PatScope[];
            transportScope: PatTransportScope;
            expiresInDays?: number;
          };
          const created = makeTokenRow({
            id: `tok-created-${state.tokens.length + 1}`,
            label: payload.label,
            user: { id: payload.userId, name: "Dara Delivery Director" },
            scopes: payload.scopes,
            transportScope: payload.transportScope,
            lastUsedAt: null,
          });
          state.tokens = [created, ...state.tokens];
          return fulfillJson(route, 201, tokenCreatedFixture(created));
        }
      }

      const revokeTokenMatch = /^\/api\/v1\/integrations\/tokens\/([^/]+)\/revoke$/.exec(url.pathname);
      if (revokeTokenMatch && method === "POST") {
        state.tokenRequests.push(record);
        const tokenId = decodeURIComponent(revokeTokenMatch[1]!);
        if (initial.onTokenRevoke) return initial.onTokenRevoke(route, tokenId);
        const idx = state.tokens.findIndex((item) => item.id === tokenId);
        if (idx === -1) return fulfillApiError(route, 404, "NOT_FOUND", "Not found.");
        const current = state.tokens[idx]!;
        const payload = JSON.parse(record.body) as { expectedVersion: number; reason: string };
        if (payload.expectedVersion !== current.version) {
          return fulfillApiError(route, 409, "VERSION_CONFLICT", "Version conflict.");
        }
        const updated: PersonalAccessToken = {
          ...current,
          status: "revoked",
          revokedAt: "2026-12-27T05:00:00Z",
          revokedBy: { id: "synthetic-owner-1", name: "E2E Owner" },
          revokeReason: payload.reason,
          version: current.version + 1,
        };
        state.tokens[idx] = updated;
        return fulfillJson(route, 200, tokenCommandFixture(updated));
      }

      if (url.pathname === MAPPINGS_API) {
        state.mappingRequests.push(record);
        if (method === "GET") {
          if (initial.onMappingsGet) return initial.onMappingsGet(route);
          const body = githubMappingListResponseSchema.parse({
            ok: true,
            items: state.mappings,
            nextCursor: null,
          });
          return fulfillJson(route, 200, body);
        }
        if (method === "POST") {
          if (initial.onMappingCreate) return initial.onMappingCreate(route);
          const payload = JSON.parse(record.body) as {
            projectId: string;
            repoFullName: string;
            allowedEvents: GithubEvent[];
          };
          const created = makeMappingRow({
            id: `map-created-${state.mappings.length + 1}`,
            repoFullName: payload.repoFullName.toLowerCase(),
            project: { id: payload.projectId, name: "Shared Delivery Platform" },
            allowedEvents: payload.allowedEvents,
            lastDelivery: null,
          });
          state.mappings = [created, ...state.mappings];
          return fulfillJson(route, 201, mappingCreatedFixture(created));
        }
      }

      const revokeMappingMatch = /^\/api\/v1\/integrations\/github-mappings\/([^/]+)\/revoke$/.exec(url.pathname);
      if (revokeMappingMatch && method === "POST") {
        state.mappingRequests.push(record);
        const mappingId = decodeURIComponent(revokeMappingMatch[1]!);
        if (initial.onMappingRevoke) return initial.onMappingRevoke(route, mappingId);
        const idx = state.mappings.findIndex((item) => item.id === mappingId);
        if (idx === -1) return fulfillApiError(route, 404, "NOT_FOUND", "Not found.");
        const current = state.mappings[idx]!;
        const payload = JSON.parse(record.body) as { expectedVersion: number; reason?: string };
        if (payload.expectedVersion !== current.version) {
          return fulfillApiError(route, 409, "VERSION_CONFLICT", "Version conflict.");
        }
        const updated: GithubMapping = {
          ...current,
          status: "revoked",
          revokedAt: "2026-12-27T05:05:00Z",
          revokedBy: { id: "synthetic-owner-1", name: "E2E Owner" },
          revokeReason: payload.reason ?? null,
          version: current.version + 1,
        };
        state.mappings[idx] = updated;
        return fulfillJson(route, 200, mappingCommandFixture(updated));
      }

      const revealMatch = /^\/api\/v1\/integrations\/github-mappings\/([^/]+)\/reveal-secret$/.exec(url.pathname);
      if (revealMatch && method === "POST") {
        state.mappingRequests.push(record);
        const mappingId = decodeURIComponent(revealMatch[1]!);
        if (initial.onRevealSecret) return initial.onRevealSecret(route, mappingId);
        return fulfillJson(route, 200, secretRevealedFixture());
      }

      return fulfillApiError(route, 404, "NOT_FOUND", "Not found.");
    },
  );

  return state;
}
