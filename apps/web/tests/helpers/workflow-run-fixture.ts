import {
  workflowRunCommandResponseSchema,
  workflowRunDetailResponseSchema,
  workflowRunEventListResponseSchema,
  type WorkflowRunDetail,
  type WorkflowRunEventListResponse,
  type WorkflowRunStepDetail,
} from "@dotteam/shared/contracts/workflow-runs";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { AUTH_ORIGIN } from "./auth-fixtures";
import { GUARDED_WRITE } from "./conversation-race";
import { COORD_PROJECTS, COORD_TEAMS, type CoordinationApiMember } from "./coordination-fixture";
import { readRows } from "./db-process-rows";
import { deleteAllObjects, sendUpload, syntheticPng, type UploadedFileBody } from "./files-fixtures";
import { callWorker } from "./integrations-security-fixture";
import { resetWorkflowRows, runSql, type LeaderDetail, type SendOptions } from "./workflow-fixture";

// Workflow runs made through the API (TASK-140) for the people, teams and
// projects of the coordination fixture, on templates of `workflow-fixture.ts`.

export const RUNS = "/api/v1/workflow-runs";
export const SHARED = { scopeType: "project", projectId: COORD_PROJECTS.shared } as const;
export type RunScope = { scopeType: "project"; projectId: string } | { scopeType: "team"; teamId: string } | { scopeType: "organization" };

/** No template, run, document or file; the modules `workflows` and `knowledge` on. */
export async function resetRunRows(): Promise<void> {
  await resetWorkflowRows();
  await env.DB.batch(["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  await deleteAllObjects();
}

export type RunMethod = "GET" | "POST" | "PATCH" | "PUT";
export function sendRun(
  member: CoordinationApiMember,
  method: RunMethod,
  path: string,
  body?: unknown,
  { key = `run-${crypto.randomUUID()}`, DB }: SendOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { Cookie: member.cookie };
  if (method !== "GET") {
    Object.assign(headers, { Origin: AUTH_ORIGIN, "Content-Type": "application/json" }, key === null ? {} : { "Idempotency-Key": key });
  }
  return callWorker(path, { method, headers, body, workerEnv: DB === undefined ? env : { ...env, DB } });
}

/** The body of a command that succeeded, checked against the contract. */
export async function done(response: Response, status = 200) {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return workflowRunCommandResponseSchema.parse(JSON.parse(text));
}
/** The run after a command that succeeded. */
export const ran = async (response: Response, status = 200): Promise<WorkflowRunDetail> => (await done(response, status)).run;

/** The body of a start of the newest version of `template`. */
export const startBody = (template: LeaderDetail, scope: RunScope, extra: object = {}) => ({
  workflowId: template.id,
  workflowVersion: template.published?.version ?? 0,
  scope,
  name: "Synthetic run",
  ...extra,
});
export const start = async (member: CoordinationApiMember, template: LeaderDetail, scope: RunScope, extra: object = {}) =>
  ran(await sendRun(member, "POST", RUNS, startBody(template, scope, extra)), 201);

export async function runOf(member: CoordinationApiMember, id: string): Promise<WorkflowRunDetail> {
  const response = await sendRun(member, "GET", `${RUNS}/${id}`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return workflowRunDetailResponseSchema.parse(JSON.parse(text)).run;
}
export async function eventsOf(member: CoordinationApiMember, id: string, query = "?limit=100"): Promise<WorkflowRunEventListResponse> {
  const response = await sendRun(member, "GET", `${RUNS}/${id}/events${query}`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return workflowRunEventListResponseSchema.parse(JSON.parse(text));
}

/** The step that is current, or the last one of a run that ended. */
export function currentStep({ steps }: WorkflowRunDetail): WorkflowRunStepDetail {
  const step = steps.find(({ status }) => ["active", "in_review", "failed"].includes(status)) ?? steps.at(-1);
  if (step === undefined) throw new Error("a run without steps");
  return step;
}

export interface RunRequest {
  method: RunMethod;
  path: string;
  body: Record<string, unknown>;
}
export const RUN_COMMANDS = ["rename", "changeOwner", "check", "addEvidence", "withdrawEvidence", "complete", "submit"] as const;
export type RunCommandName = (typeof RUN_COMMANDS)[number];
/** The commands of TASK-207. */
export const FLOW_COMMANDS = ["pause", "resume", "cancel", "approve", "return", "fail", "retry", "skip", "changePerson"] as const;
export type FlowCommandName = (typeof FLOW_COMMANDS)[number];
const WITH_REASON: readonly string[] = ["pause", "cancel", "return", "fail", "skip"];

/** One valid request of each command on `step`, or the current step, of `run`; `userId` is a new run owner or step person. */
export function requestOf(name: RunCommandName | FlowCommandName, run: WorkflowRunDetail, userId = "", step = currentStep(run)): RunRequest {
  const path = `${RUNS}/${run.id}`;
  const expectedVersion = run.version;
  switch (name) {
    case "rename":
      return { method: "PATCH", path, body: { name: "Private renamed run", expectedVersion } };
    case "changeOwner":
      return { method: "PATCH", path, body: { ownerUserId: userId, expectedVersion } };
    case "check":
      return {
        method: "PUT",
        path: `${path}/steps/${step.id}/checks`,
        body: { checkedItemKeys: step.checklist.map(({ key }) => key), expectedVersion },
      };
    case "addEvidence":
      return {
        method: "POST",
        path: `${path}/steps/${step.id}/evidence`,
        body: { kind: "external_url", url: "https://example.test/private-proof", label: "Private label", expectedVersion },
      };
    case "withdrawEvidence":
      return { method: "POST", path: `${path}/evidence/${step.evidence.at(-1)?.id ?? "absent"}/withdraw`, body: { expectedVersion } };
    case "changePerson":
      return { method: "PUT", path: `${path}/steps/${step.id}/assignee`, body: { userId, expectedVersion } };
    default: {
      const target = name === "pause" || name === "resume" || name === "cancel" ? path : `${path}/steps/${step.id}`;
      const reason = WITH_REASON.includes(name) ? { reason: "Private reason" } : {};
      return { method: "POST", path: `${target}/transitions`, body: { action: name, ...reason, expectedVersion } };
    }
  }
}
export const sendRequest = (member: CoordinationApiMember, { method, path, body }: RunRequest, options?: SendOptions) =>
  sendRun(member, method, path, body, options);
/** One command on the current step that must succeed. */
export const act = async (member: CoordinationApiMember, run: WorkflowRunDetail, name: RunCommandName | FlowCommandName, body: object = {}, userId = "") => {
  const request = requestOf(name, run, userId);
  return ran(await sendRequest(member, { ...request, body: { ...request.body, ...body } }));
};

/** A real upload of `member`; the id of its revision and of its file. */
export async function upload(member: CoordinationApiMember, filename = "proof.png"): Promise<{ fileId: string; revisionId: string }> {
  const response = await sendUpload({ cookie: member.cookie, filename, body: syntheticPng() });
  expect(response.status).toBe(201);
  const { file, revision } = await response.json<UploadedFileBody>();
  return { fileId: file.id, revisionId: revision.id };
}

/** `[recipient, kind, step id, source_version]` of every alert of a run, oldest first. */
export const alertsOf = async (runId: string) =>
  (
    await readRows<{ recipient_user_id: string; kind: string; workflow_run_step_id: string | null; source_version: number }>(
      "SELECT recipient_user_id, kind, workflow_run_step_id, source_version FROM notification WHERE workflow_run_id = ? ORDER BY rowid",
      runId,
    )
  ).map((row) => [row.recipient_user_id, row.kind, row.workflow_run_step_id, row.source_version] as const);
export const stepRowsOf = (runId: string) =>
  readRows<{ id: string; version: number; state_version: number; status: string; assignee_user_id: string }>(
    "SELECT id, version, state_version, status, assignee_user_id FROM workflow_run_step WHERE run_id = ? ORDER BY position",
    runId,
  );

export const joinTeam = (userId: string, teamId: string = COORD_TEAMS.delivery) =>
  runSql("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", teamId, userId);

/** What one command on a run leaves in all tables, apart from its own rows. */
export const ONE_COMMAND = { workflow_run: 0, workflow_run_event: 1, mutation_receipt: 1 };

/** The real D1, but `gates[n]` runs right before the guarded write number `n`. */
export function beforeWrites(gates: readonly (() => Promise<unknown>)[]): { DB: D1Database; writes: () => number } {
  let pending = false;
  let writes = 0;
  const DB = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (query: string) => {
          pending ||= GUARDED_WRITE.test(query);
          return target.prepare(query);
        };
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (pending) {
            pending = false;
            writes += 1;
            await gates[writes - 1]?.();
          }
          return target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { DB, writes: () => writes };
}
