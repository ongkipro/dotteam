import { addCalendarDays, toWibCalendarDate } from "@dotteam/shared";
import type { WorkflowRunDetail } from "@dotteam/shared/contracts/workflow-runs";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RUN_PERSON_NOT_ELIGIBLE_MESSAGE } from "../../src/lib/workflows/run-commands";
import { expectApiError } from "../helpers/api-envelope";
import { writeTogether } from "../helpers/conversation-race";
import {
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  setMemberStatus,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { insertStatement, readRows } from "../helpers/db-process-rows";
import {
  DELIVERY,
  ORGANIZATION,
  comparable,
  draftStep,
  publishedTemplate,
  refusedAfter,
  rowsWritten,
  runSql,
  setupWorkflowFixture,
  writesNothing,
} from "../helpers/workflow-fixture";
import {
  ONE_COMMAND,
  RUNS,
  SHARED,
  act,
  alertsOf,
  beforeWrites,
  currentStep,
  done,
  eventsOf,
  ran,
  requestOf,
  resetRunRows,
  runOf,
  sendRequest,
  sendRun,
  start,
  stepRowsOf,
  type FlowCommandName,
  type RunScope,
} from "../helpers/workflow-run-fixture";

// TASK-207 (FR-08, AC-10, AC-INT-04, DEC-023, DEC-028): deciding, returning,
// failing, retrying and skipping a step, pausing, resuming and canceling a run,
// and a new person for a step. Who may send each command in which state is in
// `workflow-run-flow-api-rights.test.ts`.

let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(resetRunRows);

type Role = "director" | "cto";
type Step = NonNullable<Parameters<typeof draftStep>[1]>;
/** A run of `deliveryStaff`, whose first step has these fields and belongs to `person`. */
const running = async (first: Step = {}, { scope = SHARED, person = people.deliveryStaff, second = {} }: { scope?: RunScope; person?: CoordinationApiMember; second?: Step } = {}) =>
  start(
    people.owner,
    await publishedTemplate(people.owner, ORGANIZATION, `Flow ${crypto.randomUUID()}`, [draftStep("one", first), draftStep("two", { dueInDays: 1, ...second })]),
    scope,
    { ownerUserId: people.deliveryStaff.userId, people: [{ stepKey: "one", userId: person.userId }] },
  );
const submittedBy = async (member: CoordinationApiMember, approverRoles: Role[], scope: RunScope = SHARED) =>
  act(member, await running({ approverRoles }, { scope }), "submit");
const send = (member: CoordinationApiMember, run: WorkflowRunDetail, name: FlowCommandName, DB?: D1Database) =>
  sendRequest(member, requestOf(name, run, people.dualStaff.userId), { DB });
const statusesOf = ({ steps }: WorkflowRunDetail) => steps.map(({ status }) => status);
const runState = async (runId: string) =>
  (await readRows<{ version: number; state_version: number }>("SELECT version, state_version FROM workflow_run WHERE id = ?", runId)).map((row) => [row.version, row.state_version])[0];
const stepStates = async (runId: string) => (await stepRowsOf(runId)).map((row) => [row.version, row.state_version]);
const today = () => toWibCalendarDate(new Date().toISOString());

describe("a decision", () => {
  it("is never the submitter's, asks for a listed role, and is always the owner's", async () => {
    const { deliveryDirector, designCto, owner } = people;
    const refused = (member: CoordinationApiMember, run: WorkflowRunDetail) =>
      writesNothing(async () => {
        for (const name of ["approve", "return"] as const) await expectApiError(await send(member, run, name), 403, "FORBIDDEN");
      });
    const both = await submittedBy(deliveryDirector, ["director", "cto"]);
    await refused(deliveryDirector, both);
    expect((await runOf(deliveryDirector, both.id)).steps[0]?.allowedActions.approve).toEqual({ allowed: false, reason: "STEP_SUBMITTED_BY_READER" });
    expect((await act(designCto, both, "approve")).steps[0]).toMatchObject({ status: "completed", approvedBy: { id: designCto.userId } });

    const directorsOnly = await submittedBy(people.deliveryStaff, ["director"]);
    await refused(designCto, directorsOnly);
    const onlyCto = await submittedBy(designCto, ["cto"]);
    await refused(designCto, onlyCto);
    await refused(deliveryDirector, onlyCto);
    expect((await act(owner, onlyCto, "approve")).steps[0]).toMatchObject({ approvedBy: { id: owner.userId }, submittedBy: { id: designCto.userId } });
    // Not listed, and even on their own submission.
    const own = await submittedBy(owner, ["cto"]);
    expect((await act(owner, own, "approve")).steps[0]?.status).toBe("completed");
  });

  it("approves the step with one event and starts the next one", async () => {
    const { deliveryDirector, deliveryStaff } = people;
    const run = await submittedBy(deliveryStaff, ["director"]);
    let after = run;
    const written = await rowsWritten(async () => {
      after = await act(deliveryDirector, run, "approve");
    });
    expect(written).toEqual({ ...ONE_COMMAND, workflow_run_step: 0, notification: 1, audit_event: 3, outbox_event: 3 });
    expect(after.steps).toMatchObject([
      { status: "completed", submittedBy: { id: deliveryStaff.userId }, finishedBy: { id: deliveryDirector.userId }, approvedBy: { id: deliveryDirector.userId } },
      { status: "active", dueOn: addCalendarDays(today(), 1), activatedAt: expect.any(String) as string },
    ]);
    expect(await stepStates(run.id)).toEqual([[3, 3], [2, 2]]);
    expect((await alertsOf(run.id)).at(-1)).toEqual([deliveryStaff.userId, "workflow_step_assigned", run.steps[1]?.id, 2]);
    expect((await eventsOf(deliveryStaff, run.id)).items[0]).toMatchObject({ kind: "step_approved", actor: { id: deliveryDirector.userId }, step: { id: run.steps[0]?.id }, reason: null });
  });

  it("ends the run with the last step", async () => {
    const run = await act(people.deliveryStaff, await running({ approverRoles: ["director"] }, { second: { approverRoles: ["cto"] } }), "submit");
    const last = await act(people.deliveryStaff, await act(people.deliveryDirector, run, "approve"), "submit");
    const after = await act(people.designCto, last, "approve");
    expect(after).toMatchObject({ status: "completed", finishedAt: expect.any(String) as string });
    expect(statusesOf(after)).toEqual(["completed", "completed"]);
    expect(await runState(run.id)).toEqual([after.version, after.version]);
  });

  it("returns the step with its attempt, proof, ticks and due date, and asks for approval again", async () => {
    const { deliveryDirector, deliveryStaff, dualStaff } = people;
    const checklist = [{ key: "a", label: "First" }];
    let run = await running({ approverRoles: ["director", "cto"], evidenceRule: "external_url", checklist, dueInDays: 4 }, { person: dualStaff });
    run = await act(dualStaff, await act(dualStaff, run, "addEvidence"), "check");
    const before = currentStep(run);
    const { attempt, assignee, activatedAt, dueOn, evidence, checks } = before;
    run = await act(deliveryStaff, run, "submit");
    run = await act(deliveryDirector, run, "return");
    expect(run.steps[0]).toMatchObject({ status: "active", attempt, assignee, activatedAt, dueOn, evidence, checks, submittedBy: null, submittedAt: null });
    expect((await alertsOf(run.id)).at(-1)).toEqual([dualStaff.userId, "workflow_step_returned", before.id, 5]);
    expect((await stepStates(run.id))[0]).toEqual([5, 5]);
    expect((await eventsOf(deliveryStaff, run.id)).items[0]).toMatchObject({ kind: "step_returned", reason: "Private reason" });
    // Everything is still there, so it can be submitted as it is.
    run = await act(dualStaff, run, "submit");
    expect(run.steps[0]).toMatchObject({ status: "in_review", submittedBy: { id: dualStaff.userId } });
    expect((await act(deliveryDirector, run, "approve")).steps[0]?.status).toBe("completed");
  });

  it("tells nobody what they returned to themselves, and leaves a step with its person", async () => {
    const { deliveryDirector, deliveryStaff, dualStaff } = people;
    const own = await act(deliveryStaff, await running({ approverRoles: ["director"] }, { person: deliveryDirector }), "submit");
    const alerts = await alertsOf(own.id);
    await act(deliveryDirector, own, "return");
    expect(await alertsOf(own.id)).toEqual(alerts);
    const gone = await act(deliveryStaff, await running({ approverRoles: ["director"] }, { person: dualStaff }), "submit");
    await setMemberStatus(COORD_USERS.dualStaff, "suspended");
    expect((await act(deliveryDirector, gone, "return")).steps[0]).toMatchObject({ assignee: { id: dualStaff.userId }, needsReassignment: true });
  });

  it("is not written for an approver who is demoted after the check", async () => {
    const run = await submittedBy(people.deliveryStaff, ["director"]);
    for (const name of ["approve", "return"] as const) {
      await setMemberRole(COORD_USERS.deliveryDirector, "director");
      // A leader still, but no longer one of the listed.
      const demoted = await refusedAfter(() => setMemberRole(COORD_USERS.deliveryDirector, "cto"), (DB) => send(people.deliveryDirector, run, name, DB));
      await expectApiError(demoted, 403, "FORBIDDEN");
    }
  });

  it("is one of approve and return when both are sent at once", async () => {
    const run = await submittedBy(people.deliveryStaff, ["director", "cto"]);
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all([
        send(people.deliveryDirector, run, "approve", databases[0]?.DB),
        send(people.designCto, run, "return", databases[1]?.DB),
      ]);
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const approved = answers[0]?.status === 200;
    const rows = approved ? 3 : 2;
    expect(written).toEqual({ ...ONE_COMMAND, workflow_run_step: 0, notification: 1, audit_event: rows, outbox_event: rows });
    const after = await runOf(people.owner, run.id);
    expect(statusesOf(after)).toEqual(approved ? ["completed", "active"] : ["active", "pending"]);
    expect((await eventsOf(people.owner, run.id)).items.map(({ kind }) => kind)).toEqual([approved ? "step_approved" : "step_returned", "step_submitted", "run_started"]);
  });
});

describe("review alerts", () => {
  const reviewers = async (runId: string) => (await alertsOf(runId)).filter(([, kind]) => kind === "workflow_step_review_requested").map(([recipient]) => recipient);

  it("go to the listed leaders without the submitter, each time, then to the owner, then to nobody", async () => {
    const { deliveryDirector, deliveryStaff, designCto, owner } = people;
    let run = await submittedBy(deliveryDirector, ["director", "cto"]);
    expect(await reviewers(run.id)).toEqual([designCto.userId]);
    run = await act(designCto, run, "return");
    await act(deliveryStaff, run, "submit");
    expect(await reviewers(run.id)).toEqual([designCto.userId, deliveryDirector.userId, designCto.userId]);
    expect(await reviewers((await submittedBy(designCto, ["cto"])).id)).toEqual([owner.userId]);
    // Nobody with a listed role leads this scope.
    expect(await reviewers((await submittedBy(deliveryStaff, ["cto"], DELIVERY)).id)).toEqual([owner.userId]);
    expect(await reviewers((await submittedBy(owner, ["cto"], DELIVERY)).id)).toEqual([]);
  });

  it("go to ten people at most, by name", async () => {
    const ids = Array.from({ length: 11 }, (_, index) => `flow-leader-${String(index).padStart(2, "0")}`);
    await env.DB.batch(
      ids.flatMap((id) => [
        insertStatement("user", { id, name: `A ${99 - Number(id.slice(-2))}`, email: `${id}@example.test` }),
        insertStatement("member", { id: `member-${id}`, user_id: id, role: "director", status: "active" }),
      ]),
    );
    try {
      expect(await reviewers((await submittedBy(people.owner, ["director"], ORGANIZATION)).id)).toEqual([...ids].reverse().slice(0, 10));
    } finally {
      await resetRunRows();
      await env.DB.batch([
        env.DB.prepare("DELETE FROM member WHERE user_id GLOB 'flow-leader-*'"),
        env.DB.prepare("DELETE FROM user WHERE id GLOB 'flow-leader-*'"),
      ]);
    }
  });
});

describe("skipping", () => {
  it("is not for the leader who is the person of a step with approval, nor for an unlisted one", async () => {
    const { deliveryDirector, designCto, owner } = people;
    const gated = await running({ approverRoles: ["director"] }, { person: deliveryDirector });
    await writesNothing(async () => {
      for (const member of [deliveryDirector, designCto]) await expectApiError(await send(member, gated, "skip"), 403, "FORBIDDEN");
    });
    // The person changes, so the same leader may.
    const passed = await act(owner, gated, "changePerson", {}, people.dualStaff.userId);
    expect((await act(deliveryDirector, passed, "skip")).steps[0]?.status).toBe("skipped");
    // Without approval the person may be the leader who skips.
    expect((await act(deliveryDirector, await running({}, { person: deliveryDirector }), "skip")).steps[0]?.status).toBe("skipped");
    expect((await act(owner, await running({ approverRoles: ["cto"] }, { person: owner }), "skip")).steps[0]?.status).toBe("skipped");
  });

  it("needs no proof, keeps the reason and goes on, up to the end of the run", async () => {
    let run = await running({ evidenceRule: "file", checklist: [{ key: "a", label: "First" }] });
    run = await act(people.deliveryDirector, run, "skip");
    expect(run.steps).toMatchObject([
      { status: "skipped", skipReason: "Private reason", finishedBy: { id: people.deliveryDirector.userId }, approvedBy: null },
      { status: "active", dueOn: addCalendarDays(today(), 1) },
    ]);
    expect(await stepStates(run.id)).toEqual([[2, 2], [2, 2]]);
    run = await act(people.deliveryDirector, run, "skip");
    expect(run).toMatchObject({ status: "completed", finishedAt: expect.any(String) as string });
    expect((await eventsOf(people.owner, run.id)).items.map(({ kind, reason }) => [kind, reason])).toEqual([
      ["step_skipped", "Private reason"],
      ["step_skipped", "Private reason"],
      ["run_started", null],
    ]);
  });

  it("gives the next step to the run owner when its person is gone, like an approval", async () => {
    const { deliveryDirector, deliveryStaff, dualStaff, owner } = people;
    for (const name of ["approve", "skip"] as const) {
      await setMemberStatus(COORD_USERS.dualStaff, "active");
      const steps = [draftStep("one", name === "approve" ? { approverRoles: ["director"] } : {}), draftStep("two")];
      const template = await publishedTemplate(owner, ORGANIZATION, `Gone ${name}`, steps);
      const begun = await start(owner, template, SHARED, { ownerUserId: deliveryStaff.userId, people: [{ stepKey: "two", userId: dualStaff.userId }] });
      const run = name === "approve" ? await act(owner, begun, "submit") : begun;
      // Gone only after the first plan was made.
      const { DB, writes } = beforeWrites([() => setMemberStatus(COORD_USERS.dualStaff, "suspended")]);
      const after = await ran(await send(deliveryDirector, run, name, DB));
      expect(writes()).toBe(2);
      expect(after.steps[1]).toMatchObject({ status: "active", assignee: { id: deliveryStaff.userId } });
      expect((await alertsOf(run.id)).at(-1)).toEqual([deliveryStaff.userId, "workflow_step_assigned", run.steps[1]?.id, 2]);
    }
  });
});

describe("failing, retrying, pausing, resuming and canceling", () => {
  const PAUSED_AT = "UPDATE workflow_run SET paused_at = ? WHERE id = ?";
  /** That WIB time three WIB days ago: late it is less than 72 hours ago, early it is another UTC date. */
  const pausedAt = (time: string) => new Date(`${addCalendarDays(today(), -3)}T${time}:00+07:00`).toISOString().replace(".000Z", "Z");
  const history = async () => ({ proof: await readRows("SELECT * FROM workflow_step_evidence ORDER BY rowid"), ticks: await readRows("SELECT * FROM workflow_run_step_check ORDER BY rowid") });

  it("keep all earlier rows, and the due date moves by the paused days", async () => {
    const { deliveryDirector, deliveryStaff, dualStaff } = people;
    const checklist = [{ key: "a", label: "First" }];
    let run = await running({ evidenceRule: "external_url", checklist, dueInDays: 2 }, { person: dualStaff });
    run = await act(dualStaff, await act(dualStaff, run, "addEvidence"), "check");
    const first = await history();
    const proof = run.steps[0]?.evidence[0];
    // As if the step had begun long ago.
    await runSql("UPDATE workflow_run_step SET activated_at = '2026-01-01T00:00:00Z', due_on = '2026-01-03' WHERE run_id = ? AND position = 1", run.id);

    run = await act(dualStaff, run, "fail");
    expect(run).toMatchObject({ status: "failed", finishedAt: null, steps: [{ status: "failed", attempt: 1, finishedAt: null }, { status: "pending" }] });
    expect(await runState(run.id)).toEqual([4, 4]);
    expect(await history()).toEqual(first);

    run = await act(deliveryDirector, run, "retry");
    expect(run).toMatchObject({ status: "active", steps: [{ status: "active", attempt: 2, dueOn: addCalendarDays(today(), 2) }, { status: "pending" }] });
    expect(run.steps[0]?.activatedAt).not.toBe("2026-01-01T00:00:00Z");
    expect((await runOf(dualStaff, run.id)).steps[0]?.allowedActions.complete.reason).toBe("STEP_PROOF_MISSING");
    expect(run.steps[0]).toMatchObject({ evidence: [proof], checks: [{ attempt: 1 }] });
    expect(await runState(run.id)).toEqual([5, 5]);
    expect((await stepStates(run.id))[0]).toEqual([5, 5]);
    await writesNothing(async () => {
      await expectApiError(await sendRequest(dualStaff, requestOf("withdrawEvidence", run)), 422, "TRANSITION_REJECTED", { reason: "STEP_NOT_CURRENT" });
      await expectApiError(await sendRequest(dualStaff, requestOf("complete", run)), 422, "TRANSITION_REJECTED", { reason: "STEP_PROOF_MISSING" });
    });
    run = await act(dualStaff, run, "addEvidence", { url: "https://example.test/second" });
    await writesNothing(async () => expectApiError(await sendRequest(dualStaff, requestOf("complete", run)), 422, "TRANSITION_REJECTED", { reason: "STEP_CHECKLIST_OPEN" }));
    const second = await history();
    expect(second.proof.slice(0, 1)).toEqual(first.proof);

    run = await act(deliveryStaff, run, "pause");
    expect(run).toMatchObject({ status: "paused", pausedAt: expect.any(String) as string, steps: [{ status: "active" }, {}] });
    await runSql(PAUSED_AT, pausedAt("23:30"), run.id);
    const step = (await stepStates(run.id))[0] ?? [];
    run = await act(deliveryStaff, run, "resume");
    expect(run).toMatchObject({ status: "active", pausedAt: null, steps: [{ status: "active", attempt: 2, dueOn: addCalendarDays(today(), 5) }, { dueOn: null }] });
    // Another due date begins no new state.
    expect((await stepStates(run.id))[0]).toEqual([(step[0] ?? 0) + 1, step[1]]);
    expect(await runState(run.id)).toEqual([8, 8]);

    run = await act(deliveryStaff, run, "cancel");
    expect(run).toMatchObject({ status: "canceled", finishedAt: expect.any(String) as string, pausedAt: null });
    expect(statusesOf(run)).toEqual(["active", "pending"]);
    expect(await history()).toEqual(second);
    expect((await eventsOf(deliveryStaff, run.id)).items.map(({ kind, reason, step: about }) => [kind, reason, about?.id ?? null])).toEqual([
      ["run_canceled", "Private reason", null],
      ["run_resumed", null, null],
      ["run_paused", "Private reason", null],
      ["step_evidence_added", null, run.steps[0]?.id],
      ["step_retried", null, run.steps[0]?.id],
      ["step_failed", "Private reason", run.steps[0]?.id],
      ["step_checks_changed", null, run.steps[0]?.id],
      ["step_evidence_added", null, run.steps[0]?.id],
      ["run_started", null, null],
    ]);
    const tables = await Promise.all(["audit_event", "outbox_event", "mutation_receipt"].map((table) => readRows(`SELECT * FROM ${table}`)));
    expect(JSON.stringify(tables)).toContain(run.id);
    expect(JSON.stringify(tables)).not.toMatch(/private/i);
  });

  it("resumes the due date of a step in review, and leaves a step without one alone", async () => {
    const reviewed = await act(people.owner, await act(people.owner, await running({ approverRoles: ["cto"], dueInDays: 0 }), "submit"), "pause");
    await runSql(PAUSED_AT, pausedAt("00:30"), reviewed.id);
    expect((await act(people.owner, reviewed, "resume")).steps[0]).toMatchObject({ status: "in_review", dueOn: addCalendarDays(today(), 3) });
    const undated = await act(people.owner, await running(), "pause");
    await runSql(PAUSED_AT, pausedAt("00:30"), undated.id);
    const written = await rowsWritten(async () => {
      expect((await act(people.owner, undated, "resume")).steps[0]).toMatchObject({ status: "active", dueOn: null });
    });
    expect(written).toEqual({ ...ONE_COMMAND, audit_event: 1, outbox_event: 1 });
  });

  it("cancels a paused and a failed run for good, and one of cancel and complete wins", async () => {
    const { owner } = people;
    for (const name of ["pause", "fail"] as const) {
      const run = await act(owner, await act(owner, await running(), name), "cancel");
      expect(run).toMatchObject({ status: "canceled", pausedAt: null, steps: [{ status: name === "fail" ? "failed" : "active" }, { status: "pending" }] });
      expect(await runState(run.id)).toEqual([3, 3]);
    }
    const template = await publishedTemplate(owner, ORGANIZATION, "One step", [draftStep("only")]);
    const last = await start(owner, template, SHARED);
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all((["complete", "cancel"] as const).map((name, index) => sendRequest(owner, requestOf(name, last), { DB: databases[index]?.DB })));
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const completed = answers[0]?.status === 200;
    expect(written).toEqual({ ...ONE_COMMAND, ...(completed ? { workflow_run_step: 0 } : {}), audit_event: completed ? 2 : 1, outbox_event: completed ? 2 : 1 });
    const after = await runOf(owner, last.id);
    expect([after.status, ...statusesOf(after)]).toEqual(completed ? ["completed", "completed"] : ["canceled", "active"]);
  });

  it("lets a Staff run owner halt the run and change a person, but not the person of the step", async () => {
    const { deliveryStaff, dualStaff, designStaff } = people;
    const run = await running({}, { person: dualStaff });
    await writesNothing(async () => {
      for (const name of ["pause", "cancel", "changePerson"] as const) await expectApiError(await send(dualStaff, run, name), 403, "FORBIDDEN");
    });
    let after = await act(deliveryStaff, run, "changePerson", {}, designStaff.userId);
    expect(currentStep(after).assignee.id).toBe(designStaff.userId);
    after = await act(deliveryStaff, await act(deliveryStaff, after, "pause"), "cancel");
    expect(after.status).toBe("canceled");
  });

  it("answers a move to another version like an unfinished route", async () => {
    const run = await running();
    await writesNothing(async () =>
      expectApiError(await sendRun(people.owner, "POST", `${RUNS}/${run.id}/transitions`, { action: "migrate", targetVersion: 2, reason: "Why", expectedVersion: 1 }), 404, "NOT_FOUND"),
    );
  });
});

describe("another person for a step", () => {
  it("is an active reader of the scope, hidden and absent people alike, and the same one changes nothing", async () => {
    const { deliveryDirector, deliveryStaff, dualStaff, opsStaff } = people;
    const run = await running();
    const name = (userId: string, body: object = {}) => {
      const request = requestOf("changePerson", run, userId);
      return sendRequest(deliveryDirector, { ...request, body: { ...request.body, ...body } });
    };
    await setMemberStatus(COORD_USERS.dualStaff, "suspended");
    await writesNothing(async () => {
      const texts = new Set<string>();
      for (const userId of [opsStaff.userId, dualStaff.userId, "absent-person", "\u{1f600}".repeat(128)]) {
        texts.add(comparable(await expectApiError(await name(userId), 422, "VALIDATION_FAILED", { fieldErrors: { userId: [RUN_PERSON_NOT_ELIGIBLE_MESSAGE] } })));
      }
      expect(texts.size).toBe(1);
      expect(await done(await name(deliveryStaff.userId))).toEqual({ ok: true, run: await runOf(deliveryDirector, run.id), version: 1, mutationId: null });
      await expectApiError(await name(deliveryStaff.userId, { expectedVersion: 2 }), 409, "VERSION_CONFLICT");
    });
    await setMemberStatus(COORD_USERS.dualStaff, "active");
    const late = await refusedAfter(() => setMemberStatus(COORD_USERS.dualStaff, "suspended"), (DB) => send(deliveryDirector, run, "changePerson", DB));
    await expectApiError(late, 422, "VALIDATION_FAILED", { fieldErrors: { userId: [RUN_PERSON_NOT_ELIGIBLE_MESSAGE] } });
  });

  it("is told only about an active step, and starts a new state of the step except in review", async () => {
    const { deliveryDirector, designStaff, dualStaff, owner } = people;
    let run = await running({ approverRoles: ["director"] });
    const change = async (index: number, member: CoordinationApiMember, userId: string) => {
      const known = (await alertsOf(run.id)).length;
      const [step, before] = [run.steps[index], (await stepRowsOf(run.id))[index]];
      run = await ran(await sendRequest(member, requestOf("changePerson", run, userId, step)));
      expect(run.steps[index]).toMatchObject({ status: step?.status, assignee: { id: userId } });
      const version = (before?.version ?? 0) + 1;
      expect((await stepStates(run.id))[index]).toEqual([version, step?.status === "in_review" ? before?.state_version : version]);
      return (await alertsOf(run.id)).slice(known).map(([recipient, kind, , source]) => [recipient, kind, source === version]);
    };
    const told = (userId: string) => [[userId, "workflow_step_assigned", true]];
    expect(await change(0, owner, dualStaff.userId)).toEqual(told(dualStaff.userId));
    expect(await change(1, owner, dualStaff.userId)).toEqual([]);
    // Nobody is told what they did themselves.
    expect(await change(0, deliveryDirector, deliveryDirector.userId)).toEqual([]);
    run = await act(owner, run, "submit");
    expect(await change(0, owner, dualStaff.userId)).toEqual([]);
    run = await act(owner, await act(owner, run, "return"), "fail");
    expect(await change(0, owner, designStaff.userId)).toEqual([]);
    expect((await act(owner, run, "retry")).steps[0]).toMatchObject({ status: "active", assignee: { id: designStaff.userId } });
    expect((await alertsOf(run.id)).at(-1)?.slice(0, 2)).toEqual([designStaff.userId, "workflow_step_assigned"]);
  });
});

describe("the Inbox", () => {
  /** `[kind, resolved]` of the run items of `member`, oldest first. */
  const items = async (member: CoordinationApiMember) => {
    const response = await sendRun(member, "GET", "/api/v1/inbox?tab=action&limit=100");
    const page = await response.json<{ items: { id: string; kind: string; resolved: boolean }[] }>();
    const order = (await readRows<{ id: string }>("SELECT id FROM notification ORDER BY rowid")).map(({ id }) => id);
    return page.items
      .filter(({ kind }) => kind.startsWith("workflow_"))
      .sort((one, two) => order.indexOf(one.id) - order.indexOf(two.id))
      .map(({ kind, resolved }) => [kind, resolved]);
  };
  const ASSIGNED = "workflow_step_assigned";
  const FAILED = "workflow_run_failed";

  it("solves the item of a step that fails, and sends it again with the retry unless its person retried", async () => {
    const { deliveryDirector, deliveryStaff, designStaff, dualStaff } = people;
    let run = await running({}, { person: dualStaff });
    expect(await items(dualStaff)).toEqual([[ASSIGNED, false]]);
    run = await act(deliveryDirector, run, "fail");
    expect(await items(dualStaff)).toEqual([[ASSIGNED, true]]);
    expect(await items(deliveryStaff)).toEqual([[FAILED, false]]);
    expect((await alertsOf(run.id)).at(-1)).toEqual([deliveryStaff.userId, FAILED, null, 2]);

    // Another owner of the failed run is asked instead of the first one.
    run = await act(deliveryDirector, run, "changeOwner", {}, designStaff.userId);
    expect(await items(deliveryStaff)).toEqual([[FAILED, true]]);
    expect(await items(designStaff)).toEqual([[FAILED, false]]);
    run = await act(deliveryDirector, run, "retry");
    expect(await items(designStaff)).toEqual([[FAILED, true]]);
    expect(await items(dualStaff)).toEqual([[ASSIGNED, true], [ASSIGNED, false]]);

    run = await act(deliveryDirector, run, "changeOwner", {}, dualStaff.userId);
    // The run owner fails and retries their own step: they know.
    const known = await alertsOf(run.id);
    run = await act(dualStaff, await act(dualStaff, run, "fail"), "retry");
    expect(await alertsOf(run.id)).toEqual(known);
    expect(await items(dualStaff)).toEqual([[ASSIGNED, true], [ASSIGNED, true]]);
  });

  it("takes a new run owner while the run is paused or failed, and tells them only about a failed one", async () => {
    const { deliveryDirector, dualStaff } = people;
    for (const [name, told] of [["pause", false], ["fail", true]] as const) {
      const run = await act(deliveryDirector, await running(), name);
      const known = (await alertsOf(run.id)).length;
      const written = await rowsWritten(async () => {
        const after = await act(deliveryDirector, run, "changeOwner", {}, dualStaff.userId);
        expect(after).toMatchObject({ status: name === "fail" ? "failed" : "paused", owner: { id: dualStaff.userId } });
      });
      expect(written).toEqual({ ...ONE_COMMAND, audit_event: 1, outbox_event: 1, ...(told ? { notification: 1 } : {}) });
      expect((await alertsOf(run.id)).slice(known)).toEqual(told ? [[dualStaff.userId, FAILED, null, 3]] : []);
    }
    const own = await act(people.owner, await running(), "fail");
    const known = await alertsOf(own.id);
    await act(deliveryDirector, await act(deliveryDirector, own, "rename"), "changeOwner", {}, deliveryDirector.userId);
    expect(await alertsOf(own.id)).toEqual(known);
  });

  it("solves every open item of a run that is canceled", async () => {
    const { deliveryDirector, deliveryStaff, designCto, dualStaff, owner } = people;
    const assigned = await running({}, { person: dualStaff });
    const review = await act(dualStaff, await running({ approverRoles: ["director", "cto"] }, { person: dualStaff }), "submit");
    const returned = await act(designCto, await act(owner, await running({ approverRoles: ["cto"] }, { person: dualStaff }), "submit"), "return");
    const failed = await act(owner, await running({}, { person: dualStaff }), "fail");
    const open = async () => {
      const lists = await Promise.all([dualStaff, deliveryDirector, designCto, deliveryStaff].map(items));
      return lists.map((list) => list.filter(([, resolved]) => resolved === false).map(([kind]) => kind));
    };
    const reviewed = "workflow_step_review_requested";
    expect(await open()).toEqual([[ASSIGNED, "workflow_step_returned"], [reviewed], [reviewed], [FAILED]]);
    for (const run of [assigned, review, returned, failed]) await act(owner, run, "cancel");
    expect(await open()).toEqual([[], [], [], []]);
  });

  it("keeps an item open through ticks, proof, a pause, a new due date and another name", async () => {
    const { deliveryStaff, dualStaff, owner } = people;
    let run = await running({ checklist: [{ key: "a", label: "First" }], dueInDays: 1 }, { person: dualStaff });
    for (const name of ["check", "addEvidence", "rename", "pause"] as const) run = await act(owner, run, name);
    await runSql("UPDATE workflow_run SET paused_at = '2026-01-01T00:00:00Z' WHERE id = ?", run.id);
    run = await act(owner, run, "resume");
    expect(currentStep(run).dueOn).not.toBe(addCalendarDays(today(), 1));
    expect(await items(dualStaff)).toEqual([[ASSIGNED, false]]);
    await act(owner, await act(owner, run, "fail"), "rename");
    expect(await items(deliveryStaff)).toEqual([[FAILED, false]]);
  });

  it("keeps a review open when the step gets another person, and solves it for a reader who may not decide any more", async () => {
    const { deliveryDirector, deliveryStaff, designCto, dualStaff } = people;
    const review = "workflow_step_review_requested";
    let run = await submittedBy(deliveryStaff, ["director", "cto"]);
    run = await act(deliveryStaff, run, "changePerson", {}, dualStaff.userId);
    expect([await items(deliveryDirector), await items(designCto)]).toEqual([[[review, false]], [[review, false]]]);
    await setMemberRole(COORD_USERS.designCto, "staff");
    expect([await items(deliveryDirector), await items(designCto)]).toEqual([[[review, false]], [[review, true]]]);
    // The first person got no second item, and the new one hears of a return.
    await act(deliveryDirector, run, "return");
    expect(await items(dualStaff)).toEqual([["workflow_step_returned", false]]);
    expect((await items(deliveryStaff)).every(([, resolved]) => resolved)).toBe(true);
  });

  it("solves a review once it is decided", async () => {
    const { deliveryDirector, designCto, deliveryStaff } = people;
    for (const name of ["approve", "return"] as const) {
      await resetRunRows();
      const run = await submittedBy(deliveryStaff, ["director", "cto"]);
      expect(await items(designCto)).toEqual([["workflow_step_review_requested", false]]);
      await act(deliveryDirector, run, name);
      expect(await items(designCto)).toEqual([["workflow_step_review_requested", true]]);
    }
  });
});

it("closes every command to somebody who left the team, also for a lost answer", async () => {
  const { deliveryDirector } = people;
  const run = await running({}, { scope: DELIVERY });
  const request = requestOf("pause", run);
  await done(await sendRequest(deliveryDirector, request, { key: "flow-left" }));
  await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
  await writesNothing(async () => expectApiError(await sendRequest(deliveryDirector, request, { key: "flow-left" }), 404, "NOT_FOUND"));
});
