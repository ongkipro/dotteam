import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { project } from "../../src/db/schema";
import { fileReadableByActorSql } from "../../src/lib/files/file-read-scope";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { projectVisibility } from "../../src/lib/permissions/project-visibility";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  insertFileEvidence,
  insertSyntheticFileRows,
  resetFileEvidenceTables,
} from "../helpers/files-evidence";
import { PERM_PROJECTS, PERM_USERS, permDb, seedPermFixture } from "../helpers/perm-fixture";

// TASK-058: `fileReadableByActorSql` re-states the non-owner arm of the
// TASK-050 `projectVisibility()` predicate inside one SQL statement. For every
// TASK-050 fixture actor (including the suspended Director E), the projects
// whose evidence file the actor may read must be exactly the projects
// `projectVisibility(loadActorScope(actor))` returns, except that the `owner`
// also reads unattached files.

const UNATTACHED_FILE_ID = "parity-file-unattached";

function evidenceFileId(projectId: string): string {
  return `parity-file-${projectId}`;
}

beforeAll(async () => {
  await resetFileEvidenceTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await resetDomainTables();
  await seedPermFixture();
  for (const projectId of Object.values(PERM_PROJECTS)) {
    const taskId = `parity-task-${projectId}`;
    await env.DB.prepare(
      "INSERT INTO task (id, project_id, title, title_normalized, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(taskId, projectId, taskId, taskId, PERM_USERS.owner)
      .run();
    // Created by the owner, so no non-owner actor reads it as its creator.
    const revisionId = await insertSyntheticFileRows(evidenceFileId(projectId), PERM_USERS.owner);
    await insertFileEvidence({ taskId, fileRevisionId: revisionId, addedByUserId: PERM_USERS.owner });
  }
  await insertSyntheticFileRows(UNATTACHED_FILE_ID, PERM_USERS.owner);
});

async function readableFileIds(userId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT f.id AS id FROM file_object f WHERE ${fileReadableByActorSql("f")} ORDER BY f.id`,
  )
    .bind(userId)
    .all<{ id: string }>();
  return results.map((row) => row.id);
}

describe("fileReadableByActorSql parity with projectVisibility", () => {
  it.each(Object.entries(PERM_USERS))("matches the TASK-050 predicate for actor %s", async (_name, userId) => {
    const scope = await loadActorScope(permDb(), userId);
    const visibleProjects = await permDb()
      .select({ id: project.id })
      .from(project)
      .where(projectVisibility(scope))
      .orderBy(project.id);
    const expected = visibleProjects.map((row) => evidenceFileId(row.id));
    if (scope?.role === "owner") {
      expected.push(UNATTACHED_FILE_ID);
    }

    expect(await readableFileIds(userId)).toEqual(expected.sort());
  });

  it("reads nothing for an unknown or suspended actor", async () => {
    expect(await readableFileIds("parity-user-absent")).toEqual([]);
    expect(await readableFileIds(PERM_USERS.e)).toEqual([]);
  });
});
