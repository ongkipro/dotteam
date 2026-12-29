import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  SEED_EMPTY_BRIEF_PROJECT_KEY,
  SEED_LONG_PROJECT_NAME,
  SEED_NEEDS_OWNER_PROJECT_KEY,
  SEED_OWNER,
  SEED_OWNER_APPROVAL_PROJECT_KEY,
  SEED_PERSONAS,
  SEED_PROJECTS,
  SEED_RETAINER_PROJECT_KEY,
  SEED_TEAMS,
  SEED_TWO_TEAM_PROJECT_KEY,
} from "../../src/lib/dev-seed/seed-dataset";
import { SEED_COORDINATION_KEY_PREFIX, seedCoordinationPlan } from "../../src/lib/dev-seed/seed-coordination-dataset";
import { SEED_CLIENT_ARCHIVED_PROJECT, SEED_CLIENT_JOURNEY_KEY_PREFIX } from "../../src/lib/dev-seed/seed-client-journey-dataset";
import type { SeedTableCounts } from "../../src/lib/dev-seed/seed-counts";
import { countSeedTables } from "../../src/lib/dev-seed/seed-synthetic";
import { SEED_EXECUTION_KEY_PREFIX } from "../../src/lib/dev-seed/seed-execution-dataset";
import { bootstrapTestOwner, cookieHeaderFrom, getApi, signIn } from "../helpers/auth-fixtures";
import {
  SEED_RUN_TIMEOUT_MS,
  SEEDED_PROJECT_ROWS,
  SEED_TEST_PASSWORD,
  ZERO_SEED_CREATED,
  expectedClientJourneyCreated,
  expectedCoordinationCreated,
  expectedExecutionCreated,
  expectedVisibleProjectNames,
  projectTeamNames,
  resetSeedState,
  runSeed,
  seedPersona,
  seedTeamName,
  userIdByEmail,
  visibleProjectNames,
} from "../helpers/seed-fixture";

// TASK-041/TASK-085 synthetic workspace seed on the local test D1: idempotent counts,
// the dataset shape, Batch 01 writes only through the services as the owner
// over `cli` (TASK-066 execution writes act as each persona, see
// seed-execution.test.ts), the TASK-050 visibility matrix, and refusals that
// write nothing. The TASK-085 coordination writes act as the project leaders
// and members (seed-coordination.test.ts); every Batch 01 project stays `draft`.
// The TASK-107 client-journey writes act as the leaders too
// (seed-client-journey.test.ts); its archived project is one more `project`
// row that the default list leaves out.

/** Projects the TASK-085 coordination plan moves on (started, then held or kept active). */
const COORDINATION_PROJECT_KEYS = new Set(seedCoordinationPlan("2027-01-15").projects.map((plan) => plan.projectKey));

/** Resource types the TASK-066 execution part writes (as the personas). */
const EXECUTION_RESOURCE_TYPES = [
  "task",
  "task_evidence",
  "task_checklist_item",
  "blocker",
  "comment",
  "project_update",
  "daily_checkin",
  "file_object",
];

function seedProjectName(key: string): string {
  const seedProject = SEED_PROJECTS.find((candidate) => candidate.key === key);
  if (seedProject === undefined) {
    throw new Error(`unknown seed project ${key}`);
  }
  return seedProject.name;
}

describe("seedSyntheticWorkspace on an empty database", { timeout: SEED_RUN_TIMEOUT_MS }, () => {
  let firstCounts: SeedTableCounts;
  let ownerUserId: string;

  beforeAll(async () => {
    await resetSeedState();
    const first = await runSeed();
    if (!first.ok) {
      throw new Error(`seed refused: ${first.reason}`);
    }
    firstCounts = first.counts;
    ownerUserId = first.ownerUserId;
    expect(first.created).toEqual({
      owner: 1,
      modules: 4,
      personas: SEED_PERSONAS.length,
      teams: SEED_TEAMS.length,
      teamMemberships: SEED_PERSONAS.reduce((sum, persona) => sum + persona.teams.length, 0),
      projects: SEEDED_PROJECT_ROWS.length,
      suspensions: 1,
      ...expectedExecutionCreated(),
      ...expectedCoordinationCreated(),
      ...expectedClientJourneyCreated(),
    });
  }, SEED_RUN_TIMEOUT_MS);

  it("writes nothing on a second run: identical counts, nothing created", async () => {
    const second = await runSeed();
    expect(second).toMatchObject({ ok: true, ownerUserId });
    if (!second.ok) {
      return;
    }
    expect(second.created).toEqual(ZERO_SEED_CREATED);
    expect(second.counts).toEqual(firstCounts);
    expect(await countSeedTables(env.DB)).toEqual(firstCounts);
  });

  it("has the four modules on, switched by the owner, and never undoes the owner's own choice", async () => {
    const modules = async () =>
      (await env.DB.prepare("SELECT id, enabled, version, updated_by_user_id AS updatedBy FROM workspace_module ORDER BY id").all()).results;
    const on = ["clients", "knowledge", "requests", "workflows"].map((id) => ({ id, enabled: 1, version: 2, updatedBy: ownerUserId }));
    expect(await modules()).toEqual(on);
    const { results } = await env.DB.prepare(
      "SELECT resource_id AS id, actor_id AS actor, transport, action FROM audit_event WHERE resource_type = 'workspace_module' ORDER BY resource_id",
    ).all();
    expect(results).toEqual(on.map(({ id }) => ({ id, actor: ownerUserId, transport: "cli", action: "workspace_module.enabled" })));

    await env.DB.prepare("UPDATE workspace_module SET enabled = 0, version = 3 WHERE id = 'clients'").run();
    try {
      expect(await runSeed()).toMatchObject({ ok: true, created: ZERO_SEED_CREATED });
      expect(await modules()).toEqual(on.map((row) => (row.id === "clients" ? { ...row, enabled: 0, version: 3 } : row)));
    } finally {
      await env.DB.prepare("UPDATE workspace_module SET enabled = 1, version = 2 WHERE id = 'clients'").run();
    }
  });

  it("bootstraps the example.test owner and invites every persona with its role and status", async () => {
    const { results } = await env.DB.prepare(
      `SELECT user.email AS email, member.role AS role, member.status AS status
       FROM user JOIN member ON member.user_id = user.id ORDER BY user.email`,
    ).all<{ email: string; role: string; status: string }>();
    expect(results).toEqual(
      [
        { email: SEED_OWNER.email, role: "owner", status: "active" },
        ...SEED_PERSONAS.map(({ email, role, status }) => ({ email, role, status })),
      ].toSorted((left, right) => left.email.localeCompare(right.email)),
    );
    for (const { email } of results) {
      expect(email).toMatch(/^[a-z0-9.]+@example\.test$/);
    }
    const accepted = await env.DB.prepare(
      "SELECT COUNT(*) AS value FROM invitation WHERE status = 'accepted' AND invited_by_user_id = ?",
    )
      .bind(ownerUserId)
      .first<{ value: number }>();
    expect(accepted?.value).toBe(SEED_PERSONAS.length);
  });

  it("acts as the owner over `cli` for Batch 01; only the invitees' own acceptance is theirs", async () => {
    const { results: audits } = await env.DB.prepare(
      "SELECT actor_id, transport, action, resource_type, mutation_id FROM audit_event",
    ).all<{ actor_id: string; transport: string; action: string; resource_type: string; mutation_id: string }>();
    const byOthers = audits.filter((row) => row.action === "identity.invitation_accepted");
    expect(byOthers).toHaveLength(SEED_PERSONAS.length);
    expect(byOthers.every((row) => row.actor_id !== ownerUserId)).toBe(true);
    const leaderMutations = new Set<string>();
    for (const prefix of [SEED_COORDINATION_KEY_PREFIX, SEED_CLIENT_JOURNEY_KEY_PREFIX]) {
      const { results } = await env.DB.prepare("SELECT mutation_id FROM mutation_receipt WHERE idempotency_key LIKE ?")
        .bind(`${prefix}%`)
        .all<{ mutation_id: string }>();
      expect(results.length, prefix).toBeGreaterThan(0);
      for (const row of results) {
        leaderMutations.add(row.mutation_id);
      }
    }
    const workspace = audits.filter(
      (row) =>
        row.action !== "identity.invitation_accepted" &&
        !EXECUTION_RESOURCE_TYPES.includes(row.resource_type) &&
        !leaderMutations.has(row.mutation_id),
    );
    expect(workspace.length).toBeGreaterThan(0);
    expect(workspace.every((row) => row.actor_id === ownerUserId)).toBe(true);
    const written = audits.filter((row) => row.action !== "identity.invitation_accepted");
    expect(written.every((row) => row.transport === "cli")).toBe(true);

    const receipts = await env.DB.prepare(
      "SELECT COUNT(*) AS total, SUM(actor_id = ?) AS by_owner FROM mutation_receipt WHERE idempotency_key NOT LIKE ?",
    )
      .bind(ownerUserId, `${SEED_EXECUTION_KEY_PREFIX}%`)
      .first<{ total: number; by_owner: number }>();
    expect(receipts?.total).toBeGreaterThan(0);
    expect(receipts?.by_owner).toBe(receipts?.total);
    const creators = await env.DB.prepare(
      "SELECT COUNT(*) AS value FROM project WHERE created_by_user_id <> ?",
    )
      .bind(ownerUserId)
      .first<{ value: number }>();
    expect(creators?.value).toBe(0);
  });

  it("creates at least 30 draft Batch 01 projects with the required shapes", async () => {
    const { results } = await env.DB.prepare(
      `SELECT name, brief, lifecycle, reporting_mode, requires_owner_approval, needs_owner, owner_user_id
       FROM project`,
    ).all<{
      name: string;
      brief: string;
      lifecycle: string;
      reporting_mode: string;
      requires_owner_approval: number;
      needs_owner: number;
      owner_user_id: string;
    }>();
    expect(results.length).toBeGreaterThanOrEqual(30);
    expect(results).toHaveLength(SEEDED_PROJECT_ROWS.length);
    const batch01 = SEED_PROJECTS.filter((seedProject) => !COORDINATION_PROJECT_KEYS.has(seedProject.key));
    expect(batch01.length).toBeGreaterThanOrEqual(30);
    const lifecycleByName = new Map(results.map((row) => [row.name, row.lifecycle]));
    for (const seedProject of batch01) {
      expect(lifecycleByName.get(seedProject.name), seedProject.key).toBe("draft");
    }

    const byName = new Map(results.map((row) => [row.name, row]));
    const teams = await projectTeamNames();
    expect(teams.get(seedProjectName(SEED_TWO_TEAM_PROJECT_KEY))).toEqual(["Delivery", "Engineering"]);
    expect(byName.get(SEED_LONG_PROJECT_NAME)?.name).toHaveLength(120);
    expect(byName.get(seedProjectName(SEED_EMPTY_BRIEF_PROJECT_KEY))?.brief).toBe("");
    expect(byName.get(seedProjectName(SEED_RETAINER_PROJECT_KEY))?.reporting_mode).toBe("retainer");
    expect(byName.get(seedProjectName(SEED_OWNER_APPROVAL_PROJECT_KEY))?.requires_owner_approval).toBe(1);

    const directorOpsId = await userIdByEmail(seedPersona("directorOps").email);
    const needsOwner = results.filter((row) => row.needs_owner === 1);
    expect(needsOwner.map((row) => row.name)).toEqual([seedProjectName(SEED_NEEDS_OWNER_PROJECT_KEY)]);
    expect(needsOwner[0]?.owner_user_id).toBe(directorOpsId);
  });

  it("holds the visibility matrix through the TASK-050 predicate", async () => {
    const allNames = SEEDED_PROJECT_ROWS.map((seedProject) => seedProject.name).toSorted();
    expect(await visibleProjectNames(ownerUserId)).toEqual(allNames);

    const teams = await projectTeamNames();
    for (const persona of SEED_PERSONAS) {
      const visible = await visibleProjectNames(await userIdByEmail(persona.email));
      expect(visible, persona.key).toEqual(expectedVisibleProjectNames(persona));
    }

    const ops = await visibleProjectNames(await userIdByEmail(seedPersona("staffOps").email));
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.every((name) => teams.get(name)?.includes(seedTeamName("ops")))).toBe(true);
    expect(allNames.filter((name) => teams.get(name)?.includes("Ops"))).toEqual(ops);

    const delivery = await visibleProjectNames(await userIdByEmail(seedPersona("staffDelivery").email));
    expect(delivery.length).toBeGreaterThan(0);
    expect(delivery.every((name) => teams.get(name)?.includes(seedTeamName("delivery")))).toBe(true);
    expect(allNames.filter((name) => teams.get(name)?.includes("Delivery"))).toEqual(delivery);

    expect(await visibleProjectNames(await userIdByEmail(seedPersona("directorOps").email))).toEqual([]);
  });

  it("lets a seeded persona sign in with the seed password and list only its projects", async () => {
    const persona = seedPersona("staffOps");
    const response = await signIn(
      { email: persona.email, password: SEED_TEST_PASSWORD },
      { ip: "198.51.100.41" },
    );
    expect(response.status).toBe(200);
    const list = await getApi("/api/v1/projects?limit=100", cookieHeaderFrom(response));
    expect(list.status).toBe(200);
    const body = (await list.json()) as { items: { name: string }[] };
    expect(body.items.map((item) => item.name).toSorted()).toEqual(expectedVisibleProjectNames(persona));
  });

  it("leaves the archived client-journey project out of the default list", async () => {
    const archived = SEED_CLIENT_ARCHIVED_PROJECT.name;
    const persona = seedPersona("staffDelivery");
    const response = await signIn(
      { email: persona.email, password: SEED_TEST_PASSWORD },
      { ip: "198.51.100.107" },
    );
    expect(response.status).toBe(200);
    const listNames = async (query: string) => {
      const list = await getApi(`/api/v1/projects?limit=100${query}`, cookieHeaderFrom(response));
      expect(list.status).toBe(200);
      return ((await list.json()) as { items: { name: string }[] }).items.map((item) => item.name).toSorted();
    };
    const visible = expectedVisibleProjectNames(persona);
    expect(visible).toContain(archived);
    expect(await listNames("")).toEqual(visible.filter((name) => name !== archived));
    expect(await listNames("&archived=include")).toEqual(visible);
  });
});

describe("seedSyntheticWorkspace refusals write nothing", { timeout: SEED_RUN_TIMEOUT_MS }, () => {
  it("refuses an invalid password before any write", async () => {
    await resetSeedState();
    const before = await countSeedTables(env.DB);
    expect(await runSeed("short")).toEqual({ ok: false, reason: "PASSWORD_INVALID" });
    expect(await countSeedTables(env.DB)).toEqual(before);
  });

  it("refuses when a member other than the owner and the seed personas exists", async () => {
    await resetSeedState();
    expect((await bootstrapTestOwner()).ok).toBe(true);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO user (id, name, email, email_verified) VALUES ('seed-foreign', 'Foreign Person', 'foreign@example.test', 0)",
      ),
      env.DB.prepare(
        "INSERT INTO member (id, user_id, role, status) VALUES ('member-seed-foreign', 'seed-foreign', 'staff', 'active')",
      ),
    ]);
    const before = await countSeedTables(env.DB);
    expect(await runSeed()).toEqual({ ok: false, reason: "UNEXPECTED_MEMBERS", unexpectedCount: 1 });
    expect(await countSeedTables(env.DB)).toEqual(before);
  });

  it("refuses a foreign member before bootstrapping the owner on an empty store", async () => {
    await resetSeedState();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO user (id, name, email, email_verified) VALUES ('seed-foreign-first', 'Foreign Person', 'foreign@example.test', 0)",
      ),
      env.DB.prepare(
        "INSERT INTO member (id, user_id, role, status) VALUES ('member-seed-foreign-first', 'seed-foreign-first', 'staff', 'active')",
      ),
    ]);
    const before = await countSeedTables(env.DB);
    expect(before).toMatchObject({ user: 1, member: 1 });
    expect(await runSeed()).toEqual({ ok: false, reason: "UNEXPECTED_MEMBERS", unexpectedCount: 1 });
    expect(await countSeedTables(env.DB)).toEqual(before);
  });

  it("refuses a persona address that holds another role", async () => {
    await resetSeedState();
    expect((await bootstrapTestOwner()).ok).toBe(true);
    const persona = seedPersona("staffOps");
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO user (id, name, email, email_verified) VALUES ('seed-wrong-role', 'Wrong Role', ?, 0)",
      ).bind(persona.email),
      env.DB.prepare(
        "INSERT INTO member (id, user_id, role, status) VALUES ('member-seed-wrong-role', 'seed-wrong-role', 'director', 'active')",
      ),
    ]);
    const before = await countSeedTables(env.DB);
    expect(await runSeed()).toEqual({ ok: false, reason: "UNEXPECTED_MEMBERS", unexpectedCount: 1 });
    expect(await countSeedTables(env.DB)).toEqual(before);
  });

  it("uses an already bootstrapped owner instead of creating one", async () => {
    await resetSeedState();
    const bootstrap = await bootstrapTestOwner();
    if (!bootstrap.ok) {
      throw new Error("owner bootstrap refused");
    }
    const result = await runSeed();
    expect(result).toMatchObject({ ok: true, ownerUserId: bootstrap.userId, created: { owner: 0 } });
    const owners = await env.DB.prepare("SELECT COUNT(*) AS value FROM member WHERE role = 'owner'").first<{
      value: number;
    }>();
    expect(owners?.value).toBe(1);
  });
});
