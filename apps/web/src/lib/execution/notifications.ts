import {
  NOTIFICATION_KINDS_BY_SOURCE,
  type NotificationSourceTable,
} from "../../db/guarded-columns";

// TASK-057 in-app notification children (`domain.notifications`, `B02-L1-01`,
// `B02-L2-17`): inbox rows written in the same guarded batch as their source
// write (`task`, `blocker` or `comment`; since TASK-078 `handover` and
// `comment_assignment`, whose item carries the assigned `comment_id`). The
// caller names the kind and the recipients only; the guard binds the source
// key from the root row, the root's project and version (`source_version`),
// the actor, `action_required` from the kind and `dedup_key` `<kind>:<source
// id>:<source version or comment id>`. Ids only: no title or snippet is
// stored; `inbox-read.ts` derives `resolved` from the live source rows. The
// actorless `handover_escalated` item is written by the scheduled escalation
// job (TASK-080), never through these children.

export type NotificationKindOf<TSource extends NotificationSourceTable> =
  (typeof NOTIFICATION_KINDS_BY_SOURCE)[TSource][number];

/** A guarded `notification` child insert. */
export interface NotificationChild<TKind extends string> {
  kind: "insert";
  table: "notification";
  values: { recipient_user_id: string; kind: TKind };
}

/**
 * One notification child per distinct recipient, in first-seen order. The
 * actor is never a recipient (a self-notification is filtered, never an
 * error), and a missing recipient (`null`, an unassigned reviewer) is
 * skipped. `source` is the root table of the write; a kind of another source
 * throws before any SQL.
 */
export function notificationChildren<TSource extends NotificationSourceTable>(
  source: TSource,
  event: {
    actorId: string;
    kind: NotificationKindOf<TSource>;
    recipientUserIds: readonly (string | null | undefined)[];
  },
): NotificationChild<NotificationKindOf<TSource>>[] {
  const kinds: readonly string[] | undefined = Object.hasOwn(NOTIFICATION_KINDS_BY_SOURCE, source)
    ? NOTIFICATION_KINDS_BY_SOURCE[source]
    : undefined;
  if (kinds === undefined || !kinds.includes(event.kind)) {
    throw new TypeError(`notification kind ${event.kind} does not belong to ${source}`);
  }
  const recipients = new Set<string>();
  for (const userId of event.recipientUserIds) {
    if (typeof userId === "string" && userId !== event.actorId) {
      recipients.add(userId);
    }
  }
  return [...recipients].map((recipientUserId) => ({
    kind: "insert",
    table: "notification",
    values: { recipient_user_id: recipientUserId, kind: event.kind },
  }));
}
