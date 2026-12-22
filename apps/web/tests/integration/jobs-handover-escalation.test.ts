import { workingHoursBetween } from "@dotteam/shared";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  countJobsRows,
  insertJobsProject,
  insertJobsTeam,
  insertJobsUser,
  readJobsRuns,
  resetJobsState,
  runJobsScheduledTick,
} from "../helpers/jobs-fixture";

// TASK-080 `handover_escalation` (`B03-L2-09`): an `offered` handover still
// unacknowledged after more than 24 working hours (Mon–Fri 09:00–17:00 WIB)
// escalates once: `escalated_at` stamped, one actorless `escalated` event, and
// one `handover_escalated` item per receiving-team `Director`/`CTO` and the
// `owner` who still see the project. Each re-offer opens a new window and
// escalates once more (p1 Lane 2 decision). Rows are inserted directly; the handover
// API belongs to TASK-082.

const OWNER = "esc-owner";
const RECEIVING_DIRECTOR = "esc-receiving-director";
const RECEIVING_CTO = "esc-receiving-cto";
const RECEIVING_STAFF = "esc-receiving-staff";
const SUSPENDED_DIRECTOR = "esc-suspended-director";
const SENDING_DIRECTOR = "esc-sending-director";
const SENDING_TEAM = "esc-sending-team";
const RECEIVING_TEAM = "esc-receiving-team";
const PROJECT = "esc-project";
const HANDOVER = "esc-handover";

/** Friday 2026-01-09 10:00 WIB. */
const OFFERED_AT = "2026-01-09T03:00:00Z";
/** Wednesday 2026-01-14 09:30 WIB: 7 + 8 + 8 + 0.5 = 23.5 working hours. */
const AT_23_5_WORKING_HOURS = "2026-01-14T02:30:00Z";
/** Wednesday 2026-01-14 10:06 WIB: 24.1 working hours, across a weekend. */
const AT_24_1_WORKING_HOURS = "2026-01-14T03:06:00Z";

async function insertOfferedHandover(id: string, offeredAt: string, status = "offered"): Promise<void> {
  const custody = status === "acknowledged" ? RECEIVING_TEAM : SENDING_TEAM;
  await env.DB.prepare(
    `INSERT INTO handover (id, project_id, title, title_normalized, sending_team_id, receiving_team_id,
       custody_team_id, status, created_by_user_id, offered_at, acknowledged_at, version)
     VALUES (?, ?, 'Synthetic handover', 'synthetic handover', ?, ?, ?, ?, ?, ?, ?, 3)`,
  )
    .bind(
      id,
      PROJECT,
      SENDING_TEAM,
      RECEIVING_TEAM,
      custody,
      status,
      SENDING_DIRECTOR,
      offeredAt,
      status === "acknowledged" ? offeredAt : null,
    )
    .run();
}

/** Thursday 2026-01-15 10:00 WIB: the re-offer after `changes_requested`. */
const REOFFERED_AT = "2026-01-15T03:00:00Z";
/** Tuesday 2026-01-20 09:30 WIB: 23.5 working hours after the re-offer. */
const REOFFER_AT_23_5_WORKING_HOURS = "2026-01-20T02:30:00Z";
/** Tuesday 2026-01-20 10:06 WIB: 24.1 working hours after the re-offer. */
const REOFFER_AT_24_1_WORKING_HOURS = "2026-01-20T03:06:00Z";

/**
 * What TASK-082's Request changes + Offer leave behind: `offered` again with
 * a fresh `offered_at`, `version` bumped twice (3 → 5) and the previous
 * offer's `escalated_at` kept (0006 lets it persist).
 */
async function simulateReoffer(id: string, offeredAt: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE handover SET status = 'offered', offered_at = ?, version = version + 2, last_mutation_id = ? WHERE id = ?",
  )
    .bind(offeredAt, crypto.randomUUID(), id)
    .run();
}

async function readHandover(id: string) {
  return env.DB.prepare(
    'SELECT status, version, escalated_at AS "escalatedAt", last_mutation_id AS "lastMutationId" FROM handover WHERE id = ?',
  )
    .bind(id)
    .first<{ status: string; version: number; escalatedAt: string | null; lastMutationId: string | null }>();
}

async function readEscalationItems(handoverId: string) {
  const { results } = await env.DB.prepare(
    `SELECT recipient_user_id AS "recipient", kind, action_required AS "actionRequired", project_id AS "projectId",
            actor_user_id AS "actorUserId", source_version AS "sourceVersion", dedup_key AS "dedupKey"
     FROM notification WHERE handover_id = ? ORDER BY recipient_user_id`,
  )
    .bind(handoverId)
    .all();
  return results;
}

beforeEach(async () => {
  await resetJobsState();
  await insertJobsUser(OWNER, "owner");
  await insertJobsUser(RECEIVING_DIRECTOR, "director");
  await insertJobsUser(RECEIVING_CTO, "cto");
  await insertJobsUser(RECEIVING_STAFF, "staff");
  await insertJobsUser(SUSPENDED_DIRECTOR, "director", "suspended");
  await insertJobsUser(SENDING_DIRECTOR, "director");
  await insertJobsTeam(SENDING_TEAM, [SENDING_DIRECTOR]);
  await insertJobsTeam(RECEIVING_TEAM, [RECEIVING_DIRECTOR, RECEIVING_CTO, RECEIVING_STAFF, SUSPENDED_DIRECTOR]);
  await insertJobsProject(PROJECT, SENDING_DIRECTOR, [SENDING_TEAM, RECEIVING_TEAM]);
});

describe("handover_escalation", () => {
  it("uses the shared WIB working-hour clock for the two probe instants", () => {
    expect(workingHoursBetween(OFFERED_AT, AT_23_5_WORKING_HOURS)).toBeCloseTo(23.5, 6);
    expect(workingHoursBetween(OFFERED_AT, AT_24_1_WORKING_HOURS)).toBeCloseTo(24.1, 6);
    expect(workingHoursBetween(REOFFERED_AT, REOFFER_AT_23_5_WORKING_HOURS)).toBeCloseTo(23.5, 6);
    expect(workingHoursBetween(REOFFERED_AT, REOFFER_AT_24_1_WORKING_HOURS)).toBeCloseTo(24.1, 6);
  });

  it("does not escalate at 23.5 working hours", async () => {
    await insertOfferedHandover(HANDOVER, OFFERED_AT);
    await runJobsScheduledTick(Date.parse(AT_23_5_WORKING_HOURS));
    expect((await readHandover(HANDOVER))?.escalatedAt).toBeNull();
    expect(await countJobsRows("handover_event")).toBe(0);
    expect(await countJobsRows("notification")).toBe(0);
    expect(await readJobsRuns("handover_escalation")).toEqual([
      expect.objectContaining({ status: "succeeded", processedCount: 0 }),
    ]);
  });

  it("escalates once at 24.1 working hours across a weekend with two overlapping runs", async () => {
    await insertOfferedHandover(HANDOVER, OFFERED_AT);
    const auditBefore = await countJobsRows("audit_event");
    await Promise.all([
      runJobsScheduledTick(Date.parse(AT_24_1_WORKING_HOURS)),
      runJobsScheduledTick(Date.parse(AT_24_1_WORKING_HOURS)),
    ]);
    const handover = await readHandover(HANDOVER);
    expect(handover?.status).toBe("offered");
    expect(handover?.version).toBe(3);
    expect(handover?.escalatedAt).toBe(AT_24_1_WORKING_HOURS);
    expect(handover?.lastMutationId).not.toBeNull();
    const { results: events } = await env.DB.prepare(
      'SELECT kind, actor_user_id AS "actorUserId", reason FROM handover_event WHERE handover_id = ?',
    )
      .bind(HANDOVER)
      .all();
    expect(events).toEqual([{ kind: "escalated", actorUserId: null, reason: null }]);
    const dedupKey = `handover_escalated:${HANDOVER}:3`;
    expect(await readEscalationItems(HANDOVER)).toEqual(
      [OWNER, RECEIVING_CTO, RECEIVING_DIRECTOR].sort().map((recipient) => ({
        recipient,
        kind: "handover_escalated",
        actionRequired: 1,
        projectId: PROJECT,
        actorUserId: null,
        sourceVersion: 3,
        dedupKey,
      })),
    );
    expect(await countJobsRows("audit_event")).toBe(auditBefore);
    const runs = await readJobsRuns("handover_escalation");
    expect(runs.map((run) => run.status)).toEqual(["succeeded", "succeeded"]);
    expect(runs.reduce((sum, run) => sum + run.processedCount, 0)).toBe(1);

    await runJobsScheduledTick(Date.parse(AT_24_1_WORKING_HOURS) + 86_400_000);
    expect(await countJobsRows("handover_event")).toBe(1);
    expect(await countJobsRows("notification")).toBe(3);
  });

  it("escalates each re-offer once in its own 24 working-hour window, overlapping runs adding nothing", async () => {
    await insertOfferedHandover(HANDOVER, OFFERED_AT);
    await runJobsScheduledTick(Date.parse(AT_24_1_WORKING_HOURS));
    expect((await readHandover(HANDOVER))?.escalatedAt).toBe(AT_24_1_WORKING_HOURS);

    await simulateReoffer(HANDOVER, REOFFERED_AT);
    await runJobsScheduledTick(Date.parse(REOFFER_AT_23_5_WORKING_HOURS));
    expect((await readHandover(HANDOVER))?.escalatedAt).toBe(AT_24_1_WORKING_HOURS);
    expect(await countJobsRows("handover_event")).toBe(1);
    expect(await countJobsRows("notification")).toBe(3);

    await Promise.all([
      runJobsScheduledTick(Date.parse(REOFFER_AT_24_1_WORKING_HOURS)),
      runJobsScheduledTick(Date.parse(REOFFER_AT_24_1_WORKING_HOURS)),
    ]);
    const handover = await readHandover(HANDOVER);
    expect(handover?.version).toBe(5);
    expect(handover?.escalatedAt).toBe(REOFFER_AT_24_1_WORKING_HOURS);
    expect(await countJobsRows("handover_event", "handover_id = ? AND kind = 'escalated'", HANDOVER)).toBe(2);
    const items = await readEscalationItems(HANDOVER);
    expect(items).toHaveLength(6);
    expect(items.filter((item) => item.dedupKey === `handover_escalated:${HANDOVER}:5`)).toEqual(
      [OWNER, RECEIVING_CTO, RECEIVING_DIRECTOR].sort().map((recipient) =>
        expect.objectContaining({ recipient, sourceVersion: 5 }),
      ),
    );
    const runs = await readJobsRuns("handover_escalation");
    expect(runs.map((run) => run.processedCount)).toEqual([1, 0, expect.any(Number), expect.any(Number)]);
    expect(runs.slice(2).reduce((sum, run) => sum + run.processedCount, 0)).toBe(1);

    await runJobsScheduledTick(Date.parse(REOFFER_AT_24_1_WORKING_HOURS) + 86_400_000);
    expect(await countJobsRows("handover_event")).toBe(2);
    expect(await countJobsRows("notification")).toBe(6);
  });

  it("notifies only the owner once the receiving team no longer participates in the project", async () => {
    await insertOfferedHandover(HANDOVER, OFFERED_AT);
    await env.DB.prepare("DELETE FROM project_team WHERE project_id = ? AND team_id = ?")
      .bind(PROJECT, RECEIVING_TEAM)
      .run();
    await runJobsScheduledTick(Date.parse(AT_24_1_WORKING_HOURS));
    expect((await readEscalationItems(HANDOVER)).map((item) => item.recipient)).toEqual([OWNER]);
  });

  it("never escalates a handover that is no longer offered", async () => {
    await insertOfferedHandover(HANDOVER, OFFERED_AT, "acknowledged");
    await runJobsScheduledTick(Date.parse(AT_24_1_WORKING_HOURS));
    expect((await readHandover(HANDOVER))?.escalatedAt).toBeNull();
    expect(await countJobsRows("handover_event")).toBe(0);
    expect(await countJobsRows("notification")).toBe(0);
  });

  it("escalates only the overdue offers, oldest first", async () => {
    await insertOfferedHandover("esc-old", OFFERED_AT);
    await insertOfferedHandover("esc-fresh", "2026-01-13T03:00:00Z");
    await runJobsScheduledTick(Date.parse(AT_24_1_WORKING_HOURS));
    expect((await readHandover("esc-old"))?.escalatedAt).not.toBeNull();
    expect((await readHandover("esc-fresh"))?.escalatedAt).toBeNull();
    expect(await countJobsRows("notification", "handover_id = ?", "esc-fresh")).toBe(0);
  });
});
