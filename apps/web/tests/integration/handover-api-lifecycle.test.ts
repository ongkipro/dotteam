import { handoverCommandResponseSchema, type HandoverCommandResponse } from "@dotteam/shared/contracts/handovers";
import { inboxListResponseSchema } from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { transitionHandoverCommand } from "../../src/lib/handovers/handover-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  HANDOVER_TASKS,
  HANDOVER_TEAMS,
  HANDOVER_USERS,
  countHandoverLedger,
  draftBody,
  handoverApi,
  handoverPath,
  projectHandoversPath,
  readHandoverEventKinds,
  readHandoverNotifications,
  readHandoverRow,
  resetHandoverRows,
  setupHandoverApiFixture,
  type HandoverApiFixture,
  type HandoverApiMember,
} from "../helpers/handover-fixture";

// TASK-082 handover lifecycle (AC-04, DEC-022, `B03-L2-08`): `draft →
// offered → changes_requested → offered → acknowledged → closed` and
// `cancel`, custody moving to the receiving team only on `acknowledge`; each
// transition logs a `handover_event`, audit, receipt and outbox and notifies
// only its stated recipients (never the actor), and returns `allowedActions`.

let fixture: HandoverApiFixture;

beforeAll(async () => {
  fixture = await setupHandoverApiFixture();
});

beforeEach(async () => {
  await resetHandoverRows();
});

async function expectCommand(response: Response, status: 200 | 201 = 200): Promise<HandoverCommandResponse> {
  expect(response.status).toBe(status);
  return handoverCommandResponseSchema.parse(await response.json());
}

async function create(member: HandoverApiMember, body: unknown = draftBody(), key = "create-key-1") {
  return handoverApi(member, "POST", projectHandoversPath(), { body, idempotencyKey: key });
}

function transition(
  member: HandoverApiMember,
  handoverId: string,
  action: string,
  body: unknown,
  key = `${action}-key-1`,
) {
  return handoverApi(member, "POST", handoverPath(handoverId, action), { body, idempotencyKey: key });
}

async function inboxItems(member: HandoverApiMember, tab: "action" | "updates") {
  const response = await handoverApi(member, "GET", `/api/v1/inbox?tab=${tab}`);
  expect(response.status).toBe(200);
  return inboxListResponseSchema.parse(await response.json()).items;
}

describe("handover lifecycle", () => {
  it("walks draft → offered → changes_requested → offered → acknowledged → closed; custody moves only on acknowledge", async () => {
    const created = await expectCommand(await create(fixture.sendStaff), 201);
    const id = created.handover.id;
    expect(created.handover).toMatchObject({
      status: "draft",
      version: 1,
      custodyTeam: { id: HANDOVER_TEAMS.send },
      sendingTeam: { id: HANDOVER_TEAMS.send },
      receivingTeam: { id: HANDOVER_TEAMS.recv },
      createdBy: { id: HANDOVER_USERS.sendStaff },
      offeredAt: null,
      taskCount: 1,
      tasks: [{ id: HANDOVER_TASKS.t1, title: `Synthetic ${HANDOVER_TASKS.t1}`, status: "in_progress" }],
      events: [{ kind: "created", actor: { id: HANDOVER_USERS.sendStaff }, reason: null }],
    });
    // The Staff creator may edit and cancel the draft, never offer it.
    expect(created.handover.allowedActions).toEqual({
      edit: true,
      offer: false,
      requestChanges: false,
      acknowledge: false,
      close: false,
      cancel: true,
    });
    expect((await readHandoverRow(id))?.title_normalized).toBe("synthetic design handover");
    // A draft notifies nobody.
    expect(await readHandoverNotifications()).toEqual([]);

    const offered = await expectCommand(await transition(fixture.sendDirector, id, "offer", { expectedVersion: 1 }));
    expect(offered.handover).toMatchObject({ status: "offered", version: 2, custodyTeam: { id: HANDOVER_TEAMS.send } });
    expect(offered.handover.offeredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(offered.handover.allowedActions).toEqual({
      edit: false,
      offer: false,
      requestChanges: false,
      acknowledge: false,
      close: false,
      cancel: true,
    });
    // Only the receiving leaders get the action item: not Staff R, not the owner, not the actor.
    expect(await readHandoverNotifications()).toEqual([
      expect.objectContaining({ recipient_user_id: HANDOVER_USERS.recvCto, kind: "handover_offered", source_version: 2 }),
      expect.objectContaining({ recipient_user_id: HANDOVER_USERS.recvDirector, kind: "handover_offered", source_version: 2 }),
    ]);
    const [offerItem] = await inboxItems(fixture.recvDirector, "action");
    expect(offerItem).toMatchObject({ kind: "handover_offered", actionRequired: true, resolved: false });
    expect(await inboxItems(fixture.recvStaff, "action")).toEqual([]);

    const changes = await expectCommand(
      await transition(fixture.recvDirector, id, "request-changes", { expectedVersion: 2, reason: "  Add the specs.  " }),
    );
    expect(changes.handover).toMatchObject({
      status: "changes_requested",
      version: 3,
      custodyTeam: { id: HANDOVER_TEAMS.send },
    });
    expect(changes.handover.events.at(-1)).toMatchObject({ kind: "changes_requested", reason: "Add the specs." });
    // The obligation of the first offer no longer stands.
    expect((await inboxItems(fixture.recvDirector, "action"))[0]).toMatchObject({
      kind: "handover_offered",
      resolved: true,
    });

    const reoffered = await expectCommand(
      await transition(fixture.sendDirector, id, "offer", { expectedVersion: 3 }, "offer-key-2"),
    );
    expect(reoffered.handover).toMatchObject({ status: "offered", version: 4, custodyTeam: { id: HANDOVER_TEAMS.send } });
    expect((await readHandoverRow(id))?.custody_team_id).toBe(HANDOVER_TEAMS.send);

    const acknowledged = await expectCommand(await transition(fixture.recvCto, id, "acknowledge", { expectedVersion: 4 }));
    expect(acknowledged.handover).toMatchObject({
      status: "acknowledged",
      version: 5,
      custodyTeam: { id: HANDOVER_TEAMS.recv },
    });
    expect(acknowledged.handover.acknowledgedAt).not.toBeNull();
    expect((await readHandoverRow(id))?.custody_team_id).toBe(HANDOVER_TEAMS.recv);

    const closed = await expectCommand(await transition(fixture.recvDirector, id, "close", { expectedVersion: 5 }));
    expect(closed.handover).toMatchObject({ status: "closed", version: 6, custodyTeam: { id: HANDOVER_TEAMS.recv } });
    expect(Object.values(closed.handover.allowedActions).every((allowed) => !allowed)).toBe(true);

    expect(await readHandoverEventKinds(id)).toEqual([
      "created",
      "offered",
      "changes_requested",
      "offered",
      "acknowledged",
      "closed",
    ]);
    // Each notification names its stated recipients only, never its actor.
    expect(await readHandoverNotifications()).toEqual([
      expect.objectContaining({ recipient_user_id: HANDOVER_USERS.recvCto, kind: "handover_offered", source_version: 2 }),
      expect.objectContaining({ recipient_user_id: HANDOVER_USERS.recvDirector, kind: "handover_offered", source_version: 2 }),
      expect.objectContaining({
        recipient_user_id: HANDOVER_USERS.sendDirector,
        kind: "handover_changes_requested",
        actor_user_id: HANDOVER_USERS.recvDirector,
        source_version: 3,
      }),
      expect.objectContaining({
        recipient_user_id: HANDOVER_USERS.sendStaff,
        kind: "handover_changes_requested",
        source_version: 3,
      }),
      expect.objectContaining({ recipient_user_id: HANDOVER_USERS.recvCto, kind: "handover_offered", source_version: 4 }),
      expect.objectContaining({ recipient_user_id: HANDOVER_USERS.recvDirector, kind: "handover_offered", source_version: 4 }),
      expect.objectContaining({
        recipient_user_id: HANDOVER_USERS.sendDirector,
        kind: "handover_acknowledged",
        actor_user_id: HANDOVER_USERS.recvCto,
        source_version: 5,
      }),
      expect.objectContaining({ recipient_user_id: HANDOVER_USERS.sendStaff, kind: "handover_acknowledged", source_version: 5 }),
    ]);
    for (const row of await readHandoverNotifications()) {
      expect(row.recipient_user_id).not.toBe(row.actor_user_id);
      expect(row.handover_id).toBe(id);
    }
    // Every offer item is resolved once acknowledged; the acknowledgment is an update item.
    expect((await inboxItems(fixture.recvCto, "action")).map((item) => item.resolved)).toEqual([true, true]);
    expect(await inboxItems(fixture.sendStaff, "updates")).toEqual([
      expect.objectContaining({ kind: "handover_acknowledged", resolved: null }),
    ]);
    expect(await countHandoverLedger()).toEqual({
      handover: 1,
      handover_task: 1,
      handover_event: 6,
      notification: 8,
      audit_event: 6,
      mutation_receipt: 6,
      outbox_event: 6,
    });
    const { results: operations } = await env.DB.prepare(
      "SELECT action FROM audit_event WHERE resource_type = 'handover' ORDER BY resource_version",
    ).all<{ action: string }>();
    expect(operations.map((row) => row.action)).toEqual([
      "handover.created",
      "handover.offered",
      "handover.changes_requested",
      "handover.offered",
      "handover.acknowledged",
      "handover.closed",
    ]);
  });

  it("the owner leads both teams and the creator cancels a draft, never an offered handover", async () => {
    const draft = await expectCommand(await create(fixture.sendStaff), 201);
    const canceled = await expectCommand(
      await transition(fixture.sendStaff, draft.handover.id, "cancel", { expectedVersion: 1, reason: "Not needed" }),
    );
    expect(canceled.handover).toMatchObject({ status: "canceled", custodyTeam: { id: HANDOVER_TEAMS.send } });
    expect(canceled.handover.events.at(-1)).toMatchObject({ kind: "canceled", reason: "Not needed" });
    // A retry of the committed cancel replays although the creator may no longer cancel.
    const replay = await expectCommand(
      await transition(fixture.sendStaff, draft.handover.id, "cancel", { expectedVersion: 1, reason: "Not needed" }),
    );
    expect(replay.mutationId).toBe(canceled.mutationId);

    const second = await expectCommand(await create(fixture.sendStaff, draftBody(), "create-key-2"), 201);
    await expectCommand(await transition(fixture.owner, second.handover.id, "offer", { expectedVersion: 1 }));
    await expectApiError(
      await transition(fixture.sendStaff, second.handover.id, "cancel", { expectedVersion: 2 }, "cancel-key-2"),
      403,
      "FORBIDDEN",
    );
    const leaderCancel = await expectCommand(
      await transition(fixture.sendDirector, second.handover.id, "cancel", { expectedVersion: 2 }, "cancel-key-3"),
    );
    expect(leaderCancel.handover.status).toBe("canceled");

    const third = await expectCommand(await create(fixture.owner, draftBody(), "create-key-3"), 201);
    await expectCommand(await transition(fixture.owner, third.handover.id, "offer", { expectedVersion: 1 }, "o-3"));
    await expectCommand(await transition(fixture.owner, third.handover.id, "acknowledge", { expectedVersion: 2 }, "a-3"));
    // After `acknowledged` nobody cancels: a sending leader gets 422.
    await expectApiError(
      await transition(fixture.sendDirector, third.handover.id, "cancel", { expectedVersion: 3 }, "cancel-key-4"),
      422,
      "TRANSITION_REJECTED",
      { reason: "HANDOVER_STATUS" },
    );
    // The owner offering notifies the receiving leaders; acknowledging notifies the sending leader only (the owner created it).
    const kinds = (await readHandoverNotifications()).filter((row) => row.handover_id === third.handover.id);
    expect(kinds.map((row) => [row.kind, row.recipient_user_id])).toEqual([
      ["handover_offered", HANDOVER_USERS.recvCto],
      ["handover_offered", HANDOVER_USERS.recvDirector],
      ["handover_acknowledged", HANDOVER_USERS.sendDirector],
    ]);
  });

  it("offers to the owner when the receiving team has no leader, and edits only an unoffered draft", async () => {
    const created = await expectCommand(
      await create(fixture.sendStaff, draftBody({ receivingTeamId: HANDOVER_TEAMS.third, taskIds: [] })),
      201,
    );
    const id = created.handover.id;
    const edited = await expectCommand(
      await handoverApi(fixture.sendStaff, "PATCH", handoverPath(id), {
        body: { expectedVersion: 1, title: "  Renamed  handover ", taskIds: [HANDOVER_TASKS.t2, HANDOVER_TASKS.t1] },
        idempotencyKey: "edit-key-1",
      }),
    );
    expect(edited.handover).toMatchObject({ title: "Renamed  handover", version: 2, taskCount: 2 });
    expect(edited.handover.tasks.map((task) => task.id)).toEqual([HANDOVER_TASKS.t1, HANDOVER_TASKS.t2]);
    expect((await readHandoverRow(id))?.title_normalized).toBe("renamed handover");
    const swapped = await expectCommand(
      await handoverApi(fixture.sendDirector, "PATCH", handoverPath(id), {
        body: { expectedVersion: 2, taskIds: [HANDOVER_TASKS.t2] },
        idempotencyKey: "edit-key-2",
      }),
    );
    expect(swapped.handover.tasks.map((task) => task.id)).toEqual([HANDOVER_TASKS.t2]);

    await expectCommand(await transition(fixture.sendDirector, id, "offer", { expectedVersion: 3 }));
    expect((await readHandoverNotifications()).map((row) => [row.kind, row.recipient_user_id])).toEqual([
      ["handover_offered", fixture.owner.userId],
    ]);
    await expectApiError(
      await handoverApi(fixture.sendStaff, "PATCH", handoverPath(id), {
        body: { expectedVersion: 4, title: "Too late" },
        idempotencyKey: "edit-key-3",
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "HANDOVER_STATUS" },
    );
    // A receiving leader never edits the sender's handover.
    await expectApiError(
      await handoverApi(fixture.recvDirector, "PATCH", handoverPath(id), {
        body: { expectedVersion: 4, title: "Not mine" },
        idempotencyKey: "edit-key-4",
      }),
      403,
      "FORBIDDEN",
    );
    expect(await readHandoverEventKinds(id)).toEqual(["created", "updated", "updated", "offered"]);
  });

  it("every offer, the first and each re-offer, sets a fresh offered_at (B03-L2-09a)", async () => {
    const created = await expectCommand(await create(fixture.sendStaff), 201);
    const id = created.handover.id;
    const at = (iso: string) => Date.parse(iso);
    const command = (actorId: string, action: "offer" | "request_changes", expectedVersion: number, now: string) =>
      transitionHandoverCommand(env.DB, {
        actorId,
        transport: "web",
        idempotencyKey: `${action}-${expectedVersion}`,
        bodyText: JSON.stringify(action === "offer" ? { expectedVersion } : { expectedVersion, reason: "Rework" }),
        handoverId: id,
        action,
        now: at(now),
      });

    const first = await command(HANDOVER_USERS.sendDirector, "offer", 1, "2026-12-22T09:00:00Z");
    expect(first).toMatchObject({ ok: true, handover: { offeredAt: "2026-12-22T09:00:00Z" } });
    expect((await readHandoverRow(id))?.offered_at).toBe("2026-12-22T09:00:00Z");
    await command(HANDOVER_USERS.recvDirector, "request_changes", 2, "2026-12-22T10:00:00Z");
    // Returned for changes: the earlier offer instant stays until the next offer.
    expect((await readHandoverRow(id))?.offered_at).toBe("2026-12-22T09:00:00Z");
    const second = await command(HANDOVER_USERS.sendDirector, "offer", 3, "2026-12-23T11:30:00Z");
    expect(second).toMatchObject({ ok: true, handover: { status: "offered", offeredAt: "2026-12-23T11:30:00Z" } });
    expect((await readHandoverRow(id))?.offered_at).toBe("2026-12-23T11:30:00Z");
  });
});
