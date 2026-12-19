import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  GUARDED_RESOURCE_TABLES,
  NAME_MAX_LENGTH,
  NAME_NORMALIZED_MAX_LENGTH,
  checkGuardedColumnValue,
  quoteIdentifier,
} from "../../src/db/guarded-columns";
import {
  buildGuardedMutationBatch,
  classifyGuardedBatchError,
  executeGuardedMutationBatch,
  parseStoredMutationResult,
  purgeExpiredMutationReceipts,
} from "../../src/db/guarded-mutation-batch";
import {
  constraintFieldErrors,
  prepareGuardedMutation,
  runGuardedMutation,
  type GuardedMutationCommand,
} from "../../src/lib/guarded-mutation";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  insertMutationReceipt,
  readGuardedMutationTables,
  seedActor,
  seedProject,
  seedTeam,
} from "../helpers/db-mutation-fixture";

// TASK-036 guard hardening: typed column specs before SQL, UUID-shaped
// mutation ids, quoted identifiers, duplicate-key detection through
// `error.cause` plus the NOT EXISTS receipt predicate, the purge race and
// unreadable legacy receipts.

const ACTOR = "actor-alpha";
const TEAM = "team-1";
const PROJECT = "project-1";
const MUTATION_ID = "00000000-0000-4000-8000-000000000001";

const UNCHANGED_EMPTY = {
  team: { name: "Original", version: 1, lastMutationId: null },
  mutationReceipts: 0,
  auditEvents: 0,
  outboxEvents: 0,
};

function teamCommand(
  overrides: Partial<GuardedMutationCommand<"team">> = {},
): GuardedMutationCommand<"team"> {
  return {
    actorId: ACTOR,
    transport: "web",
    idempotencyKey: "key-1",
    operation: "team.rename",
    resourceTable: "team",
    resourceId: TEAM,
    expectedVersion: 1,
    changes: { name: "Renamed" },
    ...overrides,
  };
}

function batchInput(mutationId: string, idempotencyKey = "key-1", expectedVersion = 1) {
  return {
    mutationId,
    actorId: ACTOR,
    transport: "web",
    idempotencyKey,
    operation: "team.rename",
    payloadDigest: "digest",
    resourceTable: "team",
    resourceId: TEAM,
    expectedVersion,
    changes: { name: "Batch" },
    auditPayloadJson: "{}",
    outboxPayloadJson: "{}",
  } as const;
}

/** Captures the real error D1 throws for one failing statement. */
async function d1ErrorOf(sql: string): Promise<unknown> {
  try {
    await env.DB.batch([env.DB.prepare(sql)]);
  } catch (error) {
    return error;
  }
  throw new Error(`expected ${sql} to fail`);
}

beforeEach(async () => {
  await resetDomainTables();
  await seedActor(ACTOR);
  await seedTeam(TEAM, "Original");
  await seedProject(PROJECT, ACTOR);
});

describe("typed column specs (TASK-036)", () => {
  it.each([
    ["an empty team name", { name: "" }, "changes.name"],
    ["a team name over the limit", { name: "n".repeat(NAME_MAX_LENGTH + 1) }, "changes.name"],
    [
      "a normalized name over the limit",
      { name_normalized: "n".repeat(NAME_NORMALIZED_MAX_LENGTH + 1) },
      "changes.name_normalized",
    ],
    ["a NULL team name", { name: null }, "changes.name"],
    ["a numeric team name", { name: 42 as never }, "changes.name"],
  ])("rejects %s with a field error before SQL", async (_label, changes, field) => {
    const result = await runGuardedMutation(env.DB, teamCommand({ changes }));

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field, message: expect.any(String) }],
    });
    expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
  });

  it.each([
    ["an unknown lifecycle", { lifecycle: "archived" }, "changes.lifecycle"],
    ["needs_owner outside 0/1", { needs_owner: 2 }, "changes.needs_owner"],
    ["a string needs_owner", { needs_owner: "1" as never }, "changes.needs_owner"],
    ["a fractional needs_owner", { needs_owner: 0.5 }, "changes.needs_owner"],
  ])("rejects a project update with %s instead of hitting the CHECK", async (_label, changes, field) => {
    const result = await runGuardedMutation(env.DB, {
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "key-project",
      operation: "project.update",
      resourceTable: "project",
      resourceId: PROJECT,
      expectedVersion: 1,
      changes,
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field, message: expect.any(String) }],
    });
    const project = await env.DB.prepare("SELECT lifecycle, needs_owner, version FROM project WHERE id = ?")
      .bind(PROJECT)
      .first();
    expect(project).toEqual({ lifecycle: "draft", needs_owner: 0, version: 1 });
  });

  it("rejects an unknown member role with a field error", async () => {
    const result = await runGuardedMutation(env.DB, {
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "key-member",
      operation: "member.role",
      resourceTable: "member",
      resourceId: `member-${ACTOR}`,
      expectedVersion: 1,
      changes: { role: "admin" },
    });

    expect(result).toMatchObject({
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "changes.role", message: "must be one of owner, director, cto, staff" }],
    });
  });

  it("reports every invalid field, not only the first", async () => {
    const result = await runGuardedMutation(
      env.DB,
      teamCommand({ idempotencyKey: "bad key", changes: { name: "", name_normalized: 7 as never } }),
    );

    if (result.ok || result.code !== "VALIDATION_FAILED") {
      throw new Error(`expected VALIDATION_FAILED, got ${JSON.stringify(result)}`);
    }
    expect(result.fieldErrors.map((error) => error.field)).toEqual([
      "idempotencyKey",
      "changes.name",
      "changes.name_normalized",
    ]);
  });

  it.each([
    ["2026-02-28", null],
    ["2024-02-29", null],
    ["0001-01-01", null],
    ["2026-02-30", "must be a calendar date YYYY-MM-DD"],
    ["2025-02-29", "must be a calendar date YYYY-MM-DD"],
    ["2026-13-01", "must be a calendar date YYYY-MM-DD"],
    ["2026-1-01", "must be a calendar date YYYY-MM-DD"],
    ["2026-01-01T00:00:00Z", "must be a calendar date YYYY-MM-DD"],
  ])("checks calendar date %s like the SQLite date(x) IS x CHECK", async (value, message) => {
    expect(checkGuardedColumnValue({ type: "calendar_date", nullable: true }, value)).toBe(message);
    const sqlite = await env.DB.prepare("SELECT date(?) IS ? AS valid").bind(value, value).first<{ valid: number }>();
    expect(sqlite?.valid === 1).toBe(message === null);
  });
});

describe("mutation id and identifiers (TASK-036)", () => {
  it.each(["mutation-1", "00000000-0000-4000-8000-00000000000G", "00000000-0000-4000-8000-00000000000A", ""])(
    "refuses to build a batch with the non-UUID-shaped mutation id %j",
    (mutationId) => {
      expect(() => buildGuardedMutationBatch(env.DB, batchInput(mutationId))).toThrow(TypeError);
    },
  );

  it("quotes every allowlisted identifier and rejects anything else", () => {
    expect(quoteIdentifier("team_membership")).toBe('"team_membership"');
    for (const [table, spec] of Object.entries(GUARDED_RESOURCE_TABLES)) {
      expect(quoteIdentifier(table)).toBe(`"${table}"`);
      for (const column of Object.keys(spec.columns)) {
        expect(quoteIdentifier(column)).toBe(`"${column}"`);
      }
      for (const [child, childSpec] of Object.entries(spec.children)) {
        expect(quoteIdentifier(child)).toBe(`"${child}"`);
        expect(quoteIdentifier(childSpec.parentColumn)).toBe(`"${childSpec.parentColumn}"`);
      }
    }
    for (const unsafe of ['team"; DROP TABLE team; --', "Team", "team name", "", "1team"]) {
      expect(() => quoteIdentifier(unsafe)).toThrow(TypeError);
    }
  });
});

describe("duplicate-key detection (TASK-036)", () => {
  it("classifies the real D1 unique-index error through error.cause, not the wrapper text", async () => {
    await insertMutationReceipt({
      actorId: ACTOR,
      idempotencyKey: "key-1",
      resourceType: "team",
      resourceId: TEAM,
      resultJson: "{}",
    });
    const duplicate = await d1ErrorOf(
      `INSERT INTO mutation_receipt (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json)
       VALUES ('r-dup', '${ACTOR}', 'key-1', 'op', 'd', 'm-dup', 'team', '${TEAM}', 1, '{}')`,
    );

    expect(classifyGuardedBatchError(duplicate, { sentinelReceipt: false })).toEqual({
      applied: false,
      reason: "idempotency_key_taken",
    });
    const wrapperOnly = new Error((duplicate as Error).message);
    expect(classifyGuardedBatchError(wrapperOnly, { sentinelReceipt: false })).toBeNull();
  });

  it("classifies the composite sentinel only for a sentinel plan", async () => {
    const sentinel = await d1ErrorOf(
      `INSERT INTO mutation_receipt (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json)
       VALUES ('r-null', '${ACTOR}', 'key-null', 'op', 'd', 'm-null', 'team', '${TEAM}', 1, NULL)`,
    );

    expect(classifyGuardedBatchError(sentinel, { sentinelReceipt: true })).toEqual({
      applied: false,
      reason: "guard_rejected",
    });
    expect(classifyGuardedBatchError(sentinel, { sentinelReceipt: false })).toBeNull();
  });

  it("classifies other constraint failures and leaves unknown errors to the caller", async () => {
    await seedTeam("team-2", "Second");
    const unique = await d1ErrorOf("UPDATE team SET name_normalized = 'second' WHERE id = 'team-1'");
    const foreignKey = await d1ErrorOf("INSERT INTO team_membership (team_id, user_id) VALUES ('team-1', 'nobody')");
    const check = await d1ErrorOf("UPDATE team SET version = 0 WHERE id = 'team-1'");
    const syntax = await d1ErrorOf("SELECT missing FROM no_such_table");

    expect(classifyGuardedBatchError(unique, { sentinelReceipt: false })).toEqual({
      applied: false,
      reason: "constraint_violated",
      constraint: { kind: "unique", columns: ["team.name_normalized"] },
    });
    expect(classifyGuardedBatchError(foreignKey, { sentinelReceipt: false })).toMatchObject({
      constraint: { kind: "foreign_key" },
    });
    expect(classifyGuardedBatchError(check, { sentinelReceipt: false })).toMatchObject({
      constraint: { kind: "check", name: "team_version_check" },
    });
    expect(classifyGuardedBatchError(syntax, { sentinelReceipt: false })).toBeNull();
  });

  it("names a field only for allowlisted root columns and child tables", () => {
    expect(constraintFieldErrors({ kind: "unique", columns: ["team.name_normalized"] }, "update")).toEqual([
      { field: "changes.name_normalized", message: "is already taken" },
    ]);
    expect(
      constraintFieldErrors(
        { kind: "unique", columns: ["team_membership.team_id", "team_membership.user_id"] },
        "update",
      ),
    ).toEqual([{ field: "children", message: "is already taken" }]);
    for (const columns of [["audit_event.id"], ["team.id"], ["mutation_receipt.mutation_id"]]) {
      expect(constraintFieldErrors({ kind: "unique", columns }, "create")).toEqual([
        { field: "row", message: "violates a stored-data rule" },
      ]);
    }
  });

  it("rolls the whole batch back and reports the key when the unique index fires inside the batch", async () => {
    const plan = buildGuardedMutationBatch(env.DB, batchInput(MUTATION_ID));
    // A concurrent receipt for the same key that lands after the root UPDATE
    // passed its NOT EXISTS check: only the unique index can stop this batch.
    plan.statements.splice(
      1,
      0,
      env.DB.prepare(
        `INSERT INTO mutation_receipt (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json)
         VALUES ('r-race', ?, 'key-1', 'op', 'd', 'm-race', 'team', ?, 1, '{}')`,
      ).bind(ACTOR, TEAM),
    );

    expect(await executeGuardedMutationBatch(env.DB, plan)).toEqual({
      applied: false,
      reason: "idempotency_key_taken",
    });
    expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
  });

  it("stops a used key at the root predicate, before the unique index", async () => {
    const first = buildGuardedMutationBatch(env.DB, batchInput(MUTATION_ID));
    expect(await executeGuardedMutationBatch(env.DB, first)).toMatchObject({ applied: true });

    // Same key, current version: only NOT EXISTS (receipt) can reject it.
    const reused = buildGuardedMutationBatch(
      env.DB,
      batchInput("00000000-0000-4000-8000-000000000002", "key-1", 2),
    );

    expect(await executeGuardedMutationBatch(env.DB, reused)).toEqual({
      applied: false,
      reason: "guard_rejected",
    });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Batch", version: 2, lastMutationId: MUTATION_ID },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });
});

/** Forwards to `d1`, running the 30-day receipt purge right after batch number `afterBatch`. */
function purgingAfterBatch(d1: D1Database, afterBatch: number): D1Database {
  let batches = 0;
  return new Proxy(d1, {
    get(target, property) {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements);
          batches += 1;
          if (batches === afterBatch) {
            await purgeExpiredMutationReceipts(target);
          }
          return results;
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("receipt purge racing the re-read (TASK-036)", () => {
  it("returns replay_window_expired when the receipt that blocked the guard is purged before the re-read", async () => {
    // Batch 1: pre-check read (no receipt yet). Batch 2: the guarded mutation.
    // Batch 3: the re-read after the rejected mutation.
    const racing = purgingAfterBatch(env.DB, 2);
    const prepared = await prepareGuardedMutation(racing, teamCommand());
    if (prepared.status !== "ready") {
      throw new Error("expected a ready mutation");
    }
    // An expired receipt for the same key that the pre-check did not see.
    await insertMutationReceipt({
      actorId: ACTOR,
      idempotencyKey: "key-1",
      resourceType: "team",
      resourceId: "team-elsewhere",
      resultJson: JSON.stringify({
        mutationId: "00000000-0000-4000-8000-0000000000ff",
        resourceType: "team",
        resourceId: "team-elsewhere",
        version: 2,
      }),
      createdAtModifier: "-31 days",
    });

    const result = await prepared.commit();

    expect(result).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "replay_window_expired" });
    expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
  });
});

describe("unreadable stored receipts (TASK-033 review Low)", () => {
  const legacyResult = JSON.stringify({
    mutationId: "legacy-mutation",
    resourceType: "spike_task",
    resourceId: "task-1",
    version: 2,
  });

  it("parses a retired resource type as unreadable instead of throwing", () => {
    expect(parseStoredMutationResult(legacyResult)).toBeNull();
    expect(parseStoredMutationResult("not json")).toBeNull();
    expect(parseStoredMutationResult('{"mutationId":"m","resourceType":"team","resourceId":"t","version":0}')).toBeNull();
  });

  it("answers a same-key reuse of a pre-0004 spike_task receipt with IDEMPOTENCY_CONFLICT", async () => {
    await insertMutationReceipt({
      actorId: ACTOR,
      idempotencyKey: "key-1",
      resourceType: "spike_task",
      resourceId: "task-1",
      resultJson: legacyResult,
    });

    const result = await runGuardedMutation(env.DB, teamCommand());

    expect(result).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await readGuardedMutationTables(TEAM)).toEqual({ ...UNCHANGED_EMPTY, mutationReceipts: 1 });
  });
});
