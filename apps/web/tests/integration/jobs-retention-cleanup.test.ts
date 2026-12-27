import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { JOB_BATCH_LIMIT } from "@dotteam/shared/contracts/jobs";
import { resetConversationTables } from "../helpers/db-conversation-reset";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { countJobsRows, insertJobsProject, insertJobsTask, insertJobsUser, readJobsRuns, resetJobsState, runJobsScheduledTick } from "../helpers/jobs-fixture";

// TASK-080 `ephemeral_retention_cleanup` (DEC-027): sessions expired over 30
// days, mutation receipts older than 30 days and `pending` invitations expired
// over 30 days go; `audit_event`, accepted/revoked invitations and anything
// inside the window stay.

const OWNER = "retention-owner";
const INVITEE = "retention-invitee";

function daysAgo(days: number): string {
  return `strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-${days} days')`;
}

async function insertSession(id: string, expiredDaysAgo: number): Promise<void> {
  await env.DB.prepare(`INSERT INTO session (id, token, user_id, expires_at) VALUES (?, ?, ?, ${daysAgo(expiredDaysAgo)})`)
    .bind(id, `token-${id}`, OWNER)
    .run();
}

async function insertReceipt(id: string, ageDays: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO mutation_receipt (id, actor_id, idempotency_key, operation, payload_digest, mutation_id,
       resource_type, resource_id, resource_version, result_json, created_at)
     VALUES (?, ?, ?, 'team.create', 'digest', ?, 'team', 'team-x', 1, '{}', ${daysAgo(ageDays)})`,
  )
    .bind(id, OWNER, `key-${id}`, `mutation-${id}`)
    .run();
}

async function insertInvitation(id: string, status: "pending" | "accepted" | "revoked", expiredDaysAgo: number) {
  const accepted = status === "accepted";
  const revoked = status === "revoked";
  await env.DB.prepare(
    `INSERT INTO invitation (id, token_hash, email, role, status, invited_by_user_id, accepted_user_id,
       revoked_by_user_id, expires_at, accepted_at, revoked_at, last_mutation_id, created_at, updated_at)
     VALUES (?, ?, ?, 'staff', ?, ?, ?, ?, ${daysAgo(expiredDaysAgo)}, ${accepted ? daysAgo(expiredDaysAgo + 1) : "NULL"},
       ${revoked ? daysAgo(expiredDaysAgo + 1) : "NULL"}, ?, ${daysAgo(expiredDaysAgo + 7)}, ${daysAgo(expiredDaysAgo + 7)})`,
  )
    .bind(
      id,
      `hash-${id}`,
      `${id}@example.test`,
      status,
      OWNER,
      accepted ? INVITEE : null,
      revoked ? OWNER : null,
      `mutation-${id}`,
    )
    .run();
}

async function ids(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare(`SELECT id FROM ${table} ORDER BY id`).all<{ id: string }>();
  return results.map((row) => row.id);
}

beforeEach(async () => {
  await resetConversationTables();
  await resetIntegrationTables();
  await resetJobsState();
  await insertJobsUser(OWNER, "owner");
  await insertJobsUser(INVITEE, "staff");
});

describe("ephemeral_retention_cleanup", () => {
  it("deletes 31 d sessions, receipts and pending invitations and keeps audit events and accepted invitations", async () => {
    await insertSession("session-31d", 31);
    await insertSession("session-29d", 29);
    await insertReceipt("receipt-31d", 31);
    await insertReceipt("receipt-1d", 1);
    await insertInvitation("invite-pending-31d", "pending", 31);
    await insertInvitation("invite-pending-29d", "pending", 29);
    await insertInvitation("invite-accepted-31d", "accepted", 31);
    await insertInvitation("invite-revoked-31d", "revoked", 31);
    await env.DB.prepare(
      `INSERT INTO audit_event (id, actor_id, transport, action, resource_type, resource_id, resource_version,
         mutation_id, payload_json, occurred_at)
       VALUES ('audit-400d', ?, 'web', 'team.create', 'team', 'team-x', 1, 'mutation-audit', '{}', ${daysAgo(400)})`,
    )
      .bind(OWNER)
      .run();

    await runJobsScheduledTick();

    expect(await ids("session")).toEqual(["session-29d"]);
    expect(await ids("mutation_receipt")).toEqual(["receipt-1d"]);
    expect(await ids("invitation")).toEqual(["invite-accepted-31d", "invite-pending-29d", "invite-revoked-31d"]);
    expect(await ids("audit_event")).toEqual(["audit-400d"]);
    expect(await readJobsRuns("ephemeral_retention_cleanup")).toEqual([
      expect.objectContaining({ status: "succeeded", processedCount: 3 }),
    ]);
  });

  describe("webhook delivery receipts (TASK-123)", () => {
    const PROJECT = "retention-project";
    const TASK = "retention-task";

    beforeEach(async () => {
      await insertJobsProject(PROJECT, OWNER, []);
      await insertJobsTask(TASK, PROJECT, OWNER);
      await env.DB.prepare(
        `INSERT INTO github_repo_mapping (id, project_id, repo_full_name, allowed_events_json, created_by_user_id)
         VALUES ('mapping', ?, 'org/repo', '["pull_request"]', ?)`,
      )
        .bind(PROJECT, OWNER)
        .run();
    });

    const insertDeliveries = (prefix: string, ageDays: number, total = 1) =>
      env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO integration_receipt (id, provider, delivery_id, mapping_id, event_type, outcome, created_at)
         SELECT ? || '-' || i, 'github', ? || '-' || i, 'mapping', 'pull_request', 'unmapped', ${daysAgo(ageDays)} FROM n`,
      )
        .bind(total, prefix, prefix)
        .run();

    it("purges those received over 30 days ago and keeps the durable provenance", async () => {
      await insertDeliveries("delivery-31d", 31);
      await insertDeliveries("delivery-29d", 29);
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO task_evidence (id, task_id, kind, url, label, added_by_user_id, created_at)
           VALUES ('evidence', ?, 'external_url', 'https://example.test/pull/1', 'PR 1', ?, ${daysAgo(400)})`,
        ).bind(TASK, OWNER),
        env.DB.prepare(
          `INSERT INTO task_evidence_provenance (id, task_evidence_id, task_id, provider, repo_full_name, external_id,
             event_type, source_actor, source_state, source_updated_at, delivery_id, created_at)
           VALUES ('provenance', 'evidence', ?, 'github', 'org/repo', 'pr:1', 'pull_request', 'synthetic', 'open',
             ${daysAgo(400)}, 'delivery-31d-1', ${daysAgo(400)})`,
        ).bind(TASK),
      ]);
      await runJobsScheduledTick();
      expect(await ids("integration_receipt")).toEqual(["delivery-29d-1"]);
      expect(await ids("task_evidence_provenance")).toEqual(["provenance"]);
      expect(await ids("github_repo_mapping")).toEqual(["mapping"]);
      expect((await readJobsRuns("ephemeral_retention_cleanup")).map((run) => run.processedCount)).toEqual([1]);
    });

    it("deletes at most one bounded batch per run", async () => {
      await insertDeliveries("old", 31, JOB_BATCH_LIMIT + 1);
      await runJobsScheduledTick();
      expect(await countJobsRows("integration_receipt")).toBe(1);
    });
  });

  describe("conversation rate windows (TASK-188)", () => {
    const insertWindows = (scope: string, endsIn: string, total = 1) =>
      env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO conversation_rate_limit (bucket_kind, actor_id, scope_id, window_start, request_count, expires_at)
         SELECT 'message_send', ?, ? || '-' || i, strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day'), 30,
           strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?) FROM n`,
      )
        .bind(total, OWNER, scope, endsIn)
        .run();
    const scopes = async () => {
      const { results } = await env.DB.prepare("SELECT scope_id FROM conversation_rate_limit ORDER BY scope_id").all<{ scope_id: string }>();
      return results.map((row) => row.scope_id);
    };

    it("deletes the ended ones and keeps an active one", async () => {
      await insertWindows("ended", "-1 seconds");
      await insertWindows("active", "+1 hour");
      await runJobsScheduledTick();
      expect(await scopes()).toEqual(["active-1"]);
      expect((await readJobsRuns("ephemeral_retention_cleanup")).map((run) => run.processedCount)).toEqual([1]);
    });

    it("deletes at most one bounded batch per run, oldest first", async () => {
      await insertWindows("newer", "-1 minutes");
      await insertWindows("older", "-2 hours", JOB_BATCH_LIMIT);
      await runJobsScheduledTick();
      expect(await scopes()).toEqual(["newer-1"]);
    });
  });

  it("deletes nothing more on a repeated run", async () => {
    await insertInvitation("invite-pending-31d", "pending", 31);
    await runJobsScheduledTick();
    await runJobsScheduledTick();
    expect(await countJobsRows("invitation")).toBe(0);
    expect((await readJobsRuns("ephemeral_retention_cleanup")).map((run) => run.processedCount)).toEqual([1, 0]);
  });
});
