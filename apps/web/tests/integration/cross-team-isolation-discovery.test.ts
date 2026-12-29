import {
  calendarResponseSchema,
  missingCheckinsResponseSchema,
  teamWorkspaceListResponseSchema,
  teamWorkspaceResponseSchema,
  weeklySummaryResponseSchema,
} from "@dotteam/shared/contracts/coordination";
import { inboxListResponseSchema, inboxUnreadCountResponseSchema } from "@dotteam/shared/contracts/inbox";
import { projectSummaryResponseSchema } from "@dotteam/shared/contracts/projects";
import { checkinListResponseSchema } from "@dotteam/shared/contracts/updates";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_HANDOVERS,
  COORD_MILESTONES,
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_UPDATES,
  COORD_USERS,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import {
  ISOLATION_CHECKIN_DATE,
  ISOLATION_IDS,
  isolationApi,
  isolationRead,
  setupIsolationFixture,
  type IsolationFixture,
} from "../helpers/isolation-fixture";
import { UNFINISHED_ROUTES } from "../helpers/isolation-process-apps";
import { isolationProcessTokens } from "../helpers/isolation-process-rows";
import { ISOLATION_ROUTES, isolationRouteKey } from "../helpers/isolation-routes";
import { messageOf, seedIsolationRooms } from "../helpers/isolation-routes-conversations";
import { ZERO_SEARCH_COUNTS, searchAs } from "../helpers/search-fixture";

// TASK-087 discovery denial (AC-01, AC-14, DEC-020, `B03-L1-05`, `B03-L2-01`,
// `B03-L2-12`, `B03-L2-13`): every list, search, calendar, summary, inbox and
// workspace read a reader outside a project can call carries no id, name,
// count or snippet of that project's records. Ops Staff sees nothing of
// Delivery or Design; Delivery sees the Shared project but nothing of
// Design Private, nor the Design Private part of Dual Staff's workload; the
// Shared project serves both teams.

let fixture: IsolationFixture;

beforeAll(async () => {
  fixture = await setupIsolationFixture();
  await seedIsolationRooms(fixture.owner.userId);
}, 60_000);

/** A past Monday holding the seeded creations, offer and posts (2026-12-01). */
const SEEDED_WEEK = "2026-11-30";
/** A past Tuesday on which nobody submitted a check-in. */
const UNSUBMITTED_DATE = "2026-11-24";

/** Ids and texts of every Delivery and Design record: none may reach Ops Staff. */
function opsForbiddenTokens(): string[] {
  return [
    COORD_PROJECTS.shared,
    COORD_PROJECTS.delivery,
    COORD_PROJECTS.designPrivate,
    COORD_PROJECTS.archive,
    messageOf(fixture.shared),
    ...designForbiddenTokens(),
    COORD_TASKS.shared,
    COORD_TASKS.delivery,
    COORD_TASKS.canceled,
    COORD_TASKS.archive,
    COORD_MILESTONES.shared,
    COORD_MILESTONES.excluded,
    COORD_UPDATES.sharedPosted,
    COORD_UPDATES.deliveryDraft,
    COORD_HANDOVERS.shared,
    COORD_HANDOVERS.canceled,
    ...isolationProcessTokens("shared"),
    ISOLATION_IDS.sharedPredecessorTask,
    ISOLATION_IDS.sharedComment,
    ISOLATION_IDS.sharedBlocker,
    ISOLATION_IDS.sharedKpi,
    ISOLATION_IDS.opsStaleNotification,
    fixture.files.shared.fileId,
    fixture.files.shared.revisionId,
    COORD_TEAMS.delivery,
    COORD_TEAMS.design,
    "team delivery",
    "team design",
    COORD_USERS.deliveryDirector,
    COORD_USERS.deliveryStaff,
    COORD_USERS.designCto,
    COORD_USERS.designStaff,
    COORD_USERS.dualStaff,
    "orbit",
    "isolation",
  ];
}

/** Ids and texts of every Design Private record: none may reach Delivery-only readers. */
function designForbiddenTokens(): string[] {
  return [
    ...isolationProcessTokens("design"),
    COORD_PROJECTS.designPrivate,
    messageOf(fixture.design),
    COORD_TASKS.designPrivate,
    COORD_MILESTONES.designPrivate,
    COORD_UPDATES.designPosted,
    ISOLATION_IDS.designHandover,
    ISOLATION_IDS.designPredecessorTask,
    ISOLATION_IDS.designComment,
    ISOLATION_IDS.designBlocker,
    ISOLATION_IDS.designKpi,
    ISOLATION_IDS.dualDesignNotification,
    ISOLATION_IDS.deliveryStaleNotification,
    fixture.files.design.fileId,
    fixture.files.design.revisionId,
    "secret",
  ];
}

/** The lists of TASK-137 and later, as their lanes catalogue them; an unfinished one still answers 404. */
const PROCESS_COLLECTION_READS = ISOLATION_ROUTES.filter(
  (entry) => entry.method === "GET" && entry.kind === "collection" && /^\/api\/v1\/(modules|resource-scopes|workflows|workflow-runs|requests|saved-views)$/.test(entry.route),
).filter((entry) => !UNFINISHED_ROUTES.has(isolationRouteKey(entry)));

/** Every collection read a member can call, with query variants that would surface hidden rows. */
function collectionReads(): string[] {
  return [
    "/api/v1/me",
    "/api/v1/projects",
    "/api/v1/projects?lifecycle=active",
    "/api/v1/projects?lifecycle=completed",
    `/api/v1/projects?teamId=${COORD_TEAMS.design}`,
    `/api/v1/projects?teamId=${COORD_TEAMS.delivery}`,
    "/api/v1/projects?q=orbit",
    "/api/v1/projects/summary",
    "/api/v1/team-workspaces",
    "/api/v1/updates",
    "/api/v1/checkins/today",
    "/api/v1/inbox?tab=action",
    "/api/v1/inbox?tab=updates",
    "/api/v1/inbox/unread-count",
    "/api/v1/me/work",
    "/api/v1/search?q=orbit&includeClosed=true",
    "/api/v1/search?q=secret&includeClosed=true",
    "/api/v1/search?q=isolation&includeClosed=true",
    "/api/v1/search?type=message&q=isolation",
    "/api/v1/search?type=message&q=message",
    `/api/v1/search?q=orbit&includeClosed=true&teamId=${COORD_TEAMS.design}`,
    `/api/v1/search?q=orbit&includeClosed=true&projectId=${COORD_PROJECTS.designPrivate}`,
    "/api/v1/calendar?from=2099-06-01&to=2099-06-30",
    "/api/v1/calendar?from=2019-12-15&to=2020-01-31",
    `/api/v1/calendar?from=2099-06-01&to=2099-06-30&teamId=${COORD_TEAMS.design}`,
    `/api/v1/calendar?from=2099-06-01&to=2099-06-30&projectId=${COORD_PROJECTS.designPrivate}`,
    `/api/v1/weekly-summary?weekStart=${SEEDED_WEEK}`,
    "/api/v1/weekly-summary",
    ...PROCESS_COLLECTION_READS.map((entry) => entry.path(fixture.shared)),
  ];
}

/**
 * Reads every collection (and `extraPaths`) as `member`, each of which must
 * answer exactly `200`, and returns each token (case-insensitive) found in a
 * response body, by path.
 */
async function leakedTokens(member: CoordinationApiMember, tokens: readonly string[], extraPaths: readonly string[] = []): Promise<string[]> {
  const leaks: string[] = [];
  for (const path of [...collectionReads(), ...extraPaths]) {
    const response = await isolationApi(member, "GET", path);
    const text = (await response.text()).toLowerCase();
    expect(response.status, `GET ${path} as ${member.userId}: ${text.slice(0, 200)}`).toBe(200);
    for (const token of tokens) {
      // A token the request itself sends (a search term or filter) may be echoed back.
      if (path.toLowerCase().includes(token.toLowerCase())) {
        continue;
      }
      if (text.includes(token.toLowerCase())) {
        leaks.push(`${path} → ${token}`);
      }
    }
  }
  return leaks;
}

describe("Ops Staff outside Delivery and Design", () => {
  it("finds no id, name or text of a Delivery or Design record, team or member in any collection read", async () => {
    expect(await leakedTokens(fixture.opsStaff, opsForbiddenTokens(), [`/api/v1/team-workspaces/${COORD_TEAMS.ops}`])).toEqual([]);
    // Dual Staff's check-ins answer like an unknown member's.
    await expectApiError(await isolationApi(fixture.opsStaff, "GET", `/api/v1/checkins?userId=${COORD_USERS.dualStaff}`), 404, "NOT_FOUND");
  }, 60_000);

  it("gets zero search hits, counts and snippets", async () => {
    for (const q of ["orbit", "secret", "isolation", "launch checklist"]) {
      const page = await searchAs(fixture.opsStaff, { q, includeClosed: "true" });
      expect(page.items).toEqual([]);
      expect(page.counts).toEqual(ZERO_SEARCH_COUNTS);
    }
  });

  it("gets zero message hits and a zero count, where a member of the discussions gets theirs", async () => {
    const messages = (member: CoordinationApiMember) => isolationRead(member, "/api/v1/search?type=message&q=isolation");
    expect(await messages(fixture.opsStaff)).toEqual({ ok: true, items: [], nextCursor: null, count: 0 });
    expect(await messages(fixture.deliveryStaff)).toMatchObject({ items: [{ messageId: messageOf(fixture.shared) }], count: 1 });
    expect(await messages(fixture.dualStaff)).toMatchObject({ count: 2 });
  });

  it("gets a calendar and weekly summary of the Ops project only", async () => {
    const calendar = calendarResponseSchema.parse(
      await isolationRead(fixture.opsStaff, "/api/v1/calendar?from=2099-06-01&to=2099-06-30"),
    ).calendar;
    expect(calendar.items.map((item) => `${item.kind}:${item.id}`)).toEqual([`task:${COORD_TASKS.ops}`]);
    const summary = weeklySummaryResponseSchema.parse(
      await isolationRead(fixture.opsStaff, `/api/v1/weekly-summary?weekStart=${SEEDED_WEEK}`),
    ).summary;
    const owner = weeklySummaryResponseSchema.parse(
      await isolationRead(fixture.owner, `/api/v1/weekly-summary?weekStart=${SEEDED_WEEK}`),
    ).summary;
    // Control: the week holds Delivery and Design events the owner counts.
    expect(owner.handovers.offered).toBe(1);
    expect(owner.updates.posted).toBe(2);
    expect(summary.projectCount).toBe(1);
    expect(summary.updates).toEqual({ posted: 0 });
    expect(summary.handovers).toEqual({ offered: 0, acknowledged: 0, escalated: 0 });
    expect(summary.milestones).toEqual({ verified: 0, dueInWeek: 0 });
    // Only the Ops task was created that week in the Ops project.
    expect(summary.tasks.created).toBe(1);
  });

  it("never lists, counts or marks a notification left on a project it does not see", async () => {
    for (const tab of ["action", "updates"]) {
      const page = inboxListResponseSchema.parse(await isolationRead(fixture.opsStaff, `/api/v1/inbox?tab=${tab}`));
      expect(page.items).toEqual([]);
    }
    const unread = inboxUnreadCountResponseSchema.parse(await isolationRead(fixture.opsStaff, "/api/v1/inbox/unread-count"));
    expect(unread.unreadCount).toBe(0);
    await expectApiError(
      await isolationApi(fixture.opsStaff, "POST", `/api/v1/inbox/${ISOLATION_IDS.opsStaleNotification}/read`),
      404,
      "NOT_FOUND",
    );
    const readAll = await isolationRead(fixture.opsStaff, "/api/v1/inbox/unread-count");
    expect(readAll).toMatchObject({ unreadCount: 0 });
    const markAll = await isolationApi(fixture.opsStaff, "POST", "/api/v1/inbox/read-all");
    expect(markAll.status).toBe(200);
    expect(await markAll.json()).toMatchObject({ markedCount: 0 });
    const row = await env.DB.prepare("SELECT read_at AS readAt FROM notification WHERE id = ?")
      .bind(ISOLATION_IDS.opsStaleNotification)
      .first<{ readAt: string | null }>();
    expect(row?.readAt).toBeNull();
  });

  it("gets 404 for every Delivery and Design team workspace", async () => {
    for (const teamId of [COORD_TEAMS.delivery, COORD_TEAMS.design]) {
      await expectApiError(await isolationApi(fixture.opsStaff, "GET", `/api/v1/team-workspaces/${teamId}`), 404, "NOT_FOUND");
    }
  });
});

describe("Delivery readers outside Design Private", () => {
  it("find no id, name or text of a Design Private record in any collection read", async () => {
    for (const member of [fixture.deliveryStaff, fixture.deliveryDirector]) {
      const extra = [`/api/v1/team-workspaces/${COORD_TEAMS.delivery}`];
      if (member === fixture.deliveryDirector) {
        extra.push(`/api/v1/checkins?userId=${COORD_USERS.dualStaff}`, "/api/v1/checkins/missing", `/api/v1/checkins/missing?date=${UNSUBMITTED_DATE}`);
      }
      expect(await leakedTokens(member, designForbiddenTokens(), extra), member.userId).toEqual([]);
    }
    // A Staff colleague's check-ins answer like an unknown member's; the missing list is leaders-only.
    await expectApiError(await isolationApi(fixture.deliveryStaff, "GET", `/api/v1/checkins?userId=${COORD_USERS.dualStaff}`), 404, "NOT_FOUND");
    await expectApiError(await isolationApi(fixture.deliveryStaff, "GET", "/api/v1/checkins/missing"), 403, "FORBIDDEN");
  }, 60_000);

  it("get 404 for the Design team workspace and zero Design search or calendar results", async () => {
    for (const member of [fixture.deliveryStaff, fixture.deliveryDirector]) {
      await expectApiError(await isolationApi(member, "GET", `/api/v1/team-workspaces/${COORD_TEAMS.design}`), 404, "NOT_FOUND");
      const secret = await searchAs(member, { q: "secret", includeClosed: "true" });
      expect(secret.counts).toEqual(ZERO_SEARCH_COUNTS);
      const byTeam = await searchAs(member, { q: "orbit", teamId: COORD_TEAMS.design, includeClosed: "true" });
      expect(byTeam.counts).toEqual(ZERO_SEARCH_COUNTS);
      for (const filter of [`teamId=${COORD_TEAMS.design}`, `projectId=${COORD_PROJECTS.designPrivate}`]) {
        const calendar = calendarResponseSchema.parse(
          await isolationRead(member, `/api/v1/calendar?from=2099-06-01&to=2099-06-30&${filter}`),
        ).calendar;
        expect(calendar.items, filter).toEqual([]);
      }
    }
  });

  it("count only the Shared update in the seeded week while Design counts its private one", async () => {
    const summaryOf = async (member: CoordinationApiMember) =>
      weeklySummaryResponseSchema.parse(await isolationRead(member, `/api/v1/weekly-summary?weekStart=${SEEDED_WEEK}`)).summary;
    expect((await summaryOf(fixture.deliveryDirector)).updates).toEqual({ posted: 1 });
    expect((await summaryOf(fixture.designCto)).updates).toEqual({ posted: 2 });
  });

  it("never see the Design Private part of Dual Staff's workload or check-in", async () => {
    const workloadOf = async (member: CoordinationApiMember, teamId: string) => {
      const { workspace } = teamWorkspaceResponseSchema.parse(await isolationRead(member, `/api/v1/team-workspaces/${teamId}`));
      const entry = workspace.workload.members.find((item) => item.user.id === COORD_USERS.dualStaff);
      return { overdue: entry?.overdueCount, projects: entry?.projectCount, open: entry?.openTaskCount };
    };
    // Design Private holds Dual Staff's only overdue task.
    expect(await workloadOf(fixture.deliveryDirector, COORD_TEAMS.delivery)).toEqual({ overdue: 0, projects: 2, open: 2 });
    expect(await workloadOf(fixture.designCto, COORD_TEAMS.design)).toMatchObject({ overdue: 1, projects: 2 });

    const checkinTasks = async (member: CoordinationApiMember) => {
      const page = checkinListResponseSchema.parse(await isolationRead(member, `/api/v1/checkins?userId=${COORD_USERS.dualStaff}`));
      const checkin = page.items.find((item) => item.wibDate === ISOLATION_CHECKIN_DATE);
      return (checkin?.tasks ?? []).map((item) => item.task.id).sort();
    };
    expect(await checkinTasks(fixture.deliveryDirector)).toEqual([COORD_TASKS.shared]);
    expect(await checkinTasks(fixture.designCto)).toEqual([COORD_TASKS.designPrivate, COORD_TASKS.shared].sort());
    expect(await checkinTasks(fixture.dualStaff)).toEqual([COORD_TASKS.designPrivate, COORD_TASKS.shared].sort());
  });

  it("never list, count or mark a Design Private notification", async () => {
    const page = inboxListResponseSchema.parse(await isolationRead(fixture.deliveryStaff, "/api/v1/inbox?tab=action"));
    expect(page.items).toEqual([]);
    expect(inboxUnreadCountResponseSchema.parse(await isolationRead(fixture.deliveryStaff, "/api/v1/inbox/unread-count")).unreadCount).toBe(0);
    await expectApiError(
      await isolationApi(fixture.deliveryStaff, "POST", `/api/v1/inbox/${ISOLATION_IDS.deliveryStaleNotification}/read`),
      404,
      "NOT_FOUND",
    );
    // Dual Staff, in both teams, sees all three of its items.
    const dual = inboxListResponseSchema.parse(await isolationRead(fixture.dualStaff, "/api/v1/inbox?tab=action"));
    expect(dual.items.map((item) => item.id).sort()).toEqual(
      [ISOLATION_IDS.dualDeliveryNotification, ISOLATION_IDS.dualDesignNotification, ISOLATION_IDS.dualSharedNotification].sort(),
    );
  });
});

describe("the Shared project serves both teams", () => {
  it("lists, finds and schedules the Shared project for Delivery and Design members", async () => {
    for (const member of [fixture.deliveryStaff, fixture.deliveryDirector, fixture.designStaff, fixture.designCto, fixture.dualStaff]) {
      const projects = (await isolationRead<{ items: { id: string }[] }>(member, "/api/v1/projects")).items.map((item) => item.id);
      expect(projects, member.userId).toContain(COORD_PROJECTS.shared);
      const search = await searchAs(member, { q: "orbit shared" });
      expect(search.items.map((item) => `${item.kind}:${item.id}`), member.userId).toContain(`project:${COORD_PROJECTS.shared}`);
      const calendar = calendarResponseSchema.parse(await isolationRead(member, "/api/v1/calendar?from=2099-06-01&to=2099-06-30")).calendar;
      expect(calendar.items.map((item) => item.id), member.userId).toContain(COORD_TASKS.shared);
    }
  });
});

describe("scoped collection reads count and name only the reader's teams", () => {
  const missingOf = async (member: CoordinationApiMember, date: string) =>
    missingCheckinsResponseSchema.parse(await isolationRead(member, `/api/v1/checkins/missing?date=${date}`)).missingCheckins;
  const teamsOfItems = (items: readonly { user: { id: string }; teams: readonly { id: string }[] }[]) =>
    Object.fromEntries(items.map((item) => [item.user.id, item.teams.map((team) => team.id).sort()]));

  it("lists missing check-ins of a leader's team members with only shared teams; the owner gets everyone", async () => {
    const delivery = await missingOf(fixture.deliveryDirector, UNSUBMITTED_DATE);
    expect({ scoped: delivery.scopedMemberCount, submitted: delivery.submittedCount }).toEqual({ scoped: 3, submitted: 0 });
    expect(teamsOfItems(delivery.items)).toEqual({
      [COORD_USERS.deliveryDirector]: [COORD_TEAMS.delivery],
      [COORD_USERS.deliveryStaff]: [COORD_TEAMS.delivery],
      [COORD_USERS.dualStaff]: [COORD_TEAMS.delivery],
    });
    const design = await missingOf(fixture.designCto, UNSUBMITTED_DATE);
    expect(teamsOfItems(design.items)).toEqual({
      [COORD_USERS.designCto]: [COORD_TEAMS.design],
      [COORD_USERS.designStaff]: [COORD_TEAMS.design],
      [COORD_USERS.dualStaff]: [COORD_TEAMS.design],
    });
    // On the seeded date Dual Staff submitted, so it counts but is not missing.
    const submitted = await missingOf(fixture.deliveryDirector, ISOLATION_CHECKIN_DATE);
    expect({ scoped: submitted.scopedMemberCount, submitted: submitted.submittedCount }).toEqual({ scoped: 3, submitted: 1 });
    expect(submitted.items.map((item) => item.user.id).sort()).toEqual([COORD_USERS.deliveryDirector, COORD_USERS.deliveryStaff].sort());
    // Control: the owner gets every active non-owner member with all their teams.
    const owner = await missingOf(fixture.owner, UNSUBMITTED_DATE);
    expect(owner.scopedMemberCount).toBe(6);
    expect(teamsOfItems(owner.items)).toEqual({
      [COORD_USERS.deliveryDirector]: [COORD_TEAMS.delivery],
      [COORD_USERS.deliveryStaff]: [COORD_TEAMS.delivery],
      [COORD_USERS.designCto]: [COORD_TEAMS.design],
      [COORD_USERS.designStaff]: [COORD_TEAMS.design],
      [COORD_USERS.dualStaff]: [COORD_TEAMS.delivery, COORD_TEAMS.design].sort(),
      [COORD_USERS.opsStaff]: [COORD_TEAMS.ops],
    });
  });

  it("lists only the reader's own teams in the team workspaces; the owner gets every team", async () => {
    const teamsOf = async (member: CoordinationApiMember) =>
      teamWorkspaceListResponseSchema
        .parse(await isolationRead(member, "/api/v1/team-workspaces"))
        .items.map((item) => item.id)
        .sort();
    expect(await teamsOf(fixture.opsStaff)).toEqual([COORD_TEAMS.ops]);
    expect(await teamsOf(fixture.deliveryStaff)).toEqual([COORD_TEAMS.delivery]);
    expect(await teamsOf(fixture.deliveryDirector)).toEqual([COORD_TEAMS.delivery]);
    expect(await teamsOf(fixture.designCto)).toEqual([COORD_TEAMS.design]);
    expect(await teamsOf(fixture.dualStaff)).toEqual([COORD_TEAMS.delivery, COORD_TEAMS.design].sort());
    expect(await teamsOf(fixture.owner)).toEqual([COORD_TEAMS.delivery, COORD_TEAMS.design, COORD_TEAMS.ops].sort());
  });

  it("totals only the projects the reader sees in the project summary; the owner gets all five", async () => {
    const totalOf = async (member: CoordinationApiMember) =>
      projectSummaryResponseSchema.parse(await isolationRead(member, "/api/v1/projects/summary")).summary.total;
    // Ops; Shared + Delivery + Archive; Shared + Design Private; both; all.
    expect(await totalOf(fixture.opsStaff)).toBe(1);
    expect(await totalOf(fixture.deliveryStaff)).toBe(3);
    expect(await totalOf(fixture.deliveryDirector)).toBe(3);
    expect(await totalOf(fixture.designStaff)).toBe(2);
    expect(await totalOf(fixture.dualStaff)).toBe(4);
    expect(await totalOf(fixture.owner)).toBe(5);
  });
});
