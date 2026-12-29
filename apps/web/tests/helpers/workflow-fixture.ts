import {
  workflowCommandResponseSchema,
  workflowDetailResponseSchema,
  workflowListResponseSchema,
  type WorkflowDetail,
  type WorkflowDraftStepRequest,
  type WorkflowListResponse,
  type WorkflowScope,
} from "@dotteam/shared/contracts/workflows";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { AUTH_ORIGIN } from "./auth-fixtures";
import { beforeBatch, GUARDED_WRITE } from "./conversation-race";
import {
  COORD_TEAMS,
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "./coordination-fixture";
import { resetProcessTables } from "./db-process-reset";
import { VALID_ROWS, insertStatement, type Row } from "./db-process-rows";
import { callWorker, everyRow } from "./integrations-security-fixture";

// Workflow templates made through the API (TASK-139) for the people and teams
// of the coordination fixture. Documents are written with direct SQL, because
// their routes come with TASK-138.

export const WORKFLOWS = "/api/v1/workflows";
export const DELIVERY: WorkflowScope = { scopeType: "team", teamId: COORD_TEAMS.delivery };
export const DESIGN: WorkflowScope = { scopeType: "team", teamId: COORD_TEAMS.design };
export const ORGANIZATION: WorkflowScope = { scopeType: "organization" };

export async function setupWorkflowFixture(): Promise<CoordinationApiFixture> {
  await resetProcessTables();
  return setupCoordinationApiFixture();
}

/** No template and no document; the modules `workflows` and `knowledge` on. */
export async function resetWorkflowRows(): Promise<void> {
  await resetProcessTables();
  await resetCoordinationRows();
  await runSql("UPDATE workspace_module SET enabled = 1 WHERE id IN ('workflows', 'knowledge')");
}

export const runSql = (text: string, ...values: unknown[]) =>
  env.DB.prepare(text)
    .bind(...values)
    .run();
export const switchKnowledge = (enabled: 0 | 1) => runSql("UPDATE workspace_module SET enabled = ? WHERE id = 'knowledge'", enabled);

export interface SendOptions {
  /** `null` sends no `Idempotency-Key`. */
  key?: string | null;
  DB?: D1Database;
}

export function sendWorkflow(
  member: CoordinationApiMember,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
  { key = `workflow-${crypto.randomUUID()}`, DB }: SendOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { Cookie: member.cookie };
  if (method !== "GET") {
    Object.assign(headers, { Origin: AUTH_ORIGIN, "Content-Type": "application/json" }, key === null ? {} : { "Idempotency-Key": key });
  }
  return callWorker(path, { method, headers, body, workerEnv: DB === undefined ? env : { ...env, DB } });
}

/** The body of a command that succeeded, checked against the contract. */
export async function committed(response: Response, status = 200) {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return workflowCommandResponseSchema.parse(JSON.parse(text));
}

/** The template a leader gets after a command that wrote. */
export async function saved(response: Response, status = 200) {
  const body = await committed(response, status);
  if (body.workflow.access !== "draft") throw new Error("not the answer of a scope leader");
  return body.workflow;
}
export type LeaderDetail = Extract<WorkflowDetail, { access: "draft" }>;

/** A step that can be published as it is. */
export function draftStep(stepKey: string, overrides: Partial<WorkflowDraftStepRequest> = {}): WorkflowDraftStepRequest {
  return {
    stepKey,
    title: `Title ${stepKey}`,
    instructions: `Do ${stepKey}`,
    expectedOutput: "",
    evidenceRule: "none",
    checklist: [],
    approverRoles: [],
    dueInDays: null,
    linkedDocument: null,
    ...overrides,
  };
}

export async function createTemplate(member: CoordinationApiMember, scope: WorkflowScope, name: string): Promise<LeaderDetail> {
  return saved(await sendWorkflow(member, "POST", WORKFLOWS, { scope, name }), 201);
}
export async function saveDraft(member: CoordinationApiMember, { id, version }: LeaderDetail, change: object): Promise<LeaderDetail> {
  return saved(await sendWorkflow(member, "PATCH", `${WORKFLOWS}/${id}`, { ...change, expectedVersion: version }));
}
export async function publishDraft(member: CoordinationApiMember, { id, version }: LeaderDetail, changeNote?: string): Promise<LeaderDetail> {
  return saved(await sendWorkflow(member, "POST", `${WORKFLOWS}/${id}/publish`, { changeNote, expectedVersion: version }));
}
export async function archiveTemplate(member: CoordinationApiMember, { id, version }: LeaderDetail): Promise<LeaderDetail> {
  return saved(await sendWorkflow(member, "POST", `${WORKFLOWS}/${id}/archive`, { expectedVersion: version }));
}
/** A template published once with `steps`. */
export async function publishedTemplate(
  member: CoordinationApiMember,
  scope: WorkflowScope,
  name: string,
  steps = [draftStep("first")],
): Promise<LeaderDetail> {
  return publishDraft(member, await saveDraft(member, await createTemplate(member, scope, name), { draftSteps: steps }));
}

export async function workflowOf(member: CoordinationApiMember, id: string): Promise<WorkflowDetail> {
  const response = await sendWorkflow(member, "GET", `${WORKFLOWS}/${id}`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return workflowDetailResponseSchema.parse(JSON.parse(text)).workflow;
}
export async function workflowsOf(member: CoordinationApiMember, query = ""): Promise<WorkflowListResponse> {
  const response = await sendWorkflow(member, "GET", `${WORKFLOWS}${query}`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return workflowListResponseSchema.parse(JSON.parse(text));
}

/** Runs `send` and checks that no row of any table changed. */
export async function writesNothing<Result>(send: () => Promise<Result>): Promise<Result> {
  const before = await everyRow();
  const result = await send();
  expect(await everyRow()).toEqual(before);
  return result;
}

/**
 * Sends with a database where `change` happens right before the guarded write,
 * and checks that the request changed no row of any table, before it or after.
 */
export async function refusedAfter(change: () => Promise<unknown>, send: (DB: D1Database) => Promise<Response>): Promise<Response> {
  const before = await everyRow();
  let atWrite: unknown;
  let changed: unknown;
  const { DB, fired } = beforeBatch(GUARDED_WRITE, async () => {
    atWrite = await everyRow();
    await change();
    changed = await everyRow();
  });
  const response = await send(DB);
  expect(fired()).toBe(true);
  expect(atWrite).toEqual(before);
  expect(await everyRow()).toEqual(changed);
  return response;
}

/** Runs `send` and counts the rows that each table gained; a table without a change is left out. */
export async function rowsWritten(send: () => Promise<unknown>): Promise<Record<string, number>> {
  const before = await everyRow();
  await send();
  const after = Object.entries(await everyRow());
  const changed = after.filter(([table, rows]) => JSON.stringify(rows) !== JSON.stringify(before[table]));
  return Object.fromEntries(changed.map(([table, rows]) => [table, rows.length - (before[table]?.length ?? 0)]));
}

/** An error body as every caller must get it, without the id of the request. */
export const comparable = (body: object): string => JSON.stringify({ ...body, requestId: "" });

/** A document of `scope`; with `publishedTitle` it has a published version of that title. */
export async function insertDocument(
  ownerUserId: string,
  id: string,
  title: string,
  scope: WorkflowScope | { scopeType: "project"; projectId: string },
  publishedTitle: string | null = null,
): Promise<string> {
  const row: Row = {
    ...VALID_ROWS.document,
    id,
    scope_type: scope.scopeType,
    project_id: scope.scopeType === "project" ? scope.projectId : null,
    team_id: scope.scopeType === "team" ? scope.teamId : null,
    title,
    title_normalized: title.toLowerCase(),
    owner_user_id: ownerUserId,
    created_by_user_id: ownerUserId,
    ...(publishedTitle === null ? {} : { published_version: 1, published_revision: 1 }),
  };
  await env.DB.batch([
    insertStatement("document", row),
    ...(publishedTitle === null
      ? []
      : [
          insertStatement("document_revision", { ...VALID_ROWS.document_revision, document_id: id, revision: 1, title: publishedTitle, created_by_user_id: ownerUserId }),
          insertStatement("document_publication", {
            ...VALID_ROWS.document_publication,
            document_id: id,
            version: 1,
            revision: 1,
            title: publishedTitle,
            title_normalized: publishedTitle.toLowerCase(),
            published_by_user_id: ownerUserId,
          }),
        ]),
  ]);
  return id;
}
