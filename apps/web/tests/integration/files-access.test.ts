import type { ApiErrorBody, ApiErrorCode } from "@dotteam/shared/contracts/common";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileModifyAccess } from "../../src/db/file-store";
import { PRIVATE_CACHE_CONTROL } from "../../worker/security-headers";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { insertEvidenceProject, insertFileEvidence, insertTeam } from "../helpers/files-evidence";
import {
  bootstrapSignedInOwner,
  chunkedStream,
  countFileRows,
  createSignedInMember,
  listObjectKeys,
  listReservations,
  resetFilesState,
  sendFileRequest,
  sendUpload,
  setMemberStatus,
  sha256Hex,
  syntheticJpeg,
  syntheticPng,
  type TestMember,
  type UploadedFileBody,
} from "../helpers/files-fixtures";

let owner: TestMember;
let staff: TestMember;

beforeEach(async () => {
  await resetFilesState();
  owner = await bootstrapSignedInOwner();
  staff = await createSignedInMember("staff", "staff@dotteam.test");
});

async function upload(
  member: TestMember,
  filename: string,
  body: Uint8Array,
  fileId?: string,
): Promise<UploadedFileBody> {
  const response = await sendUpload({ cookie: member.cookie, filename, body, fileId });
  expect(response.status).toBe(201);
  return (await response.json()) as UploadedFileBody;
}

async function expectJsonError(
  response: Response,
  status: number,
  error: ApiErrorCode,
): Promise<ApiErrorBody> {
  expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
  expect(response.headers.get("content-disposition")).toBeNull();
  return expectApiError(response, status, error);
}

async function downloadedBytes(response: Response): Promise<Uint8Array> {
  expect(response.status).toBe(200);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Makes `files` readable to `teamMembers` (TASK-058): evidence on a task of an
 * owner-owned project that their team participates in.
 */
async function shareAsEvidence(
  teamMembers: readonly TestMember[],
  files: readonly UploadedFileBody[],
): Promise<void> {
  await insertTeam("access-team", teamMembers.map((member) => member.userId));
  await insertEvidenceProject({
    projectId: "access-project",
    ownerUserId: owner.userId,
    createdByUserId: owner.userId,
    teamIds: ["access-team"],
    taskIds: ["access-task"],
  });
  for (const file of files) {
    await insertFileEvidence({ taskId: "access-task", fileRevisionId: file.revision.id, addedByUserId: owner.userId });
  }
}

describe("download authorization through /files/*", () => {
  it("serves the uploader, and denies requests without a session", async () => {
    const bytes = syntheticPng();
    const { file, revision } = await upload(staff, "evidence.png", bytes);

    expect(await downloadedBytes(await sendFileRequest("GET", `/files/${file.id}`, staff.cookie))).toEqual(bytes);

    for (const path of [`/files/${file.id}`, `/files/${file.id}/revisions/${revision.id}`]) {
      await expectJsonError(await sendFileRequest("GET", path), 401, "AUTH_REQUIRED");
      await expectJsonError(
        await sendFileRequest("GET", path, "__Secure-better-auth.session_token=forged.value"),
        401,
        "AUTH_REQUIRED",
      );
    }
  });

  it("is not served on any origin other than BETTER_AUTH_URL", async () => {
    const { file } = await upload(owner, "evidence.png", syntheticPng());

    await expectJsonError(
      await sendFileRequest("GET", `/files/${file.id}`, owner.cookie, {
        servingOrigin: "https://evil.example",
      }),
      404,
      "NOT_FOUND",
    );
  });

  it.each(["suspended", "removed"] as const)(
    "denies the very next download after the member is %s, with the same cookie",
    async (status) => {
      const { file, revision } = await upload(staff, "evidence.png", syntheticPng());
      expect((await sendFileRequest("GET", `/files/${file.id}`, staff.cookie)).status).toBe(200);

      await setMemberStatus(staff.userId, status);

      for (const path of [`/files/${file.id}`, `/files/${file.id}/revisions/${revision.id}`]) {
        await expectJsonError(await sendFileRequest("GET", path, staff.cookie), 403, "FORBIDDEN");
      }
      await expectJsonError(
        await sendUpload({ cookie: staff.cookie, filename: "late.png", body: syntheticPng() }),
        403,
        "FORBIDDEN",
      );
      expect(await listReservations()).toHaveLength(1);
    },
  );

  it("answers unknown files, foreign revisions and raw object keys with 404", async () => {
    const first = await upload(owner, "first.png", syntheticPng());
    const second = await upload(owner, "second.png", syntheticPng(4096));

    for (const path of [
      `/files/${crypto.randomUUID()}`,
      `/files/${second.file.id}/revisions/${first.revision.id}`,
      `/files/${first.file.id}/revisions/${crypto.randomUUID()}`,
      `/files/files/${first.file.id}/${first.revision.id}`,
      `/files/raw?key=files/${second.file.id}/${second.revision.id}`,
    ]) {
      await expectJsonError(await sendFileRequest("GET", path, owner.cookie), 404, "NOT_FOUND");
    }
  });
});

describe("attached revision whose R2 object is unavailable", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function uploadedObjectKey(): Promise<string> {
    const [reservation] = await listReservations();
    const objectKey = reservation?.object_key ?? "";
    expect(objectKey).not.toBe("");
    return objectKey;
  }

  it("answers 503 TEMPORARILY_UNAVAILABLE without revealing the object key", async () => {
    const { file, revision } = await upload(owner, "evidence.png", syntheticPng());
    const objectKey = await uploadedObjectKey();
    await env.FILES.delete(objectKey);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    for (const path of [`/files/${file.id}`, `/files/${file.id}/revisions/${revision.id}`]) {
      const response = await sendFileRequest("GET", path, owner.cookie);
      const text = await response.clone().text();
      expect(text).not.toContain(objectKey);
      expect(text).not.toContain(revision.id);
      const envelope = await expectJsonError(response, 503, "TEMPORARILY_UNAVAILABLE");
      expect(consoleError).toHaveBeenLastCalledWith(
        "attached file revision has no object",
        envelope.requestId,
        revision.id,
      );
    }
    expect(await countFileRows()).toEqual({ objects: 1, revisions: 1 });
  });

  it("answers 503 and logs the request ID when the object size differs from the revision", async () => {
    const { file, revision } = await upload(owner, "evidence.png", syntheticPng());
    const objectKey = await uploadedObjectKey();
    await env.FILES.put(objectKey, new Uint8Array(7));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await sendFileRequest("GET", `/files/${file.id}`, owner.cookie);

    const text = await response.clone().text();
    expect(text).not.toContain(objectKey);
    const envelope = await expectJsonError(response, 503, "TEMPORARILY_UNAVAILABLE");
    expect(consoleError).toHaveBeenLastCalledWith(
      "file object size differs from its revision",
      envelope.requestId,
      revision.id,
    );
  });
});

describe("readFileModifyAccess", () => {
  it("answers forbidden to an inactive caller before revealing whether the file exists", async () => {
    const { file } = await upload(staff, "mine.png", syntheticPng());
    const unknownFileId = crypto.randomUUID();

    expect(await readFileModifyAccess(env.DB, file.id, staff.userId)).toBe("allowed");
    expect(await readFileModifyAccess(env.DB, unknownFileId, staff.userId)).toBe("not_found");

    await setMemberStatus(staff.userId, "suspended");

    expect(await readFileModifyAccess(env.DB, file.id, staff.userId)).toBe("forbidden");
    expect(await readFileModifyAccess(env.DB, unknownFileId, staff.userId)).toBe("forbidden");
    expect(await readFileModifyAccess(env.DB, unknownFileId, crypto.randomUUID())).toBe("forbidden");
  });
});

describe("revision pinning after replacement", () => {
  it("serves the latest revision by default and every pinned revision unchanged", async () => {
    const v1Bytes = syntheticPng(2048, 0x01);
    const v2Bytes = syntheticJpeg(3000, 0x02);
    const v1 = await upload(owner, "design-v1.png", v1Bytes);

    const v2 = await upload(owner, "design-v2.jpg", v2Bytes, v1.file.id);

    expect(v2.file.id).toBe(v1.file.id);
    expect(v2.revision).toMatchObject({ revisionNumber: 2, contentType: "image/jpeg" });
    expect(v2.revision.id).not.toBe(v1.revision.id);

    const latest = await sendFileRequest("GET", `/files/${v1.file.id}`, owner.cookie);
    expect(latest.headers.get("content-type")).toBe("image/jpeg");
    expect(latest.headers.get("content-disposition")).toContain('filename="design-v2.jpg"');
    expect(await downloadedBytes(latest)).toEqual(v2Bytes);

    const pinned = await sendFileRequest(
      "GET",
      `/files/${v1.file.id}/revisions/${v1.revision.id}`,
      owner.cookie,
    );
    expect(pinned.headers.get("content-type")).toBe("image/png");
    expect(pinned.headers.get("content-disposition")).toContain('filename="design-v1.png"');
    const pinnedBytes = await downloadedBytes(pinned);
    expect(pinnedBytes).toEqual(v1Bytes);
    expect(await sha256Hex(pinnedBytes)).toBe(v1.revision.sha256);

    const revisions = await env.DB.prepare(
      "SELECT id, revision_number, object_key, sha256 FROM file_revision WHERE file_object_id = ? ORDER BY revision_number",
    )
      .bind(v1.file.id)
      .all<{ id: string; revision_number: number; object_key: string; sha256: string }>();
    expect(revisions.results.map((row) => [row.id, row.revision_number, row.sha256])).toEqual([
      [v1.revision.id, 1, v1.revision.sha256],
      [v2.revision.id, 2, v2.revision.sha256],
    ]);
    expect(revisions.results[0]?.object_key).not.toBe(revisions.results[1]?.object_key);
    expect(await listObjectKeys()).toHaveLength(2);
  });

  it("lets only the uploader or a file manager role replace an attachment", async () => {
    const director = await createSignedInMember("director", "director@dotteam.test");
    const ownerFile = await upload(owner, "owner.png", syntheticPng());
    const staffFile = await upload(staff, "staff.png", syntheticPng());
    await shareAsEvidence([staff, director], [ownerFile, staffFile]);

    await expectJsonError(
      await sendUpload({
        cookie: staff.cookie,
        filename: "takeover.png",
        body: syntheticPng(),
        fileId: ownerFile.file.id,
      }),
      403,
      "FORBIDDEN",
    );
    expect(await listReservations()).toHaveLength(2);

    const staffReplacement = await upload(staff, "staff-v2.png", syntheticPng(4096), staffFile.file.id);
    expect(staffReplacement.revision.revisionNumber).toBe(2);
    const directorReplacement = await upload(
      director,
      "staff-v3.png",
      syntheticPng(8192),
      staffFile.file.id,
    );
    expect(directorReplacement.revision.revisionNumber).toBe(3);

    await expectJsonError(
      await sendUpload({
        cookie: owner.cookie,
        filename: "ghost.png",
        body: syntheticPng(),
        fileId: crypto.randomUUID(),
      }),
      404,
      "NOT_FOUND",
    );
  });
});

describe("cross-site request forgery on cookie-authenticated /api/v1/* writes", () => {
  const REJECTED_ORIGINS = [
    ["a foreign Origin", "https://attacker.example"],
    ["a sibling scheme Origin", AUTH_ORIGIN.replace("https://", "http://")],
    ["an opaque null Origin", "null"],
    ["a missing Origin", null],
  ] as const;

  async function expectOriginMismatch(response: Response): Promise<void> {
    expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    expect(response.headers.get("set-cookie")).toBeNull();
    await expectApiError(response, 403, "FORBIDDEN", { reason: "ORIGIN_MISMATCH" });
  }

  it.each(REJECTED_ORIGINS)(
    "refuses an upload with %s before reserving, reading the body or writing R2",
    async (_label, origin) => {
      // Within the size cap, so a handler that ran would have read every byte.
      const totalBytes = 8 * 1024 * 1024;
      const body = chunkedStream(syntheticPng(64), totalBytes);

      await expectOriginMismatch(
        await sendUpload({
          cookie: owner.cookie,
          filename: "forged.png",
          body: body.stream,
          contentLength: String(totalBytes),
          origin,
        }),
      );

      expect(body.deliveredBytes).toBeLessThan(totalBytes);
      expect(await listReservations()).toEqual([]);
      expect(await countFileRows()).toEqual({ objects: 0, revisions: 0 });
      expect(await listObjectKeys()).toEqual([]);
    },
  );

  it.each(REJECTED_ORIGINS)("refuses a replacement with %s", async (_label, origin) => {
    const { file } = await upload(owner, "evidence.png", syntheticPng());

    await expectOriginMismatch(
      await sendUpload({
        cookie: owner.cookie,
        filename: "forged.png",
        body: syntheticPng(4096),
        fileId: file.id,
        origin,
      }),
    );

    expect(await listReservations()).toHaveLength(1);
    expect(await countFileRows()).toEqual({ objects: 1, revisions: 1 });
    expect(await listObjectKeys()).toHaveLength(1);
  });

  it.each(REJECTED_ORIGINS)("refuses a tombstone with %s", async (_label, origin) => {
    const { file } = await upload(owner, "evidence.png", syntheticPng());

    await expectOriginMismatch(
      await sendFileRequest("DELETE", `/api/v1/files/${file.id}`, owner.cookie, { origin }),
    );

    const row = await env.DB.prepare("SELECT deleted_at FROM file_object WHERE id = ?")
      .bind(file.id)
      .first<{ deleted_at: string | null }>();
    expect(row?.deleted_at).toBeNull();
    expect((await sendFileRequest("GET", `/files/${file.id}`, owner.cookie)).status).toBe(200);
  });

  it("accepts same-origin uploads, replacements and tombstones", async () => {
    const created = await upload(owner, "evidence.png", syntheticPng());
    const replaced = await upload(owner, "evidence-v2.png", syntheticPng(4096), created.file.id);
    expect(replaced.revision.revisionNumber).toBe(2);

    const deleted = await sendFileRequest("DELETE", `/api/v1/files/${created.file.id}`, owner.cookie, {
      origin: AUTH_ORIGIN,
    });

    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
  });

  it("leaves GET downloads unaffected by a missing or foreign Origin", async () => {
    const bytes = syntheticPng();
    const { file } = await upload(owner, "evidence.png", bytes);

    for (const origin of [null, "https://attacker.example"]) {
      const response = await sendFileRequest("GET", `/files/${file.id}`, owner.cookie, { origin });
      expect(await downloadedBytes(response)).toEqual(bytes);
    }
  });
});

describe("tombstoned delete", () => {
  it("tombstones the reference so no revision is served, while keeping the stored revisions", async () => {
    const v1 = await upload(staff, "evidence.png", syntheticPng());
    const v2 = await upload(staff, "evidence-v2.png", syntheticPng(4096), v1.file.id);

    await expectJsonError(
      await sendFileRequest("DELETE", `/api/v1/files/${v1.file.id}`, owner.cookie.replace(/=.*/, "=forged")),
      401,
      "AUTH_REQUIRED",
    );
    const other = await createSignedInMember("staff", "other-staff@dotteam.test");
    await shareAsEvidence([other], [v1]);
    await expectJsonError(
      await sendFileRequest("DELETE", `/api/v1/files/${v1.file.id}`, other.cookie),
      403,
      "FORBIDDEN",
    );
    expect((await sendFileRequest("GET", `/files/${v1.file.id}`, other.cookie)).status).toBe(200);

    const deleted = await sendFileRequest("DELETE", `/api/v1/files/${v1.file.id}`, owner.cookie);
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });

    for (const path of [
      `/files/${v1.file.id}`,
      `/files/${v1.file.id}/revisions/${v1.revision.id}`,
      `/files/${v1.file.id}/revisions/${v2.revision.id}`,
    ]) {
      await expectJsonError(await sendFileRequest("GET", path, staff.cookie), 404, "NOT_FOUND");
    }
    await expectJsonError(
      await sendFileRequest("DELETE", `/api/v1/files/${v1.file.id}`, owner.cookie),
      404,
      "NOT_FOUND",
    );
    await expectJsonError(
      await sendUpload({
        cookie: staff.cookie,
        filename: "evidence-v3.png",
        body: syntheticPng(),
        fileId: v1.file.id,
      }),
      404,
      "NOT_FOUND",
    );

    const tombstone = await env.DB.prepare(
      "SELECT deleted_at, deleted_by_user_id FROM file_object WHERE id = ?",
    )
      .bind(v1.file.id)
      .first<{ deleted_at: string; deleted_by_user_id: string }>();
    expect(tombstone?.deleted_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(tombstone?.deleted_by_user_id).toBe(owner.userId);
    // Purge is a separate owner-only action (DEC-027): rows and objects stay.
    expect(await countFileRows()).toEqual({ objects: 1, revisions: 2 });
    expect(await listObjectKeys()).toHaveLength(2);
  });

  it("lets the uploader tombstone their own attachment", async () => {
    const { file } = await upload(staff, "mine.png", syntheticPng());

    const deleted = await sendFileRequest("DELETE", `/api/v1/files/${file.id}`, staff.cookie);

    expect(deleted.status).toBe(200);
    await expectJsonError(await sendFileRequest("GET", `/files/${file.id}`, owner.cookie), 404, "NOT_FOUND");
  });

  it("refuses a tombstone from a suspended uploader", async () => {
    const { file } = await upload(staff, "mine.png", syntheticPng());
    await setMemberStatus(staff.userId, "suspended");

    await expectJsonError(
      await sendFileRequest("DELETE", `/api/v1/files/${file.id}`, staff.cookie),
      403,
      "FORBIDDEN",
    );
    expect((await sendFileRequest("GET", `/files/${file.id}`, owner.cookie)).status).toBe(200);
  });
});
