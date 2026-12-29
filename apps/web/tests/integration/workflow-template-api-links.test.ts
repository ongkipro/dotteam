import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  WORKFLOW_DOCUMENT_NOT_READABLE_MESSAGE,
  WORKFLOW_NO_LINK_TO_KEEP_MESSAGE,
} from "../../src/lib/workflows/template-commands";
import { expectApiError } from "../helpers/api-envelope";
import { COORD_PROJECTS, COORD_TEAMS, COORD_USERS, removeTeamMembership, type CoordinationApiFixture, type CoordinationApiMember } from "../helpers/coordination-fixture";
import { readRows } from "../helpers/db-process-rows";
import {
  DELIVERY,
  DESIGN,
  ORGANIZATION,
  WORKFLOWS,
  committed,
  comparable,
  createTemplate,
  draftStep,
  insertDocument,
  publishDraft,
  refusedAfter,
  resetWorkflowRows,
  saveDraft,
  sendWorkflow,
  setupWorkflowFixture,
  switchKnowledge,
  workflowOf,
  writesNothing,
  type LeaderDetail,
} from "../helpers/workflow-fixture";

// TASK-139 (AC-10, AC-14, DEC-023, `KP-R1`): the document that a step links. A
// CTO of Design links a Design document in a template of the organization,
// which the Director of Delivery leads as well without reading that document.

const SECRET = { id: "design-guide", title: "Hidden design guide" };
const HIDDEN = new RegExp(`${SECRET.id}|${SECRET.title}`);
const NOT_READABLE = [WORKFLOW_DOCUMENT_NOT_READABLE_MESSAGE];

let people: CoordinationApiFixture;
let template: LeaderDetail;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(async () => {
  await resetWorkflowRows();
  await insertDocument(people.owner.userId, SECRET.id, SECRET.title, DESIGN);
  template = await saveDraft(people.designCto, await createTemplate(people.designCto, ORGANIZATION, "Linked"), {
    draftSteps: [draftStep("linked", { linkedDocument: { documentId: SECRET.id } }), draftStep("plain")],
  });
});

const path = () => `${WORKFLOWS}/${template.id}`;
const save = (member: CoordinationApiMember, draftSteps: object[], options = {}) =>
  sendWorkflow(member, "PATCH", path(), { draftSteps, expectedVersion: template.version }, options);
const storedLinks = async () => {
  const [row] = await readRows<{ json: string }>("SELECT draft_steps_json AS json FROM workflow WHERE id = ?", template.id);
  return (JSON.parse(row?.json ?? "[]") as { stepKey: string; linkedDocument: unknown }[]).map((step) => [step.stepKey, step.linkedDocument]);
};
const raw = async (member: CoordinationApiMember, url: string) => {
  const response = await sendWorkflow(member, "GET", url);
  expect(response.status).toBe(200);
  return response.text();
};

describe("reading", () => {
  it("shows the document to somebody who can open it, and neither id nor title to anybody else", async () => {
    await publishDraft(people.designCto, template);
    const readable = { state: "readable", documentId: SECRET.id, title: SECRET.title };
    for (const member of [people.owner, people.designCto, people.designStaff, people.dualStaff]) {
      expect((await workflowOf(member, template.id)).published?.steps.map(({ linkedDocument }) => linkedDocument)).toEqual([readable, null]);
    }
    for (const member of [people.deliveryDirector, people.deliveryStaff, people.opsStaff]) {
      for (const url of [path(), `${path()}/versions/1`, WORKFLOWS]) {
        const text = await raw(member, url);
        expect(text).not.toContain(SECRET.id);
        expect(text).not.toContain(SECRET.title);
      }
      expect((await workflowOf(member, template.id)).published?.steps.map(({ linkedDocument }) => linkedDocument)).toEqual([
        { state: "restricted" },
        null,
      ]);
    }
    const director = await workflowOf(people.deliveryDirector, template.id);
    expect(director).toMatchObject({ access: "draft", draft: { steps: [{ linkedDocument: { state: "restricted" } }, { linkedDocument: null }] } });
  });

  it("restricts it for everybody while knowledge is off, the owner too", async () => {
    await publishDraft(people.designCto, template);
    await switchKnowledge(0);
    for (const member of [people.owner, people.designCto]) {
      for (const url of [path(), `${path()}/versions/1`]) {
        const text = await raw(member, url);
        expect(text).not.toContain(SECRET.id);
        expect(text).not.toContain(SECRET.title);
        expect(text).toContain(`"linkedDocument":{"state":"restricted"}`);
      }
    }
    await switchKnowledge(1);
    expect(await raw(people.owner, path())).toContain(SECRET.title);
  });

  it("names a document of the organization by its published title for people who may not read its draft", async () => {
    await insertDocument(people.owner.userId, "handbook", "Working handbook", ORGANIZATION, "Official handbook");
    const response = await save(people.designCto, [draftStep("book", { linkedDocument: { documentId: "handbook" } })]);
    await publishDraft(people.designCto, (await committed(response)).workflow as LeaderDetail);
    for (const [member, title] of [[people.designStaff, "Official handbook"], [people.deliveryDirector, "Working handbook"]] as const) {
      expect((await workflowOf(member, template.id)).published?.steps[0]?.linkedDocument).toEqual({ state: "readable", documentId: "handbook", title });
    }
    for (const url of [path(), `${path()}/versions/1`]) {
      expect(await raw(people.designStaff, url)).toContain("Official handbook");
      expect(await raw(people.designStaff, url)).not.toContain("Working");
      expect(await raw(people.deliveryDirector, url)).toContain("Working handbook");
    }
  });

  it.each([
    ["an unpublished document of the organization", ORGANIZATION, "deliveryDirector", ["designStaff", "deliveryStaff"]],
    ["a document of a project", { scopeType: "project", projectId: COORD_PROJECTS.designPrivate }, "designStaff", ["deliveryDirector", "deliveryStaff"]],
  ] as const)("shows %s only to those who read it", async (_, scope, reader, others) => {
    const document = { documentId: "secret-draft", title: "Secret draft" };
    await insertDocument(people.owner.userId, document.documentId, document.title, scope);
    const answer = await committed(await save(people.designCto, [draftStep("linked", { linkedDocument: { documentId: document.documentId } })]));
    await publishDraft(people.designCto, answer.workflow as LeaderDetail);
    for (const url of [path(), `${path()}/versions/1`]) {
      expect(await raw(people[reader], url)).toContain(JSON.stringify({ state: "readable", ...document }));
      for (const other of others) {
        const text = await raw(people[other], url);
        expect(text).toContain(`"linkedDocument":{"state":"restricted"}`);
        expect(text).not.toMatch(/secret.draft/i);
      }
    }
  });
});

describe("saving", () => {
  it("keeps a link that the sender cannot open, and takes it over to a published version", async () => {
    const kept = [draftStep("plain", { title: "Edited" }), draftStep("linked", { linkedDocument: "keep" })];
    const answer = await committed(await save(people.deliveryDirector, kept));
    const edited = answer.workflow as LeaderDetail;
    expect(await storedLinks()).toEqual([["plain", null], ["linked", { documentId: SECRET.id }]]);
    const published = await publishDraft(people.deliveryDirector, edited);
    for (const { draft } of [edited, published]) {
      expect(draft.steps.map(({ linkedDocument }) => linkedDocument)).toEqual([null, { state: "restricted" }]);
    }
    expect(published.published?.steps[1]?.linkedDocument).toEqual({ state: "restricted" });
    expect(JSON.stringify([answer, published])).not.toMatch(HIDDEN);
    expect(await readRows("SELECT step_key, doc_id FROM workflow_version_step ORDER BY position")).toEqual([
      { step_key: "plain", doc_id: null },
      { step_key: "linked", doc_id: SECRET.id },
    ]);
  });

  it("keeps a link while knowledge is off, keeps none where there was none, and removes one with null", async () => {
    await switchKnowledge(0);
    const kept = [draftStep("linked", { linkedDocument: "keep", title: "Edited" }), draftStep("plain", { linkedDocument: "keep" })];
    const answer = await committed(await save(people.designCto, kept));
    expect(answer.workflow).toMatchObject({ draft: { steps: [{ linkedDocument: { state: "restricted" } }, { linkedDocument: null }] } });
    expect(JSON.stringify(answer)).not.toMatch(HIDDEN);
    expect(await storedLinks()).toEqual([["linked", { documentId: SECRET.id }], ["plain", null]]);
    template = (await workflowOf(people.designCto, template.id)) as LeaderDetail;
    await committed(await save(people.designCto, [draftStep("linked")]));
    expect(await storedLinks()).toEqual([["linked", null]]);
  });

  it("answers the stored but hidden document like an absent one, at every step that names one", async () => {
    await writesNothing(async () => {
      const bodies = new Set<string>();
      for (const documentId of [SECRET.id, "absent-document", "\u{1f600}".repeat(128)]) {
        const steps = [draftStep("plain"), draftStep("linked", { linkedDocument: { documentId } })];
        const body = await expectApiError(await save(people.deliveryDirector, steps), 422, "VALIDATION_FAILED", {
          fieldErrors: { "draftSteps.1.linkedDocument": NOT_READABLE },
        });
        bodies.add(comparable(body));
      }
      expect(bodies.size).toBe(1);
      await switchKnowledge(0);
      for (const member of [people.designCto, people.owner]) {
        const off = await save(member, [draftStep("plain"), draftStep("linked", { linkedDocument: { documentId: SECRET.id } })]);
        const body = await expectApiError(off, 422, "VALIDATION_FAILED", { fieldErrors: { "draftSteps.1.linkedDocument": NOT_READABLE } });
        expect(bodies).toContain(comparable(body));
      }
      await switchKnowledge(1);
    });
  });

  it("names every wrong link at once, a new key that keeps one among them", async () => {
    await insertDocument(people.owner.userId, "delivery-guide", "Delivery guide", DELIVERY);
    await insertDocument(people.owner.userId, "project-guide", "Project guide", { scopeType: "project", projectId: COORD_PROJECTS.designPrivate });
    const steps = [
      draftStep("new", { linkedDocument: "keep" }),
      draftStep("mine", { linkedDocument: { documentId: "delivery-guide" } }),
      draftStep("theirs", { linkedDocument: { documentId: SECRET.id } }),
      draftStep("linked", { linkedDocument: "keep" }),
      draftStep("gone", { linkedDocument: { documentId: "absent-document" } }),
      draftStep("project", { linkedDocument: { documentId: "project-guide" } }),
    ];
    const fieldErrors = {
      "draftSteps.0.linkedDocument": [WORKFLOW_NO_LINK_TO_KEEP_MESSAGE],
      "draftSteps.2.linkedDocument": NOT_READABLE,
      "draftSteps.4.linkedDocument": NOT_READABLE,
      "draftSteps.5.linkedDocument": NOT_READABLE,
    };
    await writesNothing(async () => {
      await expectApiError(await save(people.deliveryDirector, steps), 422, "VALIDATION_FAILED", { fieldErrors });
      await expectApiError(await save(people.deliveryDirector, steps.slice(0, 1)), 422, "VALIDATION_FAILED", {
        fieldErrors: { "draftSteps.0.linkedDocument": [WORKFLOW_NO_LINK_TO_KEEP_MESSAGE] },
      });
      // The version is judged before a link.
      const stale = { draftSteps: steps, expectedVersion: 1 };
      await expectApiError(await sendWorkflow(people.deliveryDirector, "PATCH", path(), stale), 409, "VERSION_CONFLICT");
    });
  });

  it("replays a save although the document is hidden by now", async () => {
    const steps = [draftStep("linked", { linkedDocument: { documentId: SECRET.id }, title: "Once" })];
    const first = await committed(await save(people.designCto, steps, { key: "links-replay" }));
    await removeTeamMembership(COORD_TEAMS.design, COORD_USERS.designCto);
    await writesNothing(async () => {
      const replay = await committed(await save(people.designCto, steps, { key: "links-replay" }));
      expect(replay.mutationId).toBe(first.mutationId);
      expect(JSON.stringify(replay)).not.toContain(SECRET.id);
    });
  });

  it("writes nothing when the document is hidden between check and write", async () => {
    const steps = [draftStep("other", { linkedDocument: { documentId: SECRET.id } })];
    const answer = await refusedAfter(
      () => removeTeamMembership(COORD_TEAMS.design, COORD_USERS.designCto),
      (DB) => save(people.designCto, steps, { DB }),
    );
    await expectApiError(answer, 422, "VALIDATION_FAILED", { fieldErrors: { "draftSteps.0.linkedDocument": NOT_READABLE } });
  });
});
