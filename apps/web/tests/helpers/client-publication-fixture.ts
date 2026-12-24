import {
  emptyClientJourneyDraft,
  type ClientDraftDeliverable,
  type ClientJourneyDraft,
  type ClientPreviewResponse,
  type ClientPublicationCommandResponse,
  type ClientSnapshot,
} from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { saveClientDraft } from "../../src/lib/client-journey/draft-commands";
import { previewClientJourney } from "../../src/lib/client-journey/draft-preview";
import { publishClientJourney } from "../../src/lib/client-journey/publication-commands";
import { resetClientJourneyTables } from "./db-client-journey-reset";
import {
  PLAN_TEAMS,
  PLAN_USERS,
  planApi,
  resetPlanRows,
  seedPlanProject,
  seedPlanTask,
  setupPlanApiFixture,
  wibDateOffset,
  type PlanApiFixture,
  type PlanApiMember,
} from "./milestone-fixture";

// Synthetic TASK-100 fixture on top of the TASK-081 plan personas:
// - `site` (Delivery, finite): baseline v1 of `kickoff` (verified) and
//   `launch` (active, linked to `siteTask`), 50 % each, health `On track`;
// - `other` (Delivery): a second visible project with its own task;
// - `retainer` (Delivery): a KPI without an actual.
// `directorDelivery` leads all three, `staffDelivery` is Staff on them,
// `ctoEng` is a leader who sees none of them.

export const CP = Object.freeze({
  site: "cp-site",
  other: "cp-other",
  retainer: "cp-retainer",
  siteTask: "cp-task-site",
  otherTask: "cp-task-other",
  kickoff: "cp-milestone-kickoff",
  launch: "cp-milestone-launch",
  kpi: "cp-kpi",
});

/** Internal wording that must never reach a snapshot or its HTML. */
export const INTERNAL_WORDS = Object.freeze({
  project: "Internal codename Falcon",
  task: "Internal task wording",
  milestone: "Internal milestone wording",
  fileName: "internal-file-name.png",
});

export const director = PLAN_USERS.directorDelivery;

export async function setupClientPublicationFixture(): Promise<PlanApiFixture> {
  await resetClientJourneyTables();
  return setupPlanApiFixture();
}

export async function resetClientPublicationRows(): Promise<void> {
  await resetClientJourneyTables();
  await resetPlanRows();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await env.DB.prepare("UPDATE member SET status = 'active'").run();
  for (const id of [CP.site, CP.other]) {
    await seedPlanProject({ id, name: `${INTERNAL_WORDS.project} ${id}`, ownerUserId: director, teamIds: [PLAN_TEAMS.delivery] });
  }
  await seedPlanProject({
    id: CP.retainer,
    ownerUserId: director,
    teamIds: [PLAN_TEAMS.delivery],
    reportingMode: "retainer",
  });
  await seedPlanTask({ id: CP.siteTask, projectId: CP.site, title: INTERNAL_WORDS.task });
  await seedPlanTask({ id: CP.otherTask, projectId: CP.other });
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO milestone (id, project_id, name, name_normalized, weight, target_date, status, verified_at, verified_by_user_id, created_by_user_id)
       VALUES (?, ?, ?, 'kickoff', 50, ?, 'verified', '2026-12-01T03:00:00Z', ?, ?)`,
    ).bind(CP.kickoff, CP.site, `${INTERNAL_WORDS.milestone} A`, wibDateOffset(10), director, director),
    env.DB.prepare(
      `INSERT INTO milestone (id, project_id, name, name_normalized, weight, target_date, created_by_user_id)
       VALUES (?, ?, ?, 'launch', 50, ?, ?)`,
    ).bind(CP.launch, CP.site, `${INTERNAL_WORDS.milestone} B`, wibDateOffset(20), director),
    env.DB.prepare(
      "INSERT INTO project_baseline (id, project_id, baseline_version, created_by_user_id) VALUES ('cp-baseline', ?, 1, ?)",
    ).bind(CP.site, director),
    env.DB.prepare(
      `INSERT INTO project_baseline_milestone (project_baseline_id, milestone_id, weight)
       VALUES ('cp-baseline', ?, 50), ('cp-baseline', ?, 50)`,
    ).bind(CP.kickoff, CP.launch),
    env.DB.prepare("INSERT INTO milestone_task (milestone_id, task_id) VALUES (?, ?)").bind(CP.launch, CP.siteTask),
    env.DB.prepare(
      `INSERT INTO project_period_kpi (id, project_id, name, period_start, period_end, target_value, unit, created_by_user_id)
       VALUES (?, ?, 'Qualified leads', '2026-12-01', '2026-12-31', 40, 'leads', ?)`,
    ).bind(CP.kpi, CP.retainer, director),
  ]);
}

export type SyntheticContentType = "application/pdf" | "image/png";

/** Inserts file `fileId` with one revision per content type (no R2 bytes); revision ids are `<fileId>-r<n>`. */
export async function insertSyntheticFile(
  fileId: string,
  contentTypes: readonly SyntheticContentType[] = ["image/png"],
  uploaderId: string = director,
): Promise<void> {
  const reserve = (index: number) =>
    env.DB.prepare(
      `INSERT INTO upload_reservation
         (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
       VALUES (?, ?, ?, ?, ?, 64, 'attached', ?)`,
    ).bind(
      `${fileId}-r${index}`,
      index === 1 ? "create" : "replace",
      fileId,
      `files/${fileId}/${fileId}-r${index}`,
      INTERNAL_WORDS.fileName,
      uploaderId,
    );
  await env.DB.batch([
    ...contentTypes.map((_, index) => reserve(index + 1)),
    env.DB.prepare("INSERT INTO file_object (id, created_by_user_id) VALUES (?, ?)").bind(fileId, uploaderId),
    ...contentTypes.map((contentType, index) =>
      env.DB.prepare(
        `INSERT INTO file_revision
           (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, 64, ?, ?)`,
      ).bind(
        `${fileId}-r${index + 1}`,
        fileId,
        index + 1,
        `files/${fileId}/${fileId}-r${index + 1}`,
        INTERNAL_WORDS.fileName,
        contentType,
        "0".repeat(64),
        uploaderId,
      ),
    ),
  ]);
}

/** Pins `revisionId` as evidence of `taskId`; the evidence id is `<revisionId>@<taskId>`. */
export async function attachEvidence(revisionId: string, taskId: string = CP.siteTask): Promise<string> {
  const id = `${revisionId}@${taskId}`;
  await env.DB.prepare(
    "INSERT INTO task_evidence (id, task_id, kind, file_revision_id, added_by_user_id) VALUES (?, ?, 'file_revision', ?, ?)",
  )
    .bind(id, taskId, revisionId, director)
    .run();
  return id;
}

export async function withdrawEvidence(evidenceId: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE task_evidence SET withdrawn_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), withdrawn_by_user_id = ?, version = version + 1 WHERE id = ?`,
  )
    .bind(director, evidenceId)
    .run();
}

export async function markTombstoned(fileId: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE file_object SET deleted_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), deleted_by_user_id = ? WHERE id = ?",
  )
    .bind(director, fileId)
    .run();
}

/** A live file on `siteTask`, ready to publish; returns its first revision id. */
export async function publishableFile(
  fileId: string,
  contentTypes: readonly SyntheticContentType[] = ["image/png"],
  uploaderId: string = director,
): Promise<string> {
  await insertSyntheticFile(fileId, contentTypes, uploaderId);
  await attachEvidence(`${fileId}-r1`);
  return `${fileId}-r1`;
}

export function fileItem(fileRevisionId: string, title = "Approved artwork"): ClientDraftDeliverable {
  return { kind: "file", fileRevisionId, title, altText: "Synthetic artwork" };
}

export function linkItem(url: string, title = "Staging site"): ClientDraftDeliverable {
  return { kind: "link", url, title };
}

/** A complete draft of `site`: publishable as it is while health is `On track`. */
export function siteDraft(overrides: Partial<ClientJourneyDraft> = {}): ClientJourneyDraft {
  return {
    ...emptyClientJourneyDraft(),
    headline: "Launch is on schedule",
    objective: "A faster public site.",
    latestUpdate: { summary: "Design is approved.", details: "Next we build the pages." },
    nextAction: { owner: "client", text: "Send the final photos.", dueDate: "2027-01-15" },
    contact: { name: "Synthetic Contact", channel: "hello@dotteam.test" },
    milestones: [
      { milestoneId: CP.kickoff, publicTitle: "Design approved", visible: true },
      { milestoneId: CP.launch, publicTitle: "Site live", visible: true },
    ],
    ...overrides,
  };
}

export interface ServiceOptions {
  actorId?: string;
  projectId?: string;
  now?: number;
  key?: string;
}

export function command(body: unknown, options: ServiceOptions = {}) {
  return {
    actorId: options.actorId ?? director,
    transport: "web" as const,
    idempotencyKey: options.key ?? `cp-${crypto.randomUUID()}`,
    bodyText: JSON.stringify(body),
    projectId: options.projectId ?? CP.site,
    ...(options.now === undefined ? {} : { now: options.now }),
  };
}

/** Saves `draft` over the current version and returns the new version. */
export async function saveDraft(draft: ClientJourneyDraft, options: ServiceOptions = {}): Promise<number> {
  const row = await env.DB.prepare("SELECT version FROM client_journey WHERE project_id = ?")
    .bind(options.projectId ?? CP.site)
    .first<{ version: number }>();
  const outcome = await saveClientDraft(env.DB, command({ draft, expectedVersion: row?.version ?? null }, options));
  if (!outcome.ok) {
    throw new Error(`draft save refused: ${JSON.stringify(outcome)}`);
  }
  return outcome.version;
}

export async function preview(options: ServiceOptions = {}): Promise<ClientPreviewResponse> {
  const outcome = await previewClientJourney(env.DB, {
    actorId: options.actorId ?? director,
    projectId: options.projectId ?? CP.site,
    now: options.now,
  });
  if (!outcome.ok) {
    throw new Error(`preview refused: ${JSON.stringify(outcome)}`);
  }
  return outcome;
}

export function publishBody(from: ClientPreviewResponse, changeNote?: string) {
  return {
    expectedVersion: from.draftVersion,
    expectedSourceSignature: from.sourceSignature,
    ...(changeNote === undefined ? {} : { changeNote }),
  };
}

/** Previews and publishes the stored draft; the publication as the API answers it. */
export async function publish(options: ServiceOptions = {}): Promise<ClientPublicationCommandResponse> {
  const outcome = await publishClientJourney(env.DB, command(publishBody(await preview(options)), options));
  if (!outcome.ok) {
    throw new Error(`publish refused: ${JSON.stringify(outcome)}`);
  }
  return outcome;
}

export interface StoredPublication {
  id: string;
  pub_version: number;
  payload_json: string;
  content_hash: string;
  source_versions_json: string;
  previous_publication_id: string | null;
  change_note: string | null;
  published_by_user_id: string;
  published_at: string;
}

export async function storedPublications(projectId: string = CP.site): Promise<StoredPublication[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, pub_version, payload_json, content_hash, source_versions_json, previous_publication_id, change_note,
            published_by_user_id, published_at
     FROM client_publication WHERE project_id = ? ORDER BY pub_version`,
  )
    .bind(projectId)
    .all<StoredPublication>();
  return results;
}

export async function storedSnapshot(pubVersion: number, projectId: string = CP.site): Promise<ClientSnapshot> {
  const row = (await storedPublications(projectId)).find((entry) => entry.pub_version === pubVersion);
  if (row === undefined) {
    throw new Error(`publication v${pubVersion} missing`);
  }
  return JSON.parse(row.payload_json) as ClientSnapshot;
}

export async function storedJourney(projectId: string = CP.site) {
  const row = await env.DB.prepare(
    "SELECT version, current_publication_id, last_published_at FROM client_journey WHERE project_id = ?",
  )
    .bind(projectId)
    .first<{ version: number; current_publication_id: string | null; last_published_at: string | null }>();
  if (row === null) {
    throw new Error("journey missing");
  }
  return row;
}

const CLIENT_ROW_TABLES = [
  "client_journey",
  "client_publication",
  "client_publication_asset",
  "client_publication_withdrawal",
  "client_asset_withdrawal",
  "client_external_approval",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;

/** Row counts of every table a client-journey command writes, plus the journey versions. */
export async function clientRowCounts(): Promise<Record<string, number>> {
  const results = await env.DB.batch<{ value: number }>([
    ...CLIENT_ROW_TABLES.map((table) => env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`)),
    env.DB.prepare("SELECT COALESCE(SUM(version), 0) AS value FROM client_journey"),
  ]);
  return Object.fromEntries(
    [...CLIENT_ROW_TABLES, "journeyVersions"].map((name, index) => [name, results[index]?.results[0]?.value ?? -1]),
  );
}

/** Runs `attempt` and asserts that it wrote nothing. */
export async function expectNoWrite<Result>(attempt: () => Promise<Result>): Promise<Result> {
  const before = await clientRowCounts();
  const result = await attempt();
  expect(await clientRowCounts()).toEqual(before);
  return result;
}

export function clientPath(suffix = "", projectId: string = CP.site): string {
  return `/api/v1/projects/${projectId}/client${suffix}`;
}

/** A client-journey write over HTTP with a fresh Idempotency-Key unless one is given. */
export function clientWrite(
  member: PlanApiMember,
  path: string,
  body: unknown,
  options: { method?: "POST" | "PUT"; key?: string | null } = {},
): Promise<Response> {
  return planApi(member, path, {
    method: options.method ?? "POST",
    body,
    idempotencyKey: options.key === undefined ? `cp-${crypto.randomUUID()}` : options.key,
  });
}
