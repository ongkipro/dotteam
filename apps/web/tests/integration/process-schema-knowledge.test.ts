import { normalizeName } from "@dotteam/shared/contracts/common";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import {
  document,
  documentAttachment,
  documentPublication,
  documentRevision,
  documentTask,
  workspaceModule,
} from "../../src/db/schema";
import {
  ARCHIVED,
  AT,
  OWNER,
  STAFF,
  checksOfTimeColumns,
  dateCases,
  declaredChecks,
  declaredForeignKeys,
  expectCheckRefusal,
  expectForeignKeyRefusal,
  expectRefused,
  explain,
  flipCases,
  forEachTable,
  insertRow,
  limitCases,
  listForeignKeys,
  listKeys,
  listNullable,
  positiveIntegerCases,
  readRows,
  refusedBy,
  seedProcessRows,
  timestampCases,
  type CheckCase,
  type ForeignKeyCase,
  type Row,
  type TextLimit,
} from "../helpers/db-process-rows";

// TASK-135 documents and modules (0010_process_schema.sql, AC-19): every
// invalid row is refused by a named CHECK, a UNIQUE or a FOREIGN KEY
// constraint, below the guard (TASK-136) and the services. The probes are
// compared with what the migration declares, so a new constraint cannot stay
// untested.

const TABLES = [
  "workspace_module",
  "document",
  "document_revision",
  "document_publication",
  "document_task",
  "document_attachment",
] as const;
const TEAM_SCOPE: Row = { scope_type: "team", project_id: null, team_id: "team-1" };
const ORGANIZATION_SCOPE: Row = { scope_type: "organization", project_id: null };
const PUBLISHED: Row = { current_revision: 3, published_version: 2, published_revision: 3 };

beforeEach(seedProcessRows);

describe("0010 document tables, keys and defaults", () => {
  it("declares every unique key and index on its columns", async () => {
    expect(await forEachTable(TABLES, listKeys)).toEqual({
      workspace_module: ["index last_mutation_id", "pk unique id"],
      document: [
        "index last_mutation_id",
        "index parent_document_id",
        "index project_id,archived_at,title_normalized",
        "index scope_type,archived_at,title_normalized",
        "index team_id,archived_at,title_normalized",
        "pk unique id",
      ],
      document_revision: ["pk unique document_id,revision"],
      document_publication: ["pk unique document_id,version"],
      document_task: ["index task_id", "pk unique document_id,task_id"],
      document_attachment: ["c unique document_id,file_revision_id", "index file_revision_id", "pk unique id"],
    });
  });

  it("declares every foreign key, the published revision as one composite key", async () => {
    expect(await forEachTable(TABLES, listForeignKeys)).toEqual({
      workspace_module: ["updated_by_user_id -> user.id"],
      document: [
        "archived_by_user_id -> user.id",
        "created_by_user_id -> user.id",
        "owner_user_id -> user.id",
        "parent_document_id -> document.id",
        "project_id -> project.id",
        "team_id -> team.id",
      ],
      document_revision: ["created_by_user_id -> user.id", "document_id -> document.id"],
      document_publication: [
        "document_id -> document.id",
        "document_id,revision -> document_revision.document_id,revision",
        "published_by_user_id -> user.id",
      ],
      document_task: ["added_by_user_id -> user.id", "document_id -> document.id", "task_id -> task.id"],
      document_attachment: [
        "added_by_user_id -> user.id",
        "document_id -> document.id",
        "file_revision_id -> file_revision.id",
      ],
    });
  });

  it("leaves only the optional columns nullable", async () => {
    expect(await forEachTable(TABLES, listNullable)).toEqual({
      workspace_module: ["updated_by_user_id", "last_mutation_id"],
      document: [
        "project_id",
        "team_id",
        "parent_document_id",
        "review_due_on",
        "published_version",
        "published_revision",
        "archived_at",
        "archived_by_user_id",
        "last_mutation_id",
      ],
      document_revision: ["restored_from_version"],
      document_publication: ["change_note"],
      document_task: [],
      document_attachment: [],
    });
  });

  it("applies the defaults and reads every row back through Drizzle", async () => {
    const db = createDb(env.DB);
    const now = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const root = { version: 1, lastMutationId: null, createdAt: now, updatedAt: now };

    expect(await db.insert(workspaceModule).values({ id: "finance" }).returning()).toEqual([
      { id: "finance", enabled: false, updatedByUserId: null, ...root },
    ]);
    const doc = {
      id: "doc-p",
      scopeType: "organization" as const,
      title: "Rules",
      titleNormalized: "rules",
      ownerUserId: STAFF,
      currentRevision: 1,
      createdByUserId: STAFF,
    };
    expect(await db.insert(document).values(doc).returning()).toEqual([
      {
        ...doc,
        projectId: null,
        teamId: null,
        parentDocumentId: null,
        reviewDueOn: null,
        publishedVersion: null,
        publishedRevision: null,
        archivedAt: null,
        archivedByUserId: null,
        ...root,
      },
    ]);
    const revision = { documentId: "doc-p", revision: 1, title: "Rules", bodyMarkdown: "", createdByUserId: STAFF };
    expect(await db.insert(documentRevision).values(revision).returning()).toEqual([
      { ...revision, restoredFromVersion: null, createdAt: now },
    ]);
    const publication = {
      documentId: "doc-p",
      version: 1,
      revision: 1,
      title: "Rules",
      titleNormalized: "rules",
      searchText: "",
      excerpt: "",
      publishedByUserId: OWNER,
    };
    expect(await db.insert(documentPublication).values(publication).returning()).toEqual([
      { ...publication, changeNote: null, publishedAt: now },
    ]);
    const link = { documentId: "doc-p", taskId: "task-1", addedByUserId: STAFF };
    expect(await db.insert(documentTask).values(link).returning()).toEqual([{ ...link, createdAt: now }]);
    const attachment = { id: "file-p", documentId: "doc-p", fileRevisionId: "file-revision-1", addedByUserId: STAFF };
    expect(await db.insert(documentAttachment).values(attachment).returning()).toEqual([
      { ...attachment, label: "", createdAt: now },
    ]);
  });
});

describe("0010 document unique keys and foreign keys", () => {
  it.each<[(typeof TABLES)[number], Row, Row, RegExp]>([
    ["workspace_module", {}, { id: "finance_reports" }, /UNIQUE constraint failed: workspace_module\.id/],
    [
      "document_revision",
      { body_markdown: "Another text" },
      { document_id: "doc-2" },
      /UNIQUE constraint failed: document_revision\.document_id, document_revision\.revision/,
    ],
    [
      "document_publication",
      { revision: 1 },
      { version: 3 },
      /UNIQUE constraint failed: document_publication\.document_id, document_publication\.version/,
    ],
    [
      "document_task",
      { added_by_user_id: OWNER },
      { task_id: "task-2" },
      /UNIQUE constraint failed: document_task\.document_id, document_task\.task_id/,
    ],
    [
      "document_attachment",
      { id: "attachment-again" },
      { id: "attachment-other", document_id: "doc-2" },
      /UNIQUE constraint failed: document_attachment\.document_id, document_attachment\.file_revision_id/,
    ],
  ])("stores one %s row per key", async (table, sameKey, otherKey, reason) => {
    await insertRow(table);
    await expectRefused(() => insertRow(table, sameKey), reason);
    await insertRow(table, otherKey);
  });

  const FOREIGN_KEY_CASES: ForeignKeyCase[] = [
    ["workspace_module", "updated_by_user_id", { updated_by_user_id: "missing" }],
    ["document", "project_id", { project_id: "missing" }],
    ["document", "team_id", { ...TEAM_SCOPE, team_id: "missing" }],
    ["document", "parent_document_id", { parent_document_id: "missing" }],
    ["document", "owner_user_id", { owner_user_id: "missing" }],
    ["document", "archived_by_user_id", { ...ARCHIVED, archived_by_user_id: "missing" }],
    ["document", "created_by_user_id", { created_by_user_id: "missing" }],
    ["document_revision", "document_id", { document_id: "missing" }],
    ["document_revision", "created_by_user_id", { created_by_user_id: "missing" }],
    ["document_publication", "document_id", { document_id: "missing" }],
    // Revision 2 exists, but only of the first document.
    ["document_publication", "document_id,revision", { document_id: "doc-2" }],
    ["document_publication", "published_by_user_id", { published_by_user_id: "missing" }],
    ["document_task", "document_id", { document_id: "missing" }],
    ["document_task", "task_id", { task_id: "missing" }],
    ["document_task", "added_by_user_id", { added_by_user_id: "missing" }],
    ["document_attachment", "document_id", { document_id: "missing" }],
    ["document_attachment", "file_revision_id", { file_revision_id: "missing" }],
    ["document_attachment", "added_by_user_id", { added_by_user_id: "missing" }],
  ];

  it.each(FOREIGN_KEY_CASES)("refuses a %s row whose %s names nothing", async (table, _columns, overrides) => {
    await expectForeignKeyRefusal(table, overrides);
  });

  it("probes every foreign key the migration declares", async () => {
    expect(FOREIGN_KEY_CASES.map(([table, columns]) => `${table}.${columns}`).sort()).toEqual(
      await declaredForeignKeys(TABLES),
    );
  });
});

const LIMITS: TextLimit[] = [
  ["document", "title", 1, 120],
  ["document", "title_normalized", 1, 480],
  ["document_revision", "title", 1, 120],
  ["document_revision", "body_markdown", 0, 50_000],
  ["document_publication", "title", 1, 120],
  ["document_publication", "title_normalized", 1, 480],
  ["document_publication", "change_note", 1, 500],
  ["document_publication", "search_text", 0, 80_000],
  ["document_publication", "excerpt", 0, 300],
  ["document_attachment", "label", 0, 120],
];

const CHECK_CASES: CheckCase[] = [
  ...limitCases(LIMITS),
  ...timestampCases("workspace_module", { created_at: {}, updated_at: {} }),
  ...timestampCases("document", { archived_at: ARCHIVED, created_at: {}, updated_at: {} }),
  ...timestampCases("document_revision", { created_at: {} }),
  ...timestampCases("document_publication", { published_at: {} }),
  ...timestampCases("document_task", { created_at: {} }),
  ...timestampCases("document_attachment", { created_at: {} }),
  ...dateCases("document", "review_due_on"),

  ...["", "Knowledge", "client-notes", "module1", "a".repeat(41)].map((id) => refusedBy("workspace_module", "id", { id })),
  ...[2, -1, "on"].map((enabled) => refusedBy("workspace_module", "enabled", { enabled })),
  ...positiveIntegerCases("workspace_module", "version"),

  refusedBy("document", "scope_type", { scope_type: "client" }),
  ...flipCases("document", "scope", [{}, TEAM_SCOPE, ORGANIZATION_SCOPE], { project_id: "project-1", team_id: "team-1" }),
  refusedBy("document", "scope", { ...TEAM_SCOPE, team_id: null, project_id: "project-1" }),
  refusedBy("document", "parent_not_self", { parent_document_id: "doc-new" }),
  ...positiveIntegerCases("document", "current_revision"),
  refusedBy("document", "published", { ...PUBLISHED, published_revision: 4 }),
  refusedBy("document", "published", { ...PUBLISHED, published_version: null }),
  refusedBy("document", "published", { ...PUBLISHED, published_revision: null }),
  ...positiveIntegerCases("document", "published_version", "published", PUBLISHED),
  ...positiveIntegerCases("document", "published_revision", "published", PUBLISHED),
  refusedBy("document", "archive", { archived_at: AT }),
  refusedBy("document", "archive", { archived_by_user_id: OWNER }),
  ...positiveIntegerCases("document", "version"),

  ...positiveIntegerCases("document_revision", "revision"),
  ...positiveIntegerCases("document_revision", "restored_from_version"),
  ...positiveIntegerCases("document_publication", "version"),
  refusedBy("document_publication", "change_note", { change_note: null }),
  // The first version may leave the note out, but a note it has keeps the limit.
  ...limitCases([["document_publication", "change_note", 1, 500, { document_id: "doc-2", version: 1, revision: 1 }]]),
];

describe("0010 document checks", () => {
  it.each(CHECK_CASES)("refuses a %s row through %s: %s", async (...checkCase) => {
    await expectCheckRefusal(checkCase);
  });

  it("probes every CHECK the migration declares, one of them per instant and date column", async () => {
    const probed = [...new Set(CHECK_CASES.map(([, constraint]) => constraint))].sort();
    expect(probed).toEqual(await declaredChecks(TABLES));
    expect(probed).toEqual(expect.arrayContaining(await checksOfTimeColumns(TABLES)));
  });

  it.each(LIMITS)("accepts a %s row with a %s at its limit", async (table, column, _min, max, row) => {
    await insertRow(table, { ...row, [column]: "😀".repeat(max) });
    expect(await readRows(`SELECT COUNT(*) AS value FROM ${table} WHERE length(${column}) = ${String(max)}`)).toEqual([
      { value: 1 },
    ]);
  });

  it("accepts every scope, a parent, a published revision below the current one and an archived document", async () => {
    await insertRow("document", { ...PUBLISHED, parent_document_id: "doc-1", review_due_on: "2028-02-29" });
    await insertRow("document", { id: "doc-same-revision", ...PUBLISHED, current_revision: 4 });
    await insertRow("document", { id: "doc-team", ...TEAM_SCOPE, ...ARCHIVED });
    await insertRow("document", { id: "doc-organization", ...ORGANIZATION_SCOPE, title_normalized: normalizeName("\ufdfa") });
    await insertRow("document_revision", { restored_from_version: 1, body_markdown: "" });
    await insertRow("document_publication", { document_id: "doc-2", version: 1, revision: 1, change_note: "x".repeat(500) });
    await insertRow("workspace_module", { id: "a".repeat(40) });
    expect(await readRows("SELECT id FROM document ORDER BY id")).toEqual(
      ["doc-1", "doc-2", "doc-new", "doc-organization", "doc-same-revision", "doc-team"].map((id) => ({ id })),
    );
  });
});

describe("0010 document query plans", () => {
  it.each([
    [
      "documents of a project",
      "SELECT id FROM document WHERE project_id = 'x' AND archived_at IS NULL ORDER BY title_normalized",
      "document_project_id_archived_at_title_normalized_idx (project_id=? AND archived_at=?)",
    ],
    [
      "documents of a team",
      "SELECT id FROM document WHERE team_id = 'x' AND archived_at IS NULL ORDER BY title_normalized",
      "document_team_id_archived_at_title_normalized_idx (team_id=? AND archived_at=?)",
    ],
    [
      "documents of the organization",
      "SELECT id FROM document WHERE scope_type = 'organization' AND archived_at IS NULL ORDER BY title_normalized",
      "document_scope_type_archived_at_title_normalized_idx (scope_type=? AND archived_at=?)",
    ],
    [
      "children of a document",
      "SELECT id FROM document WHERE parent_document_id = 'x'",
      "document_parent_document_id_idx (parent_document_id=?)",
    ],
    ["documents of a task", "SELECT document_id FROM document_task WHERE task_id = 'x'", "document_task_task_id_idx (task_id=?)"],
    [
      "documents of a file",
      "SELECT document_id FROM document_attachment WHERE file_revision_id = 'x'",
      "document_attachment_file_revision_id_idx (file_revision_id=?)",
    ],
  ])("reads the %s through its index, without a scan or a sort", async (_label, sql, index) => {
    expect(await explain(sql)).toMatch(/^SEARCH [^|]+$/);
    expect(await explain(sql)).toContain(index);
  });
});
