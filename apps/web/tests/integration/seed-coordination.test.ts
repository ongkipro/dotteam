import { env } from "cloudflare:workers";
import { epochMsToInstant, instantToEpochMs, workingHoursBetween } from "@dotteam/shared";
import { isoWeekdayOf, weekStartOf, type WeeklySummaryResponse } from "@dotteam/shared/contracts/coordination";
import { beforeAll, describe, expect, it } from "vitest";
import { readMissingCheckins } from "../../src/lib/coordination/missing-checkins-read";
import { seedWibToday } from "../../src/lib/dev-seed/seed-clock";
import {
  SEED_CHANGES_REQUESTED_REASON,
  SEED_LAUNCH_BRIEF_TASK_KEY,
  SEED_LAUNCH_PAGE_TASK_KEY,
  SEED_LAUNCH_SOCIAL_TASK_KEY,
  SEED_LAUNCH_VIDEO_TASK_KEY,
  SEED_OVERRIDE_REASON,
  SEED_PAUSE_REASON,
  SEED_REVISION_REASON,
  SEED_STALE_HANDOVER_OFFERED_DAYS_AGO,
  seedCoordinationPlan,
} from "../../src/lib/dev-seed/seed-coordination-dataset";
import { SEED_COUNTED_TABLES, type SeedTableCounts } from "../../src/lib/dev-seed/seed-counts";
import {
  SEED_KPI_RETAINER_PROJECT_KEY,
  SEED_LATEST_DRAFT_PROJECT_KEY,
  SEED_OFF_TRACK_PROJECT_KEY,
  SEED_ON_HOLD_PROJECT_KEY,
  SEED_OVERRIDE_PROJECT_KEY,
  SEED_OWNER,
  SEED_PROJECTS,
  SEED_SHARED_LAUNCH_PROJECT_KEY,
  SEED_SHARED_REVISED_PROJECT_KEY,
  SEED_STRATEGIC_PROJECT_KEY,
  type SeedPersonaKey,
} from "../../src/lib/dev-seed/seed-dataset";
import { seedAddDays, seedTaskCreateKey } from "../../src/lib/dev-seed/seed-execution-dataset";
import { countSeedTables } from "../../src/lib/dev-seed/seed-synthetic";
import { createDb } from "../../src/db/client";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { cookieHeaderFrom, getApi, signIn } from "../helpers/auth-fixtures";
import {
  SEED_RUN_TIMEOUT_MS,
  SEED_TEST_PASSWORD,
  ZERO_SEED_CREATED,
  expectedCoordinationCreated,
  resetSeedState,
  runSeed,
  seedPersona,
  userIdByEmail,
} from "../helpers/seed-fixture";

// TASK-085 Batch 03 coordination seed on the local test D1: a second run
// writes no row in any table of migrations 0000-0007, and every state the
// Batch 03 screens need is read back through the public HTTP routes as the
// personas who see it (progress v1 50 % and v2 40 %, the strategic project,
// lifecycles, the three computed health states and the CTO override, the
// dependencies, the four handovers, the three assigned comments, the KPIs
// and a missing check-in). Ops Staff reads none of the Delivery or Design
// records through detail, search, calendar, weekly summary, team workspace
// or inbox routes.

type Actor = SeedPersonaKey | "owner";

const cookies = new Map<Actor, string>();
let seedNow: number;
let seededToday: string;
let firstCounts: SeedTableCounts;
let secondRun: Awaited<ReturnType<typeof runSeed>>;

function projectName(key: string): string {
  const found = SEED_PROJECTS.find((candidate) => candidate.key === key);
  if (found === undefined) {
    throw new Error(`unknown seed project ${key}`);
  }
  return found.name;
}

async function projectId(key: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM project WHERE name = ?").bind(projectName(key)).first<{ id: string }>();
  if (row === null) {
    throw new Error(`project ${key} is not seeded`);
  }
  return row.id;
}

/** The task a seed persona created under `taskKey` (its create receipt). */
async function taskId(taskKey: string): Promise<string> {
  const row = await env.DB.prepare("SELECT resource_id AS id FROM mutation_receipt WHERE idempotency_key = ?")
    .bind(seedTaskCreateKey(taskKey))
    .first<{ id: string }>();
  if (row === null) {
    throw new Error(`task ${taskKey} is not seeded`);
  }
  return row.id;
}

async function signInAs(actor: Actor, ipSuffix: number): Promise<void> {
  const email = actor === "owner" ? SEED_OWNER.email : seedPersona(actor).email;
  const response = await signIn({ email, password: SEED_TEST_PASSWORD }, { ip: `198.51.100.${ipSuffix}` });
  expect(response.status, actor).toBe(200);
  cookies.set(actor, cookieHeaderFrom(response));
}

async function apiAs<T>(actor: Actor, path: string, expectedStatus = 200): Promise<T> {
  const response = await getApi(path, cookies.get(actor));
  const text = await response.text();
  expect(response.status, `${actor} ${path}: ${text.slice(0, 200)}`).toBe(expectedStatus);
  return (text === "" ? null : JSON.parse(text)) as T;
}

interface MilestoneList {
  progress:
    | { reportingMode: "finite"; baselineVersion: number | null; progress: { kind: string; percent?: number } }
    | { reportingMode: "retainer"; showProgressBar: false; periodKpis: { name: string; actual: number | "Unknown" }[] };
  milestones: { name: string; status: string; weight: number; tasks: { taskId: string; required: boolean }[] }[];
}

interface HealthResponse {
  health: {
    basis: string;
    effective: string | null;
    label: string | null;
    computed: { health: string } | null;
    override: { actorRole: string; reason: string; recordedAt: string; expiresAt: string } | null;
  };
}

describe("seedSyntheticWorkspace Batch 03 coordination data", { timeout: SEED_RUN_TIMEOUT_MS }, () => {
  beforeAll(async () => {
    await resetSeedState();
    seedNow = Date.now();
    seededToday = seedWibToday(seedNow);
    const first = await runSeed(SEED_TEST_PASSWORD, seedNow);
    if (!first.ok) {
      throw new Error(`seed refused: ${first.reason}`);
    }
    expect(first.created).toMatchObject(expectedCoordinationCreated());
    firstCounts = first.counts;
    // The second run comes before any sign-in, so every table must be unchanged.
    secondRun = await runSeed(SEED_TEST_PASSWORD, seedNow);
    const actors: Actor[] = ["owner", "directorDelivery", "ctoDesign", "staffDesign", "staffOps"];
    for (const [index, actor] of actors.entries()) {
      await signInAs(actor, 120 + index);
    }
  }, SEED_RUN_TIMEOUT_MS);

  it("writes nothing on a second run: equal counts across every table of migrations 0000-0007", async () => {
    const { results } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'
       AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'd1\\_%' ESCAPE '\\'`,
    ).all<{ name: string }>();
    expect(results.map((row) => row.name).toSorted()).toEqual([...SEED_COUNTED_TABLES].toSorted());
    expect(secondRun).toMatchObject({ ok: true, created: ZERO_SEED_CREATED, counts: firstCounts });
    for (const table of [
      "project_lifecycle_event",
      "project_baseline",
      "milestone",
      "milestone_task",
      "project_period_kpi",
      "project_health_override",
      "task_dependency",
      "handover",
      "handover_event",
      "comment_assignment",
    ] as const) {
      expect(firstCounts[table], table).toBeGreaterThan(0);
    }
    const after = await countSeedTables(env.DB);
    expect({ ...after, session: firstCounts.session, auth_rate_limit: firstCounts.auth_rate_limit }).toEqual(firstCounts);
  });

  it("keeps the Batch 01 projects draft, moves the coordination projects on, and lists the dedicated draft first", async () => {
    const plan = seedCoordinationPlan(seededToday);
    const coordination = new Set(plan.projects.map((projectPlan) => projectPlan.projectKey));
    for (const seedProject of SEED_PROJECTS) {
      const id = await projectId(seedProject.key);
      const body = await apiAs<{ project: { lifecycle: string } }>("owner", `/api/v1/projects/${id}`);
      const expected = !coordination.has(seedProject.key)
        ? "draft"
        : seedProject.key === SEED_ON_HOLD_PROJECT_KEY
          ? "on_hold"
          : "active";
      expect(body.project.lifecycle, seedProject.key).toBe(expected);
    }
    const onHold = await env.DB.prepare(
      "SELECT on_hold_review_date AS review FROM project WHERE id = ?",
    )
      .bind(await projectId(SEED_ON_HOLD_PROJECT_KEY))
      .first<{ review: string }>();
    expect(onHold?.review).toBe(seedAddDays(seededToday, 14));
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS value FROM project_lifecycle_event WHERE reason = ?")
        .bind(SEED_PAUSE_REASON)
        .first<{ value: number }>(),
    ).toEqual({ value: 1 });

    const directory = await apiAs<{ items: { name: string; lifecycle: string }[] }>("owner", "/api/v1/projects?limit=1");
    expect(directory.items).toEqual([
      expect.objectContaining({ name: projectName(SEED_LATEST_DRAFT_PROJECT_KEY), lifecycle: "draft" }),
    ]);
  });

  it("reads v1 20/30/50 at 50 %, the v2 +25 revision at 40 % with its reason, and the owner-only strategic revision", async () => {
    const launch = await projectId(SEED_SHARED_LAUNCH_PROJECT_KEY);
    const launchPlan = await apiAs<MilestoneList>("directorDelivery", `/api/v1/projects/${launch}/milestones`);
    expect(launchPlan.progress).toMatchObject({
      reportingMode: "finite",
      baselineVersion: 1,
      progress: { kind: "known", percent: 50 },
    });
    expect(launchPlan.milestones.map((milestone) => [milestone.weight, milestone.status])).toEqual([
      [20, "verified"],
      [30, "verified"],
      [50, "active"],
    ]);

    const revised = await projectId(SEED_SHARED_REVISED_PROJECT_KEY);
    const revisedPlan = await apiAs<MilestoneList>("ctoDesign", `/api/v1/projects/${revised}/milestones`);
    expect(revisedPlan.progress).toMatchObject({ baselineVersion: 2, progress: { kind: "known", percent: 40 } });
    const baselines = await apiAs<{
      baselines: { version: number; reason: string | null; progress: { percent?: number } }[];
    }>("directorDelivery", `/api/v1/projects/${revised}/baselines`);
    expect(baselines.baselines.map(({ version, reason, progress }) => [version, reason, progress.percent])).toEqual([
      [2, SEED_REVISION_REASON, 40],
      [1, null, 50],
    ]);

    const strategic = await projectId(SEED_STRATEGIC_PROJECT_KEY);
    const asDirector = await apiAs<{ requiresOwnerApproval: boolean; allowedActions: { createBaseline: boolean } }>(
      "directorDelivery",
      `/api/v1/projects/${strategic}/baselines`,
    );
    expect(asDirector).toMatchObject({ requiresOwnerApproval: true, allowedActions: { createBaseline: false } });
    const asOwner = await apiAs<{ allowedActions: { createBaseline: boolean } }>(
      "owner",
      `/api/v1/projects/${strategic}/baselines`,
    );
    expect(asOwner.allowedActions.createBaseline).toBe(true);
  });

  it("reads retainer KPIs with one Unknown actual and no progress bar", async () => {
    const retainer = await projectId(SEED_KPI_RETAINER_PROJECT_KEY);
    const body = await apiAs<MilestoneList>("staffDesign", `/api/v1/projects/${retainer}/milestones`);
    expect(body.progress).toMatchObject({ reportingMode: "retainer", showProgressBar: false });
    const kpis = body.progress.reportingMode === "retainer" ? body.progress.periodKpis : [];
    expect(kpis).toHaveLength(2);
    expect(kpis).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Design requests closed", actual: 17 }),
        expect.objectContaining({ name: "Median turnaround", actual: "Unknown" }),
      ]),
    );
  });

  it("computes On track, At risk and Off track, and shows the CTO's 7-day override beside the computed At risk", async () => {
    const health = async (key: string) =>
      (await apiAs<HealthResponse>("ctoDesign", `/api/v1/projects/${await projectId(key)}/health`)).health;
    expect(await health(SEED_SHARED_LAUNCH_PROJECT_KEY)).toMatchObject({ basis: "live", effective: "on_track", override: null });
    expect(await health(SEED_SHARED_REVISED_PROJECT_KEY)).toMatchObject({ effective: "at_risk", label: "At risk" });
    expect(await health(SEED_OFF_TRACK_PROJECT_KEY)).toMatchObject({ effective: "off_track", label: "Off track" });
    const overridden = await health(SEED_OVERRIDE_PROJECT_KEY);
    expect(overridden).toMatchObject({
      effective: "on_track",
      label: "On track · Manual override by CTO (computed: At risk)",
      computed: { health: "at_risk" },
      override: { actorRole: "cto", reason: SEED_OVERRIDE_REASON },
    });
    const override = overridden.override;
    expect(override).not.toBeNull();
    if (override !== null) {
      expect(instantToEpochMs(override.expiresAt) - instantToEpochMs(override.recordedAt)).toBe(7 * 86_400_000);
    }
  });

  it("links done → done to a verified milestone and keeps a dependency on an incomplete predecessor", async () => {
    const task = async (key: string) =>
      (
        await apiAs<{
          task: {
            status: string;
            predecessors: { task: { id: string; status: string } }[];
            successors: { task: { id: string } }[];
            milestone: { name: string; status: string; required: boolean } | null;
          };
        }>("staffDesign", `/api/v1/tasks/${await taskId(key)}`)
      ).task;
    const page = await task(SEED_LAUNCH_PAGE_TASK_KEY);
    expect(page.status).toBe("done");
    expect(page.predecessors.map((link) => [link.task.id, link.task.status])).toEqual([
      [await taskId(SEED_LAUNCH_BRIEF_TASK_KEY), "done"],
    ]);
    expect(page.milestone).toMatchObject({ status: "verified", required: true });
    const brief = await task(SEED_LAUNCH_BRIEF_TASK_KEY);
    expect(brief.successors.map((link) => link.task.id)).toEqual([await taskId(SEED_LAUNCH_PAGE_TASK_KEY)]);

    const social = await task(SEED_LAUNCH_SOCIAL_TASK_KEY);
    expect(social.status).toBe("ready");
    expect(social.predecessors.map((link) => [link.task.id, link.task.status])).toEqual([
      [await taskId(SEED_LAUNCH_VIDEO_TASK_KEY), "in_progress"],
    ]);
    expect(social.milestone).toMatchObject({ status: "active" });
  });

  it("has offered, changes-requested, acknowledged and > 24 WIB working-hour handovers with their custody", async () => {
    const launch = await projectId(SEED_SHARED_LAUNCH_PROJECT_KEY);
    const list = await apiAs<{
      items: {
        title: string;
        status: string;
        sendingTeam: { name: string };
        receivingTeam: { name: string };
        custodyTeam: { name: string };
        offeredAt: string | null;
      }[];
    }>("ctoDesign", `/api/v1/projects/${launch}/handovers`);
    const byTitle = new Map(list.items.map((item) => [item.title, item]));
    const plan = seedCoordinationPlan(seededToday);
    expect(list.items).toHaveLength(plan.handovers.length);
    for (const planned of plan.handovers) {
      const item = byTitle.get(planned.title);
      expect(item?.status, planned.key).toBe(planned.finalStatus);
      expect(item).toMatchObject({ sendingTeam: { name: "Delivery" }, receivingTeam: { name: "Design" } });
      expect(item?.custodyTeam.name, planned.key).toBe(planned.finalStatus === "acknowledged" ? "Design" : "Delivery");
      const offeredAt = item?.offeredAt ?? null;
      expect(offeredAt, planned.key).not.toBeNull();
      if (offeredAt === null) {
        continue;
      }
      const stale = planned.steps.some((step) => step.action === "offer" && step.offeredDaysAgo > 0);
      expect(instantToEpochMs(offeredAt), planned.key).toBe(
        Math.floor((seedNow - (stale ? SEED_STALE_HANDOVER_OFFERED_DAYS_AGO * 86_400_000 : 0)) / 1000) * 1000,
      );
      const age = workingHoursBetween(offeredAt, epochMsToInstant(seedNow));
      if (stale) {
        expect(age).toBeGreaterThan(24);
      } else {
        expect(age).toBeLessThanOrEqual(24);
      }
    }
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS value FROM handover_event WHERE kind = 'changes_requested' AND reason = ?")
        .bind(SEED_CHANGES_REQUESTED_REASON)
        .first<{ value: number }>(),
    ).toEqual({ value: 1 });
  });

  it("assigns task comments open, acknowledged and resolved, each with an Inbox item for its assignee", async () => {
    const threads = async (key: string) =>
      (
        await apiAs<{
          items: { body: string; assignment: { status: string; assignee: { id: string } } | null }[];
        }>("staffDesign", `/api/v1/tasks/${await taskId(key)}/comments`)
      ).items;
    const statuses = [
      ...(await threads(SEED_LAUNCH_VIDEO_TASK_KEY)),
      ...(await threads(SEED_LAUNCH_SOCIAL_TASK_KEY)),
    ].flatMap((thread) => (thread.assignment === null ? [] : [thread.assignment.status]));
    expect(statuses.toSorted()).toEqual(["acknowledged", "open", "resolved"]);
    const staffDesignId = await userIdByEmail(seedPersona("staffDesign").email);
    const ctoDesignId = await userIdByEmail(seedPersona("ctoDesign").email);
    expect(
      await env.DB.prepare(
        `SELECT recipient_user_id AS recipient, COUNT(*) AS items FROM notification
         WHERE kind = 'comment_assigned' GROUP BY recipient_user_id ORDER BY items DESC`,
      ).all<{ recipient: string; items: number }>(),
    ).toMatchObject({
      results: [
        { recipient: staffDesignId, items: 2 },
        { recipient: ctoDesignId, items: 1 },
      ],
    });
  });

  it("lists a Design Staff member with no check-in on the seed's day as a missing check-in", async () => {
    const staffDesignId = await userIdByEmail(seedPersona("staffDesign").email);
    const ownerId = await userIdByEmail(SEED_OWNER.email);
    const scope = await loadActorScope(createDb(env.DB), ownerId);
    expect(scope).not.toBeNull();
    if (scope === null) {
      return;
    }
    const outcome = await readMissingCheckins(env.DB, scope, seededToday, seedNow);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.missingCheckins.items.map((item) => item.user.id)).toContain(staffDesignId);
      expect(outcome.missingCheckins.submittedCount).toBe(1);
    }
    // On a workday the route accepts the seed's day explicitly and as its default date.
    if (isoWeekdayOf(seededToday) <= 5 && seedWibToday(Date.now()) === seededToday) {
      const dated = await apiAs<{
        missingCheckins: { date: string; submittedCount: number; items: { user: { id: string } }[] };
      }>("owner", `/api/v1/checkins/missing?date=${seededToday}`);
      expect(dated.missingCheckins.date).toBe(seededToday);
      expect(dated.missingCheckins.submittedCount).toBe(1);
      expect(dated.missingCheckins.items.map((item) => item.user.id)).toContain(staffDesignId);
      const body = await apiAs<{ missingCheckins: { date: string; items: { user: { id: string } }[] } }>(
        "ctoDesign",
        "/api/v1/checkins/missing",
      );
      expect(body.missingCheckins.date).toBe(seededToday);
      expect(body.missingCheckins.items.map((item) => item.user.id)).toContain(staffDesignId);
    }
    await apiAs("staffOps", "/api/v1/checkins/missing", 403);
  });

  it("gives Ops Staff zero Delivery or Design records through detail, search, calendar, weekly summary, team workspace and inbox routes", async () => {
    const hiddenProjects = await env.DB.prepare(
      `SELECT DISTINCT project.id, project.name FROM project
       JOIN project_team ON project_team.project_id = project.id
       JOIN team ON team.id = project_team.team_id
       WHERE team.name IN ('Delivery', 'Design')`,
    ).all<{ id: string; name: string }>();
    const hiddenIds = hiddenProjects.results.map((row) => row.id);
    expect(hiddenIds.length).toBeGreaterThan(SEED_PROJECTS.filter((p) => p.teams.includes("design")).length);
    const inHidden = `IN (SELECT value FROM json_each(?))`;
    const hiddenJson = JSON.stringify(hiddenIds);
    const milestones = await env.DB.prepare(`SELECT id, name FROM milestone WHERE project_id ${inHidden}`)
      .bind(hiddenJson)
      .all<{ id: string; name: string }>();
    const handovers = await env.DB.prepare(`SELECT id, title FROM handover WHERE project_id ${inHidden}`)
      .bind(hiddenJson)
      .all<{ id: string; title: string }>();
    const tasks = await env.DB.prepare(
      `SELECT task.id, task.title FROM task JOIN project ON project.id = task.project_id
       WHERE task.project_id ${inHidden} AND project.lifecycle <> 'draft'`,
    )
      .bind(hiddenJson)
      .all<{ id: string; title: string }>();
    const comments = await env.DB.prepare(`SELECT comment_id AS id FROM comment_assignment`).all<{ id: string }>();
    expect(milestones.results.length).toBeGreaterThan(0);
    expect(handovers.results.length).toBe(4);
    expect(tasks.results.length).toBeGreaterThan(0);
    const teams = await env.DB.prepare("SELECT id, name FROM team WHERE name IN ('Delivery', 'Design')").all<{
      id: string;
      name: string;
    }>();
    const hiddenRecordIds = [
      ...hiddenIds,
      ...milestones.results.map((row) => row.id),
      ...handovers.results.map((row) => row.id),
      ...tasks.results.map((row) => row.id),
      ...comments.results.map((row) => row.id),
    ];

    // Detail routes: hidden = absent (AC-14).
    const hiddenPaths: string[] = [];
    for (const id of hiddenIds) {
      hiddenPaths.push(
        `/api/v1/projects/${id}`,
        `/api/v1/projects/${id}/milestones`,
        `/api/v1/projects/${id}/baselines`,
        `/api/v1/projects/${id}/health`,
        `/api/v1/projects/${id}/handovers`,
        `/api/v1/projects/${id}/dependencies`,
      );
    }
    for (const { id } of handovers.results) {
      hiddenPaths.push(`/api/v1/handovers/${id}`);
    }
    for (const { id } of tasks.results) {
      hiddenPaths.push(`/api/v1/tasks/${id}`, `/api/v1/tasks/${id}/comments`);
    }
    for (const { id } of teams.results) {
      hiddenPaths.push(`/api/v1/team-workspaces/${id}`);
    }
    for (const path of hiddenPaths) {
      await apiAs("staffOps", path, 404);
    }

    // Search: zero hits and zero counts for every hidden title, with and without closed records.
    const terms = new Set([
      ...hiddenProjects.results.map((row) => row.name),
      ...milestones.results.map((row) => row.name),
      ...handovers.results.map((row) => row.title),
      ...tasks.results.map((row) => row.title),
      "Synthetic seed",
    ]);
    let ownerHits = 0;
    for (const term of terms) {
      const q = encodeURIComponent(term.slice(0, 120));
      for (const includeClosed of ["false", "true"]) {
        const body = await apiAs<{ items: unknown[]; counts: Record<string, number> }>(
          "staffOps",
          `/api/v1/search?q=${q}&includeClosed=${includeClosed}`,
        );
        const leaked = JSON.stringify(body.items);
        expect(hiddenRecordIds.some((id) => leaked.includes(id)), term).toBe(false);
        if (term !== "Synthetic seed") {
          expect(body.counts, term).toEqual({ all: 0, project: 0, task: 0, milestone: 0, update: 0, handover: 0 });
        }
      }
      ownerHits += (await apiAs<{ counts: { all: number } }>("owner", `/api/v1/search?q=${q}`)).counts.all;
    }
    // Positive control: the owner finds every one of those terms.
    expect(ownerHits).toBeGreaterThanOrEqual(terms.size);

    // Calendar, weekly summary, team workspaces and inbox: no hidden record anywhere in the payload.
    const payloads: string[] = [];
    const from = seedAddDays(seededToday, -40);
    const to = seedAddDays(seededToday, 50);
    const calendar = await apiAs<{ calendar: { items: { project: { id: string } }[]; truncated: boolean } }>(
      "staffOps",
      `/api/v1/calendar?from=${from}&to=${to}`,
    );
    expect(calendar.calendar.truncated).toBe(false);
    payloads.push(JSON.stringify(calendar));
    const ownerCalendar = await apiAs<{ calendar: { items: { project: { id: string } }[] } }>(
      "owner",
      `/api/v1/calendar?from=${from}&to=${to}&projectId=${await projectId(SEED_SHARED_LAUNCH_PROJECT_KEY)}`,
    );
    expect(ownerCalendar.calendar.items.length).toBeGreaterThan(0);
    const week = weekStartOf(seededToday);
    const ownerWeekly = await apiAs<WeeklySummaryResponse>("owner", `/api/v1/weekly-summary?weekStart=${week}`);
    expect(ownerWeekly.summary.handovers.offered).toBeGreaterThanOrEqual(3);
    expect(ownerWeekly.summary.handovers.acknowledged).toBe(1);
    expect(ownerWeekly.summary.milestones.verified).toBe(4);
    const opsWeekly = await apiAs<WeeklySummaryResponse>("staffOps", `/api/v1/weekly-summary?weekStart=${week}`);
    expect(opsWeekly.summary).toMatchObject({
      projectCount: SEED_PROJECTS.filter((seedProject) => seedProject.teams.includes("ops")).length,
      handovers: { offered: 0, acknowledged: 0, escalated: 0 },
      milestones: { verified: 0, dueInWeek: 0 },
    });
    payloads.push(JSON.stringify(opsWeekly));
    for (const weekStart of [seedAddDays(week, -7), seedAddDays(week, -14)]) {
      payloads.push(JSON.stringify(await apiAs("staffOps", `/api/v1/weekly-summary?weekStart=${weekStart}`)));
    }
    payloads.push(JSON.stringify(await apiAs("staffOps", "/api/v1/team-workspaces")));
    for (const tab of ["action", "updates"]) {
      payloads.push(JSON.stringify(await apiAs("staffOps", `/api/v1/inbox?tab=${tab}&limit=100`)));
    }
    payloads.push(JSON.stringify(await apiAs("staffOps", "/api/v1/me/work")));
    for (const payload of payloads) {
      for (const id of hiddenRecordIds) {
        expect(payload.includes(id), id).toBe(false);
      }
      for (const { name } of hiddenProjects.results) {
        expect(payload.includes(JSON.stringify(name)), name).toBe(false);
      }
    }
    const opsId = await userIdByEmail(seedPersona("staffOps").email);
    expect(
      await env.DB.prepare(`SELECT COUNT(*) AS value FROM notification WHERE recipient_user_id = ? AND project_id ${inHidden}`)
        .bind(opsId, hiddenJson)
        .first<{ value: number }>(),
    ).toEqual({ value: 0 });
  });
});
