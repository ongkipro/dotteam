import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  TASK_EDITABLE_ITEM_STATUSES,
  TASK_FLOW_REJECTION_REASONS,
  TASK_ID_MAX_LENGTH,
  type TaskDetail,
  type TaskFlowRejectionReason,
} from "@dotteam/shared/contracts/tasks";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedFieldError, GuardedResourceTable } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { auditEvent, mutationReceipt } from "../../db/schema";
import type { GuardedMutationResult } from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { loadVisibleTask, type VisibleTask } from "../permissions/task-visibility";
import {
  BODY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_MISSING_MESSAGE,
  createProjectFieldErrors,
} from "../projects/project-create";
import { findTaskDetail } from "./task-read";

// Shared steps of the TASK-063 task-flow commands (`domain.task-flow`):
// transitions, evidence and checklist. Order of checks, as in TASK-060: an
// inactive actor (403) or a role without the command (403), the
// Idempotency-Key and body (422), then the task through the TASK-050
// predicate (hidden = absent, 404); each command then checks its own row,
// authority and rules before one TASK-057 guarded write.
//
// Replays. A command whose actor already committed a receipt under this
// Idempotency-Key for the same operation and row is a replay: its rules over
// the current state are skipped (only access and authority are rechecked,
// docs/spec/07), and the values the server derived when it committed (the
// time of the change, the prior status, notification recipients, a
// checklist position or a deleted item's label) are read back from that
// write's own `audit_event` payload, which holds exactly the `changes`/
// `values` and `children` the receipt digest covers. The rebuilt command then
// digests to the stored receipt only when the request fields match, so the
// guard replays it; any other request with the key is a payload mismatch. A
// receipt makes the guard write nothing, so values read back are never
// written again.

/** Same rule as the guard's key check, so a bad key never reaches the guard. */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export const TASK_FLOW_STORED_DATA_MESSAGE = "This change cannot be saved. Reload and try again.";

/** A dependency that would close a cycle, including a task on itself (TASK-083). */
export const TASK_DEPENDENCY_CYCLE_MESSAGE = "This link would create a dependency cycle.";

export interface TaskFlowCommandBase {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
  taskId: string;
  /** Server clock (epoch ms) for change times; defaults to `Date.now()`. */
  now?: number;
}

export type TaskFlowOutcome =
  | {
      ok: true;
      /** `true` when a committed command with the same key and payload was returned. */
      replayed: boolean;
      task: TaskDetail;
      /** The written evidence or checklist row; `null` when the written row is the task. */
      itemId: string | null;
      /** New version of the written row. */
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: TaskFlowRejectionReason }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

export const FORBIDDEN: TaskFlowOutcome = { ok: false, code: "FORBIDDEN" };
export const NOT_FOUND: TaskFlowOutcome = { ok: false, code: "NOT_FOUND" };
export const VERSION_CONFLICT: TaskFlowOutcome = { ok: false, code: "VERSION_CONFLICT" };

export function rejected(reason: TaskFlowRejectionReason): TaskFlowOutcome {
  return { ok: false, code: "TRANSITION_REJECTED", reason };
}

export function invalid(fieldErrors: FieldErrors): TaskFlowOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
}

/**
 * A command after its checks: already decided (`resolved`), or ready to run
 * its single guarded write (`ready`). Exposed so tests can land a concurrent
 * write between these checks and `commit()`, proving the command attaches
 * its root conditions. Such a race is decided by the guard's own pre-read in
 * `commit()`; the window between that pre-read and the batch is closed by
 * the same conditions in the `UPDATE … WHERE`, proved by TASK-057's
 * `d1-mutation-execution-conditions` tests.
 */
export type PreparedTaskFlowCommand =
  | { status: "resolved"; outcome: TaskFlowOutcome }
  | { status: "ready"; commit: () => Promise<TaskFlowOutcome> };

export function decided(outcome: TaskFlowOutcome): PreparedTaskFlowCommand {
  return { status: "resolved", outcome };
}

export function settlePrepared(prepared: PreparedTaskFlowCommand): Promise<TaskFlowOutcome> | TaskFlowOutcome {
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

export interface LoadedFlowCommand<Request> {
  db: DotteamDb;
  scope: ActorScope;
  idempotencyKey: string;
  request: Request;
  task: VisibleTask;
}

/**
 * Active actor and role authority (403), the key and the body (422), then the
 * task through the predicate (404).
 */
export async function loadFlowCommand<Request>(
  d1: D1Database,
  command: TaskFlowCommandBase,
  schema: z.ZodType<Request, unknown>,
  authorize: (scope: ActorScope) => boolean = () => true,
): Promise<{ ok: true; loaded: LoadedFlowCommand<Request> } | { ok: false; outcome: TaskFlowOutcome }> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null || !authorize(scope)) {
    return { ok: false, outcome: FORBIDDEN };
  }
  const { idempotencyKey } = command;
  if (idempotencyKey === undefined || idempotencyKey === "") {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_MISSING_MESSAGE] }) };
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_INVALID_MESSAGE] }) };
  }
  const body = parseJson(command.bodyText);
  if (!body.ok) {
    return { ok: false, outcome: invalid({ body: [BODY_INVALID_MESSAGE] }) };
  }
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) {
    // Prototype-free accumulator: an unknown key named `constructor` or
    // `__proto__` is an ordinary field error (f3827a9).
    return { ok: false, outcome: invalid(createProjectFieldErrors(parsed.error)) };
  }
  const task = isPathId(command.taskId) ? await loadVisibleTask(db, scope, command.taskId) : null;
  if (task === null) {
    return { ok: false, outcome: NOT_FOUND };
  }
  return { ok: true, loaded: { db, scope, idempotencyKey, request: parsed.data, task } };
}

/** A path id the guard could store (1-128 characters); anything else names no row. */
export function isPathId(value: string): boolean {
  return value.length > 0 && value.length <= TASK_ID_MAX_LENGTH;
}

/** The conditions every task-flow write carries. */
export function baseConditions(): GuardedRootCondition[] {
  return [{ kind: "actor_sees_project" }, { kind: "project_accepts_task_writes" }];
}

/** Evidence and checklist writes: the base conditions and the editable task statuses. */
export function itemConditions(): GuardedRootCondition[] {
  return [...baseConditions(), { kind: "task_in_statuses", statuses: TASK_EDITABLE_ITEM_STATUSES }];
}

/** Whether the task status lets evidence and checklist items change. */
export function isItemEditableStatus(status: VisibleTask["status"]): boolean {
  return (TASK_EDITABLE_ITEM_STATUSES as readonly string[]).includes(status);
}

/** A committed command of this actor under one Idempotency-Key, with its audit payload. */
export interface CommittedCommand {
  operation: string;
  resourceType: string;
  resourceId: string;
  /** The `audit_event.payload_json` of that write, parsed; `null` when unreadable. */
  payload: Record<string, unknown> | null;
}

/**
 * The receipt this actor stored under `idempotencyKey`, joined to the audit
 * event of the same mutation and row. Reads the unique (actor, key) receipt
 * and the indexed `audit_event.mutation_id`; never writes.
 */
export async function findCommittedCommand(
  db: DotteamDb,
  actorId: string,
  idempotencyKey: string,
): Promise<CommittedCommand | null> {
  const [row] = await db
    .select({
      operation: mutationReceipt.operation,
      resourceType: mutationReceipt.resourceType,
      resourceId: mutationReceipt.resourceId,
      payloadJson: auditEvent.payloadJson,
    })
    .from(mutationReceipt)
    .innerJoin(
      auditEvent,
      and(
        eq(auditEvent.mutationId, mutationReceipt.mutationId),
        eq(auditEvent.resourceType, mutationReceipt.resourceType),
        eq(auditEvent.resourceId, mutationReceipt.resourceId),
      ),
    )
    .where(and(eq(mutationReceipt.actorId, actorId), eq(mutationReceipt.idempotencyKey, idempotencyKey)))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(row.payloadJson) as unknown;
  } catch {
    payload = null;
  }
  return {
    operation: row.operation,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    payload: isRecord(payload) ? payload : null,
  };
}

/**
 * The audit payload of a committed `operation` on `resourceTable`; with
 * `resourceId`, only when it wrote that row. `null` when there is none.
 */
export function committedPayloadOf(
  committed: CommittedCommand | null,
  operation: string,
  resourceTable: GuardedResourceTable,
  resourceId?: string,
): Record<string, unknown> | null {
  if (
    committed === null ||
    committed.operation !== operation ||
    committed.resourceType !== resourceTable ||
    (resourceId !== undefined && committed.resourceId !== resourceId)
  ) {
    return null;
  }
  return committed.payload;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An own property of a parsed payload object, or `undefined`. */
export function ownField(record: unknown, key: string): unknown {
  return isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The child statements of a parsed payload (`children`), or none. */
export function payloadChildren(payload: Record<string, unknown> | null): Record<string, unknown>[] {
  const children = ownField(payload, "children");
  return Array.isArray(children) ? children.filter(isRecord) : [];
}

/** A string value of a payload's `changes` or `values`, or `undefined`. */
export function payloadColumn(
  payload: Record<string, unknown> | null,
  section: "changes" | "values",
  column: string,
): unknown {
  return ownField(ownField(payload, section), column);
}

/** Request field of each guarded evidence and checklist column (own keys only). */
const GUARD_COLUMN_FIELDS: Readonly<Record<string, string>> = {
  url: "url",
  label: "label",
  file_revision_id: "fileRevisionId",
  required: "required",
  position: "position",
};

/**
 * Field errors the guard reports after request validation passed (a stored
 * data rule, a missing referenced row); the message stays generic.
 */
function guardFieldErrors(errors: readonly GuardedFieldError[]): FieldErrors {
  const fieldErrors = Object.create(null) as FieldErrors;
  for (const { field } of errors) {
    const [head, column] = field.split(".");
    const requestField =
      (head === "values" || head === "changes") && column !== undefined && Object.hasOwn(GUARD_COLUMN_FIELDS, column)
        ? (GUARD_COLUMN_FIELDS[column] ?? "body")
        : "body";
    fieldErrors[requestField] = [TASK_FLOW_STORED_DATA_MESSAGE];
  }
  return fieldErrors;
}

/**
 * Maps the guard result to the outcome; a success re-reads the task under the
 * caller's current visibility (also on replay). `statusCondition` is what a
 * failed `task_in_statuses` means for this command.
 */
export async function settleFlow(
  db: DotteamDb,
  scope: ActorScope,
  taskId: string,
  result: GuardedMutationResult,
  options: { statusCondition: TaskFlowOutcome; writesItem: boolean },
): Promise<TaskFlowOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid(guardFieldErrors(result.fieldErrors));
      case "FORBIDDEN":
      case "NOT_FOUND":
      case "VERSION_CONFLICT":
        return { ok: false, code: result.code };
      case "IDEMPOTENCY_CONFLICT":
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          reason: result.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
        };
      case "PRECONDITION_FAILED":
        switch (result.condition) {
          case "actor_sees_project":
            // Hidden = absent (AC-14).
            return NOT_FOUND;
          case "project_accepts_task_writes":
            return rejected(TASK_FLOW_REJECTION_REASONS.projectClosed);
          case "task_in_statuses":
            return options.statusCondition;
          case "evidence_is_candidate":
            // Another person accepted or withdrew it first (TASK-129).
            return VERSION_CONFLICT;
          case "task_has_ready_evidence":
            return rejected(TASK_FLOW_REJECTION_REASONS.evidenceRequired);
          case "task_criteria_satisfied":
            return rejected(TASK_FLOW_REJECTION_REASONS.criteriaNotSatisfied);
          case "task_no_open_required_blocker":
            return rejected(TASK_FLOW_REJECTION_REASONS.requiredBlockerOpen);
          case "task_actor_eligible":
            // A leader demoted, or a reviewer replaced, after the checks (TASK-083).
            return FORBIDDEN;
          case "task_predecessors_complete":
            return rejected(TASK_FLOW_REJECTION_REASONS.dependencyIncomplete);
          case "task_dependency_acyclic":
            return invalid({ predecessorTaskId: [TASK_DEPENDENCY_CYCLE_MESSAGE] });
          default:
            throw new Error(`task flow command got unexpected root condition ${result.condition}`);
        }
    }
  }
  const current = await findTaskDetail(db, scope, taskId);
  if (current === null) {
    return NOT_FOUND;
  }
  return {
    ok: true,
    replayed: result.replayed,
    task: current,
    itemId: options.writesItem ? result.result.resourceId : null,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}
