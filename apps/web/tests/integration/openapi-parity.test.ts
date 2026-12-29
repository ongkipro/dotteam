/// <reference types="vite/client" />
import { emptyClientJourneyDraft } from "@dotteam/shared/contracts/client-journey";
import { API_BODY_MAX_BYTES } from "@dotteam/shared/contracts/common";
import { messageHistoryQuerySchema } from "@dotteam/shared/contracts/conversations";
import { GITHUB_WEBHOOK_BODY_MAX_BYTES } from "@dotteam/shared/contracts/github-evidence";
import { DRY_RUN_ROUTES, PAT_SCOPES, type PatScope, type PatTransportScope } from "@dotteam/shared/contracts/integrations";
import { SEARCH_TYPES } from "@dotteam/shared/contracts/search";
import { toWibCalendarDate } from "@dotteam/shared";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/client/validators/cf-worker";
import { env } from "cloudflare:workers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import openapiText from "../../../../docs/openapi.json?raw";
import { API_HEALTH_PATH } from "../../worker/health";
import { GITHUB_WEBHOOK_BASE_PATH } from "../../worker/github-webhook";
import { MCP_BASE_PATH } from "../../worker/mcp";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { publishDraft, readJourney, saveDraft } from "../helpers/client-leakage-fixture";
import { COORD_USERS } from "../helpers/coordination-fixture";
import { resetClientJourneyTables } from "../helpers/db-client-journey-reset";
import { resetConversationTables } from "../helpers/db-conversation-reset";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { syntheticPng } from "../helpers/files-fixtures";
import {
  callWorker,
  deliverGithub,
  githubPullPayload,
  githubSignature,
  mcpMessage,
  OPERATION_ROUTES,
  ROOT_ROUTES,
  type WorkerRequest,
} from "../helpers/integrations-security-fixture";
import {
  ABSENT_TARGETS,
  isolationApi,
  resetIsolationRows,
  setIsolationMemberStatus,
  setupIsolationFixture,
  type IsolationFixture,
} from "../helpers/isolation-fixture";
import { UNFINISHED_ROUTES } from "../helpers/isolation-process-apps";
import { ISOLATION_ROUTES, isolationRouteKey } from "../helpers/isolation-routes";
import { fillRateWindow } from "../helpers/db-mutation-conversation-fixture";
import { seedIsolationRooms } from "../helpers/isolation-routes-conversations";
import { insertPat } from "../helpers/pat-fixture";
import { publicWorkerEnv } from "../helpers/public-journey-fixture";

// TASK-132 parity of `docs/openapi.json` with the running Worker (AC-INT-06).
// The unit suites compare route names, scopes and the committed bytes; here
// every documented operation is really called, and every status it documents is
// really produced and checked against its schema, with an unknown field at any
// depth refused. All lists come from the document and the Worker's root app, so
// a new route, operation or status without a case here fails.

type Schema = Record<string, unknown>;
interface DocumentedResponse {
  $ref?: string;
  headers?: Record<string, unknown>;
  content?: Record<string, { schema?: Schema }>;
}
interface Parameter {
  $ref?: string;
  name?: string;
  in?: string;
  required?: boolean;
  schema?: Schema;
}
interface Operation {
  security: Record<string, string[]>[];
  parameters?: Parameter[];
  requestBody?: object;
  responses: Record<string, DocumentedResponse>;
  "x-dotteam-pat-scope"?: PatScope | "any";
  "x-dotteam-pat-transports"?: PatTransportScope[];
}
const openapi = JSON.parse(openapiText) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema>; responses: Record<string, DocumentedResponse>; parameters: Record<string, Parameter> };
};

const WEBHOOK = "POST /api/webhooks/github/:mappingId";
const MCP = "POST /mcp";
const PAGE = "GET /p/:token";
const MEDIA = "GET /p/:token/assets/:assetId";

/** Documented operations by the Worker's own `METHOD /path/:param`. */
const OPERATIONS: ReadonlyMap<string, Operation> = new Map(
  Object.entries(openapi.paths).flatMap(([path, item]) =>
    Object.entries(item).map(([method, operation]) => [`${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ":$1")}`, operation] as const),
  ),
);
const operationOf = (route: string): Operation => {
  const operation = OPERATIONS.get(route);
  if (operation === undefined) throw new Error(`${route} is not documented`);
  return operation;
};
/** Mounted routes whose handler is not written yet have only their gate and the neutral `404` (TASK-137). */
const isFinished = (route: string) => !UNFINISHED_ROUTES.has(route);
const documenting = (status: number) => [...OPERATIONS.keys()].filter((route) => String(status) in operationOf(route).responses);
const CATALOGUE = new Map(ISOLATION_ROUTES.map((entry) => [isolationRouteKey(entry), entry]));
const accepts = (route: string, scheme: string) => operationOf(route).security.some((entry) => scheme in entry);
const takesParameter = (route: string, name: string) =>
  (operationOf(route).parameters ?? []).some((parameter) => parameter.name === name || parameter.$ref?.endsWith(`/${name}`));

// --- Schema checks ----------------------------------------------------------

const REFERENCE = "#/components/schemas/";
const schemaEngine = new CfWorkerJsonSchemaValidator();
type Validate = (body: unknown) => string | null;
const validators = new Map<string, Validate>();

/** Component names `node` needs, through other components too. */
function referencedSchemas(node: unknown, found = new Set<string>()): Set<string> {
  if (typeof node !== "object" || node === null) return found;
  const { $ref } = node as { $ref?: unknown };
  if (typeof $ref === "string") {
    const name = $ref.slice(REFERENCE.length);
    if (!found.has(name)) {
      found.add(name);
      referencedSchemas(openapi.components.schemas[name], found);
    }
  }
  for (const child of Object.values(node)) referencedSchemas(child, found);
  return found;
}

/** The validator of one documented schema: `null` for a valid body, otherwise what is wrong. */
function validatorOf(schema: Schema): Validate {
  const key = JSON.stringify(schema);
  let validate = validators.get(key);
  if (validate === undefined) {
    const $defs = Object.fromEntries([...referencedSchemas(schema)].map((name) => [name, openapi.components.schemas[name]]));
    const standalone = JSON.parse(JSON.stringify({ ...schema, $defs }).replaceAll(`"${REFERENCE}`, '"#/$defs/')) as Schema;
    const run = schemaEngine.getValidator(standalone);
    validate = (body) => {
      const result = run(body);
      return result.valid ? null : result.errorMessage;
    };
    validators.set(key, validate);
  }
  return validate;
}

/** `body` with an unknown field added to one object, for each object in it; `fieldErrors` is a map by design. */
function withUnknownField(body: unknown, at = "$"): { at: string; body: unknown }[] {
  if (typeof body !== "object" || body === null) return [];
  if (Array.isArray(body)) {
    return body.flatMap((item, index) =>
      withUnknownField(item, `${at}[${index}]`).map((changed) => ({ at: changed.at, body: body.with(index, changed.body) as unknown })),
    );
  }
  return [
    { at, body: { ...body, unknownField: "x" } },
    ...Object.entries(body).flatMap(([name, value]) =>
      name === "fieldErrors"
        ? []
        : withUnknownField(value, `${at}.${name}`).map((changed) => ({ at: changed.at, body: { ...body, [name]: changed.body } })),
    ),
  ];
}

/** The documented envelope of a JSON-RPC message, the only open body beside `FieldErrors`. */
const isJsonRpc = (schema: Schema) => JSON.stringify(schema) === '{"type":"object","properties":{"jsonrpc":{"const":"2.0"}},"required":["jsonrpc"]}';

/** The places in `body` whose lists are all empty, at any depth. */
function emptyLists(body: unknown): string[] {
  const empty = new Set<string>();
  const filled = new Set<string>();
  const visit = (node: unknown, at: string): void => {
    if (typeof node !== "object" || node === null) return;
    if (!Array.isArray(node)) return Object.entries(node).forEach(([name, value]) => visit(value, `${at}.${name}`));
    (node.length === 0 ? empty : filled).add(at);
    node.forEach((item) => visit(item, `${at}[]`));
  };
  visit(body, "$");
  return [...empty].filter((at) => !filled.has(at)).sort();
}

/** What differs between a real response and the documented one of its status; empty when they agree. */
async function mismatches(route: string, response: Response, expectedStatus: number): Promise<string[]> {
  const text = await response.text();
  const say = (problem: string) => `${route} ${response.status}: ${problem}`;
  if (response.status !== expectedStatus) return [say(`expected ${expectedStatus}: ${text.slice(0, 300)}`)];
  const entry = operationOf(route).responses[String(expectedStatus)];
  if (entry === undefined) return [say("undocumented status")];
  const documented = entry.$ref === undefined ? entry : openapi.components.responses[entry.$ref.replace("#/components/responses/", "")];
  const problems: string[] = [];
  if (route !== `GET ${API_HEALTH_PATH}` && response.headers.get("X-Request-Id") === null) problems.push(say("no X-Request-Id"));
  const type = (response.headers.get("Content-Type") ?? "").split(";")[0]!.trim();
  const { content } = documented ?? {};
  if (content === undefined) return text === "" ? problems : [...problems, say("an undocumented body")];
  if (!(type in content)) return [...problems, say(`undocumented content type ${type}`)];
  const schema = content[type]?.schema;
  if (type !== "application/json") return text === "" ? [...problems, say("an empty body")] : problems;
  if (schema === undefined) return [...problems, say("no documented schema")];
  const validate = validatorOf(schema);
  const body: unknown = JSON.parse(text);
  const error = validate(body);
  if (error !== null) return [...problems, say(`${error} in ${text.slice(0, 300)}`)];
  // JSON-RPC messages belong to the protocol; only their envelope is documented.
  if (isJsonRpc(schema)) return problems;
  return [...problems, ...withUnknownField(body).filter((changed) => validate(changed.body) === null).map(({ at }) => say(`takes an unknown field at ${at}`))];
}

// --- Requests ---------------------------------------------------------------

type Persona = "owner" | "deliveryDirector" | "dualStaff";
type Prepared = Pick<WorkerRequest, "headers" | "body"> & { path?: string };
interface Case {
  as?: Persona;
  /** Sets the state up and names what differs from the catalogued request. */
  prepare?: () => Prepared | Promise<Prepared>;
}

const MAPPING_ID = "aaaaaaaa-0000-4000-8000-000000000132";
const REPO = "synthetic-org/parity";
const TASK_UUID = "bbbbbbbb-0000-4000-8000-000000000132";
/** The seeded shared update is this person's; only they may edit it. */
const UPDATE_AUTHOR: Persona = "deliveryDirector";

let fixture: IsolationFixture;
const sql = (text: string, ...values: unknown[]) =>
  env.DB.prepare(text)
    .bind(...values)
    .run();
const project = () => `/api/v1/projects/${fixture.shared.projectId}`;

/** A successful write as the owner, to prepare another request. */
async function ownerWrite<Body>(method: "POST" | "PUT", path: string, body: unknown): Promise<Body> {
  const response = await isolationApi(fixture.owner, method, path, body);
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  return JSON.parse(text) as Body;
}

const insertMapping = () =>
  sql(
    `INSERT INTO github_repo_mapping (id, project_id, repo_full_name, allowed_events_json, created_by_user_id)
     VALUES (?, ?, ?, '["pull_request","check_run"]', ?)`,
    MAPPING_ID,
    fixture.shared.projectId,
    REPO,
    fixture.owner.userId,
  );

async function saveReadyDraft(): Promise<void> {
  await saveDraft(
    { leader: fixture.owner, projectId: fixture.shared.projectId },
    {
      ...emptyClientJourneyDraft(),
      headline: "Synthetic headline",
      objective: "Synthetic objective",
      riskNote: "Synthetic risk",
      latestUpdate: { summary: "Synthetic summary", details: "Synthetic details" },
      nextAction: { owner: "client", text: "Synthetic action", dueDate: "2099-01-02" },
      contact: { name: "Synthetic contact", channel: "contact@example.test" },
      milestones: [{ milestoneId: fixture.shared.milestoneId, publicTitle: "Synthetic milestone", visible: true }],
      deliverables: [
        { kind: "file", fileRevisionId: fixture.shared.revisionId, title: "Synthetic image", altText: "Synthetic" },
        { kind: "link", url: "https://example.test/page", title: "Synthetic link" },
      ],
    },
  );
}

async function publish() {
  await saveReadyDraft();
  const leader = { leader: fixture.owner, projectId: fixture.shared.projectId };
  const publication = await publishDraft(leader);
  const { draftVersion } = await readJourney(leader);
  return { path: `${project()}/client/publications/${publication.id}`, expectedVersion: draftVersion, publication };
}

const approvalOf = ({ publishedAt }: { publishedAt: string }, expectedVersion: unknown) => ({
  expectedVersion,
  approverName: "Synthetic",
  channel: "email",
  evidenceReference: "Synthetic",
  // The server compares calendar dates in WIB, so a UTC date fails before 07:00 WIB.
  approvedOn: toWibCalendarDate(publishedAt),
});

const createLink = () =>
  ownerWrite<{ link: { id: string; version: number }; token: string }>("POST", `${project()}/share-links`, { label: "Synthetic link" });

async function publishedLink(): Promise<{ token: string; imageId: string }> {
  const { publication } = await publish();
  const { token } = await createLink();
  const image = publication.deliverables.find(({ kind }) => kind === "image");
  if (image === undefined) throw new Error("no published image");
  return { token, imageId: image.assetId };
}

/** One row at least for every list a read returns, nested lists too. */
async function populate(): Promise<Prepared> {
  const { shared, owner, deliveryDirector } = fixture;
  await ownerWrite("POST", `${project()}/health/override`, { health: "at_risk", reason: "Synthetic", expectedVersion: 1 });
  const insertTask = (id: string, status: string) =>
    sql(
      "INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, created_by_user_id) VALUES (?, ?, 'Parity', 'parity', ?, ?, ?)",
      id,
      shared.projectId,
      status,
      owner.userId,
      owner.userId,
    );
  const insertDone = (id: string, at: string) =>
    sql(
      `INSERT INTO task_activity (id, task_id, project_id, actor_user_id, kind, from_status, to_status, created_at)
       VALUES (?, 'parity-done', ?, ?, 'status_changed', 'in_review', 'done', ${at})`,
      id,
      shared.projectId,
      owner.userId,
    );
  await insertTask("parity-successor", "ready");
  await insertTask("parity-done", "done");
  // One in the catalogued suggestion period, one today for the check-in.
  await insertDone("parity-done-then", "'2026-11-25T03:00:00Z'");
  await insertDone("parity-done-today", "strftime('%Y-%m-%dT%H:%M:%SZ', 'now')");
  await ownerWrite("POST", "/api/v1/tasks/parity-successor/dependencies", { predecessorTaskId: shared.taskId, expectedVersion: 1 });
  await sql("INSERT INTO milestone_task (milestone_id, task_id) VALUES (?, 'parity-successor')", shared.milestoneId);
  await sql("INSERT INTO handover_task (handover_id, task_id) VALUES (?, 'parity-successor')", shared.handoverId);
  await sql("INSERT INTO project_update_task (project_update_id, task_id) VALUES (?, 'parity-done')", shared.updateId);
  const edited = await isolationApi(deliveryDirector, "PATCH", `/api/v1/updates/${shared.updateId}`, { summary: "Parity summary", expectedVersion: 1 });
  expect(edited.status, await edited.text()).toBe(200);
  for (const parent of [`/api/v1/tasks/${shared.taskId}`, `/api/v1/updates/${shared.updateId}`]) {
    const { comment } = await ownerWrite<{ comment: { id: string } }>("POST", `${parent}/comments`, {
      body: "Synthetic comment",
      mentionUserIds: [deliveryDirector.userId],
    });
    await ownerWrite("POST", `${parent}/comments`, {
      body: "Synthetic reply",
      replyToCommentId: comment.id,
      mentionUserIds: [deliveryDirector.userId],
    });
  }
  const { path, expectedVersion, publication } = await publish();
  await ownerWrite("POST", `${path}/approvals`, approvalOf(publication, expectedVersion));
  await createLink();
  await insertMapping();
  expect((await deliverGithub(MAPPING_ID, "pull_request", githubPullPayload({ repo: REPO, body: "no task" }))).status).toBe(200);
  await insertPat({ userId: COORD_USERS.dualStaff });
  await sql(
    `INSERT INTO invitation (id, token_hash, email, role, invited_by_user_id, expires_at, last_mutation_id)
     VALUES ('parity-invitation', ?, 'invitee@example.test', 'staff', ?, '2099-01-01T00:00:00Z', 'parity-mutation')`,
    "c".repeat(64),
    fixture.owner.userId,
  );
  await ownerWrite("POST", "/api/v1/jobs/outbox_dispatch/run", {});
  return {};
}

/** The discussion of the Shared project with one message that mentions a person. */
async function seedRooms(): Promise<Prepared> {
  await seedIsolationRooms(fixture.owner.userId);
  await sql("INSERT INTO message_mention (message_id, user_id) SELECT id, ? FROM message", COORD_USERS.dualStaff);
  return {};
}

/** The discussions, with a task made from the Shared message and the owner's save of it. */
async function seedBridge(): Promise<Prepared> {
  await seedRooms();
  const messageId = `iso-message-${fixture.shared.projectId}`;
  await sql("INSERT INTO message_task_source (task_id, message_id) VALUES (?, ?)", fixture.shared.taskId, messageId);
  await sql("INSERT INTO message_save (actor_id, message_id) VALUES (?, ?)", fixture.owner.userId, messageId);
  return {};
}

/** The channel of a command, which no discussion takes. */
async function seedChannel(): Promise<string> {
  await sql(
    "INSERT INTO conversation (id, kind, team_id, name, name_normalized, created_by_user_id) VALUES ('parity-channel', 'team', ?, 'Parity', 'parity', ?)",
    fixture.shared.teamId,
    fixture.owner.userId,
  );
  return "/api/v1/conversations/parity-channel";
}

const reasoned = { expectedVersion: 1, reason: "Synthetic reason" };
const handoverCommand = (command: string, body: object) =>
  ownerWrite<{ version: number }>("POST", `/api/v1/handovers/${fixture.shared.handoverId}/${command}`, body);
const signedDelivery = async (body: string): Promise<Prepared> => ({
  path: `${GITHUB_WEBHOOK_BASE_PATH}/${MAPPING_ID}`,
  body,
  headers: {
    "X-GitHub-Event": "pull_request",
    "X-GitHub-Delivery": crypto.randomUUID(),
    "X-Hub-Signature-256": await githubSignature(MAPPING_ID, body),
  },
});

/** How each operation succeeds when its catalogued request as the owner is not enough. */
const CASES: Readonly<Record<string, Case>> = {
  "POST /api/v1/files": { prepare: () => ({ path: "/api/v1/files?filename=parity.png", body: syntheticPng() }) },
  "POST /api/v1/files/:fileId/revisions": {
    prepare: () => ({ path: `/api/v1/files/${fixture.shared.fileId}/revisions?filename=parity.png`, body: syntheticPng() }),
  },
  "POST /api/v1/projects": {
    prepare: () => ({
      body: { name: "Parity project", brief: "Synthetic", teamIds: [fixture.shared.teamId], ownerUserId: COORD_USERS.deliveryDirector },
    }),
  },
  "PUT /api/v1/projects/:projectId/owner": { prepare: () => ({ body: { ownerUserId: COORD_USERS.designCto, expectedVersion: 1 } }) },
  "POST /api/v1/teams": { prepare: () => ({ body: { name: "Parity team" } }) },
  "POST /api/v1/teams/:teamId/members": { prepare: () => ({ body: { userId: COORD_USERS.opsStaff, expectedVersion: 1 } }) },
  "PUT /api/v1/members/:userId/role": { prepare: () => ({ body: { role: "cto", expectedVersion: 1 } }) },
  "POST /api/v1/members/:userId/reinstate": {
    prepare: async () => {
      await setIsolationMemberStatus(fixture.shared.userId, "suspended");
      return {};
    },
  },
  "PUT /api/v1/tasks/:taskId/assignee": { prepare: () => ({ body: { assigneeUserId: COORD_USERS.deliveryStaff, expectedVersion: 1 } }) },
  "POST /api/v1/tasks/:taskId/transitions": { as: "dualStaff" },
  "POST /api/v1/tasks/:taskId/dependencies": {
    prepare: async () => {
      await sql("DELETE FROM task_dependency");
      return {};
    },
  },
  "POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept": {
    prepare: async () => {
      await sql(
        `INSERT INTO task_evidence_provenance (id, task_evidence_id, task_id, provider, repo_full_name, external_id, event_type,
           source_actor, source_state, source_updated_at, delivery_id)
         VALUES ('parity-provenance', ?, ?, 'github', ?, 'pr:7', 'pull_request', 'octo-dev', 'open', '2026-12-20T10:00:00Z', 'parity-delivery')`,
        fixture.shared.evidenceId,
        fixture.shared.taskId,
        REPO,
      );
      return {};
    },
  },
  "POST /api/v1/comments/:commentId/assign": {
    prepare: async () => {
      await sql("DELETE FROM comment_assignment");
      return {};
    },
  },
  "POST /api/v1/comments/:commentId/assignment/reopen": {
    prepare: async () => {
      const { version } = await ownerWrite<{ version: number }>("POST", `/api/v1/comments/${fixture.shared.commentId}/assignment/resolve`, {
        expectedVersion: 1,
      });
      return { body: { ...reasoned, expectedVersion: version } };
    },
  },
  "PATCH /api/v1/updates/:updateId": { as: UPDATE_AUTHOR },
  "POST /api/v1/updates/:updateId/post": {
    prepare: async () => {
      const { update } = await ownerWrite<{ update: { id: string } }>("POST", `${project()}/updates`, {
        periodStart: "2026-11-23",
        periodEnd: "2026-11-29",
        summary: "Parity update",
      });
      return { path: `/api/v1/updates/${update.id}/post` };
    },
  },
  "GET /api/v1/tasks/:taskId/activity": {
    prepare: async () => {
      await ownerWrite("POST", `/api/v1/tasks/${fixture.shared.taskId}/checklist`, { label: "Synthetic step" });
      return {};
    },
  },
  "GET /api/v1/members/:userId/owned-projects": {
    prepare: async () => {
      await sql("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.deliveryDirector, fixture.shared.projectId);
      return { path: `/api/v1/members/${COORD_USERS.deliveryDirector}/owned-projects` };
    },
  },
  "GET /api/v1/conversations": { prepare: seedRooms },
  "GET /api/v1/conversations/:conversationId": { prepare: seedRooms },
  "GET /api/v1/conversations/:conversationId/messages": { prepare: seedBridge },
  "GET /api/v1/messages/saved": { prepare: seedBridge },
  "PUT /api/v1/messages/:messageId/save": { prepare: seedRooms },
  "GET /api/v1/projects/:projectId/task-audience": { prepare: seedRooms },
  "GET /api/v1/tasks/:taskId/source": { prepare: seedBridge },
  "POST /api/v1/conversations/:conversationId/messages": { prepare: seedRooms },
  "POST /api/v1/conversations/:conversationId/read": { prepare: seedRooms },
  "POST /api/v1/messages/:rootId/read": { prepare: seedRooms },
  "POST /api/v1/messages/:rootId/subscription": { prepare: seedRooms },
  "PATCH /api/v1/conversations/:conversationId": { prepare: async () => ({ path: await seedChannel() }) },
  "POST /api/v1/conversations/:conversationId/archive": { prepare: async () => ({ path: `${await seedChannel()}/archive` }) },
  "GET /api/v1/inbox": { as: "dualStaff" },
  "POST /api/v1/inbox/:notificationId/read": { as: "dualStaff" },
  "POST /api/v1/projects/:projectId/period-kpis": {
    prepare: async () => {
      await sql("UPDATE project SET reporting_mode = 'retainer' WHERE id = ?", fixture.shared.projectId);
      return {};
    },
  },
  "PATCH /api/v1/handovers/:handoverId": {
    prepare: async () => {
      const { version } = await handoverCommand("request-changes", reasoned);
      return { body: { title: "Parity handover", expectedVersion: version } };
    },
  },
  "POST /api/v1/handovers/:handoverId/offer": {
    prepare: async () => {
      const { version } = await handoverCommand("request-changes", reasoned);
      return { body: { expectedVersion: version } };
    },
  },
  "POST /api/v1/handovers/:handoverId/close": {
    prepare: async () => {
      const { version } = await handoverCommand("acknowledge", { expectedVersion: 1 });
      return { body: { expectedVersion: version } };
    },
  },
  "POST /api/v1/projects/:projectId/client/publications": {
    prepare: async () => {
      await saveReadyDraft();
      const preview = await isolationApi(fixture.owner, "GET", `${project()}/client/preview`);
      const { draftVersion, sourceSignature } = await preview.json<{ draftVersion: number; sourceSignature: string }>();
      return { body: { expectedVersion: draftVersion, expectedSourceSignature: sourceSignature } };
    },
  },
  "POST /api/v1/projects/:projectId/client/publications/:publicationId/withdraw": {
    prepare: async () => {
      const { path, expectedVersion } = await publish();
      return { path: `${path}/withdraw`, body: { ...reasoned, expectedVersion } };
    },
  },
  "POST /api/v1/projects/:projectId/client/publications/:publicationId/assets/:assetId/withdraw": {
    prepare: async () => {
      const { path, expectedVersion, publication } = await publish();
      return { path: `${path}/assets/${publication.deliverables[0]?.assetId}/withdraw`, body: { ...reasoned, expectedVersion } };
    },
  },
  "POST /api/v1/projects/:projectId/client/publications/:publicationId/approvals": {
    prepare: async () => {
      const { path, expectedVersion, publication } = await publish();
      return { path: `${path}/approvals`, body: approvalOf(publication, expectedVersion) };
    },
  },
  "POST /api/v1/projects/:projectId/share-links/:linkId/revoke": {
    prepare: async () => {
      const { link } = await createLink();
      return { path: `${project()}/share-links/${link.id}/revoke`, body: { ...reasoned, expectedVersion: link.version } };
    },
  },
  "POST /api/v1/projects/:projectId/archive": {
    prepare: async () => {
      await sql("UPDATE project SET lifecycle = 'completed' WHERE id = ?", fixture.shared.projectId);
      return {};
    },
  },
  "POST /api/v1/projects/:projectId/unarchive": {
    prepare: async () => {
      await sql(
        "UPDATE project SET lifecycle = 'completed', archived_at = '2026-12-01T00:00:00Z', archived_by_user_id = ? WHERE id = ?",
        fixture.owner.userId,
        fixture.shared.projectId,
      );
      return {};
    },
  },
  "POST /api/v1/integrations/tokens/:tokenId/revoke": {
    prepare: async () => ({ path: `/api/v1/integrations/tokens/${(await insertPat({ userId: COORD_USERS.dualStaff })).id}/revoke` }),
  },
  "POST /api/v1/integrations/github-mappings/:mappingId/revoke": {
    prepare: async () => {
      await insertMapping();
      return { path: `/api/v1/integrations/github-mappings/${MAPPING_ID}/revoke` };
    },
  },
  "POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret": {
    prepare: async () => {
      await insertMapping();
      return { path: `/api/v1/integrations/github-mappings/${MAPPING_ID}/reveal-secret` };
    },
  },
  [WEBHOOK]: {
    prepare: async () => {
      await insertMapping();
      return signedDelivery(JSON.stringify(githubPullPayload({ repo: REPO, body: "no task" })));
    },
  },
  [MCP]: { prepare: () => ({ path: MCP_BASE_PATH, ...mcpMessage("tools/list") }) },
  [`GET ${API_HEALTH_PATH}`]: { prepare: () => ({ path: API_HEALTH_PATH }) },
  [PAGE]: { prepare: async () => ({ path: `/p/${(await publishedLink()).token}` }) },
  [MEDIA]: {
    prepare: async () => {
      const { token, imageId } = await publishedLink();
      return { path: `/p/${token}/assets/${imageId}` };
    },
  },
};

/** The request of `route` that succeeds; a read without a case of its own finds every list filled. */
async function successRequest(route: string): Promise<{ path: string } & WorkerRequest> {
  const entry = CATALOGUE.get(route);
  const own = entry?.success && { as: entry.success.as, prepare: () => entry.success?.prepare?.(fixture.shared) ?? {} };
  const known: Case = CASES[route] ?? own ?? (route.startsWith("GET ") ? { prepare: populate } : {});
  const prepared: Prepared = (await known.prepare?.()) ?? {};
  const path = prepared.path ?? entry?.path(fixture.shared);
  if (path === undefined) throw new Error(`${route} has no request`);
  const method = route.split(" ")[0]!;
  const body = "body" in prepared ? prepared.body : method === "GET" ? undefined : (entry?.body?.(fixture.shared) ?? {});
  const headers = { ...(await credentialOf(route, known.as ?? "owner")), ...commandHeaders(route, body), ...prepared.headers };
  return { path, method, headers, body };
}

/** The documented credential of `route` for `persona`. */
async function credentialOf(route: string, persona: Persona): Promise<Record<string, string>> {
  if (accepts(route, "sessionCookie")) {
    return { Cookie: fixture[persona].cookie, ...(route.startsWith("GET ") ? {} : { Origin: AUTH_ORIGIN }) };
  }
  return accepts(route, "bearerAuth") ? bearer((await insertPat({ userId: fixture[persona].userId, transportScope: "mcp" })).token) : {};
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const commandHeaders = (route: string, body: unknown): Record<string, string> => ({
  ...(route.startsWith("GET ") ? {} : { "Content-Type": "application/json" }),
  ...(takesParameter(route, "IdempotencyKey") ? { "Idempotency-Key": `parity-${crypto.randomUUID()}` } : {}),
  ...(body instanceof Uint8Array ? { "Content-Length": String(body.byteLength) } : {}),
});

/** The catalogued request of `route` without a credential, for refusals that never reach its handler. */
function plainRequest(route: string, targets = fixture.shared): { path: string } & WorkerRequest {
  const [method, pattern = ""] = route.split(" ");
  const token = "A".repeat(43);
  const path =
    CATALOGUE.get(route)?.path(targets) ??
    pattern.replace(":mappingId", MAPPING_ID).replace(":token", token).replace(":assetId", "parityAbsentAsset0001");
  const body = method === "GET" ? undefined : route === MCP ? mcpMessage("tools/list").body : (CATALOGUE.get(route)?.body?.(targets) ?? {});
  return { path, method, headers: { ...commandHeaders(route, body), ...(route === MCP ? mcpMessage("tools/list").headers : {}) }, body };
}

async function reset(): Promise<void> {
  await resetConversationTables();
  await resetClientJourneyTables();
  await resetIntegrationTables();
  await resetIsolationRows(fixture);
  // States the isolation reset does not know.
  await sql("UPDATE file_object SET deleted_at = NULL, deleted_by_user_id = NULL");
  await sql("UPDATE project SET archived_at = NULL, archived_by_user_id = NULL, owner_user_id = ? WHERE id = ?", fixture.owner.userId, fixture.shared.projectId);
}

beforeAll(async () => {
  await resetClientJourneyTables();
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
}, 60_000);

beforeEach(async () => {
  await reset();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await resetClientJourneyTables();
  await resetIntegrationTables();
});

// --- Tests ------------------------------------------------------------------

describe("routes", () => {
  it("are documented exactly as the Worker's root app registers them", () => {
    // `/mcp` takes every method, and the protocol library refuses all but POST (below).
    expect(OPERATION_ROUTES).toContain("ALL /mcp");
    expect([...OPERATIONS.keys()].sort()).toEqual(OPERATION_ROUTES.map((route) => (route === "ALL /mcp" ? MCP : route)).sort());
    expect(ROOT_ROUTES.length).toBeGreaterThan(OPERATION_ROUTES.length);
  });

  it.each(["GET", "PUT", "PATCH", "DELETE"])("serve no undocumented %s on /mcp", async (method) => {
    const { token } = await insertPat({ userId: fixture.owner.userId, transportScope: "mcp" });
    const response = await callWorker(MCP_BASE_PATH, { method, headers: { ...mcpMessage("tools/list").headers, ...bearer(token) } });
    expect(response.status, await response.clone().text()).toBe(405);
  });

  it("have no case for an operation that is gone", () => {
    expect(Object.keys(CASES).filter((route) => !OPERATIONS.has(route))).toEqual([]);
  });
});

describe("schemas", () => {
  /** Every object schema under `node` that takes unknown fields, also a nullable one and one without a `type`. */
  const openObjects = (node: unknown, at: string): string[] => {
    if (typeof node !== "object" || node === null) return [];
    const { type, properties, additionalProperties, allOf } = node as Schema & { allOf?: Schema[] };
    const isObject = [type].flat().includes("object") || (type === undefined && typeof properties === "object");
    // One closed part closes the whole `allOf` for the properties beside it.
    const target = (part: Schema) => (typeof part.$ref === "string" ? openapi.components.schemas[part.$ref.slice(REFERENCE.length)] : part);
    const closedByPart = (allOf ?? []).some((part) => target(part)?.additionalProperties === false);
    return [
      ...(isObject && additionalProperties !== false ? [at] : []),
      ...Object.entries(node).flatMap(([key, child]) =>
        key === "allOf" && closedByPart
          ? (child as Schema[]).flatMap((part, index) => openObjects(part.properties === undefined ? part : { ...part, additionalProperties: false }, `${at}/allOf/${index}`))
          : openObjects(child, `${at}/${key}`),
      ),
    ];
  };

  it("refuse unknown fields in every documented JSON object", () => {
    const open = [
      ...Object.entries(openapi.components.schemas).flatMap(([name, schema]) => openObjects(schema, name)),
      ...Object.entries(openapi.components.responses).flatMap(([name, response]) => openObjects(response, name)),
      ...[...OPERATIONS].flatMap(([route, operation]) => openObjects(operation, route)),
    ];
    const jsonRpc = ["requestBody", "responses/200", "responses/400", "responses/413"];
    const body = "content/application/json/schema";
    // Messages by field name, the protocol's own messages, and what GitHub sends.
    expect(open.sort()).toEqual(["FieldErrors", ...jsonRpc.map((place) => `${MCP}/${place}/${body}`), `${WEBHOOK}/requestBody/${body}`].sort());
  });

  it("are found open when nullable, when without a type and when inside a list or a combination", () => {
    const properties = { a: { type: "string" } };
    expect(openObjects({ type: ["object", "null"], properties }, "x")).toEqual(["x"]);
    expect(openObjects({ properties }, "x")).toEqual(["x"]);
    expect(openObjects({ type: "array", items: { anyOf: [{ properties }, { type: "null" }] } }, "x")).toEqual(["x/items/anyOf/0"]);
    expect(openObjects({ allOf: [{ properties }, { properties }] }, "x")).toEqual(["x/allOf/0", "x/allOf/1"]);
    expect(openObjects({ allOf: [{ $ref: `${REFERENCE}ApiErrorBody` }, { properties }] }, "x")).toEqual([]);
    expect(openObjects({ type: ["object", "null"], properties, additionalProperties: false }, "x")).toEqual([]);
  });

  it("are really applied: a missing, a wrong and an unknown field each fail", async () => {
    const answer = (body: unknown) => Response.json(body, { headers: { "X-Request-Id": "synthetic" } });
    const route = "GET /api/v1/inbox/unread-count";
    const real = await (await isolationApi(fixture.owner, "GET", "/api/v1/inbox/unread-count")).json<Schema>();
    expect(await mismatches(route, answer(real), 200)).toEqual([]);
    const [field = ""] = Object.keys(real).filter((name) => name !== "ok");
    for (const wrong of [{ ok: true }, { ...real, [field]: "1" }, { ...real, extra: 1 }]) {
      expect(await mismatches(route, answer(wrong), 200)).toHaveLength(1);
    }
    expect(withUnknownField({ a: [{ b: {} }] }).map(({ at }) => at)).toEqual(["$", "$.a[0]", "$.a[0].b"]);
  });
});

it("bounds a message window as the contract does", () => {
  const { parameters = [] } = operationOf("GET /api/v1/conversations/:conversationId/messages");
  const query = parameters.filter((parameter) => parameter.in === "query");
  expect(query.map(({ name }) => name).sort()).toEqual(Object.keys(messageHistoryQuerySchema.shape).sort());
  const limit = query.find(({ name }) => name === "limit")?.schema as Schema;
  expect(limit).toEqual({ type: "integer", minimum: 1, maximum: 50, default: 30 });
  const accepts = (value: number) => schemaEngine.getValidator(limit)(value).valid;
  for (const value of [0, 1, 50, 51, 99]) {
    expect(accepts(value), String(value)).toBe(messageHistoryQuerySchema.safeParse({ limit: String(value) }).success);
  }
  expect(messageHistoryQuerySchema.parse({}).limit).toBe(limit.default);
});

it("the capabilities answer 200 while every feature is off, and 404 only on another host", async () => {
  const route = "GET /api/v1/conversations/capabilities";
  const { path, ...request } = plainRequest(route);
  const headers = { Cookie: fixture.owner.cookie };
  const off = { ...env, HYBRID_MESSAGES: "" };
  expect(await mismatches(route, await callWorker(path, { ...request, headers, workerEnv: off }), 200)).toEqual([]);
  const elsewhere = await callWorker(path, { ...request, headers, origin: "https://other.example.test" });
  expect(await mismatches(route, elsewhere, 404)).toEqual([]);
});

describe("success", () => {
  it.each([...OPERATIONS.keys()].filter(isFinished))("%s answers what it documents", async (route) => {
    const { path, ...request } = await successRequest(route);
    const response = await callWorker(path, request);
    const copy = response.clone();
    // The lowest documented success is 200 only for a dry run on a create.
    const documented = Object.keys(operationOf(route).responses).map(Number).filter((status) => status < 300);
    const status = documented.includes(201) ? 201 : 200;
    expect(await mismatches(route, response, status)).toEqual([]);
    if (request.method === "GET" && copy.headers.get("Content-Type")?.includes("json")) {
      expect(emptyLists(await copy.json()), "an empty list proves no item schema").toEqual([]);
    }
  });

  it("a route whose handler is not written yet answers the documented 404 to the request it documents", async () => {
    const wrong: string[] = [];
    for (const route of [...OPERATIONS.keys()].filter((key) => !isFinished(key))) {
      const { path, ...request } = plainRequest(route);
      const { requestBody } = operationOf(route) as { requestBody?: { content: Record<string, { schema: Schema }> } };
      const schema = requestBody?.content["application/json"]?.schema;
      const invalid = schema === undefined ? null : validatorOf(schema)(request.body);
      if (invalid !== null) wrong.push(`${route} is catalogued with a wrong body: ${invalid}`);
      const headers = { ...request.headers, ...(await credentialOf(route, "owner")) };
      wrong.push(...(await mismatches(route, await callWorker(path, { ...request, headers }), 404)));
    }
    expect(wrong).toEqual([]);
  });

  it("POST /api/v1/conversations answers 200 to the opening of a room that exists", async () => {
    const route = "POST /api/v1/conversations";
    expect(await mismatches(route, await callWorker("/api/v1/conversations", await successRequest(route)), 201)).toEqual([]);
    expect(await mismatches(route, await callWorker("/api/v1/conversations", await successRequest(route)), 200)).toEqual([]);
  });

  it("GET /api/v1/search answers its second body to type=message, 403 to a token and 404 while the feature is off", async () => {
    const route = "GET /api/v1/search";
    await seedRooms();
    const path = "/api/v1/search?type=message&q=isolation";
    const headers = { Cookie: fixture.owner.cookie };
    const response = await callWorker(path, { headers });
    const copy = response.clone();
    expect(await mismatches(route, response, 200)).toEqual([]);
    const body = await copy.json<Schema>();
    expect(emptyLists(body)).toEqual([]);
    // It is the message body that fits, not the one of the other types.
    expect(validatorOf({ $ref: `${REFERENCE}MessageSearchResponse` })(body)).toBeNull();
    expect(validatorOf({ $ref: `${REFERENCE}SearchResponse` })(body)).not.toBeNull();
    const type = (operationOf(route).parameters ?? []).find(({ name }) => name === "type")?.schema as Schema;
    expect(type).toEqual({ type: "string", default: "all", enum: [...SEARCH_TYPES, "message"] });
    const { token } = await insertPat({ userId: fixture.owner.userId });
    expect(await mismatches(route, await callWorker(path, { headers: bearer(token) }), 403)).toEqual([]);
    expect(await mismatches(route, await callWorker(path, { headers, workerEnv: { ...env, HYBRID_MESSAGES: "" } }), 404)).toEqual([]);
  });

  it("PUT /api/v1/checkins/today answers 200 to an amendment", async () => {
    const route = "PUT /api/v1/checkins/today";
    const send = async (body: unknown) => {
      const request = await successRequest(route);
      return callWorker(request.path, { ...request, body });
    };
    expect(await mismatches(route, await send({ note: "First" }), 201)).toEqual([]);
    expect(await mismatches(route, await send({ note: "Second", expectedVersion: 1 }), 200)).toEqual([]);
  });

  it.each(DRY_RUN_ROUTES)("%s answers a dry run with 200", async (route) => {
    const { path, ...request } = await successRequest(route);
    const response = await callWorker(`${path}?dryRun=1`, request);
    expect(await response.clone().json()).toMatchObject({ ok: true, dryRun: true });
    expect(await mismatches(route, response, 200)).toEqual([]);
  });

  it("the webhook documents each kind of answer", async () => {
    await insertMapping();
    await sql(
      `INSERT INTO task (id, project_id, title, title_normalized, status, created_by_user_id) VALUES (?, ?, 'Parity', 'parity', 'ready', ?)`,
      TASK_UUID,
      fixture.shared.projectId,
      fixture.owner.userId,
    );
    const pull = githubPullPayload({ repo: REPO, body: TASK_UUID });
    const answers = [
      ["ping", { zen: "Synthetic." }, { ok: true, event: "ping" }],
      ["pull_request", pull, { outcome: "attached" }],
      ["pull_request", pull, { outcome: "duplicate" }],
      ["push", {}, { outcome: "ignored" }],
      ["pull_request", githubPullPayload({ repo: "synthetic-org/other", body: TASK_UUID }), { outcome: "unmapped" }],
    ] as const;
    for (const [event, payload, body] of answers) {
      const response = await deliverGithub(MAPPING_ID, event, payload);
      expect(await response.clone().json()).toEqual(body);
      expect(await mismatches(WEBHOOK, response, 200)).toEqual([]);
    }
    // A header given in another case replaces the signed delivery's own, it is not sent beside it.
    const lower = await deliverGithub(MAPPING_ID, "push", { zen: "Synthetic." }, { headers: { "x-github-event": "ping" } });
    expect(await lower.json()).toEqual({ ok: true, event: "ping" });
    // A task with GitHub evidence keeps its documented shape.
    const task = await isolationApi(fixture.owner, "GET", `/api/v1/tasks/${TASK_UUID}`);
    expect(await mismatches("GET /api/v1/tasks/:taskId", task, 200)).toEqual([]);
  });
});

describe("security", () => {
  /** A request that passes a gate but can write nothing: no `Idempotency-Key`, and a body no command takes. */
  const harmless = (route: string): { path: string } & WorkerRequest => {
    const request = plainRequest(route);
    delete request.headers?.["Idempotency-Key"];
    return { ...request, ...(request.method === "GET" || route === MCP ? {} : { body: { unknownField: "x" } }) };
  };

  // The owner's credentials: no role refuses them, so a 403 is the token's own. Nobody else's 403 would tell the two apart.
  it("is what the Worker enforces, for every operation and kind of credential", async () => {
    const { owner } = fixture;
    // Only its author may edit or post an update, so the owner is that too.
    await sql("UPDATE project_update SET author_user_id = ?", owner.userId);
    const tokenOf = async (scopes: readonly PatScope[], transportScope: PatTransportScope) =>
      bearer((await insertPat({ userId: owner.userId, scopes, transportScope })).token);
    const tokens: { scopes: readonly PatScope[]; transport: PatTransportScope; header: Record<string, string> }[] = [];
    for (const transport of ["cli", "mcp", "both"] as const) {
      tokens.push({ scopes: PAT_SCOPES, transport, header: await tokenOf(PAT_SCOPES, transport) });
    }
    for (const scope of PAT_SCOPES) {
      const others = PAT_SCOPES.filter((other) => other !== scope);
      tokens.push({ scopes: [scope], transport: "both", header: await tokenOf([scope], "both") });
      tokens.push({ scopes: others, transport: "both", header: await tokenOf(others, "both") });
    }
    const wrong: string[] = [];
    for (const [route, operation] of OPERATIONS) {
      if (operation.security.length === 0) continue;
      const { path, ...request } = harmless(route);
      /** `status CODE reason` of a refusal, `open` for a documented answer from behind the gate. */
      const answerTo = async (credential: Record<string, string>) => {
        const response = await callWorker(path, { ...request, headers: { ...request.headers, ...credential } });
        const text = await response.text();
        const { status } = response;
        if (![401, 403].includes(status) && status < 500 && String(status) in operation.responses) return "open";
        const { error, reason } = JSON.parse(text) as { error?: string; reason?: string };
        return [status, error, reason].filter((part) => part !== undefined).join(" ");
      };
      const check = (label: string, answer: string, expected: string) => {
        if (answer !== expected) wrong.push(`${route} with ${label}: ${answer}, not ${expected}`);
      };
      const cookie = accepts(route, "sessionCookie");
      const noOrigin = cookie && request.method !== "GET" ? "403 FORBIDDEN ORIGIN_MISMATCH" : "401 AUTH_REQUIRED";
      check("nothing", await answerTo({}), noOrigin);
      check("the app's Origin and nothing else", await answerTo({ Origin: AUTH_ORIGIN }), "401 AUTH_REQUIRED");
      check("a session", await answerTo({ Cookie: owner.cookie, Origin: AUTH_ORIGIN }), cookie ? "open" : "401 AUTH_REQUIRED");
      const scope = operation["x-dotteam-pat-scope"];
      for (const { scopes, transport, header } of tokens) {
        const opens =
          accepts(route, "bearerAuth") &&
          (operation["x-dotteam-pat-transports"] ?? []).includes(transport) &&
          (scope === undefined || scope === "any" || scopes.includes(scope));
        const expected = opens ? "open" : route === WEBHOOK ? "401 AUTH_REQUIRED" : "403 FORBIDDEN";
        check(`a ${transport} token for ${scopes.join()}`, await answerTo(header), expected);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

describe("errors", () => {
  /** Sends one request per operation that documents `status` and compares each answer with its schema. */
  async function expectDocumented(
    status: number,
    send: (route: string) => Promise<Response>,
    /** What else must hold for the answer, as text; `null` when it does. */
    also: (response: Response) => Promise<string | null> = () => Promise.resolve(null),
    routes = documenting(status),
  ): Promise<void> {
    expect(routes).not.toEqual([]);
    const wrong: string[] = [];
    for (const route of routes) {
      const response = await send(route);
      const copy = response.clone();
      wrong.push(...(await mismatches(route, response, status)));
      const problem = await also(copy);
      if (problem !== null) wrong.push(`${route} ${problem}`);
    }
    expect(wrong).toEqual([]);
  }
  /** The refusal's `reason`; `undefined` means it has none. */
  const reasonIs = (expected: string | undefined) => async (response: Response) => {
    const { reason } = await response.json<{ reason?: string }>();
    return reason === expected ? null : `has the reason ${reason}, not ${expected}`;
  };
  const withHeaders = (route: string, headers: Record<string, string>, options: Partial<WorkerRequest> = {}) => {
    const { path, ...request } = plainRequest(route);
    return callWorker(path, { ...request, ...options, headers: { ...request.headers, ...headers } });
  };
  const absentPage = (route: string) => (route === PAGE || route === MEDIA ? withHeaders(route, {}) : null);

  it("has a test here for every documented status", () => {
    const statuses = new Set([...OPERATIONS.values()].flatMap(({ responses }) => Object.keys(responses)));
    expect([...statuses].sort()).toEqual(["200", "201", "202", "400", "401", "403", "404", "409", "413", "422", "429", "503"]);
    expect(documenting(202)).toEqual([MCP]);
    expect(documenting(400)).toEqual([MCP]);
    expect(documenting(413)).toContain(WEBHOOK);
  });

  it("401 without a valid credential", async () => {
    await expectDocumented(401, (route) => withHeaders(route, route === WEBHOOK ? {} : bearer(`dtp_${"A".repeat(43)}`)));
  });

  it("403 for a token of another transport, and for a foreign Origin of a token or a session", async () => {
    const cli = await insertPat({ userId: fixture.owner.userId, transportScope: "cli" });
    const mcp = await insertPat({ userId: fixture.owner.userId, transportScope: "mcp" });
    await expectDocumented(403, (route) => withHeaders(route, bearer(route === MCP ? cli.token : mcp.token)), reasonIs(undefined));
    // The reason tells this refusal from the one a token gets on a route closed to it.
    const foreign = { Origin: "https://evil.example.test" };
    await expectDocumented(403, (route) => withHeaders(route, { ...bearer(route === MCP ? mcp.token : cli.token), ...foreign }), reasonIs("ORIGIN_MISMATCH"));
    await expectDocumented(
      403,
      (route) => withHeaders(route, { Cookie: fixture.owner.cookie, ...foreign }),
      reasonIs("ORIGIN_MISMATCH"),
      documenting(403).filter((route) => accepts(route, "sessionCookie") && !route.startsWith("GET ")),
    );
  });

  it("404 on another host, for a record that is not there and for an unknown link", async () => {
    await insertMapping();
    await sql("UPDATE github_repo_mapping SET status = 'revoked', revoked_at = created_at, revoked_by_user_id = created_by_user_id");
    const { headers, body } = await signedDelivery("{}");
    await expectDocumented(
      404,
      async (route) =>
        absentPage(route) ?? withHeaders(route, route === WEBHOOK ? (headers ?? {}) : {}, route === WEBHOOK ? { body } : { origin: "https://other.example.test" }),
    );
    // And from the handler itself: every route that names a record, for ids that are not there.
    const wrong: string[] = [];
    const notFound: string[] = [];
    // The settings of the modules are a directory that names no record.
    for (const entry of ISOLATION_ROUTES.filter(({ kind, route }) => kind !== "collection" && (kind !== "org-directory" || route.includes("/:")))) {
      const route = isolationRouteKey(entry);
      const { path, ...request } = plainRequest(route, ABSENT_TARGETS);
      if (route === "POST /api/v1/files/:fileId/revisions") Object.assign(request, { body: syntheticPng() });
      const response = await callWorker(route === "POST /api/v1/files/:fileId/revisions" ? `${path}?filename=parity.png` : path, {
        ...request,
        headers: { ...request.headers, ...commandHeaders(route, request.body), ...(await credentialOf(route, "owner")) },
      });
      // A new token names a person in its body: an absent one is a wrong field. So is the record a create of a process module names.
      const expected = route === "POST /api/v1/integrations/tokens" ? 422 : (entry.refusal ?? 404);
      wrong.push(...(await mismatches(route, response, expected)));
      if (expected === 404) notFound.push(route);
    }
    expect(wrong).toEqual([]);
    expect(notFound.length).toBeGreaterThan(50);
  });

  it("409 when a command's key belongs to another request, and for a stale version of a write without a key", async () => {
    await expectDocumented(409, async (route) => {
      await reset();
      const { path, ...request } = await successRequest(route);
      if (!takesParameter(route, "IdempotencyKey")) {
        return callWorker(path, { ...request, body: { ...(request.body as object), expectedVersion: 9 } });
      }
      const as = CASES[route]?.as ?? CATALOGUE.get(route)?.success?.as ?? "owner";
      await sql(
        `INSERT INTO mutation_receipt (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id,
           resource_version, result_json)
         VALUES ('parity-receipt', ?, ?, 'synthetic.other', 'other', 'parity-other', 'team', 'team-x', 1, '{}')`,
        fixture[as].userId,
        request.headers?.["Idempotency-Key"] ?? "",
      );
      return callWorker(path, request);
    }, undefined, documenting(409).filter(isFinished));
  }, 60_000);

  it("422 for input an operation cannot take", async () => {
    const wrongQuery = (route: string): [name: string, value: string] => {
      if (takesParameter(route, "Limit") || takesParameter(route, "limit")) return ["limit", "0"];
      const query = (operationOf(route).parameters ?? []).find((parameter) => parameter.in === "query");
      // Any short text is a search.
      if (query?.name === "q") return ["q", "x".repeat(1_000)];
      // Any text names a message, which is then absent; only an empty one is malformed.
      return [query?.name ?? "unknown", query?.name === "sourceMessageId" ? "" : "x"];
    };
    await expectDocumented(422, async (route) => {
      await reset();
      if (route === MCP) {
        const { path, ...request } = await successRequest(route);
        return callWorker(path, { ...request, headers: { ...request.headers, "X-Dotteam-Dry-Run": "1" } });
      }
      if (route === WEBHOOK) {
        await insertMapping();
        const { path = "", ...request } = await signedDelivery("not json");
        return callWorker(path, { method: "POST", ...request });
      }
      if (route.startsWith("GET ")) {
        const { path, ...request } = plainRequest(route);
        const url = new URL(path, AUTH_ORIGIN);
        // Without a draft the preview has nothing to show, and says so with 422.
        if (!route.endsWith("/client/preview")) url.searchParams.set(...wrongQuery(route));
        return callWorker(`${url.pathname}${url.search}`, { ...request, headers: await credentialOf(route, "owner") });
      }
      // The request that succeeds, with only its body changed, or without its key when it takes no body.
      const { path, ...request } = await successRequest(route);
      if (operationOf(route).requestBody === undefined) {
        delete request.headers?.["Idempotency-Key"];
        return callWorker(path, request);
      }
      return callWorker(path, { ...request, body: { unknownField: "x" } });
    }, undefined, documenting(422).filter(isFinished));
  }, 60_000);

  // Every query field that is any text: a date, or listed here as something else. A new one must be put in one of the two.
  const TEXT_FIELDS = ["cursor", "q", "filename", "status", "userId", "assigneeUserId", "projectId", "teamId", "rootId", "before", "after", "around", "sourceMessageId", "workflowId", "clientId"];
  const freeText = (schema: Schema = {}): boolean => {
    const { $ref, ...rest } = schema;
    if (typeof $ref === "string") return freeText(openapi.components.schemas[$ref.slice(REFERENCE.length)]);
    return !("enum" in rest) && !("const" in rest) && !["integer", "boolean", "number"].includes(String(rest.type));
  };
  const DATE_ROUTES = [...OPERATIONS].flatMap(([route, { parameters = [] }]) => {
    const names = parameters
      .map((parameter) => (parameter.$ref === undefined ? parameter : openapi.components.parameters[parameter.$ref.split("/").at(-1)!]!))
      .flatMap(({ name = "", in: place, schema }) => (place === "query" && freeText(schema) && !TEXT_FIELDS.includes(name) ? [name] : []));
    return names.length === 0 ? [] : [{ route, names }];
  });

  it("knows every query date", () => {
    expect(DATE_ROUTES.flatMap(({ route, names }) => names.map((name) => `${route} ${name}`)).sort()).toEqual([
      "GET /api/v1/activity from",
      "GET /api/v1/activity to",
      "GET /api/v1/calendar from",
      "GET /api/v1/calendar to",
      "GET /api/v1/checkins/missing date",
      "GET /api/v1/projects/:projectId/updates/suggestions periodEnd",
      "GET /api/v1/projects/:projectId/updates/suggestions periodStart",
      "GET /api/v1/weekly-summary weekStart",
    ]);
  });

  it.each(DATE_ROUTES)("$route answers a date at the edge of the calendar with 200 or 422, never as a failure", async ({ route, names }) => {
    const failures: string[] = [];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Two Mondays for the weekly summary; years before 0100 are refused by the schemas.
    for (const date of ["9999-12-31", "9999-12-27", "0100-01-01", "0100-01-04", "0001-01-01"]) {
      const { path, ...request } = plainRequest(route);
      const url = new URL(path, AUTH_ORIGIN);
      for (const name of names) url.searchParams.set(name, date);
      const response = await callWorker(`${url.pathname}${url.search}`, { ...request, headers: await credentialOf(route, "owner") });
      failures.push(...(await mismatches(route, response, response.status === 200 ? 200 : 422)));
    }
    expect(failures).toEqual([]);
  });

  it("no command fails on a date at the edge of the calendar, nor does a read of what it stored", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    /** Top-level body fields the document types as a date. */
    const dateFields = (route: string): string[] => {
      const { requestBody } = operationOf(route) as { requestBody?: { content?: Record<string, { schema?: { $ref?: string } }> } };
      const name = requestBody?.content?.["application/json"]?.schema?.$ref?.slice(REFERENCE.length) ?? "";
      const properties = (openapi.components.schemas[name]?.properties ?? {}) as Record<string, unknown>;
      return Object.keys(properties).filter((field) => JSON.stringify(properties[field]).includes(`${REFERENCE}CalendarDate`));
    };
    const failures: string[] = [];
    const accepted = new Set<string>();
    for (const route of [...OPERATIONS.keys()].filter((key) => CATALOGUE.has(key) && !key.startsWith("GET ") && isFinished(key))) {
      for (const date of ["9999-12-31", "0100-01-01"]) {
        await reset();
        const { path, ...request } = await successRequest(route);
        if (typeof request.body !== "object" || request.body instanceof Uint8Array) continue;
        const original = JSON.stringify(request.body);
        const body = {
          ...(JSON.parse(original.replace(/"\d{4}-\d{2}-\d{2}"/g, `"${date}"`)) as Schema),
          ...Object.fromEntries(dateFields(route).map((field) => [field, date])),
        };
        if (JSON.stringify(body) === original) continue;
        const response = await callWorker(path, { ...request, body });
        if (response.status >= 500) failures.push(`${route} with ${date}: ${response.status}`);
        if (!response.ok) continue;
        accepted.add(route);
        for (const read of [
          project(),
          `${project()}/health`,
          `${project()}/milestones`,
          `${project()}/tasks`,
          `/api/v1/tasks/${fixture.shared.taskId}`,
          "/api/v1/projects",
          "/api/v1/me/work",
          "/api/v1/weekly-summary",
          `/api/v1/calendar?from=${date}&to=${date}`,
        ]) {
          const { status } = await isolationApi(fixture.owner, "GET", read);
          if (status !== 200) failures.push(`${read} after ${route} with ${date}: ${status}`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect([...accepted]).toEqual(
      expect.arrayContaining(["POST /api/v1/projects", "POST /api/v1/projects/:projectId/tasks", "PATCH /api/v1/tasks/:taskId"]),
    );
  }, 60_000);

  it("503 when D1 cannot answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { workerEnv } = publicWorkerEnv({ database: new Error("synthetic D1 failure") });
    const { headers = {}, body } = await signedDelivery("{}");
    await expectDocumented(
      503,
      async (route) => {
        if (route === WEBHOOK) return withHeaders(route, headers, { body, workerEnv });
        const gated = operationOf(route).security.length > 0;
        return withHeaders(route, gated ? bearer(`dtp_${"A".repeat(43)}`) : {}, { workerEnv });
      },
      async (response) => {
        const answer = `${JSON.stringify([...response.headers])}${await response.text()}`;
        return /synthetic|failure|sqlite|D1_/i.test(answer) ? `repeats the error: ${answer}` : null;
      },
    );
  });

  it("413 for a body over the limit, before anything else is read", async () => {
    const { token } = await insertPat({ userId: fixture.owner.userId, transportScope: "mcp" });
    const tooLarge = "x".repeat(GITHUB_WEBHOOK_BODY_MAX_BYTES + 1);
    // The commands share one limit. Here each declares its size, which is refused at once; body-limit.test.ts sends each the real bytes.
    await expectDocumented(413, async (route) =>
      route === MCP || route === WEBHOOK
        ? withHeaders(route, route === MCP ? bearer(token) : {}, { body: tooLarge })
        : withHeaders(route, { ...(await credentialOf(route, "owner")), "Content-Length": String(API_BODY_MAX_BYTES + 1) }, { body: "x" }),
    );
    // A size nobody declared is counted, and the answer has the same documented form.
    const team = "POST /api/v1/teams";
    const counted = await withHeaders(team, await credentialOf(team, "owner"), { body: "x".repeat(API_BODY_MAX_BYTES + 1) });
    expect(await mismatches(team, counted, 413)).toEqual([]);
  });

  it("429 above the limits of new team channels and of messages, with the time to wait", async () => {
    await fillRateWindow("team_room_create", fixture.owner.userId, fixture.owner.userId);
    await fillRateWindow("message_send", fixture.owner.userId, `iso-room-${fixture.shared.projectId}`);
    await expectDocumented(
      429,
      async (route) => {
        const { path, ...request } = await successRequest(route);
        const channel = { kind: "team", teamId: fixture.shared.teamId, name: "Parity" };
        return callWorker(path, route === "POST /api/v1/conversations" ? { ...request, body: channel } : request);
      },
      (response) => {
        const wait = response.headers.get("Retry-After") ?? "";
        return Promise.resolve(/^[1-9]\d{0,3}$/.test(wait) ? null : `has the Retry-After ${wait}`);
      },
    );
  });

  it("400 and 202 of the MCP endpoint", async () => {
    const { token } = await insertPat({ userId: fixture.owner.userId, transportScope: "mcp" });
    await expectDocumented(400, (route) => withHeaders(route, bearer(token), { body: {} }));
    const { headers, body } = mcpMessage("notifications/cancelled", { requestId: 9 });
    // Without an id the message is a notification; JSON leaves an undefined field out.
    const notification = { ...(body as Schema), id: undefined };
    await expectDocumented(202, (route) => withHeaders(route, { ...headers, ...bearer(token) }, { body: notification }));
  });

  it("documents every refusal the MCP endpoint gives", async () => {
    const { token } = await insertPat({ userId: fixture.owner.userId, transportScope: "mcp" });
    const dryRun = await withHeaders(MCP, { ...bearer(token), "X-Dotteam-Dry-Run": "1" });
    const tooLarge = await withHeaders(MCP, bearer(token), { body: "x".repeat(GITHUB_WEBHOOK_BODY_MAX_BYTES + 1) });
    expect([...(await mismatches(MCP, dryRun, 422)), ...(await mismatches(MCP, tooLarge, 413))]).toEqual([]);
  });
});
