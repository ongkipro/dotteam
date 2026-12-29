import type { WorkflowRunDetail } from "@dotteam/shared/contracts/workflow-runs";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  setMemberStatus,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import {
  DELIVERY,
  DESIGN,
  ORGANIZATION,
  comparable,
  draftStep,
  insertDocument,
  publishDraft,
  publishedTemplate,
  runSql,
  saveDraft,
  setupWorkflowFixture,
  switchKnowledge,
} from "../helpers/workflow-fixture";
import { RUNS, SHARED, act, eventsOf, requestOf, resetRunRows, runOf, sendRequest, sendRun, start } from "../helpers/workflow-run-fixture";

// TASK-140 (AC-10, `KP-R1`, `KP-R3`, DEC-040, DEC-041): what each reader gets
// of a run, its steps, its linked documents and its history.

const messages = [expect.any(String)] as string[];
let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(resetRunRows);

const raw = async (member: CoordinationApiMember, path: string): Promise<string> => {
  const response = await sendRun(member, "GET", path);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return text;
};

describe("a run", () => {
  it("is the same for every reader of its scope, apart from the template and the actions, and 404 for others", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Delivery way", [draftStep("one", { instructions: "Pinned text" }), draftStep("two")]);
    const run = await start(people.deliveryStaff, template, SHARED);
    const seen = async (member: CoordinationApiMember) => {
      const { workflow, newerVersion, allowedActions, steps, ...rest } = await runOf(member, run.id);
      return { workflow, newerVersion, allowedActions, rest, texts: steps.map((step) => ({ ...step, allowedActions: null })) };
    };
    await publishDraft(people.owner, await saveDraft(people.owner, template, { description: "Two" }), "Two");
    const own = await seen(people.deliveryStaff);
    expect(own).toMatchObject({ workflow: { id: template.id, version: 1 }, newerVersion: 2 });
    expect(own.texts[0]?.instructions).toBe("Pinned text");
    for (const member of [people.owner, people.deliveryDirector, people.dualStaff, people.designCto, people.designStaff]) {
      const other = await seen(member);
      expect([other.rest, other.texts]).toEqual([own.rest, own.texts]);
      const readsTemplate = member !== people.designCto && member !== people.designStaff;
      expect(other.workflow).toEqual({ id: readsTemplate ? template.id : null, name: "Delivery way", version: 1 });
      expect(other.newerVersion).toBe(readsTemplate ? 2 : null);
      // Moving to a new version needs both: leading the project and reading the template.
      expect(other.allowedActions.migrate.allowed).toBe(member === people.owner || member === people.deliveryDirector);
    }
    expect(await raw(people.designCto, `${RUNS}/${run.id}`)).not.toContain(template.id);

    const texts = new Set<string>();
    for (const id of [run.id, "absent-run", encodeURIComponent("\u{1f600}".repeat(200))]) {
      for (const path of [`${RUNS}/${id}`, `${RUNS}/${id}/events`]) {
        texts.add(comparable(await expectApiError(await sendRun(people.opsStaff, "GET", path), 404, "NOT_FOUND")));
      }
    }
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
    texts.add(comparable(await expectApiError(await sendRun(people.deliveryStaff, "GET", `${RUNS}/${run.id}`), 404, "NOT_FOUND")));
    expect(texts.size).toBe(1);
  });

  it("says who cannot act any more, only while somebody else can still be named", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Reassign", [draftStep("one"), draftStep("two"), draftStep("three")]);
    const run = await start(people.owner, template, SHARED, {
      ownerUserId: people.dualStaff.userId,
      people: [{ stepKey: "one", userId: people.deliveryStaff.userId }, { stepKey: "three", userId: people.deliveryStaff.userId }],
    });
    const marks = async () => {
      const { needsReassignment, steps } = await runOf(people.owner, run.id);
      return [needsReassignment, ...steps.map((step) => step.needsReassignment)];
    };
    expect(await marks()).toEqual([false, false, false, false]);
    await setMemberStatus(COORD_USERS.dualStaff, "suspended");
    expect(await marks()).toEqual([true, false, true, false]);
    // In a closed project nobody can be named.
    for (const closed of ["lifecycle = 'completed'", "lifecycle = 'canceled'", "archived_at = created_at, archived_by_user_id = owner_user_id"]) {
      await runSql(`UPDATE project SET ${closed} WHERE id = ?`, SHARED.projectId);
      expect(await marks(), closed).toEqual([false, false, false, false]);
      await runSql("UPDATE project SET lifecycle = 'active', archived_at = NULL, archived_by_user_id = NULL WHERE id = ?", SHARED.projectId);
    }
    expect(await marks()).toEqual([true, false, true, false]);
    await setMemberStatus(COORD_USERS.dualStaff, "active");
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
    expect(await marks()).toEqual([false, true, false, true]);
    await act(people.owner, run, "complete");
    expect(await marks()).toEqual([false, false, false, true]);
    await runSql("UPDATE workflow_run SET status = 'canceled', finished_at = created_at WHERE id = ?", run.id);
    expect(await marks()).toEqual([false, false, false, false]);
  });

  it("shows a step that an earlier move set aside, beside the counted ones", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Moved", [draftStep("old"), draftStep("kept")]);
    const run = await start(people.deliveryStaff, template, DELIVERY);
    await publishDraft(people.owner, await saveDraft(people.owner, template, { draftSteps: [draftStep("kept", { title: "New text" })] }), "Shorter");
    // What a move (TASK-208) leaves: `old` finished before it, the open `kept` superseded, and a new row for it.
    const [old, kept] = run.steps;
    await env.DB.batch([
      env.DB.prepare("UPDATE workflow_run_step SET status = 'completed', finished_at = created_at, finished_by_user_id = assignee_user_id WHERE id = ?").bind(old?.id),
      env.DB.prepare("UPDATE workflow_run_step SET status = 'superseded' WHERE id = ?").bind(kept?.id),
      env.DB.prepare("UPDATE workflow_run SET pinned_version = 2 WHERE id = ?").bind(run.id),
      env.DB
        .prepare(
          `INSERT INTO workflow_run_step (id, run_id, version_step_id, step_key, position, status, assignee_user_id, activated_at)
           SELECT 'moved-step', ?, id, step_key, position, 'active', ?, '2026-12-28T00:00:00Z' FROM workflow_version_step WHERE workflow_id = ? AND version = 2`,
        )
        .bind(run.id, people.deliveryStaff.userId, template.id),
    ]);
    const moved = await runOf(people.deliveryStaff, run.id);
    expect(moved).toMatchObject({ stepCount: 1, workflow: { version: 2 }, newerVersion: null });
    expect(moved.steps.map(({ id, title, status, setAside }) => [id, title, status, setAside])).toEqual([
      [old?.id, "Title old", "completed", true],
      ["moved-step", "New text", "active", false],
      [kept?.id, "Title kept", "superseded", true],
    ]);
  });

  it("tells a listed leader who submitted that somebody else decides", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Decide", [draftStep("one", { approverRoles: ["director", "cto"] })]);
    const run = await start(people.deliveryDirector, template, SHARED);
    const approve = async (member: CoordinationApiMember) => (await runOf(member, run.id)).steps[0]?.allowedActions.approve;
    expect(await approve(people.deliveryDirector)).toEqual({ allowed: false, reason: "STEP_ACTION_NOT_ALLOWED" });
    await act(people.deliveryDirector, run, "submit");
    expect(await approve(people.deliveryDirector)).toEqual({ allowed: false, reason: "STEP_SUBMITTED_BY_READER" });
    expect(await approve(people.designCto)).toEqual({ allowed: true, reason: null });
    expect(await approve(people.owner)).toEqual({ allowed: true, reason: null });
    expect(await approve(people.dualStaff)).toEqual({ allowed: false, reason: null });
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    expect(await approve(people.deliveryDirector)).toEqual({ allowed: false, reason: null });
  });

  it("lets a leader decide whose role is listed, and the owner always, also on their own step", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Listed", [draftStep("one", { approverRoles: ["director"] })]);
    const run = await act(people.owner, await start(people.owner, template, SHARED), "submit");
    const approve = async (member: CoordinationApiMember) => (await runOf(member, run.id)).steps[0]?.allowedActions.approve;
    expect(run.steps[0]?.submittedBy?.id).toBe(people.owner.userId);
    expect(await approve(people.owner)).toEqual({ allowed: true, reason: null });
    expect(await approve(people.deliveryDirector)).toEqual({ allowed: true, reason: null });
    expect(await approve(people.designCto)).toEqual({ allowed: false, reason: null });
  });
});

describe("the document a step links", () => {
  const SECRET = { id: "secret-guide", title: "Secret guide" };
  let run: WorkflowRunDetail;
  beforeEach(async () => {
    await insertDocument(people.owner.userId, SECRET.id, SECRET.title, DESIGN);
    const steps = [draftStep("linked", { linkedDocument: { documentId: SECRET.id } }), draftStep("plain")];
    run = await start(people.owner, await publishedTemplate(people.owner, ORGANIZATION, "Linked", steps), SHARED);
  });
  const reads = async (member: CoordinationApiMember) => raw(member, `${RUNS}/${run.id}`);

  it("shows neither its id nor its title to a reader who cannot open it, in a read or the answer of a command", async () => {
    expect((await runOf(people.designStaff, run.id)).steps.map(({ linkedDocument }) => linkedDocument)).toEqual([
      { state: "readable", documentId: SECRET.id, title: SECRET.title },
      null,
    ]);
    const answer = await (await sendRequest(people.deliveryDirector, requestOf("rename", run))).text();
    for (const text of [await reads(people.deliveryStaff), await reads(people.deliveryDirector), answer]) {
      expect(text).toContain(`"linkedDocument":{"state":"restricted"}`);
      expect(text).not.toMatch(/secret.guide/i);
    }
  });

  it("shows an organization draft and an unpublished title to its draft readers only", async () => {
    await insertDocument(people.owner.userId, "company-draft", "Hidden draft", ORGANIZATION);
    await insertDocument(people.owner.userId, "company-guide", "Working title", ORGANIZATION, "Public title");
    const steps = [draftStep("one", { linkedDocument: { documentId: "company-draft" } }), draftStep("two", { linkedDocument: { documentId: "company-guide" } })];
    run = await start(people.owner, await publishedTemplate(people.owner, ORGANIZATION, "Company", steps), SHARED);
    const links = async (member: CoordinationApiMember) => (await runOf(member, run.id)).steps.map(({ linkedDocument }) => linkedDocument);
    expect(await links(people.deliveryDirector)).toEqual([
      { state: "readable", documentId: "company-draft", title: "Hidden draft" },
      { state: "readable", documentId: "company-guide", title: "Working title" },
    ]);
    expect(await links(people.deliveryStaff)).toEqual([{ state: "restricted" }, { state: "readable", documentId: "company-guide", title: "Public title" }]);
    const { method, path, body } = requestOf("complete", run);
    const refusal = await (await sendRequest(people.deliveryStaff, { method, path, body })).text();
    const history = await raw(people.deliveryStaff, `${RUNS}/${run.id}/events`);
    run = await act(people.owner, run, "changeOwner", {}, people.deliveryStaff.userId);
    const answer = await (await sendRequest(people.deliveryStaff, requestOf("rename", run))).text();
    expect(answer).toContain(`"linkedDocument":{"state":"restricted"}`);
    for (const text of [await reads(people.deliveryStaff), history, refusal, answer]) {
      expect(text).not.toMatch(/company-draft|Hidden draft|Working title/);
    }
  });

  it("is restricted for everybody while knowledge is off", async () => {
    await switchKnowledge(0);
    for (const member of [people.owner, people.designCto]) {
      expect(await reads(member)).toContain(`"linkedDocument":{"state":"restricted"}`);
      expect(await reads(member)).not.toMatch(/secret.guide/i);
    }
    await switchKnowledge(1);
    expect(await reads(people.owner)).toContain(SECRET.title);
  });
});

describe("the history", () => {
  const begin = async () => start(people.deliveryStaff, await publishedTemplate(people.owner, DELIVERY, "History", [draftStep("one"), draftStep("two")]), DELIVERY);

  it("comes newest first in pages, also when all events are of one second, without one lost or doubled", async () => {
    let run = await begin();
    for (let index = 0; index < 3; index += 1) run = await act(people.deliveryStaff, run, "addEvidence");
    run = await act(people.deliveryStaff, run, "complete");
    await runSql("UPDATE workflow_run_event SET created_at = '2026-12-28T01:00:00Z'");
    const all = (await eventsOf(people.deliveryStaff, run.id)).items;
    expect(all.map(({ kind }) => kind)).toEqual(["step_completed", "step_evidence_added", "step_evidence_added", "step_evidence_added", "run_started"]);
    expect(all[0]).toEqual({
      id: expect.any(String) as string,
      kind: "step_completed",
      actor: { id: people.deliveryStaff.userId, name: people.deliveryStaff.name },
      step: { id: run.steps[0]?.id, title: "Title one" },
      reason: null,
      fromVersion: null,
      toVersion: null,
      createdAt: "2026-12-28T01:00:00Z",
    });
    const paged: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await eventsOf(people.deliveryStaff, run.id, `?limit=2${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      paged.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
      pages += 1;
      // A newer event does not move the pages behind it.
      if (pages === 1) await act(people.deliveryStaff, await runOf(people.deliveryStaff, run.id), "addEvidence");
    } while (cursor !== null);
    expect(pages).toBe(3);
    expect(paged).toEqual(all.map(({ id }) => id));
  });

  it("takes a cursor only for its own run and reader, and no unknown field", async () => {
    const run = await act(people.deliveryStaff, await begin(), "addEvidence");
    const other = await act(people.deliveryStaff, await begin(), "addEvidence");
    const { nextCursor } = await eventsOf(people.deliveryStaff, run.id, "?limit=1");
    const cursor = encodeURIComponent(nextCursor ?? "");
    const read = (member: CoordinationApiMember, id: string, query: string) => sendRun(member, "GET", `${RUNS}/${id}/events${query}`);
    expect((await read(people.deliveryStaff, run.id, `?cursor=${cursor}`)).status).toBe(200);
    for (const answer of [await read(people.deliveryStaff, other.id, `?cursor=${cursor}`), await read(people.dualStaff, run.id, `?cursor=${cursor}`)]) {
      await expectApiError(answer, 422, "VALIDATION_FAILED", { fieldErrors: { cursor: messages } });
    }
    for (const [query, field] of [["?kind=run_started", "kind"], ["?limit=0", "limit"], ["?cursor=x", "cursor"]] as const) {
      await expectApiError(await read(people.deliveryStaff, run.id, query), 422, "VALIDATION_FAILED", { fieldErrors: { [field]: messages } });
    }
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
    await expectApiError(await read(people.deliveryStaff, run.id, `?cursor=${cursor}`), 404, "NOT_FOUND");
  });
});
