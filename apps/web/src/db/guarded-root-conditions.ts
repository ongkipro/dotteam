import {
  MAX_CHILD_STATEMENTS,
  MAX_IDENTIFIER_LENGTH,
  isPlainRecord,
  type GuardedFieldError,
  type GuardedResourceTable,
} from "./guarded-columns";

// Allowlisted root conditions of a guarded create or single update (TASK-036,
// reopened for TASK-039 creates and TASK-040 team updates). A caller names a
// condition kind and passes typed values; the guard renders the SQL, ANDs it
// into the root `INSERT … SELECT … WHERE` or `UPDATE … WHERE` and binds every
// value. A list of ids travels as one JSON-array parameter read through
// `json_each(?)`, so a condition adds at most three bound parameters whatever
// the list length. An update condition about the root row gets that row's id
// from the guard, never from a caller field. A false condition makes the root
// write nothing, so the gated children, audit, receipt and outbox write
// nothing either.

/**
 * Canonical evaluation order: authority (`actor_in_teams`) before input
 * (`eligible_project_owner`, `active_member`, `team_has_member`), and the
 * project-owner consequence (`keeps_project_owners_in_teams`) last.
 */
export const GUARDED_ROOT_CONDITION_KINDS = [
  "actor_in_teams",
  "eligible_project_owner",
  "active_member",
  "team_has_member",
  "keeps_project_owners_in_teams",
] as const;
export type GuardedRootConditionKind = (typeof GUARDED_ROOT_CONDITION_KINDS)[number];

/** Which guarded write a condition gates. */
export type GuardedRootConditionShape = "create" | "update";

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
  | { kind: "keeps_project_owners_in_teams"; userId: string };

/** The write shape and resource tables that may carry each condition. */
const ROOT_CONDITION_TARGETS: Readonly<
  Record<GuardedRootConditionKind, { shape: GuardedRootConditionShape; tables: readonly GuardedResourceTable[] }>
> = {
  actor_in_teams: { shape: "create", tables: ["project"] },
  eligible_project_owner: { shape: "create", tables: ["project"] },
  active_member: { shape: "update", tables: ["team"] },
  team_has_member: { shape: "update", tables: ["team"] },
  keeps_project_owners_in_teams: { shape: "update", tables: ["team"] },
};

const ROOT_CONDITION_KEYS: Readonly<Record<GuardedRootConditionKind, readonly string[]>> = {
  actor_in_teams: ["kind", "teamIds"],
  eligible_project_owner: ["kind", "userId", "teamIds"],
  active_member: ["kind", "userId"],
  team_has_member: ["kind", "userId"],
  keeps_project_owners_in_teams: ["kind", "userId"],
};

/** Kinds rendered against the updated root row's id. */
const ROOT_ROW_CONDITION_KINDS: readonly GuardedRootConditionKind[] = [
  "team_has_member",
  "keeps_project_owners_in_teams",
];

/** Upper bound of ids in one condition list; the same budget as child statements. */
export const MAX_ROOT_CONDITION_TEAM_IDS = MAX_CHILD_STATEMENTS;

export function isGuardedRootConditionKind(value: unknown): value is GuardedRootConditionKind {
  return (GUARDED_ROOT_CONDITION_KINDS as readonly unknown[]).includes(value);
}

function isBoundedIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH;
}

function validateTeamIds(value: unknown, field: string): GuardedFieldError[] {
  const invalid = [
    {
      field,
      message: `must list 1-${MAX_ROOT_CONDITION_TEAM_IDS} ids of at most ${MAX_IDENTIFIER_LENGTH} characters`,
    },
  ];
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ROOT_CONDITION_TEAM_IDS) {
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
    if (table !== undefined && (target.shape !== shape || !target.tables.includes(table))) {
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
      errors.push(...validateTeamIds(condition.teamIds, `${at}.teamIds`));
    }
  }
  return errors;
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
    default:
      throw new TypeError(`unknown root condition ${String((condition as { kind: unknown }).kind)}`);
  }
}
