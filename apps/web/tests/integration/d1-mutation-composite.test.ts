import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_CHILD_STATEMENTS } from "../../src/db/guarded-columns";
import {
  MAX_COMPOSITE_STEPS,
  buildGuardedCompositeBatch,
  executeGuardedMutationBatch,
} from "../../src/db/guarded-mutation-batch";
import {
  prepareGuardedComposite,
  runGuardedComposite,
  type AnyGuardedUpdateCommandStep,
  type GuardedCompositeCommand,
  type GuardedMutationResult,
} from "../../src/lib/guarded-mutation";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  readMutationLedgerCounts,
  readTeamMemberIds,
  seedActor,
  seedProject,
  seedTeam,
  setActorMemberStatus,
} from "../helpers/db-mutation-fixture";

// TASK-036 composite: several guarded updates under one mutation id in one
// batch. The receipt insert is the sentinel (NOT NULL `result_json` is NULL
// unless every step stamped its row), so one stale step commits nothing.

const OWNER = "actor-owner";
const STAFF = "actor-staff";
const STAFF_MEMBER = `member-${STAFF}`;
const NO_LEDGER = { mutationReceipts: 0, auditEvents: 0, outboxEvents: 0 };

function suspendSteps(projectVersion = 1): AnyGuardedUpdateCommandStep[] {
  return [
    {
      resourceTable: "member",
      resourceId: STAFF_MEMBER,
      expectedVersion: 1,
      changes: { status: "suspended" },
    },
    {
      resourceTable: "project",
      resourceId: "project-1",
      expectedVersion: projectVersion,
      changes: { needs_owner: 1, lifecycle: "on_hold" },
    },
    {
      resourceTable: "project",
      resourceId: "project-2",
      expectedVersion: 1,
      changes: { needs_owner: 1 },
    },
  ];
}

function suspendCommand(overrides: Partial<GuardedCompositeCommand> = {}): GuardedCompositeCommand {
  return {
    actorId: OWNER,
    transport: "web",
    idempotencyKey: "suspend-1",
    operation: "member.suspended",
    steps: suspendSteps(),
    ...overrides,
  };
}

function expectSuccess(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result;
}

interface CompositeRows {
  member: Record<string, unknown> | null;
  projects: Record<string, unknown>[];
}

async function readCompositeRows(): Promise<CompositeRows> {
  const [memberRows, projectRows] = await env.DB.batch([
    env.DB.prepare("SELECT status, version, last_mutation_id FROM member WHERE id = ?").bind(STAFF_MEMBER),
    env.DB.prepare(
      "SELECT id, needs_owner, lifecycle, version, last_mutation_id FROM project ORDER BY id",
    ),
  ]);
  return {
    member: (memberRows?.results[0] as Record<string, unknown> | undefined) ?? null,
    projects: (projectRows?.results ?? []) as Record<string, unknown>[],
  };
}

const UNTOUCHED_MEMBER = { status: "active", version: 1, last_mutation_id: null };

beforeEach(async () => {
  await resetDomainTables();
  await seedActor(OWNER);
  await seedActor(STAFF);
  await seedProject("project-1", STAFF);
  await seedProject("project-2", STAFF);
  await env.DB.prepare("UPDATE project SET lifecycle = 'active'").run();
});

describe("guarded composite success", () => {
  it("stamps every step with one mutation id and writes per-step audit and outbox plus one receipt", async () => {
    const result = expectSuccess(await runGuardedComposite(env.DB, suspendCommand()));
    const { mutationId } = result.result;

    expect(result.result).toEqual({
      mutationId: expect.any(String),
      resourceType: "member",
      resourceId: STAFF_MEMBER,
      version: 2,
      steps: [
        { resourceType: "member", resourceId: STAFF_MEMBER, version: 2 },
        { resourceType: "project", resourceId: "project-1", version: 2 },
        { resourceType: "project", resourceId: "project-2", version: 2 },
      ],
    });
    expect(await readCompositeRows()).toEqual({
      member: { status: "suspended", version: 2, last_mutation_id: mutationId },
      projects: [
        { id: "project-1", needs_owner: 1, lifecycle: "on_hold", version: 2, last_mutation_id: mutationId },
        { id: "project-2", needs_owner: 1, lifecycle: "active", version: 2, last_mutation_id: mutationId },
      ],
    });
    expect(await readMutationLedgerCounts()).toEqual({ mutationReceipts: 1, auditEvents: 3, outboxEvents: 3 });

    const audits = await env.DB.prepare(
      "SELECT resource_type, resource_id, resource_version, action FROM audit_event WHERE mutation_id = ? ORDER BY resource_id",
    )
      .bind(mutationId)
      .all();
    expect(audits.results).toEqual([
      { resource_type: "member", resource_id: STAFF_MEMBER, resource_version: 2, action: "member.suspended" },
      { resource_type: "project", resource_id: "project-1", resource_version: 2, action: "member.suspended" },
      { resource_type: "project", resource_id: "project-2", resource_version: 2, action: "member.suspended" },
    ]);
    const receipt = await env.DB.prepare(
      "SELECT resource_type, resource_id, resource_version, result_json FROM mutation_receipt WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first<{ result_json: string } & Record<string, unknown>>();
    expect(receipt).toMatchObject({ resource_type: "member", resource_id: STAFF_MEMBER, resource_version: 2 });
    expect(JSON.parse(receipt?.result_json ?? "null")).toEqual(result.result);
  });

  it(`commits ${MAX_COMPOSITE_STEPS} steps with ${MAX_CHILD_STATEMENTS} child statements in one batch`, async () => {
    const steps: AnyGuardedUpdateCommandStep[] = [];
    for (let index = 0; index < MAX_COMPOSITE_STEPS; index += 1) {
      await seedTeam(`team-${index}`, `Team ${index}`);
      steps.push({
        resourceTable: "team",
        resourceId: `team-${index}`,
        expectedVersion: 1,
        changes: { name: `Renamed ${index}` },
        children:
          index < MAX_CHILD_STATEMENTS
            ? [{ kind: "insert", table: "team_membership", values: { user_id: STAFF } }]
            : [],
      });
    }

    const result = expectSuccess(
      await runGuardedComposite(env.DB, suspendCommand({ idempotencyKey: "bulk-1", operation: "team.bulk", steps })),
    );

    expect(result.result.steps).toHaveLength(MAX_COMPOSITE_STEPS);
    const stamped = await env.DB.prepare("SELECT COUNT(*) AS total FROM team WHERE last_mutation_id = ? AND version = 2")
      .bind(result.result.mutationId)
      .first<{ total: number }>();
    expect(stamped?.total).toBe(MAX_COMPOSITE_STEPS);
    expect(await readTeamMemberIds("team-0")).toEqual([STAFF]);
    expect(await readMutationLedgerCounts()).toEqual({
      mutationReceipts: 1,
      auditEvents: MAX_COMPOSITE_STEPS,
      outboxEvents: MAX_COMPOSITE_STEPS,
    });
  });
});

describe("guarded composite atomicity", () => {
  it("leaves the first row at its old version with no audit, receipt or outbox when the second step is stale", async () => {
    await env.DB.prepare("UPDATE project SET version = 3 WHERE id = 'project-1'").run();
    const before = await readCompositeRows();

    const result = await runGuardedComposite(env.DB, suspendCommand());

    expect(result).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 3, stepIndex: 1 });
    expect(before.member).toEqual(UNTOUCHED_MEMBER);
    expect(await readCompositeRows()).toEqual(before);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("rolls back at the batch level when the second step is stale", async () => {
    await env.DB.prepare("UPDATE project SET version = 3 WHERE id = 'project-1'").run();
    const before = await readCompositeRows();
    const plan = buildGuardedCompositeBatch(env.DB, {
      mutationId: "00000000-0000-4000-8000-000000000001",
      actorId: OWNER,
      transport: "web",
      idempotencyKey: "suspend-batch",
      operation: "member.suspended",
      payloadDigest: "digest",
      steps: suspendSteps().map((step) => ({ ...step, auditPayloadJson: "{}", outboxPayloadJson: "{}" })),
    });

    expect(await executeGuardedMutationBatch(env.DB, plan)).toEqual({
      applied: false,
      reason: "guard_rejected",
    });
    expect(await readCompositeRows()).toEqual(before);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("writes nothing when the first step is stale", async () => {
    await env.DB.prepare("UPDATE member SET version = 4 WHERE id = ?").bind(STAFF_MEMBER).run();

    const result = await runGuardedComposite(env.DB, suspendCommand());

    expect(result).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 4, stepIndex: 0 });
    expect((await readCompositeRows()).projects.map((project) => project.version)).toEqual([1, 1]);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("writes no child row of an earlier step when a later step is stale", async () => {
    await seedTeam("team-1", "Alpha");
    await env.DB.prepare("UPDATE project SET version = 3 WHERE id = 'project-2'").run();

    const result = await runGuardedComposite(
      env.DB,
      suspendCommand({
        steps: [
          {
            resourceTable: "team",
            resourceId: "team-1",
            expectedVersion: 1,
            changes: {},
            children: [{ kind: "insert", table: "team_membership", values: { user_id: STAFF } }],
          },
          { resourceTable: "project", resourceId: "project-2", expectedVersion: 1, changes: { needs_owner: 1 } },
        ],
      }),
    );

    expect(result).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 3, stepIndex: 1 });
    expect(await readTeamMemberIds("team-1")).toEqual([]);
    const team = await env.DB.prepare("SELECT version, last_mutation_id FROM team WHERE id = 'team-1'").first();
    expect(team).toEqual({ version: 1, last_mutation_id: null });
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("returns NOT_FOUND with the step index for a missing row and writes nothing", async () => {
    const steps = suspendSteps();
    steps[2] = { resourceTable: "project", resourceId: "project-missing", expectedVersion: 1, changes: { needs_owner: 1 } };

    const result = await runGuardedComposite(env.DB, suspendCommand({ steps }));

    expect(result).toEqual({ ok: false, code: "NOT_FOUND", stepIndex: 2 });
    expect((await readCompositeRows()).member).toEqual(UNTOUCHED_MEMBER);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("rejects in SQL when the actor is suspended after the pre-check", async () => {
    const prepared = await prepareGuardedComposite(env.DB, suspendCommand());
    if (prepared.status !== "ready") {
      throw new Error("expected a ready composite");
    }
    await setActorMemberStatus(OWNER, "suspended");

    expect(await prepared.commit()).toEqual({ ok: false, code: "FORBIDDEN" });
    expect((await readCompositeRows()).member).toEqual(UNTOUCHED_MEMBER);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });
});

describe("guarded composite idempotency", () => {
  it("replays the same key and steps, and rejects the same key with other steps", async () => {
    const first = expectSuccess(await runGuardedComposite(env.DB, suspendCommand()));

    expect(await runGuardedComposite(env.DB, suspendCommand())).toEqual({
      ok: true,
      replayed: true,
      result: first.result,
    });
    expect(
      await runGuardedComposite(env.DB, suspendCommand({ steps: suspendSteps().slice(0, 2) })),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await readMutationLedgerCounts()).toEqual({ mutationReceipts: 1, auditEvents: 3, outboxEvents: 3 });
  });

  it("writes once for two identical composites that both passed the pre-check", async () => {
    const first = await prepareGuardedComposite(env.DB, suspendCommand());
    const second = await prepareGuardedComposite(env.DB, suspendCommand());
    if (first.status !== "ready" || second.status !== "ready") {
      throw new Error("expected two ready composites");
    }

    const written = expectSuccess(await first.commit());
    const replayed = await second.commit();

    expect(replayed).toEqual({ ok: true, replayed: true, result: written.result });
    expect(await readMutationLedgerCounts()).toEqual({ mutationReceipts: 1, auditEvents: 3, outboxEvents: 3 });
  });

  it("writes once for two simultaneous identical composites", async () => {
    const results = await Promise.all([
      runGuardedComposite(env.DB, suspendCommand()),
      runGuardedComposite(env.DB, suspendCommand()),
    ]);

    const [written, replayed] = results
      .map(expectSuccess)
      .sort((left, right) => Number(left.replayed) - Number(right.replayed));
    expect(written?.replayed).toBe(false);
    expect(replayed).toEqual({ ok: true, replayed: true, result: written?.result });
    expect(await readMutationLedgerCounts()).toEqual({ mutationReceipts: 1, auditEvents: 3, outboxEvents: 3 });
  });
});

describe("guarded composite validation", () => {
  it.each([
    ["no steps", [], "steps"],
    [
      "too many steps",
      Array.from({ length: MAX_COMPOSITE_STEPS + 1 }, (_, index) => ({
        resourceTable: "team" as const,
        resourceId: `team-${index}`,
        expectedVersion: 1,
        changes: { name: `Team ${index}` },
      })),
      "steps",
    ],
    ["the same row twice", [suspendSteps()[1], suspendSteps()[1]], "steps[1]"],
    [
      "an invalid step column value",
      [suspendSteps()[0], { ...suspendSteps()[1], changes: { lifecycle: "archived" } }],
      "steps[1].changes.lifecycle",
    ],
    [
      "a step on an unknown table",
      [{ resourceTable: "file_object", resourceId: "f", expectedVersion: 1, changes: {} }],
      "steps[0].resourceTable",
    ],
  ])("rejects %s with a field error before SQL", async (_label, steps, field) => {
    const result = await runGuardedComposite(env.DB, suspendCommand({ steps: steps as never }));

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field, message: expect.any(String) }],
    });
    expect((await readCompositeRows()).member).toEqual(UNTOUCHED_MEMBER);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });
});
