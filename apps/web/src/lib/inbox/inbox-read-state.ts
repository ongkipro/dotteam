import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { inboxReadRequestSchema } from "@dotteam/shared/contracts/inbox";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { member, notification, project, projectTeam, teamMembership } from "../../db/schema";
import { utcNowIsoSql } from "../../db/utc-timestamp";
import { notificationSourceOpenSql, subqueryAlias } from "./inbox-read";

// Inbox read state (`domain.inbox-read`, TASK-065, `B02-L1-02`): marking an
// item read is UI state, not a business record, so it is one conditional
// UPDATE of `notification.read_at` with no Idempotency-Key, audit, receipt or
// outbox row (the TASK-057 guarded mutation always writes those, so it does
// not fit). Every UPDATE scopes itself in SQL: the row's recipient is the
// actor, the recipient is an active member now whose current role and team
// memberships still see the row's project (the TASK-050 predicate read from
// `member`, `project` and `team_membership` inside the statement, never from
// a scope loaded earlier), the source is open, and `read_at` is still NULL, so
// `read_at` is set once and a repeat changes nothing. Another user's, a
// hidden and an absent id all answer the same 404.

/** Upper bound of a notification id in a path (the guard's identifier limit). */
export const INBOX_NOTIFICATION_ID_MAX_LENGTH = 128;
export const INBOX_READ_BODY_INVALID_MESSAGE = "Send an empty body or an empty JSON object.";
export const INBOX_READ_UNKNOWN_FIELD_MESSAGE = "This field is not accepted.";

const recipient = subqueryAlias(member, "inbox_recipient");
const recipientProject = subqueryAlias(project, "inbox_recipient_project");
const recipientProjectTeam = subqueryAlias(projectTeam, "inbox_recipient_project_team");
const recipientMembership = subqueryAlias(teamMembership, "inbox_recipient_membership");

/**
 * The row's recipient is an active member who sees the row's project now:
 * `owner`, the project's accountable owner, or a member of a participating
 * team. Correlated on the unaliased `notification` row being updated.
 */
const recipientSeesNotificationSql: SQL = sql`EXISTS (SELECT 1 FROM ${recipient.from}
  INNER JOIN ${recipientProject.from} ON ${recipientProject.table.id} = ${notification.projectId}
  WHERE ${recipient.table.userId} = ${notification.recipientUserId} AND ${recipient.table.status} = 'active'
    AND (${recipient.table.role} = 'owner'
      OR ${recipientProject.table.ownerUserId} = ${recipient.table.userId}
      OR EXISTS (SELECT 1 FROM ${recipientProjectTeam.from}
        INNER JOIN ${recipientMembership.from} ON ${recipientMembership.table.teamId} = ${recipientProjectTeam.table.teamId}
        WHERE ${recipientProjectTeam.table.projectId} = ${recipientProject.table.id}
          AND ${recipientMembership.table.userId} = ${recipient.table.userId})))`;

/** Rows `actorId` may mark read now (read or not). */
function markableConditions(actorId: string): SQL[] {
  return [eq(notification.recipientUserId, actorId), recipientSeesNotificationSql, notificationSourceOpenSql];
}

/** A path id the guard could store (1-128 characters); anything else names no row. */
export function isInboxNotificationPathId(value: string | undefined): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= INBOX_NOTIFICATION_ID_MAX_LENGTH;
}

export type InboxReadBodyResult = { ok: true } | { ok: false; fieldErrors: FieldErrors };

/**
 * An empty field-error map without a prototype, so a request field named
 * `constructor`, `__proto__` or `toString` is an ordinary key (a 422), never
 * an inherited member.
 */
function emptyFieldErrors(): FieldErrors {
  return Object.create(null) as FieldErrors;
}

function addFieldError(fieldErrors: FieldErrors, field: string, message: string): void {
  const messages = Object.hasOwn(fieldErrors, field) ? (fieldErrors[field] ?? []) : [];
  if (!messages.includes(message)) {
    messages.push(message);
  }
  fieldErrors[field] = messages;
}

/**
 * The mark-read requests take no fields: an empty (or whitespace) body or
 * `{}`. Anything else is a field error keyed by the offending field, or
 * `body` when the text is not a JSON object.
 */
export function parseInboxReadBody(bodyText: string): InboxReadBodyResult {
  if (bodyText.trim() === "") {
    return { ok: true };
  }
  let value: unknown;
  try {
    value = JSON.parse(bodyText) as unknown;
  } catch {
    value = undefined;
  }
  const fieldErrors = emptyFieldErrors();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    addFieldError(fieldErrors, "body", INBOX_READ_BODY_INVALID_MESSAGE);
    return { ok: false, fieldErrors };
  }
  const parsed = inboxReadRequestSchema.safeParse(value);
  if (parsed.success) {
    return { ok: true };
  }
  for (const issue of parsed.error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        addFieldError(fieldErrors, key, INBOX_READ_UNKNOWN_FIELD_MESSAGE);
      }
      continue;
    }
    const [head] = issue.path;
    addFieldError(fieldErrors, head === undefined ? "body" : String(head), issue.message);
  }
  return { ok: false, fieldErrors };
}

/**
 * Marks one notification read for `actorId`. Returns the first `read_at`
 * (unchanged on a repeat), or `null` when the id is another user's, hidden
 * from the actor now, on a draft update, or absent.
 */
export async function markInboxItemRead(
  db: DotteamDb,
  actorId: string,
  notificationId: string,
): Promise<{ id: string; readAt: string } | null> {
  const [updated] = await db
    .update(notification)
    .set({ readAt: utcNowIsoSql })
    .where(and(eq(notification.id, notificationId), isNull(notification.readAt), ...markableConditions(actorId)))
    .returning({ id: notification.id, readAt: notification.readAt });
  if (updated?.readAt != null) {
    return { id: updated.id, readAt: updated.readAt };
  }
  // Nothing changed: already read (idempotent), or not the actor's to mark.
  const [existing] = await db
    .select({ id: notification.id, readAt: notification.readAt })
    .from(notification)
    .where(and(eq(notification.id, notificationId), ...markableConditions(actorId)))
    .limit(1);
  return existing?.readAt == null ? null : { id: existing.id, readAt: existing.readAt };
}

/** Marks every unread notification `actorId` can see now read; returns how many changed. */
export async function markAllInboxItemsRead(db: DotteamDb, actorId: string): Promise<number> {
  const result = await db
    .update(notification)
    .set({ readAt: utcNowIsoSql })
    .where(and(isNull(notification.readAt), ...markableConditions(actorId)))
    .run();
  return result.meta.changes;
}
