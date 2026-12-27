import {
  GUARDED_RESOURCE_TABLES,
  MAX_CHILD_STATEMENTS,
  MAX_IDENTIFIER_LENGTH,
  guardedCreateRequiresOwner,
  guardedTableSpec,
  isGuardedChildTableName,
  isGuardedResourceTable,
  isPlainRecord,
  validateGuardedActorBinding,
  validateGuardedCreate,
  validateGuardedUpdate,
  type GuardedChildStatement,
  type GuardedCreateValues,
  type GuardedFieldError,
  type GuardedMutationChanges,
  type GuardedResourceTable,
} from "../db/guarded-columns";
import {
  MAX_COMPOSITE_STEPS,
  MUTATION_TRANSPORTS,
  buildGuardedCompositeBatch,
  buildGuardedCreateBatch,
  buildGuardedMutationBatch,
  executeGuardedMutationBatch,
  readGuardedMutationState,
  type D1ConstraintViolation,
  type GuardedMutationPlan,
  type GuardedMutationState,
  type GuardedResourceRef,
  type GuardedStepRootCondition,
  type AnyGuardedUpdateStep,
  type MutationTransport,
  type StoredMutationReceipt,
  type StoredMutationResult,
} from "../db/guarded-mutation-batch";
import { isConversationAccessKind } from "../db/guarded-conversation-conditions";
import {
  GUARDED_VISIBILITY_CONDITION_KINDS,
  orderGuardedRootConditions,
  validateCompositeStepRootConditions,
  validateGuardedRootConditions,
  type GuardedConditionSubject,
  type GuardedRootCondition,
  type GuardedRootConditionKind,
} from "../db/guarded-root-conditions";
import { canonicalJson, sha256PayloadDigest } from "./payload-digest";

// Orchestration of guarded mutations (TASK-006, TASK-036): validate, digest,
// check the actor, the idempotency receipt and any create, update or
// composite-step root conditions, then run the single guarded D1 batch
// (update, create or composite) and classify a rejected batch. Error codes
// follow docs/spec/07 §Concurrency, retries and jobs.

export type GuardedMutationErrorCode =
  | "VALIDATION_FAILED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "PRECONDITION_FAILED";

interface GuardedCommandBase {
  /** `user.id` of the acting user; only an active `member` row may write. */
  actorId: string;
  transport: MutationTransport;
  /** Caller-created, non-secret operation key, reused on every retry. */
  idempotencyKey: string;
  /** Domain operation name, stored as audit action and outbox event type. */
  operation: string;
}

export interface GuardedUpdateCommandStep<TTable extends GuardedResourceTable> {
  resourceTable: TTable;
  resourceId: string;
  expectedVersion: number;
  /** May be empty when `children` has at least one statement; the root still bumps `version`. */
  changes: GuardedMutationChanges<TTable>;
  children?: readonly GuardedChildStatement<TTable>[];
  /**
   * Allowlisted conditions the root UPDATE must also satisfy, checked in SQL
   * in the same transaction as the write and rendered against this row's id:
   * update-shape kinds on a single update (TASK-040), composite-step kinds on
   * a composite step (TASK-051). Like create conditions they gate the write
   * and are not part of the payload digest, so a stored receipt still replays.
   */
  rootConditions?: readonly GuardedRootCondition[];
}

export type AnyGuardedUpdateCommandStep = {
  [TTable in GuardedResourceTable]: GuardedUpdateCommandStep<TTable>;
}[GuardedResourceTable];

export type GuardedMutationCommand<TTable extends GuardedResourceTable> = GuardedCommandBase &
  GuardedUpdateCommandStep<TTable> & {
  /**
   * The caller's request when values, changes or children are derived from
   * server state (TASK-064 check-ins and update amendments, as TASK-051 for
   * composites). The payload digest then covers the operation, the resource
   * table (and an update's row id) and this request instead of the derived
   * write, so a retry of a committed command replays although its derived
   * write changed since. It must bind everything that decides the write from
   * the state. Absent: the digest covers the write itself, as before.
   */
  requestPayload?: unknown;
  };

export interface GuardedCreateCommand<TTable extends GuardedResourceTable> extends GuardedCommandBase {
  resourceTable: TTable;
  /**
   * Column values of the new root row; its id and creator column are bound by
   * the guard. An owner-only flag set to 1 needs an active `owner` actor.
   */
  values: GuardedCreateValues<TTable>;
  children?: readonly GuardedChildStatement<TTable>[];
  /**
   * Allowlisted conditions the root INSERT must also satisfy, checked in SQL
   * in the same transaction as the write. They gate the write and are not
   * part of the payload digest, so a stored receipt still replays.
   */
  rootConditions?: readonly GuardedRootCondition[];
  /**
   * The caller's request when values, changes or children are derived from
   * server state (TASK-064 check-ins and update amendments, as TASK-051 for
   * composites). The payload digest then covers the operation, the resource
   * table (and an update's row id) and this request instead of the derived
   * write, so a retry of a committed command replays although its derived
   * write changed since. It must bind everything that decides the write from
   * the state. Absent: the digest covers the write itself, as before.
   */
  requestPayload?: unknown;
}

export interface GuardedCompositeCommand extends GuardedCommandBase {
  /** Distinct rows; all commit together or none does. */
  steps: readonly AnyGuardedUpdateCommandStep[];
  /**
   * The caller's request when the steps are derived from server state
   * (TASK-051 member commands). The payload digest then covers the operation
   * and this request instead of the steps, so a retry of a committed command
   * replays although its derived steps (project versions) changed since. It
   * must bind everything that decides the steps from the state: the target,
   * the reason, the expected version and any caller-chosen transfers. The
   * digest also covers `auditReason`, so a retry with another stored reason
   * never replays.
   */
  requestPayload?: unknown;
  /** Non-empty audit reason (suspension, removal), stored in every step's audit payload. */
  auditReason?: string;
}

export interface GuardedMutationSuccess {
  ok: true;
  /** `true` when an earlier committed receipt was returned and nothing was written. */
  replayed: boolean;
  result: StoredMutationResult;
}

export type GuardedMutationFailure =
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: GuardedFieldError[] }
  | { ok: false; code: "FORBIDDEN" }
  /** `stepIndex` names the composite step whose row is missing. */
  | { ok: false; code: "NOT_FOUND"; stepIndex?: number }
  /** `stepIndex` names the first stale composite step. */
  | { ok: false; code: "VERSION_CONFLICT"; currentVersion: number; stepIndex?: number }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      /** `payload_mismatch`: same key, different payload. `replay_window_expired`: key older than 24 h. */
      reason: "payload_mismatch" | "replay_window_expired";
    }
  /**
   * The actor may write, but a root condition does not hold; nothing was
   * written. `stepIndex` names the composite step whose condition failed;
   * `userId` names the member of a failed `eligible_task_member`.
   */
  | {
      ok: false;
      code: "PRECONDITION_FAILED";
      condition: GuardedRootConditionKind;
      stepIndex?: number;
      userId?: string;
    };

export type GuardedMutationResult = GuardedMutationSuccess | GuardedMutationFailure;

/**
 * A command after validation and the receipt/actor pre-check: either already
 * decided (`resolved`) or ready to run its single guarded batch (`ready`).
 */
export type PreparedGuardedMutation =
  | { status: "resolved"; result: GuardedMutationResult }
  | { status: "ready"; commit: () => Promise<GuardedMutationResult> };

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
/** Upper bound of a composite audit reason (UTF-16 code units). */
export const MAX_AUDIT_REASON_LENGTH = 500;

/** Validates, pre-checks and commits one guarded update. */
export async function runGuardedMutation<TTable extends GuardedResourceTable>(
  d1: D1Database,
  command: GuardedMutationCommand<TTable>,
): Promise<GuardedMutationResult> {
  return settle(await prepareGuardedMutation(d1, command));
}

/** Validates, pre-checks and commits one guarded create. */
export async function runGuardedCreate<TTable extends GuardedResourceTable>(
  d1: D1Database,
  command: GuardedCreateCommand<TTable>,
): Promise<GuardedMutationResult> {
  return settle(await prepareGuardedCreate(d1, command));
}

/** Validates, pre-checks and commits one guarded composite. */
export async function runGuardedComposite(
  d1: D1Database,
  command: GuardedCompositeCommand,
): Promise<GuardedMutationResult> {
  return settle(await prepareGuardedComposite(d1, command));
}

function settle(prepared: PreparedGuardedMutation): Promise<GuardedMutationResult> | GuardedMutationResult {
  return prepared.status === "resolved" ? prepared.result : prepared.commit();
}

/**
 * Validates a guarded update, computes its payload digest and reads actor
 * status and any stored receipt. Exposed separately from `runGuardedMutation`
 * so callers and tests can observe the window between the pre-check and the
 * batch, where concurrent writers race; the batch guard alone decides that race.
 */
export async function prepareGuardedMutation<TTable extends GuardedResourceTable>(
  d1: D1Database,
  command: GuardedMutationCommand<TTable>,
): Promise<PreparedGuardedMutation> {
  const step = command as AnyGuardedUpdateCommandStep;
  const fieldErrors = [...validateCommandBase(command), ...validateUpdateStep(step, "", command.actorId)];
  if (isGuardedResourceTable(step.resourceTable)) {
    fieldErrors.push(
      ...validateGuardedRootConditions(step.resourceTable, command.rootConditions, "rootConditions", "update"),
    );
  }
  const children = nonEmpty(step.children);
  return prepareGuarded(d1, {
    command,
    fieldErrors,
    shape: "update",
    requireOwner: false,
    rootConditions: fieldErrors.length === 0 ? orderGuardedRootConditions(command.rootConditions) : [],
    stepRootConditions: [],
    rootResourceId: step.resourceId,
    rootSubject: { table: step.resourceTable, rowId: step.resourceId },
    digestPayload: () =>
      command.requestPayload !== undefined
        ? {
            operation: command.operation,
            resourceType: step.resourceTable,
            resourceId: step.resourceId,
            request: command.requestPayload,
          }
        : {
            operation: command.operation,
            resourceType: step.resourceTable,
            resourceId: step.resourceId,
            expectedVersion: step.expectedVersion,
            changes: step.changes,
            children,
          },
    resources: () => [{ resourceTable: step.resourceTable, resourceId: step.resourceId }],
    expectedVersions: () => [step.expectedVersion],
    buildPlan: (identity) =>
      buildGuardedMutationBatch(d1, {
        ...identity,
        ...updateStepPayloads(step),
        rootConditions: command.rootConditions,
      }),
  });
}

/** Like `prepareGuardedMutation`, for a create of a new root row with optional children. */
export async function prepareGuardedCreate<TTable extends GuardedResourceTable>(
  d1: D1Database,
  command: GuardedCreateCommand<TTable>,
): Promise<PreparedGuardedMutation> {
  const fieldErrors = validateCommandBase(command);
  if (!isGuardedResourceTable(command.resourceTable)) {
    fieldErrors.push(resourceTableError());
  } else {
    fieldErrors.push(
      ...validateGuardedCreate(command.resourceTable, command.values, command.children),
      ...validateGuardedRootConditions(command.resourceTable, command.rootConditions),
      ...validateGuardedActorBinding(
        command.resourceTable,
        command.values,
        command.children,
        command.actorId,
        "values",
      ),
    );
  }
  const children = nonEmpty(command.children);
  // The digest excludes the generated id, so a retry with the same key replays.
  const resourceId = crypto.randomUUID();
  return prepareGuarded(d1, {
    command,
    fieldErrors,
    shape: "create",
    requireOwner:
      fieldErrors.length === 0 && guardedCreateRequiresOwner(command.resourceTable, command.values),
    rootConditions: fieldErrors.length === 0 ? orderGuardedRootConditions(command.rootConditions) : [],
    stepRootConditions: [],
    rootSubject: { table: command.resourceTable, createValues: command.values },
    digestPayload: () =>
      command.requestPayload !== undefined
        ? { operation: command.operation, resourceType: command.resourceTable, request: command.requestPayload }
        : {
            operation: command.operation,
            resourceType: command.resourceTable,
            values: command.values,
            children,
          },
    resources: () => [],
    expectedVersions: () => [],
    buildPlan: (identity) =>
      buildGuardedCreateBatch(d1, {
        ...identity,
        resourceTable: command.resourceTable,
        resourceId,
        values: command.values,
        children: command.children,
        rootConditions: command.rootConditions,
        auditPayloadJson: canonicalJson({ values: auditedValues(command), children }),
        outboxPayloadJson: canonicalJson({ values: auditedValues(command), children }),
      }),
  });
}

/** Like `prepareGuardedMutation`, for several updates under one mutation id. */
export async function prepareGuardedComposite(
  d1: D1Database,
  command: GuardedCompositeCommand,
): Promise<PreparedGuardedMutation> {
  const fieldErrors = [
    ...validateCommandBase(command),
    ...validateCompositeSteps(command.steps, command.actorId),
    ...validateAuditReason(command.auditReason),
  ];
  const steps = Array.isArray(command.steps) ? command.steps : [];
  const { auditReason, requestPayload } = command;
  return prepareGuarded(d1, {
    command,
    fieldErrors,
    shape: "composite",
    requireOwner: false,
    rootConditions: [],
    stepRootConditions:
      fieldErrors.length === 0
        ? steps.flatMap((step, stepIndex) =>
            orderGuardedRootConditions(step.rootConditions).map((condition) => ({
              stepIndex,
              resourceTable: step.resourceTable,
              resourceId: step.resourceId,
              condition,
            })),
          )
        : [],
    digestPayload: () =>
      requestPayload !== undefined
        ? { operation: command.operation, auditReason, request: requestPayload }
        : {
            operation: command.operation,
            auditReason,
            steps: steps.map((step) => ({
              resourceType: step.resourceTable,
              resourceId: step.resourceId,
              expectedVersion: step.expectedVersion,
              changes: step.changes,
              children: nonEmpty(step.children),
            })),
          },
    resources: () =>
      steps.map((step) => ({ resourceTable: step.resourceTable, resourceId: step.resourceId })),
    expectedVersions: () => steps.map((step) => step.expectedVersion),
    buildPlan: (identity) =>
      buildGuardedCompositeBatch(d1, {
        ...identity,
        steps: steps.map((step) => updateStepPayloads(step, auditReason)),
      }),
  });
}

type CommandShape = "update" | "create" | "composite";

interface GuardedPreparation {
  command: GuardedCommandBase;
  fieldErrors: GuardedFieldError[];
  shape: CommandShape;
  /** The actor must be an active `owner`; the batch enforces the same in SQL. */
  requireOwner: boolean;
  /** Root conditions in canonical order; always empty for composites. */
  rootConditions: readonly GuardedRootCondition[];
  /** Composite-step conditions, per step in canonical order; empty for other shapes. */
  stepRootConditions: readonly (GuardedStepRootCondition & { stepIndex: number })[];
  /** The updated row an update condition is about; absent for creates and composites. */
  rootResourceId?: string;
  /** The written row a daily-execution condition is about; absent for composites. */
  rootSubject?: GuardedConditionSubject;
  digestPayload: () => unknown;
  resources: () => GuardedResourceRef[];
  expectedVersions: () => number[];
  buildPlan: (identity: {
    mutationId: string;
    actorId: string;
    transport: MutationTransport;
    idempotencyKey: string;
    operation: string;
    payloadDigest: string;
  }) => GuardedMutationPlan;
}

async function prepareGuarded(
  d1: D1Database,
  preparation: GuardedPreparation,
): Promise<PreparedGuardedMutation> {
  if (preparation.fieldErrors.length > 0) {
    return {
      status: "resolved",
      result: { ok: false, code: "VALIDATION_FAILED", fieldErrors: preparation.fieldErrors },
    };
  }
  const { command, shape } = preparation;
  const payloadDigest = await sha256PayloadDigest(preparation.digestPayload());
  const stateQuery = {
    actorId: command.actorId,
    idempotencyKey: command.idempotencyKey,
    resources: preparation.resources(),
    rootConditions: preparation.rootConditions,
    rootResourceId: preparation.rootResourceId,
    rootSubject: preparation.rootSubject,
    stepRootConditions: preparation.stepRootConditions,
  };

  const actorAllowed = (state: GuardedMutationState): boolean =>
    state.actorStatus === "active" && (!preparation.requireOwner || state.actorRole === "owner");

  // A failed visibility condition (`actor_sees_project`, `actor_sees_handover`)
  // first, so a hidden row never reports another failure (AC-14); otherwise
  // the first root condition (canonical order), then the first composite-step
  // condition (step order), that does not hold, or `null`.
  const failedCondition = (state: GuardedMutationState): GuardedMutationFailure | null => {
    const isVisibility = (condition: GuardedRootCondition) =>
      GUARDED_VISIBILITY_CONDITION_KINDS.includes(condition.kind);
    const failedRoot = (visibilityOnly: boolean) =>
      preparation.rootConditions.find(
        (condition, index) => state.rootConditionsHold[index] === false && (!visibilityOnly || isVisibility(condition)),
      );
    const failedStep = (visibilityOnly: boolean) =>
      preparation.stepRootConditions.find(
        (step, index) =>
          state.stepRootConditionsHold[index] === false && (!visibilityOnly || isVisibility(step.condition)),
      );
    for (const visibilityOnly of [true, false]) {
      const condition = failedRoot(visibilityOnly);
      if (condition !== undefined) {
        return condition.kind === "eligible_task_member"
          ? { ok: false, code: "PRECONDITION_FAILED", condition: condition.kind, userId: condition.userId }
          : { ok: false, code: "PRECONDITION_FAILED", condition: condition.kind };
      }
      const stepCondition = failedStep(visibilityOnly);
      if (stepCondition !== undefined) {
        return {
          ok: false,
          code: "PRECONDITION_FAILED",
          condition: stepCondition.condition.kind,
          stepIndex: stepCondition.stepIndex,
        };
      }
    }
    return null;
  };

  /** A failed visibility condition, which outranks NOT_FOUND and VERSION_CONFLICT. */
  const isHiddenFailure = (failure: GuardedMutationFailure | null): failure is GuardedMutationFailure =>
    failure?.code === "PRECONDITION_FAILED" && GUARDED_VISIBILITY_CONDITION_KINDS.includes(failure.condition);

  // `HM-R2`: access to a room (steps 4 and 5) is decided before the stored
  // receipt (step 6), so a replay after losing the room returns no receipt.
  const deniedConversation = (state: GuardedMutationState): GuardedMutationFailure | null => {
    const denied = preparation.rootConditions.find(
      (condition, index) => state.rootConditionsHold[index] === false && isConversationAccessKind(condition.kind),
    );
    return denied === undefined ? null : { ok: false, code: "PRECONDITION_FAILED", condition: denied.kind };
  };

  const state = await readGuardedMutationState(d1, stateQuery);
  if (!actorAllowed(state)) {
    return { status: "resolved", result: { ok: false, code: "FORBIDDEN" } };
  }
  const denied = deniedConversation(state);
  if (denied !== null) {
    return { status: "resolved", result: denied };
  }
  if (state.receipt !== null) {
    return { status: "resolved", result: resolveStoredReceipt(state.receipt, payloadDigest) };
  }
  // An actor who cannot see the row (`actor_sees_project`, `actor_sees_handover`) must not
  // learn whether the row exists or what version it is at (AC-14: hidden =
  // absent). Otherwise a missing or stale row outranks a failed condition:
  // such a command still runs its batch, which writes nothing, and the
  // re-read below reports NOT_FOUND or VERSION_CONFLICT first.
  const preconditionFailure = failedCondition(state);
  if (isHiddenFailure(preconditionFailure)) {
    return { status: "resolved", result: preconditionFailure };
  }
  const rowsAtExpectedVersions = preparation
    .expectedVersions()
    .every((version, index) => state.resourceVersions[index] === version);
  if (preconditionFailure !== null && rowsAtExpectedVersions) {
    return { status: "resolved", result: preconditionFailure };
  }

  const commit = async (): Promise<GuardedMutationResult> => {
    const plan = preparation.buildPlan({
      mutationId: crypto.randomUUID(),
      actorId: command.actorId,
      transport: command.transport,
      idempotencyKey: command.idempotencyKey,
      operation: command.operation,
      payloadDigest,
    });
    const outcome = await executeGuardedMutationBatch(d1, plan);
    if (outcome.applied) {
      return { ok: true, replayed: false, result: outcome.result };
    }

    // Nothing was written. Re-read to explain why; a concurrent request with
    // the same key may have committed the receipt this batch lost to.
    const after = await readGuardedMutationState(d1, stateQuery);
    if (!actorAllowed(after)) {
      return { ok: false, code: "FORBIDDEN" };
    }
    const deniedAfter = deniedConversation(after);
    if (deniedAfter !== null) {
      return deniedAfter;
    }
    if (after.receipt !== null) {
      return resolveStoredReceipt(after.receipt, payloadDigest);
    }
    if (outcome.reason === "guard_rejected") {
      // Visibility outranks NOT_FOUND and VERSION_CONFLICT so losing access
      // during a concurrent version bump never leaks the new version (AC-14).
      const afterCondition = failedCondition(after);
      if (isHiddenFailure(afterCondition)) {
        return afterCondition;
      }
    }
    const expectedVersions = preparation.expectedVersions();
    for (const [index, currentVersion] of after.resourceVersions.entries()) {
      const step = shape === "composite" ? { stepIndex: index } : {};
      if (currentVersion === null) {
        return { ok: false, code: "NOT_FOUND", ...step };
      }
      if (currentVersion !== expectedVersions[index]) {
        return { ok: false, code: "VERSION_CONFLICT", currentVersion, ...step };
      }
    }
    if (outcome.reason === "guard_rejected") {
      // The root guard matched no row: a root condition that held at the
      // pre-check may have stopped holding before the batch.
      const conditionFailure = failedCondition(after);
      if (conditionFailure !== null) {
        return conditionFailure;
      }
    }
    if (outcome.reason === "constraint_violated") {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: constraintFieldErrors(outcome.constraint, shape),
      };
    }
    // Only a full rate window opens again by itself: it ended after the batch.
    if (preparation.rootConditions.some((condition) => condition.kind === "conversation_rate_open")) {
      return { ok: false, code: "PRECONDITION_FAILED", condition: "conversation_rate_open" };
    }
    // Actor active, every row at its expected version, every root condition
    // holding and no receipt left: a receipt for this key blocked the guard and
    // was purged before the re-read.
    return { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "replay_window_expired" };
  };

  return { status: "ready", commit };
}

function resolveStoredReceipt(
  receipt: StoredMutationReceipt,
  payloadDigest: string,
): GuardedMutationResult {
  if (!receipt.withinReplayWindow) {
    return { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "replay_window_expired" };
  }
  // An unreadable stored result (for example a retired resource type) can never
  // belong to this payload, because the digest covers the allowlisted type.
  if (receipt.payloadDigest !== payloadDigest || receipt.result === null) {
    return { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" };
  }
  return { ok: true, replayed: true, result: receipt.result };
}

/**
 * Field errors for a constraint the batch hit after validation passed (a
 * concurrent duplicate name, a referenced row that does not exist). A unique
 * violation names a root column or `children` only when the table is
 * allowlisted; anything else is a generic stored-data rule. Never exposes SQL
 * text.
 */
export function constraintFieldErrors(
  constraint: D1ConstraintViolation,
  shape: CommandShape,
): GuardedFieldError[] {
  if (constraint.kind === "unique") {
    const fields = constraint.columns.map((qualified) => {
      const [table, column] = qualified.split(".");
      const isRootColumn =
        isGuardedResourceTable(table) &&
        column !== undefined &&
        Object.hasOwn(guardedTableSpec(table).columns, column);
      if (isRootColumn) {
        return shape === "composite" ? "steps" : `${shape === "create" ? "values" : "changes"}.${column}`;
      }
      return isGuardedChildTableName(table) ? "children" : null;
    });
    if (fields.includes(null)) {
      return [{ field: "row", message: "violates a stored-data rule" }];
    }
    return [...new Set(fields)].map((field) => ({ field: field ?? "row", message: "is already taken" }));
  }
  if (constraint.kind === "foreign_key") {
    return [{ field: "references", message: "references a row that does not exist" }];
  }
  return [{ field: "row", message: "violates a stored-data rule" }];
}

/** The create values an audit or outbox payload may hold: without the table's `unauditedColumns`. */
function auditedValues<TTable extends GuardedResourceTable>(command: GuardedCreateCommand<TTable>): object {
  const hidden = guardedTableSpec(command.resourceTable).unauditedColumns ?? [];
  return Object.fromEntries(Object.entries(command.values).filter(([column]) => !hidden.includes(column)));
}

/**
 * The batch step of a command step, with its canonical audit and outbox
 * payloads; a composite's audit reason goes into the audit payload only.
 */
function updateStepPayloads(step: AnyGuardedUpdateCommandStep, auditReason?: string): AnyGuardedUpdateStep {
  const children = nonEmpty(step.children);
  return {
    resourceTable: step.resourceTable,
    resourceId: step.resourceId,
    expectedVersion: step.expectedVersion,
    changes: step.changes,
    children: step.children,
    rootConditions: step.rootConditions,
    auditPayloadJson: canonicalJson({
      expectedVersion: step.expectedVersion,
      changes: step.changes,
      children,
      reason: auditReason,
    }),
    outboxPayloadJson: canonicalJson({ changes: step.changes, children }),
  } as AnyGuardedUpdateStep;
}

/** `undefined` for a missing or empty list, so digests ignore `children: []`. */
function nonEmpty(items: readonly unknown[] | undefined): readonly unknown[] | undefined {
  return Array.isArray(items) && items.length > 0 ? items : undefined;
}

function resourceTableError(path = "resourceTable"): GuardedFieldError {
  return { field: path, message: `must be one of ${Object.keys(GUARDED_RESOURCE_TABLES).join(", ")}` };
}

function validateCommandBase(command: GuardedCommandBase): GuardedFieldError[] {
  const errors: GuardedFieldError[] = [];
  if (!isBoundedIdentifier(command.actorId)) {
    errors.push(identifierError("actorId"));
  }
  if (!(MUTATION_TRANSPORTS as readonly unknown[]).includes(command.transport)) {
    errors.push({ field: "transport", message: `must be one of ${MUTATION_TRANSPORTS.join(", ")}` });
  }
  if (typeof command.idempotencyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(command.idempotencyKey)) {
    errors.push({
      field: "idempotencyKey",
      message: "must be 1-128 characters of A-Z, a-z, 0-9, '.', '_', ':' or '-'",
    });
  }
  if (!isBoundedIdentifier(command.operation)) {
    errors.push(identifierError("operation"));
  }
  return errors;
}

function validateUpdateStep(
  step: AnyGuardedUpdateCommandStep,
  path: string,
  actorId: string,
): GuardedFieldError[] {
  const at = (name: string) => (path === "" ? name : `${path}.${name}`);
  if (!isPlainRecord(step)) {
    return [{ field: path, message: "must be an object" }];
  }
  const errors: GuardedFieldError[] = [];
  if (!isBoundedIdentifier(step.resourceId)) {
    errors.push(identifierError(at("resourceId")));
  }
  if (!Number.isSafeInteger(step.expectedVersion) || step.expectedVersion < 1) {
    errors.push({ field: at("expectedVersion"), message: "must be an integer >= 1" });
  }
  if (!isGuardedResourceTable(step.resourceTable)) {
    errors.push(resourceTableError(at("resourceTable")));
  } else {
    errors.push(
      ...validateGuardedUpdate(step.resourceTable, step.changes, step.children, path),
      ...validateGuardedActorBinding(step.resourceTable, step.changes, step.children, actorId, "changes", path),
    );
  }
  return errors;
}

function validateCompositeSteps(steps: unknown, actorId: string): GuardedFieldError[] {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_COMPOSITE_STEPS) {
    return [{ field: "steps", message: `must have 1-${MAX_COMPOSITE_STEPS} steps` }];
  }
  const errors: GuardedFieldError[] = [];
  const seen = new Set<string>();
  let childCount = 0;
  for (const [index, step] of (steps as AnyGuardedUpdateCommandStep[]).entries()) {
    const stepErrors = validateUpdateStep(step, `steps[${index}]`, actorId);
    // A composite step accepts only composite-step kinds for its table; any
    // other condition is a field error, never silently dropped.
    if (isPlainRecord(step)) {
      stepErrors.push(
        ...validateCompositeStepRootConditions(
          step.resourceTable,
          (step as { rootConditions?: unknown }).rootConditions,
          `steps[${index}].rootConditions`,
        ),
      );
    }
    errors.push(...stepErrors);
    if (stepErrors.length === 0) {
      const key = `${step.resourceTable}\u0000${step.resourceId}`;
      if (seen.has(key)) {
        errors.push({ field: `steps[${index}]`, message: "targets the same row as an earlier step" });
      }
      seen.add(key);
      childCount += step.children?.length ?? 0;
    }
  }
  if (childCount > MAX_CHILD_STATEMENTS) {
    errors.push({ field: "steps", message: `must have at most ${MAX_CHILD_STATEMENTS} child statements in total` });
  }
  return errors;
}

function validateAuditReason(reason: unknown): GuardedFieldError[] {
  if (reason === undefined) {
    return [];
  }
  return typeof reason === "string" && reason.trim().length > 0 && reason.length <= MAX_AUDIT_REASON_LENGTH
    ? []
    : [{ field: "auditReason", message: `must be 1-${MAX_AUDIT_REASON_LENGTH} characters with a non-space character` }];
}

function identifierError(field: string): GuardedFieldError {
  return { field, message: `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters` };
}

function isBoundedIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH;
}
