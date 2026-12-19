import { sql } from "drizzle-orm";
import { check, index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-008 app-owned invitation lifecycle (docs/spec/08 §Authentication,
// invitation and offboarding contract, DEC-032). Only the SHA-256 hash of the
// single-use token is stored; the plaintext token leaves the Worker once, in
// the owner's create response, for the manual hand-off.

/**
 * Roles an invitation may grant. `owner` is not invitable: the only owner is
 * created by the controlled bootstrap command (DEC-020, DEC-032).
 */
export const INVITABLE_ROLES = ["director", "cto", "staff"] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

/** Stored state; "expired" is derived from `expires_at` on a pending row. */
export const INVITATION_STATUSES = ["pending", "accepted", "revoked"] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const invitation = sqliteTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    email: text("email").notNull(),
    role: text("role", { enum: INVITABLE_ROLES }).notNull(),
    status: text("status", { enum: INVITATION_STATUSES })
      .notNull()
      .default("pending"),
    invitedByUserId: text("invited_by_user_id")
      .notNull()
      .references(() => user.id),
    acceptedUserId: text("accepted_user_id").references(() => user.id),
    revokedByUserId: text("revoked_by_user_id").references(() => user.id),
    expiresAt: text("expires_at").notNull(),
    acceptedAt: text("accepted_at"),
    revokedAt: text("revoked_at"),
    /** Fresh per-batch id; audit inserts only fire for the batch that set it. */
    lastMutationId: text("last_mutation_id").notNull(),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("invitation_email_status_idx").on(table.email, table.status),
    index("invitation_expires_at_idx").on(table.expiresAt),
    check(
      "invitation_role_check",
      sql`${sql.identifier(table.role.name)} IN ('director', 'cto', 'staff')`,
    ),
    check(
      "invitation_status_check",
      sql`${sql.identifier(table.status.name)} IN ('pending', 'accepted', 'revoked')`,
    ),
    check(
      "invitation_state_check",
      sql`(${sql.identifier(table.status.name)} = 'pending'
        AND ${sql.identifier(table.acceptedAt.name)} IS NULL
        AND ${sql.identifier(table.acceptedUserId.name)} IS NULL
        AND ${sql.identifier(table.revokedAt.name)} IS NULL
        AND ${sql.identifier(table.revokedByUserId.name)} IS NULL)
      OR (${sql.identifier(table.status.name)} = 'accepted'
        AND ${sql.identifier(table.acceptedAt.name)} IS NOT NULL
        AND ${sql.identifier(table.acceptedUserId.name)} IS NOT NULL
        AND ${sql.identifier(table.revokedAt.name)} IS NULL
        AND ${sql.identifier(table.revokedByUserId.name)} IS NULL)
      OR (${sql.identifier(table.status.name)} = 'revoked'
        AND ${sql.identifier(table.revokedAt.name)} IS NOT NULL
        AND ${sql.identifier(table.revokedByUserId.name)} IS NOT NULL
        AND ${sql.identifier(table.acceptedAt.name)} IS NULL
        AND ${sql.identifier(table.acceptedUserId.name)} IS NULL)`,
    ),
    check(
      "invitation_expiry_check",
      sql`${sql.identifier(table.expiresAt.name)} > ${sql.identifier(table.createdAt.name)}`,
    ),
    utcIsoTimestampCheck("invitation_expires_at_check", table.expiresAt),
    utcIsoTimestampCheck("invitation_accepted_at_check", table.acceptedAt),
    utcIsoTimestampCheck("invitation_revoked_at_check", table.revokedAt),
    utcIsoTimestampCheck("invitation_created_at_check", table.createdAt),
    utcIsoTimestampCheck("invitation_updated_at_check", table.updatedAt),
  ],
);
