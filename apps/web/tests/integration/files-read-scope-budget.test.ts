import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { findDownloadableRevision } from "../../src/db/file-store";
import { fileReadableByActorSql } from "../../src/lib/files/file-read-scope";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetFileEvidenceTables } from "../helpers/files-evidence";

// TASK-058 escalation condition: the scoped download read must stay within
// the local p95 budget (docs/spec/12 API budget <= 750 ms). Synthetic volume
// on the TASK-050 budget shape: 10 teams, 50 users, 1,000 projects on one or
// two teams, one task per project, 3,000 files (2,000 attached as evidence,
// two per task, plus 200 extra evidence rows putting files on a second
// project, and 1,000 unattached). Measured in-Worker against local D1, so it
// bounds the statement cost, not client-to-Worker latency.

const P95_BUDGET_MS = 750;
const SAMPLES = 40;
const PROJECTS = 1000;
const EVIDENCE_FILES = 2000;
const UNATTACHED_FILES = 1000;
const STAFF_USER_ID = "files-budget-user-12";
const DIRECTOR_USER_ID = "files-budget-user-03";
const OWNER_USER_ID = "files-budget-user-00";

const SEED_SQL = [
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO user (id, name, email)
   SELECT printf('files-budget-user-%02d', n), printf('Synthetic budget user %02d', n),
          printf('files-budget-user-%02d@dotteam.test', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO member (id, user_id, role, status)
   SELECT printf('files-budget-member-%02d', n), printf('files-budget-user-%02d', n),
          CASE WHEN n = 0 THEN 'owner' WHEN n < 10 THEN 'director' ELSE 'staff' END, 'active'
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 9)
   INSERT INTO team (id, name, name_normalized)
   SELECT printf('files-budget-team-%02d', n), printf('Budget team %02d', n),
          printf('budget team %02d', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO team_membership (team_id, user_id)
   SELECT printf('files-budget-team-%02d', n % 10), printf('files-budget-user-%02d', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT OR IGNORE INTO team_membership (team_id, user_id)
   SELECT printf('files-budget-team-%02d', (n * 3) % 10), printf('files-budget-user-%02d', n)
   FROM seq WHERE n % 7 = 0`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id)
   SELECT printf('files-budget-project-%04d', n), printf('Budget project %04d', n),
          printf('budget project %04d', n), printf('files-budget-user-%02d', 1 + n % 9),
          'files-budget-user-00'
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT INTO project_team (project_id, team_id)
   SELECT printf('files-budget-project-%04d', n), printf('files-budget-team-%02d', n % 10) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT OR IGNORE INTO project_team (project_id, team_id)
   SELECT printf('files-budget-project-%04d', n), printf('files-budget-team-%02d', (n * 3) % 10)
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT INTO task (id, project_id, title, title_normalized, created_by_user_id)
   SELECT printf('files-budget-task-%04d', n), printf('files-budget-project-%04d', n),
          printf('Budget task %04d', n), printf('budget task %04d', n), 'files-budget-user-00'
   FROM seq`,
  // Files are created by directors 1-9 (never the measured Staff user).
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${EVIDENCE_FILES + UNATTACHED_FILES - 1})
   INSERT INTO upload_reservation
     (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
   SELECT printf('files-budget-rev-%04d', n), 'create', printf('files-budget-file-%04d', n),
          printf('files/files-budget-file-%04d/files-budget-rev-%04d', n, n), 'budget.png', 64, 'attached',
          printf('files-budget-user-%02d', 1 + n % 9)
   FROM seq`,
  `INSERT INTO file_object (id, created_by_user_id)
   SELECT file_object_id, reserved_by_user_id FROM upload_reservation WHERE id LIKE 'files-budget-rev-%'`,
  `INSERT INTO file_revision
     (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
   SELECT id, file_object_id, 1, object_key, original_filename, 'image/png', 64, printf('%064d', 0), reserved_by_user_id
   FROM upload_reservation WHERE id LIKE 'files-budget-rev-%'`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${EVIDENCE_FILES - 1})
   INSERT INTO task_evidence (id, task_id, kind, file_revision_id, added_by_user_id)
   SELECT printf('files-budget-evidence-%04d', n), printf('files-budget-task-%04d', n % ${PROJECTS}),
          'file_revision', printf('files-budget-rev-%04d', n), printf('files-budget-user-%02d', 1 + n % 9)
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 199)
   INSERT INTO task_evidence (id, task_id, kind, file_revision_id, added_by_user_id)
   SELECT printf('files-budget-evidence-extra-%04d', n), printf('files-budget-task-%04d', (n * 7 + 3) % ${PROJECTS}),
          'file_revision', printf('files-budget-rev-%04d', n * 10), printf('files-budget-user-%02d', 1 + n % 9)
   FROM seq`,
];

beforeAll(async () => {
  await resetFileEvidenceTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await resetDomainTables();
  await env.DB.batch(SEED_SQL.map((statement) => env.DB.prepare(statement)));
});

function p95(samples: number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
}

async function measureP95(read: () => Promise<unknown>): Promise<number> {
  const samples: number[] = [];
  for (let index = 0; index < SAMPLES; index += 1) {
    const startedAt = performance.now();
    await read();
    samples.push(performance.now() - startedAt);
  }
  return p95(samples);
}

/** First evidence file the Staff user may read and first it may not. */
async function staffSampleFiles(): Promise<{ visible: string; hidden: string }> {
  const rows = await env.DB.prepare(
    `SELECT f.id AS id, ${fileReadableByActorSql("f")} AS readable
     FROM file_object f WHERE f.id LIKE 'files-budget-file-%' ORDER BY f.id LIMIT ${EVIDENCE_FILES}`,
  )
    .bind(STAFF_USER_ID)
    .all<{ id: string; readable: number }>();
  const visible = rows.results.find((row) => row.readable === 1)?.id;
  const hidden = rows.results.find((row) => row.readable === 0)?.id;
  if (visible === undefined || hidden === undefined) {
    throw new Error("budget seed gave the Staff user no visible or no hidden evidence file");
  }
  return { visible, hidden };
}

const UNATTACHED_SAMPLE = `files-budget-file-${String(EVIDENCE_FILES + 5).padStart(4, "0")}`;

describe("scoped file read local p95 budget", () => {
  it("seeds the synthetic volume with partial Staff visibility", async () => {
    const totals = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM file_object) AS files, (SELECT COUNT(*) FROM task_evidence) AS evidence,
              (SELECT COUNT(*) FROM project) AS projects`,
    ).first<{ files: number; evidence: number; projects: number }>();
    expect(totals).toEqual({ files: EVIDENCE_FILES + UNATTACHED_FILES, evidence: EVIDENCE_FILES + 200, projects: PROJECTS });
    const { visible, hidden } = await staffSampleFiles();
    expect(await findDownloadableRevision(env.DB, visible, null, STAFF_USER_ID)).not.toBeNull();
    expect(await findDownloadableRevision(env.DB, hidden, null, STAFF_USER_ID)).toBeNull();
    expect(await findDownloadableRevision(env.DB, UNATTACHED_SAMPLE, null, STAFF_USER_ID)).toBeNull();
    expect(await findDownloadableRevision(env.DB, UNATTACHED_SAMPLE, null, OWNER_USER_ID)).not.toBeNull();
  });

  it("resolves the scope through indexes, never scanning evidence, tasks or team links", async () => {
    const { visible } = await staffSampleFiles();
    // Same statement text as findDownloadableRevision (latest revision).
    const sql = `SELECT r.id FROM file_revision r JOIN file_object f ON f.id = r.file_object_id
                 WHERE f.id = ? AND f.deleted_at IS NULL AND ${fileReadableByActorSql("f")}
                 ORDER BY r.revision_number DESC LIMIT 1`;
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(visible, STAFF_USER_ID)
      .all<{ detail: string }>();
    const plan = results.map((row) => row.detail);
    console.info(`files-read-scope-budget plan:\n${plan.join("\n")}`);
    expect(
      plan.filter((detail) =>
        /^SCAN (\w+ AS )?(task_evidence|evidence|task|evidence_task|project_team|scope_project_team|team_membership|scope_team_membership|member|scope_member|file_revision|r|evidence_revision)\b/.test(
          detail,
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    ["Staff, visible evidence file", STAFF_USER_ID, "visible"],
    ["Staff, hidden evidence file", STAFF_USER_ID, "hidden"],
    ["Staff, unattached file", STAFF_USER_ID, "unattached"],
    ["Staff, unknown id", STAFF_USER_ID, "unknown"],
    ["Director, hidden or visible evidence file", DIRECTOR_USER_ID, "hidden"],
    ["owner, unattached file", OWNER_USER_ID, "unattached"],
  ] as const)("%s stays within the p95 budget", async (name, userId, sample) => {
    const files = await staffSampleFiles();
    const fileId =
      sample === "unattached" ? UNATTACHED_SAMPLE : sample === "unknown" ? "files-budget-file-absent" : files[sample];
    const measured = await measureP95(() => findDownloadableRevision(env.DB, fileId, null, userId));
    console.info(`files-read-scope-budget ${name}: p95 ${measured.toFixed(2)} ms over ${SAMPLES} samples`);
    expect(measured).toBeLessThanOrEqual(P95_BUDGET_MS);
  });
});
