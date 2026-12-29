// Shared workflow template contract (`shared.workflow-contracts`, TASK-195;
// FR-08, AC-10, DEC-023, DEC-028, DEC-040, DEC-041): the limits, refusal
// reasons, requests and responses of `/api/v1/workflows`. A template belongs
// to a team or to the organization. Its draft may be incomplete; publishing
// checks the strict step form and copies the draft into a version that never
// changes. Answers have two shapes, told apart by `access`: `draft` for scope
// leaders and `published` for other readers, who get the name, description
// and steps of the published version and not that a draft exists. Web session
// only.
import { z } from "zod";
import type { OrgRole } from "../roles/index";
import type { WorkflowEvidenceRule } from "../workflow/index";
import { pageSchema } from "./common";
import { expectedVersionSchema } from "./milestones";
import {
  RESOURCE_SCOPE_NAME_MAX_LENGTH,
  resourceScopeIdSchema,
  resourceScopeLabelSchema,
  resourceScopeLine,
  resourceScopeName,
  resourceScopeNote,
  resourceScopeQueryRule,
  resourceScopeSchema,
  resourceScopeSearchTextSchema,
  resourceScopeText,
} from "./resource-scope";
import { taskPersonSchema } from "./tasks";

// ---------------------------------------------------------------------------
// Limits, enums and reasons
// ---------------------------------------------------------------------------

/** `draft`: a leader of the template's scope (`KP-R1`); `published`: any other reader. */
export const WORKFLOW_ACCESS = ["draft", "published"] as const;
export const WORKFLOW_SCOPE_TYPES = ["team", "organization"] as const;

/** What a step needs before it is finished; for `any` a complete checklist is enough too. */
export const WORKFLOW_EVIDENCE_RULES = [
  "none",
  "file",
  "external_url",
  "checklist",
  "any",
] as const satisfies readonly WorkflowEvidenceRule[];
/** Roles a step can list for approval; the `owner` may always approve and is not listed. */
export const WORKFLOW_APPROVER_ROLES = ["director", "cto"] as const satisfies readonly OrgRole[];

export const WORKFLOW_NAME_MAX_LENGTH = RESOURCE_SCOPE_NAME_MAX_LENGTH;
export const WORKFLOW_DESCRIPTION_MAX_LENGTH = 2000;
export const WORKFLOW_CHANGE_NOTE_MAX_LENGTH = 500;
export const WORKFLOW_STEPS_MAX = 30;
/** Upper bound of a step key and of a checklist item key. */
export const WORKFLOW_KEY_MAX_LENGTH = 64;
export const WORKFLOW_STEP_TITLE_MAX_LENGTH = RESOURCE_SCOPE_NAME_MAX_LENGTH;
export const WORKFLOW_INSTRUCTIONS_MAX_LENGTH = 5000;
export const WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH = 500;
export const WORKFLOW_CHECKLIST_ITEMS_MAX = 20;
export const WORKFLOW_CHECKLIST_LABEL_MAX_LENGTH = 200;
export const WORKFLOW_DUE_IN_DAYS_MAX = 365;
/** Stored draft as JSON text; every draft the request accepts fits. */
export const WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH = 700_000;
/** Newest versions a detail lists; an older one is read by its number. */
export const WORKFLOW_VERSIONS_LISTED_MAX = 50;

/** `TRANSITION_REJECTED` refinements of a template write (`reason` in the envelope). */
export const WORKFLOW_REJECTION_REASONS = {
  /** Only unarchiving is possible; runs that started go on. */
  archived: "WORKFLOW_ARCHIVED",
  notArchived: "WORKFLOW_NOT_ARCHIVED",
  /** The draft did not change since it was last published. */
  nothingToPublish: "NOTHING_TO_PUBLISH",
} as const;
export type WorkflowRejectionReason = (typeof WORKFLOW_REJECTION_REASONS)[keyof typeof WORKFLOW_REJECTION_REASONS];

// ---------------------------------------------------------------------------
// Shared parts
// ---------------------------------------------------------------------------

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const versionSchema = z.number().int().min(1);

const nameSchema = resourceScopeName("Enter a name.");
const descriptionSchema = resourceScopeText(WORKFLOW_DESCRIPTION_MAX_LENGTH);

const [, teamScopeSchema, organizationScopeSchema] = resourceScopeSchema.options;
const [, teamLabelSchema, organizationLabelSchema] = resourceScopeLabelSchema.options;
/** The scope of a template: never a project. */
export const workflowScopeSchema = z.discriminatedUnion(
  "scopeType",
  [teamScopeSchema, organizationScopeSchema],
  "Choose a team or the whole company.",
);
export type WorkflowScope = z.infer<typeof workflowScopeSchema>;
export const workflowScopeLabelSchema = z.discriminatedUnion("scopeType", [teamLabelSchema, organizationLabelSchema]);
export type WorkflowScopeLabel = z.infer<typeof workflowScopeLabelSchema>;

/**
 * A key the browser makes once (`crypto.randomUUID()`) and never changes when
 * the step or item is moved or renamed: running work is matched by it. A
 * published step keeps the key of the draft.
 */
export const workflowKeySchema = z
  .string("Send a key.")
  .regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, hyphens and underscores in a key.")
  .max(WORKFLOW_KEY_MAX_LENGTH, `Use at most ${WORKFLOW_KEY_MAX_LENGTH} characters.`);

function hasDistinctItems(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

const checklistItemsOf = <Label extends z.ZodType<string>>(label: Label) =>
  z
    .array(z.strictObject({ key: workflowKeySchema, label }))
    .max(WORKFLOW_CHECKLIST_ITEMS_MAX, `Use at most ${WORKFLOW_CHECKLIST_ITEMS_MAX} checklist items.`)
    .refine((items) => hasDistinctItems(items.map(({ key }) => key)), "Use each item key only once.");

/** Fields a draft and a published step have alike. */
const stepRuleShape = {
  stepKey: workflowKeySchema,
  /** What the step should produce; empty for nothing special. */
  expectedOutput: resourceScopeText(WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH),
  evidenceRule: z.enum(WORKFLOW_EVIDENCE_RULES, "Choose the proof."),
  /** Empty for a step without approval. */
  approverRoles: z
    .array(z.enum(WORKFLOW_APPROVER_ROLES, "Choose Director or CTO."))
    .refine(hasDistinctItems, "Choose each role only once."),
  /** WIB calendar days from activation to the due date; `null` for no due date. */
  dueInDays: z
    .number("Enter whole days.")
    .int("Enter whole days.")
    .min(0, "Enter 0 or more days.")
    .max(WORKFLOW_DUE_IN_DAYS_MAX, `Enter at most ${WORKFLOW_DUE_IN_DAYS_MAX} days.`)
    .nullable(),
};
const stepLabelSchema = resourceScopeLine(WORKFLOW_CHECKLIST_LABEL_MAX_LENGTH);
const instructionsSchema = resourceScopeText(WORKFLOW_INSTRUCTIONS_MAX_LENGTH);
const linkedDocumentRequestSchema = z.strictObject({ documentId: resourceScopeIdSchema });

const TOO_MANY_STEPS_MESSAGE = `Use at most ${WORKFLOW_STEPS_MAX} steps.`;
const hasDistinctStepKeys = (steps: readonly { stepKey: string }[]) => hasDistinctItems(steps.map(({ stepKey }) => stepKey));
const REPEATED_STEP_KEY_MESSAGE = "Use each step key only once.";

// ---------------------------------------------------------------------------
// Steps in a request
// ---------------------------------------------------------------------------

/**
 * One step of a draft as it is saved. Every field is sent; title,
 * instructions, item labels and a needed checklist may still be empty.
 */
export const workflowDraftStepRequestSchema = z.strictObject({
  ...stepRuleShape,
  title: resourceScopeLine(WORKFLOW_STEP_TITLE_MAX_LENGTH),
  /** Markdown. */
  instructions: instructionsSchema,
  /** Every item must be ticked, whatever the evidence rule. */
  checklist: checklistItemsOf(stepLabelSchema),
  /**
   * `{documentId}` must be readable by the sender, also when it is stored
   * already; `"keep"` keeps the stored link of this step key without reading
   * it; `null` removes it.
   */
  linkedDocument: z.union([linkedDocumentRequestSchema, z.literal("keep"), z.null()], "Choose a document."),
});
export type WorkflowDraftStepRequest = z.output<typeof workflowDraftStepRequestSchema>;

/** The strict form of a stored step, checked when a template is published; `"keep"` was resolved when it was saved. */
export const workflowStepPublishSchema = z
  .strictObject({
    ...stepRuleShape,
    title: resourceScopeLine(WORKFLOW_STEP_TITLE_MAX_LENGTH).min(1, "Enter a step title."),
    instructions: instructionsSchema.regex(/\S/, "Write the instructions."),
    checklist: checklistItemsOf(stepLabelSchema.min(1, "Name this item.")),
    linkedDocument: linkedDocumentRequestSchema.nullable(),
  })
  .refine(({ evidenceRule, checklist }) => evidenceRule !== "checklist" || checklist.length > 0, {
    path: ["checklist"],
    message: "Add at least one checklist item.",
  });
export type WorkflowStepPublish = z.output<typeof workflowStepPublishSchema>;

/**
 * All steps of a version, in their order. One parse finds every problem; its
 * paths give the field errors `draftSteps.<n>.<field>`, where `n` counts from 0.
 */
export const workflowStepsPublishSchema = z
  .array(workflowStepPublishSchema)
  .min(1, "Add at least one step.")
  // No `.max()`: it would stop before the steps are read and hide their problems.
  .refine((steps) => steps.length <= WORKFLOW_STEPS_MAX, TOO_MANY_STEPS_MESSAGE)
  .refine(hasDistinctStepKeys, REPEATED_STEP_KEY_MESSAGE);

// ---------------------------------------------------------------------------
// Steps in an answer
// ---------------------------------------------------------------------------

/**
 * The document of a step; `null` without one. `restricted` carries neither id
 * nor title: the reader cannot open it, or `knowledge` is off.
 */
export const workflowLinkedDocumentSchema = z
  .discriminatedUnion("state", [
    z.strictObject({ state: z.literal("readable"), documentId: z.string().min(1), title: z.string().min(1) }),
    z.strictObject({ state: z.literal("restricted") }),
  ])
  .nullable();
export type WorkflowLinkedDocument = z.infer<typeof workflowLinkedDocumentSchema>;

const stepViewShape = {
  stepKey: z.string().min(1),
  expectedOutput: z.string(),
  evidenceRule: z.enum(WORKFLOW_EVIDENCE_RULES),
  approverRoles: z.array(z.enum(WORKFLOW_APPROVER_ROLES)),
  dueInDays: z.number().int().min(0).nullable(),
  linkedDocument: workflowLinkedDocumentSchema,
};

/** One step of a draft; its texts may be empty. */
export const workflowDraftStepSchema = z.strictObject({
  ...stepViewShape,
  title: z.string(),
  instructions: z.string(),
  checklist: z.array(z.strictObject({ key: z.string().min(1), label: z.string() })),
});
export type WorkflowDraftStep = z.infer<typeof workflowDraftStepSchema>;

/** One step of a published version, also as a run has pinned it. */
export const workflowStepSchema = z.strictObject({
  ...stepViewShape,
  title: z.string().min(1),
  instructions: z.string().min(1),
  checklist: z.array(z.strictObject({ key: z.string().min(1), label: z.string().min(1) })),
});
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

/**
 * `GET /api/v1/workflows` query (`limit` and `cursor` are read by the shared
 * page request). `scopeType=team` without `teamId` means the templates of
 * every team the caller reads; a hidden team gives the empty page.
 */
export const workflowListQuerySchema = z
  .strictObject({
    scopeType: z.enum(WORKFLOW_SCOPE_TYPES, "Choose a scope.").optional(),
    teamId: resourceScopeIdSchema.optional(),
    /** Absent, the list leaves archived templates out. */
    archived: z.literal("include", "Use include.").optional(),
    /** Matches the name each reader may see. */
    q: resourceScopeSearchTextSchema.optional(),
  })
  .superRefine(resourceScopeQueryRule({ required: false }));
export type WorkflowListQuery = z.output<typeof workflowListQuerySchema>;

const publishedStampSchema = z.strictObject({ version: versionSchema, publishedAt: utcInstantSchema });
const listItemShape = {
  id: z.string().min(1),
  scope: workflowScopeLabelSchema,
  name: z.string().min(1),
  stepCount: z.number().int().min(0).max(WORKFLOW_STEPS_MAX),
  archivedAt: utcInstantSchema.nullable(),
  /** Published, not archived, and the reader may start it in at least one scope. */
  canStart: z.boolean(),
};
const isStartable = ({ published, archivedAt, canStart }: { published: object | null; archivedAt: string | null; canStart: boolean }) =>
  !canStart || (published !== null && archivedAt === null);
const NOT_STARTABLE_MESSAGE = "Only a published template that is not archived starts a run.";

export const workflowListItemSchema = z.discriminatedUnion("access", [
  /** Name and step count are those of the draft. */
  z
    .strictObject({
      ...listItemShape,
      access: z.literal("draft"),
      /** `null` for a template that was never published. */
      published: publishedStampSchema.nullable(),
      unpublishedChanges: z.boolean(),
      updatedAt: utcInstantSchema,
    })
    .refine(isStartable, NOT_STARTABLE_MESSAGE)
    .refine(({ published, unpublishedChanges }) => published !== null || unpublishedChanges, "An unpublished template has unpublished changes."),
  /** Name and step count are those of the published version. */
  z
    .strictObject({
      ...listItemShape,
      access: z.literal("published"),
      stepCount: z.number().int().min(1).max(WORKFLOW_STEPS_MAX),
      published: publishedStampSchema,
    })
    .refine(isStartable, NOT_STARTABLE_MESSAGE),
]);
export type WorkflowListItem = z.infer<typeof workflowListItemSchema>;

/** `GET /api/v1/workflows`: by the name each reader sees, then id. */
export const workflowListResponseSchema = pageSchema(workflowListItemSchema);
export type WorkflowListResponse = z.infer<typeof workflowListResponseSchema>;

// ---------------------------------------------------------------------------
// Versions and detail
// ---------------------------------------------------------------------------

const versionItemShape = {
  version: versionSchema,
  /** `null` only for version 1, which needs no note. */
  changeNote: z.string().min(1).nullable(),
  stepCount: z.number().int().min(1).max(WORKFLOW_STEPS_MAX),
  publishedBy: taskPersonSchema,
  publishedAt: utcInstantSchema,
};
const hasNeededNote = ({ version, changeNote }: { version: number; changeNote: string | null }) =>
  version === 1 || changeNote !== null;
const NOTE_MISSING_MESSAGE = "Every version after the first has a note.";

export const workflowVersionItemSchema = z.strictObject(versionItemShape).refine(hasNeededNote, NOTE_MISSING_MESSAGE);
export type WorkflowVersionItem = z.infer<typeof workflowVersionItemSchema>;

/** One published version with its own name, description and steps in their order; position is index + 1. */
export const workflowVersionDetailSchema = z
  .strictObject({
    ...versionItemShape,
    name: z.string().min(1),
    description: z.string(),
    steps: z.array(workflowStepSchema).refine(hasDistinctStepKeys, REPEATED_STEP_KEY_MESSAGE),
  })
  .refine(hasNeededNote, NOTE_MISSING_MESSAGE)
  .refine(({ stepCount, steps }) => steps.length === stepCount, "The step count is that of the steps.");
export type WorkflowVersionDetail = z.infer<typeof workflowVersionDetailSchema>;

/** `GET /api/v1/workflows/:workflowId/versions/:version`. */
export const workflowVersionResponseSchema = z.strictObject({ ok: z.literal(true), version: workflowVersionDetailSchema });
export type WorkflowVersionResponse = z.infer<typeof workflowVersionResponseSchema>;

const detailShape = {
  id: z.string().min(1),
  scope: workflowScopeLabelSchema,
  archivedAt: utcInstantSchema.nullable(),
  /** Newest first; the first one is `published`. */
  versions: z.array(workflowVersionItemSchema).max(WORKFLOW_VERSIONS_LISTED_MAX),
};
const newestVersionListed = ({ published, versions }: { published: { version: number } | null; versions: { version: number }[] }) =>
  versions[0]?.version === published?.version;
const VERSIONS_MESSAGE = "The newest listed version is the published one.";
const startNeedsVersion = (workflow: {
  published: object | null;
  archivedAt: string | null;
  allowedActions: { start: boolean };
}) => isStartable({ ...workflow, canStart: workflow.allowedActions.start });

/** What the reader may do now; the server decides again on every write. */
export const workflowAllowedActionsSchema = z.strictObject({
  edit: z.boolean(),
  publish: z.boolean(),
  archive: z.boolean(),
  unarchive: z.boolean(),
  /** Start a run in at least one scope, as `canStart` in the list. */
  start: z.boolean(),
});
export type WorkflowAllowedActions = z.infer<typeof workflowAllowedActionsSchema>;

const leaderDetailSchema = z
  .strictObject({
    ...detailShape,
    access: z.literal("draft"),
    published: workflowVersionDetailSchema.nullable(),
    draft: z.strictObject({
      name: z.string().min(1),
      description: z.string(),
      steps: z.array(workflowDraftStepSchema).max(WORKFLOW_STEPS_MAX).refine(hasDistinctStepKeys, REPEATED_STEP_KEY_MESSAGE),
      /** The draft differs from the published version, or nothing is published. */
      unpublishedChanges: z.boolean(),
    }),
    allowedActions: workflowAllowedActionsSchema,
    version: versionSchema,
    updatedAt: utcInstantSchema,
  })
  .refine(newestVersionListed, VERSIONS_MESSAGE)
  .refine(startNeedsVersion, NOT_STARTABLE_MESSAGE)
  .refine(({ published, draft }) => published !== null || draft.unpublishedChanges, "An unpublished template has unpublished changes.")
  .refine(
    ({ archivedAt, allowedActions: { edit, publish, archive, unarchive } }) =>
      archivedAt === null ? !unarchive : !(edit || publish || archive),
    "An archived template can only be unarchived.",
  )
  .refine(({ draft, allowedActions }) => !allowedActions.publish || draft.unpublishedChanges, "There is nothing to publish.");

const publishedReaderDetailSchema = z
  .strictObject({
    ...detailShape,
    access: z.literal("published"),
    published: workflowVersionDetailSchema,
    allowedActions: z.strictObject({
      edit: z.literal(false),
      publish: z.literal(false),
      archive: z.literal(false),
      unarchive: z.literal(false),
      start: z.boolean(),
    }),
  })
  .refine(newestVersionListed, VERSIONS_MESSAGE)
  .refine(startNeedsVersion, NOT_STARTABLE_MESSAGE);

export const workflowDetailSchema = z.discriminatedUnion("access", [leaderDetailSchema, publishedReaderDetailSchema]);
export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;

/** `GET /api/v1/workflows/:workflowId`. */
export const workflowDetailResponseSchema = z.strictObject({ ok: z.literal(true), workflow: workflowDetailSchema });
export type WorkflowDetailResponse = z.infer<typeof workflowDetailResponseSchema>;

// ---------------------------------------------------------------------------
// Commands (`Idempotency-Key` header)
// ---------------------------------------------------------------------------

/** `POST /api/v1/workflows`: a template with an empty draft. */
export const workflowCreateRequestSchema = z.strictObject({
  scope: workflowScopeSchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
});
export type WorkflowCreateRequest = z.output<typeof workflowCreateRequestSchema>;

export const WORKFLOW_EDITABLE_FIELDS = ["name", "description", "draftSteps"] as const;

/** `PATCH /api/v1/workflows/:workflowId`: at least one field; `draftSteps` replaces the whole list. */
export const workflowUpdateRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    name: nameSchema.optional(),
    description: descriptionSchema.optional(),
    draftSteps: z
      .array(workflowDraftStepRequestSchema)
      .max(WORKFLOW_STEPS_MAX, TOO_MANY_STEPS_MESSAGE)
      .refine(hasDistinctStepKeys, REPEATED_STEP_KEY_MESSAGE)
      .optional(),
  })
  .refine((value) => WORKFLOW_EDITABLE_FIELDS.some((field) => value[field] !== undefined), "Change at least one field.");
export type WorkflowUpdateRequest = z.output<typeof workflowUpdateRequestSchema>;

/** `POST /api/v1/workflows/:workflowId/publish`: the saved draft. The note is needed from version 2. */
export const workflowPublishRequestSchema = z.strictObject({
  changeNote: resourceScopeNote(WORKFLOW_CHANGE_NOTE_MAX_LENGTH, "Say what changed.").optional(),
  expectedVersion: expectedVersionSchema,
});
export type WorkflowPublishRequest = z.output<typeof workflowPublishRequestSchema>;

/** Body of `POST /api/v1/workflows/:workflowId/archive` and `.../unarchive`. */
export const workflowVersionedRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type WorkflowVersionedRequest = z.output<typeof workflowVersionedRequestSchema>;

/**
 * Every command: the template now, the version the command committed and its
 * mutation id, which is `null` when nothing had to change. A replay by
 * somebody who no longer leads the scope gets the second shape, without a
 * version of the working row.
 */
export const workflowCommandResponseSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    workflow: leaderDetailSchema,
    version: versionSchema,
    mutationId: z.string().min(1).nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    workflow: publishedReaderDetailSchema,
    mutationId: z.string().min(1).nullable(),
  }),
]);
export type WorkflowCommandResponse = z.infer<typeof workflowCommandResponseSchema>;
