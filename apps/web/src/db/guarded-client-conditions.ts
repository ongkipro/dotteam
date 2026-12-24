import { isPlainRecord, type GuardedFieldError } from "./guarded-columns";

// TASK-097 publish source signature (`B04-L1-06`, AC-CJ-03, AC-INT-04). A
// publish is checked against the state its preview read: `project.version`
// (lifecycle events, health overrides and baselines are `project` children),
// the current baseline version, and `count` + `sum(version)` of the project's
// `milestone` (its `milestone_task` links are milestone children),
// `project_period_kpi`, `task`, `blocker` and `project_update` rows. Every
// counted table is a guarded root that is never deleted and whose `version`
// only grows, so an insert raises the count and an update raises the sum.
// The preview reads the signature with `readClientSourceSignature()`; the
// `client_sources_unchanged` condition renders the same per-field SQL inside
// the publish UPDATE, binding one parameter per field plus the project
// anchor (well under the D1 100-bound-parameter limit).

/** Fields of a source signature, in SQL bind order. */
export const CLIENT_SOURCE_SIGNATURE_FIELDS = [
  "projectVersion",
  "baselineVersion",
  "milestoneCount",
  "milestoneVersionSum",
  "periodKpiCount",
  "periodKpiVersionSum",
  "taskCount",
  "taskVersionSum",
  "blockerCount",
  "blockerVersionSum",
  "updateCount",
  "updateVersionSum",
] as const;
export type ClientSourceSignatureField = (typeof CLIENT_SOURCE_SIGNATURE_FIELDS)[number];

/** Non-negative safe integers; `baselineVersion` is 0 while the project has no baseline. */
export type ClientSourceSignature = Readonly<Record<ClientSourceSignatureField, number>>;

/** The project row every signature field reads. */
const SIGNATURE_PROJECT = `"signature_project"`;

function countOf(table: string): string {
  return `(SELECT COUNT(*) FROM "${table}" AS "signature_${table}" WHERE "signature_${table}"."project_id" = ${SIGNATURE_PROJECT}."id")`;
}

function versionSumOf(table: string): string {
  return `(SELECT COALESCE(SUM("signature_${table}"."version"), 0) FROM "${table}" AS "signature_${table}" WHERE "signature_${table}"."project_id" = ${SIGNATURE_PROJECT}."id")`;
}

/** One scalar SQL expression per field over the project row `"signature_project"`; fixed text, binds nothing. */
const SIGNATURE_FIELD_SQL: Readonly<Record<ClientSourceSignatureField, string>> = {
  projectVersion: `${SIGNATURE_PROJECT}."version"`,
  baselineVersion: `(SELECT COALESCE(MAX("signature_baseline"."baseline_version"), 0) FROM "project_baseline" AS "signature_baseline" WHERE "signature_baseline"."project_id" = ${SIGNATURE_PROJECT}."id")`,
  milestoneCount: countOf("milestone"),
  milestoneVersionSum: versionSumOf("milestone"),
  periodKpiCount: countOf("project_period_kpi"),
  periodKpiVersionSum: versionSumOf("project_period_kpi"),
  taskCount: countOf("task"),
  taskVersionSum: versionSumOf("task"),
  blockerCount: countOf("blocker"),
  blockerVersionSum: versionSumOf("blocker"),
  updateCount: countOf("project_update"),
  updateVersionSum: versionSumOf("project_update"),
};

/** Field errors of a `client_sources_unchanged.signature` value: exactly the fields, each a safe integer >= 0. */
export function validateClientSourceSignature(value: unknown, field: string): GuardedFieldError[] {
  const invalid = [
    {
      field,
      message: `must have exactly ${CLIENT_SOURCE_SIGNATURE_FIELDS.join(", ")} as non-negative integers`,
    },
  ];
  if (!isPlainRecord(value)) {
    return invalid;
  }
  const keys = Object.keys(value);
  const exact =
    keys.length === CLIENT_SOURCE_SIGNATURE_FIELDS.length &&
    CLIENT_SOURCE_SIGNATURE_FIELDS.every((name) => {
      const entry = value[name];
      return typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0;
    });
  return exact ? [] : invalid;
}

/**
 * `client_sources_unchanged`: the project `project.sql` (an anchor that binds
 * `project.params`) exists and every signature field still equals the given
 * value. Each value is bound as decimal text and cast, so it compares as an
 * integer with the counts and sums. Binds the anchor, then one value per field.
 */
export function clientSourcesUnchangedSql(
  project: { sql: string; params: readonly (string | null)[] },
  signature: ClientSourceSignature,
): { sql: string; params: (string | null)[] } {
  return {
    sql: `(EXISTS (SELECT 1 FROM "project" AS ${SIGNATURE_PROJECT}
      WHERE ${SIGNATURE_PROJECT}."id" = ${project.sql}${CLIENT_SOURCE_SIGNATURE_FIELDS.map(
        (name) => `
        AND ${SIGNATURE_FIELD_SQL[name]} = CAST(? AS INTEGER)`,
      ).join("")}))`,
    params: [...project.params, ...CLIENT_SOURCE_SIGNATURE_FIELDS.map((name) => String(signature[name]))],
  };
}

/** The signature `SELECT` for one project, for a caller's own `db.batch()`; one row, or none for an absent project. */
export function clientSourceSignatureQuery(projectId: string): { sql: string; params: [string] } {
  return {
    sql: `SELECT ${CLIENT_SOURCE_SIGNATURE_FIELDS.map((name) => `${SIGNATURE_FIELD_SQL[name]} AS "${name}"`).join(",\n  ")}
FROM "project" AS ${SIGNATURE_PROJECT} WHERE ${SIGNATURE_PROJECT}."id" = ?`,
    params: [projectId],
  };
}

/** A signature row of `clientSourceSignatureQuery`, or `null` for no row. */
export function toClientSourceSignature(row: Record<string, unknown> | null | undefined): ClientSourceSignature | null {
  if (row === null || row === undefined) {
    return null;
  }
  const signature = Object.fromEntries(CLIENT_SOURCE_SIGNATURE_FIELDS.map((name) => [name, row[name]]));
  return validateClientSourceSignature(signature, "signature").length === 0
    ? (signature as ClientSourceSignature)
    : null;
}

/** Reads the current source signature of `projectId` (the preview side of `client_sources_unchanged`). */
export async function readClientSourceSignature(d1: D1Database, projectId: string): Promise<ClientSourceSignature | null> {
  const query = clientSourceSignatureQuery(projectId);
  return toClientSourceSignature(await d1.prepare(query.sql).bind(...query.params).first());
}
