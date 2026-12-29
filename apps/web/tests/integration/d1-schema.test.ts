import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { count, gte, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  D1_MAX_BOUND_PARAMETERS,
  chunkByBoundParameters,
  maxItemsPerStatement,
} from "../../src/db/bound-parameters";
import { batchInChunks } from "../../src/db/chunked-batch";
import { createDb } from "../../src/db/client";
import { member, project, team } from "../../src/db/schema";
import { utcIsoShiftedFromNowSql } from "../../src/db/utc-timestamp";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { CLIENT_JOURNEY_TABLES_CHILD_FIRST } from "../helpers/db-client-journey-reset";
import { CONVERSATION_TABLES_CHILD_FIRST } from "../helpers/db-conversation-reset";
import { COORDINATION_TABLES_CHILD_FIRST } from "../helpers/db-coordination-reset";
import { EXECUTION_TABLES_CHILD_FIRST } from "../helpers/db-execution-reset";
import { INTEGRATION_TABLES_CHILD_FIRST } from "../helpers/db-integrations-reset";
import { PROCESS_TABLES_CHILD_FIRST } from "../helpers/db-process-reset";

// TASK-005/006 mutation ledger tables (0000, actor FK moved to `user` by 0004).
const MUTATION_LEDGER_TABLES = ["audit_event", "mutation_receipt", "outbox_event"];

// TASK-007 identity tables from 0001_auth_identity.sql.
const AUTH_TABLES = [
  "account",
  "auth_rate_limit",
  "member",
  "session",
  "user",
  "verification",
];

// TASK-008 invitation lifecycle from 0002_invitation_lifecycle.sql.
const INVITATION_TABLES = ["invitation"];

// TASK-009 private upload lifecycle tables from 0003_files_lifecycle.sql.
const FILE_TABLES = ["file_object", "file_revision", "upload_reservation"];

// TASK-033 domain schema v1 from 0004_domain_schema_v1.sql.
const DOMAIN_TABLES = ["project", "project_team", "team", "team_membership"];

// TASK-054 daily-execution tables from 0005_domain_schema_v2.sql.
const EXECUTION_TABLES = [...EXECUTION_TABLES_CHILD_FIRST];

// TASK-076 coordination tables from 0006_domain_schema_v3.sql (which also
// rebuilt the 0005 `notification` leaf, listed in both).
const COORDINATION_TABLES = [...COORDINATION_TABLES_CHILD_FIRST];

// TASK-096 client-journey tables from 0007_domain_schema_v4.sql (which also
// rebuilt the 0006 `project_lifecycle_event` leaf, listed in coordination).
const CLIENT_JOURNEY_TABLES = [...CLIENT_JOURNEY_TABLES_CHILD_FIRST];

// TASK-122 integration tables from 0008_integrations_schema.sql.
const INTEGRATION_TABLES = [...INTEGRATION_TABLES_CHILD_FIRST];

// TASK-111 conversation tables from 0009_conversations_schema.sql (which also
// rebuilt the 0006 `notification` leaf, listed in all three).
const CONVERSATION_TABLES = [...CONVERSATION_TABLES_CHILD_FIRST];

// TASK-135 document, workflow, client and request tables from
// 0010_process_schema.sql (which also rebuilt the `notification` leaf again).
const PROCESS_TABLES = [...PROCESS_TABLES_CHILD_FIRST];

const ALL_TABLES = [
  ...new Set([
    ...MUTATION_LEDGER_TABLES,
    ...AUTH_TABLES,
    ...INVITATION_TABLES,
    ...FILE_TABLES,
    ...DOMAIN_TABLES,
    ...EXECUTION_TABLES,
    ...COORDINATION_TABLES,
    ...CLIENT_JOURNEY_TABLES,
    ...INTEGRATION_TABLES,
    ...CONVERSATION_TABLES,
    ...PROCESS_TABLES,
  ]),
].sort();

const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// team insert binds id, name, name_normalized and the literal version default
// 1; the strftime() timestamp defaults are inlined SQL, not parameters.
const TEAM_INSERT_BUDGET = { boundParametersPerItem: 4 };
const ID_LIST_BUDGET = { boundParametersPerItem: 1 };

const OWNER_USER_ID = "user-owner";

beforeEach(async () => {
  await resetDomainTables();
});

async function listAppTables(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations' ORDER BY name",
  ).all<{ name: string }>();
  return results.map((row) => row.name);
}

async function listIndexes(table: string): Promise<{ name: string; unique: number }[]> {
  const { results } = await env.DB.prepare(
    "SELECT name, \"unique\" FROM pragma_index_list(?) WHERE origin = 'c' ORDER BY name",
  )
    .bind(table)
    .all<{ name: string; unique: number }>();
  return results;
}

async function countTeams(): Promise<number> {
  const [row] = await createDb(env.DB)
    .select({ value: count() })
    .from(team);
  return row?.value ?? 0;
}

function syntheticTeamIds(total: number): string[] {
  return Array.from(
    { length: total },
    (_, index) => `team-${String(index).padStart(3, "0")}`,
  );
}

function syntheticTeams(ids: readonly string[]) {
  return ids.map((id) => ({ id, name: `Synthetic ${id}`, nameNormalized: `synthetic ${id}` }));
}

async function seedOwnerUser(): Promise<void> {
  await env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
    .bind(OWNER_USER_ID, "Synthetic Owner", "owner@dotteam.test")
    .run();
}

function insertProject(columns: Record<string, string | number | null>) {
  const values = {
    id: "project-1",
    name: "Synthetic Project",
    name_normalized: "synthetic project",
    owner_user_id: OWNER_USER_ID,
    created_by_user_id: OWNER_USER_ID,
    ...columns,
  };
  const names = Object.keys(values);
  return env.DB.prepare(
    `INSERT INTO project (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  )
    .bind(...Object.values(values))
    .run();
}

async function countRows(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`).first<{
    value: number;
  }>();
  return row?.value ?? 0;
}

describe("D1 schema migrations", () => {
  it("applies the drizzle migrations and creates the ledger, identity, file, domain and execution tables", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM d1_migrations ORDER BY id",
    ).all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual([
      "0000_spike_schema.sql",
      "0001_auth_identity.sql",
      "0002_invitation_lifecycle.sql",
      "0003_files_lifecycle.sql",
      "0004_domain_schema_v1.sql",
      "0005_domain_schema_v2.sql",
      "0006_domain_schema_v3.sql",
      "0007_domain_schema_v4.sql",
      "0008_integrations_schema.sql",
      "0009_conversations_schema.sql",
      "0010_process_schema.sql",
    ]);

    expect(await listAppTables()).toEqual(ALL_TABLES);
  });

  it("leaves no spike_ table behind", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE name GLOB 'spike_*' OR name GLOB '__new_*'",
    ).all();
    expect(results).toEqual([]);
  });

  it("re-applies cleanly from scratch after dropping every table", async () => {
    await env.DB.batch(
      [
        ...PROCESS_TABLES_CHILD_FIRST,
        ...CONVERSATION_TABLES_CHILD_FIRST,
        ...INTEGRATION_TABLES_CHILD_FIRST,
        ...CLIENT_JOURNEY_TABLES_CHILD_FIRST,
        ...COORDINATION_TABLES_CHILD_FIRST,
        ...EXECUTION_TABLES_CHILD_FIRST,
        "project_team",
        "team_membership",
        "project",
        "team",
        "file_revision",
        "file_object",
        "upload_reservation",
        "audit_event",
        "mutation_receipt",
        "outbox_event",
        "invitation",
        "member",
        "session",
        "account",
        "verification",
        "auth_rate_limit",
        "user",
        "d1_migrations",
      ].map((table) => env.DB.prepare(`DROP TABLE IF EXISTS ${table}`)),
    );
    expect(await listAppTables()).toEqual([]);

    await applyD1Migrations(env.DB, env.TEST_D1_MIGRATIONS);

    expect(await listAppTables()).toEqual(ALL_TABLES);
    expect(await countTeams()).toBe(0);
    const { results: modules } = await env.DB.prepare("SELECT id, enabled, version FROM workspace_module ORDER BY id").all();
    expect(modules).toEqual(
      ["clients", "knowledge", "requests", "workflows"].map((id) => ({ id, enabled: 0, version: 1 })),
    );
  });

  it("declares the TASK-033 indexes", async () => {
    expect(await listIndexes("team")).toEqual([
      { name: "team_last_mutation_id_idx", unique: 0 },
      { name: "team_name_normalized_uq", unique: 1 },
    ]);
    expect(await listIndexes("team_membership")).toEqual([
      { name: "team_membership_user_id_idx", unique: 0 },
    ]);
    expect(await listIndexes("project")).toEqual([
      { name: "project_client_id_idx", unique: 0 },
      { name: "project_last_mutation_id_idx", unique: 0 },
      { name: "project_name_normalized_idx", unique: 0 },
      { name: "project_updated_at_idx", unique: 0 },
    ]);
    expect(await listIndexes("project_team")).toEqual([
      { name: "project_team_team_id_idx", unique: 0 },
    ]);
    expect(await listIndexes("file_object")).toEqual([
      { name: "file_object_last_mutation_id_idx", unique: 0 },
    ]);
  });
});

describe("TASK-033 domain schema constraints", () => {
  beforeEach(async () => {
    await seedOwnerUser();
  });

  it("gives a team and a member version 1 and no last_mutation_id", async () => {
    const db = createDb(env.DB);
    await db.insert(team).values({ id: "team-1", name: "Alpha", nameNormalized: "alpha" });
    await db.insert(member).values({ id: "member-1", userId: OWNER_USER_ID, role: "owner" });

    const [teamRow] = await db.select().from(team);
    const [memberRow] = await db.select().from(member);
    expect(teamRow).toMatchObject({ version: 1, lastMutationId: null });
    expect(memberRow).toMatchObject({ status: "active", version: 1, lastMutationId: null });
  });

  it("applies the project column defaults", async () => {
    await insertProject({});

    const [row] = await createDb(env.DB).select().from(project);
    expect(row).toMatchObject({
      brief: "",
      needsOwner: false,
      lifecycle: "draft",
      reportingMode: "finite",
      publicationCadenceDays: 7,
      requiresOwnerApproval: false,
      startDate: null,
      targetDate: null,
      version: 1,
      lastMutationId: null,
      updateCadenceDays: 7,
      onHoldReviewDate: null,
    });
    expect(row?.createdAt).toMatch(UTC_ISO_SECOND);
    expect(row?.updatedAt).toMatch(UTC_ISO_SECOND);
  });

  it("accepts calendar dates with start on or before target", async () => {
    await insertProject({ id: "project-same-day", start_date: "2026-12-21", target_date: "2026-12-21" });
    await insertProject({ id: "project-leap", start_date: "2028-02-29", target_date: null });

    expect(await countRows("project")).toBe(2);
  });

  it.each([
    ["an overflowing start date 2026-02-30", { start_date: "2026-02-30" }],
    ["an overflowing target date 2026-02-30", { target_date: "2026-02-30" }],
    ["a non-leap 2027-02-29", { start_date: "2027-02-29" }],
    ["a timestamp instead of a date", { start_date: "2026-12-21T00:00:00Z" }],
    ["a target before the start", { start_date: "2026-12-21", target_date: "2026-12-20" }],
    ["an unknown lifecycle", { lifecycle: "archived" }],
    ["an unknown reporting mode", { reporting_mode: "monthly" }],
    ["a zero publication cadence", { publication_cadence_days: 0 }],
    ["a zero update cadence", { update_cadence_days: 0 }],
    ["an overflowing on-hold review date 2026-02-30", { on_hold_review_date: "2026-02-30" }],
    ["a timestamp as the on-hold review date", { on_hold_review_date: "2026-12-21T00:00:00Z" }],
    ["a needs_owner of 2", { needs_owner: 2 }],
    ["a requires_owner_approval of -1", { requires_owner_approval: -1 }],
    ["a version of 0", { version: 0 }],
    ["a space-delimited updated_at", { updated_at: "2026-12-21 10:00:00" }],
  ])("rejects %s through a CHECK constraint", async (_label, columns) => {
    await expect(insertProject(columns)).rejects.toThrow(/CHECK constraint failed/);
    expect(await countRows("project")).toBe(0);
  });

  it.each([["owner_user_id"], ["created_by_user_id"]])(
    "rejects a NULL project %s",
    async (column) => {
      await expect(insertProject({ [column]: null })).rejects.toThrow(/NOT NULL constraint failed/);
      expect(await countRows("project")).toBe(0);
    },
  );

  it("rejects a project owner that is not a user", async () => {
    await expect(insertProject({ owner_user_id: "user-missing" })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });

  it("rejects a duplicate normalized team name", async () => {
    const insertTeam = env.DB.prepare(
      "INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)",
    );
    await insertTeam.bind("team-1", "Alpha Team", "alpha team").run();

    await expect(insertTeam.bind("team-2", "ALPHA  team", "alpha team").run()).rejects.toThrow(
      /UNIQUE constraint failed: team\.name_normalized/,
    );
    expect(await countTeams()).toBe(1);
  });

  it("rejects a duplicate team or project link", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES ('team-1', 'Alpha', 'alpha')"),
      env.DB.prepare(
        "INSERT INTO team_membership (team_id, user_id) VALUES ('team-1', ?)",
      ).bind(OWNER_USER_ID),
    ]);
    await insertProject({});
    await env.DB.prepare(
      "INSERT INTO project_team (project_id, team_id) VALUES ('project-1', 'team-1')",
    ).run();

    await expect(
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES ('team-1', ?)")
        .bind(OWNER_USER_ID)
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed/);
    await expect(
      env.DB.prepare(
        "INSERT INTO project_team (project_id, team_id) VALUES ('project-1', 'team-1')",
      ).run(),
    ).rejects.toThrow(/UNIQUE constraint failed/);
    await expect(
      env.DB.prepare(
        "INSERT INTO project_team (project_id, team_id) VALUES ('project-1', 'team-missing')",
      ).run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
  });

  it.each(["audit_event", "mutation_receipt"])(
    "rejects a %s actor that is not a user",
    async (table) => {
      const statement =
        table === "audit_event"
          ? env.DB.prepare(
              `INSERT INTO audit_event
                 (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
               VALUES ('audit-1', ?, 'web', 'team.rename', 'team', 'team-1', 1, 'mutation-1', '{}')`,
            )
          : env.DB.prepare(
              `INSERT INTO mutation_receipt
                 (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json)
               VALUES ('receipt-1', ?, 'key-1', 'team.rename', 'digest', 'mutation-1', 'team', 'team-1', 1, '{}')`,
            );

      await expect(statement.bind("actor-not-a-user").run()).rejects.toThrow(
        /FOREIGN KEY constraint failed/,
      );
      await statement.bind(OWNER_USER_ID).run();
      expect(await countRows(table)).toBe(1);
    },
  );
});

describe("DEC-029 UTC ISO-8601 timestamps", () => {
  it("defaults text timestamps to strftime('%Y-%m-%dT%H:%M:%SZ', 'now')", async () => {
    const db = createDb(env.DB);
    await db.insert(team).values(syntheticTeams(["team-ts"]));

    const [row] = await db.select().from(team);
    expect(row?.createdAt).toMatch(UTC_ISO_SECOND);
    expect(row?.updatedAt).toMatch(UTC_ISO_SECOND);
  });

  it.each([
    ["space-delimited datetime()", "2026-12-19 10:00:00"],
    ["millisecond toISOString()", "2026-12-19T10:00:00.000Z"],
    ["offset instead of Z", "2026-12-19T10:00:00+07:00"],
    ["calendar-invalid date", "2026-02-30T10:00:00Z"],
    ["non-date text", "not-a-timestamp"],
  ])("rejects a %s value through the CHECK constraint", async (_label, value) => {
    await expect(
      env.DB.prepare(
        "INSERT INTO team (id, name, name_normalized, created_at) VALUES (?, ?, ?, ?)",
      )
        .bind("team-bad-ts", "Synthetic", "synthetic", value)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    expect(await countTeams()).toBe(0);
  });

  it("filters ranges with strftime-formatted bounds", async () => {
    const db = createDb(env.DB);
    await db.insert(team).values(syntheticTeams(["team-range"]));

    const recent = await db
      .select({ id: team.id })
      .from(team)
      .where(gte(team.createdAt, utcIsoShiftedFromNowSql("-1 hour")));
    const future = await db
      .select({ id: team.id })
      .from(team)
      .where(gte(team.createdAt, utcIsoShiftedFromNowSql("+1 hour")));

    expect(recent).toEqual([{ id: "team-range" }]);
    expect(future).toEqual([]);
  });
});

describe("D1 bound-parameter chunk math", () => {
  it("fits the largest item count under the 100-parameter limit", () => {
    expect(D1_MAX_BOUND_PARAMETERS).toBe(100);
    expect(maxItemsPerStatement({ boundParametersPerItem: 1 })).toBe(100);
    expect(maxItemsPerStatement({ boundParametersPerItem: 3 })).toBe(33);
    expect(
      maxItemsPerStatement({ boundParametersPerItem: 5, fixedBoundParameters: 2 }),
    ).toBe(19);
    expect(maxItemsPerStatement({ boundParametersPerItem: 100 })).toBe(1);
  });

  it.each([
    [{ boundParametersPerItem: 0 }],
    [{ boundParametersPerItem: 1.5 }],
    [{ boundParametersPerItem: 101 }],
    [{ boundParametersPerItem: 1, fixedBoundParameters: -1 }],
    [{ boundParametersPerItem: 1, fixedBoundParameters: 100 }],
  ])("rejects an unusable budget %o", (budget) => {
    expect(() => maxItemsPerStatement(budget)).toThrow(RangeError);
  });

  it("splits 250 ids into 100 + 100 + 50 and keeps order", () => {
    const ids = syntheticTeamIds(250);
    const chunks = chunkByBoundParameters(ids, ID_LIST_BUDGET);

    expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 50]);
    expect(chunks.flat()).toEqual(ids);
    expect(chunkByBoundParameters([], ID_LIST_BUDGET)).toEqual([]);
  });
});

describe("batchInChunks against local D1", () => {
  it("inserts and reads 250 ids with every statement within 100 bound parameters", async () => {
    const db = createDb(env.DB);
    const ids = syntheticTeamIds(250);
    const boundParameterCounts: number[] = [];

    const insertResults = await batchInChunks(
      db,
      ids,
      TEAM_INSERT_BUDGET,
      (chunk) => {
        const statement = db
          .insert(team)
          .values(syntheticTeams(chunk));
        boundParameterCounts.push(statement.toSQL().params.length);
        return statement;
      },
    );

    expect(insertResults).toHaveLength(Math.ceil(250 / 25));
    expect(Math.max(...boundParameterCounts)).toBeLessThanOrEqual(D1_MAX_BOUND_PARAMETERS);
    expect(boundParameterCounts.reduce((sum, value) => sum + value, 0)).toBe(250 * 4);
    expect(await countTeams()).toBe(250);

    const selectResults = await batchInChunks(db, ids, ID_LIST_BUDGET, (chunk) =>
      db
        .select({ id: team.id, createdAt: team.createdAt })
        .from(team)
        .where(inArray(team.id, chunk)),
    );

    expect(selectResults.map((rows) => rows.length)).toEqual([100, 100, 50]);
    const rows = selectResults.flat();
    expect(rows.map((row) => row.id).sort()).toEqual(ids);
    expect(rows.every((row) => UTC_ISO_SECOND.test(row.createdAt))).toBe(true);
  });

  it("rejects an under-declared budget before any statement executes", async () => {
    const db = createDb(env.DB);
    const ids = syntheticTeamIds(250);

    await expect(
      batchInChunks(db, ids, { boundParametersPerItem: 1 }, (chunk) =>
        db
          .insert(team)
          .values(syntheticTeams(chunk)),
      ),
    ).rejects.toThrow(/above the D1 limit of 100/);
    expect(await countTeams()).toBe(0);
  });

  it("commits all chunks atomically or none of them", async () => {
    const db = createDb(env.DB);
    const ids = [...syntheticTeamIds(249), "team-000"];

    await expect(
      batchInChunks(db, ids, TEAM_INSERT_BUDGET, (chunk) =>
        db
          .insert(team)
          .values(syntheticTeams(chunk)),
      ),
    ).rejects.toThrow();
    expect(await countTeams()).toBe(0);
  });

  it("returns an empty result without calling D1 for no items", async () => {
    const db = createDb(env.DB);
    const results = await batchInChunks(db, [] as string[], ID_LIST_BUDGET, (chunk) =>
      db.select().from(team).where(inArray(team.id, chunk)),
    );
    expect(results).toEqual([]);
  });
});
