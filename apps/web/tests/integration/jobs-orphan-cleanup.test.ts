import { epochMsToInstant } from "@dotteam/shared";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { runOrphanUploadCleanup } from "../../src/lib/jobs/orphan-upload-cleanup";
import { listObjectKeys } from "../helpers/files-fixtures";
import { countJobsRows, insertJobsUser, readJobsRuns, resetJobsState, runJobsScheduledTick } from "../helpers/jobs-fixture";

// TASK-080 `orphan_upload_cleanup` (DEC-027): staging keys and
// `uploading`/`failed` reservations older than 24 hours go, R2 before D1;
// an attached revision's row and object always stay.

const UPLOADER = "orphan-uploader";

interface ReservationInput {
  id: string;
  status: "uploading" | "failed" | "attached";
  ageHours: number;
  failureReason?: string;
  withObject?: boolean;
}

function objectKeyOf(id: string): string {
  return `files/file-${id}/${id}`;
}

async function insertReservation(input: ReservationInput): Promise<void> {
  const failureReason = input.status === "failed" ? (input.failureReason ?? "SIGNATURE_REJECTED") : null;
  const createdAt = `strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-${input.ageHours} hours')`;
  await env.DB.prepare(
    `INSERT INTO upload_reservation
       (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, failure_reason,
        reserved_by_user_id, created_at, updated_at)
     VALUES (?, 'create', ?, ?, 'synthetic.png', 2048, ?, ?, ?, ${createdAt}, ${createdAt})`,
  )
    .bind(input.id, `file-${input.id}`, objectKeyOf(input.id), input.status, failureReason, UPLOADER)
    .run();
  if (input.withObject ?? true) {
    await env.FILES.put(objectKeyOf(input.id), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  }
}

/** A `file_object` + `file_revision` that use the reservation's id and key. */
async function insertRevisionFor(reservationId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO file_object (id, created_by_user_id) VALUES (?, ?)").bind(
      `file-${reservationId}`,
      UPLOADER,
    ),
    env.DB.prepare(
      `INSERT INTO file_revision (id, file_object_id, revision_number, object_key, original_filename, content_type,
         byte_size, sha256, created_by_user_id)
       VALUES (?, ?, 1, ?, 'synthetic.png', 'image/png', 2048, ?, ?)`,
    ).bind(reservationId, `file-${reservationId}`, objectKeyOf(reservationId), "a".repeat(64), UPLOADER),
  ]);
}

async function reservationIds(): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT id FROM upload_reservation ORDER BY id").all<{ id: string }>();
  return results.map((row) => row.id);
}

beforeEach(async () => {
  await resetJobsState();
  await insertJobsUser(UPLOADER, "staff");
});

describe("orphan_upload_cleanup", () => {
  it("deletes a 25 h failed key and its reservation and keeps an attached revision", async () => {
    await insertReservation({ id: "r-failed-25h", status: "failed", ageHours: 25 });
    await insertReservation({ id: "r-attached-25h", status: "attached", ageHours: 25 });
    await insertRevisionFor("r-attached-25h");
    await runJobsScheduledTick();
    expect(await reservationIds()).toEqual(["r-attached-25h"]);
    expect(await listObjectKeys()).toEqual([objectKeyOf("r-attached-25h")]);
    expect(await countJobsRows("file_revision")).toBe(1);
    expect(await readJobsRuns("orphan_upload_cleanup")).toEqual([
      expect.objectContaining({ status: "succeeded", processedCount: 1 }),
    ]);
  });

  it("fences and deletes a stale uploading reservation but keeps one younger than 24 h", async () => {
    await insertReservation({ id: "r-uploading-25h", status: "uploading", ageHours: 25 });
    await insertReservation({ id: "r-uploading-23h", status: "uploading", ageHours: 23 });
    await insertReservation({ id: "r-failed-23h", status: "failed", ageHours: 23 });
    await runJobsScheduledTick();
    expect(await reservationIds()).toEqual(["r-failed-23h", "r-uploading-23h"]);
    expect((await listObjectKeys()).sort()).toEqual([objectKeyOf("r-failed-23h"), objectKeyOf("r-uploading-23h")]);
  });

  it("never deletes a key a revision uses, even on a failed reservation", async () => {
    await insertReservation({ id: "r-inconsistent", status: "failed", ageHours: 30 });
    await insertRevisionFor("r-inconsistent");
    await runJobsScheduledTick();
    expect(await reservationIds()).toEqual(["r-inconsistent"]);
    expect(await listObjectKeys()).toEqual([objectKeyOf("r-inconsistent")]);
  });

  it("drops an OBJECT_KEY_TAKEN reservation without touching the foreign object", async () => {
    await insertReservation({ id: "r-taken", status: "failed", ageHours: 25, failureReason: "OBJECT_KEY_TAKEN" });
    await runJobsScheduledTick();
    expect(await reservationIds()).toEqual([]);
    expect(await listObjectKeys()).toEqual([objectKeyOf("r-taken")]);
  });

  it("keeps the reservation when its R2 delete fails and removes it on the next run", async () => {
    await insertReservation({ id: "r-a", status: "failed", ageHours: 25 });
    await insertReservation({ id: "r-b", status: "failed", ageHours: 26 });
    const failingBucket = {
      delete: async (key: string) => {
        if (key === objectKeyOf("r-a")) {
          throw new Error("synthetic R2 outage");
        }
        await env.FILES.delete(key);
      },
    } as unknown as R2Bucket;
    const now = epochMsToInstant(Date.now());
    expect(await runOrphanUploadCleanup({ d1: env.DB, bucket: failingBucket, now })).toEqual({
      processedCount: 1,
      failedCount: 1,
    });
    expect(await reservationIds()).toEqual(["r-a"]);
    expect(await listObjectKeys()).toEqual([objectKeyOf("r-a")]);
    await runJobsScheduledTick();
    expect(await reservationIds()).toEqual([]);
    expect(await listObjectKeys()).toEqual([]);
  });

  it("succeeds when the staging object is already gone", async () => {
    await insertReservation({ id: "r-no-object", status: "failed", ageHours: 25, withObject: false });
    await runJobsScheduledTick();
    expect(await reservationIds()).toEqual([]);
    expect((await readJobsRuns("orphan_upload_cleanup"))[0]?.status).toBe("succeeded");
  });
});
