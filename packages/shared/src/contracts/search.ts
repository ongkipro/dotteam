// Shared global search contract (`api.search`, TASK-084, AC-01, AC-14,
// `B03-L1-05`, `B03-L2-12`): the `GET /api/v1/search` query, the result
// item allowlist per entity kind, the scoped per-kind counts and the query
// string the web client sends. The Worker matches `normalizeName(q)`
// literally (`instr`, never `LIKE`) inside the caller's visible projects;
// a hidden `projectId` or `teamId` filter returns zero items and zero counts.
// Used by the Worker route and the web client (docs/spec/02 §Intake,
// knowledge and search, docs/spec/07 §Lists/search).
import { z } from "zod";
import { normalizeName, PAGE_CURSOR_MAX_LENGTH } from "./common";
import { HANDOVER_STATUSES } from "./handovers";
import { MILESTONE_STATUSES } from "./milestones";
import { calendarDateSchema, PROJECT_ID_MAX_LENGTH, projectLifecycleSchema } from "./projects";
import { TASK_STATUSES } from "./tasks";

/** Searchable entity kinds, in tab order. */
export const SEARCH_ENTITY_KINDS = ["project", "task", "milestone", "update", "handover"] as const;
export type SearchEntityKind = (typeof SEARCH_ENTITY_KINDS)[number];

/** The `type` filter: one kind, or `all`. */
export const SEARCH_TYPES = ["all", ...SEARCH_ENTITY_KINDS] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

/** Bounds of the normalized query (`normalizeName(q)`), in UTF-16 code units. */
export const SEARCH_QUERY_MIN_LENGTH = 2;
export const SEARCH_QUERY_MAX_LENGTH = 120;
/** Upper bound of the raw `q` text before normalization (room for extra whitespace). */
export const SEARCH_QUERY_RAW_MAX_LENGTH = 2 * SEARCH_QUERY_MAX_LENGTH;
/** Upper bound of a result `snippet` (an update summary excerpt). */
export const SEARCH_SNIPPET_MAX_LENGTH = 200;

export const SEARCH_QUERY_LENGTH_MESSAGE = `Enter ${SEARCH_QUERY_MIN_LENGTH} to ${SEARCH_QUERY_MAX_LENGTH} characters.`;

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(PROJECT_ID_MAX_LENGTH, `Use at most ${PROJECT_ID_MAX_LENGTH} characters.`);

/**
 * `GET /api/v1/search` query as it arrives in the URL (`limit` and `cursor`
 * are read by the shared page request). `q` is normalized here, so the
 * output `q` is the exact text matched against the stored normalized columns.
 */
export const searchQuerySchema = z.object({
  q: z
    .string(SEARCH_QUERY_LENGTH_MESSAGE)
    .max(SEARCH_QUERY_RAW_MAX_LENGTH, SEARCH_QUERY_LENGTH_MESSAGE)
    .transform(normalizeName)
    .pipe(z.string().min(SEARCH_QUERY_MIN_LENGTH, SEARCH_QUERY_LENGTH_MESSAGE).max(SEARCH_QUERY_MAX_LENGTH, SEARCH_QUERY_LENGTH_MESSAGE)),
  type: z.enum(SEARCH_TYPES, "Choose a result type.").default("all"),
  projectId: identifierSchema.optional(),
  teamId: identifierSchema.optional(),
  includeClosed: z
    .enum(["true", "false"], "Use true or false.")
    .transform((value) => value === "true")
    .default(false),
});
export type SearchQueryInput = z.input<typeof searchQuerySchema>;
export type SearchQuery = z.output<typeof searchQuerySchema>;

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** The project a result belongs to (a project result names itself). */
const searchProjectRefSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  lifecycle: projectLifecycleSchema,
});

const searchItemBase = {
  id: z.string().min(1),
  /** Display title: the name or title; for an update, the start of its summary. */
  title: z.string().min(1),
  project: searchProjectRefSchema,
  updatedAt: utcInstantSchema,
};

/** One result; build deep links from `kind`, `id` and `project.id`. */
export const searchItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...searchItemBase, kind: z.literal("project"), status: projectLifecycleSchema }),
  z.strictObject({
    ...searchItemBase,
    kind: z.literal("task"),
    status: z.enum(TASK_STATUSES),
    dueDate: calendarDateSchema.nullable(),
  }),
  z.strictObject({
    ...searchItemBase,
    kind: z.literal("milestone"),
    status: z.enum(MILESTONE_STATUSES),
    targetDate: calendarDateSchema,
  }),
  z.strictObject({
    ...searchItemBase,
    kind: z.literal("update"),
    status: z.literal("posted"),
    /** Excerpt of the summary around the first literal match, at most `SEARCH_SNIPPET_MAX_LENGTH`. */
    snippet: z.string().max(SEARCH_SNIPPET_MAX_LENGTH),
    postedAt: utcInstantSchema,
  }),
  z.strictObject({ ...searchItemBase, kind: z.literal("handover"), status: z.enum(HANDOVER_STATUSES) }),
]);
export type SearchItem = z.infer<typeof searchItemSchema>;

const countSchema = z.number().int().min(0);

/** Matches per kind under the same scope and filters, whatever the `type` and page. */
export const searchCountsSchema = z.strictObject({
  all: countSchema,
  project: countSchema,
  task: countSchema,
  milestone: countSchema,
  update: countSchema,
  handover: countSchema,
});
export type SearchCounts = z.infer<typeof searchCountsSchema>;

/** One page of results, newest change first, with the scoped counts. */
export const searchResponseSchema = z.strictObject({
  ok: z.literal(true),
  items: z.array(searchItemSchema),
  counts: searchCountsSchema,
  nextCursor: z.string().min(1).max(PAGE_CURSOR_MAX_LENGTH).nullable(),
});
export type SearchResponse = z.infer<typeof searchResponseSchema>;

/** Filters the web client sends; absent values are omitted from the URL. */
export interface SearchRequest {
  q: string;
  type?: SearchType;
  projectId?: string;
  teamId?: string;
  includeClosed?: boolean;
}

/**
 * Query string for `GET /api/v1/search`. Defaults (`type=all`,
 * `includeClosed=false`) are omitted, so equal searches give equal URLs.
 */
export function searchQueryString(request: SearchRequest, page: { cursor?: string | null; limit?: number } = {}): string {
  const params: [name: string, value: string][] = [["q", request.q]];
  if (request.type !== undefined && request.type !== "all") {
    params.push(["type", request.type]);
  }
  if (request.projectId) {
    params.push(["projectId", request.projectId]);
  }
  if (request.teamId) {
    params.push(["teamId", request.teamId]);
  }
  if (request.includeClosed === true) {
    params.push(["includeClosed", "true"]);
  }
  if (page.limit !== undefined) {
    params.push(["limit", String(page.limit)]);
  }
  if (page.cursor) {
    params.push(["cursor", page.cursor]);
  }
  // The shared package has no DOM types, so no URLSearchParams.
  return `?${params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&")}`;
}
