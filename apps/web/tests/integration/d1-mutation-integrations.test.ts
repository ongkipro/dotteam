import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MEMBER_ACCESS_ENDED_REVOKE_REASON } from "../../src/db/guarded-columns";
import { renderGuardedRootCondition } from "../../src/db/guarded-root-conditions";
import {
  prepareGuardedComposite,
  prepareGuardedCreate,
  prepareGuardedMutation,
  runGuardedComposite,
  runGuardedCreate,
  runGuardedMutation,
  type AnyGuardedUpdateCommandStep,
  type GuardedCompositeCommand,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { countRows } from "../helpers/db-mutation-coordination-fixture";
import {
  EXEC_NOW,
  EXEC_PROJECTS,
  EXEC_TASKS,
  EXEC_TEAMS,
  EXEC_USERS,
  insertFileEvidence,
  insertUrlEvidence,
  readTaskRow,
  removeTeamMember,
  seedExecutionFixture,
  setRowColumn,
} from "../helpers/db-mutation-execution-fixture";
import { insertPat, patInsert, readPat } from "../helpers/pat-fixture";

// TASK-123 guard v5 (`data.mutation-guard-v5`): `personal_access_token` and
// `github_repo_mapping` roots whose one update is a revocation, authority and
// target checked in the writing batch, the set-based revocation of a member's
// tokens, and the evidence gate that ignores unaccepted GitHub evidence.

const { owner, director, staff, teammate, cto } = EXEC_USERS;
const HASH = "c4".repeat(32);

beforeEach(async () => {
  await resetIntegrationTables();
  await seedExecutionFixture();
});

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");

function tokenCreate(changes: Partial<GuardedCreateCommand<"personal_access_token">> = {}): GuardedCreateCommand<"personal_access_token"> {
  return {
    actorId: owner,
    transport: "web",
    idempotencyKey: "token-1",
    operation: "personal_access_token.created",
    resourceTable: "personal_access_token",
    values: {
      token_hash: HASH,
      token_prefix: "dtp_Abcd1234",
      label: "Synthetic",
      user_id: staff,
      transport_scope: "cli",
      scopes_json: '["tasks:read"]',
      expires_at: inDays(30),
    },
    rootConditions: [{ kind: "actor_is_owner" }, { kind: "active_member", userId: staff }],
    ...changes,
  };
}

function mappingCreate(actorId: string, projectId: string = EXEC_PROJECTS.p): GuardedCreateCommand<"github_repo_mapping"> {
  return {
    actorId,
    transport: "web",
    idempotencyKey: `mapping-${actorId}`,
    operation: "github_repo_mapping.created",
    resourceTable: "github_repo_mapping",
    values: { project_id: projectId, repo_full_name: "org/repo", allowed_events_json: '["pull_request"]' },
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }],
  };
}

function ready(prepared: PreparedGuardedMutation): () => Promise<GuardedMutationResult> {
  if (prepared.status !== "ready") throw new Error(`expected ready, got ${JSON.stringify(prepared.result)}`);
  return prepared.commit;
}

const failed = (condition: string) => ({ ok: false, code: "PRECONDITION_FAILED", condition });

async function createdId(result: GuardedMutationResult): Promise<string> {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.result.resourceId;
}

const revocation = { status: "revoked", revoked_at: EXEC_NOW, revoked_by_user_id: owner } as const;

function revokeToken(resourceId: string, changes: Record<string, unknown>): GuardedMutationCommand<"personal_access_token"> {
  return {
    actorId: owner,
    transport: "web",
    idempotencyKey: `revoke-${crypto.randomUUID()}`,
    operation: "personal_access_token.revoked",
    resourceTable: "personal_access_token",
    resourceId,
    expectedVersion: 1,
    changes: changes as GuardedMutationCommand<"personal_access_token">["changes"],
    rootConditions: [{ kind: "actor_is_owner" }],
  };
}

describe("personal_access_token root", () => {
  it("checks the owner and the target member again inside the writing batch", async () => {
    const demoted = ready(await prepareGuardedCreate(env.DB, tokenCreate()));
    await env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(owner).run();
    expect(await demoted()).toEqual(failed("actor_is_owner"));
    await env.DB.prepare("UPDATE member SET role = 'owner' WHERE user_id = ?").bind(owner).run();

    const suspendedOwner = ready(await prepareGuardedCreate(env.DB, tokenCreate()));
    await setRowColumn("member", owner, "status", "suspended");
    // The guard's own active-actor check answers before any root condition.
    expect(await suspendedOwner()).toEqual({ ok: false, code: "FORBIDDEN" });
    await setRowColumn("member", owner, "status", "active");

    const suspendedTarget = ready(await prepareGuardedCreate(env.DB, tokenCreate()));
    await setRowColumn("member", staff, "status", "suspended");
    expect(await suspendedTarget()).toEqual(failed("active_member"));

    await setRowColumn("member", staff, "status", "active");
    const removedTarget = ready(await prepareGuardedCreate(env.DB, tokenCreate()));
    await setRowColumn("member", staff, "status", "removed");
    expect(await removedTarget()).toEqual(failed("active_member"));
    for (const table of ["personal_access_token", "audit_event", "mutation_receipt", "outbox_event"]) {
      expect(await countRows(table), table).toBe(0);
    }
  });

  it("has an owner condition that by itself needs role owner and status active", async () => {
    const holds = async () => {
      const { sql, params } = renderGuardedRootCondition({ kind: "actor_is_owner" }, owner);
      return (await env.DB.prepare(`SELECT ${sql} AS ok`).bind(...params).first<{ ok: number }>())?.ok;
    };
    expect(await holds()).toBe(1);
    await setRowColumn("member", owner, "status", "suspended");
    expect(await holds()).toBe(0);
  });

  it("reports the actor's missing authority before the target's state", async () => {
    await setRowColumn("member", staff, "status", "suspended");
    expect(await runGuardedCreate(env.DB, tokenCreate({ actorId: director }))).toEqual(failed("actor_is_owner"));
  });

  it("keeps the hash out of every audit, outbox and receipt column, on create and revoke", async () => {
    const id = await createdId(await runGuardedCreate(env.DB, tokenCreate()));
    expect((await runGuardedMutation(env.DB, revokeToken(id, revocation))).ok).toBe(true);
    for (const table of ["audit_event", "outbox_event", "mutation_receipt"]) {
      const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all();
      expect(results, table).toHaveLength(2);
      expect(JSON.stringify(results), table).not.toMatch(/token_hash|(?:c4){8}/);
    }
    const { results } = await env.DB.prepare("SELECT payload_json FROM audit_event").all();
    expect(JSON.stringify(results)).toContain("Synthetic");
  });

  it.each([
    ["re-activation", { status: "active", revoked_at: null, revoked_by_user_id: null }, "changes.status"],
    ["another hash", { ...revocation, token_hash: HASH }, "changes.token_hash"],
    ["another member", { ...revocation, user_id: director }, "changes.user_id"],
    ["wider scopes", { ...revocation, scopes_json: '["tasks:write"]' }, "changes.scopes_json"],
    ["another transport", { ...revocation, transport_scope: "both" }, "changes.transport_scope"],
    ["a later expiry", { ...revocation, expires_at: inDays(60) }, "changes.expires_at"],
    ["another label", { ...revocation, label: "Renamed" }, "changes.label"],
    ["a use stamp", { ...revocation, last_used_at: EXEC_NOW }, "changes.last_used_at"],
    ["another revoker", { ...revocation, revoked_by_user_id: director }, "changes.revoked_by_user_id"],
    ["a reason alone", { revoke_reason: "Only text" }, "changes.status"],
  ])("refuses %s", async (_label, changes, field) => {
    const id = await createdId(await runGuardedCreate(env.DB, tokenCreate()));
    const before = await readPat(id);
    const result = await runGuardedMutation(env.DB, revokeToken(id, changes));
    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(!result.ok && result.code === "VALIDATION_FAILED" ? result.fieldErrors.map((error) => error.field) : []).toContain(field);
    expect(await readPat(id)).toEqual(before);
  });

  it("revokes with a complete stamp, and refuses an owner demoted before the write", async () => {
    const id = await createdId(await runGuardedCreate(env.DB, tokenCreate()));
    const commit = ready(await prepareGuardedMutation(env.DB, revokeToken(id, revocation)));
    await env.DB.prepare("UPDATE member SET role = 'cto' WHERE user_id = ?").bind(owner).run();
    expect(await commit()).toEqual(failed("actor_is_owner"));
    expect((await readPat(id)).status).toBe("active");
    await env.DB.prepare("UPDATE member SET role = 'owner' WHERE user_id = ?").bind(owner).run();
    expect((await runGuardedMutation(env.DB, revokeToken(id, revocation))).ok).toBe(true);
    expect(await readPat(id)).toMatchObject({ status: "revoked", revoked_at: EXEC_NOW, revoked_by_user_id: owner, version: 2 });
  });
});

describe("github_repo_mapping root", () => {
  it("needs a leader who sees the project at write time", async () => {
    expect(await runGuardedCreate(env.DB, mappingCreate(cto))).toEqual(failed("actor_sees_project"));
    expect(await runGuardedCreate(env.DB, mappingCreate(staff))).toEqual(failed("client_journey_leader"));
    const left = ready(await prepareGuardedCreate(env.DB, mappingCreate(director)));
    await removeTeamMember(EXEC_TEAMS.x, director);
    expect(await left()).toEqual(failed("actor_sees_project"));
    expect(await countRows("github_repo_mapping")).toBe(0);
    expect((await runGuardedCreate(env.DB, mappingCreate(owner))).ok).toBe(true);
  });

  it.each([
    ["re-activation", { status: "active" }, "changes.status"],
    ["another repository", { ...revocation, repo_full_name: "org/other" }, "changes.repo_full_name"],
    ["another project", { ...revocation, project_id: EXEC_PROJECTS.q }, "changes.project_id"],
    ["other events", { ...revocation, allowed_events_json: '["check_run"]' }, "changes.allowed_events_json"],
  ])("refuses %s in an update", async (_label, changes, field) => {
    const id = await createdId(await runGuardedCreate(env.DB, mappingCreate(owner)));
    const result = await runGuardedMutation(env.DB, {
      actorId: owner,
      transport: "web",
      idempotencyKey: "mapping-update",
      operation: "github_repo_mapping.revoked",
      resourceTable: "github_repo_mapping",
      resourceId: id,
      expectedVersion: 1,
      changes: changes as GuardedMutationCommand<"github_repo_mapping">["changes"],
      rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }],
    });
    expect(!result.ok && result.code === "VALIDATION_FAILED" ? result.fieldErrors.map((error) => error.field) : []).toContain(field);
    expect(await env.DB.prepare("SELECT status, version, repo_full_name FROM github_repo_mapping").first()).toEqual({
      status: "active",
      version: 1,
      repo_full_name: "org/repo",
    });
  });
});

/** Both revocable roots with one active row, so each shape rule is proven on each. */
const REVOCABLE = {
  personal_access_token: { create: () => runGuardedCreate(env.DB, tokenCreate()), authority: [{ kind: "actor_is_owner" }] },
  github_repo_mapping: {
    create: () => runGuardedCreate(env.DB, mappingCreate(owner)),
    authority: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }],
  },
} as const;

describe.each(["personal_access_token", "github_repo_mapping"] as const)("the revocation of a %s", (table) => {
  const revoke = (resourceId: string, changes: Record<string, unknown>, expectedVersion = 1) =>
    ({
      actorId: owner,
      transport: "web",
      idempotencyKey: `revoke-${crypto.randomUUID()}`,
      operation: `${table}.revoked`,
      resourceTable: table,
      resourceId,
      expectedVersion,
      changes,
      rootConditions: [...REVOCABLE[table].authority, { kind: "integration_active" }],
    }) as GuardedMutationCommand<typeof table>;
  const row = (id: string) => env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();

  it.each([
    ["no revoked_at", { status: "revoked", revoked_by_user_id: owner }, ["changes.revoked_at"]],
    ["no revoker", { status: "revoked", revoked_at: EXEC_NOW }, ["changes.revoked_by_user_id"]],
    ["no status", { revoked_at: EXEC_NOW, revoked_by_user_id: owner }, ["changes.status"]],
    ["another revoker", { ...revocation, revoked_by_user_id: director }, ["changes.revoked_by_user_id"]],
    ["a reason alone", { revoke_reason: "Only text" }, ["changes.revoked_at", "changes.revoked_by_user_id", "changes.status"]],
  ])("is refused with %s", async (_label, changes, fields) => {
    const id = await createdId(await REVOCABLE[table].create());
    const before = await row(id);
    const result = await runGuardedMutation(env.DB, revoke(id, changes));
    expect(!result.ok && result.code === "VALIDATION_FAILED" ? result.fieldErrors.map((error) => error.field).sort() : result).toEqual(fields);
    expect(await row(id)).toEqual(before);
    expect(await countRows("audit_event")).toBe(1);
  });

  it("never writes over a revocation, before the check or between check and write", async () => {
    const id = await createdId(await REVOCABLE[table].create());
    const late = ready(await prepareGuardedMutation(env.DB, revoke(id, { ...revocation, revoke_reason: "Late" }, 2)));
    expect((await runGuardedMutation(env.DB, revoke(id, { ...revocation, revoke_reason: "First" }))).ok).toBe(true);
    const first = await row(id);
    expect(await late()).toEqual(failed("integration_active"));
    expect(await runGuardedMutation(env.DB, revoke(id, { ...revocation, revoke_reason: "Later" }, 2))).toEqual(failed("integration_active"));
    expect(await row(id)).toEqual(first);
    expect(await countRows("audit_event")).toBe(2);
  });

  it("replays a retry of the same request that commits after the first", async () => {
    const id = await createdId(await REVOCABLE[table].create());
    const command = revoke(id, { ...revocation, revoke_reason: "First" });
    const retry = ready(await prepareGuardedMutation(env.DB, command));
    const first = await runGuardedMutation(env.DB, command);
    expect(first).toMatchObject({ ok: true, replayed: false });
    expect(await retry()).toEqual({ ...first, replayed: true });
    expect(await countRows("audit_event")).toBe(2);
  });
});

describe("a member's tokens in one statement", () => {
  const suspension = (children: unknown, expectedVersion = 1): GuardedCompositeCommand => ({
    actorId: owner,
    transport: "web",
    idempotencyKey: "suspend-tokens",
    operation: "member.suspended",
    steps: [
      {
        resourceTable: "member",
        resourceId: `member-${staff}`,
        expectedVersion,
        changes: { status: "suspended" },
        children,
      } as AnyGuardedUpdateCommandStep,
    ],
  });
  const suspend = (children: unknown, expectedVersion = 1) =>
    runGuardedComposite(env.DB, suspension(children, expectedVersion));

  it("revokes every active token of that member with this mutation's stamp, and no other row", async () => {
    const active = [await insertPat({ userId: staff }), await insertPat({ userId: staff })];
    const alreadyRevoked = await insertPat({ userId: staff, state: "revoked" });
    const other = await insertPat({ userId: teammate });
    const untouched = [await readPat(alreadyRevoked.id), await readPat(other.id)];
    const result = await suspend([{ kind: "update", table: "personal_access_token" }]);
    if (!result.ok) throw new Error(JSON.stringify(result));
    for (const { id } of active) {
      const row = await readPat(id);
      expect(row).toMatchObject({
        status: "revoked",
        revoked_by_user_id: owner,
        revoke_reason: MEMBER_ACCESS_ENDED_REVOKE_REASON,
        version: 2,
        last_mutation_id: result.result.mutationId,
      });
      expect(row.revoked_at).toBe(row.updated_at);
    }
    expect([await readPat(alreadyRevoked.id), await readPat(other.id)]).toEqual(untouched);
  });

  it("changes no token when the member write is refused", async () => {
    const pat = await insertPat({ userId: staff });
    const before = await readPat(pat.id);
    expect(await suspend([{ kind: "update", table: "personal_access_token" }], 9)).toMatchObject({ code: "VERSION_CONFLICT" });
    expect(await readPat(pat.id)).toEqual(before);
  });

  it("changes no token when the member changed between the check and the write", async () => {
    const pat = await insertPat({ userId: staff });
    const before = await readPat(pat.id);
    const commit = ready(
      await prepareGuardedComposite(env.DB, suspension([{ kind: "update", table: "personal_access_token" }])),
    );
    await env.DB.prepare("UPDATE member SET version = 2 WHERE user_id = ?").bind(staff).run();
    expect(await commit()).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readPat(pat.id)).toEqual(before);
  });

  it("is gated on the member's stamp itself, also where no composite rolls the batch back", async () => {
    const pat = await insertPat({ userId: staff });
    const before = await readPat(pat.id);
    const commit = ready(
      await prepareGuardedMutation(env.DB, {
        actorId: owner,
        transport: "web",
        idempotencyKey: "suspend-single",
        operation: "member.suspended",
        resourceTable: "member",
        resourceId: `member-${staff}`,
        expectedVersion: 1,
        changes: { status: "suspended" },
        children: [{ kind: "update", table: "personal_access_token" }],
      }),
    );
    await env.DB.prepare("UPDATE member SET version = 2 WHERE user_id = ?").bind(staff).run();
    expect(await commit()).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readPat(pat.id)).toEqual(before);
  });

  it.each([
    ["caller values", [{ kind: "update", table: "personal_access_token", values: { status: "active" } }], "steps[0].children[0].values"],
    ["a caller filter", [{ kind: "update", table: "personal_access_token", where: {} }], "steps[0].children[0].where"],
    ["a delete", [{ kind: "delete", table: "personal_access_token", where: {} }], "steps[0].children[0].kind"],
    ["an insert", [{ kind: "insert", table: "personal_access_token", values: {} }], "steps[0].children[0].kind"],
    ["an update of sessions", [{ kind: "update", table: "session" }], "steps[0].children[0].kind"],
  ])("refuses %s", async (_label, children, field) => {
    const pat = await insertPat({ userId: staff });
    const result = await suspend(children);
    expect(!result.ok && result.code === "VALIDATION_FAILED" ? result.fieldErrors.map((error) => error.field) : []).toEqual([field]);
    expect((await readPat(pat.id)).status).toBe("active");
  });

  it.each(["suspended", "removed"])("revokes a token created between the check and the write of a member set to %s", async (status) => {
    const early = await insertPat({ userId: staff });
    const command = suspension([{ kind: "update", table: "personal_access_token" }]);
    const steps = command.steps.map((step) => ({ ...step, changes: { status } })) as unknown as GuardedCompositeCommand["steps"];
    const commit = ready(await prepareGuardedComposite(env.DB, { ...command, steps }));
    const late = await createdId(await runGuardedCreate(env.DB, tokenCreate()));
    expect((await commit()).ok).toBe(true);
    for (const id of [early.id, late]) {
      expect(await readPat(id)).toMatchObject({ status: "revoked", revoke_reason: MEMBER_ACCESS_ENDED_REVOKE_REASON });
    }
  });

  it.each([
    ["team", EXEC_TEAMS.x, { name: "Renamed", name_normalized: "renamed" }],
    ["project", EXEC_PROJECTS.p, { update_cadence_days: 14 }],
    ["task", EXEC_TASKS.t, { description: "Changed" }],
  ] as const)("is no child of a %s", async (resourceTable, resourceId, changes) => {
    const pat = await insertPat({ userId: staff });
    const result = await runGuardedMutation(env.DB, {
      actorId: owner,
      transport: "web",
      idempotencyKey: "wrong-root",
      operation: `${resourceTable}.updated`,
      resourceTable,
      resourceId,
      expectedVersion: 1,
      changes,
      children: [{ kind: "update", table: "personal_access_token" }],
    } as unknown as GuardedMutationCommand<"task">);
    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "children[0].table", message: `is not a child table of ${resourceTable}` }],
    });
    expect((await readPat(pat.id)).status).toBe("active");
  });

  it("covers more tokens than a statement per token could", async () => {
    const seeds = await Promise.all(Array.from({ length: 75 }, () => patInsert({ userId: staff })));
    await env.DB.batch(seeds.map((seed) => seed.statement));
    expect((await suspend([{ kind: "update", table: "personal_access_token" }])).ok).toBe(true);
    expect(await countRows("personal_access_token", "status = 'revoked' AND version = 2")).toBe(75);
  });
});

describe("GitHub candidate evidence and the In review gate", () => {
  const TASK = EXEC_TASKS.t;

  async function addProvenance(evidenceId: string, accepted: boolean): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO task_evidence_provenance (id, task_evidence_id, task_id, provider, repo_full_name, external_id, event_type,
         source_actor, source_state, source_updated_at, delivery_id, accepted_at, accepted_by_user_id)
       VALUES (?, ?, ?, 'github', 'org/repo', ?, 'pull_request', 'synthetic', 'open', ?, 'delivery-1', ?, ?)`,
    )
      .bind(`prov-${evidenceId}`, evidenceId, TASK, `pr:${evidenceId.length}`, EXEC_NOW, accepted ? EXEC_NOW : null, accepted ? director : null)
      .run();
  }

  const submit = () =>
    runGuardedMutation(env.DB, {
      actorId: staff,
      transport: "web",
      idempotencyKey: "submit",
      operation: "task.submitted_for_review",
      resourceTable: "task",
      resourceId: TASK,
      expectedVersion: 1,
      changes: { status: "in_review", status_changed_at: EXEC_NOW },
      rootConditions: [{ kind: "actor_sees_project" }, { kind: "task_has_ready_evidence" }],
    });

  it.each([
    ["link", (id: string) => insertUrlEvidence(TASK, id)],
    ["file", (id: string) => insertFileEvidence(TASK, id)],
  ])("ignores an unaccepted %s and counts it once accepted", async (_label, insert) => {
    await insert("e-1");
    await addProvenance("e-1", false);
    expect(await submit()).toEqual(failed("task_has_ready_evidence"));
    expect(await readTaskRow(TASK)).toMatchObject({ status: "in_progress", version: 1 });
    await env.DB.prepare("UPDATE task_evidence_provenance SET accepted_at = ?, accepted_by_user_id = ?").bind(EXEC_NOW, director).run();
    expect((await submit()).ok).toBe(true);
  });

  it("still counts a person's own evidence beside an unaccepted one", async () => {
    await insertUrlEvidence(TASK, "e-1");
    await addProvenance("e-1", false);
    await insertUrlEvidence(TASK, "e-22");
    expect((await submit()).ok).toBe(true);
  });
});
