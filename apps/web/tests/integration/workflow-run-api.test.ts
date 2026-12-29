import { addCalendarDays, toWibCalendarDate } from "@dotteam/shared";
import type { WorkflowRunDetail } from "@dotteam/shared/contracts/workflow-runs";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  RUN_PERSON_NOT_ELIGIBLE_MESSAGE,
  RUN_SCOPE_NOT_FOUND_MESSAGE,
  RUN_STEP_UNKNOWN_MESSAGE,
  RUN_WORKFLOW_NOT_USABLE_MESSAGE,
} from "../../src/lib/workflows/run-commands";
import { expectApiError } from "../helpers/api-envelope";
import { GUARDED_WRITE, beforeBatch, writeTogether } from "../helpers/conversation-race";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  setMemberStatus,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { insertStatement, readRows } from "../helpers/db-process-rows";
import { everyRow } from "../helpers/integrations-security-fixture";
import { sendFileRequest } from "../helpers/files-fixtures";
import {
  DELIVERY,
  DESIGN,
  ORGANIZATION,
  archiveTemplate,
  comparable,
  createTemplate,
  draftStep,
  publishDraft,
  publishedTemplate,
  refusedAfter,
  rowsWritten,
  runSql,
  saveDraft,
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
  startBody,
  stepRowsOf,
  upload,
  type RunScope,
} from "../helpers/workflow-run-fixture";

// TASK-140 (FR-08, AC-10, AC-INT-03, AC-INT-04, DEC-023, DEC-028): starting a
// run and finishing its steps. Who may do what is in
// `workflow-run-api-rights.test.ts`, ticks and proof are in
// `workflow-run-api-steps.test.ts`, what a reader gets is in
// `workflow-run-api-read.test.ts`.

const messages = [expect.any(String)] as string[];
let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(resetRunRows);

const DONE = "https://example.test/private-result";
/** A file step, a link step and a step with ticks. */
const THREE_STEPS = [
  draftStep("photo", { evidenceRule: "file", dueInDays: 2, instructions: "Private instructions" }),
  draftStep("report", { evidenceRule: "external_url" }),
  draftStep("tidy", { evidenceRule: "checklist", dueInDays: 0, checklist: [{ key: "desk", label: "Private desk" }, { key: "door", label: "Private door" }] }),
];
const TWO_STEPS = [draftStep("one"), draftStep("two", { dueInDays: 1 })];
const ownerOf = ({ owner }: WorkflowRunDetail) => owner.id;
const peopleOf = ({ steps }: WorkflowRunDetail) => steps.map(({ assignee }) => assignee.id);
const statusesOf = ({ steps }: WorkflowRunDetail) => steps.map(({ status }) => status);

describe("a run without any document", () => {
  it.each([
    ["a team", DELIVERY, DELIVERY, "deliveryStaff", "dualStaff", { scopeType: "team", team: { id: COORD_TEAMS.delivery, name: "Team delivery" } }],
    ["the organization", ORGANIZATION, ORGANIZATION, "deliveryDirector", "designStaff", { scopeType: "organization" }],
    ["a project of two teams", ORGANIZATION, SHARED, "deliveryStaff", "designStaff", { scopeType: "project", project: { id: COORD_PROJECTS.shared, name: expect.any(String) as string } }],
  ] as const)("goes from start to end for %s", async (_, home, scope, starterName, secondName, label) => {
    const [starter, second] = [people[starterName], people[secondName]];
    const template = await publishedTemplate(people.owner, home, "Private template", THREE_STEPS);
    const today = toWibCalendarDate(new Date().toISOString());
    let run = await start(starter, template, scope, { name: "  Private run ", people: [{ stepKey: "report", userId: second.userId }] });
    expect(run).toMatchObject({
      name: "Private run",
      scope: label,
      projectClosed: false,
      status: "active",
      workflow: { id: template.id, name: "Private template", version: 1 },
      owner: { id: starter.userId, name: starter.name },
      needsReassignment: false,
      stepCount: 3,
      newerVersion: null,
      startedBy: { id: starter.userId, name: starter.name },
      pausedAt: null,
      finishedAt: null,
      version: 1,
    });
    expect(run.steps.map(({ stepKey, position, status, attempt, setAside }) => [stepKey, position, status, attempt, setAside])).toEqual([
      ["photo", 1, "active", 1, false],
      ["report", 2, "pending", 1, false],
      ["tidy", 3, "pending", 1, false],
    ]);
    expect(peopleOf(run)).toEqual([starter.userId, second.userId, starter.userId]);
    expect(run.steps.map(({ dueOn }) => dueOn)).toEqual([addCalendarDays(today, 2), null, null]);
    expect(await alertsOf(run.id)).toEqual([]);
    const [photo, report, tidy] = run.steps.map(({ id }) => id) as [string, string, string];

    const { revisionId } = await upload(starter, "site.png");
    run = await ran(
      await sendRun(starter, "POST", `${RUNS}/${run.id}/steps/${photo}/evidence`, { kind: "file_revision", fileRevisionId: revisionId, label: " Private label ", expectedVersion: 1 }),
    );
    expect(run.steps[0]?.evidence).toMatchObject([
      { kind: "file_revision", attempt: 1, label: "Private label", addedBy: { id: starter.userId }, withdrawnAt: null, file: { revisionId, filename: "site.png", deleted: false } },
    ]);
    run = await act(starter, run, "complete");
    expect(statusesOf(run)).toEqual(["completed", "active", "pending"]);
    expect(run.steps[0]).toMatchObject({ finishedBy: { id: starter.userId }, finishedAt: expect.any(String) as string, approvedBy: null });
    expect(await alertsOf(run.id)).toEqual([[second.userId, "workflow_step_assigned", report, 2]]);

    run = await act(second, run, "addEvidence", { url: DONE });
    run = await act(second, run, "complete");
    expect(statusesOf(run)).toEqual(["completed", "completed", "active"]);
    expect(run.steps[2]?.dueOn).toBe(toWibCalendarDate(run.steps[2]?.activatedAt ?? ""));
    const alerts = [
      [second.userId, "workflow_step_assigned", report, 2],
      [starter.userId, "workflow_step_assigned", tidy, 2],
    ];
    expect(await alertsOf(run.id)).toEqual(alerts);

    run = await act(starter, run, "check");
    run = await act(starter, run, "complete");
    expect(run).toMatchObject({ status: "completed", version: 7, finishedAt: expect.any(String) as string });
    expect(statusesOf(run)).toEqual(["completed", "completed", "completed"]);
    expect(await alertsOf(run.id)).toEqual(alerts);
    expect(await runOf(starter, run.id)).toEqual(run);

    const { items } = await eventsOf(second, run.id);
    expect(items.map(({ kind, actor, step }) => [kind, actor.id, step?.id ?? null]).reverse()).toEqual([
      ["run_started", starter.userId, null],
      ["step_evidence_added", starter.userId, photo],
      ["step_completed", starter.userId, photo],
      ["step_evidence_added", second.userId, report],
      ["step_completed", second.userId, report],
      ["step_checks_changed", starter.userId, tidy],
      ["step_completed", starter.userId, tidy],
    ]);
    // Who did what, without a word that somebody typed.
    const tables = await Promise.all(["audit_event", "outbox_event", "mutation_receipt"].map((table) => readRows(`SELECT * FROM ${table}`)));
    expect(JSON.stringify(tables)).toContain(run.id);
    expect(JSON.stringify(tables)).not.toMatch(/private|desk|door|photo|report|tidy/i);
  });

  it("keeps the version that began each state", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "States", TWO_STEPS);
    let run = await start(people.deliveryStaff, template, DELIVERY);
    run = await act(people.deliveryStaff, run, "addEvidence");
    run = await act(people.deliveryStaff, run, "complete");
    // The next step is the completer's own, so nobody is told.
    expect(currentStep(run).assignee.id).toBe(people.deliveryStaff.userId);
    expect(await alertsOf(run.id)).toEqual([]);
    run = await act(people.deliveryStaff, run, "addEvidence");
    expect((await stepRowsOf(run.id)).map((row) => [row.version, row.state_version])).toEqual([[3, 3], [3, 2]]);
    const stateOfRun = () => readRows("SELECT version, state_version FROM workflow_run WHERE id = ?", run.id);
    expect(await stateOfRun()).toEqual([{ version: 4, state_version: 1 }]);
    run = await act(people.deliveryDirector, run, "changeOwner", {}, people.dualStaff.userId);
    expect(await stateOfRun()).toEqual([{ version: 5, state_version: 5 }]);
    run = await act(people.deliveryDirector, run, "rename");
    expect(await stateOfRun()).toEqual([{ version: 6, state_version: 5 }]);
    run = await act(people.dualStaff, run, "complete");
    expect(run.status).toBe("completed");
    expect(await stateOfRun()).toEqual([{ version: 7, state_version: 7 }]);
  });
});

describe("starting", () => {
  it("writes the run, its steps, one event and one alert for the first person", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Rows", TWO_STEPS);
    let run: WorkflowRunDetail | undefined;
    const written = await rowsWritten(async () => {
      run = await start(people.deliveryStaff, template, DELIVERY, { people: [{ stepKey: "one", userId: people.dualStaff.userId }] });
    });
    expect(written).toEqual({ ...ONE_COMMAND, workflow_run: 1, workflow_run_step: 2, notification: 1, audit_event: 1, outbox_event: 1 });
    expect(await alertsOf(run?.id ?? "")).toEqual([[people.dualStaff.userId, "workflow_step_assigned", run?.steps[0]?.id, 1]]);
  });

  it("gives a team, a project and the organization to those who may start there", async () => {
    const template = await publishedTemplate(people.owner, ORGANIZATION, "Everybody", TWO_STEPS);
    const OPS = { scopeType: "project", projectId: COORD_PROJECTS.ops } as const;
    for (const [member, scope] of [
      [people.deliveryStaff, DELIVERY],
      [people.deliveryStaff, SHARED],
      [people.opsStaff, OPS],
      [people.designCto, ORGANIZATION],
      [people.owner, DESIGN],
    ] as const) {
      expect(ownerOf(await start(member, template, scope))).toBe(member.userId);
    }
    const hidden = { fieldErrors: { scope: [RUN_SCOPE_NOT_FOUND_MESSAGE] } };
    await writesNothing(async () => {
      const send = (member: CoordinationApiMember, scope: RunScope, extra: object = {}) =>
        sendRun(member, "POST", RUNS, startBody(template, scope, extra));
      await expectApiError(await send(people.deliveryStaff, ORGANIZATION), 403, "FORBIDDEN");
      // Another run owner is a matter of leading the scope, whoever is named; the starter's own id is not.
      for (const ownerUserId of [people.dualStaff.userId, people.opsStaff.userId, "absent-person", "\u{1f600}".repeat(128)]) {
        await expectApiError(await send(people.deliveryStaff, DELIVERY, { ownerUserId }), 403, "FORBIDDEN");
      }
      await expectApiError(await send(people.designCto, SHARED, { ownerUserId: people.opsStaff.userId }), 422, "VALIDATION_FAILED", {
        fieldErrors: { ownerUserId: [RUN_PERSON_NOT_ELIGIBLE_MESSAGE] },
      });
      const bodies = new Set<string>();
      for (const scope of [
        DESIGN,
        { scopeType: "team", teamId: "absent-team" },
        { scopeType: "team", teamId: "\u{1f600}".repeat(128) },
        { scopeType: "project", projectId: COORD_PROJECTS.designPrivate },
        { scopeType: "project", projectId: "absent-project" },
      ] as const) {
        bodies.add(comparable(await expectApiError(await send(people.deliveryStaff, scope), 422, "VALIDATION_FAILED", hidden)));
      }
      expect(bodies.size).toBe(1);
    });
    const own = await start(people.deliveryStaff, template, DELIVERY, { ownerUserId: people.deliveryStaff.userId });
    expect(ownerOf(own)).toBe(people.deliveryStaff.userId);
    const led = await start(people.deliveryDirector, template, DELIVERY, { ownerUserId: people.dualStaff.userId });
    expect([ownerOf(led), ...peopleOf(led)]).toEqual(Array(3).fill(people.dualStaff.userId));
    expect(await alertsOf(led.id)).toHaveLength(1);
  });

  it("gives one field error for a template that is hidden, absent, unpublished, archived or of another team", async () => {
    const ofDelivery = await publishedTemplate(people.owner, DELIVERY, "Delivery only", TWO_STEPS);
    const ofDesign = await publishedTemplate(people.owner, DESIGN, "Design only", TWO_STEPS);
    const archived = await archiveTemplate(people.owner, await publishedTemplate(people.owner, DELIVERY, "Archived", TWO_STEPS));
    const unpublished = await saveDraft(people.owner, await createTemplate(people.owner, DELIVERY, "Only a draft"), { draftSteps: TWO_STEPS });
    const refusal = { fieldErrors: { workflowId: [RUN_WORKFLOW_NOT_USABLE_MESSAGE] } };
    await writesNothing(async () => {
      const bodies = new Set<string>();
      for (const [member, workflowId, scope] of [
        [people.deliveryStaff, unpublished.id, DELIVERY],
        [people.owner, unpublished.id, DELIVERY],
        [people.deliveryStaff, ofDesign.id, DELIVERY],
        [people.dualStaff, ofDelivery.id, DESIGN],
        [people.owner, ofDelivery.id, DESIGN],
        [people.owner, ofDelivery.id, ORGANIZATION],
        [people.owner, ofDelivery.id, { scopeType: "project", projectId: COORD_PROJECTS.designPrivate }],
        [people.owner, archived.id, DELIVERY],
        [people.owner, "absent-workflow", DELIVERY],
        [people.owner, "\u{1f600}".repeat(128), DELIVERY],
      ] as const) {
        const answer = await sendRun(member, "POST", RUNS, { ...startBody(ofDelivery, scope), workflowId });
        bodies.add(comparable(await expectApiError(answer, 422, "VALIDATION_FAILED", refusal)));
      }
      expect(bodies.size).toBe(1);
    });
  });

  it("names every wrong person and step at once, hidden and absent people alike", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "People", TWO_STEPS);
    await setMemberStatus(COORD_USERS.dualStaff, "suspended");
    const notEligible = [RUN_PERSON_NOT_ELIGIBLE_MESSAGE];
    const send = (extra: object, member = people.deliveryDirector) => sendRun(member, "POST", RUNS, startBody(template, DELIVERY, extra));
    await writesNothing(async () => {
      for (const userId of [people.opsStaff.userId, people.dualStaff.userId, "absent-person", "\u{1f600}".repeat(128)]) {
        await expectApiError(await send({ people: [{ stepKey: "one", userId: people.deliveryStaff.userId }, { stepKey: "two", userId }] }), 422, "VALIDATION_FAILED", {
          fieldErrors: { "people.1.userId": notEligible },
        });
      }
      const all = { ownerUserId: people.opsStaff.userId, people: [{ stepKey: "gone", userId: people.deliveryStaff.userId }, { stepKey: "lost", userId: "absent-person" }] };
      await expectApiError(await send(all), 422, "VALIDATION_FAILED", {
        fieldErrors: {
          ownerUserId: notEligible,
          "people.0.stepKey": [RUN_STEP_UNKNOWN_MESSAGE],
          "people.1.stepKey": [RUN_STEP_UNKNOWN_MESSAGE],
          "people.1.userId": notEligible,
        },
      });
      await expectApiError(await send({ people: [{ stepKey: "gone", userId: people.deliveryStaff.userId }] }), 422, "VALIDATION_FAILED", {
        fieldErrors: { "people.0.stepKey": [RUN_STEP_UNKNOWN_MESSAGE] },
      });
    });
  });

  it("checks the request first", async () => {
    const template = await publishedTemplate(people.owner, DESIGN, "Shapes", TWO_STEPS);
    // Nothing here is one that the sender can see.
    const hidden = startBody(template, DESIGN);
    const twice = [{ stepKey: "one", userId: "a" }, { stepKey: "one", userId: "b" }];
    await writesNothing(async () => {
      for (const [body, field, key] of [
        [{ ...hidden, name: " " }, "name", undefined],
        [{ ...hidden, extra: 1 }, "extra", undefined],
        [{ ...hidden, workflowVersion: 0 }, "workflowVersion", undefined],
        [{ ...hidden, scope: { scopeType: "team" } }, "scope", undefined],
        [{ ...hidden, people: twice }, "people", undefined],
        ["{", "body", undefined],
        [hidden, "idempotencyKey", null],
        [hidden, "idempotencyKey", "no spaces"],
      ] as const) {
        const answer = await sendRun(people.deliveryStaff, "POST", RUNS, body, { key });
        await expectApiError(answer, 422, "VALIDATION_FAILED", { fieldErrors: { [field]: messages } });
      }
    });
  });

  it("starts thirty steps for thirty people and another run owner", async () => {
    const ids = Array.from({ length: 30 }, (_, index) => `run-person-${index}`);
    await env.DB.batch(
      ids.flatMap((id) => [
        insertStatement("user", { id, name: `Synthetic ${id}`, email: `${id}@example.test` }),
        insertStatement("member", { id: `member-${id}`, user_id: id, role: "staff", status: "active" }),
      ]),
    );
    try {
      const keys = ids.map((_, index) => `step-${index}`);
      const template = await publishedTemplate(people.owner, ORGANIZATION, "Thirty", keys.map((key) => draftStep(key)));
      const run = await start(people.deliveryDirector, template, ORGANIZATION, {
        ownerUserId: people.opsStaff.userId,
        people: keys.map((stepKey, index) => ({ stepKey, userId: ids[index] })),
      });
      expect(ownerOf(run)).toBe(people.opsStaff.userId);
      expect(peopleOf(run)).toEqual(ids);
      expect(run.steps.map(({ stepKey }) => stepKey)).toEqual(keys);
      expect(await alertsOf(run.id)).toEqual([["run-person-0", "workflow_step_assigned", run.steps[0]?.id, 1]]);
      const next = await act(people.opsStaff, run, "complete");
      expect(currentStep(next).assignee.id).toBe("run-person-1");
    } finally {
      await resetRunRows();
      await env.DB.batch([
        env.DB.prepare("DELETE FROM member WHERE user_id GLOB 'run-person-*'"),
        env.DB.prepare("DELETE FROM user WHERE id GLOB 'run-person-*'"),
      ]);
    }
  });

  it("gives a retry the first result, a field error once the run is hidden, and refuses the key for another request", async () => {
    const template = await publishedTemplate(people.owner, ORGANIZATION, "Retried", TWO_STEPS);
    const body = startBody(template, DELIVERY);
    const send = (sent: object = body) => sendRun(people.deliveryStaff, "POST", RUNS, sent, { key: "run-start-lost" });
    const first = await done(await send(), 201);
    const later = await act(people.deliveryDirector, first.run, "complete");
    const replays = async () => {
      const replay = await done(await send(), 201);
      expect(replay).toEqual({ ok: true, run: await runOf(people.deliveryStaff, first.run.id), version: 1, mutationId: first.mutationId });
    };
    await writesNothing(async () => {
      await replays();
      for (const other of [{ name: "Other" }, { ownerUserId: people.deliveryStaff.userId }, { scope: SHARED }]) {
        await expectApiError(await send({ ...body, ...other }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
      }
    });
    expect((await runOf(people.deliveryStaff, first.run.id)).version).toBe(later.version);
    // A newer version does not undo what was started.
    await publishDraft(people.owner, await saveDraft(people.owner, template, { description: "Second" }), "Second");
    await writesNothing(replays);
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
    await writesNothing(async () =>
      expectApiError(await send(), 422, "VALIDATION_FAILED", { fieldErrors: { scope: [RUN_SCOPE_NOT_FOUND_MESSAGE] } }),
    );
  });

  it("starts one run when the same request arrives twice at once", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Twice", TWO_STEPS);
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all(
        databases.map(({ DB }) => sendRun(people.deliveryStaff, "POST", RUNS, startBody(template, DELIVERY), { key: "run-start-twice", DB })),
      );
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    const [one, two] = await Promise.all(answers.map((answer) => done(answer, 201)));
    expect(one).toEqual(two);
    expect(written).toEqual({ ...ONE_COMMAND, workflow_run: 1, workflow_run_step: 2, audit_event: 1, outbox_event: 1 });
  });

  it("starts no run without steps when its version is published while the request runs", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Just now", TWO_STEPS);
    const drafted = await saveDraft(people.owner, template, { description: "Second" });
    const chosen = [{ stepKey: "two", userId: people.dualStaff.userId }];
    // The guard first reads its state after the steps of the version were read.
    const { DB, fired } = beforeBatch(/"gate_template"."latest_version" = \?/, () => publishDraft(people.owner, drafted, "Second"));
    const body = { ...startBody(template, DELIVERY, { people: chosen }), workflowVersion: 2 };
    await expectApiError(await sendRun(people.deliveryStaff, "POST", RUNS, body, { DB, key: "run-start-early" }), 409, "VERSION_CONFLICT");
    expect(fired()).toBe(true);
    expect(await readRows("SELECT id FROM workflow_run")).toEqual([]);
    const run = await ran(await sendRun(people.deliveryStaff, "POST", RUNS, body, { key: "run-start-early" }), 201);
    expect(statusesOf(run)).toEqual(["active", "pending"]);
  });

  it("writes nothing when what it stands on changes between check and write", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Late", TWO_STEPS);
    const { deliveryDirector, dualStaff } = people;
    const body = startBody(template, SHARED, { ownerUserId: people.designStaff.userId, people: [{ stepKey: "two", userId: dualStaff.userId }] });
    const late = async (change: () => Promise<unknown>, sent: object = body) =>
      refusedAfter(change, (DB) => sendRun(deliveryDirector, "POST", RUNS, sent, { DB }));
    await expectApiError(await late(() => setMemberStatus(COORD_USERS.dualStaff, "suspended")), 422, "VALIDATION_FAILED", {
      fieldErrors: { "people.0.userId": [RUN_PERSON_NOT_ELIGIBLE_MESSAGE] },
    });
    await setMemberStatus(COORD_USERS.dualStaff, "active");
    await expectApiError(await late(() => setMemberRole(COORD_USERS.deliveryDirector, "staff")), 403, "FORBIDDEN");
    await setMemberRole(COORD_USERS.deliveryDirector, "director");
    await expectApiError(await late(() => runSql("UPDATE project SET lifecycle = 'completed' WHERE id = ?", COORD_PROJECTS.shared)), 422, "TRANSITION_REJECTED", {
      reason: "PROJECT_CLOSED",
    });
    await runSql("UPDATE project SET lifecycle = 'active' WHERE id = ?", COORD_PROJECTS.shared);
    const next = () => saveDraft(people.owner, template, { description: "New" }).then((saved) => publishDraft(people.owner, saved, "New"));
    await expectApiError(await late(next), 409, "VERSION_CONFLICT");
    await expectApiError(await late(() => runSql("UPDATE workflow SET archived_at = updated_at, archived_by_user_id = created_by_user_id"), { ...body, workflowVersion: 2 }), 422, "VALIDATION_FAILED", {
      fieldErrors: { workflowId: [RUN_WORKFLOW_NOT_USABLE_MESSAGE] },
    });
  });
});

describe("the version a run is pinned to", () => {
  /** Every row a run consists of. */
  const runRows = async () => {
    const tables = ["workflow_run", "workflow_run_step", "workflow_step_evidence", "workflow_run_step_check", "workflow_run_event"];
    const rows = await Promise.all(tables.map((table) => readRows(`SELECT * FROM ${table} ORDER BY rowid`)));
    expect(rows.every((list) => list.length > 0)).toBe(true);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(rows)));
    return [...new Uint8Array(digest)].join();
  };

  it("stays when the draft changes, a version is published or the template is archived", async () => {
    const { deliveryStaff, owner } = people;
    const steps = [draftStep("first", { checklist: [{ key: "a", label: "Item" }] }), draftStep("second")];
    const template = await publishedTemplate(owner, DELIVERY, "Original", steps);
    let run = await start(deliveryStaff, template, DELIVERY);
    run = await act(deliveryStaff, run, "addEvidence");
    run = await act(deliveryStaff, run, "check");
    const before = await runRows();

    const renamed = await saveDraft(owner, template, { name: "Renamed", draftSteps: [draftStep("other", { title: "Changed" })] });
    expect(await runOf(deliveryStaff, run.id)).toEqual(run);
    expect(await runOf(owner, run.id)).toMatchObject({ workflow: { name: "Original", version: 1 }, newerVersion: null });
    const second = await publishDraft(owner, renamed, "Second");
    expect(await runRows()).toBe(before);
    expect(await runOf(deliveryStaff, run.id)).toEqual({ ...run, newerVersion: 2 });
    expect((await runOf(owner, run.id)).allowedActions.migrate).toEqual({ allowed: true, reason: null });

    const newer = await start(deliveryStaff, second, DELIVERY);
    expect(newer).toMatchObject({ workflow: { name: "Renamed", version: 2 }, stepCount: 1, steps: [{ stepKey: "other", title: "Changed" }] });
    await writesNothing(async () => {
      for (const workflowVersion of [1, 3]) {
        const old = { ...startBody(second, DELIVERY), workflowVersion };
        await expectApiError(await sendRun(deliveryStaff, "POST", RUNS, old), 409, "VERSION_CONFLICT");
        // The version comes before the people.
        await expectApiError(await sendRun(deliveryStaff, "POST", RUNS, { ...old, people: [{ stepKey: "gone", userId: "absent" }] }), 409, "VERSION_CONFLICT");
      }
    });

    const body = startBody(second, DELIVERY);
    await done(await sendRun(deliveryStaff, "POST", RUNS, body, { key: "before-archive" }), 201);
    await archiveTemplate(owner, second);
    const refusal = { fieldErrors: { workflowId: [RUN_WORKFLOW_NOT_USABLE_MESSAGE] } };
    await writesNothing(async () => {
      await expectApiError(await sendRun(deliveryStaff, "POST", RUNS, body), 422, "VALIDATION_FAILED", refusal);
      // Access to the template is judged before the receipt (`KP-R2`), so a late retry of a start is refused too.
      await expectApiError(await sendRun(deliveryStaff, "POST", RUNS, body, { key: "before-archive" }), 422, "VALIDATION_FAILED", refusal);
    });
    run = await act(deliveryStaff, run, "complete");
    run = await act(deliveryStaff, run, "complete");
    expect(run).toMatchObject({ status: "completed", workflow: { name: "Original", version: 1 } });
  });
});

describe("completing", () => {
  it("leaves one completion, one active step and one alert of ten sent at once", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Ten", [...TWO_STEPS, draftStep("three")]);
    const run = await start(people.deliveryStaff, template, DELIVERY, { people: [{ stepKey: "two", userId: people.dualStaff.userId }] });
    const databases = writeTogether(10);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all(databases.map(({ DB }) => sendRequest(people.deliveryStaff, requestOf("complete", run), { DB })));
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, ...Array<number>(9).fill(409)]);
    for (const answer of answers.filter(({ status }) => status === 409)) await expectApiError(answer, 409, "VERSION_CONFLICT");
    expect(written).toEqual({ ...ONE_COMMAND, workflow_run_step: 0, notification: 1, audit_event: 3, outbox_event: 3 });
    const after = await runOf(people.owner, run.id);
    expect([after.version, ...statusesOf(after)]).toEqual([2, "completed", "active", "pending"]);
    expect(await alertsOf(run.id)).toEqual([[people.dualStaff.userId, "workflow_step_assigned", run.steps[1]?.id, 2]]);
  });

  it("answers a step person again whose answer was lost, although the next step is not theirs", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Lost", TWO_STEPS);
    const run = await start(people.deliveryStaff, template, DELIVERY, { people: [{ stepKey: "one", userId: people.dualStaff.userId }] });
    const request = requestOf("complete", run);
    const first = await done(await sendRequest(people.dualStaff, request, { key: "complete-lost" }));
    expect(currentStep(first.run).allowedActions.complete).toEqual({ allowed: false, reason: null });
    await writesNothing(async () => {
      expect(await done(await sendRequest(people.dualStaff, request, { key: "complete-lost" }))).toEqual(first);
      await expectApiError(await sendRequest(people.dualStaff, request), 403, "FORBIDDEN");
      const next = requestOf("complete", first.run);
      await expectApiError(await sendRequest(people.dualStaff, next), 403, "FORBIDDEN");
      await expectApiError(await sendRequest(people.dualStaff, next, { key: "complete-lost" }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    });
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.dualStaff);
    await writesNothing(async () => expectApiError(await sendRequest(people.dualStaff, request, { key: "complete-lost" }), 404, "NOT_FOUND"));
  });

  it("gives a later step of somebody who is gone to the run owner, and leaves it with its person when the owner is gone too", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Gone", [...TWO_STEPS, draftStep("three")]);
    const { deliveryDirector, deliveryStaff, dualStaff } = people;
    let run = await start(deliveryStaff, template, DELIVERY, { people: ["one", "two", "three"].map((stepKey) => ({ stepKey, userId: dualStaff.userId })) });
    let own = await start(deliveryStaff, template, DELIVERY, { people: [{ stepKey: "two", userId: dualStaff.userId }] });
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.dualStaff);
    own = await act(deliveryStaff, own, "complete");
    expect(peopleOf(own)).toEqual([deliveryStaff.userId, deliveryStaff.userId, deliveryStaff.userId]);
    expect(await alertsOf(own.id)).toEqual([]);
    await expectApiError(await sendRequest(dualStaff, requestOf("complete", run)), 404, "NOT_FOUND");
    const seen = await runOf(deliveryStaff, run.id);
    expect(seen.needsReassignment).toBe(false);
    expect(seen.steps.map(({ needsReassignment }) => needsReassignment)).toEqual([true, true, true]);
    run = await act(deliveryDirector, run, "complete");
    expect(peopleOf(run)).toEqual([dualStaff.userId, deliveryStaff.userId, dualStaff.userId]);
    expect(run.steps.map(({ needsReassignment }) => needsReassignment)).toEqual([false, false, true]);
    expect((await alertsOf(run.id)).slice(1)).toEqual([[deliveryStaff.userId, "workflow_step_assigned", run.steps[1]?.id, 2]]);
    expect((await stepRowsOf(run.id))[1]).toMatchObject({ version: 2, state_version: 2 });

    await setMemberStatus(COORD_USERS.deliveryStaff, "suspended");
    run = await act(deliveryDirector, run, "complete");
    expect(run).toMatchObject({ needsReassignment: true, steps: [{}, {}, { status: "active", assignee: { id: dualStaff.userId }, needsReassignment: true }] });
    expect((await alertsOf(run.id)).slice(2)).toEqual([[dualStaff.userId, "workflow_step_assigned", run.steps[2]?.id, 2]]);
    run = await act(deliveryDirector, run, "complete");
    expect(run).toMatchObject({ status: "completed", needsReassignment: false });
  });

  it("picks again when the next person goes between check and write, and gives up when the second choice goes too", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Picked", TWO_STEPS);
    const { deliveryDirector, deliveryStaff, dualStaff } = people;
    const begin = () => start(deliveryStaff, template, DELIVERY, { people: [{ stepKey: "two", userId: dualStaff.userId }] });
    const suspend = (userId: string) => () => setMemberStatus(userId, "suspended");
    const run = await begin();
    const once = beforeWrites([suspend(COORD_USERS.dualStaff)]);
    const after = await ran(await sendRequest(deliveryDirector, requestOf("complete", run), { DB: once.DB }));
    expect(once.writes()).toBe(2);
    expect(peopleOf(after)).toEqual([deliveryStaff.userId, deliveryStaff.userId]);
    expect((await alertsOf(run.id)).map(([recipient]) => recipient)).toEqual([deliveryStaff.userId]);

    await setMemberStatus(COORD_USERS.dualStaff, "active");
    const other = await begin();
    // All tables, apart from the two suspensions.
    const rows = async () => ({ ...(await everyRow()), member: [] });
    const before = await rows();
    const twice = beforeWrites([suspend(COORD_USERS.dualStaff), suspend(COORD_USERS.deliveryStaff)]);
    await expectApiError(await sendRequest(deliveryDirector, requestOf("complete", other), { DB: twice.DB }), 409, "VERSION_CONFLICT");
    expect(twice.writes()).toBe(2);
    expect(await rows()).toEqual(before);
  });

  it("keeps the file of a completed step, or the step open", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Files", [draftStep("file", { evidenceRule: "file" }), draftStep("two")]);
    const { deliveryStaff } = people;
    const { fileId, revisionId } = await upload(deliveryStaff);
    let run = await start(deliveryStaff, template, DELIVERY);
    run = await act(deliveryStaff, run, "addEvidence", { kind: "file_revision", fileRevisionId: revisionId, url: undefined });
    const remove = (id: string, DB: D1Database = env.DB) => sendFileRequest("DELETE", `/api/v1/files/${id}`, deliveryStaff.cookie, { workerEnv: { ...env, DB } });
    const kept = async (response: Response) => expectApiError(response, 422, "TRANSITION_REJECTED", { reason: "file_in_use" });
    const completedWithFile = { status: "completed", evidence: [{ file: { deleted: false } }] };
    // The step is completed right before the removal writes.
    const removal = beforeBatch(/SET deleted_at/, () => act(deliveryStaff, run, "complete"));
    await kept(await remove(fileId, removal.DB));
    expect(removal.fired()).toBe(true);
    expect((await runOf(deliveryStaff, run.id)).steps[0]).toMatchObject(completedWithFile);

    // The removal arrives right before the completion writes.
    const third = await upload(deliveryStaff);
    let last = await start(deliveryStaff, template, DELIVERY);
    last = await act(deliveryStaff, last, "addEvidence", { kind: "file_revision", fileRevisionId: third.revisionId, url: undefined });
    const completion = beforeBatch(GUARDED_WRITE, async () => kept(await remove(third.fileId)));
    last = await ran(await sendRequest(deliveryStaff, requestOf("complete", last), { DB: completion.DB }));
    expect(completion.fired()).toBe(true);
    expect(last.steps[0]).toMatchObject(completedWithFile);

    // Withdrawn first, the file may go, and then the step cannot be completed.
    let other = await start(deliveryStaff, template, DELIVERY);
    const second = await upload(deliveryStaff);
    other = await act(deliveryStaff, other, "addEvidence", { kind: "file_revision", fileRevisionId: second.revisionId, url: undefined });
    const answer = await refusedAfter(
      async () => {
        await runSql("UPDATE workflow_step_evidence SET status = 'withdrawn', withdrawn_at = created_at, withdrawn_by_user_id = added_by_user_id WHERE file_revision_id = ?", second.revisionId);
        expect((await remove(second.fileId)).ok).toBe(true);
      },
      (DB) => sendRequest(deliveryStaff, requestOf("complete", other), { DB }),
    );
    await expectApiError(answer, 422, "TRANSITION_REJECTED", { reason: "STEP_PROOF_MISSING" });
    expect((await runOf(deliveryStaff, other.id)).steps[0]).toMatchObject({ status: "active", evidence: [{ file: { deleted: true } }] });
  });
});

describe("submitting", () => {
  const APPROVAL = [draftStep("review", { approverRoles: ["director", "cto"], evidenceRule: "external_url" }), draftStep("after")];
  const submitted = async (scope: RunScope, submitter: CoordinationApiMember, steps = APPROVAL) => {
    const template = await publishedTemplate(people.owner, ORGANIZATION, `Approval ${crypto.randomUUID()}`, steps);
    const run = await start(people.owner, template, scope, { ownerUserId: submitter.userId });
    const before = (await alertsOf(run.id)).length;
    const after = await act(submitter, await act(submitter, run, "addEvidence"), "submit");
    expect(after.steps[0]).toMatchObject({ status: "in_review", submittedBy: { id: submitter.userId }, submittedAt: expect.any(String) as string, finishedAt: null });
    expect(statusesOf(after)).toEqual(["in_review", "pending"]);
    const [step] = await stepRowsOf(run.id);
    expect(step).toMatchObject({ version: 3, state_version: 3 });
    return (await alertsOf(run.id)).slice(before).map(([recipient, kind, stepId, version]) => {
      expect([kind, stepId, version]).toEqual(["workflow_step_review_requested", after.steps[0]?.id, 3]);
      return recipient;
    });
  };

  it("asks the listed leaders of the scope by name, never the submitter, and the owner only when there is none", async () => {
    const { deliveryDirector, deliveryStaff, designCto, dualStaff, owner } = people;
    expect(await submitted(SHARED, dualStaff)).toEqual([deliveryDirector.userId, designCto.userId]);
    expect(await submitted(DELIVERY, deliveryStaff)).toEqual([deliveryDirector.userId]);
    expect(await submitted(SHARED, designCto)).toEqual([deliveryDirector.userId]);
    const onlyCto = [draftStep("review", { approverRoles: ["cto"], evidenceRule: "external_url" }), draftStep("after")];
    expect(await submitted(DELIVERY, deliveryStaff, onlyCto)).toEqual([owner.userId]);
    expect(await submitted(SHARED, designCto, onlyCto)).toEqual([owner.userId]);
    expect(await submitted(DELIVERY, owner, onlyCto)).toEqual([]);
    await setMemberStatus(COORD_USERS.designCto, "suspended");
    expect(await submitted(SHARED, dualStaff, onlyCto)).toEqual([owner.userId]);
  });

  it("asks ten people at most", async () => {
    const ids = Array.from({ length: 11 }, (_, index) => `run-leader-${String(index).padStart(2, "0")}`);
    await env.DB.batch(
      ids.flatMap((id) => [
        insertStatement("user", { id, name: `A ${id}`, email: `${id}@example.test` }),
        insertStatement("member", { id: `member-${id}`, user_id: id, role: "director", status: "active" }),
      ]),
    );
    try {
      expect(await submitted(ORGANIZATION, people.opsStaff)).toEqual(ids.slice(0, 10));
    } finally {
      await resetRunRows();
      await env.DB.batch([
        env.DB.prepare("DELETE FROM member WHERE user_id GLOB 'run-leader-*'"),
        env.DB.prepare("DELETE FROM user WHERE id GLOB 'run-leader-*'"),
      ]);
    }
  });

  it("shows the review in the Inbox of the person asked", async () => {
    await submitted(DELIVERY, people.deliveryStaff);
    const items = async (member: CoordinationApiMember) =>
      (await (await sendRun(member, "GET", "/api/v1/inbox?tab=action&limit=100")).json<{ items: { kind: string }[] }>()).items.filter(({ kind }) => kind.startsWith("workflow_"));
    expect((await items(people.deliveryDirector)).map(({ kind }) => kind)).toEqual(["workflow_step_review_requested"]);
    expect(await items(people.designCto)).toEqual([]);
  });

  it("refuses complete on a step with approval and submit on one without, after right, version and state and before the proof", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Wrong action", APPROVAL);
    let run = await start(people.deliveryStaff, template, DELIVERY);
    const refused = { reason: "STEP_ACTION_NOT_ALLOWED" };
    const send = (name: "complete" | "submit", body: object = {}, member = people.deliveryStaff, step = currentStep(run)) => {
      const request = requestOf(name, run, "", step);
      return sendRequest(member, { ...request, body: { ...request.body, ...body } });
    };
    await writesNothing(async () => {
      await expectApiError(await send("complete"), 422, "TRANSITION_REJECTED", refused);
      await expectApiError(await send("submit"), 422, "TRANSITION_REJECTED", { reason: "STEP_PROOF_MISSING" });
      await expectApiError(await send("complete", { expectedVersion: 9 }), 409, "VERSION_CONFLICT");
      await expectApiError(await send("complete", {}, people.dualStaff), 403, "FORBIDDEN");
      await expectApiError(await send("complete", {}, people.deliveryStaff, run.steps[1]), 422, "TRANSITION_REJECTED", { reason: "STEP_NOT_CURRENT" });
      // Neither current nor with approval: the state is named first.
      await expectApiError(await send("submit", {}, people.deliveryStaff, run.steps[1]), 422, "TRANSITION_REJECTED", { reason: "STEP_NOT_CURRENT" });
    });
    run = await act(people.deliveryStaff, await act(people.deliveryStaff, run, "addEvidence"), "submit");
    // The owner passes the review by hand here: approving comes with TASK-207.
    await runSql("UPDATE workflow_run_step SET status = 'completed', finished_at = submitted_at, finished_by_user_id = submitted_by_user_id WHERE id = ?", run.steps[0]?.id);
    await runSql("UPDATE workflow_run_step SET status = 'active', activated_at = created_at WHERE id = ?", run.steps[1]?.id);
    run = await runOf(people.deliveryStaff, run.id);
    await writesNothing(async () => expectApiError(await send("submit"), 422, "TRANSITION_REJECTED", refused));
    expect((await act(people.deliveryStaff, run, "complete")).status).toBe("completed");
  });

  it("answers the actions of a later task like an unfinished route", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Later", APPROVAL);
    const run = await start(people.owner, template, DELIVERY);
    const { path } = requestOf("complete", run);
    await writesNothing(async () => {
      for (const body of [{ action: "approve" }, { action: "return", reason: "Why" }, { action: "fail", reason: "Why" }, { action: "retry" }, { action: "skip", reason: "Why" }]) {
        await expectApiError(await sendRun(people.owner, "POST", path, { ...body, expectedVersion: 1 }), 404, "NOT_FOUND");
      }
      await expectApiError(await sendRun(people.owner, "POST", path, { action: "fail", expectedVersion: 1 }), 422, "VALIDATION_FAILED", { fieldErrors: { reason: messages } });
      await expectApiError(await sendRun(people.owner, "POST", path, { action: "finish", expectedVersion: 1 }), 422, "VALIDATION_FAILED", { fieldErrors: { action: messages } });
    });
  });
});
