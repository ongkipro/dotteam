import type { HandoverStatus, ProjectLifecycle, TaskStatus } from "@dotteam/shared";
import type { MilestoneStatus } from "@dotteam/shared/contracts/milestones";
import {
  SEARCH_ENTITY_KINDS,
  SEARCH_SNIPPET_MAX_LENGTH,
  type SearchCounts,
  type SearchEntityKind,
  type SearchItem,
  type SearchQuery,
} from "@dotteam/shared/contracts/search";
import { sql, type SQL } from "drizzle-orm";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { scopeCursorBinding, teamInScope } from "../coordination/team-scope-sql";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";

// Authorized global search (TASK-084, `domain.search`, AC-01, AC-14,
// `B03-L1-05`, `B03-L2-12`). Two statements (items, per-kind counts) in one
// D1 batch, each over the same visible-project CTE: `search_project`
// selects the caller's visible projects through the single TASK-050
// predicate (`projectVisibility(scope)`) plus the `projectId`, `teamId` and
// closed filters, and every entity arm joins it on its `project_id`-led
// scope index (`task (project_id, status)`, `milestone (project_id, status,
// target_date)`, `project_update (project_id, status, posted_at)`,
// `handover (project_id, status, offered_at)`), so a hidden record never
// reaches a row, a count or a snippet. SQLite is free to match a text before it
// judges the project, and the time would tell of a hidden one: `MATERIALIZED`
// judges the projects first, and the `CASE` of an arm matches a text only
// beside its visible project. Matching is
// `instr(<normalized column>, ?) > 0` over `normalizeName(q)`: no `LIKE`, so
// `%` and `_` are literal and no pattern length limit applies. Only posted
// updates match (drafts stay private). Bound parameters are fixed per
// statement (never one per team or project), far below the D1 limit of 100.
// The batch is one SQLite transaction, so items and counts share one snapshot.

/** Cursor binding of the search (`api.pagination`). */
export const SEARCH_RESOURCE = "search";
export const SEARCH_SORT = "updated_at:desc,kind:desc,id:desc";

/** Lifecycles `includeClosed=false` leaves out, with every record of those projects. */
const CLOSED_PROJECT_LIFECYCLES = ["completed", "canceled"] as const;
/** Display length of an update title (the start of its summary). */
const UPDATE_TITLE_MAX_LENGTH = 120;
/** Characters kept before the match in an update snippet. */
const SNIPPET_LEAD_LENGTH = 60;
const ELLIPSIS = "…";

/** Filters as the cursor binds them: the query, the scope fingerprint. */
export function searchCursorFilters(scope: ActorScope, query: SearchQuery): Record<string, unknown> {
  return { ...query, scope: scopeCursorBinding(scope) };
}

/** Keyset position after the last row of the previous page. */
export interface SearchAfter {
  updatedAt: string;
  kind: SearchEntityKind;
  id: string;
}

/** Reads a verified cursor position; `null` when its sort value has another shape. */
export function searchAfterFrom(position: CursorPosition): SearchAfter | null {
  const value = position.sortValue;
  if (!Array.isArray(value) || value.length !== 2) {
    return null;
  }
  const [updatedAt, kind] = value as readonly unknown[];
  if (typeof updatedAt !== "string" || !SEARCH_ENTITY_KINDS.includes(kind as SearchEntityKind)) {
    return null;
  }
  return { updatedAt, kind: kind as SearchEntityKind, id: position.id };
}

export function searchPositionOf(item: SearchItem): CursorPosition {
  return { sortValue: [item.updatedAt, item.kind], id: item.id };
}

/** The visible-project CTE every arm joins (see the file comment). */
function searchProjectCte(scope: ActorScope, query: SearchQuery): SQL {
  const conditions: SQL[] = [projectVisibility(scope)];
  if (query.projectId !== undefined) {
    conditions.push(sql`"project"."id" = ${query.projectId}`);
  }
  if (query.teamId !== undefined) {
    // A team outside the reader's scope matches nothing, even where it shares
    // a visible project with one of the reader's teams.
    conditions.push(
      sql`EXISTS (SELECT 1 FROM "project_team" AS "search_project_team" WHERE "search_project_team"."project_id" = "project"."id" AND "search_project_team"."team_id" = ${query.teamId})`,
      teamInScope(scope, sql`${query.teamId}`),
    );
  }
  if (!query.includeClosed) {
    conditions.push(sql`"project"."lifecycle" NOT IN (${sql.raw(CLOSED_PROJECT_LIFECYCLES.map((value) => `'${value}'`).join(", "))})`);
  }
  return sql`"search_project" AS MATERIALIZED (
    SELECT "project"."id" AS "id", "project"."name" AS "name", "project"."name_normalized" AS "name_normalized",
      "project"."lifecycle" AS "lifecycle", "project"."updated_at" AS "updated_at"
    FROM "project"
    WHERE ${sql.join(conditions, sql` AND `)})`;
}

/**
 * One `UNION ALL` arm per kind, each naming the same columns (an arm may
 * stand alone when `type` picks one kind): kind, id, title, status, date
 * value (task due date or milestone target date), posted instant, project id
 * and `updated_at`.
 */
function searchArm(kind: SearchEntityKind, query: SearchQuery): SQL {
  const q = query.q;
  switch (kind) {
    case "project":
      return sql`SELECT 'project' AS "kind", "search_project"."id" AS "id", "search_project"."name" AS "title",
        "search_project"."lifecycle" AS "status", NULL AS "date_value", NULL AS "posted_at",
        "search_project"."id" AS "project_id", "search_project"."updated_at" AS "updated_at"
        FROM "search_project" WHERE instr("search_project"."name_normalized", ${q}) > 0`;
    case "task":
      return sql`SELECT 'task' AS "kind", "task"."id" AS "id", "task"."title" AS "title", "task"."status" AS "status",
        "task"."due_date" AS "date_value", NULL AS "posted_at", "task"."project_id" AS "project_id", "task"."updated_at" AS "updated_at"
        FROM "search_project" INNER JOIN "task" ON "task"."project_id" = "search_project"."id"
        WHERE CASE WHEN "task"."project_id" = "search_project"."id" THEN instr("task"."title_normalized", ${q}) > 0 END${query.includeClosed ? sql`` : sql` AND "task"."status" <> 'canceled'`}`;
    case "milestone":
      return sql`SELECT 'milestone' AS "kind", "milestone"."id" AS "id", "milestone"."name" AS "title", "milestone"."status" AS "status",
        "milestone"."target_date" AS "date_value", NULL AS "posted_at", "milestone"."project_id" AS "project_id",
        "milestone"."updated_at" AS "updated_at"
        FROM "search_project" INNER JOIN "milestone" ON "milestone"."project_id" = "search_project"."id"
        WHERE CASE WHEN "milestone"."project_id" = "search_project"."id" THEN instr("milestone"."name_normalized", ${q}) > 0 END`;
    case "update":
      return sql`SELECT 'update' AS "kind", "project_update"."id" AS "id", "project_update"."summary" AS "title",
        "project_update"."status" AS "status", NULL AS "date_value", "project_update"."posted_at" AS "posted_at",
        "project_update"."project_id" AS "project_id", "project_update"."updated_at" AS "updated_at"
        FROM "search_project" INNER JOIN "project_update"
          ON "project_update"."project_id" = "search_project"."id" AND "project_update"."status" = 'posted'
        WHERE CASE WHEN "project_update"."project_id" = "search_project"."id" AND "project_update"."status" = 'posted'
          THEN instr("project_update"."summary_normalized", ${q}) > 0 END`;
    case "handover":
      return sql`SELECT 'handover' AS "kind", "handover"."id" AS "id", "handover"."title" AS "title", "handover"."status" AS "status",
        NULL AS "date_value", NULL AS "posted_at", "handover"."project_id" AS "project_id", "handover"."updated_at" AS "updated_at"
        FROM "search_project" INNER JOIN "handover" ON "handover"."project_id" = "search_project"."id"
        WHERE CASE WHEN "handover"."project_id" = "search_project"."id" THEN instr("handover"."title_normalized", ${q}) > 0 END${query.includeClosed ? sql`` : sql` AND "handover"."status" <> 'canceled'`}`;
  }
}

function searchHitCtes(scope: ActorScope, query: SearchQuery, kinds: readonly SearchEntityKind[]): SQL {
  return sql`WITH ${searchProjectCte(scope, query)},
    "search_hit" AS (${sql.join(
      kinds.map((kind) => searchArm(kind, query)),
      sql` UNION ALL `,
    )})`;
}

interface SearchHitRow {
  kind: SearchEntityKind;
  id: string;
  title: string;
  status: string;
  date_value: string | null;
  posted_at: string | null;
  project_id: string;
  updated_at: string;
  project_name: string;
  project_lifecycle: ProjectLifecycle;
}

/** The items statement: the requested kinds after `after`, newest change first. */
export function searchItemsSql(
  scope: ActorScope,
  query: SearchQuery,
  page: { after: SearchAfter | null; fetchLimit: number },
): SQL {
  const kinds = query.type === "all" ? SEARCH_ENTITY_KINDS : [query.type];
  const after =
    page.after === null
      ? sql``
      : sql`WHERE ("search_hit"."updated_at", "search_hit"."kind", "search_hit"."id") < (${page.after.updatedAt}, ${page.after.kind}, ${page.after.id})`;
  return sql`${searchHitCtes(scope, query, kinds)}
    SELECT "search_hit".*, "search_project"."name" AS "project_name", "search_project"."lifecycle" AS "project_lifecycle"
    FROM "search_hit" INNER JOIN "search_project" ON "search_project"."id" = "search_hit"."project_id"
    ${after}
    ORDER BY "search_hit"."updated_at" DESC, "search_hit"."kind" DESC, "search_hit"."id" DESC
    LIMIT ${page.fetchLimit}`;
}

/** The counts statement: every kind under the same scope and filters, whatever `type` and page. */
export function searchCountsSql(scope: ActorScope, query: SearchQuery): SQL {
  return sql`${searchHitCtes(scope, query, SEARCH_ENTITY_KINDS)}
    SELECT "search_hit"."kind" AS "kind", COUNT(*) AS "total" FROM "search_hit" GROUP BY "search_hit"."kind"`;
}

/** Whitespace-collapsed NFKC display text of an update summary. */
function displayText(summary: string): string {
  return summary.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function truncate(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - ELLIPSIS.length)}${ELLIPSIS}`;
}

/**
 * Up to `SEARCH_SNIPPET_MAX_LENGTH` characters of the summary around the
 * first literal match of `q`; the start of the summary when the match
 * cannot be located in the display text (a case mapping that changes length).
 */
export function updateSnippet(summary: string, q: string): string {
  const text = displayText(summary);
  const lower = text.toLowerCase();
  const at = lower.length === text.length ? lower.indexOf(q) : -1;
  if (at <= SNIPPET_LEAD_LENGTH) {
    return truncate(text, SEARCH_SNIPPET_MAX_LENGTH);
  }
  const start = at - SNIPPET_LEAD_LENGTH;
  const body = text.slice(start);
  return truncate(`${ELLIPSIS}${body}`, SEARCH_SNIPPET_MAX_LENGTH);
}

function toSearchItem(row: SearchHitRow, q: string): SearchItem {
  const base = {
    id: row.id,
    project: { id: row.project_id, name: row.project_name, lifecycle: row.project_lifecycle },
    updatedAt: row.updated_at,
  };
  switch (row.kind) {
    case "project":
      return { ...base, kind: "project", title: row.title, status: row.status as ProjectLifecycle };
    case "task":
      return { ...base, kind: "task", title: row.title, status: row.status as TaskStatus, dueDate: row.date_value };
    case "milestone":
      return {
        ...base,
        kind: "milestone",
        title: row.title,
        status: row.status as MilestoneStatus,
        targetDate: row.date_value ?? "",
      };
    case "update": {
      if (row.posted_at === null) {
        throw new Error("posted update without posted_at");
      }
      const title = truncate(displayText(row.title), UPDATE_TITLE_MAX_LENGTH);
      return {
        ...base,
        kind: "update",
        title: title === "" ? "Project update" : title,
        status: "posted",
        snippet: updateSnippet(row.title, q),
        postedAt: row.posted_at,
      };
    }
    case "handover":
      return { ...base, kind: "handover", title: row.title, status: row.status as HandoverStatus };
  }
}

export interface SearchResult {
  /** Up to `fetchLimit` items (one more than the page when more follow). */
  items: SearchItem[];
  counts: SearchCounts;
}

/** Runs the items and counts statements in one batch under `scope`. */
export async function searchVisibleRecords(
  d1: D1Database,
  scope: ActorScope,
  query: SearchQuery,
  page: { after: SearchAfter | null; fetchLimit: number },
): Promise<SearchResult> {
  const [rows, countRows] = await readScopedRows<[SearchHitRow[], { kind: SearchEntityKind; total: number }[]]>(d1, [
    searchItemsSql(scope, query, page),
    searchCountsSql(scope, query),
  ]);
  const counts: SearchCounts = { all: 0, project: 0, task: 0, milestone: 0, update: 0, handover: 0 };
  for (const row of countRows) {
    counts[row.kind] = Number(row.total);
    counts.all += Number(row.total);
  }
  return { items: rows.map((row) => toSearchItem(row, query.q)), counts };
}
