import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  FILE_ATTACHED_OPERATION,
  FILE_REVISION_ADDED_OPERATION,
  FILE_TOMBSTONED_OPERATION,
} from "../../src/db/file-store";
import { tombstonePayloadDigest, uploadPayloadDigest } from "../../src/lib/files/file-idempotency";
import { MAX_UPLOAD_BYTES } from "../../src/lib/files/upload-stream";
import { expectApiError } from "../helpers/api-envelope";
import { insertEvidenceProject, insertFileEvidence, insertTeam } from "../helpers/files-evidence";
import {
  bootstrapSignedInOwner,
  chunkedStream,
  countFileLedger,
  createSignedInMember,
  findReceipt,
  listFileAuditEvents,
  listReservations,
  resetFilesState,
  sendFileRequest,
  sendUpload,
  setMemberStatus,
  sha256Hex,
  syntheticJpeg,
  syntheticPng,
  type FileLedgerCounts,
  type TestMember,
  type UploadedFileBody,
} from "../helpers/files-fixtures";

// TASK-042 `files.audit`: every committed upload, replacement and tombstone
// writes exactly one audit event and one receipt in its batch; a rejected or
// interrupted upload writes neither; downloads are not audited.

const NOTHING_WRITTEN: FileLedgerCounts = {
  reservations: 0,
  objects: 0,
  revisions: 0,
  fileAuditEvents: 0,
  receipts: 0,
  r2Objects: 0,
};

let owner: TestMember;

beforeEach(async () => {
  await resetFilesState();
  owner = await bootstrapSignedInOwner();
});

async function objectKeyOf(revisionId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT object_key FROM file_revision WHERE id = ?")
    .bind(revisionId)
    .first<{ object_key: string }>();
  expect(row).not.toBeNull();
  return row?.object_key ?? "";
}

async function lastMutationIdOf(fileId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT last_mutation_id FROM file_object WHERE id = ?")
    .bind(fileId)
    .first<{ last_mutation_id: string | null }>();
  return row?.last_mutation_id ?? null;
}

describe("successful file writes", () => {
  it("writes one file.attached audit event and one receipt with the new attachment", async () => {
    const bytes = syntheticPng(4096);
    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "evidence.png",
      body: bytes,
      idempotencyKey: "upload-1",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as UploadedFileBody;

    expect(await countFileLedger()).toEqual({
      reservations: 1,
      objects: 1,
      revisions: 1,
      fileAuditEvents: 1,
      receipts: 1,
      r2Objects: 1,
    });
    const mutationId = await lastMutationIdOf(body.file.id);
    expect(mutationId).toMatch(/^[0-9a-f-]{36}$/);

    const [event] = await listFileAuditEvents();
    expect(event).toMatchObject({
      actor_id: owner.userId,
      transport: "web",
      action: FILE_ATTACHED_OPERATION,
      resource_type: "file_object",
      resource_id: body.file.id,
      resource_version: 1,
      mutation_id: mutationId,
    });
    expect(event?.occurred_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const sha256 = await sha256Hex(bytes);
    // Size, type and SHA-256 only, in canonical key order: never bytes or the object key.
    expect(event?.payload_json).toBe(
      JSON.stringify({
        byteSize: bytes.byteLength,
        contentType: "image/png",
        revisionId: body.revision.id,
        revisionNumber: 1,
        sha256,
      }),
    );
    expect(event?.payload_json).not.toContain(await objectKeyOf(body.revision.id));
    expect(event?.payload_json).not.toContain("files/");

    const receipt = await findReceipt(owner.userId, "upload-1");
    expect(receipt).toMatchObject({
      operation: FILE_ATTACHED_OPERATION,
      mutation_id: mutationId,
      resource_type: "file_object",
      resource_id: body.file.id,
      resource_version: 1,
      payload_digest: await uploadPayloadDigest({
        operation: FILE_ATTACHED_OPERATION,
        fileId: undefined,
        filename: "evidence.png",
        byteSize: bytes.byteLength,
        sha256,
      }),
    });
    expect(JSON.parse(receipt?.result_json ?? "null")).toEqual({
      mutationId,
      fileId: body.file.id,
      revision: body.revision,
    });
    expect(receipt?.result_json).not.toContain("files/");
  });

  it("writes one file.revision_added audit event and receipt per replacement", async () => {
    const created = (await (
      await sendUpload({ cookie: owner.cookie, filename: "v1.png", body: syntheticPng() })
    ).json()) as UploadedFileBody;
    const v2Bytes = syntheticJpeg(5000);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "v2.jpg",
      body: v2Bytes,
      fileId: created.file.id,
      idempotencyKey: "replace-1",
    });

    expect(response.status).toBe(201);
    const replaced = (await response.json()) as UploadedFileBody;
    expect(await countFileLedger()).toEqual({
      reservations: 2,
      objects: 1,
      revisions: 2,
      fileAuditEvents: 2,
      receipts: 2,
      r2Objects: 2,
    });
    const mutationId = await lastMutationIdOf(created.file.id);
    const events = await listFileAuditEvents();
    expect(events.map((event) => [event.action, event.resource_id, event.resource_version])).toEqual([
      [FILE_ATTACHED_OPERATION, created.file.id, 1],
      [FILE_REVISION_ADDED_OPERATION, created.file.id, 2],
    ]);
    expect(events[1]?.mutation_id).toBe(mutationId);
    expect(JSON.parse(events[1]?.payload_json ?? "null")).toEqual({
      byteSize: v2Bytes.byteLength,
      contentType: "image/jpeg",
      revisionId: replaced.revision.id,
      revisionNumber: 2,
      sha256: await sha256Hex(v2Bytes),
    });
    expect(await findReceipt(owner.userId, "replace-1")).toMatchObject({
      operation: FILE_REVISION_ADDED_OPERATION,
      mutation_id: mutationId,
      resource_version: 2,
      payload_digest: await uploadPayloadDigest({
        operation: FILE_REVISION_ADDED_OPERATION,
        fileId: created.file.id,
        filename: "v2.jpg",
        byteSize: v2Bytes.byteLength,
        sha256: await sha256Hex(v2Bytes),
      }),
    });
  });

  it("writes one file.tombstoned audit event and receipt, stamped on the attachment", async () => {
    const created = (await (
      await sendUpload({ cookie: owner.cookie, filename: "evidence.png", body: syntheticPng() })
    ).json()) as UploadedFileBody;
    await sendUpload({
      cookie: owner.cookie,
      filename: "evidence-v2.png",
      body: syntheticPng(4096),
      fileId: created.file.id,
    });

    const deleted = await sendFileRequest("DELETE", `/api/v1/files/${created.file.id}`, owner.cookie, {
      idempotencyKey: "delete-1",
    });

    expect(deleted.status).toBe(200);
    expect(await countFileLedger()).toEqual({
      reservations: 2,
      objects: 1,
      revisions: 2,
      fileAuditEvents: 3,
      receipts: 3,
      r2Objects: 2,
    });
    const mutationId = await lastMutationIdOf(created.file.id);
    const events = await listFileAuditEvents();
    expect(events.at(-1)).toMatchObject({
      actor_id: owner.userId,
      transport: "web",
      action: FILE_TOMBSTONED_OPERATION,
      resource_type: "file_object",
      resource_id: created.file.id,
      resource_version: 2,
      mutation_id: mutationId,
      payload_json: "{}",
    });
    const receipt = await findReceipt(owner.userId, "delete-1");
    expect(receipt).toMatchObject({
      operation: FILE_TOMBSTONED_OPERATION,
      mutation_id: mutationId,
      resource_id: created.file.id,
      resource_version: 2,
      payload_digest: await tombstonePayloadDigest(FILE_TOMBSTONED_OPERATION, created.file.id),
    });
    expect(JSON.parse(receipt?.result_json ?? "null")).toEqual({ mutationId, fileId: created.file.id });
  });
});

describe("rejected writes leave no audit event or receipt", () => {
  it("writes nothing for an oversize Content-Length", async () => {
    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "huge.png",
      body: chunkedStream(syntheticPng(64), MAX_UPLOAD_BYTES + 1).stream,
      contentLength: String(MAX_UPLOAD_BYTES + 1),
    });

    await expectApiError(response, 422, "VALIDATION_FAILED", { reason: "SIZE_LIMIT_EXCEEDED" });
    expect(await countFileLedger()).toEqual(NOTHING_WRITTEN);
  });

  it("writes only a failed reservation for a body that outgrows the cap", async () => {
    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "lying.png",
      body: chunkedStream(syntheticPng(64), MAX_UPLOAD_BYTES + 1024 * 1024).stream,
      contentLength: String(MAX_UPLOAD_BYTES),
    });

    await expectApiError(response, 422, "VALIDATION_FAILED", { reason: "SIZE_LIMIT_EXCEEDED" });
    expect(await countFileLedger()).toEqual({ ...NOTHING_WRITTEN, reservations: 1 });
  });

  it("writes only a failed reservation for a wrong signature", async () => {
    const html = new TextEncoder().encode("<!doctype html><p>synthetic</p>".padEnd(512, " "));

    const response = await sendUpload({ cookie: owner.cookie, filename: "evidence.png", body: html });

    await expectApiError(response, 422, "VALIDATION_FAILED", { reason: "SIGNATURE_REJECTED" });
    expect(await countFileLedger()).toEqual({ ...NOTHING_WRITTEN, reservations: 1 });
  });

  it("writes only a failed reservation for an interrupted write", async () => {
    const bytes = syntheticPng(64 * 1024);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "dropped.png",
      body: chunkedStream(bytes, bytes.byteLength, { chunkSize: 8 * 1024, errorAfterBytes: 24 * 1024 })
        .stream,
      contentLength: String(bytes.byteLength),
      idempotencyKey: "dropped-1",
    });

    await expectApiError(response, 422, "VALIDATION_FAILED", { reason: "UPLOAD_INTERRUPTED" });
    expect(await countFileLedger()).toEqual({ ...NOTHING_WRITTEN, reservations: 1 });

    // The key stays unused, so the retry of the interrupted upload commits.
    const retry = await sendUpload({
      cookie: owner.cookie,
      filename: "dropped.png",
      body: bytes,
      idempotencyKey: "dropped-1",
    });
    expect(retry.status).toBe(201);
    expect(await countFileLedger()).toEqual({
      reservations: 2,
      objects: 1,
      revisions: 1,
      fileAuditEvents: 1,
      receipts: 1,
      r2Objects: 1,
    });
  });

  it("writes no audit event or receipt when the attach batch is refused", async () => {
    const bytes = syntheticPng(64 * 1024);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "revoked.png",
      body: chunkedStream(bytes, bytes.byteLength, {
        chunkSize: 8 * 1024,
        beforeOffset: { offset: 32 * 1024, run: () => setMemberStatus(owner.userId, "suspended") },
      }).stream,
      contentLength: String(bytes.byteLength),
    });

    await expectApiError(response, 403, "FORBIDDEN");
    expect(await countFileLedger()).toEqual({ ...NOTHING_WRITTEN, reservations: 1 });
    const [reservation] = await listReservations();
    expect(reservation).toMatchObject({ status: "failed", failure_reason: "ATTACH_REJECTED" });
  });

  it("writes no audit event or receipt for a denied replacement or tombstone", async () => {
    const staff = await createSignedInMember("staff", "staff@dotteam.test");
    const outsider = await createSignedInMember("director", "outsider@dotteam.test");
    const created = (await (
      await sendUpload({ cookie: owner.cookie, filename: "owner.png", body: syntheticPng() })
    ).json()) as UploadedFileBody;
    // Staff reads the file as evidence on its team's project (TASK-058), so
    // its refusal is the uploader-or-leader 403; the Director outside it gets 404.
    await insertTeam("audit-team", [staff.userId]);
    await insertEvidenceProject({
      projectId: "audit-project",
      ownerUserId: owner.userId,
      createdByUserId: owner.userId,
      teamIds: ["audit-team"],
      taskIds: ["audit-task"],
    });
    await insertFileEvidence({ taskId: "audit-task", fileRevisionId: created.revision.id, addedByUserId: owner.userId });
    const before = await countFileLedger();

    await expectApiError(
      await sendUpload({
        cookie: staff.cookie,
        filename: "takeover.png",
        body: syntheticPng(),
        fileId: created.file.id,
      }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${created.file.id}`, staff.cookie),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${crypto.randomUUID()}`, owner.cookie),
      404,
      "NOT_FOUND",
    );
    await expectApiError(
      await sendUpload({
        cookie: outsider.cookie,
        filename: "takeover.png",
        body: syntheticPng(),
        fileId: created.file.id,
      }),
      404,
      "NOT_FOUND",
    );
    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${created.file.id}`, outsider.cookie),
      404,
      "NOT_FOUND",
    );

    expect(await countFileLedger()).toEqual(before);
  });
});

describe("downloads", () => {
  it("are not audited", async () => {
    const created = (await (
      await sendUpload({ cookie: owner.cookie, filename: "evidence.png", body: syntheticPng() })
    ).json()) as UploadedFileBody;
    const before = await countFileLedger();
    const auditRowsBefore = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_event").first<{ n: number }>();

    expect((await sendFileRequest("GET", `/files/${created.file.id}`, owner.cookie)).status).toBe(200);
    expect(
      (
        await sendFileRequest(
          "GET",
          `/files/${created.file.id}/revisions/${created.revision.id}`,
          owner.cookie,
        )
      ).status,
    ).toBe(200);

    expect(await countFileLedger()).toEqual(before);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_event").first<{ n: number }>()).toEqual(
      auditRowsBefore,
    );
  });
});
