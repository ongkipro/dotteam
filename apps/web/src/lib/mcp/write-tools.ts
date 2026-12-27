import { raiseBlockerRequestSchema, updateBlockerRequestSchema } from "@dotteam/shared/contracts/blockers";
import { createCommentRequestSchema } from "@dotteam/shared/contracts/comments";
import {
  addTaskEvidenceRequestSchema,
  assignTaskRequestSchema,
  createTaskRequestSchema,
  transitionTaskRequestSchema,
  updateTaskRequestSchema,
} from "@dotteam/shared/contracts/tasks";
import {
  createUpdateRequestSchema,
  editUpdateRequestSchema,
  postUpdateRequestSchema,
  putCheckinRequestSchema,
} from "@dotteam/shared/contracts/updates";
import { z } from "zod";
import { createDb, type DotteamDb } from "../../db/client";
import { raiseBlocker, updateBlocker } from "../blockers/blocker-commands";
import { findBlocker } from "../blockers/blocker-read";
import { putTodayCheckin } from "../checkins/checkin-commands";
import { readCheckinToday } from "../checkins/checkin-read";
import { createComment } from "../comments/comment-create";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { IDEMPOTENCY_KEY_INVALID_MESSAGE, UNKNOWN_FIELD_MESSAGE } from "../projects/project-create";
import { isTaskLeader } from "../tasks/task-authority";
import { assignTask, createTask, updateTask } from "../tasks/task-commands";
import { addTaskEvidence } from "../tasks/task-evidence";
import { findTaskDetail } from "../tasks/task-read";
import { transitionTaskCommand } from "../tasks/task-transition";
import { createUpdate, editUpdate, postUpdate } from "../updates/update-commands";
import { findUpdateDetail } from "../updates/update-read";
import { requestFieldErrors } from "../updates/update-request";
import { idSchema, invalidFields, toolInputSchema, type McpTool, type ToolFailure } from "./tool";

// The write tools: each sends one REST command to the same guarded service
// function, as the token's member, audited with transport `mcp`. The caller
// always gives an idempotency key, and `expectedVersion` where the REST body
// has one. No tool moves a task to `done` or `canceled`, resolves a blocker,
// verifies, approves, publishes, archives or administers anything (DEC-022,
// `B05-L2-02`): those stay with a person in the web app.

/** What every service command takes, whatever its record. */
interface CommandBase {
  actorId: string;
  transport: "mcp";
  idempotencyKey: string;
  bodyText: string;
}

type CommandOutcome = (object & { ok: true }) | ToolFailure;
type VersionReader = (db: DotteamDb, scope: ActorScope, id: string) => Promise<number | undefined>;

const idempotencyKeySchema = z
  .string("Send an idempotencyKey; repeat it only to retry the same call.")
  .regex(/^[A-Za-z0-9._:-]{1,128}$/, IDEMPOTENCY_KEY_INVALID_MESSAGE)
  .describe("A new key for each command; send the same key again only to retry it.");

/**
 * A tool over one command. `id` names the record in the REST path (absent for
 * the check-in), `body` is the request body the caller may send and `fixed`
 * the body fields the tool sets itself. An argument the tool does not
 * advertise is refused here, however open `body` is, and only the validated
 * body is sent; the service then validates the whole request again, as it
 * does for REST. Exported for the test of that rule.
 */
export function writeTool<Id extends string>(tool: {
  name: string;
  description: string;
  route: McpTool["route"];
  effect: "add" | "change";
  type: string;
  id?: Id;
  body: z.ZodType;
  fixed?: Record<string, unknown>;
  allows?: McpTool["allows"];
  currentVersion?: VersionReader;
  send: (d1: D1Database, command: CommandBase, id: string) => Promise<CommandOutcome>;
}): McpTool {
  const idFields: Record<string, z.ZodType<string>> = tool.id === undefined ? {} : { [tool.id]: idSchema };
  const envelope = z.object({ ...idFields, idempotencyKey: idempotencyKeySchema });
  const inputSchema = () => toolInputSchema(envelope, tool.body);
  return {
    name: tool.name,
    description: tool.description,
    route: tool.route,
    allows: tool.allows,
    effect: tool.effect,
    inputSchema,
    run: async (ctx, args) => {
      const body = Object.fromEntries(Object.entries(args).filter(([name]) => !Object.hasOwn(envelope.shape, name)));
      const accepted = inputSchema().properties ?? {};
      const unknown = Object.keys(args).filter((name) => !Object.hasOwn(accepted, name));
      const head = envelope.safeParse(args);
      const rest = tool.body.safeParse(body);
      if (unknown.length > 0 || !head.success || !rest.success) {
        return invalidFields({
          ...Object.fromEntries(unknown.map((name) => [name, [UNKNOWN_FIELD_MESSAGE]])),
          ...(rest.success ? {} : requestFieldErrors(rest.error)),
          ...(head.success ? {} : requestFieldErrors(head.error)),
        });
      }
      const id = tool.id === undefined ? "" : (args[tool.id] as string);
      const outcome = await tool.send(
        ctx.d1,
        {
          actorId: ctx.scope.userId,
          transport: "mcp",
          idempotencyKey: head.data.idempotencyKey,
          bodyText: JSON.stringify({ ...(rest.data as object), ...tool.fixed }),
        },
        id,
      );
      if (outcome.ok) {
        // A new record's id is in the body; `id` is its parent's.
        return { ok: true, body: commandBody(outcome), root: { type: tool.type, id: tool.effect === "add" ? null : id || null } };
      }
      if (outcome.code !== "VERSION_CONFLICT" || tool.currentVersion === undefined) {
        return outcome;
      }
      const db = createDb(ctx.d1);
      // Read again: a conflict may be the member's own access changing meanwhile.
      const scope = await loadActorScope(db, ctx.scope.userId);
      const currentVersion = scope === null ? undefined : await tool.currentVersion(db, scope, id);
      return currentVersion === undefined ? outcome : { ...outcome, currentVersion };
    },
  };
}

/** The REST body: a replay answers exactly like the original, so the service's own flags stay out. */
function commandBody(outcome: object): object {
  return Object.fromEntries(
    Object.entries(outcome).filter(
      ([name, value]) => name !== "replayed" && name !== "created" && !(name === "itemId" && value === null),
    ),
  );
}

const taskVersion: VersionReader = async (db, scope, id) => (await findTaskDetail(db, scope, id))?.version;
const blockerVersion: VersionReader = async (db, scope, id) => (await findBlocker(db, scope, id))?.version;
const updateVersion: VersionReader = async (db, scope, id) => (await findUpdateDetail(db, scope, id))?.version;
const checkinVersion: VersionReader = async (db, scope) => (await readCheckinToday(db, scope, Date.now())).checkin?.version;

type EvidenceOption = (typeof addTaskEvidenceRequestSchema.options)[number];
type ExternalUrlOption = Extract<EvidenceOption, { shape: { kind: z.ZodLiteral<"external_url"> } }>;

function externalUrlOption(): ExternalUrlOption {
  const option = addTaskEvidenceRequestSchema.options.find(
    (candidate): candidate is ExternalUrlOption => candidate.shape.kind.value === "external_url",
  );
  if (option === undefined) {
    throw new Error("evidence contract without an external_url option");
  }
  return option;
}

const externalUrlEvidenceSchema = externalUrlOption().omit({ kind: true });
/** A status tool takes no target status, reason or dependency override. */
const statusStepSchema = transitionTaskRequestSchema.pick({ expectedVersion: true });

export const WRITE_TOOLS: readonly McpTool[] = [
  writeTool({
    name: "create_task",
    description: "Create a task in a project.",
    route: "POST /api/v1/projects/:projectId/tasks",
    effect: "add",
    type: "task",
    id: "projectId",
    body: createTaskRequestSchema,
    send: (d1, command, projectId) => createTask(d1, { ...command, projectId }),
  }),
  writeTool({
    name: "update_task",
    description: "Change a task's title, description, priority, dates or reviewer.",
    route: "PATCH /api/v1/tasks/:taskId",
    effect: "change",
    type: "task",
    id: "taskId",
    body: updateTaskRequestSchema,
    currentVersion: taskVersion,
    send: (d1, command, taskId) => updateTask(d1, { ...command, taskId }),
  }),
  writeTool({
    name: "assign_task",
    description: "Assign a task to a project member, or unassign it with null.",
    route: "PUT /api/v1/tasks/:taskId/assignee",
    effect: "change",
    type: "task",
    id: "taskId",
    body: assignTaskRequestSchema,
    allows: isTaskLeader,
    currentVersion: taskVersion,
    send: (d1, command, taskId) => assignTask(d1, { ...command, taskId }),
  }),
  writeTool({
    name: "start_task",
    description: "Move a task to in progress.",
    route: "POST /api/v1/tasks/:taskId/transitions",
    effect: "change",
    type: "task",
    id: "taskId",
    body: statusStepSchema,
    fixed: { to: "in_progress" },
    currentVersion: taskVersion,
    send: (d1, command, taskId) => transitionTaskCommand(d1, { ...command, taskId }),
  }),
  writeTool({
    name: "submit_for_review",
    description: "Move a task to in review; a person accepts it in the web app.",
    route: "POST /api/v1/tasks/:taskId/transitions",
    effect: "change",
    type: "task",
    id: "taskId",
    body: statusStepSchema,
    fixed: { to: "in_review" },
    currentVersion: taskVersion,
    send: (d1, command, taskId) => transitionTaskCommand(d1, { ...command, taskId }),
  }),
  writeTool({
    name: "raise_blocker",
    description: "Raise a blocker on a task with its impact, next action and follow-up date.",
    route: "POST /api/v1/tasks/:taskId/blockers",
    effect: "add",
    type: "blocker",
    id: "taskId",
    body: raiseBlockerRequestSchema,
    send: (d1, command, taskId) => raiseBlocker(d1, { ...command, taskId }),
  }),
  writeTool({
    name: "update_blocker",
    description: "Change an open blocker or mark it mitigating; resolving it is done in the web app.",
    route: "PATCH /api/v1/blockers/:blockerId",
    effect: "change",
    type: "blocker",
    id: "blockerId",
    body: updateBlockerRequestSchema,
    currentVersion: blockerVersion,
    send: (d1, command, blockerId) => updateBlocker(d1, { ...command, blockerId }),
  }),
  writeTool({
    name: "comment_on_task",
    description: "Comment on a task or reply to one of its comments.",
    route: "POST /api/v1/tasks/:taskId/comments",
    effect: "add",
    type: "comment",
    id: "taskId",
    body: createCommentRequestSchema,
    send: (d1, command, taskId) => createComment(d1, { ...command, parent: { kind: "task", taskId } }),
  }),
  writeTool({
    name: "add_task_evidence",
    description: "Add an http or https link to a task as evidence; accepting it needs a person.",
    route: "POST /api/v1/tasks/:taskId/evidence",
    effect: "add",
    type: "task",
    id: "taskId",
    body: externalUrlEvidenceSchema,
    fixed: { kind: "external_url" },
    send: (d1, command, taskId) => addTaskEvidence(d1, { ...command, taskId }),
  }),

  writeTool({
    name: "draft_project_update",
    description: "Start a draft project update; only its author sees it until it is posted.",
    route: "POST /api/v1/projects/:projectId/updates",
    effect: "add",
    type: "project_update",
    id: "projectId",
    body: createUpdateRequestSchema,
    send: (d1, command, projectId) => createUpdate(d1, { ...command, projectId }),
  }),
  writeTool({
    name: "edit_project_update",
    description: "Edit the member's own draft or amend their posted update.",
    route: "PATCH /api/v1/updates/:updateId",
    effect: "change",
    type: "project_update",
    id: "updateId",
    body: editUpdateRequestSchema,
    currentVersion: updateVersion,
    send: (d1, command, updateId) => editUpdate(d1, { ...command, updateId }),
  }),
  writeTool({
    name: "post_project_update",
    description: "Post the member's own draft to everyone who can see the project.",
    route: "POST /api/v1/updates/:updateId/post",
    effect: "change",
    type: "project_update",
    id: "updateId",
    body: postUpdateRequestSchema,
    currentVersion: updateVersion,
    send: (d1, command, updateId) => postUpdate(d1, { ...command, updateId }),
  }),
  writeTool({
    name: "submit_daily_checkin",
    description: "Submit today's check-in, or amend it with its expectedVersion.",
    route: "PUT /api/v1/checkins/today",
    effect: "change",
    type: "daily_checkin",
    body: putCheckinRequestSchema,
    currentVersion: checkinVersion,
    send: (d1, command) => putTodayCheckin(d1, command),
  }),
  writeTool({
    name: "comment_on_update",
    description: "Comment on a posted update or reply to one of its comments.",
    route: "POST /api/v1/updates/:updateId/comments",
    effect: "add",
    type: "comment",
    id: "updateId",
    body: createCommentRequestSchema,
    send: (d1, command, updateId) => createComment(d1, { ...command, parent: { kind: "update", updateId } }),
  }),
];
