import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { GUARDED_RESOURCE_TABLES } from "../../src/db/guarded-columns";
import {
  buildGuardedMutationBatch,
  executeGuardedMutationBatch,
  purgeExpiredMutationReceipts,
} from "../../src/db/guarded-mutation-batch";
import {
  prepareGuardedMutation,
  runGuardedMutation,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import { sha256PayloadDigest } from "../../src/lib/payload-digest";
import {
  backdateMutationReceipts,
  readGuardedMutationTables,
  seedActor,
  seedTeam,
  seedUser,
  setActorMemberStatus,
} from "../helpers/db-mutation-fixture";
import { resetDomainTables } from "../helpers/db-domain-reset";

const ACTOR = "actor-alpha";
const TEAM = "team-1";
const OPERATION = "team.rename";
const WINNER_MUTATION_ID = "00000000-0000-4000-8000-00000000000a";
const LOSER_MUTATION_ID = "00000000-0000-4000-8000-00000000000b";

function nameCommand(
  overrides: Partial<GuardedMutationCommand<"team">> = {},
): GuardedMutationCommand<"team"> {
  return {
    actorId: ACTOR,
    transport: "web",
    idempotencyKey: "key-1",
    operation: OPERATION,
    resourceTable: "team",
    resourceId: TEAM,
    expectedVersion: 1,
    changes: { name: "Renamed" },
    ...overrides,
  };
}

function expectReady(prepared: PreparedGuardedMutation) {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready mutation, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

function expectSuccess(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result;
}

const UNCHANGED_EMPTY = {
  team: { name: "Original", version: 1, lastMutationId: null },
  mutationReceipts: 0,
  auditEvents: 0,
  outboxEvents: 0,
};

beforeEach(async () => {
  await resetDomainTables();
  await seedActor(ACTOR);
  await seedTeam(TEAM, "Original");
});

describe("guarded mutation allowlist (TASK-033, TASK-057, TASK-078, TASK-097, TASK-123, TASK-136)", () => {
  it("allows only the Batch 01–06 update columns", () => {
    expect(
      Object.fromEntries(
        Object.entries(GUARDED_RESOURCE_TABLES).map(([table, spec]) => [table, spec.updateColumns]),
      ),
    ).toEqual({
      team: ["name", "name_normalized"],
      project: [
        "owner_user_id",
        "needs_owner",
        "lifecycle",
        "update_cadence_days",
        "on_hold_review_date",
        "publication_cadence_days",
        "archived_at",
        "archived_by_user_id",
        "client_id",
      ],
      member: ["role", "status"],
      task: [
        "title",
        "title_normalized",
        "description",
        "status",
        "priority",
        "assignee_user_id",
        "reviewer_user_id",
        "start_date",
        "due_date",
        "status_changed_at",
      ],
      task_checklist_item: ["label", "required", "position", "completed_at", "completed_by_user_id"],
      task_evidence: ["withdrawn_at", "withdrawn_by_user_id"],
      blocker: [
        "owner_user_id",
        "impact",
        "next_action",
        "follow_up_date",
        "required",
        "critical",
        "status",
        "resolution_reason",
        "resolved_by_user_id",
        "resolved_at",
      ],
      comment: [],
      project_update: [
        "status",
        "period_start",
        "period_end",
        "summary",
        "summary_normalized",
        "active_work",
        "next_steps",
        "posted_at",
        "amended_at",
      ],
      daily_checkin: ["note"],
      milestone: [
        "name",
        "name_normalized",
        "criteria",
        "weight",
        "start_date",
        "target_date",
        "status",
        "verified_at",
        "verified_by_user_id",
      ],
      project_period_kpi: [
        "name",
        "period_start",
        "period_end",
        "target_value",
        "actual_value",
        "unit",
        "measurement_source",
      ],
      handover: [
        "title",
        "title_normalized",
        "deliverables",
        "acceptance_criteria",
        "pending_items",
        "status",
        "custody_team_id",
        "offered_at",
        "acknowledged_at",
      ],
      comment_assignment: [
        "status",
        "acknowledged_at",
        "resolved_at",
        "resolved_by_user_id",
        "reopen_reason",
      ],
      client_journey: ["draft_json", "current_publication_id", "last_published_at"],
      share_link: [
        "status",
        "revoked_at",
        "revoked_by_user_id",
        "revoke_reason",
        "expires_at",
        "final_handover",
        "pinned_publication_id",
      ],
      personal_access_token: ["status", "revoked_at", "revoked_by_user_id", "revoke_reason"],
      github_repo_mapping: ["status", "revoked_at", "revoked_by_user_id", "revoke_reason"],
      conversation: ["name", "name_normalized", "archived_at", "archived_by_user_id"],
      message: [],
      workspace_module: ["enabled"],
      document: [
        "parent_document_id",
        "title",
        "title_normalized",
        "owner_user_id",
        "review_due_on",
        "current_revision",
        "published_version",
        "published_revision",
        "archived_at",
        "archived_by_user_id",
      ],
      workflow: [
        "name",
        "name_normalized",
        "description",
        "draft_steps_json",
        "draft_revision",
        "published_draft_revision",
        "latest_version",
        "archived_at",
        "archived_by_user_id",
      ],
      workflow_run: [
        "state_version",
        "pinned_version",
        "name",
        "name_normalized",
        "owner_user_id",
        "status",
        "paused_at",
        "finished_at",
      ],
      workflow_run_step: [
        "state_version",
        "position",
        "status",
        "attempt",
        "assignee_user_id",
        "activated_at",
        "due_on",
        "submitted_at",
        "submitted_by_user_id",
        "finished_at",
        "finished_by_user_id",
        "approved_by_user_id",
        "skip_reason",
      ],
      workflow_step_evidence: ["status", "withdrawn_at", "withdrawn_by_user_id"],
      client: [
        "name",
        "name_normalized",
        "status",
        "contract_reference",
        "contract_start_on",
        "contract_end_on",
        "service_package",
        "scope_summary",
        "notes",
      ],
      client_contact: ["name", "role_title", "email", "phone", "status"],
      intake_item: [
        "state_version",
        "kind",
        "title",
        "title_normalized",
        "description",
        "source_ref",
        "project_id",
        "client_id",
        "status",
        "task_id",
        "decision_reason",
        "decided_at",
        "decided_by_user_id",
      ],
      scope_change: ["status", "decided_at", "decided_by_user_id", "decided_reason", "approved_baseline_version"],
      saved_view: ["name", "name_normalized", "filters_json", "status"],
    });
  });

  it("updates a project and a member row through the same guard", async () => {
    await env.DB.prepare(
      "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("project-1", "Synthetic Project", "synthetic project", ACTOR, ACTOR)
      .run();
    await seedActor("actor-staff");

    const projectResult = expectSuccess(
      await runGuardedMutation(env.DB, {
        actorId: ACTOR,
        transport: "web",
        idempotencyKey: "key-project",
        operation: "project.flag_needs_owner",
        resourceTable: "project",
        resourceId: "project-1",
        expectedVersion: 1,
        changes: { needs_owner: 1, lifecycle: "on_hold" },
      }),
    );
    const memberResult = expectSuccess(
      await runGuardedMutation(env.DB, {
        actorId: ACTOR,
        transport: "web",
        idempotencyKey: "key-member",
        operation: "member.suspend",
        resourceTable: "member",
        resourceId: "member-actor-staff",
        expectedVersion: 1,
        changes: { status: "suspended" },
      }),
    );

    expect(projectResult.result).toMatchObject({ resourceType: "project", version: 2 });
    expect(memberResult.result).toMatchObject({ resourceType: "member", version: 2 });
    const [projectRows, memberRows] = await env.DB.batch([
      env.DB.prepare(
        "SELECT needs_owner, lifecycle, version, last_mutation_id FROM project WHERE id = ?",
      ).bind("project-1"),
      env.DB.prepare("SELECT status, version, last_mutation_id FROM member WHERE id = ?").bind(
        "member-actor-staff",
      ),
    ]);
    expect(projectRows?.results).toEqual([
      {
        needs_owner: 1,
        lifecycle: "on_hold",
        version: 2,
        last_mutation_id: projectResult.result.mutationId,
      },
    ]);
    expect(memberRows?.results).toEqual([
      { status: "suspended", version: 2, last_mutation_id: memberResult.result.mutationId },
    ]);
  });
});

describe("guarded mutation success", () => {
  it("bumps the version and writes exactly one audit, receipt and outbox row in one batch", async () => {
    const result = expectSuccess(await runGuardedMutation(env.DB, nameCommand()));

    expect(result.replayed).toBe(false);
    expect(result.result).toEqual({
      mutationId: expect.any(String),
      resourceType: "team",
      resourceId: TEAM,
      version: 2,
    });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: result.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });

    const mutationId = result.result.mutationId;
    const audit = await env.DB.prepare(
      "SELECT actor_id, transport, action, resource_type, resource_id, resource_version, payload_json FROM audit_event WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first();
    expect(audit).toEqual({
      actor_id: ACTOR,
      transport: "web",
      action: OPERATION,
      resource_type: "team",
      resource_id: TEAM,
      resource_version: 2,
      payload_json: '{"changes":{"name":"Renamed"},"expectedVersion":1}',
    });

    const receipt = await env.DB.prepare(
      "SELECT actor_id, idempotency_key, operation, payload_digest, resource_version, result_json FROM mutation_receipt WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first<{ result_json: string } & Record<string, unknown>>();
    expect(receipt).toMatchObject({
      actor_id: ACTOR,
      idempotency_key: "key-1",
      operation: OPERATION,
      resource_version: 2,
      payload_digest: await sha256PayloadDigest({
        operation: OPERATION,
        resourceType: "team",
        resourceId: TEAM,
        expectedVersion: 1,
        changes: { name: "Renamed" },
      }),
    });
    expect(JSON.parse(receipt?.result_json ?? "null")).toEqual(result.result);

    const outbox = await env.DB.prepare(
      "SELECT event_type, resource_version, status, attempt_count, payload_json FROM outbox_event WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first();
    expect(outbox).toEqual({
      event_type: OPERATION,
      resource_version: 2,
      status: "pending",
      attempt_count: 0,
      payload_json: '{"changes":{"name":"Renamed"}}',
    });
  });
});

describe("guarded mutation conflicts write nothing", () => {
  it("rejects a stale expectedVersion with VERSION_CONFLICT and the current version", async () => {
    await resetDomainTables();
    await seedActor(ACTOR);
    await seedTeam(TEAM, "Original", 3);

    const result = await runGuardedMutation(env.DB, nameCommand({ expectedVersion: 2 }));

    expect(result).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 3 });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      ...UNCHANGED_EMPTY,
      team: { name: "Original", version: 3, lastMutationId: null },
    });
  });

  it("lets exactly one of two concurrent writers on the same version win", async () => {
    const first = expectReady(
      await prepareGuardedMutation(env.DB, nameCommand({ idempotencyKey: "key-a", changes: { name: "A" } })),
    );
    const second = expectReady(
      await prepareGuardedMutation(env.DB, nameCommand({ idempotencyKey: "key-b", changes: { name: "B" } })),
    );

    const results = await Promise.all([first(), second()]);

    const winners = results.filter((result) => result.ok);
    const losers = results.filter((result) => !result.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ ok: false, code: "VERSION_CONFLICT", currentVersion: 2 }]);
    const winner = expectSuccess(winners[0] as GuardedMutationResult);
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: {
        name: expect.stringMatching(/^[AB]$/),
        version: 2,
        lastMutationId: winner.result.mutationId,
      },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
    const auditMutationIds = await env.DB.prepare("SELECT mutation_id FROM audit_event").all<{
      mutation_id: string;
    }>();
    expect(auditMutationIds.results).toEqual([{ mutation_id: winner.result.mutationId }]);
  });

  it("gives a losing batch no rows even though the winner already reached expected + 1", async () => {
    const base = {
      actorId: ACTOR,
      transport: "cli",
      operation: OPERATION,
      payloadDigest: "digest",
      resourceTable: "team",
      resourceId: TEAM,
      expectedVersion: 1,
      auditPayloadJson: "{}",
      outboxPayloadJson: "{}",
    } as const;
    const winner = buildGuardedMutationBatch(env.DB, {
      ...base,
      mutationId: WINNER_MUTATION_ID,
      idempotencyKey: "key-winner",
      changes: { name: "Winner" },
    });
    const loser = buildGuardedMutationBatch(env.DB, {
      ...base,
      mutationId: LOSER_MUTATION_ID,
      idempotencyKey: "key-loser",
      changes: { name: "Loser" },
    });

    expect(await executeGuardedMutationBatch(env.DB, winner)).toMatchObject({ applied: true });
    expect(await executeGuardedMutationBatch(env.DB, loser)).toEqual({
      applied: false,
      reason: "guard_rejected",
    });

    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Winner", version: 2, lastMutationId: WINNER_MUTATION_ID },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
    const loserRows = await env.DB.batch(
      ["audit_event", "mutation_receipt", "outbox_event"].map((table) =>
        env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE mutation_id = ?`).bind(LOSER_MUTATION_ID),
      ),
    );
    expect(loserRows.map((rows) => rows.results[0])).toEqual([{ total: 0 }, { total: 0 }, { total: 0 }]);
  });

  it("returns NOT_FOUND for a missing resource and writes nothing", async () => {
    const result = await runGuardedMutation(env.DB, nameCommand({ resourceId: "team-missing" }));

    expect(result).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
  });
});

describe("guarded mutation revoked actor", () => {
  it.each(["suspended", "removed"] as const)(
    "returns FORBIDDEN for a %s actor and writes nothing",
    async (status) => {
      await setActorMemberStatus(ACTOR, status);

      const result = await runGuardedMutation(env.DB, nameCommand());

      expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
    },
  );

  it("returns FORBIDDEN for a user without a membership row and writes nothing", async () => {
    await seedUser("user-without-member");

    const result = await runGuardedMutation(env.DB, nameCommand({ actorId: "user-without-member" }));

    expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
  });

  it("returns FORBIDDEN for an unknown actor and writes nothing", async () => {
    const result = await runGuardedMutation(env.DB, nameCommand({ actorId: "actor-unknown" }));

    expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
  });

  it("rejects in SQL when the actor is revoked after the pre-check", async () => {
    const commit = expectReady(await prepareGuardedMutation(env.DB, nameCommand()));
    await setActorMemberStatus(ACTOR, "suspended");

    const result = await commit();

    expect(result).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
  });
});

describe("guarded mutation idempotency", () => {
  it("replays the stored receipt for a duplicate key and payload without a second write", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, nameCommand()));

    const replay = await runGuardedMutation(env.DB, nameCommand());

    expect(replay).toEqual({ ok: true, replayed: true, result: first.result });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("rechecks access before replaying: a revoked actor gets FORBIDDEN, not the receipt", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, nameCommand()));
    await setActorMemberStatus(ACTOR, "removed");

    const replay = await runGuardedMutation(env.DB, nameCommand());

    expect(replay).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it.each([
    ["a different name", { changes: { name: "Something else" } }],
    ["a different expectedVersion", { expectedVersion: 2 }],
    ["a different operation", { operation: "team.rename_again" }],
  ])("returns IDEMPOTENCY_CONFLICT for the same key with %s", async (_label, overrides) => {
    const first = expectSuccess(await runGuardedMutation(env.DB, nameCommand()));

    const conflict = await runGuardedMutation(env.DB, nameCommand(overrides));

    expect(conflict).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("treats the same key from a different actor as a separate operation", async () => {
    await seedActor("actor-beta");
    const first = expectSuccess(await runGuardedMutation(env.DB, nameCommand()));

    const other = expectSuccess(
      await runGuardedMutation(
        env.DB,
        nameCommand({ actorId: "actor-beta", expectedVersion: 2, changes: { name: "Beta" } }),
      ),
    );

    expect(other.replayed).toBe(false);
    expect(other.result.mutationId).not.toBe(first.result.mutationId);
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Beta", version: 3, lastMutationId: other.result.mutationId },
      mutationReceipts: 2,
      auditEvents: 2,
      outboxEvents: 2,
    });
  });

  it("refuses to replay or reuse a key older than the 24-hour window", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, nameCommand()));
    await backdateMutationReceipts("-25 hours");

    const sameAfterWindow = await runGuardedMutation(env.DB, nameCommand());
    const changedAfterWindow = await runGuardedMutation(
      env.DB,
      nameCommand({ expectedVersion: 2, changes: { name: "Late" } }),
    );

    for (const result of [sameAfterWindow, changedAfterWindow]) {
      expect(result).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "replay_window_expired" });
    }
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("still replays a receipt just inside the 24-hour window", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, nameCommand()));
    await backdateMutationReceipts("-23 hours");

    expect(await runGuardedMutation(env.DB, nameCommand())).toEqual({
      ok: true,
      replayed: true,
      result: first.result,
    });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: first.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("writes once for two simultaneous identical requests; the other replays the receipt", async () => {
    const results = await Promise.all([
      runGuardedMutation(env.DB, nameCommand()),
      runGuardedMutation(env.DB, nameCommand()),
    ]);

    const [written, replayed] = [...results]
      .map(expectSuccess)
      .sort((left, right) => Number(left.replayed) - Number(right.replayed));
    expect(written?.replayed).toBe(false);
    expect(replayed).toEqual({ ok: true, replayed: true, result: written?.result });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: written?.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("replays the receipt when an identical request loses the batch race after both pre-checks", async () => {
    const first = expectReady(await prepareGuardedMutation(env.DB, nameCommand()));
    const second = expectReady(await prepareGuardedMutation(env.DB, nameCommand()));

    const written = expectSuccess(await first());
    const replayed = await second();

    expect(replayed).toEqual({ ok: true, replayed: true, result: written.result });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: written.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("rolls the whole batch back when the same key with another payload would pass the version guard", async () => {
    const first = expectReady(await prepareGuardedMutation(env.DB, nameCommand()));
    const second = expectReady(
      await prepareGuardedMutation(env.DB, nameCommand({ expectedVersion: 2, changes: { name: "Racer" } })),
    );

    const written = expectSuccess(await first());
    // The second UPDATE matches version 2, but the (actor, key) unique index
    // rejects its receipt, so D1 rolls back its UPDATE, audit and outbox too.
    const conflict = await second();

    expect(conflict).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: written.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });
});

describe("guarded mutation validation", () => {
  it.each([
    ["an empty idempotency key", { idempotencyKey: "" }, "idempotencyKey"],
    ["an idempotency key with spaces", { idempotencyKey: "key with space" }, "idempotencyKey"],
    ["an over-long idempotency key", { idempotencyKey: "k".repeat(129) }, "idempotencyKey"],
    ["expectedVersion 0", { expectedVersion: 0 }, "expectedVersion"],
    ["a fractional expectedVersion", { expectedVersion: 1.5 }, "expectedVersion"],
    ["an unknown transport", { transport: "email" as never }, "transport"],
    ["an unknown table", { resourceTable: "file_object" as never }, "resourceTable"],
    ["no changes", { changes: {} }, "changes"],
    ["a non-mutable column", { changes: { version: 9 } as never }, "changes.version"],
    ["a non-finite value", { changes: { name: Number.NaN } }, "changes.name"],
  ])("rejects %s with VALIDATION_FAILED before touching D1", async (_label, overrides, field) => {
    const result = await runGuardedMutation(env.DB, nameCommand(overrides));

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field, message: expect.any(String) }],
    });
    expect(await readGuardedMutationTables(TEAM)).toEqual(UNCHANGED_EMPTY);
  });
});

describe("mutation receipt purge (DEC-027)", () => {
  it("deletes receipts older than 30 days and keeps audit, outbox and domain rows", async () => {
    const old = expectSuccess(await runGuardedMutation(env.DB, nameCommand({ idempotencyKey: "key-old" })));
    await backdateMutationReceipts("-31 days");
    const recent = expectSuccess(
      await runGuardedMutation(
        env.DB,
        nameCommand({ idempotencyKey: "key-recent", expectedVersion: 2, changes: { name: "Recent" } }),
      ),
    );
    await env.DB.prepare(
      "UPDATE mutation_receipt SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-29 days') WHERE idempotency_key = ?",
    )
      .bind("key-recent")
      .run();

    expect(await purgeExpiredMutationReceipts(env.DB)).toBe(1);

    const remaining = await env.DB.prepare("SELECT mutation_id FROM mutation_receipt").all<{
      mutation_id: string;
    }>();
    expect(remaining.results).toEqual([{ mutation_id: recent.result.mutationId }]);
    expect(old.result.mutationId).not.toBe(recent.result.mutationId);
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Recent", version: 3, lastMutationId: recent.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 2,
      outboxEvents: 2,
    });
    expect(await purgeExpiredMutationReceipts(env.DB)).toBe(0);
  });
});
