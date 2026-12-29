// Shared saved view contract (`shared.list-surfaces`, TASK-196; AC-14,
// AC-INT-04, DEC-040): the lists that have saved views, the filters each of
// them stores, and the requests and responses of `/api/v1/saved-views`. A view
// belongs to one person and stores filters, never results, so it cannot widen
// access. Filters are JSON values without defaults or transforms: the same
// schema reads them from a request and from the stored row. Web session only.
import { z } from "zod";
import { normalizeName } from "./common";
import { expectedVersionSchema } from "./milestones";
import { projectListFiltersQuerySchema } from "./projects";
import { intakeItemListQuerySchema } from "./requests";
import { RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH, resourceScopeLine, resourceScopeQueryRule } from "./resource-scope";
import { workflowRunListQuerySchema } from "./workflow-runs";

// ---------------------------------------------------------------------------
// Limits and surfaces
// ---------------------------------------------------------------------------

/** The lists that have saved views. */
export const LIST_SURFACES = ["projects", "requests", "workflow_runs"] as const;
export type ListSurface = (typeof LIST_SURFACES)[number];

export const SAVED_VIEW_NAME_MAX_LENGTH = 80;
/** Stored filters as JSON text. */
export const SAVED_VIEW_FILTERS_JSON_MAX_LENGTH = 2000;
/** Views of one person for one list that are not deleted. */
export const SAVED_VIEWS_MAX = 20;

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

/** Only a filter full of characters that JSON escapes can be longer. */
const fitsItsColumn = (filters: object) => [...JSON.stringify(filters)].length <= SAVED_VIEW_FILTERS_JSON_MAX_LENGTH;
const FILTERS_TOO_LONG_MESSAGE = "Use shorter filters.";
/** A filter that is on or absent. */
const switchedOnSchema = z.literal(true, "Use true.").optional();

/** Filters of `GET /api/v1/projects`; one text and one id always fit the column. */
export const savedViewProjectFiltersSchema = z.strictObject({
  ...projectListFiltersQuerySchema.shape,
  needsOwner: z.boolean("Use true or false.").optional(),
});
export type SavedViewProjectFilters = z.infer<typeof savedViewProjectFiltersSchema>;

/** Filters of `GET /api/v1/requests`; without `state` the list shows its default. */
export const savedViewRequestFiltersSchema = z
  .strictObject({
    ...intakeItemListQuerySchema.shape,
    state: intakeItemListQuerySchema.shape.state.unwrap().optional(),
    mine: switchedOnSchema,
  })
  .refine(fitsItsColumn, FILTERS_TOO_LONG_MESSAGE);
export type SavedViewRequestFilters = z.infer<typeof savedViewRequestFiltersSchema>;

/** Filters of `GET /api/v1/workflow-runs`; without `state` the list shows its default. */
export const savedViewRunFiltersSchema = z
  .strictObject({
    ...workflowRunListQuerySchema.shape,
    state: workflowRunListQuerySchema.shape.state.unwrap().optional(),
    overdue: switchedOnSchema,
    needsPerson: switchedOnSchema,
  })
  .superRefine(resourceScopeQueryRule({ required: false }))
  .refine(fitsItsColumn, FILTERS_TOO_LONG_MESSAGE);
export type SavedViewRunFilters = z.infer<typeof savedViewRunFiltersSchema>;

/** The filters of each list, for the stored row as well. */
export const LIST_SURFACE_FILTER_SCHEMAS = {
  projects: savedViewProjectFiltersSchema,
  requests: savedViewRequestFiltersSchema,
  workflow_runs: savedViewRunFiltersSchema,
} as const satisfies Record<ListSurface, z.ZodType>;

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const surfaceMessage = "Choose projects, requests or workflow_runs.";
const versionSchema = z.number().int().min(1);

/** `GET /api/v1/saved-views` query. */
export const savedViewListQuerySchema = z.strictObject({ surface: z.enum(LIST_SURFACES, surfaceMessage) });
export type SavedViewListQuery = z.output<typeof savedViewListQuerySchema>;

const viewShape = { id: z.string().min(1), name: z.string().min(1), version: versionSchema };
const validViewOf = <Surface extends ListSurface, Filters extends z.ZodType>(surface: Surface, filters: Filters) =>
  z.strictObject({ ...viewShape, valid: z.literal(true), surface: z.literal(surface), filters });

/** One view. `valid: false`: its stored filters no longer parse, so it has none and can only be deleted. */
export const savedViewSchema = z.discriminatedUnion("valid", [
  z.discriminatedUnion("surface", [
    validViewOf("projects", savedViewProjectFiltersSchema),
    validViewOf("requests", savedViewRequestFiltersSchema),
    validViewOf("workflow_runs", savedViewRunFiltersSchema),
  ]),
  z.strictObject({ ...viewShape, valid: z.literal(false), surface: z.enum(LIST_SURFACES) }),
]);
export type SavedView = z.infer<typeof savedViewSchema>;

/** `GET /api/v1/saved-views`: the caller's own views of one list, by name, then id. */
export const savedViewListResponseSchema = z
  .strictObject({
    ok: z.literal(true),
    views: z.array(savedViewSchema).max(SAVED_VIEWS_MAX),
    /** A leader on `projects`, the one list that has an export. */
    canExport: z.boolean(),
  })
  .refine(({ views }) => views.every(({ surface }) => surface === views[0]?.surface), "The views belong to one list.")
  .refine(({ views, canExport }) => !canExport || views.every(({ surface }) => surface === "projects"), "Only the project list has an export.");
export type SavedViewListResponse = z.infer<typeof savedViewListResponseSchema>;

// ---------------------------------------------------------------------------
// Commands (`Idempotency-Key` header)
// ---------------------------------------------------------------------------

const nameSchema = resourceScopeLine(SAVED_VIEW_NAME_MAX_LENGTH)
  .min(1, "Enter a name.")
  .refine((name) => [...normalizeName(name)].length <= RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH, "Use fewer special characters.");

const createOf = <Surface extends ListSurface, Filters extends z.ZodType>(surface: Surface, filters: Filters) =>
  z.strictObject({ surface: z.literal(surface), name: nameSchema, filters });

/** `POST /api/v1/saved-views`. No filters at all is a view too. */
export const savedViewCreateRequestSchema = z.discriminatedUnion(
  "surface",
  [
    createOf("projects", savedViewProjectFiltersSchema),
    createOf("requests", savedViewRequestFiltersSchema),
    createOf("workflow_runs", savedViewRunFiltersSchema),
  ],
  surfaceMessage,
);
export type SavedViewCreateRequest = z.output<typeof savedViewCreateRequestSchema>;

const updateOf = <Surface extends ListSurface, Filters extends z.ZodType>(surface: Surface, filters: Filters) =>
  z
    .strictObject({
      surface: z.literal(surface),
      name: nameSchema.optional(),
      filters: filters.optional(),
      expectedVersion: expectedVersionSchema,
    })
    .refine((value) => value.name !== undefined || value.filters !== undefined, "Change at least one field.");

/**
 * `PATCH /api/v1/saved-views/:viewId`: a name, or filters that replace the
 * stored ones as a whole. `surface` names the list of the view and says how
 * the filters are read; another one than the stored is an error of that field,
 * because a view never changes its list.
 */
export const savedViewUpdateRequestSchema = z.discriminatedUnion(
  "surface",
  [
    updateOf("projects", savedViewProjectFiltersSchema),
    updateOf("requests", savedViewRequestFiltersSchema),
    updateOf("workflow_runs", savedViewRunFiltersSchema),
  ],
  surfaceMessage,
);
export type SavedViewUpdateRequest = z.output<typeof savedViewUpdateRequestSchema>;

/** `DELETE /api/v1/saved-views/:viewId`. */
export const savedViewDeleteRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type SavedViewDeleteRequest = z.output<typeof savedViewDeleteRequestSchema>;

/** Create and change: the view now, the version the command committed and its mutation id, `null` when nothing had to change. */
export const savedViewCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  view: savedViewSchema,
  version: versionSchema,
  mutationId: z.string().min(1).nullable(),
});
export type SavedViewCommandResponse = z.infer<typeof savedViewCommandResponseSchema>;

/** Deleting a view, and its replay: nothing else. */
export const savedViewRemovalResponseSchema = z.strictObject({
  ok: z.literal(true),
  id: z.string().min(1),
  status: z.literal("deleted"),
});
export type SavedViewRemovalResponse = z.infer<typeof savedViewRemovalResponseSchema>;
