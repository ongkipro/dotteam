// Shared GitHub evidence contract (`shared.integrations`, TASK-122; AC-18,
// AC-INT-10, DEC-022, DEC-027, `B05-L1-03`, `B05-L1-07`, `B05-L2-04`): the
// provider, event, state and outcome lists of webhook evidence, the repository
// and external id formats, and the provenance and webhook response shapes.
// Migration 0008 builds its CHECKs from the same lists
// (`apps/web/src/db/integrations-schema.ts`). GitHub evidence is candidate
// evidence: it never changes a task status and only a person accepts it.
import { z } from "zod";

/** Providers that can attach evidence. */
export const EVIDENCE_PROVIDERS = ["github"] as const;
export type EvidenceProvider = (typeof EVIDENCE_PROVIDERS)[number];

/** Events a repository mapping can allow; every other event is `ignored`. */
export const GITHUB_EVENTS = ["pull_request", "check_run"] as const;
export type GithubEvent = (typeof GITHUB_EVENTS)[number];

export const GITHUB_PULL_REQUEST_STATES = ["open", "closed", "merged"] as const;
export const GITHUB_CHECK_RUN_STATES = [
  "passed",
  "failed",
  "pending",
  "cancelled",
  "skipped",
  "neutral",
  "timed_out",
  "action_required",
  "stale",
] as const;
/** State of the pull request or check run when GitHub sent the event. */
export const EVIDENCE_SOURCE_STATES = [...GITHUB_PULL_REQUEST_STATES, ...GITHUB_CHECK_RUN_STATES] as const;
export type EvidenceSourceState = (typeof EVIDENCE_SOURCE_STATES)[number];

/**
 * What one verified delivery did: `duplicate` was already stored, `out_of_order`
 * is older than the stored state, `unmapped` names another repository than the
 * mapping, `ignored` is a delivery the rules do not attach.
 */
export const INTEGRATION_RECEIPT_OUTCOMES = ["attached", "duplicate", "out_of_order", "unmapped", "ignored"] as const;
export type IntegrationReceiptOutcome = (typeof INTEGRATION_RECEIPT_OUTCOMES)[number];

/** Tasks one delivery can attach evidence to. */
export const GITHUB_EVIDENCE_TASKS_MAX = 5;
/** Largest webhook body in bytes (1 MiB); a larger one is `413 PAYLOAD_TOO_LARGE` before it is buffered. */
export const GITHUB_WEBHOOK_BODY_MAX_BYTES = 1_048_576;
/** Webhook path of a mapping: this prefix plus the mapping id. */
export const GITHUB_WEBHOOK_PATH_PREFIX = "/api/webhooks/github/";

/** Stored repository name: lowercase `owner/repository` (39 + 1 + 100 characters at most). */
export const GITHUB_REPO_FULL_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,38}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/;
export const GITHUB_REPO_FULL_NAME_MAX_LENGTH = 140;
/** `pr:<pull request number>` or `check:<check run id>`. */
export const GITHUB_EXTERNAL_ID_PATTERN = /^(?:pr|check):[1-9][0-9]{0,18}$/;
/** SHA-1 or SHA-256 commit id. */
export const GIT_COMMIT_SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * A repository typed as `owner/repository` in any letter case; parses to the
 * stored lowercase name. A `.git` ending is refused in any letter case: GitHub
 * names never have one, so such a mapping would match no delivery.
 */
export const githubRepoFullNameInputSchema = z
  .string("Enter a repository.")
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/(?!\.{1,2}$|.*\.[Gg][Ii][Tt]$)[A-Za-z0-9._-]{1,100}$/, "Use the form owner/repository.")
  .toLowerCase();

/** Link to a page on `github.com` over https, without user info, port, spaces or backslashes. */
export const githubUrlSchema = z
  .string()
  .max(2_048)
  .regex(/^https:\/\/github\.com\/[^\s\\]+$/);

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

const provenanceFieldsSchema = z.strictObject({
  provider: z.enum(EVIDENCE_PROVIDERS),
  repoFullName: z.string().regex(GITHUB_REPO_FULL_NAME_PATTERN),
  externalId: z.string().regex(GITHUB_EXTERNAL_ID_PATTERN),
  event: z.enum(GITHUB_EVENTS),
  /** GitHub login that caused the event; never a DotTeam member. */
  sourceActor: z.string().min(1),
  sourceState: z.enum(EVIDENCE_SOURCE_STATES),
  sourceUpdatedAt: utcInstantSchema,
  url: githubUrlSchema,
  accepted: z
    .strictObject({
      at: utcInstantSchema,
      /** Who accepted it: user id and display name, never the email. */
      by: z.strictObject({ id: z.string().min(1), name: z.string() }),
    })
    .nullable(),
});

/** A pull request has a `pr:` id and a pull request state, a check run a `check:` id and one of its own states. */
function isOneEventKind({
  event,
  externalId,
  sourceState,
}: Pick<z.infer<typeof provenanceFieldsSchema>, "event" | "externalId" | "sourceState">): boolean {
  const pullRequestStates: readonly EvidenceSourceState[] = GITHUB_PULL_REQUEST_STATES;
  const isPullRequest = event === "pull_request";
  return externalId.startsWith("pr:") === isPullRequest && pullRequestStates.includes(sourceState) === isPullRequest;
}
const ONE_EVENT_KIND_MESSAGE = "The event, external id and state do not belong together.";

/**
 * GitHub source of one task evidence row, for the optional `provenance` of the
 * task detail evidence. `accepted` is `null` while the row is candidate
 * evidence that cannot satisfy the `in_review` gate.
 */
export const evidenceProvenanceSchema = provenanceFieldsSchema.refine(isOneEventKind, ONE_EVENT_KIND_MESSAGE);
export type EvidenceProvenance = z.infer<typeof evidenceProvenanceSchema>;

/** `audit_event.action` of one evidence row a delivery attached (resource `task_evidence`, transport `github`). */
export const GITHUB_EVIDENCE_ATTACHED_ACTION = "task_evidence.github_attached";
/** `audit_event.payload_json` of that action; the Activity API may show every field. */
export const githubEvidenceAuditPayloadSchema = provenanceFieldsSchema
  .pick({
    repoFullName: true,
    externalId: true,
    event: true,
    sourceActor: true,
    sourceState: true,
    sourceUpdatedAt: true,
  })
  .refine(isOneEventKind, ONE_EVENT_KIND_MESSAGE);
export type GithubEvidenceAuditPayload = z.infer<typeof githubEvidenceAuditPayloadSchema>;

/** `POST /api/webhooks/github/:mappingId`, 200: the signed `ping`, or what a delivery did. */
export const githubWebhookResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), event: z.literal("ping") }),
  z.strictObject({ outcome: z.enum(INTEGRATION_RECEIPT_OUTCOMES) }),
]);
export type GithubWebhookResponse = z.infer<typeof githubWebhookResponseSchema>;
