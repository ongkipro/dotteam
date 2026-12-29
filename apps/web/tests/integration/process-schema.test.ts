import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import {
  NOTIFICATION_KINDS,
  REQUEST_NOTIFICATION_KINDS,
  SCOPE_CHANGE_NOTIFICATION_KINDS,
  WORKFLOW_NOTIFICATION_KINDS,
  WORKFLOW_STEP_NOTIFICATION_KINDS,
  type NotificationKind,
} from "../../src/db/schema";
import { SEED_COUNTED_TABLES, SEED_COUNTS_SQL } from "../../src/lib/dev-seed/seed-counts";
import { countUnreadInboxItems, listInboxItems } from "../../src/lib/inbox/inbox-read";
import { resetCoordinationTables } from "../helpers/db-coordination-reset";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetExecutionTables } from "../helpers/db-execution-reset";
import { PROCESS_TABLES_CHILD_FIRST, resetProcessTables } from "../helpers/db-process-reset";
import {
  DIRECTOR,
  OWNER,
  declaredChecks,
  expectCheckRefusal,
  expectForeignKeyRefusal,
  insertRow,
  insertStatement,
  listForeignKeys,
  listKeys,
  listTables,
  readRows,
  refusedBy,
  seedProcessRows,
  snapshot,
  type CheckCase,
  type Row,
} from "../helpers/db-process-rows";

// TASK-135 migration 0010 as a whole: its modules, the reset helper, the seed
// counts and the eight new kinds of the rebuilt `notification`. The tables of
// each domain are probed in the other `process-schema-*` files, the upgrade of
// a filled database in `process-schema-upgrade`.

const MODULES_OFF = ["clients", "knowledge", "requests", "workflows"].map((id) => ({
  id,
  enabled: 0,
  updated_by_user_id: null,
  version: 1,
  last_mutation_id: null,
}));

function readModules() {
  return readRows("SELECT id, enabled, updated_by_user_id, version, last_mutation_id FROM workspace_module ORDER BY id");
}

beforeEach(seedProcessRows);

describe("0010 as a whole", () => {
  it("has no virtual table", async () => {
    expect(
      await readRows("SELECT name FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL TABLE%' OR sql LIKE '%fts5%'"),
    ).toEqual([]);
  });

  it("never deletes or changes a row through a foreign key", async () => {
    for (const table of PROCESS_TABLES_CHILD_FIRST) {
      expect([
        table,
        await readRows("SELECT DISTINCT on_delete, on_update FROM pragma_foreign_key_list(?)", table),
      ]).toEqual([table, [{ on_delete: "NO ACTION", on_update: "NO ACTION" }]]);
    }
  });

  it("counts every new table in the seed counts, in one row of fewer than 100 columns", async () => {
    expect(SEED_COUNTED_TABLES).toEqual(expect.arrayContaining([...PROCESS_TABLES_CHILD_FIRST]));
    expect(SEED_COUNTED_TABLES.length).toBeLessThan(100);
    const [counts] = await readRows(SEED_COUNTS_SQL);
    expect(Object.keys(counts ?? {})).toEqual([...SEED_COUNTED_TABLES]);
    expect(counts).toMatchObject({ workspace_module: 4, document: 2, workflow_run: 2, intake_item: 2, scope_change: 1 });
  });

  it("empties a database with a row in every new table and leaves the four modules off at version 1", async () => {
    for (const table of PROCESS_TABLES_CHILD_FIRST) {
      await insertRow(table);
    }
    await env.DB.batch([
      insertStatement("notification", {
        ...{ id: "alert-scope", recipient_user_id: OWNER, kind: "scope_change_decided", action_required: 0 },
        ...{ intake_item_id: "intake-2", scope_change_id: "scope-new", actor_user_id: DIRECTOR, dedup_key: "scope" },
      }),
      env.DB.prepare("UPDATE document SET parent_document_id = 'doc-1' WHERE id = 'doc-new'"),
      env.DB.prepare("UPDATE workflow_version_step SET doc_id = 'doc-1'"),
      env.DB.prepare("UPDATE project SET client_id = 'client-1'"),
      env.DB.prepare(`UPDATE workspace_module SET enabled = 1, version = 4, updated_by_user_id = '${OWNER}', last_mutation_id = 'm'`),
      env.DB.prepare("DELETE FROM workspace_module WHERE id = 'requests'"),
    ]);
    const filled = await snapshot();
    expect(PROCESS_TABLES_CHILD_FIRST.filter((table) => filled[table]?.length === 0)).toEqual([]);

    await resetProcessTables();
    expect(await readModules()).toEqual(MODULES_OFF);
    const left = await snapshot();
    expect(PROCESS_TABLES_CHILD_FIRST.filter((table) => left[table]?.length !== 0)).toEqual(["workspace_module"]);

    // The older resets then find nothing that still points at their rows.
    await resetCoordinationTables();
    await resetExecutionTables();
    await env.DB.batch(
      ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    );
    await resetDomainTables();
    const empty = await snapshot();
    expect((await listTables()).filter((table) => empty[table]?.length !== 0)).toEqual(["d1_migrations", "workspace_module"]);
  });
});

type ProcessKind = Exclude<NotificationKind, keyof typeof OLDER_KIND_SOURCES>;

/** The source columns of every kind of 0010, typed so that a new kind must be added here. */
const PROCESS_KIND_SOURCES: Record<ProcessKind, Row> = {
  workflow_step_assigned: { action_required: 1, workflow_run_id: "run-1", workflow_run_step_id: "run-step-1" },
  workflow_step_review_requested: { action_required: 1, workflow_run_id: "run-1", workflow_run_step_id: "run-step-1" },
  workflow_step_returned: { action_required: 1, workflow_run_id: "run-1", workflow_run_step_id: "run-step-1" },
  workflow_run_failed: { action_required: 1, workflow_run_id: "run-1" },
  request_triage_requested: { action_required: 1, intake_item_id: "intake-1" },
  request_decided: { action_required: 0, intake_item_id: "intake-1" },
  scope_change_decision_requested: { action_required: 1, intake_item_id: "intake-1", scope_change_id: "scope-1" },
  scope_change_decided: { action_required: 0, intake_item_id: "intake-1", scope_change_id: "scope-1" },
};
/** The older kinds with the sources that 0009 requires. */
const OLDER_KIND_SOURCES = {
  task_assigned: { action_required: 1, project_id: "project-1", task_id: "task-1" },
  review_requested: { action_required: 1, project_id: "project-1", task_id: "task-1" },
  changes_requested: { action_required: 1, project_id: "project-1", task_id: "task-1" },
  blocker_assigned: { action_required: 1, project_id: "project-1", blocker_id: "blocker-1" },
  handover_offered: { action_required: 1, project_id: "project-1", handover_id: "handover-1" },
  handover_changes_requested: { action_required: 1, project_id: "project-1", handover_id: "handover-1" },
  handover_escalated: { action_required: 1, project_id: "project-1", handover_id: "handover-1" },
  comment_assigned: { action_required: 1, project_id: "project-1", comment_id: "comment-1" },
  mentioned: { action_required: 0, project_id: "project-1", comment_id: "comment-1" },
  task_accepted: { action_required: 0, project_id: "project-1", task_id: "task-1" },
  task_reopened: { action_required: 0, project_id: "project-1", task_id: "task-1" },
  handover_acknowledged: { action_required: 0, project_id: "project-1", handover_id: "handover-1" },
  message_mentioned: { action_required: 0, conversation_id: "room-1", message_id: "message-1" },
  message_replied: { action_required: 0, conversation_id: "room-1", message_id: "message-1" },
} satisfies Partial<Record<NotificationKind, Row>>;

const PROCESS_KINDS = Object.keys(PROCESS_KIND_SOURCES) as ProcessKind[];
/** Every column that names a source, with the CHECK that refuses it on a kind without that source. */
const PROCESS_SOURCES: [column: string, value: string, constraint: string][] = [
  ["workflow_run_id", "run-1", "workflow"],
  ["workflow_run_step_id", "run-step-1", "workflow"],
  ["intake_item_id", "intake-1", "request"],
  ["scope_change_id", "scope-1", "request"],
];
const PROCESS_SOURCE_PAIRS = [PROCESS_SOURCES.slice(0, 2), PROCESS_SOURCES.slice(2)] as [
  (typeof PROCESS_SOURCES)[number],
  (typeof PROCESS_SOURCES)[number],
][];
const OLDER_SOURCES: [column: string, value: string, constraint: string][] = [
  ["project_id", "project-1", "message"],
  ["conversation_id", "room-1", "message"],
  ["message_id", "message-1", "message"],
  ["handover_id", "handover-1", "handover"],
  ["task_id", "task-1", "process_source"],
  ["blocker_id", "blocker-1", "process_source"],
  ["comment_id", "comment-1", "process_source"],
  ["project_update_id", "update-1", "process_source"],
];
const NO_SOURCE: Row = { workflow_run_id: null, workflow_run_step_id: null };

function alertRow(kind: string, source: Row): Row {
  return { ...NO_SOURCE, kind, ...source };
}

const NOTIFICATION_CASES: CheckCase[] = [
  ...PROCESS_KINDS.flatMap((kind) => {
    const row = alertRow(kind, PROCESS_KIND_SOURCES[kind]);
    return [
      ...PROCESS_SOURCES.map(([column, value, constraint]) =>
        // A source of the kind is taken away; every other one is added.
        refusedBy("notification", constraint, { ...row, [column]: row[column] == null ? value : null }),
      ),
      // Both columns of a pair the other way round at once.
      ...PROCESS_SOURCE_PAIRS.map(([first, second]) =>
        refusedBy("notification", first[2], {
          ...row,
          ...Object.fromEntries([first, second].map(([column, value]) => [column, row[column] == null ? value : null])),
        }),
      ),
      ...OLDER_SOURCES.map(([column, value, constraint]) => refusedBy("notification", constraint, { ...row, [column]: value })),
      refusedBy("notification", "action_required", { ...row, action_required: row.action_required === 1 ? 0 : 1 }),
      refusedBy("notification", "actor", { ...row, actor_user_id: null }),
      refusedBy("notification", "not_actor", { ...row, recipient_user_id: DIRECTOR }),
    ];
  }),
  ...Object.entries(OLDER_KIND_SOURCES).flatMap(([kind, source]) =>
    PROCESS_SOURCES.map(([column, value, constraint]) =>
      refusedBy("notification", constraint, { ...alertRow(kind, source), [column]: value }),
    ),
  ),
  refusedBy("notification", "kind", { kind: "workflow_step_finished" }),
];
/** CHECKs that 0010 copied unchanged from 0009 and that say nothing about a source; the older schema tests probe them. */
const COPIED_CHECKS = ["created_at", "dedup_key", "read_at", "source_version"].map((name) => `notification_${name}_check`);

describe("0010 workflow and request alerts", () => {
  it("adds eight kinds to those of 0009", () => {
    expect([...Object.keys(OLDER_KIND_SOURCES), ...PROCESS_KINDS].sort()).toEqual([...NOTIFICATION_KINDS].sort());
    const withSource = (column: string) => PROCESS_KINDS.filter((kind) => PROCESS_KIND_SOURCES[kind][column] !== undefined).sort();
    expect(withSource("workflow_run_id")).toEqual([...WORKFLOW_NOTIFICATION_KINDS].sort());
    expect(withSource("workflow_run_step_id")).toEqual([...WORKFLOW_STEP_NOTIFICATION_KINDS].sort());
    expect(withSource("intake_item_id")).toEqual([...REQUEST_NOTIFICATION_KINDS].sort());
    expect(withSource("scope_change_id")).toEqual([...SCOPE_CHANGE_NOTIFICATION_KINDS].sort());
  });

  it.each(PROCESS_KINDS)("accepts %s with exactly its source", async (kind) => {
    await insertRow("notification", alertRow(kind, PROCESS_KIND_SOURCES[kind]));
    expect(await readRows("SELECT kind, project_id FROM notification")).toEqual([{ kind, project_id: null }]);
  });

  it.each(NOTIFICATION_CASES)("refuses a %s row through %s: %s", async (...checkCase) => {
    await expectCheckRefusal(checkCase);
  });

  it("probes every CHECK of the rebuilt table that names a kind or a source", async () => {
    const probed = new Set(NOTIFICATION_CASES.map(([, constraint]) => constraint));
    expect([...probed, ...COPIED_CHECKS].sort()).toEqual(await declaredChecks(["notification"]));
  });

  it("keeps the indexes and keys of 0009 and adds the four sources, pairs as composite keys", async () => {
    expect(await listKeys("notification")).toEqual([
      "c unique recipient_user_id,dedup_key",
      "index recipient_user_id,created_at,id",
      "index recipient_user_id,read_at,created_at",
      "pk unique id",
    ]);
    expect(await listForeignKeys("notification")).toEqual([
      "actor_user_id -> user.id",
      "blocker_id -> blocker.id",
      "comment_id -> comment.id",
      "conversation_id,message_id -> message.conversation_id,id",
      "handover_id -> handover.id",
      "intake_item_id -> intake_item.id",
      "intake_item_id,scope_change_id -> scope_change.intake_item_id,id",
      "project_id -> project.id",
      "project_update_id -> project_update.id",
      "recipient_user_id -> user.id",
      "task_id -> task.id",
      "workflow_run_id -> workflow_run.id",
      "workflow_run_id,workflow_run_step_id -> workflow_run_step.run_id,id",
    ]);
  });

  it.each<[string, Row]>([
    ["an unknown run", alertRow("workflow_run_failed", { action_required: 1, workflow_run_id: "missing" })],
    ["the step of another run", { workflow_run_step_id: "run-step-2" }],
    ["an unknown request", alertRow("request_decided", { action_required: 0, intake_item_id: "missing" })],
    [
      "the scope change of another request",
      alertRow("scope_change_decided", { action_required: 0, intake_item_id: "intake-2", scope_change_id: "scope-1" }),
    ],
  ])("refuses an alert about %s", async (_label, overrides) => {
    await expectForeignKeyRefusal("notification", overrides);
  });

  it("leaves such alerts out of an inbox read that does not ask for them, even for an owner", async () => {
    for (const kind of PROCESS_KINDS) {
      await insertRow("notification", {
        ...alertRow(kind, PROCESS_KIND_SOURCES[kind]),
        id: kind,
        dedup_key: kind,
        recipient_user_id: OWNER,
      });
    }
    await insertRow("notification", {
      ...alertRow("task_accepted", OLDER_KIND_SOURCES.task_accepted),
      id: "alert-task",
      dedup_key: "task",
      recipient_user_id: OWNER,
    });
    const db = createDb(env.DB);
    const scope = { userId: OWNER, role: "owner" as const, teamIds: [] };
    const page = { after: null, fetchLimit: 20 };
    expect((await listInboxItems(db, scope, "updates", page)).map((item) => item.id)).toEqual(["alert-task"]);
    expect(await listInboxItems(db, scope, "action", page)).toEqual([]);
    expect((await countUnreadInboxItems(db, scope)).unreadCount).toBe(1);
  });
});
