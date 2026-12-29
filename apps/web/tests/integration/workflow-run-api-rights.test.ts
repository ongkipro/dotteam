import { DRY_RUN_QUERY_PARAM, INTEGRATION_REJECTION_REASONS } from "@dotteam/shared/contracts/integrations";
import type { WorkflowRunDetail } from "@dotteam/shared/contracts/workflow-runs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RUN_PERSON_NOT_ELIGIBLE_MESSAGE } from "../../src/lib/workflows/run-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  setMemberStatus,
  type CoordinationApiFixture,
} from "../helpers/coordination-fixture";
import { readRows } from "../helpers/db-process-rows";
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
  RUNS,
  RUN_COMMANDS,
  SHARED,
  act,
  alertsOf,
  currentStep,
  done,
  joinTeam,
  requestOf,
  resetRunRows,
  runOf,
  sendRequest,
  sendRun,
  start,
  startBody,
  type RunCommandName,
  type RunMethod,
  type RunScope,
} from "../helpers/workflow-run-fixture";

// TASK-140 (`KP-R1`, `KP-R2`): who may send each command of a run, in which
// state it is taken, and in which order a refusal is chosen. The detail must
// say the same as the write, so both are asked every time.

const messages = [expect.any(String)] as string[];
let people: CoordinationApiFixture;
let plain: LeaderDetail;
let gated: LeaderDetail;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(async () => {
  await resetRunRows();
  const items = [{ key: "item", label: "Private item" }];
  plain = await publishedTemplate(people.owner, ORGANIZATION, "Plain", [draftStep("one", { checklist: items }), draftStep("two")]);
  gated = await publishedTemplate(people.owner, ORGANIZATION, "Gated", [draftStep("one", { checklist: items, approverRoles: ["director"] }), draftStep("two")]);
});

/** A run in which every command has something to change: proof to withdraw, and for finishing all ticks set. */
async function prepared(name: RunCommandName, scope: RunScope, nextOwner = false): Promise<WorkflowRunDetail> {
  const run = await start(people.owner, name === "submit" ? gated : plain, scope, {
    ownerUserId: people.deliveryStaff.userId,
    people: [
      { stepKey: "one", userId: people.dualStaff.userId },
      { stepKey: "two", userId: nextOwner ? people.owner.userId : people.deliveryStaff.userId },
    ],
  });
  const proven = await act(people.owner, run, "addEvidence");
  return name === "complete" || name === "submit" ? act(people.owner, proven, "check") : proven;
}
/** Another run owner than the stored one, who can act in every scope here. */
const newOwner = () => people.dualStaff.userId;
const reasonOf = (run: WorkflowRunDetail, name: RunCommandName) =>
  name === "rename" || name === "changeOwner" ? run.allowedActions[name] : currentStep(run).allowedActions[name];

type Persona = "owner" | "deliveryDirector" | "designCto" | "deliveryStaff" | "dualStaff" | "designStaff" | "opsStaff";
type Standing = "leader" | "runOwner" | "stepPerson" | "reader" | "hidden";
const TAKES: Record<RunCommandName, readonly Standing[]> = {
  rename: ["leader", "runOwner"],
  changeOwner: ["leader"],
  check: ["leader", "runOwner", "stepPerson"],
  addEvidence: ["leader", "runOwner", "stepPerson"],
  withdrawEvidence: ["leader", "runOwner", "stepPerson"],
  complete: ["leader", "runOwner", "stepPerson"],
  submit: ["leader", "runOwner", "stepPerson"],
};
const SCOPES: readonly [string, RunScope, Record<Persona, Standing>][] = [
  ["a team", DELIVERY, { owner: "leader", deliveryDirector: "leader", designCto: "hidden", deliveryStaff: "runOwner", dualStaff: "stepPerson", designStaff: "reader", opsStaff: "hidden" }],
  ["a project of two teams", SHARED, { owner: "leader", deliveryDirector: "leader", designCto: "leader", deliveryStaff: "runOwner", dualStaff: "stepPerson", designStaff: "reader", opsStaff: "hidden" }],
  ["the organization", ORGANIZATION, { owner: "leader", deliveryDirector: "leader", designCto: "leader", deliveryStaff: "runOwner", dualStaff: "stepPerson", designStaff: "reader", opsStaff: "reader" }],
];

describe.each(SCOPES)("in %s", (_, scope, standings) => {
  it.each(RUN_COMMANDS)("%s is for exactly the people of KP-R1", async (name) => {
    if (scope === DELIVERY) await joinTeam(COORD_USERS.designStaff);
    let run = await prepared(name, scope);
    for (const [persona, standing] of Object.entries(standings) as [Persona, Standing][]) {
      const member = people[persona];
      const request = requestOf(name, run, newOwner());
      const label = `${name} by ${persona}`;
      if (standing === "hidden") {
        await writesNothing(async () => {
          const absent = await sendRequest(member, { ...request, path: request.path.replace(run.id, "absent-run") });
          const bodies = [absent, await sendRequest(member, request), await sendRequest(member, { ...request, body: { ...request.body, expectedVersion: 99 } })];
          const texts = await Promise.all(bodies.map(async (answer) => comparable(await expectApiError(answer, 404, "NOT_FOUND"))));
          expect(new Set(texts).size, label).toBe(1);
        });
        continue;
      }
      if (!TAKES[name].includes(standing)) {
        expect(reasonOf(await runOf(member, run.id), name), label).toEqual({ allowed: false, reason: null });
        await writesNothing(async () => {
          await expectApiError(await sendRequest(member, request), 403, "FORBIDDEN");
          // The right comes before the version.
          await expectApiError(await sendRequest(member, { ...request, body: { ...request.body, expectedVersion: 99 } }), 403, "FORBIDDEN");
        });
        continue;
      }
      expect(reasonOf(await runOf(member, run.id), name), label).toEqual({ allowed: true, reason: null });
      const answer = await done(await sendRequest(member, request));
      expect(answer.mutationId, label).not.toBeNull();
      expect(answer.version).toBe(run.version + 1);
      run = await prepared(name, scope);
    }
  });
});

it("gives a person of a later step no more than a reader", async () => {
  for (const name of RUN_COMMANDS) {
    const run = await start(people.owner, name === "submit" ? gated : plain, SHARED, { people: [{ stepKey: "two", userId: people.dualStaff.userId }] });
    const proven = await act(people.owner, run, "addEvidence");
    await writesNothing(async () => {
      await expectApiError(await sendRequest(people.dualStaff, requestOf(name, proven, newOwner())), 403, "FORBIDDEN");
      // Nor on that later step itself, which has no proof yet.
      if (name !== "withdrawEvidence") {
        if (name !== "rename" && name !== "changeOwner") {
          const read = await runOf(people.dualStaff, run.id);
          expect(read.steps.map(({ allowedActions }) => allowedActions[name]), name).toEqual(Array(2).fill({ allowed: false, reason: null }));
        }
        await expectApiError(await sendRequest(people.dualStaff, requestOf(name, proven, newOwner(), proven.steps[1])), 403, "FORBIDDEN");
      }
    });
  }
});

describe("every command", () => {
  it.each(RUN_COMMANDS)("%s checks the request first, then gives a lost answer again and refuses its key for anything else", async (name) => {
    const run = await prepared(name, SHARED);
    const other = await prepared(name, SHARED);
    const request = requestOf(name, run, newOwner());
    const key = `run-${name}-lost`;
    const send = (sent: Partial<typeof request> = {}, options: { key?: string | null } = { key }) => sendRequest(people.owner, { ...request, ...sent }, options);
    await writesNothing(async () => {
      for (const [body, field, sentKey] of [
        [request.body, "idempotencyKey", null],
        [request.body, "idempotencyKey", "no spaces"],
        [{ ...request.body, extra: 1 }, "extra", undefined],
        [{ ...request.body, expectedVersion: 0 }, "expectedVersion", undefined],
      ] as const) {
        const answer = await send({ body, path: request.path.replace(run.id, "absent-run") }, { key: sentKey });
        await expectApiError(answer, 422, "VALIDATION_FAILED", { fieldErrors: { [field]: messages } });
      }
      // The next number is no safe integer; it is only stale.
      await expectApiError(await send({ body: { ...request.body, expectedVersion: Number.MAX_SAFE_INTEGER } }), 409, "VERSION_CONFLICT");
      await expectApiError(await send({ body: { ...request.body, expectedVersion: run.version - 1 } }), 409, "VERSION_CONFLICT");
    });
    const first = await done(await send());
    expect(first).toMatchObject({ version: run.version + 1, mutationId: expect.any(String) as string });
    await writesNothing(async () => {
      expect(await done(await send())).toEqual(first);
      const elsewhere = requestOf(name, other, newOwner());
      for (const sent of [{ body: { ...request.body, expectedVersion: run.version + 1 } }, { path: elsewhere.path, body: { ...elsewhere.body, expectedVersion: run.version } }]) {
        await expectApiError(await send(sent), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
      }
      await expectApiError(await send({}, {}), 409, "VERSION_CONFLICT");
    });
    // Later changes show in the run, not in the version of the retry.
    await runSql("UPDATE workflow_run SET version = version + 5 WHERE id = ?", run.id);
    const late = await done(await send());
    expect([late.version, late.mutationId, late.run.version]).toEqual([first.version, first.mutationId, first.version + 5]);
    await runSql("UPDATE mutation_receipt SET created_at = '2026-01-01T00:00:00Z' WHERE idempotency_key = ?", key);
    await writesNothing(async () => expectApiError(await send(), 409, "IDEMPOTENCY_CONFLICT", { reason: "REPLAY_WINDOW_EXPIRED" }));
  });

  it("gives no lost answer to somebody who cannot see the run any more", async () => {
    const { deliveryDirector } = people;
    for (const name of RUN_COMMANDS) {
      const run = await prepared(name, SHARED);
      const send = () => sendRequest(deliveryDirector, requestOf(name, run, newOwner()), { key: `run-${name}-gone` });
      await done(await send());
      await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
      await writesNothing(async () => expectApiError(await send(), 404, "NOT_FOUND"));
      await joinTeam(COORD_USERS.deliveryDirector);
    }
  });

  it.each(RUN_COMMANDS)("%s writes nothing once access, the right or the project goes between check and write", async (name) => {
    const run = await prepared(name, SHARED);
    const member = people.deliveryDirector;
    const late = (change: () => Promise<unknown>) =>
      refusedAfter(change, (DB) => sendRequest(member, requestOf(name, run, newOwner()), { DB }));
    await expectApiError(await late(() => setMemberRole(COORD_USERS.deliveryDirector, "staff")), 403, "FORBIDDEN");
    await setMemberRole(COORD_USERS.deliveryDirector, "director");
    await expectApiError(await late(() => runSql("UPDATE project SET lifecycle = 'canceled' WHERE id = ?", COORD_PROJECTS.shared)), 422, "TRANSITION_REJECTED", {
      reason: "PROJECT_CLOSED",
    });
    await runSql("UPDATE project SET lifecycle = 'active' WHERE id = ?", COORD_PROJECTS.shared);
    await expectApiError(await late(() => runSql("UPDATE workflow_run SET version = version + 1 WHERE id = ?", run.id)), 409, "VERSION_CONFLICT");
    await runSql("UPDATE workflow_run SET version = version - 1 WHERE id = ?", run.id);
    const halted = "UPDATE workflow_run SET status = 'canceled', finished_at = created_at WHERE id = ?";
    await expectApiError(await late(() => runSql(halted, run.id)), 422, "TRANSITION_REJECTED", { reason: "RUN_NOT_ACTIVE" });
    await runSql("UPDATE workflow_run SET status = 'active', finished_at = NULL WHERE id = ?", run.id);
    await expectApiError(await late(() => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector)), 404, "NOT_FOUND");
  });

  it.each(["completed", "canceled", "archived"])("is refused in a project that is %s, and so is a start", async (closing) => {
    const runs = await Promise.all(RUN_COMMANDS.map((name) => prepared(name, SHARED)));
    await runSql(
      closing === "archived" ? "UPDATE project SET archived_at = created_at, archived_by_user_id = owner_user_id WHERE id = ?" : `UPDATE project SET lifecycle = '${closing}' WHERE id = ?`,
      COORD_PROJECTS.shared,
    );
    const refusal = { reason: "PROJECT_CLOSED" };
    try {
      await writesNothing(async () => {
        for (const [index, name] of RUN_COMMANDS.entries()) {
          const run = await runOf(people.owner, runs[index]?.id ?? "");
          expect(run).toMatchObject({ projectClosed: true, status: "active", needsReassignment: false });
          expect(reasonOf(run, name)).toEqual({ allowed: false, reason: "PROJECT_CLOSED" });
          await expectApiError(await sendRequest(people.owner, requestOf(name, run, newOwner())), 422, "TRANSITION_REJECTED", refusal);
          await expectApiError(await sendRequest(people.designStaff, requestOf(name, run, newOwner())), 403, "FORBIDDEN");
          await expectApiError(await sendRequest(people.opsStaff, requestOf(name, run, newOwner())), 404, "NOT_FOUND");
          await expectApiError(await sendRequest(people.owner, requestOf(name, { ...run, version: run.version - 1 }, newOwner())), 409, "VERSION_CONFLICT");
        }
        // A change of nothing passes every check too.
        const [first] = runs;
        const same = { name: first?.name, expectedVersion: first?.version };
        await expectApiError(await sendRun(people.owner, "PATCH", `${RUNS}/${first?.id}`, same), 422, "TRANSITION_REJECTED", refusal);
        await expectApiError(await sendRun(people.opsStaff, "POST", RUNS, startBody(plain, SHARED)), 422, "VALIDATION_FAILED", { fieldErrors: { scope: messages } });
        await expectApiError(await sendRun(people.deliveryStaff, "POST", RUNS, { ...startBody(plain, SHARED), workflowVersion: 2 }), 409, "VERSION_CONFLICT");
        await expectApiError(await sendRun(people.deliveryStaff, "POST", RUNS, startBody(plain, SHARED)), 422, "TRANSITION_REJECTED", refusal);
        // The state comes before the people.
        const wrong = startBody(plain, SHARED, { people: [{ stepKey: "gone", userId: "absent" }] });
        await expectApiError(await sendRun(people.deliveryStaff, "POST", RUNS, wrong), 422, "TRANSITION_REJECTED", refusal);
      });
    } finally {
      await runSql("UPDATE project SET archived_at = NULL, archived_by_user_id = NULL WHERE id = ?", COORD_PROJECTS.shared);
    }
  });

  const RUN_STATES = [
    ["paused", "paused_at = created_at", "active"],
    ["failed", "paused_at = NULL", "failed"],
    ["completed", "finished_at = created_at", "completed"],
    ["canceled", "finished_at = created_at", "active"],
  ] as const;
  it.each(RUN_STATES)("follows Register C in a run that is %s", async (status, columns, stepStatus) => {
    for (const name of RUN_COMMANDS) {
      const run = await prepared(name, SHARED);
      if (stepStatus === "completed") {
        await runSql("UPDATE workflow_run_step SET status = 'completed', finished_at = created_at, finished_by_user_id = assignee_user_id WHERE run_id = ?", run.id);
      } else {
        await runSql("UPDATE workflow_run_step SET status = ? WHERE id = ?", stepStatus, currentStep(run).id);
      }
      await runSql(`UPDATE workflow_run SET status = ?, ${columns} WHERE id = ?`, status, run.id);
      const read = await runOf(people.owner, run.id);
      const step = read.steps[0];
      const request = requestOf(name, read, newOwner(), step);
      const renames = name === "rename" || name === "changeOwner";
      const shown = renames ? read.allowedActions[name] : step?.allowedActions[name];
      if (renames && (status === "paused" || status === "failed")) {
        expect(shown).toEqual({ allowed: true, reason: null });
        expect((await done(await sendRequest(people.owner, request))).run.status).toBe(status);
      } else {
        expect(shown, name).toEqual({ allowed: false, reason: "RUN_NOT_ACTIVE" });
        await writesNothing(async () => {
          await expectApiError(await sendRequest(people.owner, request), 422, "TRANSITION_REJECTED", { reason: "RUN_NOT_ACTIVE" });
          await expectApiError(await sendRequest(people.owner, { ...request, body: { ...request.body, expectedVersion: read.version - 1 } }), 409, "VERSION_CONFLICT");
          if (name === "rename") {
            const same = { ...request.body, name: read.name };
            await expectApiError(await sendRequest(people.owner, { ...request, body: same }), 422, "TRANSITION_REJECTED", { reason: "RUN_NOT_ACTIVE" });
          }
        });
      }
    }
  });

  it.each(["in_review", "completed", "pending"] as const)("touches no step that is %s", async (status) => {
    for (const name of ["check", "addEvidence", "withdrawEvidence", "complete", "submit"] as const) {
      let run = await prepared("submit", SHARED);
      const reviewed = await act(people.owner, run, "submit");
      let step = reviewed.steps[status === "pending" ? 1 : 0];
      if (status === "completed") {
        await runSql("UPDATE workflow_run_step SET status = 'completed', finished_at = submitted_at, finished_by_user_id = submitted_by_user_id WHERE id = ?", step?.id);
        await runSql("UPDATE workflow_run_step SET status = 'active', activated_at = created_at WHERE id = ?", reviewed.steps[1]?.id);
      }
      if (status === "pending") {
        // Planted: no command adds proof to a step that has not begun.
        await runSql(
          "INSERT INTO workflow_step_evidence (id, run_step_id, attempt, kind, url, added_by_user_id) VALUES (?, ?, 1, 'external_url', 'https://example.test/early', ?)",
          crypto.randomUUID(),
          step?.id,
          people.owner.userId,
        );
      }
      run = await runOf(people.owner, run.id);
      step = run.steps.find(({ id }) => id === step?.id);
      expect(step?.status).toBe(status);
      expect(step?.evidence).toHaveLength(1);
      expect(step?.allowedActions[name]).toEqual({ allowed: false, reason: "STEP_NOT_CURRENT" });
      await writesNothing(async () => {
        await expectApiError(await sendRequest(people.owner, requestOf(name, run, "", step)), 422, "TRANSITION_REJECTED", { reason: "STEP_NOT_CURRENT" });
        await expectApiError(await sendRequest(people.owner, requestOf(name, { ...run, version: run.version - 1 }, "", step)), 409, "VERSION_CONFLICT");
      });
    }
  });

  it("answers a step or proof of another run, an absent and an over-long one with the same 404", async () => {
    const run = await prepared("complete", SHARED);
    const other = await prepared("complete", SHARED);
    const [step, foreign] = [currentStep(run), currentStep(other)];
    const long = encodeURIComponent("\u{1f600}".repeat(128));
    await writesNothing(async () => {
      const texts = new Set<string>();
      for (const name of ["check", "addEvidence", "withdrawEvidence", "complete", "submit"] as const) {
        const request = requestOf(name, run);
        const [mine, theirs] = name === "withdrawEvidence" ? [step.evidence[0]?.id ?? "", foreign.evidence[0]?.id ?? ""] : [step.id, foreign.id];
        for (const id of [theirs, "absent", long]) {
          texts.add(comparable(await expectApiError(await sendRequest(people.owner, { ...request, path: request.path.replace(mine, id) }), 404, "NOT_FOUND")));
        }
        texts.add(comparable(await expectApiError(await sendRequest(people.owner, { ...request, path: request.path.replace(run.id, long) }), 404, "NOT_FOUND")));
      }
      expect(texts.size).toBe(1);
    });
  });
});

describe("the name and the owner of a run", () => {
  it("changes both with one event, names only the changed columns and asks for an able person", async () => {
    const { deliveryDirector, deliveryStaff, dualStaff } = people;
    const run = await start(deliveryStaff, plain, DELIVERY);
    const patch = (member: typeof deliveryStaff, body: object, expectedVersion = 1) => sendRun(member, "PATCH", `${RUNS}/${run.id}`, { ...body, expectedVersion });
    const texts = new Set<string>();
    const refusal = { fieldErrors: { ownerUserId: [RUN_PERSON_NOT_ELIGIBLE_MESSAGE] } };
    await setMemberStatus(COORD_USERS.dualStaff, "suspended");
    await writesNothing(async () => {
      const answer = await patch(deliveryDirector, { ownerUserId: dualStaff.userId, name: "Other" });
      texts.add(comparable(await expectApiError(answer, 422, "VALIDATION_FAILED", refusal)));
    });
    await setMemberStatus(COORD_USERS.dualStaff, "active");
    await writesNothing(async () => {
      for (const ownerUserId of [people.opsStaff.userId, "absent-person", "\u{1f600}".repeat(128)]) {
        const answer = await patch(deliveryDirector, { ownerUserId, name: "Other" });
        texts.add(comparable(await expectApiError(answer, 422, "VALIDATION_FAILED", refusal)));
        // The run owner may rename, and learns nothing about the person they named.
        await expectApiError(await patch(deliveryStaff, { ownerUserId, name: "Other" }), 403, "FORBIDDEN");
      }
      expect(texts.size).toBe(1);
      // Naming an owner needs the right, also the present one.
      await expectApiError(await patch(deliveryStaff, { ownerUserId: deliveryStaff.userId }), 403, "FORBIDDEN");
      await expectApiError(await patch(deliveryStaff, {}), 422, "VALIDATION_FAILED", { fieldErrors: { body: messages } });
      // Nothing to change: no write, but every check before it.
      const same = { name: "Synthetic run", ownerUserId: deliveryStaff.userId };
      expect(await done(await patch(deliveryDirector, same))).toEqual({ ok: true, run: await runOf(deliveryDirector, run.id), version: 1, mutationId: null });
      await expectApiError(await patch(deliveryDirector, same, 2), 409, "VERSION_CONFLICT");
      await expectApiError(await patch(dualStaff, { name: "Synthetic run" }), 403, "FORBIDDEN");
    });
    const both = await done(await patch(deliveryDirector, { name: " Private new name ", ownerUserId: dualStaff.userId }));
    expect(both.run).toMatchObject({ name: "Private new name", owner: { id: dualStaff.userId }, version: 2 });
    expect(await readRows("SELECT kind FROM workflow_run_event WHERE run_id = ? ORDER BY rowid", run.id)).toEqual([{ kind: "run_started" }, { kind: "run_owner_changed" }]);
    await done(await patch(dualStaff, { name: "Private last name" }, 2));
    const messagesOf = await readRows<{ payload_json: string }>("SELECT payload_json FROM outbox_event WHERE event_type = 'workflow_run.updated' AND resource_id = ? ORDER BY rowid", run.id);
    expect(messagesOf).toHaveLength(2);
    expect(messagesOf[0]?.payload_json).toContain("owner_user_id");
    expect(messagesOf[1]?.payload_json).not.toContain("owner_user_id");
    const tables = await Promise.all(["audit_event", "outbox_event", "mutation_receipt"].map((table) => readRows(`SELECT * FROM ${table}`)));
    expect(JSON.stringify(tables)).not.toMatch(/private/i);
    expect((await readRows<{ kind: string }>("SELECT kind FROM workflow_run_event WHERE run_id = ? ORDER BY rowid", run.id)).at(-1)).toEqual({ kind: "run_renamed" });
  });

  it("tells the new owner of a failed run, but neither the actor nor anybody about a run that did not fail", async () => {
    const { deliveryDirector, deliveryStaff, dualStaff } = people;
    const begin = async (status: "active" | "paused" | "failed") => {
      const run = await start(deliveryStaff, plain, DELIVERY);
      if (status === "failed") await runSql("UPDATE workflow_run_step SET status = 'failed' WHERE id = ?", currentStep(run).id);
      await runSql("UPDATE workflow_run SET status = ?, paused_at = ? WHERE id = ?", status, status === "paused" ? run.startedAt : null, run.id);
      return run;
    };
    const failed = await begin("failed");
    let run = await act(deliveryDirector, failed, "changeOwner", {}, dualStaff.userId);
    const told = [[dualStaff.userId, "workflow_run_failed", null, 2]];
    const versionsOf = async ({ id }: WorkflowRunDetail) => (await readRows<{ version: number; state_version: number }>("SELECT version, state_version FROM workflow_run WHERE id = ?", id))[0];
    expect(await alertsOf(run.id)).toEqual(told);
    // An alert is open while `state_version` is not above its `source_version`: the owner before is solved, the new one is not.
    expect(await versionsOf(run)).toEqual({ version: 2, state_version: 2 });
    run = await act(deliveryDirector, run, "rename");
    expect(await versionsOf(run)).toEqual({ version: 3, state_version: 2 });
    // The present owner once more changes nothing.
    run = await act(deliveryDirector, run, "changeOwner", {}, dualStaff.userId);
    expect(await versionsOf(run)).toEqual({ version: 3, state_version: 2 });
    run = await act(deliveryDirector, run, "changeOwner", {}, deliveryDirector.userId);
    expect(await versionsOf(run)).toEqual({ version: 4, state_version: 4 });
    expect(run).toMatchObject({ status: "failed", owner: { id: deliveryDirector.userId } });
    expect(await alertsOf(run.id)).toEqual(told);
    for (const status of ["active", "paused"] as const) {
      let other = await act(deliveryDirector, await begin(status), "changeOwner", {}, dualStaff.userId);
      expect(other.status).toBe(status);
      // A new owner is a new assignment in every status (`KP-R6`), a new name is not.
      expect(await versionsOf(other)).toEqual({ version: 2, state_version: 2 });
      other = await act(deliveryDirector, other, "rename");
      expect(await versionsOf(other)).toEqual({ version: 3, state_version: 2 });
      expect(await alertsOf(other.id)).toEqual([]);
    }
  });
});

const READS = (id: string) => [`${RUNS}/${id}`, `${RUNS}/${id}/events`, `${RUNS}/${id}/events?unknown=1`];

it("answers the neutral 404 to everybody while the module is off, before the request, its key or its receipt is read", async () => {
  const { owner } = people;
  const absent = comparable(await expectApiError(await sendRun(owner, "GET", `${RUNS}/absent`), 404, "NOT_FOUND"));
  const sent: { method: "GET" | "POST" | "PATCH" | "PUT"; path: string; body: unknown; key: string }[] = [];
  const startKey = "module-off-start";
  const body = startBody(plain, SHARED);
  const { run } = await done(await sendRun(owner, "POST", RUNS, body, { key: startKey }), 201);
  sent.push({ method: "POST", path: RUNS, body, key: startKey });
  for (const name of RUN_COMMANDS) {
    const request = requestOf(name, await prepared(name, SHARED), newOwner());
    const key = `module-off-${name}`;
    await done(await sendRequest(owner, request, { key }));
    sent.push({ ...request, key });
  }
  await runSql("UPDATE workspace_module SET enabled = 0 WHERE id = 'workflows'");
  await writesNothing(async () => {
    const answers: Response[] = [];
    for (const { method, path, body: sentBody, key } of sent) {
      answers.push(await sendRun(owner, method, path, sentBody, { key }), await sendRun(owner, method, path, sentBody, { key: null }), await sendRun(owner, method, path, {}));
    }
    for (const path of READS(run.id)) answers.push(await sendRun(owner, "GET", path));
    for (const answer of answers) expect(comparable(await expectApiError(answer, 404, "NOT_FOUND"))).toBe(absent);
  });
});

it("takes no access token and no dry run on any route", async () => {
  const { token } = await insertPat({ userId: people.owner.userId });
  const requests: { method: RunMethod; path: string; body: object }[] = [{ method: "POST", path: RUNS, body: startBody(plain, SHARED) }];
  for (const name of RUN_COMMANDS) requests.push(requestOf(name, await prepared(name, SHARED), newOwner()));
  const run = await prepared("rename", SHARED);
  for (const path of READS(run.id)) requests.push({ method: "GET", path, body: {} });
  // All tables, apart from the last use of the token itself.
  const rows = async () => ({ ...(await everyRow()), personal_access_token: [] });
  const before = await rows();
  for (const { method, path, body } of requests) {
    expect((await patApi(token, path, { method, body })).status, `${method} ${path}`).toBe(403);
    const dry = await sendRun(people.owner, method, `${path}${path.includes("?") ? "&" : "?"}${DRY_RUN_QUERY_PARAM}=1`, method === "GET" ? undefined : body);
    await expectApiError(dry, 422, "VALIDATION_FAILED", { fieldErrors: { [DRY_RUN_QUERY_PARAM]: messages }, reason: INTEGRATION_REJECTION_REASONS.dryRunUnsupported });
  }
  expect(await rows()).toEqual(before);
});
