import { inboxListResponseSchema, type InboxItem } from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { notificationChildren } from "../../src/lib/execution/notifications";
import { runGuardedCreate, runGuardedMutation, type GuardedMutationResult } from "../../src/lib/guarded-mutation";
import {
  INBOX_PROJECTS,
  INBOX_TEAMS,
  INBOX_USERS,
  inboxApi,
  insertInboxTask,
  restoreInboxFixture,
  selectNotifications,
  setupInboxApiFixture,
  type InboxApiFixture,
  type InboxApiMember,
} from "../helpers/inbox-fixture";
import { resetCoordinationTables } from "../helpers/db-coordination-reset";

// TASK-078 derived `resolved` for the five 0006 coordination notification
// kinds (`handover_offered`, `handover_escalated`,
// `handover_changes_requested`, `comment_assigned`, `handover_acknowledged`).
// Every handover transition runs through the real guard so `audit_event`
// carries the exact `changes.status` shape read by `inbox-read.ts`.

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

async function listItems(member: InboxApiMember, tab: "action" | "updates"): Promise<InboxItem[]> {
  const response = await inboxApi(member, `/api/v1/inbox?tab=${tab}&limit=100`);
  expect(response.status).toBe(200);
  return inboxListResponseSchema.parse(await response.json()).items;
}

async function itemOf(member: InboxApiMember, notificationId: string): Promise<InboxItem> {
  const all = [...(await listItems(member, "action")), ...(await listItems(member, "updates"))];
  const item = all.find((entry) => entry.id === notificationId);
  expect(item, `notification ${notificationId} should be listed`).toBeDefined();
  return item as InboxItem;
}

describe("handover inbox kinds", () => {
  it("resolves handover_offered, handover_escalated (null actor) and handover_changes_requested across a re-offer cycle, keeping handover_acknowledged null", async () => {
    const created = expectOk(
      await runGuardedCreate(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ho-create"),
        operation: "handover.created",
        resourceTable: "handover",
        values: {
          project_id: p,
          title: "Deliverables handoff",
          title_normalized: "deliverables handoff",
          sending_team_id: x,
          receiving_team_id: y,
        },
      }),
    );
    const handoverId = created.result.resourceId;

    // v2: offer -> handover_offered for staffY.
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ho-offer-1"),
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
    const offer1Id = (await selectNotifications(staffY)).find((row) => row.kind === "handover_offered")?.id ?? "";
    expect((await itemOf(fixture.staffY, offer1Id)).resolved).toBe(false);

    // Scheduled escalation alert (null actor, source_version = 2).
    const escalatedId = "coord-esc-note-1";
    await env.DB.prepare(
      `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, handover_id, actor_user_id, source_version, dedup_key)
       VALUES (?, ?, 'handover_escalated', 1, ?, ?, NULL, 2, ?)`,
    )
      .bind(escalatedId, staffY, p, handoverId, `handover_escalated:${handoverId}:2`)
      .run();
    const escItem = await itemOf(fixture.staffY, escalatedId);
    expect(escItem.actor).toBeNull();
    expect(escItem.resolved).toBe(false);

    // v3: non-status edit while offered keeps both open.
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ho-edit"),
        operation: "handover.updated",
        resourceTable: "handover",
        resourceId: handoverId,
        expectedVersion: 2,
        changes: { deliverables: "Updated links" },
      }),
    );
    expect((await itemOf(fixture.staffY, offer1Id)).resolved).toBe(false);
    expect((await itemOf(fixture.staffY, escalatedId)).resolved).toBe(false);

    // v4: request changes -> offer1 and escalation resolve; directorX gets open changes_requested.
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: staffY,
        transport: "web",
        idempotencyKey: nextKey("ho-changes"),
        operation: "handover.changes_requested",
        resourceTable: "handover",
        resourceId: handoverId,
        expectedVersion: 3,
        changes: { status: "changes_requested" },
        children: notificationChildren("handover", {
          actorId: staffY,
          kind: "handover_changes_requested",
          recipientUserIds: [directorX],
        }),
      }),
    );
    const changesId =
      (await selectNotifications(directorX)).find((row) => row.kind === "handover_changes_requested")?.id ?? "";
    expect((await itemOf(fixture.staffY, offer1Id)).resolved).toBe(true);
    expect((await itemOf(fixture.staffY, escalatedId)).resolved).toBe(true);
    expect((await itemOf(fixture.directorX, changesId)).resolved).toBe(false);

    // v5: re-offer in the same second -> changes_requested resolves, offer1 and escalation stay resolved, offer2 is open.
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ho-offer-2"),
        operation: "handover.offered",
        resourceTable: "handover",
        resourceId: handoverId,
        expectedVersion: 4,
        changes: { status: "offered", offered_at: "2026-12-21T09:00:00Z" },
        children: notificationChildren("handover", {
          actorId: directorX,
          kind: "handover_offered",
          recipientUserIds: [staffY],
        }),
      }),
    );
    const offers = (await selectNotifications(staffY)).filter((row) => row.kind === "handover_offered");
    expect(offers).toHaveLength(2);
    const offer2Id = offers.find((row) => row.id !== offer1Id)?.id ?? "";
    expect((await itemOf(fixture.directorX, changesId)).resolved).toBe(true);
    expect((await itemOf(fixture.staffY, offer1Id)).resolved).toBe(true);
    expect((await itemOf(fixture.staffY, escalatedId)).resolved).toBe(true);
    expect((await itemOf(fixture.staffY, offer2Id)).resolved).toBe(false);

    // v6: acknowledge -> offer2 resolves; directorX gets informational handover_acknowledged (`resolved: null`).
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: staffY,
        transport: "web",
        idempotencyKey: nextKey("ho-ack"),
        operation: "handover.acknowledged",
        resourceTable: "handover",
        resourceId: handoverId,
        expectedVersion: 5,
        changes: { status: "acknowledged", custody_team_id: y, acknowledged_at: "2026-12-21T10:00:00Z" },
        children: notificationChildren("handover", {
          actorId: staffY,
          kind: "handover_acknowledged",
          recipientUserIds: [directorX],
        }),
      }),
    );
    const ackId = (await selectNotifications(directorX)).find((row) => row.kind === "handover_acknowledged")?.id ?? "";
    expect((await itemOf(fixture.staffY, offer2Id)).resolved).toBe(true);
    const ackItem = await itemOf(fixture.directorX, ackId);
    expect(ackItem.actionRequired).toBe(false);
    expect(ackItem.resolved).toBeNull();
  });

  it("handles a handover_escalated row with NULL source_version without yielding resolved: null", async () => {
    const created = expectOk(
      await runGuardedCreate(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ho-null-sv"),
        operation: "handover.created",
        resourceTable: "handover",
        values: {
          project_id: p,
          title: "Escalation null version",
          title_normalized: "escalation null version",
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
        idempotencyKey: nextKey("ho-null-sv-offer"),
        operation: "handover.offered",
        resourceTable: "handover",
        resourceId: handoverId,
        expectedVersion: 1,
        changes: { status: "offered", offered_at: "2026-12-18T09:00:00Z" },
      }),
    );
    await env.DB.prepare(
      `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, handover_id, actor_user_id, source_version, dedup_key)
       VALUES ('coord-esc-null-sv', ?, 'handover_escalated', 1, ?, ?, NULL, NULL, ?)`,
    )
      .bind(staffY, p, handoverId, `handover_escalated:${handoverId}:null`)
      .run();
    expect((await itemOf(fixture.staffY, "coord-esc-null-sv")).resolved).toBe(false);
  });
});

describe("comment_assigned inbox kind", () => {
  it("tracks open -> acknowledged -> resolved -> reopened on comment_assignment", async () => {
    await insertInboxTask({ id: "inbox-ca-task", status: "in_progress" });
    await env.DB.prepare(
      "INSERT INTO comment (id, task_id, project_id, author_user_id, body) VALUES ('inbox-ca-comment', 'inbox-ca-task', ?, ?, 'Please verify copy')",
    )
      .bind(p, directorX)
      .run();

    const assigned = expectOk(
      await runGuardedCreate(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ca-create"),
        operation: "comment.assigned",
        resourceTable: "comment_assignment",
        values: { comment_id: "inbox-ca-comment", assignee_user_id: staffA },
        children: notificationChildren("comment_assignment", {
          actorId: directorX,
          kind: "comment_assigned",
          recipientUserIds: [staffA],
        }),
      }),
    );
    const assignmentId = assigned.result.resourceId;
    const noteId = (await selectNotifications(staffA)).find((row) => row.kind === "comment_assigned")?.id ?? "";
    const initial = await itemOf(fixture.staffA, noteId);
    expect(initial.commentId).toBe("inbox-ca-comment");
    expect(initial.task?.id).toBe("inbox-ca-task");
    expect(initial.resolved).toBe(false);

    // Acknowledge keeps it open (`resolved: false`).
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: staffA,
        transport: "web",
        idempotencyKey: nextKey("ca-ack"),
        operation: "comment.assignment_acknowledged",
        resourceTable: "comment_assignment",
        resourceId: assignmentId,
        expectedVersion: 1,
        changes: { status: "acknowledged", acknowledged_at: "2026-12-21T09:00:00Z" },
      }),
    );
    expect((await itemOf(fixture.staffA, noteId)).resolved).toBe(false);

    // Resolve turns it resolved (`true`).
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: staffA,
        transport: "web",
        idempotencyKey: nextKey("ca-resolve"),
        operation: "comment.assignment_resolved",
        resourceTable: "comment_assignment",
        resourceId: assignmentId,
        expectedVersion: 2,
        changes: { status: "resolved", resolved_at: "2026-12-21T10:00:00Z", resolved_by_user_id: staffA },
      }),
    );
    expect((await itemOf(fixture.staffA, noteId)).resolved).toBe(true);

    // Reopen brings it back open (`false`).
    expectOk(
      await runGuardedMutation(env.DB, {
        actorId: directorX,
        transport: "web",
        idempotencyKey: nextKey("ca-reopen"),
        operation: "comment.assignment_reopened",
        resourceTable: "comment_assignment",
        resourceId: assignmentId,
        expectedVersion: 3,
        changes: { status: "open", resolved_at: null, resolved_by_user_id: null, reopen_reason: "Still missing appendix" },
      }),
    );
    expect((await itemOf(fixture.staffA, noteId)).resolved).toBe(false);
  });
});
