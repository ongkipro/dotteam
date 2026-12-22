import { blockerCommandResponseSchema } from "@dotteam/shared/contracts/blockers";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BLOCKER_OWNER_NOT_ELIGIBLE_MESSAGE,
  buildResolveBlockerCommand,
  buildUpdateBlockerCommand,
  prepareResolveBlocker,
  prepareUpdateBlocker,
  resolveBlocker,
  updateBlocker,
  type BlockerCommandOutcome,
  type PreparedBlockerCommand,
} from "../../src/lib/blockers/blocker-commands";
import { prepareGuardedMutation } from "../../src/lib/guarded-mutation";
import { UNKNOWN_FIELD_MESSAGE } from "../../src/lib/projects/project-create";
import { expectApiError } from "../helpers/api-envelope";
import {
  BLOCKER_PROJECTS,
  BLOCKER_TASKS,
  BLOCKER_TEAMS,
  BLOCKER_USERS,
  EMPTY_BLOCKER_LEDGER,
  addBlockerTeamMember,
  blockerApi,
  countBlockerLedger,
  insertBlockerRow,
  readBlockerActivity,
  readBlockerNotifications,
  readBlockerRow,
  removeBlockerTeamMember,
  resetBlockerRows,
  setupBlockerApiFixture,
  wibDateFromToday,
  type BlockerApiFixture,
  type BlockerApiMember,
} from "../helpers/blocker-fixture";

// TASK-061 `PATCH /api/v1/blockers/:blockerId` (edit, `open` → `mitigating`)
// and `POST /api/v1/blockers/:blockerId/resolve` (FR-03, `B02-L2-10`): by the
// blocker owner, its raiser or a leader who sees the project; `resolved` is
// final; each write is pinned to `expectedVersion` and adds activity, audit,
// receipt and outbox (and `blocker_assigned` to a new owner who is not the actor).

const B = "blocker-b1";
const ONE_WRITE_LEDGER = {
  ...EMPTY_BLOCKER_LEDGER,
  blocker: 1,
  task_activity: 1,
  audit_event: 1,
  mutation_receipt: 1,
  outbox_event: 1,
};
const SEEDED_LEDGER = { ...EMPTY_BLOCKER_LEDGER, blocker: 1 };

let fixture: BlockerApiFixture;

beforeAll(async () => {
  fixture = await setupBlockerApiFixture();
});

beforeEach(async () => {
  await resetBlockerRows();
  // Raised by the assignee, owned by the reviewer, on task T in Delivery.
  await insertBlockerRow({ id: B, raisedByUserId: BLOCKER_USERS.assignee, ownerUserId: BLOCKER_USERS.reviewer });
});

function patchAs(
  member: BlockerApiMember,
  body: unknown,
  blockerId: string = B,
  idempotencyKey = "patch-key-1",
): Promise<Response> {
  return blockerApi(member, "PATCH", `/api/v1/blockers/${blockerId}`, { body, idempotencyKey });
}

function resolveAs(
  member: BlockerApiMember,
  body: unknown,
  blockerId: string = B,
  idempotencyKey = "resolve-key-1",
): Promise<Response> {
  return blockerApi(member, "POST", `/api/v1/blockers/${blockerId}/resolve`, { body, idempotencyKey });
}

async function expectChanged(response: Response) {
  expect(response.status).toBe(200);
  return blockerCommandResponseSchema.parse(await response.json());
}

/**
 * `body` as JSON text plus a raw `"__proto__":1` member; in an object literal
 * `__proto__` would set the prototype instead of adding a key.
 */
function withRawProtoKey(body: Record<string, unknown>): string {
  return `${JSON.stringify(body).slice(0, -1)},"__proto__":1}`;
}

/**
 * Asserts a 422 that names exactly `field`, checked by own keys:
 * `expectApiError` compares with object literals, where `__proto__` is no key.
 */
async function expectUnknownFieldNamed(response: Response, field: string): Promise<void> {
  expect(response.status).toBe(422);
  const body = (await response.json()) as {
    ok: boolean;
    error: string;
    requestId: string;
    fieldErrors: Record<string, string[]>;
  };
  expect(Object.keys(body).sort()).toEqual(["error", "fieldErrors", "message", "ok", "requestId"]);
  expect(body.ok).toBe(false);
  expect(body.error).toBe("VALIDATION_FAILED");
  expect(response.headers.get("x-request-id")).toBe(body.requestId);
  expect(Object.keys(body.fieldErrors)).toEqual([field]);
  expect(Object.getOwnPropertyDescriptor(body.fieldErrors, field)?.value).toEqual([UNKNOWN_FIELD_MESSAGE]);
}

async function notFoundShape(response: Response) {
  const envelope = await expectApiError(response, 404, "NOT_FOUND");
  return { ...envelope, requestId: undefined };
}

describe("PATCH /api/v1/blockers/:blockerId mitigate and edit", () => {
  it("moves open → mitigating for the owner with one activity, audit, receipt and outbox", async () => {
    const body = await expectChanged(await patchAs(fixture.reviewer, { expectedVersion: 1, status: "mitigating" }));

    expect(body.version).toBe(2);
    expect(body.blocker).toMatchObject({ id: B, status: "mitigating", version: 2 });
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    expect(await readBlockerActivity()).toEqual([
      {
        task_id: BLOCKER_TASKS.t,
        project_id: BLOCKER_PROJECTS.p,
        actor_user_id: BLOCKER_USERS.reviewer,
        kind: "blocker_updated",
        from_status: null,
        to_status: null,
        reason: null,
      },
    ]);
    expect(await readBlockerNotifications()).toEqual([]);
  });

  it("lets the raiser edit impact, next action and the follow-up date (trimmed)", async () => {
    const followUpDate = wibDateFromToday(10);
    const body = await expectChanged(
      await patchAs(fixture.assignee, {
        expectedVersion: 1,
        impact: "  New synthetic impact ",
        nextAction: " New synthetic next action ",
        followUpDate,
      }),
    );

    expect(body.blocker).toMatchObject({
      impact: "New synthetic impact",
      nextAction: "New synthetic next action",
      followUpDate,
      status: "open",
    });
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
  });

  it("notifies a new owner who is not the actor, in the task's project", async () => {
    const body = await expectChanged(
      await patchAs(fixture.director, { expectedVersion: 1, ownerUserId: BLOCKER_USERS.teammate }),
    );

    expect(body.blocker.owner.id).toBe(BLOCKER_USERS.teammate);
    expect(await countBlockerLedger()).toEqual({ ...ONE_WRITE_LEDGER, notification: 1 });
    expect(await readBlockerNotifications()).toEqual([
      {
        recipient_user_id: BLOCKER_USERS.teammate,
        kind: "blocker_assigned",
        action_required: 1,
        project_id: BLOCKER_PROJECTS.p,
        task_id: null,
        blocker_id: B,
        actor_user_id: BLOCKER_USERS.director,
        source_version: 2,
        dedup_key: `blocker_assigned:${B}:2`,
      },
    ]);
  });

  it("never notifies an actor who takes the blocker over", async () => {
    const body = await expectChanged(
      await patchAs(fixture.director, { expectedVersion: 1, ownerUserId: BLOCKER_USERS.director }),
    );

    expect(body.blocker.owner.id).toBe(BLOCKER_USERS.director);
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    expect(await readBlockerNotifications()).toEqual([]);
  });

  it("forces required when the blocker becomes critical", async () => {
    const body = await expectChanged(await patchAs(fixture.reviewer, { expectedVersion: 1, critical: true }));

    expect(body.blocker).toMatchObject({ critical: true, required: true });
    expect(await readBlockerRow(B)).toMatchObject({ critical: 1, required: 1 });
  });

  it("refuses making a critical blocker not required with 422", async () => {
    await resetBlockerRows();
    await insertBlockerRow({ id: B, ownerUserId: BLOCKER_USERS.reviewer, critical: true });

    await expectApiError(await patchAs(fixture.reviewer, { expectedVersion: 1, required: false }), 422, "VALIDATION_FAILED", {
      fieldErrors: { required: ["A critical blocker is always required."] },
    });
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
    // Dropping critical in the same edit may drop required too.
    const body = await expectChanged(
      await patchAs(fixture.reviewer, { expectedVersion: 1, critical: false, required: false }, B, "patch-key-2"),
    );
    expect(body.blocker).toMatchObject({ critical: false, required: false });
  });

  it("replays the same key and body without a second write", async () => {
    const first = await expectChanged(await patchAs(fixture.reviewer, { expectedVersion: 1, status: "mitigating" }));
    const replay = await expectChanged(await patchAs(fixture.reviewer, { expectedVersion: 1, status: "mitigating" }));

    expect(replay.mutationId).toBe(first.mutationId);
    expect(replay.version).toBe(2);
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
  });
});

describe("PATCH idempotency and closed tasks", () => {
  it("refuses the key of a committed edit with another body with 409 IDEMPOTENCY_CONFLICT", async () => {
    await expectChanged(await patchAs(fixture.reviewer, { expectedVersion: 1, status: "mitigating" }));

    await expectApiError(
      await patchAs(fixture.reviewer, { expectedVersion: 1, impact: "Another synthetic impact" }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({ impact: "Synthetic impact", status: "mitigating", version: 2 });
  });

  it("keeps edit and resolve allowed on a blocker whose task is done (Lane 2)", async () => {
    await resetBlockerRows();
    await insertBlockerRow({ id: B, taskId: BLOCKER_TASKS.done, ownerUserId: BLOCKER_USERS.reviewer });

    const mitigated = await expectChanged(await patchAs(fixture.reviewer, { expectedVersion: 1, status: "mitigating" }));
    expect(mitigated.blocker).toMatchObject({ status: "mitigating", task: { id: BLOCKER_TASKS.done } });
    const resolved = await expectChanged(
      await resolveAs(fixture.reviewer, { expectedVersion: 2, resolutionReason: "Synthetic after done" }),
    );
    expect(resolved.blocker).toMatchObject({ status: "resolved", version: 3 });
  });

  it("replays an edit committed for today when it is retried after WIB midnight", async () => {
    const command = {
      actorId: BLOCKER_USERS.reviewer,
      transport: "web" as const,
      idempotencyKey: "patch-midnight",
      bodyText: JSON.stringify({ expectedVersion: 1, followUpDate: "2026-12-21" }),
      blockerId: B,
    };
    const first = await updateBlocker(env.DB, { ...command, now: Date.parse("2026-12-21T16:59:59Z") });
    const retry = await updateBlocker(env.DB, { ...command, now: Date.parse("2026-12-21T17:00:00Z") });

    expect(first.ok && retry.ok).toBe(true);
    if (first.ok && retry.ok) {
      expect(retry.replayed).toBe(true);
      expect(retry.mutationId).toBe(first.mutationId);
    }
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    // A new edit with that date after midnight is still refused.
    expect(
      await updateBlocker(env.DB, {
        ...command,
        idempotencyKey: "patch-midnight-2",
        bodyText: JSON.stringify({ expectedVersion: 2, followUpDate: "2026-12-21" }),
        now: Date.parse("2026-12-21T17:00:00Z"),
      }),
    ).toEqual({ ok: false, code: "VALIDATION_FAILED", fieldErrors: { followUpDate: ["Choose today or a later date (WIB)."] } });
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
  });
});

describe("PATCH refusals write nothing", () => {
  it("refuses a future version with 409", async () => {
    await expectApiError(
      await patchAs(fixture.reviewer, { expectedVersion: 2, status: "mitigating" }),
      409,
      "VERSION_CONFLICT",
    );
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({ status: "open", version: 1 });
  });

  it.each([
    ["a past follow-up date", { followUpDate: wibDateFromToday(-1) }, { followUpDate: ["Choose today or a later date (WIB)."] }],
    ["an empty next action", { nextAction: "  " }, { nextAction: ["Enter the next action."] }],
    ["status open", { status: "open" }, { status: ["Only open → mitigating is allowed here."] }],
    ["status resolved", { status: "resolved" }, { status: ["Only open → mitigating is allowed here."] }],
    ["no change", {}, { body: ["Send at least one change."] }],
    [
      "a resolution reason",
      { status: "mitigating", resolutionReason: "Done" },
      { resolutionReason: ["This field is not accepted."] },
    ],
  ])("refuses %s with 422", async (_label, changes, fieldErrors) => {
    await expectApiError(await patchAs(fixture.reviewer, { expectedVersion: 1, ...changes }), 422, "VALIDATION_FAILED", {
      fieldErrors,
    });
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
  });

  it("refuses an owner outside the project with 422", async () => {
    await expectApiError(
      await patchAs(fixture.director, { expectedVersion: 1, ownerUserId: BLOCKER_USERS.opsStaff }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { ownerUserId: [BLOCKER_OWNER_NOT_ELIGIBLE_MESSAGE] } },
    );
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
  });

  it("refuses Staff who are neither owner nor raiser with 403, even the task's own teammates", async () => {
    await resetBlockerRows();
    await insertBlockerRow({ id: B, raisedByUserId: BLOCKER_USERS.reviewer, ownerUserId: BLOCKER_USERS.reviewer });

    await expectApiError(await patchAs(fixture.teammate, { expectedVersion: 1, status: "mitigating" }), 403, "FORBIDDEN");
    await expectApiError(await patchAs(fixture.assignee, { expectedVersion: 1, status: "mitigating" }), 403, "FORBIDDEN");
    await expectApiError(
      await resolveAs(fixture.assignee, { expectedVersion: 1, resolutionReason: "Synthetic" }),
      403,
      "FORBIDDEN",
    );
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
  });

  it("answers an Ops-only member with the same 404 as an absent blocker, on edit and resolve", async () => {
    const absent = await notFoundShape(
      await patchAs(fixture.reviewer, { expectedVersion: 1, status: "mitigating" }, "blocker-absent"),
    );

    expect(await notFoundShape(await patchAs(fixture.opsStaff, { expectedVersion: 1, status: "mitigating" }))).toEqual(
      absent,
    );
    expect(await notFoundShape(await patchAs(fixture.opsDirector, { expectedVersion: 1, impact: "x" }))).toEqual(absent);
    expect(
      await notFoundShape(await resolveAs(fixture.opsStaff, { expectedVersion: 1, resolutionReason: "Synthetic" })),
    ).toEqual(absent);
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
  });

  it("refuses an edit in a completed project with 422 (B02-L2-05)", async () => {
    await insertBlockerRow({ id: "blocker-closed", taskId: BLOCKER_TASKS.closed });

    await expectApiError(
      await patchAs(fixture.assignee, { expectedVersion: 1, status: "mitigating" }, "blocker-closed"),
      422,
      "TRANSITION_REJECTED",
      { reason: "PROJECT_CLOSED" },
    );
    expect(await countBlockerLedger()).toEqual({ ...SEEDED_LEDGER, blocker: 2 });
  });
});

describe("POST /api/v1/blockers/:blockerId/resolve", () => {
  it("resolves for the owner with the reason, actor and time, one activity, audit, receipt and outbox", async () => {
    const body = await expectChanged(
      await resolveAs(fixture.reviewer, { expectedVersion: 1, resolutionReason: "  Synthetic access granted  " }),
    );

    expect(body.version).toBe(2);
    expect(body.blocker).toMatchObject({
      status: "resolved",
      resolutionReason: "Synthetic access granted",
      resolvedBy: { id: BLOCKER_USERS.reviewer },
      resolvedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
    });
    expect(await readBlockerRow(B)).toMatchObject({
      status: "resolved",
      resolution_reason: "Synthetic access granted",
      resolved_by_user_id: BLOCKER_USERS.reviewer,
      version: 2,
    });
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    expect(await readBlockerActivity()).toEqual([
      {
        task_id: BLOCKER_TASKS.t,
        project_id: BLOCKER_PROJECTS.p,
        actor_user_id: BLOCKER_USERS.reviewer,
        kind: "blocker_resolved",
        from_status: null,
        to_status: null,
        reason: "Synthetic access granted",
      },
    ]);
    expect(await readBlockerNotifications()).toEqual([]);
  });

  it.each([
    ["the raiser", "assignee"],
    ["a Director", "director"],
    ["the workspace owner", "owner"],
  ] as const)("lets %s resolve a mitigating blocker", async (_label, who) => {
    await resetBlockerRows();
    await insertBlockerRow({ id: B, ownerUserId: BLOCKER_USERS.reviewer, status: "mitigating", version: 3 });

    const body = await expectChanged(
      await resolveAs(fixture[who], { expectedVersion: 3, resolutionReason: "Synthetic fix shipped" }),
    );

    expect(body.blocker).toMatchObject({ status: "resolved", resolvedBy: { id: fixture[who].userId }, version: 4 });
  });

  it.each([
    ["no reason", {}],
    ["an empty reason", { resolutionReason: "" }],
    ["a whitespace reason", { resolutionReason: "   " }],
  ])("refuses a resolve with %s with 422", async (_label, reason) => {
    await expectApiError(await resolveAs(fixture.reviewer, { expectedVersion: 1, ...reason }), 422, "VALIDATION_FAILED", {
      fieldErrors: { resolutionReason: ["Enter why the blocker is resolved."] },
    });
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({ status: "open", resolution_reason: null });
  });

  it("refuses a future version with 409", async () => {
    await expectApiError(
      await resolveAs(fixture.reviewer, { expectedVersion: 7, resolutionReason: "Synthetic" }),
      409,
      "VERSION_CONFLICT",
    );
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
  });

  it("refuses the key of a committed resolve with another reason with 409 IDEMPOTENCY_CONFLICT", async () => {
    await expectChanged(await resolveAs(fixture.reviewer, { expectedVersion: 1, resolutionReason: "Synthetic" }));

    await expectApiError(
      await resolveAs(fixture.reviewer, { expectedVersion: 1, resolutionReason: "Another synthetic reason" }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({ resolution_reason: "Synthetic", version: 2 });
  });

  it("replays a committed resolve retried later with its stored time and mutation", async () => {
    const command = {
      actorId: BLOCKER_USERS.reviewer,
      transport: "web" as const,
      idempotencyKey: "resolve-retry",
      bodyText: JSON.stringify({ expectedVersion: 1, resolutionReason: "Synthetic" }),
      blockerId: B,
    };
    const first = await resolveBlocker(env.DB, { ...command, now: Date.parse("2026-12-21T09:00:00Z") });
    const retry = await resolveBlocker(env.DB, { ...command, now: Date.parse("2026-12-21T09:05:00Z") });

    expect(first.ok && retry.ok).toBe(true);
    if (first.ok && retry.ok) {
      expect(retry.replayed).toBe(true);
      expect(retry.mutationId).toBe(first.mutationId);
      expect(retry.blocker.resolvedAt).toBe("2026-12-21T09:00:00Z");
    }
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
  });
});

describe("resolved is final", () => {
  beforeEach(async () => {
    await expectChanged(await resolveAs(fixture.reviewer, { expectedVersion: 1, resolutionReason: "Synthetic" }));
  });

  it("refuses any edit of a resolved blocker at its current version with 422", async () => {
    for (const changes of [{ status: "mitigating" }, { impact: "Reopened synthetic impact" }, { critical: true }]) {
      await expectApiError(
        await patchAs(fixture.reviewer, { expectedVersion: 2, ...changes }, B, `reopen-${Object.keys(changes)[0]}`),
        422,
        "TRANSITION_REJECTED",
        { reason: "BLOCKER_RESOLVED" },
      );
    }
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({ status: "resolved", version: 2 });
  });

  it("refuses a second resolve with 422, and with 409 at the version before it", async () => {
    await expectApiError(
      await resolveAs(fixture.director, { expectedVersion: 2, resolutionReason: "Again" }, B, "resolve-key-2"),
      422,
      "TRANSITION_REJECTED",
      { reason: "BLOCKER_RESOLVED" },
    );
    await expectApiError(
      await resolveAs(fixture.director, { expectedVersion: 1, resolutionReason: "Again" }, B, "resolve-key-3"),
      409,
      "VERSION_CONFLICT",
    );
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({ resolution_reason: "Synthetic", resolved_by_user_id: BLOCKER_USERS.reviewer });
  });
});

describe("update conditions are decided in SQL at write time", () => {
  it("writes nothing when the editor loses sight of the project before the write", async () => {
    const prepared = await prepareGuardedMutation(
      env.DB,
      buildUpdateBlockerCommand({
        actorId: BLOCKER_USERS.reviewer,
        transport: "web",
        idempotencyKey: "race-update",
        blockerId: B,
        request: { expectedVersion: 1, status: "mitigating" },
      }),
    );
    expect(prepared.status).toBe("ready");
    await removeBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.reviewer);
    try {
      const result = prepared.status === "ready" ? await prepared.commit() : prepared.result;

      expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project" });
      expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
    } finally {
      await addBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.reviewer);
    }
  });

  it("writes nothing when a new owner leaves the project's team before the write", async () => {
    const prepared = await prepareGuardedMutation(
      env.DB,
      buildUpdateBlockerCommand({
        actorId: BLOCKER_USERS.director,
        transport: "web",
        idempotencyKey: "race-owner",
        blockerId: B,
        request: { expectedVersion: 1, ownerUserId: BLOCKER_USERS.teammate },
      }),
    );
    expect(prepared.status).toBe("ready");
    await removeBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.teammate);
    try {
      const result = prepared.status === "ready" ? await prepared.commit() : prepared.result;

      expect(result).toEqual({
        ok: false,
        code: "PRECONDITION_FAILED",
        condition: "eligible_task_member",
        userId: BLOCKER_USERS.teammate,
      });
      expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
    } finally {
      await addBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.teammate);
    }
  });

  it("writes nothing when the resolver loses sight of the project before the write", async () => {
    const prepared = await prepareGuardedMutation(
      env.DB,
      buildResolveBlockerCommand({
        actorId: BLOCKER_USERS.reviewer,
        transport: "web",
        idempotencyKey: "race-resolve",
        blockerId: B,
        request: { expectedVersion: 1, resolutionReason: "Synthetic" },
        resolvedAt: "2026-12-21T09:00:00Z",
      }),
    );
    expect(prepared.status).toBe("ready");
    await removeBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.reviewer);
    try {
      const result = prepared.status === "ready" ? await prepared.commit() : prepared.result;

      expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project" });
      expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
      expect(await readBlockerRow(B)).toMatchObject({ status: "open" });
    } finally {
      await addBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.reviewer);
    }
  });
});

describe("a concurrent resolve never lets an edit or a second resolve through", () => {
  const RESOLVED_AT = "2026-12-21T09:00:00Z";

  function changeCommand(actorId: string, idempotencyKey: string, body: Record<string, unknown>) {
    return { actorId, transport: "web" as const, idempotencyKey, bodyText: JSON.stringify(body), blockerId: B };
  }

  /** The concurrent writer: the owner resolves v1 → v2 through the API service. */
  async function concurrentResolve(): Promise<void> {
    const outcome = await resolveBlocker(env.DB, {
      ...changeCommand(BLOCKER_USERS.reviewer, "concurrent-resolve", {
        expectedVersion: 1,
        resolutionReason: "First synthetic resolution",
      }),
      now: Date.parse(RESOLVED_AT),
    });
    expect(outcome.ok).toBe(true);
  }

  /** Lands the concurrent resolve after the command's checks, then lets the command write. */
  async function raceAfterChecks(prepared: PreparedBlockerCommand): Promise<BlockerCommandOutcome> {
    await concurrentResolve();
    return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
  }

  async function expectOnlyTheFirstResolve(): Promise<void> {
    expect(await countBlockerLedger()).toEqual(ONE_WRITE_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({
      status: "resolved",
      impact: "Synthetic impact",
      owner_user_id: BLOCKER_USERS.reviewer,
      resolution_reason: "First synthetic resolution",
      resolved_by_user_id: BLOCKER_USERS.reviewer,
      resolved_at: RESOLVED_AT,
      version: 2,
    });
    expect((await readBlockerActivity()).map((entry) => entry.kind)).toEqual(["blocker_resolved"]);
    expect(await readBlockerNotifications()).toEqual([]);
  }

  it.each([
    ["an impact edit", { impact: "Edited after the resolve" }],
    ["an owner change", { ownerUserId: BLOCKER_USERS.teammate }],
    ["a mitigation", { status: "mitigating" }],
  ])("refuses %s at the future version the resolve reaches with 409", async (_label, changes) => {
    const prepared = await prepareUpdateBlocker(
      env.DB,
      changeCommand(BLOCKER_USERS.director, "future-edit", { expectedVersion: 2, ...changes }),
    );

    expect(await raceAfterChecks(prepared)).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    await expectOnlyTheFirstResolve();
  });

  it("refuses a second resolve at the future version the first resolve reaches with 409", async () => {
    const prepared = await prepareResolveBlocker(env.DB, {
      ...changeCommand(BLOCKER_USERS.director, "future-resolve", {
        expectedVersion: 2,
        resolutionReason: "Second synthetic resolution",
      }),
      now: Date.parse("2026-12-21T10:00:00Z"),
    });

    expect(await raceAfterChecks(prepared)).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    await expectOnlyTheFirstResolve();
  });

  it("refuses an edit read at v1 open when the resolve commits first with 409", async () => {
    const prepared = await prepareUpdateBlocker(
      env.DB,
      changeCommand(BLOCKER_USERS.director, "v1-edit", { expectedVersion: 1, impact: "Edited after the resolve" }),
    );
    expect(prepared.status).toBe("ready");

    expect(await raceAfterChecks(prepared)).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    await expectOnlyTheFirstResolve();
  });

  it("refuses a second resolve read at v1 open when the first commits first with 409", async () => {
    const prepared = await prepareResolveBlocker(
      env.DB,
      changeCommand(BLOCKER_USERS.director, "v1-resolve", { expectedVersion: 1, resolutionReason: "Second" }),
    );
    expect(prepared.status).toBe("ready");

    expect(await raceAfterChecks(prepared)).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    await expectOnlyTheFirstResolve();
  });

  it("answers BLOCKER_RESOLVED, not a stored-data error, when the resolution CHECK refuses a status move", async () => {
    const prepared = await prepareUpdateBlocker(
      env.DB,
      changeCommand(BLOCKER_USERS.reviewer, "check-mitigate", { expectedVersion: 1, status: "mitigating" }),
    );
    expect(prepared.status).toBe("ready");
    // A writer outside the guard resolves the row without a version bump.
    await env.DB.prepare(
      `UPDATE blocker SET status = 'resolved', resolution_reason = 'Out-of-band synthetic',
         resolved_by_user_id = ?, resolved_at = ? WHERE id = ?`,
    )
      .bind(BLOCKER_USERS.reviewer, RESOLVED_AT, B)
      .run();

    const outcome = prepared.status === "ready" ? await prepared.commit() : prepared.outcome;

    expect(outcome).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "BLOCKER_RESOLVED" });
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({ status: "resolved", resolution_reason: "Out-of-band synthetic" });
  });
});

describe("PATCH unknown fields named like Object members", () => {
  const MITIGATE = { expectedVersion: 1, status: "mitigating" };

  it.each([
    ["constructor", JSON.stringify({ ...MITIGATE, constructor: 1 })],
    ["__proto__", withRawProtoKey(MITIGATE)],
  ])("answers a %s field with 422, not 503, and writes nothing", async (field, bodyText) => {
    await expectUnknownFieldNamed(await patchAs(fixture.reviewer, bodyText), field);
    expect(await countBlockerLedger()).toEqual(SEEDED_LEDGER);
    expect(await readBlockerRow(B)).toMatchObject({ status: "open", version: 1 });
  });
});
