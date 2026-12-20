import type { InvitationListItem } from "@dotteam/shared/contracts/members";
import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { invitation } from "../../db/schema";
import { utcNowIsoSql } from "../../db/utc-timestamp";
import type { CursorPosition } from "../api/cursor";

// Owner-only invitation list (TASK-040, `identity.directory`, AC-02). The
// select names its columns, so `token_hash` (and the plaintext token, which
// is never stored) cannot reach a response. A pending invitation past
// `expires_at` is reported as `expired` (the stored status stays `pending`).

/** Cursor binding of the invitation list (`api.pagination`). */
export const INVITATION_LIST_RESOURCE = "invitations";
export const INVITATION_LIST_SORT = "created_at:desc,id:desc";

const listStatusSql = sql<InvitationListItem["status"]>`CASE WHEN ${invitation.status} = 'pending' AND ${invitation.expiresAt} <= ${utcNowIsoSql} THEN 'expired' ELSE ${invitation.status} END`;

/** Keyset condition for `created_at` desc, `id` desc after the cursor row. */
function afterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(
    lt(invitation.createdAt, after.sortValue),
    and(eq(invitation.createdAt, after.sortValue), lt(invitation.id, after.id)),
  ) as SQL;
}

/**
 * Up to `fetchLimit` invitations, newest first, after `after` when set.
 * `after.sortValue` must be the `createdAt` of the previous page's last row.
 * The caller has already checked that the actor is the `owner`.
 */
export async function listInvitations(
  db: DotteamDb,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<InvitationListItem[]> {
  return db
    .select({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      status: listStatusSql,
      expiresAt: invitation.expiresAt,
      createdAt: invitation.createdAt,
    })
    .from(invitation)
    .where(page.after === null ? undefined : afterCondition(page.after))
    .orderBy(desc(invitation.createdAt), desc(invitation.id))
    .limit(page.fetchLimit);
}
