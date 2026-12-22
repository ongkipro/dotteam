import { handoverDetailResponseSchema, handoverListResponseSchema } from "@dotteam/shared/contracts/handovers";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  HANDOVER_TEAMS,
  HANDOVER_USERS,
  handoverApi,
  handoverPath,
  insertHandoverRow,
  projectHandoversPath,
  resetHandoverRows,
  setupHandoverApiFixture,
  type HandoverApiFixture,
  type HandoverApiMember,
} from "../helpers/handover-fixture";

// TASK-082 handover reads (`api.handovers`, AC-04, AC-14): the project list
// (newest first, status filter, signed cursor) and the detail with linked
// tasks and the event log, each with the reader's `allowedActions`; a hidden
// project or handover is the same 404 as an absent one.

let fixture: HandoverApiFixture;

beforeAll(async () => {
  fixture = await setupHandoverApiFixture();
});

beforeEach(async () => {
  await resetHandoverRows();
});

async function list(member: HandoverApiMember, query = "") {
  const response = await handoverApi(member, "GET", `${projectHandoversPath()}${query}`);
  expect(response.status).toBe(200);
  return handoverListResponseSchema.parse(await response.json());
}

describe("handover list and detail", () => {
  it("lists newest first with same-second ties by id, filters by status and pages with a cursor", async () => {
    for (let index = 0; index < 30; index += 1) {
      await insertHandoverRow({
        id: `handover-${String(index).padStart(2, "0")}`,
        status: index % 3 === 0 ? "offered" : "draft",
        createdAt: `2026-12-21T09:${String(Math.floor(index / 2)).padStart(2, "0")}:00Z`,
      });
    }
    const first = await list(fixture.thirdStaff, "?limit=10");
    expect(first.items.map((item) => item.id)).toEqual([
      "handover-29",
      "handover-28",
      "handover-27",
      "handover-26",
      "handover-25",
      "handover-24",
      "handover-23",
      "handover-22",
      "handover-21",
      "handover-20",
    ]);
    const seen = [...first.items.map((item) => item.id)];
    let cursor = first.nextCursor;
    while (cursor !== null) {
      const page = await list(fixture.thirdStaff, `?limit=10&cursor=${encodeURIComponent(cursor)}`);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(30);
    expect(new Set(seen).size).toBe(30);
    const offered = await list(fixture.thirdStaff, "?status=offered");
    expect(offered.items).toHaveLength(10);
    expect(offered.items.every((item) => item.status === "offered")).toBe(true);
    await expectApiError(
      await handoverApi(fixture.thirdStaff, "GET", `${projectHandoversPath()}?status=lost`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { status: [expect.any(String)] } },
    );
  });

  it("returns allowedActions per reader and the detail with tasks and the event log", async () => {
    await insertHandoverRow({ id: "handover-offered", status: "offered" });
    await env.DB.batch([
      env.DB.prepare("INSERT INTO handover_task (handover_id, task_id) VALUES ('handover-offered', 'handover-task-t2')"),
      env.DB.prepare(
        `INSERT INTO handover_event (id, handover_id, kind, actor_user_id, reason, created_at)
         VALUES ('event-1', 'handover-offered', 'created', ?, NULL, '2026-12-21T08:00:00Z'),
                ('event-2', 'handover-offered', 'offered', ?, NULL, '2026-12-21T09:00:00Z'),
                ('event-3', 'handover-offered', 'escalated', NULL, NULL, '2026-12-24T09:00:00Z')`,
      ).bind(HANDOVER_USERS.sendStaff, HANDOVER_USERS.sendDirector),
    ]);
    const actionsOf = async (member: HandoverApiMember) => (await list(member)).items[0]?.allowedActions;
    const none = { edit: false, offer: false, requestChanges: false, acknowledge: false, close: false, cancel: false };
    expect(await actionsOf(fixture.recvDirector)).toEqual({ ...none, requestChanges: true, acknowledge: true });
    expect(await actionsOf(fixture.recvCto)).toEqual({ ...none, requestChanges: true, acknowledge: true });
    expect(await actionsOf(fixture.recvStaff)).toEqual(none);
    expect(await actionsOf(fixture.sendDirector)).toEqual({ ...none, cancel: true });
    expect(await actionsOf(fixture.sendStaff)).toEqual(none);
    expect(await actionsOf(fixture.owner)).toEqual({ ...none, requestChanges: true, acknowledge: true, cancel: true });

    const response = await handoverApi(fixture.thirdStaff, "GET", handoverPath("handover-offered"));
    expect(response.status).toBe(200);
    const { handover } = handoverDetailResponseSchema.parse(await response.json());
    expect(handover).toMatchObject({
      status: "offered",
      custodyTeam: { id: HANDOVER_TEAMS.send, name: "Team send" },
      receivingTeam: { id: HANDOVER_TEAMS.recv, name: "Team recv" },
      taskCount: 1,
      tasks: [{ id: "handover-task-t2" }],
      allowedActions: none,
    });
    expect(handover.events.map((event) => [event.kind, event.actor?.id ?? null])).toEqual([
      ["created", HANDOVER_USERS.sendStaff],
      ["offered", HANDOVER_USERS.sendDirector],
      ["escalated", null],
    ]);
    // Out Staff sees neither the list nor the detail.
    await expectApiError(await handoverApi(fixture.outStaff, "GET", handoverPath("handover-offered")), 404, "NOT_FOUND");
    await expectApiError(await handoverApi(fixture.outStaff, "GET", projectHandoversPath()), 404, "NOT_FOUND");
  });
});
