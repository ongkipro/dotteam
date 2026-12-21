import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  createProjectRequestSchema,
  type CreateProjectRequest,
  type ProjectDetail,
} from "@dotteam/shared/contracts/projects";
import { inArray } from "drizzle-orm";
import type { z } from "zod";
import { createDb } from "../../db/client";
import type { GuardedFieldError } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import { team } from "../../db/schema";
import { runGuardedCreate } from "../guarded-mutation";
import { loadActorScope } from "../permissions/actor-scope";
import {
  authorizeProjectCreation,
  authorizeRequiresOwnerApproval,
  authorizeTeamAttachment,
  checkAccountableOwnerEligibility,
} from "../permissions/project-authority";
import { findProject } from "./project-read";

// Project create (TASK-039, `domain.projects`, AC-INT-03). Order of checks:
// actor authority (403), Idempotency-Key and body shape (422), owner-only
// approval flag and team attachment authority (403), team existence (422),
// then one TASK-036 guarded create of a `draft` project with its
// `project_team` rows, audit, receipt and `project.created` outbox event. The
// guard binds `created_by_user_id` from the actor and decides, in this order,
// an inactive actor (403), idempotent replay or payload conflict, then its
// `actor_in_teams` (403) and `eligible_project_owner` (422 `ownerUserId`) root
// conditions, which it also ANDs into the create batch. Accountable-owner
// eligibility is therefore checked only by the guard, after the receipt, so a
// retry of a committed create replays even when the owner became ineligible
// afterwards; the caller-authority pre-checks above still run before a replay
// (docs/spec/07 "Recheck current access before replaying"). An attached team
// cannot disappear after a commit (`project_team.team_id` references `team`),
// so the team existence pre-check never blocks a replay.

export const PROJECT_CREATED_OPERATION = "project.created";

/** Same rule as the guard's key check, so a bad key never reaches the guard. */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const IDEMPOTENCY_KEY_MISSING_MESSAGE = "Send an Idempotency-Key header.";
export const IDEMPOTENCY_KEY_INVALID_MESSAGE =
  "Use 1-128 characters: letters, digits, '.', '_', ':' or '-'.";
export const BODY_INVALID_MESSAGE = "Send a JSON object.";
export const UNKNOWN_FIELD_MESSAGE = "This field is not accepted.";
export const TEAM_NOT_FOUND_MESSAGE = "Choose existing teams.";
export const OWNER_NOT_ELIGIBLE_MESSAGE = "The accountable owner is no longer eligible. Choose another owner.";

export interface CreateProjectCommand {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export type CreateProjectOutcome =
  | {
      ok: true;
      /** `true` when a committed create with the same key and payload was returned. */
      replayed: boolean;
      project: ProjectDetail;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

function invalid(fieldErrors: FieldErrors): CreateProjectOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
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
export function createProjectFieldErrors(error: z.ZodError): FieldErrors {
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

/** Request field of each guarded `project` create column. */
const GUARD_COLUMN_FIELDS: Readonly<Record<string, keyof CreateProjectRequest>> = {
  name: "name",
  name_normalized: "name",
  brief: "brief",
  owner_user_id: "ownerUserId",
  reporting_mode: "reportingMode",
  requires_owner_approval: "requiresOwnerApproval",
  start_date: "startDate",
  target_date: "targetDate",
};

/**
 * Maps guard field errors (reached only when a stored-data rule fails after
 * request validation, e.g. a team deleted meanwhile) to request fields.
 */
function guardFieldErrors(errors: readonly GuardedFieldError[]): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const { field, message } of errors) {
    const [head, column] = field.split(".");
    const requestField =
      head === "values" && column !== undefined
        ? (GUARD_COLUMN_FIELDS[column] ?? "body")
        : head?.startsWith("children") || head === "references"
          ? "teamIds"
          : "body";
    addFieldError(fieldErrors, requestField, message);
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

export async function createProject(
  d1: D1Database,
  command: CreateProjectCommand,
): Promise<CreateProjectOutcome> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null || !authorizeProjectCreation(scope).ok) {
    return { ok: false, code: "FORBIDDEN" };
  }

  const { idempotencyKey } = command;
  if (idempotencyKey === undefined || idempotencyKey === "") {
    return invalid({ idempotencyKey: [IDEMPOTENCY_KEY_MISSING_MESSAGE] });
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return invalid({ idempotencyKey: [IDEMPOTENCY_KEY_INVALID_MESSAGE] });
  }
  const body = parseJson(command.bodyText);
  if (!body.ok) {
    return invalid({ body: [BODY_INVALID_MESSAGE] });
  }
  const parsed = createProjectRequestSchema.safeParse(body.value);
  if (!parsed.success) {
    return invalid(createProjectFieldErrors(parsed.error));
  }
  const request = parsed.data;
  // Teams are a set: sorted, so the same teams in another order replay.
  const teamIds = request.teamIds.toSorted();

  if (
    !authorizeRequiresOwnerApproval(scope, request.requiresOwnerApproval, false).ok ||
    !authorizeTeamAttachment(scope, teamIds).ok
  ) {
    return { ok: false, code: "FORBIDDEN" };
  }

  const existingTeams = await db
    .select({ id: team.id })
    .from(team)
    .where(inArray(team.id, teamIds));
  if (existingTeams.length !== teamIds.length) {
    return invalid({ teamIds: [TEAM_NOT_FOUND_MESSAGE] });
  }

  const result = await runGuardedCreate(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: PROJECT_CREATED_OPERATION,
    resourceTable: "project",
    values: {
      name: request.name,
      name_normalized: normalizeName(request.name),
      brief: request.brief,
      owner_user_id: request.ownerUserId,
      reporting_mode: request.reportingMode,
      requires_owner_approval: request.requiresOwnerApproval ? 1 : 0,
      start_date: request.startDate ?? undefined,
      target_date: request.targetDate ?? undefined,
    },
    children: teamIds.map((teamId) => ({
      kind: "insert" as const,
      table: "project_team" as const,
      values: { team_id: teamId },
    })),
    rootConditions: [
      { kind: "actor_in_teams", teamIds },
      { kind: "eligible_project_owner", userId: request.ownerUserId, teamIds },
    ],
  });

  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid(guardFieldErrors(result.fieldErrors));
      case "FORBIDDEN":
        return { ok: false, code: "FORBIDDEN" };
      case "PRECONDITION_FAILED": {
        if (result.condition === "actor_in_teams") {
          return { ok: false, code: "FORBIDDEN" };
        }
        // Explain why the owner is ineligible with the TASK-050 rule's own message.
        const recheck = checkAccountableOwnerEligibility(
          await loadActorScope(db, request.ownerUserId),
          teamIds,
        );
        return invalid({
          ownerUserId: [recheck.ok ? OWNER_NOT_ELIGIBLE_MESSAGE : recheck.error.message],
        });
      }
      case "IDEMPOTENCY_CONFLICT":
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          reason: result.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
        };
      default:
        // A create has no prior row or version; anything else is a broken invariant.
        throw new Error(`guarded project create returned ${result.code}`);
    }
  }

  // Re-read under the caller's current visibility (also on replay).
  const created = await findProject(db, scope, result.result.resourceId);
  if (created === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return {
    ok: true,
    replayed: result.replayed,
    project: created,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}
