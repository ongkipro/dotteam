// Shared project contract (`api.projects`, TASK-039): the create request, the
// list/detail/summary response shapes with their field allowlists, the list
// filter query and the UI-02 Project Directory URL search schema. Used by the
// Worker routes and the web client (docs/spec/07 §Shared service and data
// contract, AC-INT-03). TASK-096 adds the archive stamp `archivedAt`, the
// `allowedActions.clientJourney` flags and the `archived` list filter.
import { z } from "zod";
import type { ProjectHealth } from "../health/index";
import type { ProjectLifecycle, ProjectLifecycleTransitionKind } from "../project-lifecycle/index";
import { isCalendarDate, WIB_TIME_ZONE } from "../time/index";
import { pageSchema } from "./common";
import {
  expectedVersionSchema,
  nextMilestoneSchema,
  planReasonSchema,
  weightedProgressSchema,
} from "./milestones";

export const PROJECT_LIFECYCLES = [
  "draft",
  "active",
  "on_hold",
  "completed",
  "canceled",
] as const satisfies readonly ProjectLifecycle[];

export const PROJECT_REPORTING_MODES = ["finite", "retainer"] as const;
export type ProjectReportingMode = (typeof PROJECT_REPORTING_MODES)[number];

export const PROJECT_NAME_MAX_LENGTH = 120;
export const PROJECT_BRIEF_MAX_LENGTH = 4000;
export const PROJECT_TEAMS_MAX = 10;
/** Upper bound for project, team and user ids (the guard's identifier limit). */
export const PROJECT_ID_MAX_LENGTH = 128;
/** Upper bound for the raw `q` search text; no stored name is longer. */
export const PROJECT_SEARCH_MAX_LENGTH = PROJECT_NAME_MAX_LENGTH;
/** Timezone the summary is computed for (DEC-013). */
export const PROJECT_SUMMARY_TIME_ZONE = WIB_TIME_ZONE;

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(PROJECT_ID_MAX_LENGTH, `Use at most ${PROJECT_ID_MAX_LENGTH} characters.`);

/** `YYYY-MM-DD` real calendar day, interpreted in Asia/Jakarta (DEC-013). */
export const calendarDateSchema = z
  .string()
  .refine(isCalendarDate, "Use a calendar date in the form YYYY-MM-DD.");

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

export const projectLifecycleSchema = z.enum(PROJECT_LIFECYCLES);
export const projectReportingModeSchema = z.enum(PROJECT_REPORTING_MODES);

function hasDistinctItems(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

/**
 * `POST /api/v1/projects` body. Strict: any other field (creator, cadence,
 * lifecycle, version) is a field error. The project is always created as
 * `draft`; `publicationCadenceDays` keeps its column default.
 */
export const createProjectRequestSchema = z
  .strictObject({
    name: z
      .string()
      .trim()
      .min(1, "Enter a project name.")
      .max(PROJECT_NAME_MAX_LENGTH, `Use at most ${PROJECT_NAME_MAX_LENGTH} characters.`),
    brief: z
      .string()
      .max(PROJECT_BRIEF_MAX_LENGTH, `Use at most ${PROJECT_BRIEF_MAX_LENGTH} characters.`)
      .default(""),
    teamIds: z
      .array(identifierSchema)
      .min(1, "Choose at least one team.")
      .max(PROJECT_TEAMS_MAX, `Choose at most ${PROJECT_TEAMS_MAX} teams.`)
      .refine(hasDistinctItems, "Choose each team only once."),
    ownerUserId: identifierSchema,
    startDate: calendarDateSchema.nullable().optional(),
    targetDate: calendarDateSchema.nullable().optional(),
    reportingMode: projectReportingModeSchema.default("finite"),
    requiresOwnerApproval: z.boolean().default(false),
  })
  .refine(
    (value) =>
      value.startDate === undefined ||
      value.startDate === null ||
      value.targetDate === undefined ||
      value.targetDate === null ||
      value.startDate <= value.targetDate,
    { path: ["targetDate"], message: "The target date cannot be before the start date." },
  );

/** What a form sends (defaults optional). */
export type CreateProjectInput = z.input<typeof createProjectRequestSchema>;
/** The validated command after trimming and defaults. */
export type CreateProjectRequest = z.output<typeof createProjectRequestSchema>;

const projectRefSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

/** Stored health values (DEC-022). */
export const PROJECT_HEALTH_VALUES = ["on_track", "at_risk", "off_track"] as const satisfies readonly ProjectHealth[];
/** Displayed health: a stored value, or `unknown` when nothing can be computed yet. */
export const PROJECT_HEALTH_STATES = [...PROJECT_HEALTH_VALUES, "unknown"] as const;
export type ProjectHealthState = (typeof PROJECT_HEALTH_STATES)[number];
export const PROJECT_HEALTH_UNKNOWN_LABEL = "Unknown";
export const HEALTH_OVERRIDE_ROLES = ["owner", "director", "cto"] as const;

/** A recorded 7-day override (`B03-L2-07`), attributed to its actor and role. */
export const healthOverrideSchema = z.strictObject({
  id: z.string().min(1),
  health: z.enum(PROJECT_HEALTH_VALUES),
  reason: z.string().min(1),
  actor: projectRefSchema,
  actorRole: z.enum(HEALTH_OVERRIDE_ROLES),
  recordedAt: utcInstantSchema,
  expiresAt: utcInstantSchema,
});
export type HealthOverrideView = z.infer<typeof healthOverrideSchema>;

/**
 * Live WIB health (DEC-022, `B03-L2-07`). `basis`: `live` computed now,
 * `unknown` for a `draft` with no milestone and no open blocker, `closed` for
 * a `completed` or `canceled` project (no live health). The computed base
 * health is always present beside an active override.
 */
export const projectHealthViewSchema = z.strictObject({
  basis: z.enum(["live", "unknown", "closed"]),
  /** The override when one is active, else the computed health; `null` when closed. */
  effective: z.enum(PROJECT_HEALTH_STATES).nullable(),
  /** e.g. `At risk · Manual override by CTO (computed: On track)`; `null` when closed. */
  label: z.string().min(1).nullable(),
  computed: z
    .strictObject({ health: z.enum(PROJECT_HEALTH_STATES), label: z.string().min(1), reason: z.string().min(1) })
    .nullable(),
  override: healthOverrideSchema.nullable(),
  computedAt: utcInstantSchema,
  timeZone: z.literal(PROJECT_SUMMARY_TIME_ZONE),
});
export type ProjectHealthView = z.infer<typeof projectHealthViewSchema>;

/** List progress: finite weighted progress, or retainer KPI counts (never a `%`). */
export const projectProgressSummarySchema = z.discriminatedUnion("reportingMode", [
  z.strictObject({
    reportingMode: z.literal("finite"),
    baselineVersion: z.number().int().min(1).nullable(),
    progress: weightedProgressSchema,
  }),
  z.strictObject({
    reportingMode: z.literal("retainer"),
    periodKpiCount: z.number().int().min(0),
    unknownActualCount: z.number().int().min(0),
  }),
]);
export type ProjectProgressSummary = z.infer<typeof projectProgressSummarySchema>;

/** Field allowlist of one list row. */
const projectListItemShape = {
  id: z.string().min(1),
  name: z.string().min(1),
  lifecycle: projectLifecycleSchema,
  reportingMode: projectReportingModeSchema,
  needsOwner: z.boolean(),
  requiresOwnerApproval: z.boolean(),
  /** Accountable owner (user id and display name; never the email). */
  owner: projectRefSchema,
  /** Participating teams ordered by name. */
  teams: z.array(projectRefSchema),
  startDate: calendarDateSchema.nullable(),
  targetDate: calendarDateSchema.nullable(),
  updatedAt: utcInstantSchema,
  version: z.number().int().min(1),
  /** Live health, progress and next milestone, computed on this request (TASK-081). */
  health: projectHealthViewSchema,
  progress: projectProgressSummarySchema,
  nextMilestone: nextMilestoneSchema,
  /** Retention archive time (`B04-L2-09`), separate from the lifecycle; `null` while not archived. */
  archivedAt: utcInstantSchema.nullable(),
};

export const projectListItemSchema = z.strictObject(projectListItemShape);
export type ProjectListItem = z.infer<typeof projectListItemSchema>;

export const PROJECT_LIFECYCLE_ACTIONS = [
  "start",
  "pause",
  "resume",
  "complete",
  "cancel",
] as const satisfies readonly ProjectLifecycleTransitionKind[];
export type ProjectLifecycleAction = (typeof PROJECT_LIFECYCLE_ACTIONS)[number];

/**
 * Client Project Journey authority (`B04-L2-01`), from `clientJourneyRights()`
 * in `project-authority.ts`: leaders who see the project read the client state
 * (`view`), edit the shared draft and manage links; `publish` is owner-only on
 * a `requiresOwnerApproval` project; an archived project refuses draft edits
 * and publishing. `Staff` gets every flag `false`.
 */
export const clientJourneyAllowedActionsSchema = z.strictObject({
  view: z.boolean(),
  editDraft: z.boolean(),
  publish: z.boolean(),
  /** Create, revoke and rotate share links; revocation stays allowed while archived. */
  manageLinks: z.boolean(),
  /** Archive a `completed` or `canceled` project that is not archived. */
  archive: z.boolean(),
  unarchive: z.boolean(),
});
export type ClientJourneyAllowedActions = z.infer<typeof clientJourneyAllowedActionsSchema>;

/** What the caller may do on the project now; Staff and closed projects get nothing. */
export const projectAllowedActionsSchema = z.strictObject({
  /** Lifecycle actions available from the current lifecycle; their gates are checked when sent. */
  lifecycle: z.array(z.enum(PROJECT_LIFECYCLE_ACTIONS)),
  /** `PUT .../teams`; a Director/CTO only toggles teams they belong to. */
  editTeams: z.boolean(),
  /** Teams this caller may add or remove (`owner`: every team). */
  toggleableTeamIds: z.array(z.string().min(1)).nullable(),
  overrideHealth: z.boolean(),
  createBaseline: z.boolean(),
  clientJourney: clientJourneyAllowedActionsSchema,
});
export type ProjectAllowedActions = z.infer<typeof projectAllowedActionsSchema>;

/** Field allowlist of the detail: the list row plus brief, cadences, creation time and actions. */
export const projectDetailSchema = z.strictObject({
  ...projectListItemShape,
  brief: z.string(),
  publicationCadenceDays: z.number().int().min(1),
  updateCadenceDays: z.number().int().min(1),
  onHoldReviewDate: calendarDateSchema.nullable(),
  createdAt: utcInstantSchema,
  allowedActions: projectAllowedActionsSchema,
});
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

export const projectListResponseSchema = pageSchema(projectListItemSchema);
export type ProjectListResponse = z.infer<typeof projectListResponseSchema>;

export const projectDetailResponseSchema = z.strictObject({
  ok: z.literal(true),
  project: projectDetailSchema,
});
export type ProjectDetailResponse = z.infer<typeof projectDetailResponseSchema>;

/** Create (and its idempotent replay): the project, its version and the mutation id. */
export const createProjectResponseSchema = z.strictObject({
  ok: z.literal(true),
  project: projectDetailSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type CreateProjectResponse = z.infer<typeof createProjectResponseSchema>;

/** Lifecycle writes (and their replays): the project now, its version and the mutation id. */
export const projectCommandResponseSchema = createProjectResponseSchema;
export type ProjectCommandResponse = CreateProjectResponse;

/**
 * `PUT …/teams` (and its replay). `project` is `null` only on the committing
 * request of a leader who removed their own last participating team
 * (`B03-L2-02` self-unshare): the write is applied, but the caller no longer
 * sees the project, so every later request (a replay included) is `404`.
 */
export const projectTeamsCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  project: projectDetailSchema.nullable(),
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type ProjectTeamsCommandResponse = z.infer<typeof projectTeamsCommandResponseSchema>;

/** Stable `reason` refinements of a 422 `TRANSITION_REJECTED` on lifecycle and team writes. */
export const PROJECT_REJECTION_REASONS = {
  /** The action does not apply to the current lifecycle. */
  transitionNotAllowed: "LIFECYCLE_TRANSITION_NOT_ALLOWED",
  /** `Start`/`Resume` while an offboarded owner awaits replacement (`needs_owner`, DEC-022 (5)). */
  ownerRequired: "OWNER_REQUIRED",
  /** `Start` needs a non-empty brief. */
  briefRequired: "BRIEF_REQUIRED",
  /** A finite `Complete` needs a baseline whose every milestone is verified. */
  deliverablesNotVerified: "DELIVERABLES_NOT_VERIFIED",
  /** The project is `completed` or `canceled`. */
  projectClosed: "PROJECT_CLOSED",
} as const;

/**
 * `POST /api/v1/projects/:projectId/lifecycle` (`B03-L2-03`). `reason` is
 * required for `pause`, `cancel` and a retainer `complete`; `nextReviewDate`
 * (WIB, not past) only for `pause`; `deliverablesAccepted: true` only for a
 * retainer `complete` (a finite completion derives it from verified milestones).
 */
export const projectLifecycleRequestSchema = z.strictObject({
  action: z.enum(PROJECT_LIFECYCLE_ACTIONS, "Choose a lifecycle action."),
  expectedVersion: expectedVersionSchema,
  reason: planReasonSchema.optional(),
  nextReviewDate: calendarDateSchema.optional(),
  deliverablesAccepted: z.boolean().optional(),
});
export type ProjectLifecycleInput = z.input<typeof projectLifecycleRequestSchema>;
export type ProjectLifecycleRequest = z.output<typeof projectLifecycleRequestSchema>;

/** `PUT /api/v1/projects/:projectId/teams`: the full next list of participating teams (`B03-L2-02`). */
export const projectTeamsRequestSchema = z.strictObject({
  teamIds: z
    .array(identifierSchema)
    .min(1, "Choose at least one team.")
    .max(PROJECT_TEAMS_MAX, `Choose at most ${PROJECT_TEAMS_MAX} teams.`)
    .refine(hasDistinctItems, "Choose each team only once."),
  expectedVersion: expectedVersionSchema,
});
export type ProjectTeamsInput = z.input<typeof projectTeamsRequestSchema>;
export type ProjectTeamsRequest = z.output<typeof projectTeamsRequestSchema>;

/** `POST /api/v1/projects/:projectId/health/override`: 7 days, leader-only, audited reason. */
export const healthOverrideRequestSchema = z.strictObject({
  health: z.enum(PROJECT_HEALTH_VALUES, "Choose On track, At risk or Off track."),
  reason: planReasonSchema,
  expectedVersion: expectedVersionSchema,
});
export type HealthOverrideInput = z.input<typeof healthOverrideRequestSchema>;
export type HealthOverrideRequest = z.output<typeof healthOverrideRequestSchema>;

/** `GET /api/v1/projects/:projectId/health`: live health, override history newest first, actions. */
export const projectHealthResponseSchema = z.strictObject({
  ok: z.literal(true),
  health: projectHealthViewSchema,
  history: z.array(healthOverrideSchema),
  projectVersion: z.number().int().min(1),
  allowedActions: z.strictObject({ override: z.boolean() }),
});
export type ProjectHealthResponse = z.infer<typeof projectHealthResponseSchema>;

/** The override write (and its replay): live health now, the project version and the mutation id. */
export const healthOverrideResponseSchema = z.strictObject({
  ok: z.literal(true),
  health: projectHealthViewSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type HealthOverrideResponse = z.infer<typeof healthOverrideResponseSchema>;

const countSchema = z.number().int().min(0);

/** Visible-project counts for the caller, computed now for Asia/Jakarta. */
export const projectSummaryResponseSchema = z.strictObject({
  ok: z.literal(true),
  summary: z.strictObject({
    total: countSchema,
    lifecycleCounts: z.strictObject({
      draft: countSchema,
      active: countSchema,
      on_hold: countSchema,
      completed: countSchema,
      canceled: countSchema,
    }),
    needsOwner: countSchema,
    /** Effective live health of the visible non-closed projects (portfolio distribution). */
    healthCounts: z.strictObject({
      on_track: countSchema,
      at_risk: countSchema,
      off_track: countSchema,
      unknown: countSchema,
    }),
    computedAt: utcInstantSchema,
    timeZone: z.literal(PROJECT_SUMMARY_TIME_ZONE),
  }),
});
export type ProjectSummaryResponse = z.infer<typeof projectSummaryResponseSchema>;

/** `archived` list filter values: `include` adds archived projects to the list and counts. */
export const PROJECT_ARCHIVED_FILTERS = ["include"] as const;
export type ProjectArchivedFilter = (typeof PROJECT_ARCHIVED_FILTERS)[number];

/**
 * `GET /api/v1/projects` filters as they arrive in the URL (`limit` and
 * `cursor` are read by the shared page request). `q` matches when
 * `normalizeName(q)` occurs in the stored normalized name.
 */
export const projectListFiltersQuerySchema = z.object({
  q: z
    .string()
    .max(PROJECT_SEARCH_MAX_LENGTH, `Use at most ${PROJECT_SEARCH_MAX_LENGTH} characters.`)
    .optional(),
  lifecycle: projectLifecycleSchema.optional(),
  teamId: identifierSchema.optional(),
  needsOwner: z
    .enum(["true", "false"], "Use true or false.")
    .transform((value) => value === "true")
    .optional(),
  /** Effective live health; a closed project never matches. */
  health: z.enum(PROJECT_HEALTH_STATES).optional(),
  /** `include` lists archived projects too; absent, the list leaves them out (`B04-L2-09`). */
  archived: z.enum(PROJECT_ARCHIVED_FILTERS, "Use include.").optional(),
});
export type ProjectListFiltersQuery = z.output<typeof projectListFiltersQuerySchema>;

/**
 * UI-02 Project Directory URL search (`/app/projects`), for the route's
 * `validateSearch`. Invalid or unknown values fall back to "no filter"
 * instead of breaking the page, so a hand-edited URL still renders.
 */
export const projectDirectorySearchSchema = z.object({
  q: z.string().max(PROJECT_SEARCH_MAX_LENGTH).optional().catch(undefined),
  lifecycle: projectLifecycleSchema.optional().catch(undefined),
  teamId: identifierSchema.optional().catch(undefined),
  needsOwner: z.boolean().optional().catch(undefined),
  health: z.enum(PROJECT_HEALTH_STATES).optional().catch(undefined),
  archived: z.enum(PROJECT_ARCHIVED_FILTERS).optional().catch(undefined),
});
export type ProjectDirectorySearch = z.infer<typeof projectDirectorySearchSchema>;

/**
 * Query string for `GET /api/v1/projects` from directory filters and an
 * optional cursor. Empty search text and absent filters are omitted, so equal
 * filters always produce the same URL (and the same cursor binding).
 */
export function projectListQueryString(
  filters: ProjectDirectorySearch,
  page: { cursor?: string | null; limit?: number } = {},
): string {
  const params: [name: string, value: string][] = [];
  const q = filters.q?.trim();
  if (q) {
    params.push(["q", q]);
  }
  if (filters.lifecycle) {
    params.push(["lifecycle", filters.lifecycle]);
  }
  if (filters.teamId) {
    params.push(["teamId", filters.teamId]);
  }
  if (filters.needsOwner !== undefined) {
    params.push(["needsOwner", String(filters.needsOwner)]);
  }
  if (filters.health) {
    params.push(["health", filters.health]);
  }
  if (filters.archived) {
    params.push(["archived", filters.archived]);
  }
  if (page.limit !== undefined) {
    params.push(["limit", String(page.limit)]);
  }
  if (page.cursor) {
    params.push(["cursor", page.cursor]);
  }
  // The shared package has no DOM types, so no URLSearchParams.
  const query = params
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");
  return query === "" ? "" : `?${query}`;
}
