import { epochMsToInstant, type ProjectLifecycle } from "@dotteam/shared";
import {
  COMMENT_ASSIGNEE_NOT_ELIGIBLE_MESSAGE,
  COMMENT_ASSIGNMENT_REJECTION_REASONS,
  COMMENT_ID_MAX_LENGTH,
  assignCommentRequestSchema,
  commentAssignmentTransitionRequestSchema,
  reopenCommentAssignmentRequestSchema,
  type CommentAssignment,
  type CommentAssignmentAllowedActions,
  type CommentAssignmentStatus,
} from "@dotteam/shared/contracts/comments";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { z } from "zod";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedMutationChanges } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import { COMMENT_ASSIGNMENT_LEADER_ROLES } from "../../db/guarded-root-conditions";
import { comment, commentAssignment, member, project, projectUpdate, user, type MemberRole } from "../../db/schema";
import { notificationChildren } from "../execution/notifications";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { activeMemberSeesProjectSql, visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import { projectAcceptsTaskWrites } from "../tasks/task-authority";
import { fieldError, parseCommandRequest } from "../updates/update-request";

// Assigned comments (TASK-082, `domain.comment-assignments`, AC-04,
// `B03-L2-10`): a top-level comment on a task or a posted project update is
// assigned to an active member who sees the project, then moves
// `open → acknowledged → resolved ↔ open` (reopen needs a reason). Authority
// (a leader is a `Director`, `CTO` or the `owner`, who sees the project):
// assign by any member who sees the project; `acknowledge` by the assignee
// or a leader; `resolve` and `reopen` by the assignee, the assigner or a
// leader; others 403. Order of checks: an inactive actor (403), a comment
// the actor cannot see (404: a hidden project, an absent comment, or a
// comment on another author's draft update, which is private, `B02-L2-15`),
// authority (403), the Idempotency-Key and body (422); then a reply, a
// comment on the actor's own draft update, a `completed`/`canceled` project,
// a second assignment or an ineligible assignee (422), and for a transition
// an `expectedVersion` ahead of the read (409) and, at the version read, the
// status the action starts from (422), unless a committed receipt with the
// same key and payload replays. One guarded write per command adds audit,
// receipt and outbox and decides in SQL: the actor still sees the project
// (`actor_sees_project`, else 404), the comment is still assignable
// (`comment_assignable`, else 422), on a transition the actor still may act
// (`comment_assignment_actor_eligible`: a leader, the assignee, or for
// `resolve`/`reopen` the assigner, else 403) and, on assign, the assignee is
// an active member who sees the project (`eligible_task_member`, else 422). Assigning
// writes the only `comment_assigned` inbox item, to the assignee unless the
// assignee is the actor; its `resolved` follows the assignment status, so a
// reopen unresolves it. The comment and its task are never written.

export const COMMENT_ASSIGNMENT_OPERATIONS = {
  assigned: "comment.assigned",
  acknowledge: "comment_assignment.acknowledged",
  resolve: "comment_assignment.resolved",
  reopen: "comment_assignment.reopened",
} as const;

export type CommentAssignmentAction = "acknowledge" | "resolve" | "reopen";

/** Statuses each transition starts from. */
export const COMMENT_ASSIGNMENT_ACTION_FROM: Readonly<
  Record<CommentAssignmentAction, readonly CommentAssignmentStatus[]>
> = {
  acknowledge: ["open"],
  resolve: ["open", "acknowledged"],
  reopen: ["resolved"],
};

const LEADER_ROLES: readonly MemberRole[] = COMMENT_ASSIGNMENT_LEADER_ROLES;

const STORED_DATA_MESSAGE = "This assignment cannot be saved. Reload and try again.";

/** The people on an assignment that authority depends on. */
export interface CommentAssignmentPeople {
  assigneeUserId: string;
  assignedByUserId: string;
}

function isLeader(scope: ActorScope): boolean {
  return LEADER_ROLES.includes(scope.role);
}

/** `acknowledge`: the assignee or a leader. `resolve`/`reopen`: also the assigner. */
export function mayActOnCommentAssignment(
  scope: ActorScope,
  people: CommentAssignmentPeople,
  action: CommentAssignmentAction,
): boolean {
  if (isLeader(scope) || people.assigneeUserId === scope.userId) {
    return true;
  }
  return action !== "acknowledge" && people.assignedByUserId === scope.userId;
}

/**
 * `allowedActions` of a top-level comment, mirroring the command checks for
 * a comment the scope already sees on a task or posted update: nothing on a
 * project that refuses writes; else `assign` while unassigned, and each
 * transition from its statuses with its authority.
 */
export function commentAssignmentAllowedActions(
  scope: ActorScope,
  subject: {
    projectLifecycle: ProjectLifecycle;
    assignment: (CommentAssignmentPeople & { status: CommentAssignmentStatus }) | null;
  },
): CommentAssignmentAllowedActions {
  const { assignment } = subject;
  if (!projectAcceptsTaskWrites(subject.projectLifecycle)) {
    return { assign: false, acknowledge: false, resolve: false, reopen: false };
  }
  if (assignment === null) {
    return { assign: true, acknowledge: false, resolve: false, reopen: false };
  }
  const allowed = (action: CommentAssignmentAction) =>
    COMMENT_ASSIGNMENT_ACTION_FROM[action].includes(assignment.status) &&
    mayActOnCommentAssignment(scope, assignment, action);
  return {
    assign: false,
    acknowledge: allowed("acknowledge"),
    resolve: allowed("resolve"),
    reopen: allowed("reopen"),
  };
}

// Person names share the column name `name`: each is aliased so a batched
// row (keyed by column name) never mixes them up (B03-L1-10).
const assigneeUser = alias(user, "assignment_assignee_user");
const assignerUser = alias(user, "assignment_assigner_user");
const resolverUser = alias(user, "assignment_resolver_user");

/** Columns of an assignment row with its people (join the three user aliases). */
export const commentAssignmentColumns = {
  assignmentId: sql<string>`${commentAssignment.id}`.as("assignment_id"),
  assignmentCommentId: sql<string>`${commentAssignment.commentId}`.as("assignment_comment_id"),
  assignmentStatus: sql<CommentAssignmentStatus>`${commentAssignment.status}`.as("assignment_status"),
  assigneeUserId: commentAssignment.assigneeUserId,
  assigneeName: sql<string>`${assigneeUser.name}`.as("assignee_name"),
  assignedByUserId: commentAssignment.assignedByUserId,
  assignedByName: sql<string>`${assignerUser.name}`.as("assigned_by_name"),
  acknowledgedAt: commentAssignment.acknowledgedAt,
  resolvedAt: commentAssignment.resolvedAt,
  resolvedByUserId: commentAssignment.resolvedByUserId,
  resolvedByName: sql<string | null>`${resolverUser.name}`.as("resolved_by_name"),
  reopenReason: commentAssignment.reopenReason,
  assignmentCreatedAt: sql<string>`${commentAssignment.createdAt}`.as("assignment_created_at"),
  assignmentUpdatedAt: sql<string>`${commentAssignment.updatedAt}`.as("assignment_updated_at"),
  assignmentVersion: sql<number>`${commentAssignment.version}`.as("assignment_version"),
};

export interface CommentAssignmentRow {
  assignmentId: string;
  assignmentCommentId: string;
  assignmentStatus: CommentAssignmentStatus;
  assigneeUserId: string;
  assigneeName: string;
  assignedByUserId: string;
  assignedByName: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolvedByUserId: string | null;
  resolvedByName: string | null;
  reopenReason: string | null;
  assignmentCreatedAt: string;
  assignmentUpdatedAt: string;
  assignmentVersion: number;
}

/** Joins the three people of `comment_assignment` onto a query that selects from it. */
export const assignmentPeople = { assigneeUser, assignerUser, resolverUser };

export function toCommentAssignment(row: CommentAssignmentRow): CommentAssignment {
  return {
    id: row.assignmentId,
    commentId: row.assignmentCommentId,
    status: row.assignmentStatus,
    assignee: { id: row.assigneeUserId, name: row.assigneeName },
    assignedBy: { id: row.assignedByUserId, name: row.assignedByName },
    acknowledgedAt: row.acknowledgedAt,
    resolvedAt: row.resolvedAt,
    resolvedBy: row.resolvedByUserId === null ? null : { id: row.resolvedByUserId, name: row.resolvedByName ?? "" },
    reopenReason: row.reopenReason,
    createdAt: row.assignmentCreatedAt,
    updatedAt: row.assignmentUpdatedAt,
    version: Number(row.assignmentVersion),
  };
}

/** A comment as the assignment commands see it, read under the TASK-050 predicate. */
export interface AssignableComment {
  id: string;
  projectId: string;
  projectLifecycle: ProjectLifecycle;
  isReply: boolean;
  /** `null` for a comment on a task. */
  updateStatus: string | null;
  updateAuthorUserId: string | null;
  assignment: (CommentAssignmentPeople & { id: string; status: CommentAssignmentStatus; version: number }) | null;
}

/**
 * One comment whose project the scope sees, with its assignment, or `null`
 * for a hidden and an absent comment alike, and for a comment on a project
 * update that is not `posted` unless the scope wrote that update (a draft is
 * private to its author, so nobody else learns its comment exists).
 */
export async function loadAssignableComment(
  db: DotteamDb,
  scope: ActorScope,
  commentId: string,
): Promise<AssignableComment | null> {
  const [row] = await db
    .select({
      id: comment.id,
      projectId: comment.projectId,
      projectLifecycle: project.lifecycle,
      replyToCommentId: comment.replyToCommentId,
      projectUpdateId: comment.projectUpdateId,
      updateStatus: projectUpdate.status,
      updateAuthorUserId: projectUpdate.authorUserId,
      assignmentId: sql<string | null>`${commentAssignment.id}`.as("assignment_id"),
      assignmentStatus: sql<CommentAssignmentStatus | null>`${commentAssignment.status}`.as("assignment_status"),
      assigneeUserId: commentAssignment.assigneeUserId,
      assignedByUserId: commentAssignment.assignedByUserId,
      assignmentVersion: sql<number | null>`${commentAssignment.version}`.as("assignment_version"),
    })
    .from(comment)
    .innerJoin(project, eq(project.id, comment.projectId))
    .leftJoin(projectUpdate, eq(projectUpdate.id, comment.projectUpdateId))
    .leftJoin(commentAssignment, eq(commentAssignment.commentId, comment.id))
    .where(and(eq(comment.id, commentId), projectVisibility(scope)))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  if (row.projectUpdateId !== null && row.updateStatus !== "posted" && row.updateAuthorUserId !== scope.userId) {
    return null;
  }
  return {
    id: row.id,
    projectId: row.projectId,
    projectLifecycle: row.projectLifecycle,
    isReply: row.replyToCommentId !== null,
    updateStatus: row.projectUpdateId === null ? null : row.updateStatus,
    updateAuthorUserId: row.updateAuthorUserId,
    assignment:
      row.assignmentId === null ||
      row.assignmentStatus === null ||
      row.assigneeUserId === null ||
      row.assignedByUserId === null ||
      row.assignmentVersion === null
        ? null
        : {
            id: row.assignmentId,
            status: row.assignmentStatus,
            assigneeUserId: row.assigneeUserId,
            assignedByUserId: row.assignedByUserId,
            version: Number(row.assignmentVersion),
          },
  };
}

/** One visible assignment in the response allowlist with the scope's `allowedActions`, or `null`. */
export async function findCommentAssignment(
  db: DotteamDb,
  scope: ActorScope,
  assignmentId: string,
): Promise<{ assignment: CommentAssignment; allowedActions: CommentAssignmentAllowedActions } | null> {
  const [row] = await db
    .select({ ...commentAssignmentColumns, projectLifecycle: project.lifecycle })
    .from(commentAssignment)
    .innerJoin(project, eq(project.id, commentAssignment.projectId))
    .innerJoin(assigneeUser, eq(assigneeUser.id, commentAssignment.assigneeUserId))
    .innerJoin(assignerUser, eq(assignerUser.id, commentAssignment.assignedByUserId))
    .leftJoin(resolverUser, eq(resolverUser.id, commentAssignment.resolvedByUserId))
    .where(and(eq(commentAssignment.id, assignmentId), projectVisibility(scope)))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  const assignment = toCommentAssignment(row);
  return {
    assignment,
    allowedActions: commentAssignmentAllowedActions(scope, {
      projectLifecycle: row.projectLifecycle,
      assignment: { ...row, status: row.assignmentStatus },
    }),
  };
}

/** Whether `userId` is an active member who sees `projectId` now (the TASK-050 predicate). */
async function isEligibleAssignee(db: DotteamDb, userId: string, projectId: string): Promise<boolean> {
  const seesProject = visibilitySqlToDrizzle(
    activeMemberSeesProjectSql({ sql: `"member"."user_id"`, params: [] }, { sql: "?", params: [projectId] }, "assignee"),
  );
  const [row] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.userId, userId), seesProject))
    .limit(1);
  return row !== undefined;
}

interface CommentAssignmentCommandBase {
  actorId: string;
  transport: MutationTransport;
  commentId: string;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
  /** Server clock (epoch ms) for `acknowledged_at` and `resolved_at`; defaults to `Date.now()`. */
  now?: number;
}

export type AssignCommentCommand = CommentAssignmentCommandBase;

export interface CommentAssignmentTransitionCommand extends CommentAssignmentCommandBase {
  action: CommentAssignmentAction;
}

export type CommentAssignmentRejectionReason =
  (typeof COMMENT_ASSIGNMENT_REJECTION_REASONS)[keyof typeof COMMENT_ASSIGNMENT_REJECTION_REASONS];

export type CommentAssignmentOutcome =
  | {
      ok: true;
      /** `true` when a committed command with the same key and payload was returned. */
      replayed: boolean;
      assignment: CommentAssignment;
      allowedActions: CommentAssignmentAllowedActions;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: CommentAssignmentRejectionReason }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

/**
 * An assignment command after its checks: already decided (`resolved`), or
 * ready to run its single guarded write (`ready`). Exposed so tests can land
 * a concurrent write between the checks and the write.
 */
export type PreparedCommentAssignmentCommand =
  | { status: "resolved"; outcome: CommentAssignmentOutcome }
  | { status: "ready"; commit: () => Promise<CommentAssignmentOutcome> };

function invalid(fieldErrors: FieldErrors): CommentAssignmentOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
}

function rejected(reason: CommentAssignmentRejectionReason): CommentAssignmentOutcome {
  return { ok: false, code: "TRANSITION_REJECTED", reason };
}

function decided(outcome: CommentAssignmentOutcome): PreparedCommentAssignmentCommand {
  return { status: "resolved", outcome };
}

function isCommentPathId(value: string): boolean {
  return value.length > 0 && value.length <= COMMENT_ID_MAX_LENGTH;
}

/**
 * Why a visible comment is not assignable now (`comment_assignable`), or
 * `null`: a reply, a comment on a project update that is not `posted`, or a
 * project that refuses writes.
 */
function assignableRefusal(target: AssignableComment): CommentAssignmentRejectionReason | null {
  if (target.isReply) {
    return COMMENT_ASSIGNMENT_REJECTION_REASONS.reply;
  }
  if (target.updateStatus !== null && target.updateStatus !== "posted") {
    return COMMENT_ASSIGNMENT_REJECTION_REASONS.draftUpdate;
  }
  if (!projectAcceptsTaskWrites(target.projectLifecycle)) {
    return COMMENT_ASSIGNMENT_REJECTION_REASONS.projectClosed;
  }
  return null;
}

interface GuardedCommandIdentity {
  actorId: string;
  transport: MutationTransport;
  idempotencyKey: string;
}

/** The guarded create of an `open` assignment and its one `comment_assigned` item. */
export function buildAssignCommentCommand(
  input: GuardedCommandIdentity & { commentId: string; assigneeUserId: string },
): GuardedCreateCommand<"comment_assignment"> {
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: COMMENT_ASSIGNMENT_OPERATIONS.assigned,
    resourceTable: "comment_assignment",
    values: { comment_id: input.commentId, assignee_user_id: input.assigneeUserId },
    children: notificationChildren("comment_assignment", {
      actorId: input.actorId,
      kind: "comment_assigned",
      recipientUserIds: [input.assigneeUserId],
    }),
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "comment_assignable" },
      { kind: "eligible_task_member", userId: input.assigneeUserId },
    ],
  };
}

/**
 * The guarded update of one assignment transition. The digest covers the
 * request, so a retry replays although `now` moved.
 */
export function buildCommentAssignmentTransitionCommand(
  input: GuardedCommandIdentity & {
    commentId: string;
    assignmentId: string;
    action: CommentAssignmentAction;
    expectedVersion: number;
    reason: string | null;
    now: string;
  },
): GuardedMutationCommand<"comment_assignment"> {
  let changes: GuardedMutationChanges<"comment_assignment">;
  switch (input.action) {
    case "acknowledge":
      changes = { status: "acknowledged", acknowledged_at: input.now };
      break;
    case "resolve":
      changes = { status: "resolved", resolved_at: input.now, resolved_by_user_id: input.actorId };
      break;
    case "reopen":
      changes = { status: "open", resolved_at: null, resolved_by_user_id: null, reopen_reason: input.reason };
      break;
  }
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: COMMENT_ASSIGNMENT_OPERATIONS[input.action],
    resourceTable: "comment_assignment",
    resourceId: input.assignmentId,
    expectedVersion: input.expectedVersion,
    changes,
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "comment_assignable" },
      // `acknowledge`: a leader or the assignee; `resolve`/`reopen`: also the assigner.
      { kind: "comment_assignment_actor_eligible", allowAssigner: input.action !== "acknowledge" },
    ],
    requestPayload: {
      commentId: input.commentId,
      action: input.action,
      expectedVersion: input.expectedVersion,
      reason: input.reason,
    },
  };
}

/** The command a guarded result belongs to: the assign create, or one transition. */
type CommentAssignmentOperation = "assign" | CommentAssignmentAction;

/**
 * Maps the guarded write's result; a success re-reads the assignment under
 * the caller's visibility. A failed `comment_assignable`, or on `assign` a
 * concurrent second assignment (the unique comment index), is explained
 * from a re-read; a transition's stored-data refusal stays `VALIDATION_FAILED`.
 */
async function settle(
  db: DotteamDb,
  scope: ActorScope,
  commentId: string,
  operation: CommentAssignmentOperation,
  result: GuardedMutationResult,
): Promise<CommentAssignmentOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED": {
        if (operation !== "assign") {
          return invalid(fieldError("body", STORED_DATA_MESSAGE));
        }
        const current = await loadAssignableComment(db, scope, commentId);
        return current?.assignment != null
          ? rejected(COMMENT_ASSIGNMENT_REJECTION_REASONS.alreadyAssigned)
          : invalid(fieldError("body", STORED_DATA_MESSAGE));
      }
      case "FORBIDDEN":
      case "NOT_FOUND":
        return { ok: false, code: result.code };
      case "VERSION_CONFLICT":
        return { ok: false, code: "VERSION_CONFLICT" };
      case "IDEMPOTENCY_CONFLICT":
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          reason: result.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
        };
      case "PRECONDITION_FAILED":
        switch (result.condition) {
          // Losing sight of the project between the read and the write: hidden = absent (AC-14).
          case "actor_sees_project":
            return { ok: false, code: "NOT_FOUND" };
          case "comment_assignable": {
            const current = await loadAssignableComment(db, scope, commentId);
            if (current === null) {
              return { ok: false, code: "NOT_FOUND" };
            }
            return rejected(assignableRefusal(current) ?? COMMENT_ASSIGNMENT_REJECTION_REASONS.projectClosed);
          }
          case "eligible_task_member":
            return invalid(fieldError("assigneeUserId", COMMENT_ASSIGNEE_NOT_ELIGIBLE_MESSAGE));
          case "comment_assignment_actor_eligible":
            return { ok: false, code: "FORBIDDEN" };
          default:
            throw new Error(`comment assignment got unexpected root condition ${result.condition}`);
        }
    }
  }
  const current = await findCommentAssignment(db, scope, result.result.resourceId);
  if (current === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return {
    ok: true,
    replayed: result.replayed,
    ...current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/**
 * A request the stored state refuses: the replay of a committed command with
 * the same key and payload (a retry after the state moved on), the key's
 * conflict when it was used for another payload, else `refusal`. Only
 * reads the receipt through the guard's pre-check.
 */
async function replayOrRefuse(
  db: DotteamDb,
  scope: ActorScope,
  commentId: string,
  operation: CommentAssignmentOperation,
  prepared: PreparedGuardedMutation,
  refusal: CommentAssignmentOutcome,
): Promise<CommentAssignmentOutcome> {
  if (
    prepared.status === "resolved" &&
    ((prepared.result.ok && prepared.result.replayed) || (!prepared.result.ok && prepared.result.code === "IDEMPOTENCY_CONFLICT"))
  ) {
    return settle(db, scope, commentId, operation, prepared.result);
  }
  return refusal;
}

async function readyCommand(
  db: DotteamDb,
  scope: ActorScope,
  commentId: string,
  operation: CommentAssignmentOperation,
  prepare: () => Promise<PreparedGuardedMutation>,
): Promise<PreparedCommentAssignmentCommand> {
  const prepared = await prepare();
  if (prepared.status === "resolved") {
    return decided(await settle(db, scope, commentId, operation, prepared.result));
  }
  return {
    status: "ready",
    commit: async () => settle(db, scope, commentId, operation, await prepared.commit()),
  };
}

function parse<Request>(command: CommentAssignmentCommandBase, schema: z.ZodType<Request, unknown>) {
  const parsed = parseCommandRequest(command, schema);
  return parsed.ok ? parsed : { ok: false as const, outcome: invalid(parsed.fieldErrors) };
}

type LoadedComment =
  | { ok: true; db: DotteamDb; scope: ActorScope; target: AssignableComment }
  | { ok: false; outcome: CommentAssignmentOutcome };

async function loadComment(d1: D1Database, command: CommentAssignmentCommandBase): Promise<LoadedComment> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return { ok: false, outcome: { ok: false, code: "FORBIDDEN" } };
  }
  const target = isCommentPathId(command.commentId)
    ? await loadAssignableComment(db, scope, command.commentId)
    : null;
  if (target === null) {
    return { ok: false, outcome: { ok: false, code: "NOT_FOUND" } };
  }
  return { ok: true, db, scope, target };
}

/** Checks of `POST /api/v1/comments/:commentId/assign`: a new `open` assignment at version 1. */
export async function prepareAssignComment(
  d1: D1Database,
  command: AssignCommentCommand,
): Promise<PreparedCommentAssignmentCommand> {
  const loaded = await loadComment(d1, command);
  if (!loaded.ok) {
    return decided(loaded.outcome);
  }
  const { db, scope, target } = loaded;
  const parsed = parse(command, assignCommentRequestSchema);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  const guardedCommand = buildAssignCommentCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    commentId: target.id,
    assigneeUserId: request.assigneeUserId,
  });
  const notAssignable = assignableRefusal(target);
  const refusal =
    notAssignable !== null
      ? rejected(notAssignable)
      : target.assignment !== null
        ? rejected(COMMENT_ASSIGNMENT_REJECTION_REASONS.alreadyAssigned)
        : !(await isEligibleAssignee(db, request.assigneeUserId, target.projectId))
          ? invalid(fieldError("assigneeUserId", COMMENT_ASSIGNEE_NOT_ELIGIBLE_MESSAGE))
          : null;
  if (refusal !== null) {
    return decided(
      await replayOrRefuse(db, scope, target.id, "assign", await prepareGuardedCreate(d1, guardedCommand), refusal),
    );
  }
  return readyCommand(db, scope, target.id, "assign", () => prepareGuardedCreate(d1, guardedCommand));
}

export async function assignComment(d1: D1Database, command: AssignCommentCommand): Promise<CommentAssignmentOutcome> {
  const prepared = await prepareAssignComment(d1, command);
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}

const TRANSITION_SCHEMAS: Readonly<
  Record<CommentAssignmentAction, z.ZodType<{ expectedVersion: number; reason?: string | undefined }, unknown>>
> = {
  acknowledge: commentAssignmentTransitionRequestSchema,
  resolve: commentAssignmentTransitionRequestSchema,
  reopen: reopenCommentAssignmentRequestSchema,
};

/**
 * Checks of `POST /api/v1/comments/:commentId/assignment/<action>`: an
 * assigned comment (404 without an assignment), authority (403), body (422),
 * `expectedVersion` (409; an older one goes to the guard, which replays the
 * actor's committed receipt or answers 409), then at the version read the
 * comment still assignable and the status the action starts from (422).
 */
export async function prepareCommentAssignmentTransition(
  d1: D1Database,
  command: CommentAssignmentTransitionCommand,
): Promise<PreparedCommentAssignmentCommand> {
  const loaded = await loadComment(d1, command);
  if (!loaded.ok) {
    return decided(loaded.outcome);
  }
  const { db, scope, target } = loaded;
  const { assignment } = target;
  if (assignment === null) {
    return decided({ ok: false, code: "NOT_FOUND" });
  }
  if (!mayActOnCommentAssignment(scope, assignment, command.action)) {
    return decided({ ok: false, code: "FORBIDDEN" });
  }
  const parsed = parse(command, TRANSITION_SCHEMAS[command.action]);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > assignment.version) {
    return decided({ ok: false, code: "VERSION_CONFLICT" });
  }
  const guardedCommand = buildCommentAssignmentTransitionCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    commentId: target.id,
    assignmentId: assignment.id,
    action: command.action,
    expectedVersion: request.expectedVersion,
    reason: command.action === "reopen" ? (request.reason ?? null) : null,
    now: epochMsToInstant(command.now ?? Date.now()),
  });
  if (request.expectedVersion === assignment.version) {
    const notAssignable = assignableRefusal(target);
    if (notAssignable !== null) {
      return decided(rejected(notAssignable));
    }
    if (!COMMENT_ASSIGNMENT_ACTION_FROM[command.action].includes(assignment.status)) {
      return decided(rejected(COMMENT_ASSIGNMENT_REJECTION_REASONS.invalidStatus));
    }
  }
  return readyCommand(db, scope, target.id, command.action, () => prepareGuardedMutation(d1, guardedCommand));
}

export async function transitionCommentAssignment(
  d1: D1Database,
  command: CommentAssignmentTransitionCommand,
): Promise<CommentAssignmentOutcome> {
  const prepared = await prepareCommentAssignmentTransition(d1, command);
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}
