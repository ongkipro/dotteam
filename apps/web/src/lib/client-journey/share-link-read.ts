import { epochMsToInstant, isShareLinkActive } from "@dotteam/shared";
import type { ShareLinkView } from "@dotteam/shared/contracts/client-journey";
import { and, count, desc, eq, type SQL } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { clientPublication, shareLink, user } from "../../db/schema";
import type { PlanFailure } from "../projects/plan-command";
import { authorizeSharing } from "./share-link-project";

// Share-link reads (TASK-101, `B04-L2-08`). Rows come from an explicit field
// allowlist: `token_hash` is never selected, so no response can carry it, and
// the plaintext token is not stored anywhere to read.

const shareLinkColumns = {
  id: shareLink.id,
  label: shareLink.label,
  status: shareLink.status,
  createdAt: shareLink.createdAt,
  createdByUserId: shareLink.createdByUserId,
  createdByName: user.name,
  expiresAt: shareLink.expiresAt,
  finalHandover: shareLink.finalHandover,
  pinnedPubVersion: clientPublication.pubVersion,
  revokedAt: shareLink.revokedAt,
  version: shareLink.version,
};

async function selectShareLinks(db: DotteamDb, where: SQL | undefined, nowMs: number) {
  const now = epochMsToInstant(nowMs);
  const rows = await db
    .select(shareLinkColumns)
    .from(shareLink)
    .innerJoin(user, eq(user.id, shareLink.createdByUserId))
    .leftJoin(clientPublication, eq(clientPublication.id, shareLink.pinnedPublicationId))
    .where(where)
    .orderBy(desc(shareLink.createdAt), desc(shareLink.id));
  return rows.map((row) => {
    const usable = isShareLinkActive(
      { id: row.id, status: row.status, expires_at: row.expiresAt, final_handover: row.finalHandover },
      now,
    );
    const view: ShareLinkView = {
      id: row.id,
      label: row.label,
      status: usable ? "active" : row.status === "revoked" ? "revoked" : "expired",
      createdAt: row.createdAt,
      createdBy: { id: row.createdByUserId, name: row.createdByName },
      expiresAt: row.expiresAt,
      finalHandover: row.finalHandover,
      pinnedPubVersion: row.pinnedPubVersion,
      revokedAt: row.revokedAt,
      version: row.version,
    };
    return view;
  });
}

/** One link of the project, or `null` for an absent id and another project's link alike. */
export async function findShareLink(
  db: DotteamDb,
  projectId: string,
  linkId: string,
  nowMs: number,
): Promise<ShareLinkView | null> {
  const [link] = await selectShareLinks(db, and(eq(shareLink.projectId, projectId), eq(shareLink.id, linkId)), nowMs);
  return link ?? null;
}

/**
 * Links mutation `mutationId` revoked. A revoked link is never written again,
 * so a replay counts the same rows as the original answer.
 */
export async function countLinksRevokedBy(db: DotteamDb, projectId: string, mutationId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(shareLink)
    .where(
      and(eq(shareLink.lastMutationId, mutationId), eq(shareLink.projectId, projectId), eq(shareLink.status, "revoked")),
    );
  return row?.total ?? 0;
}

export type ShareLinkListOutcome = { ok: true; items: ShareLinkView[]; activeCount: number } | PlanFailure;

/**
 * `GET /api/v1/projects/:projectId/share-links`: every link, newest first.
 * `activeCount` counts what the limit, revoke-all and archive count: links not
 * revoked, expired ones included.
 */
export async function listShareLinks(
  d1: D1Database,
  query: { actorId: string; projectId: string; now?: number },
): Promise<ShareLinkListOutcome> {
  const access = await authorizeSharing(d1, query.actorId, query.projectId);
  if (!access.ok) {
    return access.outcome;
  }
  // lazy: every revoked link is listed too; page this when a project rotates
  // links often enough for hundreds of them.
  const items = await selectShareLinks(access.db, eq(shareLink.projectId, access.project.id), query.now ?? Date.now());
  return { ok: true, items, activeCount: items.filter((link) => link.status !== "revoked").length };
}
