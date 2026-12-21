import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  CHECKIN_CONFLICT_REASONS,
  putCheckinRequestSchema,
  type Checkin,
} from "@dotteam/shared/contracts/updates";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedChildStatement } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { fieldError, parseCommandRequest } from "../updates/update-request";
import { checkinWibDate } from "./checkin-clock";
import { findCheckin, findOwnCheckinRow, loadCheckinAutoList, type CheckinAutoList } from "./checkin-read";

// Daily check-in write (TASK-064, `domain.checkins`, AC-04, `B02-L2-16`,
// `B02-L1-07`, DEC-022): `PUT /api/v1/checkins/today` creates the member's
// one check-in for the server's WIB date, or amends it with
// `expectedVersion`. The member sends only a note: the task references are
// today's auto list (`loadCheckinAutoList`), computed from `task_activity`
// under the member's TASK-050 predicate when the request is handled, so a
// member never retypes work and never stores a task they cannot see. An
// amendment rewrites each auto-listed reference (one delete and one insert,
// keyed by task) and keeps earlier references, so the stored list only grows
// during the day. Writes are guarded (actor, idempotency key, version),
// audited, and send no notification. The receipt digests the request
// (`wibDate`, `note`, `expectedVersion`), not the derived references, so a
// same-key retry replays after today's auto list or visibility changed.
//
// Order of checks: an inactive actor (403), the Idempotency-Key and body
// (422); then, against today's row: no row and an `expectedVersion` (409
// `CHECKIN_NOT_SUBMITTED`); a row and no `expectedVersion` (409
// `CHECKIN_ALREADY_SUBMITTED`, unless the request replays the committed
// create); an `expectedVersion` ahead of the row (409). A concurrent
// duplicate create loses on the `(user_id, wib_date)` unique index inside the
// guarded batch, writes nothing and answers 409 `CHECKIN_ALREADY_SUBMITTED`.

export const CHECKIN_OPERATIONS = {
  submitted: "checkin.submitted",
  amended: "checkin.amended",
} as const;

const STORED_DATA_MESSAGE = "This check-in cannot be saved. Reload and try again.";

export type CheckinConflictReason = (typeof CHECKIN_CONFLICT_REASONS)[keyof typeof CHECKIN_CONFLICT_REASONS];

export interface PutCheckinCommand {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
  /** Server clock (epoch ms) that decides the WIB date; defaults to `Date.now()`. */
  now?: number;
}

export type CheckinCommandOutcome =
  | {
      ok: true;
      /** `true` for the create (and its replay), `false` for an amendment. */
      created: boolean;
      /** `true` when a committed command with the same key and payload was returned. */
      replayed: boolean;
      checkin: Checkin;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" }
  | { ok: false; code: "VERSION_CONFLICT"; reason?: CheckinConflictReason }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

/**
 * A check-in command after its checks: already decided (`resolved`), or
 * ready to run its single guarded write (`ready`). Exposed so tests can land
 * a concurrent write (a duplicate create) between the checks and the write.
 */
export type PreparedCheckinCommand =
  | { status: "resolved"; outcome: CheckinCommandOutcome }
  | { status: "ready"; commit: () => Promise<CheckinCommandOutcome> };

function decided(outcome: CheckinCommandOutcome): PreparedCheckinCommand {
  return { status: "resolved", outcome };
}

function conflict(reason?: CheckinConflictReason): CheckinCommandOutcome {
  return reason === undefined ? { ok: false, code: "VERSION_CONFLICT" } : { ok: false, code: "VERSION_CONFLICT", reason };
}

/** The auto list as stored references, sorted by task id so the same list digests the same payload. */
function storedReferences(autoList: CheckinAutoList): { task_id: string; to_status: string }[] {
  return autoList.items
    .map((item) => ({ task_id: item.task.id, to_status: item.toStatus }))
    .toSorted((left, right) => (left.task_id < right.task_id ? -1 : left.task_id > right.task_id ? 1 : 0));
}

/**
 * The caller's request a check-in write digests (`requestPayload`): the
 * stored references are derived from today's activity and visibility, so a
 * retry of a committed check-in replays even after its auto list changed.
 * The WIB date names today's row; the note and `expectedVersion` are the
 * rest of what the member sent.
 */
function checkinRequestPayload(input: { wibDate: string; note: string; expectedVersion?: number }) {
  return { wibDate: input.wibDate, note: input.note, expectedVersion: input.expectedVersion };
}

export function buildCreateCheckinCommand(input: {
  actorId: string;
  transport: MutationTransport;
  idempotencyKey: string;
  wibDate: string;
  note: string;
  autoList: CheckinAutoList;
}): GuardedCreateCommand<"daily_checkin"> {
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: CHECKIN_OPERATIONS.submitted,
    resourceTable: "daily_checkin",
    values: { wib_date: input.wibDate, note: input.note },
    requestPayload: checkinRequestPayload(input),
    children: storedReferences(input.autoList).map((values) => ({
      kind: "insert" as const,
      table: "daily_checkin_task" as const,
      values,
    })),
  };
}

export function buildAmendCheckinCommand(input: {
  actorId: string;
  transport: MutationTransport;
  idempotencyKey: string;
  checkinId: string;
  wibDate: string;
  expectedVersion: number;
  note: string;
  autoList: CheckinAutoList;
}): GuardedMutationCommand<"daily_checkin"> {
  const children: GuardedChildStatement<"daily_checkin">[] = storedReferences(input.autoList).flatMap(
    (values) => [
      { kind: "delete" as const, table: "daily_checkin_task" as const, where: { task_id: values.task_id } },
      { kind: "insert" as const, table: "daily_checkin_task" as const, values },
    ],
  );
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: CHECKIN_OPERATIONS.amended,
    resourceTable: "daily_checkin",
    resourceId: input.checkinId,
    expectedVersion: input.expectedVersion,
    changes: { note: input.note },
    children,
    requestPayload: checkinRequestPayload(input),
  };
}

/**
 * Maps the guarded write's result; a success re-reads the check-in with the
 * references the member sees now. A create that hit a stored-data rule lost
 * to a concurrent create of the same WIB date when today's row now exists.
 */
async function settle(
  db: DotteamDb,
  scope: ActorScope,
  result: GuardedMutationResult,
  created: boolean,
  wibDate: string,
): Promise<CheckinCommandOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        if (created && (await findOwnCheckinRow(db, scope.userId, wibDate)) !== null) {
          return conflict(CHECKIN_CONFLICT_REASONS.alreadySubmitted);
        }
        return { ok: false, code: "VALIDATION_FAILED", fieldErrors: fieldError("body", STORED_DATA_MESSAGE) };
      case "FORBIDDEN":
      case "NOT_FOUND":
        return { ok: false, code: result.code };
      case "VERSION_CONFLICT":
        return conflict();
      case "IDEMPOTENCY_CONFLICT":
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          reason: result.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
        };
      case "PRECONDITION_FAILED":
        // A check-in write carries no root condition.
        throw new Error(`check-in write got unexpected root condition ${result.condition}`);
    }
  }
  const current = await findCheckin(db, scope, result.result.resourceId);
  if (current === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return {
    ok: true,
    created,
    replayed: result.replayed,
    checkin: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/** Runs every check of `PUT /api/v1/checkins/today` up to the guard's pre-check. */
export async function prepareCheckinPut(d1: D1Database, command: PutCheckinCommand): Promise<PreparedCheckinCommand> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return decided({ ok: false, code: "FORBIDDEN" });
  }
  const parsed = parseCommandRequest(command, putCheckinRequestSchema);
  if (!parsed.ok) {
    return decided({ ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors });
  }
  const { idempotencyKey, request } = parsed;
  const wibDate = checkinWibDate(command.now ?? Date.now());
  const existing = await findOwnCheckinRow(db, scope.userId, wibDate);
  const autoList = await loadCheckinAutoList(db, scope, wibDate);
  const identity = { actorId: scope.userId, transport: command.transport, idempotencyKey };

  if (existing === null && request.expectedVersion !== undefined) {
    return decided(conflict(CHECKIN_CONFLICT_REASONS.notSubmitted));
  }
  if (existing === null || request.expectedVersion === undefined) {
    const prepared = await prepareGuardedCreate(
      d1,
      buildCreateCheckinCommand({ ...identity, wibDate, note: request.note, autoList }),
    );
    if (prepared.status === "resolved") {
      const outcome = await settle(db, scope, prepared.result, true, wibDate);
      // With today's row present, only a replay of the committed create (or
      // its key conflict) answers; anything else is the existing check-in.
      return decided(
        existing !== null && !outcome.ok && outcome.code !== "IDEMPOTENCY_CONFLICT"
          ? conflict(CHECKIN_CONFLICT_REASONS.alreadySubmitted)
          : outcome,
      );
    }
    if (existing !== null) {
      return decided(conflict(CHECKIN_CONFLICT_REASONS.alreadySubmitted));
    }
    return {
      status: "ready",
      commit: async () => settle(db, scope, await prepared.commit(), true, wibDate),
    };
  }

  if (request.expectedVersion > existing.version) {
    return decided(conflict());
  }
  const prepared = await prepareGuardedMutation(
    d1,
    buildAmendCheckinCommand({
      ...identity,
      checkinId: existing.id,
      wibDate,
      expectedVersion: request.expectedVersion,
      note: request.note,
      autoList,
    }),
  );
  if (prepared.status === "resolved") {
    return decided(await settle(db, scope, prepared.result, false, wibDate));
  }
  return { status: "ready", commit: async () => settle(db, scope, await prepared.commit(), false, wibDate) };
}

/** `PUT /api/v1/checkins/today`. */
export async function putTodayCheckin(d1: D1Database, command: PutCheckinCommand): Promise<CheckinCommandOutcome> {
  const prepared = await prepareCheckinPut(d1, command);
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}
