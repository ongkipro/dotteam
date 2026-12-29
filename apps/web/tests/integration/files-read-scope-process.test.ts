import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { fileReadableByActorSql } from "../../src/lib/files/file-read-scope";
import { resetProcessTables } from "../helpers/db-process-reset";
import { AT } from "../helpers/db-process-rows";
import { insertSyntheticFileRows, removeTeamMembership, tracedFileEnv } from "../helpers/files-evidence";
import { resetFilesState, sendFileRequest } from "../helpers/files-fixtures";
import {
  ORGANIZATION_SCOPE,
  PROJECT_SCOPE,
  TEAM_SCOPE,
  TEAM_X,
  addProof,
  attachToDocument,
  changeOneRow,
  expectHidden,
  expectServed,
  insertDocument,
  insertProcessRow,
  insertRunStep,
  setupFilesProcess,
  uploadFile,
  withdrawProof,
  type FilesProcessPeople,
} from "../helpers/files-process-fixture";
import { PEOPLE, SCOPES, seedScopeFixture } from "../helpers/scope-fixture";

// TASK-201 `security.file-read-scope` (AC-14, `KP-R1`): a file attached to a
// document opens to the readers of the document, and proof of a run, also
// withdrawn, to the readers of the run. Everybody else gets the 404 of an
// unknown id.

/** Literal readers, in the order of `PEOPLE`. */
const TEAM_A = ["owner", "directorA", "ctoA", "staffA", "both"];
const TEAM_B = ["owner", "directorB", "ctoB", "staffB", "both"];
const EVERYBODY = ["owner", "directorA", "ctoA", "staffA", "directorB", "ctoB", "staffB", "both", "author", "accountable"];
/** Leaders, and `author`, who owns every document. */
const DRAFT_READERS = ["owner", "directorA", "ctoA", "directorB", "ctoB", "author", "accountable"];
const DOCUMENT_READERS: Record<string, string[]> = {
  projectA_draft: [...TEAM_A, "accountable"],
  projectB_published: TEAM_B,
  closedA_draft: TEAM_A,
  teamA_draft: TEAM_A,
  teamA_archived: TEAM_A,
  teamB_published: TEAM_B,
  organization_draft: DRAFT_READERS,
  organization_published: EVERYBODY,
  organization_newerDraft: EVERYBODY,
  organization_archived: EVERYBODY,
  organization_archivedDraft: DRAFT_READERS,
};
const RUN_READERS: Record<keyof typeof SCOPES, string[]> = {
  projectA: [...TEAM_A, "accountable"],
  projectB: TEAM_B,
  sharedAB: ["owner", "directorA", "ctoA", "staffA", "directorB", "ctoB", "staffB", "both"],
  closedA: TEAM_A,
  teamA: TEAM_A,
  teamB: TEAM_B,
  organization: EVERYBODY,
};

describe("who reads a file of a document or a run", () => {
  beforeAll(async () => {
    await resetProcessTables();
    await resetFilesState();
    await seedScopeFixture();
    // Uploaded by the `owner`, so nobody else reads a file as its creator.
    const file = (id: string) => insertSyntheticFileRows(id, "owner");
    for (const id of Object.keys(DOCUMENT_READERS)) {
      await insertProcessRow("document_attachment", {
        id: `attachment-${id}`,
        document_id: id,
        file_revision_id: await file(`document:${id}`),
        added_by_user_id: "owner",
      });
    }
    for (const position of [1, 2]) {
      await insertProcessRow("workflow_version_step", {
        id: `step-${position}`,
        workflow_id: "organization_published",
        step_key: `step-${position}`,
        position,
      });
    }
    // Active proof on a completed step and withdrawn proof on one that was set aside.
    for (const id of Object.keys(RUN_READERS)) {
      for (const [position, status, proof] of [[1, "completed", "active"], [2, "superseded", "withdrawn"]] as const) {
        const stepId = `${id}-${position}`;
        const withdrawn = proof === "withdrawn";
        await insertProcessRow("workflow_run_step", {
          id: stepId,
          run_id: id,
          version_step_id: `step-${position}`,
          step_key: `step-${position}`,
          position,
          status,
          assignee_user_id: "owner",
        });
        await insertProcessRow("workflow_step_evidence", {
          id: `proof-${stepId}`,
          run_step_id: stepId,
          kind: "file_revision",
          url: null,
          file_revision_id: await file(`${proof}:${id}`),
          status: proof,
          withdrawn_at: withdrawn ? AT : null,
          withdrawn_by_user_id: withdrawn ? "owner" : null,
          added_by_user_id: "owner",
        });
      }
    }
    await file("unused");
  });

  async function readersByFile(): Promise<Record<string, string[]>> {
    const readers: Record<string, string[]> = {};
    for (const person of [...PEOPLE, "nobody"]) {
      const { results } = await env.DB.prepare(`SELECT f.id AS id FROM file_object f WHERE ${fileReadableByActorSql("f")}`)
        .bind(person)
        .all<{ id: string }>();
      for (const { id } of results) {
        (readers[id] ??= []).push(person);
      }
    }
    return readers;
  }

  it("is who reads the document or the run, with one bound parameter", async () => {
    expect(fileReadableByActorSql("f").split("?")).toHaveLength(2);
    expect(await readersByFile()).toEqual({
      ...Object.fromEntries(Object.entries(DOCUMENT_READERS).map(([id, readers]) => [`document:${id}`, readers])),
      ...Object.fromEntries(
        Object.entries(RUN_READERS).flatMap(([id, readers]) => [[`active:${id}`, readers], [`withdrawn:${id}`, readers]]),
      ),
      unused: ["owner"],
    });
  });

  it("follows every row by an index", async () => {
    const { results } = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT r.id FROM file_revision r JOIN file_object f ON f.id = r.file_object_id
       WHERE f.id = ? AND f.deleted_at IS NULL AND ${fileReadableByActorSql("f")} ORDER BY r.revision_number DESC LIMIT 1`,
    )
      .bind("unused", "staffA")
      .all<{ detail: string }>();
    const plan = results.map(({ detail }) => detail);
    expect(plan.some((detail) => detail.includes("document_attachment_file_revision_id_idx"))).toBe(true);
    expect(plan.some((detail) => detail.includes("workflow_step_evidence_file_revision_id_idx"))).toBe(true);
    expect(plan.filter((detail) => /^SCAN (?!CONSTANT ROW)/.test(detail))).toEqual([]);
  });
});

describe("downloads through /files/*", () => {
  let people: FilesProcessPeople;
  beforeAll(async () => {
    people = await setupFilesProcess();
  }, 60_000);

  /** Makes `revisionId` a document attachment, active proof or withdrawn proof in `scope`. */
  const USES = {
    "a document attachment": async (scope: typeof TEAM_SCOPE, revisionId: string) => {
      await attachToDocument(await insertDocument(people.owner.userId, scope), revisionId, people.uploader.userId);
    },
    "active proof": async (scope: typeof TEAM_SCOPE, revisionId: string) => {
      await addProof(await insertRunStep(people.owner.userId, scope), revisionId, people.uploader.userId);
    },
    "withdrawn proof": async (scope: typeof TEAM_SCOPE, revisionId: string) => {
      const proofId = await addProof(await insertRunStep(people.owner.userId, scope), revisionId, people.uploader.userId);
      await withdrawProof(proofId, people.uploader.userId);
    },
  };

  describe.each(Object.entries(USES))("%s", (_name, use) => {
    it.each([["team", TEAM_SCOPE], ["project", PROJECT_SCOPE]] as const)(
      "opens to the readers of its %s, not to an outsider, and closes when a reader leaves the team",
      async (_scope, scope) => {
        const { owner, uploader, staff, director, outsider, outsideDirector } = people;
        const file = await uploadFile(uploader);
        await expectHidden(staff, file);
        await use(scope, file.revision.id);
        for (const reader of [owner, uploader, staff, director]) {
          await expectServed(reader, file);
        }
        for (const reader of [outsider, outsideDirector]) {
          await expectHidden(reader, file);
        }
        await removeTeamMembership(TEAM_X, staff.userId);
        try {
          await expectHidden(staff, file);
        } finally {
          await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(TEAM_X, staff.userId).run();
        }
        await expectServed(staff, file);
      },
    );
  });

  it("opens proof of an organization run to every member", async () => {
    const file = await uploadFile(people.uploader);
    await USES["active proof"](ORGANIZATION_SCOPE, file.revision.id);
    await expectServed(people.outsider, file);
  });

  it("closes again when the attachment is taken off", async () => {
    const file = await uploadFile(people.uploader);
    const attachmentId = await attachToDocument(await insertDocument(people.owner.userId, TEAM_SCOPE), file.revision.id, people.uploader.userId);
    await expectServed(people.staff, file);
    await changeOneRow("DELETE FROM document_attachment WHERE id = ?", attachmentId);
    await expectHidden(people.staff, file);
  });

  it("decides hidden, absent and served files by the same statements, and reads no object for a refusal", async () => {
    const file = await uploadFile(people.uploader);
    await USES["active proof"](TEAM_SCOPE, file.revision.id);
    const trace = async (cookie: string, fileId: string) => {
      const traced = tracedFileEnv();
      const response = await sendFileRequest("GET", `/files/${fileId}`, cookie, { workerEnv: traced.workerEnv });
      await response.arrayBuffer();
      return { status: response.status, ...traced.trace };
    };
    const hidden = await trace(people.outsider.cookie, file.file.id);
    expect(await trace(people.outsider.cookie, crypto.randomUUID())).toEqual(hidden);
    expect(hidden).toMatchObject({ status: 404, r2Gets: [] });
    const served = await trace(people.staff.cookie, file.file.id);
    expect(served).toMatchObject({ status: 200, d1Statements: hidden.d1Statements });
    expect(served.r2Gets).toHaveLength(1);
  });
});
