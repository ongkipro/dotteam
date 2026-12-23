import { inboxListResponseSchema, type InboxItem } from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { notificationChildren } from "../../src/lib/execution/notifications";
import { runGuardedCreate, runGuardedMutation, type GuardedMutationResult } from "../../src/lib/guarded-mutation";
import { resetCoordinationTables } from "../helpers/db-coordination-reset";
import {
  INBOX_PROJECTS,
  INBOX_TEAMS,
  INBOX_USERS,
  assignInboxTask,
  inboxApi,
  insertInboxTask,
  removeFromInboxTeam,
  restoreInboxFixture,
  selectNotifications,
  setupInboxApiFixture,
  type InboxApiFixture,
  type InboxApiMember,
} from "../helpers/inbox-fixture";

// TASK-093 handover reference of an inbox item (`ui.inbox` deep link
// `/app/projects/:projectId/handovers?handover=<id>`): a handover kind carries
// `handover: { id, title, escalatedAt }` read from the current handover row
// (a rename shows at once), and every other kind carries `handover: null`.

const { directorX, staffA, staffY } = INBOX_USERS;
const { p } = INBOX_PROJECTS;
const { x, y } = INBOX_TEAMS;

let fixture: InboxApiFixture;
let opCounter = 0;

function nextKey(prefix: string): string {
  opCounter += 1;
  return `${prefix}-${opCounter}`;
}

function expectOk(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  }
  return result;
}

beforeAll(async () => {
  fixture = await setupInboxApiFixture();
});

beforeEach(async () => {
  await resetCoordinationTables();
  await restoreInboxFixture();
  // Share project P with team Y so staffY can receive and see handovers on P.
  await env.DB.prepare("INSERT OR IGNORE INTO project_team (project_id, team_id) VALUES (?, ?)").bind(p, y).run();
});

async function actionItems(member: InboxApiMember): Promise<InboxItem[]> {
  const response = await inboxApi(member, "/api/v1/inbox?tab=action&limit=100");
  expect(response.status).toBe(200);
  return inboxListResponseSchema.parse(await response.json()).items;
}

describe("inbox item handover reference", () => {
  it("returns the live handover title and escalation time for a handover kind, and null for other kinds", async () => {
    const created = expectOk(
      await runGuardedCreate(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ref-create"),
        operation: "handover.created",
        resourceTable: "handover",
        values: {
          project_id: p,
          title: "Brand kit handoff",
          title_normalized: "brand kit handoff",
          sending_team_id: x,
          receiving_team_id: y,
        },
      }),
    );
    const handoverId = created.result.resourceId;
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ref-offer"),
        operation: "handover.offered",
        resourceTable: "handover",
        resourceId: handoverId,
        expectedVersion: 1,
        changes: { status: "offered", offered_at: "2026-12-18T09:00:00Z" },
        children: notificationChildren("handover", {
          actorId: directorX,
          kind: "handover_offered",
          recipientUserIds: [staffY],
        }),
      }),
    );
    const offerId = (await selectNotifications(staffY)).find((row) => row.kind === "handover_offered")?.id ?? "";

    const offered = (await actionItems(fixture.staffY)).find((item) => item.id === offerId);
    expect(offered?.handover).toEqual({ id: handoverId, title: "Brand kit handoff", escalatedAt: null });

    // A rename is read from the current row, not from the notification.
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ref-rename"),
        operation: "handover.updated",
        resourceTable: "handover",
        resourceId: handoverId,
        expectedVersion: 2,
        changes: { title: "Brand kit v2 handoff", title_normalized: "brand kit v2 handoff" },
      }),
    );
    await env.DB.prepare("UPDATE handover SET escalated_at = ? WHERE id = ?")
      .bind("2026-12-22T03:00:00Z", handoverId)
      .run();
    const renamed = (await actionItems(fixture.staffY)).find((item) => item.id === offerId);
    expect(renamed?.handover).toEqual({
      id: handoverId,
      title: "Brand kit v2 handoff",
      escalatedAt: "2026-12-22T03:00:00Z",
    });

    // Losing project access hides the item, and with it the handover title; the row itself stays.
    await removeFromInboxTeam(y, staffY);
    const afterLoss = await actionItems(fixture.staffY);
    expect(afterLoss.find((item) => item.id === offerId)).toBeUndefined();
    expect(JSON.stringify(afterLoss)).not.toContain("Brand kit");
    expect((await selectNotifications(staffY)).some((row) => row.id === offerId)).toBe(true);

    // A non-handover kind has no handover reference.
    await insertInboxTask({ id: "task-ref", status: "backlog" });
    await assignInboxTask(directorX, "task-ref", staffA);
    const assigned = (await actionItems(fixture.staffA)).find((item) => item.kind === "task_assigned");
    expect(assigned).toBeDefined();
    expect(assigned?.handover).toBeNull();
  });
});
