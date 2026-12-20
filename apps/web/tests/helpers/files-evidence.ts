import { env } from "cloudflare:workers";
import { resetExecutionTables } from "./db-execution-reset";

// TASK-058 read-scope fixtures: teams, projects, tasks and `task_evidence`
// rows written with direct SQL (the guarded evidence write belongs to
// TASK-063 on top of TASK-057), so the file tests do not depend on them.
// Synthetic ids and names only.

/** Clears evidence, tasks and the project/team graph, children first (D1 enforces foreign keys). */
export async function resetFileEvidenceTables(): Promise<void> {
  await resetExecutionTables();
  await env.DB.batch(
    ["project_team", "team_membership", "project", "team"].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
}

export async function insertTeam(teamId: string, memberUserIds: readonly string[]): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
      teamId,
      `Team ${teamId}`,
      `team ${teamId}`,
    ),
    ...memberUserIds.map((userId) =>
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
    ),
  ]);
}

export async function removeTeamMembership(teamId: string, userId: string): Promise<void> {
  const result = await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?")
    .bind(teamId, userId)
    .run();
  if (result.meta.changes !== 1) {
    throw new Error(`team membership ${teamId}/${userId} was not present`);
  }
}

export interface EvidenceProjectSeed {
  projectId: string;
  /** Accountable owner (`project.owner_user_id`). */
  ownerUserId: string;
  createdByUserId: string;
  teamIds: readonly string[];
  /** One task is created per id, in this project. */
  taskIds: readonly string[];
}

/** Inserts a project on `teamIds` with its tasks, in one batch. */
export async function insertEvidenceProject(seed: EvidenceProjectSeed): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
    ).bind(seed.projectId, `Project ${seed.projectId}`, `project ${seed.projectId}`, seed.ownerUserId, seed.createdByUserId),
    ...seed.teamIds.map((teamId) =>
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(seed.projectId, teamId),
    ),
    ...seed.taskIds.map((taskId) =>
      env.DB.prepare(
        "INSERT INTO task (id, project_id, title, title_normalized, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
      ).bind(taskId, seed.projectId, `Task ${taskId}`, `task ${taskId}`, seed.createdByUserId),
    ),
  ]);
}

export interface FileEvidenceSeed {
  taskId: string;
  /** The pinned revision (`task_evidence.file_revision_id`). */
  fileRevisionId: string;
  addedByUserId: string;
  /** Inserts the row already withdrawn by `addedByUserId`. */
  withdrawn?: boolean;
}

/** Inserts one `file_revision` evidence row and returns its id. */
export async function insertFileEvidence(seed: FileEvidenceSeed): Promise<string> {
  const evidenceId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO task_evidence (id, task_id, kind, file_revision_id, added_by_user_id, withdrawn_at, withdrawn_by_user_id)
     VALUES (?, ?, 'file_revision', ?, ?,
             CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') END, CASE WHEN ? THEN ? END)`,
  )
    .bind(
      evidenceId,
      seed.taskId,
      seed.fileRevisionId,
      seed.addedByUserId,
      seed.withdrawn === true ? 1 : 0,
      seed.withdrawn === true ? 1 : 0,
      seed.addedByUserId,
    )
    .run();
  return evidenceId;
}

/** Withdraws an evidence row in place; the row stays (`B02-L2-08`). */
export async function withdrawFileEvidence(evidenceId: string, userId: string): Promise<void> {
  const result = await env.DB.prepare(
    `UPDATE task_evidence
     SET withdrawn_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), withdrawn_by_user_id = ?, version = version + 1
     WHERE id = ? AND withdrawn_at IS NULL`,
  )
    .bind(userId, evidenceId)
    .run();
  if (result.meta.changes !== 1) {
    throw new Error(`evidence ${evidenceId} was not withdrawable`);
  }
}

export interface EvidenceRow {
  id: string;
  file_revision_id: string;
  withdrawn_at: string | null;
}

export async function listFileEvidence(): Promise<EvidenceRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, file_revision_id, withdrawn_at FROM task_evidence ORDER BY created_at, id",
  ).all<EvidenceRow>();
  return results;
}

/** What one Worker request did against D1 and R2. */
export interface BindingTrace {
  /** SQL text of every `DB.prepare()`, in call order. */
  readonly d1Statements: string[];
  /** Keys of every `FILES.get()`, in call order. */
  readonly r2Gets: string[];
}

function tracedBinding<T extends object>(target: T, method: string, record: (arg: string) => void): T {
  return new Proxy(target, {
    get(binding, property) {
      const value: unknown = Reflect.get(binding, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound = (value as (...args: unknown[]) => unknown).bind(binding);
      return property === method
        ? (...args: unknown[]) => {
            record(String(args[0]));
            return bound(...args);
          }
        : bound;
    },
  });
}

/**
 * The test bindings with `DB.prepare` and `FILES.get` recorded, so a test can
 * prove a hidden download does the same D1 and R2 work as an unknown id.
 */
export function tracedFileEnv(): { workerEnv: typeof env; trace: BindingTrace } {
  const trace: BindingTrace = { d1Statements: [], r2Gets: [] };
  const DB = tracedBinding(env.DB, "prepare", (sql) => trace.d1Statements.push(sql));
  const FILES = tracedBinding(env.FILES, "get", (key) => trace.r2Gets.push(key));
  // A read-only view: assigning onto an object inheriting from `env` would
  // run the shared test env's setters and leak the wrappers into later tests.
  const workerEnv = new Proxy(env, {
    get(target, property) {
      if (property === "DB") {
        return DB;
      }
      if (property === "FILES") {
        return FILES;
      }
      return Reflect.get(target, property) as unknown;
    },
  });
  return { workerEnv, trace };
}

/**
 * Inserts an attached single-revision file straight into D1 (reservation,
 * reference and revision; no R2 bytes) for scope and budget reads that never
 * stream. Returns the revision id.
 */
export async function insertSyntheticFileRows(fileId: string, createdByUserId: string): Promise<string> {
  const revisionId = `${fileId}-r1`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO upload_reservation
         (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
       VALUES (?, 'create', ?, ?, 'synthetic.png', 64, 'attached', ?)`,
    ).bind(revisionId, fileId, `files/${fileId}/${revisionId}`, createdByUserId),
    env.DB.prepare("INSERT INTO file_object (id, created_by_user_id) VALUES (?, ?)").bind(fileId, createdByUserId),
    env.DB.prepare(
      `INSERT INTO file_revision
         (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
       VALUES (?, ?, 1, ?, 'synthetic.png', 'image/png', 64, ?, ?)`,
    ).bind(revisionId, fileId, `files/${fileId}/${revisionId}`, "0".repeat(64), createdByUserId),
  ]);
  return revisionId;
}
