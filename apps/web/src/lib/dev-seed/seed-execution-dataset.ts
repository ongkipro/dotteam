import type { SeedAccountableOwner } from "./seed-dataset";

// Synthetic daily-execution dataset (TASK-066, `dev.synthetic-seed`, AC-03,
// AC-04, AC-14, DEC-006). `seed-execution.ts` writes it through the Batch 02
// services, acting as the persona named on each step over transport `cli`.
// Public repository: invented titles and `example.test` URLs only.
//
// Dates are relative to the WIB calendar date of the seeding time (`today`),
// so overdue, due-today and follow-up states hold on the day the seed runs.
// Step ids never contain a date: a re-run on another day finds the same
// Idempotency-Keys and writes nothing.
//
// Only type imports, so Node can load it through type stripping like
// `seed-dataset.ts`.

export type SeedTaskStatus = "backlog" | "ready" | "in_progress" | "in_review" | "done" | "canceled";
export type SeedTaskPriority = 0 | 1 | 2 | 3;

/** Who acts: the bootstrapped `owner` or a seed persona. */
export type SeedActor = SeedAccountableOwner;

/** One write on a task, in order, after its create. */
export type SeedTaskStep =
  | { kind: "assign"; actor: SeedActor; assignee: SeedActor }
  | { kind: "setReviewer"; actor: SeedActor; reviewer: SeedActor }
  | { kind: "transition"; actor: SeedActor; to: SeedTaskStatus; reason?: string }
  | { kind: "urlEvidence"; actor: SeedActor; ref: string; url: string; label: string }
  | { kind: "fileEvidence"; actor: SeedActor; ref: string; filename: string; label: string }
  | { kind: "withdrawEvidence"; actor: SeedActor; evidenceRef: string }
  | { kind: "checklistItem"; actor: SeedActor; ref: string; label: string; required: boolean }
  | { kind: "completeChecklistItem"; actor: SeedActor; itemRef: string }
  | {
      kind: "raiseBlocker";
      actor: SeedActor;
      ref: string;
      owner: SeedActor;
      impact: string;
      nextAction: string;
      followUpInDays: number;
      required: boolean;
      critical: boolean;
    }
  | { kind: "resolveBlocker"; actor: SeedActor; blockerRef: string; reason: string }
  | {
      kind: "comment";
      actor: SeedActor;
      ref: string;
      body: string;
      replyToRef?: string;
      mentions: readonly SeedActor[];
    };

export interface SeedTaskPlan {
  /** Stable slug used in every Idempotency-Key of this task. */
  key: string;
  /** `SEED_PROJECTS` key. */
  projectKey: string;
  /** A leader (sends priority, dates and assignee on create). */
  creator: SeedActor;
  title: string;
  description: string;
  priority: SeedTaskPriority;
  startDate: string | null;
  dueDate: string | null;
  /** Assignee sent on create; `null` leaves the task unassigned. */
  assignee: SeedActor | null;
  steps: readonly SeedTaskStep[];
  /** Status the steps leave the task in. */
  finalStatus: SeedTaskStatus;
  /** `true` when the task passes through `done` and back to `in_progress`. */
  reopened: boolean;
}

export interface SeedUpdatePlan {
  key: string;
  projectKey: string;
  author: SeedActor;
  periodStartInDays: number;
  summary: string;
  activeWork: string;
  nextSteps: string;
  /** Task keys of that project listed as completed. */
  completedTaskKeys: readonly string[];
  /** Summary of the amendment after posting; `null` when it is never amended. */
  amendedSummary: string | null;
  comments: readonly { ref: string; actor: SeedActor; body: string; mentions: readonly SeedActor[] }[];
}

export interface SeedCheckinPlan {
  persona: SeedActor;
  note: string;
}

export interface SeedExecutionPlan {
  /** Written before the TASK-051 suspension, so the task needs reassignment afterwards. */
  beforeSuspension: readonly SeedTaskPlan[];
  tasks: readonly SeedTaskPlan[];
  updates: readonly SeedUpdatePlan[];
  checkin: SeedCheckinPlan;
}

/** Prefix of every Idempotency-Key the execution seed sends. */
export const SEED_EXECUTION_KEY_PREFIX = "seed.x.";

/** Idempotency-Key of a task create. */
export function seedTaskCreateKey(taskKey: string): string {
  return `${SEED_EXECUTION_KEY_PREFIX}${taskKey}.create`;
}

/** Idempotency-Key of step `index` of a task; the upload of a file evidence step adds `.upload`. */
export function seedTaskStepKey(taskKey: string, index: number, kind: SeedTaskStep["kind"]): string {
  return `${SEED_EXECUTION_KEY_PREFIX}${taskKey}.${index}.${kind}`;
}

/** Idempotency-Key of an update write (`create`, `post`, `amend`, `comment.<ref>`). */
export function seedUpdateKey(updateKey: string, action: string): string {
  return `${SEED_EXECUTION_KEY_PREFIX}update.${updateKey}.${action}`;
}

export function seedCheckinKey(persona: SeedActor): string {
  return `${SEED_EXECUTION_KEY_PREFIX}checkin.${persona}`;
}

/** Projects that carry the bulk of the tasks (all `draft`). */
export const SEED_DELIVERY_TASK_PROJECT_KEY = "delivery-client-portal-refresh";
export const SEED_ENGINEERING_TASK_PROJECT_KEY = "engineering-payment-gateway-upgrade";
export const SEED_OPS_TASK_PROJECT_KEY = "ops-office-network-refresh";
/** Two-team project of the task reviewed by a designated Staff reviewer. */
export const SEED_REVIEWER_TASK_PROJECT_KEY = "delivery-engineering-platform";

export const SEED_TASKS_PER_BULK_PROJECT = 40;

export const SEED_LONG_TASK_TITLE_KEY = "delivery-00";
/** Exactly 200 characters, the task title limit. */
export const SEED_LONG_TASK_TITLE =
  "Consolidate the synthetic client portal onboarding checklist, the regional partner handbook and the quarterly service review template into one accessible guide for every pilot account during phase one";

export const SEED_STAFF_REVIEWER_TASK_KEY = "platform-reviewed";
export const SEED_NEEDS_REASSIGNMENT_TASK_KEY = "ops-director-assigned";
export const SEED_WITHDRAWN_EVIDENCE_TASK_KEY = "delivery-03";
export const SEED_FILE_EVIDENCE_TASK_KEY = "delivery-03";
export const SEED_FILE_EVIDENCE_FILENAME = "synthetic-acceptance-notes.pdf";
export const SEED_CHECKIN_PERSONA_KEY = "staffEngineering";

/** Order of the eight task shapes in each run of eight tasks. */
const TASK_SHAPES = [
  "backlogUnassigned",
  "backlogAssigned",
  "ready",
  "inProgress",
  "inReview",
  "done",
  "canceled",
  "reopened",
] as const;
type TaskShape = (typeof TASK_SHAPES)[number];

const FINAL_STATUS: Record<TaskShape, SeedTaskStatus> = {
  backlogUnassigned: "backlog",
  backlogAssigned: "backlog",
  ready: "ready",
  inProgress: "in_progress",
  inReview: "in_review",
  done: "done",
  canceled: "canceled",
  reopened: "in_progress",
};

const MS_PER_DAY = 86_400_000;

/** `YYYY-MM-DD` plus `days` calendar days (no time zone involved). */
export function seedAddDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

interface BulkProject {
  prefix: string;
  projectKey: string;
  leader: SeedActor;
  staff: SeedActor;
  subjects: readonly string[];
}

const BULK_PROJECTS: readonly BulkProject[] = [
  {
    prefix: "delivery",
    projectKey: SEED_DELIVERY_TASK_PROJECT_KEY,
    leader: "directorDelivery",
    staff: "staffDelivery",
    subjects: ["landing page copy", "account settings flow", "help centre articles", "release notes", "partner logos"],
  },
  {
    prefix: "engineering",
    projectKey: SEED_ENGINEERING_TASK_PROJECT_KEY,
    leader: "ctoEngineering",
    staff: "staffEngineering",
    subjects: ["webhook retries", "refund endpoint", "settlement report", "sandbox keys", "card tokenisation"],
  },
  {
    prefix: "ops",
    projectKey: SEED_OPS_TASK_PROJECT_KEY,
    leader: "owner",
    staff: "staffOps",
    subjects: ["switch firmware", "guest Wi-Fi", "floor plan labels", "cabling audit", "access point survey"],
  },
];

const SHAPE_VERBS: Record<TaskShape, string> = {
  backlogUnassigned: "Scope",
  backlogAssigned: "Draft",
  ready: "Prepare",
  inProgress: "Build",
  inReview: "Check",
  done: "Ship",
  canceled: "Explore",
  reopened: "Fix",
};

/** Due date pattern by run (`index / 8`): undated, overdue, due today, next week, in two weeks. */
function taskDates(run: number, today: string): { startDate: string | null; dueDate: string | null } {
  switch (run % 5) {
    case 1:
      return { startDate: seedAddDays(today, -10), dueDate: seedAddDays(today, -3) };
    case 2:
      return { startDate: seedAddDays(today, -5), dueDate: today };
    case 3:
      return { startDate: today, dueDate: seedAddDays(today, 7) };
    case 4:
      return { startDate: null, dueDate: seedAddDays(today, 14) };
    default:
      return { startDate: null, dueDate: null };
  }
}

function evidenceUrl(taskKey: string): string {
  return `https://evidence.example.test/${taskKey}`;
}

/** Steps that bring a task created with (or without) its assignee to its shape. */
function shapeSteps(shape: TaskShape, taskKey: string, leader: SeedActor, staff: SeedActor): SeedTaskStep[] {
  const triage: SeedTaskStep = { kind: "transition", actor: leader, to: "ready" };
  const start: SeedTaskStep = { kind: "transition", actor: staff, to: "in_progress" };
  const evidence: SeedTaskStep = {
    kind: "urlEvidence",
    actor: staff,
    ref: "evidence",
    url: evidenceUrl(taskKey),
    label: "Synthetic delivery link",
  };
  const submit: SeedTaskStep = { kind: "transition", actor: staff, to: "in_review" };
  const accept: SeedTaskStep = { kind: "transition", actor: leader, to: "done" };
  switch (shape) {
    case "backlogUnassigned":
      return [];
    case "backlogAssigned":
      return [{ kind: "assign", actor: leader, assignee: staff }];
    case "ready":
      return [triage];
    case "inProgress":
      return [triage, start];
    case "inReview":
      return [triage, start, evidence, submit];
    case "done":
      return [triage, start, evidence, submit, accept];
    case "canceled":
      return [{ kind: "transition", actor: leader, to: "canceled", reason: "Synthetic seed: no longer needed." }];
    case "reopened":
      return [
        triage,
        start,
        evidence,
        submit,
        accept,
        { kind: "transition", actor: leader, to: "in_progress", reason: "Synthetic seed: a regression was found." },
      ];
  }
}

/** Extra steps on chosen tasks of each bulk project (blockers, checklist, evidence, comments). */
function extraSteps(project: BulkProject, index: number): SeedTaskStep[] {
  const { prefix, leader, staff } = project;
  const extras: SeedTaskStep[] = [];
  // Index 3 and 11 are `inProgress`, 4 and 12 `inReview`, 27 `inProgress`.
  if (index === 3) {
    extras.push(
      { kind: "checklistItem", actor: leader, ref: "criterion", label: "Acceptance criterion agreed", required: true },
      { kind: "checklistItem", actor: leader, ref: "note", label: "Optional walkthrough recorded", required: false },
      { kind: "completeChecklistItem", actor: staff, itemRef: "note" },
    );
    if (prefix === "delivery") {
      extras.push(
        {
          kind: "urlEvidence",
          actor: staff,
          ref: "withdrawn",
          url: "https://evidence.example.test/delivery-03-superseded",
          label: "Superseded draft link",
        },
        { kind: "withdrawEvidence", actor: staff, evidenceRef: "withdrawn" },
        {
          kind: "fileEvidence",
          actor: staff,
          ref: "file",
          filename: SEED_FILE_EVIDENCE_FILENAME,
          label: "Synthetic acceptance notes",
        },
      );
    }
    extras.push({
      kind: "raiseBlocker",
      actor: staff,
      ref: "required",
      owner: leader,
      impact: "Synthetic seed: waiting on a signed-off specification.",
      nextAction: "Confirm the specification with the project lead.",
      followUpInDays: 2,
      required: true,
      critical: false,
    });
  }
  if (index === 11 && prefix !== "ops") {
    extras.push({
      kind: "raiseBlocker",
      actor: leader,
      ref: "critical",
      owner: staff,
      impact: "Synthetic seed: the staging environment is unavailable.",
      nextAction: "Restore the staging environment from the last snapshot.",
      followUpInDays: 0,
      required: true,
      critical: true,
    });
  }
  if (index === 27 && prefix !== "ops") {
    extras.push(
      {
        kind: "raiseBlocker",
        actor: staff,
        ref: "resolved",
        owner: leader,
        impact: "Synthetic seed: a vendor answer was pending.",
        nextAction: "Ask the vendor for a written answer.",
        followUpInDays: 1,
        required: false,
        critical: false,
      },
      { kind: "resolveBlocker", actor: leader, blockerRef: "resolved", reason: "Synthetic seed: the vendor answered." },
    );
  }
  if (index === 4) {
    extras.push(
      {
        kind: "comment",
        actor: leader,
        ref: "question",
        body: "Synthetic seed: please confirm the evidence covers the agreed scope.",
        mentions: [staff],
      },
      {
        kind: "comment",
        actor: staff,
        ref: "answer",
        body: "Synthetic seed: confirmed, the link covers every agreed item.",
        replyToRef: "question",
        mentions: [leader],
      },
    );
  }
  return extras;
}

function bulkTasks(project: BulkProject, today: string): SeedTaskPlan[] {
  return Array.from({ length: SEED_TASKS_PER_BULK_PROJECT }, (_, index): SeedTaskPlan => {
    const shape = TASK_SHAPES[index % TASK_SHAPES.length] as TaskShape;
    const run = Math.floor(index / TASK_SHAPES.length);
    const key = `${project.prefix}-${String(index).padStart(2, "0")}`;
    const subject = project.subjects[run % project.subjects.length] as string;
    let steps = shapeSteps(shape, key, project.leader, project.staff);
    if (index === 12) {
      // One review sent back: `in_review` → `in_progress` with a reason.
      steps = [
        ...steps,
        { kind: "transition", actor: project.leader, to: "in_progress", reason: "Synthetic seed: add the test notes." },
      ];
    }
    const extras = extraSteps(project, index);
    const commentsAfterSubmit = shape === "inReview" || shape === "done";
    const flow = commentsAfterSubmit ? [...steps, ...extras] : [...steps.slice(0, 2), ...extras, ...steps.slice(2)];
    return {
      key,
      projectKey: project.projectKey,
      creator: project.leader,
      title: key === SEED_LONG_TASK_TITLE_KEY ? SEED_LONG_TASK_TITLE : `${SHAPE_VERBS[shape]} ${subject} (${key})`,
      description: `Synthetic seed task ${key}.`,
      priority: (run % 4) as SeedTaskPriority,
      ...taskDates(run, today),
      assignee: shape === "backlogUnassigned" || shape === "backlogAssigned" ? null : project.staff,
      steps: flow,
      finalStatus: index === 12 ? "in_progress" : FINAL_STATUS[shape],
      reopened: shape === "reopened",
    };
  });
}

/**
 * The whole plan for the WIB calendar date `today`: ≥ 120 tasks on three
 * `draft` projects in every status and priority, the Staff-reviewed task,
 * the task assigned to the Ops Director before the suspension, two posted
 * updates (one amended) with a comment, and one check-in.
 */
export function seedExecutionPlan(today: string): SeedExecutionPlan {
  const tasks = BULK_PROJECTS.flatMap((project) => bulkTasks(project, today));
  tasks.push({
    key: SEED_STAFF_REVIEWER_TASK_KEY,
    projectKey: SEED_REVIEWER_TASK_PROJECT_KEY,
    creator: "directorDelivery",
    title: "Review the shared platform integration notes",
    description: "Synthetic seed: reviewed by a designated Staff reviewer from Engineering.",
    priority: 1,
    startDate: seedAddDays(today, -2),
    dueDate: seedAddDays(today, 2),
    assignee: "staffDelivery",
    steps: [
      { kind: "setReviewer", actor: "directorDelivery", reviewer: "staffEngineering" },
      { kind: "transition", actor: "directorDelivery", to: "ready" },
      { kind: "transition", actor: "staffDelivery", to: "in_progress" },
      {
        kind: "urlEvidence",
        actor: "staffDelivery",
        ref: "evidence",
        url: evidenceUrl(SEED_STAFF_REVIEWER_TASK_KEY),
        label: "Integration notes",
      },
      { kind: "transition", actor: "staffDelivery", to: "in_review" },
      {
        kind: "comment",
        actor: "staffEngineering",
        ref: "review",
        body: "Synthetic seed: reviewing now, one question on the retry section.",
        mentions: ["staffDelivery"],
      },
    ],
    finalStatus: "in_review",
    reopened: false,
  });

  const opsDirectorTask: SeedTaskPlan = {
    key: SEED_NEEDS_REASSIGNMENT_TASK_KEY,
    projectKey: SEED_OPS_TASK_PROJECT_KEY,
    creator: "owner",
    title: "Approve the network maintenance window",
    description: "Synthetic seed: assigned to the Ops Director before the suspension.",
    priority: 0,
    startDate: null,
    dueDate: seedAddDays(today, 3),
    assignee: "directorOps",
    steps: [{ kind: "transition", actor: "owner", to: "ready" }],
    finalStatus: "ready",
    reopened: false,
  };

  const doneKeys = (prefix: string) =>
    tasks
      .filter((plan) => plan.key.startsWith(`${prefix}-`) && plan.finalStatus === "done")
      .map((plan) => plan.key);

  return {
    beforeSuspension: [opsDirectorTask],
    tasks,
    updates: [
      {
        key: "delivery-weekly",
        projectKey: SEED_DELIVERY_TASK_PROJECT_KEY,
        author: "directorDelivery",
        periodStartInDays: -6,
        summary: "Synthetic seed: the portal refresh moved forward on copy and settings.",
        activeWork: "Account settings flow and help centre articles.",
        nextSteps: "Close the open blockers and review the release notes.",
        completedTaskKeys: doneKeys("delivery").slice(0, 3),
        amendedSummary: "Synthetic seed: the portal refresh moved forward on copy, settings and partner logos.",
        comments: [
          {
            ref: "thanks",
            actor: "staffDelivery",
            body: "Synthetic seed: thanks, the release notes are next on my list.",
            mentions: ["directorDelivery"],
          },
        ],
      },
      {
        key: "engineering-weekly",
        projectKey: SEED_ENGINEERING_TASK_PROJECT_KEY,
        author: "ctoEngineering",
        periodStartInDays: -6,
        summary: "Synthetic seed: webhook retries and the refund endpoint shipped.",
        activeWork: "Settlement report and sandbox keys.",
        nextSteps: "Card tokenisation review.",
        completedTaskKeys: doneKeys("engineering").slice(0, 2),
        amendedSummary: null,
        comments: [],
      },
    ],
    checkin: {
      persona: SEED_CHECKIN_PERSONA_KEY,
      note: "Synthetic seed: moved my tasks forward today.",
    },
  };
}
