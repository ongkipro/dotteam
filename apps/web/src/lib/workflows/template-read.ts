import { normalizeName } from "@dotteam/shared/contracts/common";
import {
  WORKFLOW_NAME_MAX_LENGTH,
  WORKFLOW_VERSIONS_LISTED_MAX,
  type WorkflowDetail,
  type WorkflowListItem,
  type WorkflowListQuery,
  type WorkflowScopeLabel,
  type WorkflowVersionDetail,
  type WorkflowVersionItem,
} from "@dotteam/shared/contracts/workflows";
import { sql, type SQL } from "drizzle-orm";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { openProjectSql } from "../permissions/conversation-access-sql";
import { visibilitySqlToDrizzle, type RenderedVisibilitySql } from "../permissions/project-visibility-sql";
import { namedScopeSql, scopeLedSql, scopeReadableSql, workflowReadableSql } from "../permissions/scope-visibility-sql";
import {
  draftStepView,
  openDocumentsOf,
  openDocumentsSql,
  parseDraftSteps,
  versionStepView,
  versionStepsSql,
  type OpenDocumentRow,
  type OpenDocuments,
  type VersionStepRow,
} from "./template-steps";

// Workflow template reads (TASK-139, `api.workflows`, AC-10, AC-14, `KP-R1`,
// `KP-R3`). A leader of the template's scope gets the draft; every other reader
// gets name, description and steps of the published version, and nothing that a
// draft moves: search, order and cursor of the list use the name each reader
// sees. Every read is one D1 batch whose first statement decides access.

/** Cursor binding of the list (`api.pagination`). */
export const WORKFLOW_LIST_RESOURCE = "workflows";
export const WORKFLOW_LIST_SORT = "seen_name:asc,id:asc";

const bound = (value: string): RenderedVisibilitySql => ({ sql: "?", params: [value] });
const column = (name: string): RenderedVisibilitySql => ({ sql: name, params: [] });
const readableBy = (actorId: string) => visibilitySqlToDrizzle(workflowReadableSql("template", bound(actorId), "reader"));
const ledBy = (actorId: string) => visibilitySqlToDrizzle(scopeLedSql("template", bound(actorId), "leader"));

/**
 * One row when `actorId` may start a run in at least one scope: a leader for
 * the organization, anybody in a team or an open project they read. It holds
 * for every reader of a team template, because they may start it in its team.
 */
function startsSomewhereSql(actorId: string): SQL {
  const actor = bound(actorId);
  const organization = namedScopeSql("organization", null, "target_scope");
  const inSome = (table: "team" | "project", open: string) => {
    const scope = namedScopeSql(table, column(`"candidate"."id"`), "target_scope");
    const reads = scopeReadableSql("target_scope", actor, "starter");
    return visibilitySqlToDrizzle({
      sql: `EXISTS (SELECT 1 FROM "${table}" AS "candidate" WHERE ${open} AND EXISTS (SELECT 1 FROM ${scope.sql} WHERE ${reads.sql}))`,
      params: [...scope.params, ...reads.params],
    });
  };
  const leads = scopeLedSql("target_scope", actor, "starter");
  return sql`SELECT 1 AS "starts" WHERE ${visibilitySqlToDrizzle({
    sql: `EXISTS (SELECT 1 FROM ${organization.sql} WHERE ${leads.sql})`,
    params: [...organization.params, ...leads.params],
  })} OR ${inSome("team", "1 = 1")} OR ${inSome("project", openProjectSql("candidate"))}`;
}

interface TemplateRow {
  id: string;
  scope_type: "team" | "organization";
  team_id: string | null;
  team_name: string | null;
  archived_at: string | null;
  updated_at: string;
  latest_version: number;
  published_at: string | null;
  /** The draft changed since it was last published, or never was. */
  changed: number;
  led: number;
}

const TEMPLATE_COLUMNS = sql.raw(`"template"."id", "template"."scope_type", "template"."team_id", "own_team"."name" AS "team_name",
    "template"."archived_at", "template"."updated_at", "template"."latest_version", "shown"."published_at",
    "template"."draft_revision" IS NOT "template"."published_draft_revision" AS "changed"`);
/** The team and the published version of `"template"`. */
const TEMPLATE_JOINS = sql.raw(`LEFT JOIN "team" AS "own_team" ON "own_team"."id" = "template"."team_id"
    LEFT JOIN "workflow_version" AS "shown" ON "shown"."workflow_id" = "template"."id" AND "shown"."version" = "template"."latest_version"`);

const scopeLabel = ({ scope_type, team_id, team_name }: TemplateRow): WorkflowScopeLabel =>
  scope_type === "team"
    ? { scopeType: "team", team: { id: team_id ?? "", name: team_name ?? "" } }
    : { scopeType: "organization" };

const canStart = (row: TemplateRow, startsSomewhere: boolean): boolean =>
  row.latest_version > 0 && row.archived_at === null && startsSomewhere;

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export interface WorkflowListPage {
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

export interface ListedWorkflow {
  item: WorkflowListItem;
  position: { sortValue: string; id: string };
}

interface ListRow extends TemplateRow {
  seen_name: string;
  sort_key: string;
  step_count: number;
}

/** Up to `fetchLimit` templates that `actorId` reads after `after`, by the name they see, then id. */
export async function listWorkflows(
  d1: D1Database,
  actorId: string,
  { scopeType, teamId, archived, q }: WorkflowListQuery,
  { after, fetchLimit }: WorkflowListPage,
): Promise<ListedWorkflow[]> {
  const stored: SQL[] = [readableBy(actorId)];
  // Without a filter both scopes a template can have are named: the list indexes begin with the scope.
  stored.push(
    scopeType === undefined ? sql`"template"."scope_type" IN ('team', 'organization')` : sql`"template"."scope_type" = ${scopeType}`,
  );
  if (teamId !== undefined) {
    stored.push(sql`"template"."team_id" = ${teamId}`);
  }
  if (archived === undefined) {
    stored.push(sql`"template"."archived_at" IS NULL`);
  }
  const seen: SQL[] = [sql`1 = 1`];
  if (q !== undefined) {
    seen.push(sql`instr("seen"."name_key", ${normalizeName(q)}) > 0`);
  }
  // The key of 120 characters can hold 480, more than a cursor carries; its beginning orders as well.
  const sortKey = sql`substr("seen"."name_key", 1, ${WORKFLOW_NAME_MAX_LENGTH})`;
  if (after !== null) {
    seen.push(sql`(${sortKey}, "seen"."id") > (${after.sortValue}, ${after.id})`);
  }
  // A draft can be 700 KB, so its steps are counted for the rows of the page only.
  const [starts, rows] = await readScopedRows<[unknown[], ListRow[]]>(d1, [
    startsSomewhereSql(actorId),
    sql`SELECT "page".*, CASE WHEN "page"."led"
          THEN (SELECT json_array_length("own"."draft_steps_json") FROM "workflow" AS "own" WHERE "own"."id" = "page"."id")
          ELSE "page"."published_step_count" END AS "step_count"
      FROM (SELECT "seen".*, ${sortKey} AS "sort_key" FROM (
        SELECT ${TEMPLATE_COLUMNS}, "template"."led", "shown"."step_count" AS "published_step_count",
          CASE WHEN "template"."led" THEN "template"."name" ELSE "shown"."name" END AS "seen_name",
          CASE WHEN "template"."led" THEN "template"."name_normalized" ELSE "shown"."name_normalized" END AS "name_key"
        FROM (SELECT "template".*, ${ledBy(actorId)} AS "led" FROM "workflow" AS "template" WHERE ${sql.join(stored, sql` AND `)}) AS "template" ${TEMPLATE_JOINS}
      ) AS "seen" WHERE ${sql.join(seen, sql` AND `)} ORDER BY "sort_key", "seen"."id" LIMIT ${fetchLimit}) AS "page"
      ORDER BY "page"."sort_key", "page"."id"`,
  ]);
  return rows.map((row) => ({ item: listItem(row, starts.length > 0), position: { sortValue: row.sort_key, id: row.id } }));
}

function listItem(row: ListRow, startsSomewhere: boolean): WorkflowListItem {
  const shared = {
    id: row.id,
    scope: scopeLabel(row),
    name: row.seen_name,
    stepCount: row.step_count,
    archivedAt: row.archived_at,
    canStart: canStart(row, startsSomewhere),
  };
  const published = row.published_at === null ? null : { version: row.latest_version, publishedAt: row.published_at };
  if (row.led === 1) {
    return { ...shared, access: "draft", published, unpublishedChanges: row.changed === 1, updatedAt: row.updated_at };
  }
  if (published === null) {
    throw new Error("an unpublished workflow was listed for somebody who does not lead its scope");
  }
  return { ...shared, access: "published", published };
}

// ---------------------------------------------------------------------------
// Versions and detail
// ---------------------------------------------------------------------------

interface VersionRow {
  version: number;
  name: string;
  description: string;
  change_note: string | null;
  step_count: number;
  publisher_id: string;
  publisher_name: string;
  published_at: string;
}

const versionsSql = (workflowId: string, rest: SQL) =>
  sql`SELECT "listed"."version", "listed"."name", "listed"."description", "listed"."change_note", "listed"."step_count",
      "publisher"."id" AS "publisher_id", "publisher"."name" AS "publisher_name", "listed"."published_at"
    FROM "workflow_version" AS "listed" INNER JOIN "user" AS "publisher" ON "publisher"."id" = "listed"."published_by_user_id"
    WHERE "listed"."workflow_id" = ${workflowId} ${rest}`;

const versionItem = (row: VersionRow): WorkflowVersionItem => ({
  version: row.version,
  changeNote: row.change_note,
  stepCount: row.step_count,
  publishedBy: { id: row.publisher_id, name: row.publisher_name },
  publishedAt: row.published_at,
});

const versionDetail = (row: VersionRow, steps: readonly VersionStepRow[], documents: OpenDocuments): WorkflowVersionDetail => ({
  ...versionItem(row),
  name: row.name,
  description: row.description,
  steps: steps.map((step) => versionStepView(step, documents)),
});

const versionDocumentIds = (workflowId: string, version: SQL) =>
  sql`SELECT "linking"."doc_id" FROM "workflow_version_step" AS "linking"
    WHERE "linking"."workflow_id" = ${workflowId} AND "linking"."version" = ${version}`;

/** One published version; `null` when `actorId` cannot read the template or it has no such version. */
export async function readWorkflowVersion(
  d1: D1Database,
  actorId: string,
  workflowId: string,
  version: number,
): Promise<WorkflowVersionDetail | null> {
  const number = sql`${version}`;
  const [readable, [row], steps, documents] = await readScopedRows<
    [unknown[], VersionRow[], VersionStepRow[], OpenDocumentRow[]]
  >(d1, [
    sql`SELECT 1 AS "readable" FROM "workflow" AS "template" WHERE "template"."id" = ${workflowId} AND ${readableBy(actorId)}`,
    versionsSql(workflowId, sql`AND "listed"."version" = ${number}`),
    versionStepsSql(workflowId, number),
    openDocumentsSql(actorId, versionDocumentIds(workflowId, number)),
  ]);
  return readable.length === 0 || row === undefined ? null : versionDetail(row, steps, openDocumentsOf(documents));
}

interface DetailRow extends TemplateRow {
  version: number;
  name: string;
  description: string;
  draft_steps_json: string;
}

/** The template as `actorId` may see it now; `null` when it is absent or hidden. */
export async function readWorkflow(d1: D1Database, actorId: string, workflowId: string): Promise<WorkflowDetail | null> {
  const newest = sql`(SELECT "own"."latest_version" FROM "workflow" AS "own" WHERE "own"."id" = ${workflowId})`;
  const [[row], versions, steps, documentRows, starts] = await readScopedRows<
    [DetailRow[], VersionRow[], VersionStepRow[], OpenDocumentRow[], unknown[]]
  >(d1, [
    sql`SELECT ${TEMPLATE_COLUMNS}, "template"."version", "template"."name", "template"."description",
        "template"."draft_steps_json", ${ledBy(actorId)} AS "led"
      FROM "workflow" AS "template" ${TEMPLATE_JOINS} WHERE "template"."id" = ${workflowId} AND ${readableBy(actorId)}`,
    versionsSql(workflowId, sql`ORDER BY "listed"."version" DESC LIMIT ${WORKFLOW_VERSIONS_LISTED_MAX}`),
    versionStepsSql(workflowId, newest),
    openDocumentsSql(
      actorId,
      sql`${versionDocumentIds(workflowId, newest)}
        UNION ALL SELECT json_extract("drafted"."value", '$.linkedDocument.documentId')
          FROM "workflow" AS "own", json_each("own"."draft_steps_json") AS "drafted" WHERE "own"."id" = ${workflowId}`,
    ),
    startsSomewhereSql(actorId),
  ]);
  if (row === undefined) {
    return null;
  }
  const documents = openDocumentsOf(documentRows);
  const [current] = versions;
  const published = current === undefined ? null : versionDetail(current, steps, documents);
  const shared = {
    id: row.id,
    scope: scopeLabel(row),
    archivedAt: row.archived_at,
    versions: versions.map(versionItem),
  };
  const start = canStart(row, starts.length > 0);
  if (row.led === 1) {
    const open = row.archived_at === null;
    const unpublishedChanges = row.changed === 1;
    return {
      ...shared,
      access: "draft",
      published,
      draft: {
        name: row.name,
        description: row.description,
        steps: parseDraftSteps(row.draft_steps_json).map((step) => draftStepView(step, documents)),
        unpublishedChanges,
      },
      allowedActions: { edit: open, publish: open && unpublishedChanges, archive: open, unarchive: !open, start },
      version: row.version,
      updatedAt: row.updated_at,
    };
  }
  if (published === null) {
    throw new Error("an unpublished workflow was read by somebody who does not lead its scope");
  }
  return {
    ...shared,
    access: "published",
    published,
    allowedActions: { edit: false, publish: false, archive: false, unarchive: false, start },
  };
}
