import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  CLIENT_RECORD_REJECTION_REASONS,
  clientRecordCreateRequestSchema,
  clientRecordUpdateRequestSchema,
  clientRecordVersionedRequestSchema,
  type ClientRecordCommandResponse,
  type ClientRecordCreateRequest,
  type ClientRecordRejectionReason,
} from "@dotteam/shared/contracts/clients";
import type { GuardedCreateValues, GuardedMutationChanges } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition, GuardedRootConditionKind } from "../../db/guarded-root-conditions";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  type GuardedMutationFailure,
  type PreparedGuardedMutation,
} from "../guarded-mutation";
import {
  addFieldError,
  emptyFieldErrors,
  fieldError,
  parseCommandRequest,
  type ParsedCommandRequest,
} from "../updates/update-request";
import { readClient, readStoredClient, type StoredClient } from "./client-read";

// Client commands (TASK-141, `api.client-records`, DEC-023, DEC-041): create,
// edit, archive and unarchive, and what the contact and project commands share
// with them. Each is one guarded write that decides access, receipt, version,
// state and references in the order of `KP-R2` and again inside the batch.
// Nobody below a leader reads the directory, so that right is step 4 and also
// comes before a stored receipt. What only the stored row can tell (nothing
// changed, one date against the other) is planned from it and answered after
// all of that.

/** Operation names, stored as audit actions; the Activity labels know them. */
export const CLIENT_OPERATIONS = {
  created: "client.created",
  updated: "client.updated",
  archived: "client.archived",
  unarchived: "client.unarchived",
} as const;

export const CLIENT_NAME_TAKEN_MESSAGE = "Another active client has this name.";
export const CLIENT_DATES_MESSAGE = "The contract cannot end before it starts.";

export interface ClientCommandBase {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export interface ClientCommand extends ClientCommandBase {
  /** The client id of the path. */
  clientId: string;
}

export type ClientRefusal =
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED" }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: ClientRecordRejectionReason };
export type ClientOutcome<Body extends { ok: true }> = Body | ClientRefusal;

export const invalid = (fieldErrors: FieldErrors): ClientRefusal => ({ ok: false, code: "VALIDATION_FAILED", fieldErrors });
const rejected = (reason: keyof typeof CLIENT_RECORD_REJECTION_REASONS): ClientRefusal => ({
  ok: false,
  code: "TRANSITION_REJECTED",
  reason: CLIENT_RECORD_REJECTION_REASONS[reason],
});
const VERSION_CONFLICT: ClientRefusal = { ok: false, code: "VERSION_CONFLICT" };

/** The answer of `KP-R2` to a refused write, apart from its references. */
function refusalOf(failure: GuardedMutationFailure): ClientRefusal {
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
          return { ok: false, code: "NOT_FOUND" };
        case "actor_is_leader":
        case "actor_leads_scope":
          return { ok: false, code: "FORBIDDEN" };
        case "scope_open":
          return rejected("projectClosed");
        case "not_archived":
          return rejected("archived");
        case "is_archived":
          return rejected("notArchived");
        case "client_name_free":
          return rejected("nameTaken");
      }
      throw new Error(`client command got unexpected root condition ${failure.condition}`);
    case "VALIDATION_FAILED":
      throw new Error(`client command got an unexpected refusal: ${failure.fieldErrors.map(({ field }) => field).join()}`);
  }
}

/** What a write committed, or the row as it stands with `mutationId: null` when nothing had to change. */
export interface ClientWriteResult {
  resourceId: string;
  version: number;
  mutationId: string | null;
}

export interface ClientWritePlan {
  /** Conditions about a field of the request: that field and its message. */
  references?: Partial<Record<GuardedRootConditionKind, readonly [field: string, message: string]>>;
  /** Of a change: the row it was planned from, and the version the request names. */
  row?: { id: string; version: number; expectedVersion: number };
  /** The change would leave the row as it is. */
  unchanged?: boolean;
  /** What is wrong with the request beside the stored row. */
  problems?: FieldErrors;
}

/** Commits a prepared write unless its plan already has the answer, and answers with the record as it is now. */
export async function commitPlanned<Body extends { ok: true }>(
  prepared: PreparedGuardedMutation,
  { references = {}, row, unchanged = false, problems = emptyFieldErrors() }: ClientWritePlan,
  answer: (result: ClientWriteResult) => Promise<ClientOutcome<Body>>,
): Promise<ClientOutcome<Body>> {
  const referenceOf = (failure: GuardedMutationFailure) =>
    failure.code === "PRECONDITION_FAILED" ? references[failure.condition] : undefined;

  const ready = prepared.status === "ready";
  if (row !== undefined && (ready || (!prepared.result.ok && referenceOf(prepared.result) !== undefined))) {
    // Access, right, receipt and state are judged. The plan holds for the version it was made from only.
    if (row.version !== row.expectedVersion) {
      return VERSION_CONFLICT;
    }
    if (ready && Object.keys(problems).length > 0) {
      return invalid(problems);
    }
    if (ready && unchanged) {
      return answer({ resourceId: row.id, version: row.version, mutationId: null });
    }
  }
  const result = prepared.status === "resolved" ? prepared.result : await prepared.commit();
  if (result.ok) {
    return answer(result.result);
  }
  const reference = referenceOf(result);
  if (reference === undefined) {
    return refusalOf(result);
  }
  addFieldError(problems, ...reference);
  return invalid(problems);
}

/** The columns of `request` by `columns`, only of the fields that were sent. */
export function sentColumns<Field extends string>(
  request: Partial<Record<NoInfer<Field>, string | null>>,
  columns: Readonly<Record<Field, string>>,
): [column: string, value: string | null][] {
  return (Object.keys(columns) as Field[]).flatMap((field) => {
    const value = request[field];
    return value === undefined ? [] : [[columns[field], value] as [string, string | null]];
  });
}

const CLIENT_COLUMNS = {
  name: "name",
  contractReference: "contract_reference",
  contractStartOn: "contract_start_on",
  contractEndOn: "contract_end_on",
  servicePackage: "service_package",
  scopeSummary: "scope_summary",
  notes: "notes",
} as const satisfies Record<keyof ClientRecordCreateRequest, keyof StoredClient>;

/** The columns of a write; a name brings its comparison key. */
const withNameKey = (columns: [string, string | null][]) => {
  const values = Object.fromEntries(columns);
  return typeof values.name === "string" ? { ...values, name_normalized: normalizeName(values.name) } : values;
};

const NAME_REFERENCE = { client_name_free: ["name", CLIENT_NAME_TAKEN_MESSAGE] } as const;

/** The client as the leader sees it now, also on a replay. */
async function answerClient(
  d1: D1Database,
  actorId: string,
  { resourceId, version, mutationId }: ClientWriteResult,
): Promise<ClientOutcome<ClientRecordCommandResponse>> {
  const read = await readClient(d1, actorId, resourceId);
  return read.ok ? { ...read, version, mutationId } : read;
}

/** `POST /api/v1/clients`. */
export async function createClient(
  d1: D1Database,
  command: ClientCommandBase,
): Promise<ClientOutcome<ClientRecordCommandResponse>> {
  const parsed = parseCommandRequest(command, clientRecordCreateRequestSchema);
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { actorId, transport } = command;
  const prepared = await prepareGuardedCreate(d1, {
    actorId,
    transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: CLIENT_OPERATIONS.created,
    resourceTable: "client",
    values: withNameKey(sentColumns(parsed.request, CLIENT_COLUMNS)) as unknown as GuardedCreateValues<"client">,
    rootConditions: [{ kind: "actor_is_leader" }, { kind: "client_name_free" }],
    requestPayload: parsed.request,
  });
  return commitPlanned(prepared, { references: NAME_REFERENCE }, (result) => answerClient(d1, actorId, result));
}

interface ClientChange extends Pick<ClientWritePlan, "references" | "unchanged" | "problems"> {
  operation: string;
  changes: GuardedMutationChanges<"client">;
  /** What this command asks beyond being a leader. */
  rootConditions: readonly GuardedRootCondition[];
}

/** One guarded update of a client, planned from its stored row. */
async function changeClient<Request extends { expectedVersion: number }>(
  d1: D1Database,
  { actorId, transport, clientId }: ClientCommand,
  parsed: ParsedCommandRequest<Request>,
  plan: (stored: StoredClient, request: Request) => ClientChange,
): Promise<ClientOutcome<ClientRecordCommandResponse>> {
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { request, idempotencyKey } = parsed;
  const { expectedVersion } = request;
  const stored = await readStoredClient(d1, actorId, clientId);
  if (!stored.ok) {
    return stored;
  }
  const { operation, changes, rootConditions, ...planned } = plan(stored.client, request);
  const prepared = await prepareGuardedMutation(d1, {
    actorId,
    transport,
    idempotencyKey,
    operation,
    resourceTable: "client",
    resourceId: clientId,
    expectedVersion,
    changes,
    rootConditions: [{ kind: "actor_is_leader" }, ...rootConditions],
    requestPayload: request,
  });
  const row = { id: clientId, version: stored.client.version, expectedVersion };
  return commitPlanned(prepared, { ...planned, row }, (result) => answerClient(d1, actorId, result));
}

/** `PATCH /api/v1/clients/:clientId`: the fields that were sent. */
export function updateClient(
  d1: D1Database,
  command: ClientCommand,
): Promise<ClientOutcome<ClientRecordCommandResponse>> {
  return changeClient(d1, command, parseCommandRequest(command, clientRecordUpdateRequestSchema), (stored, request) => {
    const sent = sentColumns(request, CLIENT_COLUMNS);
    // Only what differs, so the outbox names the columns that changed.
    const edits = sent.filter(([column, value]) => stored[column as keyof StoredClient] !== value);
    const { contractStartOn: startOn = stored.contract_start_on, contractEndOn: endOn = stored.contract_end_on } = request;
    return {
      operation: CLIENT_OPERATIONS.updated,
      changes: withNameKey(edits.length === 0 ? sent : edits),
      rootConditions: [{ kind: "not_archived" }, { kind: "client_name_free" }],
      references: NAME_REFERENCE,
      unchanged: edits.length === 0,
      problems: startOn !== null && endOn !== null && startOn > endOn ? fieldError("contractEndOn", CLIENT_DATES_MESSAGE) : undefined,
    };
  });
}

/** `POST /api/v1/clients/:clientId/archive`: the links of its projects stay. */
export function archiveClient(
  d1: D1Database,
  command: ClientCommand,
): Promise<ClientOutcome<ClientRecordCommandResponse>> {
  return changeClient(d1, command, parseCommandRequest(command, clientRecordVersionedRequestSchema), () => ({
    operation: CLIENT_OPERATIONS.archived,
    changes: { status: "archived" },
    rootConditions: [{ kind: "not_archived" }],
  }));
}

/** `POST /api/v1/clients/:clientId/unarchive`: only while no active client has its name. */
export function unarchiveClient(
  d1: D1Database,
  command: ClientCommand,
): Promise<ClientOutcome<ClientRecordCommandResponse>> {
  return changeClient(d1, command, parseCommandRequest(command, clientRecordVersionedRequestSchema), () => ({
    operation: CLIENT_OPERATIONS.unarchived,
    changes: { status: "active" },
    rootConditions: [{ kind: "is_archived" }, { kind: "client_name_free" }],
  }));
}
