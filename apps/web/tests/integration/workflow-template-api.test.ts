import { epochMsToInstant } from "@dotteam/shared";
import {
  WORKFLOW_CHECKLIST_ITEMS_MAX,
  WORKFLOW_CHECKLIST_LABEL_MAX_LENGTH,
  WORKFLOW_DESCRIPTION_MAX_LENGTH,
  WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH,
  WORKFLOW_INSTRUCTIONS_MAX_LENGTH,
  WORKFLOW_KEY_MAX_LENGTH,
  WORKFLOW_NAME_MAX_LENGTH,
  WORKFLOW_STEP_TITLE_MAX_LENGTH,
  WORKFLOW_STEPS_MAX,
  workflowVersionResponseSchema,
} from "@dotteam/shared/contracts/workflows";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  WORKFLOW_NOTE_MISSING_MESSAGE,
  WORKFLOW_SCOPE_NOT_FOUND_MESSAGE,
} from "../../src/lib/workflows/template-commands";
import { expectApiError } from "../helpers/api-envelope";
import { beforeBatch, writeTogether } from "../helpers/conversation-race";
import { COORD_TEAMS, COORD_USERS, removeTeamMembership, setMemberRole, type CoordinationApiFixture } from "../helpers/coordination-fixture";
import { readRows } from "../helpers/db-process-rows";
import { everyRow } from "../helpers/integrations-security-fixture";
import {
  DELIVERY,
  DESIGN,
  ORGANIZATION,
  WORKFLOWS,
  archiveTemplate,
  committed,
  comparable,
  createTemplate,
  draftStep,
  publishDraft,
  publishedTemplate,
  refusedAfter,
  resetWorkflowRows,
  rowsWritten,
  runSql,
  saveDraft,
  saved,
  sendWorkflow,
  setupWorkflowFixture,
  workflowOf,
  writesNothing,
} from "../helpers/workflow-fixture";

// TASK-139 (FR-08, AC-10, AC-INT-03, AC-INT-04, DEC-040, DEC-041): the commands
// of a workflow template. What each reader gets is in
// `workflow-template-api-read.test.ts`, linked documents are in
// `workflow-template-api-links.test.ts`.

const messages = [expect.any(String)] as string[];
let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(resetWorkflowRows);

const command = (id: string, action: "publish" | "archive" | "unarchive") => `${WORKFLOWS}/${id}/${action}`;
const versionRows = (id: string, version: number) =>
  Promise.all([
    readRows("SELECT * FROM workflow_version WHERE workflow_id = ? AND version = ?", id, String(version)),
    readRows("SELECT * FROM workflow_version_step WHERE workflow_id = ? AND version = ? ORDER BY position", id, String(version)),
  ]);

/** What one command that changes the template leaves in all tables. */
const ONE_COMMAND = { workflow: 0, audit_event: 1, outbox_event: 1, mutation_receipt: 1 };
const messageRows = (id: string) =>
  Promise.all(["audit_event", "outbox_event", "mutation_receipt"].map((table) => readRows(`SELECT * FROM ${table} WHERE resource_id = ?`, id)));
const commands = (id: string, expectedVersion: number) =>
  [
    ["PATCH", `${WORKFLOWS}/${id}`, { name: "Taken over", expectedVersion }],
    ["POST", command(id, "publish"), { changeNote: "Mine", expectedVersion }],
    ["POST", command(id, "archive"), { expectedVersion }],
    ["POST", command(id, "unarchive"), { expectedVersion }],
  ] as const;

describe("a template without any document", () => {
  it.each([
    ["a team", DELIVERY, { scopeType: "team", team: { id: COORD_TEAMS.delivery, name: "Team delivery" } }],
    ["the organization", ORGANIZATION, { scopeType: "organization" }],
  ] as const)("is created, edited and published for %s", async (_, scope, label) => {
    const leader = people.deliveryDirector;
    const created = await committed(
      await sendWorkflow(leader, "POST", WORKFLOWS, { scope, name: "  Client   onboarding ", description: "First week" }),
      201,
    );
    expect(created).toEqual({
      ok: true,
      version: 1,
      mutationId: expect.any(String) as string,
      workflow: {
        access: "draft",
        id: expect.any(String) as string,
        scope: label,
        archivedAt: null,
        versions: [],
        published: null,
        draft: { name: "Client   onboarding", description: "First week", steps: [], unpublishedChanges: true },
        allowedActions: { edit: true, publish: true, archive: true, unarchive: false, start: false },
        version: 1,
        updatedAt: expect.any(String) as string,
      },
    });
    const { id } = created.workflow;

    // A draft may be incomplete.
    const steps = [
      draftStep("kickoff", { checklist: [{ key: "a", label: "Agenda" }], evidenceRule: "checklist", expectedOutput: "Notes", dueInDays: 0 }),
      draftStep("review", { approverRoles: ["cto", "director"], evidenceRule: "any", dueInDays: 365 }),
    ];
    const incomplete = await saveDraft(leader, created.workflow as never, {
      draftSteps: [draftStep("kickoff", { title: "", instructions: "", evidenceRule: "checklist" })],
    });
    expect(incomplete.draft.steps).toEqual([draftStep("kickoff", { title: "", instructions: "", evidenceRule: "checklist" })]);
    const edited = await saveDraft(leader, incomplete, { name: "Onboarding", draftSteps: steps });
    expect(edited).toMatchObject({ version: 3, draft: { name: "Onboarding", description: "First week", steps } });

    const published = await publishDraft(leader, edited);
    const first = {
      version: 1,
      changeNote: null,
      stepCount: 2,
      publishedBy: { id: leader.userId, name: leader.name },
      publishedAt: expect.any(String) as string,
    };
    expect(published).toMatchObject({
      version: 4,
      versions: [first],
      published: { ...first, name: "Onboarding", description: "First week", steps },
      draft: { unpublishedChanges: false },
      allowedActions: { edit: true, publish: false, archive: true, unarchive: false, start: true },
    });
    const version = await sendWorkflow(people.deliveryStaff, "GET", `${WORKFLOWS}/${id}/versions/1`);
    expect(workflowVersionResponseSchema.parse(await version.json()).version).toEqual(published.published);

    // Who did what, without a word that somebody typed.
    const audit = await readRows<{ action: string; payload_json: string }>(
      "SELECT action, payload_json FROM audit_event WHERE resource_id = ? ORDER BY rowid",
      id,
    );
    expect(audit.map(({ action }) => action)).toEqual(["workflow.created", "workflow.updated", "workflow.updated", "workflow.published"]);
    const outbox = await readRows<{ payload_json: string }>("SELECT payload_json FROM outbox_event WHERE resource_id = ? ORDER BY rowid", id);
    expect(outbox).toHaveLength(4);
    await publishDraft(leader, await saveDraft(leader, published, { description: "Second week" }), "Says more");
    const tables = await messageRows(id);
    expect(tables.map((rows) => rows.length)).toEqual([6, 6, 6]);
    const written = JSON.stringify(tables).toLowerCase();
    for (const typed of ["onboarding", "first week", "second week", "kickoff", "agenda", "notes", "says more"]) {
      expect(written).not.toContain(typed);
    }
  });

  it("names only the columns that a save changed", async () => {
    const template = await createTemplate(people.owner, DELIVERY, "Columns");
    await saveDraft(people.owner, template, { name: "Columns", description: "New" });
    const [row] = await readRows<{ payload_json: string }>(
      "SELECT payload_json FROM outbox_event WHERE resource_id = ? AND event_type = 'workflow.updated'",
      template.id,
    );
    expect(row?.payload_json).toContain("description");
    expect(row?.payload_json).not.toMatch(/name|draft_steps_json/);
  });
});

describe("creating", () => {
  it("answers a hidden and an absent team with one field error, and somebody who does not lead a scope they read with 403", async () => {
    const refusal = { fieldErrors: { scope: [WORKFLOW_SCOPE_NOT_FOUND_MESSAGE] } };
    await writesNothing(async () => {
      const bodies: string[] = [];
      for (const teamId of [COORD_TEAMS.design, "absent-team", "\u{1f600}".repeat(128)]) {
        const body = await expectApiError(
          await sendWorkflow(people.deliveryDirector, "POST", WORKFLOWS, { scope: { scopeType: "team", teamId }, name: "Hidden" }),
          422,
          "VALIDATION_FAILED",
          refusal,
        );
        bodies.push(comparable(body));
        // Whether they lead anything is not asked before the team is one they see.
        const staff = await sendWorkflow(people.deliveryStaff, "POST", WORKFLOWS, { scope: { scopeType: "team", teamId }, name: "Hidden" });
        bodies.push(comparable(await expectApiError(staff, 422, "VALIDATION_FAILED", refusal)));
      }
      expect(new Set(bodies).size).toBe(1);
      for (const scope of [DELIVERY, ORGANIZATION]) {
        await expectApiError(await sendWorkflow(people.deliveryStaff, "POST", WORKFLOWS, { scope, name: "Not mine" }), 403, "FORBIDDEN");
      }
    });
  });

  it("checks the request first", async () => {
    await writesNothing(async () => {
      const send = (body: unknown, key?: null) => sendWorkflow(people.deliveryStaff, "POST", WORKFLOWS, body, { key });
      const hidden = { scope: DESIGN, name: "Name" };
      await expectApiError(await send({ ...hidden, name: " " }), 422, "VALIDATION_FAILED", { fieldErrors: { name: messages } });
      await expectApiError(await send({ ...hidden, extra: 1 }), 422, "VALIDATION_FAILED", { fieldErrors: { extra: messages } });
      await expectApiError(await send(hidden, null), 422, "VALIDATION_FAILED", { fieldErrors: { idempotencyKey: messages } });
      await expectApiError(await send({ ...hidden, scope: { scopeType: "project", projectId: "p" } }), 422, "VALIDATION_FAILED", {
        fieldErrors: { scope: messages },
      });
    });
  });

  it("replays one key, also after the right to lead was lost, and answers the field error once the team is hidden", async () => {
    const body = { scope: DELIVERY, name: "Replayed" };
    const send = (options: { key: string }, name = body.name) =>
      sendWorkflow(people.deliveryDirector, "POST", WORKFLOWS, { ...body, name }, options);
    const options = { key: "workflow-create-replay" };
    const first = await committed(await send(options), 201);
    await saveDraft(people.owner, first.workflow as never, { draftSteps: [draftStep("only")] });
    await writesNothing(async () => {
      const replay = await committed(await send(options), 201);
      expect(replay).toMatchObject({ version: 1, mutationId: first.mutationId, workflow: { id: first.workflow.id, version: 2 } });
      await expectApiError(await send(options, "Other"), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    });
    // As Staff they may not see an unpublished template any more.
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    const lost = { fieldErrors: { scope: [WORKFLOW_SCOPE_NOT_FOUND_MESSAGE] } };
    await writesNothing(async () => expectApiError(await send(options), 422, "VALIDATION_FAILED", lost));
    await publishDraft(people.owner, (await workflowOf(people.owner, first.workflow.id)) as never);
    const asStaff = await committed(await send(options), 201);
    expect(asStaff).toEqual({ ok: true, mutationId: first.mutationId, workflow: await workflowOf(people.deliveryStaff, first.workflow.id) });
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    await writesNothing(async () => expectApiError(await send(options), 422, "VALIDATION_FAILED", lost));
  });

  it("writes nothing when the right goes between check and write", async () => {
    const send = (DB: D1Database) =>
      sendWorkflow(people.deliveryDirector, "POST", WORKFLOWS, { scope: DELIVERY, name: "Too late" }, { DB });
    await expectApiError(await refusedAfter(() => setMemberRole(COORD_USERS.deliveryDirector, "staff"), send), 403, "FORBIDDEN");
    await setMemberRole(COORD_USERS.deliveryDirector, "director");
    const left = await refusedAfter(() => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector), send);
    await expectApiError(left, 422, "VALIDATION_FAILED", { fieldErrors: { scope: [WORKFLOW_SCOPE_NOT_FOUND_MESSAGE] } });
  });
});

describe("saving the draft", () => {
  it("replaces the list of steps as a whole and keeps their keys and their order", async () => {
    const leader = people.deliveryDirector;
    const template = await saveDraft(leader, await createTemplate(leader, DELIVERY, "Order"), {
      draftSteps: [draftStep("a"), draftStep("b"), draftStep("c")],
    });
    const after = await saveDraft(leader, template, { draftSteps: [draftStep("c", { title: "Renamed" }), draftStep("a")] });
    expect(after.draft.steps.map(({ stepKey, title }) => [stepKey, title])).toEqual([["c", "Renamed"], ["a", "Title a"]]);
  });

  it("names the step and the field of every problem in the request", async () => {
    const template = await createTemplate(people.owner, DELIVERY, "Shapes");
    const bad = {
      name: "",
      draftSteps: [
        draftStep("a"),
        { ...draftStep("b", { dueInDays: 366 }), extra: 1 },
        draftStep("c", { title: "x".repeat(121), checklist: [{ key: "k", label: "l".repeat(201) }] }),
        draftStep("d", { linkedDocument: "none" as never, approverRoles: ["cto", "cto"] }),
      ],
      expectedVersion: 1,
    };
    await writesNothing(async () => {
      await expectApiError(await sendWorkflow(people.owner, "PATCH", `${WORKFLOWS}/${template.id}`, bad), 422, "VALIDATION_FAILED", {
        fieldErrors: {
          name: messages,
          "draftSteps.1": messages,
          "draftSteps.1.dueInDays": messages,
          "draftSteps.2.title": messages,
          "draftSteps.2.checklist": messages,
          "draftSteps.3.linkedDocument": messages,
          "draftSteps.3.approverRoles": messages,
        },
      });
      const repeated = { draftSteps: [draftStep("a"), draftStep("a")], expectedVersion: 1 };
      await expectApiError(await sendWorkflow(people.owner, "PATCH", `${WORKFLOWS}/${template.id}`, repeated), 422, "VALIDATION_FAILED", {
        fieldErrors: { draftSteps: ["Use each step key only once."] },
      });
      for (const [body, key, field] of [["{", undefined, "body"], [bad, null, "idempotencyKey"]] as const) {
        await expectApiError(await sendWorkflow(people.owner, "PATCH", `${WORKFLOWS}/${template.id}`, body, { key }), 422, "VALIDATION_FAILED", {
          fieldErrors: { [field]: messages },
        });
      }
      const nothing = await sendWorkflow(people.owner, "PATCH", `${WORKFLOWS}/${template.id}`, { expectedVersion: 1 });
      await expectApiError(nothing, 422, "VALIDATION_FAILED", { fieldErrors: { body: messages } });
    });
  });

  it("writes nothing when nothing changed, after the right and the version", async () => {
    const leader = people.deliveryDirector;
    const template = await publishedTemplate(leader, DELIVERY, "Same");
    const path = `${WORKFLOWS}/${template.id}`;
    const same = { name: "Same", description: "", draftSteps: [draftStep("first")], expectedVersion: template.version };
    await writesNothing(async () => {
      expect(await committed(await sendWorkflow(leader, "PATCH", path, same))).toEqual({
        ok: true,
        workflow: template,
        version: template.version,
        mutationId: null,
      });
      await expectApiError(await sendWorkflow(leader, "PATCH", path, { ...same, expectedVersion: 1 }), 409, "VERSION_CONFLICT");
      await expectApiError(await sendWorkflow(people.deliveryStaff, "PATCH", path, same), 403, "FORBIDDEN");
    });
  });

  it("writes one of two saves sent at once, and the other is a conflict", async () => {
    const template = await createTemplate(people.owner, DELIVERY, "Race");
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all(
        databases.map(({ DB }, index) =>
          sendWorkflow(people.owner, "PATCH", `${WORKFLOWS}/${template.id}`, { name: `Name ${index}`, expectedVersion: 1 }, { DB }),
        ),
      );
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = answers.findIndex(({ status }) => status === 200);
    expect(await workflowOf(people.owner, template.id)).toMatchObject({ version: 2, draft: { name: `Name ${winner}` } });
    expect(written).toEqual(ONE_COMMAND);
  });

  it("never writes a plan made from another version of the draft", async () => {
    // The row moves to version 2 after it was read, and the request already names version 2.
    const template = await createTemplate(people.owner, DELIVERY, "Planned");
    const { DB, fired } = beforeBatch(/"template"\."draft_revision"/, async () => undefined);
    const batch = DB.batch.bind(DB);
    let reads = 0;
    let before: unknown;
    const late = new Proxy(DB, {
      get(target, property) {
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            const result = await batch(statements);
            reads += 1;
            if (reads === 1) {
              await saveDraft(people.owner, template, { draftSteps: [draftStep("kept")] });
              before = await everyRow();
            }
            return result;
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const answer = await sendWorkflow(
      people.owner,
      "PATCH",
      `${WORKFLOWS}/${template.id}`,
      { draftSteps: [draftStep("kept", { title: "Plan of version 1", linkedDocument: "keep" })], expectedVersion: 2 },
      { DB: late },
    );
    expect(fired()).toBe(true);
    await expectApiError(answer, 409, "VERSION_CONFLICT");
    expect(await everyRow()).toEqual(before);
    expect(await workflowOf(people.owner, template.id)).toMatchObject({ version: 2, draft: { steps: [draftStep("kept")] } });
  });
});

describe("publishing", () => {
  it("names every problem of the draft at once, with its step number, and writes nothing", async () => {
    const leader = people.deliveryDirector;
    const template = await saveDraft(leader, await publishedTemplate(leader, DELIVERY, "Problems"), { description: "Changed" });
    // The API saves 30 steps at most, so the 31st is planted.
    const steps = Array.from({ length: WORKFLOW_STEPS_MAX + 1 }, (_, index) => draftStep(`s${index}`));
    steps[3] = draftStep("s3", { instructions: " \n" });
    steps[7] = draftStep("s7", { evidenceRule: "checklist", title: "" });
    await runSql("UPDATE workflow SET draft_steps_json = ? WHERE id = ?", JSON.stringify(steps), template.id);
    await writesNothing(async () => {
      const answer = await sendWorkflow(leader, "POST", command(template.id, "publish"), { expectedVersion: template.version });
      await expectApiError(answer, 422, "VALIDATION_FAILED", {
        fieldErrors: {
          draftSteps: ["Use at most 30 steps."],
          "draftSteps.3.instructions": ["Write the instructions."],
          "draftSteps.7.title": ["Enter a step title."],
          "draftSteps.7.checklist": ["Add at least one checklist item."],
          changeNote: [WORKFLOW_NOTE_MISSING_MESSAGE],
        },
      });
      // Right and version come first.
      const send = (member: typeof leader, expectedVersion: number) =>
        sendWorkflow(member, "POST", command(template.id, "publish"), { expectedVersion });
      await expectApiError(await send(people.deliveryStaff, template.version), 403, "FORBIDDEN");
      await expectApiError(await send(leader, template.version - 1), 409, "VERSION_CONFLICT");
    });
  });

  it("refuses a draft without steps", async () => {
    const template = await createTemplate(people.owner, ORGANIZATION, "Empty");
    await writesNothing(async () =>
      expectApiError(await sendWorkflow(people.owner, "POST", command(template.id, "publish"), { expectedVersion: 1 }), 422, "VALIDATION_FAILED", {
        fieldErrors: { draftSteps: ["Add at least one step."] },
      }),
    );
  });

  it("asks for a note from version 2 only", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Notes");
    const changed = await saveDraft(people.owner, template, { description: "More" });
    await writesNothing(async () =>
      expectApiError(
        await sendWorkflow(people.owner, "POST", command(template.id, "publish"), { expectedVersion: changed.version }),
        422,
        "VALIDATION_FAILED",
        { fieldErrors: { changeNote: [WORKFLOW_NOTE_MISSING_MESSAGE] } },
      ),
    );
    const second = await publishDraft(people.owner, changed, "  Says more ");
    expect(second.versions.map(({ version, changeNote }) => [version, changeNote])).toEqual([[2, "Says more"], [1, null]]);
  });

  it("never changes a row of an older version", async () => {
    const leader = people.deliveryDirector;
    let template = await publishedTemplate(leader, DELIVERY, "Stable", [
      draftStep("a", { checklist: [{ key: "k", label: "Item" }], approverRoles: ["director"] }),
      draftStep("b"),
    ]);
    const first = await versionRows(template.id, 1);
    expect(first.map((rows) => rows.length)).toEqual([1, 2]);
    for (const number of [2, 3]) {
      const draftSteps = [draftStep("b", { title: `Version ${number}` }), draftStep(`new-${number}`)];
      template = await publishDraft(leader, await saveDraft(leader, template, { name: `Stable ${number}`, draftSteps }), `Change ${number}`);
    }
    expect(await versionRows(template.id, 1)).toEqual(first);
    expect(template.versions.map(({ version }) => version)).toEqual([3, 2, 1]);
    const read = await sendWorkflow(people.deliveryStaff, "GET", `${WORKFLOWS}/${template.id}/versions/2`);
    expect(workflowVersionResponseSchema.parse(await read.json()).version).toMatchObject({
      version: 2,
      name: "Stable 2",
      changeNote: "Change 2",
      steps: [{ stepKey: "b", title: "Version 2" }, { stepKey: "new-2" }],
    });
  });

  it("leaves one new version when two people publish at once", async () => {
    const template = await saveDraft(people.owner, await createTemplate(people.owner, DELIVERY, "Twice"), { draftSteps: [draftStep("a")] });
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all(
        [people.owner, people.deliveryDirector].map((member, index) =>
          sendWorkflow(member, "POST", command(template.id, "publish"), { expectedVersion: template.version }, { DB: databases[index]?.DB }),
        ),
      );
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect((await versionRows(template.id, 1)).map((rows) => rows.length)).toEqual([1, 1]);
    expect(await readRows("SELECT version FROM workflow_version")).toEqual([{ version: 1 }]);
    expect(written).toEqual({ ...ONE_COMMAND, workflow_version: 1, workflow_version_step: 1 });
    expect(await workflowOf(people.owner, template.id)).toMatchObject({ version: template.version + 1 });
  });

  it("has nothing to publish while the draft is unchanged, and returns the first result to a retry", async () => {
    const leader = people.deliveryDirector;
    const template = await saveDraft(leader, await createTemplate(leader, DELIVERY, "Again"), { draftSteps: [draftStep("a")] });
    const body = { expectedVersion: template.version };
    const send = (key?: string, sent: object = body, member = leader) =>
      sendWorkflow(member, "POST", command(template.id, "publish"), sent, { key });
    const first = await committed(await send("publish-lost-answer"));
    await writesNothing(async () => {
      expect(await committed(await send("publish-lost-answer"))).toEqual(first);
      await expectApiError(await send("publish-lost-answer", { ...body, changeNote: "Other" }), 409, "IDEMPOTENCY_CONFLICT", {
        reason: "PAYLOAD_MISMATCH",
      });
      const unchanged = { expectedVersion: template.version + 1 };
      await expectApiError(await send(undefined, unchanged), 422, "TRANSITION_REJECTED", { reason: "NOTHING_TO_PUBLISH" });
      await expectApiError(await send(undefined, unchanged, people.deliveryStaff), 403, "FORBIDDEN");
      await expectApiError(await send(), 409, "VERSION_CONFLICT");
    });
    // The retry still answers after the right was lost, in the form that person may see, and not once the team is hidden.
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    expect(await committed(await send("publish-lost-answer"))).toEqual({
      ok: true,
      mutationId: first.mutationId,
      workflow: await workflowOf(people.deliveryStaff, template.id),
    });
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    await expectApiError(await send("publish-lost-answer"), 404, "NOT_FOUND");
  });

  it("saves and publishes thirty steps with every text at its limit and every character escaped", async () => {
    const quotes = (length: number) => '"'.repeat(length);
    const steps = Array.from({ length: WORKFLOW_STEPS_MAX }, (_, index) =>
      draftStep(String(index).padStart(WORKFLOW_KEY_MAX_LENGTH, "k"), {
        title: quotes(WORKFLOW_STEP_TITLE_MAX_LENGTH),
        instructions: quotes(WORKFLOW_INSTRUCTIONS_MAX_LENGTH),
        expectedOutput: quotes(WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH),
        evidenceRule: "external_url",
        approverRoles: ["director", "cto"],
        dueInDays: 365,
        checklist: Array.from({ length: WORKFLOW_CHECKLIST_ITEMS_MAX }, (_item, item) => ({
          key: String(item).padStart(WORKFLOW_KEY_MAX_LENGTH, "i"),
          label: quotes(WORKFLOW_CHECKLIST_LABEL_MAX_LENGTH),
        })),
      }),
    );
    const template = await createTemplate(people.owner, DELIVERY, "Full");
    // The body escapes every character that JSON allows to be escaped.
    const change = { name: quotes(WORKFLOW_NAME_MAX_LENGTH), description: quotes(WORKFLOW_DESCRIPTION_MAX_LENGTH), draftSteps: steps, expectedVersion: 1 };
    const body = JSON.stringify(change).replaceAll('\\"', "\\u0022");
    const draft = await saved(await sendWorkflow(people.owner, "PATCH", `${WORKFLOWS}/${template.id}`, body));
    expect(draft.draft.steps).toEqual(steps);
    const published = await publishDraft(people.owner, draft);
    expect(published.published).toMatchObject({ stepCount: WORKFLOW_STEPS_MAX, name: change.name, description: change.description, steps });
  });
});

describe("archiving", () => {
  it("refuses every other command on an archived template, and to open one that is open", async () => {
    const leader = people.deliveryDirector;
    const before = epochMsToInstant(Date.now());
    const published = await publishedTemplate(leader, DELIVERY, "Closed");
    const open = await saveDraft(leader, published, { description: "Unpublished" });
    const send = (method: "POST" | "PATCH", path: string, body: object) => sendWorkflow(leader, method, path, body);
    await writesNothing(async () =>
      expectApiError(await send("POST", command(open.id, "unarchive"), { expectedVersion: open.version }), 422, "TRANSITION_REJECTED", {
        reason: "WORKFLOW_NOT_ARCHIVED",
      }),
    );
    const archived = await archiveTemplate(leader, open);
    expect(archived).toMatchObject({ allowedActions: { edit: false, publish: false, archive: false, unarchive: true, start: false } });
    expect((archived.archivedAt ?? "") >= before).toBe(true);
    expect(await readRows("SELECT archived_by_user_id AS who FROM workflow WHERE id = ?", open.id)).toEqual([{ who: leader.userId }]);
    const expectedVersion = archived.version;
    await writesNothing(async () => {
      const refusal = { reason: "WORKFLOW_ARCHIVED" };
      await expectApiError(await send("PATCH", `${WORKFLOWS}/${open.id}`, { name: "New", expectedVersion }), 422, "TRANSITION_REJECTED", refusal);
      await expectApiError(await send("PATCH", `${WORKFLOWS}/${open.id}`, { name: "Closed", expectedVersion }), 422, "TRANSITION_REJECTED", refusal);
      // Without its note: the state comes before the field.
      await expectApiError(await send("POST", command(open.id, "publish"), { expectedVersion }), 422, "TRANSITION_REJECTED", refusal);
      await expectApiError(await send("POST", command(open.id, "archive"), { expectedVersion }), 422, "TRANSITION_REJECTED", refusal);
      await expectApiError(await send("POST", command(open.id, "archive"), { expectedVersion: 1 }), 409, "VERSION_CONFLICT");
      await expectApiError(
        await sendWorkflow(people.deliveryStaff, "POST", command(open.id, "unarchive"), { expectedVersion }),
        403,
        "FORBIDDEN",
      );
    });
    const again = await saved(await send("POST", command(open.id, "unarchive"), { expectedVersion }));
    expect(again).toMatchObject({ archivedAt: null, allowedActions: { edit: true, publish: true, archive: true, unarchive: false, start: true } });
  });

  it("writes nothing when the template is archived between check and write", async () => {
    const template = await createTemplate(people.owner, DELIVERY, "Late");
    const answer = await refusedAfter(
      () => runSql("UPDATE workflow SET archived_at = '2026-12-01T00:00:00Z', archived_by_user_id = ? WHERE id = ?", people.owner.userId, template.id),
      (DB) => sendWorkflow(people.owner, "PATCH", `${WORKFLOWS}/${template.id}`, { name: "New", expectedVersion: 1 }, { DB }),
    );
    await expectApiError(answer, 422, "TRANSITION_REJECTED", { reason: "WORKFLOW_ARCHIVED" });
  });
});

describe("a lost answer", () => {
  it("is given again by saving, archiving and unarchiving, whatever happened since, and the key fits no other request", async () => {
    const leader = people.deliveryDirector;
    let template = await publishedTemplate(leader, DELIVERY, "Retried");
    const url = `${WORKFLOWS}/${template.id}`;
    const sent: { method: "PATCH" | "POST"; path: string; change: object; body: object; key: string; version: number; mutationId: string | null }[] = [];
    const repeat = ({ method, path, body, key }: (typeof sent)[number], other: object = body) => sendWorkflow(leader, method, path, other, { key });
    for (const [method, path, change] of [
      ["PATCH", url, { description: "A" }],
      ["POST", command(template.id, "archive"), {}],
      ["POST", command(template.id, "unarchive"), {}],
    ] as const) {
      const request = { method, path, change, body: { ...change, expectedVersion: template.version }, key: `retry-${crypto.randomUUID()}` };
      const first = await committed(await sendWorkflow(leader, method, path, request.body, request));
      template = first.workflow as typeof template;
      sent.push({ ...request, version: template.version, mutationId: first.mutationId });
      // Also right after archiving, when the state would refuse the save and a second archiving.
      await writesNothing(async () => {
        for (const request of sent) {
          expect(await committed(await repeat(request))).toEqual({
            ok: true,
            workflow: template,
            version: request.version,
            mutationId: request.mutationId,
          });
          // For the save this body asks for what is stored already.
          const other = { ...request.change, expectedVersion: template.version };
          await expectApiError(await repeat(request, other), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
        }
      });
    }
    await writesNothing(async () => {
      for (const [method, path, body] of commands(template.id, template.version)) {
        await expectApiError(await sendWorkflow(leader, method, path, body, { key: null }), 422, "VALIDATION_FAILED", {
          fieldErrors: { idempotencyKey: messages },
        });
      }
    });
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    const workflow = await workflowOf(people.deliveryStaff, template.id);
    await writesNothing(async () => {
      for (const request of sent) {
        expect(await committed(await repeat(request))).toEqual({ ok: true, workflow, mutationId: request.mutationId });
      }
    });
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    await writesNothing(async () => {
      for (const request of sent) await expectApiError(await repeat(request), 404, "NOT_FOUND");
    });
  });
});

describe("somebody who does not lead the scope", () => {
  it("gets the 404 of an absent id for an unpublished team template, and Staff 403 once it is published", async () => {
    const draft = await saveDraft(people.deliveryDirector, await createTemplate(people.deliveryDirector, DELIVERY, "Private"), {
      draftSteps: [draftStep("a")],
    });
    const strangers = [people.designCto, people.deliveryStaff, people.opsStaff];
    const bodies = new Set<string>();
    await writesNothing(async () => {
      for (const member of strangers) {
        for (const id of [draft.id, "absent-workflow", "x".repeat(200)]) {
          for (const [method, path, body] of commands(id, draft.version)) {
            bodies.add(comparable(await expectApiError(await sendWorkflow(member, method, path, body), 404, "NOT_FOUND")));
          }
          for (const path of [`${WORKFLOWS}/${id}`, `${WORKFLOWS}/${id}/versions/1`]) {
            bodies.add(comparable(await expectApiError(await sendWorkflow(member, "GET", path), 404, "NOT_FOUND")));
          }
        }
      }
    });
    expect(bodies.size).toBe(1);

    const published = await publishDraft(people.deliveryDirector, draft);
    await writesNothing(async () => {
      // A guessed version tells them nothing.
      for (const version of [published.version, 1]) {
        for (const [method, path, body] of commands(published.id, version)) {
          await expectApiError(await sendWorkflow(people.deliveryStaff, method, path, body), 403, "FORBIDDEN");
          await expectApiError(await sendWorkflow(people.designCto, method, path, body), 404, "NOT_FOUND");
        }
      }
    });
  });

  it("gets the same for a template of the organization: 404 until it is published, then 403, also once it is archived", async () => {
    const { deliveryStaff } = people;
    const draft = await saveDraft(people.owner, await createTemplate(people.owner, ORGANIZATION, "Company"), { draftSteps: [draftStep("a")] });
    await writesNothing(async () => {
      const bodies = new Set<string>();
      for (const id of [draft.id, "absent-workflow"]) {
        for (const [method, path, body] of [...commands(id, draft.version), ["GET", `${WORKFLOWS}/${id}`, undefined] as const]) {
          bodies.add(comparable(await expectApiError(await sendWorkflow(deliveryStaff, method, path, body), 404, "NOT_FOUND")));
        }
      }
      expect(bodies.size).toBe(1);
    });
    const published = await publishDraft(people.owner, draft);
    const refused = async ({ id, version: current }: typeof draft) =>
      writesNothing(async () => {
        for (const version of [current, 1]) {
          for (const [method, path, body] of commands(id, version)) {
            await expectApiError(await sendWorkflow(deliveryStaff, method, path, body), 403, "FORBIDDEN");
          }
        }
      });
    await refused(published);
    await refused(await archiveTemplate(people.owner, published));
  });

  it("writes nothing when the right or the team is lost between check and write", async () => {
    const leader = people.deliveryDirector;
    const published = await publishedTemplate(leader, DELIVERY, "Demoted");
    const open = await saveDraft(leader, published, { description: "To publish" });
    const refuseBoth = async ([method, path, body]: ReturnType<typeof commands>[number]) => {
      const send = (DB: D1Database) => sendWorkflow(leader, method, path, body, { DB });
      await expectApiError(await refusedAfter(() => setMemberRole(COORD_USERS.deliveryDirector, "staff"), send), 403, "FORBIDDEN");
      await setMemberRole(COORD_USERS.deliveryDirector, "director");
      const left = await refusedAfter(() => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector), send);
      await expectApiError(left, 404, "NOT_FOUND");
      await runSql("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    };
    const [save, publish, archive] = commands(open.id, open.version);
    for (const request of [save, publish, archive]) await refuseBoth(request);
    const archived = await archiveTemplate(leader, open);
    await refuseBoth(commands(archived.id, archived.version)[3]);
  });
});
