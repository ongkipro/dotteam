import { eq } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { member, session, type MemberRole, type MemberStatus } from "../../db/schema";

export interface Membership {
  id: string;
  userId: string;
  role: MemberRole;
  status: MemberStatus;
}

/**
 * Authoritative membership read from the primary D1 database. Called on every
 * protected request and before every session is created (next-request
 * revocation, DEC-004); never cached in KV, cookies or isolate memory.
 */
export async function findMembership(
  db: DotteamDb,
  userId: string,
): Promise<Membership | null> {
  const [row] = await db
    .select({
      id: member.id,
      userId: member.userId,
      role: member.role,
      status: member.status,
    })
    .from(member)
    .where(eq(member.userId, userId))
    .limit(1);
  return row ?? null;
}

export interface SessionMembership {
  userId: string;
  membership: Membership | null;
}

/**
 * Membership of the user who owns the session `token`, in one D1 read; `null`
 * when no session row has that token. Expiry is not checked here: the caller
 * only uses this to deny inactive members before Better Auth touches the session.
 */
export async function findMembershipBySessionToken(
  db: DotteamDb,
  token: string,
): Promise<SessionMembership | null> {
  const [row] = await db
    .select({
      userId: session.userId,
      memberId: member.id,
      role: member.role,
      status: member.status,
    })
    .from(session)
    .leftJoin(member, eq(member.userId, session.userId))
    .where(eq(session.token, token))
    .limit(1);
  if (!row) {
    return null;
  }
  const { userId, memberId, role, status } = row;
  return {
    userId,
    membership:
      memberId !== null && role !== null && status !== null
        ? { id: memberId, userId, role, status }
        : null,
  };
}

export function isActiveMembership(
  membership: Membership | null,
): membership is Membership & { status: "active" } {
  return membership?.status === "active";
}
