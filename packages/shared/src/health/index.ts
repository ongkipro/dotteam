import { forbidden, isNonEmptyReason, ok, validationFailed, type DomainResult } from "../result/index";
import { isLeader, ROLE_LABELS, type Actor, type OrgRole } from "../roles/index";
import { isBlockerOpen, isRequiredBlocker, type Blocker, type TaskStatus } from "../task-status/index";
import {
  addDays,
  calendarDaysBetween,
  hoursBetween,
  instantToEpochMs,
  toWibCalendarDate,
  type CalendarDate,
  type Instant,
} from "../time/index";

// Deterministic project health in Asia/Jakarta WIB (DEC-022). Health is
// independent of completion percentage and lifecycle.

export type ProjectHealth = "on_track" | "at_risk" | "off_track";

export const PROJECT_HEALTH_LABELS: Readonly<Record<ProjectHealth, string>> = {
  on_track: "On track",
  at_risk: "At risk",
  off_track: "Off track",
};

export const REQUIRED_BLOCKER_AT_RISK_HOURS = 48;
export const CRITICAL_BLOCKER_OFF_TRACK_HOURS = 120;
export const MILESTONE_DUE_SOON_DAYS = 2;
export const HEALTH_OVERRIDE_DAYS = 7;

export interface HealthMilestone {
  readonly id: string;
  readonly name: string;
  /** Only `active` milestones count; verified or excluded ones do not. */
  readonly state: "active" | "verified" | "excluded";
  readonly target_date: CalendarDate;
}

export interface HealthTask {
  readonly milestone_id: string | null;
  readonly required: boolean;
  readonly status: TaskStatus;
}

export interface UpdateCadence {
  readonly cadence_days: number;
  /** Last project update, or project activation when no update exists yet. */
  readonly last_update_at: Instant;
}

export interface ProjectHealthInput {
  readonly now: Instant;
  readonly milestones: readonly HealthMilestone[];
  readonly tasks: readonly HealthTask[];
  readonly blockers: readonly Blocker[];
  /** `null` when the project has no expected update cadence. */
  readonly update_cadence: UpdateCadence | null;
}

export interface ComputedHealth {
  readonly health: ProjectHealth;
  /** One-line factual reason, always present. */
  readonly reason: string;
}

function formatDays(days: number): string {
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** Locale-independent ordering so the chosen reason is deterministic. */
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const TASK_REVIEW_OR_DONE: readonly TaskStatus[] = ["in_review", "done"];

export function computeProjectHealth(input: ProjectHealthInput): ComputedHealth {
  const today = toWibCalendarDate(input.now);
  const active = input.milestones
    .filter((m) => m.state === "active")
    .slice()
    .sort((a, b) => compareCodeUnits(a.target_date, b.target_date) || compareCodeUnits(a.id, b.id));
  const openRequired = input.blockers
    .filter((b) => isBlockerOpen(b) && isRequiredBlocker(b))
    .map((b) => ({ blocker: b, hours: hoursBetween(b.opened_at, input.now) }))
    .sort((a, b) => b.hours - a.hours || compareCodeUnits(a.blocker.id, b.blocker.id));

  // Off track: an active milestone overdue >= 1 WIB calendar day.
  for (const milestone of active) {
    const overdue = calendarDaysBetween(milestone.target_date, today);
    if (overdue >= 1) {
      return {
        health: "off_track",
        reason: `Milestone "${milestone.name}" is ${formatDays(overdue)} past its target date ${milestone.target_date} (WIB).`,
      };
    }
  }
  // Off track: a critical blocker open more than 120 hours.
  const critical = openRequired.find((b) => b.blocker.critical && b.hours > CRITICAL_BLOCKER_OFF_TRACK_HOURS);
  if (critical) {
    return {
      health: "off_track",
      reason: `Critical blocker open more than ${CRITICAL_BLOCKER_OFF_TRACK_HOURS} hours (since ${critical.blocker.opened_at}).`,
    };
  }
  // At risk: a required blocker open more than 48 hours.
  const stale = openRequired.find((b) => b.hours > REQUIRED_BLOCKER_AT_RISK_HOURS);
  if (stale) {
    return {
      health: "at_risk",
      reason: `Required blocker open more than ${REQUIRED_BLOCKER_AT_RISK_HOURS} hours (since ${stale.blocker.opened_at}).`,
    };
  }
  // At risk: an active milestone due within <= 2 calendar days with required work not yet In review or Done.
  for (const milestone of active) {
    const daysLeft = calendarDaysBetween(today, milestone.target_date);
    if (daysLeft > MILESTONE_DUE_SOON_DAYS) continue;
    const pending = input.tasks.filter(
      (t) =>
        t.milestone_id === milestone.id &&
        t.required &&
        t.status !== "canceled" &&
        !TASK_REVIEW_OR_DONE.includes(t.status),
    ).length;
    if (pending > 0) {
      return {
        health: "at_risk",
        reason: `Milestone "${milestone.name}" is due in ${formatDays(daysLeft)} with ${pending} required task${pending === 1 ? "" : "s"} not yet In review or Done.`,
      };
    }
  }
  // At risk: expected update cadence overdue (> cadence_days WIB calendar days).
  if (input.update_cadence) {
    const since = calendarDaysBetween(toWibCalendarDate(input.update_cadence.last_update_at), today);
    if (since > input.update_cadence.cadence_days) {
      return {
        health: "at_risk",
        reason: `Project update overdue: last update ${formatDays(since)} ago (expected every ${formatDays(input.update_cadence.cadence_days)}).`,
      };
    }
  }
  return {
    health: "on_track",
    reason: "No overdue active milestones and no required blocker open more than 48 hours.",
  };
}

export interface HealthOverride {
  readonly health: ProjectHealth;
  readonly reason: string;
  readonly actor_id: string;
  readonly actor_role: OrgRole;
  readonly recorded_at: Instant;
  readonly expires_at: Instant;
}

/**
 * Records (or renews) a contextual override. `Staff` is denied; `Director`,
 * `CTO` and `owner` need a non-empty audited reason. Expires after 7 days.
 */
export function recordHealthOverride(
  actor: Actor,
  request: { readonly health: ProjectHealth; readonly reason: string; readonly now: Instant },
): DomainResult<HealthOverride> {
  if (!isLeader(actor)) {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot override project health.`);
  }
  if (!isNonEmptyReason(request.reason)) {
    return validationFailed("A health override requires a non-empty audited reason.");
  }
  return ok({
    health: request.health,
    reason: request.reason.trim(),
    actor_id: actor.id,
    actor_role: actor.role,
    recorded_at: request.now,
    expires_at: addDays(request.now, HEALTH_OVERRIDE_DAYS),
  });
}

export interface EffectiveHealth {
  readonly health: ProjectHealth;
  /** The computed base health is always preserved and displayed. */
  readonly computed: ComputedHealth;
  readonly override: HealthOverride | null;
  readonly label: string;
}

export function resolveEffectiveHealth(
  computed: ComputedHealth,
  override: HealthOverride | null,
  now: Instant,
): EffectiveHealth {
  const active = override !== null && instantToEpochMs(now) < instantToEpochMs(override.expires_at);
  if (!active) {
    return { health: computed.health, computed, override: null, label: PROJECT_HEALTH_LABELS[computed.health] };
  }
  return {
    health: override.health,
    computed,
    override,
    label: `${PROJECT_HEALTH_LABELS[override.health]} · Manual override by ${ROLE_LABELS[override.actor_role]} (computed: ${PROJECT_HEALTH_LABELS[computed.health]})`,
  };
}
