import { CALENDAR_RANGE_MESSAGE, calendarResponseSchema } from "@dotteam/shared/contracts/coordination";
import { epochMsToInstant, toWibCalendarDate } from "@dotteam/shared";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_DATES,
  COORD_MILESTONES,
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_USERS,
  coordinationApi,
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";

// TASK-084 calendar (`B03-L2-13`, DEC-013): a read-only WIB agenda derived
// from visible task due dates and active/verified milestone target dates;
// every item falls on its stored WIB date, ordered by date, kind and id;
// hidden `projectId`/`teamId` filters return nothing; the window is at most
// 93 days.

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  fixture = await setupCoordinationApiFixture();
});

beforeEach(async () => {
  await resetCoordinationRows();
});

function calendarPath(params: Record<string, string>): string {
  return `/api/v1/calendar?${new URLSearchParams(params).toString()}`;
}

async function calendarAs(member: CoordinationApiMember, params: Record<string, string>) {
  const before = toWibCalendarDate(epochMsToInstant(Date.now()));
  const response = await coordinationApi(member, calendarPath(params));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  const { calendar } = calendarResponseSchema.parse(await response.json());
  expect([before, toWibCalendarDate(epochMsToInstant(Date.now()))]).toContain(calendar.today);
  expect(calendar.timeZone).toBe("Asia/Jakarta");
  return calendar;
}

function keysOf(calendar: { items: { kind: string; id: string; date: string }[] }): string[] {
  return calendar.items.map((item) => `${item.date} ${item.kind}:${item.id}`);
}

describe("calendar", () => {
  it("places visible tasks and milestones on their WIB dates, never hidden or closed ones", async () => {
    // Due the day before the window: stays out (calendar dates compare as WIB dates).
    await env.DB.prepare(
      `INSERT INTO task (id, project_id, title, title_normalized, status, created_by_user_id, due_date)
       VALUES ('calendar-day-before', ?, 'Day before', 'day before', 'ready', ?, '2099-06-23')`,
    )
      .bind(COORD_PROJECTS.shared, fixture.owner.userId)
      .run();
    const delivery = await calendarAs(fixture.deliveryStaff, { from: COORD_DATES.agenda, to: COORD_DATES.agenda });
    expect(keysOf(delivery)).toEqual([
      `${COORD_DATES.agenda} milestone:${COORD_MILESTONES.shared}`,
      `${COORD_DATES.agenda} task:${COORD_TASKS.shared}`,
    ]);
    expect(delivery.items[1]).toMatchObject({
      status: "in_progress",
      project: { id: COORD_PROJECTS.shared, name: "Orbit Shared Launch" },
      assignee: { id: COORD_USERS.dualStaff },
    });
    expect(delivery.truncated).toBe(false);

    const design = await calendarAs(fixture.designCto, { from: COORD_DATES.agenda, to: COORD_DATES.nextDay });
    expect(keysOf(design)).toEqual([
      `${COORD_DATES.agenda} milestone:${COORD_MILESTONES.designPrivate}`,
      `${COORD_DATES.agenda} milestone:${COORD_MILESTONES.shared}`,
      `${COORD_DATES.agenda} task:${COORD_TASKS.shared}`,
    ]);

    const two = await calendarAs(fixture.deliveryStaff, { from: COORD_DATES.agenda, to: COORD_DATES.nextDay });
    expect(keysOf(two).at(-1)).toBe(`${COORD_DATES.nextDay} task:${COORD_TASKS.delivery}`);

    const ops = await calendarAs(fixture.opsStaff, { from: COORD_DATES.agenda, to: COORD_DATES.nextDay });
    expect(keysOf(ops)).toEqual([`${COORD_DATES.agenda} task:${COORD_TASKS.ops}`]);
  });

  it("returns nothing for a hidden projectId or a teamId outside the reader's teams", async () => {
    const range = { from: COORD_DATES.agenda, to: COORD_DATES.nextDay };
    expect((await calendarAs(fixture.deliveryStaff, { ...range, projectId: COORD_PROJECTS.designPrivate })).items).toEqual([]);
    expect((await calendarAs(fixture.deliveryStaff, { ...range, teamId: COORD_TEAMS.design })).items).toEqual([]);
    expect((await calendarAs(fixture.opsStaff, { ...range, teamId: COORD_TEAMS.delivery })).items).toEqual([]);
    const ownDesign = await calendarAs(fixture.dualStaff, { ...range, teamId: COORD_TEAMS.design });
    expect(new Set(ownDesign.items.map((item) => item.project.id))).toEqual(
      new Set([COORD_PROJECTS.shared, COORD_PROJECTS.designPrivate]),
    );
    const ownerDesign = await calendarAs(fixture.owner, { ...range, teamId: COORD_TEAMS.design });
    expect(keysOf(ownerDesign)).toEqual(keysOf(ownDesign));
    const sharedOnly = await calendarAs(fixture.deliveryStaff, { ...range, projectId: COORD_PROJECTS.shared });
    expect(sharedOnly.items.every((item) => item.project.id === COORD_PROJECTS.shared)).toBe(true);
  });

  it("accepts up to 93 days and refuses longer, reversed or malformed ranges", async () => {
    expect((await calendarAs(fixture.deliveryStaff, { from: "2099-04-01", to: "2099-07-02" })).items.length).toBeGreaterThan(0);
    for (const params of [
      { from: "2099-04-01", to: "2099-07-03" },
      { from: COORD_DATES.nextDay, to: COORD_DATES.agenda },
    ]) {
      await expectApiError(await coordinationApi(fixture.deliveryStaff, calendarPath(params)), 422, "VALIDATION_FAILED", {
        fieldErrors: { to: [CALENDAR_RANGE_MESSAGE] },
      });
    }
    await expectApiError(
      await coordinationApi(fixture.deliveryStaff, calendarPath({ from: "2099-02-30", to: COORD_DATES.agenda })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { from: [expect.any(String)] } },
    );
    await expectApiError(
      await coordinationApi(fixture.deliveryStaff, calendarPath({ to: COORD_DATES.agenda })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { from: [expect.any(String)] } },
    );
  });
});
