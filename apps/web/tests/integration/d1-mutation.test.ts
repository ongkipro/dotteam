import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildGuardedMutationBatch,
  executeGuardedMutationBatch,
  purgeExpiredMutationReceipts,
  type GuardedMutationBatchInput,
} from "../../src/db/guarded-mutation-batch";
import {
  prepareGuardedMutation,
  runGuardedMutation,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import { sha256PayloadDigest } from "../../src/lib/payload-digest";
import {
  backdateMutationReceipts,
  readGuardedMutationTables,
  seedSpikeActor,
  seedSpikeTask,
  setSpikeActorStatus,
} from "../helpers/db-mutation-fixture";
import { resetSpikeTables } from "../helpers/db-spike-reset";

const ACTOR = "actor-alpha";
const TASK = "task-1";
const OPERATION = "spike_task.update";

function titleCommand(
  overrides: Partial<GuardedMutationCommand<"spike_task">> = {},
): GuardedMutationCommand<"spike_task"> {
  return {
    actorId: ACTOR,
    transport: "web",
    idempotencyKey: "key-1",
    operation: OPERATION,
    resourceTable: "spike_task",
    resourceId: TASK,
    expectedVersion: 1,
    changes: { title: "Renamed" },
    ...overrides,
  };
}

function expectReady(prepared: PreparedGuardedMutation) {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready mutation, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

function expectSuccess(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result;
}

const UNCHANGED_EMPTY = {
  task: { title: "Original", version: 1, lastMutationId: null },
  mutationReceipts: 0,
  auditEvents: 0,
  outboxEvents: 0,
};

beforeEach(async () => {
  await resetSpikeTables();
  await seedSpikeActor(ACTOR);
  await seedSpikeTask(TASK, "Original");
});

describe("guarded mutation success", () => {
  it("bumps the version and writes exactly one audit, receipt and outbox row in one batch", async () => {
    const result = expectSuccess(await runGuardedMutation(env.DB, titleCommand()));

    expect(result.replayed).toBe(false);
    expect(result.result).toEqual({
      mutationId: expect.any(String),
      resourceType: "spike_task",
      resourceId: TASK,
      version: 2,
    });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: result.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });

    const mutationId = result.result.mutationId;
    const audit = await env.DB.prepare(
      "SELECT actor_id, transport, action, resource_type, resource_id, resource_version, payload_json FROM audit_event WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first();
    expect(audit).toEqual({
      actor_id: ACTOR,
      transport: "web",
      action: OPERATION,
      resource_type: "spike_task",
      resource_id: TASK,
      resource_version: 2,
      payload_json: '{"changes":{"title":"Renamed"},"expectedVersion":1}',
    });

    const receipt = await env.DB.prepare(
      "SELECT actor_id, idempotency_key, operation, payload_digest, resource_version, result_json FROM mutation_receipt WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first<{ result_json: string } & Record<string, unknown>>();
    expect(receipt).toMatchObject({
      actor_id: ACTOR,
      idempotency_key: "key-1",
      operation: OPERATION,
      resource_version: 2,
      payload_digest: await sha256PayloadDigest({
        operation: OPERATION,
        resourceType: "spike_task",
        resourceId: TASK,
        expectedVersion: 1,
        changes: { title: "Renamed" },
      }),
    });
    expect(JSON.parse(receipt?.result_json ?? "null")).toEqual(result.result);

    const outbox = await env.DB.prepare(
      "SELECT event_type, resource_version, status, attempt_count, payload_json FROM outbox_event WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first();
    expect(outbox).toEqual({
      event_type: OPERATION,
      resource_version: 2,
      status: "pending",
      attempt_count: 0,
      payload_json: '{"changes":{"title":"Renamed"}}',
    });
  });
});

describe("guarded mutation conflicts write nothing", () => {
  it("rejects a stale expectedVersion with VERSION_CONFLICT and the current version", async () => {
    await resetSpikeTables();
    await seedSpikeActor(ACTOR);
    await seedSpikeTask(TASK, "Original", 3);

    const result = await runGuardedMutation(env.DB, titleCommand({ expectedVersion: 2 }));

    expect(result).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 3 });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      ...UNCHANGED_EMPTY,
      task: { title: "Original", version: 3, lastMutationId: null },
    });
  });

  it("lets exactly one of two concurrent writers on the same version win", async () => {
    const first = expectReady(
      await prepareGuardedMutation(env.DB, titleCommand({ idempotencyKey: "key-a", changes: { title: "A" } })),
    );
    const second = expectReady(
      await prepareGuardedMutation(env.DB, titleCommand({ idempotencyKey: "key-b", changes: { title: "B" } })),
    );

    const results = await Promise.all([first(), second()]);

    const winners = results.filter((result) => result.ok);
    const losers = results.filter((result) => !result.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ ok: false, code: "VERSION_CONFLICT", currentVersion: 2 }]);
    const winner = expectSuccess(winners[0] as GuardedMutationResult);
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: {
        title: expect.stringMatching(/^[AB]$/),
        version: 2,
        lastMutationId: winner.result.mutationId,
      },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
    const auditMutationIds = await env.DB.prepare("SELECT mutation_id FROM audit_event").all<{
      mutation_id: string;
    }>();
    expect(auditMutationIds.results).toEqual([{ mutation_id: winner.result.mutationId }]);
  });

  it("gives a losing batch no rows even though the winner already reached expected + 1", async () => {
    const base = {
      actorId: ACTOR,
      transport: "cli",
      operation: OPERATION,
      payloadDigest: "digest",
      resourceTable: "spike_task",
      resourceId: TASK,
      expectedVersion: 1,
      auditPayloadJson: "{}",
      outboxPayloadJson: "{}",
    } satisfies Omit<GuardedMutationBatchInput<"spike_task">, "mutationId" | "idempotencyKey" | "changes">;
    const winner = buildGuardedMutationBatch(env.DB, {
      ...base,
      mutationId: "mutation-winner",
      idempotencyKey: "key-winner",
      changes: { title: "Winner" },
    });
    const loser = buildGuardedMutationBatch(env.DB, {
      ...base,
      mutationId: "mutation-loser",
      idempotencyKey: "key-loser",
      changes: { title: "Loser" },
    });

    expect(await executeGuardedMutationBatch(env.DB, winner)).toMatchObject({ applied: true });
    expect(await executeGuardedMutationBatch(env.DB, loser)).toEqual({
      applied: false,
      reason: "guard_rejected",
    });

    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Winner", version: 2, lastMutationId: "mutation-winner" },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
    const loserRows = await env.DB.batch(
      ["audit_event", "mutation_receipt", "outbox_event"].map((table) =>
        env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE mutation_id = ?`).bind("mutation-loser"),
      ),
    );
    expect(loserRows.map((rows) => rows.results[0])).toEqual([{ total: 0 }, { total: 0 }, { total: 0 }]);
  });

  it("returns NOT_FOUND for a missing resource and writes nothing", async () => {
    const result = await runGuardedMutation(env.DB, titleCommand({ resourceId: "task-missing" }));

    expect(result).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await readGuardedMutationTables(TASK)).toEqual(UNCHANGED_EMPTY);
  });
});

describe("guarded mutation revoked actor", () => {
  it.each(["suspended", "removed"] as const)(
    "returns FORBIDDEN for a %s actor and writes nothing",
    async (status) => {
      await setSpikeActorStatus(ACTOR, status);

      const result = await runGuardedMutation(env.DB, titleCommand());

      expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await readGuardedMutationTables(TASK)).toEqual(UNCHANGED_EMPTY);
    },
  );

  it("returns FORBIDDEN for an unknown actor and writes nothing", async () => {
    const result = await runGuardedMutation(env.DB, titleCommand({ actorId: "actor-unknown" }));

    expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readGuardedMutationTables(TASK)).toEqual(UNCHANGED_EMPTY);
  });

  it("rejects in SQL when the actor is revoked after the pre-check", async () => {
    const commit = expectReady(await prepareGuardedMutation(env.DB, titleCommand()));
    await setSpikeActorStatus(ACTOR, "suspended");

    const result = await commit();

    expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readGuardedMutationTables(TASK)).toEqual(UNCHANGED_EMPTY);
  });
});

describe("guarded mutation idempotency", () => {
  it("replays the stored receipt for a duplicate key and payload without a second write", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, titleCommand()));

    const replay = await runGuardedMutation(env.DB, titleCommand());

    expect(replay).toEqual({ ok: true, replayed: true, result: first.result });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("rechecks access before replaying: a revoked actor gets FORBIDDEN, not the receipt", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, titleCommand()));
    await setSpikeActorStatus(ACTOR, "removed");

    const replay = await runGuardedMutation(env.DB, titleCommand());

    expect(replay).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it.each([
    ["a different title", { changes: { title: "Something else" } }],
    ["a different expectedVersion", { expectedVersion: 2 }],
    ["a different operation", { operation: "spike_task.rename" }],
  ])("returns IDEMPOTENCY_CONFLICT for the same key with %s", async (_label, overrides) => {
    const first = expectSuccess(await runGuardedMutation(env.DB, titleCommand()));

    const conflict = await runGuardedMutation(env.DB, titleCommand(overrides));

    expect(conflict).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("treats the same key from a different actor as a separate operation", async () => {
    await seedSpikeActor("actor-beta");
    const first = expectSuccess(await runGuardedMutation(env.DB, titleCommand()));

    const other = expectSuccess(
      await runGuardedMutation(
        env.DB,
        titleCommand({ actorId: "actor-beta", expectedVersion: 2, changes: { title: "Beta" } }),
      ),
    );

    expect(other.replayed).toBe(false);
    expect(other.result.mutationId).not.toBe(first.result.mutationId);
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Beta", version: 3, lastMutationId: other.result.mutationId },
      mutationReceipts: 2,
      auditEvents: 2,
      outboxEvents: 2,
    });
  });

  it("refuses to replay or reuse a key older than the 24-hour window", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, titleCommand()));
    await backdateMutationReceipts("-25 hours");

    const sameAfterWindow = await runGuardedMutation(env.DB, titleCommand());
    const changedAfterWindow = await runGuardedMutation(
      env.DB,
      titleCommand({ expectedVersion: 2, changes: { title: "Late" } }),
    );

    for (const result of [sameAfterWindow, changedAfterWindow]) {
      expect(result).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "replay_window_expired" });
    }
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("still replays a receipt just inside the 24-hour window", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, titleCommand()));
    await backdateMutationReceipts("-23 hours");

    expect(await runGuardedMutation(env.DB, titleCommand())).toEqual({
      ok: true,
      replayed: true,
      result: first.result,
    });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("writes once for two simultaneous identical requests; the other replays the receipt", async () => {
    const results = await Promise.all([
      runGuardedMutation(env.DB, titleCommand()),
      runGuardedMutation(env.DB, titleCommand()),
    ]);

    const [written, replayed] = [...results]
      .map(expectSuccess)
      .sort((left, right) => Number(left.replayed) - Number(right.replayed));
    expect(written?.replayed).toBe(false);
    expect(replayed).toEqual({ ok: true, replayed: true, result: written?.result });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: written?.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("replays the receipt when an identical request loses the batch race after both pre-checks", async () => {
    const first = expectReady(await prepareGuardedMutation(env.DB, titleCommand()));
    const second = expectReady(await prepareGuardedMutation(env.DB, titleCommand()));

    const written = expectSuccess(await first());
    const replayed = await second();

    expect(replayed).toEqual({ ok: true, replayed: true, result: written.result });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: written.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("rolls the whole batch back when the same key with another payload would pass the version guard", async () => {
    const first = expectReady(await prepareGuardedMutation(env.DB, titleCommand()));
    const second = expectReady(
      await prepareGuardedMutation(env.DB, titleCommand({ expectedVersion: 2, changes: { title: "Racer" } })),
    );

    const written = expectSuccess(await first());
    // The second UPDATE matches version 2, but the (actor, key) unique index
    // rejects its receipt, so D1 rolls back its UPDATE, audit and outbox too.
    const conflict = await second();

    expect(conflict).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Renamed", version: 2, lastMutationId: written.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });
});

describe("guarded mutation validation", () => {
  it.each([
    ["an empty idempotency key", { idempotencyKey: "" }, "idempotencyKey"],
    ["an idempotency key with spaces", { idempotencyKey: "key with space" }, "idempotencyKey"],
    ["an over-long idempotency key", { idempotencyKey: "k".repeat(129) }, "idempotencyKey"],
    ["expectedVersion 0", { expectedVersion: 0 }, "expectedVersion"],
    ["a fractional expectedVersion", { expectedVersion: 1.5 }, "expectedVersion"],
    ["an unknown transport", { transport: "email" as never }, "transport"],
    ["an unknown table", { resourceTable: "spike_actor" as never }, "resourceTable"],
    ["no changes", { changes: {} }, "changes"],
    ["a non-mutable column", { changes: { version: 9 } as never }, "changes.version"],
    ["a non-finite value", { changes: { title: Number.NaN } }, "changes.title"],
  ])("rejects %s with VALIDATION_FAILED before touching D1", async (_label, overrides, field) => {
    const result = await runGuardedMutation(env.DB, titleCommand(overrides));

    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED", field });
    expect(await readGuardedMutationTables(TASK)).toEqual(UNCHANGED_EMPTY);
  });
});

describe("mutation receipt purge (DEC-027)", () => {
  it("deletes receipts older than 30 days and keeps audit, outbox and domain rows", async () => {
    const old = expectSuccess(await runGuardedMutation(env.DB, titleCommand({ idempotencyKey: "key-old" })));
    await backdateMutationReceipts("-31 days");
    const recent = expectSuccess(
      await runGuardedMutation(
        env.DB,
        titleCommand({ idempotencyKey: "key-recent", expectedVersion: 2, changes: { title: "Recent" } }),
      ),
    );
    await env.DB.prepare(
      "UPDATE mutation_receipt SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-29 days') WHERE idempotency_key = ?",
    )
      .bind("key-recent")
      .run();

    expect(await purgeExpiredMutationReceipts(env.DB)).toBe(1);

    const remaining = await env.DB.prepare("SELECT mutation_id FROM mutation_receipt").all<{
      mutation_id: string;
    }>();
    expect(remaining.results).toEqual([{ mutation_id: recent.result.mutationId }]);
    expect(old.result.mutationId).not.toBe(recent.result.mutationId);
    expect(await readGuardedMutationTables(TASK)).toEqual({
      task: { title: "Recent", version: 3, lastMutationId: recent.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 2,
      outboxEvents: 2,
    });
    expect(await purgeExpiredMutationReceipts(env.DB)).toBe(0);
  });
});
