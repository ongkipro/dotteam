import { epochMsToInstant, isInstant, type Instant } from "@dotteam/shared";
import {
  GITHUB_EVENTS,
  GITHUB_EVIDENCE_ATTACHED_ACTION,
  GITHUB_EVIDENCE_TASKS_MAX,
  GIT_COMMIT_SHA_PATTERN,
  githubEvidenceAuditPayloadSchema,
  githubUrlSchema,
  type EvidenceSourceState,
  type GithubEvent,
  type GithubEvidenceAuditPayload,
  type GithubWebhookResponse,
  type IntegrationReceiptOutcome,
} from "@dotteam/shared/contracts/github-evidence";
import { TASK_EVIDENCE_LABEL_MAX_LENGTH } from "@dotteam/shared/contracts/tasks";
import { z } from "zod";
import { assertWithinD1BoundParameterLimit } from "../../db/bound-parameters";

// GitHub webhook deliveries (`integration.github-webhook`, TASK-128; AC-18,
// AC-INT-10, DEC-022, DEC-027, `B05-L1-07`): one signed delivery adds candidate
// evidence to at most 5 open tasks of the mapped project, once, and does
// nothing else. The caller has already verified the signature
// (`worker/github-webhook.ts`). Every payload field is untrusted data.
//
// Reading the mapping first only decides what to parse. One D1 `batch()` then
// decides and writes everything: an active mapping, an active creator, open
// project and tasks, the task cap, event order and replay are all SQL
// conditions of the inserts, and the receipt counts the rows that batch wrote.
// D1 runs batches one after another, so of two equal deliveries the second one
// sees the first one's rows. A mapping's repository and allowed events never
// change after its creation, so those two are compared here.

/** Distinct task ids of one payload that are looked up; later ones are not read. */
export const GITHUB_TASK_CANDIDATES_MAX = 50;

const EVENT_HEADER_PATTERN = /^[a-z0-9_]{1,64}$/;
const DELIVERY_HEADER_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** A complete UUID: no hex digit directly before or after it. */
const TASK_ID_PATTERN = /(?<![0-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-f])/gi;

/** Authors GitHub itself links to the repository; anyone else can open a pull request from a fork. */
const TRUSTED_AUTHOR_ASSOCIATIONS: readonly string[] = ["OWNER", "MEMBER", "COLLABORATOR"];

const CHECK_CONCLUSION_STATES: ReadonlyMap<string, EvidenceSourceState> = new Map([
  ["success", "passed"],
  ["failure", "failed"],
  ["startup_failure", "failed"],
  ["cancelled", "cancelled"],
  ["skipped", "skipped"],
  ["neutral", "neutral"],
  ["timed_out", "timed_out"],
  ["action_required", "action_required"],
  ["stale", "stale"],
]);

// Only the fields used below; zod drops the rest. Every other GitHub field
// stays out of the database.
const instantSchema = z.string().refine(isInstant);
const commitShaSchema = z.string().regex(GIT_COMMIT_SHA_PATTERN);
const idSchema = z.int().positive();

const sharedPayloadFields = {
  repository: z.object({ id: idSchema, full_name: z.string() }),
  /** Login, `[bot]` accounts included. */
  sender: z.object({ login: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,90}(?:\[bot\])?$/) }),
};

const pullRequestPayloadSchema = z.object({
  ...sharedPayloadFields,
  pull_request: z.object({
    number: idSchema,
    html_url: z.string(),
    title: z.string(),
    body: z.string().nullish(),
    state: z.enum(["open", "closed"]),
    merged: z.boolean().nullish(),
    author_association: z.string(),
    updated_at: instantSchema,
    head: z.object({ ref: z.string(), sha: commitShaSchema }),
  }),
});

const checkPullRequestsSchema = z
  .array(z.object({ head: z.object({ repo: z.object({ id: z.number() }).nullish() }) }))
  .nullish();

const checkRunPayloadSchema = z.object({
  ...sharedPayloadFields,
  check_run: z.object({
    id: idSchema,
    name: z.string(),
    head_sha: commitShaSchema,
    status: z.string(),
    conclusion: z.string().nullish(),
    started_at: instantSchema.nullish(),
    completed_at: instantSchema.nullish(),
    details_url: z.string().nullish(),
    html_url: z.string().nullish(),
    output: z.object({ title: z.string().nullish() }).nullish(),
    pull_requests: checkPullRequestsSchema,
    check_suite: z.object({ head_branch: z.string().nullish(), pull_requests: checkPullRequestsSchema }).nullish(),
  }),
});

const pingPayloadSchema = z.object({ zen: z.string() });

/** Evidence one delivery offers to every task it names. */
interface EvidenceCandidate {
  url: string;
  label: string;
  headSha: string;
  source: GithubEvidenceAuditPayload;
  /** Lowercase task ids found in the payload text. */
  taskIds: readonly string[];
  /** Also offer it to the tasks of trusted pull requests with this head commit. */
  matchHeadSha: boolean;
}

export interface GithubDelivery {
  mappingId: string;
  /** `X-GitHub-Event` and `X-GitHub-Delivery`; no signature covers them. */
  event: string | undefined;
  deliveryId: string | undefined;
  /** Raw body whose signature the caller verified for `mappingId`. */
  body: Uint8Array;
}

export type GithubDeliveryResult =
  | { ok: true; response: GithubWebhookResponse }
  /** `NOT_FOUND`: no active mapping of an active member; `VALIDATION_FAILED`: headers or body are not a GitHub delivery. */
  | { ok: false; code: "NOT_FOUND" | "VALIDATION_FAILED" };

const NOT_FOUND = { ok: false, code: "NOT_FOUND" } as const satisfies GithubDeliveryResult;
const INVALID = { ok: false, code: "VALIDATION_FAILED" } as const satisfies GithubDeliveryResult;

function parseJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body)) as unknown;
  } catch {
    return undefined;
  }
}

/** The first `GITHUB_TASK_CANDIDATES_MAX` distinct task ids of `texts`, in lowercase. */
function taskIdsIn(texts: readonly (string | null | undefined)[]): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    for (const [id] of (text ?? "").matchAll(TASK_ID_PATTERN)) {
      found.add(id.toLowerCase());
      if (found.size === GITHUB_TASK_CANDIDATES_MAX) {
        return [...found];
      }
    }
  }
  return [...found];
}

/** One line of plain text that fits `task_evidence.label`: no control, format or lone surrogate characters. */
function evidenceLabel(text: string): string {
  return text
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .slice(0, TASK_EVIDENCE_LABEL_MAX_LENGTH)
    .replace(/\p{Cs}/gu, "")
    .trim();
}

/** The normalized link when it points below `https://github.com/<repoFullName>/`, else `null`. */
function repositoryUrl(rawUrl: string | null | undefined, repoFullName: string): string | null {
  if (!URL.canParse(rawUrl ?? "")) {
    return null;
  }
  const url = new URL(rawUrl ?? "");
  const [owner, repository, page] = url.pathname.split("/").filter((segment) => segment !== "");
  const allowed =
    url.protocol === "https:" &&
    url.hostname.toLowerCase() === "github.com" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    `${owner}/${repository}`.toLowerCase() === repoFullName &&
    page !== undefined &&
    githubUrlSchema.safeParse(url.href).success;
  return allowed ? url.href : null;
}

const toSecond = (instant: Instant): Instant => epochMsToInstant(Date.parse(instant));

function pullRequestCandidate(
  { pull_request: pull, sender }: z.infer<typeof pullRequestPayloadSchema>,
  repoFullName: string,
): EvidenceCandidate | null {
  const url = repositoryUrl(pull.html_url, repoFullName);
  if (url === null || !TRUSTED_AUTHOR_ASSOCIATIONS.includes(pull.author_association)) {
    return null;
  }
  return {
    url,
    label: evidenceLabel(`PR #${pull.number}: ${pull.title}`),
    headSha: pull.head.sha,
    source: {
      repoFullName,
      externalId: `pr:${pull.number}`,
      event: "pull_request",
      sourceActor: sender.login,
      sourceState: pull.merged === true ? "merged" : pull.state,
      sourceUpdatedAt: toSecond(pull.updated_at),
    },
    taskIds: taskIdsIn([pull.head.ref, pull.title, pull.body]),
    matchHeadSha: false,
  };
}

function checkRunState(conclusion: string | null, status: string): EvidenceSourceState | undefined {
  if (conclusion !== null) {
    return CHECK_CONCLUSION_STATES.get(conclusion);
  }
  return status === "completed" ? undefined : "pending";
}

function checkRunCandidate(
  { check_run: check, repository, sender }: z.infer<typeof checkRunPayloadSchema>,
  repoFullName: string,
): EvidenceCandidate | null {
  // Any pull request from another (or a deleted) repository makes the run a fork's.
  const pulls = [...(check.pull_requests ?? []), ...(check.check_suite?.pull_requests ?? [])];
  if (pulls.some((pull) => pull.head.repo?.id !== repository.id)) {
    return null;
  }
  // `details_url` is set by whoever reports the check, so it must pass as well when present.
  const url = repositoryUrl(check.details_url ?? check.html_url, repoFullName);
  const sourceState = checkRunState(check.conclusion ?? null, check.status);
  const updatedAt = check.completed_at ?? check.started_at ?? null;
  if (url === null || sourceState === undefined || updatedAt === null) {
    return null;
  }
  // GitHub sends no branch for a fork's commit; its texts then name no task.
  const headBranch = check.check_suite?.head_branch ?? null;
  return {
    url,
    label: evidenceLabel(`Check: ${check.name}`),
    headSha: check.head_sha,
    source: {
      repoFullName,
      externalId: `check:${check.id}`,
      event: "check_run",
      sourceActor: sender.login,
      sourceState,
      sourceUpdatedAt: toSecond(updatedAt),
    },
    taskIds: headBranch === null ? [] : taskIdsIn([headBranch, check.name, check.output?.title]),
    matchHeadSha: true,
  };
}

interface DeliveryMapping {
  repoFullName: string;
  allowedEventsJson: string;
}

/** What a payload asks for: evidence to offer, a fixed outcome without evidence, or `null` for a wrong shape. */
function readPayload(
  event: string,
  payload: unknown,
  mapping: DeliveryMapping,
): EvidenceCandidate | "unmapped" | "ignored" | null {
  if (!(GITHUB_EVENTS as readonly string[]).includes(event)) {
    return "ignored";
  }
  const read = <T extends { repository: { full_name: string } }>(
    schema: z.ZodType<T>,
    candidateOf: (parsed: T, repoFullName: string) => EvidenceCandidate | null,
  ) => {
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      return null;
    }
    if (parsed.data.repository.full_name.toLowerCase() !== mapping.repoFullName) {
      return "unmapped";
    }
    if (!(JSON.parse(mapping.allowedEventsJson) as unknown[]).includes(event)) {
      return "ignored";
    }
    return candidateOf(parsed.data, mapping.repoFullName) ?? "ignored";
  };
  return (event as GithubEvent) === "pull_request"
    ? read(pullRequestPayloadSchema, pullRequestCandidate)
    : read(checkRunPayloadSchema, checkRunCandidate);
}

// `mapping` alias: the delivery's mapping while it is active and its creator is
// an active member. One bound parameter, the mapping id.
const ACTIVE_MAPPING_FROM = `"github_repo_mapping" AS "mapping"
     INNER JOIN "member" AS "creator" ON "creator"."user_id" = "mapping"."created_by_user_id" AND "creator"."status" = 'active'
     WHERE "mapping"."id" = ? AND "mapping"."status" = 'active'`;

/** One bound parameter, the delivery id. */
const NEW_DELIVERY = `NOT EXISTS (SELECT 1 FROM "integration_receipt" AS "received"
       WHERE "received"."provider" = 'github' AND "received"."delivery_id" = ?)`;

/** `stored` alias: provenance of the target task for the same pull request or check run. */
const STORED_SOURCE = `"stored"."task_id" = "target"."task_id" AND "stored"."provider" = 'github'
         AND "stored"."repo_full_name" = ? AND "stored"."external_id" = ?`;

function bound(d1: D1Database, sql: string, params: readonly (string | null)[]): D1PreparedStatement {
  assertWithinD1BoundParameterLimit(params.length);
  return d1.prepare(sql).bind(...params);
}

/** The `target` CTE: at most 5 open tasks of the mapped project the delivery names, lowest id first. */
function targetTasks(
  delivery: { mappingId: string; deliveryId: string },
  candidate: EvidenceCandidate,
): { sql: string; params: (string | null)[] } {
  return {
    sql: `WITH "target" AS (
       SELECT "task"."id" AS "task_id", "mapping"."created_by_user_id" AS "creator_id"
       FROM "task" INNER JOIN "project" ON "project"."id" = "task"."project_id"
       INNER JOIN (SELECT "mapping".* FROM ${ACTIVE_MAPPING_FROM}) AS "mapping" ON "mapping"."project_id" = "project"."id"
       WHERE "task"."id" IN (
           SELECT "named"."value" FROM json_each(?) AS "named"
           UNION
           SELECT "pull"."task_id" FROM "task_evidence_provenance" AS "pull"
           WHERE "pull"."provider" = 'github' AND "pull"."event_type" = 'pull_request'
             AND "pull"."repo_full_name" = ? AND "pull"."head_sha" = ?)
         AND "task"."status" NOT IN ('done', 'canceled')
         AND "project"."lifecycle" NOT IN ('completed', 'canceled') AND "project"."archived_at" IS NULL
         AND ${NEW_DELIVERY}
       ORDER BY "task"."id" LIMIT ${GITHUB_EVIDENCE_TASKS_MAX})`,
    params: [
      delivery.mappingId,
      JSON.stringify(candidate.taskIds),
      candidate.source.repoFullName,
      candidate.matchHeadSha ? candidate.headSha : null,
      delivery.deliveryId,
    ],
  };
}

/** Evidence, provenance and audit rows, all stamped with `mutationId`. */
function attachStatements(
  d1: D1Database,
  delivery: { mappingId: string; deliveryId: string },
  candidate: EvidenceCandidate,
  mutationId: string,
): D1PreparedStatement[] {
  const { source } = candidate;
  const targets = targetTasks(delivery, candidate);
  return [
    // Skipped for a task that already has this state, a later one, or, at the
    // same second, a finished check when this one is still pending.
    bound(
      d1,
      `${targets.sql}
     INSERT INTO "task_evidence" ("id", "task_id", "kind", "url", "label", "added_by_user_id", "last_mutation_id")
     SELECT lower(hex(randomblob(16))), "target"."task_id", 'external_url', ?, ?, "target"."creator_id", ?
     FROM "target"
     WHERE NOT EXISTS (SELECT 1 FROM "task_evidence_provenance" AS "stored" WHERE ${STORED_SOURCE}
         AND ("stored"."source_updated_at" > ?
           OR ("stored"."source_updated_at" = ? AND ("stored"."source_state" = ?
             OR (? = 'pending' AND "stored"."source_state" <> 'pending')))))`,
      [
        ...targets.params,
        candidate.url,
        candidate.label,
        mutationId,
        source.repoFullName,
        source.externalId,
        source.sourceUpdatedAt,
        source.sourceUpdatedAt,
        source.sourceState,
        source.sourceState,
      ],
    ),
    bound(
      d1,
      `INSERT INTO "task_evidence_provenance" ("id", "task_evidence_id", "task_id", "provider", "repo_full_name", "external_id",
       "head_sha", "event_type", "source_actor", "source_state", "source_updated_at", "delivery_id")
     SELECT lower(hex(randomblob(16))), "id", "task_id", 'github', ?, ?, ?, ?, ?, ?, ?, ?
     FROM "task_evidence" WHERE "last_mutation_id" = ?`,
      [
        source.repoFullName,
        source.externalId,
        candidate.headSha,
        source.event,
        source.sourceActor,
        source.sourceState,
        source.sourceUpdatedAt,
        delivery.deliveryId,
        mutationId,
      ],
    ),
    // The mapping's creator stands behind the delivery; the GitHub login is in the payload.
    bound(
      d1,
      `INSERT INTO "audit_event"
       ("id", "actor_id", "transport", "action", "resource_type", "resource_id", "resource_version", "mutation_id", "payload_json")
     SELECT lower(hex(randomblob(16))), "added_by_user_id", 'github', ?, 'task_evidence', "id", "version", "last_mutation_id", ?
     FROM "task_evidence" WHERE "last_mutation_id" = ?`,
      [GITHUB_EVIDENCE_ATTACHED_ACTION, JSON.stringify(githubEvidenceAuditPayloadSchema.parse(source)), mutationId],
    ),
  ];
}

/**
 * The receipt, last in the batch: its count is the number of evidence rows this
 * batch wrote, and its outcome follows from the count. Without a row, the
 * targets still tell a repeated state from a late one.
 */
function receiptStatement(
  d1: D1Database,
  delivery: { mappingId: string; deliveryId: string; event: string },
  receiptId: string,
  decided: { fixed: IntegrationReceiptOutcome } | { candidate: EvidenceCandidate; mutationId: string },
): D1PreparedStatement {
  const insert = (outcome: string, attached: string) => `
     INSERT INTO "integration_receipt" ("id", "provider", "delivery_id", "mapping_id", "event_type", "outcome", "attached_count")
     SELECT ?, 'github', ?, "mapping"."id", ?, ${outcome}, ${attached}
     FROM ${ACTIVE_MAPPING_FROM} AND ${NEW_DELIVERY}`;
  const head = [receiptId, delivery.deliveryId, delivery.event];
  const tail = [delivery.mappingId, delivery.deliveryId];
  if ("fixed" in decided) {
    return bound(d1, insert("?", "0"), [...head, decided.fixed, ...tail]);
  }
  const { candidate, mutationId } = decided;
  const { source } = candidate;
  const targets = targetTasks(delivery, candidate);
  const attached = `(SELECT COUNT(*) FROM "task_evidence" WHERE "last_mutation_id" = ?)`;
  return bound(
    d1,
    `${targets.sql}${insert(
      `CASE WHEN ${attached} > 0 THEN 'attached'
         WHEN EXISTS (SELECT 1 FROM "target" INNER JOIN "task_evidence_provenance" AS "stored" ON ${STORED_SOURCE}
           WHERE "stored"."source_state" = ? AND "stored"."source_updated_at" = ?) THEN 'duplicate'
         WHEN EXISTS (SELECT 1 FROM "target") THEN 'out_of_order'
         ELSE 'ignored' END`,
      attached,
    )}`,
    [
      ...targets.params,
      ...head,
      mutationId,
      source.repoFullName,
      source.externalId,
      source.sourceState,
      source.sourceUpdatedAt,
      mutationId,
      ...tail,
    ],
  );
}

/** Handles one delivery whose signature is verified; throws only when D1 fails, and then nothing is stored. */
export async function receiveGithubDelivery(d1: D1Database, input: GithubDelivery): Promise<GithubDeliveryResult> {
  const { mappingId, event } = input;
  const mapping = await bound(
    d1,
    `SELECT "mapping"."repo_full_name" AS "repoFullName", "mapping"."allowed_events_json" AS "allowedEventsJson"
     FROM ${ACTIVE_MAPPING_FROM}`,
    [mappingId],
  ).first<DeliveryMapping>();
  if (mapping === null) {
    return NOT_FOUND;
  }
  const deliveryId = input.deliveryId?.toLowerCase();
  if (
    event === undefined ||
    deliveryId === undefined ||
    !EVENT_HEADER_PATTERN.test(event) ||
    !DELIVERY_HEADER_PATTERN.test(deliveryId)
  ) {
    return INVALID;
  }
  const payload = parseJson(input.body);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return INVALID;
  }
  if (event === "ping") {
    return pingPayloadSchema.safeParse(payload).success ? { ok: true, response: { ok: true, event: "ping" } } : INVALID;
  }
  const request = readPayload(event, payload, mapping);
  if (request === null) {
    return INVALID;
  }

  const delivery = { mappingId, deliveryId, event };
  const receiptId = crypto.randomUUID();
  const mutationId = crypto.randomUUID();
  const writes =
    typeof request === "string"
      ? [receiptStatement(d1, delivery, receiptId, { fixed: request })]
      : [
          ...attachStatements(d1, delivery, request, mutationId),
          receiptStatement(d1, delivery, receiptId, { candidate: request, mutationId }),
        ];
  const results = await d1.batch<{ outcome: IntegrationReceiptOutcome | null; active: number }>([
    ...writes,
    bound(
      d1,
      `SELECT (SELECT "outcome" FROM "integration_receipt" WHERE "id" = ?) AS "outcome",
         EXISTS (SELECT 1 FROM ${ACTIVE_MAPPING_FROM}) AS "active"`,
      [receiptId, mappingId],
    ),
  ]);
  const settled = results.at(-1)?.results[0];
  if (settled === undefined) {
    throw new Error("webhook delivery result not readable");
  }
  // No receipt: the mapping closed since the first read, or this delivery id is already stored.
  if (settled.active === 0) {
    return NOT_FOUND;
  }
  return { ok: true, response: { outcome: settled.outcome ?? "duplicate" } };
}
