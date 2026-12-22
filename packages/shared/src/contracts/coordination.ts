// Shared coordination read contract (`domain.team-workspace`,
// `domain.calendar`, `domain.weekly-summary`, TASK-084, AC-01, AC-14, AC-15,
// `B03-L2-01`, `B03-L2-11`, `B03-L2-13`): Team Workspace list and detail
// (members, projects with live health and progress, workload over the
// reader's visible projects only, handovers, posted updates), the WIB
// calendar agenda derived from task due dates and milestone target dates,
// the Mon–Sun WIB weekly summary and the leader-only missing check-ins list.
// Workload and missing check-ins are coordination signals, never capacity,
// hours or performance measures; their basis and disclaimer travel in the
// response. Used by the Worker routes and the web client (docs/spec/02,
// docs/spec/04 UI-07, docs/spec/07).
import { z } from "zod";
import { addCalendarDays, calendarDaysBetween, isCalendarDate, WIB_TIME_ZONE, type CalendarDate } from "../time/index";
import { HANDOVER_STATUSES } from "./handovers";
import { MEMBER_ROLES } from "./members";
import { MILESTONE_STATUSES, nextMilestoneSchema } from "./milestones";
import {
  calendarDateSchema,
  PROJECT_ID_MAX_LENGTH,
  projectHealthViewSchema,
  projectLifecycleSchema,
  projectProgressSummarySchema,
  projectReportingModeSchema,
} from "./projects";
import { TASK_STATUSES } from "./tasks";

/** Every date in these reads is an Asia/Jakarta calendar date (DEC-013). */
export const COORDINATION_TIME_ZONE = WIB_TIME_ZONE;

/** Workload never states capacity (`AC-15`, `UI-07`). */
export const WORKLOAD_CAPACITY = "unknown" as const;
export const WORKLOAD_CAPACITY_LABEL = "Capacity: Unknown";
export const WORKLOAD_BASIS =
  "Counts of open tasks assigned to each member on projects you can see. Not hours, not capacity and not an employee performance measure.";
/** The label every missing check-ins response carries (`B03-L2-11`). */
export const MISSING_CHECKINS_DISCLAIMER = "Coordination check only — not an employee performance metric";
export const WEEKLY_SUMMARY_BASIS =
  "Counts of records on projects you can see whose event time falls in the Monday–Sunday Asia/Jakarta week. Stale projects are active projects without a posted update within their update cadence at the end of the week (or now for the current week).";

/** Largest calendar window, inclusive of both ends. */
export const CALENDAR_RANGE_MAX_DAYS = 93;
/** Items returned per calendar read; `truncated` reports more. */
export const CALENDAR_ITEMS_MAX = 500;
/** Rows per Team Workspace section; each section reports `truncated`. */
export const TEAM_WORKSPACE_PROJECTS_MAX = 100;
export const TEAM_WORKSPACE_HANDOVERS_MAX = 20;
export const TEAM_WORKSPACE_UPDATES_MAX = 10;
/** Characters of an update summary shown in a Team Workspace. */
export const TEAM_WORKSPACE_UPDATE_EXCERPT_MAX_LENGTH = 280;
/** Stale projects listed in a weekly summary (the count is always complete). */
export const WEEKLY_SUMMARY_STALE_PROJECTS_MAX = 50;
/** Members listed in a missing check-ins read; `truncated` reports more. */
export const MISSING_CHECKINS_MAX = 200;

export const CALENDAR_RANGE_MESSAGE = `Choose a range of at most ${CALENDAR_RANGE_MAX_DAYS} days ending on or after its start.`;
export const WEEK_START_MESSAGE = "Choose a Monday that is not after the current week.";
export const MISSING_CHECKINS_DATE_MESSAGE = "Choose a workday (Monday to Friday) that is not in the future.";

/** ISO weekday of a WIB calendar date: 1 = Monday … 7 = Sunday. */
export function isoWeekdayOf(date: CalendarDate): number {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

/** The Monday of the Mon–Sun week holding `date`. */
export function weekStartOf(date: CalendarDate): CalendarDate {
  return addCalendarDays(date, 1 - isoWeekdayOf(date));
}

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(PROJECT_ID_MAX_LENGTH, `Use at most ${PROJECT_ID_MAX_LENGTH} characters.`);

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const countSchema = z.number().int().min(0);
const refSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

// Team Workspace (`B03-L2-01`): `owner` sees every team, others their own.

export const teamWorkspaceListItemSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  isMember: z.boolean(),
  /** Active members of the team. */
  memberCount: countSchema,
  /** The team's draft, active and on-hold projects the reader sees. */
  openProjectCount: countSchema,
});
export type TeamWorkspaceListItem = z.infer<typeof teamWorkspaceListItemSchema>;

/** Teams ordered by name; a bounded set, so one response without a cursor. */
export const teamWorkspaceListResponseSchema = z.strictObject({
  ok: z.literal(true),
  items: z.array(teamWorkspaceListItemSchema),
});
export type TeamWorkspaceListResponse = z.infer<typeof teamWorkspaceListResponseSchema>;

export const teamWorkspaceMemberSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  role: z.enum(MEMBER_ROLES),
});

export const teamWorkspaceProjectSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  lifecycle: projectLifecycleSchema,
  reportingMode: projectReportingModeSchema,
  targetDate: calendarDateSchema.nullable(),
  updatedAt: utcInstantSchema,
  health: projectHealthViewSchema,
  progress: projectProgressSummarySchema,
  nextMilestone: nextMilestoneSchema,
});
export type TeamWorkspaceProject = z.infer<typeof teamWorkspaceProjectSchema>;

/** One member's open assigned work on the projects the reader sees. */
export const workloadMemberSchema = z.strictObject({
  user: refSchema,
  /** `backlog`, `ready`, `in_progress` and `in_review` tasks assigned to the member. */
  openTaskCount: countSchema,
  inProgressCount: countSchema,
  inReviewCount: countSchema,
  /** Open tasks whose WIB due date is before today. */
  overdueCount: countSchema,
  /** Distinct projects holding those open tasks. */
  projectCount: countSchema,
});
export type WorkloadMember = z.infer<typeof workloadMemberSchema>;

export const teamWorkspaceWorkloadSchema = z.strictObject({
  capacity: z.literal(WORKLOAD_CAPACITY),
  capacityLabel: z.literal(WORKLOAD_CAPACITY_LABEL),
  basis: z.literal(WORKLOAD_BASIS),
  members: z.array(workloadMemberSchema),
});

export const teamWorkspaceHandoverSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(HANDOVER_STATUSES),
  project: refSchema,
  sendingTeam: refSchema,
  receivingTeam: refSchema,
  custodyTeam: refSchema,
  offeredAt: utcInstantSchema.nullable(),
  escalatedAt: utcInstantSchema.nullable(),
  updatedAt: utcInstantSchema,
});

export const teamWorkspaceUpdateSchema = z.strictObject({
  id: z.string().min(1),
  project: refSchema,
  author: refSchema,
  periodStart: calendarDateSchema,
  periodEnd: calendarDateSchema,
  /** Start of the summary, at most `TEAM_WORKSPACE_UPDATE_EXCERPT_MAX_LENGTH` characters. */
  summaryExcerpt: z.string().max(TEAM_WORKSPACE_UPDATE_EXCERPT_MAX_LENGTH),
  postedAt: utcInstantSchema,
});

export const teamWorkspaceSchema = z.strictObject({
  team: refSchema,
  isMember: z.boolean(),
  /** Active members ordered by name. */
  members: z.array(teamWorkspaceMemberSchema),
  /** The team's open projects the reader sees, most recently updated first. */
  projects: z.array(teamWorkspaceProjectSchema),
  projectsTruncated: z.boolean(),
  workload: teamWorkspaceWorkloadSchema,
  /** Unfinished handovers the team sends or receives, on projects the reader sees. */
  handovers: z.array(teamWorkspaceHandoverSchema),
  handoversTruncated: z.boolean(),
  /** Latest posted updates of the team's projects the reader sees. */
  updates: z.array(teamWorkspaceUpdateSchema),
  computedAt: utcInstantSchema,
  today: calendarDateSchema,
  timeZone: z.literal(COORDINATION_TIME_ZONE),
});
export type TeamWorkspace = z.infer<typeof teamWorkspaceSchema>;

export const teamWorkspaceResponseSchema = z.strictObject({ ok: z.literal(true), workspace: teamWorkspaceSchema });
export type TeamWorkspaceResponse = z.infer<typeof teamWorkspaceResponseSchema>;

// Calendar (`B03-L2-13`): read-only agenda derived from source dates.

/** `GET /api/v1/calendar` query: an inclusive WIB date range of at most 93 days. */
export const calendarQuerySchema = z
  .object({
    from: calendarDateSchema,
    to: calendarDateSchema,
    projectId: identifierSchema.optional(),
    teamId: identifierSchema.optional(),
  })
  .refine(
    ({ from, to }) => {
      // A malformed date already failed its own field; only judge real dates.
      if (!isCalendarDate(from) || !isCalendarDate(to)) {
        return true;
      }
      const days = calendarDaysBetween(from, to);
      return days >= 0 && days < CALENDAR_RANGE_MAX_DAYS;
    },
    { message: CALENDAR_RANGE_MESSAGE, path: ["to"] },
  );
export type CalendarQueryInput = z.input<typeof calendarQuerySchema>;
export type CalendarQuery = z.output<typeof calendarQuerySchema>;

const calendarItemBase = {
  id: z.string().min(1),
  title: z.string().min(1),
  /** The WIB calendar date the item falls on (`due_date` or `target_date`). */
  date: calendarDateSchema,
  project: refSchema,
};

export const calendarItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...calendarItemBase,
    kind: z.literal("task"),
    status: z.enum(TASK_STATUSES),
    assignee: refSchema.nullable(),
  }),
  z.strictObject({ ...calendarItemBase, kind: z.literal("milestone"), status: z.enum(MILESTONE_STATUSES) }),
]);
export type CalendarItem = z.infer<typeof calendarItemSchema>;

export const calendarResponseSchema = z.strictObject({
  ok: z.literal(true),
  calendar: z.strictObject({
    from: calendarDateSchema,
    to: calendarDateSchema,
    today: calendarDateSchema,
    timeZone: z.literal(COORDINATION_TIME_ZONE),
    /** Ordered by date, then kind, then id. */
    items: z.array(calendarItemSchema),
    truncated: z.boolean(),
  }),
});
export type CalendarResponse = z.infer<typeof calendarResponseSchema>;

// Weekly summary (`B03-L2-11`): Mon–Sun WIB, visible records only.

/** `GET /api/v1/weekly-summary` query; the current WIB week when `weekStart` is absent. */
export const weeklySummaryQuerySchema = z.object({
  weekStart: z
    .string(WEEK_START_MESSAGE)
    .refine((value) => isCalendarDate(value) && isoWeekdayOf(value) === 1, WEEK_START_MESSAGE)
    .optional(),
});
export type WeeklySummaryQuery = z.output<typeof weeklySummaryQuerySchema>;

export const weeklySummaryStaleProjectSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  updateCadenceDays: z.number().int().min(1),
  /** Last posted update at or before the end of the window; `null` when none. */
  lastPostedAt: utcInstantSchema.nullable(),
});

export const weeklySummarySchema = z.strictObject({
  weekStart: calendarDateSchema,
  weekEnd: calendarDateSchema,
  timeZone: z.literal(COORDINATION_TIME_ZONE),
  /** The week holds today: its counts run to `computedAt`. */
  isCurrentWeek: z.boolean(),
  computedAt: utcInstantSchema,
  basis: z.literal(WEEKLY_SUMMARY_BASIS),
  /** Projects in the reader's scope that the counts cover. */
  projectCount: countSchema,
  tasks: z.strictObject({ completed: countSchema, created: countSchema, dueInWeek: countSchema }),
  updates: z.strictObject({ posted: countSchema }),
  blockers: z.strictObject({ raised: countSchema, resolved: countSchema }),
  handovers: z.strictObject({ offered: countSchema, acknowledged: countSchema, escalated: countSchema }),
  milestones: z.strictObject({ verified: countSchema, dueInWeek: countSchema }),
  staleProjects: z.strictObject({
    count: countSchema,
    items: z.array(weeklySummaryStaleProjectSchema),
  }),
});
export type WeeklySummary = z.infer<typeof weeklySummarySchema>;

export const weeklySummaryResponseSchema = z.strictObject({ ok: z.literal(true), summary: weeklySummarySchema });
export type WeeklySummaryResponse = z.infer<typeof weeklySummaryResponseSchema>;

// Missing check-ins (`B03-L2-11`): `owner` and Director/CTO only.

/** `GET /api/v1/checkins/missing` query; today's WIB date (the Friday before on a weekend) when `date` is absent. */
export const missingCheckinsQuerySchema = z.object({
  date: z
    .string(MISSING_CHECKINS_DATE_MESSAGE)
    .refine((value) => isCalendarDate(value) && isoWeekdayOf(value) <= 5, MISSING_CHECKINS_DATE_MESSAGE)
    .optional(),
});
export type MissingCheckinsQuery = z.output<typeof missingCheckinsQuerySchema>;

export const missingCheckinItemSchema = z.strictObject({
  user: refSchema,
  role: z.enum(MEMBER_ROLES),
  /** The member's teams within the reader's scope, ordered by name. */
  teams: z.array(refSchema),
});
export type MissingCheckinItem = z.infer<typeof missingCheckinItemSchema>;

export const missingCheckinsSchema = z.strictObject({
  date: calendarDateSchema,
  timeZone: z.literal(COORDINATION_TIME_ZONE),
  computedAt: utcInstantSchema,
  disclaimer: z.literal(MISSING_CHECKINS_DISCLAIMER),
  /** Active members in scope who were members on that date. */
  scopedMemberCount: countSchema,
  submittedCount: countSchema,
  /** Members without a check-in for the date, ordered by name. */
  items: z.array(missingCheckinItemSchema),
  truncated: z.boolean(),
});
export type MissingCheckins = z.infer<typeof missingCheckinsSchema>;

export const missingCheckinsResponseSchema = z.strictObject({
  ok: z.literal(true),
  missingCheckins: missingCheckinsSchema,
});
export type MissingCheckinsResponse = z.infer<typeof missingCheckinsResponseSchema>;

/** Query string from optional name → value pairs; absent values are omitted. */
export function coordinationQueryString(params: Readonly<Record<string, string | undefined>>): string {
  const pairs = Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== "");
  // The shared package has no DOM types, so no URLSearchParams.
  return pairs.length === 0 ? "" : `?${pairs.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&")}`;
}
