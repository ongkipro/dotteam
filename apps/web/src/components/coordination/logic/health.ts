import { PROJECT_HEALTH_LABELS, ROLE_LABELS } from "@dotteam/shared";
import type { ProjectHealthState, ProjectHealthView } from "@dotteam/shared/contracts/projects";

// Display model of live project health (`ui.coordination-kit`, TASK-086,
// DEC-022, `B03-L2-07`). The server computes health; this only words it.
// Under an active 7-day override the computed base health and its reason stay
// visible beside the `Manual override by <Role> (computed: <Base>)`
// attribution and the WIB expiry.

export const CLOSED_HEALTH_LABEL = "No live health";
export const CLOSED_HEALTH_REASON = "Completed and canceled projects have no live health.";

/** A displayed health value, or `closed` for a completed or canceled project. */
export type HealthDisplayState = ProjectHealthState | "closed";

export interface HealthOverrideDisplay {
  /** `Manual override by CTO (computed: At risk)`. */
  attribution: string;
  /** The audited override reason. */
  reason: string;
  /** UTC instant the override lapses; shown in WIB. */
  expiresAt: string;
}

export interface HealthDisplay {
  state: HealthDisplayState;
  /** The effective health in words (`At risk`, `Unknown`, `No live health`). */
  label: string;
  /** Why the computed base health is what it is (always present). */
  reason: string;
  override: HealthOverrideDisplay | null;
}

/** Wording of a `ProjectHealthView`: effective label, computed reason and override attribution. */
export function healthDisplay(view: ProjectHealthView): HealthDisplay {
  if (view.basis === "closed" || view.effective === null || view.computed === null) {
    return { state: "closed", label: CLOSED_HEALTH_LABEL, reason: CLOSED_HEALTH_REASON, override: null };
  }
  const override = view.override;
  if (override === null) {
    return { state: view.effective, label: view.computed.label, reason: view.computed.reason, override: null };
  }
  return {
    state: override.health,
    label: PROJECT_HEALTH_LABELS[override.health],
    reason: view.computed.reason,
    override: {
      attribution: `Manual override by ${ROLE_LABELS[override.actorRole]} (computed: ${view.computed.label})`,
      reason: override.reason,
      expiresAt: override.expiresAt,
    },
  };
}
