import {
  CHECKIN_AUTO_LIST_MAX,
  CHECKIN_CONFLICT_REASONS,
  CHECKIN_NOTE_TOO_LONG_MESSAGE,
  checkinCommandResponseSchema,
  checkinListResponseSchema,
  checkinTodayResponseSchema,
  type CheckinCommandResponse,
} from "@dotteam/shared/contracts/updates";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkinWibDate, wibDayBounds } from "../../src/lib/checkins/checkin-clock";
import { prepareCheckinPut, putTodayCheckin } from "../../src/lib/checkins/checkin-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  UPDATE_PROJECTS,
  UPDATE_TASKS,
  UPDATE_TEAMS,
  UPDATE_USERS,
  addToTeam,
  countUpdateRows,
  removeFromTeam,
  restoreUpdateFixture,
  seedExtraTasks,
  seedStatusChange,
  selectUpdateRows,
  setActivityTime,
  setTaskAssignee,
  setupUpdateApiFixture,
  updateApi,
  type UpdateApiFixture,
  type UpdateApiMember,
} from "../helpers/update-fixture";

// TASK-064 daily check-in (`B02-L2-16`, AC-04, AC-14, DEC-022): the auto
// list comes from `task_activity` (status changes of the WIB day with the
// member as actor or assignee) under the TASK-050 predicate, so a member
// never retypes work and never sees a hidden task; `PUT` creates today's
// check-in, a second one the same WIB day amends with `expectedVersion`;
// another team's Director gets 404. Status changes are seeded through the
// TASK-057 builder and placed inside today's WIB day, so the test does not
// depend on the hour it runs.

const TODAY_PATH = "/api/v1/checkins/today";

let fixture: UpdateApiFixture;
let keyCounter = 0;

beforeAll(async () => {
  fixture = await setupUpdateApiFixture();
});

beforeEach(async () => {
  await restoreUpdateFixture();
});

function nextKey(): string {
  keyCounter += 1;
  return `checkin-key-${keyCounter}`;
}

/** An instant `seconds` after the start of today's WIB day, by the server clock. */
function todayAt(seconds: number): string {
  const start = Date.parse(wibDayBounds(checkinWibDate(Date.now())).start);
  return new Date(start + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

async function changeStatusToday(actorId: string, taskId: string, toStatus: "in_review" | "in_progress" | "done", seconds: number) {
  await setActivityTime(await seedStatusChange(actorId, taskId, toStatus), todayAt(seconds));
}

function putToday(member: UpdateApiMember, body: unknown, key = nextKey()): Promise<Response> {
  return updateApi(member, "PUT", TODAY_PATH, { body, idempotencyKey: key });
}

async function checkinCommand(response: Response, status: number): Promise<CheckinCommandResponse> {
  expect(response.status).toBe(status);
  return checkinCommandResponseSchema.parse(await response.json());
}

describe("GET /api/v1/checkins/today", () => {
  it("lists today's status changes with the member as actor or assignee, last status first, never a hidden task", async () => {
    // Staff moves `work` twice today; its last status is `in_progress`.
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review", 60);
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_progress", 120);
    // The reviewer accepts `review`, assigned to Staff: on Staff's list without Staff acting.
    await changeStatusToday(UPDATE_USERS.teammate, UPDATE_TASKS.review, "done", 180);
    // The teammate's own task: not on Staff's list.
    await changeStatusToday(UPDATE_USERS.teammate, UPDATE_TASKS.other, "in_review", 240);
    // A task assigned to Staff in a project Staff cannot see: never listed.
    await setTaskAssignee(UPDATE_TASKS.ops, UPDATE_USERS.staff);
    await changeStatusToday(UPDATE_USERS.opsStaff, UPDATE_TASKS.ops, "in_review", 300);
    // Yesterday: not listed.
    await setActivityTime(await seedStatusChange(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review"), todayAt(-60));

    const response = await updateApi(fixture.staff, "GET", TODAY_PATH);
    expect(response.status).toBe(200);
    const body = checkinTodayResponseSchema.parse(await response.json());
    expect(body.wibDate).toBe(checkinWibDate(Date.now()));
    expect(body.checkin).toBeNull();
    expect(body.autoListTruncated).toBe(false);
    expect(body.autoList).toEqual([
      {
        task: { id: UPDATE_TASKS.review, title: `Synthetic ${UPDATE_TASKS.review}` },
        project: { id: UPDATE_PROJECTS.p, name: `Synthetic ${UPDATE_PROJECTS.p}` },
        toStatus: "done",
        changedAt: todayAt(180),
      },
      {
        task: { id: UPDATE_TASKS.work, title: `Synthetic ${UPDATE_TASKS.work}` },
        project: { id: UPDATE_PROJECTS.p, name: `Synthetic ${UPDATE_PROJECTS.p}` },
        toStatus: "in_progress",
        changedAt: todayAt(120),
      },
    ]);
  });
});

describe("GET /api/v1/checkins/today, same-second changes", () => {
  it("shows the status inserted last when two changes share a second, whatever their ids", async () => {
    // Resubmit then accept within one second (the TASK-074 daily loop): ids are
    // random, so the later change gets an id that sorts first here.
    const resubmit = await seedStatusChange(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review");
    const accept = await seedStatusChange(UPDATE_USERS.teammate, UPDATE_TASKS.work, "done");
    await setActivityTime(resubmit, todayAt(60));
    await setActivityTime(accept, todayAt(60));
    await env.DB.batch([
      env.DB.prepare("UPDATE task_activity SET id = 'activity-zz-resubmit' WHERE id = ?").bind(resubmit),
      env.DB.prepare("UPDATE task_activity SET id = 'activity-aa-accept' WHERE id = ?").bind(accept),
    ]);

    const response = await updateApi(fixture.staff, "GET", TODAY_PATH);
    expect(response.status).toBe(200);
    const body = checkinTodayResponseSchema.parse(await response.json());
    expect(body.autoList.map((item) => [item.task.id, item.toStatus])).toEqual([[UPDATE_TASKS.work, "done"]]);
  });
});

describe("PUT /api/v1/checkins/today", () => {
  it("stores the auto list with the note, audited and without a notification", async () => {
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review", 60);
    const created = await checkinCommand(await putToday(fixture.staff, { note: "Synthetic note" }), 201);
    expect(created.version).toBe(1);
    expect(created.checkin).toMatchObject({
      user: { id: UPDATE_USERS.staff, name: `Synthetic ${UPDATE_USERS.staff}` },
      wibDate: checkinWibDate(Date.now()),
      note: "Synthetic note",
      tasks: [
        {
          task: { id: UPDATE_TASKS.work, title: `Synthetic ${UPDATE_TASKS.work}` },
          project: { id: UPDATE_PROJECTS.p, name: `Synthetic ${UPDATE_PROJECTS.p}` },
          toStatus: "in_review",
        },
      ],
    });
    expect(await countUpdateRows()).toMatchObject({
      daily_checkin: 1,
      daily_checkin_task: 1,
      notification: 0,
      // One for the seeded status change, one for the check-in.
      audit_event: 2,
    });
    const [audit] = await selectUpdateRows<{ action: string }>("SELECT action FROM audit_event ORDER BY rowid DESC LIMIT 1");
    expect(audit?.action).toBe("checkin.submitted");

    const today = checkinTodayResponseSchema.parse(await (await updateApi(fixture.staff, "GET", TODAY_PATH)).json());
    expect(today.promptOpen).toBe(false);
    expect(today.checkin?.id).toBe(created.checkin.id);
  });

  it("amends the same WIB day with expectedVersion, keeping earlier references and adding new ones", async () => {
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review", 60);
    const created = await checkinCommand(await putToday(fixture.staff, { note: "First" }), 201);

    // Without expectedVersion a second check-in the same day conflicts.
    await expectApiError(await putToday(fixture.staff, { note: "Second" }), 409, "VERSION_CONFLICT", {
      reason: CHECKIN_CONFLICT_REASONS.alreadySubmitted,
    });

    // Later that day `work` moves on and `review` is accepted.
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_progress", 120);
    await changeStatusToday(UPDATE_USERS.teammate, UPDATE_TASKS.review, "done", 180);
    const amended = await checkinCommand(await putToday(fixture.staff, { note: "Amended", expectedVersion: 1 }), 200);
    expect(amended.version).toBe(2);
    expect(amended.checkin.id).toBe(created.checkin.id);
    expect(amended.checkin.note).toBe("Amended");
    expect(amended.checkin.tasks.map(({ task, toStatus }) => ({ id: task.id, toStatus }))).toEqual([
      { id: UPDATE_TASKS.review, toStatus: "done" },
      { id: UPDATE_TASKS.work, toStatus: "in_progress" },
    ]);
    expect((await countUpdateRows()).daily_checkin).toBe(1);
    const [audit] = await selectUpdateRows<{ action: string }>("SELECT action FROM audit_event ORDER BY rowid DESC LIMIT 1");
    expect(audit?.action).toBe("checkin.amended");

    // A stale amendment conflicts and writes nothing.
    const before = await countUpdateRows();
    await expectApiError(await putToday(fixture.staff, { note: "Stale", expectedVersion: 1 }), 409, "VERSION_CONFLICT");
    expect(await countUpdateRows()).toEqual(before);
  });

  it("replays a retried create with the same key after it committed", async () => {
    const key = nextKey();
    const first = await checkinCommand(await putToday(fixture.staff, { note: "Once" }, key), 201);
    const retry = await checkinCommand(await putToday(fixture.staff, { note: "Once" }, key), 201);
    expect(retry.mutationId).toBe(first.mutationId);
    await expectApiError(await putToday(fixture.staff, { note: "Other" }, key), 409, "IDEMPOTENCY_CONFLICT", {
      reason: "PAYLOAD_MISMATCH",
    });
    expect((await countUpdateRows()).daily_checkin).toBe(1);
  });

  it("replays a retried create after today's auto list changed, re-reading the stored check-in", async () => {
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review", 60);
    const key = nextKey();
    const first = await checkinCommand(await putToday(fixture.staff, { note: "Once" }, key), 201);
    // The reviewer accepts `review` (assigned to Staff): today's auto list grows.
    await changeStatusToday(UPDATE_USERS.teammate, UPDATE_TASKS.review, "done", 120);
    const before = await countUpdateRows();
    const retry = await checkinCommand(await putToday(fixture.staff, { note: "Once" }, key), 201);
    expect(retry.mutationId).toBe(first.mutationId);
    expect(retry.checkin).toEqual(first.checkin);
    expect(await countUpdateRows()).toEqual(before);
  });

  it("replays a retried amendment after today's auto list changed", async () => {
    await checkinCommand(await putToday(fixture.staff, { note: "First" }), 201);
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review", 60);
    const key = nextKey();
    const amended = await checkinCommand(await putToday(fixture.staff, { note: "Amended", expectedVersion: 1 }, key), 200);
    await changeStatusToday(UPDATE_USERS.teammate, UPDATE_TASKS.review, "done", 120);
    const before = await countUpdateRows();
    const retry = await checkinCommand(await putToday(fixture.staff, { note: "Amended", expectedVersion: 1 }, key), 200);
    expect(retry.mutationId).toBe(amended.mutationId);
    expect(retry.version).toBe(2);
    expect(retry.checkin.tasks.map(({ task }) => task.id)).toEqual([UPDATE_TASKS.work]);
    expect(await countUpdateRows()).toEqual(before);
    // Another note under the same key is still a mismatch.
    await expectApiError(
      await putToday(fixture.staff, { note: "Other", expectedVersion: 1 }, key),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
  });

  it("replays a retried create after a project was hidden, under current visibility", async () => {
    await addToTeam(UPDATE_TEAMS.ops, UPDATE_USERS.staff);
    await setTaskAssignee(UPDATE_TASKS.ops, UPDATE_USERS.staff);
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.ops, "in_review", 60);
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review", 120);
    const key = nextKey();
    const first = await checkinCommand(await putToday(fixture.staff, { note: "Both" }, key), 201);
    expect(first.checkin.tasks.map(({ task }) => task.id)).toEqual([UPDATE_TASKS.ops, UPDATE_TASKS.work]);
    await removeFromTeam(UPDATE_TEAMS.ops, UPDATE_USERS.staff);
    const before = await countUpdateRows();
    const retry = await checkinCommand(await putToday(fixture.staff, { note: "Both" }, key), 201);
    expect(retry.mutationId).toBe(first.mutationId);
    expect(retry.checkin.tasks.map(({ task }) => task.id)).toEqual([UPDATE_TASKS.work]);
    expect(await countUpdateRows()).toEqual(before);
  });

  it(`caps the auto list at ${CHECKIN_AUTO_LIST_MAX} with autoListTruncated, and amends within the statement limit`, async () => {
    // `review` and `work` plus 24 extra tasks: 26 changes today.
    const extra = await seedExtraTasks(24, UPDATE_USERS.staff);
    for (const [index, taskId] of [UPDATE_TASKS.review, UPDATE_TASKS.work, ...extra].entries()) {
      await changeStatusToday(UPDATE_USERS.staff, taskId, "in_review", 60 + index);
    }
    const today = checkinTodayResponseSchema.parse(await (await updateApi(fixture.staff, "GET", TODAY_PATH)).json());
    expect(today.autoList).toHaveLength(CHECKIN_AUTO_LIST_MAX);
    expect(today.autoListTruncated).toBe(true);
    // Most recent first: the oldest change (`review`) is the one left out.
    expect(today.autoList.map(({ task }) => task.id)).not.toContain(UPDATE_TASKS.review);

    const created = await checkinCommand(await putToday(fixture.staff, { note: "Busy" }), 201);
    expect(created.checkin.tasks).toHaveLength(CHECKIN_AUTO_LIST_MAX);
    // The amendment rewrites every listed reference: 25 deletes and 25 inserts.
    const amended = await checkinCommand(await putToday(fixture.staff, { note: "Busier", expectedVersion: 1 }), 200);
    expect(amended.checkin.tasks).toHaveLength(CHECKIN_AUTO_LIST_MAX);
    expect((await countUpdateRows()).daily_checkin_task).toBe(CHECKIN_AUTO_LIST_MAX);
  });

  it("answers an amendment without a check-in with CHECKIN_NOT_SUBMITTED", async () => {
    await expectApiError(await putToday(fixture.staff, { note: "x", expectedVersion: 1 }), 409, "VERSION_CONFLICT", {
      reason: CHECKIN_CONFLICT_REASONS.notSubmitted,
    });
    expect((await countUpdateRows()).daily_checkin).toBe(0);
  });

  it("refuses a note over 1000 characters and a client-sent task list", async () => {
    expect((await putToday(fixture.staff, { note: "n".repeat(1000) })).status).toBe(201);
    await expectApiError(await putToday(fixture.teammate, { note: "n".repeat(1001) }), 422, "VALIDATION_FAILED", {
      fieldErrors: { note: [CHECKIN_NOTE_TOO_LONG_MESSAGE] },
    });
    await expectApiError(
      await putToday(fixture.teammate, { note: "x", taskIds: [UPDATE_TASKS.ops] }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { taskIds: ["This field is not accepted."] } },
    );
    expect((await countUpdateRows()).daily_checkin).toBe(1);
  });

  it("lets only one of two concurrent creates of the same WIB day commit", async () => {
    const base = { actorId: UPDATE_USERS.staff, transport: "web" as const };
    const first = await prepareCheckinPut(env.DB, { ...base, idempotencyKey: "race-a", bodyText: '{"note":"A"}' });
    const second = await prepareCheckinPut(env.DB, { ...base, idempotencyKey: "race-b", bodyText: '{"note":"B"}' });
    expect(first.status).toBe("ready");
    expect(second.status).toBe("ready");
    if (first.status !== "ready" || second.status !== "ready") return;
    expect((await first.commit()).ok).toBe(true);
    const after = await countUpdateRows();
    expect(await second.commit()).toEqual({
      ok: false,
      code: "VERSION_CONFLICT",
      reason: CHECKIN_CONFLICT_REASONS.alreadySubmitted,
    });
    expect(await countUpdateRows()).toEqual(after);
    expect(after.daily_checkin).toBe(1);
  });

  it("puts an instant after 17:00 UTC on the next WIB date", async () => {
    const base = { actorId: UPDATE_USERS.staff, transport: "web" as const, bodyText: '{"note":"x"}' };
    const before = await putTodayCheckin(env.DB, { ...base, idempotencyKey: "day-a", now: Date.parse("2026-12-21T16:59:59Z") });
    const after = await putTodayCheckin(env.DB, { ...base, idempotencyKey: "day-b", now: Date.parse("2026-12-21T17:00:00Z") });
    expect(before.ok && before.created && before.checkin.wibDate).toBe("2026-12-21");
    expect(after.ok && after.created && after.checkin.wibDate).toBe("2026-12-22");
  });
});

describe("GET /api/v1/checkins?userId=", () => {
  it("serves the member, the owner and a Director sharing a team; 404 to anyone else", async () => {
    await checkinCommand(await putToday(fixture.staff, { note: "Mine" }), 201);
    const path = `/api/v1/checkins?userId=${UPDATE_USERS.staff}`;
    for (const reader of [fixture.staff, fixture.owner, fixture.director]) {
      const response = await updateApi(reader, "GET", path);
      expect(response.status).toBe(200);
      const page = checkinListResponseSchema.parse(await response.json());
      expect(page.items.map(({ note }) => note)).toEqual(["Mine"]);
    }
    for (const reader of [fixture.opsDirector, fixture.teammate, fixture.opsStaff]) {
      await expectApiError(await updateApi(reader, "GET", path), 404, "NOT_FOUND");
    }
    await expectApiError(await updateApi(fixture.owner, "GET", "/api/v1/checkins?userId=update-user-absent"), 404, "NOT_FOUND");
  });

  it("serves a CTO who shares a team with the member; 404 across teams", async () => {
    await checkinCommand(await putToday(fixture.staff, { note: "Delivery" }), 201);
    await checkinCommand(await putToday(fixture.opsStaff, { note: "Ops" }), 201);
    const same = await updateApi(fixture.cto, "GET", `/api/v1/checkins?userId=${UPDATE_USERS.staff}`);
    expect(same.status).toBe(200);
    expect(checkinListResponseSchema.parse(await same.json()).items.map(({ note }) => note)).toEqual(["Delivery"]);
    await expectApiError(
      await updateApi(fixture.cto, "GET", `/api/v1/checkins?userId=${UPDATE_USERS.opsStaff}`),
      404,
      "NOT_FOUND",
    );
  });

  it("drops a stored reference the reader cannot see now", async () => {
    // Staff also joins Ops, works an Ops task today and checks in.
    await addToTeam(UPDATE_TEAMS.ops, UPDATE_USERS.staff);
    await setTaskAssignee(UPDATE_TASKS.ops, UPDATE_USERS.staff);
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.ops, "in_review", 60);
    await changeStatusToday(UPDATE_USERS.staff, UPDATE_TASKS.work, "in_review", 120);
    const created = await checkinCommand(await putToday(fixture.staff, { note: "Both" }), 201);
    expect(created.checkin.tasks.map(({ task }) => task.id)).toEqual([UPDATE_TASKS.ops, UPDATE_TASKS.work]);
    expect((await countUpdateRows()).daily_checkin_task).toBe(2);

    const path = `/api/v1/checkins?userId=${UPDATE_USERS.staff}`;
    // The Delivery Director shares Delivery with Staff but does not see Ops.
    const director = checkinListResponseSchema.parse(await (await updateApi(fixture.director, "GET", path)).json());
    expect(director.items[0]?.tasks.map(({ task }) => task.id)).toEqual([UPDATE_TASKS.work]);
    // The Ops Director now shares Ops with Staff and sees only the Ops task.
    const opsDirector = checkinListResponseSchema.parse(await (await updateApi(fixture.opsDirector, "GET", path)).json());
    expect(opsDirector.items[0]?.tasks.map(({ task }) => task.id)).toEqual([UPDATE_TASKS.ops]);
  });
});
