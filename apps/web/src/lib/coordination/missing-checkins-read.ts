import type { OrgRole } from "@dotteam/shared";
import {
  COORDINATION_TIME_ZONE,
  MISSING_CHECKINS_DISCLAIMER,
  MISSING_CHECKINS_MAX,
  isoWeekdayOf,
  type MissingCheckins,
} from "@dotteam/shared/contracts/coordination";
import { epochMsToInstant, toWibCalendarDate, wibStartOfDay, addCalendarDays, type CalendarDate } from "@dotteam/shared";
import { sql, type SQL } from "drizzle-orm";
import type { ActorScope } from "../permissions/actor-scope";
import { readScopedRows } from "./scoped-statements";

// Missing check-ins (TASK-084, `domain.weekly-summary`, `B03-L2-11`,
// `B02-L2-20`, AC-15): the active non-`owner` members in the reader's scope
// who have no `daily_checkin` row for a WIB workday. Scope: the `owner` reads
// every such member; a Director or CTO reads the members of the teams they
// belong to now; `Staff` is refused (403) before any read, and the statement
// itself re-reads the reader's status and role, so a reader suspended or
// demoted after the scope load reads nobody. A member counts for a date only
// when their `member` row existed before that WIB day ended. Every response
// carries the "Coordination check only — not an employee performance metric"
// disclaimer: this is a coordination nudge, never a performance measure.

/** Roles that may read missing check-ins. */
const MISSING_CHECKINS_ROLES = ["owner", "director", "cto"] as const;

export type MissingCheckinsOutcome =
  | { ok: true; missingCheckins: MissingCheckins }
  | { ok: false; code: "FORBIDDEN" }
  /** The date lies after today (WIB): nobody could have checked in yet. */
  | { ok: false; code: "FUTURE_DATE" };

/** `date` itself on Monday–Friday, else the Friday before it. */
function latestWorkdayOnOrBefore(date: CalendarDate): CalendarDate {
  const weekday = isoWeekdayOf(date);
  return weekday <= 5 ? date : addCalendarDays(date, 5 - weekday);
}

export function canReadMissingCheckins(scope: ActorScope): boolean {
  return (MISSING_CHECKINS_ROLES as readonly string[]).includes(scope.role);
}

/** One row per missing member, or a single row with `user_id` NULL when nobody is missing. */
interface MissingMemberRow {
  total: number;
  submitted_total: number | null;
  user_id: string | null;
  name: string | null;
  role: OrgRole | null;
  teams_json: string | null;
}

/**
 * Members `reader` may check: an active leader re-read in this statement; the
 * `owner` sees every member, a Director or CTO the members of a team they share.
 */
function readerScopeCondition(readerId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM "member" AS "reader"
    WHERE "reader"."user_id" = ${readerId} AND "reader"."status" = 'active'
      AND ("reader"."role" = 'owner'
        OR ("reader"."role" IN ('director', 'cto') AND EXISTS (
          SELECT 1 FROM "team_membership" AS "reader_team"
          INNER JOIN "team_membership" AS "member_team" ON "member_team"."team_id" = "reader_team"."team_id"
          WHERE "reader_team"."user_id" = "reader"."user_id" AND "member_team"."user_id" = "member"."user_id"))))`;
}

/**
 * Teams of the member shown to the reader: every team for the `owner`, the
 * shared teams for a Director or CTO.
 */
function visibleTeamsJson(scope: ActorScope): SQL {
  const readerTeam =
    scope.role === "owner"
      ? sql``
      : sql` AND EXISTS (SELECT 1 FROM "team_membership" AS "reader_team" WHERE "reader_team"."team_id" = "listed_team"."id" AND "reader_team"."user_id" = ${scope.userId})`;
  // One correlated subquery (no derived table), so `"member"` resolves without query flattening.
  return sql`(SELECT json_group_array(json_object('id', "listed_team"."id", 'name', "listed_team"."name"))
    FROM "team_membership" AS "listed_membership"
    INNER JOIN "team" AS "listed_team" ON "listed_team"."id" = "listed_membership"."team_id"
    WHERE "listed_membership"."user_id" = "member"."user_id"${readerTeam})`;
}

/** Missing check-ins for `date` (default: today WIB, or the Friday before on a weekend) under `scope`. */
export async function readMissingCheckins(
  d1: D1Database,
  scope: ActorScope,
  requestedDate: CalendarDate | undefined,
  nowMs: number = Date.now(),
): Promise<MissingCheckinsOutcome> {
  if (!canReadMissingCheckins(scope)) {
    return { ok: false, code: "FORBIDDEN" };
  }
  const computedAt = epochMsToInstant(nowMs);
  const today = toWibCalendarDate(computedAt);
  const date = requestedDate ?? latestWorkdayOnOrBefore(today);
  if (date > today) {
    return { ok: false, code: "FUTURE_DATE" };
  }
  const dayEnd = wibStartOfDay(addCalendarDays(date, 1));
  // The totals row always exists, so the counts survive when nobody is missing.
  const [rows] = await readScopedRows<[MissingMemberRow[]]>(d1, [
    sql`WITH "scoped_member" AS (
      SELECT "member"."user_id" AS "user_id", "user"."name" AS "name", "member"."role" AS "role",
        EXISTS (SELECT 1 FROM "daily_checkin" WHERE "daily_checkin"."user_id" = "member"."user_id" AND "daily_checkin"."wib_date" = ${date}) AS "submitted",
        ${visibleTeamsJson(scope)} AS "teams_json"
      FROM "member"
      INNER JOIN "user" ON "user"."id" = "member"."user_id"
      WHERE "member"."status" = 'active' AND "member"."role" <> 'owner' AND "member"."created_at" < ${dayEnd}
        AND ${readerScopeCondition(scope.userId)})
    SELECT "totals"."total" AS "total", "totals"."submitted_total" AS "submitted_total",
      "missing"."user_id" AS "user_id", "missing"."name" AS "name", "missing"."role" AS "role", "missing"."teams_json" AS "teams_json"
    FROM (SELECT COUNT(*) AS "total", SUM("submitted") AS "submitted_total" FROM "scoped_member") AS "totals"
    LEFT JOIN "scoped_member" AS "missing" ON "missing"."submitted" = 0
    ORDER BY "missing"."name" ASC, "missing"."user_id" ASC
    LIMIT ${MISSING_CHECKINS_MAX + 1}`,
  ]);
  const first = rows[0];
  const items = rows.flatMap((row) =>
    row.user_id === null || row.name === null || row.role === null || row.teams_json === null
      ? []
      : [{ user: { id: row.user_id, name: row.name }, role: row.role, teams: parseTeams(row.teams_json) }],
  );
  return {
    ok: true,
    missingCheckins: {
      date,
      timeZone: COORDINATION_TIME_ZONE,
      computedAt,
      disclaimer: MISSING_CHECKINS_DISCLAIMER,
      scopedMemberCount: Number(first?.total ?? 0),
      submittedCount: Number(first?.submitted_total ?? 0),
      items: items.slice(0, MISSING_CHECKINS_MAX),
      truncated: items.length > MISSING_CHECKINS_MAX,
    },
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Team references ordered by name, then id. */
function parseTeams(json: string): { id: string; name: string }[] {
  return (JSON.parse(json) as { id: string; name: string }[])
    .map(({ id, name }) => ({ id, name }))
    .sort((left, right) => (left.name === right.name ? compareText(left.id, right.id) : compareText(left.name, right.name)));
}
