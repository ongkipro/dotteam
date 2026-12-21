import { MEMBER_ROLES, MEMBER_STATUSES } from "./auth-schema";
import { PROJECT_LIFECYCLES, PROJECT_REPORTING_MODES } from "./domain-schema";
import {
  ACTION_REQUIRED_NOTIFICATION_KINDS,
  BLOCKER_IMPACT_MAX_LENGTH,
  BLOCKER_NEXT_ACTION_MAX_LENGTH,
  BLOCKER_STATUSES,
  COMMENT_BODY_MAX_LENGTH,
  DAILY_CHECKIN_NOTE_MAX_LENGTH,
  EXECUTION_REASON_MAX_LENGTH,
  PROJECT_UPDATE_STATUSES,
  PROJECT_UPDATE_TEXT_MAX_LENGTH,
  TASK_ACTIVITY_KINDS,
  TASK_CHECKLIST_LABEL_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_EVIDENCE_KINDS,
  TASK_EVIDENCE_LABEL_MAX_LENGTH,
  TASK_EVIDENCE_URL_MAX_LENGTH,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TITLE_MAX_LENGTH,
} from "./execution-schema";

// Allowlist and typed column specs for the guarded D1 mutation (TASK-006,
// TASK-033, TASK-036, TASK-057). Every SQL identifier the guard writes comes
// from this file, never from caller input, and every value is checked against
// its column spec before any SQL runs, so a bad value is a field error instead
// of a raw SQLite constraint error. Every SQL fragment in a spec here is fixed
// text over allowlisted identifiers; caller values reach it only as bound
// parameters.

/** Upper bound for opaque ids (user, team, project) and other identifiers. */
export const MAX_IDENTIFIER_LENGTH = 128;
/** Team and project display names (TASK-039: 1-120 characters after trim). */
export const NAME_MAX_LENGTH = 120;
/** NFKC and lowercasing can lengthen a name; the normalized key gets 4x room. */
export const NAME_NORMALIZED_MAX_LENGTH = 4 * NAME_MAX_LENGTH;
export const PROJECT_BRIEF_MAX_LENGTH = 4000;

const SQL_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * Double-quotes an allowlisted SQL identifier. Rejects anything that is not a
 * plain lowercase identifier, so a quote can never be smuggled in.
 */
export function quoteIdentifier(name: string): string {
  if (!SQL_IDENTIFIER_PATTERN.test(name)) {
    throw new TypeError(`${JSON.stringify(name)} is not a plain SQL identifier`);
  }
  return `"${name}"`;
}

/** Lengths count UTF-16 code units (`String.length`), as Zod `.max()` does. */
export type GuardedColumnSpec =
  | {
      type: "text";
      nullable: boolean;
      minLength: number;
      maxLength: number;
      enum?: readonly string[];
    }
  | { type: "integer"; nullable: boolean; enum: readonly number[] }
  /** Safe integer in `[min, max]`. */
  | { type: "integer_range"; nullable: boolean; min: number; max: number }
  /** `YYYY-MM-DD` that SQLite `date()` returns unchanged (the table CHECK). */
  | { type: "calendar_date"; nullable: boolean }
  /**
   * DEC-029 UTC instant `YYYY-MM-DDTHH:MM:SSZ` that SQLite `strftime` returns
   * unchanged (the `*_at` CHECK).
   */
  | { type: "utc_timestamp"; nullable: boolean };

export type GuardedColumnValue = string | number | null;

const identifierColumn = {
  type: "text",
  nullable: false,
  minLength: 1,
  maxLength: MAX_IDENTIFIER_LENGTH,
} as const satisfies GuardedColumnSpec;
const nameColumn = {
  type: "text",
  nullable: false,
  minLength: 1,
  maxLength: NAME_MAX_LENGTH,
} as const satisfies GuardedColumnSpec;
const nameNormalizedColumn = {
  type: "text",
  nullable: false,
  minLength: 1,
  maxLength: NAME_NORMALIZED_MAX_LENGTH,
} as const satisfies GuardedColumnSpec;
const zeroOrOneColumn = {
  type: "integer",
  nullable: false,
  enum: [0, 1],
} as const satisfies GuardedColumnSpec;
const nullableIdentifierColumn = { ...identifierColumn, nullable: true } as const satisfies GuardedColumnSpec;
const utcTimestampColumn = { type: "utc_timestamp", nullable: true } as const satisfies GuardedColumnSpec;
const calendarDateColumn = { type: "calendar_date", nullable: false } as const satisfies GuardedColumnSpec;
const nullableCalendarDateColumn = { type: "calendar_date", nullable: true } as const satisfies GuardedColumnSpec;

function textColumn(minLength: number, maxLength: number, nullable = false) {
  return { type: "text", nullable, minLength, maxLength } as const satisfies GuardedColumnSpec;
}

function textEnumColumn<const TValues extends readonly string[]>(values: TValues, nullable = false) {
  return {
    type: "text",
    nullable,
    minLength: 1,
    maxLength: MAX_IDENTIFIER_LENGTH,
    enum: values,
  } as const satisfies GuardedColumnSpec;
}

/**
 * One bound parameter of a guard-computed column: a fresh UUID, the acting
 * user's id, or the (validated) caller value of another column of the same
 * row.
 */
export type GuardedDerivedParam = "new_id" | "actor" | { column: string };

/**
 * A column the guard computes inside the statement; never a caller column.
 * `sql` is a fixed expression whose `?` bind `params` in order. In a child
 * INSERT it may read the stamped root row as `"root"`.
 */
export interface GuardedDerivedColumn {
  sql: string;
  params: readonly GuardedDerivedParam[];
}

const NEW_ID: GuardedDerivedColumn = { sql: "?", params: ["new_id"] };
const ACTOR_ID: GuardedDerivedColumn = { sql: "?", params: ["actor"] };
const ROOT_VERSION: GuardedDerivedColumn = { sql: `"root"."version"`, params: [] };

function rootColumn(name: string): GuardedDerivedColumn {
  return { sql: `"root".${quoteIdentifier(name)}`, params: [] };
}

/** The project of the task the stamped root row points at through `task_id`. */
const PROJECT_OF_ROOT_TASK: GuardedDerivedColumn = {
  sql: `(SELECT "root_task"."project_id" FROM "task" AS "root_task" WHERE "root_task"."id" = "root"."task_id")`,
  params: [],
};

/** 1 exactly for the action kinds, as the `notification_action_required_check` CHECK requires. */
const NOTIFICATION_ACTION_REQUIRED: GuardedDerivedColumn = {
  sql: `(? IN (${ACTION_REQUIRED_NOTIFICATION_KINDS.map((kind) => `'${kind}'`).join(", ")}))`,
  params: [{ column: "kind" }],
};

/** `<kind>:<root id>:<root version>` for a notification about a versioned task or blocker. */
const VERSIONED_SOURCE_DEDUP_KEY: GuardedDerivedColumn = {
  sql: `? || ':' || "root"."id" || ':' || "root"."version"`,
  params: [{ column: "kind" }],
};

/** `<kind>:<commented task or update id>:<comment id>` for a mention. */
const COMMENT_DEDUP_KEY: GuardedDerivedColumn = {
  sql: `? || ':' || COALESCE("root"."task_id", "root"."project_update_id") || ':' || "root"."id"`,
  params: [{ column: "kind" }],
};

/**
 * Notification kinds per source table (`B02-L2-17`); the guard binds the
 * source key column (`task_id`, `blocker_id`, `comment_id`) from the root row,
 * so a kind always matches the source key that is set.
 */
export const NOTIFICATION_KINDS_BY_SOURCE = {
  task: ["task_assigned", "review_requested", "changes_requested", "task_accepted", "task_reopened"],
  blocker: ["blocker_assigned"],
  comment: ["mentioned"],
} as const;
export type NotificationSourceTable = keyof typeof NOTIFICATION_KINDS_BY_SOURCE;

/** Caller columns of a task activity entry; task, project and actor come from the guard. */
const taskActivityColumns = {
  kind: textEnumColumn(TASK_ACTIVITY_KINDS),
  from_status: textEnumColumn(TASK_STATUSES, true),
  to_status: textEnumColumn(TASK_STATUSES, true),
  reason: textColumn(0, EXECUTION_REASON_MAX_LENGTH, true),
} as const;

/** `task_activity` child of a row that points at its task through `task_id`. */
const taskActivityOfTaskRow = {
  parentColumn: "task_id",
  rootKeyColumn: "task_id",
  columns: taskActivityColumns,
  derivedColumns: { id: NEW_ID, project_id: PROJECT_OF_ROOT_TASK, actor_user_id: ACTOR_ID },
  insertOnly: true,
} as const satisfies GuardedChildTableSpec;

function notificationChild<const TKinds extends readonly string[]>(
  parentColumn: string,
  kinds: TKinds,
  projectId: GuardedDerivedColumn,
  dedupKey: GuardedDerivedColumn,
) {
  return {
    parentColumn,
    columns: { recipient_user_id: identifierColumn, kind: textEnumColumn(kinds) },
    derivedColumns: {
      id: NEW_ID,
      action_required: NOTIFICATION_ACTION_REQUIRED,
      project_id: projectId,
      actor_user_id: ACTOR_ID,
      source_version: ROOT_VERSION,
      dedup_key: dedupKey,
    },
    notActorColumns: ["recipient_user_id"],
    insertOnly: true,
  } as const satisfies GuardedChildTableSpec;
}

interface GuardedChildTableSpec {
  /** Child column that always holds the root row's key; bound by the guard. */
  parentColumn: string;
  /**
   * Root column whose value `parentColumn` holds, read from the stamped root
   * row inside the statement; the root `id` when unset.
   */
  rootKeyColumn?: string;
  /** Columns a child insert sets or a child delete matches on. */
  columns: Record<string, GuardedColumnSpec>;
  /**
   * Columns every child insert gets from the guard (ids, the actor, the
   * root's project and version); a caller can never set them.
   */
  derivedColumns?: Record<string, GuardedDerivedColumn>;
  /**
   * Insert expressions for caller columns that must reference a row scoped
   * to the root (one `?` for the caller value); a value outside that scope
   * becomes NULL and the NOT NULL column aborts the batch.
   */
  scopedInsertColumns?: Record<string, string>;
  /** Caller columns that must never hold the acting user's id (no self-notification). */
  notActorColumns?: readonly string[];
  /**
   * The guard only deletes rows of this child table, and a delete may match
   * on the parent key alone (every child row of the root).
   */
  deleteOnly?: true;
  /** Append-only history: the guard only inserts rows of this child table. */
  insertOnly?: true;
}

interface GuardedResourceTableSpec {
  columns: Record<string, GuardedColumnSpec>;
  /** Columns a guarded create may set; the rest keep their column default. */
  createColumns: readonly string[];
  /** NOT NULL columns without a default that every create must set. */
  requiredCreateColumns: readonly string[];
  /** Columns a guarded update may change. */
  updateColumns: readonly string[];
  /**
   * NOT NULL column the guard binds to the acting user's id on create, like
   * `parentColumn` on children; never a create column, so a caller value is
   * rejected instead of spoofing the creator.
   */
  createdByColumn?: string;
  /** 0/1 create columns whose value 1 the root INSERT accepts only from an active `owner`. */
  ownerOnlyCreateFlags?: readonly string[];
  /**
   * NOT NULL columns a create computes from its own validated values in SQL
   * (a blocker's or comment's project from its task or update), never from
   * the caller.
   */
  derivedCreateColumns?: Record<string, GuardedDerivedColumn>;
  /** Writable columns whose non-null value must be the acting user's id. */
  actorColumns?: readonly string[];
  /** Calendar-date pair that must satisfy `start <= end` when both are set. */
  dateOrder?: readonly [start: string, end: string];
  /** Child tables whose rows belong to one root row through `parentColumn`. */
  children: Record<string, GuardedChildTableSpec>;
}

/**
 * Versioned root tables the guard may create or update. Every table listed
 * here has `id`, `version`, `last_mutation_id`, `created_at` and `updated_at`.
 */
export const GUARDED_RESOURCE_TABLES = {
  team: {
    columns: { name: nameColumn, name_normalized: nameNormalizedColumn },
    createColumns: ["name", "name_normalized"],
    requiredCreateColumns: ["name", "name_normalized"],
    updateColumns: ["name", "name_normalized"],
    children: {
      team_membership: { parentColumn: "team_id", columns: { user_id: identifierColumn } },
    },
  },
  project: {
    columns: {
      name: nameColumn,
      name_normalized: nameNormalizedColumn,
      brief: { type: "text", nullable: false, minLength: 0, maxLength: PROJECT_BRIEF_MAX_LENGTH },
      owner_user_id: identifierColumn,
      created_by_user_id: identifierColumn,
      needs_owner: zeroOrOneColumn,
      lifecycle: {
        type: "text",
        nullable: false,
        minLength: 1,
        maxLength: MAX_IDENTIFIER_LENGTH,
        enum: PROJECT_LIFECYCLES,
      },
      reporting_mode: {
        type: "text",
        nullable: false,
        minLength: 1,
        maxLength: MAX_IDENTIFIER_LENGTH,
        enum: PROJECT_REPORTING_MODES,
      },
      requires_owner_approval: zeroOrOneColumn,
      start_date: { type: "calendar_date", nullable: true },
      target_date: { type: "calendar_date", nullable: true },
    },
    createColumns: [
      "name",
      "name_normalized",
      "brief",
      "owner_user_id",
      "reporting_mode",
      "requires_owner_approval",
      "start_date",
      "target_date",
    ],
    requiredCreateColumns: ["name", "name_normalized", "owner_user_id"],
    updateColumns: ["owner_user_id", "needs_owner", "lifecycle"],
    createdByColumn: "created_by_user_id",
    ownerOnlyCreateFlags: ["requires_owner_approval"],
    dateOrder: ["start_date", "target_date"],
    children: {
      project_team: { parentColumn: "project_id", columns: { team_id: identifierColumn } },
    },
  },
  member: {
    columns: {
      role: {
        type: "text",
        nullable: false,
        minLength: 1,
        maxLength: MAX_IDENTIFIER_LENGTH,
        enum: MEMBER_ROLES,
      },
      status: {
        type: "text",
        nullable: false,
        minLength: 1,
        maxLength: MAX_IDENTIFIER_LENGTH,
        enum: MEMBER_STATUSES,
      },
    },
    createColumns: [],
    requiredCreateColumns: [],
    updateColumns: ["role", "status"],
    // TASK-051 offboarding: rows of the member's user that a suspension or
    // removal deletes in the same batch that stamps the `member` row.
    children: {
      session: { parentColumn: "user_id", rootKeyColumn: "user_id", columns: {}, deleteOnly: true },
      // Better Auth stores a reset token as `identifier` = hash of
      // `reset-password:<token>` (`verification.storeIdentifier: "hashed"`)
      // and `value` = the user id, so the prefix is not visible in D1 and the
      // rows are matched on `value`.
      // lazy: assumes password reset is the only verification kind keyed by
      // `value` = user id; revisit when email verification or another Better
      // Auth plugin adds `verification` rows.
      verification: { parentColumn: "value", rootKeyColumn: "user_id", columns: {}, deleteOnly: true },
      team_membership: { parentColumn: "user_id", rootKeyColumn: "user_id", columns: {}, deleteOnly: true },
    },
  },
  // TASK-057 daily-execution roots (migration 0005). Creator columns, every
  // child's task, project and actor, and a blocker's or comment's project are
  // bound by the guard, never taken from the caller.
  task: {
    columns: {
      project_id: identifierColumn,
      title: textColumn(1, TASK_TITLE_MAX_LENGTH),
      title_normalized: textColumn(1, 4 * TASK_TITLE_MAX_LENGTH),
      description: textColumn(0, TASK_DESCRIPTION_MAX_LENGTH),
      status: textEnumColumn(TASK_STATUSES),
      priority: { type: "integer", nullable: false, enum: TASK_PRIORITIES },
      assignee_user_id: nullableIdentifierColumn,
      reviewer_user_id: nullableIdentifierColumn,
      start_date: nullableCalendarDateColumn,
      due_date: nullableCalendarDateColumn,
      status_changed_at: { type: "utc_timestamp", nullable: false },
    },
    createColumns: [
      "project_id",
      "title",
      "title_normalized",
      "description",
      "priority",
      "assignee_user_id",
      "reviewer_user_id",
      "start_date",
      "due_date",
    ],
    requiredCreateColumns: ["project_id", "title", "title_normalized"],
    updateColumns: [
      "title",
      "title_normalized",
      "description",
      "status",
      "priority",
      "assignee_user_id",
      "reviewer_user_id",
      "start_date",
      "due_date",
      "status_changed_at",
    ],
    createdByColumn: "created_by_user_id",
    dateOrder: ["start_date", "due_date"],
    children: {
      task_activity: {
        parentColumn: "task_id",
        columns: taskActivityColumns,
        derivedColumns: { id: NEW_ID, project_id: rootColumn("project_id"), actor_user_id: ACTOR_ID },
        insertOnly: true,
      },
      notification: notificationChild(
        "task_id",
        NOTIFICATION_KINDS_BY_SOURCE.task,
        rootColumn("project_id"),
        VERSIONED_SOURCE_DEDUP_KEY,
      ),
      // TASK-063: a leader deletes one checklist item of the stamped task (`B02-L2-07`).
      task_checklist_item: { parentColumn: "task_id", columns: { id: identifierColumn }, deleteOnly: true },
    },
  },
  task_checklist_item: {
    columns: {
      task_id: identifierColumn,
      label: textColumn(1, TASK_CHECKLIST_LABEL_MAX_LENGTH),
      required: zeroOrOneColumn,
      position: { type: "integer_range", nullable: false, min: 0, max: Number.MAX_SAFE_INTEGER },
      completed_at: utcTimestampColumn,
      completed_by_user_id: nullableIdentifierColumn,
    },
    createColumns: ["task_id", "label", "required", "position"],
    requiredCreateColumns: ["task_id", "label", "position"],
    updateColumns: ["label", "required", "position", "completed_at", "completed_by_user_id"],
    actorColumns: ["completed_by_user_id"],
    children: { task_activity: taskActivityOfTaskRow },
  },
  task_evidence: {
    columns: {
      task_id: identifierColumn,
      kind: textEnumColumn(TASK_EVIDENCE_KINDS),
      file_revision_id: nullableIdentifierColumn,
      url: textColumn(1, TASK_EVIDENCE_URL_MAX_LENGTH, true),
      label: textColumn(0, TASK_EVIDENCE_LABEL_MAX_LENGTH),
      withdrawn_at: utcTimestampColumn,
      withdrawn_by_user_id: nullableIdentifierColumn,
    },
    createColumns: ["task_id", "kind", "file_revision_id", "url", "label"],
    requiredCreateColumns: ["task_id", "kind"],
    updateColumns: ["withdrawn_at", "withdrawn_by_user_id"],
    createdByColumn: "added_by_user_id",
    actorColumns: ["withdrawn_by_user_id"],
    children: { task_activity: taskActivityOfTaskRow },
  },
  blocker: {
    columns: {
      task_id: identifierColumn,
      owner_user_id: identifierColumn,
      impact: textColumn(1, BLOCKER_IMPACT_MAX_LENGTH),
      next_action: textColumn(1, BLOCKER_NEXT_ACTION_MAX_LENGTH),
      follow_up_date: calendarDateColumn,
      required: zeroOrOneColumn,
      critical: zeroOrOneColumn,
      status: textEnumColumn(BLOCKER_STATUSES),
      resolution_reason: textColumn(1, EXECUTION_REASON_MAX_LENGTH, true),
      resolved_by_user_id: nullableIdentifierColumn,
      resolved_at: utcTimestampColumn,
    },
    createColumns: ["task_id", "owner_user_id", "impact", "next_action", "follow_up_date", "required", "critical"],
    requiredCreateColumns: ["task_id", "owner_user_id", "impact", "next_action", "follow_up_date"],
    updateColumns: [
      "owner_user_id",
      "impact",
      "next_action",
      "follow_up_date",
      "required",
      "critical",
      "status",
      "resolution_reason",
      "resolved_by_user_id",
      "resolved_at",
    ],
    createdByColumn: "raised_by_user_id",
    derivedCreateColumns: {
      project_id: {
        sql: `(SELECT "create_task"."project_id" FROM "task" AS "create_task" WHERE "create_task"."id" = ?)`,
        params: [{ column: "task_id" }],
      },
    },
    actorColumns: ["resolved_by_user_id"],
    children: {
      task_activity: taskActivityOfTaskRow,
      notification: notificationChild(
        "blocker_id",
        NOTIFICATION_KINDS_BY_SOURCE.blocker,
        PROJECT_OF_ROOT_TASK,
        VERSIONED_SOURCE_DEDUP_KEY,
      ),
    },
  },
  comment: {
    columns: {
      task_id: nullableIdentifierColumn,
      project_update_id: nullableIdentifierColumn,
      reply_to_comment_id: nullableIdentifierColumn,
      body: textColumn(1, COMMENT_BODY_MAX_LENGTH),
    },
    createColumns: ["task_id", "project_update_id", "reply_to_comment_id", "body"],
    requiredCreateColumns: ["body"],
    // Append-only (`B02-L2-12`): no guarded update.
    updateColumns: [],
    createdByColumn: "author_user_id",
    derivedCreateColumns: {
      project_id: {
        sql: `COALESCE(
          (SELECT "create_task"."project_id" FROM "task" AS "create_task" WHERE "create_task"."id" = ?),
          (SELECT "create_update"."project_id" FROM "project_update" AS "create_update" WHERE "create_update"."id" = ?))`,
        params: [{ column: "task_id" }, { column: "project_update_id" }],
      },
    },
    children: {
      comment_mention: { parentColumn: "comment_id", columns: { user_id: identifierColumn }, insertOnly: true },
      notification: notificationChild(
        "comment_id",
        NOTIFICATION_KINDS_BY_SOURCE.comment,
        rootColumn("project_id"),
        COMMENT_DEDUP_KEY,
      ),
    },
  },
  project_update: {
    columns: {
      project_id: identifierColumn,
      status: textEnumColumn(PROJECT_UPDATE_STATUSES),
      period_start: calendarDateColumn,
      period_end: calendarDateColumn,
      summary: textColumn(1, PROJECT_UPDATE_TEXT_MAX_LENGTH),
      active_work: textColumn(0, PROJECT_UPDATE_TEXT_MAX_LENGTH),
      next_steps: textColumn(0, PROJECT_UPDATE_TEXT_MAX_LENGTH),
      posted_at: utcTimestampColumn,
      amended_at: utcTimestampColumn,
    },
    createColumns: ["project_id", "period_start", "period_end", "summary", "active_work", "next_steps"],
    requiredCreateColumns: ["project_id", "period_start", "period_end", "summary"],
    updateColumns: [
      "status",
      "period_start",
      "period_end",
      "summary",
      "active_work",
      "next_steps",
      "posted_at",
      "amended_at",
    ],
    createdByColumn: "author_user_id",
    dateOrder: ["period_start", "period_end"],
    children: {
      // A revision copies the stamped root row, so it always matches what was written.
      project_update_revision: {
        parentColumn: "project_update_id",
        columns: {},
        derivedColumns: {
          id: NEW_ID,
          revision_number: {
            sql: `(SELECT COALESCE(MAX("revision"."revision_number"), 0) + 1 FROM "project_update_revision" AS "revision" WHERE "revision"."project_update_id" = "root"."id")`,
            params: [],
          },
          period_start: rootColumn("period_start"),
          period_end: rootColumn("period_end"),
          summary: rootColumn("summary"),
          active_work: rootColumn("active_work"),
          next_steps: rootColumn("next_steps"),
        },
        insertOnly: true,
      },
      project_update_task: {
        parentColumn: "project_update_id",
        columns: { task_id: identifierColumn },
        // Only a task of the update's own project.
        scopedInsertColumns: {
          task_id: `(SELECT "scoped_task"."id" FROM "task" AS "scoped_task" WHERE "scoped_task"."id" = ? AND "scoped_task"."project_id" = "root"."project_id")`,
        },
      },
    },
  },
  daily_checkin: {
    columns: {
      wib_date: calendarDateColumn,
      note: textColumn(0, DAILY_CHECKIN_NOTE_MAX_LENGTH),
    },
    createColumns: ["wib_date", "note"],
    requiredCreateColumns: ["wib_date"],
    updateColumns: ["note"],
    createdByColumn: "user_id",
    children: {
      daily_checkin_task: {
        parentColumn: "daily_checkin_id",
        columns: { task_id: identifierColumn, to_status: textEnumColumn(TASK_STATUSES) },
      },
    },
  },
} as const satisfies Record<string, GuardedResourceTableSpec>;

type Tables = typeof GUARDED_RESOURCE_TABLES;
export type GuardedResourceTable = keyof Tables;
export type GuardedMutableColumn<TTable extends GuardedResourceTable> =
  Tables[TTable]["updateColumns"][number];
export type GuardedCreateColumn<TTable extends GuardedResourceTable> =
  Tables[TTable]["createColumns"][number];
export type GuardedChildTable<TTable extends GuardedResourceTable> = keyof Tables[TTable]["children"] &
  string;
export type GuardedChildColumn<
  TTable extends GuardedResourceTable,
  TChild extends GuardedChildTable<TTable>,
> = Tables[TTable]["children"][TChild] extends { columns: infer TColumns }
  ? keyof TColumns & string
  : never;

export type GuardedMutationChanges<TTable extends GuardedResourceTable> = Partial<
  Record<GuardedMutableColumn<TTable>, GuardedColumnValue>
>;
export type GuardedCreateValues<TTable extends GuardedResourceTable> = Partial<
  Record<GuardedCreateColumn<TTable>, GuardedColumnValue>
>;

/**
 * A child row write gated on the root row's `last_mutation_id` stamp. Inserts
 * set every caller column (never `parentColumn` or a derived column); deletes
 * match on at least one child column and always on `parentColumn = root id`.
 */
export type GuardedChildStatement<TTable extends GuardedResourceTable> = {
  [TChild in GuardedChildTable<TTable>]:
    | (Tables[TTable]["children"][TChild] extends { deleteOnly: true }
        ? never
        : {
            kind: "insert";
            table: TChild;
            values: Record<GuardedChildColumn<TTable, TChild>, GuardedColumnValue>;
          })
    | (Tables[TTable]["children"][TChild] extends { insertOnly: true }
        ? never
        : {
            kind: "delete";
            table: TChild;
            where: Partial<Record<GuardedChildColumn<TTable, TChild>, GuardedColumnValue>>;
          });
}[GuardedChildTable<TTable>];

export function isGuardedResourceTable(value: unknown): value is GuardedResourceTable {
  return typeof value === "string" && Object.hasOwn(GUARDED_RESOURCE_TABLES, value);
}

export function guardedTableSpec(table: GuardedResourceTable): GuardedResourceTableSpec {
  return GUARDED_RESOURCE_TABLES[table];
}

export function isGuardedMutableColumn<TTable extends GuardedResourceTable>(
  table: TTable,
  column: string,
): column is GuardedMutableColumn<TTable> {
  return (guardedTableSpec(table).updateColumns as readonly string[]).includes(column);
}

export function isGuardedCreateColumn<TTable extends GuardedResourceTable>(
  table: TTable,
  column: string,
): column is GuardedCreateColumn<TTable> {
  return (guardedTableSpec(table).createColumns as readonly string[]).includes(column);
}

/**
 * `true` when a create sets an owner-only flag of `table` to 1; the root INSERT
 * then requires an active `owner` actor in SQL and the orchestration answers
 * any other actor with `FORBIDDEN`.
 */
export function guardedCreateRequiresOwner(table: GuardedResourceTable, values: unknown): boolean {
  const flags = guardedTableSpec(table).ownerOnlyCreateFlags ?? [];
  return isPlainRecord(values) && flags.some((column) => values[column] === 1);
}

/** `true` when `name` is an allowlisted child table of any guarded root table. */
export function isGuardedChildTableName(name: unknown): boolean {
  return (
    typeof name === "string" &&
    Object.values(GUARDED_RESOURCE_TABLES).some((spec) => Object.hasOwn(spec.children, name))
  );
}

/** Child table spec of `table`, or `null` when `child` is not allowlisted for it. */
export function guardedChildTableSpec(
  table: GuardedResourceTable,
  child: unknown,
): GuardedChildTableSpec | null {
  const children = guardedTableSpec(table).children;
  return typeof child === "string" && Object.hasOwn(children, child)
    ? (children[child] ?? null)
    : null;
}

/**
 * Checks one value against its column spec. Returns `null` when the value is
 * valid, otherwise a short message for a field error.
 */
export function checkGuardedColumnValue(spec: GuardedColumnSpec, value: unknown): string | null {
  if (value === null) {
    return spec.nullable ? null : "must not be null";
  }
  switch (spec.type) {
    case "text":
      if (typeof value !== "string") {
        return "must be a string";
      }
      if (value.length < spec.minLength || value.length > spec.maxLength) {
        return spec.minLength === 0
          ? `must be at most ${spec.maxLength} characters`
          : `must be ${spec.minLength}-${spec.maxLength} characters`;
      }
      if (spec.enum !== undefined && !spec.enum.includes(value)) {
        return `must be one of ${spec.enum.join(", ")}`;
      }
      return null;
    case "integer":
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        return "must be an integer";
      }
      return spec.enum.includes(value) ? null : `must be one of ${spec.enum.join(", ")}`;
    case "integer_range":
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        return "must be an integer";
      }
      return value >= spec.min && value <= spec.max ? null : `must be ${spec.min}-${spec.max}`;
    case "calendar_date":
      return typeof value === "string" && isCalendarDate(value)
        ? null
        : "must be a calendar date YYYY-MM-DD";
    case "utc_timestamp":
      return typeof value === "string" && isUtcTimestamp(value)
        ? null
        : "must be a UTC instant YYYY-MM-DDTHH:MM:SSZ";
  }
}

/** Same acceptance as the DEC-029 `x IS strftime('%Y-%m-%dT%H:%M:%SZ', x)` CHECK. */
function isUtcTimestamp(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(value);
  if (match === null || !isCalendarDate(match[1] ?? "")) {
    return false;
  }
  const [hour, minute, second] = [match[2], match[3], match[4]].map((part) =>
    Number.parseInt(part ?? "", 10),
  ) as [number, number, number];
  return hour < 24 && minute < 60 && second < 60;
}

/** Same acceptance as the `date(x) IS x` CHECK: a real `YYYY-MM-DD` day. */
function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [match[1], match[2], match[3]].map((part) =>
    Number.parseInt(part ?? "", 10),
  ) as [number, number, number];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** At most this many child statements per guarded mutation (D1 statement budget). */
export const MAX_CHILD_STATEMENTS = 50;

/** One field error of a rejected command; `field` is a dotted path into the command. */
export interface GuardedFieldError {
  field: string;
  message: string;
}

function fieldPath(path: string, name: string): string {
  return path === "" ? name : `${path}.${name}`;
}

/** A plain object (literal or null-prototype), never an array or class instance. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Own entries whose value is not `undefined` (absent on the wire). */
export function definedEntries(record: Record<string, unknown>): [string, unknown][] {
  return Object.entries(record).filter(([, value]) => value !== undefined);
}

function validateColumns(
  table: GuardedResourceTable,
  record: unknown,
  allowed: readonly string[],
  path: string,
): GuardedFieldError[] {
  if (!isPlainRecord(record)) {
    return [{ field: path, message: "must be an object" }];
  }
  const spec = guardedTableSpec(table);
  const errors: GuardedFieldError[] = [];
  for (const [column, value] of definedEntries(record)) {
    const columnSpec = allowed.includes(column) ? spec.columns[column] : undefined;
    const message =
      columnSpec === undefined
        ? `is not a writable column of ${table}`
        : checkGuardedColumnValue(columnSpec, value);
    if (message !== null) {
      errors.push({ field: fieldPath(path, column), message });
    }
  }
  // Checked whenever both dates are writable valid calendar dates, so an
  // unrelated invalid field never hides an inverted date range.
  if (spec.dateOrder !== undefined) {
    const [start, end] = spec.dateOrder;
    const [startValue, endValue] = [record[start], record[end]];
    if (
      allowed.includes(start) &&
      allowed.includes(end) &&
      typeof startValue === "string" &&
      typeof endValue === "string" &&
      isCalendarDate(startValue) &&
      isCalendarDate(endValue) &&
      startValue > endValue
    ) {
      errors.push({ field: fieldPath(path, end), message: `must not be before ${start}` });
    }
  }
  return errors;
}

function validateChildColumns(
  spec: GuardedChildTableSpec,
  record: unknown,
  requireEvery: boolean,
  path: string,
): GuardedFieldError[] {
  if (!isPlainRecord(record)) {
    return [{ field: path, message: "must be an object" }];
  }
  const errors: GuardedFieldError[] = [];
  const entries = definedEntries(record);
  for (const [column, value] of entries) {
    const columnSpec = Object.hasOwn(spec.columns, column) ? spec.columns[column] : undefined;
    const message =
      columnSpec === undefined ? "is not a column of this child table" : checkGuardedColumnValue(columnSpec, value);
    if (message !== null) {
      errors.push({ field: fieldPath(path, column), message });
    }
  }
  if (requireEvery) {
    for (const column of Object.keys(spec.columns)) {
      if (record[column] === undefined) {
        errors.push({ field: fieldPath(path, column), message: "is required" });
      }
    }
  } else if (entries.length === 0 && spec.deleteOnly !== true) {
    errors.push({ field: path, message: "must match on at least one column" });
  }
  return errors;
}

/** Top-level fields of a child statement per kind; any other defined field is rejected. */
const CHILD_STATEMENT_FIELDS = {
  insert: ["kind", "table", "values"],
  delete: ["kind", "table", "where"],
} as const;

function validateChildStatement(
  table: GuardedResourceTable,
  child: unknown,
  childPath: string,
): GuardedFieldError[] {
  if (!isPlainRecord(child)) {
    return [{ field: childPath, message: "must be an object" }];
  }
  const kind = child.kind;
  if (kind !== "insert" && kind !== "delete") {
    return [{ field: fieldPath(childPath, "kind"), message: "must be insert or delete" }];
  }
  const allowedFields: readonly string[] = CHILD_STATEMENT_FIELDS[kind];
  const errors = definedEntries(child)
    .filter(([field]) => !allowedFields.includes(field))
    .map(([field]) => ({ field: fieldPath(childPath, field), message: `is not a field of a child ${kind}` }));
  const spec = guardedChildTableSpec(table, child.table);
  if (spec === null) {
    errors.push({ field: fieldPath(childPath, "table"), message: `is not a child table of ${table}` });
    return errors;
  }
  if (kind === "insert" && spec.deleteOnly === true) {
    errors.push({ field: fieldPath(childPath, "kind"), message: "must be delete for this child table" });
    return errors;
  }
  if (kind === "delete" && spec.insertOnly === true) {
    errors.push({ field: fieldPath(childPath, "kind"), message: "must be insert for this child table" });
    return errors;
  }
  errors.push(
    ...(kind === "insert"
      ? validateChildColumns(spec, child.values, true, fieldPath(childPath, "values"))
      : validateChildColumns(spec, child.where, false, fieldPath(childPath, "where"))),
  );
  return errors;
}

/** Validates child statements of one root row; `undefined` means none. */
export function validateGuardedChildren(
  table: GuardedResourceTable,
  children: unknown,
  path: string,
): GuardedFieldError[] {
  if (children === undefined) {
    return [];
  }
  if (!Array.isArray(children)) {
    return [{ field: path, message: "must be an array" }];
  }
  if (children.length > MAX_CHILD_STATEMENTS) {
    return [{ field: path, message: `must have at most ${MAX_CHILD_STATEMENTS} statements` }];
  }
  // An index loop, not flatMap, so a hole in a sparse array is an error too.
  const errors: GuardedFieldError[] = [];
  for (let index = 0; index < children.length; index += 1) {
    const child: unknown = Object.hasOwn(children, index) ? children[index] : undefined;
    errors.push(...validateChildStatement(table, child, `${path}[${index}]`));
  }
  return errors;
}

/**
 * Validates the column changes and child statements of one guarded update.
 * Empty `changes` is allowed only with at least one child statement.
 */
export function validateGuardedUpdate(
  table: GuardedResourceTable,
  changes: unknown,
  children: unknown,
  path = "",
): GuardedFieldError[] {
  const changesPath = fieldPath(path, "changes");
  if (guardedTableSpec(table).updateColumns.length === 0) {
    return [{ field: fieldPath(path, "resourceTable"), message: `${table} rows cannot be updated through the guard` }];
  }
  const errors = [
    ...validateColumns(table, changes, guardedTableSpec(table).updateColumns, changesPath),
    ...validateGuardedChildren(table, children, fieldPath(path, "children")),
  ];
  const hasChildren = Array.isArray(children) && children.length > 0;
  if (isPlainRecord(changes) && definedEntries(changes).length === 0 && !hasChildren) {
    errors.push({
      field: changesPath,
      message: "must change at least one column unless a child statement is present",
    });
  }
  return errors;
}

/** Validates the column values and child statements of one guarded create. */
export function validateGuardedCreate(
  table: GuardedResourceTable,
  values: unknown,
  children: unknown,
): GuardedFieldError[] {
  const spec = guardedTableSpec(table);
  if (spec.createColumns.length === 0) {
    return [{ field: "resourceTable", message: `${table} rows cannot be created through the guard` }];
  }
  const errors = [
    ...validateColumns(table, values, spec.createColumns, "values"),
    ...validateGuardedChildren(table, children, "children"),
  ];
  if (isPlainRecord(values)) {
    for (const column of spec.requiredCreateColumns) {
      if (values[column] === undefined) {
        errors.push({ field: `values.${column}`, message: "is required" });
      }
    }
  }
  return errors;
}

/**
 * Checks the values a write binds to the acting user, once `actorId` is
 * known: a root `actorColumns` value is `null` or the actor, and a child
 * `notActorColumns` value (a notification recipient) is never the actor.
 * `recordField` is `changes` for an update and `values` for a create.
 */
export function validateGuardedActorBinding(
  table: GuardedResourceTable,
  record: unknown,
  children: unknown,
  actorId: string,
  recordField: "changes" | "values",
  path = "",
): GuardedFieldError[] {
  const errors: GuardedFieldError[] = [];
  const spec = guardedTableSpec(table);
  if (isPlainRecord(record)) {
    for (const column of spec.actorColumns ?? []) {
      const value = record[column];
      if (value !== undefined && value !== null && value !== actorId) {
        errors.push({ field: fieldPath(fieldPath(path, recordField), column), message: "must be the acting user" });
      }
    }
  }
  if (Array.isArray(children)) {
    for (let index = 0; index < children.length; index += 1) {
      const child: unknown = Object.hasOwn(children, index) ? children[index] : undefined;
      if (!isPlainRecord(child) || child.kind !== "insert" || !isPlainRecord(child.values)) {
        continue;
      }
      const childSpec = guardedChildTableSpec(table, child.table);
      for (const column of childSpec?.notActorColumns ?? []) {
        if (child.values[column] === actorId) {
          errors.push({
            field: fieldPath(fieldPath(path, `children[${index}]`), `values.${column}`),
            message: "must not be the acting user",
          });
        }
      }
    }
  }
  return errors;
}
