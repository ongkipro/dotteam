import {
  MAX_CHILD_STATEMENTS,
  MAX_IDENTIFIER_LENGTH,
  isGuardedResourceTable,
  isPlainRecord,
  type GuardedFieldError,
  type GuardedResourceTable,
} from "./guarded-columns";

// Allowlisted root conditions of a guarded create, single update or composite
// step (TASK-036, reopened for TASK-039 creates, TASK-040 team updates and
// TASK-051 member and project-owner composites). A caller names a condition
// kind and passes typed values; the guard renders the SQL, ANDs it into the
// root `INSERT … SELECT … WHERE` or `UPDATE … WHERE` and binds every value. A
// list of ids travels as one JSON-array parameter read through
// `json_each(?)`, so a condition adds at most three bound parameters whatever
// the list length. An update or composite-step condition about the root row
// gets that row's id from the guard, never from a caller field. A false
// condition makes the root write nothing, so the gated children, audit,
// receipt and outbox write nothing either; in a composite the sentinel
// receipt then rolls back every step.

/**
 * Canonical evaluation order: authority (`actor_in_teams`) before input
 * (`eligible_project_owner`, `eligible_project_owner_of_row`,
 * `active_member`, `team_has_member`), and the project-owner consequences
 * (`keeps_project_owners_in_teams`, `owns_only_listed_projects`) last.
 */
export const GUARDED_ROOT_CONDITION_KINDS = [
  "actor_in_teams",
  "eligible_project_owner",
  "eligible_project_owner_of_row",
  "active_member",
  "team_has_member",
  "keeps_project_owners_in_teams",
  "owns_only_listed_projects",
] as const;
export type GuardedRootConditionKind = (typeof GUARDED_ROOT_CONDITION_KINDS)[number];

/** Which guarded write a condition gates; `composite` is one step of a composite. */
export type GuardedRootConditionShape = "create" | "update" | "composite";

export type GuardedRootCondition =
  /** The acting user is an active `owner`, or belongs to every listed team. */
  | { kind: "actor_in_teams"; teamIds: readonly string[] }
  /**
   * `userId` has an active `member` row and is the `owner`, or a Director/CTO
   * who belongs to at least one listed team (TASK-050 accountable-owner rule).
   */
  | { kind: "eligible_project_owner"; userId: string; teamIds: readonly string[] }
  /** `userId` has an active `member` row (a team member add). */
  | { kind: "active_member"; userId: string }
  /** `userId` belongs to the updated team (a team member removal). */
  | { kind: "team_has_member"; userId: string }
  /**
   * Removing `userId` from the updated team leaves no non-closed project whose
   * non-`owner` accountable owner is `userId` outside every participating
   * team (docs/spec/09 Batch 01 rules, TASK-040 `L2-03`).
   */
  | { kind: "keeps_project_owners_in_teams"; userId: string }
  /**
   * `userId` has an active `member` row and is the `owner`, or a Director/CTO
   * who belongs to a team participating in the updated project (TASK-050
   * rule against the project's own `project_team` rows; TASK-051 owner
   * reassignment and removal transfers).
   */
  | { kind: "eligible_project_owner_of_row"; userId: string }
  /**
   * The updated member's user is the accountable owner of no non-closed
   * project outside `projectIds` (TASK-051: a removal or demotion transfers,
   * and a suspension flags, every open project it owns, including one created
   * or reassigned to the member after the pre-check). May be empty.
   */
  | { kind: "owns_only_listed_projects"; projectIds: readonly string[] };

/** The write shapes and resource tables that may carry each condition. */
const ROOT_CONDITION_TARGETS: Readonly<
  Record<
    GuardedRootConditionKind,
    { shapes: readonly GuardedRootConditionShape[]; tables: readonly GuardedResourceTable[] }
  >
> = {
  actor_in_teams: { shapes: ["create"], tables: ["project"] },
  eligible_project_owner: { shapes: ["create"], tables: ["project"] },
  eligible_project_owner_of_row: { shapes: ["update", "composite"], tables: ["project"] },
  active_member: { shapes: ["update"], tables: ["team"] },
  team_has_member: { shapes: ["update"], tables: ["team"] },
  keeps_project_owners_in_teams: { shapes: ["update"], tables: ["team"] },
  owns_only_listed_projects: { shapes: ["composite"], tables: ["member"] },
};

const ROOT_CONDITION_KEYS: Readonly<Record<GuardedRootConditionKind, readonly string[]>> = {
  actor_in_teams: ["kind", "teamIds"],
  eligible_project_owner: ["kind", "userId", "teamIds"],
  eligible_project_owner_of_row: ["kind", "userId"],
  active_member: ["kind", "userId"],
  team_has_member: ["kind", "userId"],
  keeps_project_owners_in_teams: ["kind", "userId"],
  owns_only_listed_projects: ["kind", "projectIds"],
};

/** Kinds rendered against the updated root row's id. */
const ROOT_ROW_CONDITION_KINDS: readonly GuardedRootConditionKind[] = [
  "eligible_project_owner_of_row",
  "team_has_member",
  "keeps_project_owners_in_teams",
  "owns_only_listed_projects",
];

/** Upper bound of ids in one condition list; the same budget as child statements. */
export const MAX_ROOT_CONDITION_TEAM_IDS = MAX_CHILD_STATEMENTS;

export function isGuardedRootConditionKind(value: unknown): value is GuardedRootConditionKind {
  return (GUARDED_ROOT_CONDITION_KINDS as readonly unknown[]).includes(value);
}

function isBoundedIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH;
}

function validateIdList(value: unknown, field: string, minLength: 0 | 1): GuardedFieldError[] {
  const invalid = [
    {
      field,
      message: `must list ${minLength}-${MAX_ROOT_CONDITION_TEAM_IDS} ids of at most ${MAX_IDENTIFIER_LENGTH} characters`,
    },
  ];
  if (!Array.isArray(value) || value.length < minLength || value.length > MAX_ROOT_CONDITION_TEAM_IDS) {
    return invalid;
  }
  // An index loop, not `every`, so a hole in a sparse array (JSON `null`) is an error too.
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || !isBoundedIdentifier(value[index])) {
      return invalid;
    }
  }
  if (new Set(value).size !== value.length) {
    return [{ field, message: "must not repeat an id" }];
  }
  return [];
}

/**
 * Checks `conditions` for a `shape` write on `table`: an array of known,
 * allowlisted kinds, each at most once, with exactly its own typed fields.
 * `table` `undefined` skips only the per-table and per-shape allowlist, for
 * the read-only re-check (`readGuardedMutationState`), which has no write.
 */
export function validateGuardedRootConditions(
  table: GuardedResourceTable | undefined,
  conditions: unknown,
  path = "rootConditions",
  shape: GuardedRootConditionShape = "create",
): GuardedFieldError[] {
  if (conditions === undefined) {
    return [];
  }
  if (!Array.isArray(conditions)) {
    return [{ field: path, message: "must be an array" }];
  }
  const errors: GuardedFieldError[] = [];
  const seen = new Set<GuardedRootConditionKind>();
  for (let index = 0; index < conditions.length; index += 1) {
    const condition: unknown = Object.hasOwn(conditions, index) ? conditions[index] : undefined;
    const at = `${path}[${index}]`;
    if (!isPlainRecord(condition)) {
      errors.push({ field: at, message: "must be an object" });
      continue;
    }
    const { kind } = condition;
    if (!isGuardedRootConditionKind(kind)) {
      errors.push({ field: `${at}.kind`, message: `must be one of ${GUARDED_ROOT_CONDITION_KINDS.join(", ")}` });
      continue;
    }
    const target = ROOT_CONDITION_TARGETS[kind];
    if (table !== undefined && (!target.shapes.includes(shape) || !target.tables.includes(table))) {
      errors.push({ field: `${at}.kind`, message: `is not allowed on ${table}` });
      continue;
    }
    if (seen.has(kind)) {
      errors.push({ field: `${at}.kind`, message: "repeats an earlier condition" });
    }
    seen.add(kind);
    for (const key of Object.keys(condition)) {
      if (!ROOT_CONDITION_KEYS[kind].includes(key)) {
        errors.push({ field: `${at}.${key}`, message: "is not a field of this condition" });
      }
    }
    const keys = ROOT_CONDITION_KEYS[kind];
    if (keys.includes("userId") && !isBoundedIdentifier(condition.userId)) {
      errors.push({
        field: `${at}.userId`,
        message: `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`,
      });
    }
    if (keys.includes("teamIds")) {
      errors.push(...validateIdList(condition.teamIds, `${at}.teamIds`, 1));
    }
    if (keys.includes("projectIds")) {
      errors.push(...validateIdList(condition.projectIds, `${at}.projectIds`, 0));
    }
  }
  return errors;
}

/**
 * Checks the `rootConditions` of one composite step. A table with no
 * composite-step kind refuses any condition list as a whole; otherwise each
 * condition must be allowlisted for a composite step on `table`. Used by both
 * the orchestration and `buildGuardedCompositeBatch`, so a condition is
 * validated and rendered, never silently dropped.
 */
export function validateCompositeStepRootConditions(
  table: unknown,
  conditions: unknown,
  path: string,
): GuardedFieldError[] {
  if (conditions === undefined) {
    return [];
  }
  const acceptsConditions =
    isGuardedResourceTable(table) &&
    Object.values(ROOT_CONDITION_TARGETS).some(
      (target) => target.shapes.includes("composite") && target.tables.includes(table),
    );
  if (!acceptsConditions) {
    return [{ field: path, message: "is not allowed on a composite step" }];
  }
  return validateGuardedRootConditions(table, conditions, path, "composite");
}

/** Conditions in `GUARDED_ROOT_CONDITION_KINDS` order, so the first failure is deterministic. */
export function orderGuardedRootConditions(
  conditions: readonly GuardedRootCondition[] | undefined,
): GuardedRootCondition[] {
  return [...(conditions ?? [])].sort(
    (left, right) =>
      GUARDED_ROOT_CONDITION_KINDS.indexOf(left.kind) - GUARDED_ROOT_CONDITION_KINDS.indexOf(right.kind),
  );
}

export interface RenderedRootCondition {
  /** Parenthesized boolean SQL expression; identifiers come only from this file. */
  sql: string;
  params: string[];
}

/**
 * Non-closed projects that would lose their accountable owner's team access if
 * `userId` left team `teamId`: `teamId` participates, `userId` is the
 * accountable owner and not the workspace `owner`, and `userId` belongs to no
 * other participating team. Selects `"project"."id"` and `"project"."name"`;
 * bind `projectsLosingOwnerTeamParams(teamId, userId)`. Every column is
 * qualified, so the query also runs nested inside `UPDATE "team" … WHERE`.
 */
export const PROJECTS_LOSING_OWNER_TEAM_SQL = `SELECT "project"."id", "project"."name" FROM "project"
  INNER JOIN "project_team" AS "removed_team"
    ON "removed_team"."project_id" = "project"."id" AND "removed_team"."team_id" = ?
  WHERE "project"."owner_user_id" = ?
    AND "project"."lifecycle" NOT IN ('completed', 'canceled')
    AND NOT EXISTS (SELECT 1 FROM "member" AS "workspace_owner"
      WHERE "workspace_owner"."user_id" = "project"."owner_user_id" AND "workspace_owner"."role" = 'owner')
    AND NOT EXISTS (SELECT 1 FROM "project_team" AS "other_team"
      INNER JOIN "team_membership" AS "owner_membership"
        ON "owner_membership"."team_id" = "other_team"."team_id"
      WHERE "other_team"."project_id" = "project"."id"
        AND "other_team"."team_id" <> ?
        AND "owner_membership"."user_id" = "project"."owner_user_id")`;

export function projectsLosingOwnerTeamParams(teamId: string, userId: string): string[] {
  return [teamId, userId, teamId];
}

/**
 * Renders one condition for the root `WHERE` and for the read-only re-check.
 * `actorId` is the guard's identity and `rootId` the updated row's id; neither
 * is a caller-chosen condition field. A root-row kind without `rootId` throws.
 */
export function renderGuardedRootCondition(
  condition: GuardedRootCondition,
  actorId: string,
  rootId?: string,
): RenderedRootCondition {
  if (ROOT_ROW_CONDITION_KINDS.includes(condition.kind) && !isBoundedIdentifier(rootId)) {
    throw new TypeError(`root condition ${condition.kind} needs the updated row id`);
  }
  const rowId = rootId ?? "";
  switch (condition.kind) {
    case "actor_in_teams": {
      const teamIdsJson = JSON.stringify(condition.teamIds);
      // A listed value that is not a JSON string (e.g. `null`) counts as a
      // missing team, so it can never make `NOT IN` unknown and the list true.
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" WHERE "user_id" = ? AND "role" = 'owner' AND "status" = 'active')
          OR NOT EXISTS (SELECT 1 FROM json_each(?) AS "wanted"
            WHERE "wanted"."type" IS NOT 'text'
              OR "wanted"."value" NOT IN (SELECT "team_id" FROM "team_membership" WHERE "user_id" = ?)))`,
        params: [actorId, teamIdsJson, actorId],
      };
    }
    case "eligible_project_owner":
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "candidate"
          WHERE "candidate"."user_id" = ? AND "candidate"."status" = 'active'
            AND ("candidate"."role" = 'owner'
              OR ("candidate"."role" IN ('director', 'cto')
                AND EXISTS (SELECT 1 FROM "team_membership"
                  WHERE "team_membership"."user_id" = "candidate"."user_id"
                    AND "team_membership"."team_id" IN (SELECT "value" FROM json_each(?)))))))`,
        params: [condition.userId, JSON.stringify(condition.teamIds)],
      };
    case "active_member":
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "added"
          WHERE "added"."user_id" = ? AND "added"."status" = 'active'))`,
        params: [condition.userId],
      };
    case "team_has_member":
      return {
        sql: `(EXISTS (SELECT 1 FROM "team_membership" AS "current_membership"
          WHERE "current_membership"."team_id" = ? AND "current_membership"."user_id" = ?))`,
        params: [rowId, condition.userId],
      };
    case "keeps_project_owners_in_teams":
      return {
        sql: `(NOT EXISTS (${PROJECTS_LOSING_OWNER_TEAM_SQL}))`,
        params: projectsLosingOwnerTeamParams(rowId, condition.userId),
      };
    case "eligible_project_owner_of_row":
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "candidate"
          WHERE "candidate"."user_id" = ? AND "candidate"."status" = 'active'
            AND ("candidate"."role" = 'owner'
              OR ("candidate"."role" IN ('director', 'cto')
                AND EXISTS (SELECT 1 FROM "team_membership" AS "candidate_team"
                  INNER JOIN "project_team" AS "row_team"
                    ON "row_team"."team_id" = "candidate_team"."team_id"
                  WHERE "candidate_team"."user_id" = "candidate"."user_id"
                    AND "row_team"."project_id" = ?)))))`,
        params: [condition.userId, rowId],
      };
    case "owns_only_listed_projects":
      // A listed value that is not a JSON string never matches a project id,
      // so it can never make `NOT IN` unknown and hide an owned project.
      return {
        sql: `(NOT EXISTS (SELECT 1 FROM "project" AS "owned_project"
          WHERE "owned_project"."owner_user_id" IN (SELECT "owner_member"."user_id" FROM "member" AS "owner_member"
              WHERE "owner_member"."id" = ?)
            AND "owned_project"."lifecycle" NOT IN ('completed', 'canceled')
            AND "owned_project"."id" NOT IN (SELECT "listed"."value" FROM json_each(?) AS "listed"
              WHERE "listed"."type" = 'text')))`,
        params: [rowId, JSON.stringify(condition.projectIds)],
      };
    default:
      throw new TypeError(`unknown root condition ${String((condition as { kind: unknown }).kind)}`);
  }
}
