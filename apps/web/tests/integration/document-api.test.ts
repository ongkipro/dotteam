import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import {
  documentRevisionResponseSchema,
  documentVersionResponseSchema,
  type DocumentDetail,
} from "@dotteam/shared/contracts/documents";
import { DRY_RUN_HEADER } from "@dotteam/shared/contracts/integrations";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_USERS,
  coordinationMemberName,
  removeTeamMembership,
  setMemberRole,
  setMemberStatus,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import {
  DOCUMENTS,
  ORGANIZATION,
  PROJECT,
  SEEDED_AT,
  SEEDED_VERSION,
  TEAM,
  all,
  documentPath,
  get,
  hiddenAnswer,
  insertDocuments,
  insertFile,
  outlinePath,
  readDetail,
  readHistory,
  readOutline,
  recordingDb,
  resetDocumentRows,
  row,
  run,
  save,
  setupDocumentFixture,
  switchModule,
  textOf,
  withoutEffect,
  type DocumentSeed,
  type ScopeSeed,
} from "../helpers/document-fixture";
import { callWorker } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-138 document reads (AC-01, AC-14, `KP-R1` to `KP-R3`): outline, detail,
// versions and revisions for every scope and persona. Titles and texts that
// only draft readers may see hold the word "secret"; the working row also has
// a version, a time and an author that stand nowhere else.

let fixture: CoordinationApiFixture;
beforeAll(async () => {
  fixture = await setupDocumentFixture();
}, 60_000);
beforeEach(resetDocumentRows);

type Persona = keyof CoordinationApiFixture;
const PERSONAS: readonly Persona[] = ["owner", "deliveryDirector", "deliveryStaff", "designCto", "designStaff", "dualStaff", "opsStaff"];
const person = (id: string) => ({ id, name: coordinationMemberName(id) });
const DIRECTOR = person(COORD_USERS.deliveryDirector);
const CTO = person(COORD_USERS.designCto);
const NO_ACTIONS = { edit: false, changeDetails: false, publish: false, restore: false, archive: false, unarchive: false };

/** Versions 1 and 2 are the revisions 2 and 4 of five. */
const HANDBOOK: DocumentSeed = {
  id: "handbook",
  scope: ORGANIZATION,
  revisions: [["Secret one", "secret 1"], ["Handbook", "First edition"], ["Secret three", "secret 3"], ["Handbook two", "Second edition"], ["Secret five", "secret 5"]],
  published: [2, 4],
};
const reads = (id: string) => ["", "/versions/1", "/revisions", "/revisions/1"].map((rest) => documentPath(id, rest));

describe("who reads what (KP-R1)", () => {
  const SEEDS: readonly DocumentSeed[] = [
    { id: "in-shared", scope: PROJECT(), published: [1] },
    { id: "in-design", scope: PROJECT(COORD_PROJECTS.designPrivate) },
    { id: "in-team", scope: TEAM() },
    { id: "in-closed", scope: PROJECT(COORD_PROJECTS.archive), published: [1] },
    { id: "org-draft", scope: ORGANIZATION },
    { id: "org-draft-of-staff", scope: ORGANIZATION, owner: COORD_USERS.opsStaff },
    { id: "org-archived", scope: ORGANIZATION, published: [1], archived: true },
    { ...HANDBOOK, owner: COORD_USERS.opsStaff },
  ];
  /** Draft readers and other readers; everybody else gets the `404`. */
  const READERS: Record<string, { draft: Persona[]; published: Persona[] }> = {
    "in-shared": { draft: ["owner", "deliveryDirector", "deliveryStaff", "designCto", "designStaff", "dualStaff"], published: [] },
    "in-design": { draft: ["owner", "designCto", "designStaff", "dualStaff"], published: [] },
    "in-team": { draft: ["owner", "deliveryDirector", "deliveryStaff", "dualStaff"], published: [] },
    "in-closed": { draft: ["owner", "deliveryDirector", "deliveryStaff", "dualStaff"], published: [] },
    "org-draft-of-staff": { draft: ["owner", "deliveryDirector", "designCto", "opsStaff"], published: [] },
    "org-draft": { draft: ["owner", "deliveryDirector", "designCto"], published: [] },
    "org-archived": { draft: ["owner", "deliveryDirector", "designCto"], published: ["deliveryStaff", "designStaff", "dualStaff", "opsStaff"] },
    handbook: { draft: ["owner", "deliveryDirector", "designCto", "opsStaff"], published: ["deliveryStaff", "designStaff", "dualStaff"] },
  };

  it.each(SEEDS.map((seed) => [seed.id, seed] as const))("%s: every route, every persona", async (id, seed) => {
    await insertDocuments(...SEEDS);
    const { draft, published } = READERS[id]!;
    const absent = await hiddenAnswer(await get(fixture.owner, documentPath("absent")));
    const accessOf = async (persona: Persona, path: string) => {
      const response = await get(fixture[persona], path);
      if (response.status === 404) {
        expect(await hiddenAnswer(response), `${persona} ${path}`).toEqual(absent);
        return "404";
      }
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const body = JSON.parse(await textOf(response)) as { access?: string; document?: { access: string } };
      return body.access ?? body.document?.access ?? "read";
    };
    for (const persona of PERSONAS) {
      const access = draft.includes(persona) ? "draft" : published.includes(persona) ? "published" : "404";
      const version = access === "404" || seed.published === undefined ? "404" : access;
      expect(await Promise.all(reads(id).map((path) => accessOf(persona, path))), persona).toEqual([access, version, access, access === "draft" ? "read" : "404"]);

      const outline = await get(fixture[persona], outlinePath(seed.scope, { archived: "include" }));
      if (access === "404" && seed.scope !== ORGANIZATION) {
        expect(await hiddenAnswer(outline), persona).toEqual(absent);
      } else {
        const { items } = JSON.parse(await textOf(outline)) as { items: { id: string; access: string }[] };
        expect(items.find((item) => item.id === id)?.access, persona).toBe(access === "404" ? undefined : access);
      }
    }
  });

  it("a person who left the team, was suspended or lost the role reads it no more", async () => {
    await insertDocuments(...SEEDS);
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
    for (const path of [...reads("in-team"), ...reads("in-shared"), outlinePath(TEAM()), outlinePath(PROJECT())]) {
      await expectApiError(await get(fixture.deliveryStaff, path), 404, "NOT_FOUND");
    }
    await setMemberRole(COORD_USERS.designCto, "staff");
    await expectApiError(await get(fixture.designCto, documentPath("org-draft")), 404, "NOT_FOUND");
    expect((await readDetail(fixture.designCto, "handbook")).access).toBe("published");
    await setMemberStatus(COORD_USERS.designCto, "suspended");
    await expectApiError(await get(fixture.designCto, documentPath("handbook")), 403, "FORBIDDEN");
  });
});

describe("the detail", () => {
  it("of a draft reader: newest revision, published version and who saved them", async () => {
    await insertDocuments(HANDBOOK);
    const base = {
      id: "handbook",
      access: "draft",
      owner: DIRECTOR,
      needsReassignment: false,
      reviewDueOn: null,
      archivedAt: null,
      scope: { scopeType: "organization" },
      parent: null,
      readOnlyReason: null,
      linkedTasks: [],
      attachments: [],
      usedInWorkflows: [],
      title: "Secret five",
      currentRevision: 5,
      published: {
        version: 2, title: "Handbook two", changeNote: "Note 2", publishedBy: DIRECTOR, publishedAt: "2026-12-02T03:00:02Z",
        bodyMarkdown: "Second edition", revision: 4, savedBy: CTO,
      },
      draft: { revision: 5, title: "Secret five", savedBy: CTO, savedAt: "2026-12-08T08:08:08Z", bodyMarkdown: "secret 5" },
      allowedActions: { edit: true, changeDetails: true, publish: true, restore: true, archive: true, unarchive: false },
      version: SEEDED_VERSION,
      updatedAt: "2026-12-09T09:09:09Z",
    };
    expect(await readDetail(fixture.owner, "handbook")).toEqual(base);
    // The document owner without a leading role edits, and decides nothing.
    await run("UPDATE document SET owner_user_id = ?", COORD_USERS.opsStaff);
    expect(await readDetail(fixture.opsStaff, "handbook")).toEqual({
      ...base,
      owner: person(COORD_USERS.opsStaff),
      allowedActions: { ...NO_ACTIONS, edit: true },
    });
  });

  it("of everybody else: the published version alone", async () => {
    await insertDocuments(HANDBOOK);
    expect(await readDetail(fixture.opsStaff, "handbook")).toEqual({
      id: "handbook",
      access: "published",
      owner: DIRECTOR,
      needsReassignment: false,
      reviewDueOn: null,
      archivedAt: null,
      scope: { scopeType: "organization" },
      parent: null,
      readOnlyReason: null,
      linkedTasks: [],
      attachments: [],
      usedInWorkflows: [],
      published: {
        version: 2, title: "Handbook two", changeNote: "Note 2", publishedBy: DIRECTOR, publishedAt: "2026-12-02T03:00:02Z", bodyMarkdown: "Second edition",
      },
      allowedActions: NO_ACTIONS,
    });
  });

  it("names the scope, the state and what the reader may do in it", async () => {
    await insertDocuments(
      { id: "open", scope: PROJECT(COORD_PROJECTS.delivery) },
      { id: "blank", scope: TEAM(), revisions: [["Blank", " \n\t"]] },
      { id: "same", scope: TEAM(), published: [1] },
      { id: "archived", scope: TEAM(), archived: true },
      { id: "closed", scope: PROJECT(COORD_PROJECTS.archive), archived: true },
    );
    const summary = ({ scope, readOnlyReason, allowedActions, archivedAt }: DocumentDetail) => ({
      scope, readOnlyReason, archivedAt, may: Object.entries(allowedActions).filter(([, allowed]) => allowed).map(([name]) => name),
    });
    const delivery = { scopeType: "team", team: { id: COORD_TEAMS.delivery, name: "Team delivery" } };
    const expected: [string, Persona, object][] = [
      ["open", "deliveryDirector", { scope: { scopeType: "project", project: { id: COORD_PROJECTS.delivery, name: "Orbit Delivery Portal" } }, readOnlyReason: null, archivedAt: null, may: ["edit", "changeDetails", "publish", "archive"] }],
      ["open", "deliveryStaff", { scope: { scopeType: "project", project: { id: COORD_PROJECTS.delivery, name: "Orbit Delivery Portal" } }, readOnlyReason: null, archivedAt: null, may: ["edit"] }],
      ["blank", "deliveryDirector", { scope: delivery, readOnlyReason: null, archivedAt: null, may: ["edit", "changeDetails", "archive"] }],
      ["same", "deliveryDirector", { scope: delivery, readOnlyReason: null, archivedAt: null, may: ["edit", "changeDetails", "archive"] }],
      ["archived", "deliveryDirector", { scope: delivery, readOnlyReason: "DOCUMENT_ARCHIVED", archivedAt: SEEDED_AT, may: ["unarchive"] }],
      ["archived", "deliveryStaff", { scope: delivery, readOnlyReason: "DOCUMENT_ARCHIVED", archivedAt: SEEDED_AT, may: [] }],
      ["closed", "deliveryDirector", { scope: { scopeType: "project", project: { id: COORD_PROJECTS.archive, name: "Orbit Archive" } }, readOnlyReason: "PROJECT_CLOSED", archivedAt: SEEDED_AT, may: [] }],
    ];
    for (const [id, persona, answer] of expected) {
      expect(summary(await readDetail(fixture[persona], id)), `${id} ${persona}`).toEqual(answer);
    }
  });

  it("marks a document whose owner is inactive or cannot read the scope", async () => {
    await insertDocuments(
      { id: "kept", scope: TEAM(), owner: COORD_USERS.deliveryStaff },
      { id: "outside", scope: TEAM(), owner: COORD_USERS.opsStaff },
      { id: "in-org", scope: ORGANIZATION, owner: COORD_USERS.designStaff, published: [1] },
      { id: "project-kept", scope: PROJECT(COORD_PROJECTS.delivery), owner: COORD_USERS.deliveryStaff },
      { id: "project-outside", scope: PROJECT(COORD_PROJECTS.delivery), owner: COORD_USERS.opsStaff },
    );
    const marked = async () => {
      const nodes = [...(await readOutline(fixture.owner, TEAM())), ...(await readOutline(fixture.owner, PROJECT(COORD_PROJECTS.delivery))), ...(await readOutline(fixture.opsStaff, ORGANIZATION))];
      const details = await Promise.all(["kept", "outside", "in-org", "project-kept", "project-outside"].map((id) => readDetail(fixture.owner, id)));
      const ids = (items: { id: string; needsReassignment: boolean }[]) => items.filter((item) => item.needsReassignment).map(({ id }) => id).sort();
      expect(ids(nodes)).toEqual(ids(details));
      return ids(details);
    };
    expect(await marked()).toEqual(["outside", "project-outside"]);
    await setMemberStatus(COORD_USERS.deliveryStaff, "suspended");
    await setMemberStatus(COORD_USERS.designStaff, "suspended");
    expect(await marked()).toEqual(["in-org", "kept", "outside", "project-kept", "project-outside"]);
  });
});

describe("links the reader cannot open leave no trace", () => {
  it("linked tasks: only those the reader sees now", async () => {
    await insertDocuments(HANDBOOK, { id: "team-doc", scope: TEAM() });
    const link = (task_id: string) => row("document_task", { document_id: "handbook", task_id, added_by_user_id: COORD_USERS.designCto }).run();
    const before = await textOf(await get(fixture.opsStaff, documentPath("handbook")));
    await link(COORD_TASKS.designPrivate);
    await link(COORD_TASKS.delivery);
    // Neither title, number nor any other byte tells Ops Staff of them.
    expect(await textOf(await get(fixture.opsStaff, documentPath("handbook")))).toBe(before);
    for (const path of [...reads("handbook"), outlinePath(ORGANIZATION)]) {
      expect(await (await get(fixture.deliveryStaff, path)).text(), path).not.toMatch(/Orbit secret task|coord-task-design-private/);
    }
    const tasks = async (persona: Persona) => (await readDetail(fixture[persona], "handbook")).linkedTasks;
    const delivery = { id: COORD_TASKS.delivery, title: "Orbit delivery task", status: "ready" };
    expect(await tasks("deliveryStaff")).toEqual([delivery]);
    expect(await tasks("dualStaff")).toEqual([delivery, { id: COORD_TASKS.designPrivate, title: "Orbit secret task", status: "in_progress" }]);
    // Reading the draft opens no task either.
    await row("document_task", { document_id: "team-doc", task_id: COORD_TASKS.designPrivate, added_by_user_id: COORD_USERS.designCto }).run();
    expect(await tasks("deliveryDirector")).toEqual([delivery]);
    const teamDocument = await readDetail(fixture.deliveryStaff, "team-doc");
    expect([teamDocument.access, teamDocument.linkedTasks]).toEqual(["draft", []]);
    expect((await readDetail(fixture.dualStaff, "team-doc")).linkedTasks).toHaveLength(1);
  });

  it("attachments: every reader of the document sees them, a deleted file as deleted", async () => {
    await insertDocuments(HANDBOOK);
    for (const [index, deleted] of [false, true].entries()) {
      const file = await insertFile(`doc-file-${index}`, COORD_USERS.designCto, deleted);
      await row("document_attachment", { id: `attached-${index}`, document_id: "handbook", file_revision_id: file, label: index === 0 ? "Plan" : "", added_by_user_id: COORD_USERS.designCto, created_at: `2026-12-03T00:00:0${index}Z` }).run();
    }
    const expected = [0, 1].map((index) => ({
      id: `attached-${index}`,
      label: index === 0 ? "Plan" : "",
      file: { fileId: `of-doc-file-${index}`, revisionId: `doc-file-${index}`, revisionNumber: 1, filename: `doc-file-${index}.pdf`, contentType: "application/pdf", byteSize: 1024, deleted: index === 1 },
      addedBy: CTO,
      createdAt: `2026-12-03T00:00:0${index}Z`,
    }));
    for (const persona of ["owner", "opsStaff"] as const) {
      expect((await readDetail(fixture[persona], "handbook")).attachments, persona).toEqual(expected);
    }
  });

  it("templates: the newest published version that links the document, while workflows is on", async () => {
    await insertDocuments(HANDBOOK, { id: "other", scope: ORGANIZATION });
    /** A template whose versions link these documents; `latest` 0 is a draft. */
    const template = async (id: string, scope: ScopeSeed, links: readonly (string | null)[], latest = links.length) => {
      await row("workflow", { id, scope_type: scope.scopeType, team_id: scope.teamId ?? null, name: `Draft name ${id}`, name_normalized: `draft name ${id}`, latest_version: latest, published_draft_revision: latest === 0 ? null : 1, draft_steps_json: '[{"linkedDocument":{"documentId":"handbook"}}]', created_by_user_id: COORD_USERS.designCto }).run();
      for (const [index, doc_id] of links.entries()) {
        const version = index + 1;
        await row("workflow_version", { workflow_id: id, version, name: `${id} v${version}`, name_normalized: `${id} v${version}`, change_note: "Synthetic", step_count: 2, published_by_user_id: COORD_USERS.designCto }).run();
        for (const position of [1, 2]) {
          await row("workflow_version_step", { id: `${id}-${version}-${position}`, workflow_id: id, version, position, step_key: `step-${position}`, doc_id }).run();
        }
      }
    };
    await template("b-org", ORGANIZATION, [null, "handbook"]);
    await template("a-design", TEAM(COORD_TEAMS.design), ["handbook"]);
    await template("c-dropped", ORGANIZATION, ["handbook", "other"]);
    await template("d-draft", ORGANIZATION, [], 0);
    const used = async (persona: Persona) => (await readDetail(fixture[persona], "handbook")).usedInWorkflows;
    const organization = { id: "b-org", name: "b-org v2", version: 2 };
    expect(await used("opsStaff")).toEqual([organization]);
    expect(await used("designStaff")).toEqual([{ id: "a-design", name: "a-design v1", version: 1 }, organization]);
    // A leader of the organization reads the draft of a template, which is still no published use.
    expect(await used("deliveryDirector")).toEqual([organization]);
    expect(await textOf(await get(fixture.owner, documentPath("handbook")))).not.toMatch(/Draft name|d-draft|c-dropped/);
    await switchModule("workflows", 0);
    expect(await used("owner")).toEqual([]);
  });

  it("a parent nobody published: outline and detail say nothing of it", async () => {
    await insertDocuments(
      { id: "hidden-parent", scope: ORGANIZATION, revisions: [["Secret parent", "secret"]] },
      { ...HANDBOOK, parent: "hidden-parent" },
      { id: "below", scope: ORGANIZATION, published: [1], parent: "handbook" },
    );
    const nodes = await readOutline(fixture.opsStaff, ORGANIZATION);
    expect(nodes.map(({ id, parentDocumentId }) => [id, parentDocumentId])).toEqual([["below", "handbook"], ["handbook", null]]);
    expect((await readDetail(fixture.opsStaff, "handbook")).parent).toBeNull();
    for (const path of [documentPath("handbook"), outlinePath(ORGANIZATION), outlinePath(ORGANIZATION, { archived: "include" })]) {
      expect(await textOf(await get(fixture.opsStaff, path))).not.toMatch(/hidden-parent|secret/i);
    }
    // Each reader gets the parent's title they may read.
    expect((await readDetail(fixture.opsStaff, "below")).parent).toEqual({ id: "handbook", title: "Handbook two" });
    expect((await readDetail(fixture.designCto, "below")).parent).toEqual({ id: "handbook", title: "Secret five" });
    expect((await readDetail(fixture.designCto, "handbook")).parent).toEqual({ id: "hidden-parent", title: "Secret parent" });
    expect((await readOutline(fixture.designCto, ORGANIZATION)).find(({ id }) => id === "handbook")?.parentDocumentId).toBe("hidden-parent");
  });

  it("the draft of a child opens nothing of its parent", async () => {
    await insertDocuments(
      { id: "hidden-parent", scope: ORGANIZATION, revisions: [["Secret parent", "secret"]] },
      HANDBOOK,
      { id: "own-below-hidden", scope: ORGANIZATION, parent: "hidden-parent", owner: COORD_USERS.opsStaff },
      { id: "own-below-handbook", scope: ORGANIZATION, parent: "handbook", owner: COORD_USERS.opsStaff },
    );
    const child = async (id: string) => {
      const { access, parent } = await readDetail(fixture.opsStaff, id);
      return { access, parent };
    };
    expect(await child("own-below-hidden")).toEqual({ access: "draft", parent: null });
    expect(await child("own-below-handbook")).toEqual({ access: "draft", parent: { id: "handbook", title: "Handbook two" } });
    const nodes = await readOutline(fixture.opsStaff, ORGANIZATION);
    expect(Object.fromEntries(nodes.map(({ id, parentDocumentId }) => [id, parentDocumentId]))).toEqual({
      handbook: null, "own-below-hidden": null, "own-below-handbook": "handbook",
    });
    for (const path of [documentPath("own-below-hidden"), documentPath("own-below-handbook"), outlinePath(ORGANIZATION)]) {
      expect(await textOf(await get(fixture.opsStaff, path)), path).not.toMatch(/hidden-parent|secret/i);
    }
  });
});

describe("a draft of the organization", () => {
  const paths = [documentPath("handbook"), documentPath("handbook", "/versions/1"), documentPath("handbook", "/versions/2"), documentPath("handbook", "/revisions"), documentPath("handbook", "/revisions?limit=1"), outlinePath(ORGANIZATION)];

  it("is nowhere in the raw answers to Staff", async () => {
    await insertDocuments({ ...HANDBOOK, author: COORD_USERS.designStaff }, { id: "org-draft", scope: ORGANIZATION, revisions: [["Secret plan", "secret"]] });
    for (const path of paths) {
      const text = await textOf(await get(fixture.opsStaff, path));
      expect(text, path).not.toMatch(/secret|org-draft|revision|draft|unpublished|savedBy|savedAt|updatedAt/i);
      // Its author, its time and the version of the row.
      expect(text, path).not.toMatch(/coord-user-design-staff|2026-12-0[89]T|77/);
    }
    for (let revision = 1; revision <= 6; revision += 1) {
      expect(await hiddenAnswer(await get(fixture.opsStaff, documentPath("handbook", `/revisions/${revision}`)))).toEqual(
        await hiddenAnswer(await get(fixture.opsStaff, documentPath("absent", `/revisions/${revision}`))),
      );
    }
  });

  it("changes no byte of what Staff read when it is saved", async () => {
    await insertDocuments(HANDBOOK, { id: "zebra", scope: ORGANIZATION, published: [1] });
    const read = async () => {
      const texts: string[] = [];
      for (const path of paths) {
        texts.push(await textOf(await get(fixture.opsStaff, path)));
      }
      return texts;
    };
    const before = await read();
    expect(before.some((text) => /"nextCursor":"/.test(text))).toBe(true);
    await textOf(await save(fixture.designCto, "handbook", { baseRevision: 5, title: "Zzz last", bodyMarkdown: "Changed" }));
    expect(await read()).toEqual(before);
    expect(await readDetail(fixture.owner, "handbook")).toMatchObject({ title: "Zzz last", currentRevision: 6, version: SEEDED_VERSION + 1, draft: { bodyMarkdown: "Changed" } });
  });
});

describe("the outline", () => {
  it("is sorted by the title each reader sees, then id, and says what is unpublished to draft readers", async () => {
    await insertDocuments(
      { id: "one", scope: ORGANIZATION, revisions: [["alpha", "x"], ["zulu", "x"]], published: [1], owner: COORD_USERS.designStaff },
      { id: "two", scope: ORGANIZATION, revisions: [["Mike", "x"], ["bravo", "x"]], published: [1] },
      { id: "three", scope: ORGANIZATION, revisions: [["mike", "x"]], published: [1] },
      { id: "four", scope: ORGANIZATION, revisions: [["charlie", "x"]] },
    );
    const titles = async (persona: Persona) => (await readOutline(fixture[persona], ORGANIZATION)).map(({ id, title }) => `${id}:${title}`);
    expect(await titles("opsStaff")).toEqual(["one:alpha", "three:mike", "two:Mike"]);
    expect(await titles("owner")).toEqual(["two:bravo", "four:charlie", "three:mike", "one:zulu"]);
    // The owner of one document reads that draft only.
    expect(await titles("designStaff")).toEqual(["three:mike", "two:Mike", "one:zulu"]);
    const nodes = await readOutline(fixture.owner, ORGANIZATION);
    expect(nodes.map((node) => node.access === "draft" && [node.published, node.unpublishedChanges])).toEqual([
      [{ version: 1, publishedAt: "2026-12-02T03:00:01Z" }, true],
      [null, true],
      [{ version: 1, publishedAt: "2026-12-02T03:00:01Z" }, false],
      [{ version: 1, publishedAt: "2026-12-02T03:00:01Z" }, true],
    ]);
    expect(nodes[0]).toEqual({
      id: "two", access: "draft", title: "bravo", owner: DIRECTOR, needsReassignment: false, reviewDueOn: null, archivedAt: null, parentDocumentId: null,
      published: { version: 1, publishedAt: "2026-12-02T03:00:01Z" }, unpublishedChanges: true, updatedAt: "2026-12-09T09:09:09Z",
    });
  });

  it("holds one scope, and archived documents only when asked", async () => {
    await insertDocuments(
      { id: "a", scope: PROJECT() },
      { id: "b", scope: PROJECT(), archived: true },
      { id: "c", scope: PROJECT(COORD_PROJECTS.delivery) },
      { id: "d", scope: TEAM() },
      { id: "e", scope: TEAM(COORD_TEAMS.design) },
      { id: "f", scope: ORGANIZATION },
    );
    const ids = async (scope: ScopeSeed, extra?: Record<string, string>) => (await readOutline(fixture.owner, scope, extra)).map(({ id }) => id);
    expect(await ids(PROJECT())).toEqual(["a"]);
    expect(await ids(PROJECT(), { archived: "include" })).toEqual(["a", "b"]);
    expect(await ids(TEAM())).toEqual(["d"]);
    expect(await ids(ORGANIZATION)).toEqual(["f"]);
    expect(await ids(PROJECT(COORD_PROJECTS.ops))).toEqual([]);
  });

  it("of 500 documents is read in one batch, within the bound parameters", async () => {
    const seeds = Array.from({ length: 500 }, (_, index): DocumentSeed => ({
      id: `many-${String(index).padStart(3, "0")}`, scope: PROJECT(), published: [1], ...(index % 10 === 0 ? {} : { parent: `many-${String(index - (index % 10)).padStart(3, "0")}` }),
    }));
    for (let start = 0; start < seeds.length; start += 100) await insertDocuments(...seeds.slice(start, start + 100));
    /** Everything one outline request runs; the session is warm, so nothing else differs. */
    const outlineOf = async (projectId: string) => {
      const { DB, executions } = recordingDb();
      const body = JSON.parse(await textOf(await get(fixture.dualStaff, outlinePath(PROJECT(projectId)), { DB }))) as { items: { id: string; parentDocumentId: string | null }[] };
      return { items: body.items, executions };
    };
    await outlineOf(COORD_PROJECTS.delivery);
    const empty = await outlineOf(COORD_PROJECTS.delivery);
    const { items, executions } = await outlineOf(COORD_PROJECTS.shared);
    expect([empty.items.length, items.length]).toEqual([0, 500]);
    expect(items[11]).toMatchObject({ id: "many-011", parentDocumentId: "many-010" });
    // The same statements for no document and for 500, whichever way they are run.
    expect(executions).toEqual(empty.executions);
    // One batch of two statements reads the outline, and nothing runs after it.
    const ofDocuments = executions.flatMap(({ by, statements }, index) => (statements.some(({ text }) => /"?document(_\w+)?"?\b/.test(text)) ? [[by, statements.length, index]] : []));
    expect(ofDocuments).toEqual([["batch", 2, executions.length - 1]]);
    const bound = executions.flatMap(({ statements }) => statements.map((statement) => statement.bound));
    expect(Math.max(...bound)).toBeLessThanOrEqual(100);
    expect(bound.at(-1)).toBeGreaterThan(0);
  }, 60_000);

  it("takes one scope and no other field", async () => {
    const refused: [string, string[]][] = [
      ["", ["scopeType"]],
      ["?scopeType=division", ["scopeType"]],
      ["?scopeType=team", ["teamId"]],
      ["?scopeType=project", ["projectId"]],
      [`?scopeType=organization&teamId=${COORD_TEAMS.delivery}`, ["teamId"]],
      [`?scopeType=team&teamId=${COORD_TEAMS.delivery}&archived=only`, ["archived"]],
    ];
    for (const [query, fields] of refused) {
      await expectApiError(await get(fixture.owner, `${DOCUMENTS}${query}`), 422, "VALIDATION_FAILED", {
        fieldErrors: Object.fromEntries(fields.map((field) => [field, expect.any(Array) as string[]])),
      });
    }
    await expectApiError(await get(fixture.owner, outlinePath(ORGANIZATION, { q: "x" })), 422, "VALIDATION_FAILED");
    const absent = await hiddenAnswer(await get(fixture.opsStaff, outlinePath(PROJECT("absent"))));
    for (const scope of [PROJECT(), PROJECT(COORD_PROJECTS.archive), TEAM(), TEAM("absent")]) {
      expect(await hiddenAnswer(await get(fixture.opsStaff, outlinePath(scope)))).toEqual(absent);
    }
  });
});

describe("versions and revisions", () => {
  const cursorOf = (text: string | null) => encodeURIComponent(text ?? "");
  const payloadOf = (cursor: string | null) => JSON.parse(atob((cursor ?? "").split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;

  it("Staff read versions 1 and 2, page by page, with no revision number in the cursor", async () => {
    await insertDocuments(HANDBOOK);
    const first = await readHistory(fixture.opsStaff, "handbook", "?limit=1");
    const item = (version: number, title: string, changeNote: string | null) => ({ version, title, changeNote, publishedBy: DIRECTOR, publishedAt: `2026-12-02T03:00:0${version}Z` });
    expect(first).toEqual({ ok: true, access: "published", items: [item(2, "Handbook two", "Note 2")], nextCursor: expect.any(String) });
    expect(payloadOf(first.nextCursor)).toEqual({ v: 1, actor: COORD_USERS.opsStaff, resource: "document-versions", query: expect.any(String), sortValue: 2, id: "handbook" });
    expect(await readHistory(fixture.opsStaff, "handbook", `?limit=1&cursor=${cursorOf(first.nextCursor)}`)).toEqual({
      ok: true, access: "published", items: [item(1, "Handbook", null)], nextCursor: null,
    });
    const version = async (persona: Persona, number: number) =>
      documentVersionResponseSchema.parse(JSON.parse(await textOf(await get(fixture[persona], documentPath("handbook", `/versions/${number}`)))));
    expect(await version("opsStaff", 1)).toEqual({ ok: true, access: "published", publication: { ...item(1, "Handbook", null), bodyMarkdown: "First edition" } });
    expect(await version("opsStaff", 2)).toEqual({ ok: true, access: "published", publication: { ...item(2, "Handbook two", "Note 2"), bodyMarkdown: "Second edition" } });
    expect(await version("designCto", 2)).toEqual({ ok: true, access: "draft", publication: { ...item(2, "Handbook two", "Note 2"), bodyMarkdown: "Second edition", revision: 4, savedBy: CTO } });
  });

  it("draft readers read every revision and the version it became", async () => {
    await insertDocuments(HANDBOOK);
    const pages: unknown[] = [];
    let query = "?limit=2";
    for (;;) {
      const page = await readHistory(fixture.designCto, "handbook", query);
      expect(page.access).toBe("draft");
      pages.push(page.items.map((item) => ("revision" in item ? [item.revision, item.title, item.publication?.version ?? null] : item)));
      if (page.nextCursor === null) break;
      query = `?limit=2&cursor=${cursorOf(page.nextCursor)}`;
    }
    expect(pages).toEqual([
      [[5, "Secret five", null], [4, "Handbook two", 2]],
      [[3, "Secret three", null], [2, "Handbook", 1]],
      [[1, "Secret one", null]],
    ]);
    const revision = async (number: number) =>
      documentRevisionResponseSchema.parse(JSON.parse(await textOf(await get(fixture.designCto, documentPath("handbook", `/revisions/${number}`))))).revision;
    const saved = { savedBy: CTO, savedAt: "2026-12-08T08:08:08Z" };
    expect(await revision(3)).toEqual({ ...saved, revision: 3, title: "Secret three", bodyMarkdown: "secret 3", publication: null });
    expect(await revision(4)).toEqual({
      ...saved, revision: 4, title: "Handbook two", bodyMarkdown: "Second edition",
      publication: { version: 2, changeNote: "Note 2", publishedBy: DIRECTOR, publishedAt: "2026-12-02T03:00:02Z" },
    });
  });

  it("a cursor of the other list, of another document or person, or altered is 422", async () => {
    await insertDocuments({ ...HANDBOOK, owner: COORD_USERS.opsStaff }, { ...HANDBOOK, id: "second" });
    const invalid = { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } };
    const draft = cursorOf((await readHistory(fixture.opsStaff, "handbook", "?limit=1")).nextCursor);
    const listAs = (member: CoordinationApiMember, id: string, cursor: string) => get(member, documentPath(id, `/revisions?limit=1&cursor=${cursor}`));
    await textOf(await listAs(fixture.opsStaff, "handbook", draft));
    await run("UPDATE document SET owner_user_id = ? WHERE id = 'handbook'", COORD_USERS.designCto);
    // A former document owner reads versions now, whatever cursor they kept.
    await expectApiError(await listAs(fixture.opsStaff, "handbook", draft), 422, "VALIDATION_FAILED", invalid);
    const published = cursorOf((await readHistory(fixture.opsStaff, "handbook", "?limit=1")).nextCursor);
    await expectApiError(await listAs(fixture.opsStaff, "second", published), 422, "VALIDATION_FAILED", invalid);
    await expectApiError(await listAs(fixture.deliveryStaff, "handbook", published), 422, "VALIDATION_FAILED", invalid);
    await expectApiError(await listAs(fixture.opsStaff, "handbook", `${published}x`), 422, "VALIDATION_FAILED", invalid);
    await run("UPDATE document SET owner_user_id = ? WHERE id = 'handbook'", COORD_USERS.opsStaff);
    await expectApiError(await listAs(fixture.opsStaff, "handbook", published), 422, "VALIDATION_FAILED", invalid);
  });

  it("an old cursor opens no document that is hidden now", async () => {
    await insertDocuments({ ...HANDBOOK, id: "team-doc", scope: TEAM() });
    const { nextCursor } = await readHistory(fixture.deliveryStaff, "team-doc", "?limit=1");
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
    await expectApiError(await get(fixture.deliveryStaff, documentPath("team-doc", `/revisions?limit=1&cursor=${cursorOf(nextCursor)}`)), 404, "NOT_FOUND");
  });

  it("judges the request before the document, and a number that names none as absent", async () => {
    await insertDocuments(HANDBOOK);
    for (const id of ["handbook", "absent"]) {
      for (const query of ["?limit=0", "?limit=x", "?cursor=x"]) {
        expect((await get(fixture.opsStaff, documentPath(id, `/revisions${query}`))).status, `${id}${query}`).toBe(422);
      }
      await expectApiError(await get(fixture.opsStaff, documentPath(id, "/revisions?q=x")), 422, "VALIDATION_FAILED");
    }
    const absent = await hiddenAnswer(await get(fixture.owner, documentPath("absent")));
    for (const rest of ["0", "01", "-1", "1.0", "1e0", "x", "3", "99999999999999999999"]) {
      expect(await hiddenAnswer(await get(fixture.owner, documentPath("handbook", `/versions/${rest}`))), rest).toEqual(absent);
      if (rest !== "3") expect(await hiddenAnswer(await get(fixture.owner, documentPath("handbook", `/revisions/${rest}`))), rest).toEqual(absent);
    }
  });
});

describe("before the document is looked at", () => {
  it("a module that is off is the 404 of an absent document, for the owner too and before the request", async () => {
    await insertDocuments(HANDBOOK);
    const absent = await hiddenAnswer(await get(fixture.owner, documentPath("absent")));
    await switchModule("knowledge", 0);
    await withoutEffect(async () => {
      for (const path of [...reads("handbook"), outlinePath(ORGANIZATION), DOCUMENTS, documentPath("handbook", "/revisions?limit=0")]) {
        expect(await hiddenAnswer(await get(fixture.owner, path)), path).toEqual(absent);
      }
      expect(await hiddenAnswer(await save(fixture.owner, "handbook", { baseRevision: 5 }))).toEqual(absent);
      expect(await hiddenAnswer(await save(fixture.owner, "handbook", {}, { key: null }))).toEqual(absent);
    });
    await switchModule("knowledge", 1);
    expect((await readDetail(fixture.owner, "handbook")).owner).toEqual(DIRECTOR);
  });

  it("no session is 401, a token 403 and a dry run 422", async () => {
    await insertDocuments(HANDBOOK);
    const { token } = await insertPat({ userId: fixture.owner.userId });
    for (const path of [...reads("handbook"), outlinePath(ORGANIZATION)]) {
      await expectApiError(await callWorker(path), 401, "AUTH_REQUIRED");
      await expectApiError(await patApi(token, path), 403, "FORBIDDEN");
      const dryRun = await callWorker(path, { headers: { Cookie: fixture.owner.cookie, [DRY_RUN_HEADER]: "1" } });
      expect(dryRun.status, path).toBe(422);
    }
  });

  it("reads write nothing", async () => {
    await insertDocuments(HANDBOOK);
    await withoutEffect(async () => {
      for (const member of [fixture.owner, fixture.opsStaff]) {
        for (const path of [...reads("handbook"), outlinePath(ORGANIZATION)]) await (await get(member, path)).arrayBuffer();
      }
    });
    expect(await all("SELECT id FROM audit_event")).toEqual([]);
  });
});
