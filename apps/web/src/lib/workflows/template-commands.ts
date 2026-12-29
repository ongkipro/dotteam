import { epochMsToInstant, validateWorkflowSteps, type WorkflowStepDefinition } from "@dotteam/shared";
import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  WORKFLOW_REJECTION_REASONS,
  workflowCreateRequestSchema,
  workflowPublishRequestSchema,
  workflowStepsPublishSchema,
  workflowUpdateRequestSchema,
  workflowVersionedRequestSchema,
  type WorkflowCommandResponse,
  type WorkflowDraftStepRequest,
  type WorkflowRejectionReason,
  type WorkflowStepPublish,
  type WorkflowUpdateRequest,
} from "@dotteam/shared/contracts/workflows";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { MAX_IDENTIFIER_LENGTH, type GuardedChildStatement, type GuardedMutationChanges } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { readScopedRows } from "../coordination/scoped-statements";
import { prepareGuardedMutation, runGuardedCreate, type GuardedMutationFailure } from "../guarded-mutation";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import { workflowReadableSql } from "../permissions/scope-visibility-sql";
import {
  addFieldError,
  emptyFieldErrors,
  fieldError,
  parseCommandRequest,
  requestFieldErrors,
  type ParsedCommandRequest,
} from "../updates/update-request";
import { readWorkflow } from "./template-read";
import {
  openDocumentsSql,
  parseDraftSteps,
  stepFieldErrors,
  type OpenDocumentRow,
  type StoredDraftStep,
} from "./template-steps";

// Workflow template commands (TASK-139, `api.workflows`, FR-08, AC-10,
// AC-INT-03, AC-INT-04, DEC-040, DEC-041): create, save the draft, publish,
// archive and unarchive. Each is one guarded write that decides access, right,
// receipt, version and state in the order of `KP-R2` and again inside the
// batch. What only the stored draft can tell (a link to keep, steps that are
// not ready) is looked up before and answered after all of that. A publication
// copies the draft into a version whose rows no command changes.

export const WORKFLOW_OPERATIONS = {
  created: "workflow.created",
  updated: "workflow.updated",
  published: "workflow.published",
  archived: "workflow.archived",
  unarchived: "workflow.unarchived",
} as const;

export const WORKFLOW_SCOPE_NOT_FOUND_MESSAGE = "Choose a team you can see, or the whole company.";
export const WORKFLOW_DOCUMENT_NOT_READABLE_MESSAGE = "Choose a document you can open.";
export const WORKFLOW_NO_LINK_TO_KEEP_MESSAGE = "This step has no saved link to keep.";
export const WORKFLOW_NOTE_MISSING_MESSAGE = "Say what changed.";

export interface WorkflowCreateCommand {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export interface WorkflowCommand extends WorkflowCreateCommand {
  /** The template id of the path. */
  workflowId: string;
}

export type WorkflowRefusal =
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED" }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: WorkflowRejectionReason };
export type WorkflowOutcome = WorkflowCommandResponse | WorkflowRefusal;

const invalid = (fieldErrors: FieldErrors): WorkflowRefusal => ({ ok: false, code: "VALIDATION_FAILED", fieldErrors });
const rejected = (reason: keyof typeof WORKFLOW_REJECTION_REASONS): WorkflowRefusal => ({
  ok: false,
  code: "TRANSITION_REJECTED",
  reason: WORKFLOW_REJECTION_REASONS[reason],
});
const NOT_FOUND: WorkflowRefusal = { ok: false, code: "NOT_FOUND" };
const VERSION_CONFLICT: WorkflowRefusal = { ok: false, code: "VERSION_CONFLICT" };
/** A hidden and an absent team alike. */
const scopeNotFound = () => invalid(fieldError("scope", WORKFLOW_SCOPE_NOT_FOUND_MESSAGE));

/** The answer of `KP-R2` to a refused write of a template. */
function refusalOf(failure: GuardedMutationFailure): WorkflowRefusal {
  switch (failure.code) {
    case "FORBIDDEN":
    case "NOT_FOUND":
    case "VERSION_CONFLICT":
      return { ok: false, code: failure.code };
    case "IDEMPOTENCY_CONFLICT":
      return {
        ok: false,
        code: failure.code,
        reason: failure.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
      };
    case "PRECONDITION_FAILED":
      switch (failure.condition) {
        case "actor_reads_scope":
          return scopeNotFound();
        case "actor_reads_workflow":
          return NOT_FOUND;
        case "actor_leads_scope":
          return { ok: false, code: "FORBIDDEN" };
        case "not_archived":
          return rejected("archived");
        case "is_archived":
          return rejected("notArchived");
        case "workflow_publishable":
          return rejected("nothingToPublish");
        case "documents_linkable":
          // Reached only when the document opened again before the steps were named.
          return invalid(fieldError("draftSteps", WORKFLOW_DOCUMENT_NOT_READABLE_MESSAGE));
      }
      throw new Error(`workflow command got unexpected root condition ${failure.condition}`);
    case "VALIDATION_FAILED":
      throw new Error(`workflow command got an unexpected refusal: ${failure.fieldErrors.map(({ field }) => field).join()}`);
  }
}

/** The template as the actor may see it now, also on a replay; `null` when they cannot see it any more. */
async function answer(
  d1: D1Database,
  actorId: string,
  workflowId: string,
  version: number,
  mutationId: string | null,
): Promise<WorkflowCommandResponse | null> {
  const workflow = await readWorkflow(d1, actorId, workflowId);
  if (workflow === null) {
    return null;
  }
  return workflow.access === "draft" ? { ok: true, workflow, version, mutationId } : { ok: true, workflow, mutationId };
}

/** `POST /api/v1/workflows`: a template with an empty draft. */
export async function createWorkflow(d1: D1Database, command: WorkflowCreateCommand): Promise<WorkflowOutcome> {
  const parsed = parseCommandRequest(command, workflowCreateRequestSchema);
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { actorId, transport } = command;
  const { scope, name, description = "" } = parsed.request;
  const teamId = scope.scopeType === "team" ? scope.teamId : null;
  // The schema counts characters, the guard UTF-16 units; no stored id is longer.
  if (teamId !== null && teamId.length > MAX_IDENTIFIER_LENGTH) {
    return scopeNotFound();
  }
  const result = await runGuardedCreate(d1, {
    actorId,
    transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: WORKFLOW_OPERATIONS.created,
    resourceTable: "workflow",
    values: { scope_type: scope.scopeType, team_id: teamId, name, name_normalized: normalizeName(name), description },
    rootConditions: [{ kind: "actor_reads_scope" }, { kind: "actor_leads_scope" }],
    requestPayload: parsed.request,
  });
  if (!result.ok) {
    return refusalOf(result);
  }
  const { resourceId, version, mutationId } = result.result;
  return (await answer(d1, actorId, resourceId, version, mutationId)) ?? scopeNotFound();
}

interface StoredTemplate {
  version: number;
  name: string;
  description: string;
  draft_steps_json: string;
  draft_revision: number;
  latest_version: number;
}

async function readStoredTemplate(d1: D1Database, actorId: string, workflowId: string): Promise<StoredTemplate | null> {
  const [[row]] = await readScopedRows<[StoredTemplate[]]>(d1, [
    sql`SELECT "template"."version", "template"."name", "template"."description", "template"."draft_steps_json",
        "template"."draft_revision", "template"."latest_version"
      FROM "workflow" AS "template" WHERE "template"."id" = ${workflowId}
        AND ${visibilitySqlToDrizzle(workflowReadableSql("template", { sql: "?", params: [actorId] }, "reader"))}`,
  ]);
  return row ?? null;
}

interface TemplateChange {
  operation: string;
  changes: GuardedMutationChanges<"workflow">;
  children?: readonly GuardedChildStatement<"workflow">[];
  /** What this command asks beyond reading the template and leading its scope. */
  rootConditions: readonly GuardedRootCondition[];
  /** The write would leave everything as it is. */
  unchanged?: boolean;
  /** What is wrong with the request or the draft, `null` for nothing; the last step of `KP-R2`. */
  problems?: () => Promise<FieldErrors | null> | FieldErrors | null;
}

const REFERENCE_CONDITIONS: readonly string[] = ["documents_linkable", "publish_note_present"];

/**
 * One guarded update of a template, planned from its stored row. The plan
 * holds for that row only, so a write is sent only for the version it was made
 * from.
 */
async function changeTemplate<Request extends { expectedVersion: number }>(
  d1: D1Database,
  command: WorkflowCommand,
  parsed: ParsedCommandRequest<Request>,
  plan: (stored: StoredTemplate, request: Request) => TemplateChange,
): Promise<WorkflowOutcome> {
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { actorId, transport, workflowId } = command;
  const { request, idempotencyKey } = parsed;
  const { expectedVersion } = request;
  const stored = await readStoredTemplate(d1, actorId, workflowId);
  if (stored === null) {
    return NOT_FOUND;
  }
  const { operation, changes, children, rootConditions, unchanged = false, problems = () => null } = plan(stored, request);
  const prepared = await prepareGuardedMutation(d1, {
    actorId,
    transport,
    idempotencyKey,
    operation,
    resourceTable: "workflow",
    resourceId: workflowId,
    expectedVersion,
    changes,
    children,
    rootConditions: [{ kind: "actor_reads_workflow" }, { kind: "actor_leads_scope" }, ...rootConditions],
    requestPayload: request,
  });
  const isReferenceRefusal = (failure: GuardedMutationFailure) =>
    failure.code === "PRECONDITION_FAILED" && REFERENCE_CONDITIONS.includes(failure.condition);

  if (prepared.status === "ready" || (!prepared.result.ok && isReferenceRefusal(prepared.result))) {
    // Access, right, receipt and state are judged; the version is next, then the references.
    if (stored.version !== expectedVersion) {
      return VERSION_CONFLICT;
    }
    const fieldErrors = await problems();
    if (fieldErrors !== null) {
      return invalid(fieldErrors);
    }
    if (unchanged && prepared.status === "ready") {
      return (await answer(d1, actorId, workflowId, expectedVersion, null)) ?? NOT_FOUND;
    }
  }
  const result = prepared.status === "resolved" ? prepared.result : await prepared.commit();
  if (!result.ok) {
    const fieldErrors = isReferenceRefusal(result) ? await problems() : null;
    return fieldErrors === null ? refusalOf(result) : invalid(fieldErrors);
  }
  return (await answer(d1, actorId, workflowId, result.result.version, result.result.mutationId)) ?? NOT_FOUND;
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

/**
 * The request of a save; a problem in its steps names the step. Only a body
 * that the schema itself refused is looked at again, for the paths of its issues.
 */
function parseUpdate(command: WorkflowCommand): ParsedCommandRequest<WorkflowUpdateRequest> {
  const parsed = parseCommandRequest(command, workflowUpdateRequestSchema);
  if (parsed.ok || Object.hasOwn(parsed.fieldErrors, "idempotencyKey") || Object.hasOwn(parsed.fieldErrors, "body")) {
    return parsed;
  }
  const issues = workflowUpdateRequestSchema.safeParse(JSON.parse(command.bodyText)).error?.issues ?? [];
  if (issues.length === 0) {
    return parsed;
  }
  const inSteps = ({ path }: z.core.$ZodIssue) => path[0] === "draftSteps";
  return {
    ok: false,
    fieldErrors: {
      ...requestFieldErrors(new z.ZodError(issues.filter((issue) => !inSteps(issue)))),
      ...stepFieldErrors(issues.filter(inSteps).map((issue) => ({ ...issue, path: issue.path.slice(1) }))),
    },
  };
}

const documentIdOf = ({ linkedDocument }: WorkflowDraftStepRequest): string | null =>
  linkedDocument === null || linkedDocument === "keep" ? null : linkedDocument.documentId;

/** The steps that keep a link their key does not have, or name a document the actor cannot open. */
async function linkProblems(
  d1: D1Database,
  actorId: string,
  steps: readonly WorkflowDraftStepRequest[],
  storedKeys: ReadonlySet<string>,
): Promise<FieldErrors | null> {
  const named = steps.map(documentIdOf).filter((id) => id !== null);
  const [open] =
    named.length === 0
      ? [[]]
      : await readScopedRows<[OpenDocumentRow[]]>(d1, [
          openDocumentsSql(actorId, sql`SELECT "named"."value" FROM json_each(${JSON.stringify(named)}) AS "named"`),
        ]);
  const openIds = new Set(open.map(({ id }) => id));
  const fieldErrors = emptyFieldErrors();
  for (const [index, step] of steps.entries()) {
    const documentId = documentIdOf(step);
    if (step.linkedDocument === "keep" && !storedKeys.has(step.stepKey)) {
      addFieldError(fieldErrors, `draftSteps.${index}.linkedDocument`, WORKFLOW_NO_LINK_TO_KEEP_MESSAGE);
    } else if (documentId !== null && !openIds.has(documentId)) {
      addFieldError(fieldErrors, `draftSteps.${index}.linkedDocument`, WORKFLOW_DOCUMENT_NOT_READABLE_MESSAGE);
    }
  }
  return Object.keys(fieldErrors).length === 0 ? null : fieldErrors;
}

/** `PATCH /api/v1/workflows/:workflowId`: the draft; its steps are replaced as a whole. */
export function updateWorkflow(d1: D1Database, command: WorkflowCommand): Promise<WorkflowOutcome> {
  return changeTemplate(d1, command, parseUpdate(command), (stored, request) => {
    const { name, description, draftSteps } = request;
    const links = new Map(parseDraftSteps(stored.draft_steps_json).map((step) => [step.stepKey, step.linkedDocument]));
    const steps = draftSteps?.map(
      (step): StoredDraftStep => ({
        ...step,
        linkedDocument: step.linkedDocument === "keep" ? (links.get(step.stepKey) ?? null) : step.linkedDocument,
      }),
    );
    const draftStepsJson = steps && JSON.stringify(steps);
    // Only what differs, so the outbox names the columns that changed.
    const edits: GuardedMutationChanges<"workflow"> = {
      ...(name === undefined || name === stored.name ? {} : { name, name_normalized: normalizeName(name) }),
      ...(description === undefined || description === stored.description ? {} : { description }),
      ...(draftStepsJson === undefined || draftStepsJson === stored.draft_steps_json ? {} : { draft_steps_json: draftStepsJson }),
    };
    // The guard takes no longer id, and no document has one: `linkProblems` names its step.
    const documentIds = [...new Set(draftSteps?.map(documentIdOf))].filter(
      (id) => id !== null && id.length <= MAX_IDENTIFIER_LENGTH,
    ) as string[];
    return {
      operation: WORKFLOW_OPERATIONS.updated,
      changes: { ...edits, draft_revision: stored.draft_revision + 1 },
      rootConditions: [
        { kind: "not_archived" },
        ...(documentIds.length === 0 ? [] : [{ kind: "documents_linkable" as const, documentIds }]),
      ],
      unchanged: Object.keys(edits).length === 0,
      problems: () => (draftSteps === undefined ? null : linkProblems(d1, command.actorId, draftSteps, new Set(links.keys()))),
    };
  });
}

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

const stepDefinition = (step: WorkflowStepPublish): WorkflowStepDefinition => ({
  key: step.stepKey,
  title: step.title,
  instructions: step.instructions,
  evidence_rule: step.evidenceRule,
  approver_roles: step.approverRoles,
  doc_id: step.linkedDocument?.documentId ?? null,
  expected_output: step.expectedOutput,
  checklist: step.checklist,
  due_in_days: step.dueInDays,
});

/** The steps of the draft when they can be published, otherwise every problem at once. */
function checkDraft(
  draftStepsJson: string,
): { ok: true; steps: WorkflowStepPublish[] } | { ok: false; fieldErrors: FieldErrors } {
  const parsed = workflowStepsPublishSchema.safeParse(parseDraftSteps(draftStepsJson));
  if (!parsed.success) {
    return { ok: false, fieldErrors: stepFieldErrors(parsed.error.issues) };
  }
  const valid = validateWorkflowSteps(parsed.data.map(stepDefinition));
  return valid.ok
    ? { ok: true, steps: parsed.data }
    : { ok: false, fieldErrors: fieldError("draftSteps", valid.error.message) };
}

/** `POST /api/v1/workflows/:workflowId/publish`: the saved draft as the next version. */
export function publishWorkflow(d1: D1Database, command: WorkflowCommand): Promise<WorkflowOutcome> {
  return changeTemplate(d1, command, parseCommandRequest(command, workflowPublishRequestSchema), (stored, { changeNote }) => {
    const version = stored.latest_version + 1;
    const draft = checkDraft(stored.draft_steps_json);
    const fieldErrors = draft.ok ? emptyFieldErrors() : draft.fieldErrors;
    if (version > 1 && changeNote === undefined) {
      addFieldError(fieldErrors, "changeNote", WORKFLOW_NOTE_MISSING_MESSAGE);
    }
    const children: GuardedChildStatement<"workflow">[] = draft.ok
      ? [
          {
            kind: "insert",
            table: "workflow_version",
            values: {
              version,
              name: stored.name,
              name_normalized: normalizeName(stored.name),
              description: stored.description,
              change_note: changeNote ?? null,
              step_count: draft.steps.length,
            },
          },
          ...draft.steps.map((step, index) => ({
            kind: "insert" as const,
            table: "workflow_version_step" as const,
            values: {
              id: crypto.randomUUID(),
              version,
              position: index + 1,
              step_key: step.stepKey,
              title: step.title,
              instructions: step.instructions,
              expected_output: step.expectedOutput,
              evidence_rule: step.evidenceRule,
              checklist_json: JSON.stringify(step.checklist),
              approver_roles_json: JSON.stringify(step.approverRoles),
              due_in_days: step.dueInDays,
              doc_id: step.linkedDocument?.documentId ?? null,
            },
          })),
        ]
      : [];
    return {
      operation: WORKFLOW_OPERATIONS.published,
      changes: { latest_version: version, published_draft_revision: stored.draft_revision },
      children,
      rootConditions: [
        { kind: "not_archived" },
        { kind: "workflow_publishable" },
        { kind: "publish_note_present", hasNote: changeNote !== undefined },
      ],
      problems: () => (Object.keys(fieldErrors).length === 0 ? null : fieldErrors),
    };
  });
}

// ---------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------

/** `POST /api/v1/workflows/:workflowId/archive`: no new run starts; runs that started go on. */
export function archiveWorkflow(d1: D1Database, command: WorkflowCommand): Promise<WorkflowOutcome> {
  return changeTemplate(d1, command, parseCommandRequest(command, workflowVersionedRequestSchema), () => ({
    operation: WORKFLOW_OPERATIONS.archived,
    changes: { archived_at: epochMsToInstant(Date.now()), archived_by_user_id: command.actorId },
    rootConditions: [{ kind: "not_archived" }],
  }));
}

/** `POST /api/v1/workflows/:workflowId/unarchive`. */
export function unarchiveWorkflow(d1: D1Database, command: WorkflowCommand): Promise<WorkflowOutcome> {
  return changeTemplate(d1, command, parseCommandRequest(command, workflowVersionedRequestSchema), () => ({
    operation: WORKFLOW_OPERATIONS.unarchived,
    changes: { archived_at: null, archived_by_user_id: null },
    rootConditions: [{ kind: "is_archived" }],
  }));
}
