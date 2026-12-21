import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  TEAM_ID_MAX_LENGTH,
  TEAM_REMOVAL_OWNER_REASON,
  addTeamMemberRequestSchema,
  createTeamRequestSchema,
  removeTeamMemberRequestSchema,
  renameTeamRequestSchema,
  type OwnerTeamListItem,
} from "@dotteam/shared/contracts/teams";
import type { z } from "zod";
import { createDb } from "../../db/client";
import type { GuardedFieldError } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import {
  PROJECTS_LOSING_OWNER_TEAM_SQL,
  projectsLosingOwnerTeamParams,
  type GuardedRootConditionKind,
} from "../../db/guarded-root-conditions";
import {
  runGuardedCreate,
  runGuardedMutation,
  type GuardedMutationResult,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import {
  BODY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_MISSING_MESSAGE,
  UNKNOWN_FIELD_MESSAGE,
} from "../projects/project-create";
import { findOwnerTeam } from "./team-read";

// Owner-only team commands (TASK-040, `identity.teams`, AC-01, DEC-020):
// create, rename, add an active member, remove a member. Order of checks:
// actor authority (`owner`, else 403), Idempotency-Key and body shape (422),
// a path id that cannot name a row (404), then one TASK-036 guarded mutation on the `team` row: a guarded create, or a
// guarded update whose `team_membership` insert or delete is gated on the
// root stamp, with audit, receipt and outbox in the same batch. The guard
// decides, in this order, an inactive actor (403), idempotent replay or
// payload conflict, a missing (404) or stale (409) team, then the update's
// root conditions (422), which it also ANDs into the root UPDATE, so a member
// suspended, a membership changed or a project created meanwhile is decided
// inside the writing transaction. A duplicate `normalizeName(name)` is caught
// by the `team_name_normalized_uq` index inside the batch, after the receipt
// check, so a retry of a committed create or rename still replays.

export const TEAM_OPERATIONS = {
  created: "team.created",
  renamed: "team.renamed",
  memberAdded: "team.member_added",
  memberRemoved: "team.member_removed",
} as const;

export const TEAM_NAME_TAKEN_MESSAGE = "A team with this name already exists.";
export const MEMBER_NOT_ACTIVE_MESSAGE = "Choose an active member.";
export const MEMBER_ALREADY_IN_TEAM_MESSAGE = "This member is already in the team.";
export const MEMBER_NOT_IN_TEAM_MESSAGE = "This member is not in the team.";
/** How many affected project names a removal refusal lists before "and N more". */
export const REMOVAL_REFUSAL_NAMED_PROJECTS = 10;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

interface TeamCommandBase {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export type CreateTeamCommand = TeamCommandBase;

export interface RenameTeamCommand extends TeamCommandBase {
  teamId: string;
}

export type AddTeamMemberCommand = RenameTeamCommand;

export interface RemoveTeamMemberCommand extends RenameTeamCommand {
  /** The member's user id (the directory `id`), from the path. */
  userId: string;
}

export type TeamCommandOutcome =
  | {
      ok: true;
      /** `true` when a committed command with the same key and payload was returned. */
      replayed: boolean;
      team: OwnerTeamListItem;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors; reason?: string }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

type Prepared<Request> =
  | { ok: true; scope: ActorScope; idempotencyKey: string; request: Request }
  | { ok: false; outcome: TeamCommandOutcome };

function invalid(fieldErrors: FieldErrors, reason?: string): TeamCommandOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors, ...(reason ? { reason } : {}) };
}

/**
 * An empty field-error map without a prototype, so a request field named
 * `constructor`, `__proto__` or `toString` is an ordinary key (a 422), never
 * an inherited member that breaks `addFieldError`.
 */
function emptyFieldErrors(): FieldErrors {
  return Object.create(null) as FieldErrors;
}

function addFieldError(fieldErrors: FieldErrors, field: string, message: string): void {
  const messages = Object.hasOwn(fieldErrors, field) ? (fieldErrors[field] ?? []) : [];
  if (!messages.includes(message)) {
    messages.push(message);
  }
  fieldErrors[field] = messages;
}

/** Zod issues keyed by top-level request field; an unknown key names itself. */
function requestFieldErrors(error: z.ZodError): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        addFieldError(fieldErrors, key, UNKNOWN_FIELD_MESSAGE);
      }
      continue;
    }
    const [head] = issue.path;
    addFieldError(fieldErrors, head === undefined ? "body" : String(head), issue.message);
  }
  return fieldErrors;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** Authority (403) first, then the key and the body (422). */
async function prepareCommand<Request>(
  d1: D1Database,
  command: TeamCommandBase,
  schema: z.ZodType<Request>,
): Promise<Prepared<Request>> {
  const scope = await loadActorScope(createDb(d1), command.actorId);
  if (scope?.role !== "owner") {
    return { ok: false, outcome: { ok: false, code: "FORBIDDEN" } };
  }
  const { idempotencyKey } = command;
  if (idempotencyKey === undefined || idempotencyKey === "") {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_MISSING_MESSAGE] }) };
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_INVALID_MESSAGE] }) };
  }
  const body = parseJson(command.bodyText);
  if (!body.ok) {
    return { ok: false, outcome: invalid({ body: [BODY_INVALID_MESSAGE] }) };
  }
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) {
    return { ok: false, outcome: invalid(requestFieldErrors(parsed.error)) };
  }
  return { ok: true, scope, idempotencyKey, request: parsed.data };
}

/** A path id the guard could store (1-128 characters); anything else names no row. */
function isPathId(value: string): boolean {
  return value.length > 0 && value.length <= TEAM_ID_MAX_LENGTH;
}

/**
 * Maps guard field errors that a stored-data rule raised after request
 * validation: the normalized-name unique index (a duplicate name) and the
 * `team_membership` primary key (a member already in the team).
 */
function guardFieldErrors(errors: readonly GuardedFieldError[]): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const { field, message } of errors) {
    if (field === "values.name_normalized" || field === "changes.name_normalized") {
      addFieldError(fieldErrors, "name", message === "is already taken" ? TEAM_NAME_TAKEN_MESSAGE : message);
    } else if (field === "children" && message === "is already taken") {
      addFieldError(fieldErrors, "userId", MEMBER_ALREADY_IN_TEAM_MESSAGE);
    } else if (field.startsWith("values.") || field.startsWith("changes.")) {
      addFieldError(fieldErrors, "name", message);
    } else {
      const userField =
        field.startsWith("children") || field.startsWith("rootConditions") || field === "references";
      addFieldError(fieldErrors, userField ? "userId" : "body", message);
    }
  }
  return fieldErrors;
}

/** Names of the projects a removal of `userId` from `teamId` would leave without owner team access. */
async function projectsLosingOwnerTeam(d1: D1Database, teamId: string, userId: string): Promise<string[]> {
  const { results } = await d1
    .prepare(`SELECT "name" FROM (${PROJECTS_LOSING_OWNER_TEAM_SQL}) ORDER BY "name", "id"`)
    .bind(...projectsLosingOwnerTeamParams(teamId, userId))
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

/** The refusal message naming the affected projects (the caller is the `owner`, who sees every project). */
export function removalRefusalMessage(projectNames: readonly string[]): string {
  const named = projectNames.slice(0, REMOVAL_REFUSAL_NAMED_PROJECTS);
  const more = projectNames.length - named.length;
  const list = more > 0 ? `${named.join(", ")} and ${more} more` : named.join(", ");
  return projectNames.length === 0
    ? "Removing this member would leave a project's accountable owner outside its teams. Reassign the owner first."
    : `Removing this member would leave the accountable owner outside every team of: ${list}. Reassign the owner first.`;
}

async function preconditionOutcome(
  d1: D1Database,
  condition: GuardedRootConditionKind,
  teamId: string,
  userId: string,
): Promise<TeamCommandOutcome> {
  switch (condition) {
    case "active_member":
      return invalid({ userId: [MEMBER_NOT_ACTIVE_MESSAGE] });
    case "team_has_member":
      return invalid({ userId: [MEMBER_NOT_IN_TEAM_MESSAGE] });
    case "keeps_project_owners_in_teams":
      return invalid(
        { userId: [removalRefusalMessage(await projectsLosingOwnerTeam(d1, teamId, userId))] },
        TEAM_REMOVAL_OWNER_REASON,
      );
    default:
      throw new Error(`team command got unexpected root condition ${condition}`);
  }
}

async function settle(
  d1: D1Database,
  scope: ActorScope,
  result: GuardedMutationResult,
  target: { teamId?: string; userId?: string },
): Promise<TeamCommandOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid(guardFieldErrors(result.fieldErrors));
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
        return preconditionOutcome(d1, result.condition, target.teamId ?? "", target.userId ?? "");
    }
  }
  // The team as it is now (also on replay); teams are never deleted.
  const current = await findOwnerTeam(createDb(d1), scope, result.result.resourceId);
  if (current === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return {
    ok: true,
    replayed: result.replayed,
    team: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/** `POST /api/v1/teams`: a new team at version 1 with no members. */
export async function createTeam(d1: D1Database, command: CreateTeamCommand): Promise<TeamCommandOutcome> {
  const prepared = await prepareCommand(d1, command, createTeamRequestSchema);
  if (!prepared.ok) {
    return prepared.outcome;
  }
  const { scope, idempotencyKey, request } = prepared;
  const result = await runGuardedCreate(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TEAM_OPERATIONS.created,
    resourceTable: "team",
    values: { name: request.name, name_normalized: normalizeName(request.name) },
  });
  return settle(d1, scope, result, {});
}

/** `PATCH /api/v1/teams/:teamId`: a new display name (and normalized key). */
export async function renameTeam(d1: D1Database, command: RenameTeamCommand): Promise<TeamCommandOutcome> {
  const prepared = await prepareCommand(d1, command, renameTeamRequestSchema);
  if (!prepared.ok) {
    return prepared.outcome;
  }
  if (!isPathId(command.teamId)) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const { scope, idempotencyKey, request } = prepared;
  const result = await runGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TEAM_OPERATIONS.renamed,
    resourceTable: "team",
    resourceId: command.teamId,
    expectedVersion: request.expectedVersion,
    changes: { name: request.name, name_normalized: normalizeName(request.name) },
  });
  return settle(d1, scope, result, { teamId: command.teamId });
}

/** `POST /api/v1/teams/:teamId/members`: adds an active member. */
export async function addTeamMember(d1: D1Database, command: AddTeamMemberCommand): Promise<TeamCommandOutcome> {
  const prepared = await prepareCommand(d1, command, addTeamMemberRequestSchema);
  if (!prepared.ok) {
    return prepared.outcome;
  }
  if (!isPathId(command.teamId)) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const { scope, idempotencyKey, request } = prepared;
  const result = await runGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TEAM_OPERATIONS.memberAdded,
    resourceTable: "team",
    resourceId: command.teamId,
    expectedVersion: request.expectedVersion,
    changes: {},
    children: [{ kind: "insert", table: "team_membership", values: { user_id: request.userId } }],
    rootConditions: [{ kind: "active_member", userId: request.userId }],
  });
  return settle(d1, scope, result, { teamId: command.teamId, userId: request.userId });
}

/**
 * `DELETE /api/v1/teams/:teamId/members/:userId`: removes a member, refused
 * (`422`, naming the projects) when a non-closed project's non-`owner`
 * accountable owner would be left outside every participating team.
 */
export async function removeTeamMember(
  d1: D1Database,
  command: RemoveTeamMemberCommand,
): Promise<TeamCommandOutcome> {
  const prepared = await prepareCommand(d1, command, removeTeamMemberRequestSchema);
  if (!prepared.ok) {
    return prepared.outcome;
  }
  if (!isPathId(command.teamId)) {
    return { ok: false, code: "NOT_FOUND" };
  }
  if (!isPathId(command.userId)) {
    return invalid({ userId: [MEMBER_NOT_IN_TEAM_MESSAGE] });
  }
  const { scope, idempotencyKey, request } = prepared;
  const result = await runGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TEAM_OPERATIONS.memberRemoved,
    resourceTable: "team",
    resourceId: command.teamId,
    expectedVersion: request.expectedVersion,
    changes: {},
    children: [{ kind: "delete", table: "team_membership", where: { user_id: command.userId } }],
    rootConditions: [
      { kind: "team_has_member", userId: command.userId },
      { kind: "keeps_project_owners_in_teams", userId: command.userId },
    ],
  });
  return settle(d1, scope, result, { teamId: command.teamId, userId: command.userId });
}
