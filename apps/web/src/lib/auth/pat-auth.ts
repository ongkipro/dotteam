import {
  PAT_MCP_TRANSPORT_SCOPES,
  PAT_REST_TRANSPORT_SCOPES,
  type PatScope,
  type PatTransportScope,
} from "@dotteam/shared/contracts/integrations";
import type { MemberRole } from "../../db/schema";
import { UTC_ISO_FORMAT_SQL_TEXT, UTC_ISO_NOW_SQL_TEXT } from "../../db/utc-timestamp";
import type { Membership } from "./membership";
import { hashPatToken, parsePatScopes } from "./pat-token";

// D1 reads and writes of the token gates in `worker/auth.ts` (TASK-123,
// `identity.pat`, `B05-L1-04`); the pure rules are in `pat-token.ts`. A token is
// read from the primary D1 database on every request and never cached, so a
// revocation, an expiry or the end of a membership denies the next request.

/** Where a token is used; also the `audit_event.transport` of its writes. */
export type PatTransport = "cli" | "mcp";

const ACCEPTED_TRANSPORT_SCOPES: Readonly<Record<PatTransport, readonly PatTransportScope[]>> = {
  cli: PAT_REST_TRANSPORT_SCOPES,
  mcp: PAT_MCP_TRANSPORT_SCOPES,
};

/** What the gates and later tools may know about the token of a request. */
export interface PatGrant {
  readonly tokenId: string;
  readonly scopes: readonly PatScope[];
  readonly transportScope: PatTransportScope;
  readonly expiresAt: string;
}

export type PatAuthentication =
  | {
      kind: "allowed";
      user: { id: string; email: string; name: string };
      membership: Membership & { status: "active" };
      grant: PatGrant;
    }
  /** Unknown, revoked or expired token, or an inactive member; the caller never learns which. */
  | { kind: "unauthenticated" }
  /** A valid token that may not be used on this transport. */
  | { kind: "wrong_transport" };

interface PatRow {
  token_id: string;
  transport_scope: PatTransportScope;
  scopes_json: string;
  expires_at: string;
  user_id: string;
  email: string;
  name: string;
  member_id: string;
  role: MemberRole;
}

/** One D1 read: the active, unexpired token joined with its active member. */
export async function authenticatePat(
  d1: D1Database,
  token: string,
  transport: PatTransport,
): Promise<PatAuthentication> {
  const row = await d1
    .prepare(
      `SELECT t."id" AS token_id, t."transport_scope", t."scopes_json", t."expires_at",
              u."id" AS user_id, u."email", u."name", m."id" AS member_id, m."role"
       FROM "personal_access_token" AS t
       INNER JOIN "member" AS m ON m."user_id" = t."user_id" AND m."status" = 'active'
       INNER JOIN "user" AS u ON u."id" = t."user_id"
       WHERE t."token_hash" = ? AND t."status" = 'active' AND t."expires_at" > ${UTC_ISO_NOW_SQL_TEXT}`,
    )
    .bind(await hashPatToken(token))
    .first<PatRow>();
  const scopes = row === null ? [] : parsePatScopes(row.scopes_json);
  // A stored list without one known scope is a broken row, never a token that opens something.
  if (row === null || scopes.length === 0) {
    return { kind: "unauthenticated" };
  }
  if (!ACCEPTED_TRANSPORT_SCOPES[transport].includes(row.transport_scope)) {
    return { kind: "wrong_transport" };
  }
  return {
    kind: "allowed",
    user: { id: row.user_id, email: row.email, name: row.name },
    membership: { id: row.member_id, userId: row.user_id, role: row.role, status: "active" },
    grant: {
      tokenId: row.token_id,
      scopes,
      transportScope: row.transport_scope,
      expiresAt: row.expires_at,
    },
  };
}

/** `last_used_at` is written at most once in this time per token. */
export const PAT_LAST_USED_INTERVAL_MODIFIER = "-60 seconds";

/**
 * Records that the token was used. Outside the guarded mutation on purpose:
 * it is telemetry, and a changed `version` would make every use conflict with
 * a revocation.
 */
export async function touchPatLastUsed(d1: D1Database, tokenId: string): Promise<void> {
  await d1
    .prepare(
      `UPDATE "personal_access_token" SET "last_used_at" = ${UTC_ISO_NOW_SQL_TEXT}
       WHERE "id" = ? AND "status" = 'active'
         AND ("last_used_at" IS NULL OR "last_used_at" <= strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?))`,
    )
    .bind(tokenId, PAT_LAST_USED_INTERVAL_MODIFIER)
    .run();
}
