import { JOB_BATCH_LIMIT, OUTBOX_MAX_ATTEMPTS } from "@dotteam/shared/contracts/jobs";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetClientJourneyTables } from "../helpers/db-client-journey-reset";
import { resetConversationTables } from "../helpers/db-conversation-reset";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { STEP_1, create, harmless, newRow, run, seedProcessGuardFixture, stepOf, update } from "../helpers/db-mutation-process-fixture";
import { resetProcessTables } from "../helpers/db-process-reset";
import type { GuardedMutationResult } from "../../src/lib/guarded-mutation";
import {
  countJobsRows,
  insertJobsOutboxEvent,
  insertJobsProject,
  insertJobsTask,
  insertJobsTeam,
  insertJobsUser,
  readJobsOutboxState,
  readJobsRuns,
  resetJobsState,
  runJobsScheduledTick,
} from "../helpers/jobs-fixture";

// TASK-080 `outbox_dispatch` (`B03-L1-04`, AC-02, AC-INT-02, AC-INT-12): every
// queued event re-checks its initiating actor's current authority inside the
// receipt INSERT, so a revoked actor gets `skipped_unauthorized` with zero
// effect; `outbox_dispatch_receipt` makes repeated and overlapping runs add
// nothing. Events are written the way the guard writes them (audit event +
// outbox event sharing one mutation id) with a misleading `payload_json` that
// the dispatcher must ignore.

const OWNER = "jobs-owner";
const DIRECTOR = "jobs-director";
const STAFF = "jobs-staff";
const OUTSIDER = "jobs-outsider";
const TEAM_A = "jobs-team-a";
const TEAM_B = "jobs-team-b";
const PROJECT = "jobs-project";
const TASK = "jobs-task";

/** Row counts of every table a consumer effect could touch. */
const EFFECT_TABLES = ["notification", "task_activity", "audit_event", "mutation_receipt", "handover_event"] as const;

async function effectCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of EFFECT_TABLES) {
    counts[table] = await countJobsRows(table);
  }
  return counts;
}

beforeEach(async () => {
  await resetConversationTables();
  // Client-journey rows reference the project and users `resetJobsState()` deletes.
  await resetClientJourneyTables();
  await resetIntegrationTables();
  await resetJobsState();
  await insertJobsUser(OWNER, "owner");
  await insertJobsUser(DIRECTOR, "director");
  await insertJobsUser(STAFF, "staff");
  await insertJobsUser(OUTSIDER, "staff");
  await insertJobsTeam(TEAM_A, [DIRECTOR, STAFF]);
  await insertJobsTeam(TEAM_B, [OUTSIDER]);
  await insertJobsProject(PROJECT, DIRECTOR, [TEAM_A]);
  await insertJobsTask(TASK, PROJECT, STAFF);
});

describe("outbox_dispatch authorization recheck", () => {
  it("dispatches an authorized project-root event once and records the run", async () => {
    const eventId = await insertJobsOutboxEvent({ resourceType: "task", resourceId: TASK, actorId: STAFF });
    await runJobsScheduledTick();
    const state = await readJobsOutboxState(eventId);
    expect(state.status).toBe("dispatched");
    expect(state.attemptCount).toBe(1);
    expect(state.dispatchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(state.receipts).toEqual([{ consumerName: "in_app", outcome: "dispatched" }]);
    expect(await readJobsRuns("outbox_dispatch")).toEqual([
      expect.objectContaining({ trigger: "scheduled", status: "succeeded", processedCount: 1, errorMessage: null }),
    ]);
  });

  it("skips with zero effect when the actor left every participating team before dispatch", async () => {
    const eventId = await insertJobsOutboxEvent({ resourceType: "task", resourceId: TASK, actorId: STAFF });
    await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(TEAM_A, STAFF).run();
    const before = await effectCounts();
    await runJobsScheduledTick();
    const state = await readJobsOutboxState(eventId);
    expect(state.status).toBe("dispatched");
    expect(state.receipts).toEqual([{ consumerName: "in_app", outcome: "skipped_unauthorized" }]);
    expect(await effectCounts()).toEqual(before);
  });

  it.each([
    ["suspended", "UPDATE member SET status = 'suspended' WHERE user_id = ?"],
    ["removed", "UPDATE member SET status = 'removed' WHERE user_id = ?"],
  ])("skips a project event whose accountable-owner actor was %s", async (_label, revoke) => {
    const eventId = await insertJobsOutboxEvent({ resourceType: "project", resourceId: PROJECT, actorId: DIRECTOR });
    await env.DB.prepare(revoke).bind(DIRECTOR).run();
    await runJobsScheduledTick();
    expect((await readJobsOutboxState(eventId)).receipts).toEqual([
      { consumerName: "in_app", outcome: "skipped_unauthorized" },
    ]);
  });

  it("re-checks the project of a task child through its task and ignores payload_json", async () => {
    await env.DB.prepare("INSERT INTO task_checklist_item (id, task_id, label, position) VALUES (?, ?, 'Step', 1)")
      .bind("jobs-item", TASK)
      .run();
    const allowed = await insertJobsOutboxEvent({
      resourceType: "task_checklist_item",
      resourceId: "jobs-item",
      actorId: STAFF,
    });
    // The outsider sees no project of team A; the payload claims the owner acted.
    const denied = await insertJobsOutboxEvent({
      resourceType: "task_checklist_item",
      resourceId: "jobs-item",
      actorId: OUTSIDER,
      payloadJson: JSON.stringify({ actorId: OWNER, projectId: PROJECT }),
    });
    await runJobsScheduledTick();
    expect((await readJobsOutboxState(allowed)).receipts[0]?.outcome).toBe("dispatched");
    expect((await readJobsOutboxState(denied)).receipts[0]?.outcome).toBe("skipped_unauthorized");
  });

  it("lets the workspace owner dispatch on any project", async () => {
    const eventId = await insertJobsOutboxEvent({ resourceType: "task", resourceId: TASK, actorId: OWNER });
    await runJobsScheduledTick();
    expect((await readJobsOutboxState(eventId)).receipts[0]?.outcome).toBe("dispatched");
  });

  it("requires the active owner for team and member events", async () => {
    const ownerTeam = await insertJobsOutboxEvent({ resourceType: "team", resourceId: TEAM_A, actorId: OWNER });
    const directorTeam = await insertJobsOutboxEvent({ resourceType: "team", resourceId: TEAM_A, actorId: DIRECTOR });
    const ownerMember = await insertJobsOutboxEvent({
      resourceType: "member",
      resourceId: `member-${STAFF}`,
      actorId: OWNER,
    });
    const staffMember = await insertJobsOutboxEvent({
      resourceType: "member",
      resourceId: `member-${STAFF}`,
      actorId: STAFF,
    });
    await runJobsScheduledTick();
    expect((await readJobsOutboxState(ownerTeam)).receipts[0]?.outcome).toBe("dispatched");
    expect((await readJobsOutboxState(directorTeam)).receipts[0]?.outcome).toBe("skipped_unauthorized");
    expect((await readJobsOutboxState(ownerMember)).receipts[0]?.outcome).toBe("dispatched");
    expect((await readJobsOutboxState(staffMember)).receipts[0]?.outcome).toBe("skipped_unauthorized");
  });

  it("requires an active member for daily check-in events", async () => {
    await env.DB.prepare("INSERT INTO daily_checkin (id, user_id, wib_date) VALUES ('jobs-checkin', ?, '2026-01-09')")
      .bind(STAFF)
      .run();
    const active = await insertJobsOutboxEvent({ resourceType: "daily_checkin", resourceId: "jobs-checkin", actorId: STAFF });
    await runJobsScheduledTick();
    const revoked = await insertJobsOutboxEvent({ resourceType: "daily_checkin", resourceId: "jobs-checkin", actorId: STAFF });
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(STAFF).run();
    await runJobsScheduledTick();
    expect((await readJobsOutboxState(active)).receipts[0]?.outcome).toBe("dispatched");
    expect((await readJobsOutboxState(revoked)).receipts[0]?.outcome).toBe("skipped_unauthorized");
  });

  it("re-checks client_journey and share_link events against their project (TASK-097, `B04-L1-14`)", async () => {
    const journey = "jobs-client-journey";
    const link = "jobs-share-link";
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES (?, ?, '{}', ?)",
      ).bind(journey, PROJECT, DIRECTOR),
      env.DB.prepare(
        "INSERT INTO share_link (id, project_id, token_hash, label, created_by_user_id) VALUES (?, ?, ?, 'Client', ?)",
      ).bind(link, PROJECT, "a".repeat(64), DIRECTOR),
    ]);
    const allowed = [
      await insertJobsOutboxEvent({ resourceType: "client_journey", resourceId: journey, actorId: DIRECTOR }),
      await insertJobsOutboxEvent({ resourceType: "share_link", resourceId: link, actorId: DIRECTOR }),
    ];
    // The outsider sees no project of team A, whatever the payload claims.
    const denied = [
      await insertJobsOutboxEvent({
        resourceType: "client_journey",
        resourceId: journey,
        actorId: OUTSIDER,
        payloadJson: JSON.stringify({ actorId: OWNER, projectId: PROJECT }),
      }),
      await insertJobsOutboxEvent({ resourceType: "share_link", resourceId: link, actorId: OUTSIDER }),
    ];
    const before = await effectCounts();
    await runJobsScheduledTick();
    for (const eventId of allowed) {
      expect((await readJobsOutboxState(eventId)).receipts).toEqual([{ consumerName: "in_app", outcome: "dispatched" }]);
    }
    for (const eventId of denied) {
      expect((await readJobsOutboxState(eventId)).receipts).toEqual([
        { consumerName: "in_app", outcome: "skipped_unauthorized" },
      ]);
    }
    // The in-app consumer has no effect for client events.
    expect(await effectCounts()).toEqual(before);
  });

  it.each(["client_journey", "share_link"] as const)(
    "skips a %s event whose actor was revoked before dispatch",
    async (resourceType) => {
      const resourceId = `jobs-${resourceType}`;
      const insert =
        resourceType === "client_journey"
          ? env.DB.prepare(
              "INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES (?, ?, '{}', ?)",
            ).bind(resourceId, PROJECT, DIRECTOR)
          : env.DB.prepare(
              "INSERT INTO share_link (id, project_id, token_hash, label, created_by_user_id) VALUES (?, ?, ?, 'Client', ?)",
            ).bind(resourceId, PROJECT, "b".repeat(64), DIRECTOR);
      await insert.run();
      const eventId = await insertJobsOutboxEvent({ resourceType, resourceId, actorId: DIRECTOR });
      await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(DIRECTOR).run();
      const before = await effectCounts();
      await runJobsScheduledTick();
      const state = await readJobsOutboxState(eventId);
      expect(state.status).toBe("dispatched");
      expect(state.receipts).toEqual([{ consumerName: "in_app", outcome: "skipped_unauthorized" }]);
      expect(await effectCounts()).toEqual(before);
    },
  );

  it("lets only the owner's token events and visible mapping events through (TASK-123)", async () => {
    await env.DB.prepare(
      `INSERT INTO github_repo_mapping (id, project_id, repo_full_name, allowed_events_json, created_by_user_id)
       VALUES ('jobs-mapping', ?, 'org/repo', '["pull_request"]', ?)`,
    )
      .bind(PROJECT, DIRECTOR)
      .run();
    const event = (resourceType: string, resourceId: string, actorId: string) =>
      insertJobsOutboxEvent({ resourceType, resourceId, actorId });
    const allowed = [
      await event("personal_access_token", "jobs-token", OWNER),
      await event("github_repo_mapping", "jobs-mapping", DIRECTOR),
    ];
    const denied = [
      await event("personal_access_token", "jobs-token", DIRECTOR),
      await event("github_repo_mapping", "jobs-mapping", OUTSIDER),
    ];
    const before = await effectCounts();
    await runJobsScheduledTick();
    const outcomes = async (eventIds: string[]) =>
      (await Promise.all(eventIds.map(readJobsOutboxState))).map((state) => state.receipts.map((receipt) => receipt.outcome));
    expect(await outcomes(allowed)).toEqual([["dispatched"], ["dispatched"]]);
    expect(await outcomes(denied)).toEqual([["skipped_unauthorized"], ["skipped_unauthorized"]]);
    expect(await effectCounts()).toEqual(before);
  });

  it("re-checks room administration and room membership for conversation and message events (TASK-188)", async () => {
    const room = "INSERT INTO conversation (id, kind, team_id, name, name_normalized, project_id, dm_first_user_id, dm_second_user_id, created_by_user_id) VALUES ";
    await env.DB.batch([
      env.DB.prepare(`${room} ('channel', 'team', ?, 'General', 'general', NULL, NULL, NULL, ?)`).bind(TEAM_A, DIRECTOR),
      env.DB.prepare(`${room} ('discussion', 'project', NULL, NULL, NULL, ?, NULL, NULL, ?)`).bind(PROJECT, DIRECTOR),
      env.DB.prepare(`${room} ('direct', 'dm', NULL, NULL, NULL, NULL, ?, ?, ?)`).bind(DIRECTOR, STAFF, STAFF),
      ...["channel", "discussion", "direct"].map((id) =>
        env.DB.prepare(
          "INSERT INTO message (id, conversation_id, sequence, sender_user_id, body, body_normalized) VALUES (?, ?, 1, ?, 'x', 'x')",
        ).bind(`in-${id}`, id, STAFF),
      ),
    ]);
    // A leader of another team: right role, no membership.
    const OTHER_CTO = "jobs-other-cto";
    await insertJobsUser(OTHER_CTO, "cto");
    await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(TEAM_B, OTHER_CTO).run();
    const outcomes = async (events: [resourceType: string, resourceId: string, actorId: string][]) => {
      const ids: string[] = [];
      for (const [resourceType, resourceId, actorId] of events) {
        ids.push(await insertJobsOutboxEvent({ resourceType, resourceId, actorId }));
      }
      const before = await effectCounts();
      await runJobsScheduledTick();
      expect(await effectCounts()).toEqual(before);
      return (await Promise.all(ids.map(readJobsOutboxState))).map((state) => state.receipts.map((receipt) => receipt.outcome).join());
    };
    const allowed: [string, string, string][] = [
      ["conversation", "channel", OWNER],
      ["conversation", "channel", DIRECTOR],
      ["conversation", "discussion", OWNER],
      ["conversation", "discussion", DIRECTOR],
      ["message", "in-channel", STAFF],
      ["message", "in-discussion", STAFF],
    ];
    expect(await outcomes(allowed)).toEqual(Array(allowed.length).fill("dispatched"));
    const denied: [string, string, string][] = [
      ["conversation", "channel", STAFF],
      ["conversation", "channel", OUTSIDER],
      ["conversation", "channel", OTHER_CTO],
      ["conversation", "discussion", STAFF],
      ["conversation", "discussion", OUTSIDER],
      ["conversation", "discussion", OTHER_CTO],
      ["conversation", "absent", OWNER],
      ["conversation", "direct", OWNER],
      ["message", "in-channel", OUTSIDER],
      ["message", "in-channel", OWNER],
      ["message", "in-discussion", OUTSIDER],
      ["message", "in-discussion", OTHER_CTO],
      ["message", "in-direct", STAFF],
      ["message", "absent", STAFF],
    ];
    expect(await outcomes(denied)).toEqual(Array(denied.length).fill("skipped_unauthorized"));
    // Everyone is suspended after the write.
    await env.DB.prepare("UPDATE member SET status = 'suspended'").run();
    expect(await outcomes(allowed)).toEqual(Array(allowed.length).fill("skipped_unauthorized"));
  });

  it("skips an event without an initiating audit event", async () => {
    const eventId = await insertJobsOutboxEvent({ resourceType: "task", resourceId: TASK, actorId: null });
    await runJobsScheduledTick();
    expect((await readJobsOutboxState(eventId)).receipts).toEqual([
      { consumerName: "in_app", outcome: "skipped_unauthorized" },
    ]);
  });
});

describe("outbox_dispatch idempotency and bounds", () => {
  it("adds nothing on repeated runs", async () => {
    const eventId = await insertJobsOutboxEvent({ resourceType: "task", resourceId: TASK, actorId: STAFF });
    await runJobsScheduledTick();
    const first = await readJobsOutboxState(eventId);
    await runJobsScheduledTick();
    await runJobsScheduledTick();
    expect(await readJobsOutboxState(eventId)).toEqual(first);
    expect(await countJobsRows("outbox_dispatch_receipt")).toBe(1);
    expect((await readJobsRuns("outbox_dispatch")).map((run) => run.processedCount)).toEqual([1, 0, 0]);
  });

  it("writes one receipt when two runs overlap", async () => {
    const eventIds = await Promise.all(
      [0, 1, 2].map((index) =>
        insertJobsOutboxEvent({ resourceType: "task", resourceId: TASK, actorId: STAFF, ageSeconds: 60 + index }),
      ),
    );
    await Promise.all([runJobsScheduledTick(), runJobsScheduledTick()]);
    for (const eventId of eventIds) {
      const state = await readJobsOutboxState(eventId);
      expect(state.receipts).toHaveLength(1);
      expect(state.attemptCount).toBe(1);
    }
    const runs = await readJobsRuns("outbox_dispatch");
    expect(runs.map((run) => run.status)).toEqual(["succeeded", "succeeded"]);
    expect(runs.reduce((sum, run) => sum + run.processedCount, 0)).toBe(3);
  });

  it(`handles at most ${JOB_BATCH_LIMIT} events per run, oldest first`, async () => {
    const statements = Array.from({ length: JOB_BATCH_LIMIT + 1 }, (_, index) =>
      insertJobsOutboxEvent({ resourceType: "task", resourceId: TASK, actorId: STAFF, ageSeconds: 1000 - index }),
    );
    const eventIds = await Promise.all(statements);
    await runJobsScheduledTick();
    expect(await countJobsRows("outbox_event", "status = 'pending'")).toBe(1);
    expect((await readJobsOutboxState(eventIds[JOB_BATCH_LIMIT] as string)).status).toBe("pending");
    await runJobsScheduledTick();
    expect(await countJobsRows("outbox_event", "status = 'pending'")).toBe(0);
    expect((await readJobsRuns("outbox_dispatch")).map((run) => run.processedCount)).toEqual([JOB_BATCH_LIMIT, 1]);
  });

  it(`never retries an event after ${OUTBOX_MAX_ATTEMPTS} attempts`, async () => {
    const exhausted = await insertJobsOutboxEvent({
      resourceType: "task",
      resourceId: TASK,
      actorId: STAFF,
      attemptCount: OUTBOX_MAX_ATTEMPTS,
    });
    await runJobsScheduledTick();
    expect(await readJobsOutboxState(exhausted)).toEqual(
      expect.objectContaining({ status: "pending", attemptCount: OUTBOX_MAX_ATTEMPTS, receipts: [] }),
    );
  });

  it(`marks an undispatchable event failed on attempt ${OUTBOX_MAX_ATTEMPTS}`, async () => {
    const eventId = await insertJobsOutboxEvent({ resourceType: "spike_task", resourceId: TASK, actorId: STAFF });
    for (let attempt = 1; attempt <= OUTBOX_MAX_ATTEMPTS + 1; attempt += 1) {
      await runJobsScheduledTick();
    }
    expect(await readJobsOutboxState(eventId)).toEqual(
      expect.objectContaining({ status: "failed", attemptCount: OUTBOX_MAX_ATTEMPTS, receipts: [] }),
    );
    const runs = await readJobsRuns("outbox_dispatch");
    expect(runs.map((run) => run.status)).toEqual([...Array(OUTBOX_MAX_ATTEMPTS).fill("failed"), "succeeded"]);
    expect(runs[0]?.errorMessage).toBe("1 item(s) failed; see the Worker log.");
  });
});

// TASK-136 (`KP-R4`, Register B): the actor of an event about a document, a
// template, a run, a client, a request or a saved view must still have the
// right that the write needed.
describe("outbox_dispatch authority of Batch 06", () => {
  beforeEach(seedProcessGuardFixture);
  // The next test deletes the projects and people that these rows name.
  afterEach(resetProcessTables);

  const outcomeOf = async (eventId: string) => {
    const { receipts } = await readJobsOutboxState(eventId);
    expect(receipts).toHaveLength(1);
    return receipts[0]?.outcome;
  };

  it.each([
    ["workspace_module", "knowledge", ["owner"], ["directorA", "staffA"]],
    ["document", "projectA_draft", ["staffA", "owner"], ["author", "staffB"]],
    ["document", "organization_published", ["author", "directorB"], ["staffB"]],
    ["workflow", "teamA_published", ["directorA", "owner"], ["staffA", "directorB", "suspended"]],
    ["workflow_run", "projectA", ["staffA", "accountable"], ["staffB", "removed"]],
    ["workflow_run_step", STEP_1, ["staffA", "both"], ["staffB", "suspended"]],
    ["workflow_step_evidence", "proof-1", ["staffA", "ctoA"], ["staffB", "author"]],
    ["client", "acme", ["directorB", "owner"], ["staffA", "suspended"]],
    ["client_contact", "contact", ["ctoA"], ["both", "removed"]],
    ["intake_item", "triage", ["author", "staffA"], ["staffB", "suspended"]],
    ["scope_change", "change", ["directorA", "owner"], ["staffA", "directorB", "accountable"]],
    ["saved_view", "view", ["staffA"], ["owner", "directorA"]],
  ])("%s %s", async (resourceType, resourceId, allowed, denied) => {
    const events = await Promise.all([...allowed, ...denied].map((actorId) => insertJobsOutboxEvent({ resourceType, resourceId, actorId })));
    await runJobsScheduledTick();
    expect(await Promise.all(events.map(outcomeOf))).toEqual([...allowed.map(() => "dispatched"), ...denied.map(() => "skipped_unauthorized")]);
  });

  it("skips the view of a person who was suspended", async () => {
    const eventId = await insertJobsOutboxEvent({ resourceType: "saved_view", resourceId: "view", actorId: "staffA" });
    await run("UPDATE member SET status = 'suspended' WHERE user_id = 'staffA'");
    await runJobsScheduledTick();
    expect(await outcomeOf(eventId)).toBe("skipped_unauthorized");
  });

  const leavesTeam = "DELETE FROM team_membership WHERE user_id = ?";
  const demoted = "UPDATE member SET role = 'staff' WHERE user_id = ?";
  const lost: [string, string, () => Promise<GuardedMutationResult>, string][] = [
    ["a document of a project they left", "staffA", () => update("staffA", "document", "projectA_draft", harmless("document", "staffA")), leavesTeam],
    ["a run of a project they left", "staffA", () => update("staffA", "workflow_run", "projectA", harmless("workflow_run", "staffA")), leavesTeam],
    ["the draft of a published document of the organization", "directorA", () => update("directorA", "document", "organization_published", { title: "Draft", title_normalized: "draft" }), demoted],
    ["a template", "directorA", () => update("directorA", "workflow", "teamA_published", harmless("workflow", "directorA")), demoted],
    [
      "a proposed scope change",
      "directorA",
      () =>
        create("directorA", "scope_change", newRow("scope_change", "projectA", { intake_item_id: "triage" }), {
          companion: stepOf("intake_item", "triage", { status: "out_of_scope" }),
        }),
      demoted,
    ],
  ];
  it.each(lost)("skips %s after the actor lost the right", async (_title, actorId, write, revoke) => {
    const kept = await write();
    if (!kept.ok) throw new Error(JSON.stringify(kept));
    const { mutationId, resourceType } = kept.result;
    const eventId = await env.DB.prepare("SELECT id FROM outbox_event WHERE mutation_id = ? AND resource_type = ?")
      .bind(mutationId, resourceType).first<string>("id");
    await run(revoke, actorId);
    const before = await effectCounts();
    await runJobsScheduledTick();
    expect(await outcomeOf(eventId ?? "")).toBe("skipped_unauthorized");
    expect(await effectCounts()).toEqual(before);
  });
});
