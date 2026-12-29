import type { WorkflowRunDetail, WorkflowRunStepDetail } from "@dotteam/shared/contracts/workflow-runs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";
import {
  DELIVERY,
  ORGANIZATION,
  comparable,
  draftStep,
  publishedTemplate,
  refusedAfter,
  runSql,
  setupWorkflowFixture,
  writesNothing,
  type LeaderDetail,
} from "../helpers/workflow-fixture";
import {
  FLOW_COMMANDS,
  RUN_COMMANDS,
  SHARED,
  act,
  currentStep,
  done,
  joinTeam,
  requestOf,
  resetRunRows,
  runOf,
  sendRequest,
  start,
  type FlowCommandName,
  type RunCommandName,
  type RunScope,
} from "../helpers/workflow-run-fixture";

// TASK-207 (`KP-R1`, `KP-R2`, Register C): who may approve, return, fail,
// retry, skip, pause, resume, cancel and name a step person, in which state
// each is taken, and in which order a refusal is chosen. The detail must say
// the same as the write, so both are asked every time.

const messages = [expect.any(String)] as string[];
let people: CoordinationApiFixture;
let plain: LeaderDetail;
let gated: LeaderDetail;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(async () => {
  await resetRunRows();
  const checklist = [{ key: "item", label: "Private item" }];
  plain = await publishedTemplate(people.owner, ORGANIZATION, "Plain", [draftStep("one", { checklist }), draftStep("two")]);
  gated = await publishedTemplate(people.owner, ORGANIZATION, "Gated", [draftStep("one", { approverRoles: ["director"] }), draftStep("two")]);
});

const isDecision = (name: string) => name === "approve" || name === "return";
/** A run of `deliveryStaff` on a step of `dualStaff`, in the state that takes the command. */
async function prepared(name: FlowCommandName, scope: RunScope): Promise<WorkflowRunDetail> {
  const { deliveryStaff, dualStaff, owner } = people;
  const run = await start(owner, isDecision(name) ? gated : plain, scope, {
    ownerUserId: deliveryStaff.userId,
    people: [{ stepKey: "one", userId: dualStaff.userId }],
  });
  if (isDecision(name)) return act(dualStaff, run, "submit");
  if (name === "resume") return act(owner, run, "pause");
  return name === "retry" ? act(owner, run, "fail") : run;
}
/** Another step person than the stored one, who can act in every scope here. */
const newPerson = () => people.deliveryStaff.userId;
type Command = RunCommandName | FlowCommandName;
const shownFor = (run: WorkflowRunDetail, name: Command, step: WorkflowRunStepDetail = currentStep(run)) =>
  name in run.allowedActions
    ? run.allowedActions[name as keyof WorkflowRunDetail["allowedActions"]]
    : step.allowedActions[name as keyof WorkflowRunStepDetail["allowedActions"]];

type Persona = "owner" | "deliveryDirector" | "designCto" | "deliveryStaff" | "dualStaff" | "designStaff" | "opsStaff";
/** `leader` has the role a decision here is for, `unlisted` leads the scope with another one. */
type Standing = "leader" | "unlisted" | "runOwner" | "stepPerson" | "reader" | "hidden";
const MANAGERS: readonly Standing[] = ["leader", "unlisted", "runOwner"];
const TAKES: Record<FlowCommandName, readonly Standing[]> = {
  pause: MANAGERS,
  resume: MANAGERS,
  cancel: MANAGERS,
  retry: MANAGERS,
  changePerson: MANAGERS,
  fail: [...MANAGERS, "stepPerson"],
  approve: ["leader"],
  return: ["leader"],
  skip: ["leader", "unlisted"],
};
const SCOPES: readonly [string, RunScope, Record<Persona, Standing>][] = [
  ["a team", DELIVERY, { owner: "leader", deliveryDirector: "leader", designCto: "hidden", deliveryStaff: "runOwner", dualStaff: "stepPerson", designStaff: "reader", opsStaff: "hidden" }],
  ["a project of two teams", SHARED, { owner: "leader", deliveryDirector: "leader", designCto: "unlisted", deliveryStaff: "runOwner", dualStaff: "stepPerson", designStaff: "reader", opsStaff: "hidden" }],
  ["the organization", ORGANIZATION, { owner: "leader", deliveryDirector: "leader", designCto: "unlisted", deliveryStaff: "runOwner", dualStaff: "stepPerson", designStaff: "reader", opsStaff: "reader" }],
];

describe.each(SCOPES)("in %s", (_, scope, standings) => {
  it.each(FLOW_COMMANDS)("%s is for exactly the people of KP-R1", async (name) => {
    if (scope === DELIVERY) await joinTeam(COORD_USERS.designStaff);
    let run = await prepared(name, scope);
    for (const [persona, standing] of Object.entries(standings) as [Persona, Standing][]) {
      const member = people[persona];
      const request = requestOf(name, run, newPerson());
      const stale = { ...request, body: { ...request.body, expectedVersion: 99 } };
      const label = `${name} by ${persona}`;
      if (standing === "hidden") {
        await writesNothing(async () => {
          const absent = { ...request, path: request.path.replace(run.id, "absent-run") };
          const texts = new Set<string>();
          for (const sent of [absent, request, stale]) texts.add(comparable(await expectApiError(await sendRequest(member, sent), 404, "NOT_FOUND")));
          expect(texts.size, label).toBe(1);
        });
      } else if (!TAKES[name].includes(standing)) {
        expect(shownFor(await runOf(member, run.id), name), label).toEqual({ allowed: false, reason: null });
        await writesNothing(async () => {
          // The right comes before the version.
          for (const sent of [request, stale]) await expectApiError(await sendRequest(member, sent), 403, "FORBIDDEN");
        });
      } else {
        expect(shownFor(await runOf(member, run.id), name), label).toEqual({ allowed: true, reason: null });
        const answer = await done(await sendRequest(member, request));
        expect([answer.version, typeof answer.mutationId], label).toEqual([run.version + 1, "string"]);
        run = await prepared(name, scope);
      }
    }
  });
});

describe("skipping a step with approval", () => {
  it.each([
    ["owner", 200],
    ["deliveryDirector", 200],
    ["designCto", 403],
    ["deliveryStaff", 403],
    ["dualStaff", 403],
    ["designStaff", 403],
  ] as const)("answers %s with %i", async (persona, status) => {
    const run = await start(people.owner, gated, SHARED, { ownerUserId: people.deliveryStaff.userId, people: [{ stepKey: "one", userId: people.dualStaff.userId }] });
    const member = people[persona];
    expect(shownFor(await runOf(member, run.id), "skip")).toEqual({ allowed: status === 200, reason: null });
    if (status === 200) await done(await sendRequest(member, requestOf("skip", run)));
    else await writesNothing(async () => expectApiError(await sendRequest(member, requestOf("skip", run)), 403, "FORBIDDEN"));
  });

  it("is the owner's also on their own step, whose role nobody lists", async () => {
    const run = await start(people.owner, gated, SHARED);
    expect((await done(await sendRequest(people.owner, requestOf("skip", run)))).run.steps[0]?.status).toBe("skipped");
  });
});

it("asks again inside the write whether the leader is listed and is not the person of the step", async () => {
  const { deliveryDirector, owner } = people;
  for (const name of ["approve", "return", "skip"] as const) {
    const run = name === "skip" ? await start(owner, gated, SHARED) : await prepared(name, SHARED);
    const late = (change: () => Promise<unknown>) => refusedAfter(change, (DB) => sendRequest(deliveryDirector, requestOf(name, run), { DB }));
    // Still a leader of the scope, but with a role that the step does not list.
    await expectApiError(await late(() => setMemberRole(COORD_USERS.deliveryDirector, "cto")), 403, "FORBIDDEN");
    await setMemberRole(COORD_USERS.deliveryDirector, "director");
    const own = name === "skip" ? "assignee_user_id = ?" : "submitted_by_user_id = ?";
    const step = currentStep(run);
    await expectApiError(await late(() => runSql(`UPDATE workflow_run_step SET ${own} WHERE id = ?`, deliveryDirector.userId, step.id)), 403, "FORBIDDEN");
  }
});

describe("every command", () => {
  it.each(FLOW_COMMANDS)("%s gives its answer again to somebody who lost the right since, and 404 once they lost the run", async (name) => {
    const { deliveryDirector } = people;
    const request = requestOf(name, await prepared(name, SHARED), newPerson());
    const options = { key: `flow-${name}-right` };
    const first = await done(await sendRequest(deliveryDirector, request, options));
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    await writesNothing(async () => {
      await expectApiError(await sendRequest(deliveryDirector, request), 403, "FORBIDDEN");
      const again = await done(await sendRequest(deliveryDirector, request, options));
      expect([again.version, again.mutationId]).toEqual([first.version, first.mutationId]);
      expect(again.run).toEqual(await runOf(deliveryDirector, first.run.id));
    });
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    await writesNothing(async () => expectApiError(await sendRequest(deliveryDirector, request, options), 404, "NOT_FOUND"));
  });

  it("fail gives its answer again to a step person who was replaced", async () => {
    const { deliveryStaff, dualStaff } = people;
    const request = requestOf("fail", await prepared("fail", SHARED));
    const first = await done(await sendRequest(dualStaff, request, { key: "flow-replaced" }));
    await done(await sendRequest(deliveryStaff, requestOf("changePerson", first.run, deliveryStaff.userId)));
    await writesNothing(async () => {
      expect(await done(await sendRequest(dualStaff, request, { key: "flow-replaced" }))).toMatchObject({ version: first.version, mutationId: first.mutationId });
      await expectApiError(await sendRequest(dualStaff, request), 403, "FORBIDDEN");
    });
  });

  it.each(FLOW_COMMANDS)("%s checks the request first, then gives a lost answer again and refuses its key for anything else", async (name) => {
    const run = await prepared(name, SHARED);
    const elsewhere = requestOf(name, await prepared(name, SHARED), newPerson());
    const request = requestOf(name, run, newPerson());
    const key = `flow-${name}-lost`;
    const send = (sent: Partial<typeof request> = {}, options: { key?: string | null } = { key }) => sendRequest(people.owner, { ...request, ...sent }, options);
    const { reason, ...unexplained } = request.body;
    await writesNothing(async () => {
      for (const [body, field, sentKey] of [
        [request.body, "idempotencyKey", null],
        [{ ...request.body, extra: 1 }, "extra", undefined],
        [{ ...request.body, expectedVersion: 0 }, "expectedVersion", undefined],
        // A reason is asked for, or is a field too many.
        [reason === undefined ? { ...request.body, reason: "Why" } : unexplained, "reason", undefined],
        [{ ...request.body, reason: reason === undefined ? "Why" : "  " }, "reason", undefined],
        [{ ...request.body, reason: "x".repeat(501) }, "reason", undefined],
      ] as const) {
        const answer = await send({ body, path: request.path.replace(run.id, "absent-run") }, { key: sentKey });
        await expectApiError(answer, 422, "VALIDATION_FAILED", { fieldErrors: { [field]: messages } });
      }
      for (const expectedVersion of [Number.MAX_SAFE_INTEGER, run.version + 1]) {
        await expectApiError(await send({ body: { ...request.body, expectedVersion } }), 409, "VERSION_CONFLICT");
      }
    });
    const first = await done(await send());
    await writesNothing(async () => {
      expect(await done(await send())).toEqual(first);
      for (const sent of [{ body: { ...request.body, expectedVersion: run.version + 1 } }, elsewhere]) {
        await expectApiError(await send(sent), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
      }
      await expectApiError(await send({}, {}), 409, "VERSION_CONFLICT");
    });
  });

  it.each(FLOW_COMMANDS)("%s writes nothing once access, the right, the project or the state goes between check and write", async (name) => {
    const run = await prepared(name, SHARED);
    const late = (change: () => Promise<unknown>) =>
      refusedAfter(change, (DB) => sendRequest(people.deliveryDirector, requestOf(name, run, newPerson()), { DB }));
    await expectApiError(await late(() => setMemberRole(COORD_USERS.deliveryDirector, "staff")), 403, "FORBIDDEN");
    await setMemberRole(COORD_USERS.deliveryDirector, "director");
    await expectApiError(await late(() => runSql("UPDATE project SET lifecycle = 'canceled' WHERE id = ?", COORD_PROJECTS.shared)), 422, "TRANSITION_REJECTED", { reason: "PROJECT_CLOSED" });
    await runSql("UPDATE project SET lifecycle = 'active' WHERE id = ?", COORD_PROJECTS.shared);
    await expectApiError(await late(() => runSql("UPDATE workflow_run SET version = version + 1 WHERE id = ?", run.id)), 409, "VERSION_CONFLICT");
    await runSql("UPDATE workflow_run SET version = version - 1 WHERE id = ?", run.id);
    const halted = "UPDATE workflow_run SET status = 'canceled', paused_at = NULL, finished_at = created_at WHERE id = ?";
    await expectApiError(await late(() => runSql(halted, run.id)), 422, "TRANSITION_REJECTED", { reason: "RUN_NOT_ACTIVE" });
    await runSql("UPDATE workflow_run SET status = ?, paused_at = ?, finished_at = NULL WHERE id = ?", run.status, run.pausedAt, run.id);
    if (!(name in run.allowedActions)) {
      const step = currentStep(run);
      const reason = name === "fail" ? "STEP_NOT_CURRENT" : "STEP_ACTION_NOT_ALLOWED";
      const moved = "UPDATE workflow_run_step SET status = 'superseded' WHERE id = ?";
      await expectApiError(await late(() => runSql(moved, step.id)), 422, "TRANSITION_REJECTED", { reason });
      await runSql("UPDATE workflow_run_step SET status = ? WHERE id = ?", step.status, step.id);
    }
    await expectApiError(await late(() => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector)), 404, "NOT_FOUND");
  });

  it("is refused in a closed project", async () => {
    const runs = await Promise.all(FLOW_COMMANDS.map((name) => prepared(name, SHARED)));
    await runSql("UPDATE project SET lifecycle = 'completed' WHERE id = ?", COORD_PROJECTS.shared);
    await writesNothing(async () => {
      for (const [index, name] of FLOW_COMMANDS.entries()) {
        const run = await runOf(people.owner, runs[index]?.id ?? "");
        expect(shownFor(run, name), name).toEqual({ allowed: false, reason: "PROJECT_CLOSED" });
        await expectApiError(await sendRequest(people.owner, requestOf(name, run, "absent-person")), 422, "TRANSITION_REJECTED", { reason: "PROJECT_CLOSED" });
        await expectApiError(await sendRequest(people.designStaff, requestOf(name, run, newPerson())), 403, "FORBIDDEN");
      }
    });
  });

  it("answers a step of another run and an absent one with the same 404", async () => {
    const texts = new Set<string>();
    for (const name of ["approve", "return", "fail", "retry", "skip", "changePerson"] as const) {
      const [run, other] = [await prepared(name, SHARED), await prepared(name, SHARED)];
      const request = requestOf(name, run, newPerson());
      await writesNothing(async () => {
        for (const id of [currentStep(other).id, "absent", encodeURIComponent("\u{1f600}".repeat(128))]) {
          const answer = await sendRequest(people.owner, { ...request, path: request.path.replace(currentStep(run).id, id) });
          texts.add(comparable(await expectApiError(answer, 404, "NOT_FOUND")));
        }
      });
    }
    expect(texts.size).toBe(1);
  });
});

/** A run with proof and a tick on its first step, brought to `status` by commands only. */
async function halted(status: "paused" | "failed" | "completed" | "canceled"): Promise<WorkflowRunDetail> {
  const { owner } = people;
  let run = await start(owner, plain, SHARED);
  run = await act(owner, await act(owner, run, "addEvidence"), "check");
  if (status === "completed") return act(owner, await act(owner, run, "complete"), "complete");
  return act(owner, run, ({ paused: "pause", failed: "fail", canceled: "cancel" } as const)[status]);
}

describe("Register C", () => {
  const TAKEN = {
    paused: ["rename", "changeOwner", "resume", "cancel", "changePerson"],
    failed: ["rename", "changeOwner", "cancel", "retry", "changePerson"],
    completed: [],
    canceled: [],
  } as const;
  it.each(["paused", "failed", "completed", "canceled"] as const)("a run that is %s takes exactly its commands", async (status) => {
    for (const name of [...RUN_COMMANDS, ...FLOW_COMMANDS]) {
      const run = await halted(status);
      expect(run.status).toBe(status);
      const step = run.steps[0];
      const request = requestOf(name, run, newPerson(), step);
      if (name === "check") request.body.checkedItemKeys = [];
      if ((TAKEN[status] as readonly string[]).includes(name)) {
        expect(shownFor(run, name, step), name).toEqual({ allowed: true, reason: null });
        expect((await done(await sendRequest(people.owner, request))).version).toBe(run.version + 1);
      } else {
        expect(shownFor(run, name, step), name).toEqual({ allowed: false, reason: "RUN_NOT_ACTIVE" });
        await writesNothing(async () => expectApiError(await sendRequest(people.owner, request), 422, "TRANSITION_REJECTED", { reason: "RUN_NOT_ACTIVE" }));
      }
    }
  });

  it("an active run takes neither resume nor, on a step in another status, its commands", async () => {
    const { owner } = people;
    const steps = [draftStep("done"), draftStep("judged", { approverRoles: ["director"] }), draftStep("later")];
    const template = await publishedTemplate(owner, ORGANIZATION, "Three", steps);
    const fresh = await start(owner, template, SHARED);
    const reviewed = await act(owner, await act(owner, await start(owner, template, SHARED), "complete"), "submit");
    const [CURRENT, ACTION] = ["STEP_NOT_CURRENT", "STEP_ACTION_NOT_ALLOWED"];
    const REFUSED = [
      ["active", fresh, 0, { approve: ACTION, return: ACTION, retry: ACTION, resume: "RUN_NOT_ACTIVE" }],
      ["completed", reviewed, 0, { approve: CURRENT, return: CURRENT, fail: CURRENT, retry: CURRENT, skip: CURRENT, changePerson: ACTION }],
      ["in_review", reviewed, 1, { fail: CURRENT, retry: ACTION, skip: ACTION }],
      ["pending", reviewed, 2, { approve: CURRENT, return: CURRENT, fail: CURRENT, retry: CURRENT, skip: CURRENT }],
    ] as const;
    await writesNothing(async () => {
      for (const [status, run, index, reasons] of REFUSED) {
        const step = run.steps[index];
        expect(step?.status).toBe(status);
        for (const [name, reason] of Object.entries(reasons) as [FlowCommandName, string][]) {
          expect(shownFor(run, name, step), `${name} on ${status}`).toEqual({ allowed: false, reason });
          // The state comes after the version and before the person that the request names.
          const request = requestOf(name, run, "absent-person", step);
          await expectApiError(await sendRequest(owner, request), 422, "TRANSITION_REJECTED", { reason });
          await expectApiError(await sendRequest(owner, { ...request, body: { ...request.body, expectedVersion: 9 } }), 409, "VERSION_CONFLICT");
        }
      }
    });
  });
});

it("answers the neutral 404 while the module is off, also to a retry, and takes no access token", async () => {
  const { owner } = people;
  const { token } = await insertPat({ userId: owner.userId });
  const sent: { member: CoordinationApiMember; request: ReturnType<typeof requestOf>; key: string }[] = [];
  for (const name of FLOW_COMMANDS) {
    const request = requestOf(name, await prepared(name, SHARED), newPerson());
    // Using a token stamps the token itself.
    const rows = async () => ({ ...(await everyRow()), personal_access_token: [] });
    const before = await rows();
    await expectApiError(await patApi(token, request.path, request), 403, "FORBIDDEN");
    expect(await rows()).toEqual(before);
    await done(await sendRequest(owner, request, { key: `flow-off-${name}` }));
    sent.push({ member: owner, request, key: `flow-off-${name}` });
  }
  await runSql("UPDATE workspace_module SET enabled = 0 WHERE id = 'workflows'");
  await writesNothing(async () => {
    const texts = new Set<string>();
    for (const { member, request, key } of sent) {
      for (const [body, sentKey] of [[request.body, key], [{}, null]] as const) {
        texts.add(comparable(await expectApiError(await sendRequest(member, { ...request, body }, { key: sentKey }), 404, "NOT_FOUND")));
      }
    }
    expect(texts.size).toBe(1);
  });
});
