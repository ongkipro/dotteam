import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DOCUMENT_OWNER_MESSAGE, DOCUMENT_PLACE_MESSAGE, DOCUMENT_SCOPE_MESSAGE } from "../../src/lib/documents/document-write";
import { expectApiError } from "../helpers/api-envelope";
import { GUARDED_WRITE, beforeBatch, writeTogether } from "../helpers/conversation-race";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  coordinationMemberName,
  removeTeamMembership,
  setMemberRole,
  setMemberStatus,
  type CoordinationApiFixture,
} from "../helpers/coordination-fixture";
import {
  DOCUMENTS,
  ORGANIZATION,
  PROJECT,
  SEEDED_VERSION,
  TEAM,
  all,
  change,
  commandOf,
  create,
  documentPath,
  expectRefused,
  expectRefusedInWrite,
  get,
  hiddenAnswer,
  insertDocuments,
  readDetail,
  resetDocumentRows,
  run,
  save,
  send,
  setupDocumentFixture,
  switchModule,
  textOf,
  withoutEffect,
  type DocumentSeed,
  type Refusal,
} from "../helpers/document-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-138 document commands (AC-INT-04, AC-INT-03, `KP-R2`): create, save, and
// place, owner or review date. Every refusal is compared over all rows of all
// tables. Races are made with a barrier or a change right before the guarded
// write, never with timing.

let fixture: CoordinationApiFixture;
beforeAll(async () => {
  fixture = await setupDocumentFixture();
}, 60_000);
beforeEach(resetDocumentRows);

type Persona = keyof CoordinationApiFixture;
const PERSONAS: readonly Persona[] = ["owner", "deliveryDirector", "deliveryStaff", "designCto", "designStaff", "dualStaff", "opsStaff"];
const person = (id: string) => ({ id, name: coordinationMemberName(id) });
const rejected = (reason: string): Refusal => [422, "TRANSITION_REJECTED", { reason } as Refusal[2]];
const wrong = (field: string, message: string): Refusal => [422, "VALIDATION_FAILED", { fieldErrors: { [field]: [message] } }];
const FORBIDDEN: Refusal = [403, "FORBIDDEN"];
const NOT_FOUND: Refusal = [404, "NOT_FOUND"];
const CONFLICT: Refusal = [409, "VERSION_CONFLICT"];
const NO_SCOPE = wrong("scope", DOCUMENT_SCOPE_MESSAGE);
const NO_PLACE = wrong("parentDocumentId", DOCUMENT_PLACE_MESSAGE);
const NO_OWNER = wrong("ownerUserId", DOCUMENT_OWNER_MESSAGE);

const THREE: DocumentSeed = { id: "guide", scope: PROJECT(), revisions: [["One", "1"], ["Two", "2"], ["Three", "3"]], published: [2] };
const revisions = () => all<{ revision: number; title: string; body: string; author: string }>(
  "SELECT revision, title, body_markdown AS body, created_by_user_id AS author FROM document_revision WHERE document_id = 'guide' ORDER BY revision",
);
const guide = () => all("SELECT title, title_normalized, current_revision, published_version, published_revision, version FROM document WHERE id = 'guide'");
const written = async () => ({
  audit: await all("SELECT action, actor_id, resource_type, resource_id, resource_version, transport FROM audit_event"),
  outbox: await all("SELECT event_type, resource_id FROM outbox_event"),
  receipts: await all("SELECT actor_id FROM mutation_receipt"),
});
const event = (action: string, actor: string, id: string, version: number) => ({
  audit: [{ action, actor_id: actor, resource_type: "document", resource_id: id, resource_version: version, transport: "web" }],
  outbox: [{ event_type: action, resource_id: id }],
  receipts: [{ actor_id: actor }],
});

describe("who may write what (KP-R1, KP-R2)", () => {
  const STAFF_OWNED = { owner: COORD_USERS.opsStaff };
  // Answers in the order of PERSONAS: owner, Delivery Director, Delivery Staff, Design CTO, Design Staff, Dual Staff, Ops Staff.
  it.each<[string, Omit<DocumentSeed, "id">, Record<"create" | "save" | "change", number[]>]>([
    ["a project of two teams", { scope: PROJECT() }, {
      create: [201, 201, 201, 201, 201, 201, 422],
      save: [200, 200, 200, 200, 200, 200, 404],
      change: [200, 200, 403, 200, 403, 403, 404],
    }],
    ["a project of another team", { scope: PROJECT(COORD_PROJECTS.designPrivate) }, {
      create: [201, 422, 422, 201, 201, 201, 422],
      save: [200, 404, 404, 200, 200, 200, 404],
      change: [200, 404, 404, 200, 403, 403, 404],
    }],
    ["a team", { scope: TEAM() }, {
      create: [201, 201, 201, 422, 422, 201, 422],
      save: [200, 200, 200, 404, 404, 200, 404],
      change: [200, 200, 403, 404, 404, 403, 404],
    }],
    ["the organization, never published", { scope: ORGANIZATION }, {
      create: [201, 201, 403, 201, 403, 403, 403],
      save: [200, 200, 404, 200, 404, 404, 404],
      change: [200, 200, 404, 200, 404, 404, 404],
    }],
    ["the organization, published", { scope: ORGANIZATION, published: [1] }, {
      create: [201, 201, 403, 201, 403, 403, 403],
      save: [200, 200, 403, 200, 403, 403, 403],
      change: [200, 200, 403, 200, 403, 403, 403],
    }],
    ["the organization, never published, of Ops Staff", { scope: ORGANIZATION, ...STAFF_OWNED }, {
      create: [201, 201, 403, 201, 403, 403, 403],
      save: [200, 200, 404, 200, 404, 404, 200],
      change: [200, 200, 404, 200, 404, 404, 403],
    }],
    ["the organization, published, of Ops Staff", { scope: ORGANIZATION, published: [1], ...STAFF_OWNED }, {
      create: [201, 201, 403, 201, 403, 403, 403],
      save: [200, 200, 403, 200, 403, 403, 200],
      change: [200, 200, 403, 200, 403, 403, 403],
    }],
  ])("%s", async (_label, seed, answers) => {
    await insertDocuments(...PERSONAS.map((persona) => ({ ...seed, id: `of-${persona}` })));
    const absent = await hiddenAnswer(await save(fixture.owner, "absent", {}));
    for (const [index, persona] of PERSONAS.entries()) {
      const member = fixture[persona];
      const id = `of-${persona}`;
      const commands = {
        create: (body: object) => create(member, { scope: seed.scope, ...body }),
        save: (body: object) => save(member, id, body),
        change: (body: object) => change(member, id, { reviewDueOn: "2027-03-01", ...body }),
      };
      let version = SEEDED_VERSION;
      for (const name of ["create", "save", "change"] as const) {
        const status = answers[name][index]!;
        if (status < 300) {
          const { mutationId, document } = await commandOf(await commands[name](name === "create" ? {} : { expectedVersion: version }), status);
          expect([mutationId === null, document.access], `${persona} ${name}`).toEqual([false, "draft"]);
          if (name === "create") expect(document.owner.id, persona).toBe(member.userId);
          else version += 1;
          continue;
        }
        // Neither a stale version nor a wrong base tells more than the first refusal.
        for (const body of name === "create" ? [{}] : [{}, { expectedVersion: 1, ...(name === "save" ? { baseRevision: 9 } : {}) }]) {
          const response = await withoutEffect(() => commands[name](body));
          expect(response.status, `${persona} ${name}`).toBe(status);
          if (status === 404) expect(await hiddenAnswer(response), `${persona} ${name}`).toEqual(absent);
          else await expectApiError(response, ...(status === 403 ? FORBIDDEN : NO_SCOPE));
        }
      }
    }
  }, 60_000);
});

describe("creating", () => {
  it("writes the document with revision 1, one event and one receipt, and replays the same answer", async () => {
    await insertDocuments({ id: "top", scope: PROJECT() });
    const { deliveryStaff } = fixture;
    const request = { scope: PROJECT(), parentDocumentId: "top", title: "  Release   Steps ", bodyMarkdown: "  # Typed words\n" };
    const body = await commandOf(await create(deliveryStaff, request, { key: "new-1" }), 201);
    const { id } = body.document;
    expect(body).toMatchObject({
      version: 1,
      mutationId: expect.stringMatching(/./),
      document: {
        access: "draft",
        title: "Release   Steps",
        currentRevision: 1,
        published: null,
        draft: { revision: 1, bodyMarkdown: "  # Typed words\n", savedBy: person(deliveryStaff.userId) },
        owner: person(deliveryStaff.userId),
        parent: { id: "top", title: "top" },
        version: 1,
        allowedActions: { edit: true, changeDetails: false, publish: false },
      },
    });
    expect(await all("SELECT scope_type, project_id, team_id, parent_document_id, title, title_normalized, owner_user_id, created_by_user_id, current_revision, published_version, archived_at, version FROM document WHERE id = ?", id)).toEqual([
      {
        scope_type: "project", project_id: COORD_PROJECTS.shared, team_id: null, parent_document_id: "top", title: "Release   Steps", title_normalized: "release steps",
        owner_user_id: deliveryStaff.userId, created_by_user_id: deliveryStaff.userId, current_revision: 1, published_version: null, archived_at: null, version: 1,
      },
    ]);
    expect(await all("SELECT revision, title, body_markdown, restored_from_version, created_by_user_id FROM document_revision WHERE document_id = ?", id)).toEqual([
      { revision: 1, title: "Release   Steps", body_markdown: "  # Typed words\n", restored_from_version: null, created_by_user_id: deliveryStaff.userId },
    ]);
    expect(await written()).toEqual(event("document.created", deliveryStaff.userId, id, 1));
    await withoutEffect(async () => {
      expect(await commandOf(await create(deliveryStaff, request, { key: "new-1" }), 201)).toEqual(body);
      await expectApiError(await create(deliveryStaff, { ...request, bodyMarkdown: "Other" }, { key: "new-1" }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    });
  });

  it("gives a hidden, a hidden closed and an absent scope one field error, and a closed one the actor reads its state", async () => {
    await withoutEffect(async () => {
      for (const scope of [PROJECT(), PROJECT(COORD_PROJECTS.archive), PROJECT("absent"), PROJECT("😀".repeat(128)), TEAM(), TEAM("absent"), TEAM("😀".repeat(128))]) {
        await expectApiError(await create(fixture.opsStaff, { scope }), ...NO_SCOPE);
      }
      await expectApiError(await create(fixture.deliveryStaff, { scope: PROJECT(COORD_PROJECTS.archive) }), ...rejected("PROJECT_CLOSED"));
      // The state comes before the parent.
      await expectApiError(await create(fixture.owner, { scope: PROJECT(COORD_PROJECTS.archive), parentDocumentId: "absent" }), ...rejected("PROJECT_CLOSED"));
    });
  });

  it("judges the request before the scope", async () => {
    await withoutEffect(async () => {
      const refusals: [object, string][] = [
        [{ scope: { scopeType: "team" } }, "scope"],
        [{ scope: TEAM("absent"), title: " " }, "title"],
        [{ scope: TEAM("absent"), bodyMarkdown: "x".repeat(50_001) }, "bodyMarkdown"],
        [{ scope: TEAM("absent"), ownerUserId: "x" }, "ownerUserId"],
      ];
      for (const [body, field] of refusals) {
        await expectApiError(await create(fixture.opsStaff, body), 422, "VALIDATION_FAILED", { fieldErrors: { [field]: expect.any(Array) as string[] } });
      }
      await expectApiError(await create(fixture.opsStaff, { scope: TEAM("absent") }, { key: null }), 422, "VALIDATION_FAILED", { fieldErrors: { idempotencyKey: expect.any(Array) as string[] } });
    });
    const longest = await commandOf(await create(fixture.owner, { scope: ORGANIZATION, title: "😀".repeat(120), bodyMarkdown: "😀".repeat(50_000) }), 201);
    expect(longest.document.access === "draft" && longest.document.draft?.bodyMarkdown).toBe("😀".repeat(50_000));
  });

  it("refuses the 501st open document, and exactly one of two that race for the last place", async () => {
    const seeds = Array.from({ length: 499 }, (_, index): DocumentSeed => ({ id: `many-${index}`, scope: TEAM() }));
    for (let start = 0; start < seeds.length; start += 100) await insertDocuments(...seeds.slice(start, start + 100));
    // Neither an archived document nor one of another scope counts.
    await insertDocuments({ id: "archived", scope: TEAM(), archived: true }, { id: "elsewhere", scope: TEAM(COORD_TEAMS.design) });
    const databases = writeTogether(2);
    const responses = await Promise.all(databases.map(({ DB }) => create(fixture.deliveryStaff, { scope: TEAM() }, { DB })));
    expect(databases.every(({ fired }) => fired())).toBe(true);
    const [winner, loser] = responses.toSorted((a, b) => a.status - b.status);
    const { document } = await commandOf(winner!, 201);
    await expectApiError(loser!, ...rejected("DOCUMENT_LIMIT_REACHED"));
    expect(await written()).toEqual(event("document.created", COORD_USERS.deliveryStaff, document.id, 1));
    expect(await all("SELECT COUNT(*) AS n FROM document WHERE team_id = ? AND archived_at IS NULL", COORD_TEAMS.delivery)).toEqual([{ n: 500 }]);
    await withoutEffect(async () => {
      await expectApiError(await create(fixture.owner, { scope: TEAM() }), ...rejected("DOCUMENT_LIMIT_REACHED"));
      await expectApiError(await create(fixture.owner, { scope: TEAM(), parentDocumentId: "absent" }), ...rejected("DOCUMENT_LIMIT_REACHED"));
    });
    await commandOf(await create(fixture.owner, { scope: TEAM(COORD_TEAMS.design) }), 201);
  }, 60_000);
});

describe("saving", () => {
  it("adds the next revision and leaves the older ones and the publication alone", async () => {
    await insertDocuments(THREE);
    const before = await revisions();
    const publications = await all("SELECT * FROM document_publication");
    const body = await commandOf(await save(fixture.designStaff, "guide", { baseRevision: 3, title: "Typed title", bodyMarkdown: "Typed words" }, { key: "save-1" }));
    expect(body).toMatchObject({
      version: SEEDED_VERSION + 1,
      document: { title: "Typed title", currentRevision: 4, published: { version: 1, revision: 2 }, draft: { revision: 4, bodyMarkdown: "Typed words", savedBy: person(COORD_USERS.designStaff) } },
    });
    expect(await revisions()).toEqual([...before, { revision: 4, title: "Typed title", body: "Typed words", author: COORD_USERS.designStaff }]);
    expect(await guide()).toEqual([{ title: "Typed title", title_normalized: "typed title", current_revision: 4, published_version: 1, published_revision: 2, version: SEEDED_VERSION + 1 }]);
    expect(await all("SELECT * FROM document_publication")).toEqual(publications);
    expect(await written()).toEqual(event("document.saved", COORD_USERS.designStaff, "guide", SEEDED_VERSION + 1));
    // The same key returns the same revision, although the version it names is old now.
    await withoutEffect(async () => {
      expect(await commandOf(await save(fixture.designStaff, "guide", { baseRevision: 3, title: "Typed title", bodyMarkdown: "Typed words" }, { key: "save-1" }))).toEqual(body);
    });
    // The replay names the version its command made and shows the document of now.
    await commandOf(await save(fixture.dualStaff, "guide", { baseRevision: 4, title: "Later", bodyMarkdown: "Later", expectedVersion: SEEDED_VERSION + 1 }));
    const replay = await withoutEffect(async () => commandOf(await save(fixture.designStaff, "guide", { baseRevision: 3, title: "Typed title", bodyMarkdown: "Typed words" }, { key: "save-1" })));
    expect(replay).toMatchObject({ version: SEEDED_VERSION + 1, mutationId: body.mutationId, document: { currentRevision: 5, title: "Later", version: SEEDED_VERSION + 2 } });
  });

  it("writes nothing for the same title and text, after every other check", async () => {
    await insertDocuments(THREE, { ...THREE, id: "published", published: [3] });
    await withoutEffect(async () => {
      for (const id of ["guide", "published"]) {
        const same = { baseRevision: 3, title: " Three ", bodyMarkdown: "3" };
        const body = await commandOf(await save(fixture.dualStaff, id, same));
        expect(body).toMatchObject({ version: SEEDED_VERSION, mutationId: null, document: { currentRevision: 3 } });
        await expectApiError(await save(fixture.dualStaff, id, { ...same, expectedVersion: SEEDED_VERSION - 1 }), 409, "VERSION_CONFLICT");
        await expectApiError(await save(fixture.dualStaff, id, { ...same, baseRevision: 2 }), 409, "VERSION_CONFLICT");
        await expectApiError(await save(fixture.opsStaff, id, same), 404, "NOT_FOUND");
      }
    });
    // One changed letter or space is a change.
    expect((await commandOf(await save(fixture.dualStaff, "guide", { baseRevision: 3, title: "Three", bodyMarkdown: "3 " }))).mutationId).not.toBeNull();
    expect((await commandOf(await save(fixture.dualStaff, "published", { baseRevision: 3, title: "three", bodyMarkdown: "3" }))).mutationId).not.toBeNull();
  });

  it("two parallel saves on revision 3 leave one revision 4", async () => {
    await insertDocuments(THREE);
    const databases = writeTogether(2);
    const responses = await Promise.all(
      databases.map(({ DB }, index) => save(fixture[index === 0 ? "designStaff" : "deliveryStaff"], "guide", { baseRevision: 3, title: `Text ${index}`, bodyMarkdown: `${index}` }, { DB })),
    );
    expect(databases.every(({ fired }) => fired())).toBe(true);
    const winner = responses.findIndex(({ status }) => status === 200);
    const body = await commandOf(responses[winner]!);
    await expectApiError(responses[1 - winner]!, 409, "VERSION_CONFLICT");
    expect((await revisions()).slice(3)).toEqual([{ revision: 4, title: `Text ${winner}`, body: `${winner}`, author: [COORD_USERS.designStaff, COORD_USERS.deliveryStaff][winner] }]);
    expect(await written()).toEqual(event("document.saved", [COORD_USERS.designStaff, COORD_USERS.deliveryStaff][winner]!, "guide", SEEDED_VERSION + 1));
    expect(body.document.access === "draft" && body.document.currentRevision).toBe(4);
  });

  it("two parallel requests with one key get one revision and one answer", async () => {
    await insertDocuments(THREE);
    const databases = writeTogether(2);
    const responses = await Promise.all(databases.map(({ DB }) => save(fixture.designStaff, "guide", { baseRevision: 3 }, { DB, key: "one" })));
    expect(databases.every(({ fired }) => fired())).toBe(true);
    const [first, second] = await Promise.all(responses.map((response) => commandOf(response)));
    expect(first).toEqual(second);
    expect(await revisions()).toHaveLength(4);
    expect((await written()).receipts).toHaveLength(1);
  });

  it("a current version with an old, a future or an impossible base revision is 409", async () => {
    await insertDocuments(THREE);
    await withoutEffect(async () => {
      for (const baseRevision of [1, 2, 4, Number.MAX_SAFE_INTEGER]) {
        await expectApiError(await save(fixture.owner, "guide", { baseRevision }), 409, "VERSION_CONFLICT");
      }
      for (const expectedVersion of [1, SEEDED_VERSION - 1, SEEDED_VERSION + 1]) {
        await expectApiError(await save(fixture.owner, "guide", { baseRevision: 3, expectedVersion }), 409, "VERSION_CONFLICT");
      }
    });
  });

  it("names no document for an id longer than any stored one", async () => {
    const absent = await hiddenAnswer(await save(fixture.owner, "absent", {}));
    for (const act of [() => save(fixture.owner, "x".repeat(200), {}), () => change(fixture.owner, "x".repeat(200), { reviewDueOn: null })]) {
      expect(await hiddenAnswer(await withoutEffect(act))).toEqual(absent);
    }
  });

  it.each([
    ["left the team", () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff), 404, "NOT_FOUND"],
    ["was suspended", () => setMemberStatus(COORD_USERS.deliveryStaff, "suspended"), 403, "FORBIDDEN"],
  ] as const)("writes nothing for a member who %s between read and save", async (_case, leave, status, code) => {
    await insertDocuments({ ...THREE, scope: TEAM() });
    await expectRefusedInWrite(leave, (DB) => save(fixture.deliveryStaff, "guide", { baseRevision: 3 }, { DB }), [status, code]);
    expect(await revisions()).toHaveLength(3);
  });

  it("writes nothing when the right, the state or the base changes right before the write", async () => {
    const cases: [string, DocumentSeed, () => Promise<unknown>, Refusal][] = [
      ["leader demoted", { ...THREE, scope: ORGANIZATION }, () => setMemberRole(COORD_USERS.designCto, "staff"), FORBIDDEN],
      ["project closed", THREE, () => run("UPDATE project SET lifecycle = 'completed' WHERE id = ?", COORD_PROJECTS.shared), rejected("PROJECT_CLOSED")],
      ["archived without a new version", THREE, () => run("UPDATE document SET archived_at = '2026-12-01T00:00:00Z', archived_by_user_id = created_by_user_id"), rejected("DOCUMENT_ARCHIVED")],
      ["base moved without a new version", THREE, () => run("UPDATE document SET current_revision = 2"), CONFLICT],
    ];
    for (const [label, seed, disturb, answer] of cases) {
      await resetDocumentRows();
      await insertDocuments(seed);
      await expectRefusedInWrite(disturb, (DB) => save(fixture.designCto, "guide", { baseRevision: 3 }, { DB }), answer);
      expect(await revisions(), label).toHaveLength(3);
    }
  });
});

describe("place, owner and review date", () => {
  it("are changed by a leader of the scope, together or alone", async () => {
    await insertDocuments({ id: "top", scope: PROJECT() }, THREE);
    const body = await commandOf(await change(fixture.designCto, "guide", { parentDocumentId: "top", ownerUserId: COORD_USERS.designStaff, reviewDueOn: "2027-03-01" }));
    expect(body).toMatchObject({
      version: SEEDED_VERSION + 1,
      document: { parent: { id: "top" }, owner: person(COORD_USERS.designStaff), reviewDueOn: "2027-03-01", currentRevision: 3 },
    });
    expect(await written()).toEqual(event("document.updated", COORD_USERS.designCto, "guide", SEEDED_VERSION + 1));
    const cleared = await commandOf(await change(fixture.owner, "guide", { parentDocumentId: null, reviewDueOn: null, expectedVersion: SEEDED_VERSION + 1 }));
    expect(cleared.document).toMatchObject({ parent: null, reviewDueOn: null, owner: person(COORD_USERS.designStaff) });
    expect(await revisions()).toHaveLength(3);
  });

  it("are judged by right, then version, and the request before everything", async () => {
    await insertDocuments({ ...THREE, owner: COORD_USERS.designStaff });
    // Not even the document owner decides them, and a wrong reference tells nothing.
    await expectRefused(() => change(fixture.designStaff, "guide", { ownerUserId: "absent", expectedVersion: 1 }), FORBIDDEN);
    await expectRefused(() => change(fixture.owner, "guide", { ownerUserId: "absent", expectedVersion: 1 }), CONFLICT);
    await expectRefused(() => change(fixture.opsStaff, "absent", {}), [422, "VALIDATION_FAILED", { fieldErrors: { body: ["Change at least one field."] } }]);
    await expectRefused(() => change(fixture.opsStaff, "absent", { title: "x", reviewDueOn: null }), [422, "VALIDATION_FAILED", { fieldErrors: { title: expect.any(Array) as string[] } }]);
  });

  it("a new document owner must be an active reader of the scope", async () => {
    await insertDocuments({ ...THREE, scope: TEAM() }, { id: "org", scope: ORGANIZATION });
    await setMemberStatus(COORD_USERS.deliveryStaff, "suspended");
    await withoutEffect(async () => {
      for (const ownerUserId of [COORD_USERS.designStaff, COORD_USERS.deliveryStaff, "absent", "😀".repeat(128)]) {
        await expectApiError(await change(fixture.deliveryDirector, "guide", { ownerUserId }), ...NO_OWNER);
      }
      await expectApiError(await change(fixture.deliveryDirector, "org", { ownerUserId: COORD_USERS.deliveryStaff }), ...NO_OWNER);
    });
    expect((await commandOf(await change(fixture.deliveryDirector, "guide", { ownerUserId: COORD_USERS.dualStaff }))).document.owner).toEqual(person(COORD_USERS.dualStaff));
    // They leave the team right before the write that names them.
    await run("UPDATE document SET owner_user_id = ? WHERE id = 'guide'", COORD_USERS.deliveryDirector);
    await expectRefusedInWrite(
      () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.dualStaff),
      (DB) => change(fixture.deliveryDirector, "guide", { ownerUserId: COORD_USERS.dualStaff, expectedVersion: SEEDED_VERSION + 1 }, { DB }),
      NO_OWNER,
    );
    expect(await all("SELECT owner_user_id FROM document WHERE id = 'guide'")).toEqual([{ owner_user_id: COORD_USERS.deliveryDirector }]);
    // In the organization every active member reads.
    expect((await commandOf(await change(fixture.owner, "org", { ownerUserId: COORD_USERS.opsStaff }))).document.owner.id).toBe(COORD_USERS.opsStaff);
  });

  it("write nothing when they ask for what is there", async () => {
    await insertDocuments({ id: "top", scope: PROJECT() }, { ...THREE, parent: "top", owner: COORD_USERS.designStaff });
    await withoutEffect(async () => {
      for (const same of [{ parentDocumentId: "top" }, { ownerUserId: COORD_USERS.designStaff }, { reviewDueOn: null }, { parentDocumentId: "top", ownerUserId: COORD_USERS.designStaff, reviewDueOn: null }]) {
        expect(await commandOf(await change(fixture.owner, "guide", same))).toMatchObject({ version: SEEDED_VERSION, mutationId: null });
      }
      await expectApiError(await change(fixture.owner, "guide", { reviewDueOn: null, expectedVersion: 1 }), 409, "VERSION_CONFLICT");
      // Also what is there is judged: this owner cannot read the project any more.
      await run("UPDATE document SET owner_user_id = ? WHERE id = 'guide'", COORD_USERS.opsStaff);
      await expectApiError(await change(fixture.owner, "guide", { ownerUserId: COORD_USERS.opsStaff }), ...NO_OWNER);
      await run("UPDATE document SET owner_user_id = ? WHERE id = 'guide'", COORD_USERS.designStaff);
    });
    for (const [index, changed] of [{ parentDocumentId: null }, { ownerUserId: COORD_USERS.dualStaff }, { reviewDueOn: "2027-01-02" }].entries()) {
      expect((await commandOf(await change(fixture.owner, "guide", { ...changed, expectedVersion: SEEDED_VERSION + index }))).mutationId).not.toBeNull();
    }
  });
});

describe("the place in the outline", () => {
  const chain = (...ids: string[]): DocumentSeed[] => ids.map((id, index) => ({ id, scope: PROJECT(), ...(index === 0 ? {} : { parent: ids[index - 1]! }) }));
  const parents = async () => Object.fromEntries((await all<{ id: string; parent: string | null }>("SELECT id, parent_document_id AS parent FROM document ORDER BY id")).map(({ id, parent }) => [id, parent]));
  const move = (id: string, parentDocumentId: string | null, DB?: D1Database) => change(fixture.owner, id, { parentDocumentId }, DB === undefined ? {} : { DB });

  it("has four levels, for a create and for a moved subtree", async () => {
    await insertDocuments(...chain("a1", "a2", "a3", "a4"), ...chain("b1", "b2"), { id: "b3-archived", scope: PROJECT(), parent: "b2", archived: true });
    await withoutEffect(async () => {
      await expectApiError(await create(fixture.owner, { scope: PROJECT(), parentDocumentId: "a4" }), ...NO_PLACE);
      await expectApiError(await move("b1", "a3"), ...NO_PLACE);
      await expectApiError(await move("b2", "a4"), ...NO_PLACE);
    });
    const { document } = await commandOf(await create(fixture.owner, { scope: PROJECT(), parentDocumentId: "a3" }), 201);
    expect(document.parent?.id).toBe("a3");
    // Two levels below level 2 fit, and an archived document below them does not count.
    await commandOf(await move("b1", "a2"));
    expect(await parents()).toMatchObject({ b1: "a2", b2: "b1", "b3-archived": "b2", [document.id]: "a3" });
  });

  it("is an open document of the same scope that is not the document or below it", async () => {
    await insertDocuments(...chain("a1", "a2", "a3"), { id: "old", scope: PROJECT(), archived: true }, { id: "other-project", scope: PROJECT(COORD_PROJECTS.delivery) }, { id: "in-team", scope: TEAM() }, { id: "in-other-team", scope: TEAM(COORD_TEAMS.design) }, { id: "in-org", scope: ORGANIZATION });
    await withoutEffect(async () => {
      for (const parentDocumentId of ["old", "other-project", "in-team", "in-org", "absent", "😀".repeat(128)]) {
        await expectApiError(await create(fixture.owner, { scope: PROJECT(), parentDocumentId }), ...NO_PLACE);
        await expectApiError(await move("a1", parentDocumentId), ...NO_PLACE);
      }
      for (const parentDocumentId of ["a1", "a2", "a3"]) await expectApiError(await move("a1", parentDocumentId), ...NO_PLACE);
      for (const [scope, parentDocumentId] of [[TEAM(), "in-other-team"], [TEAM(), "a1"], [TEAM(), "in-org"], [ORGANIZATION, "in-team"], [PROJECT(COORD_PROJECTS.delivery), "a1"]] as const) {
        const id = { team: "in-team", organization: "in-org", project: "other-project" }[scope.scopeType]!;
        await expectApiError(await create(fixture.owner, { scope, parentDocumentId }), ...NO_PLACE);
        await expectApiError(await move(id, parentDocumentId), ...NO_PLACE);
      }
      // A parent the actor cannot read is the same field error.
      await expectApiError(await create(fixture.designStaff, { scope: PROJECT(), parentDocumentId: "other-project" }), ...NO_PLACE);
    });
  });

  it.each([
    ["A below B and B below A", [...chain("a"), ...chain("b")], [["a", "b"], ["b", "a"]]],
    ["two parts that only together are too deep", [...chain("x", "y"), ...chain("p", "q"), ...chain("r")], [["p", "y"], ["x", "r"]]],
  ] as const)("%s: of two moves that both passed the first check, one is written", async (_case, seeds, moves) => {
    await insertDocuments(...seeds);
    const before = await parents();
    const writers = writeTogether(2);
    const responses = await Promise.all(moves.map(([id, parent], index) => move(id, parent, writers[index]!.DB)));
    // Neither writes before both are at their write, so the loser is refused by the write itself.
    expect(writers.map(({ fired }) => fired())).toEqual([true, true]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 422]);
    const winner = responses.findIndex(({ status }) => status === 200);
    await expectApiError(responses[1 - winner]!, ...NO_PLACE);
    const [id, parent] = moves[winner]!;
    expect(await parents()).toEqual({ ...before, [id]: parent });
    expect(await written()).toEqual(event("document.updated", fixture.owner.userId, id, SEEDED_VERSION + 1));
  });

  it("a move below an own descendant is refused by the first check, also while that descendant is moving away", async () => {
    await insertDocuments(...chain("a", "b", "c"));
    const { DB, fired } = beforeBatch(GUARDED_WRITE, () =>
      withoutEffect(async () => {
        const early = writeTogether(1)[0]!;
        await expectApiError(await move("a", "c", early.DB), ...NO_PLACE);
        expect(early.fired()).toBe(false);
      }),
    );
    await commandOf(await move("b", null, DB));
    expect(fired()).toBe(true);
    expect(await parents()).toEqual({ a: null, b: null, c: "b" });
    // Once the branch is gone, the same move is allowed.
    await commandOf(await move("a", "c"));
    expect(await parents()).toEqual({ a: "c", b: null, c: "b" });
  });
});

describe("archived documents and closed projects", () => {
  it("take no write; the closed project is named first, a stale version before both", async () => {
    await insertDocuments(
      { ...THREE, archived: true },
      { ...THREE, id: "closed", scope: PROJECT(COORD_PROJECTS.archive) },
      { ...THREE, id: "both", scope: PROJECT(COORD_PROJECTS.archive), archived: true },
    );
    await withoutEffect(async () => {
      for (const [id, reason] of [["guide", "DOCUMENT_ARCHIVED"], ["closed", "PROJECT_CLOSED"], ["both", "PROJECT_CLOSED"]] as const) {
        await expectApiError(await save(fixture.deliveryDirector, id, { baseRevision: 3 }), ...rejected(reason));
        // Also a save that would change nothing, and a move to a place that is not there.
        await expectApiError(await save(fixture.deliveryDirector, id, { baseRevision: 3, title: "Three", bodyMarkdown: "3" }), ...rejected(reason));
        await expectApiError(await change(fixture.deliveryDirector, id, { reviewDueOn: "2027-01-01" }), ...rejected(reason));
        await expectApiError(await change(fixture.deliveryDirector, id, { parentDocumentId: "absent", ownerUserId: "absent" }), ...rejected(reason));
        await expectApiError(await save(fixture.deliveryDirector, id, { baseRevision: 3, expectedVersion: 1 }), 409, "VERSION_CONFLICT");
        await expectApiError(await save(fixture.deliveryDirector, id, { baseRevision: 2 }), 409, "VERSION_CONFLICT");
        await expectApiError(await change(fixture.dualStaff, id, { reviewDueOn: "2027-01-01" }), 403, "FORBIDDEN");
        await expectApiError(await save(fixture.opsStaff, id, { baseRevision: 3 }), 404, "NOT_FOUND");
      }
    });
  });

  it.each([
    ["completed", "completed", null],
    ["canceled", "canceled", null],
    ["archived while still active", "active", "2026-12-01T00:00:00Z"],
  ] as const)("a project that is %s takes no command, and one that is hidden too does not say so", async (_case, lifecycle, archivedAt) => {
    await insertDocuments(THREE);
    const set = (state: string, at: string | null) =>
      run("UPDATE project SET lifecycle = ?, archived_at = ?, archived_by_user_id = ? WHERE id = ?", state, at, at === null ? null : fixture.owner.userId, COORD_PROJECTS.shared);
    await set(lifecycle, archivedAt);
    const { deliveryDirector, opsStaff } = fixture;
    await expectRefused(() => create(deliveryDirector, { scope: PROJECT() }), rejected("PROJECT_CLOSED"));
    await expectRefused(() => save(deliveryDirector, "guide", { baseRevision: 3 }), rejected("PROJECT_CLOSED"));
    await expectRefused(() => change(deliveryDirector, "guide", { reviewDueOn: "2027-01-01" }), rejected("PROJECT_CLOSED"));
    await expectRefused(() => create(opsStaff, { scope: PROJECT() }), NO_SCOPE);
    expect((await readDetail(deliveryDirector, "guide")).readOnlyReason).toBe("PROJECT_CLOSED");
    await set("on_hold", null);
    await commandOf(await create(deliveryDirector, { scope: PROJECT() }), 201);
    await commandOf(await save(deliveryDirector, "guide", { baseRevision: 3 }));
  });
});

describe("a retry after access was lost", () => {
  it("of a create is the field error of a hidden scope", async () => {
    await commandOf(await create(fixture.deliveryStaff, { scope: TEAM() }, { key: "k" }), 201);
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
    await withoutEffect(async () => expectApiError(await create(fixture.deliveryStaff, { scope: TEAM() }, { key: "k" }), ...NO_SCOPE));
    // Reading the organization is not enough for its unpublished document.
    const { document } = await commandOf(await create(fixture.designCto, { scope: ORGANIZATION }, { key: "k" }), 201);
    await setMemberRole(COORD_USERS.designCto, "staff");
    await run("UPDATE document SET owner_user_id = ? WHERE id = ?", COORD_USERS.opsStaff, document.id);
    await withoutEffect(async () => expectApiError(await create(fixture.designCto, { scope: ORGANIZATION }, { key: "k" }), ...NO_SCOPE));
  });

  it("of a save is the 404, or what a reader of published versions sees", async () => {
    await insertDocuments({ ...THREE, id: "team-doc", scope: TEAM() }, { ...THREE, scope: ORGANIZATION, owner: COORD_USERS.opsStaff });
    await commandOf(await save(fixture.deliveryStaff, "team-doc", { baseRevision: 3 }, { key: "k" }));
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
    await withoutEffect(async () => expectApiError(await save(fixture.deliveryStaff, "team-doc", { baseRevision: 3 }, { key: "k" }), 404, "NOT_FOUND"));

    const saved = await commandOf(await save(fixture.opsStaff, "guide", { baseRevision: 3 }, { key: "k" }));
    await run("UPDATE document SET owner_user_id = ? WHERE id = 'guide'", COORD_USERS.designCto);
    await withoutEffect(async () => {
      const replay = await commandOf(await save(fixture.opsStaff, "guide", { baseRevision: 3 }, { key: "k" }));
      expect(replay).toEqual({ ok: true, mutationId: saved.mutationId, document: await readDetail(fixture.opsStaff, "guide") });
      expect(replay.document.access).toBe("published");
      await expectApiError(await save(fixture.opsStaff, "guide", { baseRevision: 3 }), 403, "FORBIDDEN");
    });
  });

  it("of a change by a leader who only reads now is the stored answer, and a new one 403", async () => {
    await insertDocuments(THREE);
    const { designCto } = fixture;
    const first = await commandOf(await change(designCto, "guide", { reviewDueOn: "2027-01-01" }, { key: "k" }));
    await setMemberRole(designCto.userId, "staff");
    await withoutEffect(async () => {
      const replay = await commandOf(await change(designCto, "guide", { reviewDueOn: "2027-01-01" }, { key: "k" }));
      expect(replay).toMatchObject({ mutationId: first.mutationId, version: SEEDED_VERSION + 1, document: { allowedActions: { changeDetails: false } } });
    });
    await expectRefused(() => change(designCto, "guide", { reviewDueOn: "2027-01-02", expectedVersion: SEEDED_VERSION + 1 }), FORBIDDEN);
  });
});

describe("every command", () => {
  const TEXT = { title: "Typed", bodyMarkdown: "Typed" };
  it.each([
    ["create", "POST", "", { scope: TEAM(), ...TEXT }, { title: "Other" }, 201, NO_SCOPE],
    ["save", "POST", "/guide/revisions", { baseRevision: 3, expectedVersion: SEEDED_VERSION, ...TEXT }, { title: "Other" }, 200, NOT_FOUND],
    ["change", "PATCH", "/guide", { reviewDueOn: "2027-01-01", expectedVersion: SEEDED_VERSION }, { reviewDueOn: "2027-01-02" }, 200, NOT_FOUND],
  ] as const)("%s: key, replay, token, module and lost access", async (_name, method, rest, body, other, status, lost) => {
    await insertDocuments({ ...THREE, scope: TEAM() });
    const { deliveryDirector, owner } = fixture;
    const path = `${DOCUMENTS}${rest}`;
    const act = (member = deliveryDirector, extra: object = {}, key: string | null = "one") => send(member, method, path, { ...body, ...extra }, { key });
    const { token } = await insertPat({ userId: owner.userId });

    await expectRefused(() => act(owner, {}, null), [422, "VALIDATION_FAILED", { fieldErrors: { idempotencyKey: expect.any(Array) as string[] } }]);
    await expectRefused(() => patApi(token, path, { method, body }), FORBIDDEN);
    const offFor = async (member: typeof owner) => {
      await switchModule("knowledge", 0);
      await expectRefused(() => act(member), NOT_FOUND);
      await expectRefused(() => act(member, {}, null), NOT_FOUND);
      await switchModule("knowledge", 1);
    };
    await offFor(owner);

    const first = await commandOf(await act(), status);
    expect(first.mutationId).not.toBeNull();
    await withoutEffect(async () => expect(await commandOf(await act(), status)).toEqual(first));
    await expectRefused(() => act(deliveryDirector, other), [409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" }]);
    await offFor(deliveryDirector);
    await removeTeamMembership(COORD_TEAMS.delivery, deliveryDirector.userId);
    await expectRefused(() => act(), lost);
  });
});

it("nothing that was typed reaches audit, outbox or receipts", async () => {
  const { document } = await commandOf(await create(fixture.owner, { scope: TEAM(), title: "Typedword one", bodyMarkdown: "typedword two" }), 201);
  await commandOf(await save(fixture.owner, document.id, { title: "Typedword three", bodyMarkdown: "typedword four", expectedVersion: 1 }));
  await commandOf(await change(fixture.owner, document.id, { reviewDueOn: "2027-01-02", ownerUserId: COORD_USERS.dualStaff, expectedVersion: 2 }));
  for (const table of ["audit_event", "outbox_event", "mutation_receipt"]) {
    const rows = await all(`SELECT * FROM ${table}`);
    expect(rows, table).toHaveLength(3);
    expect(JSON.stringify(rows), table).not.toMatch(/typedword/i);
  }
  // The outbox names the columns only.
  expect(JSON.stringify(await all("SELECT payload_json FROM outbox_event"))).not.toMatch(/2027-01-02|coord-user-dual-staff/);
  expect(await textOf(await get(fixture.owner, documentPath(document.id)))).toMatch(/Typedword three/);
});
