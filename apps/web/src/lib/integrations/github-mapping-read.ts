import { GITHUB_EVENTS } from "@dotteam/shared/contracts/github-evidence";
import type { GithubMapping } from "@dotteam/shared/contracts/integrations";
import { and, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import { githubRepoMapping, integrationReceipt, project, user } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { CLIENT_JOURNEY_LEADER_ROLES } from "../permissions/project-authority";
import { projectVisibility } from "../permissions/project-visibility";

// GitHub repository mapping reads (TASK-123, list by TASK-124, `B05-L2-01`):
// for an `owner`, Director or CTO, and only mappings of projects they see now;
// a hidden mapping reads as absent. No column holds the webhook secret, which
// is derived and never stored.

/** Cursor binding of the mapping list (`api.pagination`). */
export const GITHUB_MAPPING_LIST_RESOURCE = "github-mappings";
export const GITHUB_MAPPING_LIST_SORT = "created_at:desc,id:desc";

const creator = alias(user, "mapping_creator");
const revoker = alias(user, "mapping_revoker");

/** The actor's scope when their role may manage mappings; a project check follows on every use. */
export async function mappingLeaderScope(db: DotteamDb, actorId: string): Promise<ActorScope | null> {
  const scope = await loadActorScope(db, actorId);
  return scope !== null && (CLIENT_JOURNEY_LEADER_ROLES as readonly string[]).includes(scope.role) ? scope : null;
}

/** Up to `limit` mappings of projects `scope` sees under `where`, newest first, each with its latest delivery. */
async function selectMappings(
  db: DotteamDb,
  scope: ActorScope,
  where: SQL | undefined,
  limit: number,
): Promise<GithubMapping[]> {
  const rows = await db
    .select({
      id: githubRepoMapping.id,
      repoFullName: githubRepoMapping.repoFullName,
      projectId: githubRepoMapping.projectId,
      projectName: project.name,
      allowedEventsJson: githubRepoMapping.allowedEventsJson,
      status: githubRepoMapping.status,
      createdAt: githubRepoMapping.createdAt,
      createdByUserId: githubRepoMapping.createdByUserId,
      createdByName: creator.name,
      revokedAt: githubRepoMapping.revokedAt,
      revokedByUserId: githubRepoMapping.revokedByUserId,
      revokedByName: revoker.name,
      revokeReason: githubRepoMapping.revokeReason,
      version: githubRepoMapping.version,
    })
    .from(githubRepoMapping)
    .innerJoin(project, eq(project.id, githubRepoMapping.projectId))
    .innerJoin(creator, eq(creator.id, githubRepoMapping.createdByUserId))
    .leftJoin(revoker, eq(revoker.id, githubRepoMapping.revokedByUserId))
    .where(and(where, projectVisibility(scope)))
    .orderBy(desc(githubRepoMapping.createdAt), desc(githubRepoMapping.id))
    .limit(limit);
  if (rows.length === 0) {
    return [];
  }
  // One latest receipt per listed mapping; the ids travel as one JSON parameter.
  const deliveries = await db
    .select({
      mappingId: integrationReceipt.mappingId,
      event: integrationReceipt.eventType,
      outcome: integrationReceipt.outcome,
      receivedAt: integrationReceipt.createdAt,
    })
    .from(integrationReceipt)
    .where(
      inArray(
        integrationReceipt.id,
        sql`(SELECT (SELECT "latest"."id" FROM "integration_receipt" AS "latest"
             WHERE "latest"."mapping_id" = "listed_id"."value"
             ORDER BY "latest"."created_at" DESC, "latest"."id" DESC LIMIT 1)
           FROM json_each(${JSON.stringify(rows.map((row) => row.id))}) AS "listed_id")`,
      ),
    );
  const deliveryOf = new Map(deliveries.map(({ mappingId, ...delivery }) => [mappingId, delivery]));
  return rows.map((row) => {
    const allowed = JSON.parse(row.allowedEventsJson) as unknown[];
    return {
      id: row.id,
      repoFullName: row.repoFullName,
      project: { id: row.projectId, name: row.projectName },
      allowedEvents: GITHUB_EVENTS.filter((event) => allowed.includes(event)),
      status: row.status,
      createdAt: row.createdAt,
      createdBy: { id: row.createdByUserId, name: row.createdByName },
      revokedAt: row.revokedAt,
      revokedBy: row.revokedByUserId === null ? null : { id: row.revokedByUserId, name: row.revokedByName ?? "" },
      revokeReason: row.revokeReason,
      lastDelivery: deliveryOf.get(row.id) ?? null,
      version: row.version,
    };
  });
}

/** One mapping of a project `scope` sees; a hidden and an absent mapping are both `null`. */
export async function findGithubMapping(
  db: DotteamDb,
  scope: ActorScope,
  mappingId: string,
): Promise<GithubMapping | null> {
  const [mapping] = await selectMappings(db, scope, eq(githubRepoMapping.id, mappingId), 1);
  return mapping ?? null;
}

/** Up to `fetchLimit` mappings after `after`, whose `sortValue` is the previous row's `createdAt`. */
export function listGithubMappings(
  db: DotteamDb,
  scope: ActorScope,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<GithubMapping[]> {
  const { after } = page;
  const where =
    after === null
      ? undefined
      : or(
          lt(githubRepoMapping.createdAt, after.sortValue),
          and(eq(githubRepoMapping.createdAt, after.sortValue), lt(githubRepoMapping.id, after.id)),
        );
  return selectMappings(db, scope, where, page.fetchLimit);
}
