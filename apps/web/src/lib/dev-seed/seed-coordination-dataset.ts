import {
  SEED_KPI_RETAINER_PROJECT_KEY,
  SEED_OFF_TRACK_PROJECT_KEY,
  SEED_ON_HOLD_PROJECT_KEY,
  SEED_OVERRIDE_PROJECT_KEY,
  SEED_SHARED_LAUNCH_PROJECT_KEY,
  SEED_SHARED_REVISED_PROJECT_KEY,
  SEED_STRATEGIC_PROJECT_KEY,
  type SeedTeamKey,
} from "./seed-dataset";
import {
  SEED_EXECUTION_KEY_PREFIX,
  seedAddDays,
  seedTaskStepKey,
  type SeedActor,
  type SeedTaskPlan,
  type SeedTaskStep,
} from "./seed-execution-dataset";

// Synthetic Batch 03 coordination dataset (TASK-085, `dev.synthetic-seed`,
// AC-05, AC-03, AC-04, AC-14, DEC-006). `seed-coordination.ts` writes it
// through the TASK-081/082/083 services, acting as the leader or member each
// step names over transport `cli`; its tasks go through the TASK-066 task
// steps of `seed-execution.ts`. Public repository: invented names only.
//
// Dates are relative to the WIB calendar date of the seed's clock (`today`),
// so the health states hold on the day the seed runs: `On track` (next
// milestone in 21 days), `At risk` (a milestone due in 2 days with a required
// task not yet In review), `Off track` (a milestone 3 days past its target)
// and the CTO's 7-day override of a computed `At risk`. The stale handover
// is offered 7 calendar days before the seed's clock: 40 WIB working hours,
// past the 24-hour escalation threshold on any weekday or weekend.
// Idempotency-Keys never contain a date.
//
// Only side-effect-free type and data imports (no Worker or D1 runtime), so
// Vitest unit tests and Vite `runnerImport` load it in Node without bindings.

/** Prefix of every Idempotency-Key the coordination seed sends (inside the execution prefix). */
export const SEED_COORDINATION_KEY_PREFIX = `${SEED_EXECUTION_KEY_PREFIX}coord.`;

/** Idempotency-Key of a coordination write: `<prefix><scope>.<action>`. */
export function seedCoordinationKey(scope: string, action: string): string {
  return `${SEED_COORDINATION_KEY_PREFIX}${scope}.${action}`;
}

export const SEED_STALE_HANDOVER_OFFERED_DAYS_AGO = 7;
export const SEED_REVISION_REASON =
  "Synthetic seed: the retailer asked for a shelf test before the packaging is final.";
export const SEED_OVERRIDE_REASON =
  "Synthetic seed: the token export is already reviewed, the linked task only waits for its merge window.";
export const SEED_PAUSE_REASON = "Synthetic seed: paused until the illustration budget is confirmed.";
export const SEED_CHANGES_REQUESTED_REASON = "Synthetic seed: the photo selects miss the agreed crop sizes.";

export interface SeedMilestonePlan {
  /** Unique within its project; resolves the milestone id by name after the baseline write. */
  name: string;
  criteria: string;
  weight: number;
  targetInDays: number;
  /** Tasks linked after the baseline write (all required). */
  taskKeys: readonly string[];
  /** Verified by the project leader after the links. */
  verify: boolean;
}

export interface SeedBaselinePlan {
  /** `null` for `v1`; a revision (`v2+`) needs a reason. */
  reason: string | null;
  addMilestones: readonly SeedMilestonePlan[];
}

export interface SeedPeriodKpiPlan {
  name: string;
  periodStartInDays: number;
  periodEndInDays: number;
  target: number;
  /** `null` reads `"Unknown"`, never `0`. */
  actual: number | null;
  unit: string;
  measurementSource: string;
}

export interface SeedCoordinationProjectPlan {
  /** `SEED_PROJECTS` key. */
  projectKey: string;
  /** Leader who starts the project and writes its baselines, links, verifications, KPIs and override. */
  leader: SeedActor;
  /** `start`: `draft → active`. */
  start: boolean;
  /** `v1` first; revisions after the `v1` milestones are linked and verified. */
  baselines: readonly SeedBaselinePlan[];
  periodKpis: readonly SeedPeriodKpiPlan[];
  /** A 7-day audited health override, written after the plan. */
  healthOverride: { health: "on_track" | "at_risk" | "off_track"; reason: string } | null;
  /** `pause` (`active → on_hold`) with a reason and a WIB review date, last. */
  pause: { reason: string; reviewInDays: number } | null;
}

export interface SeedDependencyPlan {
  actor: SeedActor;
  predecessorTaskKey: string;
  successorTaskKey: string;
}

export type SeedHandoverStep =
  | { action: "offer"; actor: SeedActor; offeredDaysAgo: number }
  | { action: "request_changes"; actor: SeedActor; reason: string }
  | { action: "acknowledge"; actor: SeedActor };

export interface SeedHandoverPlan {
  key: string;
  projectKey: string;
  creator: SeedActor;
  title: string;
  sendingTeam: SeedTeamKey;
  receivingTeam: SeedTeamKey;
  deliverables: string;
  acceptanceCriteria: string;
  pendingItems: string;
  taskKeys: readonly string[];
  steps: readonly SeedHandoverStep[];
  /** Status the steps leave the handover in. */
  finalStatus: "offered" | "changes_requested" | "acknowledged";
}

export interface SeedCommentAssignmentPlan {
  key: string;
  /** Task whose `comment` step (by `commentRef`) is assigned. */
  taskKey: string;
  commentRef: string;
  assigner: SeedActor;
  assignee: SeedActor;
  transitions: readonly { action: "acknowledge" | "resolve"; actor: SeedActor }[];
  finalStatus: "open" | "acknowledged" | "resolved";
}

export interface SeedCoordinationPlan {
  projects: readonly SeedCoordinationProjectPlan[];
  tasks: readonly SeedTaskPlan[];
  dependencies: readonly SeedDependencyPlan[];
  handovers: readonly SeedHandoverPlan[];
  commentAssignments: readonly SeedCommentAssignmentPlan[];
}

export const SEED_LAUNCH_BRIEF_TASK_KEY = "coord-launch-brief";
export const SEED_LAUNCH_PAGE_TASK_KEY = "coord-launch-page";
export const SEED_LAUNCH_PHOTOS_TASK_KEY = "coord-launch-photos";
export const SEED_LAUNCH_VIDEO_TASK_KEY = "coord-launch-video";
export const SEED_LAUNCH_SOCIAL_TASK_KEY = "coord-launch-social";
export const SEED_SHELF_MOCKUP_TASK_KEY = "coord-shelf-mockups";
export const SEED_TOKEN_EXPORT_TASK_KEY = "coord-token-export";
export const SEED_AUDIT_TASK_KEY = "coord-audit-inventory";

export const SEED_STALE_HANDOVER_KEY = "launch-asset-pack";

/** Steps that take a task assigned to `staff` from `backlog` to `done` with URL evidence. */
function doneSteps(taskKey: string, leader: SeedActor, staff: SeedActor): SeedTaskStep[] {
  return [
    { kind: "transition", actor: leader, to: "ready" },
    { kind: "transition", actor: staff, to: "in_progress" },
    {
      kind: "urlEvidence",
      actor: staff,
      ref: "evidence",
      url: `https://evidence.example.test/${taskKey}`,
      label: "Synthetic delivery link",
    },
    { kind: "transition", actor: staff, to: "in_review" },
    { kind: "transition", actor: leader, to: "done" },
  ];
}

function coordinationTask(
  key: string,
  projectKey: string,
  creator: SeedActor,
  title: string,
  dueInDays: number,
  today: string,
  steps: readonly SeedTaskStep[],
  finalStatus: SeedTaskPlan["finalStatus"],
): SeedTaskPlan {
  return {
    key,
    projectKey,
    creator,
    title,
    description: `Synthetic seed coordination task ${key}.`,
    priority: 1,
    startDate: seedAddDays(today, Math.min(dueInDays, 0) - 5),
    dueDate: seedAddDays(today, dueInDays),
    assignee: "staffDesign",
    steps,
    finalStatus,
    reopened: false,
  };
}

/** The coordination plan for the WIB calendar date `today`. */
export function seedCoordinationPlan(today: string): SeedCoordinationPlan {
  const launch = SEED_SHARED_LAUNCH_PROJECT_KEY;
  const tasks: SeedTaskPlan[] = [
    coordinationTask(
      SEED_LAUNCH_BRIEF_TASK_KEY,
      launch,
      "directorDelivery",
      "Approve the launch creative brief",
      -12,
      today,
      doneSteps(SEED_LAUNCH_BRIEF_TASK_KEY, "directorDelivery", "staffDesign"),
      "done",
    ),
    coordinationTask(
      SEED_LAUNCH_PAGE_TASK_KEY,
      launch,
      "directorDelivery",
      "Publish the launch landing page",
      -10,
      today,
      doneSteps(SEED_LAUNCH_PAGE_TASK_KEY, "directorDelivery", "staffDesign"),
      "done",
    ),
    coordinationTask(
      SEED_LAUNCH_PHOTOS_TASK_KEY,
      launch,
      "ctoDesign",
      "Retouch the launch photography",
      -4,
      today,
      doneSteps(SEED_LAUNCH_PHOTOS_TASK_KEY, "ctoDesign", "staffDesign"),
      "done",
    ),
    coordinationTask(
      SEED_LAUNCH_VIDEO_TASK_KEY,
      launch,
      "ctoDesign",
      "Cut the launch teaser video",
      14,
      today,
      [
        { kind: "transition", actor: "ctoDesign", to: "ready" },
        { kind: "transition", actor: "staffDesign", to: "in_progress" },
        {
          kind: "comment",
          actor: "directorDelivery",
          ref: "assignedOpen",
          body: "Synthetic seed: please share a rough cut before the review call.",
          mentions: ["staffDesign"],
        },
        {
          kind: "comment",
          actor: "ctoDesign",
          ref: "assignedAcknowledged",
          body: "Synthetic seed: add captions in both launch languages.",
          mentions: ["staffDesign"],
        },
      ],
      "in_progress",
    ),
    coordinationTask(
      SEED_LAUNCH_SOCIAL_TASK_KEY,
      launch,
      "directorDelivery",
      "Schedule the launch social posts",
      18,
      today,
      [
        { kind: "transition", actor: "directorDelivery", to: "ready" },
        {
          kind: "comment",
          actor: "directorDelivery",
          ref: "assignedResolved",
          body: "Synthetic seed: confirm the posting slots with the Design CTO.",
          mentions: ["ctoDesign"],
        },
      ],
      "ready",
    ),
    coordinationTask(
      SEED_SHELF_MOCKUP_TASK_KEY,
      SEED_SHARED_REVISED_PROJECT_KEY,
      "directorDelivery",
      "Print the retail shelf mockups",
      2,
      today,
      [{ kind: "transition", actor: "directorDelivery", to: "ready" }],
      "ready",
    ),
    coordinationTask(
      SEED_TOKEN_EXPORT_TASK_KEY,
      SEED_OVERRIDE_PROJECT_KEY,
      "ctoDesign",
      "Export the colour tokens",
      1,
      today,
      [{ kind: "transition", actor: "ctoDesign", to: "ready" }],
      "ready",
    ),
    coordinationTask(
      SEED_AUDIT_TASK_KEY,
      SEED_OFF_TRACK_PROJECT_KEY,
      "ctoDesign",
      "Inventory the component variants",
      -3,
      today,
      [
        { kind: "transition", actor: "ctoDesign", to: "ready" },
        { kind: "transition", actor: "staffDesign", to: "in_progress" },
      ],
      "in_progress",
    ),
  ];

  const finiteBaseline = (names: readonly [string, string, string], links: readonly [string[], string[], string[]], lastTargetInDays: number) => ({
    reason: null,
    addMilestones: [
      { name: names[0], criteria: "Synthetic seed: signed off by both leads.", weight: 20, targetInDays: -9, taskKeys: links[0], verify: true },
      { name: names[1], criteria: "Synthetic seed: assets approved.", weight: 30, targetInDays: -3, taskKeys: links[1], verify: true },
      { name: names[2], criteria: "Synthetic seed: live and measured.", weight: 50, targetInDays: lastTargetInDays, taskKeys: links[2], verify: false },
    ],
  });

  const projects: SeedCoordinationProjectPlan[] = [
    {
      projectKey: launch,
      leader: "directorDelivery",
      start: true,
      // v1 20/30/50 with the first two verified: 50 %.
      baselines: [
        finiteBaseline(
          ["Launch concept approved", "Launch assets ready", "Launch live"],
          [
            [SEED_LAUNCH_BRIEF_TASK_KEY, SEED_LAUNCH_PAGE_TASK_KEY],
            [SEED_LAUNCH_PHOTOS_TASK_KEY],
            [SEED_LAUNCH_VIDEO_TASK_KEY, SEED_LAUNCH_SOCIAL_TASK_KEY],
          ],
          21,
        ),
      ],
      periodKpis: [],
      healthOverride: null,
      pause: null,
    },
    {
      projectKey: SEED_SHARED_REVISED_PROJECT_KEY,
      leader: "directorDelivery",
      start: true,
      // v1 20/30/50 (50 %), then v2 adds a weight-25 milestone: 50 / 125 = 40 %.
      baselines: [
        finiteBaseline(["Packaging concept approved", "Dielines approved", "Packaging printed"], [[], [], []], 30),
        {
          reason: SEED_REVISION_REASON,
          addMilestones: [
            {
              name: "Retail shelf test passed",
              criteria: "Synthetic seed: the mockups pass the retailer's shelf test.",
              weight: 25,
              targetInDays: 2,
              taskKeys: [SEED_SHELF_MOCKUP_TASK_KEY],
              verify: false,
            },
          ],
        },
      ],
      periodKpis: [],
      healthOverride: null,
      pause: null,
    },
    {
      projectKey: SEED_STRATEGIC_PROJECT_KEY,
      leader: "directorDelivery",
      start: true,
      baselines: [
        {
          reason: null,
          addMilestones: [
            { name: "Partnership terms agreed", criteria: "", weight: 40, targetInDays: 30, taskKeys: [], verify: false },
            { name: "Partner store pilot open", criteria: "", weight: 60, targetInDays: 75, taskKeys: [], verify: false },
          ],
        },
      ],
      periodKpis: [],
      healthOverride: null,
      pause: null,
    },
    {
      projectKey: SEED_OFF_TRACK_PROJECT_KEY,
      leader: "ctoDesign",
      start: true,
      baselines: [
        {
          reason: null,
          addMilestones: [
            {
              name: "Component audit complete",
              criteria: "Synthetic seed: every variant listed.",
              weight: 100,
              targetInDays: -3,
              taskKeys: [SEED_AUDIT_TASK_KEY],
              verify: false,
            },
          ],
        },
      ],
      periodKpis: [],
      healthOverride: null,
      pause: null,
    },
    {
      projectKey: SEED_OVERRIDE_PROJECT_KEY,
      leader: "ctoDesign",
      start: true,
      baselines: [
        {
          reason: null,
          addMilestones: [
            {
              name: "Tokens exported",
              criteria: "Synthetic seed: tokens published to the package.",
              weight: 100,
              targetInDays: 1,
              taskKeys: [SEED_TOKEN_EXPORT_TASK_KEY],
              verify: false,
            },
          ],
        },
      ],
      periodKpis: [],
      healthOverride: { health: "on_track", reason: SEED_OVERRIDE_REASON },
      pause: null,
    },
    {
      projectKey: SEED_ON_HOLD_PROJECT_KEY,
      leader: "ctoDesign",
      start: true,
      baselines: [],
      periodKpis: [],
      healthOverride: null,
      pause: { reason: SEED_PAUSE_REASON, reviewInDays: 14 },
    },
    {
      projectKey: SEED_KPI_RETAINER_PROJECT_KEY,
      leader: "ctoDesign",
      start: true,
      baselines: [],
      periodKpis: [
        {
          name: "Design requests closed",
          periodStartInDays: -14,
          periodEndInDays: 15,
          target: 20,
          actual: 17,
          unit: "requests",
          measurementSource: "Synthetic request tracker export",
        },
        {
          name: "Median turnaround",
          periodStartInDays: -14,
          periodEndInDays: 15,
          target: 3,
          actual: null,
          unit: "days",
          measurementSource: "Synthetic request tracker export",
        },
      ],
      healthOverride: null,
      pause: null,
    },
  ];

  const handover = (
    key: string,
    title: string,
    taskKeys: readonly string[],
    steps: readonly SeedHandoverStep[],
    finalStatus: SeedHandoverPlan["finalStatus"],
  ): SeedHandoverPlan => ({
    key,
    projectKey: launch,
    creator: "staffDelivery",
    title,
    sendingTeam: "delivery",
    receivingTeam: "design",
    deliverables: `Synthetic seed: ${title.toLowerCase()} files and notes.`,
    acceptanceCriteria: "Synthetic seed: the receiving team can work without a follow-up call.",
    pendingItems: "",
    taskKeys,
    steps,
    finalStatus,
  });
  const offer: SeedHandoverStep = { action: "offer", actor: "directorDelivery", offeredDaysAgo: 0 };

  return {
    projects,
    tasks,
    dependencies: [
      // `done → done`; the successor is linked to the verified `Launch concept approved`.
      { actor: "directorDelivery", predecessorTaskKey: SEED_LAUNCH_BRIEF_TASK_KEY, successorTaskKey: SEED_LAUNCH_PAGE_TASK_KEY },
      // An incomplete (`in_progress`) predecessor of a `ready` task.
      { actor: "ctoDesign", predecessorTaskKey: SEED_LAUNCH_VIDEO_TASK_KEY, successorTaskKey: SEED_LAUNCH_SOCIAL_TASK_KEY },
    ],
    handovers: [
      handover("launch-copy-deck", "Launch copy deck", [SEED_LAUNCH_PAGE_TASK_KEY], [offer], "offered"),
      handover(
        "launch-photo-selects",
        "Launch photography selects",
        [SEED_LAUNCH_PHOTOS_TASK_KEY],
        [offer, { action: "request_changes", actor: "ctoDesign", reason: SEED_CHANGES_REQUESTED_REASON }],
        "changes_requested",
      ),
      handover(
        "launch-brand-guide",
        "Launch brand usage guide",
        [SEED_LAUNCH_BRIEF_TASK_KEY],
        [offer, { action: "acknowledge", actor: "ctoDesign" }],
        "acknowledged",
      ),
      handover(
        SEED_STALE_HANDOVER_KEY,
        "Launch campaign asset pack",
        [],
        [{ action: "offer", actor: "directorDelivery", offeredDaysAgo: SEED_STALE_HANDOVER_OFFERED_DAYS_AGO }],
        "offered",
      ),
    ],
    commentAssignments: [
      {
        key: "video-rough-cut",
        taskKey: SEED_LAUNCH_VIDEO_TASK_KEY,
        commentRef: "assignedOpen",
        assigner: "directorDelivery",
        assignee: "staffDesign",
        transitions: [],
        finalStatus: "open",
      },
      {
        key: "video-captions",
        taskKey: SEED_LAUNCH_VIDEO_TASK_KEY,
        commentRef: "assignedAcknowledged",
        assigner: "ctoDesign",
        assignee: "staffDesign",
        transitions: [{ action: "acknowledge", actor: "staffDesign" }],
        finalStatus: "acknowledged",
      },
      {
        key: "social-slots",
        taskKey: SEED_LAUNCH_SOCIAL_TASK_KEY,
        commentRef: "assignedResolved",
        assigner: "directorDelivery",
        assignee: "ctoDesign",
        transitions: [
          { action: "acknowledge", actor: "ctoDesign" },
          { action: "resolve", actor: "ctoDesign" },
        ],
        finalStatus: "resolved",
      },
    ],
  };
}

/** Idempotency-Key of the `comment` step `ref` of `plan` (its receipt holds the comment id). */
export function seedCommentStepKey(plan: SeedTaskPlan, ref: string): string {
  const index = plan.steps.findIndex((step) => step.kind === "comment" && step.ref === ref);
  if (index < 0) {
    throw new Error(`seed: task ${plan.key} has no comment ${ref}`);
  }
  return seedTaskStepKey(plan.key, index, "comment");
}
