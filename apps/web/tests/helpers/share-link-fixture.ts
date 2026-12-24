import type { ArchiveProjectInput, CreateShareLinkInput } from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import type { SharingCommand } from "../../src/lib/client-journey/share-link-project";
import { resetClientJourneyTables } from "./db-client-journey-reset";
import {
  PLAN_TEAMS,
  PLAN_USERS,
  resetPlanRows,
  seedPlanProject,
  setupPlanApiFixture,
  type PlanApiFixture,
  type PlanApiMember,
} from "./milestone-fixture";

// Synthetic TASK-101 sharing fixture on the TASK-081 plan personas: project
// `OPEN` (active) and `CLOSED` (completed) belong to Delivery, `OTHER` to
// Design only, so Delivery members do not see it. `insert*` helpers write D1
// directly, as an earlier or concurrent committed command would have.

export const SHARING_PROJECTS = Object.freeze({
  open: "share-project-open",
  closed: "share-project-closed",
  other: "share-project-other",
});

export const FIXTURE_AT = "2026-12-20T02:00:00Z";
/** 2026-12-24T03:04:05Z, the injected service clock. */
export const NOW_MS = Date.UTC(2026, 11, 24, 3, 4, 5);
export const NOW = "2026-12-24T03:04:05Z";

export async function setupSharingFixture(): Promise<PlanApiFixture> {
  await resetClientJourneyTables();
  return setupPlanApiFixture();
}

export async function resetSharingRows(): Promise<void> {
  await resetClientJourneyTables();
  await resetPlanRows();
  const ownerUserId = PLAN_USERS.directorDelivery;
  await seedPlanProject({ id: SHARING_PROJECTS.open, ownerUserId, teamIds: [PLAN_TEAMS.delivery], lifecycle: "active" });
  await seedPlanProject({ id: SHARING_PROJECTS.closed, ownerUserId, teamIds: [PLAN_TEAMS.delivery], lifecycle: "completed" });
  await seedPlanProject({
    id: SHARING_PROJECTS.other,
    ownerUserId: PLAN_USERS.directorDesign,
    teamIds: [PLAN_TEAMS.design],
    lifecycle: "completed",
  });
}

export async function insertLink(
  id: string,
  projectId: string,
  options: { expiresAt?: string; revoked?: boolean; createdAt?: string } = {},
): Promise<void> {
  const tokenHash = Array.from(new TextEncoder().encode(id), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .padEnd(64, "0");
  await env.DB.prepare(
    `INSERT INTO share_link (id, project_id, token_hash, label, expires_at, status, revoked_at, revoked_by_user_id, created_by_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      projectId,
      tokenHash,
      `Label ${id}`,
      options.expiresAt ?? null,
      options.revoked ? "revoked" : "active",
      options.revoked ? FIXTURE_AT : null,
      options.revoked ? PLAN_USERS.directorDual : null,
      PLAN_USERS.directorDelivery,
      options.createdAt ?? FIXTURE_AT,
    )
    .run();
}

/** Publishes version `pubVersion` as the project's current publication. */
export async function publish(id: string, projectId: string, pubVersion: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES (?, ?, '{}', ?)
       ON CONFLICT (project_id) DO NOTHING`,
    ).bind(`journey-${projectId}`, projectId, PLAN_USERS.directorDelivery),
    env.DB.prepare(
      `INSERT INTO client_publication
         (id, project_id, pub_version, payload_json, content_hash, source_versions_json, published_by_user_id, published_at)
       VALUES (?, ?, ?, '{}', ?, '{}', ?, ?)`,
    ).bind(id, projectId, pubVersion, "d".repeat(64), PLAN_USERS.directorDelivery, FIXTURE_AT),
    env.DB.prepare(
      `UPDATE client_journey SET current_publication_id = ?, last_published_at = ?, version = version + 1 WHERE project_id = ?`,
    ).bind(id, FIXTURE_AT, projectId),
  ]);
}

/** Withdraws `publicationId`; `clearPointer: false` leaves the journey pointing at it. */
export async function withdraw(publicationId: string, projectId: string, clearPointer = true): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO client_publication_withdrawal (id, publication_id, project_id, reason, withdrawn_by_user_id)
       VALUES (?, ?, ?, 'Synthetic withdrawal', ?)`,
    ).bind(`${publicationId}-withdrawal`, publicationId, projectId, PLAN_USERS.directorDelivery),
    ...(clearPointer
      ? [env.DB.prepare("UPDATE client_journey SET current_publication_id = NULL WHERE project_id = ?").bind(projectId)]
      : []),
  ]);
}

/** Direct project column writes that do not bump `version`. */
export async function patchProject(projectId: string, assignment: string, ...values: (string | number | null)[]): Promise<void> {
  await env.DB.prepare(`UPDATE project SET ${assignment} WHERE id = ?`)
    .bind(...values, projectId)
    .run();
}

export async function requireOwnerApproval(projectId: string): Promise<void> {
  await patchProject(projectId, "requires_owner_approval = 1");
}

export async function markArchived(projectId: string): Promise<void> {
  await patchProject(projectId, "archived_at = ?, archived_by_user_id = ?", FIXTURE_AT, PLAN_USERS.directorDelivery);
}

export async function projectVersion(projectId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT version FROM project WHERE id = ?").bind(projectId).first<{ version: number }>();
  if (row === null) throw new Error("project missing");
  return row.version;
}

export interface LinkRow {
  id: string;
  status: string;
  expires_at: string | null;
  final_handover: number;
  pinned_publication_id: string | null;
  revoked_at: string | null;
  revoked_by_user_id: string | null;
  revoke_reason: string | null;
  version: number;
}

export async function linkRows(projectId: string): Promise<LinkRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, status, expires_at, final_handover, pinned_publication_id, revoked_at, revoked_by_user_id, revoke_reason, version
     FROM share_link WHERE project_id = ? ORDER BY id`,
  )
    .bind(projectId)
    .all<LinkRow>();
  return results;
}

/** A service command as the Worker builds it, with the injected clock. */
export function sharingCommand(
  member: PlanApiMember,
  projectId: string,
  idempotencyKey: string,
  body: ArchiveProjectInput | CreateShareLinkInput | object,
  now = NOW_MS,
): SharingCommand {
  return { actorId: member.userId, transport: "web", idempotencyKey, bodyText: JSON.stringify(body), projectId, now };
}

/** Every value of every table as one text, for "this secret is stored nowhere" checks. */
export async function dumpDatabase(): Promise<string> {
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  ).all<{ name: string }>();
  const parts: string[] = [];
  for (const { name } of tables) {
    const { results } = await env.DB.prepare(`SELECT * FROM "${name}"`).all();
    parts.push(`${name}: ${JSON.stringify(results)}`);
  }
  return parts.join("\n");
}
