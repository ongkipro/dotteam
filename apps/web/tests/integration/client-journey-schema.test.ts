import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  CLIENT_JOURNEY_TABLES_CHILD_FIRST,
  resetClientJourneyTables,
} from "../helpers/db-client-journey-reset";
import { resetCoordinationTables } from "../helpers/db-coordination-reset";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetExecutionTables } from "../helpers/db-execution-reset";

// TASK-096 domain schema v4 (0007_domain_schema_v4.sql): the client-journey,
// publication and share-link tables, the `project` archive stamp and the
// rebuilt `project_lifecycle_event` leaf reject every invalid row through a
// named CHECK, UNIQUE or FOREIGN KEY constraint, independent of the service
// and guard layers above them (`B04-L1-02`), and the publication pointer is a
// deferred foreign key checked at the batch COMMIT (`B04-L1-15`).

type Row = Record<string, string | number | null>;

const OWNER = "user-owner";
const DIRECTOR = "user-director";
const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const PUBLISHED_AT = "2026-12-21T03:00:00Z";

type ClientJourneyTable = (typeof CLIENT_JOURNEY_TABLES_CHILD_FIRST)[number];
const CLIENT_JOURNEY_TABLES = [...CLIENT_JOURNEY_TABLES_CHILD_FIRST];
const GUARDED_ROOT_TABLES = ["client_journey", "share_link"] as const;

/** A valid row per table; a test overrides only the columns it probes. */
const VALID_ROWS: Record<ClientJourneyTable, Row> = {
  client_journey: {
    id: "journey-1",
    project_id: "project-1",
    draft_json: '{"headline":"Launch"}',
    created_by_user_id: DIRECTOR,
  },
  client_publication: {
    id: "publication-1",
    project_id: "project-1",
    pub_version: 1,
    payload_json: '{"schemaVersion":1}',
    content_hash: HASH_A,
    source_versions_json: '{"project":3}',
    published_by_user_id: DIRECTOR,
    published_at: PUBLISHED_AT,
  },
  client_publication_asset: {
    id: "asset-1",
    publication_id: "publication-1",
    project_id: "project-1",
    public_id: "AbCdEfGhIjKlMnOp_-12",
    kind: "image",
    file_revision_id: "revision-1",
  },
  client_publication_withdrawal: {
    id: "withdrawal-1",
    publication_id: "publication-1",
    project_id: "project-1",
    reason: "Wrong figures",
    withdrawn_by_user_id: DIRECTOR,
  },
  client_asset_withdrawal: {
    id: "asset-withdrawal-1",
    asset_id: "asset-1",
    project_id: "project-1",
    reason: "Superseded artwork",
    withdrawn_by_user_id: DIRECTOR,
  },
  client_external_approval: {
    id: "approval-1",
    publication_id: "publication-1",
    project_id: "project-1",
    approver_name: "Synthetic Client",
    channel: "whatsapp",
    evidence_reference: "Chat message 2026-12-22 10:04 WIB",
    approved_on_date: "2026-12-22",
    recorded_by_user_id: DIRECTOR,
  },
  share_link: {
    id: "link-1",
    project_id: "project-1",
    token_hash: HASH_A,
    label: "Client team",
    created_by_user_id: DIRECTOR,
  },
};

/** Parents first: what each table's valid row needs. */
const PREREQUISITES: Partial<Record<ClientJourneyTable, readonly ClientJourneyTable[]>> = {
  client_publication_asset: ["client_publication"],
  client_publication_withdrawal: ["client_publication"],
  client_asset_withdrawal: ["client_publication", "client_publication_asset"],
  client_external_approval: ["client_publication"],
};

function insertStatement(table: string, values: Row) {
  const names = Object.keys(values);
  return env.DB.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).bind(...Object.values(values));
}

function insertRow(table: ClientJourneyTable, overrides: Row = {}) {
  return insertStatement(table, { ...VALID_ROWS[table], ...overrides }).run();
}

async function insertWithPrerequisites(table: ClientJourneyTable): Promise<void> {
  for (const parent of PREREQUISITES[table] ?? []) {
    await insertRow(parent);
  }
}

async function countRows(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`).first<{ value: number }>();
  return row?.value ?? 0;
}

async function readRow(sql: string): Promise<Record<string, unknown> | null> {
  return env.DB.prepare(sql).first<Record<string, unknown>>();
}

async function listIndexes(table: string): Promise<{ name: string; unique: number; partial: number }[]> {
  const { results } = await env.DB.prepare(
    "SELECT name, \"unique\", partial FROM pragma_index_list(?) WHERE origin = 'c' ORDER BY name",
  )
    .bind(table)
    .all<{ name: string; unique: number; partial: number }>();
  return results;
}

async function indexColumns(index: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
    .bind(index)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

async function listForeignKeys(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT \"from\", \"table\", \"to\" FROM pragma_foreign_key_list(?) ORDER BY \"from\"",
  )
    .bind(table)
    .all<{ from: string; table: string; to: string }>();
  return results.map((row) => `${row.from} -> ${row.table}.${row.to}`);
}

async function primaryKey(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk")
    .bind(table)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

async function tableSql(table: string): Promise<string> {
  const row = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .bind(table)
    .first<{ sql: string }>();
  return row?.sql ?? "";
}

async function resetFileTables(): Promise<void> {
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}

async function seedWorkspace(): Promise<void> {
  await env.DB.batch([
    ...[OWNER, DIRECTOR].map((userId) =>
      env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(
        userId,
        `Synthetic ${userId}`,
        `${userId}@dotteam.test`,
      ),
    ),
    ...["project-1", "project-2"].map((projectId) =>
      env.DB.prepare(
        "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
      ).bind(projectId, `Synthetic ${projectId}`, `synthetic ${projectId}`, OWNER, OWNER),
    ),
    env.DB.prepare(
      `INSERT INTO upload_reservation
         (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
       VALUES ('revision-1', 'create', 'file-1', 'files/file-1/revision-1', 'cover.png', 1024, 'attached', ?)`,
    ).bind(DIRECTOR),
    env.DB.prepare("INSERT INTO file_object (id, created_by_user_id) VALUES ('file-1', ?)").bind(DIRECTOR),
    env.DB.prepare(
      `INSERT INTO file_revision
         (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
       VALUES ('revision-1', 'file-1', 1, 'files/file-1/revision-1', 'cover.png', 'image/png', 1024, ?, ?)`,
    ).bind(HASH_A, DIRECTOR),
  ]);
}

beforeEach(async () => {
  await resetClientJourneyTables();
  await resetCoordinationTables();
  await resetExecutionTables();
  await resetFileTables();
  await resetDomainTables();
  await seedWorkspace();
});

describe("0007 client-journey tables, keys and indexes", () => {
  it("declares the TASK-096 indexes", async () => {
    const indexes: Record<string, { name: string; unique: number; partial: number }[]> = {};
    for (const table of CLIENT_JOURNEY_TABLES) {
      indexes[table] = await listIndexes(table);
    }
    expect(indexes).toEqual({
      client_external_approval: [
        { name: "client_external_approval_publication_id_created_at_idx", unique: 0, partial: 0 },
      ],
      client_asset_withdrawal: [
        { name: "client_asset_withdrawal_asset_id_uq", unique: 1, partial: 0 },
        { name: "client_asset_withdrawal_project_id_idx", unique: 0, partial: 0 },
      ],
      client_publication_withdrawal: [
        { name: "client_publication_withdrawal_project_id_idx", unique: 0, partial: 0 },
        { name: "client_publication_withdrawal_publication_id_uq", unique: 1, partial: 0 },
      ],
      share_link: [
        { name: "share_link_last_mutation_id_idx", unique: 0, partial: 0 },
        { name: "share_link_project_id_status_idx", unique: 0, partial: 0 },
        { name: "share_link_token_hash_uq", unique: 1, partial: 0 },
      ],
      client_publication_asset: [
        { name: "client_publication_asset_file_revision_id_idx", unique: 0, partial: 0 },
        { name: "client_publication_asset_publication_id_public_id_uq", unique: 1, partial: 0 },
      ],
      client_journey: [
        { name: "client_journey_last_mutation_id_idx", unique: 0, partial: 0 },
        { name: "client_journey_project_id_uq", unique: 1, partial: 0 },
      ],
      client_publication: [{ name: "client_publication_project_id_pub_version_uq", unique: 1, partial: 0 }],
    });
    expect(await indexColumns("share_link_project_id_status_idx")).toEqual(["project_id", "status"]);
    expect(await indexColumns("client_publication_project_id_pub_version_uq")).toEqual(["project_id", "pub_version"]);
    expect(await indexColumns("client_publication_asset_publication_id_public_id_uq")).toEqual([
      "publication_id",
      "public_id",
    ]);
  });

  it("declares a foreign key on every reference column", async () => {
    const foreignKeys: Record<string, string[]> = {};
    for (const table of [...CLIENT_JOURNEY_TABLES, "project"]) {
      foreignKeys[table] = await listForeignKeys(table);
    }
    expect(foreignKeys).toEqual({
      client_external_approval: [
        "asset_id -> client_publication_asset.id",
        "project_id -> project.id",
        "publication_id -> client_publication.id",
        "recorded_by_user_id -> user.id",
      ],
      client_asset_withdrawal: [
        "asset_id -> client_publication_asset.id",
        "project_id -> project.id",
        "withdrawn_by_user_id -> user.id",
      ],
      client_publication_withdrawal: [
        "project_id -> project.id",
        "publication_id -> client_publication.id",
        "withdrawn_by_user_id -> user.id",
      ],
      share_link: [
        "created_by_user_id -> user.id",
        "pinned_publication_id -> client_publication.id",
        "project_id -> project.id",
        "revoked_by_user_id -> user.id",
      ],
      client_publication_asset: [
        "file_revision_id -> file_revision.id",
        "project_id -> project.id",
        "publication_id -> client_publication.id",
      ],
      client_journey: [
        "created_by_user_id -> user.id",
        "current_publication_id -> client_publication.id",
        "project_id -> project.id",
      ],
      client_publication: [
        "previous_publication_id -> client_publication.id",
        "project_id -> project.id",
        "published_by_user_id -> user.id",
      ],
      project: [
        "archived_by_user_id -> user.id",
        "client_id -> client.id",
        "created_by_user_id -> user.id",
        "owner_user_id -> user.id",
      ],
    });
  });

  it("keeps the publication pointer DEFERRABLE INITIALLY DEFERRED and every other key immediate", async () => {
    const journeySql = await tableSql("client_journey");
    expect(journeySql).toMatch(
      /FOREIGN KEY \(`current_publication_id`\) REFERENCES `client_publication`\(`id`\)[^,]*DEFERRABLE INITIALLY DEFERRED/,
    );
    expect(journeySql.match(/DEFERRABLE/g)).toHaveLength(1);
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%DEFERRABLE%' ORDER BY name",
    ).all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual(["client_journey"]);
  });

  it("gives every guarded root a primary key id, version 1, an indexed empty last_mutation_id and UTC timestamps", async () => {
    await insertRow("client_journey");
    await insertRow("share_link");
    for (const table of GUARDED_ROOT_TABLES) {
      expect(await primaryKey(table)).toEqual(["id"]);
      expect(await indexColumns(`${table}_last_mutation_id_idx`)).toEqual(["last_mutation_id"]);
      const row = await readRow(`SELECT version, last_mutation_id, created_at, updated_at FROM ${table}`);
      expect(row).toMatchObject({ version: 1, last_mutation_id: null });
      expect(row?.created_at).toMatch(UTC_ISO_SECOND);
      expect(row?.updated_at).toMatch(UTC_ISO_SECOND);
      await expect(env.DB.prepare(`UPDATE ${table} SET version = 0`).run()).rejects.toThrow(
        new RegExp(`CHECK constraint failed: ${table}_version_check`),
      );
    }
  });

  it("has no org_id column and applies the column defaults", async () => {
    for (const table of CLIENT_JOURNEY_TABLES) {
      const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info(?)").bind(table).all<{ name: string }>();
      expect(results.map((row) => row.name)).not.toContain("org_id");
    }
    await insertRow("client_journey");
    await insertRow("share_link");
    expect(await readRow("SELECT current_publication_id, last_published_at FROM client_journey")).toEqual({
      current_publication_id: null,
      last_published_at: null,
    });
    expect(
      await readRow(
        "SELECT status, expires_at, final_handover, pinned_publication_id, revoked_at, revoked_by_user_id, revoke_reason FROM share_link",
      ),
    ).toEqual({
      status: "active",
      expires_at: null,
      final_handover: 0,
      pinned_publication_id: null,
      revoked_at: null,
      revoked_by_user_id: null,
      revoke_reason: null,
    });
    expect(await readRow("SELECT archived_at, archived_by_user_id FROM project WHERE id = 'project-1'")).toEqual({
      archived_at: null,
      archived_by_user_id: null,
    });
  });
});

describe("B04-L1-15 deferred publication pointer", () => {
  beforeEach(async () => {
    await insertRow("client_journey");
  });

  function pointAt(publicationId: string) {
    return env.DB.prepare(
      "UPDATE client_journey SET current_publication_id = ?, last_published_at = ?, version = version + 1 WHERE id = 'journey-1'",
    ).bind(publicationId, PUBLISHED_AT);
  }

  it("commits one batch that points at a new publication before inserting it", async () => {
    // Foreign keys are enforced inside this very kind of batch: an immediate key
    // (a link pinned to a publication inserted later in the batch) fails it.
    await expect(
      env.DB.batch([
        insertStatement("share_link", {
          ...VALID_ROWS.share_link,
          final_handover: 1,
          pinned_publication_id: "publication-1",
          expires_at: "2027-01-20T03:00:00Z",
        }),
        insertStatement("client_publication", VALID_ROWS.client_publication),
      ]),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    expect(await countRows("client_publication")).toBe(0);

    await env.DB.batch([pointAt("publication-1"), insertStatement("client_publication", VALID_ROWS.client_publication)]);
    expect(await readRow("SELECT current_publication_id, last_published_at, version FROM client_journey")).toEqual({
      current_publication_id: "publication-1",
      last_published_at: PUBLISHED_AT,
      version: 2,
    });
    expect(await countRows("client_publication")).toBe(1);
    expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });

  it("rolls the whole batch back when the pointer names an absent publication", async () => {
    // Local workerd reports a COMMIT-time foreign-key failure as an opaque
    // internal error, so only the rejection and the rollback are asserted.
    await expect(
      env.DB.batch([pointAt("publication-missing"), insertStatement("client_publication", VALID_ROWS.client_publication)]),
    ).rejects.toThrow();
    expect(await readRow("SELECT current_publication_id, last_published_at, version FROM client_journey")).toEqual({
      current_publication_id: null,
      last_published_at: null,
      version: 1,
    });
    expect(await countRows("client_publication")).toBe(0);
  });
});

describe("TASK-096 named rejections", () => {
  it("allows one client journey per project", async () => {
    await insertRow("client_journey");
    await expect(insertRow("client_journey", { id: "journey-2" })).rejects.toThrow(
      /UNIQUE constraint failed: client_journey\.project_id/,
    );
    await insertRow("client_journey", { id: "journey-2", project_id: "project-2" });
    expect(await countRows("client_journey")).toBe(2);
  });

  it("keeps publication versions unique per project and immutable history ordered", async () => {
    await insertRow("client_publication");
    await expect(insertRow("client_publication", { id: "publication-dup" })).rejects.toThrow(
      /UNIQUE constraint failed: client_publication\.project_id, client_publication\.pub_version/,
    );
    await insertRow("client_publication", { id: "publication-2", pub_version: 2, previous_publication_id: "publication-1" });
    await insertRow("client_publication", { id: "publication-other", project_id: "project-2" });
    // An unchanged re-publish is a new version with the same content hash.
    await insertRow("client_publication", { id: "publication-3", pub_version: 3, content_hash: HASH_A });
    expect(await countRows("client_publication")).toBe(4);
  });

  it("allows one withdrawal per publication and per deliverable", async () => {
    await insertRow("client_publication");
    await insertRow("client_publication_asset");
    await insertRow("client_publication_withdrawal");
    await expect(insertRow("client_publication_withdrawal", { id: "withdrawal-2" })).rejects.toThrow(
      /UNIQUE constraint failed: client_publication_withdrawal\.publication_id/,
    );
    await insertRow("client_asset_withdrawal");
    await expect(insertRow("client_asset_withdrawal", { id: "asset-withdrawal-2" })).rejects.toThrow(
      /UNIQUE constraint failed: client_asset_withdrawal\.asset_id/,
    );
  });

  it("keeps public deliverable ids unique inside a publication only", async () => {
    await insertRow("client_publication");
    await insertRow("client_publication", { id: "publication-2", pub_version: 2 });
    await insertRow("client_publication_asset");
    await expect(insertRow("client_publication_asset", { id: "asset-dup" })).rejects.toThrow(
      /UNIQUE constraint failed: client_publication_asset\.publication_id, client_publication_asset\.public_id/,
    );
    // The same deliverable keeps its public id in the next version.
    await insertRow("client_publication_asset", { id: "asset-v2", publication_id: "publication-2" });
    expect(await countRows("client_publication_asset")).toBe(2);
  });

  it("keeps share-link token hashes unique", async () => {
    await insertRow("share_link");
    await expect(insertRow("share_link", { id: "link-2" })).rejects.toThrow(
      /UNIQUE constraint failed: share_link\.token_hash/,
    );
    await insertRow("share_link", { id: "link-2", token_hash: HASH_B });
    expect(await countRows("share_link")).toBe(2);
  });

  it("rejects rows whose parent does not exist (deliberate FOREIGN KEY rejection)", async () => {
    await expect(insertRow("client_journey", { project_id: "project-missing" })).rejects.toThrow(/FOREIGN KEY constraint failed/);
    await insertRow("client_publication");
    await expect(insertRow("client_publication_asset", { file_revision_id: "revision-missing" })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(insertRow("share_link", { pinned_publication_id: "publication-missing", final_handover: 1, expires_at: PUBLISHED_AT })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(
      env.DB.prepare("UPDATE project SET archived_at = ?, archived_by_user_id = 'user-missing' WHERE id = 'project-1'")
        .bind(PUBLISHED_AT)
        .run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
  });

  it("stamps a project archive with both columns or neither", async () => {
    for (const assignment of [
      ["archived_at = ?", PUBLISHED_AT],
      ["archived_by_user_id = ?", DIRECTOR],
    ] as const) {
      await expect(
        env.DB.prepare(`UPDATE project SET ${assignment[0]} WHERE id = 'project-1'`).bind(assignment[1]).run(),
      ).rejects.toThrow(/CHECK constraint failed: project_archive_stamp_check/);
    }
    await expect(
      env.DB.prepare("UPDATE project SET archived_at = '2026-12-21 03:00:00', archived_by_user_id = ? WHERE id = 'project-1'")
        .bind(DIRECTOR)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed: project_archived_at_check/);
    await env.DB.prepare("UPDATE project SET archived_at = ?, archived_by_user_id = ? WHERE id = 'project-1'")
      .bind(PUBLISHED_AT, DIRECTOR)
      .run();
    await env.DB.prepare("UPDATE project SET archived_at = NULL, archived_by_user_id = NULL WHERE id = 'project-1'").run();
    expect(await readRow("SELECT archived_at, archived_by_user_id FROM project WHERE id = 'project-1'")).toEqual({
      archived_at: null,
      archived_by_user_id: null,
    });
  });

  it("refuses a completed lifecycle event without accepted deliverables and accepted deliverables off completion", async () => {
    const event = (overrides: Row) =>
      insertStatement("project_lifecycle_event", {
        id: "lifecycle-1",
        project_id: "project-1",
        actor_user_id: DIRECTOR,
        from_lifecycle: "active",
        to_lifecycle: "completed",
        ...overrides,
      }).run();
    await expect(event({})).rejects.toThrow(/CHECK constraint failed: project_lifecycle_event_deliverables_accepted_check/);
    await expect(event({ deliverables_accepted: 0 })).rejects.toThrow(
      /CHECK constraint failed: project_lifecycle_event_deliverables_accepted_check/,
    );
    await expect(event({ to_lifecycle: "canceled", reason: "Client stopped", deliverables_accepted: 1 })).rejects.toThrow(
      /CHECK constraint failed: project_lifecycle_event_deliverables_accepted_check/,
    );
    await event({ deliverables_accepted: 1 });
    await event({ id: "lifecycle-2", to_lifecycle: "canceled", reason: "Client stopped" });
    expect(await countRows("project_lifecycle_event")).toBe(2);
  });
});

describe("TASK-096 column checks", () => {
  const OVER_DRAFT = `{"text":"${"x".repeat(32_768)}"}`;
  const MAX_DRAFT = `{"t":"${"x".repeat(32_768 - 8)}"}`;
  const OVER_PAYLOAD = `{"text":"${"x".repeat(65_536)}"}`;
  it.each<[ClientJourneyTable, string, Row]>([
    ["client_journey", "client_journey_draft_json_check", { draft_json: OVER_DRAFT }],
    ["client_journey", "client_journey_draft_json_check", { draft_json: "{not json" }],
    ["client_journey", "client_journey_version_check", { version: 0 }],
    ["client_journey", "client_journey_last_published_at_check", { last_published_at: "2026-12-21T03:00:00.000Z" }],
    ["client_publication", "client_publication_pub_version_check", { pub_version: 0 }],
    ["client_publication", "client_publication_pub_version_check", { pub_version: 1.5 }],
    ["client_publication", "client_publication_payload_json_check", { payload_json: OVER_PAYLOAD }],
    ["client_publication", "client_publication_payload_json_check", { payload_json: "[1," }],
    ["client_publication", "client_publication_content_hash_check", { content_hash: "a".repeat(63) }],
    ["client_publication", "client_publication_content_hash_check", { content_hash: "a".repeat(65) }],
    ["client_publication", "client_publication_content_hash_check", { content_hash: "A".repeat(64) }],
    ["client_publication", "client_publication_content_hash_check", { content_hash: `${"a".repeat(63)}g` }],
    ["client_publication", "client_publication_source_versions_json_check", { source_versions_json: "nope" }],
    ["client_publication", "client_publication_previous_check", { previous_publication_id: "publication-1" }],
    ["client_publication", "client_publication_change_note_check", { change_note: "" }],
    ["client_publication", "client_publication_change_note_check", { change_note: "x".repeat(401) }],
    ["client_publication", "client_publication_published_at_check", { published_at: "2026-12-21" }],
    ["client_publication_asset", "client_publication_asset_kind_check", { kind: "video" }],
    ["client_publication_asset", "client_publication_asset_file_revision_check", { kind: "link" }],
    ["client_publication_asset", "client_publication_asset_file_revision_check", { kind: "image", file_revision_id: null }],
    ["client_publication_asset", "client_publication_asset_file_revision_check", { kind: "pdf", file_revision_id: null }],
    ["client_publication_asset", "client_publication_asset_public_id_check", { public_id: "short" }],
    ["client_publication_asset", "client_publication_asset_public_id_check", { public_id: "x".repeat(65) }],
    ["client_publication_asset", "client_publication_asset_public_id_check", { public_id: "has spaces in the id!" }],
    ["client_publication_asset", "client_publication_asset_public_id_check", { public_id: "slash/in/the/public/id" }],
    ["client_publication_withdrawal", "client_publication_withdrawal_reason_check", { reason: "" }],
    ["client_publication_withdrawal", "client_publication_withdrawal_reason_check", { reason: "x".repeat(401) }],
    ["client_asset_withdrawal", "client_asset_withdrawal_reason_check", { reason: "" }],
    ["client_asset_withdrawal", "client_asset_withdrawal_reason_check", { reason: "x".repeat(401) }],
    ["client_external_approval", "client_external_approval_channel_check", { channel: "sms" }],
    ["client_external_approval", "client_external_approval_approver_name_check", { approver_name: "" }],
    ["client_external_approval", "client_external_approval_approver_name_check", { approver_name: "x".repeat(121) }],
    ["client_external_approval", "client_external_approval_evidence_reference_check", { evidence_reference: "" }],
    ["client_external_approval", "client_external_approval_evidence_reference_check", { evidence_reference: "x".repeat(501) }],
    ["client_external_approval", "client_external_approval_approved_on_date_check", { approved_on_date: "2026-02-30" }],
    ["client_external_approval", "client_external_approval_note_check", { note: "" }],
    ["share_link", "share_link_token_hash_check", { token_hash: "a".repeat(63) }],
    ["share_link", "share_link_token_hash_check", { token_hash: "Z".repeat(64) }],
    ["share_link", "share_link_label_check", { label: "" }],
    ["share_link", "share_link_label_check", { label: "x".repeat(81) }],
    ["share_link", "share_link_status_check", { status: "expired" }],
    ["share_link", "share_link_revocation_check", { status: "revoked" }],
    ["share_link", "share_link_revocation_check", { status: "revoked", revoked_at: PUBLISHED_AT }],
    ["share_link", "share_link_revocation_check", { revoked_at: PUBLISHED_AT, revoked_by_user_id: DIRECTOR }],
    ["share_link", "share_link_revoke_reason_check", { revoke_reason: "Leaked" }],
    [
      "share_link",
      "share_link_revoke_reason_check",
      { status: "revoked", revoked_at: PUBLISHED_AT, revoked_by_user_id: DIRECTOR, revoke_reason: "" },
    ],
    ["share_link", "share_link_final_handover_check", { final_handover: 1, expires_at: "2027-01-20T03:00:00Z" }],
    ["share_link", "share_link_final_handover_check", { final_handover: 2 }],
    ["share_link", "share_link_expires_at_check", { expires_at: "2027-01-20T03:00:00+07:00" }],
  ])("rejects a %s row through %s", async (table, constraint, columns) => {
    await insertWithPrerequisites(table);
    const before = await countRows(table);
    await expect(insertRow(table, columns)).rejects.toThrow(new RegExp(`CHECK constraint failed: ${constraint}\\b`));
    expect(await countRows(table)).toBe(before);
  });

  it("rejects a pointer without a publish time and a Final Handover pin without an expiry", async () => {
    await insertRow("client_publication");
    await expect(insertRow("client_journey", { current_publication_id: "publication-1" })).rejects.toThrow(
      /CHECK constraint failed: client_journey_published_check/,
    );
    await expect(insertRow("share_link", { pinned_publication_id: "publication-1" })).rejects.toThrow(
      /CHECK constraint failed: share_link_final_handover_check/,
    );
    await expect(
      insertRow("share_link", { pinned_publication_id: "publication-1", final_handover: 1 }),
    ).rejects.toThrow(/CHECK constraint failed: share_link_final_handover_check/);
    expect(await countRows("share_link")).toBe(0);
  });

  it("accepts every valid shape and boundary value", async () => {
    await insertRow("client_journey", { draft_json: MAX_DRAFT });
    expect(await readRow("SELECT length(draft_json) AS value FROM client_journey")).toEqual({ value: 32_768 });
    await insertRow("client_publication", { payload_json: `{"t":"${"x".repeat(65_536 - 8)}"}`, change_note: "x".repeat(400) });
    await env.DB.prepare(
      "UPDATE client_journey SET current_publication_id = 'publication-1', last_published_at = ? WHERE id = 'journey-1'",
    )
      .bind(PUBLISHED_AT)
      .run();
    await insertRow("client_publication_asset", { public_id: "x".repeat(16) });
    await insertRow("client_publication_asset", { id: "asset-pdf", kind: "pdf", public_id: "y".repeat(64) });
    await insertRow("client_publication_asset", {
      id: "asset-link",
      kind: "link",
      file_revision_id: null,
      public_id: "Link-deliverable_01",
    });
    await insertRow("client_publication_withdrawal", { reason: "x".repeat(400) });
    await insertRow("client_asset_withdrawal", { reason: "x" });
    await insertRow("client_external_approval", { asset_id: "asset-1", note: "Approved the cover", channel: "other" });
    await insertRow("client_external_approval", { id: "approval-2", channel: "meeting", evidence_reference: "x".repeat(500) });
    await insertRow("share_link", { label: "x".repeat(80), expires_at: "2027-12-21T03:00:00Z" });
    await insertRow("share_link", {
      id: "link-revoked",
      token_hash: HASH_B,
      status: "revoked",
      revoked_at: PUBLISHED_AT,
      revoked_by_user_id: DIRECTOR,
      revoke_reason: "x".repeat(400),
    });
    await insertRow("share_link", {
      id: "link-handover",
      token_hash: "c".repeat(64),
      final_handover: 1,
      pinned_publication_id: "publication-1",
      expires_at: "2027-01-20T03:00:00Z",
    });
    for (const table of CLIENT_JOURNEY_TABLES) {
      expect(await countRows(table)).toBeGreaterThan(0);
    }
    expect(await countRows("share_link")).toBe(3);
    expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });
});
