// Shared project contract (`api.projects`, TASK-039): the create request, the
// list/detail/summary response shapes with their field allowlists, the list
// filter query and the UI-02 Project Directory URL search schema. Used by the
// Worker routes and the web client (docs/spec/07 §Shared service and data
// contract, AC-INT-03).
import { z } from "zod";
import type { ProjectLifecycle } from "../project-lifecycle/index";
import { isCalendarDate, WIB_TIME_ZONE } from "../time/index";
import { pageSchema } from "./common";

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
};

export const projectListItemSchema = z.strictObject(projectListItemShape);
export type ProjectListItem = z.infer<typeof projectListItemSchema>;

/** Field allowlist of the detail: the list row plus brief, cadence and creation time. */
export const projectDetailSchema = z.strictObject({
  ...projectListItemShape,
  brief: z.string(),
  publicationCadenceDays: z.number().int().min(1),
  createdAt: utcInstantSchema,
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
    computedAt: utcInstantSchema,
    timeZone: z.literal(PROJECT_SUMMARY_TIME_ZONE),
  }),
});
export type ProjectSummaryResponse = z.infer<typeof projectSummaryResponseSchema>;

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
