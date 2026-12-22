import { blockerCommandResponseSchema } from "@dotteam/shared/contracts/blockers";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BLOCKER_OWNER_NOT_ELIGIBLE_MESSAGE,
  buildRaiseBlockerCommand,
  raiseBlocker,
} from "../../src/lib/blockers/blocker-commands";
import { prepareGuardedCreate } from "../../src/lib/guarded-mutation";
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
  blockerMemberName,
  countBlockerLedger,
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

// TASK-061 `POST /api/v1/tasks/:taskId/blockers` (FR-03, `B02-L2-10`): raised
// by the assignee, the designated reviewer or a leader who sees the project,
// on a non-terminal task, with a WIB follow-up date not before today
// (DEC-013), one guarded write with activity, owner notification, audit,
// receipt and outbox.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ONE_RAISE_LEDGER = {
  ...EMPTY_BLOCKER_LEDGER,
  blocker: 1,
  task_activity: 1,
  audit_event: 1,
  mutation_receipt: 1,
  outbox_event: 1,
};

let fixture: BlockerApiFixture;

beforeAll(async () => {
  fixture = await setupBlockerApiFixture();
});

beforeEach(async () => {
  await resetBlockerRows();
});

function raisePath(taskId: string): string {
  return `/api/v1/tasks/${taskId}/blockers`;
}

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    impact: "  Synthetic impact on delivery  ",
    nextAction: "  Ask the synthetic vendor for access  ",
    followUpDate: wibDateFromToday(3),
    ...overrides,
  };
}

function raiseAs(
  member: BlockerApiMember,
  body: unknown,
  taskId: string = BLOCKER_TASKS.t,
  /** `null` sends no `Idempotency-Key` header. */
  idempotencyKey: string | null = "raise-key-1",
): Promise<Response> {
  return blockerApi(member, "POST", raisePath(taskId), { body, idempotencyKey: idempotencyKey ?? undefined });
}

async function expectRaised(response: Response) {
  expect(response.status).toBe(201);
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

/** The 404 body without its per-request id, to compare a hidden and an absent task. */
async function notFoundShape(response: Response) {
  const envelope = await expectApiError(response, 404, "NOT_FOUND");
  return { ...envelope, requestId: undefined };
}

describe("raise success and row counts", () => {
  it("raises an open blocker owned by the raising assignee with activity, audit, receipt and outbox but no self-notification", async () => {
    const followUpDate = wibDateFromToday(3);
    const body = await expectRaised(await raiseAs(fixture.assignee, validBody({ followUpDate })));

    expect(body.version).toBe(1);
    expect(body.mutationId).toMatch(UUID_PATTERN);
    expect(body.blocker).toEqual({
      id: expect.stringMatching(UUID_PATTERN),
      task: { id: BLOCKER_TASKS.t, title: `Synthetic ${BLOCKER_TASKS.t}` },
      projectId: BLOCKER_PROJECTS.p,
      status: "open",
      impact: "Synthetic impact on delivery",
      nextAction: "Ask the synthetic vendor for access",
      followUpDate,
      required: false,
      critical: false,
      owner: { id: BLOCKER_USERS.assignee, name: blockerMemberName(BLOCKER_USERS.assignee) },
      raisedBy: { id: BLOCKER_USERS.assignee, name: blockerMemberName(BLOCKER_USERS.assignee) },
      resolutionReason: null,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      version: 1,
      allowedActions: { edit: true, mitigate: true, resolve: true },
    });
    expect(await countBlockerLedger()).toEqual(ONE_RAISE_LEDGER);
    expect(await readBlockerActivity()).toEqual([
      {
        task_id: BLOCKER_TASKS.t,
        project_id: BLOCKER_PROJECTS.p,
        actor_user_id: BLOCKER_USERS.assignee,
        kind: "blocker_raised",
        from_status: null,
        to_status: null,
        reason: null,
      },
    ]);
    expect(await readBlockerNotifications()).toEqual([]);
    const audit = await env.DB.prepare("SELECT action, resource_type, resource_id FROM audit_event").first();
    expect(audit).toEqual({ action: "blocker.raised", resource_type: "blocker", resource_id: body.blocker.id });
    const outbox = await env.DB.prepare("SELECT event_type FROM outbox_event").first();
    expect(outbox).toEqual({ event_type: "blocker.raised" });
  });

  it("notifies an owner who is not the raiser, in the task's project and never the actor", async () => {
    const body = await expectRaised(
      await raiseAs(fixture.reviewer, validBody({ ownerUserId: BLOCKER_USERS.assignee })),
    );

    expect(body.blocker.owner.id).toBe(BLOCKER_USERS.assignee);
    expect(body.blocker.raisedBy.id).toBe(BLOCKER_USERS.reviewer);
    expect(await countBlockerLedger()).toEqual({ ...ONE_RAISE_LEDGER, notification: 1 });
    expect(await readBlockerNotifications()).toEqual([
      {
        recipient_user_id: BLOCKER_USERS.assignee,
        kind: "blocker_assigned",
        action_required: 1,
        project_id: BLOCKER_PROJECTS.p,
        task_id: null,
        blocker_id: body.blocker.id,
        actor_user_id: BLOCKER_USERS.reviewer,
        source_version: 1,
        dedup_key: `blocker_assigned:${body.blocker.id}:1`,
      },
    ]);
    const [activity] = await readBlockerActivity();
    expect(activity?.project_id).toBe(BLOCKER_PROJECTS.p);
  });

  it.each([
    ["the designated reviewer", "reviewer"],
    ["a Director in the project's team", "director"],
    ["the workspace owner in no team", "owner"],
  ] as const)("lets %s raise", async (_label, who) => {
    const body = await expectRaised(await raiseAs(fixture[who], validBody()));

    expect(body.blocker.raisedBy.id).toBe(fixture[who].userId);
    expect(body.blocker.owner.id).toBe(fixture[who].userId);
    expect(await countBlockerLedger()).toEqual(ONE_RAISE_LEDGER);
  });

  it("forces required when the blocker is critical", async () => {
    const body = await expectRaised(await raiseAs(fixture.assignee, validBody({ critical: true, required: false })));

    expect(body.blocker).toMatchObject({ critical: true, required: true });
    expect(await readBlockerRow(body.blocker.id)).toMatchObject({ critical: 1, required: 1 });
  });

  it("keeps an explicitly required, non-critical blocker", async () => {
    const body = await expectRaised(await raiseAs(fixture.assignee, validBody({ required: true })));

    expect(body.blocker).toMatchObject({ critical: false, required: true });
  });

  it("accepts today's WIB date as the follow-up date", async () => {
    const today = wibDateFromToday(0);
    const body = await expectRaised(await raiseAs(fixture.assignee, validBody({ followUpDate: today })));

    expect(body.blocker.followUpDate).toBe(today);
  });

  it("replays the same key and body without a second write, and refuses the key with another body", async () => {
    const first = await expectRaised(await raiseAs(fixture.assignee, validBody({ followUpDate: wibDateFromToday(5) })));
    const replay = await expectRaised(
      await raiseAs(fixture.assignee, validBody({ followUpDate: wibDateFromToday(5) })),
    );

    expect(replay.blocker.id).toBe(first.blocker.id);
    expect(replay.mutationId).toBe(first.mutationId);
    expect(await countBlockerLedger()).toEqual(ONE_RAISE_LEDGER);

    await expectApiError(
      await raiseAs(fixture.assignee, validBody({ followUpDate: wibDateFromToday(6) })),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect(await countBlockerLedger()).toEqual(ONE_RAISE_LEDGER);
  });
});

describe("raise refusals write nothing", () => {
  it("refuses a past follow-up date (yesterday in WIB) with 422", async () => {
    await expectApiError(
      await raiseAs(fixture.assignee, validBody({ followUpDate: wibDateFromToday(-1) })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { followUpDate: ["Choose today or a later date (WIB)."] } },
    );
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });

  it("refuses a blocker on a done task with 422", async () => {
    await expectApiError(
      await raiseAs(fixture.assignee, validBody(), BLOCKER_TASKS.done),
      422,
      "TRANSITION_REJECTED",
      { reason: "TASK_CLOSED" },
    );
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });

  it("refuses a blocker on a canceled task with 422", async () => {
    await expectApiError(
      await raiseAs(fixture.assignee, validBody(), BLOCKER_TASKS.canceled),
      422,
      "TRANSITION_REJECTED",
      { reason: "TASK_CLOSED" },
    );
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });

  it("refuses a blocker in a completed project with 422 (B02-L2-05)", async () => {
    await expectApiError(
      await raiseAs(fixture.assignee, validBody(), BLOCKER_TASKS.closed),
      422,
      "TRANSITION_REJECTED",
      { reason: "PROJECT_CLOSED" },
    );
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });

  it("refuses Staff raising on another member's task with 403", async () => {
    await expectApiError(await raiseAs(fixture.teammate, validBody()), 403, "FORBIDDEN");
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });

  it("answers an Ops-only member and an Ops Director with the same 404 as an absent task", async () => {
    const absent = await notFoundShape(await raiseAs(fixture.assignee, validBody(), "blocker-task-absent"));

    expect(await notFoundShape(await raiseAs(fixture.opsStaff, validBody()))).toEqual(absent);
    expect(await notFoundShape(await raiseAs(fixture.opsDirector, validBody()))).toEqual(absent);
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });

  it.each([
    ["a member of another team", BLOCKER_USERS.opsStaff],
    ["a suspended member", BLOCKER_USERS.suspended],
    ["an unknown user", "blocker-user-unknown"],
  ])("refuses %s as owner with 422", async (_label, ownerUserId) => {
    await expectApiError(
      await raiseAs(fixture.director, validBody({ ownerUserId })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { ownerUserId: [BLOCKER_OWNER_NOT_ELIGIBLE_MESSAGE] } },
    );
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });

  it.each([
    ["an empty next action", { nextAction: "   " }, "nextAction", "Enter the next action."],
    ["an empty impact", { impact: "" }, "impact", "Describe the impact."],
    ["a next action over 500 characters", { nextAction: "n".repeat(501) }, "nextAction", "Use at most 500 characters."],
    ["an impossible date", { followUpDate: "2026-02-30" }, "followUpDate", "Use a calendar date in the form YYYY-MM-DD."],
    ["an unknown field", { status: "resolved" }, "status", "This field is not accepted."],
    ["a project id from the request", { projectId: BLOCKER_PROJECTS.ops }, "projectId", "This field is not accepted."],
  ])("refuses %s with 422", async (_label, overrides, field, message) => {
    const response = await raiseAs(fixture.assignee, validBody(overrides));
    const envelope = await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: expect.objectContaining({ [field]: [message] }) as never,
    });
    expect(envelope.fieldErrors?.[field]).toEqual([message]);
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });

  it("refuses a missing follow-up date and a missing Idempotency-Key with 422", async () => {
    const withoutDate = validBody();
    delete withoutDate.followUpDate;
    const missingDate = await expectApiError(await raiseAs(fixture.assignee, withoutDate), 422, "VALIDATION_FAILED", {
      fieldErrors: expect.any(Object) as never,
    });
    expect(Object.keys(missingDate.fieldErrors ?? {})).toEqual(["followUpDate"]);

    await expectApiError(await raiseAs(fixture.assignee, validBody(), BLOCKER_TASKS.t, null), 422, "VALIDATION_FAILED", {
      fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] },
    });
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });
});

describe("follow-up date is a WIB calendar date (DEC-013)", () => {
  function raiseAt(now: string, followUpDate: string, idempotencyKey: string) {
    return raiseBlocker(env.DB, {
      actorId: BLOCKER_USERS.assignee,
      transport: "web",
      idempotencyKey,
      bodyText: JSON.stringify(validBody({ followUpDate })),
      taskId: BLOCKER_TASKS.t,
      now: Date.parse(now),
    });
  }

  it("at 23:59:59 WIB still accepts that WIB day", async () => {
    const outcome = await raiseAt("2026-12-21T16:59:59Z", "2026-12-21", "wib-edge-1");

    expect(outcome.ok).toBe(true);
  });

  it("at 00:00 WIB refuses the UTC date of the same instant, which is yesterday in WIB", async () => {
    const outcome = await raiseAt("2026-12-21T17:00:00Z", "2026-12-21", "wib-edge-2");

    expect(outcome).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { followUpDate: ["Choose today or a later date (WIB)."] },
    });
    expect((await raiseAt("2026-12-21T17:00:00Z", "2026-12-22", "wib-edge-3")).ok).toBe(true);
  });

  it("replays a raise committed for today when it is retried after WIB midnight", async () => {
    const first = await raiseAt("2026-12-21T16:59:59Z", "2026-12-21", "wib-midnight-retry");
    const retry = await raiseAt("2026-12-21T17:00:00Z", "2026-12-21", "wib-midnight-retry");

    expect(first.ok && retry.ok).toBe(true);
    if (first.ok && retry.ok) {
      expect(retry.replayed).toBe(true);
      expect(retry.mutationId).toBe(first.mutationId);
      expect(retry.blocker.id).toBe(first.blocker.id);
    }
    expect(await countBlockerLedger()).toEqual(ONE_RAISE_LEDGER);
  });

  it("still refuses the past date after WIB midnight under another key or another body", async () => {
    expect((await raiseAt("2026-12-21T16:59:59Z", "2026-12-21", "wib-midnight-a")).ok).toBe(true);
    const pastDate = { ok: false, code: "VALIDATION_FAILED", fieldErrors: { followUpDate: ["Choose today or a later date (WIB)."] } };

    expect(await raiseAt("2026-12-21T17:00:00Z", "2026-12-21", "wib-midnight-b")).toEqual(pastDate);
    const otherBody = await raiseBlocker(env.DB, {
      actorId: BLOCKER_USERS.assignee,
      transport: "web",
      idempotencyKey: "wib-midnight-a",
      bodyText: JSON.stringify(validBody({ followUpDate: "2026-12-21", required: true })),
      taskId: BLOCKER_TASKS.t,
      now: Date.parse("2026-12-21T17:00:00Z"),
    });
    expect(otherBody).toEqual(pastDate);
    expect(await countBlockerLedger()).toEqual(ONE_RAISE_LEDGER);
  });
});

describe("raise conditions are decided in SQL at write time", () => {
  function preparedRaise(actorId: string, ownerUserId: string, idempotencyKey: string) {
    return prepareGuardedCreate(
      env.DB,
      buildRaiseBlockerCommand({
        actorId,
        transport: "web",
        idempotencyKey,
        taskId: BLOCKER_TASKS.t,
        ownerUserId,
        request: {
          impact: "Synthetic impact",
          nextAction: "Synthetic next action",
          followUpDate: wibDateFromToday(2),
          required: false,
          critical: false,
        },
      }),
    );
  }

  it("writes nothing when the raiser loses sight of the project before the write", async () => {
    const prepared = await preparedRaise(BLOCKER_USERS.assignee, BLOCKER_USERS.assignee, "race-visibility");
    expect(prepared.status).toBe("ready");
    await removeBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.assignee);
    try {
      const result = prepared.status === "ready" ? await prepared.commit() : prepared.result;

      expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project" });
      expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
    } finally {
      await addBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.assignee);
    }
  });

  it("writes nothing when the named owner leaves the project's team before the write", async () => {
    const prepared = await preparedRaise(BLOCKER_USERS.director, BLOCKER_USERS.reviewer, "race-owner");
    expect(prepared.status).toBe("ready");
    await removeBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.reviewer);
    try {
      const result = prepared.status === "ready" ? await prepared.commit() : prepared.result;

      expect(result).toEqual({
        ok: false,
        code: "PRECONDITION_FAILED",
        condition: "eligible_task_member",
        userId: BLOCKER_USERS.reviewer,
      });
      expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
    } finally {
      await addBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.reviewer);
    }
  });

  it("writes nothing when the task is done before the write", async () => {
    const prepared = await preparedRaise(BLOCKER_USERS.assignee, BLOCKER_USERS.assignee, "race-done");
    expect(prepared.status).toBe("ready");
    await env.DB.prepare("UPDATE task SET status = 'done' WHERE id = ?").bind(BLOCKER_TASKS.t).run();
    try {
      const result = prepared.status === "ready" ? await prepared.commit() : prepared.result;

      expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_in_statuses" });
      expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
    } finally {
      await env.DB.prepare("UPDATE task SET status = 'in_progress' WHERE id = ?").bind(BLOCKER_TASKS.t).run();
    }
  });
});

describe("raise unknown fields named like Object members", () => {
  it.each([
    ["constructor", JSON.stringify({ ...validBody(), constructor: 1 })],
    ["__proto__", withRawProtoKey(validBody())],
  ])("answers a %s field with 422, not 503, and writes nothing", async (field, bodyText) => {
    await expectUnknownFieldNamed(await raiseAs(fixture.assignee, bodyText), field);
    expect(await countBlockerLedger()).toEqual(EMPTY_BLOCKER_LEDGER);
  });
});
