import { CLIENT_DELIVERABLES_MAX, PUBLICATION_CADENCE_DAYS_MAX } from "@dotteam/shared/contracts/client-journey";
import {
  CLIENT_CONTACT_EMAIL_MAX_LENGTH,
  CLIENT_CONTACT_PHONE_MAX_LENGTH,
  CLIENT_CONTACT_ROLE_TITLE_MAX_LENGTH,
  CLIENT_RECORD_CONTRACT_REFERENCE_MAX_LENGTH,
  CLIENT_RECORD_NOTES_MAX_LENGTH,
  CLIENT_RECORD_SCOPE_SUMMARY_MAX_LENGTH,
  CLIENT_RECORD_SERVICE_PACKAGE_MAX_LENGTH,
  CLIENT_RECORD_STATUSES,
} from "@dotteam/shared/contracts/clients";
import {
  CONVERSATION_KINDS,
  CONVERSATION_NAME_MAX_LENGTH,
  MESSAGE_MENTIONS_MAX,
  MESSAGE_TEXT_MAX_CODE_POINTS,
} from "@dotteam/shared/contracts/conversations";
import {
  DOCUMENT_ATTACHMENT_LABEL_MAX_LENGTH,
  DOCUMENT_BODY_MAX_LENGTH,
  DOCUMENT_CHANGE_NOTE_MAX_LENGTH,
  DOCUMENT_EXCERPT_MAX_LENGTH,
  DOCUMENT_SEARCH_TEXT_MAX_LENGTH,
} from "@dotteam/shared/contracts/documents";
import { GITHUB_REPO_FULL_NAME_MAX_LENGTH } from "@dotteam/shared/contracts/github-evidence";
import {
  INTEGRATION_REVOKE_REASON_MAX_LENGTH,
  PAT_DISPLAY_PREFIX_LENGTH,
  PAT_LABEL_MAX_LENGTH,
  PAT_TRANSPORT_SCOPES,
  type IntegrationStatus,
} from "@dotteam/shared/contracts/integrations";
import {
  INTAKE_ITEM_DESCRIPTION_MAX_LENGTH,
  INTAKE_ITEM_KINDS,
  INTAKE_ITEM_REASON_MAX_LENGTH,
  INTAKE_ITEM_SOURCE_REF_MAX_LENGTH,
  INTAKE_ITEM_STATUSES,
  SCOPE_CHANGE_REASON_MAX_LENGTH,
  SCOPE_CHANGE_SCHEDULE_DAYS_MAX,
} from "@dotteam/shared/contracts/requests";
import {
  RESOURCE_SCOPE_NAME_MAX_LENGTH,
  RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH,
  RESOURCE_SCOPE_TYPES,
} from "@dotteam/shared/contracts/resource-scope";
import { LIST_SURFACES, SAVED_VIEW_FILTERS_JSON_MAX_LENGTH, SAVED_VIEW_NAME_MAX_LENGTH } from "@dotteam/shared/contracts/saved-views";
import {
  WORKFLOW_RUN_EVENT_KINDS,
  WORKFLOW_RUN_EVIDENCE_KINDS,
  WORKFLOW_RUN_EVIDENCE_LABEL_MAX_LENGTH,
  WORKFLOW_RUN_REASON_MAX_LENGTH,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_RUN_STEP_STATUSES,
} from "@dotteam/shared/contracts/workflow-runs";
import {
  WORKFLOW_CHANGE_NOTE_MAX_LENGTH,
  WORKFLOW_DESCRIPTION_MAX_LENGTH,
  WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH,
  WORKFLOW_DUE_IN_DAYS_MAX,
  WORKFLOW_EVIDENCE_RULES,
  WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH,
  WORKFLOW_INSTRUCTIONS_MAX_LENGTH,
  WORKFLOW_KEY_MAX_LENGTH,
  WORKFLOW_SCOPE_TYPES,
  WORKFLOW_STEPS_MAX,
  WORKFLOW_STEP_TITLE_MAX_LENGTH,
} from "@dotteam/shared/contracts/workflows";
import { roomAccessSql } from "../lib/permissions/conversation-access-sql";
import { MEMBER_ROLES, MEMBER_STATUSES } from "./auth-schema";
import {
  CLIENT_ASSET_KINDS,
  CLIENT_ASSET_PUBLIC_ID_MAX_LENGTH,
  CLIENT_ASSET_PUBLIC_ID_MIN_LENGTH,
  CLIENT_CHANGE_NOTE_MAX_LENGTH,
  CLIENT_DRAFT_JSON_MAX_LENGTH,
  CLIENT_PAYLOAD_JSON_MAX_LENGTH,
  CLIENT_SOURCE_VERSIONS_JSON_MAX_LENGTH,
  CLIENT_WITHDRAWAL_REASON_MAX_LENGTH,
  EXTERNAL_APPROVAL_CHANNELS,
  EXTERNAL_APPROVAL_EVIDENCE_MAX_LENGTH,
  EXTERNAL_APPROVAL_NOTE_MAX_LENGTH,
  EXTERNAL_APPROVER_NAME_MAX_LENGTH,
  SHARE_LINK_LABEL_MAX_LENGTH,
  SHARE_LINK_REVOKE_REASON_MAX_LENGTH,
  type ShareLinkStatusValue,
} from "./client-journey-schema";
import {
  COMMENT_ASSIGNMENT_STATUSES,
  COORDINATION_REASON_MAX_LENGTH,
  HANDOVER_EVENT_KINDS,
  HANDOVER_STATUSES,
  HANDOVER_TEXT_MAX_LENGTH,
  HANDOVER_TITLE_MAX_LENGTH,
  MILESTONE_CRITERIA_MAX_LENGTH,
  MILESTONE_NAME_MAX_LENGTH,
  MILESTONE_STATUSES,
  PERIOD_KPI_NAME_MAX_LENGTH,
  PERIOD_KPI_SOURCE_MAX_LENGTH,
  PERIOD_KPI_UNIT_MAX_LENGTH,
  PROJECT_HEALTH_VALUES,
} from "./coordination-schema";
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
  SCOPE_CHANGE_NOTIFICATION_KINDS,
  WORKFLOW_NOTIFICATION_KINDS,
} from "./execution-schema";
import {
  COUNT_MESSAGE_SEND,
  COUNT_TEAM_ROOM,
  FOLLOW_OWN_THREAD,
  NOTIFY_MESSAGE_RECIPIENTS,
  type GuardedSetInsert,
} from "./guarded-conversation-sql";
import { INTEGRATION_JSON_LIST_MAX_LENGTH } from "./integrations-schema";
import { UTC_ISO_FORMAT_SQL_TEXT, UTC_ISO_NOW_SQL_TEXT } from "./utc-timestamp";

// Allowlist and typed column specs for the guarded D1 mutation (TASK-006,
// TASK-033, TASK-036, TASK-057; TASK-078 adds the 0006 coordination roots and
// children; TASK-097 adds the 0007 client-journey roots `client_journey` and
// `share_link` and the project archive and cadence columns; TASK-123 adds the
// 0008 integration roots `personal_access_token` and `github_repo_mapping` and
// the set-based token revocation of a suspended or removed member; TASK-188
// adds the 0009 roots `conversation` and `message` with their set-based
// inserts and the message a task came from; TASK-136 adds the 0010 roots for
// modules, documents, workflows, clients, requests and saved views). Every SQL
// identifier the guard writes comes from this file, never from caller input, and every value is checked against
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

/** Lengths count UTF-16 code units (`String.length`), or code points as SQLite `length()` does with `codePoints`. */
export type GuardedColumnSpec =
  | {
      type: "text";
      nullable: boolean;
      minLength: number;
      maxLength: number;
      codePoints?: true;
      enum?: readonly string[];
    }
  | { type: "integer"; nullable: boolean; enum: readonly number[] }
  /** Safe integer in `[min, max]`. */
  | { type: "integer_range"; nullable: boolean; min: number; max: number }
  /** Finite number stored as SQLite REAL (a period KPI value). */
  | { type: "finite_number"; nullable: boolean }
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
const positiveIntegerColumn = {
  type: "integer_range",
  nullable: false,
  min: 1,
  max: Number.MAX_SAFE_INTEGER,
} as const satisfies GuardedColumnSpec;
const reasonColumn = { type: "text", nullable: false, minLength: 1, maxLength: COORDINATION_REASON_MAX_LENGTH } as const;
const nullableReasonColumn = { ...reasonColumn, nullable: true } as const satisfies GuardedColumnSpec;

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
 * source key column (`task_id`, `blocker_id`, `comment_id`, `handover_id`)
 * from the root row, so a kind always matches the source key that is set. A
 * `comment_assignment` notification carries its assignment's `comment_id`
 * (TASK-078). `handover_escalated` has no actor and is written by the
 * scheduled escalation job (TASK-080), never by the guard.
 */
export const NOTIFICATION_KINDS_BY_SOURCE = {
  task: ["task_assigned", "review_requested", "changes_requested", "task_accepted", "task_reopened"],
  blocker: ["blocker_assigned"],
  comment: ["mentioned"],
  handover: ["handover_offered", "handover_changes_requested", "handover_acknowledged"],
  comment_assignment: ["comment_assigned"],
} as const;

/** Upper bound of `milestone_task` inserts, and of its deletes, in one write (`B03-L2-05`). */
export const MAX_MILESTONE_TASK_CHANGES = 25;

/** A health override applies for 7 days from its recording (`B03-L2-07`). */
export const HEALTH_OVERRIDE_DURATION_MODIFIER = "+7 days";

/** The project of the stamped root row, read from its `project_id`. */
const ROOT_PROJECT_ID: GuardedDerivedColumn = { sql: `"root"."project_id"`, params: [] };

/**
 * The `task_evidence` row `alias` is not GitHub candidate evidence that no
 * person accepted yet (`B05-L1-03`, `B05-L1-07`, DEC-022); a row without
 * provenance was added by a person. Every reader that lets evidence decide
 * something renders this one text.
 */
export function noUnacceptedProvenanceSql(alias: string): string {
  const evidence = quoteIdentifier(alias);
  const provenance = quoteIdentifier(`${alias}_provenance`);
  return `NOT EXISTS (SELECT 1 FROM "task_evidence_provenance" AS ${provenance}
            WHERE ${provenance}."task_evidence_id" = ${evidence}."id" AND ${provenance}."accepted_at" IS NULL)`;
}

/**
 * `B04-L1-06` / `B04-L2-07` publishable deliverable: the `file_revision`
 * `revisionSql` is pinned by a non-withdrawn `task_evidence` row of kind
 * `file_revision` (never an unaccepted candidate) on a task of project `projectSql`, and its `file_object` is
 * not tombstoned. A project-membership rule over evidence, never the actor
 * read rule of `file-read-scope.ts`. Both arguments are fixed SQL text used
 * once each, so a `?` in one (a project anchor) is bound once by the caller;
 * the publish asset insert and `client_assets_publishable` render this one text.
 */
export function publishableFileRevisionSql(revisionSql: string, projectSql: string): string {
  return `EXISTS (SELECT 1 FROM "task_evidence" AS "publishable_evidence"
        INNER JOIN "task" AS "publishable_task" ON "publishable_task"."id" = "publishable_evidence"."task_id"
        INNER JOIN "file_revision" AS "publishable_revision"
          ON "publishable_revision"."id" = "publishable_evidence"."file_revision_id"
        INNER JOIN "file_object" AS "publishable_object"
          ON "publishable_object"."id" = "publishable_revision"."file_object_id"
        WHERE "publishable_evidence"."file_revision_id" = ${revisionSql}
          AND "publishable_evidence"."kind" = 'file_revision' AND "publishable_evidence"."withdrawn_at" IS NULL
          AND ${noUnacceptedProvenanceSql("publishable_evidence")}
          AND "publishable_task"."project_id" = ${projectSql} AND "publishable_object"."deleted_at" IS NULL)`;
}

/**
 * Insert expression for a nullable caller reference that must name a row of
 * `table` in the stamped root's project: NULL stays NULL, a listed row keeps
 * its id, and any other id becomes `''` (no such row), so the reference's
 * foreign key aborts the batch instead of storing NULL. One `?`.
 */
function nullableProjectScopedReference(table: string, alias: string): string {
  const scoped = quoteIdentifier(alias);
  return `(SELECT CASE WHEN "wanted_reference"."id" IS NULL THEN NULL
      ELSE COALESCE((SELECT ${scoped}."id" FROM ${quoteIdentifier(table)} AS ${scoped}
        WHERE ${scoped}."id" = "wanted_reference"."id" AND ${scoped}."project_id" = "root"."project_id"), '') END
    FROM (SELECT ? AS "id") AS "wanted_reference")`;
}

/** Insert expression for a NOT NULL caller reference to a row of `table` in the stamped root's project. */
function projectScopedReference(table: string, alias: string): string {
  const scoped = quoteIdentifier(alias);
  return `(SELECT ${scoped}."id" FROM ${quoteIdentifier(table)} AS ${scoped} WHERE ${scoped}."id" = ? AND ${scoped}."project_id" = "root"."project_id")`;
}

/** The only `share_link.status` a guarded update writes; a link is created `active` by the column default. */
export const SHARE_LINK_WRITABLE_STATUSES = ["revoked"] as const satisfies readonly ShareLinkStatusValue[];

/** Children of `client_journey` keyed by the journey's project (`project_id`, the journey's unique key). */
const CLIENT_JOURNEY_PROJECT_KEY = { parentColumn: "project_id", rootKeyColumn: "project_id" } as const;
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
  rootKeyColumn?: string,
) {
  return {
    parentColumn,
    ...(rootKeyColumn === undefined ? {} : { rootKeyColumn }),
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

/** Fixed `revoke_reason` of a token the suspension or removal of its member revoked. */
export const MEMBER_ACCESS_ENDED_REVOKE_REASON = "Member suspended or removed";

/** Statuses a guarded write may set on a token or mapping; `active` is the column default only. */
const INTEGRATION_WRITABLE_STATUSES = ["revoked"] as const satisfies readonly IntegrationStatus[];
const revocationColumns = {
  status: textEnumColumn(INTEGRATION_WRITABLE_STATUSES),
  revoked_at: { type: "utc_timestamp", nullable: false },
  revoked_by_user_id: identifierColumn,
  revoke_reason: textColumn(1, INTEGRATION_REVOKE_REASON_MAX_LENGTH, true),
} as const satisfies Record<string, GuardedColumnSpec>;
const REQUIRED_REVOCATION_COLUMNS = ["status", "revoked_at", "revoked_by_user_id"] as const;
const REVOCATION_UPDATE_COLUMNS = [...REQUIRED_REVOCATION_COLUMNS, "revoke_reason"] as const;

/** NFKC turns one character into at most 18, so a valid text never has a longer search key. */
const NORMALIZED_GROWTH_MAX = 18;

/** A room member (`HM-R1`) of the message root's room, or NULL, which the NOT NULL column refuses. */
const MENTIONED_ROOM_MEMBER = `(SELECT "mentioned"."user_id" FROM "member" AS "mentioned" WHERE "mentioned"."user_id" = ? AND ${
  roomAccessSql(
    "member",
    { sql: `"mentioned"."user_id"`, params: [] },
    { sql: `"root"."conversation_id"`, params: [] },
    "mention",
  ).sql
})`;

/** A message in a room the new task's creator is a member of, or NULL, which the NOT NULL column refuses. */
const CREATOR_SOURCE_MESSAGE = `(SELECT "source_message"."id" FROM "message" AS "source_message" WHERE "source_message"."id" = ? AND ${
  roomAccessSql(
    "member",
    { sql: `"root"."created_by_user_id"`, params: [] },
    { sql: `"source_message"."conversation_id"`, params: [] },
    "source",
  ).sql
})`;

/** A child table the guard writes with one fixed set-based insert when the root is created. */
function setInsertChild(setInsert: GuardedSetInsert) {
  return { parentColumn: null, columns: {}, setInsert, createOnly: true, maxStatementsPerKind: 1 } as const;
}

// TASK-136: columns of the 0010 tables, whose CHECKs count code points.
const pointText = (minLength: number, maxLength: number) => ({ ...textColumn(minLength, maxLength), codePoints: true }) as const;
const nullablePointText = (maxLength: number) => ({ ...textColumn(1, maxLength, true), codePoints: true }) as const;
const scopeNameColumn = pointText(1, RESOURCE_SCOPE_NAME_MAX_LENGTH);
const scopeNameKeyColumn = pointText(1, RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH);
const nullablePositiveIntegerColumn = { ...positiveIntegerColumn, nullable: true } as const satisfies GuardedColumnSpec;
const NULL_COLUMN: GuardedDerivedColumn = { sql: "NULL", params: [] };
const ONE: GuardedDerivedColumn = { sql: "1", params: [] };
const scopeColumns = { team_id: nullableIdentifierColumn, project_id: nullableIdentifierColumn } as const;

/** A column of the version step that a new run step starts from. */
const versionStepColumn = (name: "step_key" | "position"): GuardedDerivedColumn => ({
  sql: `(SELECT "source_step"."${name}" FROM "workflow_version_step" AS "source_step" WHERE "source_step"."id" = ?)`,
  params: [{ column: "version_step_id" }],
});

/** `runSql` for a failed run, otherwise `stepSql` about the named step `"alert_step"`; a foreign key holds it to the stamped run. */
const runAlertColumn = (runSql: string, stepSql: string): GuardedDerivedColumn => ({
  sql: `(CASE WHEN ? = 'workflow_run_failed' THEN ${runSql} ELSE (SELECT ${stepSql} FROM "workflow_run_step" AS "alert_step"
      WHERE "alert_step"."id" = ?) END)`,
  params: [{ column: "kind" }, { column: "workflow_run_step_id" }],
});

interface GuardedChildTableSpec {
  /**
   * Child column that always holds the root row's key; bound by the guard.
   * `null` only for an insert-only child without a root key column, whose
   * every reference is a `scopedInsertColumns` entry scoped to the root, and
   * for a `setInsert`, which names all its columns.
   */
  parentColumn: string | null;
  /**
   * Root column whose value `parentColumn` holds, read from the stamped root
   * row inside the statement; the root `id` when unset.
   */
  rootKeyColumn?: string;
  /** Columns a child insert sets or a child delete matches on. */
  columns: Record<string, GuardedColumnSpec>;
  /** Caller columns whose value never enters an audit payload (typed text, its keys and amounts). */
  unauditedColumns?: readonly string[];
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
  /**
   * The guard only runs this one fixed, set-based update of the child rows: a
   * caller names the statement and gives no value and no filter. `where` is
   * fixed SQL over unqualified child columns; the builder always adds the
   * parent key and stamps `version`, `last_mutation_id` and `updated_at`, so
   * the child must be a versioned table unless it is `unversioned` (it then
   * has none of the three and only `set` is written).
   */
  fixedUpdate?: { set: Readonly<Record<string, GuardedDerivedColumn>>; where: string; unversioned?: true };
  /**
   * The guard only runs this one fixed, set-based insert (child kind `set`):
   * a caller names the statement and gives no value. It may write zero or more
   * rows and runs after every other child, whose rows it may read.
   */
  setInsert?: GuardedSetInsert;
  /** Only a create of the root may write this child, never an update of it. */
  createOnly?: true;
  /** Upper bound of inserts, and separately of deletes, of this child table in one root write. */
  maxStatementsPerKind?: number;
  /** Fixed SQL over unqualified child columns that every delete must also match. */
  deleteWhere?: string;
  /**
   * In a composite, rows of this child are written after every step, in the
   * caller's order: a new run step takes a place that an old one gives up in a
   * later step, and an event or alert may name that new step.
   */
  afterSteps?: true;
}

/** What a create may do to the one other row that it updates in the same batch. */
interface GuardedCompanionSpec {
  /** Update column of the companion that the guard sets to the id of the created row. */
  createdIdColumn?: string;
  /** Create column that must name the companion row. */
  companionIdColumn?: string;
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
  /** Columns every guarded update must set, so a table can allow exactly one kind of update (a revocation). */
  requiredUpdateColumns?: readonly string[];
  /**
   * Columns the guard writes, on create and update, but keeps out of the audit
   * and outbox payloads (a credential hash, typed text, an amount).
   */
  unauditedColumns?: readonly string[];
  /**
   * The outbox payload holds only the names of the written columns and child
   * tables: for every write (`true`), or for one that writes a listed column.
   */
  outboxNamesOnly?: true | readonly string[];
  /** Columns every guarded update gets from the guard; a caller can never set them. */
  derivedUpdateColumns?: Record<string, GuardedDerivedColumn>;
  /** Tables of which a create of this root may update exactly one row in its batch. */
  companions?: Readonly<Record<string, GuardedCompanionSpec>>;
  /** Calendar-date pair that must satisfy `start <= end` when both are set. */
  dateOrder?: readonly [start: string, end: string];
  /** Child tables whose rows belong to one root row through `parentColumn`. */
  children: Record<string, GuardedChildTableSpec>;
}

const scopeChangeAlert = notificationChild(
  "scope_change_id",
  SCOPE_CHANGE_NOTIFICATION_KINDS,
  NULL_COLUMN,
  VERSIONED_SOURCE_DEDUP_KEY,
);
/** `notification` child of a scope change, which also names its request. */
const scopeChangeNotification = {
  ...scopeChangeAlert,
  derivedColumns: { ...scopeChangeAlert.derivedColumns, intake_item_id: rootColumn("intake_item_id") },
} as const;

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
      update_cadence_days: positiveIntegerColumn,
      on_hold_review_date: nullableCalendarDateColumn,
      // TASK-097 (0007): the client freshness window and the retention archive stamp (`B04-L2-04`, `B04-L2-09`).
      publication_cadence_days: { type: "integer_range", nullable: false, min: 1, max: PUBLICATION_CADENCE_DAYS_MAX },
      archived_at: utcTimestampColumn,
      archived_by_user_id: nullableIdentifierColumn,
      // TASK-136 (0010): the client directory.
      client_id: nullableIdentifierColumn,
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
    updateColumns: [
      "owner_user_id",
      "needs_owner",
      "lifecycle",
      "update_cadence_days",
      "on_hold_review_date",
      "publication_cadence_days",
      "archived_at",
      "archived_by_user_id",
      "client_id",
    ],
    outboxNamesOnly: ["client_id"],
    createdByColumn: "created_by_user_id",
    ownerOnlyCreateFlags: ["requires_owner_approval"],
    actorColumns: ["archived_by_user_id"],
    dateOrder: ["start_date", "target_date"],
    // TASK-078 (0006): team sharing (`B03-L2-02`), lifecycle history
    // (`B03-L2-03`), immutable baselines with their milestones (`B03-L2-04`),
    // new milestones and health overrides (`B03-L2-07`) are children of a
    // guarded project update, gated on its version and conditions.
    children: {
      project_team: { parentColumn: "project_id", columns: { team_id: identifierColumn } },
      project_lifecycle_event: {
        parentColumn: "project_id",
        columns: {
          from_lifecycle: textEnumColumn(PROJECT_LIFECYCLES),
          reason: nullableReasonColumn,
          next_review_date: nullableCalendarDateColumn,
          deliverables_accepted: zeroOrOneColumn,
        },
        // The transition's target is the lifecycle the stamped root row now has.
        derivedColumns: { id: NEW_ID, to_lifecycle: rootColumn("lifecycle"), actor_user_id: ACTOR_ID },
        insertOnly: true,
      },
      project_health_override: {
        parentColumn: "project_id",
        columns: { health: textEnumColumn(PROJECT_HEALTH_VALUES), reason: reasonColumn },
        derivedColumns: {
          id: NEW_ID,
          actor_user_id: ACTOR_ID,
          actor_role: {
            sql: `(SELECT "override_actor"."role" FROM "member" AS "override_actor" WHERE "override_actor"."user_id" = ?)`,
            params: ["actor"],
          },
          // Fixed text: the guard, never the caller, sets the 7-day expiry.
          expires_at: { sql: `strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', '${HEALTH_OVERRIDE_DURATION_MODIFIER}')`, params: [] },
        },
        insertOnly: true,
      },
      // Caller-chosen ids let `project_baseline_milestone` rows of the same
      // write reference a new baseline and new milestones.
      project_baseline: {
        parentColumn: "project_id",
        columns: { id: identifierColumn, reason: nullableReasonColumn },
        // An approved scope change copies its reason here (`B06-L1-04`).
        unauditedColumns: ["reason"],
        derivedColumns: {
          baseline_version: {
            sql: `(SELECT COALESCE(MAX("prior_baseline"."baseline_version"), 0) + 1 FROM "project_baseline" AS "prior_baseline" WHERE "prior_baseline"."project_id" = "root"."id")`,
            params: [],
          },
          created_by_user_id: ACTOR_ID,
        },
        insertOnly: true,
      },
      project_baseline_milestone: {
        parentColumn: null,
        columns: { project_baseline_id: identifierColumn, milestone_id: identifierColumn, weight: positiveIntegerColumn },
        // Only a baseline and a milestone of the stamped project.
        scopedInsertColumns: {
          project_baseline_id: `(SELECT "scoped_baseline"."id" FROM "project_baseline" AS "scoped_baseline" WHERE "scoped_baseline"."id" = ? AND "scoped_baseline"."project_id" = "root"."id")`,
          milestone_id: `(SELECT "scoped_milestone"."id" FROM "milestone" AS "scoped_milestone" WHERE "scoped_milestone"."id" = ? AND "scoped_milestone"."project_id" = "root"."id")`,
        },
        insertOnly: true,
      },
      milestone: {
        parentColumn: "project_id",
        columns: {
          id: identifierColumn,
          name: textColumn(1, MILESTONE_NAME_MAX_LENGTH),
          name_normalized: textColumn(1, 4 * MILESTONE_NAME_MAX_LENGTH),
          criteria: textColumn(0, MILESTONE_CRITERIA_MAX_LENGTH),
          weight: positiveIntegerColumn,
          start_date: nullableCalendarDateColumn,
          target_date: calendarDateColumn,
        },
        derivedColumns: { created_by_user_id: ACTOR_ID },
        insertOnly: true,
      },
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
      // TASK-123 (`B05-L1-10`): every active token of the member, however many,
      // is revoked by one statement in the batch that suspends or removes them.
      personal_access_token: {
        parentColumn: "user_id",
        rootKeyColumn: "user_id",
        columns: {},
        fixedUpdate: {
          set: {
            status: { sql: "'revoked'", params: [] },
            revoked_at: { sql: UTC_ISO_NOW_SQL_TEXT, params: [] },
            revoked_by_user_id: ACTOR_ID,
            revoke_reason: { sql: `'${MEMBER_ACCESS_ENDED_REVOKE_REASON}'`, params: [] },
          },
          where: `"status" = 'active'`,
        },
      },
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
    // TASK-136: accepting a request creates its task (`B06-L1-08`).
    companions: { intake_item: { createdIdColumn: "task_id" } },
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
      // TASK-078 (0006): finish-to-start links into the stamped successor task
      // (`B03-L2-06`); the predecessor must be a task of the same project.
      task_dependency: {
        parentColumn: "successor_task_id",
        columns: { id: identifierColumn, predecessor_task_id: identifierColumn },
        scopedInsertColumns: {
          predecessor_task_id: `(SELECT "scoped_task"."id" FROM "task" AS "scoped_task" WHERE "scoped_task"."id" = ? AND "scoped_task"."project_id" = "root"."project_id")`,
        },
        derivedColumns: { project_id: ROOT_PROJECT_ID, created_by_user_id: ACTOR_ID },
      },
      // TASK-188 (0009): the message a new task was created from, without its text (DEC-034).
      message_task_source: {
        parentColumn: "task_id",
        columns: { message_id: identifierColumn },
        scopedInsertColumns: { message_id: CREATOR_SOURCE_MESSAGE },
        insertOnly: true,
        createOnly: true,
        maxStatementsPerKind: 1,
      },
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
    children: {
      task_activity: taskActivityOfTaskRow,
      // TASK-129 (`B05-L1-07`): a person accepts the GitHub candidate evidence.
      // The acceptance pair is set once and never written over.
      task_evidence_provenance: {
        parentColumn: "task_evidence_id",
        columns: {},
        fixedUpdate: {
          set: {
            accepted_at: { sql: UTC_ISO_NOW_SQL_TEXT, params: [] },
            accepted_by_user_id: ACTOR_ID,
          },
          where: `"accepted_at" IS NULL`,
          unversioned: true,
        },
      },
    },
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
      // TASK-078: the search key `normalizeName(summary)`, written with every summary (`B03-L1-05`).
      summary_normalized: textColumn(0, 4 * PROJECT_UPDATE_TEXT_MAX_LENGTH),
      active_work: textColumn(0, PROJECT_UPDATE_TEXT_MAX_LENGTH),
      next_steps: textColumn(0, PROJECT_UPDATE_TEXT_MAX_LENGTH),
      posted_at: utcTimestampColumn,
      amended_at: utcTimestampColumn,
    },
    createColumns: [
      "project_id",
      "period_start",
      "period_end",
      "summary",
      "summary_normalized",
      "active_work",
      "next_steps",
    ],
    requiredCreateColumns: ["project_id", "period_start", "period_end", "summary"],
    updateColumns: [
      "status",
      "period_start",
      "period_end",
      "summary",
      "summary_normalized",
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
  // TASK-078 coordination roots (migration 0006). Each row's project is fixed
  // at create; creator columns and every child's actor are bound by the guard.
  milestone: {
    columns: {
      project_id: identifierColumn,
      name: textColumn(1, MILESTONE_NAME_MAX_LENGTH),
      name_normalized: textColumn(1, 4 * MILESTONE_NAME_MAX_LENGTH),
      criteria: textColumn(0, MILESTONE_CRITERIA_MAX_LENGTH),
      weight: positiveIntegerColumn,
      start_date: nullableCalendarDateColumn,
      target_date: calendarDateColumn,
      status: textEnumColumn(MILESTONE_STATUSES),
      verified_at: utcTimestampColumn,
      verified_by_user_id: nullableIdentifierColumn,
    },
    createColumns: ["project_id", "name", "name_normalized", "criteria", "weight", "start_date", "target_date"],
    requiredCreateColumns: ["project_id", "name", "name_normalized", "weight", "target_date"],
    updateColumns: [
      "name",
      "name_normalized",
      "criteria",
      "weight",
      "start_date",
      "target_date",
      "status",
      "verified_at",
      "verified_by_user_id",
    ],
    createdByColumn: "created_by_user_id",
    actorColumns: ["verified_by_user_id"],
    dateOrder: ["start_date", "target_date"],
    children: {
      // A task belongs to at most one milestone (primary key `task_id`); only
      // a task of the milestone's own project.
      milestone_task: {
        parentColumn: "milestone_id",
        columns: { task_id: identifierColumn, required: zeroOrOneColumn },
        scopedInsertColumns: {
          task_id: `(SELECT "scoped_task"."id" FROM "task" AS "scoped_task" WHERE "scoped_task"."id" = ? AND "scoped_task"."project_id" = "root"."project_id")`,
        },
        maxStatementsPerKind: MAX_MILESTONE_TASK_CHANGES,
      },
    },
  },
  project_period_kpi: {
    columns: {
      project_id: identifierColumn,
      name: textColumn(1, PERIOD_KPI_NAME_MAX_LENGTH),
      period_start: calendarDateColumn,
      period_end: calendarDateColumn,
      target_value: { type: "finite_number", nullable: false },
      // NULL reads `Unknown`, never 0 (DEC-024).
      actual_value: { type: "finite_number", nullable: true },
      unit: textColumn(0, PERIOD_KPI_UNIT_MAX_LENGTH),
      measurement_source: textColumn(0, PERIOD_KPI_SOURCE_MAX_LENGTH),
    },
    createColumns: [
      "project_id",
      "name",
      "period_start",
      "period_end",
      "target_value",
      "actual_value",
      "unit",
      "measurement_source",
    ],
    requiredCreateColumns: ["project_id", "name", "period_start", "period_end", "target_value"],
    updateColumns: ["name", "period_start", "period_end", "target_value", "actual_value", "unit", "measurement_source"],
    createdByColumn: "created_by_user_id",
    dateOrder: ["period_start", "period_end"],
    children: {},
  },
  handover: {
    columns: {
      project_id: identifierColumn,
      title: textColumn(1, HANDOVER_TITLE_MAX_LENGTH),
      title_normalized: textColumn(1, 4 * HANDOVER_TITLE_MAX_LENGTH),
      sending_team_id: identifierColumn,
      receiving_team_id: identifierColumn,
      custody_team_id: identifierColumn,
      deliverables: textColumn(0, HANDOVER_TEXT_MAX_LENGTH),
      acceptance_criteria: textColumn(0, HANDOVER_TEXT_MAX_LENGTH),
      pending_items: textColumn(0, HANDOVER_TEXT_MAX_LENGTH),
      status: textEnumColumn(HANDOVER_STATUSES),
      offered_at: utcTimestampColumn,
      acknowledged_at: utcTimestampColumn,
    },
    createColumns: [
      "project_id",
      "title",
      "title_normalized",
      "sending_team_id",
      "receiving_team_id",
      "deliverables",
      "acceptance_criteria",
      "pending_items",
    ],
    requiredCreateColumns: ["project_id", "title", "title_normalized", "sending_team_id", "receiving_team_id"],
    // The teams are fixed at create; custody follows the status
    // (`handover_custody_check`), and `escalated_at` is stamped only by the
    // scheduled escalation job (TASK-080).
    updateColumns: [
      "title",
      "title_normalized",
      "deliverables",
      "acceptance_criteria",
      "pending_items",
      "status",
      "custody_team_id",
      "offered_at",
      "acknowledged_at",
    ],
    createdByColumn: "created_by_user_id",
    // A new handover starts in `draft` in the sending team's custody (DEC-022).
    derivedCreateColumns: { custody_team_id: { sql: "?", params: [{ column: "sending_team_id" }] } },
    children: {
      handover_task: {
        parentColumn: "handover_id",
        columns: { task_id: identifierColumn },
        // Only a task of the handover's own project.
        scopedInsertColumns: {
          task_id: `(SELECT "scoped_task"."id" FROM "task" AS "scoped_task" WHERE "scoped_task"."id" = ? AND "scoped_task"."project_id" = "root"."project_id")`,
        },
      },
      handover_event: {
        parentColumn: "handover_id",
        columns: {
          kind: textEnumColumn(HANDOVER_EVENT_KINDS.filter((kind) => kind !== "escalated")),
          reason: nullableReasonColumn,
        },
        derivedColumns: { id: NEW_ID, actor_user_id: ACTOR_ID },
        insertOnly: true,
      },
      notification: notificationChild(
        "handover_id",
        NOTIFICATION_KINDS_BY_SOURCE.handover,
        ROOT_PROJECT_ID,
        VERSIONED_SOURCE_DEDUP_KEY,
      ),
    },
  },
  comment_assignment: {
    columns: {
      comment_id: identifierColumn,
      assignee_user_id: identifierColumn,
      status: textEnumColumn(COMMENT_ASSIGNMENT_STATUSES),
      acknowledged_at: utcTimestampColumn,
      resolved_at: utcTimestampColumn,
      resolved_by_user_id: nullableIdentifierColumn,
      reopen_reason: nullableReasonColumn,
    },
    createColumns: ["comment_id", "assignee_user_id"],
    requiredCreateColumns: ["comment_id", "assignee_user_id"],
    // The comment and its task never change (`B03-L2-10`).
    updateColumns: ["status", "acknowledged_at", "resolved_at", "resolved_by_user_id", "reopen_reason"],
    createdByColumn: "assigned_by_user_id",
    derivedCreateColumns: {
      project_id: {
        sql: `(SELECT "create_comment"."project_id" FROM "comment" AS "create_comment" WHERE "create_comment"."id" = ?)`,
        params: [{ column: "comment_id" }],
      },
    },
    actorColumns: ["resolved_by_user_id"],
    children: {
      // The item points at the assigned comment (`comment_id` from the root).
      notification: notificationChild(
        "comment_id",
        NOTIFICATION_KINDS_BY_SOURCE.comment_assignment,
        ROOT_PROJECT_ID,
        VERSIONED_SOURCE_DEDUP_KEY,
        "comment_id",
      ),
    },
  },
  // TASK-097 client-journey roots (migration 0007, `B04-L1-02`). The one
  // shared draft per project is created on first save; publish, withdraw and
  // approvals are updates of it with insert-only children, so a publication
  // never changes after insert. Every child's project comes from the stamped
  // journey, every reference is scoped to that project, and the publish
  // children read the publication id, its publish time and the assets'
  // publication from the pointer the same UPDATE wrote: the root `UPDATE`
  // runs before its child `INSERT`s, and the deferred
  // `current_publication_id` key is checked at the batch COMMIT (`B04-L1-15`).
  client_journey: {
    columns: {
      project_id: identifierColumn,
      draft_json: textColumn(2, CLIENT_DRAFT_JSON_MAX_LENGTH),
      current_publication_id: nullableIdentifierColumn,
      last_published_at: utcTimestampColumn,
    },
    createColumns: ["project_id", "draft_json"],
    requiredCreateColumns: ["project_id", "draft_json"],
    updateColumns: ["draft_json", "current_publication_id", "last_published_at"],
    createdByColumn: "created_by_user_id",
    children: {
      // The publish step: id and `published_at` are the pointer and publish
      // time this UPDATE stamped, `pub_version` the next per project.
      client_publication: {
        ...CLIENT_JOURNEY_PROJECT_KEY,
        columns: {
          payload_json: textColumn(2, CLIENT_PAYLOAD_JSON_MAX_LENGTH),
          content_hash: textColumn(64, 64),
          source_versions_json: textColumn(2, CLIENT_SOURCE_VERSIONS_JSON_MAX_LENGTH),
          change_note: textColumn(1, CLIENT_CHANGE_NOTE_MAX_LENGTH, true),
          previous_publication_id: nullableIdentifierColumn,
        },
        scopedInsertColumns: {
          previous_publication_id: nullableProjectScopedReference("client_publication", "scoped_previous"),
        },
        derivedColumns: {
          id: rootColumn("current_publication_id"),
          pub_version: {
            sql: `(SELECT COALESCE(MAX("prior_publication"."pub_version"), 0) + 1 FROM "client_publication" AS "prior_publication" WHERE "prior_publication"."project_id" = "root"."project_id")`,
            params: [],
          },
          published_by_user_id: ACTOR_ID,
          published_at: rootColumn("last_published_at"),
        },
        insertOnly: true,
        maxStatementsPerKind: 1,
      },
      // Deliverables of the publication the pointer names; a pinned revision
      // must be publishable for the project: any other id becomes `''` (no such
      // row), so the kind CHECK or the foreign key aborts the batch, also for a
      // `link`, which may pin none.
      client_publication_asset: {
        parentColumn: "publication_id",
        rootKeyColumn: "current_publication_id",
        columns: {
          public_id: textColumn(CLIENT_ASSET_PUBLIC_ID_MIN_LENGTH, CLIENT_ASSET_PUBLIC_ID_MAX_LENGTH),
          kind: textEnumColumn(CLIENT_ASSET_KINDS),
          file_revision_id: nullableIdentifierColumn,
        },
        scopedInsertColumns: {
          file_revision_id: `(SELECT CASE WHEN "wanted_revision"."id" IS NULL THEN NULL
      WHEN ${publishableFileRevisionSql(`"wanted_revision"."id"`, `"root"."project_id"`)} THEN "wanted_revision"."id" ELSE '' END
    FROM (SELECT ? AS "id") AS "wanted_revision")`,
        },
        derivedColumns: { id: NEW_ID, project_id: ROOT_PROJECT_ID },
        insertOnly: true,
        maxStatementsPerKind: CLIENT_DELIVERABLES_MAX,
      },
      client_publication_withdrawal: {
        ...CLIENT_JOURNEY_PROJECT_KEY,
        columns: {
          publication_id: identifierColumn,
          reason: textColumn(1, CLIENT_WITHDRAWAL_REASON_MAX_LENGTH),
        },
        scopedInsertColumns: { publication_id: projectScopedReference("client_publication", "scoped_publication") },
        derivedColumns: { id: NEW_ID, withdrawn_by_user_id: ACTOR_ID },
        insertOnly: true,
      },
      client_asset_withdrawal: {
        ...CLIENT_JOURNEY_PROJECT_KEY,
        columns: {
          asset_id: identifierColumn,
          reason: textColumn(1, CLIENT_WITHDRAWAL_REASON_MAX_LENGTH),
        },
        scopedInsertColumns: { asset_id: projectScopedReference("client_publication_asset", "scoped_asset") },
        derivedColumns: { id: NEW_ID, withdrawn_by_user_id: ACTOR_ID },
        insertOnly: true,
      },
      client_external_approval: {
        ...CLIENT_JOURNEY_PROJECT_KEY,
        columns: {
          publication_id: identifierColumn,
          asset_id: nullableIdentifierColumn,
          approver_name: textColumn(1, EXTERNAL_APPROVER_NAME_MAX_LENGTH),
          channel: textEnumColumn(EXTERNAL_APPROVAL_CHANNELS),
          evidence_reference: textColumn(1, EXTERNAL_APPROVAL_EVIDENCE_MAX_LENGTH),
          approved_on_date: calendarDateColumn,
          note: textColumn(1, EXTERNAL_APPROVAL_NOTE_MAX_LENGTH, true),
        },
        scopedInsertColumns: {
          publication_id: projectScopedReference("client_publication", "scoped_publication"),
          asset_id: nullableProjectScopedReference("client_publication_asset", "scoped_asset"),
        },
        derivedColumns: { id: NEW_ID, recorded_by_user_id: ACTOR_ID },
        insertOnly: true,
      },
    },
  },
  // A `Read-Only Unlisted Link` (`B04-L1-03`): only the token's SHA-256 hex
  // is ever written. Revocation, the retained `Final Handover` pin and its
  // expiry are updates. A create keeps the column default `active` and an
  // update may only write `revoked` (`SHARE_LINK_WRITABLE_STATUSES`), so no
  // guarded write turns a revoked link active again.
  share_link: {
    columns: {
      project_id: identifierColumn,
      token_hash: textColumn(64, 64),
      label: textColumn(1, SHARE_LINK_LABEL_MAX_LENGTH),
      expires_at: utcTimestampColumn,
      status: textEnumColumn(SHARE_LINK_WRITABLE_STATUSES),
      revoked_at: utcTimestampColumn,
      revoked_by_user_id: nullableIdentifierColumn,
      revoke_reason: textColumn(1, SHARE_LINK_REVOKE_REASON_MAX_LENGTH, true),
      final_handover: zeroOrOneColumn,
      pinned_publication_id: nullableIdentifierColumn,
    },
    createColumns: ["project_id", "token_hash", "label", "expires_at"],
    requiredCreateColumns: ["project_id", "token_hash", "label"],
    updateColumns: [
      "status",
      "revoked_at",
      "revoked_by_user_id",
      "revoke_reason",
      "expires_at",
      "final_handover",
      "pinned_publication_id",
    ],
    createdByColumn: "created_by_user_id",
    actorColumns: ["revoked_by_user_id"],
    children: {},
  },
  // TASK-123 (0008): a personal access token (`B05-L1-04`). Only its SHA-256
  // hex is written, and never into an audit or outbox payload. The one update
  // is a revocation: hash, member, scopes, transport and expiry never change,
  // and no write turns a revoked token active. `last_used_at` is telemetry
  // that the token gate writes outside the guard.
  personal_access_token: {
    columns: {
      token_hash: textColumn(64, 64),
      token_prefix: textColumn(PAT_DISPLAY_PREFIX_LENGTH, PAT_DISPLAY_PREFIX_LENGTH),
      label: textColumn(1, PAT_LABEL_MAX_LENGTH),
      user_id: identifierColumn,
      transport_scope: textEnumColumn(PAT_TRANSPORT_SCOPES),
      scopes_json: textColumn(2, INTEGRATION_JSON_LIST_MAX_LENGTH),
      expires_at: { type: "utc_timestamp", nullable: false },
      ...revocationColumns,
    },
    createColumns: ["token_hash", "token_prefix", "label", "user_id", "transport_scope", "scopes_json", "expires_at"],
    requiredCreateColumns: [
      "token_hash",
      "token_prefix",
      "label",
      "user_id",
      "transport_scope",
      "scopes_json",
      "expires_at",
    ],
    updateColumns: REVOCATION_UPDATE_COLUMNS,
    requiredUpdateColumns: REQUIRED_REVOCATION_COLUMNS,
    createdByColumn: "created_by_user_id",
    actorColumns: ["revoked_by_user_id"],
    unauditedColumns: ["token_hash"],
    children: {},
  },
  // TASK-123 (0008): one repository attached to one project (`B05-L1-07`).
  // The one update is a revocation; the repository, project and events of a
  // mapping never change.
  github_repo_mapping: {
    columns: {
      project_id: identifierColumn,
      repo_full_name: textColumn(3, GITHUB_REPO_FULL_NAME_MAX_LENGTH),
      allowed_events_json: textColumn(2, INTEGRATION_JSON_LIST_MAX_LENGTH),
      ...revocationColumns,
    },
    createColumns: ["project_id", "repo_full_name", "allowed_events_json"],
    requiredCreateColumns: ["project_id", "repo_full_name", "allowed_events_json"],
    updateColumns: REVOCATION_UPDATE_COLUMNS,
    requiredUpdateColumns: REQUIRED_REVOCATION_COLUMNS,
    createdByColumn: "created_by_user_id",
    actorColumns: ["revoked_by_user_id"],
    children: {},
  },
  // TASK-188 (0009): a team channel or the one discussion of a project. The
  // kind list has no `dm`, and the scope never changes; the updates are rename
  // and archive, which the table CHECKs refuse for a discussion.
  conversation: {
    columns: {
      kind: textEnumColumn(CONVERSATION_KINDS),
      team_id: nullableIdentifierColumn,
      name: { ...textColumn(1, CONVERSATION_NAME_MAX_LENGTH, true), codePoints: true },
      name_normalized: textColumn(1, NORMALIZED_GROWTH_MAX * CONVERSATION_NAME_MAX_LENGTH, true),
      project_id: nullableIdentifierColumn,
      archived_at: utcTimestampColumn,
      archived_by_user_id: nullableIdentifierColumn,
    },
    createColumns: ["kind", "team_id", "name", "name_normalized", "project_id"],
    requiredCreateColumns: ["kind"],
    updateColumns: ["name", "name_normalized", "archived_at", "archived_by_user_id"],
    createdByColumn: "created_by_user_id",
    actorColumns: ["archived_by_user_id"],
    children: { conversation_rate_limit: setInsertChild(COUNT_TEAM_ROOM) },
  },
  // TASK-188 (0009): one post or reply, append-only. The text and its search
  // key never enter an audit or outbox payload; `sequence` is read inside the
  // INSERT, so parallel sends get different, rising numbers.
  message: {
    columns: {
      conversation_id: identifierColumn,
      root_message_id: nullableIdentifierColumn,
      body: { ...textColumn(1, MESSAGE_TEXT_MAX_CODE_POINTS), codePoints: true },
      body_normalized: textColumn(1, NORMALIZED_GROWTH_MAX * MESSAGE_TEXT_MAX_CODE_POINTS),
    },
    createColumns: ["conversation_id", "root_message_id", "body", "body_normalized"],
    requiredCreateColumns: ["conversation_id", "body", "body_normalized"],
    updateColumns: [],
    createdByColumn: "sender_user_id",
    derivedCreateColumns: {
      sequence: {
        sql: `(SELECT COALESCE(MAX("prior_message"."sequence"), 0) + 1 FROM "message" AS "prior_message" WHERE "prior_message"."conversation_id" = ?)`,
        params: [{ column: "conversation_id" }],
      },
    },
    unauditedColumns: ["body", "body_normalized"],
    children: {
      message_mention: {
        parentColumn: "message_id",
        columns: { user_id: identifierColumn },
        scopedInsertColumns: { user_id: MENTIONED_ROOM_MEMBER },
        insertOnly: true,
        createOnly: true,
        maxStatementsPerKind: MESSAGE_MENTIONS_MAX,
      },
      conversation_rate_limit: setInsertChild(COUNT_MESSAGE_SEND),
      notification: setInsertChild(NOTIFY_MESSAGE_RECIPIENTS),
      thread_subscription: setInsertChild(FOLLOW_OWN_THREAD),
    },
  },
  // TASK-136 (0010): modules, documents, workflows, clients, requests and saved
  // views (Register B, DEC-040 to DEC-042). Typed text, its normalized form,
  // every JSON column and the amount stay out of the audit log, and an outbox
  // row names columns and child tables only. A scope and a creator are set at
  // create only. The limits are those of the table CHECKs, in code points.
  workspace_module: {
    columns: { enabled: zeroOrOneColumn },
    createColumns: [],
    requiredCreateColumns: [],
    updateColumns: ["enabled"],
    requiredUpdateColumns: ["enabled"],
    derivedUpdateColumns: { updated_by_user_id: ACTOR_ID },
    outboxNamesOnly: true,
    children: {},
  },
  document: {
    columns: {
      scope_type: textEnumColumn(RESOURCE_SCOPE_TYPES),
      ...scopeColumns,
      parent_document_id: nullableIdentifierColumn,
      title: scopeNameColumn,
      title_normalized: scopeNameKeyColumn,
      owner_user_id: identifierColumn,
      review_due_on: nullableCalendarDateColumn,
      current_revision: positiveIntegerColumn,
      published_version: positiveIntegerColumn,
      published_revision: positiveIntegerColumn,
      archived_at: utcTimestampColumn,
      archived_by_user_id: nullableIdentifierColumn,
    },
    createColumns: ["scope_type", "team_id", "project_id", "parent_document_id", "title", "title_normalized"],
    requiredCreateColumns: ["scope_type", "title", "title_normalized"],
    updateColumns: [
      "parent_document_id",
      "title",
      "title_normalized",
      "owner_user_id",
      "review_due_on",
      "current_revision",
      "published_version",
      "published_revision",
      "archived_at",
      "archived_by_user_id",
    ],
    createdByColumn: "created_by_user_id",
    // The creator is the first document owner of revision 1.
    derivedCreateColumns: { owner_user_id: ACTOR_ID, current_revision: ONE },
    actorColumns: ["archived_by_user_id"],
    unauditedColumns: ["title", "title_normalized"],
    outboxNamesOnly: true,
    children: {
      document_revision: {
        parentColumn: "document_id",
        columns: {
          revision: positiveIntegerColumn,
          title: scopeNameColumn,
          body_markdown: pointText(0, DOCUMENT_BODY_MAX_LENGTH),
          restored_from_version: nullablePositiveIntegerColumn,
        },
        derivedColumns: { created_by_user_id: ACTOR_ID },
        unauditedColumns: ["title", "body_markdown"],
        insertOnly: true,
        maxStatementsPerKind: 1,
      },
      document_publication: {
        parentColumn: "document_id",
        columns: {
          version: positiveIntegerColumn,
          revision: positiveIntegerColumn,
          title: scopeNameColumn,
          title_normalized: scopeNameKeyColumn,
          change_note: nullablePointText(DOCUMENT_CHANGE_NOTE_MAX_LENGTH),
          search_text: pointText(0, DOCUMENT_SEARCH_TEXT_MAX_LENGTH),
          excerpt: pointText(0, DOCUMENT_EXCERPT_MAX_LENGTH),
        },
        derivedColumns: { published_by_user_id: ACTOR_ID },
        unauditedColumns: ["title", "title_normalized", "change_note", "search_text", "excerpt"],
        insertOnly: true,
        maxStatementsPerKind: 1,
      },
      document_task: {
        parentColumn: "document_id",
        columns: { task_id: identifierColumn },
        derivedColumns: { added_by_user_id: ACTOR_ID },
        maxStatementsPerKind: 1,
      },
      document_attachment: {
        parentColumn: "document_id",
        columns: {
          id: identifierColumn,
          file_revision_id: identifierColumn,
          label: pointText(0, DOCUMENT_ATTACHMENT_LABEL_MAX_LENGTH),
        },
        derivedColumns: { added_by_user_id: ACTOR_ID },
        unauditedColumns: ["label"],
        maxStatementsPerKind: 1,
      },
    },
  },
  workflow: {
    columns: {
      scope_type: textEnumColumn(WORKFLOW_SCOPE_TYPES),
      team_id: nullableIdentifierColumn,
      name: scopeNameColumn,
      name_normalized: scopeNameKeyColumn,
      description: pointText(0, WORKFLOW_DESCRIPTION_MAX_LENGTH),
      draft_steps_json: pointText(2, WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH),
      draft_revision: positiveIntegerColumn,
      published_draft_revision: positiveIntegerColumn,
      latest_version: positiveIntegerColumn,
      archived_at: utcTimestampColumn,
      archived_by_user_id: nullableIdentifierColumn,
    },
    createColumns: ["scope_type", "team_id", "name", "name_normalized", "description", "draft_steps_json"],
    requiredCreateColumns: ["scope_type", "name", "name_normalized"],
    updateColumns: [
      "name",
      "name_normalized",
      "description",
      "draft_steps_json",
      "draft_revision",
      "published_draft_revision",
      "latest_version",
      "archived_at",
      "archived_by_user_id",
    ],
    createdByColumn: "created_by_user_id",
    actorColumns: ["archived_by_user_id"],
    unauditedColumns: ["name", "name_normalized", "description", "draft_steps_json"],
    outboxNamesOnly: true,
    children: {
      workflow_version: {
        parentColumn: "workflow_id",
        columns: {
          version: positiveIntegerColumn,
          name: scopeNameColumn,
          name_normalized: scopeNameKeyColumn,
          description: pointText(0, WORKFLOW_DESCRIPTION_MAX_LENGTH),
          change_note: nullablePointText(WORKFLOW_CHANGE_NOTE_MAX_LENGTH),
          step_count: { type: "integer_range", nullable: false, min: 1, max: WORKFLOW_STEPS_MAX },
        },
        derivedColumns: { published_by_user_id: ACTOR_ID },
        unauditedColumns: ["name", "name_normalized", "description", "change_note"],
        insertOnly: true,
        maxStatementsPerKind: 1,
      },
      workflow_version_step: {
        parentColumn: "workflow_id",
        columns: {
          id: identifierColumn,
          version: positiveIntegerColumn,
          position: { type: "integer_range", nullable: false, min: 1, max: WORKFLOW_STEPS_MAX },
          step_key: pointText(1, WORKFLOW_KEY_MAX_LENGTH),
          title: pointText(1, WORKFLOW_STEP_TITLE_MAX_LENGTH),
          instructions: pointText(1, WORKFLOW_INSTRUCTIONS_MAX_LENGTH),
          expected_output: pointText(0, WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH),
          evidence_rule: textEnumColumn(WORKFLOW_EVIDENCE_RULES),
          checklist_json: pointText(2, WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH),
          approver_roles_json: pointText(2, MAX_IDENTIFIER_LENGTH),
          due_in_days: { type: "integer_range", nullable: true, min: 0, max: WORKFLOW_DUE_IN_DAYS_MAX },
          doc_id: nullableIdentifierColumn,
        },
        unauditedColumns: ["step_key", "title", "instructions", "expected_output", "checklist_json", "approver_roles_json"],
        insertOnly: true,
        maxStatementsPerKind: WORKFLOW_STEPS_MAX,
      },
    },
  },
  workflow_run: {
    columns: {
      state_version: positiveIntegerColumn,
      workflow_id: identifierColumn,
      pinned_version: positiveIntegerColumn,
      scope_type: textEnumColumn(RESOURCE_SCOPE_TYPES),
      ...scopeColumns,
      name: scopeNameColumn,
      name_normalized: scopeNameKeyColumn,
      owner_user_id: identifierColumn,
      status: textEnumColumn(WORKFLOW_RUN_STATUSES),
      paused_at: utcTimestampColumn,
      finished_at: utcTimestampColumn,
    },
    createColumns: [
      "workflow_id",
      "pinned_version",
      "scope_type",
      "team_id",
      "project_id",
      "name",
      "name_normalized",
      "owner_user_id",
    ],
    requiredCreateColumns: ["workflow_id", "pinned_version", "scope_type", "name", "name_normalized", "owner_user_id"],
    updateColumns: [
      "state_version",
      "pinned_version",
      "name",
      "name_normalized",
      "owner_user_id",
      "status",
      "paused_at",
      "finished_at",
    ],
    createdByColumn: "started_by_user_id",
    unauditedColumns: ["name", "name_normalized"],
    outboxNamesOnly: true,
    children: {
      // The key and the place come from the version step, which must belong to the version the run now pins.
      workflow_run_step: {
        parentColumn: "run_id",
        columns: {
          id: identifierColumn,
          version_step_id: identifierColumn,
          status: textEnumColumn(["pending", "active"]),
          assignee_user_id: identifierColumn,
          activated_at: utcTimestampColumn,
          due_on: nullableCalendarDateColumn,
        },
        scopedInsertColumns: {
          version_step_id: `(SELECT "pinned_step"."id" FROM "workflow_version_step" AS "pinned_step" WHERE "pinned_step"."id" = ? AND "pinned_step"."workflow_id" = "root"."workflow_id" AND "pinned_step"."version" = "root"."pinned_version")`,
        },
        derivedColumns: { step_key: versionStepColumn("step_key"), position: versionStepColumn("position") },
        insertOnly: true,
        afterSteps: true,
        maxStatementsPerKind: WORKFLOW_STEPS_MAX,
      },
      workflow_run_event: {
        parentColumn: "run_id",
        columns: {
          run_step_id: nullableIdentifierColumn,
          kind: textEnumColumn(WORKFLOW_RUN_EVENT_KINDS),
          reason: nullablePointText(WORKFLOW_RUN_REASON_MAX_LENGTH),
          from_version: nullablePositiveIntegerColumn,
          to_version: nullablePositiveIntegerColumn,
        },
        derivedColumns: { id: NEW_ID, actor_user_id: ACTOR_ID },
        unauditedColumns: ["reason"],
        insertOnly: true,
        afterSteps: true,
      },
      // A step alert carries the version of its step, a failed run its own (`KP-R6`).
      notification: {
        parentColumn: "workflow_run_id",
        columns: {
          recipient_user_id: identifierColumn,
          kind: textEnumColumn(WORKFLOW_NOTIFICATION_KINDS),
          workflow_run_step_id: nullableIdentifierColumn,
        },
        derivedColumns: {
          id: NEW_ID,
          action_required: NOTIFICATION_ACTION_REQUIRED,
          project_id: NULL_COLUMN,
          actor_user_id: ACTOR_ID,
          source_version: runAlertColumn(`"root"."version"`, `"alert_step"."version"`),
          dedup_key: {
            sql: `? || ':' || ${runAlertColumn(`"root"."id" || ':' || "root"."version"`, `"alert_step"."id" || ':' || "alert_step"."version"`).sql}`,
            params: [{ column: "kind" }, { column: "kind" }, { column: "workflow_run_step_id" }],
          },
        },
        notActorColumns: ["recipient_user_id"],
        insertOnly: true,
        afterSteps: true,
      },
    },
  },
  // Rows of a run: inserted as children of `workflow_run`, changed as roots.
  workflow_run_step: {
    columns: {
      state_version: positiveIntegerColumn,
      position: { type: "integer_range", nullable: false, min: 1, max: WORKFLOW_STEPS_MAX },
      status: textEnumColumn(WORKFLOW_RUN_STEP_STATUSES),
      attempt: positiveIntegerColumn,
      assignee_user_id: identifierColumn,
      activated_at: utcTimestampColumn,
      due_on: nullableCalendarDateColumn,
      submitted_at: utcTimestampColumn,
      submitted_by_user_id: nullableIdentifierColumn,
      finished_at: utcTimestampColumn,
      finished_by_user_id: nullableIdentifierColumn,
      approved_by_user_id: nullableIdentifierColumn,
      skip_reason: nullablePointText(WORKFLOW_RUN_REASON_MAX_LENGTH),
    },
    createColumns: [],
    requiredCreateColumns: [],
    updateColumns: [
      "state_version",
      "position",
      "status",
      "attempt",
      "assignee_user_id",
      "activated_at",
      "due_on",
      "submitted_at",
      "submitted_by_user_id",
      "finished_at",
      "finished_by_user_id",
      "approved_by_user_id",
      "skip_reason",
    ],
    actorColumns: ["submitted_by_user_id", "finished_by_user_id", "approved_by_user_id"],
    unauditedColumns: ["skip_reason"],
    outboxNamesOnly: true,
    // Proof and ticks always belong to the attempt the step is in.
    children: {
      workflow_step_evidence: {
        parentColumn: "run_step_id",
        columns: {
          id: identifierColumn,
          kind: textEnumColumn(WORKFLOW_RUN_EVIDENCE_KINDS),
          file_revision_id: nullableIdentifierColumn,
          url: nullablePointText(TASK_EVIDENCE_URL_MAX_LENGTH),
          label: pointText(0, WORKFLOW_RUN_EVIDENCE_LABEL_MAX_LENGTH),
        },
        derivedColumns: { attempt: rootColumn("attempt"), added_by_user_id: ACTOR_ID },
        unauditedColumns: ["url", "label"],
        insertOnly: true,
        maxStatementsPerKind: 1,
      },
      workflow_run_step_check: {
        parentColumn: "run_step_id",
        columns: { item_key: pointText(1, WORKFLOW_KEY_MAX_LENGTH) },
        derivedColumns: { attempt: rootColumn("attempt"), checked_by_user_id: ACTOR_ID },
        unauditedColumns: ["item_key"],
        deleteWhere: `"attempt" = (SELECT "ticked_step"."attempt" FROM "workflow_run_step" AS "ticked_step" WHERE "ticked_step"."id" = "workflow_run_step_check"."run_step_id")`,
      },
    },
  },
  workflow_step_evidence: {
    columns: {
      status: textEnumColumn(["withdrawn"]),
      withdrawn_at: { type: "utc_timestamp", nullable: false },
      withdrawn_by_user_id: identifierColumn,
    },
    createColumns: [],
    requiredCreateColumns: [],
    updateColumns: ["status", "withdrawn_at", "withdrawn_by_user_id"],
    requiredUpdateColumns: ["status", "withdrawn_at", "withdrawn_by_user_id"],
    actorColumns: ["withdrawn_by_user_id"],
    outboxNamesOnly: true,
    children: {},
  },
  client: {
    columns: {
      name: scopeNameColumn,
      name_normalized: scopeNameKeyColumn,
      status: textEnumColumn(CLIENT_RECORD_STATUSES),
      contract_reference: pointText(0, CLIENT_RECORD_CONTRACT_REFERENCE_MAX_LENGTH),
      contract_start_on: nullableCalendarDateColumn,
      contract_end_on: nullableCalendarDateColumn,
      service_package: pointText(0, CLIENT_RECORD_SERVICE_PACKAGE_MAX_LENGTH),
      scope_summary: pointText(0, CLIENT_RECORD_SCOPE_SUMMARY_MAX_LENGTH),
      notes: pointText(0, CLIENT_RECORD_NOTES_MAX_LENGTH),
    },
    createColumns: [
      "name",
      "name_normalized",
      "contract_reference",
      "contract_start_on",
      "contract_end_on",
      "service_package",
      "scope_summary",
      "notes",
    ],
    requiredCreateColumns: ["name", "name_normalized"],
    updateColumns: [
      "name",
      "name_normalized",
      "status",
      "contract_reference",
      "contract_start_on",
      "contract_end_on",
      "service_package",
      "scope_summary",
      "notes",
    ],
    createdByColumn: "created_by_user_id",
    unauditedColumns: ["name", "name_normalized", "contract_reference", "service_package", "scope_summary", "notes"],
    outboxNamesOnly: true,
    dateOrder: ["contract_start_on", "contract_end_on"],
    children: {},
  },
  client_contact: {
    columns: {
      client_id: identifierColumn,
      name: scopeNameColumn,
      role_title: pointText(0, CLIENT_CONTACT_ROLE_TITLE_MAX_LENGTH),
      email: pointText(0, CLIENT_CONTACT_EMAIL_MAX_LENGTH),
      phone: pointText(0, CLIENT_CONTACT_PHONE_MAX_LENGTH),
      status: textEnumColumn(["removed"]),
    },
    createColumns: ["client_id", "name", "role_title", "email", "phone"],
    requiredCreateColumns: ["client_id", "name"],
    updateColumns: ["name", "role_title", "email", "phone", "status"],
    unauditedColumns: ["name", "role_title", "email", "phone"],
    outboxNamesOnly: true,
    children: {},
  },
  intake_item: {
    columns: {
      state_version: positiveIntegerColumn,
      kind: textEnumColumn(INTAKE_ITEM_KINDS),
      title: scopeNameColumn,
      title_normalized: scopeNameKeyColumn,
      description: pointText(0, INTAKE_ITEM_DESCRIPTION_MAX_LENGTH),
      source_ref: nullablePointText(INTAKE_ITEM_SOURCE_REF_MAX_LENGTH),
      project_id: nullableIdentifierColumn,
      client_id: nullableIdentifierColumn,
      status: textEnumColumn(INTAKE_ITEM_STATUSES),
      task_id: identifierColumn,
      decision_reason: nullablePointText(INTAKE_ITEM_REASON_MAX_LENGTH),
      decided_at: utcTimestampColumn,
      decided_by_user_id: nullableIdentifierColumn,
    },
    createColumns: ["kind", "title", "title_normalized", "description", "source_ref", "project_id", "client_id"],
    requiredCreateColumns: ["kind", "title", "title_normalized"],
    updateColumns: [
      "state_version",
      "kind",
      "title",
      "title_normalized",
      "description",
      "source_ref",
      "project_id",
      "client_id",
      "status",
      "task_id",
      "decision_reason",
      "decided_at",
      "decided_by_user_id",
    ],
    createdByColumn: "captured_by_user_id",
    actorColumns: ["decided_by_user_id"],
    unauditedColumns: ["title", "title_normalized", "description", "source_ref", "decision_reason"],
    outboxNamesOnly: true,
    children: {
      notification: notificationChild(
        "intake_item_id",
        ["request_triage_requested", "request_decided"],
        NULL_COLUMN,
        VERSIONED_SOURCE_DEDUP_KEY,
      ),
    },
  },
  scope_change: {
    columns: {
      intake_item_id: identifierColumn,
      project_id: identifierColumn,
      status: textEnumColumn(["approved", "rejected"]),
      base_baseline_version: nullablePositiveIntegerColumn,
      schedule_impact_days: {
        type: "integer_range",
        nullable: false,
        min: -SCOPE_CHANGE_SCHEDULE_DAYS_MAX,
        max: SCOPE_CHANGE_SCHEDULE_DAYS_MAX,
      },
      cost_impact_idr: { type: "integer_range", nullable: false, min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER },
      reason: pointText(1, SCOPE_CHANGE_REASON_MAX_LENGTH),
      // The table bounds the number of items; 20 milestones with every character escaped fit.
      add_milestones_json: pointText(2, WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH),
      exclude_milestone_ids_json: pointText(2, WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH),
      decided_at: { type: "utc_timestamp", nullable: false },
      decided_by_user_id: identifierColumn,
      decided_reason: nullablePointText(SCOPE_CHANGE_REASON_MAX_LENGTH),
      approved_baseline_version: nullablePositiveIntegerColumn,
    },
    createColumns: [
      "intake_item_id",
      "project_id",
      "base_baseline_version",
      "schedule_impact_days",
      "cost_impact_idr",
      "reason",
      "add_milestones_json",
      "exclude_milestone_ids_json",
    ],
    requiredCreateColumns: ["intake_item_id", "project_id", "schedule_impact_days", "cost_impact_idr", "reason"],
    updateColumns: ["status", "decided_at", "decided_by_user_id", "decided_reason", "approved_baseline_version"],
    requiredUpdateColumns: ["status", "decided_at", "decided_by_user_id"],
    createdByColumn: "proposed_by_user_id",
    actorColumns: ["decided_by_user_id"],
    unauditedColumns: ["cost_impact_idr", "reason", "add_milestones_json", "exclude_milestone_ids_json", "decided_reason"],
    outboxNamesOnly: true,
    companions: { intake_item: { companionIdColumn: "intake_item_id" } },
    children: { notification: scopeChangeNotification },
  },
  saved_view: {
    columns: {
      surface: textEnumColumn(LIST_SURFACES),
      name: pointText(1, SAVED_VIEW_NAME_MAX_LENGTH),
      name_normalized: scopeNameKeyColumn,
      filters_json: pointText(2, SAVED_VIEW_FILTERS_JSON_MAX_LENGTH),
      status: textEnumColumn(["deleted"]),
    },
    createColumns: ["surface", "name", "name_normalized", "filters_json"],
    requiredCreateColumns: ["surface", "name", "name_normalized", "filters_json"],
    updateColumns: ["name", "name_normalized", "filters_json", "status"],
    createdByColumn: "user_id",
    unauditedColumns: ["name", "name_normalized", "filters_json"],
    outboxNamesOnly: true,
    children: {},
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
 * A child with a `fixedUpdate` accepts only that update, and one with a
 * `setInsert` only that `set` statement, both without any value.
 */
export type GuardedChildStatement<TTable extends GuardedResourceTable> = {
  [TChild in GuardedChildTable<TTable>]: Tables[TTable]["children"][TChild] extends { fixedUpdate: object }
    ? { kind: "update"; table: TChild }
    : Tables[TTable]["children"][TChild] extends { setInsert: object }
    ? { kind: "set"; table: TChild }
    :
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
    case "text": {
      if (typeof value !== "string") {
        return "must be a string";
      }
      const length = spec.codePoints === true ? [...value].length : value.length;
      if (length < spec.minLength || length > spec.maxLength) {
        return spec.minLength === 0
          ? `must be at most ${spec.maxLength} characters`
          : `must be ${spec.minLength}-${spec.maxLength} characters`;
      }
      if (spec.enum !== undefined && !spec.enum.includes(value)) {
        return `must be one of ${spec.enum.join(", ")}`;
      }
      return null;
    }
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
    case "finite_number":
      return typeof value === "number" && Number.isFinite(value) ? null : "must be a finite number";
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
  update: ["kind", "table"],
  set: ["kind", "table"],
} as const;

function isChildStatementKind(kind: unknown): kind is keyof typeof CHILD_STATEMENT_FIELDS {
  return typeof kind === "string" && Object.hasOwn(CHILD_STATEMENT_FIELDS, kind);
}

function validateChildStatement(
  table: GuardedResourceTable,
  child: unknown,
  childPath: string,
  ofUpdate: boolean,
): GuardedFieldError[] {
  if (!isPlainRecord(child)) {
    return [{ field: childPath, message: "must be an object" }];
  }
  const kind = child.kind;
  if (!isChildStatementKind(kind)) {
    return [{ field: fieldPath(childPath, "kind"), message: "must be insert, delete, update or set" }];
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
  if ((kind === "update") !== (spec.fixedUpdate !== undefined)) {
    errors.push({
      field: fieldPath(childPath, "kind"),
      message: kind === "update" ? "must be insert or delete for this child table" : "must be update for this child table",
    });
    return errors;
  }
  if ((kind === "set") !== (spec.setInsert !== undefined)) {
    errors.push({
      field: fieldPath(childPath, "kind"),
      message: kind === "set" ? "must not be set for this child table" : "must be set for this child table",
    });
    return errors;
  }
  if (ofUpdate && spec.createOnly === true) {
    errors.push({ field: fieldPath(childPath, "table"), message: `is written only when a ${table} is created` });
    return errors;
  }
  if (kind === "update" || kind === "set") {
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

/** Validates child statements of one created or updated (`ofUpdate`) root row; `undefined` means none. */
export function validateGuardedChildren(
  table: GuardedResourceTable,
  children: unknown,
  path: string,
  ofUpdate: boolean,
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
  const perKind = new Map<string, number>();
  for (let index = 0; index < children.length; index += 1) {
    const child: unknown = Object.hasOwn(children, index) ? children[index] : undefined;
    errors.push(...validateChildStatement(table, child, `${path}[${index}]`, ofUpdate));
    if (!isPlainRecord(child) || !isChildStatementKind(child.kind)) {
      continue;
    }
    const limit = guardedChildTableSpec(table, child.table)?.maxStatementsPerKind;
    if (limit !== undefined) {
      const key = `${String(child.table)}\u0000${child.kind}`;
      const count = (perKind.get(key) ?? 0) + 1;
      perKind.set(key, count);
      if (count === limit + 1) {
        errors.push({
          field: `${path}[${index}]`,
          message: `must not exceed ${limit} ${child.kind} statements on ${String(child.table)}`,
        });
      }
    }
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
    ...validateGuardedChildren(table, children, fieldPath(path, "children"), true),
  ];
  if (isPlainRecord(changes)) {
    for (const column of guardedTableSpec(table).requiredUpdateColumns ?? []) {
      if (changes[column] === undefined) {
        errors.push({ field: fieldPath(changesPath, column), message: "is required" });
      }
    }
  }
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
    ...validateGuardedChildren(table, children, "children", false),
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

/** `state_version` (`KP-R6`) names the write that began a state, so an update may set it only to the version it makes. */
export function validateGuardedStateVersion(changes: unknown, expectedVersion: number, path = ""): GuardedFieldError[] {
  return isPlainRecord(changes) && changes.state_version !== undefined && changes.state_version !== expectedVersion + 1
    ? [{ field: fieldPath(fieldPath(path, "changes"), "state_version"), message: "must be the version this write makes" }]
    : [];
}

/**
 * Checks the pair of a create and its one companion update (TASK-136): only a
 * listed table, in the listed relation. `createdId` is the id of the new row
 * once the guard has set it; before that, the companion must leave it out.
 */
export function validateGuardedCompanion(
  table: GuardedResourceTable,
  values: unknown,
  children: unknown,
  companion: { resourceTable: unknown; resourceId: unknown; changes: unknown; children?: unknown },
  createdId?: string,
): GuardedFieldError[] {
  const allowed = guardedTableSpec(table).companions ?? {};
  const relation =
    typeof companion.resourceTable === "string" && Object.hasOwn(allowed, companion.resourceTable)
      ? allowed[companion.resourceTable]
      : undefined;
  if (relation === undefined) {
    return [{ field: "companion.resourceTable", message: `is not updated together with a new ${table}` }];
  }
  const errors: GuardedFieldError[] = [];
  const { createdIdColumn, companionIdColumn } = relation;
  if (createdIdColumn !== undefined && isPlainRecord(companion.changes) && companion.changes[createdIdColumn] !== createdId) {
    errors.push({ field: `companion.changes.${createdIdColumn}`, message: "is set by the guard" });
  }
  if (companionIdColumn !== undefined && isPlainRecord(values) && values[companionIdColumn] !== companion.resourceId) {
    errors.push({ field: "companion.resourceId", message: `must be the row that values.${companionIdColumn} names` });
  }
  const count = (list: unknown) => (Array.isArray(list) ? list.length : 0);
  if (count(children) + count(companion.children) > MAX_CHILD_STATEMENTS) {
    errors.push({ field: fieldPath("companion", "children"), message: `must leave at most ${MAX_CHILD_STATEMENTS} child statements in total` });
  }
  return errors;
}

/** The changes of a companion with the id of the created row in the column its pair names. */
export function withCreatedId(table: GuardedResourceTable, companionTable: string, changes: object, createdId: string): object {
  const column = guardedTableSpec(table).companions?.[companionTable]?.createdIdColumn;
  return column === undefined ? changes : { ...changes, [column]: createdId };
}

const withoutColumns = (record: object, hidden: readonly string[] = []): object =>
  Object.fromEntries(Object.entries(record).filter(([column]) => !hidden.includes(column)));

type ChildEntry = { table: string; values?: object; where?: object };

/** The written columns of a root row that an audit payload may hold: without `unauditedColumns`. */
export function auditedColumns(table: GuardedResourceTable, record: object): object {
  return withoutColumns(record, guardedTableSpec(table).unauditedColumns);
}

/** The child statements an audit payload may hold: every entry, without the `unauditedColumns` of its table. */
export function auditedChildren(table: GuardedResourceTable, children: readonly unknown[] | undefined): readonly unknown[] | undefined {
  return (children as readonly ChildEntry[] | undefined)?.map((child) => {
    const hidden = guardedChildTableSpec(table, child.table)?.unauditedColumns;
    return {
      ...child,
      ...(child.values === undefined ? {} : { values: withoutColumns(child.values, hidden) }),
      ...(child.where === undefined ? {} : { where: withoutColumns(child.where, hidden) }),
    };
  });
}

/** The names-only outbox payload of a write, or `null` for a write whose payload holds its audited values. */
export function outboxNames(
  table: GuardedResourceTable,
  record: object,
  children: readonly unknown[] | undefined,
): { columns: string[]; children: string[] } | null {
  const rule = guardedTableSpec(table).outboxNamesOnly;
  const columns = definedEntries(record as Record<string, unknown>).map(([column]) => column).sort();
  return rule === undefined || (rule !== true && !rule.some((column) => columns.includes(column)))
    ? null
    : { columns, children: [...new Set((children as readonly ChildEntry[] | undefined)?.map((child) => child.table))].sort() };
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
