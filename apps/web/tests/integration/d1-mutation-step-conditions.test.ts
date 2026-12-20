import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { buildGuardedCompositeBatch, executeGuardedMutationBatch } from "../../src/db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../src/db/guarded-root-conditions";
import {
  prepareGuardedComposite,
  runGuardedComposite,
  runGuardedMutation,
  type AnyGuardedUpdateCommandStep,
  type GuardedCompositeCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  readMutationLedgerCounts,
  removeTeamMembership,
  seedActor,
  seedProject,
  seedTeam,
  seedTeamMembership,
  setActorMemberStatus,
} from "../helpers/db-mutation-fixture";

// TASK-051 composite-step root conditions and member child deletes in the
// TASK-036 guard: `owns_only_listed_projects` on a `member` step and
// `eligible_project_owner_of_row` on a `project` step are validated per step
// table and shape, rendered against the guard-supplied step row id, checked
// again inside the batch (a false one rolls the whole composite back and names
// its `stepIndex`), and the `member` step may delete its user's `session`,
// `verification` and `team_membership` rows, never another user's.

const OWNER = "actor-owner";
const LEAVER = "user-leaver";
const LEAVER_MEMBER = `member-${LEAVER}`;
const HEIR = "user-heir";
const OTHER = "user-other";
const NO_LEDGER = { mutationReceipts: 0, auditEvents: 0, outboxEvents: 0 };

function memberStep(
  rootConditions?: GuardedRootCondition[],
  overrides: Partial<AnyGuardedUpdateCommandStep> = {},
): AnyGuardedUpdateCommandStep {
  return {
    resourceTable: "member",
    resourceId: LEAVER_MEMBER,
    expectedVersion: 1,
    changes: { status: "removed" },
    ...(rootConditions === undefined ? {} : { rootConditions }),
    ...overrides,
  } as AnyGuardedUpdateCommandStep;
}

function transferStep(projectId: string, ownerUserId: string, expectedVersion = 1): AnyGuardedUpdateCommandStep {
  return {
    resourceTable: "project",
    resourceId: projectId,
    expectedVersion,
    changes: { owner_user_id: ownerUserId, needs_owner: 0 },
    rootConditions: [{ kind: "eligible_project_owner_of_row", userId: ownerUserId }],
  };
}

function removeCommand(overrides: Partial<GuardedCompositeCommand> = {}): GuardedCompositeCommand {
  return {
    actorId: OWNER,
    transport: "web",
    idempotencyKey: "remove-1",
    operation: "member.removed",
    steps: [
      memberStep([{ kind: "owns_only_listed_projects", projectIds: ["project-1", "project-2"] }]),
      transferStep("project-1", HEIR),
      transferStep("project-2", OWNER),
    ],
    ...overrides,
  };
}

function expectReady(prepared: PreparedGuardedMutation) {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready composite, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

function expectSuccess(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result;
}

async function readRows(): Promise<Record<string, unknown[]>> {
  const [member, project] = await env.DB.batch([
    env.DB.prepare("SELECT status, version FROM member WHERE id = ?").bind(LEAVER_MEMBER),
    env.DB.prepare("SELECT id, owner_user_id, needs_owner, version FROM project ORDER BY id"),
  ]);
  return { member: member?.results ?? [], project: project?.results ?? [] };
}

async function expectNothingWritten(before: Record<string, unknown[]>): Promise<void> {
  expect(await readRows()).toEqual(before);
  expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
}

async function setLifecycle(projectId: string, lifecycle: string): Promise<void> {
  await env.DB.prepare("UPDATE project SET lifecycle = ? WHERE id = ?").bind(lifecycle, projectId).run();
}

async function seedSession(id: string, userId: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO session (id, expires_at, token, user_id) VALUES (?, '2999-01-01T00:00:00Z', ?, ?)",
  )
    .bind(id, `token-${id}`, userId)
    .run();
}

async function seedVerification(id: string, value: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO verification (id, identifier, value, expires_at) VALUES (?, ?, ?, '2999-01-01T00:00:00Z')",
  )
    .bind(id, `hashed-${id}`, value)
    .run();
}

async function countAccessRows(userId: string): Promise<{ sessions: number; resets: number; teams: number }> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM session WHERE user_id = ?1) AS sessions,
            (SELECT COUNT(*) FROM verification WHERE value = ?1) AS resets,
            (SELECT COUNT(*) FROM team_membership WHERE user_id = ?1) AS teams`,
  )
    .bind(userId)
    .first<{ sessions: number; resets: number; teams: number }>();
  return row ?? { sessions: -1, resets: -1, teams: -1 };
}

beforeEach(async () => {
  await resetDomainTables();
  await env.DB.batch([env.DB.prepare("DELETE FROM verification")]);
  await seedTeam("team-1", "Alpha Team");
  await seedTeam("team-2", "Beta Team");
  await seedActor(OWNER, "active", "owner");
  await seedActor(LEAVER, "active", "director");
  await seedActor(HEIR, "active", "cto");
  await seedActor(OTHER, "active", "director");
  await seedTeamMembership("team-1", LEAVER);
  await seedTeamMembership("team-1", HEIR);
  await seedTeamMembership("team-2", OTHER);
  await seedProject("project-1", LEAVER);
  await seedProject("project-2", LEAVER);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES ('project-1', 'team-1')"),
    env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES ('project-2', 'team-2')"),
  ]);
});

describe("composite-step conditions that hold", () => {
  it("commits a removal whose member owns only the listed open projects and whose heirs are eligible", async () => {
    // Closed projects never need a transfer.
    await seedProject("project-closed", LEAVER);
    await setLifecycle("project-closed", "completed");

    const result = expectSuccess(await runGuardedComposite(env.DB, removeCommand()));

    expect(result.result.steps?.map((step) => step.resourceId)).toEqual([LEAVER_MEMBER, "project-1", "project-2"]);
    expect(await readRows()).toEqual({
      member: [{ status: "removed", version: 2 }],
      project: [
        { id: "project-1", owner_user_id: HEIR, needs_owner: 0, version: 2 },
        { id: "project-2", owner_user_id: OWNER, needs_owner: 0, version: 2 },
        { id: "project-closed", owner_user_id: LEAVER, needs_owner: 0, version: 1 },
      ],
    });
  });

  it("accepts an empty list for a member who owns no open project", async () => {
    await env.DB.prepare("UPDATE project SET owner_user_id = ?").bind(OWNER).run();

    expectSuccess(
      await runGuardedComposite(
        env.DB,
        removeCommand({ steps: [memberStep([{ kind: "owns_only_listed_projects", projectIds: [] }])] }),
      ),
    );
  });

  it("accepts an eligible Director of a participating team as a single-update condition", async () => {
    expectSuccess(
      await runGuardedMutation(env.DB, {
        actorId: OWNER,
        transport: "web",
        idempotencyKey: "reassign-1",
        operation: "project.owner_reassigned",
        ...(transferStep("project-2", OTHER) as AnyGuardedUpdateCommandStep & { resourceTable: "project" }),
      }),
    );
  });
});

describe("composite-step conditions that do not hold", () => {
  it.each([
    ["a Staff heir", async () => env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(HEIR).run()],
    ["a suspended heir", () => setActorMemberStatus(HEIR, "suspended")],
    ["a heir outside the participating teams", () => removeTeamMembership("team-1", HEIR)],
  ])("rolls the whole composite back for %s and names the step", async (_label, change) => {
    await change();
    const before = await readRows();

    expect(await runGuardedComposite(env.DB, removeCommand())).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_project_owner_of_row",
      stepIndex: 1,
    });
    await expectNothingWritten(before);
  });

  it("rolls back for a Director who leads only another project's team", async () => {
    // OTHER belongs to team-2, which participates in project-2 but not project-1.
    const before = await readRows();

    expect(
      await runGuardedComposite(
        env.DB,
        removeCommand({
          steps: [
            memberStep([{ kind: "owns_only_listed_projects", projectIds: ["project-1", "project-2"] }]),
            transferStep("project-2", OTHER),
            transferStep("project-1", OTHER),
          ],
        }),
      ),
    ).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_project_owner_of_row",
      stepIndex: 2,
    });
    await expectNothingWritten(before);
  });

  it("rolls back when the member owns an unlisted open project", async () => {
    await seedProject("project-3", LEAVER);
    const before = await readRows();

    expect(await runGuardedComposite(env.DB, removeCommand())).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "owns_only_listed_projects",
      stepIndex: 0,
    });
    await expectNothingWritten(before);
  });

  it("answers VERSION_CONFLICT or NOT_FOUND before a failed condition", async () => {
    await seedProject("project-3", LEAVER);
    expect(
      await runGuardedComposite(
        env.DB,
        removeCommand({
          steps: [
            memberStep([{ kind: "owns_only_listed_projects", projectIds: ["project-1"] }], { expectedVersion: 4 }),
            transferStep("project-1", HEIR),
          ],
        }),
      ),
    ).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 1, stepIndex: 0 });
    expect(
      await runGuardedComposite(
        env.DB,
        removeCommand({
          steps: [
            memberStep([{ kind: "owns_only_listed_projects", projectIds: ["project-1"] }]),
            transferStep("project-absent", HEIR),
          ],
        }),
      ),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });
});

describe("composite-step conditions racing the pre-check", () => {
  it("rolls back when a project is created for the member after the pre-check", async () => {
    const commit = expectReady(await prepareGuardedComposite(env.DB, removeCommand()));
    await seedProject("project-late", LEAVER);
    const before = await readRows();

    expect(await commit()).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "owns_only_listed_projects",
      stepIndex: 0,
    });
    await expectNothingWritten(before);
  });

  it("rolls back when another project is reassigned to the member after the pre-check", async () => {
    await seedProject("project-elsewhere", OTHER);
    const commit = expectReady(await prepareGuardedComposite(env.DB, removeCommand()));
    await env.DB.prepare("UPDATE project SET owner_user_id = ? WHERE id = 'project-elsewhere'").bind(LEAVER).run();
    const before = await readRows();

    expect(await commit()).toMatchObject({ code: "PRECONDITION_FAILED", stepIndex: 0 });
    await expectNothingWritten(before);
  });

  it("rolls back when a heir leaves the participating team after the pre-check", async () => {
    const commit = expectReady(await prepareGuardedComposite(env.DB, removeCommand()));
    await removeTeamMembership("team-1", HEIR);
    const before = await readRows();

    expect(await commit()).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_project_owner_of_row",
      stepIndex: 1,
    });
    await expectNothingWritten(before);
  });

  it("writes nothing from a batch built directly with a false step condition", async () => {
    await seedProject("project-3", LEAVER);
    const before = await readRows();
    const plan = buildGuardedCompositeBatch(env.DB, {
      mutationId: crypto.randomUUID(),
      actorId: OWNER,
      transport: "web",
      idempotencyKey: "direct-1",
      operation: "member.removed",
      payloadDigest: "digest",
      steps: [
        {
          ...memberStep([{ kind: "owns_only_listed_projects", projectIds: [] }]),
          auditPayloadJson: "{}",
          outboxPayloadJson: "{}",
        } as never,
      ],
    });

    expect(await executeGuardedMutationBatch(env.DB, plan)).toMatchObject({ applied: false });
    await expectNothingWritten(before);
  });
});

describe("composite-step condition validation", () => {
  it.each([
    [
      "a member condition on a project step",
      [memberStep(), { ...transferStep("project-1", HEIR), rootConditions: [{ kind: "owns_only_listed_projects", projectIds: [] }] }],
      "steps[1].rootConditions[0].kind",
    ],
    [
      "a project condition on a member step",
      [memberStep([{ kind: "eligible_project_owner_of_row", userId: HEIR }])],
      "steps[0].rootConditions[0].kind",
    ],
    [
      "a condition on a team step",
      [{ resourceTable: "team", resourceId: "team-1", expectedVersion: 1, changes: { name: "X" }, rootConditions: [{ kind: "active_member", userId: HEIR }] }],
      "steps[0].rootConditions",
    ],
    [
      "an update-only kind on a project step",
      [{ ...transferStep("project-1", HEIR), rootConditions: [{ kind: "eligible_project_owner", userId: HEIR, teamIds: ["team-1"] }] }],
      "steps[0].rootConditions[0].kind",
    ],
    [
      "a caller-supplied row id",
      [memberStep([{ kind: "owns_only_listed_projects", projectIds: [], memberId: "member-x" } as never])],
      "steps[0].rootConditions[0].memberId",
    ],
    [
      "a caller-supplied project id",
      [{ ...transferStep("project-1", HEIR), rootConditions: [{ kind: "eligible_project_owner_of_row", userId: HEIR, projectId: "project-2" }] }],
      "steps[0].rootConditions[0].projectId",
    ],
    [
      "a non-list project id field",
      [memberStep([{ kind: "owns_only_listed_projects", projectIds: "project-1" } as never])],
      "steps[0].rootConditions[0].projectIds",
    ],
  ])("refuses %s with a field error and writes nothing", async (_label, steps, field) => {
    const before = await readRows();

    expect(await runGuardedComposite(env.DB, removeCommand({ steps: steps as never }))).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field, message: expect.any(String) }],
    });
    await expectNothingWritten(before);
  });

  it("refuses a composite-only kind on a single update", async () => {
    expect(
      await runGuardedMutation(env.DB, {
        actorId: OWNER,
        transport: "web",
        idempotencyKey: "single-1",
        operation: "member.removed",
        ...(memberStep([{ kind: "owns_only_listed_projects", projectIds: [] }]) as AnyGuardedUpdateCommandStep & {
          resourceTable: "member";
        }),
      }),
    ).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "rootConditions[0].kind", message: "is not allowed on member" }],
    });
  });

  it("throws in the batch builder instead of dropping a disallowed step condition", () => {
    expect(() =>
      buildGuardedCompositeBatch(env.DB, {
        mutationId: crypto.randomUUID(),
        actorId: OWNER,
        transport: "web",
        idempotencyKey: "direct-2",
        operation: "member.removed",
        payloadDigest: "digest",
        steps: [
          {
            ...memberStep([{ kind: "active_member", userId: HEIR }]),
            auditPayloadJson: "{}",
            outboxPayloadJson: "{}",
          } as never,
        ],
      }),
    ).toThrow(/rootConditions/);
  });
});

describe("member child deletes", () => {
  beforeEach(async () => {
    await seedSession("session-leaver-1", LEAVER);
    await seedSession("session-leaver-2", LEAVER);
    await seedSession("session-other", OTHER);
    await seedVerification("reset-leaver", LEAVER);
    await seedVerification("reset-other", OTHER);
  });

  const revokeSteps = (expectedVersion = 1): AnyGuardedUpdateCommandStep[] => [
    memberStep([{ kind: "owns_only_listed_projects", projectIds: ["project-1", "project-2"] }], {
      expectedVersion,
      children: [
        { kind: "delete", table: "session", where: {} },
        { kind: "delete", table: "verification", where: {} },
        { kind: "delete", table: "team_membership", where: {} },
      ],
    } as never),
    transferStep("project-1", HEIR),
    transferStep("project-2", OWNER),
  ];

  it("deletes only the stamped member's sessions, reset rows and team memberships", async () => {
    expectSuccess(await runGuardedComposite(env.DB, removeCommand({ steps: revokeSteps() })));

    expect(await countAccessRows(LEAVER)).toEqual({ sessions: 0, resets: 0, teams: 0 });
    expect(await countAccessRows(OTHER)).toEqual({ sessions: 1, resets: 1, teams: 1 });
    expect(await countAccessRows(HEIR)).toEqual({ sessions: 0, resets: 0, teams: 1 });
  });

  it("deletes nothing when the member step is stale", async () => {
    const result = await runGuardedComposite(env.DB, removeCommand({ steps: revokeSteps(3) }));

    expect(result).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    expect(await countAccessRows(LEAVER)).toEqual({ sessions: 2, resets: 1, teams: 1 });
  });

  it("deletes nothing when a step condition fails inside the batch", async () => {
    const commit = expectReady(await prepareGuardedComposite(env.DB, removeCommand({ steps: revokeSteps() })));
    await seedProject("project-late", LEAVER);

    expect(await commit()).toMatchObject({ code: "PRECONDITION_FAILED", stepIndex: 0 });
    expect(await countAccessRows(LEAVER)).toEqual({ sessions: 2, resets: 1, teams: 1 });
  });

  it("deletes nothing from a stale single update of the member", async () => {
    const result = await runGuardedMutation(env.DB, {
      actorId: OWNER,
      transport: "web",
      idempotencyKey: "single-revoke",
      operation: "member.suspended",
      resourceTable: "member",
      resourceId: LEAVER_MEMBER,
      expectedVersion: 3,
      changes: { status: "suspended" },
      children: [
        { kind: "delete", table: "session", where: {} },
        { kind: "delete", table: "verification", where: {} },
      ],
    });

    expect(result).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    expect(await countAccessRows(LEAVER)).toEqual({ sessions: 2, resets: 1, teams: 1 });
  });

  it("refuses an insert into a delete-only child table", async () => {
    const result = await runGuardedComposite(
      env.DB,
      removeCommand({
        steps: [
          memberStep(undefined, {
            children: [{ kind: "insert", table: "session", values: {} }],
          } as never),
        ],
      }),
    );

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "steps[0].children[0].kind", message: "must be delete for this child table" }],
    });
    expect(await countAccessRows(LEAVER)).toEqual({ sessions: 2, resets: 1, teams: 1 });
  });
});

describe("composite request payload digest", () => {
  const suspendSteps = (projectVersion: number): AnyGuardedUpdateCommandStep[] => [
    memberStep(undefined, { changes: { status: "suspended" } } as never),
    { resourceTable: "project", resourceId: "project-1", expectedVersion: projectVersion, changes: { needs_owner: 1 } },
  ];

  it("replays a committed command whose derived steps changed, and rejects another request", async () => {
    const command = (projectVersion: number, reason: string, auditReason = reason): GuardedCompositeCommand => ({
      actorId: OWNER,
      transport: "web",
      idempotencyKey: "suspend-1",
      operation: "member.suspended",
      steps: suspendSteps(projectVersion),
      requestPayload: { targetUserId: LEAVER, request: { reason, expectedVersion: 1 } },
      auditReason,
    });
    const first = expectSuccess(await runGuardedComposite(env.DB, command(1, "Lost laptop")));

    // The project is now at version 2, so a fresh derivation names version 2.
    const replay = await runGuardedComposite(env.DB, command(2, "Lost laptop"));
    expect(replay).toEqual({ ...first, replayed: true });

    expect(await runGuardedComposite(env.DB, command(2, "Another reason"))).toEqual({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
      reason: "payload_mismatch",
    });
    // The same request with another audit reason is another command too.
    expect(await runGuardedComposite(env.DB, command(2, "Lost laptop", "Another reason"))).toEqual({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
      reason: "payload_mismatch",
    });
  });

  it("stores the audit reason in every step's audit payload and never in the outbox", async () => {
    expectSuccess(
      await runGuardedComposite(env.DB, {
        actorId: OWNER,
        transport: "web",
        idempotencyKey: "suspend-2",
        operation: "member.suspended",
        steps: suspendSteps(1),
        auditReason: "Lost laptop",
      }),
    );
    const audit = await env.DB.prepare("SELECT payload_json FROM audit_event").all<{ payload_json: string }>();
    const outbox = await env.DB.prepare("SELECT payload_json FROM outbox_event").all<{ payload_json: string }>();
    expect(audit.results.map((row) => JSON.parse(row.payload_json).reason)).toEqual(["Lost laptop", "Lost laptop"]);
    expect(outbox.results.every((row) => !row.payload_json.includes("Lost laptop"))).toBe(true);
  });

  it.each([["", "blank"], ["   ", "spaces"], ["x".repeat(501), "too long"]])(
    "refuses an audit reason that is %j (%s)",
    async (auditReason) => {
      expect(
        await runGuardedComposite(env.DB, {
          actorId: OWNER,
          transport: "web",
          idempotencyKey: "suspend-3",
          operation: "member.suspended",
          steps: suspendSteps(1),
          auditReason,
        }),
      ).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "auditReason" }] });
    },
  );
});
