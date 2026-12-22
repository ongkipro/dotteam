import {
  PROJECT_HEALTH_LABELS,
  ROLE_LABELS,
  computeProjectHealth,
  epochMsToInstant,
  instantToEpochMs,
  resolveEffectiveHealth,
  type Blocker,
  type HealthMilestone,
  type HealthTask,
  type ProjectLifecycle,
} from "@dotteam/shared";
import {
  PROJECT_HEALTH_UNKNOWN_LABEL,
  PROJECT_SUMMARY_TIME_ZONE,
  type HealthOverrideView,
  type ProjectHealthView,
} from "@dotteam/shared/contracts/projects";

// Live deterministic WIB project health (DEC-022, `B03-L2-07`, AC-05, AC-15):
// `computeProjectHealth` over the project's milestones, linked tasks, open
// blockers and update cadence, read on the same request. The pure function
// returns `on_track` on empty input, so this wrapper reports an honest
// `Unknown` for a `draft` with no counted milestone and no open blocker, and
// no live health at all for a `completed` or `canceled` project. An
// unexpired 7-day override replaces the displayed health but the computed
// base health is always returned beside it with the override's attribution.

export const UNKNOWN_HEALTH_REASON = "No milestone or open blocker to compute health from yet.";

export interface ProjectHealthInputs {
  lifecycle: ProjectLifecycle;
  milestones: readonly HealthMilestone[];
  tasks: readonly HealthTask[];
  /** Open (unresolved) blockers of the project's tasks. */
  openBlockers: readonly Blocker[];
  updateCadenceDays: number;
  /** Latest posted update, latest activation or creation, whichever is latest; for an `active` project. */
  lastUpdateAt: string;
  /** The latest override, or `null`; an expired one is ignored here as well as in SQL. */
  override: HealthOverrideView | null;
}

/** The health view of one project at `nowMs`. */
export function buildProjectHealthView(inputs: ProjectHealthInputs, nowMs: number): ProjectHealthView {
  const now = epochMsToInstant(nowMs);
  const base = { computedAt: now, timeZone: PROJECT_SUMMARY_TIME_ZONE } as const;
  // The same expiry rule as `resolveEffectiveHealth`, applied once for both branches.
  const activeOverride =
    inputs.override !== null && nowMs < instantToEpochMs(inputs.override.expiresAt) ? inputs.override : null;
  if (inputs.lifecycle === "completed" || inputs.lifecycle === "canceled") {
    return { ...base, basis: "closed", effective: null, label: null, computed: null, override: null };
  }
  const countedMilestones = inputs.milestones.filter((milestone) => milestone.state !== "excluded");
  if (inputs.lifecycle === "draft" && countedMilestones.length === 0 && inputs.openBlockers.length === 0) {
    const computed = { health: "unknown", label: PROJECT_HEALTH_UNKNOWN_LABEL, reason: UNKNOWN_HEALTH_REASON } as const;
    if (activeOverride === null) {
      return { ...base, basis: "unknown", effective: "unknown", label: PROJECT_HEALTH_UNKNOWN_LABEL, computed, override: null };
    }
    return {
      ...base,
      basis: "unknown",
      effective: activeOverride.health,
      label: `${PROJECT_HEALTH_LABELS[activeOverride.health]} · Manual override by ${ROLE_LABELS[activeOverride.actorRole]} (computed: ${PROJECT_HEALTH_UNKNOWN_LABEL})`,
      computed,
      override: activeOverride,
    };
  }
  const computedHealth = computeProjectHealth({
    now,
    milestones: inputs.milestones,
    tasks: inputs.tasks,
    blockers: inputs.openBlockers,
    // Only an `active` project is expected to post updates on its cadence.
    update_cadence:
      inputs.lifecycle === "active"
        ? { cadence_days: inputs.updateCadenceDays, last_update_at: inputs.lastUpdateAt }
        : null,
  });
  const override = activeOverride;
  const effective = resolveEffectiveHealth(
    computedHealth,
    override === null
      ? null
      : {
          health: override.health,
          reason: override.reason,
          actor_id: override.actor.id,
          actor_role: override.actorRole,
          recorded_at: override.recordedAt,
          expires_at: override.expiresAt,
        },
    now,
  );
  return {
    ...base,
    basis: "live",
    effective: effective.health,
    label: effective.label,
    computed: {
      health: computedHealth.health,
      label: PROJECT_HEALTH_LABELS[computedHealth.health],
      reason: computedHealth.reason,
    },
    override: effective.override === null ? null : override,
  };
}
