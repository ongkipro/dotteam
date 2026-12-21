import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GuardedChildStatement } from "../../src/db/guarded-columns";
import {
  runGuardedCreate,
  runGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
} from "../../src/lib/guarded-mutation";
import { sha256PayloadDigest } from "../../src/lib/payload-digest";
import {
  UPDATE_TASKS,
  UPDATE_USERS,
  countUpdateRows,
  restoreUpdateFixture,
  setupUpdateApiFixture,
} from "../helpers/update-fixture";

// Optional `requestPayload` on single guarded creates and updates (TASK-064,
// as TASK-051 for composites): when set, the receipt digests
// `{ operation, resourceType, resourceId (updates), request }` instead of the
// derived write, so a same-key retry replays although its server-derived
// children changed; another request, or the same request on another row, is
// still a mismatch. Absent, the digest is the write itself, byte-for-byte as
// before. Exercised on `daily_checkin`, whose references are
// derived from activity.

beforeAll(async () => {
  await setupUpdateApiFixture();
});

beforeEach(async () => {
  await restoreUpdateFixture();
});

function reference(taskId: string): GuardedChildStatement<"daily_checkin"> {
  return { kind: "insert", table: "daily_checkin_task", values: { task_id: taskId, to_status: "in_review" } };
}

function createCommand(
  key: string,
  wibDate: string,
  children: GuardedChildStatement<"daily_checkin">[],
  requestPayload?: unknown,
): GuardedCreateCommand<"daily_checkin"> {
  return {
    actorId: UPDATE_USERS.staff,
    transport: "web",
    idempotencyKey: key,
    operation: "checkin.submitted",
    resourceTable: "daily_checkin",
    values: { wib_date: wibDate, note: "Synthetic note" },
    children,
    ...(requestPayload === undefined ? {} : { requestPayload }),
  };
}

function updateCommand(
  key: string,
  checkinId: string,
  children: GuardedChildStatement<"daily_checkin">[],
  requestPayload?: unknown,
): GuardedMutationCommand<"daily_checkin"> {
  return {
    actorId: UPDATE_USERS.staff,
    transport: "web",
    idempotencyKey: key,
    operation: "checkin.amended",
    resourceTable: "daily_checkin",
    resourceId: checkinId,
    expectedVersion: 1,
    changes: { note: "Amended" },
    children,
    ...(requestPayload === undefined ? {} : { requestPayload }),
  };
}

async function storedDigest(key: string): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT payload_digest FROM mutation_receipt WHERE idempotency_key = ?")
    .bind(key)
    .first<{ payload_digest: string }>();
  return row?.payload_digest;
}

async function seedCheckin(wibDate: string): Promise<string> {
  const created = await runGuardedCreate(env.DB, createCommand(`seed-${wibDate}`, wibDate, []));
  if (!created.ok) {
    throw new Error(`seeding a check-in failed: ${JSON.stringify(created)}`);
  }
  return created.result.resourceId;
}

describe("single guarded create", () => {
  it("without requestPayload digests the write as before, and other derived children are a mismatch", async () => {
    const children = [reference(UPDATE_TASKS.work)];
    const first = await runGuardedCreate(env.DB, createCommand("create-plain", "2026-12-21", children));
    expect(first.ok).toBe(true);
    expect(await storedDigest("create-plain")).toBe(
      await sha256PayloadDigest({
        operation: "checkin.submitted",
        resourceType: "daily_checkin",
        values: { wib_date: "2026-12-21", note: "Synthetic note" },
        children,
      }),
    );
    const replay = await runGuardedCreate(env.DB, createCommand("create-plain", "2026-12-21", children));
    expect(replay).toMatchObject({ ok: true, replayed: true });
    const before = await countUpdateRows();
    expect(
      await runGuardedCreate(env.DB, createCommand("create-plain", "2026-12-21", [reference(UPDATE_TASKS.review)])),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await countUpdateRows()).toEqual(before);
  });

  it("with requestPayload replays although derived children differ, and refuses another request", async () => {
    const request = { wibDate: "2026-12-22", note: "Synthetic note" };
    const first = await runGuardedCreate(
      env.DB,
      createCommand("create-request", "2026-12-22", [reference(UPDATE_TASKS.work)], request),
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(await storedDigest("create-request")).toBe(
      await sha256PayloadDigest({ operation: "checkin.submitted", resourceType: "daily_checkin", request }),
    );
    const before = await countUpdateRows();
    const replay = await runGuardedCreate(
      env.DB,
      createCommand("create-request", "2026-12-22", [reference(UPDATE_TASKS.review), reference(UPDATE_TASKS.work)], request),
    );
    expect(replay).toEqual({ ok: true, replayed: true, result: first.result });
    expect(
      await runGuardedCreate(
        env.DB,
        createCommand("create-request", "2026-12-22", [reference(UPDATE_TASKS.work)], { ...request, note: "Other" }),
      ),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await countUpdateRows()).toEqual(before);
  });
});

describe("single guarded update", () => {
  it("without requestPayload digests the write as before, and other derived children are a mismatch", async () => {
    const checkinId = await seedCheckin("2026-12-23");
    const children = [reference(UPDATE_TASKS.work)];
    const first = await runGuardedMutation(env.DB, updateCommand("update-plain", checkinId, children));
    expect(first.ok).toBe(true);
    expect(await storedDigest("update-plain")).toBe(
      await sha256PayloadDigest({
        operation: "checkin.amended",
        resourceType: "daily_checkin",
        resourceId: checkinId,
        expectedVersion: 1,
        changes: { note: "Amended" },
        children,
      }),
    );
    expect(await runGuardedMutation(env.DB, updateCommand("update-plain", checkinId, children))).toMatchObject({
      ok: true,
      replayed: true,
    });
    const before = await countUpdateRows();
    expect(
      await runGuardedMutation(env.DB, updateCommand("update-plain", checkinId, [reference(UPDATE_TASKS.review)])),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await countUpdateRows()).toEqual(before);
  });

  it("with requestPayload replays although derived children differ, and refuses another request", async () => {
    const checkinId = await seedCheckin("2026-12-24");
    const request = { wibDate: "2026-12-24", note: "Amended", expectedVersion: 1 };
    const first = await runGuardedMutation(
      env.DB,
      updateCommand("update-request", checkinId, [reference(UPDATE_TASKS.work)], request),
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(await storedDigest("update-request")).toBe(
      await sha256PayloadDigest({
        operation: "checkin.amended",
        resourceType: "daily_checkin",
        resourceId: checkinId,
        request,
      }),
    );
    const before = await countUpdateRows();
    expect(
      await runGuardedMutation(env.DB, updateCommand("update-request", checkinId, [reference(UPDATE_TASKS.review)], request)),
    ).toEqual({ ok: true, replayed: true, result: first.result });
    expect(
      await runGuardedMutation(
        env.DB,
        updateCommand("update-request", checkinId, [reference(UPDATE_TASKS.work)], { ...request, note: "Other" }),
      ),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await countUpdateRows()).toEqual(before);
  });

  it("with requestPayload refuses the same key and request on another row of the table", async () => {
    const firstId = await seedCheckin("2026-12-25");
    const otherId = await seedCheckin("2026-12-26");
    const request = { note: "Amended", expectedVersion: 1 };
    const first = await runGuardedMutation(env.DB, updateCommand("update-other-row", firstId, [], request));
    expect(first.ok).toBe(true);
    const before = await countUpdateRows();
    expect(await runGuardedMutation(env.DB, updateCommand("update-other-row", otherId, [], request))).toEqual({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
      reason: "payload_mismatch",
    });
    expect(await countUpdateRows()).toEqual(before);
    const other = await env.DB.prepare("SELECT note, version FROM daily_checkin WHERE id = ?")
      .bind(otherId)
      .first<{ note: string; version: number }>();
    expect(other).toEqual({ note: "Synthetic note", version: 1 });
  });
});
