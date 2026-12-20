import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  attachUploadedRevision,
  readFileModifyAccess,
  reserveUpload,
  tombstoneFile,
  type FileMutationIdentity,
} from "../../src/db/file-store";
import { PRIVATE_CACHE_CONTROL } from "../../worker/security-headers";
import { expectApiError } from "../helpers/api-envelope";
import {
  insertEvidenceProject,
  insertFileEvidence,
  insertTeam,
  listFileEvidence,
  removeTeamMembership,
  tracedFileEnv,
  withdrawFileEvidence,
} from "../helpers/files-evidence";
import {
  bootstrapSignedInOwner,
  countFileLedger,
  createSignedInMember,
  resetFilesState,
  sendFileRequest,
  sendUpload,
  syntheticJpeg,
  syntheticPng,
  type TestMember,
  type UploadedFileBody,
} from "../helpers/files-fixtures";

// TASK-058 `security.file-access` (`B02-L2-09`): `/files/*` serves a live
// attachment only to its creator, the `owner`, or an active member who sees a
// project holding a `task_evidence` row on it (withdrawn rows included); any
// other caller gets the `404` of an unknown id. Replace and tombstone keep the
// uploader-or-leader rule, and a leader must also be able to read the file.
//
// Fixture: team X = creator (Staff), member (Staff), leader (Director);
// team Y = otherTeamMember (Staff), outsideDirector (Director); unrelated is
// an active Staff member in no team. Project P (owner-owned) runs on X with
// task tp; project Q (owned by outsideDirector) runs on Y with task tq.

const TEAM_X = "scope-team-x";
const TEAM_Y = "scope-team-y";
const PROJECT_P = "scope-project-p";
const PROJECT_Q = "scope-project-q";
const TASK_P = "scope-task-p";
const TASK_Q = "scope-task-q";

let owner: TestMember;
let creator: TestMember;
let member: TestMember;
let leader: TestMember;
let otherTeamMember: TestMember;
let outsideDirector: TestMember;
let unrelated: TestMember;

beforeEach(async () => {
  await resetFilesState();
  owner = await bootstrapSignedInOwner();
  creator = await createSignedInMember("staff", "creator@dotteam.test");
  member = await createSignedInMember("staff", "member@dotteam.test");
  leader = await createSignedInMember("director", "leader@dotteam.test");
  otherTeamMember = await createSignedInMember("staff", "other-team@dotteam.test");
  outsideDirector = await createSignedInMember("director", "outside-director@dotteam.test");
  unrelated = await createSignedInMember("staff", "unrelated@dotteam.test");
  await insertTeam(TEAM_X, [creator.userId, member.userId, leader.userId]);
  await insertTeam(TEAM_Y, [otherTeamMember.userId, outsideDirector.userId]);
  await insertEvidenceProject({
    projectId: PROJECT_P,
    ownerUserId: owner.userId,
    createdByUserId: owner.userId,
    teamIds: [TEAM_X],
    taskIds: [TASK_P],
  });
  await insertEvidenceProject({
    projectId: PROJECT_Q,
    ownerUserId: outsideDirector.userId,
    createdByUserId: owner.userId,
    teamIds: [TEAM_Y],
    taskIds: [TASK_Q],
  });
});

async function upload(
  uploader: TestMember,
  filename: string,
  body: Uint8Array,
  fileId?: string,
): Promise<UploadedFileBody> {
  const response = await sendUpload({ cookie: uploader.cookie, filename, body, fileId });
  expect(response.status).toBe(201);
  return (await response.json()) as UploadedFileBody;
}

/** The creator's upload, attached as evidence on project P's task. */
async function evidenceOnP(bytes: Uint8Array = syntheticPng()): Promise<UploadedFileBody> {
  const file = await upload(creator, "evidence.png", bytes);
  await insertFileEvidence({ taskId: TASK_P, fileRevisionId: file.revision.id, addedByUserId: creator.userId });
  return file;
}

function downloadPaths(file: UploadedFileBody): string[] {
  return [`/files/${file.file.id}`, `/files/${file.file.id}/revisions/${file.revision.id}`];
}

async function expectServed(reader: TestMember, path: string, bytes: Uint8Array): Promise<void> {
  const response = await sendFileRequest("GET", path, reader.cookie);
  expect(response.status, path).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
}

async function expectHidden(reader: TestMember, path: string): Promise<void> {
  const response = await sendFileRequest("GET", path, reader.cookie);
  expect(response.headers.get("content-disposition")).toBeNull();
  await expectApiError(response, 404, "NOT_FOUND");
}

/** Status, every header but the per-request id, and the body without `requestId`. */
async function comparableResponse(response: Response): Promise<unknown> {
  const headers = [...response.headers.entries()].filter(([name]) => name !== "x-request-id");
  const body = (await response.json()) as Record<string, unknown>;
  expect(body.requestId).toBe(response.headers.get("x-request-id"));
  return { status: response.status, headers, body: { ...body, requestId: "<per request>" } };
}

describe("scoped download through /files/*", () => {
  it("serves an evidence file to its creator, the owner and a project member, latest and pinned", async () => {
    const bytes = syntheticPng(2048, 0x51);
    const file = await evidenceOnP(bytes);

    for (const reader of [creator, owner, member, leader]) {
      for (const path of downloadPaths(file)) {
        await expectServed(reader, path, bytes);
      }
    }
  });

  it("answers an unrelated member and another team's member with the 404 of an unknown id", async () => {
    const file = await evidenceOnP();
    const unknownId = crypto.randomUUID();
    const unknown = await comparableResponse(
      await sendFileRequest("GET", `/files/${unknownId}`, unrelated.cookie),
    );
    expect(unknown).toMatchObject({ status: 404, body: { ok: false, error: "NOT_FOUND" } });
    expect(Object.fromEntries((unknown as { headers: [string, string][] }).headers)).toMatchObject({
      "cache-control": PRIVATE_CACHE_CONTROL,
    });

    for (const reader of [unrelated, otherTeamMember, outsideDirector]) {
      for (const path of downloadPaths(file)) {
        expect(await comparableResponse(await sendFileRequest("GET", path, reader.cookie)), path).toEqual(
          unknown,
        );
      }
    }
  });

  it("decides a hidden file in the same single D1 read as an unknown id, without touching R2", async () => {
    const file = await evidenceOnP();
    const traceOf = async (reader: TestMember, path: string) => {
      const { workerEnv, trace } = tracedFileEnv();
      const response = await sendFileRequest("GET", path, reader.cookie, { workerEnv });
      await response.arrayBuffer();
      return { status: response.status, trace };
    };

    const hidden = await traceOf(unrelated, `/files/${file.file.id}`);
    const unknown = await traceOf(unrelated, `/files/${crypto.randomUUID()}`);
    const served = await traceOf(member, `/files/${file.file.id}`);

    expect([hidden.status, unknown.status, served.status]).toEqual([404, 404, 200]);
    expect(hidden.trace).toEqual(unknown.trace);
    expect(hidden.trace.r2Gets).toEqual([]);
    expect(served.trace.r2Gets).toHaveLength(1);
    // One file statement decides liveness and scope for every caller.
    for (const { trace } of [hidden, unknown, served]) {
      const fileReads = trace.d1Statements.filter((sql) => /\bfile_revision\b/.test(sql));
      expect(fileReads).toHaveLength(1);
      expect(fileReads[0]).toMatch(/deleted_at IS NULL/);
      expect(fileReads[0]).toMatch(/task_evidence/);
    }
    expect(served.trace.d1Statements).toEqual(hidden.trace.d1Statements);
  });

  it("serves an unattached file only to its creator and the owner", async () => {
    const bytes = syntheticJpeg();
    const file = await upload(creator, "draft.jpg", bytes);

    for (const path of downloadPaths(file)) {
      await expectServed(creator, path, bytes);
      await expectServed(owner, path, bytes);
      for (const reader of [member, leader, otherTeamMember, outsideDirector, unrelated]) {
        await expectHidden(reader, path);
      }
    }
  });

  it("keeps withdrawn evidence readable to project members", async () => {
    const bytes = syntheticPng(2048, 0x52);
    const file = await upload(creator, "withdrawn.png", bytes);
    const evidenceId = await insertFileEvidence({
      taskId: TASK_P,
      fileRevisionId: file.revision.id,
      addedByUserId: creator.userId,
    });
    await withdrawFileEvidence(evidenceId, creator.userId);
    const preWithdrawn = await upload(creator, "pre-withdrawn.png", bytes);
    await insertFileEvidence({
      taskId: TASK_P,
      fileRevisionId: preWithdrawn.revision.id,
      addedByUserId: creator.userId,
      withdrawn: true,
    });

    expect((await listFileEvidence()).every((row) => row.withdrawn_at !== null)).toBe(true);
    for (const path of [...downloadPaths(file), ...downloadPaths(preWithdrawn)]) {
      await expectServed(member, path, bytes);
      await expectServed(leader, path, bytes);
      await expectHidden(otherTeamMember, path);
    }
  });

  it("serves members of every project that holds the file as evidence, and the project's accountable owner", async () => {
    const bytes = syntheticPng(2048, 0x53);
    const file = await evidenceOnP(bytes);
    await expectHidden(otherTeamMember, `/files/${file.file.id}`);

    await insertFileEvidence({ taskId: TASK_Q, fileRevisionId: file.revision.id, addedByUserId: creator.userId });

    for (const reader of [member, otherTeamMember, outsideDirector]) {
      await expectServed(reader, `/files/${file.file.id}`, bytes);
    }
    // outsideDirector owns Q; with Y detached from Q only that ownership remains.
    await env.DB.prepare("DELETE FROM project_team WHERE project_id = ?").bind(PROJECT_Q).run();
    await expectServed(outsideDirector, `/files/${file.file.id}`, bytes);
    await expectHidden(otherTeamMember, `/files/${file.file.id}`);
  });

  it("answers the next download with 404 after removal from the project's team, with the same cookie", async () => {
    const bytes = syntheticPng(2048, 0x54);
    const file = await evidenceOnP(bytes);
    for (const path of downloadPaths(file)) {
      await expectServed(member, path, bytes);
    }

    await removeTeamMembership(TEAM_X, member.userId);

    for (const path of downloadPaths(file)) {
      await expectHidden(member, path);
    }
    expect((await sendFileRequest("GET", "/api/v1/me", member.cookie)).status).toBe(200);
  });

  it("stops serving a tombstoned evidence file to every reader", async () => {
    const file = await evidenceOnP();
    expect((await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, leader.cookie)).status).toBe(200);

    for (const reader of [creator, owner, member, leader]) {
      for (const path of downloadPaths(file)) {
        await expectHidden(reader, path);
      }
    }
  });

  it("keeps the evidence pin on its revision when the file is replaced", async () => {
    const v1Bytes = syntheticPng(2048, 0x55);
    const v2Bytes = syntheticJpeg(3000, 0x56);
    const v1 = await evidenceOnP(v1Bytes);

    const v2 = await upload(creator, "evidence-v2.jpg", v2Bytes, v1.file.id);

    expect((await listFileEvidence()).map((row) => row.file_revision_id)).toEqual([v1.revision.id]);
    await expectServed(member, `/files/${v1.file.id}/revisions/${v1.revision.id}`, v1Bytes);
    await expectServed(member, `/files/${v1.file.id}`, v2Bytes);
    await expectServed(member, `/files/${v1.file.id}/revisions/${v2.revision.id}`, v2Bytes);
    await expectHidden(otherTeamMember, `/files/${v1.file.id}/revisions/${v1.revision.id}`);
  });
});

describe("evidence-aware replace and tombstone", () => {
  it("answers a Director outside the project with 404 on tombstone and replace, and writes nothing", async () => {
    const bytes = syntheticPng(2048, 0x57);
    const file = await evidenceOnP(bytes);
    const before = await countFileLedger();

    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, outsideDirector.cookie),
      404,
      "NOT_FOUND",
    );
    await expectApiError(
      await sendUpload({
        cookie: outsideDirector.cookie,
        filename: "takeover.png",
        body: syntheticPng(4096),
        fileId: file.file.id,
      }),
      404,
      "NOT_FOUND",
    );

    expect(await countFileLedger()).toEqual(before);
    await expectServed(member, `/files/${file.file.id}`, bytes);
  });

  it("answers a non-uploader without a leader role who can read the file with 403", async () => {
    const file = await evidenceOnP();
    const before = await countFileLedger();

    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, member.cookie),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      await sendUpload({ cookie: member.cookie, filename: "takeover.png", body: syntheticPng(), fileId: file.file.id }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, unrelated.cookie),
      404,
      "NOT_FOUND",
    );
    expect(await countFileLedger()).toEqual(before);
  });

  it("lets a Director in the project replace and tombstone, and the owner act on an unattached file", async () => {
    const file = await evidenceOnP();
    const replaced = await upload(leader, "leader-v2.png", syntheticPng(4096), file.file.id);
    expect(replaced.revision.revisionNumber).toBe(2);
    expect((await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, leader.cookie)).status).toBe(200);

    const draft = await upload(creator, "draft.png", syntheticPng());
    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${draft.file.id}`, leader.cookie),
      404,
      "NOT_FOUND",
    );
    expect((await upload(owner, "owner-v2.png", syntheticPng(4096), draft.file.id)).revision.revisionNumber).toBe(2);
    expect((await sendFileRequest("DELETE", `/api/v1/files/${draft.file.id}`, owner.cookie)).status).toBe(200);
  });

  it("answers a Director removed from the project's team with 404 on the next tombstone", async () => {
    const file = await evidenceOnP();
    await removeTeamMembership(TEAM_X, leader.userId);
    const before = await countFileLedger();

    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, leader.cookie),
      404,
      "NOT_FOUND",
    );
    expect(await countFileLedger()).toEqual(before);
  });
});

describe("a reused spent idempotency key on replace and tombstone", () => {
  it("answers a hidden file and an unknown id with the same 404, for a member and a Director", async () => {
    const file = await evidenceOnP();
    for (const caller of [unrelated, outsideDirector]) {
      const spentKey = `spent-${caller.userId}`;
      const own = await sendUpload({ cookie: caller.cookie, filename: "own.png", body: syntheticPng(), idempotencyKey: spentKey });
      expect(own.status).toBe(201);
      const before = await countFileLedger();

      const unknown = await comparableResponse(
        await sendFileRequest("DELETE", `/api/v1/files/${crypto.randomUUID()}`, caller.cookie, { idempotencyKey: spentKey }),
      );
      expect(unknown).toMatchObject({ status: 404, body: { ok: false, error: "NOT_FOUND" } });
      expect(
        await comparableResponse(
          await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, caller.cookie, { idempotencyKey: spentKey }),
        ),
      ).toEqual(unknown);
      const replacement = await sendUpload({
        cookie: caller.cookie,
        filename: "replacement.png",
        body: syntheticPng(),
        fileId: file.file.id,
        idempotencyKey: spentKey,
      });
      expect(replacement.status).toBe(404);
      expect(await countFileLedger()).toEqual(before);
    }
  });
});

describe("guarded statements re-check the read scope in SQL", () => {
  function identity(): FileMutationIdentity {
    return {
      mutationId: crypto.randomUUID(),
      transport: "web",
      idempotencyKey: crypto.randomUUID(),
      payloadDigest: "0".repeat(64),
    };
  }

  it("refuses a tombstone batch from a Director outside the project, writing nothing", async () => {
    const file = await evidenceOnP();
    const before = await countFileLedger();

    expect(await tombstoneFile(env.DB, file.file.id, outsideDirector.userId, identity())).toBe(false);
    expect(await countFileLedger()).toEqual(before);
    expect(await tombstoneFile(env.DB, file.file.id, leader.userId, identity())).toBe(true);
  });

  it("refuses to reserve, and to attach, a replacement once the Director leaves the project's team", async () => {
    const file = await evidenceOnP();
    const reservation = (reservationId: string, userId: string) => ({
      reservationId,
      kind: "replace" as const,
      fileObjectId: file.file.id,
      objectKey: `files/${file.file.id}/${reservationId}`,
      originalFilename: "late.png",
      declaredByteSize: 64,
      userId,
    });
    expect(await reserveUpload(env.DB, reservation(crypto.randomUUID(), outsideDirector.userId))).toBe(false);
    const reservationId = crypto.randomUUID();
    expect(await reserveUpload(env.DB, reservation(reservationId, leader.userId))).toBe(true);

    // Removal commits between the reservation and the attach batch.
    await removeTeamMembership(TEAM_X, leader.userId);
    const before = await countFileLedger();

    expect(
      await attachUploadedRevision(env.DB, {
        reservationId,
        kind: "replace",
        userId: leader.userId,
        contentType: "image/png",
        byteSize: 64,
        sha256: "0".repeat(64),
        identity: identity(),
      }),
    ).toEqual({ attached: false });
    expect(await countFileLedger()).toEqual(before);
  });
});

describe("readFileModifyAccess", () => {
  it("answers not_found for a file outside the caller's read scope", async () => {
    const file = await evidenceOnP();
    const draft = await upload(creator, "draft.png", syntheticPng());

    expect(await readFileModifyAccess(env.DB, file.file.id, leader.userId)).toBe("allowed");
    expect(await readFileModifyAccess(env.DB, file.file.id, member.userId)).toBe("forbidden");
    expect(await readFileModifyAccess(env.DB, file.file.id, outsideDirector.userId)).toBe("not_found");
    expect(await readFileModifyAccess(env.DB, draft.file.id, leader.userId)).toBe("not_found");
    expect(await readFileModifyAccess(env.DB, draft.file.id, owner.userId)).toBe("allowed");
    expect(await readFileModifyAccess(env.DB, draft.file.id, creator.userId)).toBe("allowed");
  });
});
