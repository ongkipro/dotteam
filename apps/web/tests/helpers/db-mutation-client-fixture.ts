import { env } from "cloudflare:workers";
import { resetClientJourneyTables } from "./db-client-journey-reset";
import {
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_USERS,
  countRows,
  seedCoordinationFixture,
} from "./db-mutation-coordination-fixture";
import { insertFileEvidence } from "./db-mutation-execution-fixture";

// Synthetic TASK-097 client-journey rows (0007) for the guarded-mutation
// tests, on top of the TASK-078 coordination fixture: project P (teams X and
// Y, owned by the workspace `owner`) has a journey without a publication;
// project Q (teams Y and Z, owned by CTO Y) is hidden from Director D. Every
// `insert*` helper writes D1 directly, as an earlier or concurrent committed
// command would have.

export { COORD_PROJECTS as CLIENT_PROJECTS, COORD_TASKS as CLIENT_TASKS, COORD_USERS as CLIENT_USERS };

export const JOURNEY_P = "client-journey-p";
export const PUBLISHED_AT = "2026-12-21T09:30:00Z";
/** `insertFileEvidence(task, id)` pins this revision. */
export const revisionOf = (evidenceId: string): string => `${evidenceId}-revision`;

export async function seedClientJourneyFixture(): Promise<void> {
  await resetClientJourneyTables();
  await seedCoordinationFixture();
  await insertJourney(JOURNEY_P, COORD_PROJECTS.p);
}

export async function insertJourney(id: string, projectId: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES (?, ?, '{}', ?)",
  )
    .bind(id, projectId, COORD_USERS.owner)
    .run();
}

/** Inserts publication `id` as version `pubVersion`; `current` points the project's journey at it, as a publish does. */
export async function insertPublication(
  id: string,
  projectId: string,
  pubVersion: number,
  options: { current?: boolean } = {},
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO client_publication
         (id, project_id, pub_version, payload_json, content_hash, source_versions_json, published_by_user_id, published_at)
       VALUES (?, ?, ?, '{}', ?, '{}', ?, ?)`,
    ).bind(id, projectId, pubVersion, "d".repeat(64), COORD_USERS.owner, PUBLISHED_AT),
    ...(options.current === true
      ? [
          env.DB.prepare(
            `UPDATE client_journey SET current_publication_id = ?, last_published_at = ?, version = version + 1
             WHERE project_id = ?`,
          ).bind(id, PUBLISHED_AT, projectId),
        ]
      : []),
  ]);
}

/** Inserts the withdrawal row only; the journey pointer keeps naming the publication. */
export async function insertPublicationWithdrawal(publicationId: string, projectId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO client_publication_withdrawal (id, publication_id, project_id, reason, withdrawn_by_user_id)
     VALUES (?, ?, ?, 'Synthetic withdrawal', ?)`,
  )
    .bind(`${publicationId}-withdrawal`, publicationId, projectId, COORD_USERS.owner)
    .run();
}

export async function insertPublicationAsset(id: string, publicationId: string, projectId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO client_publication_asset (id, publication_id, project_id, public_id, kind) VALUES (?, ?, ?, ?, 'link')`,
  )
    .bind(id, publicationId, projectId, `public-${id}`.padEnd(16, "0"))
    .run();
}

export async function insertShareLink(
  id: string,
  projectId: string,
  options: { revoked?: boolean; expiresAt?: string } = {},
): Promise<void> {
  // A readable synthetic hash: the id's bytes as hex, padded to 64 characters.
  const tokenHash = Array.from(new TextEncoder().encode(id), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .padEnd(64, "0");
  await env.DB.prepare(
    `INSERT INTO share_link (id, project_id, token_hash, label, expires_at, status, revoked_at, revoked_by_user_id, created_by_user_id)
     VALUES (?, ?, ?, 'Client', ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      projectId,
      tokenHash,
      options.expiresAt ?? null,
      options.revoked ? "revoked" : "active",
      options.revoked ? PUBLISHED_AT : null,
      options.revoked ? COORD_USERS.owner : null,
      COORD_USERS.owner,
    )
    .run();
}

/** Attaches file evidence `id` to task T of project P and returns its pinned revision id. */
export async function insertPublishableRevision(id: string, taskId: string = COORD_TASKS.t): Promise<string> {
  await insertFileEvidence(taskId, id);
  return revisionOf(id);
}

export async function setProjectState(
  projectId: string,
  state: { lifecycle?: string; archived?: boolean; requiresOwnerApproval?: boolean },
): Promise<void> {
  if (state.lifecycle !== undefined) {
    await env.DB.prepare("UPDATE project SET lifecycle = ? WHERE id = ?").bind(state.lifecycle, projectId).run();
  }
  if (state.requiresOwnerApproval !== undefined) {
    await env.DB.prepare("UPDATE project SET requires_owner_approval = ? WHERE id = ?")
      .bind(state.requiresOwnerApproval ? 1 : 0, projectId)
      .run();
  }
  if (state.archived !== undefined) {
    await env.DB.prepare("UPDATE project SET archived_at = ?, archived_by_user_id = ? WHERE id = ?")
      .bind(state.archived ? PUBLISHED_AT : null, state.archived ? COORD_USERS.owner : null, projectId)
      .run();
  }
}

const CLIENT_STATE_QUERIES = {
  journeys: "SELECT * FROM client_journey ORDER BY id",
  publications: "SELECT * FROM client_publication ORDER BY id",
  assets: "SELECT * FROM client_publication_asset ORDER BY id",
  publicationWithdrawals: "SELECT * FROM client_publication_withdrawal ORDER BY id",
  assetWithdrawals: "SELECT * FROM client_asset_withdrawal ORDER BY id",
  approvals: "SELECT * FROM client_external_approval ORDER BY id",
  links: "SELECT * FROM share_link ORDER BY id",
  projects: "SELECT * FROM project ORDER BY id",
  audit: "SELECT id FROM audit_event ORDER BY id",
  receipts: "SELECT id FROM mutation_receipt ORDER BY id",
  outbox: "SELECT id FROM outbox_event ORDER BY id",
} as const;

/** Every client-journey, project and ledger row, so an equal snapshot means nothing was written. */
export async function readClientState(): Promise<Record<keyof typeof CLIENT_STATE_QUERIES, unknown[]>> {
  const names = Object.keys(CLIENT_STATE_QUERIES) as (keyof typeof CLIENT_STATE_QUERIES)[];
  const results = await env.DB.batch(names.map((name) => env.DB.prepare(CLIENT_STATE_QUERIES[name])));
  return Object.fromEntries(names.map((name, index) => [name, results[index]?.results ?? []])) as Record<
    keyof typeof CLIENT_STATE_QUERIES,
    unknown[]
  >;
}

export async function ledgerCounts(): Promise<{ audit: number; receipts: number; outbox: number }> {
  return {
    audit: await countRows("audit_event"),
    receipts: await countRows("mutation_receipt"),
    outbox: await countRows("outbox_event"),
  };
}
