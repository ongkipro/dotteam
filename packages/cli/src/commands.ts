import { blockerListQuerySchema, blockerListResponseSchema } from "@dotteam/shared/contracts/blockers";
import { pageQuerySchema } from "@dotteam/shared/contracts/common";
import { weeklySummaryQuerySchema, weeklySummaryResponseSchema } from "@dotteam/shared/contracts/coordination";
import {
  INBOX_TABS,
  inboxListQuerySchema,
  inboxListResponseSchema,
  myWorkResponseSchema,
  type MyWorkGroup,
  type MyWorkResponse,
} from "@dotteam/shared/contracts/inbox";
import { meResponseSchema, type ApiRoute, type DryRunResponse } from "@dotteam/shared/contracts/integrations";
import {
  PROJECT_HEALTH_STATES,
  PROJECT_LIFECYCLES,
  projectDetailResponseSchema,
  projectListFiltersQuerySchema,
  projectListResponseSchema,
} from "@dotteam/shared/contracts/projects";
import {
  createTaskRequestSchema,
  TASK_STATUSES,
  taskCommandResponseSchema,
  taskDetailResponseSchema,
  taskListFiltersQuerySchema,
  taskListResponseSchema,
  transitionTaskRequestSchema,
  type TaskDetail,
} from "@dotteam/shared/contracts/tasks";
import {
  checkinCommandResponseSchema,
  createUpdateRequestSchema,
  putCheckinRequestSchema,
  updateCommandResponseSchema,
} from "@dotteam/shared/contracts/updates";
import { z } from "zod";
import type { Cell, View } from "./output";

// The one table of `dotteam` commands (`integration.cli`): it drives argument
// parsing, `--help` and dispatch. A command is one REST route; the MCP proxy
// is the only other entry and names no tool, because `/mcp` owns the tools.

export interface Option {
  /** Where the value goes; a `flag` only selects the command's meaning. */
  in: "path" | "query" | "body" | "flag";
  /** The `:param`, query or body field; its schema message is shown under the option's name. */
  field: string;
  help: string;
  /** Placeholder in `--help`; a flag takes no value. */
  value?: string;
  required?: boolean;
  kind?: "integer" | "list";
  default?: string;
}

interface CommandBase {
  name: string;
  summary: string;
  /** The one positional argument, always a path parameter. */
  argument?: { field: string; value: string };
  options: Readonly<Record<string, Option>>;
}

export interface RestCommand extends CommandBase {
  route: ApiRoute;
  /** Shared contract of the query (GET) or the body (every other method). */
  request?: z.ZodType;
  /** Body fields the command itself decides. */
  fixed?: Readonly<Record<string, unknown>>;
  /**
   * Reads the version to send when `--expected-version` is not given; `shownBy`
   * is the command that shows it. That read records the use of the token, so a
   * dry run, which leaves no trace, needs the version from the caller.
   */
  currentVersion?: { route: ApiRoute; response: z.ZodType; versionOf: (body: unknown) => number; shownBy: string };
  response: z.ZodType;
  /** Narrows the answer before it is shown in any format. */
  select?: (body: unknown) => unknown;
  view: (body: unknown) => View;
  /** A remark about the result for stderr. */
  note?: (body: unknown) => string | null;
}

export interface McpCommand extends CommandBase {
  route?: undefined;
}

export type Command = RestCommand | McpCommand;

/** Checks a command's functions against its own response schema. */
function rest<Response extends z.ZodType>(
  command: Omit<RestCommand, "response" | "select" | "view" | "note"> & {
    response: Response;
    select?: (body: z.output<Response>) => z.output<Response>;
    view: (body: z.output<Response>) => View;
    note?: (body: z.output<Response>) => string | null;
  },
): RestCommand {
  return command as RestCommand;
}

function fieldView(fields: readonly (readonly [name: string, value: Cell])[]): View {
  return { headers: ["Field", "Value"], rows: fields };
}

const names = (people: readonly { name: string }[]) => people.map(({ name }) => name).join(", ");

const projectOption: Option = { in: "path", field: "projectId", value: "id", help: "Project id", required: true };
const pageOptions = {
  limit: { in: "query", field: "limit", value: "n", help: "Records per page, 1 to 100 (default 25)" },
  cursor: { in: "query", field: "cursor", value: "cursor", help: "Next page, from the previous answer" },
} as const satisfies Record<string, Option>;
const expectedVersionOption: Option = {
  in: "body",
  field: "expectedVersion",
  value: "n",
  kind: "integer",
  help: "Version the change is based on",
};

const nextPage = ({ nextCursor }: { nextCursor: string | null }) =>
  nextCursor === null ? null : `More records: repeat the command with --cursor ${nextCursor}`;

function workView({ groups }: MyWorkResponse): View {
  return {
    headers: ["Group", "Id", "Title", "Project", "Status", "Priority", "Due", "Blocked"],
    rows: groups.flatMap(({ group, items }) =>
      items.map((task) => [
        group,
        task.id,
        task.title,
        task.projectName,
        task.status,
        `P${task.priority}`,
        task.dueDate,
        task.blocked,
      ]),
    ),
  };
}

const workNote = ({ truncated }: MyWorkResponse) => (truncated ? "More work exists than this list shows." : null);

const TODAY_GROUPS: readonly MyWorkGroup[] = ["review", "overdue", "today"];

function taskView(task: TaskDetail): View {
  return fieldView([
    ["Id", task.id],
    ["Title", task.title],
    ["Status", task.status],
    ["Priority", `P${task.priority}`],
    ["Project id", task.projectId],
    ["Assignee", task.assignee?.name],
    ["Reviewer", task.reviewer?.name],
    ["Start", task.startDate],
    ["Due", task.dueDate],
    ["Blocked", task.blocked],
    ["Evidence", task.evidence.filter(({ withdrawnAt }) => withdrawnAt === null).length],
    ["Description", task.description],
    ["Version", task.version],
  ]);
}

/** `task start` and `task submit`: the same route with a fixed target status. */
function transition(name: string, summary: string, to: "in_progress" | "in_review"): RestCommand {
  return rest({
    name,
    summary,
    argument: { field: "taskId", value: "task-id" },
    route: "POST /api/v1/tasks/:taskId/transitions",
    options: { "expected-version": { ...expectedVersionOption, help: "Version the change is based on (default: read now; required with --dry-run)" } },
    request: transitionTaskRequestSchema,
    fixed: { to },
    currentVersion: {
      route: "GET /api/v1/tasks/:taskId",
      response: taskDetailResponseSchema,
      versionOf: (body) => (body as z.output<typeof taskDetailResponseSchema>).task.version,
      shownBy: "task show <task-id>",
    },
    response: taskCommandResponseSchema,
    view: ({ task }) => taskView(task),
  });
}

export const COMMANDS: readonly Command[] = [
  rest({
    name: "whoami",
    summary: "Show the member, role and scopes of the token",
    route: "GET /api/v1/me",
    options: {},
    response: meResponseSchema,
    view: ({ user, membership, pat }) =>
      fieldView([
        ["Name", user.name],
        ["Email", user.email],
        ["Role", membership.role],
        ["Scopes", pat?.scopes.join(", ")],
        ["Token expires", pat?.expiresAt],
      ]),
  }),
  rest({
    name: "today",
    summary: "List your reviews and the tasks that are overdue or due today",
    route: "GET /api/v1/me/work",
    options: {},
    response: myWorkResponseSchema,
    select: (body) => ({ ...body, groups: body.groups.filter(({ group }) => TODAY_GROUPS.includes(group)) }),
    view: workView,
    note: workNote,
  }),
  rest({
    name: "inbox",
    summary: "List your inbox, newest first",
    route: "GET /api/v1/inbox",
    options: {
      tab: { in: "query", field: "tab", value: INBOX_TABS.join("|"), help: "Inbox tab (default action)", default: "action" },
      ...pageOptions,
    },
    request: z.object({ ...inboxListQuerySchema.shape, ...pageQuerySchema.shape }),
    response: inboxListResponseSchema,
    view: ({ items }) => ({
      headers: ["Created", "Kind", "From", "Project", "Subject", "Read", "Resolved"],
      rows: items.map((item) => [
        item.createdAt,
        item.kind,
        item.actor?.name,
        item.project?.name,
        item.handover?.title ??
          item.task?.title ??
          (item.update === null ? null : `Update ${item.update.periodStart} to ${item.update.periodEnd}`),
        item.readAt !== null,
        item.resolved,
      ]),
    }),
    note: nextPage,
  }),
  rest({
    name: "priorities",
    summary: "List your review queue and open tasks by due date",
    route: "GET /api/v1/me/work",
    options: {},
    response: myWorkResponseSchema,
    view: workView,
    note: workNote,
  }),
  rest({
    name: "blockers",
    summary: "List a project's blockers by follow-up date",
    route: "GET /api/v1/projects/:projectId/blockers",
    options: {
      project: projectOption,
      status: { in: "query", field: "status", value: "open|mitigating|resolved", help: "Only this status" },
      ...pageOptions,
    },
    request: z.object({ ...blockerListQuerySchema.shape, ...pageQuerySchema.shape }),
    response: blockerListResponseSchema,
    view: ({ items }) => ({
      headers: ["Follow up", "Id", "Task", "Status", "Impact", "Next action", "Owner", "Required", "Critical"],
      rows: items.map((blocker) => [
        blocker.followUpDate,
        blocker.id,
        blocker.task.title,
        blocker.status,
        blocker.impact,
        blocker.nextAction,
        blocker.owner.name,
        blocker.required,
        blocker.critical,
      ]),
    }),
    note: nextPage,
  }),
  rest({
    name: "project list",
    summary: "List the projects you can see, newest change first",
    route: "GET /api/v1/projects",
    options: {
      search: { in: "query", field: "q", value: "text", help: "Only names that contain this text" },
      lifecycle: { in: "query", field: "lifecycle", value: PROJECT_LIFECYCLES.join("|"), help: "Only this lifecycle" },
      health: { in: "query", field: "health", value: PROJECT_HEALTH_STATES.join("|"), help: "Only this health" },
      ...pageOptions,
    },
    request: z.object({ ...projectListFiltersQuerySchema.shape, ...pageQuerySchema.shape }),
    response: projectListResponseSchema,
    view: ({ items }) => ({
      headers: ["Id", "Name", "Lifecycle", "Health", "Owner", "Target"],
      rows: items.map((project) => [
        project.id,
        project.name,
        project.lifecycle,
        project.health.label,
        project.owner.name,
        project.targetDate,
      ]),
    }),
    note: nextPage,
  }),
  rest({
    name: "project show",
    summary: "Show one project",
    argument: { field: "projectId", value: "project-id" },
    route: "GET /api/v1/projects/:projectId",
    options: {},
    response: projectDetailResponseSchema,
    view: ({ project }) =>
      fieldView([
        ["Id", project.id],
        ["Name", project.name],
        ["Lifecycle", project.lifecycle],
        ["Health", project.health.label],
        ["Owner", project.owner.name],
        ["Teams", names(project.teams)],
        ["Start", project.startDate],
        ["Target", project.targetDate],
        ["Brief", project.brief],
        ["Version", project.version],
      ]),
  }),
  rest({
    name: "task list",
    summary: "List a project's tasks by priority, then due date",
    route: "GET /api/v1/projects/:projectId/tasks",
    options: {
      project: projectOption,
      status: { in: "query", field: "status", value: TASK_STATUSES.join("|"), help: "Only this status; may be repeated", kind: "list" },
      assignee: { in: "query", field: "assigneeUserId", value: "user-id", help: "Only tasks of this member" },
      priority: { in: "query", field: "priority", value: "0|1|2|3", help: "Only this priority" },
      search: { in: "query", field: "q", value: "text", help: "Only titles that contain this text" },
      ...pageOptions,
    },
    request: z.object({ ...taskListFiltersQuerySchema.shape, ...pageQuerySchema.shape }),
    response: taskListResponseSchema,
    view: ({ items }) => ({
      headers: ["Id", "Title", "Status", "Priority", "Assignee", "Due", "Blocked", "Version"],
      rows: items.map((task) => [
        task.id,
        task.title,
        task.status,
        `P${task.priority}`,
        task.assignee?.name,
        task.dueDate,
        task.blocked,
        task.version,
      ]),
    }),
    note: nextPage,
  }),
  rest({
    name: "task show",
    summary: "Show one task",
    argument: { field: "taskId", value: "task-id" },
    route: "GET /api/v1/tasks/:taskId",
    options: {},
    response: taskDetailResponseSchema,
    view: ({ task }) => taskView(task),
  }),
  rest({
    name: "task create",
    summary: "Create a task in the backlog of a project",
    route: "POST /api/v1/projects/:projectId/tasks",
    options: {
      project: projectOption,
      title: { in: "body", field: "title", value: "text", help: "Task title", required: true },
      description: { in: "body", field: "description", value: "text", help: "Task description" },
      priority: { in: "body", field: "priority", value: "0|1|2|3", help: "Priority, 0 is urgent (leaders)", kind: "integer" },
      "start-date": { in: "body", field: "startDate", value: "YYYY-MM-DD", help: "Start date (leaders)" },
      "due-date": { in: "body", field: "dueDate", value: "YYYY-MM-DD", help: "Due date (leaders)" },
      assignee: { in: "body", field: "assigneeUserId", value: "user-id", help: "Assignee (leaders)" },
      reviewer: { in: "body", field: "reviewerUserId", value: "user-id", help: "Reviewer (leaders)" },
    },
    request: createTaskRequestSchema,
    response: taskCommandResponseSchema,
    view: ({ task }) => taskView(task),
  }),
  transition("task start", "Move a task to in progress", "in_progress"),
  transition("task submit", "Submit a task for review", "in_review"),
  rest({
    name: "update create",
    summary: "Create a draft project update; a person posts it in the web app",
    route: "POST /api/v1/projects/:projectId/updates",
    options: {
      project: projectOption,
      "period-start": { in: "body", field: "periodStart", value: "YYYY-MM-DD", help: "First day covered", required: true },
      "period-end": { in: "body", field: "periodEnd", value: "YYYY-MM-DD", help: "Last day covered", required: true },
      summary: { in: "body", field: "summary", value: "text", help: "What happened", required: true },
      "active-work": { in: "body", field: "activeWork", value: "text", help: "Work in progress" },
      "next-steps": { in: "body", field: "nextSteps", value: "text", help: "What comes next" },
      "completed-task": {
        in: "body",
        field: "completedTaskIds",
        value: "task-id",
        help: "Completed task to reference; may be repeated",
        kind: "list",
      },
    },
    request: createUpdateRequestSchema,
    response: updateCommandResponseSchema,
    view: ({ update }) =>
      fieldView([
        ["Id", update.id],
        ["Project", update.project.name],
        ["Status", update.status],
        ["Period", `${update.periodStart} to ${update.periodEnd}`],
        ["Summary", update.summary],
        ["Completed tasks", update.completedTasks.length],
        ["Version", update.version],
      ]),
  }),
  rest({
    name: "checkin",
    summary: "Send today's check-in; the server adds the tasks you changed today",
    route: "PUT /api/v1/checkins/today",
    options: {
      note: { in: "body", field: "note", value: "text", help: "Note for today" },
      "expected-version": { ...expectedVersionOption, help: "Replace today's check-in of this version" },
    },
    request: putCheckinRequestSchema,
    response: checkinCommandResponseSchema,
    view: ({ checkin }) =>
      fieldView([
        ["Id", checkin.id],
        ["Date", checkin.wibDate],
        ["Note", checkin.note],
        ["Tasks", checkin.tasks.map(({ task }) => task.title).join(", ")],
        ["Version", checkin.version],
      ]),
  }),
  rest({
    name: "summary",
    summary: "Count a week's work across the projects you can see",
    route: "GET /api/v1/weekly-summary",
    options: {
      weekly: { in: "flag", field: "weekly", help: "Weekly summary", required: true },
      "week-start": { in: "query", field: "weekStart", value: "YYYY-MM-DD", help: "Monday of the week (default: this week)" },
    },
    request: weeklySummaryQuerySchema,
    response: weeklySummaryResponseSchema,
    view: ({ summary }) =>
      fieldView([
        ["Week", `${summary.weekStart} to ${summary.weekEnd}`],
        ["Projects", summary.projectCount],
        ["Tasks completed", summary.tasks.completed],
        ["Tasks created", summary.tasks.created],
        ["Tasks due", summary.tasks.dueInWeek],
        ["Updates posted", summary.updates.posted],
        ["Blockers raised", summary.blockers.raised],
        ["Blockers resolved", summary.blockers.resolved],
        ["Handovers offered", summary.handovers.offered],
        ["Handovers acknowledged", summary.handovers.acknowledged],
        ["Handovers escalated", summary.handovers.escalated],
        ["Milestones verified", summary.milestones.verified],
        ["Milestones due", summary.milestones.dueInWeek],
        ["Stale projects", summary.staleProjects.count],
        ["Stale project names", names(summary.staleProjects.items)],
      ]),
  }),
  {
    name: "mcp serve",
    summary: "Connect an MCP client on stdin and stdout to the remote /mcp endpoint",
    options: { stdio: { in: "flag", field: "stdio", help: "Use stdin and stdout", required: true } },
  },
];

export function dryRunView({ wouldWrite, expectedVersion, currentVersion }: DryRunResponse): View {
  return fieldView([
    ["Dry run", "nothing was written"],
    ["Action", wouldWrite.action],
    ["Record", wouldWrite.resourceType],
    ["Record id", wouldWrite.resourceId],
    ["Expected version", expectedVersion],
    ["Current version", currentVersion],
    ...wouldWrite.changes.map(
      ({ field, value }) => [`Set ${field}`, Array.isArray(value) ? value.join(", ") : value] as const,
    ),
  ]);
}
