import {
  EVIDENCE_SOURCE_STATES,
  GITHUB_EVIDENCE_TASKS_MAX,
  GITHUB_PULL_REQUEST_STATES,
  INTEGRATION_RECEIPT_OUTCOMES,
  githubRepoFullNameInputSchema,
} from "@dotteam/shared/contracts/github-evidence";
import { PAT_SCOPES, PAT_TRANSPORT_SCOPES } from "@dotteam/shared/contracts/integrations";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import {
  githubRepoMapping,
  integrationReceipt,
  personalAccessToken,
  taskEvidenceProvenance,
} from "../../src/db/schema";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetExecutionTables } from "../helpers/db-execution-reset";
import { INTEGRATION_TABLES_CHILD_FIRST, resetIntegrationTables } from "../helpers/db-integrations-reset";

// TASK-122 integrations schema (0008_integrations_schema.sql): tokens,
// repository mappings, webhook receipts and evidence provenance reject every
// invalid row through a named CHECK, UNIQUE or FOREIGN KEY constraint,
// independent of the service and guard layers above them (`B05-L1-03`,
// `B05-L1-04`, `B05-L1-07`). The rejection tables below are compared with the
// constraints the migration really declares, so a new one cannot stay untested.

type Row = Record<string, string | number | null>;
type IntegrationTable = (typeof INTEGRATION_TABLES_CHILD_FIRST)[number];

const OWNER = "user-owner";
const DIRECTOR = "user-director";
const STAFF = "user-staff";
const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const CREATED_AT = "2026-12-27T03:00:00Z";
const REVOKED_AT = "2026-12-28T03:00:00Z";
const REPO = "example-org/example-repo";
const DELIVERY = "00000000-0000-4000-8000-000000000001";

const INTEGRATION_TABLES = [...INTEGRATION_TABLES_CHILD_FIRST];

/** A valid row per table; a test overrides only the columns it probes. */
const VALID_ROWS: Record<IntegrationTable, Row> = {
  personal_access_token: {
    id: "token-1",
    token_hash: HASH_A,
    token_prefix: "dtp_AbC-_123",
    label: "Laptop CLI",
    user_id: STAFF,
    transport_scope: "cli",
    scopes_json: '["tasks:read"]',
    expires_at: "2027-01-26T03:00:00Z",
    created_by_user_id: OWNER,
    created_at: CREATED_AT,
  },
  github_repo_mapping: {
    id: "mapping-1",
    project_id: "project-1",
    repo_full_name: REPO,
    allowed_events_json: '["pull_request","check_run"]',
    created_by_user_id: DIRECTOR,
  },
  integration_receipt: {
    id: "receipt-1",
    provider: "github",
    delivery_id: DELIVERY,
    mapping_id: "mapping-1",
    event_type: "pull_request",
    outcome: "attached",
    attached_count: 1,
  },
  task_evidence_provenance: {
    id: "provenance-1",
    task_evidence_id: "evidence-1",
    task_id: "task-1",
    provider: "github",
    repo_full_name: REPO,
    external_id: "pr:42",
    head_sha: "c".repeat(40),
    event_type: "pull_request",
    source_actor: "octo-example",
    source_state: "merged",
    source_updated_at: "2026-12-27T02:59:00Z",
    delivery_id: DELIVERY,
  },
};

const REVOKED: Row = { status: "revoked", revoked_at: REVOKED_AT, revoked_by_user_id: DIRECTOR };
const CHECK_RUN: Row = { event_type: "check_run", external_id: "check:9001", source_state: "passed" };

function insertStatement(table: string, values: Row) {
  const names = Object.keys(values);
  return env.DB.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).bind(...Object.values(values));
}

function insertRow(table: IntegrationTable, overrides: Row = {}) {
  return insertStatement(table, { ...VALID_ROWS[table], ...overrides }).run();
}

function evidenceStatement(id: string, taskId = "task-1") {
  return insertStatement("task_evidence", {
    id,
    task_id: taskId,
    kind: "external_url",
    url: "https://example.test/pull/42",
    added_by_user_id: DIRECTOR,
  });
}

/** A receipt needs its mapping; the workspace seed holds every other parent row. */
async function insertWithParent(table: IntegrationTable, overrides: Row = {}): Promise<void> {
  if (table === "integration_receipt") {
    await insertRow("github_repo_mapping");
  }
  await insertRow(table, overrides);
}

async function countRows(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`).first<{ value: number }>();
  return row?.value ?? 0;
}

/** Rows of a pragma table-valued function or `sqlite_master` for one table. */
async function readRows<T>(sql: string, ...bindings: string[]): Promise<T[]> {
  return (await env.DB.prepare(sql).bind(...bindings).all<T>()).results;
}

async function listForeignKeys(table: string): Promise<string[]> {
  const rows = await readRows<{ from: string; table: string; to: string }>(
    'SELECT "from", "table", "to" FROM pragma_foreign_key_list(?) ORDER BY "from"',
    table,
  );
  return rows.map((row) => `${row.from} -> ${row.table}.${row.to}`);
}

async function forEachTable<T>(read: (table: IntegrationTable) => Promise<T>): Promise<Record<string, T>> {
  const result: Record<string, T> = {};
  for (const table of INTEGRATION_TABLES) {
    result[table] = await read(table);
  }
  return result;
}

beforeEach(async () => {
  await resetIntegrationTables();
  await resetExecutionTables();
  await resetDomainTables();
  await env.DB.batch([
    ...[OWNER, DIRECTOR, STAFF].map((userId) =>
      insertStatement("user", { id: userId, name: `Synthetic ${userId}`, email: `${userId}@dotteam.test` }),
    ),
    ...["project-1", "project-2"].map((projectId) =>
      insertStatement("project", {
        id: projectId,
        name: `Synthetic ${projectId}`,
        name_normalized: `synthetic ${projectId}`,
        owner_user_id: OWNER,
        created_by_user_id: OWNER,
      }),
    ),
    ...["task-1", "task-2"].map((taskId) =>
      insertStatement("task", {
        id: taskId,
        project_id: "project-1",
        title: `Synthetic ${taskId}`,
        title_normalized: `synthetic ${taskId}`,
        created_by_user_id: OWNER,
      }),
    ),
    evidenceStatement("evidence-1"),
  ]);
});

describe("0008 integration tables, keys and indexes", () => {
  it("declares every index on its columns, with one partial index", async () => {
    const indexes = await forEachTable(async (table) => {
      const rows = await readRows<{ name: string; unique: number; partial: number; columns: string }>(
        `SELECT list.name AS name, list."unique" AS "unique", list.partial AS partial,
                (SELECT group_concat(name, ',') FROM (SELECT name FROM pragma_index_info(list.name) ORDER BY seqno)) AS columns
         FROM pragma_index_list(?) AS list WHERE list.origin = 'c' ORDER BY list.name`,
        table,
      );
      return rows.map(({ name, unique, partial, columns }) => [name, unique, partial, columns]);
    });
    expect(indexes).toEqual({
      personal_access_token: [
        ["personal_access_token_last_mutation_id_idx", 0, 0, "last_mutation_id"],
        ["personal_access_token_token_hash_uq", 1, 0, "token_hash"],
        ["personal_access_token_user_id_status_idx", 0, 0, "user_id,status"],
      ],
      github_repo_mapping: [
        ["github_repo_mapping_active_repo_full_name_uq", 1, 1, "repo_full_name"],
        ["github_repo_mapping_last_mutation_id_idx", 0, 0, "last_mutation_id"],
        ["github_repo_mapping_project_id_status_idx", 0, 0, "project_id,status"],
      ],
      integration_receipt: [
        ["integration_receipt_created_at_idx", 0, 0, "created_at"],
        ["integration_receipt_mapping_id_created_at_idx", 0, 0, "mapping_id,created_at"],
        ["integration_receipt_provider_delivery_id_uq", 1, 0, "provider,delivery_id"],
      ],
      task_evidence_provenance: [
        ["task_evidence_provenance_delivery_id_idx", 0, 0, "delivery_id"],
        [
          "task_evidence_provenance_replay_uq",
          1,
          0,
          "task_id,provider,repo_full_name,external_id,source_state,source_updated_at",
        ],
        ["task_evidence_provenance_repo_full_name_head_sha_idx", 0, 0, "repo_full_name,head_sha"],
        ["task_evidence_provenance_task_evidence_id_uq", 1, 0, "task_evidence_id"],
      ],
    });
  });

  // drizzle-kit writes the WHERE clause; this pin is what notices if a later
  // regeneration drops it and turns "one active mapping" into "one mapping".
  it("pins the partial unique index of active repository names in sqlite_master", async () => {
    expect(
      await readRows(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'github_repo_mapping_active_repo_full_name_uq'",
      ),
    ).toEqual([
      {
        sql: "CREATE UNIQUE INDEX `github_repo_mapping_active_repo_full_name_uq` ON `github_repo_mapping` (`repo_full_name`) WHERE \"status\" = 'active'",
      },
    ]);
  });

  it("declares a foreign key on every reference column, and none that deletes or changes a row by itself", async () => {
    const actions = await forEachTable((table) =>
      readRows("SELECT DISTINCT on_delete, on_update FROM pragma_foreign_key_list(?)", table),
    );
    for (const table of INTEGRATION_TABLES) {
      expect([table, actions[table]]).toEqual([table, [{ on_delete: "NO ACTION", on_update: "NO ACTION" }]]);
    }
    expect(await forEachTable(listForeignKeys)).toEqual({
      personal_access_token: [
        "created_by_user_id -> user.id",
        "revoked_by_user_id -> user.id",
        "user_id -> user.id",
      ],
      github_repo_mapping: [
        "created_by_user_id -> user.id",
        "project_id -> project.id",
        "revoked_by_user_id -> user.id",
      ],
      integration_receipt: ["mapping_id -> github_repo_mapping.id"],
      task_evidence_provenance: [
        "accepted_by_user_id -> user.id",
        "task_evidence_id -> task_evidence.id",
        "task_id -> task.id",
      ],
    });
  });

  it("leaves only the revocation, usage, commit and acceptance columns nullable", async () => {
    const nullable = await forEachTable(async (table) =>
      (
        await readRows<{ name: string }>(
          'SELECT name FROM pragma_table_info(?) WHERE "notnull" = 0 ORDER BY cid',
          table,
        )
      ).map((row) => row.name),
    );
    expect(nullable).toEqual({
      personal_access_token: [
        "last_used_at",
        "revoked_at",
        "revoked_by_user_id",
        "revoke_reason",
        "last_mutation_id",
      ],
      github_repo_mapping: ["revoked_at", "revoked_by_user_id", "revoke_reason", "last_mutation_id"],
      integration_receipt: [],
      task_evidence_provenance: ["head_sha", "accepted_at", "accepted_by_user_id"],
    });
  });

  it("applies the defaults and reads every row back through Drizzle", async () => {
    const db = createDb(env.DB);
    const now = expect.stringMatching(UTC_ISO_SECOND);
    const token = {
      id: "token-1",
      tokenHash: HASH_A,
      tokenPrefix: "dtp_AbC-_123",
      label: "Laptop CLI",
      userId: STAFF,
      transportScope: "both" as const,
      scopesJson: JSON.stringify(PAT_SCOPES),
      createdByUserId: OWNER,
    };
    // 30 days from D1's own clock, so the row is valid whenever the test runs.
    const { expiresAt } = (await readRows<{ expiresAt: string }>(
      "SELECT strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+30 days') AS expiresAt",
    ))[0] ?? { expiresAt: "" };
    await db.insert(personalAccessToken).values({ ...token, expiresAt });
    expect(await db.select().from(personalAccessToken)).toEqual([
      {
        ...token,
        expiresAt,
        status: "active",
        lastUsedAt: null,
        revokedAt: null,
        revokedByUserId: null,
        revokeReason: null,
        version: 1,
        lastMutationId: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const mapping = {
      id: "mapping-1",
      projectId: "project-1",
      repoFullName: REPO,
      allowedEventsJson: '["pull_request"]',
      createdByUserId: DIRECTOR,
    };
    await db.insert(githubRepoMapping).values(mapping);
    expect(await db.select().from(githubRepoMapping)).toEqual([
      {
        ...mapping,
        status: "active",
        revokedAt: null,
        revokedByUserId: null,
        revokeReason: null,
        version: 1,
        lastMutationId: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const receipt = {
      id: "receipt-1",
      provider: "github" as const,
      deliveryId: DELIVERY,
      mappingId: "mapping-1",
      eventType: "pull_request",
      outcome: "ignored" as const,
    };
    await db.insert(integrationReceipt).values(receipt);
    expect(await db.select().from(integrationReceipt)).toEqual([{ ...receipt, attachedCount: 0, createdAt: now }]);

    const provenance = {
      id: "provenance-1",
      taskEvidenceId: "evidence-1",
      taskId: "task-1",
      provider: "github" as const,
      repoFullName: REPO,
      externalId: "pr:42",
      eventType: "pull_request" as const,
      sourceActor: "octo-example",
      sourceState: "open" as const,
      sourceUpdatedAt: CREATED_AT,
      deliveryId: DELIVERY,
    };
    await db.insert(taskEvidenceProvenance).values(provenance);
    // A new row is candidate evidence: nobody accepted it.
    expect(await db.select().from(taskEvidenceProvenance)).toEqual([
      { ...provenance, headSha: null, acceptedAt: null, acceptedByUserId: null, createdAt: now },
    ]);
  });

  it("refuses a token without an expiry", async () => {
    await expect(insertRow("personal_access_token", { expires_at: null })).rejects.toThrow(
      /NOT NULL constraint failed: personal_access_token\.expires_at/,
    );
    const withoutExpiry = Object.fromEntries(
      Object.entries(VALID_ROWS.personal_access_token).filter(([name]) => name !== "expires_at"),
    );
    await expect(insertStatement("personal_access_token", withoutExpiry).run()).rejects.toThrow(
      /NOT NULL constraint failed: personal_access_token\.expires_at/,
    );
    expect(await countRows("personal_access_token")).toBe(0);
  });
});

describe("0008 unique keys", () => {
  it("stores a token hash once", async () => {
    await insertRow("personal_access_token");
    await expect(insertRow("personal_access_token", { id: "token-2" })).rejects.toThrow(
      /UNIQUE constraint failed: personal_access_token\.token_hash/,
    );
    await insertRow("personal_access_token", { id: "token-2", token_hash: HASH_B });
    expect(await countRows("personal_access_token")).toBe(2);
  });

  it("allows one active mapping per repository in the whole workspace and any number of revoked ones", async () => {
    await insertRow("github_repo_mapping");
    await expect(
      insertRow("github_repo_mapping", { id: "mapping-2", project_id: "project-2" }),
    ).rejects.toThrow(/UNIQUE constraint failed: github_repo_mapping\.repo_full_name/);
    await insertRow("github_repo_mapping", { id: "mapping-other", repo_full_name: "example-org/other-repo" });
    await insertRow("github_repo_mapping", { id: "mapping-old-1", ...REVOKED });
    await insertRow("github_repo_mapping", { id: "mapping-old-2", ...REVOKED });
    expect(await countRows("github_repo_mapping")).toBe(4);

    // Revoking frees the name; bringing the first mapping back while another one is active is refused.
    await env.DB.prepare(
      "UPDATE github_repo_mapping SET status = 'revoked', revoked_at = ?, revoked_by_user_id = ? WHERE id = 'mapping-1'",
    )
      .bind(REVOKED_AT, DIRECTOR)
      .run();
    await insertRow("github_repo_mapping", { id: "mapping-2", project_id: "project-2" });
    await expect(
      env.DB.prepare(
        "UPDATE github_repo_mapping SET status = 'active', revoked_at = NULL, revoked_by_user_id = NULL WHERE id = 'mapping-1'",
      ).run(),
    ).rejects.toThrow(/UNIQUE constraint failed: github_repo_mapping\.repo_full_name/);
    expect(
      await readRows("SELECT id FROM github_repo_mapping WHERE status = 'active' ORDER BY id"),
    ).toEqual([{ id: "mapping-2" }, { id: "mapping-other" }]);
  });

  it("records a delivery id once, whichever mapping it names", async () => {
    await insertRow("github_repo_mapping");
    await insertRow("github_repo_mapping", { id: "mapping-2", repo_full_name: "example-org/other-repo" });
    await insertRow("integration_receipt");
    await expect(
      insertRow("integration_receipt", { id: "receipt-2", mapping_id: "mapping-2", outcome: "ignored", attached_count: 0 }),
    ).rejects.toThrow(/UNIQUE constraint failed: integration_receipt\.provider, integration_receipt\.delivery_id/);
    expect(await countRows("integration_receipt")).toBe(1);
  });

  it("gives an evidence row one source", async () => {
    await insertRow("task_evidence_provenance");
    await expect(
      insertRow("task_evidence_provenance", { id: "provenance-2", source_state: "closed" }),
    ).rejects.toThrow(/UNIQUE constraint failed: task_evidence_provenance\.task_evidence_id/);
    expect(await countRows("task_evidence_provenance")).toBe(1);
  });

  it("accepts the same pull request again only when a part of the replay key differs", async () => {
    await env.DB.batch([
      ...["evidence-2", "evidence-3", "evidence-4", "evidence-5"].map((id) => evidenceStatement(id)),
      evidenceStatement("evidence-6", "task-2"),
    ]);
    await insertRow("task_evidence_provenance");
    // Columns outside the key do not make a stored state new.
    await expect(
      insertRow("task_evidence_provenance", {
        id: "provenance-2",
        task_evidence_id: "evidence-2",
        head_sha: "d".repeat(40),
        source_actor: "another-login",
        delivery_id: "00000000-0000-4000-8000-000000000002",
        accepted_at: REVOKED_AT,
        accepted_by_user_id: DIRECTOR,
      }),
    ).rejects.toThrow(
      /UNIQUE constraint failed: task_evidence_provenance\.task_id, task_evidence_provenance\.provider, task_evidence_provenance\.repo_full_name, task_evidence_provenance\.external_id, task_evidence_provenance\.source_state, task_evidence_provenance\.source_updated_at/,
    );
    expect(await countRows("task_evidence_provenance")).toBe(1);
    const differences: Row[] = [
      { task_evidence_id: "evidence-2", repo_full_name: "example-org/other-repo" },
      { task_evidence_id: "evidence-3", external_id: "pr:43" },
      { task_evidence_id: "evidence-4", source_state: "open" },
      { task_evidence_id: "evidence-5", source_updated_at: "2026-12-27T02:59:01Z" },
      { task_evidence_id: "evidence-6", task_id: "task-2" },
    ];
    for (const [index, difference] of differences.entries()) {
      await insertRow("task_evidence_provenance", { id: `provenance-${index + 2}`, ...difference });
    }
    expect(await countRows("task_evidence_provenance")).toBe(6);
  });

  it("still refuses a replayed delivery after the 30-day purge deleted its receipt", async () => {
    await insertRow("github_repo_mapping");
    await insertRow("integration_receipt", { created_at: "2026-11-01T03:00:00Z" });
    await insertRow("task_evidence_provenance");
    await env.DB.prepare("DELETE FROM integration_receipt WHERE created_at < '2026-12-01T00:00:00Z'").run();
    expect(await countRows("integration_receipt")).toBe(0);

    // The whole delivery is one batch, so the refused provenance also takes back the receipt and the evidence.
    await expect(
      env.DB.batch([
        insertStatement("integration_receipt", { ...VALID_ROWS.integration_receipt, id: "receipt-2" }),
        evidenceStatement("evidence-2"),
        insertStatement("task_evidence_provenance", {
          ...VALID_ROWS.task_evidence_provenance,
          id: "provenance-2",
          task_evidence_id: "evidence-2",
        }),
      ]),
    ).rejects.toThrow(/UNIQUE constraint failed: task_evidence_provenance\.task_id/);
    expect(await countRows("integration_receipt")).toBe(0);
    expect(await countRows("task_evidence")).toBe(1);
    expect(await countRows("task_evidence_provenance")).toBe(1);
  });
});

const FOREIGN_KEY_CASES: [IntegrationTable, string, Row][] = [
  ["personal_access_token", "user_id", { user_id: "user-missing" }],
  ["personal_access_token", "created_by_user_id", { created_by_user_id: "user-missing" }],
  ["personal_access_token", "revoked_by_user_id", { ...REVOKED, revoked_by_user_id: "user-missing" }],
  ["github_repo_mapping", "project_id", { project_id: "project-missing" }],
  ["github_repo_mapping", "created_by_user_id", { created_by_user_id: "user-missing" }],
  ["github_repo_mapping", "revoked_by_user_id", { ...REVOKED, revoked_by_user_id: "user-missing" }],
  ["integration_receipt", "mapping_id", { mapping_id: "mapping-missing" }],
  ["task_evidence_provenance", "task_evidence_id", { task_evidence_id: "evidence-missing" }],
  ["task_evidence_provenance", "task_id", { task_id: "task-missing" }],
  [
    "task_evidence_provenance",
    "accepted_by_user_id",
    { accepted_at: REVOKED_AT, accepted_by_user_id: "user-missing" },
  ],
];

describe("0008 foreign keys", () => {
  it.each(FOREIGN_KEY_CASES)("rejects a %s row with an unknown %s", async (table, _column, overrides) => {
    await expect(insertRow(table, overrides)).rejects.toThrow(/FOREIGN KEY constraint failed/);
    expect(await countRows(table)).toBe(0);
  });

  it("probes every foreign key the migration declares", async () => {
    const declared = (await Promise.all(INTEGRATION_TABLES.map(async (table) =>
      (await listForeignKeys(table)).map((key) => `${table}.${key.split(" ")[0] ?? ""}`),
    ))).flat();
    expect(FOREIGN_KEY_CASES.map(([table, column]) => `${table}.${column}`).sort()).toEqual(declared.sort());
  });

  it("keeps a member, project, mapping and evidence row that something still points at", async () => {
    await insertRow("personal_access_token");
    await insertWithParent("integration_receipt");
    await insertRow("task_evidence_provenance");
    for (const statement of [
      `DELETE FROM user WHERE id = '${STAFF}'`,
      "DELETE FROM project WHERE id = 'project-1'",
      "DELETE FROM github_repo_mapping WHERE id = 'mapping-1'",
      "DELETE FROM task_evidence WHERE id = 'evidence-1'",
    ]) {
      await expect(env.DB.prepare(statement).run(), statement).rejects.toThrow(/FOREIGN KEY constraint failed/);
    }
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
  });
});

/** Cases shared by the two revocable roots. */
function revocationCases(table: "personal_access_token" | "github_repo_mapping"): [IntegrationTable, string, Row][] {
  return [
    [table, `${table}_status_check`, { status: "expired" }],
    [table, `${table}_revocation_check`, { status: "revoked" }],
    [table, `${table}_revocation_check`, { status: "revoked", revoked_at: REVOKED_AT }],
    [table, `${table}_revocation_check`, { status: "revoked", revoked_by_user_id: DIRECTOR }],
    [table, `${table}_revocation_check`, { ...REVOKED, status: "active" }],
    [table, `${table}_revocation_check`, { revoked_at: REVOKED_AT }],
    [table, `${table}_revocation_check`, { revoked_by_user_id: DIRECTOR }],
    [table, `${table}_revoke_reason_check`, { revoke_reason: "Leaked" }],
    [table, `${table}_revoke_reason_check`, { ...REVOKED, revoke_reason: "" }],
    [table, `${table}_revoke_reason_check`, { ...REVOKED, revoke_reason: "x".repeat(401) }],
    [table, `${table}_version_check`, { version: 0 }],
    [table, `${table}_revoked_at_check`, { ...REVOKED, revoked_at: "2026-12-28 03:00:00" }],
    [table, `${table}_created_at_check`, { created_at: "2026-12-27T03:00:00+00:00" }],
    [table, `${table}_updated_at_check`, { updated_at: "2026-12-27T03:00Z" }],
  ];
}

function jsonListCases(table: IntegrationTable, column: string): [IntegrationTable, string, Row][] {
  return ["", "[]", "{}", "null", '"tasks:read"', "tasks:read", '["tasks:read"', `["${"x".repeat(1_021)}"]`].map(
    (value) => [table, `${table}_${column}_check`, { [column]: value }],
  );
}

function repoNameCases(table: IntegrationTable): [IntegrationTable, string, Row][] {
  return [
    [table, `${table}_repo_full_name_lower_check`, { repo_full_name: "Example-Org/example-repo" }],
    ...[
      "",
      "example-repo",
      "/example-repo",
      "example-org/",
      "example-org/example-repo/pulls",
      "example org/example-repo",
      "example-org/example-repo?tab=code",
      "https://github.com/example-org",
      "../..",
      "./example-repo",
      "../example-repo",
      "example-org/.",
      "example-org/..",
      "-example-org/example-repo",
      "_example-org/example-repo",
      `${"o".repeat(40)}/${"r".repeat(100)}`,
    ].map((repo_full_name): [IntegrationTable, string, Row] => [
      table,
      `${table}_repo_full_name_check`,
      { repo_full_name },
    ]),
  ];
}

/**
 * Per timestamp column, a row whose value SQLite cannot parse: `strftime()` is
 * NULL for it, and a CHECK that is NULL passes, so `=` instead of `IS` would
 * store it. `expires_at` needs text that also sorts inside the allowed expiry.
 */
const UNPARSEABLE_TIMESTAMPS: Record<IntegrationTable, Record<string, Row>> = {
  personal_access_token: {
    expires_at: { expires_at: "2027-01-99T00:00:00Z" },
    last_used_at: { last_used_at: "not-a-timestamp" },
    revoked_at: { ...REVOKED, revoked_at: "not-a-timestamp" },
    created_at: { created_at: "not-a-timestamp" },
    updated_at: { updated_at: "not-a-timestamp" },
  },
  github_repo_mapping: {
    revoked_at: { ...REVOKED, revoked_at: "not-a-timestamp" },
    created_at: { created_at: "not-a-timestamp" },
    updated_at: { updated_at: "not-a-timestamp" },
  },
  integration_receipt: { created_at: { created_at: "not-a-timestamp" } },
  task_evidence_provenance: {
    source_updated_at: { source_updated_at: "not-a-timestamp" },
    accepted_at: { accepted_at: "not-a-timestamp", accepted_by_user_id: DIRECTOR },
    created_at: { created_at: "not-a-timestamp" },
  },
};

const CHECK_CASES: [IntegrationTable, string, Row][] = [
  ...INTEGRATION_TABLES.flatMap((table) =>
    Object.entries(UNPARSEABLE_TIMESTAMPS[table]).map(([column, row]): [IntegrationTable, string, Row] => [
      table,
      `${table}_${column}_check`,
      row,
    ]),
  ),
  ["personal_access_token", "personal_access_token_token_hash_check", { token_hash: "a".repeat(63) }],
  ["personal_access_token", "personal_access_token_token_hash_check", { token_hash: "a".repeat(65) }],
  ["personal_access_token", "personal_access_token_token_hash_check", { token_hash: "A".repeat(64) }],
  ["personal_access_token", "personal_access_token_token_hash_check", { token_hash: `${"a".repeat(63)}g` }],
  // A plaintext token is 47 characters: neither the hash nor the prefix column takes one.
  ["personal_access_token", "personal_access_token_token_hash_check", { token_hash: `dtp_${"A".repeat(43)}` }],
  ["personal_access_token", "personal_access_token_token_prefix_check", { token_prefix: `dtp_${"A".repeat(43)}` }],
  ["personal_access_token", "personal_access_token_token_prefix_check", { token_prefix: "dtp_1234567" }],
  ["personal_access_token", "personal_access_token_token_prefix_check", { token_prefix: "dtp_123456789" }],
  ["personal_access_token", "personal_access_token_token_prefix_check", { token_prefix: "ghp_12345678" }],
  ["personal_access_token", "personal_access_token_token_prefix_check", { token_prefix: "dtp_1234567+" }],
  ["personal_access_token", "personal_access_token_label_check", { label: "" }],
  ["personal_access_token", "personal_access_token_label_check", { label: "x".repeat(81) }],
  ["personal_access_token", "personal_access_token_transport_scope_check", { transport_scope: "web" }],
  ["personal_access_token", "personal_access_token_transport_scope_check", { transport_scope: "" }],
  ...jsonListCases("personal_access_token", "scopes_json"),
  ...revocationCases("personal_access_token"),
  ["personal_access_token", "personal_access_token_expiry_check", { expires_at: CREATED_AT }],
  ["personal_access_token", "personal_access_token_expiry_check", { expires_at: "2026-12-26T03:00:00Z" }],
  // One day, less five minutes of clock difference and one second.
  ["personal_access_token", "personal_access_token_expiry_check", { expires_at: "2026-12-28T02:54:59Z" }],
  // 90 days, five minutes of clock difference and one second.
  ["personal_access_token", "personal_access_token_expiry_check", { expires_at: "2027-03-27T03:05:01Z" }],
  ["personal_access_token", "personal_access_token_expiry_check", { expires_at: "9999-12-31T23:59:59Z" }],
  ["personal_access_token", "personal_access_token_expiry_check", { expires_at: "never" }],
  ["personal_access_token", "personal_access_token_expires_at_check", { expires_at: "2027-01-26T03:00:00.000Z" }],
  ["personal_access_token", "personal_access_token_last_used_at_check", { last_used_at: "2026-12-27 04:00:00" }],

  ...repoNameCases("github_repo_mapping"),
  ...jsonListCases("github_repo_mapping", "allowed_events_json"),
  ...revocationCases("github_repo_mapping"),

  ["integration_receipt", "integration_receipt_provider_check", { provider: "gitlab" }],
  ["integration_receipt", "integration_receipt_delivery_id_check", { delivery_id: "" }],
  ["integration_receipt", "integration_receipt_delivery_id_check", { delivery_id: "x".repeat(129) }],
  ["integration_receipt", "integration_receipt_event_type_check", { event_type: "" }],
  ["integration_receipt", "integration_receipt_event_type_check", { event_type: "x".repeat(65) }],
  ["integration_receipt", "integration_receipt_event_type_check", { event_type: "Pull_Request" }],
  ["integration_receipt", "integration_receipt_event_type_check", { event_type: "pull-request" }],
  ["integration_receipt", "integration_receipt_outcome_check", { outcome: "accepted" }],
  ["integration_receipt", "integration_receipt_attached_count_check", { attached_count: 0 }],
  ["integration_receipt", "integration_receipt_attached_count_check", { attached_count: GITHUB_EVIDENCE_TASKS_MAX + 1 }],
  ["integration_receipt", "integration_receipt_attached_count_check", { outcome: "ignored", attached_count: 1 }],
  ["integration_receipt", "integration_receipt_attached_count_check", { outcome: "ignored", attached_count: -1 }],
  ["integration_receipt", "integration_receipt_created_at_check", { created_at: "2026-12-27" }],

  ["task_evidence_provenance", "task_evidence_provenance_provider_check", { provider: "gitlab" }],
  ...repoNameCases("task_evidence_provenance"),
  ["task_evidence_provenance", "task_evidence_provenance_event_type_check", { event_type: "push" }],
  ...["", "42", "pr:", "pr:0", "pr:042", "pr:42a", "pr:-1", "PR:42", "check:42", `pr:${"1".repeat(23)}`].map(
    (external_id): [IntegrationTable, string, Row] => [
      "task_evidence_provenance",
      "task_evidence_provenance_external_id_check",
      { external_id },
    ],
  ),
  ["task_evidence_provenance", "task_evidence_provenance_external_id_check", { ...CHECK_RUN, external_id: "pr:42" }],
  ["task_evidence_provenance", "task_evidence_provenance_external_id_check", { ...CHECK_RUN, external_id: "check:0" }],
  ["task_evidence_provenance", "task_evidence_provenance_external_id_check", { ...CHECK_RUN, external_id: "check:9x" }],
  ["task_evidence_provenance", "task_evidence_provenance_head_sha_check", { head_sha: "c".repeat(39) }],
  ["task_evidence_provenance", "task_evidence_provenance_head_sha_check", { head_sha: "c".repeat(41) }],
  ["task_evidence_provenance", "task_evidence_provenance_head_sha_check", { head_sha: "c".repeat(63) }],
  ["task_evidence_provenance", "task_evidence_provenance_head_sha_check", { head_sha: "c".repeat(65) }],
  ["task_evidence_provenance", "task_evidence_provenance_head_sha_check", { head_sha: "C".repeat(40) }],
  ["task_evidence_provenance", "task_evidence_provenance_head_sha_check", { head_sha: "g".repeat(40) }],
  ["task_evidence_provenance", "task_evidence_provenance_head_sha_check", { head_sha: `${"c".repeat(63)}g` }],
  ["task_evidence_provenance", "task_evidence_provenance_source_actor_check", { source_actor: "" }],
  ["task_evidence_provenance", "task_evidence_provenance_source_actor_check", { source_actor: "x".repeat(101) }],
  ["task_evidence_provenance", "task_evidence_provenance_source_state_check", { source_state: "reopened" }],
  ["task_evidence_provenance", "task_evidence_provenance_event_state_check", { source_state: "passed" }],
  ["task_evidence_provenance", "task_evidence_provenance_event_state_check", { ...CHECK_RUN, source_state: "merged" }],
  ["task_evidence_provenance", "task_evidence_provenance_delivery_id_check", { delivery_id: "" }],
  ["task_evidence_provenance", "task_evidence_provenance_delivery_id_check", { delivery_id: "x".repeat(129) }],
  ["task_evidence_provenance", "task_evidence_provenance_acceptance_check", { accepted_at: REVOKED_AT }],
  ["task_evidence_provenance", "task_evidence_provenance_acceptance_check", { accepted_by_user_id: DIRECTOR }],
  [
    "task_evidence_provenance",
    "task_evidence_provenance_source_updated_at_check",
    { source_updated_at: "2026-12-27T09:59:00+07:00" },
  ],
  [
    "task_evidence_provenance",
    "task_evidence_provenance_accepted_at_check",
    { accepted_at: "2026-12-28", accepted_by_user_id: DIRECTOR },
  ],
  ["task_evidence_provenance", "task_evidence_provenance_created_at_check", { created_at: "2026-12-27 03:00:00" }],
];

describe("0008 column checks", () => {
  it.each(CHECK_CASES)("rejects a %s row through %s: %j", async (table, constraint, overrides) => {
    if (table === "integration_receipt") {
      await insertRow("github_repo_mapping");
    }
    await expect(insertRow(table, overrides)).rejects.toThrow(new RegExp(`CHECK constraint failed: ${constraint}\\b`));
    expect(await countRows(table)).toBe(0);
  });

  it("probes every CHECK the migration declares", async () => {
    const declared = (
      await Promise.all(
        INTEGRATION_TABLES.map((table) =>
          readRows<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table),
        ),
      )
    )
      .flat()
      .flatMap(({ sql }) => [...sql.matchAll(/CONSTRAINT "(\w+)" CHECK/g)].map((match) => match[1] ?? ""));
    expect([...new Set(CHECK_CASES.map(([, constraint]) => constraint))].sort()).toEqual(declared.sort());
  });

  it("probes every timestamp column with text SQLite cannot parse", async () => {
    const columns = await forEachTable(async (table) =>
      (await readRows<{ name: string }>("SELECT name FROM pragma_table_info(?) WHERE name GLOB '*_at'", table))
        .map(({ name }) => name)
        .sort(),
    );
    for (const table of INTEGRATION_TABLES) {
      expect([table, Object.keys(UNPARSEABLE_TIMESTAMPS[table]).sort()]).toEqual([table, columns[table]]);
    }
  });

  it("accepts every token transport, both ends of the expiry and a revocation with or without a reason", async () => {
    const accepted: Row[] = [
      ...PAT_TRANSPORT_SCOPES.map((transport_scope): Row => ({ transport_scope })),
      { scopes_json: JSON.stringify(PAT_SCOPES), label: "x".repeat(80) },
      { scopes_json: `["${"x".repeat(1_020)}"]` },
      { expires_at: "2026-12-28T02:55:00Z" },
      { expires_at: "2027-03-27T03:05:00Z", last_used_at: REVOKED_AT },
      { ...REVOKED },
      { ...REVOKED, revoke_reason: "x".repeat(400) },
    ];
    for (const [index, overrides] of accepted.entries()) {
      await insertRow("personal_access_token", {
        id: `token-${index}`,
        token_hash: String(index).repeat(64),
        ...overrides,
      });
    }
    expect(await countRows("personal_access_token")).toBe(accepted.length);
  });

  it("stores every repository name the request contract accepts", async () => {
    const typed = [
      "a/b",
      " Example-Org/Example.Repo_1 ",
      "octo_example/.github",
      `${"O".repeat(39)}/${"r".repeat(100)}`,
    ];
    for (const [index, name] of typed.entries()) {
      await insertRow("github_repo_mapping", {
        id: `mapping-${index}`,
        repo_full_name: githubRepoFullNameInputSchema.parse(name),
      });
    }
    expect(await readRows("SELECT repo_full_name FROM github_repo_mapping ORDER BY id")).toEqual([
      { repo_full_name: "a/b" },
      { repo_full_name: "example-org/example.repo_1" },
      { repo_full_name: "octo_example/.github" },
      { repo_full_name: `${"o".repeat(39)}/${"r".repeat(100)}` },
    ]);
  });

  it("accepts every receipt outcome and the largest attached count", async () => {
    await insertRow("github_repo_mapping");
    for (const outcome of INTEGRATION_RECEIPT_OUTCOMES) {
      await insertRow("integration_receipt", {
        id: `receipt-${outcome}`,
        delivery_id: outcome,
        outcome,
        attached_count: outcome === "attached" ? GITHUB_EVIDENCE_TASKS_MAX : 0,
      });
    }
    await insertRow("integration_receipt", {
      id: "receipt-longest",
      delivery_id: "x".repeat(128),
      event_type: "x".repeat(64),
    });
    expect(await countRows("integration_receipt")).toBe(INTEGRATION_RECEIPT_OUTCOMES.length + 1);
  });

  it("accepts the 12 source states with their own event, and a person's acceptance", async () => {
    const pullRequestStates: readonly string[] = GITHUB_PULL_REQUEST_STATES;
    const accepted: Row[] = [
      ...EVIDENCE_SOURCE_STATES.map((source_state): Row =>
        pullRequestStates.includes(source_state) ? { source_state } : { ...CHECK_RUN, source_state },
      ),
      { external_id: `pr:${"9".repeat(19)}`, head_sha: null, source_actor: "x".repeat(100) },
      { ...CHECK_RUN, external_id: `check:${"9".repeat(19)}`, head_sha: "e".repeat(64), delivery_id: "x".repeat(128) },
      { external_id: "pr:43", accepted_at: REVOKED_AT, accepted_by_user_id: DIRECTOR },
    ];
    expect(EVIDENCE_SOURCE_STATES).toHaveLength(12);
    await env.DB.batch(accepted.map((_row, index) => evidenceStatement(`source-${index}`)));
    for (const [index, overrides] of accepted.entries()) {
      await insertRow("task_evidence_provenance", {
        id: `provenance-${index}`,
        task_evidence_id: `source-${index}`,
        ...overrides,
      });
    }
    expect(await countRows("task_evidence_provenance")).toBe(accepted.length);
  });
});
