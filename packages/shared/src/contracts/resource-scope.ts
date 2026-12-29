// Shared scope contract (`shared.resource-scope`, TASK-195; AC-14, DEC-028,
// DEC-040, DEC-041, `KP-R1`, `KP-R2`): the one scope of a document, workflow
// template or run, the scope and people lists of the pickers, and the text
// rules of the records that have a scope. Web session only: no personal token,
// CLI or MCP tool reads these routes. Used by the Worker routes and the web
// client.
import { z } from "zod";
import { normalizeName, pageSchema } from "./common";
import { MEMBER_ROLES } from "./members";
import { PROJECT_ID_MAX_LENGTH } from "./projects";

/** A division is a team; there is no business unit (`B06-L1-01`). */
export const RESOURCE_SCOPE_TYPES = ["project", "team", "organization"] as const;
export type ResourceScopeType = (typeof RESOURCE_SCOPE_TYPES)[number];

/** Upper bound of every id in a path or body (the guard's identifier limit). */
export const RESOURCE_SCOPE_ID_MAX_LENGTH = PROJECT_ID_MAX_LENGTH;
/** Upper bound of a title or name in Unicode code points, after trim. */
export const RESOURCE_SCOPE_NAME_MAX_LENGTH = 120;
/** Upper bound of `normalizeName()` of a title or name; NFKC can make it longer than the text. */
export const RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH = 480;
/** Upper bound of a raw `q`; no stored title or name is longer. */
export const RESOURCE_SCOPE_SEARCH_MAX_LENGTH = RESOURCE_SCOPE_NAME_MAX_LENGTH;
/** Teams, and separately projects, in one answer; more sets `truncated`. */
export const RESOURCE_SCOPE_LIST_MAX = 50;

// ---------------------------------------------------------------------------
// Text rules of the records that have a scope
// ---------------------------------------------------------------------------

/** ASCII control characters other than tab, line feed and carriage return, as for messages. */
// eslint-disable-next-line no-control-regex
const NON_TEXT_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** A lone UTF-16 surrogate, which could not be stored and returned verbatim. */
const LONE_SURROGATE_PATTERN = /\p{Cs}/u;
/** One line: no control character, tab, line or paragraph break. */
const NOT_ONE_LINE_PATTERN = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const TEXT_MALFORMED_MESSAGE = "Remove characters that are not valid text.";

const plainText = (text: z.ZodString, maxLength: number) =>
  text
    .max(maxLength, `Use at most ${maxLength} characters.`)
    .refine((value) => !NON_TEXT_CONTROL_PATTERN.test(value), "Remove control characters other than tabs and line breaks.")
    .refine((value) => !LONE_SURROGATE_PATTERN.test(value), TEXT_MALFORMED_MESSAGE);

/**
 * Text of several lines, kept exactly as typed (Markdown gives leading spaces
 * a meaning). The installed Zod measures a string in code points, as SQLite
 * `length()` does.
 */
export const resourceScopeText = (maxLength: number) => plainText(z.string("Enter text."), maxLength);

/** A note or reason: trimmed, never blank, of several lines. */
export const resourceScopeNote = (maxLength: number, blankMessage: string) =>
  plainText(z.string(blankMessage).trim().min(1, blankMessage), maxLength);

/** One trimmed line, which may be empty. */
export const resourceScopeLine = (maxLength: number) =>
  z
    .string("Enter text.")
    .trim()
    .max(maxLength, `Use at most ${maxLength} characters.`)
    .refine((line) => !NOT_ONE_LINE_PATTERN.test(line), "Remove tabs, line breaks and control characters.")
    .refine((line) => !LONE_SURROGATE_PATTERN.test(line), TEXT_MALFORMED_MESSAGE);

/** A title or name: one trimmed line, never blank, whose comparison key can be stored. */
export const resourceScopeName = (blankMessage: string) =>
  resourceScopeLine(RESOURCE_SCOPE_NAME_MAX_LENGTH)
    .min(1, blankMessage)
    .refine(
      (name) => [...normalizeName(name)].length <= RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH,
      "Use fewer special characters.",
    );

/** An id in a request. */
export const resourceScopeIdSchema = z
  .string("Choose a value.")
  .regex(/\S/, "Choose a value.")
  .max(RESOURCE_SCOPE_ID_MAX_LENGTH, `Use at most ${RESOURCE_SCOPE_ID_MAX_LENGTH} characters.`);

/** `q` of a list as it arrives in the URL; it matches when `normalizeName(q)` occurs in the stored key. */
export const resourceScopeSearchTextSchema = z
  .string()
  .max(RESOURCE_SCOPE_SEARCH_MAX_LENGTH, `Use at most ${RESOURCE_SCOPE_SEARCH_MAX_LENGTH} characters.`);

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

/** The scope a create names; it never changes afterwards. Only the id of its own type is accepted. */
export const resourceScopeSchema = z.discriminatedUnion(
  "scopeType",
  [
    z.strictObject({ scopeType: z.literal("project"), projectId: resourceScopeIdSchema }),
    z.strictObject({ scopeType: z.literal("team"), teamId: resourceScopeIdSchema }),
    z.strictObject({ scopeType: z.literal("organization") }),
  ],
  "Choose a project, a team or the whole company.",
);
export type ResourceScope = z.infer<typeof resourceScopeSchema>;

const namedRefSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) });

/** The scope of a record as a reader sees it, with the present name of its project or team. */
export const resourceScopeLabelSchema = z.discriminatedUnion("scopeType", [
  z.strictObject({ scopeType: z.literal("project"), project: namedRefSchema }),
  z.strictObject({ scopeType: z.literal("team"), team: namedRefSchema }),
  z.strictObject({ scopeType: z.literal("organization") }),
]);
export type ResourceScopeLabel = z.infer<typeof resourceScopeLabelSchema>;

/**
 * Rule for a scope in a query string, whose parameters stay flat because the
 * OpenAPI generator lists the fields of one object. An id goes only with its
 * own `scopeType`. Where the scope is the record (`KP-R2` step 4) its id is
 * `required`; as a filter, a type without an id means every scope of the type.
 */
export const resourceScopeQueryRule =
  ({ required }: { required: boolean }) =>
  (query: { scopeType?: ResourceScopeType; teamId?: string; projectId?: string }, ctx: z.RefinementCtx): void => {
    for (const [scopeType, field] of [["team", "teamId"], ["project", "projectId"]] as const) {
      const sent = query[field] !== undefined;
      if (sent && query.scopeType !== scopeType) {
        ctx.addIssue({ code: "custom", path: [field], message: `Use ${field} only with scopeType=${scopeType}.` });
      } else if (required && !sent && query.scopeType === scopeType) {
        ctx.addIssue({ code: "custom", path: [field], message: `Choose a ${scopeType}.` });
      }
    }
  };

// ---------------------------------------------------------------------------
// Scope list
// ---------------------------------------------------------------------------

/** `GET /api/v1/resource-scopes` query. `teamId` leaves only that team and the projects it takes part in. */
export const resourceScopeListQuerySchema = z.strictObject({
  q: resourceScopeSearchTextSchema.optional(),
  teamId: resourceScopeIdSchema.optional(),
});
export type ResourceScopeListQuery = z.output<typeof resourceScopeListQuerySchema>;

const scopeRightsShape = {
  /** The caller leads this scope (`KP-R1`); not their role. */
  canLead: z.boolean(),
  /** `false` for a closed project, which takes no write from anyone. */
  acceptsWrites: z.boolean(),
};
const scopeOptionListSchema = z
  .array(z.strictObject({ ...namedRefSchema.shape, ...scopeRightsShape }))
  .max(RESOURCE_SCOPE_LIST_MAX);

/**
 * `GET /api/v1/resource-scopes`: the scopes the caller reads, by name. A
 * hidden and an absent `teamId` give the same two empty lists.
 */
export const resourceScopeListResponseSchema = z.strictObject({
  ok: z.literal(true),
  /** `null` when the request names a team. */
  organization: z.strictObject(scopeRightsShape).nullable(),
  teams: scopeOptionListSchema,
  projects: scopeOptionListSchema,
  /** More teams or projects match; there is no second page, `q` finds them. */
  truncated: z.boolean(),
});
export type ResourceScopeListResponse = z.infer<typeof resourceScopeListResponseSchema>;

/**
 * `GET /api/v1/resource-scopes/people` query (`limit` and `cursor` are read by
 * the shared page request). A hidden and an absent scope are the same `404`.
 */
export const resourceScopePeopleQuerySchema = z
  .strictObject({
    scopeType: z.enum(RESOURCE_SCOPE_TYPES, "Choose a scope."),
    teamId: resourceScopeIdSchema.optional(),
    projectId: resourceScopeIdSchema.optional(),
    q: resourceScopeSearchTextSchema.optional(),
  })
  .superRefine(resourceScopeQueryRule({ required: true }));
export type ResourceScopePeopleQuery = z.output<typeof resourceScopePeopleQuerySchema>;

/** An active reader of the scope; never the email. */
export const resourceScopeMemberSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  role: z.enum(MEMBER_ROLES),
});
export type ResourceScopeMember = z.infer<typeof resourceScopeMemberSchema>;

/** `GET /api/v1/resource-scopes/people`: ordered by name, then id. */
export const resourceScopePeopleResponseSchema = pageSchema(resourceScopeMemberSchema);
export type ResourceScopePeopleResponse = z.infer<typeof resourceScopePeopleResponseSchema>;
