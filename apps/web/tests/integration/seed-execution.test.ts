import { env } from "cloudflare:workers";
import { wibStartOfDay } from "@dotteam/shared";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SeedTableCounts } from "../../src/lib/dev-seed/seed-counts";
import { seedWibToday } from "../../src/lib/dev-seed/seed-clock";
import {
  SEED_CHECKIN_PERSONA_KEY,
  SEED_DELIVERY_TASK_PROJECT_KEY,
  SEED_FILE_EVIDENCE_FILENAME,
  SEED_FILE_EVIDENCE_TASK_KEY,
  SEED_LONG_TASK_TITLE,
  SEED_NEEDS_REASSIGNMENT_TASK_KEY,
  SEED_TASKS_PER_BULK_PROJECT,
  seedAddDays,
  seedCheckinKey,
  seedExecutionPlan,
  seedTaskCreateKey,
  seedTaskStepKey,
} from "../../src/lib/dev-seed/seed-execution-dataset";
import { SEED_PERSONAS, SEED_PROJECTS } from "../../src/lib/dev-seed/seed-dataset";
import { countSeedTables } from "../../src/lib/dev-seed/seed-synthetic";
import { cookieHeaderFrom, getApi, signIn } from "../helpers/auth-fixtures";
import {
  SEED_RUN_TIMEOUT_MS,
  SEED_TEST_PASSWORD,
  ZERO_SEED_CREATED,
  resetSeedState,
  runSeed,
  seedPersona,
  userIdByEmail,
} from "../helpers/seed-fixture";

// TASK-066 daily-execution seed on the local test D1/R2: idempotent counts
// (also past the 24 h replay window), the AC-03 dataset written through the
// Batch 02 services as each persona over `cli`, and AC-14 through the real
// HTTP routes: Ops Staff sees no Delivery task, comment, blocker, update,
// file, check-in or notification. Tests that delete or edit a seed receipt
// run on their own freshly seeded state, so test order does not matter; a
// fixed clock at 17:00:00Z puts the whole plan on the next WIB day.

const ZERO_CREATED = ZERO_SEED_CREATED;

async function rows<T>(sql: string, ...binds: unknown[]): Promise<T[]> {
  const { results } = await env.DB.prepare(sql)
    .bind(...binds)
    .all<T>();
  return results;
}

async function value(sql: string, ...binds: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...binds)
    .first<{ value: number }>();
  return row?.value ?? 0;
}

async function personaId(key: Parameters<typeof seedPersona>[0]): Promise<string> {
  return userIdByEmail(seedPersona(key).email);
}

describe("seedSyntheticWorkspace daily-execution data", { timeout: SEED_RUN_TIMEOUT_MS }, () => {
  let firstCounts: SeedTableCounts;
  let ownerUserId: string;
  /** The WIB day the seed ran for, fixed once (no `Date.now()` after seeding). */
  let seededToday: string;

  beforeAll(async () => {
    await resetSeedState();
    const seedNow = Date.now();
    seededToday = seedWibToday(seedNow);
    const first = await runSeed(SEED_TEST_PASSWORD, seedNow);
    if (!first.ok) {
      throw new Error(`seed refused: ${first.reason}`);
    }
    firstCounts = first.counts;
    ownerUserId = first.ownerUserId;
  }, SEED_RUN_TIMEOUT_MS);

  it("writes nothing on a second run, also once every receipt is past the 24 h replay window", async () => {
    // Sign-ins of the HTTP tests add sessions and rate-limit rows; the seed's own rows are unchanged.
    const before = await countSeedTables(env.DB);
    expect({ ...before, session: firstCounts.session, auth_rate_limit: firstCounts.auth_rate_limit }).toEqual(
      firstCounts,
    );
    const second = await runSeed();
    expect(second).toMatchObject({ ok: true, created: ZERO_CREATED, counts: before });

    await env.DB.prepare(
      "UPDATE mutation_receipt SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-2 days')",
    ).run();
    const third = await runSeed();
    expect(third).toMatchObject({ ok: true, created: ZERO_CREATED, counts: before });
    expect(await countSeedTables(env.DB)).toEqual(before);
  });

  it("creates at least 120 tasks on at least 3 draft projects in every status and priority", async () => {
    const perProject = await rows<{ name: string; lifecycle: string; tasks: number }>(
      `SELECT project.name, project.lifecycle, COUNT(*) AS tasks
       FROM task JOIN project ON project.id = task.project_id GROUP BY task.project_id`,
    );
    const total = perProject.reduce((sum, row) => sum + row.tasks, 0);
    expect(total).toBeGreaterThanOrEqual(120);
    expect(perProject.filter((row) => row.tasks >= SEED_TASKS_PER_BULK_PROJECT)).toHaveLength(3);
    // Every project of the TASK-066 plan stays `draft` (the TASK-085 coordination projects move on).
    const plan = seedExecutionPlan(seededToday);
    const executionNames = new Set(
      [...plan.beforeSuspension, ...plan.tasks].map(
        (taskPlan) => SEED_PROJECTS.find((seedProject) => seedProject.key === taskPlan.projectKey)?.name,
      ),
    );
    const executionProjects = perProject.filter((row) => executionNames.has(row.name));
    expect(executionProjects).toHaveLength(executionNames.size);
    expect(executionProjects.every((row) => row.lifecycle === "draft")).toBe(true);

    const statuses = await rows<{ status: string }>("SELECT DISTINCT status FROM task ORDER BY status");
    expect(statuses.map((row) => row.status)).toEqual(
      ["backlog", "canceled", "done", "in_progress", "in_review", "ready"],
    );
    const priorities = await rows<{ priority: number }>("SELECT DISTINCT priority FROM task ORDER BY priority");
    expect(priorities.map((row) => row.priority)).toEqual([0, 1, 2, 3]);
  });

  it("has overdue, due-today, undated, canceled and reopened tasks and a 200-character title", async () => {
    const today = seededToday;
    const open = "status NOT IN ('done', 'canceled')";
    expect(await value(`SELECT COUNT(*) AS value FROM task WHERE ${open} AND due_date < ?`, today)).toBeGreaterThan(0);
    expect(await value(`SELECT COUNT(*) AS value FROM task WHERE ${open} AND due_date = ?`, today)).toBeGreaterThan(0);
    expect(await value("SELECT COUNT(*) AS value FROM task WHERE due_date IS NULL")).toBeGreaterThan(0);
    expect(await value("SELECT COUNT(*) AS value FROM task WHERE status = 'canceled'")).toBeGreaterThan(0);
    expect(
      await value(
        `SELECT COUNT(DISTINCT task_id) AS value FROM task_activity
         WHERE kind = 'status_changed' AND from_status = 'done' AND to_status = 'in_progress'`,
      ),
    ).toBeGreaterThan(0);
    const [long] = await rows<{ title: string }>("SELECT title FROM task WHERE title = ?", SEED_LONG_TASK_TITLE);
    expect(long?.title).toHaveLength(200);
    // Status changes happened today (WIB), so screens and the check-in see them.
    expect(
      await value(
        "SELECT COUNT(*) AS value FROM task_activity WHERE kind = 'status_changed' AND created_at >= ?",
        wibStartOfDay(today),
      ),
    ).toBeGreaterThan(0);
  });

  it("puts a task in review with a designated Staff reviewer who got the review request", async () => {
    const reviewed = await rows<{ id: string; reviewer_role: string; assignee_role: string }>(
      `SELECT task.id, reviewer.role AS reviewer_role, assignee.role AS assignee_role
       FROM task
       JOIN member AS reviewer ON reviewer.user_id = task.reviewer_user_id
       JOIN member AS assignee ON assignee.user_id = task.assignee_user_id
       WHERE task.status = 'in_review'`,
    );
    const staffReviewed = reviewed.find((row) => row.reviewer_role === "staff");
    expect(staffReviewed?.assignee_role).toBe("staff");
    const reviewerId = await personaId("staffEngineering");
    expect(
      await value(
        "SELECT COUNT(*) AS value FROM notification WHERE kind = 'review_requested' AND task_id = ? AND recipient_user_id = ?",
        staffReviewed?.id,
        reviewerId,
      ),
    ).toBe(1);
  });

  it("assigned a task to the Ops Director before the suspension, so it needs reassignment", async () => {
    const directorOpsId = await personaId("directorOps");
    const assigned = await rows<{ status: string; member_status: string }>(
      `SELECT task.status, member.status AS member_status FROM task
       JOIN member ON member.user_id = task.assignee_user_id WHERE task.assignee_user_id = ?`,
      directorOpsId,
    );
    expect(assigned).toEqual([{ status: "ready", member_status: "suspended" }]);
    expect(
      await value(
        "SELECT COUNT(*) AS value FROM mutation_receipt WHERE idempotency_key = ?",
        seedTaskCreateKey(SEED_NEEDS_REASSIGNMENT_TASK_KEY),
      ),
    ).toBe(1);
  });

  it("has open required, open critical and resolved blockers", async () => {
    expect(
      await value("SELECT COUNT(*) AS value FROM blocker WHERE status = 'open' AND required = 1 AND critical = 0"),
    ).toBeGreaterThan(0);
    expect(await value("SELECT COUNT(*) AS value FROM blocker WHERE status = 'open' AND critical = 1")).toBeGreaterThan(
      0,
    );
    expect(
      await value("SELECT COUNT(*) AS value FROM blocker WHERE status = 'resolved' AND resolution_reason IS NOT NULL"),
    ).toBeGreaterThan(0);
    expect(await value("SELECT COUNT(*) AS value FROM blocker WHERE follow_up_date < ?", seededToday)).toBe(0);
  });

  it("has URL and file evidence, exactly one withdrawn, and the file object stored in R2", async () => {
    expect(
      await value("SELECT COUNT(*) AS value FROM task_evidence WHERE kind = 'external_url' AND withdrawn_at IS NULL"),
    ).toBeGreaterThan(0);
    expect(await value("SELECT COUNT(*) AS value FROM task_evidence WHERE withdrawn_at IS NOT NULL")).toBe(1);
    const [file] = await rows<{ object_key: string; original_filename: string }>(
      `SELECT file_revision.object_key, file_revision.original_filename FROM task_evidence
       JOIN file_revision ON file_revision.id = task_evidence.file_revision_id
       WHERE task_evidence.kind = 'file_revision'`,
    );
    expect(file?.original_filename).toBe(SEED_FILE_EVIDENCE_FILENAME);
    const object = await env.FILES.head(file?.object_key ?? "");
    expect(object?.size).toBeGreaterThan(0);
  });

  it("has comments with replies and mentions, and every persona has unread inbox items", async () => {
    expect(await value("SELECT COUNT(*) AS value FROM comment WHERE reply_to_comment_id IS NOT NULL")).toBeGreaterThan(
      0,
    );
    expect(await value("SELECT COUNT(*) AS value FROM comment WHERE project_update_id IS NOT NULL")).toBeGreaterThan(0);
    for (const persona of SEED_PERSONAS) {
      const userId = await userIdByEmail(persona.email);
      expect(
        await value(
          "SELECT COUNT(*) AS value FROM notification WHERE recipient_user_id = ? AND read_at IS NULL",
          userId,
        ),
        persona.key,
      ).toBeGreaterThan(0);
      if (persona.status === "active") {
        expect(
          await value(
            "SELECT COUNT(*) AS value FROM notification WHERE recipient_user_id = ? AND kind = 'mentioned'",
            userId,
          ),
          persona.key,
        ).toBeGreaterThan(0);
      }
    }
    expect(
      await value("SELECT COUNT(*) AS value FROM notification WHERE recipient_user_id = ? AND read_at IS NULL", ownerUserId),
    ).toBeGreaterThan(0);
  });

  it("has two posted updates, one amended, and one check-in listing today's tasks", async () => {
    const updates = await rows<{ status: string; amended: number; revisions: number; tasks: number }>(
      `SELECT status, amended_at IS NOT NULL AS amended,
              (SELECT COUNT(*) FROM project_update_revision r WHERE r.project_update_id = project_update.id) AS revisions,
              (SELECT COUNT(*) FROM project_update_task t WHERE t.project_update_id = project_update.id) AS tasks
       FROM project_update ORDER BY amended DESC`,
    );
    expect(updates).toHaveLength(2);
    expect(updates.every((row) => row.status === "posted" && row.tasks > 0)).toBe(true);
    expect(updates.map((row) => [row.amended, row.revisions])).toEqual([
      [1, 2],
      [0, 1],
    ]);

    const checkins = await rows<{ user_id: string; wib_date: string; tasks: number }>(
      `SELECT user_id, wib_date,
              (SELECT COUNT(*) FROM daily_checkin_task t WHERE t.daily_checkin_id = daily_checkin.id) AS tasks
       FROM daily_checkin`,
    );
    expect(checkins).toEqual([
      { user_id: await personaId(SEED_CHECKIN_PERSONA_KEY), wib_date: seededToday, tasks: expect.any(Number) },
    ]);
    expect(checkins[0]?.tasks).toBeGreaterThan(0);
  });

  it("acts as each persona over `cli`; the suspended Ops Director never acts", async () => {
    const actors = await rows<{ actor_id: string; transports: string }>(
      `SELECT actor_id, group_concat(DISTINCT transport) AS transports FROM audit_event
       WHERE resource_type IN ('task', 'task_evidence', 'task_checklist_item', 'blocker', 'comment',
                               'project_update', 'daily_checkin', 'file_object')
       GROUP BY actor_id`,
    );
    const expected = await Promise.all(
      (
        [
          "directorDelivery",
          "ctoEngineering",
          "staffDelivery",
          "staffEngineering",
          "staffOps",
          // TASK-085 coordination tasks and comments.
          "ctoDesign",
          "staffDesign",
        ] as const
      ).map(personaId),
    );
    expect(actors.map((row) => row.actor_id).toSorted()).toEqual([ownerUserId, ...expected].toSorted());
    expect(actors.every((row) => row.transports === "cli")).toBe(true);
    const creators = await rows<{ role: string }>(
      "SELECT DISTINCT member.role FROM task JOIN member ON member.user_id = task.created_by_user_id ORDER BY member.role",
    );
    expect(creators.map((row) => row.role)).toEqual(["cto", "director", "owner"]);
  });

  it("through the HTTP routes, Ops Staff sees no Delivery task, comment, blocker, update, file, check-in or notification", async () => {
    const persona = seedPersona("staffOps");
    const response = await signIn({ email: persona.email, password: SEED_TEST_PASSWORD }, { ip: "198.51.100.66" });
    expect(response.status).toBe(200);
    const cookie = cookieHeaderFrom(response);

    const deliveryProjects = await rows<{ id: string }>(
      `SELECT DISTINCT project_team.project_id AS id FROM project_team
       JOIN team ON team.id = project_team.team_id WHERE team.name = 'Delivery'`,
    );
    const deliveryProjectIds = new Set(deliveryProjects.map((row) => row.id));
    const deliveryTasks = await rows<{ id: string }>(
      `SELECT task.id FROM task WHERE task.project_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...deliveryProjectIds]),
    );
    expect(deliveryTasks.length).toBeGreaterThan(SEED_TASKS_PER_BULK_PROJECT);
    const deliveryUpdates = await rows<{ id: string }>(
      "SELECT id FROM project_update WHERE project_id IN (SELECT value FROM json_each(?))",
      JSON.stringify([...deliveryProjectIds]),
    );
    expect(deliveryUpdates.length).toBeGreaterThan(0);
    expect(
      await value(
        `SELECT COUNT(*) AS value FROM comment WHERE project_id IN (SELECT value FROM json_each(?))`,
        JSON.stringify([...deliveryProjectIds]),
      ),
    ).toBeGreaterThan(0);
    expect(
      await value(
        `SELECT COUNT(*) AS value FROM blocker WHERE project_id IN (SELECT value FROM json_each(?))`,
        JSON.stringify([...deliveryProjectIds]),
      ),
    ).toBeGreaterThan(0);
    // The seeded R2 PDF is file evidence on a Delivery task.
    const deliveryFiles = await rows<{ file_id: string; revision_id: string }>(
      `SELECT file_revision.file_object_id AS file_id, file_revision.id AS revision_id
       FROM task_evidence
       JOIN file_revision ON file_revision.id = task_evidence.file_revision_id
       JOIN task ON task.id = task_evidence.task_id
       WHERE task.project_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...deliveryProjectIds]),
    );
    expect(deliveryFiles).toHaveLength(1);
    const checkinUserIds = await Promise.all(
      (["staffDelivery", "directorDelivery", SEED_CHECKIN_PERSONA_KEY] as const).map(personaId),
    );
    const periodQuery = `periodStart=${seedAddDays(seededToday, -6)}&periodEnd=${seededToday}`;

    const hidden: string[] = [];
    for (const { id } of deliveryTasks) {
      hidden.push(`/api/v1/tasks/${id}`, `/api/v1/tasks/${id}/comments`, `/api/v1/tasks/${id}/activity`);
    }
    for (const id of deliveryProjectIds) {
      hidden.push(
        `/api/v1/projects/${id}/tasks`,
        `/api/v1/projects/${id}/people`,
        `/api/v1/projects/${id}/blockers`,
        `/api/v1/projects/${id}/updates`,
        `/api/v1/projects/${id}/updates/suggestions?${periodQuery}`,
      );
    }
    for (const { id } of deliveryUpdates) {
      hidden.push(`/api/v1/updates/${id}`, `/api/v1/updates/${id}/comments`);
    }
    for (const { file_id: fileId, revision_id: revisionId } of deliveryFiles) {
      hidden.push(`/files/${fileId}`, `/files/${fileId}/revisions/${revisionId}`);
    }
    // B02-L2-16: a Staff member reads only their own check-ins.
    for (const userId of checkinUserIds) {
      hidden.push(`/api/v1/checkins?userId=${userId}`);
    }
    for (const path of hidden) {
      const hiddenResponse = await getApi(path, cookie);
      await hiddenResponse.arrayBuffer();
      expect(hiddenResponse.status, path).toBe(404);
    }

    const feed = await getApi("/api/v1/updates?limit=100", cookie);
    expect(feed.status).toBe(200);
    const feedBody = (await feed.json()) as { items: { project: { id: string } }[] };
    expect(feedBody.items.some((item) => deliveryProjectIds.has(item.project.id))).toBe(false);

    const byTab = { action: 0, updates: 0 };
    let inboxItems = 0;
    for (const tab of ["action", "updates"] as const) {
      const inbox = await getApi(`/api/v1/inbox?tab=${tab}&limit=100`, cookie);
      expect(inbox.status).toBe(200);
      const body = (await inbox.json()) as {
        items: { project: { id: string }; readAt: string | null }[];
        nextCursor: string | null;
      };
      expect(body.nextCursor).toBeNull();
      expect(body.items.some((item) => deliveryProjectIds.has(item.project.id))).toBe(false);
      inboxItems += body.items.length;
      byTab[tab] += body.items.filter((item) => item.readAt === null).length;
    }
    // The unread badge counts exactly the visible unread items, none from Delivery.
    const unread = await getApi("/api/v1/inbox/unread-count", cookie);
    expect(unread.status).toBe(200);
    expect(await unread.json()).toEqual({ ok: true, unreadCount: byTab.action + byTab.updates, byTab });
    expect(
      await value(
        `SELECT COUNT(*) AS value FROM notification WHERE recipient_user_id = ?
         AND project_id IN (SELECT value FROM json_each(?))`,
        await personaId("staffOps"),
        JSON.stringify([...deliveryProjectIds]),
      ),
    ).toBe(0);

    const myWork = await getApi("/api/v1/me/work", cookie);
    expect(myWork.status).toBe(200);
    const myWorkBody = (await myWork.json()) as { groups: { items: { projectId: string }[] }[] };
    const myWorkItems = myWorkBody.groups.flatMap((group) => group.items);
    expect(myWorkItems.some((item) => deliveryProjectIds.has(item.projectId))).toBe(false);

    // Positive controls: the same session sees its own Ops tasks, work and inbox items.
    expect(inboxItems).toBeGreaterThan(0);
    expect(byTab.action + byTab.updates).toBeGreaterThan(0);
    expect(myWorkItems.length).toBeGreaterThan(0);
    const [opsTask] = await rows<{ id: string }>(
      "SELECT id FROM task WHERE assignee_user_id = ? LIMIT 1",
      await personaId("staffOps"),
    );
    expect((await getApi(`/api/v1/tasks/${opsTask?.id ?? ""}`, cookie)).status).toBe(200);
  });

  it("through the same routes, the Delivery Director reads the Delivery file, people, suggestions and check-ins", async () => {
    // Positive control for the 404s above: the paths and ids are real.
    const persona = seedPersona("directorDelivery");
    const response = await signIn({ email: persona.email, password: SEED_TEST_PASSWORD }, { ip: "198.51.100.67" });
    expect(response.status).toBe(200);
    const cookie = cookieHeaderFrom(response);
    const portalName = SEED_PROJECTS.find((seedProject) => seedProject.key === SEED_DELIVERY_TASK_PROJECT_KEY)?.name;
    const [portal] = await rows<{ id: string }>("SELECT id FROM project WHERE name = ?", portalName);
    const [file] = await rows<{ file_id: string; revision_id: string }>(
      `SELECT file_revision.file_object_id AS file_id, file_revision.id AS revision_id FROM task_evidence
       JOIN file_revision ON file_revision.id = task_evidence.file_revision_id`,
    );
    const visible = [
      `/files/${file?.file_id ?? ""}`,
      `/files/${file?.file_id ?? ""}/revisions/${file?.revision_id ?? ""}`,
      `/api/v1/projects/${portal?.id ?? ""}/people`,
      `/api/v1/projects/${portal?.id ?? ""}/updates/suggestions?periodStart=${seedAddDays(seededToday, -6)}&periodEnd=${seededToday}`,
      `/api/v1/checkins?userId=${await personaId("staffDelivery")}`,
    ];
    for (const path of visible) {
      const visibleResponse = await getApi(path, cookie);
      await visibleResponse.arrayBuffer();
      expect(visibleResponse.status, path).toBe(200);
    }
  });
});

describe("seedSyntheticWorkspace after a seed receipt is lost", { timeout: SEED_RUN_TIMEOUT_MS }, () => {
  // Each test deletes or edits receipts, so each gets its own seeded state.
  let seedNow: number;
  let seededToday: string;

  beforeEach(async () => {
    await resetSeedState();
    seedNow = Date.now();
    seededToday = seedWibToday(seedNow);
    const seeded = await runSeed(SEED_TEST_PASSWORD, seedNow);
    if (!seeded.ok) {
      throw new Error(`seed refused: ${seeded.reason}`);
    }
  }, SEED_RUN_TIMEOUT_MS);

  it("gives a persona with any check-in none, also one from an earlier day, even without the seed's receipt", async () => {
    const userId = await personaId(SEED_CHECKIN_PERSONA_KEY);
    await env.DB.prepare("UPDATE daily_checkin SET wib_date = ? WHERE user_id = ?")
      .bind(seedAddDays(seededToday, -1), userId)
      .run();
    await env.DB.prepare("DELETE FROM mutation_receipt WHERE idempotency_key = ?")
      .bind(seedCheckinKey(SEED_CHECKIN_PERSONA_KEY))
      .run();
    const checkinsBefore = await value("SELECT COUNT(*) AS value FROM daily_checkin");

    const rerun = await runSeed(SEED_TEST_PASSWORD, seedNow);
    expect(rerun).toMatchObject({ ok: true, created: ZERO_CREATED });
    expect(await value("SELECT COUNT(*) AS value FROM daily_checkin")).toBe(checkinsBefore);
    expect(
      await value("SELECT COUNT(*) AS value FROM daily_checkin WHERE user_id = ? AND wib_date = ?", userId, seededToday),
    ).toBe(0);
  });

  it("resumes a file evidence step whose upload committed: no second R2 object or revision, evidence attached once", async () => {
    const fileTask = seedExecutionPlan(seededToday).tasks.find((taskPlan) => taskPlan.key === SEED_FILE_EVIDENCE_TASK_KEY);
    const stepIndex = fileTask?.steps.findIndex((step) => step.kind === "fileEvidence") ?? -1;
    expect(stepIndex).toBeGreaterThanOrEqual(0);
    const attachKey = seedTaskStepKey(SEED_FILE_EVIDENCE_TASK_KEY, stepIndex, "fileEvidence");
    expect(
      await value("SELECT COUNT(*) AS value FROM mutation_receipt WHERE idempotency_key = ?", `${attachKey}.upload`),
    ).toBe(1);
    const [attached] = await rows<{ evidence_id: string; file_revision_id: string }>(
      `SELECT task_evidence.id AS evidence_id, task_evidence.file_revision_id FROM mutation_receipt
       JOIN task_evidence ON task_evidence.id = mutation_receipt.resource_id
       WHERE mutation_receipt.idempotency_key = ?`,
      attachKey,
    );
    expect(attached?.file_revision_id).toEqual(expect.any(String));
    // An interrupted run: the upload committed, the attach batch (evidence row and receipt) did not.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM task_evidence WHERE id = ?").bind(attached?.evidence_id),
      env.DB.prepare("DELETE FROM mutation_receipt WHERE idempotency_key = ?").bind(attachKey),
    ]);
    const objectsBefore = (await env.FILES.list()).objects.length;
    const revisionsBefore = await value("SELECT COUNT(*) AS value FROM file_revision");
    const fileObjectsBefore = await value("SELECT COUNT(*) AS value FROM file_object");

    const rerun = await runSeed(SEED_TEST_PASSWORD, seedNow);
    expect(rerun).toMatchObject({ ok: true, created: { ...ZERO_CREATED, taskWrites: 1 } });
    expect((await env.FILES.list()).objects.length).toBe(objectsBefore);
    expect(await value("SELECT COUNT(*) AS value FROM file_revision")).toBe(revisionsBefore);
    expect(await value("SELECT COUNT(*) AS value FROM file_object")).toBe(fileObjectsBefore);
    const fileEvidence = await rows<{ file_revision_id: string; withdrawn: number }>(
      `SELECT file_revision_id, withdrawn_at IS NOT NULL AS withdrawn FROM task_evidence WHERE kind = 'file_revision'`,
    );
    expect(fileEvidence).toEqual([{ file_revision_id: attached?.file_revision_id, withdrawn: 0 }]);
    expect(await runSeed(SEED_TEST_PASSWORD, seedNow)).toMatchObject({ ok: true, created: ZERO_CREATED });
  });

  it("refuses, writing nothing, a state whose Ops Director was suspended before the owner assigned their task", async () => {
    const taskKey = seedTaskCreateKey(SEED_NEEDS_REASSIGNMENT_TASK_KEY);
    // A receipt under that key from anyone but the owner does not count.
    await env.DB.prepare("UPDATE mutation_receipt SET actor_id = ? WHERE idempotency_key = ?")
      .bind(await personaId("staffOps"), taskKey)
      .run();
    const before = await countSeedTables(env.DB);
    expect(await runSeed()).toEqual({ ok: false, reason: "NEEDS_FRESH_STATE" });
    expect(await countSeedTables(env.DB)).toEqual(before);

    await env.DB.prepare("DELETE FROM mutation_receipt WHERE idempotency_key = ?").bind(taskKey).run();
    const afterDelete = await countSeedTables(env.DB);
    expect(await runSeed()).toEqual({ ok: false, reason: "NEEDS_FRESH_STATE" });
    expect(await countSeedTables(env.DB)).toEqual(afterDelete);
  });
});

describe("seedSyntheticWorkspace with a fixed clock", { timeout: SEED_RUN_TIMEOUT_MS }, () => {
  // 17:00:00Z is 00:00 WIB: the seed's day is already 2027-03-11 (deps.now).
  const BOUNDARY_NOW = Date.parse("2027-03-10T17:00:00Z");

  beforeAll(async () => {
    await resetSeedState();
    const seeded = await runSeed(SEED_TEST_PASSWORD, BOUNDARY_NOW);
    if (!seeded.ok) {
      throw new Error(`seed refused: ${seeded.reason}`);
    }
  }, SEED_RUN_TIMEOUT_MS);

  it("dates the plan, the updates and the check-in on the WIB day of `now`", async () => {
    expect(await rows("SELECT wib_date FROM daily_checkin")).toEqual([{ wib_date: "2027-03-11" }]);
    expect(await rows("SELECT DISTINCT period_end FROM project_update")).toEqual([{ period_end: "2027-03-11" }]);
    const [opsDirectorTask] = await rows<{ due_date: string }>(
      "SELECT task.due_date FROM mutation_receipt JOIN task ON task.id = mutation_receipt.resource_id WHERE idempotency_key = ?",
      seedTaskCreateKey(SEED_NEEDS_REASSIGNMENT_TASK_KEY),
    );
    expect(opsDirectorTask?.due_date).toBe(seedAddDays("2027-03-11", 3));
    expect(await rows("SELECT on_hold_review_date FROM project WHERE on_hold_review_date IS NOT NULL")).toEqual([
      { on_hold_review_date: seedAddDays("2027-03-11", 14) },
    ]);
    expect(
      await rows(
        "SELECT DISTINCT offered_at FROM handover WHERE offered_at IS NOT NULL ORDER BY offered_at ASC",
      ),
    ).toEqual([{ offered_at: "2027-03-03T17:00:00Z" }, { offered_at: "2027-03-10T17:00:00Z" }]);
  });
});
