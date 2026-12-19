import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { count, gte, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  D1_MAX_BOUND_PARAMETERS,
  chunkByBoundParameters,
  maxItemsPerStatement,
} from "../../src/db/bound-parameters";
import { batchInChunks } from "../../src/db/chunked-batch";
import { createDb } from "../../src/db/client";
import { spikeActor, spikeTask } from "../../src/db/schema";
import { utcIsoShiftedFromNowSql } from "../../src/db/utc-timestamp";
import { resetSpikeTables } from "../helpers/db-spike-reset";

const SPIKE_TABLES = [
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "spike_actor",
  "spike_task",
];

// TASK-007 identity tables from 0001_auth_identity.sql.
const AUTH_TABLES = [
  "account",
  "auth_rate_limit",
  "member",
  "session",
  "user",
  "verification",
];

// TASK-008 invitation lifecycle from 0002_invitation_lifecycle.sql.
const INVITATION_TABLES = ["invitation"];

// TASK-009 private upload lifecycle tables from 0003_files_lifecycle.sql.
const FILE_TABLES = ["file_object", "file_revision", "upload_reservation"];

const ALL_TABLES = [
  ...SPIKE_TABLES,
  ...AUTH_TABLES,
  ...INVITATION_TABLES,
  ...FILE_TABLES,
].sort();

const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// spike_actor insert binds id, display_name and the literal 'active' status
// default; the strftime() timestamp defaults are inlined SQL, not parameters.
const SPIKE_ACTOR_INSERT_BUDGET = { boundParametersPerItem: 3 };
const ID_LIST_BUDGET = { boundParametersPerItem: 1 };

beforeEach(async () => {
  await resetSpikeTables();
});

async function listAppTables(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations' ORDER BY name",
  ).all<{ name: string }>();
  return results.map((row) => row.name);
}

async function countSpikeActors(): Promise<number> {
  const [row] = await createDb(env.DB)
    .select({ value: count() })
    .from(spikeActor);
  return row?.value ?? 0;
}

function syntheticActorIds(total: number): string[] {
  return Array.from(
    { length: total },
    (_, index) => `actor-${String(index).padStart(3, "0")}`,
  );
}

describe("D1 spike schema migrations", () => {
  it("applies the drizzle migrations and creates the spike, identity and file tables", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM d1_migrations ORDER BY id",
    ).all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual([
      "0000_spike_schema.sql",
      "0001_auth_identity.sql",
      "0002_invitation_lifecycle.sql",
      "0003_files_lifecycle.sql",
    ]);

    expect(await listAppTables()).toEqual(ALL_TABLES);
  });

  it("re-applies cleanly from scratch after dropping every table", async () => {
    await env.DB.batch(
      [
        "file_revision",
        "file_object",
        "upload_reservation",
        "audit_event",
        "mutation_receipt",
        "outbox_event",
        "spike_task",
        "spike_actor",
        "invitation",
        "member",
        "session",
        "account",
        "verification",
        "auth_rate_limit",
        "user",
        "d1_migrations",
      ].map((table) => env.DB.prepare(`DROP TABLE IF EXISTS ${table}`)),
    );
    expect(await listAppTables()).toEqual([]);

    await applyD1Migrations(env.DB, env.TEST_D1_MIGRATIONS);

    expect(await listAppTables()).toEqual(ALL_TABLES);
    expect(await countSpikeActors()).toBe(0);
  });

  it("gives spike_task a version and last_mutation_id", async () => {
    const db = createDb(env.DB);
    await db.insert(spikeTask).values({ id: "task-1", title: "Synthetic task" });

    const [row] = await db.select().from(spikeTask);
    expect(row).toMatchObject({
      id: "task-1",
      version: 1,
      lastMutationId: null,
    });
  });
});

describe("DEC-029 UTC ISO-8601 timestamps", () => {
  it("defaults text timestamps to strftime('%Y-%m-%dT%H:%M:%SZ', 'now')", async () => {
    const db = createDb(env.DB);
    await db.insert(spikeActor).values({ id: "actor-ts", displayName: "Synthetic" });

    const [row] = await db.select().from(spikeActor);
    expect(row?.status).toBe("active");
    expect(row?.createdAt).toMatch(UTC_ISO_SECOND);
    expect(row?.updatedAt).toMatch(UTC_ISO_SECOND);
  });

  it.each([
    ["space-delimited datetime()", "2026-12-19 10:00:00"],
    ["millisecond toISOString()", "2026-12-19T10:00:00.000Z"],
    ["offset instead of Z", "2026-12-19T10:00:00+07:00"],
    ["calendar-invalid date", "2026-02-30T10:00:00Z"],
    ["non-date text", "not-a-timestamp"],
  ])("rejects a %s value through the CHECK constraint", async (_label, value) => {
    await expect(
      env.DB.prepare(
        "INSERT INTO spike_actor (id, display_name, created_at) VALUES (?, ?, ?)",
      )
        .bind("actor-bad-ts", "Synthetic", value)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    expect(await countSpikeActors()).toBe(0);
  });

  it("filters ranges with strftime-formatted bounds", async () => {
    const db = createDb(env.DB);
    await db.insert(spikeActor).values({ id: "actor-range", displayName: "Synthetic" });

    const recent = await db
      .select({ id: spikeActor.id })
      .from(spikeActor)
      .where(gte(spikeActor.createdAt, utcIsoShiftedFromNowSql("-1 hour")));
    const future = await db
      .select({ id: spikeActor.id })
      .from(spikeActor)
      .where(gte(spikeActor.createdAt, utcIsoShiftedFromNowSql("+1 hour")));

    expect(recent).toEqual([{ id: "actor-range" }]);
    expect(future).toEqual([]);
  });
});

describe("D1 bound-parameter chunk math", () => {
  it("fits the largest item count under the 100-parameter limit", () => {
    expect(D1_MAX_BOUND_PARAMETERS).toBe(100);
    expect(maxItemsPerStatement({ boundParametersPerItem: 1 })).toBe(100);
    expect(maxItemsPerStatement({ boundParametersPerItem: 3 })).toBe(33);
    expect(
      maxItemsPerStatement({ boundParametersPerItem: 5, fixedBoundParameters: 2 }),
    ).toBe(19);
    expect(maxItemsPerStatement({ boundParametersPerItem: 100 })).toBe(1);
  });

  it.each([
    [{ boundParametersPerItem: 0 }],
    [{ boundParametersPerItem: 1.5 }],
    [{ boundParametersPerItem: 101 }],
    [{ boundParametersPerItem: 1, fixedBoundParameters: -1 }],
    [{ boundParametersPerItem: 1, fixedBoundParameters: 100 }],
  ])("rejects an unusable budget %o", (budget) => {
    expect(() => maxItemsPerStatement(budget)).toThrow(RangeError);
  });

  it("splits 250 ids into 100 + 100 + 50 and keeps order", () => {
    const ids = syntheticActorIds(250);
    const chunks = chunkByBoundParameters(ids, ID_LIST_BUDGET);

    expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 50]);
    expect(chunks.flat()).toEqual(ids);
    expect(chunkByBoundParameters([], ID_LIST_BUDGET)).toEqual([]);
  });
});

describe("batchInChunks against local D1", () => {
  it("inserts and reads 250 ids with every statement within 100 bound parameters", async () => {
    const db = createDb(env.DB);
    const ids = syntheticActorIds(250);
    const boundParameterCounts: number[] = [];

    const insertResults = await batchInChunks(
      db,
      ids,
      SPIKE_ACTOR_INSERT_BUDGET,
      (chunk) => {
        const statement = db
          .insert(spikeActor)
          .values(chunk.map((id) => ({ id, displayName: `Synthetic ${id}` })));
        boundParameterCounts.push(statement.toSQL().params.length);
        return statement;
      },
    );

    expect(insertResults).toHaveLength(Math.ceil(250 / 33));
    expect(Math.max(...boundParameterCounts)).toBeLessThanOrEqual(D1_MAX_BOUND_PARAMETERS);
    expect(boundParameterCounts.reduce((sum, value) => sum + value, 0)).toBe(250 * 3);
    expect(await countSpikeActors()).toBe(250);

    const selectResults = await batchInChunks(db, ids, ID_LIST_BUDGET, (chunk) =>
      db
        .select({ id: spikeActor.id, createdAt: spikeActor.createdAt })
        .from(spikeActor)
        .where(inArray(spikeActor.id, chunk)),
    );

    expect(selectResults.map((rows) => rows.length)).toEqual([100, 100, 50]);
    const rows = selectResults.flat();
    expect(rows.map((row) => row.id).sort()).toEqual(ids);
    expect(rows.every((row) => UTC_ISO_SECOND.test(row.createdAt))).toBe(true);
  });

  it("rejects an under-declared budget before any statement executes", async () => {
    const db = createDb(env.DB);
    const ids = syntheticActorIds(250);

    await expect(
      batchInChunks(db, ids, { boundParametersPerItem: 1 }, (chunk) =>
        db
          .insert(spikeActor)
          .values(chunk.map((id) => ({ id, displayName: `Synthetic ${id}` }))),
      ),
    ).rejects.toThrow(/above the D1 limit of 100/);
    expect(await countSpikeActors()).toBe(0);
  });

  it("commits all chunks atomically or none of them", async () => {
    const db = createDb(env.DB);
    const ids = [...syntheticActorIds(249), "actor-000"];

    await expect(
      batchInChunks(db, ids, SPIKE_ACTOR_INSERT_BUDGET, (chunk) =>
        db
          .insert(spikeActor)
          .values(chunk.map((id) => ({ id, displayName: `Synthetic ${id}` }))),
      ),
    ).rejects.toThrow();
    expect(await countSpikeActors()).toBe(0);
  });

  it("returns an empty result without calling D1 for no items", async () => {
    const db = createDb(env.DB);
    const results = await batchInChunks(db, [] as string[], ID_LIST_BUDGET, (chunk) =>
      db.select().from(spikeActor).where(inArray(spikeActor.id, chunk)),
    );
    expect(results).toEqual([]);
  });
});
