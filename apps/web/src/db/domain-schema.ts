import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteColumn,
} from "drizzle-orm/sqlite-core";
import type { ProjectLifecycle } from "@dotteam/shared";
import { user } from "./auth-schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-033 domain schema v1 (docs/spec/06 §Logical data model, DEC-015,
// DEC-020): teams, team membership, projects and the teams participating in a
// project. One private workspace, so there is no `org_id`; Batch 01 has no
// team roles. Versioned rows carry `version` and `last_mutation_id` for the
// guarded D1 mutation (TASK-006). TASK-076 (0006) adds the project's health
// update cadence and on-hold review date as columns, never by a rebuild;
// TASK-096 (0007) adds the archive stamp the same way.

export const PROJECT_LIFECYCLES = [
  "draft",
  "active",
  "on_hold",
  "completed",
  "canceled",
] as const satisfies readonly ProjectLifecycle[];

export const PROJECT_REPORTING_MODES = ["finite", "retainer"] as const;
export type ProjectReportingMode = (typeof PROJECT_REPORTING_MODES)[number];

function inList(column: SQLiteColumn, values: readonly string[]): SQL {
  return sql`${sql.identifier(column.name)} IN (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

function isZeroOrOne(column: SQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)} IN (0, 1)`;
}

/**
 * Date-only calendar value (`YYYY-MM-DD`, interpreted in Asia/Jakarta per
 * DEC-013). `date()` normalizes overflowing days (`2026-02-30` becomes
 * `2026-03-02`) and returns NULL for non-dates, so only a canonical calendar
 * date or NULL round-trips unchanged.
 */
function calendarDateCheck(name: string, column: SQLiteColumn) {
  const value = sql.identifier(column.name);
  return check(name, sql`date(${value}) IS ${value}`);
}

export const team = sqliteTable(
  "team",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** Uniqueness key written by the service (NFKC, trimmed, single spaces, lowercase). */
    nameNormalized: text("name_normalized").notNull(),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("team_name_normalized_uq").on(table.nameNormalized),
    index("team_last_mutation_id_idx").on(table.lastMutationId),
    check("team_version_check", sql`${sql.identifier(table.version.name)} >= 1`),
    utcIsoTimestampCheck("team_created_at_check", table.createdAt),
    utcIsoTimestampCheck("team_updated_at_check", table.updatedAt),
  ],
);

export const teamMembership = sqliteTable(
  "team_membership",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => team.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.userId] }),
    index("team_membership_user_id_idx").on(table.userId),
  ],
);

export const project = sqliteTable(
  "project",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** Search key written by the service with the same normalization as `team`. */
    nameNormalized: text("name_normalized").notNull(),
    brief: text("brief").notNull().default(""),
    /** Accountable owner; never NULL, `needs_owner` flags an ineligible one. */
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    needsOwner: integer("needs_owner", { mode: "boolean" }).notNull().default(false),
    lifecycle: text("lifecycle", { enum: PROJECT_LIFECYCLES }).notNull().default("draft"),
    reportingMode: text("reporting_mode", { enum: PROJECT_REPORTING_MODES })
      .notNull()
      .default("finite"),
    /** Client Journey freshness window in Asia/Jakarta calendar days (DEC-024). */
    publicationCadenceDays: integer("publication_cadence_days").notNull().default(7),
    /** Owner-only flag for strategic projects (DEC-020). */
    requiresOwnerApproval: integer("requires_owner_approval", { mode: "boolean" })
      .notNull()
      .default(false),
    startDate: text("start_date"),
    targetDate: text("target_date"),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
    /**
     * Expected internal update cadence in WIB calendar days for health
     * (`DEC-022`, TASK-076). 0006 adds it with `ALTER TABLE ... ADD COLUMN`.
     */
    updateCadenceDays: integer("update_cadence_days").notNull().default(7),
    /** Next review date while `on_hold` (`B03-L2-03`), a WIB calendar date; added by 0006. */
    onHoldReviewDate: text("on_hold_review_date"),
    /**
     * Retention archive stamp (`B04-L2-09`), separate from the lifecycle:
     * set together with `archived_by_user_id`, cleared together on unarchive.
     * 0007 adds both with `ALTER TABLE ... ADD COLUMN`.
     */
    archivedAt: text("archived_at"),
    archivedByUserId: text("archived_by_user_id").references(() => user.id),
  },
  (table) => [
    index("project_name_normalized_idx").on(table.nameNormalized),
    index("project_last_mutation_id_idx").on(table.lastMutationId),
    index("project_updated_at_idx").on(table.updatedAt),
    check("project_needs_owner_check", isZeroOrOne(table.needsOwner)),
    check("project_lifecycle_check", inList(table.lifecycle, PROJECT_LIFECYCLES)),
    check("project_reporting_mode_check", inList(table.reportingMode, PROJECT_REPORTING_MODES)),
    check(
      "project_publication_cadence_days_check",
      sql`${sql.identifier(table.publicationCadenceDays.name)} >= 1`,
    ),
    check("project_requires_owner_approval_check", isZeroOrOne(table.requiresOwnerApproval)),
    calendarDateCheck("project_start_date_check", table.startDate),
    calendarDateCheck("project_target_date_check", table.targetDate),
    check(
      "project_date_order_check",
      sql`${sql.identifier(table.startDate.name)} IS NULL OR ${sql.identifier(table.targetDate.name)} IS NULL OR ${sql.identifier(table.startDate.name)} <= ${sql.identifier(table.targetDate.name)}`,
    ),
    check("project_version_check", sql`${sql.identifier(table.version.name)} >= 1`),
    utcIsoTimestampCheck("project_created_at_check", table.createdAt),
    utcIsoTimestampCheck("project_updated_at_check", table.updatedAt),
    // 0006 writes these two inline on the hand-written `ADD COLUMN` (no rebuild
    // of the referenced `project` table); SQLite names them the same.
    check(
      "project_update_cadence_days_check",
      sql`${sql.identifier(table.updateCadenceDays.name)} >= 1`,
    ),
    calendarDateCheck("project_on_hold_review_date_check", table.onHoldReviewDate),
    // 0007 writes these two inline on its hand-written `ADD COLUMN`s too.
    utcIsoTimestampCheck("project_archived_at_check", table.archivedAt),
    check(
      "project_archive_stamp_check",
      sql`(${sql.identifier(table.archivedAt.name)} IS NULL) = (${sql.identifier(table.archivedByUserId.name)} IS NULL)`,
    ),
  ],
);

export const projectTeam = sqliteTable(
  "project_team",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    teamId: text("team_id")
      .notNull()
      .references(() => team.id),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.teamId] }),
    index("project_team_team_id_idx").on(table.teamId),
  ],
);
