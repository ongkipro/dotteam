import { PAGE_CURSOR_INVALID_MESSAGE, PAGE_CURSOR_MAX_LENGTH, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, normalizeName } from "@dotteam/shared/contracts/common";
import { blockerListQuerySchema } from "@dotteam/shared/contracts/blockers";
import {
  MISSING_CHECKINS_DATE_MESSAGE,
  WEEK_START_MESSAGE,
  missingCheckinsQuerySchema,
  weeklySummaryQuerySchema,
} from "@dotteam/shared/contracts/coordination";
import { projectListFiltersQuerySchema } from "@dotteam/shared/contracts/projects";
import { canonicalTaskStatuses, taskListFiltersQuerySchema } from "@dotteam/shared/contracts/tasks";
import { projectUpdateListQuerySchema } from "@dotteam/shared/contracts/updates";
import { z } from "zod";
import { createDb, type DotteamDb } from "../../db/client";
import type { CursorPosition } from "../api/cursor";
import { readPageRequest } from "../api/page-request";
import { BLOCKER_LIST_RESOURCE, BLOCKER_LIST_SORT, isProjectVisible, listProjectBlockers } from "../blockers/blocker-read";
import { readCheckinToday } from "../checkins/checkin-read";
import { previewClientJourney } from "../client-journey/draft-preview";
import { commentParentId, loadCommentableParent, type CommentParent } from "../comments/comment-parent";
import {
  COMMENT_LIST_SORT,
  TASK_COMMENT_LIST_RESOURCE,
  UPDATE_COMMENT_LIST_RESOURCE,
  commentThreadPosition,
  listCommentThreads,
} from "../comments/comment-read";
import { canReadMissingCheckins, readMissingCheckins } from "../coordination/missing-checkins-read";
import { findTeamWorkspace } from "../coordination/team-workspace-read";
import { readWeeklySummary } from "../coordination/weekly-summary-read";
import { readProjectHealth } from "../health/health-override";
import { readProjectMilestones } from "../milestones/milestone-commands";
import { readMyWork } from "../my-work/my-work-read";
import type { ActorScope } from "../permissions/actor-scope";
import { CLIENT_JOURNEY_LEADER_ROLES } from "../permissions/project-authority";
import { loadPlanProject } from "../projects/plan-project";
import {
  PROJECT_LIST_RESOURCE,
  PROJECT_LIST_SORT,
  findProject,
  listProjects,
  summarizeProjects,
} from "../projects/project-read";
import {
  PROJECT_PEOPLE_RESOURCE,
  PROJECT_PEOPLE_SORT,
  TASK_LIST_RESOURCE,
  TASK_LIST_SORT,
  findTaskDetail,
  listProjectPeople,
  listProjectTasks,
  taskListAfter,
  taskListSortValue,
} from "../tasks/task-read";
import {
  DRAFT_UPDATE_SORT,
  POSTED_UPDATE_SORT,
  PROJECT_UPDATE_LIST_RESOURCE,
  findUpdateDetail,
  isUpdateProjectVisible,
  listUpdates,
  updatePosition,
} from "../updates/update-read";
import {
  FORBIDDEN,
  NOT_FOUND,
  idSchema,
  invalidArguments,
  invalidFields,
  toolInputSchema,
  type McpTool,
  type ToolContext,
  type ToolOutcome,
  type ToolSuccess,
} from "./tool";

// The read tools. Each answers what its REST route answers for the same
// person: the member's scope is loaded from D1 for this call, a hidden record
// is the same NOT_FOUND as an absent one, and a list is one bounded page with
// a signed cursor.

/** A read running as the token's member, with their current scope. */
interface Reader {
  ctx: ToolContext;
  db: DotteamDb;
  scope: ActorScope;
}

function readTool<Args>(tool: {
  name: string;
  description: string;
  route: McpTool["route"];
  args: z.ZodType<Args>;
  read: (reader: Reader, args: Args) => Promise<ToolOutcome>;
  allows?: McpTool["allows"];
}): McpTool {
  return {
    name: tool.name,
    description: tool.description,
    route: tool.route,
    allows: tool.allows,
    effect: "read",
    inputSchema: () => toolInputSchema(tool.args),
    run: async (ctx, input) => {
      const args = tool.args.safeParse(input);
      return args.success
        ? tool.read({ ctx, db: createDb(ctx.d1), scope: ctx.scope }, args.data)
        : invalidArguments(args.error);
    },
  };
}

function found(type: string, id: string | null, body: object): ToolSuccess {
  return { ok: true, body, root: { type, id } };
}

const PAGE_LIMIT_MESSAGE = `Limit must be a whole number from 1 to ${PAGE_LIMIT_MAX}.`;
const pageArgs = {
  limit: z
    .number(PAGE_LIMIT_MESSAGE)
    .int(PAGE_LIMIT_MESSAGE)
    .min(1, PAGE_LIMIT_MESSAGE)
    .max(PAGE_LIMIT_MAX, PAGE_LIMIT_MESSAGE)
    .default(PAGE_LIMIT_DEFAULT),
  cursor: z
    .string(PAGE_CURSOR_INVALID_MESSAGE)
    .min(1, PAGE_CURSOR_INVALID_MESSAGE)
    .max(PAGE_CURSOR_MAX_LENGTH, PAGE_CURSOR_INVALID_MESSAGE)
    .optional(),
};

/** One page, with the cursor resource and sort of the REST list; `rows` is null when the parent is hidden or absent. */
async function listPage<Row>(
  { ctx, scope }: Reader,
  list: {
    type: string;
    page: { limit: number; cursor?: string };
    resource: string;
    filters: Readonly<Record<string, unknown>>;
    sort: string;
    rows: (after: CursorPosition | null, fetchLimit: number) => Promise<readonly Row[] | null>;
    positionOf: (row: Row) => CursorPosition;
  },
): Promise<ToolOutcome> {
  const page = await readPageRequest(
    ctx.cursorSecret,
    { limit: String(list.page.limit), cursor: list.page.cursor },
    { actorId: scope.userId, resource: list.resource, filters: list.filters, sort: list.sort },
  );
  if (!page.ok) {
    return page;
  }
  const rows = await list.rows(page.page.after, page.page.fetchLimit);
  return rows === null ? NOT_FOUND : found(list.type, null, await page.page.toPage(rows, list.positionOf));
}

/** The position in a list whose signed sort value is always text. */
function textAfter(after: CursorPosition | null): { id: string; sortValue: string } | null {
  if (after === null) {
    return null;
  }
  if (typeof after.sortValue !== "string") {
    throw new Error("list cursor without a text sort value");
  }
  return { id: after.id, sortValue: after.sortValue };
}

const projectArgs = z.strictObject({ projectId: idSchema });

async function listComments(reader: Reader, parent: CommentParent, page: { limit: number; cursor?: string }): Promise<ToolOutcome> {
  const { db, scope } = reader;
  if ((await loadCommentableParent(db, scope, parent)) === null) {
    return NOT_FOUND;
  }
  return listPage(reader, {
    type: "comment",
    page,
    resource: parent.kind === "task" ? TASK_COMMENT_LIST_RESOURCE : UPDATE_COMMENT_LIST_RESOURCE,
    filters: { parentId: commentParentId(parent) },
    sort: COMMENT_LIST_SORT,
    rows: (after, fetchLimit) => listCommentThreads(db, scope, parent, { after: textAfter(after), fetchLimit }),
    positionOf: commentThreadPosition,
  });
}

export const READ_TOOLS: readonly McpTool[] = [
  readTool({
    name: "get_workspace_context",
    description: "Who this token acts as: the member, their role, and the token's scopes and expiry.",
    route: "GET /api/v1/me",
    args: z.strictObject({}),
    read: async ({ ctx, scope }) => found("member", scope.userId, await ctx.me()),
  }),

  readTool({
    name: "list_projects",
    description: "List the projects the member can see, newest change first.",
    route: "GET /api/v1/projects",
    args: z.strictObject({ ...projectListFiltersQuerySchema.shape, ...pageArgs }),
    read: (reader, { limit, cursor, q, ...rest }) => {
      const filters = { ...rest, q: normalizeName(q ?? "") || undefined };
      return listPage(reader, {
        type: "project",
        page: { limit, cursor },
        resource: PROJECT_LIST_RESOURCE,
        filters,
        sort: PROJECT_LIST_SORT,
        rows: (after, fetchLimit) => listProjects(reader.db, reader.scope, filters, { after: textAfter(after), fetchLimit }),
        positionOf: (row) => ({ sortValue: row.updatedAt, id: row.id }),
      });
    },
  }),
  readTool({
    name: "get_project_context",
    description: "Get one project: brief, owner, teams, dates, health, progress and what the member may do.",
    route: "GET /api/v1/projects/:projectId",
    args: projectArgs,
    read: async ({ db, scope }, { projectId }) => {
      const project = await findProject(db, scope, projectId);
      return project === null ? NOT_FOUND : found("project", projectId, { ok: true, project });
    },
  }),
  readTool({
    name: "get_project_summary",
    description: "Count the visible projects by lifecycle, health and missing owner.",
    route: "GET /api/v1/projects/summary",
    args: z.strictObject(projectListFiltersQuerySchema.pick({ archived: true }).shape),
    read: async ({ db, scope }, filters) => found("project", null, { ok: true, summary: await summarizeProjects(db, scope, filters) }),
  }),
  readTool({
    name: "get_project_health",
    description: "Get a project's current health, how it was computed and any manual override with its history.",
    route: "GET /api/v1/projects/:projectId/health",
    args: projectArgs,
    read: async ({ db, scope }, { projectId }) => {
      const project = await loadPlanProject(db, scope, projectId);
      return project === null ? NOT_FOUND : found("project", projectId, await readProjectHealth(db, scope, project, Date.now()));
    },
  }),
  readTool({
    name: "list_project_milestones",
    description: "Get a project's milestones, its weighted progress and the next milestone.",
    route: "GET /api/v1/projects/:projectId/milestones",
    args: projectArgs,
    read: async ({ db, scope }, { projectId }) => {
      const project = await loadPlanProject(db, scope, projectId);
      return project === null
        ? NOT_FOUND
        : found("project", projectId, await readProjectMilestones(db, scope, project, Date.now()));
    },
  }),
  readTool({
    name: "get_team_workload",
    description: "Get a team's workspace: members, open work per member, projects, handovers and recent updates.",
    route: "GET /api/v1/team-workspaces/:teamId",
    args: z.strictObject({ teamId: idSchema }),
    read: async ({ ctx, scope }, { teamId }) => {
      const workspace = await findTeamWorkspace(ctx.d1, scope, teamId);
      return workspace === null ? NOT_FOUND : found("team", teamId, { ok: true, workspace });
    },
  }),

  readTool({
    name: "list_tasks",
    description: "List a project's tasks by priority, then due date.",
    route: "GET /api/v1/projects/:projectId/tasks",
    args: z.strictObject({ projectId: idSchema, ...taskListFiltersQuerySchema.shape, ...pageArgs }),
    read: (reader, { projectId, limit, cursor, status, assigneeUserId, priority, q }) => {
      const statuses = canonicalTaskStatuses(status ?? []);
      const filters = {
        status: statuses.length === 0 ? undefined : statuses,
        assigneeUserId,
        priority,
        q: normalizeName(q ?? "") || undefined,
      };
      return listPage(reader, {
        type: "task",
        page: { limit, cursor },
        resource: TASK_LIST_RESOURCE,
        filters: { projectId, ...filters },
        sort: TASK_LIST_SORT,
        rows: (after, fetchLimit) => {
          const afterRow = after === null ? null : taskListAfter(after);
          if (after !== null && afterRow === null) {
            throw new Error("task list cursor without a sort tuple");
          }
          return listProjectTasks(reader.db, reader.scope, projectId, filters, { after: afterRow, fetchLimit });
        },
        positionOf: (row) => ({ sortValue: taskListSortValue(row), id: row.id }),
      });
    },
  }),
  readTool({
    name: "get_task",
    description: "Get one task with its checklist, evidence, blockers, dependencies and allowed actions.",
    route: "GET /api/v1/tasks/:taskId",
    args: z.strictObject({ taskId: idSchema }),
    read: async ({ db, scope }, { taskId }) => {
      const task = await findTaskDetail(db, scope, taskId);
      return task === null ? NOT_FOUND : found("task", taskId, { ok: true, task });
    },
  }),
  readTool({
    name: "get_my_priorities",
    description: "Get the member's review queue and open tasks, grouped by due date in Asia/Jakarta time.",
    route: "GET /api/v1/me/work",
    args: z.strictObject({}),
    read: async ({ db, scope }) => {
      const { today, groups, truncated } = await readMyWork(db, scope, Date.now());
      return found("task", null, { ok: true, today, groups, truncated });
    },
  }),
  readTool({
    name: "list_blockers",
    description: "List a project's blockers by follow-up date.",
    route: "GET /api/v1/projects/:projectId/blockers",
    args: z.strictObject({ projectId: idSchema, ...blockerListQuerySchema.shape, ...pageArgs }),
    read: async (reader, { projectId, status, limit, cursor }) => {
      const { db, scope } = reader;
      if (!(await isProjectVisible(db, scope, projectId))) {
        return NOT_FOUND;
      }
      return listPage(reader, {
        type: "blocker",
        page: { limit, cursor },
        resource: BLOCKER_LIST_RESOURCE,
        filters: { projectId, status },
        sort: BLOCKER_LIST_SORT,
        rows: (after, fetchLimit) => listProjectBlockers(db, scope, projectId, { status }, { after: textAfter(after), fetchLimit }),
        positionOf: (row) => ({ sortValue: row.followUpDate, id: row.id }),
      });
    },
  }),
  readTool({
    name: "list_task_comments",
    description: "List a task's comment threads, oldest first.",
    route: "GET /api/v1/tasks/:taskId/comments",
    args: z.strictObject({ taskId: idSchema, ...pageArgs }),
    read: (reader, { taskId, ...page }) => listComments(reader, { kind: "task", taskId }, page),
  }),
  readTool({
    name: "list_project_people",
    description: "List the active members who can see a project, for assignments, reviews and mentions.",
    route: "GET /api/v1/projects/:projectId/people",
    args: z.strictObject({ projectId: idSchema, ...pageArgs }),
    read: (reader, { projectId, ...page }) =>
      listPage(reader, {
        type: "member",
        page,
        resource: PROJECT_PEOPLE_RESOURCE,
        filters: { projectId },
        sort: PROJECT_PEOPLE_SORT,
        rows: (after, fetchLimit) => listProjectPeople(reader.db, reader.scope, projectId, { after: textAfter(after), fetchLimit }),
        positionOf: (row) => ({ sortValue: row.name, id: row.id }),
      }),
  }),

  readTool({
    name: "list_project_updates",
    description: "List a project's posted updates, or the member's own drafts, newest first.",
    route: "GET /api/v1/projects/:projectId/updates",
    args: z.strictObject({ projectId: idSchema, ...projectUpdateListQuerySchema.shape, ...pageArgs }),
    read: async (reader, { projectId, status, limit, cursor }) => {
      const { db, scope } = reader;
      if (!(await isUpdateProjectVisible(db, scope, projectId))) {
        return NOT_FOUND;
      }
      return listPage(reader, {
        type: "project_update",
        page: { limit, cursor },
        resource: PROJECT_UPDATE_LIST_RESOURCE,
        filters: { projectId, status },
        sort: status === "posted" ? POSTED_UPDATE_SORT : DRAFT_UPDATE_SORT,
        rows: (after, fetchLimit) => listUpdates(db, scope, { projectId, status, after: textAfter(after), fetchLimit }),
        positionOf: updatePosition,
      });
    },
  }),
  readTool({
    name: "get_project_update",
    description: "Get one posted update, or the member's own draft, with its earlier revisions.",
    route: "GET /api/v1/updates/:updateId",
    args: z.strictObject({ updateId: idSchema }),
    read: async ({ db, scope }, { updateId }) => {
      const update = await findUpdateDetail(db, scope, updateId);
      return update === null ? NOT_FOUND : found("project_update", updateId, { ok: true, update });
    },
  }),
  readTool({
    name: "list_update_comments",
    description: "List an update's comment threads, oldest first.",
    route: "GET /api/v1/updates/:updateId/comments",
    args: z.strictObject({ updateId: idSchema, ...pageArgs }),
    read: (reader, { updateId, ...page }) => listComments(reader, { kind: "update", updateId }, page),
  }),
  readTool({
    name: "get_daily_checkin",
    description: "Get the member's check-in for today and the task changes it would list.",
    route: "GET /api/v1/checkins/today",
    args: z.strictObject({}),
    read: async ({ db, scope }) => found("daily_checkin", null, await readCheckinToday(db, scope, Date.now())),
  }),

  readTool({
    name: "get_weekly_summary",
    description: "Count the week's completed work, updates, blockers, handovers and milestones, and list stale projects.",
    route: "GET /api/v1/weekly-summary",
    args: z.strictObject(weeklySummaryQuerySchema.shape),
    read: async ({ ctx, scope }, { weekStart }) => {
      const outcome = await readWeeklySummary(ctx.d1, scope, weekStart);
      return outcome.ok
        ? found("report", null, { ok: true, summary: outcome.summary })
        : invalidFields({ weekStart: [WEEK_START_MESSAGE] });
    },
  }),
  readTool({
    name: "get_missing_checkins",
    description: "List who has no check-in on a workday; for owner, Director and CTO only.",
    route: "GET /api/v1/checkins/missing",
    args: z.strictObject(missingCheckinsQuerySchema.shape),
    allows: canReadMissingCheckins,
    read: async ({ ctx, scope }, { date }) => {
      const outcome = await readMissingCheckins(ctx.d1, scope, date);
      if (!outcome.ok) {
        return outcome.code === "FORBIDDEN" ? FORBIDDEN : invalidFields({ date: [MISSING_CHECKINS_DATE_MESSAGE] });
      }
      return found("report", null, { ok: true, missingCheckins: outcome.missingCheckins });
    },
  }),

  readTool({
    name: "preview_client_update",
    description: "Render what the stored client draft would publish now; it publishes nothing.",
    route: "GET /api/v1/projects/:projectId/client/preview",
    args: projectArgs,
    allows: ({ role }) => (CLIENT_JOURNEY_LEADER_ROLES as readonly string[]).includes(role),
    read: async ({ ctx, scope }, { projectId }) => {
      const outcome = await previewClientJourney(ctx.d1, { actorId: scope.userId, projectId });
      return outcome.ok ? found("client_journey", projectId, outcome) : outcome;
    },
  }),
];
