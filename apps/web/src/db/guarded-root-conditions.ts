import {
  MAX_CHILD_STATEMENTS,
  MAX_IDENTIFIER_LENGTH,
  isPlainRecord,
  type GuardedFieldError,
  type GuardedResourceTable,
} from "./guarded-columns";

// Allowlisted root conditions of a guarded create (TASK-036, reopened for
// TASK-039). A caller names a condition kind and passes typed values; the
// guard renders the SQL, ANDs it into the root `INSERT … SELECT … WHERE` and
// binds every value. A list of ids travels as one JSON-array parameter read
// through `json_each(?)`, so a condition adds at most three bound parameters
// whatever the list length. A false condition makes the root write nothing,
// so the gated children, audit, receipt and outbox write nothing either.

/** Canonical evaluation order: authority (`actor_in_teams`) before input (`eligible_project_owner`). */
export const GUARDED_ROOT_CONDITION_KINDS = ["actor_in_teams", "eligible_project_owner"] as const;
export type GuardedRootConditionKind = (typeof GUARDED_ROOT_CONDITION_KINDS)[number];

export type GuardedRootCondition =
  /** The acting user is an active `owner`, or belongs to every listed team. */
  | { kind: "actor_in_teams"; teamIds: readonly string[] }
  /**
   * `userId` has an active `member` row and is the `owner`, or a Director/CTO
   * who belongs to at least one listed team (TASK-050 accountable-owner rule).
   */
  | { kind: "eligible_project_owner"; userId: string; teamIds: readonly string[] };

/** Resource tables whose create may carry each condition. */
const ROOT_CONDITION_TABLES: Readonly<Record<GuardedRootConditionKind, readonly GuardedResourceTable[]>> = {
  actor_in_teams: ["project"],
  eligible_project_owner: ["project"],
};

const ROOT_CONDITION_KEYS: Readonly<Record<GuardedRootConditionKind, readonly string[]>> = {
  actor_in_teams: ["kind", "teamIds"],
  eligible_project_owner: ["kind", "userId", "teamIds"],
};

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
 * Checks `conditions` for a create on `table`: an array of known, allowlisted
 * kinds, each at most once, with exactly its own typed fields. `table`
 * `undefined` skips only the per-table allowlist, for the read-only re-check
 * (`readGuardedMutationState`), which has no create table.
 */
export function validateGuardedRootConditions(
  table: GuardedResourceTable | undefined,
  conditions: unknown,
  path = "rootConditions",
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
    if (table !== undefined && !ROOT_CONDITION_TABLES[kind].includes(table)) {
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
    if (kind === "eligible_project_owner" && !isBoundedIdentifier(condition.userId)) {
      errors.push({
        field: `${at}.userId`,
        message: `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`,
      });
    }
    errors.push(...validateTeamIds(condition.teamIds, `${at}.teamIds`));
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
 * Renders one condition for the root `WHERE` and for the read-only re-check.
 * `actorId` is the guard's identity, never a caller-chosen condition field.
 */
export function renderGuardedRootCondition(
  condition: GuardedRootCondition,
  actorId: string,
): RenderedRootCondition {
  const teamIdsJson = JSON.stringify(condition.teamIds);
  switch (condition.kind) {
    case "actor_in_teams":
      // A listed value that is not a JSON string (e.g. `null`) counts as a
      // missing team, so it can never make `NOT IN` unknown and the list true.
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" WHERE "user_id" = ? AND "role" = 'owner' AND "status" = 'active')
          OR NOT EXISTS (SELECT 1 FROM json_each(?) AS "wanted"
            WHERE "wanted"."type" IS NOT 'text'
              OR "wanted"."value" NOT IN (SELECT "team_id" FROM "team_membership" WHERE "user_id" = ?)))`,
        params: [actorId, teamIdsJson, actorId],
      };
    case "eligible_project_owner":
      return {
        sql: `(EXISTS (SELECT 1 FROM "member" AS "candidate"
          WHERE "candidate"."user_id" = ? AND "candidate"."status" = 'active'
            AND ("candidate"."role" = 'owner'
              OR ("candidate"."role" IN ('director', 'cto')
                AND EXISTS (SELECT 1 FROM "team_membership"
                  WHERE "team_membership"."user_id" = "candidate"."user_id"
                    AND "team_membership"."team_id" IN (SELECT "value" FROM json_each(?)))))))`,
        params: [condition.userId, teamIdsJson],
      };
    default:
      throw new TypeError(`unknown root condition ${String((condition as { kind: unknown }).kind)}`);
  }
}
