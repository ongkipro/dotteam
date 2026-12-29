import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { tombstoneFile } from "../../src/db/file-store";
import { tombstoneFileReference } from "../../src/lib/files/file-upload";
import { isOwnLiveFileRevision } from "../../src/lib/tasks/task-evidence";
import { expectApiError } from "../helpers/api-envelope";
import { AT, readRows, snapshot } from "../helpers/db-process-rows";
import { listObjectKeys, sendFileRequest, type TestMember, type UploadedFileBody } from "../helpers/files-fixtures";
import {
  ORGANIZATION_SCOPE,
  PROJECT_SCOPE,
  PUBLISHED,
  TEAM_SCOPE,
  addProof,
  attachToDocument,
  changeOneRow,
  expectHidden,
  expectServed,
  insertDocument,
  insertRunStep,
  setupFilesProcess,
  uploadFile,
  withdrawProof,
  type FilesProcessPeople,
} from "../helpers/files-process-fixture";

// TASK-201 (AC-14, `KP-R1`): files of organization drafts, and the removal of
// a file that run proof or a published document uses, which is
// `422 file_in_use` until the proof is withdrawn or the attachment taken off.

let people: FilesProcessPeople;
beforeAll(async () => {
  people = await setupFilesProcess();
}, 60_000);

const MODULES = ["knowledge", "workflows"];
const switchModules = (enabled: 0 | 1) =>
  env.DB.prepare("UPDATE workspace_module SET enabled = ? WHERE id IN (SELECT value FROM json_each(?))")
    .bind(enabled, JSON.stringify(MODULES))
    .run();
beforeEach(async () => {
  await switchModules(1);
});

const remove = (member: TestMember, file: UploadedFileBody) =>
  sendFileRequest("DELETE", `/api/v1/files/${file.file.id}`, member.cookie);

async function changesNothing(send: () => Promise<void>): Promise<void> {
  const before = { rows: await snapshot(), objects: await listObjectKeys() };
  await send();
  expect({ rows: await snapshot(), objects: await listObjectKeys() }).toEqual(before);
}

/** The uploader, a leader who reads the file and the `owner` are all refused, and the file stays. */
async function expectInUse(file: UploadedFileBody): Promise<void> {
  await changesNothing(async () => {
    for (const member of [people.uploader, people.director, people.owner]) {
      await expectApiError(await remove(member, file), 422, "TRANSITION_REJECTED", { reason: "file_in_use" });
    }
  });
  await expectServed(people.uploader, file);
}

async function expectRemoved(file: UploadedFileBody): Promise<void> {
  const response = await remove(people.uploader, file);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  for (const member of [people.owner, people.uploader]) {
    await expectApiError(await sendFileRequest("GET", `/files/${file.file.id}`, member.cookie), 404, "NOT_FOUND");
  }
}

/** The uploader's file as proof of a step in these states. */
async function proofOn(stepStatus: string, runStatus: string, scope = TEAM_SCOPE) {
  const file = await uploadFile(people.uploader);
  const stepId = await insertRunStep(people.uploader.userId, scope, stepStatus, runStatus);
  return { file, stepId, proofId: await addProof(stepId, file.revision.id, people.uploader.userId) };
}

/** The uploader's file attached to a document. */
async function attachedTo(scope: typeof TEAM_SCOPE, row: typeof TEAM_SCOPE) {
  const file = await uploadFile(people.uploader);
  const documentId = await insertDocument(people.owner.userId, scope, row);
  return { file, documentId, attachmentId: await attachToDocument(documentId, file.revision.id, people.uploader.userId) };
}
const detach = (attachmentId: string) => changeOneRow("DELETE FROM document_attachment WHERE id = ?", attachmentId);
const ARCHIVED = () => ({ archived_at: AT, archived_by_user_id: people.owner.userId });

describe("a file of an organization draft", () => {
  it("opens to leaders and the document owner, and to everybody once it is published", async () => {
    const { owner, director, staff, outsider, outsideDirector } = people;
    const file = await uploadFile(director);
    const documentId = await insertDocument(outsider.userId, ORGANIZATION_SCOPE);
    await attachToDocument(documentId, file.revision.id, director.userId);
    for (const reader of [owner, director, outsideDirector, outsider]) {
      await expectServed(reader, file);
    }
    await expectHidden(staff, file);
    await changeOneRow("UPDATE document SET published_version = 1, published_revision = 1 WHERE id = ?", documentId);
    await expectServed(staff, file);
    await changeOneRow("UPDATE document SET archived_at = ?, archived_by_user_id = ? WHERE id = ?", AT, owner.userId, documentId);
    await expectServed(staff, file);
  });
});

describe("removing run proof", () => {
  it.each([
    ["active", "active"],
    ["active", "paused"],
    ["in_review", "active"],
    ["in_review", "paused"],
    ["failed", "failed"],
    ["completed", "active"],
    ["completed", "completed"],
    ["completed", "canceled"],
  ])("is refused on a step that is %s in a run that is %s, until the proof is withdrawn", async (stepStatus, runStatus) => {
    const { file, proofId } = await proofOn(stepStatus, runStatus);
    await expectInUse(file);
    await withdrawProof(proofId, people.uploader.userId);
    await expectRemoved(file);
  });

  it.each([
    ["active", "canceled"],
    ["in_review", "canceled"],
    ["failed", "canceled"],
    ["skipped", "active"],
    ["superseded", "active"],
  ])("works on a step that is %s in a run that is %s", async (stepStatus, runStatus) => {
    const { file } = await proofOn(stepStatus, runStatus);
    await expectRemoved(file);
  });

  it("is refused in a project and in the organization too", async () => {
    for (const scope of [PROJECT_SCOPE, ORGANIZATION_SCOPE]) {
      await expectInUse((await proofOn("active", "active", scope)).file);
    }
  });

  it("is refused for proof of an earlier attempt", async () => {
    const { file, stepId } = await proofOn("active", "active");
    await changeOneRow("UPDATE workflow_run_step SET attempt = 2 WHERE id = ?", stepId);
    await expectInUse(file);
  });
});

describe("removing a file of a document", () => {
  it("is refused while a published document has it, archived or not, until it is taken off", async () => {
    for (const scope of [TEAM_SCOPE, PROJECT_SCOPE, ORGANIZATION_SCOPE]) {
      for (const row of [PUBLISHED, { ...PUBLISHED, current_revision: 2 }, { ...PUBLISHED, ...ARCHIVED() }]) {
        const { file, attachmentId } = await attachedTo(scope, row);
        await expectInUse(file);
        await detach(attachmentId);
        await expectRemoved(file);
      }
    }
  });

  it("works while the document was never published", async () => {
    for (const row of [{}, ARCHIVED()]) {
      await expectRemoved((await attachedTo(TEAM_SCOPE, row)).file);
    }
  });
});

describe("what keeps a file", () => {
  it("is any use of any of its revisions, and no use of another file", async () => {
    const first = await uploadFile(people.uploader, 0x41);
    const other = await uploadFile(people.uploader, 0x42);
    const stepId = await insertRunStep(people.uploader.userId, TEAM_SCOPE);
    const proofId = await addProof(stepId, first.revision.id, people.uploader.userId);
    const second = await uploadFile(people.uploader, 0x31, first.file.id);
    await expectInUse(second);

    const documentId = await insertDocument(people.owner.userId, TEAM_SCOPE, PUBLISHED);
    const attachmentId = await attachToDocument(documentId, second.revision.id, people.uploader.userId);
    await withdrawProof(proofId, people.uploader.userId);
    await expectInUse(second);
    await expectRemoved(other);
    await detach(attachmentId);
    await expectRemoved(second);
  });

  it("is told only to people who may remove the file", async () => {
    const { file } = await proofOn("active", "active");
    await changesNothing(async () => {
      await expectApiError(await remove(people.staff, file), 403, "FORBIDDEN");
      await expectHidden(people.outsider, file);
      await expectHidden(people.outsideDirector, file);
    });
  });

  it("is decided by the removing statement, also for a use that begins after the checks", async () => {
    const identity = () => ({
      mutationId: crypto.randomUUID(),
      transport: "web" as const,
      idempotencyKey: crypto.randomUUID(),
      payloadDigest: "0".repeat(64),
    });
    for (const { file } of [await proofOn("completed", "completed"), await attachedTo(TEAM_SCOPE, PUBLISHED)]) {
      await changesNothing(async () => {
        expect(await tombstoneFile(env.DB, file.file.id, people.uploader.userId, identity())).toBe(false);
      });
    }

    const file = await uploadFile(people.uploader);
    const stepId = await insertRunStep(people.uploader.userId, TEAM_SCOPE);
    let batches = 0;
    const d1 = new Proxy(env.DB, {
      get(target, property) {
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            batches += 1;
            // The first batch reads the checks, the second removes the file.
            if (batches === 2) await addProof(stepId, file.revision.id, people.uploader.userId);
            return target.batch(statements);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? (value.bind(target) as unknown) : value;
      },
    });
    const idempotencyKey = crypto.randomUUID();
    const outcome = await tombstoneFileReference(d1, {
      userId: people.uploader.userId,
      fileId: file.file.id,
      transport: "web",
      idempotencyKey,
    });
    expect(outcome).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "file_in_use" });
    expect(batches).toBe(3);
    expect(await readRows("SELECT id FROM mutation_receipt WHERE idempotency_key = ?", idempotencyKey)).toEqual([]);
    await expectServed(people.uploader, file);
  });
});

describe("modules that are off", () => {
  it("take away neither a download nor a protection", async () => {
    const proof = await proofOn("active", "active");
    const attached = await attachedTo(TEAM_SCOPE, PUBLISHED);
    for (const enabled of [1, 0] as const) {
      await switchModules(enabled);
      expect(await readRows("SELECT DISTINCT enabled FROM workspace_module WHERE id IN ('knowledge', 'workflows')")).toEqual([{ enabled }]);
      for (const { file } of [proof, attached]) {
        await expectServed(people.staff, file);
        await expectHidden(people.outsider, file);
        await expectInUse(file);
      }
    }
    await withdrawProof(proof.proofId, people.uploader.userId);
    await expectServed(people.staff, proof.file);
    await expectRemoved(proof.file);
  });
});

describe("isOwnLiveFileRevision", () => {
  it("holds for the caller's own upload that was not removed", async () => {
    const file = await uploadFile(people.uploader);
    const own = (userId: string, revisionId = file.revision.id) => isOwnLiveFileRevision(createDb(env.DB), userId, revisionId);
    expect([await own(people.uploader.userId), await own(people.owner.userId), await own(people.uploader.userId, "absent")]).toEqual([true, false, false]);
    await expectRemoved(file);
    expect(await own(people.uploader.userId)).toBe(false);
  });
});
