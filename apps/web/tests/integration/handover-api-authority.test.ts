import type { HandoverAction } from "@dotteam/shared";
import { handoverCommandResponseSchema } from "@dotteam/shared/contracts/handovers";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { HandoverStatus } from "../../src/db/coordination-schema";
import { validateGuardedRootConditions } from "../../src/db/guarded-root-conditions";
import { prepareGuardedMutation, type GuardedMutationCommand } from "../../src/lib/guarded-mutation";
import {
  buildHandoverTransitionCommand,
  buildUpdateHandoverCommand,
  prepareCreateHandover,
  prepareHandoverTransition,
  prepareUpdateHandover,
  type PreparedHandoverCommand,
} from "../../src/lib/handovers/handover-commands";
import { UNKNOWN_FIELD_MESSAGE } from "../../src/lib/projects/project-create";
import { expectApiError } from "../helpers/api-envelope";
import {
  HANDOVER_PROJECTS,
  HANDOVER_TASKS,
  HANDOVER_TEAMS,
  HANDOVER_USERS,
  countHandoverLedger,
  draftBody,
  handoverApi,
  handoverPath,
  insertHandoverRow,
  projectHandoversPath,
  readHandoverNotifications,
  readHandoverRow,
  removeProjectTeam,
  removeTeamMember,
  resetHandoverRows,
  setProjectLifecycle,
  setupHandoverApiFixture,
  type HandoverApiFixture,
  type HandoverApiMember,
} from "../helpers/handover-fixture";

// TASK-082 handover authority (`B03-L2-08`, DEC-020, DEC-022, AC-14): create
// by any member who sees the project; offer by a sending leader; request
// changes, acknowledge and close by a receiving leader; cancel by a sending
// leader or the creator of a draft; everyone else who sees the project 403,
// a hidden project or handover 404; both teams participate and linked tasks
// belong to the project (422); replays, payload mismatches and stale versions
// answer like every guarded write; the guard decides races in SQL.

const H = "handover-h1";
const EMPTY_LEDGER = {
  handover: 0,
  handover_task: 0,
  handover_event: 0,
  notification: 0,
  audit_event: 0,
  mutation_receipt: 0,
  outbox_event: 0,
};

let fixture: HandoverApiFixture;

async function insertMembership(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId).run();
}

beforeAll(async () => {
  fixture = await setupHandoverApiFixture();
});

beforeEach(async () => {
  await resetHandoverRows();
});

function act(member: HandoverApiMember, action: string, body: unknown, handoverId = H, key = `${action}-key`) {
  return handoverApi(member, "POST", handoverPath(handoverId, action), { body, idempotencyKey: key });
}

function create(member: HandoverApiMember, body: unknown = draftBody(), key = "create-key", projectId?: string) {
  return handoverApi(member, "POST", projectHandoversPath(projectId), { body, idempotencyKey: key });
}

async function settle(prepared: PreparedHandoverCommand) {
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}

describe("handover transition authority", () => {
  it("a sending leader acknowledging, receiving Staff acting and a receiving leader offering are 403", async () => {
    await insertHandoverRow({ id: H, status: "offered" });
    await expectApiError(await act(fixture.sendDirector, "acknowledge", { expectedVersion: 1 }), 403, "FORBIDDEN");
    await expectApiError(
      await act(fixture.sendDirector, "request-changes", { expectedVersion: 1, reason: "x" }),
      403,
      "FORBIDDEN",
    );
    for (const action of ["acknowledge", "close", "cancel", "offer"]) {
      await expectApiError(await act(fixture.recvStaff, action, { expectedVersion: 1 }), 403, "FORBIDDEN");
    }
    await expectApiError(
      await act(fixture.recvStaff, "request-changes", { expectedVersion: 1, reason: "x" }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(await act(fixture.thirdStaff, "acknowledge", { expectedVersion: 1 }), 403, "FORBIDDEN");

    await resetHandoverRows();
    await insertHandoverRow({ id: H, status: "draft" });
    await expectApiError(await act(fixture.recvDirector, "offer", { expectedVersion: 1 }), 403, "FORBIDDEN");
    await expectApiError(await act(fixture.recvCto, "offer", { expectedVersion: 1 }), 403, "FORBIDDEN");
    // The Staff creator of the draft never offers it.
    await expectApiError(await act(fixture.sendStaff, "offer", { expectedVersion: 1 }), 403, "FORBIDDEN");
    // A sending leader never closes; the receiving leader only after `acknowledged`.
    await expectApiError(await act(fixture.sendDirector, "close", { expectedVersion: 1 }), 403, "FORBIDDEN");
    await expectApiError(await act(fixture.recvDirector, "close", { expectedVersion: 1 }), 422, "TRANSITION_REJECTED", {
      reason: "HANDOVER_STATUS",
    });
    await expectApiError(
      await act(fixture.recvDirector, "acknowledge", { expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: "HANDOVER_STATUS" },
    );
    expect(await countHandoverLedger()).toEqual({ ...EMPTY_LEDGER, handover: 1 });
    expect((await readHandoverRow(H))?.custody_team_id).toBe(HANDOVER_TEAMS.send);
  });

  it("a hidden project or handover is 404 on every route, the same as an absent one", async () => {
    await insertHandoverRow({ id: H, status: "offered" });
    const absent = "handover-absent";
    for (const id of [H, absent]) {
      await expectApiError(await handoverApi(fixture.outStaff, "GET", handoverPath(id)), 404, "NOT_FOUND");
      await expectApiError(
        await handoverApi(fixture.outStaff, "PATCH", handoverPath(id), {
          body: { expectedVersion: 1, title: "x" },
          idempotencyKey: "patch-key",
        }),
        404,
        "NOT_FOUND",
      );
      await expectApiError(await act(fixture.outStaff, "acknowledge", { expectedVersion: 1 }, id), 404, "NOT_FOUND");
    }
    await expectApiError(await handoverApi(fixture.outStaff, "GET", projectHandoversPath()), 404, "NOT_FOUND");
    await expectApiError(await create(fixture.outStaff), 404, "NOT_FOUND");
    // A P member never sees project H.
    await expectApiError(
      await create(fixture.sendDirector, draftBody({ sendingTeamId: HANDOVER_TEAMS.out }), "k", HANDOVER_PROJECTS.hidden),
      404,
      "NOT_FOUND",
    );
    expect(await countHandoverLedger()).toEqual({ ...EMPTY_LEDGER, handover: 1 });
  });

  it("a non-participating team, the same team, another project's task and unknown fields are 422", async () => {
    await expectApiError(await create(fixture.sendStaff, draftBody({ receivingTeamId: HANDOVER_TEAMS.idle })), 422, "VALIDATION_FAILED", {
      fieldErrors: { receivingTeamId: ["Choose a team that participates in this project."] },
    });
    await expectApiError(await create(fixture.sendStaff, draftBody({ sendingTeamId: HANDOVER_TEAMS.out })), 422, "VALIDATION_FAILED", {
      fieldErrors: { sendingTeamId: ["Choose a team that participates in this project."] },
    });
    await expectApiError(
      await create(fixture.sendStaff, draftBody({ receivingTeamId: HANDOVER_TEAMS.send })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { receivingTeamId: ["Choose a receiving team other than the sending team."] } },
    );
    await expectApiError(
      await create(fixture.sendStaff, draftBody({ taskIds: [HANDOVER_TASKS.t1, HANDOVER_TASKS.hidden] })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { taskIds: ["Link only tasks of this project."] } },
    );
    await expectApiError(
      await create(fixture.sendStaff, { ...draftBody(), custodyTeamId: HANDOVER_TEAMS.recv, status: "acknowledged" }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { custodyTeamId: [UNKNOWN_FIELD_MESSAGE], status: [UNKNOWN_FIELD_MESSAGE] } },
    );
    await expectApiError(
      await handoverApi(fixture.sendStaff, "POST", projectHandoversPath(), { body: draftBody() }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] } },
    );
    await insertHandoverRow({ id: H, status: "offered" });
    await expectApiError(await act(fixture.recvDirector, "request-changes", { expectedVersion: 1 }), 422, "VALIDATION_FAILED", {
      fieldErrors: { reason: ["Enter a reason."] },
    });
    expect(await countHandoverLedger()).toEqual({ ...EMPTY_LEDGER, handover: 1 });
  });

  it("a creator who leads no sending team cancels nothing past draft: 403 before the body, key or version", async () => {
    await insertHandoverRow({ id: H, status: "offered", createdByUserId: HANDOVER_USERS.sendStaff });
    const cancel = (options: { body?: unknown; idempotencyKey?: string }) =>
      handoverApi(fixture.sendStaff, "POST", handoverPath(H, "cancel"), options);
    await expectApiError(await cancel({ body: "{not json", idempotencyKey: "c-1" }), 403, "FORBIDDEN");
    await expectApiError(await cancel({ body: { expectedVersion: 1, extra: true } }), 403, "FORBIDDEN");
    await expectApiError(await cancel({ body: { expectedVersion: 9 }, idempotencyKey: "c-2" }), 403, "FORBIDDEN");
    await expectApiError(await cancel({ body: { expectedVersion: 1 }, idempotencyKey: "c-3" }), 403, "FORBIDDEN");
    expect(await countHandoverLedger()).toEqual({ ...EMPTY_LEDGER, handover: 1 });
  });

  it("a team that left the project blocks the offer; a closed project refuses create and offer but not acknowledge", async () => {
    await insertHandoverRow({ id: H, status: "draft" });
    await removeProjectTeam(HANDOVER_PROJECTS.p, HANDOVER_TEAMS.recv);
    await expectApiError(await act(fixture.sendDirector, "offer", { expectedVersion: 1 }), 422, "TRANSITION_REJECTED", {
      reason: "TEAM_NOT_PARTICIPATING",
    });

    await resetHandoverRows();
    await insertHandoverRow({ id: H, status: "draft" });
    await insertHandoverRow({ id: "handover-h2", status: "offered" });
    await setProjectLifecycle(HANDOVER_PROJECTS.p, "canceled");
    await expectApiError(await create(fixture.sendStaff), 422, "TRANSITION_REJECTED", { reason: "PROJECT_CLOSED" });
    await expectApiError(await act(fixture.sendDirector, "offer", { expectedVersion: 1 }), 422, "TRANSITION_REJECTED", {
      reason: "PROJECT_CLOSED",
    });
    const acknowledged = await act(fixture.recvDirector, "acknowledge", { expectedVersion: 1 }, "handover-h2");
    expect(acknowledged.status).toBe(200);
    expect((await readHandoverRow("handover-h2"))?.custody_team_id).toBe(HANDOVER_TEAMS.recv);
  });

  it("replays the same key and payload, refuses another payload and a stale or future version (409)", async () => {
    const first = await create(fixture.sendStaff);
    expect(first.status).toBe(201);
    const created = handoverCommandResponseSchema.parse(await first.json());
    const replay = await create(fixture.sendStaff);
    expect(replay.status).toBe(201);
    expect(handoverCommandResponseSchema.parse(await replay.json()).mutationId).toBe(created.mutationId);
    await expectApiError(await create(fixture.sendStaff, draftBody({ title: "Other" })), 409, "IDEMPOTENCY_CONFLICT", {
      reason: "PAYLOAD_MISMATCH",
    });
    const id = created.handover.id;
    const offer = await act(fixture.sendDirector, "offer", { expectedVersion: 1 }, id);
    expect(offer.status).toBe(200);
    const offered = handoverCommandResponseSchema.parse(await offer.json());
    const offerReplay = await act(fixture.sendDirector, "offer", { expectedVersion: 1 }, id);
    expect(handoverCommandResponseSchema.parse(await offerReplay.json()).mutationId).toBe(offered.mutationId);
    await expectApiError(await act(fixture.sendDirector, "offer", { expectedVersion: 1 }, id, "offer-key-2"), 409, "VERSION_CONFLICT");
    await expectApiError(await act(fixture.recvDirector, "acknowledge", { expectedVersion: 3 }, id), 409, "VERSION_CONFLICT");
    await expectApiError(
      await act(fixture.recvDirector, "acknowledge", { expectedVersion: 1 }, id, "ack-stale"),
      409,
      "VERSION_CONFLICT",
    );
    expect(await countHandoverLedger()).toEqual({
      handover: 1,
      handover_task: 1,
      handover_event: 2,
      notification: 2,
      audit_event: 2,
      mutation_receipt: 2,
      outbox_event: 2,
    });
  });
});

describe("handover races decided by the guard", () => {
  it("a receiving leader removed from the team between the checks and the write gets 403 and nothing moves", async () => {
    await insertHandoverRow({ id: H, status: "offered" });
    const prepared = await prepareHandoverTransition(env.DB, {
      actorId: HANDOVER_USERS.recvDirector,
      transport: "web",
      idempotencyKey: "race-ack",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      handoverId: H,
      action: "acknowledge",
    });
    expect(prepared.status).toBe("ready");
    // Director R moves from Recv to Third: still sees project P, no longer leads the receiving team.
    await removeTeamMember(HANDOVER_TEAMS.recv, HANDOVER_USERS.recvDirector);
    await insertMembership(HANDOVER_TEAMS.third, HANDOVER_USERS.recvDirector);
    expect(await settle(prepared)).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readHandoverRow(H)).toMatchObject({ status: "offered", custody_team_id: HANDOVER_TEAMS.send, version: 1 });
  });

  it("losing sight of the project between the handover read and the offer's project read is 404, not 422", async () => {
    await insertHandoverRow({ id: H, status: "draft" });
    // A D1 binding that drops Director S from Send right before the offer's
    // project re-read (`loadHandoverProject`) runs its batch.
    let pending = false;
    let fired = false;
    const d1 = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare") {
          return (query: string) => {
            if (/^select "id", "lifecycle" from "project"/.test(query)) {
              pending = true;
            }
            return target.prepare(query);
          };
        }
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            if (pending && !fired) {
              fired = true;
              await removeTeamMember(HANDOVER_TEAMS.send, HANDOVER_USERS.sendDirector);
            }
            return target.batch(statements);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const prepared = await prepareHandoverTransition(d1, {
      actorId: HANDOVER_USERS.sendDirector,
      transport: "web",
      idempotencyKey: "offer-lost-sight",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      handoverId: H,
      action: "offer",
    });
    expect(fired).toBe(true);
    expect(prepared).toEqual({ status: "resolved", outcome: { ok: false, code: "NOT_FOUND" } });
    expect(await countHandoverLedger()).toEqual({ ...EMPTY_LEDGER, handover: 1 });
  });

  it("a team leaving the project between the checks and the offer is 422; losing sight of the project is 404", async () => {
    await insertHandoverRow({ id: H, status: "draft" });
    const offer = await prepareHandoverTransition(env.DB, {
      actorId: HANDOVER_USERS.sendDirector,
      transport: "web",
      idempotencyKey: "race-offer",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      handoverId: H,
      action: "offer",
    });
    await removeProjectTeam(HANDOVER_PROJECTS.p, HANDOVER_TEAMS.recv);
    expect(await settle(offer)).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "TEAM_NOT_PARTICIPATING" });

    await resetHandoverRows();
    const createCommand = await prepareCreateHandover(env.DB, {
      actorId: HANDOVER_USERS.thirdStaff,
      transport: "web",
      idempotencyKey: "race-create",
      bodyText: JSON.stringify(draftBody()),
      projectId: HANDOVER_PROJECTS.p,
    });
    await removeTeamMember(HANDOVER_TEAMS.third, HANDOVER_USERS.thirdStaff);
    expect(await settle(createCommand)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await countHandoverLedger()).toEqual(EMPTY_LEDGER);
  });

  it("a handover status change before commit is rejected in SQL (handover_in_statuses) and a creator who lost project access is never notified", async () => {
    await insertHandoverRow({ id: H, status: "offered" });
    const ack = await prepareHandoverTransition(env.DB, {
      actorId: HANDOVER_USERS.recvDirector,
      transport: "web",
      idempotencyKey: "race-status",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      handoverId: H,
      action: "acknowledge",
    });
    expect(ack.status).toBe("ready");
    // Simulate status changing without a version bump so `handover_in_statuses` itself rejects the batch.
    await env.DB.prepare("UPDATE handover SET status = 'canceled' WHERE id = ?").bind(H).run();
    expect(await settle(ack)).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "HANDOVER_STATUS" });
    expect(await readHandoverRow(H)).toMatchObject({ status: "canceled", custody_team_id: HANDOVER_TEAMS.send, version: 1 });

    // A creator who lost project access receives no notification when changes are requested or acknowledged.
    await resetHandoverRows();
    await insertHandoverRow({ id: H, status: "offered", createdByUserId: HANDOVER_USERS.sendStaff });
    await removeTeamMember(HANDOVER_TEAMS.send, HANDOVER_USERS.sendStaff);
    const acknowledged = await act(fixture.recvDirector, "acknowledge", { expectedVersion: 1 }, H, "ack-no-leak");
    expect(acknowledged.status).toBe(200);
    expect((await readHandoverNotifications()).map((row) => row.recipient_user_id)).toEqual([HANDOVER_USERS.sendDirector]);
  });
});

describe("handover_sender_eligible decided by the guard alone", () => {
  /** Runs a guarded handover write without the service's checks. */
  async function guarded(command: GuardedMutationCommand<"handover">) {
    const prepared = await prepareGuardedMutation(env.DB, command);
    return prepared.status === "resolved" ? prepared.result : prepared.commit();
  }

  function edit(actorId: string, key = `guard-edit-${actorId}`) {
    return guarded(
      buildUpdateHandoverCommand({
        actorId,
        transport: "web",
        idempotencyKey: key,
        handoverId: H,
        currentTaskIds: [],
        request: { expectedVersion: 1, title: "Guarded edit" },
      }),
    );
  }

  function transition(actorId: string, action: HandoverAction, status: HandoverStatus, key = `guard-${action}-${actorId}`) {
    return guarded(
      buildHandoverTransitionCommand({
        actorId,
        transport: "web",
        idempotencyKey: key,
        handoverId: H,
        action,
        expectedVersion: 1,
        status,
        custodyTeamId: HANDOVER_TEAMS.send,
        reason: null,
        now: "2026-12-22T10:00:00Z",
        recipientUserIds: [],
      }),
    );
  }

  const refused = { ok: false, code: "PRECONDITION_FAILED", condition: "handover_sender_eligible" };

  it("validates the TASK-082 authority kinds' fields and tables", () => {
    const at = (field: string, message: string) => [{ field: `rootConditions[0]${field}`, message }];
    expect(validateGuardedRootConditions("handover", [{ kind: "handover_sender_eligible", creatorStatuses: [] }], "rootConditions", "update")).toEqual([]);
    expect(
      validateGuardedRootConditions("handover", [{ kind: "handover_sender_eligible", creatorStatuses: ["draft", "lost"] }], "rootConditions", "update"),
    ).toEqual([{ field: "rootConditions[0].creatorStatuses", message: expect.stringContaining("must list") }]);
    expect(validateGuardedRootConditions("handover", [{ kind: "handover_sender_eligible" }], "rootConditions", "update")).toHaveLength(1);
    expect(validateGuardedRootConditions("handover", [{ kind: "handover_sender_eligible", creatorStatuses: [] }])).toEqual(
      at(".kind", "is not allowed on handover"),
    );
    expect(
      validateGuardedRootConditions("comment_assignment", [{ kind: "comment_assignment_actor_eligible", allowAssigner: true }], "rootConditions", "update"),
    ).toEqual([]);
    expect(
      validateGuardedRootConditions("comment_assignment", [{ kind: "comment_assignment_actor_eligible", allowAssigner: "yes" }], "rootConditions", "update"),
    ).toEqual(at(".allowAssigner", "must be a boolean"));
    expect(
      validateGuardedRootConditions("handover", [{ kind: "comment_assignment_actor_eligible", allowAssigner: false }], "rootConditions", "update"),
    ).toEqual(at(".kind", "is not allowed on handover"));
  });

  it("refuses a demoted or off-team sending leader on edit, offer and cancel", async () => {
    await insertHandoverRow({ id: H, status: "draft", createdByUserId: HANDOVER_USERS.sendStaff });
    // Demoted to Staff: still sees project P, leads nothing.
    await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(HANDOVER_USERS.sendDirector).run();
    expect(await edit(HANDOVER_USERS.sendDirector)).toEqual(refused);
    expect(await transition(HANDOVER_USERS.sendDirector, "offer", "offered")).toEqual(refused);
    expect(await transition(HANDOVER_USERS.sendDirector, "cancel", "canceled")).toEqual(refused);

    await resetHandoverRows();
    await insertHandoverRow({ id: H, status: "draft", createdByUserId: HANDOVER_USERS.sendStaff });
    // Moved from Send to Third: still a Director who sees project P, but not of the sending team.
    await removeTeamMember(HANDOVER_TEAMS.send, HANDOVER_USERS.sendDirector);
    await insertMembership(HANDOVER_TEAMS.third, HANDOVER_USERS.sendDirector);
    expect(await edit(HANDOVER_USERS.sendDirector)).toEqual(refused);
    expect(await transition(HANDOVER_USERS.sendDirector, "offer", "offered")).toEqual(refused);
    expect(await transition(HANDOVER_USERS.sendDirector, "cancel", "canceled")).toEqual(refused);
    // A receiving leader is no sending leader either.
    expect(await transition(HANDOVER_USERS.recvDirector, "offer", "offered")).toEqual(refused);
    expect(await countHandoverLedger()).toEqual({ ...EMPTY_LEDGER, handover: 1 });
    expect(await readHandoverRow(H)).toMatchObject({ status: "draft", version: 1 });
  });

  it("refuses a non-creator Staff, and the creator outside creatorStatuses; admits the creator and the owner inside", async () => {
    await insertHandoverRow({ id: H, status: "draft", createdByUserId: HANDOVER_USERS.sendDirector });
    expect(await edit(HANDOVER_USERS.sendStaff)).toEqual(refused);
    expect(await transition(HANDOVER_USERS.sendStaff, "cancel", "canceled")).toEqual(refused);
    expect(await transition(HANDOVER_USERS.sendStaff, "offer", "offered")).toEqual(refused);

    await resetHandoverRows();
    await insertHandoverRow({ id: H, status: "draft", createdByUserId: HANDOVER_USERS.sendStaff });
    // The creator never offers (creatorStatuses `[]`).
    expect(await transition(HANDOVER_USERS.sendStaff, "offer", "offered")).toEqual(refused);
    expect(await edit(HANDOVER_USERS.sendStaff)).toMatchObject({ ok: true });

    await resetHandoverRows();
    // `offered`: the creator may neither edit nor cancel; authority ranks before the status.
    await insertHandoverRow({ id: H, status: "offered", createdByUserId: HANDOVER_USERS.sendStaff });
    expect(await edit(HANDOVER_USERS.sendStaff)).toEqual(refused);
    expect(await transition(HANDOVER_USERS.sendStaff, "cancel", "canceled")).toEqual(refused);
    expect(await transition(fixture.owner.userId, "cancel", "canceled")).toMatchObject({ ok: true });

    await resetHandoverRows();
    await insertHandoverRow({ id: H, status: "changes_requested", createdByUserId: HANDOVER_USERS.sendStaff });
    // `changes_requested`: the creator edits but never cancels.
    expect(await transition(HANDOVER_USERS.sendStaff, "cancel", "canceled")).toEqual(refused);
    expect(await edit(HANDOVER_USERS.sendStaff)).toMatchObject({ ok: true });
  });

  it("a sending leader demoted between the checks and the write gets 403 on edit, offer and cancel", async () => {
    for (const action of ["edit", "offer", "cancel"] as const) {
      await resetHandoverRows();
      await insertHandoverRow({ id: H, status: "draft", createdByUserId: HANDOVER_USERS.sendStaff });
      const base = {
        actorId: HANDOVER_USERS.sendDirector,
        transport: "web" as const,
        idempotencyKey: `race-${action}`,
        handoverId: H,
      };
      const prepared =
        action === "edit"
          ? await prepareUpdateHandover(env.DB, { ...base, bodyText: JSON.stringify({ expectedVersion: 1, title: "x" }) })
          : await prepareHandoverTransition(env.DB, { ...base, action, bodyText: JSON.stringify({ expectedVersion: 1 }) });
      expect(prepared.status).toBe("ready");
      await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(HANDOVER_USERS.sendDirector).run();
      expect(await settle(prepared)).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await readHandoverRow(H)).toMatchObject({ status: "draft", version: 1 });
    }
    expect(await countHandoverLedger()).toEqual({ ...EMPTY_LEDGER, handover: 1 });
  });
});
