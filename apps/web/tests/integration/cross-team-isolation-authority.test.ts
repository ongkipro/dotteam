import { commentAssignmentCommandResponseSchema, createCommentResponseSchema } from "@dotteam/shared/contracts/comments";
import { JOB_NAMES } from "@dotteam/shared/contracts/jobs";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AUTH_BASE_PATH } from "../../src/lib/auth/create-auth";
import { IDENTITY_PATHS } from "../../src/lib/auth/identity-plugin";
import { expectApiError } from "../helpers/api-envelope";
import { postJson } from "../helpers/auth-fixtures";
import { LEADER_ONLY_CREATE_FIELDS } from "@dotteam/shared/contracts/tasks";
import { COORD_HANDOVERS, COORD_PROJECTS, COORD_TEAMS, type CoordinationApiMember } from "../helpers/coordination-fixture";
import {
  countIsolationRows,
  isolationApi,
  isolationEffectCounts,
  isolationVersionOf,
  isolationVersionSum,
  nextIsolationIp,
  resetIsolationRows,
  setupIsolationFixture,
  type IsolationFixture,
  type IsolationMethod,
} from "../helpers/isolation-fixture";

// TASK-087 negative RBAC (AC-01, AC-03, AC-04, AC-05, DEC-020, DEC-022,
// `B03-L2-02`, `B03-L2-08`, `B03-L2-10`): a Director or CTO gets 403 on a
// strategic baseline revision, on another team's handover receipt, on
// removing a team they are not in from a shared project and on every jobs
// route; Staff gets 403 on every leader action; a member who is neither the
// assignee, the assigner nor a leader gets 403 on every assigned-comment
// transition. Each refusal is the plain `FORBIDDEN` envelope (no origin or
// key reason) and changes no row or version; an allowed actor then succeeds,
// so the refusal is the authority rule and not the fixture.

let fixture: IsolationFixture;

beforeAll(async () => {
  fixture = await setupIsolationFixture();
}, 60_000);

beforeEach(async () => {
  await resetIsolationRows(fixture);
});

const REASON = "Isolation authority probe.";

/** Runs `attempt`, expecting the plain 403 envelope and no change to any counted row or version. */
async function expectForbiddenWithoutEffect(label: string, attempt: () => Promise<Response>): Promise<void> {
  const counts = await isolationEffectCounts();
  const versions = await isolationVersionSum();
  const response = await attempt();
  expect(response.status, label).toBe(403);
  await expectApiError(response, 403, "FORBIDDEN");
  expect(await isolationEffectCounts(), label).toEqual(counts);
  expect(await isolationVersionSum(), label).toBe(versions);
}

async function expectSuccess(response: Response, label: string): Promise<void> {
  expect([200, 201], `${label}: ${await response.clone().text()}`).toContain(response.status);
}

describe("Director and CTO limits", () => {
  it("refuse a strategic baseline revision to the Director and the CTO; the owner revises", async () => {
    const body = async () => ({
      expectedVersion: await isolationVersionOf("project", COORD_PROJECTS.shared),
      reason: REASON,
      addMilestones: [{ name: "Isolation revision milestone", weight: 1, targetDate: "2099-07-01" }],
    });
    for (const leader of [fixture.deliveryDirector, fixture.designCto]) {
      const request = await body();
      await expectForbiddenWithoutEffect(`${leader.userId} baseline v2`, () =>
        isolationApi(leader, "POST", `/api/v1/projects/${COORD_PROJECTS.shared}/baselines`, request),
      );
    }
    await expectSuccess(
      await isolationApi(fixture.owner, "POST", `/api/v1/projects/${COORD_PROJECTS.shared}/baselines`, await body()),
      "owner baseline v2",
    );
    const versions = await env.DB.prepare("SELECT baseline_version AS v FROM project_baseline WHERE project_id = ? ORDER BY v")
      .bind(COORD_PROJECTS.shared)
      .all<{ v: number }>();
    expect(versions.results.map((row) => row.v)).toEqual([1, 2]);
  });

  it("refuse the receiver actions of another team's handover and the sender actions of the receiving team", async () => {
    const path = (action: string) => `/api/v1/handovers/${COORD_HANDOVERS.shared}/${action}`;
    // Delivery sends, Design receives: the Delivery Director is no receiving leader.
    for (const action of ["acknowledge", "request-changes", "close"]) {
      await expectForbiddenWithoutEffect(`Delivery Director ${action}`, () =>
        isolationApi(fixture.deliveryDirector, "POST", path(action), { expectedVersion: 1, reason: REASON }),
      );
    }
    // The Design CTO is no sending leader.
    for (const action of ["offer", "cancel"]) {
      await expectForbiddenWithoutEffect(`Design CTO ${action}`, () =>
        isolationApi(fixture.designCto, "POST", path(action), { expectedVersion: 1, reason: REASON }),
      );
    }
    await expectForbiddenWithoutEffect("Design CTO edit", () =>
      isolationApi(fixture.designCto, "PATCH", `/api/v1/handovers/${COORD_HANDOVERS.shared}`, { expectedVersion: 1, title: "Edited" }),
    );
    await expectSuccess(
      await isolationApi(fixture.designCto, "POST", path("acknowledge"), { expectedVersion: 1 }),
      "Design CTO acknowledge",
    );
  });

  it("refuse removing a team the Director or CTO is not in from the Shared project; the owner may", async () => {
    const version = await isolationVersionOf("project", COORD_PROJECTS.shared);
    const teamsPath = `/api/v1/projects/${COORD_PROJECTS.shared}/teams`;
    await expectForbiddenWithoutEffect("Delivery Director removes Design", () =>
      isolationApi(fixture.deliveryDirector, "PUT", teamsPath, { teamIds: [COORD_TEAMS.delivery], expectedVersion: version }),
    );
    await expectForbiddenWithoutEffect("Design CTO removes Delivery", () =>
      isolationApi(fixture.designCto, "PUT", teamsPath, { teamIds: [COORD_TEAMS.design], expectedVersion: version }),
    );
    await expectForbiddenWithoutEffect("Delivery Director swaps Design for Ops", () =>
      isolationApi(fixture.deliveryDirector, "PUT", teamsPath, {
        teamIds: [COORD_TEAMS.delivery, COORD_TEAMS.ops],
        expectedVersion: version,
      }),
    );
    await expectSuccess(
      await isolationApi(fixture.owner, "PUT", teamsPath, { teamIds: [COORD_TEAMS.delivery], expectedVersion: version }),
      "owner removes Design",
    );
  });

  it("refuse every jobs route to every non-owner, whatever the job name; the owner reads them", async () => {
    for (const member of [fixture.deliveryDirector, fixture.designCto, fixture.deliveryStaff, fixture.opsStaff]) {
      await expectForbiddenWithoutEffect(`${member.userId} GET /jobs`, () => isolationApi(member, "GET", "/api/v1/jobs"));
      for (const jobName of [...JOB_NAMES, "no_such_job"]) {
        await expectForbiddenWithoutEffect(`${member.userId} run ${jobName}`, () =>
          isolationApi(member, "POST", `/api/v1/jobs/${jobName}/run`),
        );
      }
    }
    const runs = await env.DB.prepare("SELECT COUNT(*) AS value FROM job_run").first<{ value: number }>();
    expect(runs?.value).toBe(0);
    await expectSuccess(await isolationApi(fixture.owner, "GET", "/api/v1/jobs"), "owner GET /jobs");
  });

  it("refuse every owner-only /api/auth identity endpoint to Director, CTO and Staff; the owner succeeds", async () => {
    const createPath = `${AUTH_BASE_PATH}${IDENTITY_PATHS.createInvitation}`;
    const revokePath = `${AUTH_BASE_PATH}${IDENTITY_PATHS.revokeInvitation}`;
    const recoveryPath = `${AUTH_BASE_PATH}${IDENTITY_PATHS.issueRecovery}`;
    const created = await postJson(
      createPath,
      { email: "iso-pending-invite@dotteam.test", role: "staff" },
      { ip: nextIsolationIp(), cookie: fixture.owner.cookie },
    );
    expect(created.status, await created.clone().text()).toBe(200);
    const { invitation } = (await created.json()) as { invitation: { id: string } };

    const invBefore = await countIsolationRows("invitation");
    const verBefore = await countIsolationRows("verification");
    const auditBefore = await countIsolationRows("audit_event");

    for (const member of [fixture.deliveryDirector, fixture.designCto, fixture.deliveryStaff, fixture.opsStaff]) {
      const attempts: readonly [string, Record<string, unknown>][] = [
        [createPath, { email: `iso-by-${member.userId}@dotteam.test`, role: "staff" }],
        [revokePath, { invitationId: invitation.id }],
        [recoveryPath, { userId: fixture.deliveryStaff.userId }],
      ];
      for (const [path, body] of attempts) {
        const response = await postJson(path, body, { ip: nextIsolationIp(), cookie: member.cookie });
        expect(response.status, `${member.userId} POST ${path}`).toBe(403);
        expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
      }
    }
    expect(await countIsolationRows("invitation")).toBe(invBefore);
    expect(await countIsolationRows("verification")).toBe(verBefore);
    expect(await countIsolationRows("audit_event")).toBe(auditBefore);

    // Control: the owner revokes the invitation and issues recovery.
    const revoked = await postJson(revokePath, { invitationId: invitation.id }, { ip: nextIsolationIp(), cookie: fixture.owner.cookie });
    expect(revoked.status).toBe(200);
    const recovery = await postJson(
      recoveryPath,
      { userId: fixture.deliveryStaff.userId },
      { ip: nextIsolationIp(), cookie: fixture.owner.cookie },
    );
    expect(recovery.status).toBe(200);
  });
});

interface LeaderAction {
  method: IsolationMethod;
  path: string;
  body?: unknown;
}

/**
 * Every leader-only command and read on the Shared project, as a Staff member
 * who is not the task's assignee, creator or reviewer, not the blocker's
 * owner or raiser and not the handover's creator would send it.
 */
function leaderActions(): LeaderAction[] {
  const s = fixture.shared;
  const p = `/api/v1/projects/${s.projectId}`;
  const t = `/api/v1/tasks/${s.taskId}`;
  const h = `/api/v1/handovers/${s.handoverId}`;
  const member = `/api/v1/members/${s.userId}`;
  return [
    { method: "POST", path: "/api/v1/projects", body: { name: "Isolation staff project", teamIds: [COORD_TEAMS.delivery], ownerUserId: fixture.owner.userId } },
    { method: "POST", path: "/api/v1/teams", body: { name: "Isolation staff team" } },
    { method: "PATCH", path: `/api/v1/teams/${COORD_TEAMS.delivery}`, body: { name: "Isolation renamed", expectedVersion: 1 } },
    { method: "POST", path: `/api/v1/teams/${COORD_TEAMS.delivery}/members`, body: { userId: fixture.opsStaff.userId, expectedVersion: 1 } },
    { method: "DELETE", path: `/api/v1/teams/${COORD_TEAMS.delivery}/members/${fixture.dualStaff.userId}`, body: { expectedVersion: 1 } },
    { method: "GET", path: "/api/v1/invitations" },
    { method: "GET", path: `${member}/owned-projects` },
    { method: "PUT", path: `${member}/role`, body: { role: "director", expectedVersion: 1 } },
    { method: "POST", path: `${member}/suspend`, body: { reason: REASON, expectedVersion: 1 } },
    { method: "POST", path: `${member}/reinstate`, body: { expectedVersion: 1 } },
    { method: "POST", path: `${member}/remove`, body: { reason: REASON, expectedVersion: 1 } },
    { method: "PUT", path: `${p}/owner`, body: { ownerUserId: fixture.deliveryDirector.userId, expectedVersion: 1 } },
    {
      method: "POST",
      path: `${p}/tasks`,
      body: { title: "Isolation staff leader fields", priority: 0, assigneeUserId: fixture.deliveryStaff.userId },
    },
    { method: "PUT", path: `${t}/assignee`, body: { assigneeUserId: fixture.deliveryStaff.userId, expectedVersion: 1 } },
    { method: "PATCH", path: t, body: { expectedVersion: 1, priority: 0 } },
    { method: "POST", path: `${t}/transitions`, body: { to: "canceled", expectedVersion: 1, reason: REASON } },
    { method: "POST", path: `${t}/checklist`, body: { label: "Isolation staff step" } },
    { method: "PATCH", path: `${t}/checklist/${s.checklistItemId}`, body: { expectedVersion: 1, label: "Isolation relabel" } },
    { method: "DELETE", path: `${t}/checklist/${s.checklistItemId}`, body: { expectedVersion: 1 } },
    { method: "POST", path: `${t}/dependencies`, body: { predecessorTaskId: fixture.shared.predecessorTaskId, expectedVersion: 1 } },
    { method: "DELETE", path: `${t}/dependencies/${s.dependencyId}`, body: { expectedVersion: 1 } },
    { method: "POST", path: `${t}/blockers`, body: { impact: "Staff impact", nextAction: "Staff next action", followUpDate: "2099-06-20" } },
    { method: "PATCH", path: `/api/v1/blockers/${s.blockerId}`, body: { expectedVersion: 1, nextAction: "Staff edit" } },
    { method: "POST", path: `/api/v1/blockers/${s.blockerId}/resolve`, body: { expectedVersion: 1, resolutionReason: REASON } },
    { method: "POST", path: `${p}/lifecycle`, body: { action: "pause", expectedVersion: 1, reason: REASON, nextReviewDate: "2099-07-01" } },
    { method: "PUT", path: `${p}/teams`, body: { teamIds: [COORD_TEAMS.delivery, COORD_TEAMS.design, COORD_TEAMS.ops], expectedVersion: 1 } },
    { method: "POST", path: `${p}/baselines`, body: { expectedVersion: 1, reason: REASON, addMilestones: [{ name: "Staff milestone", weight: 1, targetDate: "2099-07-01" }] } },
    { method: "POST", path: `${p}/milestones/${s.milestoneId}/verify`, body: { expectedVersion: 1 } },
    { method: "PUT", path: `${p}/milestones/${s.milestoneId}/tasks`, body: { expectedVersion: 1, add: [{ taskId: s.taskId }] } },
    { method: "POST", path: `${p}/period-kpis`, body: { name: "Staff KPI", periodStart: "2099-06-01", periodEnd: "2099-06-30", target: 5 } },
    { method: "PATCH", path: `${p}/period-kpis/${s.kpiId}`, body: { expectedVersion: 1, name: "Staff KPI" } },
    { method: "POST", path: `${p}/health/override`, body: { health: "off_track", reason: REASON, expectedVersion: 1 } },
    { method: "PATCH", path: h, body: { expectedVersion: 1, title: "Staff edit" } },
    { method: "POST", path: `${h}/offer`, body: { expectedVersion: 1 } },
    { method: "POST", path: `${h}/request-changes`, body: { expectedVersion: 1, reason: REASON } },
    { method: "POST", path: `${h}/acknowledge`, body: { expectedVersion: 1 } },
    { method: "POST", path: `${h}/close`, body: { expectedVersion: 1 } },
    { method: "POST", path: `${h}/cancel`, body: { expectedVersion: 1, reason: REASON } },
    { method: "GET", path: "/api/v1/checkins/missing" },
    { method: "GET", path: "/api/v1/jobs" },
    { method: "POST", path: "/api/v1/jobs/outbox_dispatch/run" },
  ];
}

describe("Staff limits", () => {
  it.each([
    ["Design Staff", "designStaff"],
    ["Delivery Staff", "deliveryStaff"],
  ] as const)("refuse every leader action on the Shared project to %s", async (_label, key) => {
    const member: CoordinationApiMember = fixture[key];
    const counts = await isolationEffectCounts();
    const versions = await isolationVersionSum();
    const refusals: string[] = [];
    for (const action of leaderActions()) {
      // Delivery Staff created the Shared handover and may still edit it; its
      // `cancel` stays asserted, as the handover is already offered.
      if (key === "deliveryStaff" && action.method === "PATCH" && action.path === `/api/v1/handovers/${fixture.shared.handoverId}`) {
        continue;
      }
      const response = await isolationApi(member, action.method, action.path, action.body);
      const body = (await response.json()) as { error?: string; reason?: string };
      if (response.status !== 403 || body.error !== "FORBIDDEN" || body.reason !== undefined) {
        refusals.push(`${action.method} ${action.path}: ${response.status} ${JSON.stringify(body)}`);
      }
    }
    expect(refusals).toEqual([]);
    expect(await isolationEffectCounts()).toEqual(counts);
    expect(await isolationVersionSum()).toBe(versions);
  }, 60_000);

  it("lets the Delivery Director take the same leader actions (control)", async () => {
    const sample: LeaderAction[] = [
      { method: "PUT", path: `/api/v1/tasks/${fixture.shared.taskId}/assignee`, body: { assigneeUserId: fixture.deliveryStaff.userId, expectedVersion: 1 } },
      { method: "POST", path: `/api/v1/tasks/${fixture.shared.taskId}/checklist`, body: { label: "Director step" } },
      { method: "POST", path: `/api/v1/blockers/${fixture.shared.blockerId}/resolve`, body: { expectedVersion: 1, resolutionReason: REASON } },
      { method: "GET", path: "/api/v1/checkins/missing" },
    ];
    for (const action of sample) {
      await expectSuccess(await isolationApi(fixture.deliveryDirector, action.method, action.path, action.body), `${action.method} ${action.path}`);
    }
  });
});

/** A task in the Shared project assigned to Dual Staff, created by the owner. */
async function seedSharedTask(id: string, status: "ready" | "in_review" | "done"): Promise<string> {
  await env.DB.prepare(
    `INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, created_by_user_id, created_at, updated_at)
     VALUES (?, ?, 'Isolation flow task', 'isolation flow task', ?, ?, ?, '2026-12-01T03:00:00Z', '2026-12-01T03:00:00Z')`,
  )
    .bind(id, COORD_PROJECTS.shared, status, fixture.dualStaff.userId, fixture.owner.userId)
    .run();
  return id;
}

describe("Staff task-flow and task-create leader limits", () => {
  const transitions = (taskId: string) => `/api/v1/tasks/${taskId}/transitions`;
  const createPath = `/api/v1/projects/${COORD_PROJECTS.shared}/tasks`;
  /** One valid value per leader-only create field. */
  const leaderFieldValues = (): Record<(typeof LEADER_ONLY_CREATE_FIELDS)[number], unknown> => ({
    priority: 0,
    startDate: "2099-06-01",
    dueDate: "2099-06-30",
    assigneeUserId: fixture.deliveryStaff.userId,
    reviewerUserId: fixture.dualStaff.userId,
  });

  it("refuses every leader-only field on task create to Staff; a Director sets them", async () => {
    const values = leaderFieldValues();
    for (const member of [fixture.deliveryStaff, fixture.designStaff]) {
      for (const field of LEADER_ONLY_CREATE_FIELDS) {
        await expectForbiddenWithoutEffect(`${member.userId} create with ${field}`, () =>
          isolationApi(member, "POST", createPath, { title: `Isolation ${field}`, [field]: values[field] }),
        );
      }
    }
    // Control: Staff may create a plain backlog task, a Director with every leader field.
    await expectSuccess(await isolationApi(fixture.deliveryStaff, "POST", createPath, { title: "Isolation plain" }), "Staff plain create");
    const created = await isolationApi(fixture.deliveryDirector, "POST", createPath, { title: "Isolation leader fields", ...values });
    expect(created.status, await created.clone().text()).toBe(201);
  });

  it("refuses accepting a task in review to Staff, the assignee's self-accept included; a Director accepts", async () => {
    const taskId = await seedSharedTask("iso-flow-review", "in_review");
    for (const member of [fixture.dualStaff, fixture.designStaff, fixture.deliveryStaff]) {
      await expectForbiddenWithoutEffect(`${member.userId} accept`, () =>
        isolationApi(member, "POST", transitions(taskId), { to: "done", expectedVersion: 1 }),
      );
    }
    await expectSuccess(
      await isolationApi(fixture.deliveryDirector, "POST", transitions(taskId), { to: "done", expectedVersion: 1 }),
      "Director accept",
    );
  });

  it("refuses reopening a done task to Staff, the assignee included; a Director reopens", async () => {
    const taskId = await seedSharedTask("iso-flow-done", "done");
    for (const member of [fixture.dualStaff, fixture.deliveryStaff]) {
      await expectForbiddenWithoutEffect(`${member.userId} reopen`, () =>
        isolationApi(member, "POST", transitions(taskId), { to: "in_progress", reason: REASON, expectedVersion: 1 }),
      );
    }
    await expectSuccess(
      await isolationApi(fixture.deliveryDirector, "POST", transitions(taskId), { to: "in_progress", reason: REASON, expectedVersion: 1 }),
      "Director reopen",
    );
  });

  it("refuses a dependency override on an incomplete predecessor to Staff, the assignee included; a Director overrides", async () => {
    const taskId = await seedSharedTask("iso-flow-blocked", "ready");
    await env.DB.prepare(
      "INSERT INTO task_dependency (id, project_id, predecessor_task_id, successor_task_id, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
    )
      .bind("iso-flow-dependency", COORD_PROJECTS.shared, fixture.shared.predecessorTaskId, taskId, fixture.owner.userId)
      .run();
    const override = { to: "in_progress", dependencyOverrideReason: REASON, expectedVersion: 1 };
    for (const member of [fixture.dualStaff, fixture.deliveryStaff]) {
      await expectForbiddenWithoutEffect(`${member.userId} override`, () => isolationApi(member, "POST", transitions(taskId), override));
    }
    // Control: without the override the assignee's Start is refused for the predecessor, not for authority.
    const plain = await isolationApi(fixture.dualStaff, "POST", transitions(taskId), { to: "in_progress", expectedVersion: 1 });
    expect(plain.status, await plain.clone().text()).toBe(422);
    await expectSuccess(await isolationApi(fixture.deliveryDirector, "POST", transitions(taskId), override), "Director override");
    const activity = await countIsolationRows("task_activity", "task_id = ? AND kind = 'dependency_override'", taskId);
    expect(activity).toBe(1);
  });
});

describe("assigned-comment transitions", () => {
  async function assignFreshComment(): Promise<{ commentId: string; version: number }> {
    const created = await isolationApi(fixture.deliveryDirector, "POST", `/api/v1/tasks/${fixture.shared.taskId}/comments`, {
      body: "Isolation please review the launch copy",
    });
    expect(created.status).toBe(201);
    const commentId = createCommentResponseSchema.parse(await created.json()).comment.id;
    // Delivery Staff assigns it to Design Staff: assigner and assignee are both Staff.
    const assigned = await isolationApi(fixture.deliveryStaff, "POST", `/api/v1/comments/${commentId}/assign`, {
      assigneeUserId: fixture.designStaff.userId,
    });
    expect(assigned.status).toBe(201);
    return { commentId, version: commentAssignmentCommandResponseSchema.parse(await assigned.json()).version };
  }

  const transition = (member: CoordinationApiMember, commentId: string, action: string, expectedVersion: number) =>
    isolationApi(member, "POST", `/api/v1/comments/${commentId}/assignment/${action}`, {
      expectedVersion,
      ...(action === "reopen" ? { reason: REASON } : {}),
    });

  it("refuses every transition to a member who is neither assignee, assigner nor leader", async () => {
    const { commentId, version } = await assignFreshComment();
    for (const action of ["acknowledge", "resolve", "reopen"]) {
      await expectForbiddenWithoutEffect(`Dual Staff ${action}`, () => transition(fixture.dualStaff, commentId, action, version));
      await expectApiError(await transition(fixture.opsStaff, commentId, action, version), 404, "NOT_FOUND");
    }
    // The assigner may resolve but not acknowledge.
    await expectForbiddenWithoutEffect("assigner acknowledge", () => transition(fixture.deliveryStaff, commentId, "acknowledge", version));

    const acknowledged = await transition(fixture.designStaff, commentId, "acknowledge", version);
    await expectSuccess(acknowledged, "assignee acknowledge");
    const afterAck = commentAssignmentCommandResponseSchema.parse(await acknowledged.json()).version;
    await expectForbiddenWithoutEffect("Dual Staff resolve after acknowledge", () =>
      transition(fixture.dualStaff, commentId, "resolve", afterAck),
    );
    const resolved = await transition(fixture.deliveryStaff, commentId, "resolve", afterAck);
    await expectSuccess(resolved, "assigner resolve");
    const afterResolve = commentAssignmentCommandResponseSchema.parse(await resolved.json()).version;
    await expectForbiddenWithoutEffect("Dual Staff reopen after resolve", () =>
      transition(fixture.dualStaff, commentId, "reopen", afterResolve),
    );
    await expectSuccess(await transition(fixture.designCto, commentId, "reopen", afterResolve), "leader reopen");
  });

  it("refuses the seeded assignment's transitions to Staff outside it", async () => {
    // Seeded: Design Staff is the assignee, Delivery Staff the assigner.
    for (const action of ["acknowledge", "resolve", "reopen"]) {
      await expectForbiddenWithoutEffect(`Dual Staff ${action}`, () =>
        transition(fixture.dualStaff, fixture.shared.commentId, action, 1),
      );
    }
  });
});
