import type {
  CreateGithubMappingResponse,
  CreatePersonalAccessTokenResponse,
  GithubMappingCommandResponse,
  GithubMappingListResponse,
  PersonalAccessTokenCommandResponse,
  PersonalAccessTokenListResponse,
  RevealGithubMappingSecretResponse,
} from "@dotteam/shared/contracts/integrations";
import { Hono, type Context } from "hono";
import { authOrigin } from "../src/lib/auth/create-auth";
import {
  createGithubMapping,
  revealGithubMappingSecret,
  revokeGithubMapping,
  type RevealGithubMappingSecretOutcome,
} from "../src/lib/integrations/github-mapping-commands";
import {
  GITHUB_MAPPING_LIST_RESOURCE,
  GITHUB_MAPPING_LIST_SORT,
  listGithubMappings,
} from "../src/lib/integrations/github-mapping-read";
import {
  PAT_LIST_RESOURCE,
  PAT_LIST_SORT,
  createPersonalAccessToken,
  listPersonalAccessTokens,
  revokePersonalAccessToken,
} from "../src/lib/integrations/pat-commands";
import { CLIENT_JOURNEY_LEADER_ROLES } from "../src/lib/permissions/project-authority";
import type { PlanCommandBase } from "../src/lib/projects/plan-command";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { readTextKeyedPage, withActorScope } from "./teams";

// Integrations routes (`api.integrations`, TASK-124, `B05-L1-05`, `B05-L1-07`,
// `B05-L2-01`): personal access tokens for the `owner`, GitHub mappings for
// the `owner` and the Directors and CTOs who see the project. `worker/index.ts`
// mounts this sub-app at `/api/v1` after the member gate, so every path is
// relative to `/api/v1`. No route is in `PAT_SCOPE_ROUTES`: every token gets
// `403`. A plaintext token or webhook secret is only in the answer that
// creates or reveals it; the private route class sends every answer with
// `Cache-Control: private, no-store`. The commands decide authority.

export const integrationsApi = new Hono<WorkerEnv>();

/** Relative to `/api/v1`. */
export const TOKENS_PATH = "/integrations/tokens" as const;
export const TOKEN_REVOKE_PATH = "/integrations/tokens/:tokenId/revoke" as const;
export const GITHUB_MAPPINGS_PATH = "/integrations/github-mappings" as const;
export const GITHUB_MAPPING_REVOKE_PATH = "/integrations/github-mappings/:mappingId/revoke" as const;
export const GITHUB_MAPPING_REVEAL_PATH = "/integrations/github-mappings/:mappingId/reveal-secret" as const;

function failureResponse(
  c: Context<WorkerEnv>,
  failure: Exclude<RevealGithubMappingSecretOutcome, { ok: true }>,
): Response {
  switch (failure.code) {
    case "VALIDATION_FAILED":
      return apiError(c, failure.code, "reason" in failure ? { reason: failure.reason } : { fieldErrors: failure.fieldErrors });
    case "TRANSITION_REJECTED":
    case "IDEMPOTENCY_CONFLICT":
      return apiError(c, failure.code, { reason: failure.reason });
    default:
      return apiError(c, failure.code);
  }
}

async function commandOf(c: Context<WorkerEnv>): Promise<PlanCommandBase> {
  return {
    actorId: c.get("principal").user.id,
    transport: c.get("principal").transport,
    idempotencyKey: c.req.header("Idempotency-Key"),
    bodyText: await c.req.text(),
  };
}

/** `GET /api/v1/integrations/tokens?cursor&limit` (`owner`): newest first. */
integrationsApi.get(
  TOKENS_PATH,
  withActorScope(async (c, db, scope) => {
    if (scope.role !== "owner") {
      return apiError(c, "FORBIDDEN");
    }
    const page = await readTextKeyedPage(c, {
      actorId: scope.userId,
      resource: PAT_LIST_RESOURCE,
      filters: { role: scope.role },
      sort: PAT_LIST_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rows = await listPersonalAccessTokens(
      db,
      { after: page.after, fetchLimit: page.page.fetchLimit },
      Date.now(),
    );
    const body: PersonalAccessTokenListResponse = await page.page.toPage(rows, (row) => ({
      sortValue: row.createdAt,
      id: row.id,
    }));
    return c.json(body, 200);
  }),
);

/** `POST /api/v1/integrations/tokens` (`owner`): the only answer with the plaintext token. */
integrationsApi.post(TOKENS_PATH, async (c) => {
  const outcome = await createPersonalAccessToken(c.env.DB, await commandOf(c));
  if (!outcome.ok) return failureResponse(c, outcome);
  const { personalAccessToken, token, mutationId } = outcome;
  const body: CreatePersonalAccessTokenResponse = { ok: true, personalAccessToken, token, mutationId };
  return c.json(body, 201);
});

/** `POST /api/v1/integrations/tokens/:tokenId/revoke` (`owner`) with `{ expectedVersion, reason }`. */
integrationsApi.post(TOKEN_REVOKE_PATH, async (c) => {
  const outcome = await revokePersonalAccessToken(c.env.DB, {
    ...(await commandOf(c)),
    tokenId: c.req.param("tokenId"),
  });
  if (!outcome.ok) return failureResponse(c, outcome);
  const { personalAccessToken, mutationId } = outcome;
  const body: PersonalAccessTokenCommandResponse = { ok: true, personalAccessToken, mutationId };
  return c.json(body, 200);
});

/** `GET /api/v1/integrations/github-mappings?cursor&limit`: mappings of visible projects, newest first. */
integrationsApi.get(
  GITHUB_MAPPINGS_PATH,
  withActorScope(async (c, db, scope) => {
    if (!(CLIENT_JOURNEY_LEADER_ROLES as readonly string[]).includes(scope.role)) {
      return apiError(c, "FORBIDDEN");
    }
    const page = await readTextKeyedPage(c, {
      actorId: scope.userId,
      resource: GITHUB_MAPPING_LIST_RESOURCE,
      filters: { role: scope.role },
      sort: GITHUB_MAPPING_LIST_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rows = await listGithubMappings(db, scope, { after: page.after, fetchLimit: page.page.fetchLimit });
    const body: GithubMappingListResponse = await page.page.toPage(rows, (row) => ({
      sortValue: row.createdAt,
      id: row.id,
    }));
    return c.json(body, 200);
  }),
);

/** `POST /api/v1/integrations/github-mappings`: the mapping, its payload URL and its secret. */
integrationsApi.post(GITHUB_MAPPINGS_PATH, async (c) => {
  const outcome = await createGithubMapping(c.env.DB, {
    ...(await commandOf(c)),
    masterSecret: c.env.GITHUB_WEBHOOK_MASTER_SECRET,
  });
  if (!outcome.ok) return failureResponse(c, outcome);
  const { mapping, webhookPath, webhookSecret, mutationId } = outcome;
  const body: CreateGithubMappingResponse = {
    ok: true,
    mapping,
    // The configured serving origin, never a request header.
    webhookUrl: `${authOrigin(c.env)}${webhookPath}`,
    webhookSecret,
    mutationId,
  };
  return c.json(body, 201);
});

/** `POST /api/v1/integrations/github-mappings/:mappingId/revoke` with `{ expectedVersion, reason? }`. */
integrationsApi.post(GITHUB_MAPPING_REVOKE_PATH, async (c) => {
  const outcome = await revokeGithubMapping(c.env.DB, {
    ...(await commandOf(c)),
    mappingId: c.req.param("mappingId"),
  });
  if (!outcome.ok) return failureResponse(c, outcome);
  const { mapping, mutationId } = outcome;
  const body: GithubMappingCommandResponse = { ok: true, mapping, mutationId };
  return c.json(body, 200);
});

/** `POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret`: audited first, then shown. */
integrationsApi.post(GITHUB_MAPPING_REVEAL_PATH, async (c) => {
  const outcome = await revealGithubMappingSecret(c.env.DB, {
    ...(await commandOf(c)),
    mappingId: c.req.param("mappingId"),
    masterSecret: c.env.GITHUB_WEBHOOK_MASTER_SECRET,
  });
  if (!outcome.ok) return failureResponse(c, outcome);
  const body: RevealGithubMappingSecretResponse = { ok: true, webhookSecret: outcome.webhookSecret };
  return c.json(body, 200);
});
