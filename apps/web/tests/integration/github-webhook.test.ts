import {
  GITHUB_WEBHOOK_BODY_MAX_BYTES,
  evidenceProvenanceSchema,
  githubEvidenceAuditPayloadSchema,
  githubWebhookResponseSchema,
} from "@dotteam/shared/contracts/github-evidence";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveWebhookSecret } from "../../src/lib/integrations/github-signature";
import { GITHUB_TASK_CANDIDATES_MAX } from "../../src/lib/integrations/github-webhook";
import worker from "../../worker/index";
import { GITHUB_WEBHOOK_LOG_LABEL } from "../../worker/github-webhook";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { resetClientJourneyTables } from "../helpers/db-client-journey-reset";
import { resetCoordinationTables } from "../helpers/db-coordination-reset";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import {
  EXEC_PROJECTS,
  EXEC_USERS,
  insertTask,
  seedExecutionFixture,
  setRowColumn,
  withdrawEvidence,
} from "../helpers/db-mutation-execution-fixture";
import { runJobsScheduledTick } from "../helpers/jobs-fixture";

// TASK-128 GitHub webhook (AC-18, AC-INT-10, `B05-L1-07`, `B05-L2-06`), through
// the real Worker with bodies signed as GitHub signs them. A refusal is proven
// by the content of every table, not by a status code alone.

const REPO = "acme/dotteam";
const REPO_ID = 4_501;
const FORK_REPO_ID = 9_902;
const MAPPING = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_MAPPING = "aaaaaaaa-0000-4000-8000-000000000002";
const UNKNOWN_MAPPING = "aaaaaaaa-0000-4000-8000-00000000000f";
const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);
const T1 = "2026-12-20T10:00:00Z";
const T2 = "2026-12-20T11:00:00Z";
const T3 = "2026-12-20T12:00:00Z";
const { director, cto } = EXEC_USERS;

const taskId = (index: number) => `bbbbbbbb-0000-4000-8000-${String(index).padStart(12, "0")}`;
const TASK = taskId(1);
const HIDDEN_TASK = taskId(900);
const COMPLETED_PROJECT_TASK = taskId(901);

function insertMapping(id: string, projectId: string, repo: string, creator: string, events: readonly string[]) {
  return env.DB.prepare(
    `INSERT INTO github_repo_mapping (id, project_id, repo_full_name, allowed_events_json, created_by_user_id)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, projectId, repo, JSON.stringify(events), creator)
    .run();
}

async function resetTables(): Promise<void> {
  await resetIntegrationTables();
  await resetClientJourneyTables();
  await resetCoordinationTables();
}

// Other suites do not expect the milestone and journey rows.
afterAll(resetTables);

beforeEach(async () => {
  await resetTables();
  await seedExecutionFixture();
  await insertMapping(MAPPING, EXEC_PROJECTS.p, REPO, director, ["pull_request", "check_run"]);
  await insertMapping(OTHER_MAPPING, EXEC_PROJECTS.q, "acme/other", cto, ["pull_request", "check_run"]);
  await insertTask(TASK, EXEC_PROJECTS.p, { status: "in_progress", assigneeUserId: EXEC_USERS.staff });
  await insertTask(HIDDEN_TASK, EXEC_PROJECTS.q, { status: "in_progress" });
  await insertTask(COMPLETED_PROJECT_TASK, EXEC_PROJECTS.completed, { status: "in_progress" });
  // Rows a delivery must never touch: without them an unwanted UPDATE would change nothing.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO milestone (id, project_id, name, name_normalized, weight, target_date, created_by_user_id)
       VALUES ('webhook-milestone', ?, 'Launch', 'launch', 1, '2026-12-31', ?)`,
    ).bind(EXEC_PROJECTS.p, director),
    env.DB.prepare(
      "INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES ('webhook-journey', ?, '{}', ?)",
    ).bind(EXEC_PROJECTS.p, director),
  ]);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

// --- Database snapshots ---------------------------------------------------

type Snapshot = Record<string, Record<string, unknown>[]>;

/** Every row of every application table. */
async function everyTable(): Promise<Snapshot> {
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' ORDER BY name",
  ).all<{ name: string }>();
  expect(tables.length).toBeGreaterThan(30);
  const rows = await env.DB.batch<Record<string, unknown>>(tables.map(({ name }) => env.DB.prepare(`SELECT * FROM "${name}" ORDER BY rowid`)));
  return Object.fromEntries(tables.map(({ name }, index) => [name, rows[index]?.results ?? []]));
}

const changedTables = (before: Snapshot, after: Snapshot) =>
  Object.keys(after).filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name]));

/** The rows each table gained; every row that was there before must be unchanged. */
function addedRows(before: Snapshot, after: Snapshot): Snapshot {
  const added: Snapshot = {};
  for (const [name, rows] of Object.entries(after)) {
    const earlier = before[name] ?? [];
    expect(rows.slice(0, earlier.length), name).toEqual(earlier);
    if (rows.length > earlier.length) added[name] = rows.slice(earlier.length);
  }
  return added;
}

interface EvidenceRow {
  evidence_id: string;
  task_id: string;
  kind: string;
  url: string;
  label: string;
  added_by_user_id: string;
  external_id: string;
  source_state: string;
  source_updated_at: string;
  source_actor: string;
  head_sha: string;
  delivery_id: string;
  accepted_at: string | null;
}

/** Evidence with its provenance; an evidence, provenance or audit row without the other two fails the test. */
async function attachedEvidence(): Promise<EvidenceRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT e.id AS evidence_id, e.task_id, e.kind, e.url, e.label, e.added_by_user_id, p.external_id, p.source_state,
       p.source_updated_at, p.source_actor, p.head_sha, p.delivery_id, p.accepted_at
     FROM task_evidence e INNER JOIN task_evidence_provenance p ON p.task_evidence_id = e.id AND p.task_id = e.task_id
     ORDER BY p.rowid`,
  ).all<EvidenceRow>();
  const total = results.length;
  expect(
    await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM task_evidence) AS evidence, (SELECT COUNT(*) FROM task_evidence_provenance) AS provenance,
         (SELECT COUNT(*) FROM audit_event) AS audits`,
    ).first(),
  ).toEqual({ evidence: total, provenance: total, audits: total });
  return results;
}

// --- Deliveries -------------------------------------------------------------

interface PullOptions {
  action?: string;
  number?: number;
  title?: string;
  body?: string | null;
  ref?: string;
  sha?: string;
  state?: string;
  merged?: boolean;
  updatedAt?: string;
  association?: string;
  url?: string;
  repo?: string;
}

function pullPayload(options: PullOptions = {}) {
  const { number = 7, repo = REPO } = options;
  return {
    action: options.action ?? "opened",
    number,
    pull_request: {
      id: 1_000 + number,
      number,
      html_url: options.url ?? `https://github.com/${repo}/pull/${number}`,
      state: options.state ?? "open",
      title: options.title ?? "Add the synthetic page",
      body: options.body === undefined ? `Closes ${TASK}` : options.body,
      merged: options.merged ?? false,
      draft: false,
      author_association: options.association ?? "MEMBER",
      updated_at: options.updatedAt ?? T1,
      user: { login: "octo-author", id: 11, email: "author@example.test" },
      head: { ref: options.ref ?? "feature/page", sha: options.sha ?? SHA_1, repo: { id: REPO_ID, full_name: repo } },
      base: { ref: "main", sha: "0".repeat(40), repo: { id: REPO_ID, full_name: repo } },
    },
    repository: { id: REPO_ID, full_name: repo, private: true },
    sender: { login: "octo-dev", id: 12, type: "User" },
  };
}

interface CheckOptions {
  id?: number;
  name?: string;
  sha?: string;
  status?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  headBranch?: string | null;
  outputTitle?: string | null;
  detailsUrl?: string | null;
  htmlUrl?: string;
  /** Sends `check_suite: null`, or leaves the field out. */
  suite?: "null" | "absent";
  runPulls?: unknown[];
  suitePulls?: unknown[];
}

const pullFrom = (repoId: number | null) => ({
  number: 7,
  head: { ref: "feature/page", sha: SHA_1, repo: repoId === null ? null : { id: repoId, name: "dotteam" } },
});

function checkPayload(options: CheckOptions = {}) {
  const { id = 555, sha = SHA_1 } = options;
  return {
    action: (options.status ?? "completed") === "completed" ? "completed" : "created",
    check_run: {
      id,
      name: options.name ?? "unit tests",
      head_sha: sha,
      status: options.status ?? "completed",
      conclusion: options.conclusion === undefined ? "success" : options.conclusion,
      started_at: options.startedAt === undefined ? T1 : options.startedAt,
      completed_at: options.completedAt === undefined ? T2 : options.completedAt,
      html_url: options.htmlUrl ?? `https://github.com/${REPO}/runs/${id}`,
      details_url: options.detailsUrl === undefined ? `https://github.com/${REPO}/actions/runs/1/job/${id}` : options.detailsUrl,
      output: { title: options.outputTitle ?? null, summary: "not read" },
      pull_requests: options.runPulls ?? [],
      ...(options.suite === "absent"
        ? {}
        : {
            check_suite:
              options.suite === "null"
                ? null
                : {
                    id: 77,
                    head_branch: options.headBranch === undefined ? "feature/page" : options.headBranch,
                    head_sha: sha,
                    pull_requests: options.suitePulls ?? [],
                  },
          }),
    },
    repository: { id: REPO_ID, full_name: REPO, private: true },
    sender: { login: "github-actions[bot]", id: 13, type: "Bot" },
  };
}

async function sign(body: BufferSource, mappingId = MAPPING): Promise<string> {
  const secret = await deriveWebhookSecret(env.GITHUB_WEBHOOK_MASTER_SECRET, mappingId);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return `sha256=${[...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

interface SendOptions {
  mappingId?: string;
  deliveryId?: string;
  /** Overrides or, with `null`, removes a header. */
  headers?: Record<string, string | null>;
  workerEnv?: Partial<typeof env>;
  /** Commits something between the delivery's reads and its batch (`beforeBatch`). */
  race?: Race;
}

/** Sends one request through the real Worker and waits for its background work. */
async function fetchWorker(path: string, init: RequestInit, workerEnv: Partial<typeof env> = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const request = new Request(`${AUTH_ORIGIN}${path}`, init);
  const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], { ...env, ...workerEnv }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const post = (path: string, body: BodyInit | null, headers: HeadersInit, workerEnv?: Partial<typeof env>) =>
  fetchWorker(path, { method: "POST", headers, body }, workerEnv);

async function deliver(event: string, payload: unknown, options: SendOptions = {}): Promise<Response> {
  const { mappingId = MAPPING, deliveryId = crypto.randomUUID() } = options;
  const body = new TextEncoder().encode(typeof payload === "string" ? payload : JSON.stringify(payload));
  const headers = new Headers({
    "Content-Type": "application/json",
    "User-Agent": "GitHub-Hookshot/synthetic",
    "X-GitHub-Event": event,
    "X-GitHub-Delivery": deliveryId,
    "X-Hub-Signature-256": await sign(body, mappingId),
  });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const response = await post(`/api/webhooks/github/${mappingId}`, body, headers, { ...options.workerEnv, ...options.race?.workerEnv });
  if (options.race !== undefined) {
    expect(options.race.runs(), "the race never reached the write batch").toBe(1);
  }
  return response;
}

/**
 * The outcome of a delivery that must be answered `200`. Every table is
 * compared: the delivery adds one receipt that agrees with the answer, one
 * provenance and one audit row for each evidence row, and changes nothing else.
 */
async function outcomeOf(event: string, payload: unknown, options: SendOptions = {}): Promise<{ outcome: string; attached: number }> {
  const deliveryId = options.deliveryId ?? crypto.randomUUID();
  const before = await everyTable();
  const response = await deliver(event, payload, { ...options, deliveryId });
  expect(response.status).toBe(200);
  const body = githubWebhookResponseSchema.parse(await response.json());
  if (!("outcome" in body)) throw new Error("a ping answer");

  const after = await everyTable();
  const {
    integration_receipt: receipts = [],
    task_evidence: evidence = [],
    task_evidence_provenance: provenance = [],
    audit_event: audits = [],
    ...others
  } = addedRows(baselineOf(before, options.race), after);
  expect(others).toEqual({});
  const attached = evidence.length;
  expect(receipts).toEqual([
    expect.objectContaining({
      delivery_id: deliveryId,
      mapping_id: options.mappingId ?? MAPPING,
      event_type: event,
      outcome: body.outcome,
      attached_count: attached,
    }),
  ]);
  expect([provenance.length, audits.length]).toEqual([attached, attached]);
  const mapping = after.github_repo_mapping?.find((row) => row.id === (options.mappingId ?? MAPPING));
  for (const row of evidence) {
    expect(row).toMatchObject({ kind: "external_url", added_by_user_id: mapping?.created_by_user_id, withdrawn_at: null });
    const source = provenance.find((candidate) => candidate.task_evidence_id === row.id);
    expect(source).toMatchObject({
      task_id: row.task_id,
      provider: "github",
      repo_full_name: mapping?.repo_full_name,
      event_type: event,
      delivery_id: deliveryId,
      accepted_at: null,
      accepted_by_user_id: null,
    });
    const audit = audits.find((candidate) => candidate.resource_id === row.id);
    expect(audit).toMatchObject({
      actor_id: mapping?.created_by_user_id,
      transport: "github",
      action: "task_evidence.github_attached",
      resource_type: "task_evidence",
      resource_version: 1,
      mutation_id: row.last_mutation_id,
    });
    expect(githubEvidenceAuditPayloadSchema.parse(JSON.parse(audit?.payload_json as string))).toEqual({
      repoFullName: source?.repo_full_name,
      externalId: source?.external_id,
      event,
      sourceActor: source?.source_actor,
      sourceState: source?.source_state,
      sourceUpdatedAt: source?.source_updated_at,
    });
  }
  return { outcome: body.outcome, attached };
}

const pull = (options?: PullOptions, send?: SendOptions) => outcomeOf("pull_request", pullPayload(options), send);
const check = (options?: CheckOptions, send?: SendOptions) => outcomeOf("check_run", checkPayload(options), send);
const ATTACHED = { outcome: "attached", attached: 1 };
const IGNORED = { outcome: "ignored", attached: 0 };
const DUPLICATE = { outcome: "duplicate", attached: 0 };
const OUT_OF_ORDER = { outcome: "out_of_order", attached: 0 };

interface Race {
  workerEnv: Partial<typeof env>;
  /** Every table when the delivery reaches its batch, before the interleaved commit. */
  arrival: () => Snapshot | undefined;
  /** Every table after the interleaved commit and before the delivery's own batch. */
  baseline: () => Snapshot | undefined;
  runs: () => number;
}

/** `env.DB` that runs `interleave` between the reads of a delivery and its write batch, for `SendOptions.race`. */
function beforeBatch(interleave: () => Promise<unknown>, extra: D1PreparedStatement[] = []): Race {
  let arrival: Snapshot | undefined;
  let baseline: Snapshot | undefined;
  let runs = 0;
  const DB = new Proxy(env.DB, {
    get(target, property) {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          runs += 1;
          arrival = await everyTable();
          await interleave();
          baseline = await everyTable();
          return target.batch([...statements, ...extra]);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
  return { workerEnv: { DB }, arrival: () => arrival, baseline: () => baseline, runs: () => runs };
}

/** What the delivery's own writes are compared with; in a race also proves that nothing was written before the batch. */
function baselineOf(before: Snapshot, race: Race | undefined): Snapshot {
  const [arrival, baseline] = [race?.arrival(), race?.baseline()];
  if (arrival === undefined || baseline === undefined) {
    return before;
  }
  expect(changedTables(before, arrival), "written before the batch").toEqual([]);
  return baseline;
}

/** A binding whose use fails the test: proves a refusal comes before any D1 work. */
const UNUSED_DB: Partial<typeof env> = {
  DB: new Proxy(env.DB, {
    get() {
      throw new Error("D1 was used");
    },
  }),
};

/** Runs `send`, then proves that no table changed, apart from what `race` committed. */
async function expectNoWrite<T>(send: () => Promise<T>, race?: Race): Promise<T> {
  const before = await everyTable();
  const result = await send();
  expect(changedTables(baselineOf(before, race), await everyTable())).toEqual([]);
  return result;
}

const revokeMapping = () =>
  env.DB.prepare("UPDATE github_repo_mapping SET status = 'revoked', revoked_at = ?, revoked_by_user_id = ? WHERE id = ?")
    .bind(T1, director, MAPPING)
    .run();
const moveTask = () => env.DB.prepare("UPDATE task SET project_id = ? WHERE id = ?").bind(EXEC_PROJECTS.q, TASK).run();
const archiveProject = () =>
  env.DB.prepare("UPDATE project SET archived_at = ?, archived_by_user_id = ? WHERE id = ?")
    .bind(T1, director, EXEC_PROJECTS.p)
    .run();

// --- Tests --------------------------------------------------------------------

describe("before the signature is verified", () => {
  it.each(["mapping-1", "A".repeat(36), MAPPING.toUpperCase(), `${MAPPING}0`, `${MAPPING}/x`, `${MAPPING}/`, "%00"])(
    "answers the neutral 404 for the path id %j without D1",
    async (id) => {
      await expectApiError(await post(`/api/webhooks/github/${id}`, "{}", {}, UNUSED_DB), 404, "NOT_FOUND");
    },
  );

  it.each(["GET", "PUT", "DELETE"])("answers the neutral 404 for %s", async (method) => {
    await expectApiError(await fetchWorker(`/api/webhooks/github/${MAPPING}`, { method }, UNUSED_DB), 404, "NOT_FOUND");
  });

  it("refuses a declared length over 1 MiB without reading the body", async () => {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          controller.enqueue(new Uint8Array(10));
        },
      },
      { highWaterMark: 0 },
    );
    const response = await post(
      `/api/webhooks/github/${MAPPING}`,
      body,
      { "Content-Length": String(GITHUB_WEBHOOK_BODY_MAX_BYTES + 1) },
      UNUSED_DB,
    );
    await expectApiError(response, 413, "PAYLOAD_TOO_LARGE");
    expect(pulls).toBe(0);
  });

  it.each([undefined, "10"])("stops reading an endless body at the cap (declared length %s)", async (length) => {
    const chunk = new Uint8Array(64 * 1024);
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (pulls > 100) controller.close();
          else controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const response = await post(
      `/api/webhooks/github/${MAPPING}`,
      body,
      length === undefined ? {} : { "Content-Length": length },
      UNUSED_DB,
    );
    await expectApiError(response, 413, "PAYLOAD_TOO_LARGE");
    // 16 chunks are exactly 1 MiB; the 17th passes the cap.
    expect(pulls).toBe(17);
  });

  it("accepts a signed body of exactly 1 MiB and refuses one byte more", async () => {
    const payload = pullPayload();
    const padded = (total: number) => {
      const text = JSON.stringify(payload);
      return `${text}${" ".repeat(total - text.length)}`;
    };
    const tooLarge = await expectNoWrite(() => deliver("pull_request", padded(GITHUB_WEBHOOK_BODY_MAX_BYTES + 1)));
    await expectApiError(tooLarge, 413, "PAYLOAD_TOO_LARGE");
    expect(await outcomeOf("pull_request", padded(GITHUB_WEBHOOK_BODY_MAX_BYTES))).toEqual(ATTACHED);
  });

  it.each([undefined, "", "too-short"])("fails closed with 503 for the master secret %j", async (secret) => {
    const workerEnv = { ...UNUSED_DB, GITHUB_WEBHOOK_MASTER_SECRET: secret as string };
    await expectApiError(await deliver("pull_request", pullPayload(), { workerEnv }), 503, "TEMPORARILY_UNAVAILABLE");
  });

  it("gives an active, a revoked and an unknown mapping the same 401, without D1", async () => {
    await revokeMapping();
    const comparable = async (mappingId: string, signature: string | null) => {
      const response = await deliver("pull_request", pullPayload(), {
        mappingId,
        headers: { "X-Hub-Signature-256": signature },
        workerEnv: UNUSED_DB,
      });
      const requestId = response.headers.get("x-request-id") ?? "";
      const headers = Object.fromEntries(response.headers);
      delete headers["x-request-id"];
      expect(response.status).toBe(401);
      return { headers, body: (await response.text()).replace(requestId, "<request>") };
    };
    for (const signature of [null, "", `sha256=${"0".repeat(64)}`, `sha1=${"0".repeat(40)}`]) {
      const active = await comparable(OTHER_MAPPING, signature);
      expect(JSON.parse(active.body)).toMatchObject({ error: "AUTH_REQUIRED" });
      expect(await comparable(MAPPING, signature)).toEqual(active);
      expect(await comparable(UNKNOWN_MAPPING, signature)).toEqual(active);
    }
  });

  it("refuses another mapping's secret and a changed body", async () => {
    const body = new TextEncoder().encode(JSON.stringify(pullPayload()));
    for (const signature of [await sign(body, OTHER_MAPPING), await sign(new Uint8Array([...body, 32]))]) {
      const response = await expectNoWrite(() =>
        deliver("pull_request", pullPayload(), { headers: { "X-Hub-Signature-256": signature } }),
      );
      await expectApiError(response, 401, "AUTH_REQUIRED");
    }
  });
});

describe("a signed delivery that is refused", () => {
  const expectNotFound = async (options: SendOptions = {}) => {
    for (const [event, payload] of [
      ["pull_request", pullPayload()],
      ["ping", { zen: "Synthetic." }],
    ] as const) {
      await expectApiError(await expectNoWrite(() => deliver(event, payload, options)), 404, "NOT_FOUND");
    }
  };

  it("is a neutral 404 for an unknown mapping", () => expectNotFound({ mappingId: UNKNOWN_MAPPING }));

  it("is a neutral 404 once the mapping is revoked, also for a stored delivery id, and keeps the evidence", async () => {
    const deliveryId = crypto.randomUUID();
    expect(await pull({}, { deliveryId })).toEqual(ATTACHED);
    await revokeMapping();
    await expectNotFound({ deliveryId });
    expect(await attachedEvidence()).toHaveLength(1);
  });

  it.each(["suspended", "removed"])("is a neutral 404 while the mapping's creator is %s", async (status) => {
    await setRowColumn("member", director, "status", status);
    await expectNotFound();
    await setRowColumn("member", director, "status", "active");
    expect(await pull()).toEqual(ATTACHED);
  });

  it.each<Record<string, string | null>>([
    { "X-GitHub-Event": null },
    { "X-GitHub-Event": "Pull_Request" },
    { "X-GitHub-Event": "a".repeat(65) },
    { "X-GitHub-Event": "pull-request" },
    { "X-GitHub-Delivery": null },
    { "X-GitHub-Delivery": "delivery-1" },
    { "X-GitHub-Delivery": `${taskId(1)}0` },
    { "X-GitHub-Delivery": "a".repeat(200) },
  ])("is a 422 for the headers %j", async (headers) => {
    const response = await expectNoWrite(() => deliver("pull_request", pullPayload(), { headers }));
    await expectApiError(response, 422, "VALIDATION_FAILED");
  });

  const pullWith = (changes: Record<string, unknown>) => {
    const payload = pullPayload();
    return { ...payload, pull_request: { ...payload.pull_request, ...changes } };
  };
  const checkWith = (changes: Record<string, unknown>) => {
    const payload = checkPayload();
    return { ...payload, check_run: { ...payload.check_run, ...changes } };
  };
  it.each<[string, string, unknown]>([
    ["no JSON", "pull_request", "payload=%7B%7D"],
    ["an empty body", "pull_request", ""],
    ["a JSON array", "push", "[]"],
    ["JSON null", "ping", "null"],
    ["a ping without a zen", "ping", {}],
    ["a check run sent as a pull request", "pull_request", checkPayload()],
    ["a pull request sent as a check run", "check_run", pullPayload()],
    ["a pull request number of zero", "pull_request", pullWith({ number: 0 })],
    ["an unsafe pull request number", "pull_request", pullWith({ number: 2 ** 60 })],
    ["an impossible time", "pull_request", pullWith({ updated_at: "2026-02-30T10:00:00Z" })],
    ["a time that is not UTC", "pull_request", pullWith({ updated_at: "2026-12-20 10:00:00" })],
    ["an unknown state", "pull_request", pullWith({ state: "merged" })],
    ["a head commit that is not a hash", "pull_request", pullWith({ head: { ref: "x", sha: "HEAD" } })],
    ["a sender that is not a login", "pull_request", { ...pullPayload(), sender: { login: "a <b@example.test>" } }],
    ["no repository", "pull_request", { ...pullPayload(), repository: null }],
    ["a check run without an id", "check_run", checkWith({ id: null })],
    ["a wrong pull request list", "check_run", checkWith({ pull_requests: [{}] })],
  ])("is a 422 for %s", async (_name, event, payload) => {
    const response = await expectNoWrite(() => deliver(event, payload));
    await expectApiError(response, 422, "VALIDATION_FAILED");
  });

  it("answers a signed ping without storing it", async () => {
    const response = await expectNoWrite(() => deliver("ping", { zen: "Synthetic.", hook_id: 1 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, event: "ping" });
  });
});

describe("a pull request", () => {
  it("attaches one candidate evidence row with its provenance, audit and receipt, and nothing else", async () => {
    const before = await everyTable();
    const deliveryId = crypto.randomUUID();
    expect(await pull({}, { deliveryId })).toEqual(ATTACHED);

    const after = await everyTable();
    // Tasks, milestones, client journeys, activity and outbox stay as they were.
    expect(changedTables(before, after)).toEqual([
      "audit_event",
      "integration_receipt",
      "task_evidence",
      "task_evidence_provenance",
    ]);
    const [row] = await attachedEvidence();
    expect(row).toEqual({
      evidence_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      task_id: TASK,
      kind: "external_url",
      url: "https://github.com/acme/dotteam/pull/7",
      label: "PR #7: Add the synthetic page",
      added_by_user_id: director,
      external_id: "pr:7",
      source_state: "open",
      source_updated_at: T1,
      source_actor: "octo-dev",
      head_sha: SHA_1,
      delivery_id: deliveryId,
      accepted_at: null,
    });
    const [audit] = after.audit_event ?? [];
    const [evidence] = after.task_evidence ?? [];
    expect(after.audit_event).toHaveLength(1);
    expect(audit).toMatchObject({
      actor_id: director,
      transport: "github",
      action: "task_evidence.github_attached",
      resource_type: "task_evidence",
      resource_id: row?.evidence_id,
      resource_version: 1,
      mutation_id: evidence?.last_mutation_id,
    });
    const source = githubEvidenceAuditPayloadSchema.parse(JSON.parse(audit?.payload_json as string));
    expect(source).toEqual({
      repoFullName: REPO,
      externalId: "pr:7",
      event: "pull_request",
      sourceActor: "octo-dev",
      sourceState: "open",
      sourceUpdatedAt: T1,
    });
    expect(evidenceProvenanceSchema.safeParse({ ...source, provider: "github", url: row?.url, accepted: null }).success).toBe(true);
    // Fields outside the contract never reach the database.
    expect(JSON.stringify(after)).not.toContain("author@example.test");
  });

  it("names its tasks in its own text only, not through another pull request's commit", async () => {
    await pull({ number: 1, sha: SHA_1 });
    expect(await pull({ number: 2, sha: SHA_1, body: null })).toEqual(IGNORED);
  });

  it("follows opened, synchronize, closed, reopened and merged as separate rows", async () => {
    const steps: [PullOptions, string][] = [
      [{ action: "opened", updatedAt: "2026-12-20T10:00:00Z" }, "open"],
      [{ action: "synchronize", updatedAt: "2026-12-20T10:01:00Z", sha: SHA_2 }, "open"],
      [{ action: "closed", state: "closed", updatedAt: "2026-12-20T10:02:00Z" }, "closed"],
      [{ action: "reopened", updatedAt: "2026-12-20T10:03:00Z" }, "open"],
      [{ action: "closed", state: "closed", merged: true, updatedAt: "2026-12-20T10:04:00Z" }, "merged"],
    ];
    for (const [options] of steps) {
      expect(await pull(options)).toEqual(ATTACHED);
    }
    expect((await attachedEvidence()).map((row) => row.source_state)).toEqual(steps.map(([, state]) => state));
    expect((await attachedEvidence()).every((row) => row.accepted_at === null)).toBe(true);
  });

  it("leaves the task, milestone and client journey alone when it is merged", async () => {
    const before = await everyTable();
    expect(await pull({ action: "closed", state: "closed", merged: true })).toEqual(ATTACHED);
    const after = await everyTable();
    for (const table of ["task", "milestone", "client_journey"]) {
      expect(before[table]?.length, table).toBeGreaterThan(0);
      expect(after[table], table).toEqual(before[table]);
    }
    expect(after.task?.find((row) => row.id === TASK)?.status).toBe("in_progress");
  });

  it.each<[string, PullOptions]>([
    ["the branch", { ref: `feature-${TASK}-page`, body: null }],
    ["the title", { title: `[${TASK}] Page`, body: "" }],
    ["the body in capitals", { body: `Task: https://example.test/tasks/${TASK.toUpperCase()}.` }],
  ])("finds the task id in %s", async (_where, options) => {
    expect(await pull(options)).toEqual(ATTACHED);
    expect((await attachedEvidence())[0]?.task_id).toBe(TASK);
  });

  it.each([`a${TASK}`, `${TASK}0`, TASK.slice(0, -1), TASK.replaceAll("-", ""), "exec-task-t", ""])(
    "does not read %j as a task id",
    async (body) => {
      expect(await pull({ body })).toEqual(IGNORED);
    },
  );

  it.each(["OWNER", "MEMBER", "COLLABORATOR"])("accepts an author who is %s", async (association) => {
    expect(await pull({ association })).toEqual(ATTACHED);
  });

  it.each(["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "MANNEQUIN", "member", ""])(
    "ignores an author who is %j",
    async (association) => {
      expect(await pull({ association })).toEqual(IGNORED);
    },
  );

  it("accepts any letter case of the repository and stores the parsed link", async () => {
    const payload = pullPayload({ url: "HTTPS://GitHub.com:443/Acme/Dotteam/x/../pull/7" });
    payload.repository.full_name = "Acme/Dotteam";
    expect(await outcomeOf("pull_request", payload)).toEqual(ATTACHED);
    expect((await attachedEvidence())[0]?.url).toBe("https://github.com/Acme/Dotteam/pull/7");
    expect(await env.DB.prepare("SELECT repo_full_name FROM task_evidence_provenance").first()).toEqual({ repo_full_name: REPO });
  });

  it.each([
    "http://github.com/acme/dotteam/pull/7",
    "https://github.com.evil.test/acme/dotteam/pull/7",
    "https://evil.test/github.com/acme/dotteam/pull/7",
    "https://gist.github.com/acme/dotteam/pull/7",
    "https://user@github.com/acme/dotteam/pull/7",
    "https://:secret@github.com/acme/dotteam/pull/7",
    "https://github.com:8443/acme/dotteam/pull/7",
    "https://github.com/acme/other/pull/7",
    "https://github.com/evil/dotteam/pull/7",
    "https://github.com/acme/dotteam/../../evil/dotteam/pull/7",
    "https://github.com/acme/dotteam",
    "https://github.com/acme/dotteam/",
    "https://github.com/acme/dotteam///",
    "https://github.com/acme/dotteam?x=/pull/7",
    "https://github.com/acme/dotteam/?x=1",
    "https://github.com/acme/dotteam/#/pull/7",
    `https://github.com/acme/dotteam/pull/${"7".repeat(2_048)}`,
    "javascript:alert(1)",
    "/acme/dotteam/pull/7",
    "",
  ])("ignores the link %j", async (url) => {
    expect(await pull({ url })).toEqual(IGNORED);
  });

  it("stores a title as one bounded line without control or direction characters", async () => {
    const label = async (title: string, number: number) => {
      expect(await pull({ title, number })).toEqual(ATTACHED);
      return (await attachedEvidence()).at(-1)?.label ?? "";
    };
    expect(await label("  Fix\u0000 a\r\n<b>\u202eevil\u2028b\ud800 '); DROP TABLE task;--  ", 1)).toBe(
      "PR #1: Fix a <b> evil b '); DROP TABLE task;--",
    );
    const long = await label("\u{1F600}".repeat(300), 21);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long).toMatch(/^PR #21: (?:\u{1F600})+$/u);
  });
});

describe("a check run", () => {
  it.each<[string, string | null, string]>([
    ["completed", "success", "passed"],
    ["completed", "failure", "failed"],
    ["completed", "startup_failure", "failed"],
    ["completed", "cancelled", "cancelled"],
    ["completed", "skipped", "skipped"],
    ["completed", "neutral", "neutral"],
    ["completed", "timed_out", "timed_out"],
    ["completed", "action_required", "action_required"],
    ["completed", "stale", "stale"],
    ["queued", null, "pending"],
    ["in_progress", null, "pending"],
  ])("maps %s with the conclusion %s to %s", async (status, conclusion, state) => {
    const completedAt = status === "completed" ? T2 : null;
    expect(await check({ status, conclusion, completedAt, name: `ci ${TASK}` })).toEqual(ATTACHED);
    expect(await attachedEvidence()).toEqual([
      expect.objectContaining({
        task_id: TASK,
        external_id: "check:555",
        source_state: state,
        source_updated_at: completedAt ?? T1,
        source_actor: "github-actions[bot]",
        label: `Check: ci ${TASK}`,
        url: "https://github.com/acme/dotteam/actions/runs/1/job/555",
        accepted_at: null,
      }),
    ]);
  });

  it("audits a passing run and leaves the task, milestone and client journey alone", async () => {
    const before = await everyTable();
    expect(await check({ headBranch: TASK })).toEqual(ATTACHED);
    const after = await everyTable();
    for (const table of ["task", "milestone", "client_journey"]) {
      expect(before[table]?.length, table).toBeGreaterThan(0);
      expect(after[table], table).toEqual(before[table]);
    }
    expect(after.task?.find((row) => row.id === TASK)?.status).toBe("in_progress");
    expect(after.audit_event).toHaveLength(1);
    expect(after.audit_event?.[0]).toMatchObject({ actor_id: director, transport: "github", action: "task_evidence.github_attached" });
    expect(JSON.parse(after.audit_event?.[0]?.payload_json as string)).toEqual({
      repoFullName: REPO,
      externalId: "check:555",
      event: "check_run",
      sourceActor: "github-actions[bot]",
      sourceState: "passed",
      sourceUpdatedAt: T2,
    });
  });

  it.each<[string, CheckOptions]>([
    ["an unknown conclusion", { conclusion: "exploded" }],
    ["a finished run without a conclusion", { conclusion: null }],
    ["a run without any time", { startedAt: null, completedAt: null }],
    ["a phishing details link", { detailsUrl: "https://github.com.evil.test/acme/dotteam/runs/1" }],
    ["a details link on another host", { detailsUrl: "https://ci.example.test/runs/1" }],
    ["a phishing page without a details link", { detailsUrl: null, htmlUrl: "https://github.com.evil.test/acme/dotteam/runs/555" }],
    ["another repository's page without a details link", { detailsUrl: null, htmlUrl: "https://github.com/acme/other/runs/555" }],
  ])("ignores %s", async (_name, options) => {
    expect(await check({ name: `ci ${TASK}`, ...options })).toEqual(IGNORED);
  });

  it("uses the GitHub page of a run without a details link", async () => {
    expect(await check({ headBranch: TASK, detailsUrl: null })).toEqual(ATTACHED);
    expect((await attachedEvidence())[0]?.url).toBe("https://github.com/acme/dotteam/runs/555");
  });

  it.each<[string, CheckOptions]>([
    ["branch", { headBranch: `fix/${TASK}` }],
    ["name", { name: `ci ${TASK}` }],
    ["output title", { outputTitle: `Report for ${TASK}` }],
  ])("finds the task id in the %s", async (_where, options) => {
    expect(await check(options)).toEqual(ATTACHED);
  });

  it.each<[string, CheckOptions]>([
    ["a branch", {}],
    ["no branch", { headBranch: null }],
  ])("joins the tasks of a trusted pull request with the same commit, with %s", async (_name, options) => {
    expect(await check(options)).toEqual(IGNORED);
    expect(await pull({ sha: SHA_1 })).toEqual(ATTACHED);
    expect(await check({ ...options, sha: SHA_2 })).toEqual(IGNORED);
    expect(await check(options)).toEqual(ATTACHED);
    expect((await attachedEvidence()).map((row) => [row.task_id, row.external_id])).toEqual([
      [TASK, "pr:7"],
      [TASK, "check:555"],
    ]);
  });

  it("does not join through another check run with the same commit", async () => {
    expect(await check({ id: 1, headBranch: TASK })).toEqual(ATTACHED);
    expect(await check({ id: 2 })).toEqual(IGNORED);
  });

  it("does not join through another repository's pull request with the same commit", async () => {
    await pull({ sha: SHA_1 });
    await env.DB.prepare("UPDATE task_evidence_provenance SET repo_full_name = 'acme/older'").run();
    expect(await check()).toEqual(IGNORED);
  });

  it("joins text and commit matches without repeating a task", async () => {
    await insertTask(taskId(2), EXEC_PROJECTS.p);
    await pull({ sha: SHA_1 });
    // The text names only the second task and the commit only the first, so both sources count.
    expect(await check({ id: 1, name: `ci ${taskId(2)}` })).toEqual({ outcome: "attached", attached: 2 });
    expect(await check({ id: 2, name: `ci ${TASK} ${taskId(2)}` })).toEqual({ outcome: "attached", attached: 2 });
    const tasksOf = async (externalId: string) =>
      (await attachedEvidence()).filter((row) => row.external_id === externalId).map((row) => row.task_id).sort();
    expect(await tasksOf("check:1")).toEqual([TASK, taskId(2)]);
    expect(await tasksOf("check:2")).toEqual([TASK, taskId(2)]);
  });

  it.each(["null", "absent"] as const)("reads no text but still joins by commit when the check suite is %s", async (suite) => {
    await insertTask(taskId(2), EXEC_PROJECTS.p);
    const options = { suite, name: `ci ${taskId(2)}`, outputTitle: taskId(2) };
    expect(await check(options)).toEqual(IGNORED);
    await pull({ sha: SHA_1 });
    expect(await check(options)).toEqual(ATTACHED);
    expect((await attachedEvidence()).at(-1)).toMatchObject({ task_id: TASK, external_id: "check:555" });
  });

  it("ignores a fork's run that names a task", async () => {
    expect(await check({ headBranch: null, name: `ci ${TASK}`, outputTitle: TASK })).toEqual(IGNORED);
  });

  it.each<[string, CheckOptions]>([
    ["the run", { runPulls: [pullFrom(REPO_ID), pullFrom(FORK_REPO_ID)] }],
    ["the suite", { suitePulls: [pullFrom(FORK_REPO_ID)] }],
    ["a deleted repository on the run", { runPulls: [pullFrom(null)] }],
  ])("ignores a run with a fork's pull request in %s, even with a trusted commit", async (_name, options) => {
    await pull({ sha: SHA_1 });
    expect(await check({ headBranch: TASK, ...options })).toEqual(IGNORED);
    expect(await check({ headBranch: TASK, runPulls: [pullFrom(REPO_ID)], suitePulls: [pullFrom(REPO_ID)] })).toEqual(ATTACHED);
  });
});

describe("the mapping's limits", () => {
  it("answers unmapped for another repository", async () => {
    expect(await pull({ repo: "acme/renamed" })).toEqual({ outcome: "unmapped", attached: 0 });
  });

  it("ignores an event the mapping does not allow and one DotTeam does not know", async () => {
    await env.DB.prepare(`UPDATE github_repo_mapping SET allowed_events_json = '["check_run"]' WHERE id = ?`).bind(MAPPING).run();
    expect(await pull()).toEqual(IGNORED);
    expect(await check({ headBranch: TASK })).toEqual(ATTACHED);
    expect(await outcomeOf("issue_comment", { ...pullPayload(), comment: { body: TASK } })).toEqual(IGNORED);
  });

  it("ignores tasks of other projects, for text and commit matches", async () => {
    const body = `${HIDDEN_TASK} ${COMPLETED_PROJECT_TASK}`;
    expect(await pull({ body })).toEqual(IGNORED);
    // The commit is known from a task that has since moved to another project.
    expect(await pull()).toEqual(ATTACHED);
    await moveTask();
    expect(await check({ name: body })).toEqual(IGNORED);
  });

  const CLOSINGS: [string, () => Promise<unknown>][] = [
    ["a done task", () => setRowColumn("task", TASK, "status", "done")],
    ["a canceled task", () => setRowColumn("task", TASK, "status", "canceled")],
    ["a completed project", () => setRowColumn("project", EXEC_PROJECTS.p, "lifecycle", "completed")],
    ["a canceled project", () => setRowColumn("project", EXEC_PROJECTS.p, "lifecycle", "canceled")],
    ["an archived project", archiveProject],
    ["a task of another project", moveTask],
  ];
  it.each(CLOSINGS)("attaches nothing to %s, for a pull request and both check run matches", async (_name, close) => {
    await pull({ number: 1, sha: SHA_1 });
    await close();
    expect(await pull({ number: 2 })).toEqual(IGNORED);
    expect(await check({ headBranch: TASK, sha: SHA_2 })).toEqual(IGNORED);
    expect(await check({ sha: SHA_1 })).toEqual(IGNORED);
  });

  it.each(CLOSINGS)("attaches nothing to %s that closed between the read and the write", async (_name, close) => {
    expect(await pull({}, { race: beforeBatch(close) })).toEqual(IGNORED);
  });

  describe.each<[string, () => Promise<unknown>]>([
    ["the mapping was revoked", revokeMapping],
    ["the creator was suspended", () => setRowColumn("member", director, "status", "suspended")],
    ["the creator was removed", () => setRowColumn("member", director, "status", "removed")],
  ])("when %s between the read and the write", (_name, close) => {
    it.each<[string, unknown]>([
      ["evidence", pullPayload()],
      ["an unmapped receipt", pullPayload({ repo: "acme/renamed" })],
      ["an ignored receipt", pullPayload({ association: "NONE" })],
    ])("answers 404 and does not store %s", async (_what, payload) => {
      const race = beforeBatch(close);
      const response = await expectNoWrite(() => deliver("pull_request", payload, { race }), race);
      await expectApiError(response, 404, "NOT_FOUND");
    });
  });

  it("attaches to at most 5 open tasks, lowest id first", async () => {
    const ids = Array.from({ length: 8 }, (_, index) => taskId(index + 1));
    for (const id of ids.slice(1)) await insertTask(id, EXEC_PROJECTS.p);
    await setRowColumn("task", taskId(2), "status", "done");
    const body = [...ids].reverse().join(" ");
    expect(await pull({ body: `${body} ${body.toUpperCase()}` })).toEqual({ outcome: "attached", attached: 5 });
    const attached = await attachedEvidence();
    expect(attached.map((row) => row.task_id).sort()).toEqual([1, 3, 4, 5, 6].map(taskId));
    expect(new Set(attached.map((row) => row.evidence_id)).size).toBe(5);
    expect(await env.DB.prepare("SELECT COUNT(DISTINCT resource_id) AS n FROM audit_event").first()).toEqual({ n: 5 });
    // The same state again never moves on to the sixth task.
    expect(await pull({ body })).toEqual(DUPLICATE);
  });

  it("looks up the first 50 distinct task ids of a payload", async () => {
    const fillers = (count: number) => Array.from({ length: count }, (_, index) => taskId(5_000 + index)).join(" ");
    const last = GITHUB_TASK_CANDIDATES_MAX;
    expect(await pull({ body: `${fillers(last)} ${TASK}` })).toEqual(IGNORED);
    expect(await pull({ body: `${fillers(last - 1)} ${fillers(1).toUpperCase()} ${TASK}` })).toEqual(ATTACHED);
  });
});

describe("replay and order", () => {
  it("answers duplicate for a stored delivery id, whatever it carries, and changes nothing", async () => {
    const deliveryId = crypto.randomUUID();
    await pull({}, { deliveryId });
    for (const payload of [pullPayload(), pullPayload({ number: 8, updatedAt: T3 }), pullPayload({ repo: "acme/renamed" })]) {
      const response = await expectNoWrite(() => deliver("pull_request", payload, { deliveryId: deliveryId.toUpperCase() }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ outcome: "duplicate" });
    }
  });

  it("creates no second row for the same body under a new delivery id, also after the receipt purge", async () => {
    await pull();
    expect(await pull()).toEqual(DUPLICATE);
    await env.DB.prepare("UPDATE integration_receipt SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-31 days')").run();
    await runJobsScheduledTick();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM integration_receipt").first()).toEqual({ n: 0 });
    expect(await pull()).toEqual(DUPLICATE);
    expect(await attachedEvidence()).toHaveLength(1);
  });

  it("does not bring withdrawn evidence back", async () => {
    await pull();
    await withdrawEvidence((await attachedEvidence())[0]?.evidence_id ?? "");
    expect(await pull()).toEqual(DUPLICATE);
  });

  it("stores one of two equal deliveries that arrive together, with the same or different ids", async () => {
    const same = crypto.randomUUID();
    for (const [number, ids] of [
      [1, [same, same]],
      [2, [crypto.randomUUID(), crypto.randomUUID()]],
    ] as const) {
      const before = await everyTable();
      const answers = await Promise.all(
        ids.map(async (deliveryId) => {
          const response = await deliver("pull_request", pullPayload({ number }), { deliveryId });
          expect(response.status).toBe(200);
          return ((await response.json()) as { outcome: string }).outcome;
        }),
      );
      expect(answers.sort()).toEqual(["attached", "duplicate"]);
      const added = addedRows(before, await everyTable());
      expect(Object.fromEntries(Object.entries(added).map(([table, rows]) => [table, rows.length]))).toEqual({
        audit_event: 1,
        integration_receipt: new Set(ids).size,
        task_evidence: 1,
        task_evidence_provenance: 1,
      });
      expect((await attachedEvidence()).filter((row) => row.external_id === `pr:${number}`)).toHaveLength(1);
    }
    // One receipt for the shared id, one each for the two different ids.
    const { results } = await env.DB.prepare("SELECT outcome, attached_count FROM integration_receipt ORDER BY outcome").all();
    expect(results).toEqual([
      { outcome: "attached", attached_count: 1 },
      { outcome: "attached", attached_count: 1 },
      { outcome: "duplicate", attached_count: 0 },
    ]);
  });

  it("stores what the batch wrote when an equal delivery commits first", async () => {
    const first = () => deliver("pull_request", pullPayload());
    expect(await pull({}, { race: beforeBatch(first) })).toEqual(DUPLICATE);
    expect(await attachedEvidence()).toHaveLength(1);
    const { results } = await env.DB.prepare("SELECT outcome, attached_count FROM integration_receipt ORDER BY rowid").all();
    expect(results).toEqual([
      { outcome: "attached", attached_count: 1 },
      { outcome: "duplicate", attached_count: 0 },
    ]);
  });

  it("refuses an older state of the same pull request only", async () => {
    expect(await pull({ number: 1, updatedAt: T3 })).toEqual(ATTACHED);
    expect(await pull({ number: 1, updatedAt: T2, state: "closed" })).toEqual(OUT_OF_ORDER);
    expect(await pull({ number: 2, updatedAt: T1 })).toEqual(ATTACHED);
    expect(await check({ id: 1, headBranch: TASK, completedAt: T1 })).toEqual(ATTACHED);
  });

  it("refuses a state that became older between the read and the write", async () => {
    const newer = () => deliver("pull_request", pullPayload({ updatedAt: T3, state: "closed" }));
    expect(await pull({ updatedAt: T2 }, { race: beforeBatch(newer) })).toEqual(OUT_OF_ORDER);
    expect((await attachedEvidence()).map((row) => row.source_state)).toEqual(["closed"]);
  });

  it("refuses a pending check that finished in the same second between the read and the write", async () => {
    const finished = () => deliver("check_run", checkPayload({ headBranch: TASK, completedAt: T1 }));
    const pending = { headBranch: TASK, status: "in_progress", conclusion: null, completedAt: null };
    expect(await check(pending, { race: beforeBatch(finished) })).toEqual(OUT_OF_ORDER);
    expect((await attachedEvidence()).map((row) => row.source_state)).toEqual(["passed"]);
  });

  it("orders and deduplicates each repository on its own", async () => {
    const mappingId = "aaaaaaaa-0000-4000-8000-000000000003";
    await insertMapping(mappingId, EXEC_PROJECTS.p, "acme/second", director, ["pull_request"]);
    const second = (updatedAt: string) => pull({ repo: "acme/second", updatedAt }, { mappingId });
    expect(await pull({ updatedAt: T2 })).toEqual(ATTACHED);
    expect(await second(T1)).toEqual(ATTACHED);
    expect(await second(T2)).toEqual(ATTACHED);
    expect(await second(T1)).toEqual(DUPLICATE);
  });

  it("orders each task on its own", async () => {
    await insertTask(taskId(2), EXEC_PROJECTS.p);
    expect(await pull({ updatedAt: T3 })).toEqual(ATTACHED);
    expect(await pull({ updatedAt: T2, body: `${TASK} ${taskId(2)}` })).toEqual(ATTACHED);
    expect((await attachedEvidence()).map((row) => [row.task_id, row.source_updated_at])).toEqual([
      [TASK, T3],
      [taskId(2), T2],
    ]);
  });

  it("refuses a pending check at the second it finished, and accepts the finished one after a pending", async () => {
    const at = (id: number, status: string, conclusion: string | null) =>
      check({ id, headBranch: TASK, status, conclusion, startedAt: T1, completedAt: status === "completed" ? T1 : null });
    expect(await at(1, "completed", "success")).toEqual(ATTACHED);
    expect(await at(1, "in_progress", null)).toEqual(OUT_OF_ORDER);
    expect(await at(2, "in_progress", null)).toEqual(ATTACHED);
    expect(await at(2, "completed", "failure")).toEqual(ATTACHED);
  });
});

describe("failure and logs", () => {
  it("rolls the receipt back with everything else when the batch fails, and the redelivery attaches", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const deliveryId = crypto.randomUUID();
    const broken = env.DB.prepare("INSERT INTO audit_event (id) VALUES (NULL)");
    const race = beforeBatch(() => Promise.resolve(), [broken]);
    const response = await expectNoWrite(() => deliver("pull_request", pullPayload(), { deliveryId, race }), race);
    await expectApiError(response, 503, "TEMPORARILY_UNAVAILABLE");
    expect(error.mock.calls).toEqual([[GITHUB_WEBHOOK_LOG_LABEL, response.headers.get("x-request-id"), "failed"]]);
    expect(await pull({}, { deliveryId })).toEqual(ATTACHED);
  });

  it("logs the label, the request id and the outcome only", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const cases: [string, () => Promise<Response>][] = [
      ["attached", () => deliver("pull_request", pullPayload())],
      ["duplicate", () => deliver("pull_request", pullPayload())],
      ["unmapped", () => deliver("pull_request", pullPayload({ repo: "acme/renamed" }))],
      ["ping", () => deliver("ping", { zen: "Synthetic." })],
      ["validation_failed", () => deliver("pull_request", "{")],
      ["bad_signature", () => deliver("pull_request", pullPayload(), { headers: { "X-Hub-Signature-256": null } })],
      ["not_found", () => deliver("pull_request", pullPayload(), { mappingId: UNKNOWN_MAPPING })],
      ["not_configured", () => deliver("pull_request", pullPayload(), { workerEnv: { GITHUB_WEBHOOK_MASTER_SECRET: "" } })],
      ["payload_too_large", () => deliver("pull_request", " ".repeat(GITHUB_WEBHOOK_BODY_MAX_BYTES + 1))],
    ];
    for (const [outcome, send] of cases) {
      spies.forEach((spy) => spy.mockClear());
      const response = await send();
      expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([
        [GITHUB_WEBHOOK_LOG_LABEL, response.headers.get("x-request-id"), outcome],
      ]);
    }
  });
});
