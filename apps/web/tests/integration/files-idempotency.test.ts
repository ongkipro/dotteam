import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { FILE_RESOURCE_TYPE, FILE_TOMBSTONED_OPERATION } from "../../src/db/file-store";
import { purgeExpiredMutationReceipts } from "../../src/db/guarded-mutation-batch";
import { tombstoneFileReference, uploadFileRevision } from "../../src/lib/files/file-upload";
import { expectApiError } from "../helpers/api-envelope";
import { insertMutationReceipt } from "../helpers/db-mutation-fixture";
import {
  insertEvidenceProject,
  insertFileEvidence,
  insertTeam,
  removeTeamMembership,
} from "../helpers/files-evidence";
import {
  bootstrapSignedInOwner,
  chunkedStream,
  countFileLedger,
  createSignedInMember,
  listFileAuditEvents,
  listObjectKeys,
  listReservations,
  resetFilesState,
  sendFileRequest,
  sendUpload,
  setMemberRole,
  setMemberStatus,
  syntheticPng,
  type FileLedgerCounts,
  type TestMember,
  type UploadedFileBody,
} from "../helpers/files-fixtures";

// TASK-042 `files.idempotency`: uploads, replacements and tombstones need an
// `Idempotency-Key`; a retry with the same key and payload replays the stored
// result without a reservation or R2 write, anything else conflicts, and a
// concurrent duplicate that loses the receipt removes only its own object.

const NOTHING_WRITTEN: FileLedgerCounts = {
  reservations: 0,
  objects: 0,
  revisions: 0,
  fileAuditEvents: 0,
  receipts: 0,
  r2Objects: 0,
};

const ONE_UPLOAD: FileLedgerCounts = {
  reservations: 1,
  objects: 1,
  revisions: 1,
  fileAuditEvents: 1,
  receipts: 1,
  r2Objects: 1,
};

let owner: TestMember;

beforeEach(async () => {
  await resetFilesState();
  owner = await bootstrapSignedInOwner();
});

async function uploadWithKey(
  idempotencyKey: string,
  bytes: Uint8Array,
  options: { filename?: string; fileId?: string; member?: TestMember } = {},
): Promise<Response> {
  return sendUpload({
    cookie: (options.member ?? owner).cookie,
    filename: options.filename ?? "evidence.png",
    body: bytes,
    fileId: options.fileId,
    idempotencyKey,
  });
}

async function created(response: Response): Promise<UploadedFileBody> {
  expect(response.status).toBe(201);
  return (await response.json()) as UploadedFileBody;
}

async function deletedAtOf(fileId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT deleted_at FROM file_object WHERE id = ?")
    .bind(fileId)
    .first<{ deleted_at: string | null }>();
  return row?.deleted_at ?? null;
}

describe("missing or invalid Idempotency-Key", () => {
  it.each([
    [null, "IDEMPOTENCY_KEY_REQUIRED"],
    ["", "IDEMPOTENCY_KEY_REQUIRED"],
    ["bad key!", "IDEMPOTENCY_KEY_INVALID"],
    ["k".repeat(129), "IDEMPOTENCY_KEY_INVALID"],
  ] as const)("refuses an upload with key %j as %s before reading the body", async (key, reason) => {
    const totalBytes = 8 * 1024 * 1024;
    const tracked = chunkedStream(syntheticPng(64), totalBytes);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "evidence.png",
      body: tracked.stream,
      contentLength: String(totalBytes),
      idempotencyKey: key,
    });

    await expectApiError(response, 422, "VALIDATION_FAILED", { reason });
    expect(tracked.deliveredBytes).toBeLessThan(totalBytes);
    expect(await countFileLedger()).toEqual(NOTHING_WRITTEN);
  });

  it("refuses a replacement and a tombstone without a key and changes nothing", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng()));

    await expectApiError(
      await sendUpload({
        cookie: owner.cookie,
        filename: "v2.png",
        body: syntheticPng(4096),
        fileId: file.file.id,
        idempotencyKey: null,
      }),
      422,
      "VALIDATION_FAILED",
      { reason: "IDEMPOTENCY_KEY_REQUIRED" },
    );
    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, owner.cookie, {
        idempotencyKey: null,
      }),
      422,
      "VALIDATION_FAILED",
      { reason: "IDEMPOTENCY_KEY_REQUIRED" },
    );
    await expectApiError(
      await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, owner.cookie, {
        idempotencyKey: "bad key!",
      }),
      422,
      "VALIDATION_FAILED",
      { reason: "IDEMPOTENCY_KEY_INVALID" },
    );

    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
    expect(await deletedAtOf(file.file.id)).toBeNull();
  });
});

describe("retried upload", () => {
  it("replays the stored result after hashing the body, with no reservation or R2 write", async () => {
    const bytes = syntheticPng(40_000);
    const first = await created(await uploadWithKey("upload-1", bytes));
    const keysBefore = await listObjectKeys();

    const tracked = chunkedStream(bytes, bytes.byteLength, { chunkSize: 4096 });
    const retry = await sendUpload({
      cookie: owner.cookie,
      filename: "evidence.png",
      body: tracked.stream,
      contentLength: String(bytes.byteLength),
      idempotencyKey: "upload-1",
    });

    expect(await created(retry)).toEqual(first);
    expect(tracked.deliveredBytes).toBe(bytes.byteLength);
    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
    expect(await listObjectKeys()).toEqual(keysBefore);
  });

  it("replays a retried replacement, also after the attachment was tombstoned", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng()));
    const v2Bytes = syntheticPng(4096, 0x66);
    const v2 = await created(await uploadWithKey("replace-1", v2Bytes, { fileId: file.file.id, filename: "v2.png" }));
    expect((await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, owner.cookie)).status).toBe(200);
    const before = await countFileLedger();

    expect(
      await created(await uploadWithKey("replace-1", v2Bytes, { fileId: file.file.id, filename: "v2.png" })),
    ).toEqual(v2);
    expect(await created(await uploadWithKey("upload-1", syntheticPng()))).toEqual(file);
    expect(await countFileLedger()).toEqual(before);
  });

  it("answers a retry from a member suspended since with 403, not the stored result", async () => {
    const staff = await createSignedInMember("staff", "staff@dotteam.test");
    await created(await uploadWithKey("upload-1", syntheticPng(), { member: staff }));
    await setMemberStatus(staff.userId, "suspended");

    await expectApiError(await uploadWithKey("upload-1", syntheticPng(), { member: staff }), 403, "FORBIDDEN");
  });

  it("checks the actor before replaying when suspension lands after the route gate", async () => {
    const staff = await createSignedInMember("staff", "staff@dotteam.test");
    const bytes = syntheticPng();
    const file = await created(await uploadWithKey("upload-1", bytes, { member: staff }));
    expect(
      (
        await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, staff.cookie, {
          idempotencyKey: "delete-1",
        })
      ).status,
    ).toBe(200);
    await setMemberStatus(staff.userId, "suspended");
    const before = await countFileLedger();

    // Service calls stand in for a request that passed the gate just before the suspension.
    expect(
      await uploadFileRevision(env, {
        userId: staff.userId,
        transport: "web",
        idempotencyKey: "upload-1",
        filename: "evidence.png",
        contentLength: String(bytes.byteLength),
        body: chunkedStream(bytes).stream,
      }),
    ).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(
      await tombstoneFileReference(env.DB, {
        userId: staff.userId,
        fileId: file.file.id,
        transport: "web",
        idempotencyKey: "delete-1",
      }),
    ).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await countFileLedger()).toEqual(before);
  });

  it("scopes keys to the actor, so another member's identical key creates its own upload", async () => {
    const staff = await createSignedInMember("staff", "staff@dotteam.test");
    const mine = await created(await uploadWithKey("shared-key", syntheticPng()));

    const theirs = await created(await uploadWithKey("shared-key", syntheticPng(), { member: staff }));

    expect(theirs.file.id).not.toBe(mine.file.id);
    expect((await countFileLedger()).revisions).toBe(2);
  });

  it("answers an interrupted retry with 422 and writes nothing", async () => {
    const bytes = syntheticPng(64 * 1024);
    await created(await uploadWithKey("upload-1", bytes));

    const retry = await sendUpload({
      cookie: owner.cookie,
      filename: "evidence.png",
      body: chunkedStream(bytes, bytes.byteLength, { chunkSize: 8 * 1024, errorAfterBytes: 16 * 1024 })
        .stream,
      contentLength: String(bytes.byteLength),
      idempotencyKey: "upload-1",
    });

    await expectApiError(retry, 422, "VALIDATION_FAILED", { reason: "UPLOAD_INTERRUPTED" });
    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
  });

  it.each([
    ["longer", 8 * 1024 + 1],
    ["shorter", 8 * 1024 - 1],
  ])("answers a retry whose body is %s than its Content-Length with 422 and writes nothing", async (_, bodyBytes) => {
    const bytes = syntheticPng(8 * 1024);
    await created(await uploadWithKey("upload-1", bytes));

    const retry = await sendUpload({
      cookie: owner.cookie,
      filename: "evidence.png",
      body: chunkedStream(bytes, bodyBytes, { chunkSize: 1024 }).stream,
      contentLength: String(bytes.byteLength),
      idempotencyKey: "upload-1",
    });

    await expectApiError(retry, 422, "VALIDATION_FAILED", { reason: "LENGTH_MISMATCH" });
    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
    expect(await listObjectKeys()).toHaveLength(1);
  });
});

async function hardPurge(fileId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM file_revision WHERE file_object_id = ?").bind(fileId),
    env.DB.prepare("DELETE FROM file_object WHERE id = ?").bind(fileId),
  ]);
}

describe("retry after the right to modify changed", () => {
  let staff: TestMember;
  let director: TestMember;

  beforeEach(async () => {
    staff = await createSignedInMember("staff", "staff@dotteam.test");
    director = await createSignedInMember("director", "director@dotteam.test");
    // TASK-058: a manager modifies only an attachment it can read, here as
    // evidence on a project of the team both members share.
    await insertTeam("idem-team", [staff.userId, director.userId]);
    await insertEvidenceProject({
      projectId: "idem-project",
      ownerUserId: owner.userId,
      createdByUserId: owner.userId,
      teamIds: ["idem-team"],
      taskIds: ["idem-task"],
    });
  });

  async function attachAsEvidence(file: UploadedFileBody): Promise<void> {
    await insertFileEvidence({ taskId: "idem-task", fileRevisionId: file.revision.id, addedByUserId: staff.userId });
  }

  it("answers a manager demoted to staff with 403 on a retried replacement of someone else's attachment", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng(), { member: staff }));
    await attachAsEvidence(file);
    const replace = () =>
      uploadWithKey("replace-1", syntheticPng(4096, 0x41), {
        member: director,
        fileId: file.file.id,
        filename: "v2.png",
      });
    const v2 = await created(await replace());
    expect(await created(await replace())).toEqual(v2);
    await setMemberRole(director.userId, "staff");
    const before = await countFileLedger();

    await expectApiError(await replace(), 403, "FORBIDDEN");
    expect(await countFileLedger()).toEqual(before);
  });

  it("replays a manager's retried tombstone of someone else's attachment until the manager is demoted", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng(), { member: staff }));
    await attachAsEvidence(file);
    const tombstone = () =>
      sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, director.cookie, { idempotencyKey: "delete-1" });
    expect((await tombstone()).status).toBe(200);
    const afterTombstone = await countFileLedger();

    const retry = await tombstone();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ok: true });
    await setMemberRole(director.userId, "staff");

    await expectApiError(await tombstone(), 403, "FORBIDDEN");
    expect(await countFileLedger()).toEqual(afterTombstone);
  });

  it("answers a manager removed from the project's team with 404 on a retried tombstone and replacement", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng(), { member: staff }));
    await attachAsEvidence(file);
    const replace = () =>
      uploadWithKey("replace-1", syntheticPng(4096, 0x44), {
        member: director,
        fileId: file.file.id,
        filename: "v2.png",
      });
    const tombstone = () =>
      sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, director.cookie, { idempotencyKey: "delete-1" });
    await created(await replace());
    expect((await tombstone()).status).toBe(200);
    await removeTeamMembership("idem-team", director.userId);
    const before = await countFileLedger();

    await expectApiError(await replace(), 404, "NOT_FOUND");
    await expectApiError(await tombstone(), 404, "NOT_FOUND");
    expect(await countFileLedger()).toEqual(before);
  });

  it("lets the uploader replay a replacement and tombstone of their own attachment", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng(), { member: staff }));
    const replace = () =>
      uploadWithKey("replace-1", syntheticPng(4096, 0x42), {
        member: staff,
        fileId: file.file.id,
        filename: "v2.png",
      });
    const tombstone = () =>
      sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, staff.cookie, { idempotencyKey: "delete-1" });
    const v2 = await created(await replace());
    expect((await tombstone()).status).toBe(200);
    const before = await countFileLedger();

    expect(await created(await replace())).toEqual(v2);
    expect((await tombstone()).status).toBe(200);
    expect(await countFileLedger()).toEqual(before);
  });

  it("replays a retry naming a hard-purged attachment only for a manager", async () => {
    const mine = await created(await uploadWithKey("upload-1", syntheticPng(), { member: staff }));
    const replace = (idempotencyKey: string) =>
      uploadWithKey(idempotencyKey, syntheticPng(4096, 0x43), {
        member: staff,
        fileId: mine.file.id,
        filename: "v2.png",
      });
    await created(await replace("replace-1"));
    const ownerFile = await created(await uploadWithKey("upload-1", syntheticPng()));
    const tombstone = () =>
      sendFileRequest("DELETE", `/api/v1/files/${ownerFile.file.id}`, owner.cookie, { idempotencyKey: "delete-1" });
    expect((await tombstone()).status).toBe(200);
    await hardPurge(mine.file.id);
    await hardPurge(ownerFile.file.id);

    // The uploader can no longer be proven once the reference is gone.
    await expectApiError(await replace("replace-1"), 403, "FORBIDDEN");
    await expectApiError(await replace("replace-2"), 404, "NOT_FOUND");
    expect((await tombstone()).status).toBe(200);
  });
});

describe("conflicting key", () => {
  it("answers different bytes of the same size with 409 PAYLOAD_MISMATCH", async () => {
    await created(await uploadWithKey("upload-1", syntheticPng(2048, 0x11)));

    const response = await uploadWithKey("upload-1", syntheticPng(2048, 0x12));

    await expectApiError(response, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
  });

  it("answers a different size with 409 before reading the body", async () => {
    await created(await uploadWithKey("upload-1", syntheticPng(2048)));
    const totalBytes = 8 * 1024 * 1024;
    const tracked = chunkedStream(syntheticPng(64), totalBytes);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "evidence.png",
      body: tracked.stream,
      contentLength: String(totalBytes),
      idempotencyKey: "upload-1",
    });

    await expectApiError(response, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    expect(tracked.deliveredBytes).toBeLessThan(totalBytes);
    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
  });

  it("answers the same bytes under another filename or operation with 409", async () => {
    const bytes = syntheticPng();
    const file = await created(await uploadWithKey("upload-1", bytes));

    for (const response of [
      await uploadWithKey("upload-1", bytes, { filename: "renamed.png" }),
      await uploadWithKey("upload-1", bytes, { fileId: file.file.id }),
      await sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, owner.cookie, {
        idempotencyKey: "upload-1",
      }),
    ]) {
      await expectApiError(response, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    }
    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
    expect(await deletedAtOf(file.file.id)).toBeNull();
  });

  it("answers another filename or attachment with 409 before reading the body", async () => {
    const totalBytes = 8 * 1024 * 1024;
    const upload = (idempotencyKey: string, filename: string, fileId?: string) => {
      const tracked = chunkedStream(syntheticPng(64), totalBytes);
      const response = sendUpload({
        cookie: owner.cookie,
        filename,
        body: tracked.stream,
        contentLength: String(totalBytes),
        fileId,
        idempotencyKey,
      });
      return { tracked, response };
    };
    const first = await created(await upload("upload-1", "evidence.png").response);
    const other = await created(await uploadWithKey("upload-2", syntheticPng()));
    await created(await upload("replace-1", "evidence.png", first.file.id).response);
    const before = await countFileLedger();

    for (const retry of [
      upload("upload-1", "renamed.png"),
      upload("replace-1", "evidence.png", other.file.id),
    ]) {
      await expectApiError(await retry.response, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
      expect(retry.tracked.deliveredBytes).toBeLessThan(totalBytes);
    }
    expect(await countFileLedger()).toEqual(before);
  });

  it("answers a key older than the 24-hour replay window with 409 REPLAY_WINDOW_EXPIRED", async () => {
    const bytes = syntheticPng();
    await created(await uploadWithKey("upload-1", bytes));
    await env.DB.prepare(
      "UPDATE mutation_receipt SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-25 hours')",
    ).run();

    const response = await uploadWithKey("upload-1", bytes);

    await expectApiError(response, 409, "IDEMPOTENCY_CONFLICT", { reason: "REPLAY_WINDOW_EXPIRED" });
    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
  });
});

/**
 * Forwards to `d1`. After batch 1 (the pre-check read) a 31-day-old receipt
 * for (actor, key) appears; after batch 2 (the guarded write it blocks) the
 * 30-day purge deletes it, so the re-read (batch 3) finds no receipt.
 */
function expiredReceiptPurgedBeforeReread(d1: D1Database, actorId: string, idempotencyKey: string): D1Database {
  let batches = 0;
  return new Proxy(d1, {
    get(target, property) {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements);
          batches += 1;
          if (batches === 1) {
            await insertMutationReceipt({
              actorId,
              idempotencyKey,
              resourceType: FILE_RESOURCE_TYPE,
              resourceId: crypto.randomUUID(),
              resultJson: "{}",
              createdAtModifier: "-31 days",
            });
          } else if (batches === 2) {
            expect(await purgeExpiredMutationReceipts(target)).toBe(1);
          }
          return results;
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("receipt purged between the rejected write and the re-read", () => {
  const expired = { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "REPLAY_WINDOW_EXPIRED" };

  it("answers an upload with 409 REPLAY_WINDOW_EXPIRED and removes its object", async () => {
    const bytes = syntheticPng();
    const racing = expiredReceiptPurgedBeforeReread(env.DB, owner.userId, "race-1");

    const result = await uploadFileRevision(
      { DB: racing, FILES: env.FILES },
      {
        userId: owner.userId,
        transport: "web",
        idempotencyKey: "race-1",
        filename: "evidence.png",
        contentLength: String(bytes.byteLength),
        body: chunkedStream(bytes).stream,
      },
    );

    expect(result).toEqual(expired);
    expect(await countFileLedger()).toEqual({ ...NOTHING_WRITTEN, reservations: 1 });
    expect(await listReservations()).toMatchObject([{ status: "failed", failure_reason: "ATTACH_REJECTED" }]);
  });

  it("answers a replacement with 409 REPLAY_WINDOW_EXPIRED and adds no revision", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng()));
    const bytes = syntheticPng(4096, 0x51);
    const racing = expiredReceiptPurgedBeforeReread(env.DB, owner.userId, "race-1");

    const result = await uploadFileRevision(
      { DB: racing, FILES: env.FILES },
      {
        userId: owner.userId,
        transport: "web",
        idempotencyKey: "race-1",
        fileId: file.file.id,
        filename: "v2.png",
        contentLength: String(bytes.byteLength),
        body: chunkedStream(bytes).stream,
      },
    );

    expect(result).toEqual(expired);
    expect(await countFileLedger()).toEqual({ ...ONE_UPLOAD, reservations: 2 });
  });

  it("answers a tombstone with 409 REPLAY_WINDOW_EXPIRED and leaves the attachment live", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng()));
    const racing = expiredReceiptPurgedBeforeReread(env.DB, owner.userId, "race-1");

    const result = await tombstoneFileReference(racing, {
      userId: owner.userId,
      fileId: file.file.id,
      transport: "web",
      idempotencyKey: "race-1",
    });

    expect(result).toEqual(expired);
    expect(await countFileLedger()).toEqual(ONE_UPLOAD);
    expect(await deletedAtOf(file.file.id)).toBeNull();
  });
});

describe("two simultaneous identical uploads", () => {
  /**
   * Starts upload A; once A has streamed part of its body (after its receipt
   * pre-check), upload B with the same key runs to completion, so A always
   * loses the receipt race at its attach batch.
   */
  async function raceUploads(aBytes: Uint8Array, bBytes: Uint8Array) {
    let bResponse: Response | undefined;
    const aResponse = await sendUpload({
      cookie: owner.cookie,
      filename: "evidence.png",
      body: chunkedStream(aBytes, aBytes.byteLength, {
        chunkSize: 8 * 1024,
        beforeOffset: {
          offset: 16 * 1024,
          run: async () => {
            bResponse = await uploadWithKey("same-key", bBytes);
          },
        },
      }).stream,
      contentLength: String(aBytes.byteLength),
      idempotencyKey: "same-key",
    });
    if (bResponse === undefined) {
      throw new Error("upload B did not run");
    }
    return { aResponse, bResponse };
  }

  it("lets the loser delete only its own object and replay the winner's result", async () => {
    const bytes = syntheticPng(64 * 1024);

    const { aResponse, bResponse } = await raceUploads(bytes, bytes);

    const winner = await created(bResponse);
    expect(await created(aResponse)).toEqual(winner);
    expect(await countFileLedger()).toEqual({ ...ONE_UPLOAD, reservations: 2 });
    const reservations = await listReservations();
    const loser = reservations.find((reservation) => reservation.id !== winner.revision.id);
    expect(loser).toMatchObject({ status: "failed", failure_reason: "ATTACH_REJECTED" });
    expect(await listObjectKeys()).toEqual([`files/${winner.file.id}/${winner.revision.id}`]);
  });

  it("answers a losing duplicate with different bytes with 409 and keeps the winner's object", async () => {
    const { aResponse, bResponse } = await raceUploads(
      syntheticPng(64 * 1024, 0x21),
      syntheticPng(64 * 1024, 0x22),
    );

    const winner = await created(bResponse);
    await expectApiError(aResponse, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    expect(await countFileLedger()).toEqual({ ...ONE_UPLOAD, reservations: 2 });
    expect(await listObjectKeys()).toEqual([`files/${winner.file.id}/${winner.revision.id}`]);
  });

  it("stores one attachment, audit event, receipt and object for concurrent identical requests", async () => {
    const bytes = syntheticPng(32 * 1024);

    const responses = await Promise.all([
      uploadWithKey("same-key", bytes),
      uploadWithKey("same-key", bytes),
      uploadWithKey("same-key", bytes),
    ]);

    const bodies = await Promise.all(responses.map(created));
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    const counts = await countFileLedger();
    expect({ ...counts, reservations: 0 }).toEqual({ ...ONE_UPLOAD, reservations: 0 });
    expect(await listObjectKeys()).toEqual([`files/${bodies[0]?.file.id}/${bodies[0]?.revision.id}`]);
    expect((await listReservations()).filter((row) => row.status === "attached")).toHaveLength(1);
  });

  it("adds one revision for concurrent identical replacements", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng()));
    const v2Bytes = syntheticPng(16 * 1024, 0x31);

    const responses = await Promise.all([
      uploadWithKey("replace-1", v2Bytes, { fileId: file.file.id }),
      uploadWithKey("replace-1", v2Bytes, { fileId: file.file.id }),
    ]);

    const [first, second] = await Promise.all(responses.map(created));
    expect(second).toEqual(first);
    expect(first?.revision.revisionNumber).toBe(2);
    const counts = await countFileLedger();
    expect({ ...counts, reservations: 0 }).toEqual({
      reservations: 0,
      objects: 1,
      revisions: 2,
      fileAuditEvents: 2,
      receipts: 2,
      r2Objects: 2,
    });
  });
});

describe("retried delete", () => {
  it("replays a retried tombstone with 200 and writes one audit event", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng()));
    const deleteWith = (idempotencyKey: string, fileId = file.file.id) =>
      sendFileRequest("DELETE", `/api/v1/files/${fileId}`, owner.cookie, { idempotencyKey });

    const first = await deleteWith("delete-1");
    expect(first.status).toBe(200);
    const deletedAt = await deletedAtOf(file.file.id);
    const afterFirst = await countFileLedger();

    const retry = await deleteWith("delete-1");

    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ok: true });
    expect(await countFileLedger()).toEqual(afterFirst);
    expect(afterFirst).toEqual({ ...ONE_UPLOAD, fileAuditEvents: 2, receipts: 2 });
    expect(await deletedAtOf(file.file.id)).toBe(deletedAt);
    expect(
      (await listFileAuditEvents()).filter((event) => event.action === FILE_TOMBSTONED_OPERATION),
    ).toHaveLength(1);

    // A new key is a new request: the attachment is gone.
    await expectApiError(await deleteWith("delete-2"), 404, "NOT_FOUND");
    // The same key on another attachment conflicts and leaves it live.
    const other = await created(await uploadWithKey("upload-2", syntheticPng(4096)));
    await expectApiError(await deleteWith("delete-1", other.file.id), 409, "IDEMPOTENCY_CONFLICT", {
      reason: "PAYLOAD_MISMATCH",
    });
    expect(await deletedAtOf(other.file.id)).toBeNull();
  });

  it("tombstones once for concurrent identical deletes", async () => {
    const file = await created(await uploadWithKey("upload-1", syntheticPng()));

    const responses = await Promise.all(
      [0, 1, 2].map(() =>
        sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, owner.cookie, { idempotencyKey: "delete-1" }),
      ),
    );

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(await countFileLedger()).toEqual({ ...ONE_UPLOAD, fileAuditEvents: 2, receipts: 2 });
  });
});
