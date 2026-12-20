import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createUploadValidationStream,
  MAX_UPLOAD_BYTES,
  writeUploadToBucket,
} from "../../src/lib/files/upload-stream";
import {
  PRIVATE_CACHE_CONTROL,
  WORKER_RESPONSE_CONTENT_SECURITY_POLICY,
} from "../../worker/security-headers";
import { expectApiError } from "../helpers/api-envelope";
import {
  bootstrapSignedInOwner,
  chunkedStream,
  countFileLedger,
  countFileRows,
  listObjectKeys,
  listReservations,
  resetFilesState,
  sendFileRequest,
  sendUpload,
  setMemberStatus,
  sha256Hex,
  syntheticJpeg,
  syntheticPdf,
  syntheticPng,
  syntheticWebp,
  type TestMember,
  type UploadedFileBody,
} from "../helpers/files-fixtures";

const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

let owner: TestMember;

beforeEach(async () => {
  await resetFilesState();
  owner = await bootstrapSignedInOwner();
});

async function expectValidationFailed(response: Response, reason: string): Promise<void> {
  expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
  await expectApiError(response, 422, "VALIDATION_FAILED", { reason });
}

/**
 * The single reservation was marked failed, nothing was attached, no audit
 * event or receipt was written (TASK-042) and no object remains.
 */
async function expectRejectedReservation(reason: string): Promise<void> {
  const reservations = await listReservations();
  expect(reservations).toHaveLength(1);
  const [reservation] = reservations;
  expect(reservation).toMatchObject({ status: "failed", failure_reason: reason });
  expect(reservation?.object_key).toMatch(/^files\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/);
  expect(reservation?.created_at).toMatch(UTC_ISO_SECOND);
  expect(await countFileRows()).toEqual({ objects: 0, revisions: 0 });
  expect(await env.FILES.head(reservation?.object_key ?? "")).toBeNull();
  expect(await listObjectKeys()).toEqual([]);
  expect(await countFileLedger()).toEqual({
    reservations: 1,
    objects: 0,
    revisions: 0,
    fileAuditEvents: 0,
    receipts: 0,
    r2Objects: 0,
  });
}

async function expectNothingReserved(): Promise<void> {
  expect(await listReservations()).toEqual([]);
  expect(await countFileRows()).toEqual({ objects: 0, revisions: 0 });
  expect(await listObjectKeys()).toEqual([]);
  expect(await countFileLedger()).toEqual({
    reservations: 0,
    objects: 0,
    revisions: 0,
    fileAuditEvents: 0,
    receipts: 0,
    r2Objects: 0,
  });
}

describe("POST /api/v1/files success", () => {
  it("reserves, streams, hashes and attaches a PNG, then serves it privately", async () => {
    const bytes = syntheticPng(40_000);

    const response = await sendUpload({ cookie: owner.cookie, filename: "evidence.png", body: bytes });

    expect(response.status).toBe(201);
    const body = (await response.json()) as UploadedFileBody;
    expect(body.revision).toEqual({
      id: expect.any(String),
      revisionNumber: 1,
      filename: "evidence.png",
      contentType: "image/png",
      byteSize: bytes.byteLength,
      sha256: await sha256Hex(bytes),
    });

    const [reservation] = await listReservations();
    expect(reservation).toMatchObject({
      id: body.revision.id,
      kind: "create",
      file_object_id: body.file.id,
      status: "attached",
      failure_reason: null,
      declared_byte_size: bytes.byteLength,
      object_key: `files/${body.file.id}/${body.revision.id}`,
    });
    const revision = await env.DB.prepare(
      "SELECT file_object_id, object_key, content_type, byte_size, sha256, created_by_user_id, created_at FROM file_revision WHERE id = ?",
    )
      .bind(body.revision.id)
      .first<Record<string, unknown>>();
    expect(revision).toMatchObject({
      file_object_id: body.file.id,
      object_key: reservation?.object_key,
      content_type: "image/png",
      byte_size: bytes.byteLength,
      sha256: body.revision.sha256,
      created_by_user_id: owner.userId,
    });
    expect(revision?.created_at).toMatch(UTC_ISO_SECOND);

    const stored = await env.FILES.get(reservation?.object_key ?? "");
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(bytes);

    const download = await sendFileRequest("GET", `/files/${body.file.id}`, owner.cookie);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("image/png");
    expect(download.headers.get("content-length")).toBe(String(bytes.byteLength));
    expect(download.headers.get("content-disposition")).toBe(
      `attachment; filename="evidence.png"; filename*=UTF-8''evidence.png`,
    );
    expect(download.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    expect(download.headers.get("content-security-policy")).toBe(
      WORKER_RESPONSE_CONTENT_SECURITY_POLICY,
    );
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
  });

  it.each([
    ["report.pdf", syntheticPdf(), "application/pdf"],
    ["photo.JPEG", syntheticJpeg(), "image/jpeg"],
    ["photo.jpg", syntheticJpeg(), "image/jpeg"],
    ["shot.webp", syntheticWebp(), "image/webp"],
  ] as const)("accepts allowlisted %s as %s", async (filename, bytes, contentType) => {
    const response = await sendUpload({ cookie: owner.cookie, filename, body: bytes });

    expect(response.status).toBe(201);
    const body = (await response.json()) as UploadedFileBody;
    expect(body.revision.contentType).toBe(contentType);
    expect(body.revision.sha256).toBe(await sha256Hex(bytes));
  });

  it("checks the signature across tiny chunks and hashes every byte", async () => {
    const bytes = syntheticWebp(300);
    const { stream } = chunkedStream(bytes, bytes.byteLength, { chunkSize: 1 });

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "tiny-chunks.webp",
      body: stream,
      contentLength: String(bytes.byteLength),
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as UploadedFileBody;
    expect(body.revision.sha256).toBe(await sha256Hex(bytes));
    const download = await sendFileRequest("GET", `/files/${body.file.id}`, owner.cookie);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
  });

  it("serves a non-ASCII filename only as an attachment with a safe fallback", async () => {
    const response = await sendUpload({
      cookie: owner.cookie,
      filename: 'Laporan "akhir" 100%.pdf',
      body: syntheticPdf(),
    });
    const body = (await response.json()) as UploadedFileBody;

    const download = await sendFileRequest("GET", `/files/${body.file.id}`, owner.cookie);

    expect(download.headers.get("content-disposition")).toBe(
      `attachment; filename="Laporan _akhir_ 100_.pdf"; filename*=UTF-8''Laporan%20%22akhir%22%20100%25.pdf`,
    );
  });
});

describe("oversize uploads", () => {
  it("rejects an honest Content-Length above the cap before reserving or reading", async () => {
    const tracked = chunkedStream(syntheticPng(64), MAX_UPLOAD_BYTES + 1);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "huge.png",
      body: tracked.stream,
      contentLength: String(MAX_UPLOAD_BYTES + 1),
    });

    await expectValidationFailed(response, "SIZE_LIMIT_EXCEEDED");
    expect(tracked.deliveredBytes).toBeLessThan(MAX_UPLOAD_BYTES);
    await expectNothingReserved();
  });

  it("rejects an absurd Content-Length without numeric overflow", async () => {
    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "huge.png",
      body: syntheticPng(64),
      contentLength: "999999999999999999999999",
    });

    await expectValidationFailed(response, "SIZE_LIMIT_EXCEEDED");
    await expectNothingReserved();
  });

  it("stops streaming at the cap when the body outgrows a Content-Length at the cap", async () => {
    const tracked = chunkedStream(syntheticPng(64), MAX_UPLOAD_BYTES + 1024 * 1024);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "lying.png",
      body: tracked.stream,
      contentLength: String(MAX_UPLOAD_BYTES),
    });

    await expectValidationFailed(response, "SIZE_LIMIT_EXCEEDED");
    expect(tracked.deliveredBytes).toBeLessThan(MAX_UPLOAD_BYTES + 1024 * 1024);
    await expectRejectedReservation("SIZE_LIMIT_EXCEEDED");
  });

  it("rejects a body longer than a small lying Content-Length", async () => {
    const bytes = syntheticPng(8 * 1024);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "lying.png",
      body: chunkedStream(bytes, bytes.byteLength, { chunkSize: 1024 }).stream,
      contentLength: "1024",
    });

    await expectValidationFailed(response, "LENGTH_MISMATCH");
    await expectRejectedReservation("LENGTH_MISMATCH");
  });

  it("rejects a body shorter than its Content-Length", async () => {
    const bytes = syntheticPng(1024);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "short.png",
      body: chunkedStream(bytes).stream,
      contentLength: "4096",
    });

    await expectValidationFailed(response, "LENGTH_MISMATCH");
    await expectRejectedReservation("LENGTH_MISMATCH");
  });

  it.each([
    [null, "LENGTH_REQUIRED"],
    ["12abc", "LENGTH_REQUIRED"],
    ["0", "EMPTY_FILE"],
  ] as const)("rejects Content-Length %s as %s without reserving", async (header, reason) => {
    const bytes = syntheticPng(256);

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "no-length.png",
      body: chunkedStream(bytes).stream,
      contentLength: header,
    });

    await expectValidationFailed(response, reason);
    await expectNothingReserved();
  });
});

describe("file type and signature checks", () => {
  it("rejects bytes whose signature is not allowlisted, whatever the extension", async () => {
    const html = new TextEncoder().encode("<!doctype html><script>alert(1)</script>".padEnd(512, " "));

    const response = await sendUpload({ cookie: owner.cookie, filename: "evidence.png", body: html });

    await expectValidationFailed(response, "SIGNATURE_REJECTED");
    await expectRejectedReservation("SIGNATURE_REJECTED");
  });

  it("rejects a valid signature under another type's extension", async () => {
    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "invoice.pdf",
      body: syntheticPng(),
    });

    await expectValidationFailed(response, "TYPE_MISMATCH");
    await expectRejectedReservation("TYPE_MISMATCH");
  });

  it("rejects a body too short to carry any allowlisted signature", async () => {
    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "stub.png",
      body: new Uint8Array([0x89, 0x50]),
    });

    await expectValidationFailed(response, "SIGNATURE_REJECTED");
    await expectRejectedReservation("SIGNATURE_REJECTED");
  });

  it.each(["page.html", "drawing.svg", "archive.zip", "noextension", ".png"])(
    "rejects filename %s before reserving",
    async (filename) => {
      const response = await sendUpload({ cookie: owner.cookie, filename, body: syntheticPng() });

      await expectValidationFailed(response, "TYPE_NOT_ALLOWED");
      await expectNothingReserved();
    },
  );

  it.each([
    undefined,
    "",
    "../evil.png",
    "dir\\evil.png",
    "line\nbreak.png",
    " padded.png",
    `${"a".repeat(252)}.png`,
    "invoice\u202egnp.pdf",
    "report\u0085.pdf",
    "next\u009fline.png",
    "isolate\u2066gnp.\u2069png",
    "mark\u200f.png",
    "arabic\u061cmark.png",
  ])(
    "rejects invalid filename %j before reserving",
    async (filename) => {
      const response = await sendUpload({ cookie: owner.cookie, filename, body: syntheticPng() });

      await expectValidationFailed(response, "FILENAME_INVALID");
      await expectNothingReserved();
    },
  );
});

describe("interrupted uploads", () => {
  it("marks the reservation failed and attaches nothing when the body errors mid-stream", async () => {
    const bytes = syntheticPng(64 * 1024);
    const tracked = chunkedStream(bytes, bytes.byteLength, {
      chunkSize: 8 * 1024,
      errorAfterBytes: 24 * 1024,
    });

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "dropped.png",
      body: tracked.stream,
      contentLength: String(bytes.byteLength),
    });

    await expectValidationFailed(response, "UPLOAD_INTERRUPTED");
    await expectRejectedReservation("UPLOAD_INTERRUPTED");
  });

  it("never attaches when the member is suspended while bytes are streaming", async () => {
    const bytes = syntheticPng(64 * 1024);
    const tracked = chunkedStream(bytes, bytes.byteLength, {
      chunkSize: 8 * 1024,
      beforeOffset: { offset: 32 * 1024, run: () => setMemberStatus(owner.userId, "suspended") },
    });

    const response = await sendUpload({
      cookie: owner.cookie,
      filename: "revoked-mid-upload.png",
      body: tracked.stream,
      contentLength: String(bytes.byteLength),
    });

    await expectApiError(response, 403, "FORBIDDEN");
    await expectRejectedReservation("ATTACH_REJECTED");
  });
});

describe("immutable object keys", () => {
  it("gives every revision its own key and never reuses one", async () => {
    const keys = new Set<string>();
    for (let index = 0; index < 3; index += 1) {
      const response = await sendUpload({
        cookie: owner.cookie,
        filename: `copy-${index}.png`,
        body: syntheticPng(),
      });
      expect(response.status).toBe(201);
    }
    for (const reservation of await listReservations()) {
      keys.add(reservation.object_key);
    }
    expect(keys.size).toBe(3);
    expect(new Set(await listObjectKeys())).toEqual(keys);

    const [first] = await listReservations();
    await expect(
      env.DB.prepare(
        `INSERT INTO upload_reservation
           (id, kind, file_object_id, object_key, original_filename, declared_byte_size, reserved_by_user_id)
         VALUES (?, 'create', ?, ?, 'dup.png', 10, ?)`,
      )
        .bind(crypto.randomUUID(), crypto.randomUUID(), first?.object_key, owner.userId)
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: upload_reservation\.object_key/);
  });

  it("refuses to overwrite an existing object and leaves it untouched", async () => {
    const existing = syntheticPng(128, 0x44);
    await env.FILES.put("files/existing/revision", existing);
    const replacement = syntheticPng(256, 0x55);

    const outcome = await writeUploadToBucket(env.FILES, {
      objectKey: "files/existing/revision",
      body: chunkedStream(replacement).stream,
      declaredByteSize: replacement.byteLength,
      filename: "replacement.png",
    });

    expect(outcome).toEqual({ ok: false, reason: "OBJECT_KEY_TAKEN" });
    const stored = await env.FILES.get("files/existing/revision");
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(existing);
  });

  // A failing stream rejects the conditional put before it can report the
  // occupied key, so a rejected put must never lead to deleting the key.
  it.each([
    {
      reason: "SIGNATURE_REJECTED",
      body: () =>
        chunkedStream(new TextEncoder().encode("<!doctype html><script>alert(1)</script>".padEnd(512, " ")))
          .stream,
      declaredByteSize: 512,
      filename: "evidence.png",
    },
    {
      reason: "UPLOAD_INTERRUPTED",
      body: () =>
        chunkedStream(syntheticPng(4096), 4096, { chunkSize: 512, errorAfterBytes: 1024 }).stream,
      declaredByteSize: 4096,
      filename: "dropped.png",
    },
    {
      reason: "LENGTH_MISMATCH",
      body: () => chunkedStream(syntheticPng(120), 120, { chunkSize: 120 }).stream,
      declaredByteSize: 20,
      filename: "lying.png",
    },
    {
      reason: "LENGTH_MISMATCH",
      body: () => chunkedStream(syntheticPng(8 * 1024), 8 * 1024, { chunkSize: 1024 }).stream,
      declaredByteSize: 1024,
      filename: "lying-after-full-length.png",
    },
  ] as const)(
    "keeps an existing object when an upload to its key fails with $reason",
    async ({ reason, body, declaredByteSize, filename }) => {
      const objectKey = "files/existing/revision";
      const existing = syntheticPng(128, 0x44);
      await env.FILES.put(objectKey, existing);

      const outcome = await writeUploadToBucket(env.FILES, {
        objectKey,
        body: body(),
        declaredByteSize,
        filename,
      });

      expect(outcome).toEqual({ ok: false, reason });
      const stored = await env.FILES.get(objectKey);
      expect(stored).not.toBeNull();
      expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(existing);
    },
  );
});

describe("validation stream chunk handling", () => {
  it("skips zero-length chunks and still detects the signature split across chunks", async () => {
    const bytes = syntheticPng(64);
    const validation = createUploadValidationStream({
      declaredByteSize: bytes.byteLength,
      maxBytes: MAX_UPLOAD_BYTES,
      filename: "split.png",
    });
    const input = [
      new Uint8Array(0),
      bytes.subarray(0, 3),
      new Uint8Array(0),
      new Uint8Array(0),
      bytes.subarray(3, 20),
      new Uint8Array(0),
      bytes.subarray(20),
    ];
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of input) controller.enqueue(chunk);
        controller.close();
      },
    });

    const forwarded: Uint8Array[] = [];
    const reader = source.pipeThrough(validation.stream).getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      forwarded.push(read.value);
    }

    expect(forwarded.map((chunk) => chunk.byteLength)).toEqual([3, 17, 44]);
    expect(validation.failure).toBeNull();
    expect(validation.result).toEqual({
      contentType: "image/png",
      byteSize: bytes.byteLength,
      sha256: await sha256Hex(bytes),
    });
  });
});
