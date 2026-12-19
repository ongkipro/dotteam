import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-007 identity tables. Better Auth owns only its core tables (`user`,
// `session`, `account`, `verification`); `member` and `auth_rate_limit` are
// app-owned (DEC-032, no organization plugin). Property names match Better
// Auth field names because its Drizzle adapter addresses columns by property.

/** Canonical DEC-029 text for a Date: UTC ISO-8601, second precision, `Z`. */
export function toUtcIsoSecond(value: Date): string {
  return value.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Better Auth `date` field stored as DEC-029 text. The adapter hands this
 * column a `Date` (Drizzle `custom` data type, so the adapter's own string
 * conversion with milliseconds is skipped) and reads back `Date`. Truncating
 * milliseconds moves an expiry earlier, never later.
 */
const utcIsoDate = customType<{ data: Date; driverData: string }>({
  dataType() {
    return "text";
  },
  toDriver(value) {
    return toUtcIsoSecond(value);
  },
  fromDriver(value) {
    return new Date(value);
  },
});

export const MEMBER_ROLES = ["owner", "director", "cto", "staff"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const MEMBER_STATUSES = ["active", "suspended", "removed"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const user = sqliteTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: integer("email_verified", { mode: "boolean" })
      .notNull()
      .default(false),
    image: text("image"),
    createdAt: utcIsoDate("created_at").notNull().default(utcNowIsoSql),
    updatedAt: utcIsoDate("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    utcIsoTimestampCheck("user_created_at_check", table.createdAt),
    utcIsoTimestampCheck("user_updated_at_check", table.updatedAt),
  ],
);

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: utcIsoDate("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: utcIsoDate("created_at").notNull().default(utcNowIsoSql),
    updatedAt: utcIsoDate("updated_at").notNull().default(utcNowIsoSql),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("session_user_id_idx").on(table.userId),
    index("session_expires_at_idx").on(table.expiresAt),
    utcIsoTimestampCheck("session_expires_at_check", table.expiresAt),
    utcIsoTimestampCheck("session_created_at_check", table.createdAt),
    utcIsoTimestampCheck("session_updated_at_check", table.updatedAt),
  ],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: utcIsoDate("access_token_expires_at"),
    refreshTokenExpiresAt: utcIsoDate("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: utcIsoDate("created_at").notNull().default(utcNowIsoSql),
    updatedAt: utcIsoDate("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("account_user_id_idx").on(table.userId),
    utcIsoTimestampCheck(
      "account_access_token_expires_at_check",
      table.accessTokenExpiresAt,
    ),
    utcIsoTimestampCheck(
      "account_refresh_token_expires_at_check",
      table.refreshTokenExpiresAt,
    ),
    utcIsoTimestampCheck("account_created_at_check", table.createdAt),
    utcIsoTimestampCheck("account_updated_at_check", table.updatedAt),
  ],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: utcIsoDate("expires_at").notNull(),
    createdAt: utcIsoDate("created_at").notNull().default(utcNowIsoSql),
    updatedAt: utcIsoDate("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("verification_identifier_idx").on(table.identifier),
    utcIsoTimestampCheck("verification_expires_at_check", table.expiresAt),
    utcIsoTimestampCheck("verification_created_at_check", table.createdAt),
    utcIsoTimestampCheck("verification_updated_at_check", table.updatedAt),
  ],
);

/**
 * Workspace membership: the authoritative D1 role and revocation state read on
 * every protected request (DEC-004, DEC-015, DEC-020). One row per user.
 */
export const member = sqliteTable(
  "member",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id),
    role: text("role", { enum: MEMBER_ROLES }).notNull(),
    status: text("status", { enum: MEMBER_STATUSES })
      .notNull()
      .default("active"),
    /** Guarded-mutation version and stamp (TASK-033) for role and status changes. */
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("member_role_idx").on(table.role),
    check("member_version_check", sql`${sql.identifier(table.version.name)} >= 1`),
    check(
      "member_role_check",
      sql`${sql.identifier(table.role.name)} IN ('owner', 'director', 'cto', 'staff')`,
    ),
    check(
      "member_status_check",
      sql`${sql.identifier(table.status.name)} IN ('active', 'suspended', 'removed')`,
    ),
    utcIsoTimestampCheck("member_created_at_check", table.createdAt),
    utcIsoTimestampCheck("member_updated_at_check", table.updatedAt),
  ],
);

/**
 * Better Auth rate-limit counters (custom D1 storage, DEC-032): one fixed
 * window per `key` (client IP + auth path), updated by one atomic UPSERT.
 */
export const authRateLimit = sqliteTable(
  "auth_rate_limit",
  {
    key: text("key").primaryKey(),
    requestCount: integer("request_count").notNull(),
    windowStartedAt: text("window_started_at").notNull(),
    windowExpiresAt: text("window_expires_at").notNull(),
  },
  (table) => [
    index("auth_rate_limit_window_expires_at_idx").on(table.windowExpiresAt),
    check(
      "auth_rate_limit_request_count_check",
      sql`${sql.identifier(table.requestCount.name)} >= 1`,
    ),
    utcIsoTimestampCheck(
      "auth_rate_limit_window_started_at_check",
      table.windowStartedAt,
    ),
    utcIsoTimestampCheck(
      "auth_rate_limit_window_expires_at_check",
      table.windowExpiresAt,
    ),
  ],
);
