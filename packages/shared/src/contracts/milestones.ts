// Shared milestone contract (`api.milestones`, TASK-081, AC-05, DEC-024,
// `B03-L2-04`, `B03-L2-05`): immutable baselines, weighted milestone progress,
// milestone verification and task links, and retainer period KPIs. Used by the
// Worker project-plan routes and the web client (docs/spec/07 §Shared service
// and data contract). Never imports `./projects`, which imports this file.
import { z } from "zod";
import { isCalendarDate } from "../time/index";

export const MILESTONE_ID_MAX_LENGTH = 128;
export const MILESTONE_NAME_MAX_LENGTH = 120;
export const MILESTONE_CRITERIA_MAX_LENGTH = 4000;
/** Revision, lifecycle and override reasons (the 0006 `COORDINATION_REASON_MAX_LENGTH`). */
export const PLAN_REASON_MAX_LENGTH = 1000;
/**
 * Milestones in one baseline version. One guarded write inserts the baseline,
 * each new milestone and one baseline row per milestone (`1 + 24 + 24 <= 50`
 * child statements), and a finite completion pins every milestone of the
 * current baseline in one composite (`1 + 24 <= 50` steps).
 */
export const BASELINE_MILESTONES_MAX = 24;
/** Task link adds, and separately removes, in one write (the guard's `MAX_MILESTONE_TASK_CHANGES`). */
export const MILESTONE_TASK_CHANGES_MAX = 25;
export const MILESTONE_WEIGHT_MAX = 1_000_000;
export const PERIOD_KPI_NAME_MAX_LENGTH = 120;
export const PERIOD_KPI_UNIT_MAX_LENGTH = 40;
export const PERIOD_KPI_SOURCE_MAX_LENGTH = 200;

/** Stable `reason` refinements of a 422 `TRANSITION_REJECTED` on project-plan writes. */
export const PLAN_REJECTION_REASONS = {
  /** The project is `completed` or `canceled`. */
  projectClosed: "PROJECT_CLOSED",
  /** Baselines and milestones are finite-only; period KPIs are retainer-only. */
  reportingModeMismatch: "REPORTING_MODE_MISMATCH",
  /** Only an `active` milestone is verified or relinked. */
  milestoneNotActive: "MILESTONE_NOT_ACTIVE",
  /** A linked required task is not `done` or has an open required blocker (`B03-L2-05`). */
  milestoneTasksIncomplete: "MILESTONE_TASKS_INCOMPLETE",
} as const;

export const MILESTONE_STATUSES = ["active", "verified", "excluded"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(MILESTONE_ID_MAX_LENGTH, `Use at most ${MILESTONE_ID_MAX_LENGTH} characters.`);

const planCalendarDateSchema = z
  .string()
  .refine(isCalendarDate, "Use a calendar date in the form YYYY-MM-DD.");

const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

export const expectedVersionSchema = z
  .number("Send the version you loaded.")
  .int("Send the version you loaded.")
  .min(1, "Send the version you loaded.");

/** A trimmed reason of 1..1000 characters. */
export const planReasonSchema = z
  .string()
  .trim()
  .min(1, "Enter a reason.")
  .max(PLAN_REASON_MAX_LENGTH, `Use at most ${PLAN_REASON_MAX_LENGTH} characters.`);

function hasDistinctItems(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

export const baselineMilestoneInputSchema = z
  .strictObject({
    name: z
      .string()
      .trim()
      .min(1, "Enter a milestone name.")
      .max(MILESTONE_NAME_MAX_LENGTH, `Use at most ${MILESTONE_NAME_MAX_LENGTH} characters.`),
    criteria: z
      .string()
      .trim()
      .max(MILESTONE_CRITERIA_MAX_LENGTH, `Use at most ${MILESTONE_CRITERIA_MAX_LENGTH} characters.`)
      .default(""),
    weight: z
      .number("Enter a whole-number weight of at least 1.")
      .int("Enter a whole-number weight of at least 1.")
      .min(1, "Enter a whole-number weight of at least 1.")
      .max(MILESTONE_WEIGHT_MAX, `Use a weight of at most ${MILESTONE_WEIGHT_MAX}.`),
    startDate: planCalendarDateSchema.nullable().default(null),
    targetDate: planCalendarDateSchema,
  })
  .refine((value) => value.startDate === null || value.startDate <= value.targetDate, {
    path: ["targetDate"],
    message: "The target date cannot be before the start date.",
  });
export type BaselineMilestoneInput = z.output<typeof baselineMilestoneInputSchema>;

/**
 * `POST /api/v1/projects/:projectId/baselines`. Without a baseline this
 * creates `v1` from `addMilestones` (no reason, no exclusions); otherwise a
 * revision `v2+` adds and excludes milestones and needs a reason. Earlier
 * versions are never changed.
 */
export const createBaselineRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  reason: planReasonSchema.nullable().default(null),
  addMilestones: z
    .array(baselineMilestoneInputSchema)
    .max(BASELINE_MILESTONES_MAX, `Add at most ${BASELINE_MILESTONES_MAX} milestones.`)
    .default([]),
  excludeMilestoneIds: z
    .array(identifierSchema)
    .max(BASELINE_MILESTONES_MAX, `Exclude at most ${BASELINE_MILESTONES_MAX} milestones.`)
    .refine(hasDistinctItems, "Choose each milestone only once.")
    .default([]),
});
export type CreateBaselineInput = z.input<typeof createBaselineRequestSchema>;
export type CreateBaselineRequest = z.output<typeof createBaselineRequestSchema>;

/** `POST /api/v1/projects/:projectId/milestones/:milestoneId/verify`. */
export const verifyMilestoneRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type VerifyMilestoneRequest = z.output<typeof verifyMilestoneRequestSchema>;

/** `PUT /api/v1/projects/:projectId/milestones/:milestoneId/tasks`: link and unlink tasks. */
export const updateMilestoneTasksRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    add: z
      .array(z.strictObject({ taskId: identifierSchema, required: z.boolean().default(true) }))
      .max(MILESTONE_TASK_CHANGES_MAX, `Link at most ${MILESTONE_TASK_CHANGES_MAX} tasks at once.`)
      .refine((items) => hasDistinctItems(items.map((item) => item.taskId)), "Choose each task only once.")
      .default([]),
    remove: z
      .array(identifierSchema)
      .max(MILESTONE_TASK_CHANGES_MAX, `Unlink at most ${MILESTONE_TASK_CHANGES_MAX} tasks at once.`)
      .refine(hasDistinctItems, "Choose each task only once.")
      .default([]),
  })
  .refine((value) => value.add.length + value.remove.length > 0, {
    path: ["add"],
    message: "Link or unlink at least one task.",
  })
  .refine((value) => value.add.every((item) => !value.remove.includes(item.taskId)), {
    path: ["remove"],
    message: "A task cannot be linked and unlinked in one change.",
  });
export type UpdateMilestoneTasksInput = z.input<typeof updateMilestoneTasksRequestSchema>;
export type UpdateMilestoneTasksRequest = z.output<typeof updateMilestoneTasksRequestSchema>;

const kpiNumberSchema = z.number("Enter a number.").refine(Number.isFinite, "Enter a number.");

const periodKpiFields = {
  name: z
    .string()
    .trim()
    .min(1, "Enter a KPI name.")
    .max(PERIOD_KPI_NAME_MAX_LENGTH, `Use at most ${PERIOD_KPI_NAME_MAX_LENGTH} characters.`),
  periodStart: planCalendarDateSchema,
  periodEnd: planCalendarDateSchema,
  target: kpiNumberSchema,
  /** `null` until an approved actual exists; it reads `"Unknown"`, never `0` (DEC-024). */
  actual: kpiNumberSchema.nullable(),
  unit: z
    .string()
    .trim()
    .max(PERIOD_KPI_UNIT_MAX_LENGTH, `Use at most ${PERIOD_KPI_UNIT_MAX_LENGTH} characters.`),
  measurementSource: z
    .string()
    .trim()
    .max(PERIOD_KPI_SOURCE_MAX_LENGTH, `Use at most ${PERIOD_KPI_SOURCE_MAX_LENGTH} characters.`),
};

const PERIOD_ORDER_MESSAGE = "The period cannot end before it starts.";

/** `POST /api/v1/projects/:projectId/period-kpis` (retainer projects only). */
export const createPeriodKpiRequestSchema = z
  .strictObject({
    ...periodKpiFields,
    actual: periodKpiFields.actual.default(null),
    unit: periodKpiFields.unit.default(""),
    measurementSource: periodKpiFields.measurementSource.default(""),
  })
  .refine((value) => value.periodStart <= value.periodEnd, { path: ["periodEnd"], message: PERIOD_ORDER_MESSAGE });
export type CreatePeriodKpiInput = z.input<typeof createPeriodKpiRequestSchema>;
export type CreatePeriodKpiRequest = z.output<typeof createPeriodKpiRequestSchema>;

/** `PATCH /api/v1/projects/:projectId/period-kpis/:kpiId`: the changed fields and `expectedVersion`. */
export const updatePeriodKpiRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    name: periodKpiFields.name.optional(),
    periodStart: periodKpiFields.periodStart.optional(),
    periodEnd: periodKpiFields.periodEnd.optional(),
    target: periodKpiFields.target.optional(),
    actual: periodKpiFields.actual.optional(),
    unit: periodKpiFields.unit.optional(),
    measurementSource: periodKpiFields.measurementSource.optional(),
  })
  .refine((value) => Object.keys(value).some((key) => key !== "expectedVersion"), {
    path: ["body"],
    message: "Change at least one field.",
  });
export type UpdatePeriodKpiInput = z.input<typeof updatePeriodKpiRequestSchema>;
export type UpdatePeriodKpiRequest = z.output<typeof updatePeriodKpiRequestSchema>;

const userRefSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

/** Weighted milestone progress; a zero denominator or a missing baseline is `unknown`, never `0` %. */
export const weightedProgressSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("known"),
    /** `100 × Σ(weight × verified) / Σ(weight)`, unrounded. */
    percent: z.number().min(0).max(100),
    weightedVerified: z.number().min(0),
    totalWeight: z.number().int().min(1),
  }),
  z.strictObject({ kind: z.literal("unknown"), reason: z.enum(["no_baseline", "zero_denominator"]) }),
]);
export type WeightedProgressView = z.infer<typeof weightedProgressSchema>;

/** One retainer KPI row; a missing actual is `"Unknown"`, never `0`. */
export const periodKpiSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  periodStart: planCalendarDateSchema,
  periodEnd: planCalendarDateSchema,
  target: z.number(),
  actual: z.union([z.number(), z.literal("Unknown")]),
  unit: z.string(),
  measurementSource: z.string(),
  version: z.number().int().min(1),
});
export type PeriodKpi = z.infer<typeof periodKpiSchema>;

/**
 * `buildProjectProgressReport` (DEC-024): finite projects show a weighted
 * bar for the current baseline version; retainers never show a `0–100 %`
 * bar and report period KPIs instead.
 */
export const projectProgressSchema = z.discriminatedUnion("reportingMode", [
  z.strictObject({
    reportingMode: z.literal("finite"),
    showProgressBar: z.literal(true),
    /** `null` before the first baseline. */
    baselineVersion: z.number().int().min(1).nullable(),
    progress: weightedProgressSchema,
  }),
  z.strictObject({
    reportingMode: z.literal("retainer"),
    showProgressBar: z.literal(false),
    periodKpis: z.array(periodKpiSchema),
  }),
]);
export type ProjectProgress = z.infer<typeof projectProgressSchema>;

/** The earliest `active` milestone of the current baseline by WIB target date. */
export const nextMilestoneSchema = z
  .strictObject({ id: z.string().min(1), name: z.string().min(1), targetDate: planCalendarDateSchema })
  .nullable();
export type NextMilestone = z.infer<typeof nextMilestoneSchema>;

export const milestoneTaskLinkSchema = z.strictObject({
  taskId: z.string().min(1),
  title: z.string().min(1),
  status: z.string().min(1),
  required: z.boolean(),
});
export type MilestoneTaskLink = z.infer<typeof milestoneTaskLinkSchema>;

export const milestoneAllowedActionsSchema = z.strictObject({
  verify: z.boolean(),
  editTasks: z.boolean(),
});

/** A milestone of the current baseline, with its weight in that version. */
export const milestoneSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  criteria: z.string(),
  weight: z.number().int().min(1),
  startDate: planCalendarDateSchema.nullable(),
  targetDate: planCalendarDateSchema,
  status: z.enum(MILESTONE_STATUSES),
  verifiedAt: utcInstantSchema.nullable(),
  verifiedBy: userRefSchema.nullable(),
  tasks: z.array(milestoneTaskLinkSchema),
  version: z.number().int().min(1),
  allowedActions: milestoneAllowedActionsSchema,
});
export type Milestone = z.infer<typeof milestoneSchema>;

export const projectPlanAllowedActionsSchema = z.strictObject({
  /** Create `v1`, or a revision when the actor may approve it (`requiresOwnerApproval`). */
  createBaseline: z.boolean(),
  managePeriodKpis: z.boolean(),
});

/** `GET /api/v1/projects/:projectId/milestones`. */
export const milestoneListResponseSchema = z.strictObject({
  ok: z.literal(true),
  progress: projectProgressSchema,
  nextMilestone: nextMilestoneSchema,
  milestones: z.array(milestoneSchema),
  projectVersion: z.number().int().min(1),
  allowedActions: projectPlanAllowedActionsSchema,
  computedAt: utcInstantSchema,
});
export type MilestoneListResponse = z.infer<typeof milestoneListResponseSchema>;

export const baselineMilestoneSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  /** The weight stored for this version (immutable). */
  weight: z.number().int().min(1),
  targetDate: planCalendarDateSchema,
  /** The milestone's state now. */
  status: z.enum(MILESTONE_STATUSES),
});

/** One immutable baseline version; `reason` is `null` only for `v1`. */
export const baselineSchema = z.strictObject({
  id: z.string().min(1),
  version: z.number().int().min(1),
  reason: z.string().nullable(),
  createdAt: utcInstantSchema,
  createdBy: userRefSchema,
  milestones: z.array(baselineMilestoneSchema),
  /** This version's milestones and weights with today's verification. */
  progress: weightedProgressSchema,
});
export type Baseline = z.infer<typeof baselineSchema>;

/** `GET /api/v1/projects/:projectId/baselines`: newest version first. */
export const baselineListResponseSchema = z.strictObject({
  ok: z.literal(true),
  baselines: z.array(baselineSchema),
  requiresOwnerApproval: z.boolean(),
  projectVersion: z.number().int().min(1),
  allowedActions: projectPlanAllowedActionsSchema,
});
export type BaselineListResponse = z.infer<typeof baselineListResponseSchema>;

/** `POST .../baselines` (and its replay): the new version and the project's version. */
export const baselineCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  baseline: baselineSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type BaselineCommandResponse = z.infer<typeof baselineCommandResponseSchema>;

/** Verify and task-link writes: the milestone as it is now and its version. */
export const milestoneCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  milestone: milestoneSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type MilestoneCommandResponse = z.infer<typeof milestoneCommandResponseSchema>;

export const periodKpiCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  kpi: periodKpiSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type PeriodKpiCommandResponse = z.infer<typeof periodKpiCommandResponseSchema>;
