import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { resetProcessTables } from "./db-process-reset";
import { AT, VALID_ROWS, insertStatement, type Row, type StorageTable } from "./db-process-rows";
import { insertEvidenceProject, insertTeam } from "./files-evidence";
import {
  bootstrapSignedInOwner,
  createSignedInMember,
  resetFilesState,
  sendFileRequest,
  sendUpload,
  syntheticPng,
  type TestMember,
  type UploadedFileBody,
} from "./files-fixtures";

// Files attached to documents and used as run proof (TASK-201), written with
// direct SQL because the routes that attach them come with TASK-220 and
// TASK-140. Team X has `uploader`, `staff` and `director`; team Y has
// `outsider` and `outsideDirector`. The project runs on team X.

export const TEAM_X = "files-process-team-x";
const TEAM_Y = "files-process-team-y";
const PROJECT = "files-process-project";
const TEMPLATE = "files-process-template";

export const TEAM_SCOPE: Row = { scope_type: "team", project_id: null, team_id: TEAM_X };
export const PROJECT_SCOPE: Row = { scope_type: "project", project_id: PROJECT, team_id: null };
export const ORGANIZATION_SCOPE: Row = { scope_type: "organization", project_id: null, team_id: null };
export const PUBLISHED: Row = { published_version: 1, published_revision: 1 };

export interface FilesProcessPeople {
  owner: TestMember;
  uploader: TestMember;
  staff: TestMember;
  director: TestMember;
  outsider: TestMember;
  outsideDirector: TestMember;
}

export async function setupFilesProcess(): Promise<FilesProcessPeople> {
  await resetProcessTables();
  await resetFilesState();
  const owner = await bootstrapSignedInOwner();
  const uploader = await createSignedInMember("staff", "uploader@dotteam.test");
  const staff = await createSignedInMember("staff", "staff@dotteam.test");
  const director = await createSignedInMember("director", "director@dotteam.test");
  const outsider = await createSignedInMember("staff", "outsider@dotteam.test");
  const outsideDirector = await createSignedInMember("director", "outside-director@dotteam.test");
  await insertTeam(TEAM_X, [uploader.userId, staff.userId, director.userId]);
  await insertTeam(TEAM_Y, [outsider.userId, outsideDirector.userId]);
  await insertEvidenceProject({
    projectId: PROJECT,
    ownerUserId: owner.userId,
    createdByUserId: owner.userId,
    teamIds: [TEAM_X],
    taskIds: [],
  });
  await insertProcessRow("workflow", { id: TEMPLATE, team_id: null, scope_type: "organization", created_by_user_id: owner.userId });
  await insertProcessRow("workflow_version", { workflow_id: TEMPLATE, version: 1, published_by_user_id: owner.userId });
  await insertProcessRow("workflow_version_step", { id: `${TEMPLATE}-step`, workflow_id: TEMPLATE, step_key: "proof", position: 1 });
  return { owner, uploader, staff, director, outsider, outsideDirector };
}

export async function insertProcessRow(table: StorageTable, row: Row): Promise<void> {
  await insertStatement(table, { ...VALID_ROWS[table], ...row }).run();
}

/** An upload of `member` through the API, with its bytes. */
export async function uploadFile(member: TestMember, fill = 0x31, fileId?: string): Promise<UploadedFileBody> {
  const response = await sendUpload({ cookie: member.cookie, filename: "proof.png", body: syntheticPng(256, fill), fileId });
  expect(response.status).toBe(201);
  return response.json<UploadedFileBody>();
}

export async function insertDocument(ownerUserId: string, scope: Row, row: Row = {}): Promise<string> {
  const id = crypto.randomUUID();
  await insertProcessRow("document", { id, ...scope, owner_user_id: ownerUserId, created_by_user_id: ownerUserId, ...row });
  return id;
}

export async function attachToDocument(documentId: string, fileRevisionId: string, userId: string): Promise<string> {
  const id = crypto.randomUUID();
  await insertProcessRow("document_attachment", { id, document_id: documentId, file_revision_id: fileRevisionId, added_by_user_id: userId });
  return id;
}

/** A run with one step; both in the given states. Returns the id of the step. */
export async function insertRunStep(userId: string, scope: Row, stepStatus = "active", runStatus = "active"): Promise<string> {
  const runId = crypto.randomUUID();
  const stepId = crypto.randomUUID();
  await insertProcessRow("workflow_run", {
    id: runId,
    ...scope,
    workflow_id: TEMPLATE,
    owner_user_id: userId,
    started_by_user_id: userId,
    status: runStatus,
    paused_at: runStatus === "paused" ? AT : null,
    finished_at: ["completed", "canceled"].includes(runStatus) ? AT : null,
  });
  await insertProcessRow("workflow_run_step", {
    id: stepId,
    run_id: runId,
    version_step_id: `${TEMPLATE}-step`,
    step_key: "proof",
    position: 1,
    assignee_user_id: userId,
    status: stepStatus,
    skip_reason: stepStatus === "skipped" ? "Not needed" : null,
  });
  return stepId;
}

export async function addProof(stepId: string, fileRevisionId: string, userId: string): Promise<string> {
  const id = crypto.randomUUID();
  await insertProcessRow("workflow_step_evidence", {
    id,
    run_step_id: stepId,
    kind: "file_revision",
    url: null,
    file_revision_id: fileRevisionId,
    added_by_user_id: userId,
  });
  return id;
}

/** Runs one write that must change exactly one row. */
export async function changeOneRow(sql: string, ...bindings: (string | number)[]): Promise<void> {
  const { meta } = await env.DB.prepare(sql).bind(...bindings).run();
  expect(meta.changes).toBe(1);
}

export const withdrawProof = (proofId: string, userId: string) =>
  changeOneRow(
    "UPDATE workflow_step_evidence SET status = 'withdrawn', withdrawn_at = ?, withdrawn_by_user_id = ? WHERE id = ?",
    AT,
    userId,
    proofId,
  );

export const downloadPaths = (file: UploadedFileBody): string[] => [
  `/files/${file.file.id}`,
  `/files/${file.file.id}/revisions/${file.revision.id}`,
];

export async function expectServed(reader: TestMember, file: UploadedFileBody, fill = 0x31): Promise<void> {
  for (const path of downloadPaths(file)) {
    const response = await sendFileRequest("GET", path, reader.cookie);
    expect(response.status, path).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(syntheticPng(256, fill));
  }
}

/** Status, headers and body without the request id. */
async function answerOf(response: Response): Promise<unknown> {
  const { requestId, ...body } = await response.json<Record<string, unknown>>();
  expect(requestId).toBe(response.headers.get("x-request-id"));
  return { status: response.status, headers: [...response.headers].filter(([name]) => name !== "x-request-id"), body };
}

/** Both downloads, and the removal unless `reader` uploaded the file, answer like an id that does not exist. */
export async function expectHidden(reader: TestMember, file: UploadedFileBody): Promise<void> {
  const absent = crypto.randomUUID();
  const unknown = await answerOf(await sendFileRequest("GET", `/files/${absent}`, reader.cookie));
  expect(unknown).toMatchObject({ status: 404, body: { ok: false, error: "NOT_FOUND" } });
  for (const path of downloadPaths(file)) {
    expect(await answerOf(await sendFileRequest("GET", path, reader.cookie)), path).toEqual(unknown);
  }
  expect(await answerOf(await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, reader.cookie))).toEqual(
    await answerOf(await sendFileRequest("DELETE", `/api/v1/files/${absent}`, reader.cookie)),
  );
}
