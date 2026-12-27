// Shared integrations contract (`shared.integrations`, TASK-122; AC-11, AC-18,
// AC-INT-01, AC-INT-02, AC-INT-08, DEC-027, DEC-032 (9), `B05-L1-03`–`06`,
// `B05-L2-02`): personal access tokens and their scope-to-route allowlist,
// GitHub repository mappings, the `GET /api/v1/me` body and the dry-run rules.
// Used by the Worker gate and routes, the web client, the CLI, the MCP endpoint
// and `scripts/generate-openapi.mjs`. A plaintext token is only in the response
// that creates it, a webhook secret only in the response that creates the
// mapping or reveals the secret; no shape carries a token hash.
import { z } from "zod";
import type { TaskStatus } from "../task-status/index";
import { ACTIVITY_RESOURCE_TYPES, auditActionSchema, recordChangeSchema } from "./activity";
import { pageSchema } from "./common";
import {
  GITHUB_EVENTS,
  GITHUB_REPO_FULL_NAME_PATTERN,
  INTEGRATION_RECEIPT_OUTCOMES,
  githubRepoFullNameInputSchema,
} from "./github-evidence";
import { MEMBER_ROLES } from "./members";

export const PAT_TOKEN_PREFIX = "dtp_";
/** `dtp_` + 43 base64url characters (256 random bits); D1 stores only the SHA-256 hex of the whole token. */
export const PAT_TOKEN_PATTERN = /^dtp_[A-Za-z0-9_-]{43}$/;
/** Leading token characters kept to recognize a token in a list: `dtp_` + 8, never enough to use it. */
export const PAT_DISPLAY_PREFIX_LENGTH = 12;
export const PAT_LABEL_MAX_LENGTH = 80;
export const PAT_EXPIRY_DAYS_MIN = 1;
export const PAT_EXPIRY_DAYS_MAX = 90;
export const PAT_EXPIRY_DAYS_DEFAULT = 30;
/** Characters of a token's or mapping's revocation reason. */
export const INTEGRATION_REVOKE_REASON_MAX_LENGTH = 400;

/** Stored status of a token or mapping; an expired token is derived from `expires_at`, never stored. */
export const INTEGRATION_STATUSES = ["active", "revoked"] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];
/** Status a token is listed with. */
export const PAT_VIEW_STATUSES = ["active", "expired", "revoked"] as const;
export type PatViewStatus = (typeof PAT_VIEW_STATUSES)[number];

/** Where a token works. The server checks it on every request; a client header never decides the transport. */
export const PAT_TRANSPORT_SCOPES = ["cli", "mcp", "both"] as const;
export type PatTransportScope = (typeof PAT_TRANSPORT_SCOPES)[number];
/** Tokens `/api/v1/*` accepts; their writes are audited as `cli`. */
export const PAT_REST_TRANSPORT_SCOPES = ["cli", "both"] as const satisfies readonly PatTransportScope[];
/** Tokens `/mcp` accepts; their writes are audited as `mcp`. */
export const PAT_MCP_TRANSPORT_SCOPES = ["mcp", "both"] as const satisfies readonly PatTransportScope[];

/**
 * Every scope a token can hold (`B05-L1-05`). A scope is a ceiling: the
 * member's current role, project access and the action policy still decide
 * each request.
 */
export const PAT_SCOPES = [
  "projects:read",
  "tasks:read",
  "updates:read",
  "reports:read",
  "client:preview",
  "tasks:write",
  "updates:write",
] as const;
export type PatScope = (typeof PAT_SCOPES)[number];

/** One `/api/v1` route as `METHOD /path`, with the Worker's own `:param` names. */
export type ApiRoute = `${"GET" | "POST" | "PUT" | "PATCH" | "DELETE"} /api/v1/${string}`;

/**
 * The routes each scope opens, as exact pairs without wildcards. A route that
 * is not listed here refuses every token (deny by default), so a new route
 * stays closed until it is added on purpose.
 */
export const PAT_SCOPE_ROUTES = {
  "projects:read": [
    "GET /api/v1/projects",
    "GET /api/v1/projects/summary",
    "GET /api/v1/projects/:projectId",
    "GET /api/v1/projects/:projectId/milestones",
    "GET /api/v1/projects/:projectId/baselines",
    "GET /api/v1/projects/:projectId/health",
    "GET /api/v1/projects/:projectId/handovers",
    "GET /api/v1/handovers/:handoverId",
    "GET /api/v1/projects/:projectId/dependencies",
    "GET /api/v1/team-workspaces",
    "GET /api/v1/team-workspaces/:teamId",
    "GET /api/v1/calendar",
  ],
  "tasks:read": [
    "GET /api/v1/projects/:projectId/tasks",
    "GET /api/v1/tasks/:taskId",
    "GET /api/v1/tasks/:taskId/activity",
    "GET /api/v1/tasks/:taskId/comments",
    "GET /api/v1/projects/:projectId/blockers",
    "GET /api/v1/projects/:projectId/people",
    "GET /api/v1/me/work",
    "GET /api/v1/search",
  ],
  "updates:read": [
    "GET /api/v1/updates",
    "GET /api/v1/updates/:updateId",
    "GET /api/v1/updates/:updateId/comments",
    "GET /api/v1/projects/:projectId/updates",
    "GET /api/v1/projects/:projectId/updates/suggestions",
    "GET /api/v1/checkins/today",
    "GET /api/v1/checkins",
    "GET /api/v1/inbox",
    "GET /api/v1/inbox/unread-count",
  ],
  "reports:read": ["GET /api/v1/weekly-summary", "GET /api/v1/checkins/missing"],
  "client:preview": ["GET /api/v1/projects/:projectId/client", "GET /api/v1/projects/:projectId/client/preview"],
  "tasks:write": [
    "POST /api/v1/projects/:projectId/tasks",
    "PATCH /api/v1/tasks/:taskId",
    "PUT /api/v1/tasks/:taskId/assignee",
    // Never to a `PAT_REFUSED_TRANSITION_TARGETS` status.
    "POST /api/v1/tasks/:taskId/transitions",
    "POST /api/v1/tasks/:taskId/blockers",
    "PATCH /api/v1/blockers/:blockerId",
    "POST /api/v1/tasks/:taskId/comments",
    // Adds evidence; accepting it needs a person.
    "POST /api/v1/tasks/:taskId/evidence",
  ],
  "updates:write": [
    "POST /api/v1/projects/:projectId/updates",
    "PATCH /api/v1/updates/:updateId",
    "POST /api/v1/updates/:updateId/post",
    "PUT /api/v1/checkins/today",
    "POST /api/v1/updates/:updateId/comments",
  ],
} as const satisfies Record<PatScope, readonly ApiRoute[]>;

/** Open to every active token of a REST transport, whatever its scopes. */
export const PAT_ANY_SCOPE_ROUTE = "GET /api/v1/me" satisfies ApiRoute;

/** Task statuses no token can move a task to; they are a person's decision (DEC-022). */
export const PAT_REFUSED_TRANSITION_TARGETS = ["done", "canceled"] as const satisfies readonly TaskStatus[];

const SCOPE_OF_ROUTE: ReadonlyMap<string, PatScope> = new Map(
  PAT_SCOPES.flatMap((scope) => PAT_SCOPE_ROUTES[scope].map((route) => [route, scope] as const)),
);

/**
 * What a token needs for a `METHOD /path` route pattern: a scope, `any` for
 * `PAT_ANY_SCOPE_ROUTE`, or `null` when no token may call the route.
 */
export function patRouteAccess(route: string): PatScope | "any" | null {
  return route === PAT_ANY_SCOPE_ROUTE ? "any" : (SCOPE_OF_ROUTE.get(route) ?? null);
}

/** A dry run is asked for with `?dryRun=1` or `X-Dotteam-Dry-Run: 1`; any other value is `422`. */
export const DRY_RUN_QUERY_PARAM = "dryRun";
export const DRY_RUN_HEADER = "X-Dotteam-Dry-Run";
export const DRY_RUN_VALUE = "1";
/** The only routes with a dry run; on any other `/api/v1` route the flag is `422`. */
export const DRY_RUN_ROUTES = [
  "POST /api/v1/projects/:projectId/tasks",
  "PATCH /api/v1/tasks/:taskId",
  "POST /api/v1/tasks/:taskId/transitions",
  "POST /api/v1/tasks/:taskId/blockers",
  "POST /api/v1/projects/:projectId/updates",
  "PUT /api/v1/checkins/today",
] as const satisfies readonly ApiRoute[];

/** `reason` refinements of token, mapping and dry-run refusals (all `422`). */
export const INTEGRATION_REJECTION_REASONS = {
  /** `TRANSITION_REJECTED`: a retried create had already committed; its token cannot be shown again and no second token is made. */
  tokenAlreadyCreated: "token_already_created",
  /** `TRANSITION_REJECTED`: the token is already revoked. */
  tokenRevoked: "token_revoked",
  /** The mapping is revoked: `TRANSITION_REJECTED` for another revoke, `VALIDATION_FAILED` for a secret reveal. */
  mappingRevoked: "mapping_revoked",
  /** `VALIDATION_FAILED`: the dry-run flag is not exactly `1`. */
  dryRunInvalid: "dry_run_invalid",
  /** `VALIDATION_FAILED`: the route is not in `DRY_RUN_ROUTES`. */
  dryRunUnsupported: "dry_run_unsupported",
} as const;

const identifierSchema = z.string().min(1, "Choose a value.").max(128, "Use at most 128 characters.");
/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const versionSchema = z.number().int().min(1);
/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");
/** A record or person: id and current display name, never an email. */
const refSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

function requiredText(max: number, message: string) {
  return z.string(message).trim().min(1, message).max(max, `Use at most ${max} characters.`);
}

const revokeReasonSchema = requiredText(INTEGRATION_REVOKE_REASON_MAX_LENGTH, "Enter a reason.");

function isDistinct(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

export const patScopeSchema = z.enum(PAT_SCOPES);
const patScopesSchema = z
  .array(patScopeSchema)
  .min(1, "Choose at least one scope.")
  .refine(isDistinct, "List each scope once.");

/**
 * `GET /api/v1/me`: the caller and their active membership. `pat` is present
 * only for a personal access token caller and holds nothing but its scopes and
 * expiry.
 */
export const meResponseSchema = z.strictObject({
  ok: z.literal(true),
  user: z.strictObject({ id: z.string().min(1), email: z.string().min(1), name: z.string() }),
  membership: z.strictObject({ role: z.enum(MEMBER_ROLES), status: z.literal("active") }),
  pat: z.strictObject({ scopes: patScopesSchema, expiresAt: utcInstantSchema }).optional(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/**
 * 200 of a dry run on a `DRY_RUN_ROUTES` route: every check of the real request
 * passed and nothing was written. A later real request is checked again.
 */
export const dryRunResponseSchema = z.strictObject({
  ok: z.literal(true),
  dryRun: z.literal(true),
  /** The write the real request would commit. */
  wouldWrite: z.strictObject({
    action: auditActionSchema,
    resourceType: z.enum(ACTIVITY_RESOURCE_TYPES),
    /** `null` when the request creates the record. */
    resourceId: z.string().min(1).nullable(),
    changes: z.array(recordChangeSchema),
  }),
  /** The `expectedVersion` the request sent; `null` when it sent none. */
  expectedVersion: versionSchema.nullable(),
  /** The record's version now; `null` when the request creates the record. */
  currentVersion: versionSchema.nullable(),
});
export type DryRunResponse = z.infer<typeof dryRunResponseSchema>;

/** One personal access token (`owner` only); it carries no hash and no plaintext. */
export const personalAccessTokenSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  /** The first `PAT_DISPLAY_PREFIX_LENGTH` characters of the token. */
  tokenPrefix: z.string().regex(/^dtp_[A-Za-z0-9_-]{8}$/),
  /** The member the token acts as. */
  user: refSchema,
  transportScope: z.enum(PAT_TRANSPORT_SCOPES),
  scopes: patScopesSchema,
  status: z.enum(PAT_VIEW_STATUSES),
  createdAt: utcInstantSchema,
  createdBy: refSchema,
  expiresAt: utcInstantSchema,
  lastUsedAt: utcInstantSchema.nullable(),
  revokedAt: utcInstantSchema.nullable(),
  revokedBy: refSchema.nullable(),
  revokeReason: z.string().min(1).nullable(),
  version: versionSchema,
});
export type PersonalAccessToken = z.infer<typeof personalAccessTokenSchema>;

/** `GET /api/v1/integrations/tokens` (`owner` only): newest first by `createdAt`, then `id`. */
export const personalAccessTokenListResponseSchema = pageSchema(personalAccessTokenSchema);
export type PersonalAccessTokenListResponse = z.infer<typeof personalAccessTokenListResponseSchema>;

/** `POST /api/v1/integrations/tokens` (`owner` only): a token for one active member. */
export const createPersonalAccessTokenRequestSchema = z.strictObject({
  /** User id of the active member the token acts as. */
  userId: identifierSchema,
  label: requiredText(PAT_LABEL_MAX_LENGTH, "Enter a label."),
  scopes: patScopesSchema,
  /** Always chosen by the owner; there is no default (`B05-L2-05`). */
  transportScope: z.enum(PAT_TRANSPORT_SCOPES, "Choose where the token can be used."),
  expiresInDays: z
    .number("Use whole days.")
    .int("Use whole days.")
    .min(PAT_EXPIRY_DAYS_MIN, `Use at least ${PAT_EXPIRY_DAYS_MIN} day.`)
    .max(PAT_EXPIRY_DAYS_MAX, `Use at most ${PAT_EXPIRY_DAYS_MAX} days.`)
    .default(PAT_EXPIRY_DAYS_DEFAULT),
});
export type CreatePersonalAccessTokenInput = z.input<typeof createPersonalAccessTokenRequestSchema>;
export type CreatePersonalAccessTokenRequest = z.output<typeof createPersonalAccessTokenRequestSchema>;

/** The only response with the plaintext `token`, sent once with `Cache-Control: private, no-store`. */
export const createPersonalAccessTokenResponseSchema = z.strictObject({
  ok: z.literal(true),
  personalAccessToken: personalAccessTokenSchema,
  token: z.string().regex(PAT_TOKEN_PATTERN),
  mutationId: z.string().min(1),
});
export type CreatePersonalAccessTokenResponse = z.infer<typeof createPersonalAccessTokenResponseSchema>;

/** `POST /api/v1/integrations/tokens/:tokenId/revoke` (`owner` only): the token stops working on its next request. */
export const revokePersonalAccessTokenRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  reason: revokeReasonSchema,
});
export type RevokePersonalAccessTokenRequest = z.output<typeof revokePersonalAccessTokenRequestSchema>;

export const personalAccessTokenCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  personalAccessToken: personalAccessTokenSchema,
  mutationId: z.string().min(1),
});
export type PersonalAccessTokenCommandResponse = z.infer<typeof personalAccessTokenCommandResponseSchema>;

const githubEventsSchema = z
  .array(z.enum(GITHUB_EVENTS))
  .min(1, "Choose at least one event.")
  .refine(isDistinct, "List each event once.");

/** One repository-to-project mapping; its webhook secret is never part of it. */
export const githubMappingSchema = z.strictObject({
  /** Also the last segment of the webhook path (`GITHUB_WEBHOOK_PATH_PREFIX`). */
  id: z.string().min(1),
  repoFullName: z.string().regex(GITHUB_REPO_FULL_NAME_PATTERN),
  project: refSchema,
  allowedEvents: githubEventsSchema,
  status: z.enum(INTEGRATION_STATUSES),
  createdAt: utcInstantSchema,
  createdBy: refSchema,
  revokedAt: utcInstantSchema.nullable(),
  revokedBy: refSchema.nullable(),
  revokeReason: z.string().min(1).nullable(),
  /** The latest delivery with a valid signature; receipts are kept 30 days, so `null` means none in that time. */
  lastDelivery: z
    .strictObject({
      event: z.string().min(1),
      outcome: z.enum(INTEGRATION_RECEIPT_OUTCOMES),
      receivedAt: utcInstantSchema,
    })
    .nullable(),
  version: versionSchema,
});
export type GithubMapping = z.infer<typeof githubMappingSchema>;

/** `GET /api/v1/integrations/github-mappings`: mappings of projects the leader can see, newest first by `createdAt`, then `id`. */
export const githubMappingListResponseSchema = pageSchema(githubMappingSchema);
export type GithubMappingListResponse = z.infer<typeof githubMappingListResponseSchema>;

/**
 * `POST /api/v1/integrations/github-mappings`: one active mapping per
 * repository. A repository that already has one is a bare `409
 * VERSION_CONFLICT`, whether or not the caller can see that project.
 */
export const createGithubMappingRequestSchema = z.strictObject({
  projectId: identifierSchema,
  repoFullName: githubRepoFullNameInputSchema,
  allowedEvents: githubEventsSchema.default([...GITHUB_EVENTS]),
});
export type CreateGithubMappingInput = z.input<typeof createGithubMappingRequestSchema>;
export type CreateGithubMappingRequest = z.output<typeof createGithubMappingRequestSchema>;

const webhookSecretSchema = z.string().min(32);

/** Sent once with `Cache-Control: private, no-store`; the secret is derived, never stored. */
export const createGithubMappingResponseSchema = z.strictObject({
  ok: z.literal(true),
  mapping: githubMappingSchema,
  /** Payload URL to enter in the repository's webhook settings. */
  webhookUrl: z.string().regex(/^https?:\/\/[^/\s]+\/api\/webhooks\/github\/[^/\s]+$/),
  webhookSecret: webhookSecretSchema,
  mutationId: z.string().min(1),
});
export type CreateGithubMappingResponse = z.infer<typeof createGithubMappingResponseSchema>;

/** `POST /api/v1/integrations/github-mappings/:mappingId/revoke`: later deliveries get the neutral `404`; attached evidence stays. */
export const revokeGithubMappingRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  reason: revokeReasonSchema.optional(),
});
export type RevokeGithubMappingRequest = z.output<typeof revokeGithubMappingRequestSchema>;

export const githubMappingCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  mapping: githubMappingSchema,
  mutationId: z.string().min(1),
});
export type GithubMappingCommandResponse = z.infer<typeof githubMappingCommandResponseSchema>;

/**
 * `POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret` takes no
 * fields (an empty body or `{}`) and no `Idempotency-Key`: every reveal writes
 * its own audit event, so none is ever answered from a stored receipt.
 */
export const revealGithubMappingSecretRequestSchema = z.strictObject({});
/** Sent with `Cache-Control: private, no-store`. */
export const revealGithubMappingSecretResponseSchema = z.strictObject({
  ok: z.literal(true),
  webhookSecret: webhookSecretSchema,
});
export type RevealGithubMappingSecretResponse = z.infer<typeof revealGithubMappingSecretResponseSchema>;
