// Hot API reads and their SQLite query plans (TASK-094, AC-19, `B03-L1-09`).
// Shared by `scripts/benchmark-envelope.mjs` (Node, full volume) and
// `tests/integration/envelope-smoke.test.ts` (`workerd`, scaled slice), so it
// has no imports and only erasable TypeScript.
//
// The SQL is never copied from the services: a recording D1 wrapper is handed
// to the real Worker `fetch()` as `env.DB`, every statement a hot read sends
// is captured with its bound values, and each read statement is then run as
// `EXPLAIN QUERY PLAN` on the same database.

type Cell = string | number | null;

/** Ids and dates the hot reads need, taken from the generated dataset. */
export interface HotReadTarget {
  projectId: string;
  taskId: string;
  teamId: string;
  /** `YYYY-MM-DD` WIB date of the run. */
  today: string;
  /** Monday of the current WIB week. */
  weekStart: string;
  /** Search text that matches generated rows of every kind. */
  searchTerm: string;
}

export interface HotRead {
  /** Stable endpoint label used in the benchmark tables. */
  name: string;
  path: string;
  /** Roles that may call it (others get 403 by design). */
  leadersOnly?: boolean;
}

const SEARCH_KINDS = ["all", "project", "task", "milestone", "update", "handover"] as const;

/** Hot reads of the Batch 01–03 screens (Overview, My work, Directory, Project, Tasks, Inbox, Search, Teams, Calendar, Updates). */
export function hotReads(target: HotReadTarget): HotRead[] {
  const project = encodeURIComponent(target.projectId);
  const task = encodeURIComponent(target.taskId);
  const team = encodeURIComponent(target.teamId);
  const q = encodeURIComponent(target.searchTerm);
  const plus = (days: number) => new Date(Date.parse(`${target.today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  return [
    { name: "overview.summary", path: "/api/v1/projects/summary" },
    { name: "my-work", path: "/api/v1/me/work" },
    { name: "directory.list", path: "/api/v1/projects" },
    { name: "directory.filter.lifecycle", path: "/api/v1/projects?lifecycle=active" },
    { name: "directory.filter.team", path: `/api/v1/projects?teamId=${team}` },
    { name: "directory.filter.health", path: "/api/v1/projects?health=at_risk" },
    { name: "directory.filter.q", path: "/api/v1/projects?q=project%200" },
    { name: "project.detail", path: `/api/v1/projects/${project}` },
    { name: "project.health", path: `/api/v1/projects/${project}/health` },
    { name: "project.milestones", path: `/api/v1/projects/${project}/milestones` },
    { name: "project.dependencies", path: `/api/v1/projects/${project}/dependencies` },
    { name: "project.blockers", path: `/api/v1/projects/${project}/blockers` },
    { name: "project.updates", path: `/api/v1/projects/${project}/updates` },
    { name: "project.handovers", path: `/api/v1/projects/${project}/handovers` },
    { name: "task.list", path: `/api/v1/projects/${project}/tasks` },
    { name: "task.list.filter", path: `/api/v1/projects/${project}/tasks?status=ready&status=in_progress&priority=1` },
    { name: "task.detail", path: `/api/v1/tasks/${task}` },
    { name: "task.activity", path: `/api/v1/tasks/${task}/activity` },
    { name: "task.comments", path: `/api/v1/tasks/${task}/comments` },
    { name: "inbox.action", path: "/api/v1/inbox?tab=action" },
    { name: "inbox.updates", path: "/api/v1/inbox?tab=updates" },
    { name: "inbox.unread-count", path: "/api/v1/inbox/unread-count" },
    ...SEARCH_KINDS.map((kind) => ({ name: `search.${kind}`, path: `/api/v1/search?q=${q}&type=${kind}` })),
    { name: "team-workspaces.list", path: "/api/v1/team-workspaces" },
    { name: "team-workspace.detail", path: `/api/v1/team-workspaces/${team}` },
    { name: "calendar", path: `/api/v1/calendar?from=${plus(-7)}&to=${plus(27)}` },
    { name: "weekly-summary", path: `/api/v1/weekly-summary?weekStart=${target.weekStart}` },
    { name: "checkins.missing", path: "/api/v1/checkins/missing", leadersOnly: true },
    { name: "checkins.today", path: "/api/v1/checkins/today" },
  ];
}

export interface RecordedStatement {
  sql: string;
  values: Cell[];
}

interface D1StatementLike {
  bind(...values: Cell[]): D1StatementLike;
  all(): Promise<{ results?: unknown[] }>;
}

interface D1Like {
  prepare(sql: string): D1StatementLike;
  batch(statements: unknown[]): Promise<unknown>;
}

/**
 * A D1 binding that forwards everything to `real` and records each prepared
 * statement with the values bound to it. Bound statements returned to the
 * caller are the real ones, so `batch()` receives genuine statements.
 */
export function createRecordingD1<T extends object>(real: T, statements: RecordedStatement[]): T {
  const unwrap = new WeakMap<object, object>();
  return new Proxy(real, {
    get(target, property) {
      if (property === "prepare") {
        return (sql: string) => {
          const prepared = (target as unknown as D1Like).prepare(sql);
          const record: RecordedStatement = { sql, values: [] };
          statements.push(record);
          const wrapped = new Proxy(prepared as object, {
            get(statement, key) {
              if (key === "bind") {
                return (...values: Cell[]) => {
                  record.values = values;
                  return (statement as D1StatementLike).bind(...values);
                };
              }
              const value = Reflect.get(statement, key, statement) as unknown;
              return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(statement) : value;
            },
          });
          unwrap.set(wrapped, prepared as object);
          return wrapped;
        };
      }
      if (property === "batch") {
        return (list: object[]) => (target as unknown as D1Like).batch(list.map((item) => unwrap.get(item) ?? item));
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

export interface PlanStep {
  detail: string;
}

export interface StatementPlan {
  sql: string;
  steps: string[];
  /** `SCAN <table>` steps without any index over a table in `largeTables`. */
  fullScans: string[];
  /** `SCAN <table> USING [COVERING] INDEX` steps over a large table (whole-index walk). */
  indexScans: string[];
}

/** Tables that hold envelope volume; a plain `SCAN` of one is a regression. */
export const ENVELOPE_LARGE_TABLES = [
  "task", "task_activity", "comment", "project_update", "notification", "file_object", "file_revision",
  "upload_reservation", "task_evidence", "blocker", "milestone_task", "task_dependency", "handover",
  "handover_event", "daily_checkin", "session", "comment_assignment",
] as const;

/**
 * Full scans present when TASK-094 first measured the envelope (Batch 03
 * baseline), per hot read and table, each with its measured follow-up in
 * `docs/evidence/batch-03/validation-envelope.md`. `envelope-smoke` fails on
 * any full scan outside this list, so a new unindexed hot query is caught;
 * removing an entry once its fix lands keeps the guard tight.
 */
export const ENVELOPE_BASELINE_FULL_SCANS: Readonly<Record<string, readonly string[]>> = {
  // Materialized visible-project CTE joined to each kind: the planner walks
  // the kind's table and probes the CTE instead of seeking by `project_id`.
  "search.all": ["task", "project_update", "handover"],
  "search.project": ["task", "project_update", "handover"],
  "search.task": ["task", "project_update", "handover"],
  "search.milestone": ["task", "project_update", "handover"],
  "search.update": ["task", "project_update", "handover"],
  "search.handover": ["task", "project_update", "handover"],
  // `sending_team_id = ? OR receiving_team_id = ?` has no index.
  "team-workspace.detail": ["handover"],
  // Week-bounded `created_at` / `status_changed_at` / `resolved_at` ranges have no index.
  "weekly-summary": ["task", "blocker", "handover_event"],
  // Day-bounded `task_activity.created_at` range has no index.
  "checkins.today": ["task_activity"],
};

/** Scanned table of a `SCAN <table> ...` step. */
export function scannedTable(step: string): string {
  return (SCAN_PATTERN.exec(step.trim())?.[1] ?? "").replace(/^"|"$/g, "");
}

/** Full scans of `plans` for hot read `read` that the Batch 03 baseline does not list. */
export function unexpectedFullScans(read: string, plans: readonly StatementPlan[]): string[] {
  const allowed = ENVELOPE_BASELINE_FULL_SCANS[read] ?? [];
  return plans.flatMap((plan) => plan.fullScans.filter((step) => !allowed.includes(scannedTable(step))));
}

/** Read statements worth planning: plain `SELECT`/`WITH` (writes are planned through their own `WHERE` reads). */
export function isPlannedRead(sql: string): boolean {
  return /^\s*(select|with)\b/i.test(sql);
}

const SCAN_PATTERN = /^SCAN (\S+)(?: AS \S+)?(.*)$/;

/** Classifies `EXPLAIN QUERY PLAN` detail lines. */
export function classifyPlan(sql: string, steps: string[], largeTables: readonly string[] = ENVELOPE_LARGE_TABLES): StatementPlan {
  const fullScans: string[] = [];
  const indexScans: string[] = [];
  for (const step of steps) {
    const match = SCAN_PATTERN.exec(step.trim());
    if (!match) continue;
    const name = (match[1] as string).replace(/^"|"$/g, "");
    if (!largeTables.includes(name)) continue;
    if (/USING (COVERING )?INDEX|USING INTEGER PRIMARY KEY/.test(match[2] ?? "")) {
      indexScans.push(step);
    } else {
      fullScans.push(step);
    }
  }
  return { sql, steps, fullScans, indexScans };
}

/** Runs `EXPLAIN QUERY PLAN` for each distinct read statement on `d1`. */
export async function explainStatements(
  d1: D1Like,
  statements: readonly RecordedStatement[],
  largeTables: readonly string[] = ENVELOPE_LARGE_TABLES,
): Promise<StatementPlan[]> {
  const seen = new Set<string>();
  const plans: StatementPlan[] = [];
  for (const statement of statements) {
    if (!isPlannedRead(statement.sql) || seen.has(statement.sql)) continue;
    seen.add(statement.sql);
    const result = await d1.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).bind(...statement.values).all();
    const steps = (result.results ?? []).map((row) => String((row as { detail?: unknown }).detail ?? ""));
    plans.push(classifyPlan(statement.sql, steps, largeTables));
  }
  return plans;
}
