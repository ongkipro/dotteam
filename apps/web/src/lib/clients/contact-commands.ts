import {
  CLIENT_CONTACTS_MAX,
  clientContactCreateRequestSchema,
  clientContactRemoveRequestSchema,
  clientContactUpdateRequestSchema,
  type ClientContact,
  type ClientContactCommandResponse,
  type ClientContactRemovalResponse,
} from "@dotteam/shared/contracts/clients";
import { REMOVED_CONTACT_NAME } from "../../db/business-records-schema";
import type { GuardedCreateValues, GuardedMutationChanges } from "../../db/guarded-columns";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { prepareGuardedCreate, prepareGuardedMutation } from "../guarded-mutation";
import { parseCommandRequest, type ParsedCommandRequest } from "../updates/update-request";
import {
  commitPlanned,
  invalid,
  sentColumns,
  type ClientCommand,
  type ClientOutcome,
  type ClientWritePlan,
  type ClientWriteResult,
} from "./client-commands";
import { readContact, readStoredClient, type StoredContact } from "./client-read";

// Contacts of a client (TASK-141, `api.client-records`, DEC-025, `KP-R2`,
// `KP-R5`): personal data, which stands in `client_contact` only. Removing a
// contact empties its fields in the same guarded write and keeps the row, so a
// lost answer is recovered with its key, and the answer holds no value. The
// client of the path is the record that is judged first; a contact that is
// gone, or belongs to another client, is absent only after the receipt.

export const CONTACT_OPERATIONS = {
  created: "client_contact.created",
  updated: "client_contact.updated",
  removed: "client_contact.removed",
} as const;

export const CONTACT_LIMIT_MESSAGE = `A client has at most ${CLIENT_CONTACTS_MAX} contacts. Remove one first.`;

export interface ContactCommand extends ClientCommand {
  /** The contact id of the path. */
  contactId: string;
}

/** Stands for a contact this client does not have; the guard gives every row a UUID. */
const NO_CONTACT = "-";

const CONTACT_COLUMNS = {
  name: "name",
  roleTitle: "role_title",
  email: "email",
  phone: "phone",
} as const satisfies Partial<Record<keyof ClientContact, keyof StoredContact>>;

/** The contact as the leader sees it now, also on a replay; `404` once it was removed. */
async function answerContact(
  d1: D1Database,
  actorId: string,
  clientId: string,
  { resourceId, version, mutationId }: ClientWriteResult,
): Promise<ClientOutcome<ClientContactCommandResponse>> {
  const read = await readContact(d1, actorId, clientId, resourceId);
  return read.ok ? { ...read, version, mutationId } : read;
}

/** `POST /api/v1/clients/:clientId/contacts`. */
export async function createContact(
  d1: D1Database,
  command: ClientCommand,
): Promise<ClientOutcome<ClientContactCommandResponse>> {
  const parsed = parseCommandRequest(command, clientContactCreateRequestSchema);
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { actorId, transport, clientId } = command;
  const stored = await readStoredClient(d1, actorId, clientId);
  if (!stored.ok) {
    return stored;
  }
  const prepared = await prepareGuardedCreate(d1, {
    actorId,
    transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: CONTACT_OPERATIONS.created,
    resourceTable: "client_contact",
    values: {
      client_id: clientId,
      ...Object.fromEntries(sentColumns(parsed.request, CONTACT_COLUMNS)),
    } as unknown as GuardedCreateValues<"client_contact">,
    rootConditions: [{ kind: "actor_is_leader" }, { kind: "not_archived" }, { kind: "below_limit", list: "client_contacts" }],
    requestPayload: { clientId, ...parsed.request },
  });
  return commitPlanned(prepared, { references: { below_limit: ["name", CONTACT_LIMIT_MESSAGE] } }, (result) =>
    answerContact(d1, actorId, clientId, result),
  );
}

interface ContactChange extends Pick<ClientWritePlan, "unchanged"> {
  operation: string;
  changes: GuardedMutationChanges<"client_contact">;
  rootConditions?: readonly GuardedRootCondition[];
}

/** One guarded update of a contact of the client in the path. */
async function changeContact<Request extends { expectedVersion: number }, Body extends { ok: true }>(
  d1: D1Database,
  { actorId, transport, clientId, contactId }: ContactCommand,
  parsed: ParsedCommandRequest<Request>,
  plan: (stored: StoredContact | null, request: Request) => ContactChange,
  answer: (result: ClientWriteResult) => Promise<ClientOutcome<Body>>,
): Promise<ClientOutcome<Body>> {
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { request, idempotencyKey } = parsed;
  const { expectedVersion } = request;
  const stored = await readStoredClient(d1, actorId, clientId, contactId);
  if (!stored.ok) {
    return stored;
  }
  const { contact } = stored;
  const { operation, changes, rootConditions = [], unchanged } = plan(contact, request);
  const prepared = await prepareGuardedMutation(d1, {
    actorId,
    transport,
    idempotencyKey,
    operation,
    resourceTable: "client_contact",
    resourceId: contact === null ? NO_CONTACT : contactId,
    expectedVersion,
    changes,
    rootConditions: [{ kind: "actor_is_leader" }, { kind: "row_present" }, ...rootConditions],
    requestPayload: request,
  });
  const row = contact === null ? undefined : { id: contactId, version: contact.version, expectedVersion };
  return commitPlanned(prepared, { row, unchanged }, answer);
}

/** `PATCH /api/v1/clients/:clientId/contacts/:contactId`: the fields that were sent. */
export function updateContact(
  d1: D1Database,
  command: ContactCommand,
): Promise<ClientOutcome<ClientContactCommandResponse>> {
  return changeContact(
    d1,
    command,
    parseCommandRequest(command, clientContactUpdateRequestSchema),
    (stored, request) => {
      const sent = sentColumns(request, CONTACT_COLUMNS);
      // Only what differs, so the outbox names the columns that changed.
      const edits = sent.filter(([column, value]) => stored?.[column as keyof StoredContact] !== value);
      return {
        operation: CONTACT_OPERATIONS.updated,
        changes: Object.fromEntries(edits.length === 0 ? sent : edits),
        rootConditions: [{ kind: "not_archived" }],
        unchanged: edits.length === 0,
      };
    },
    (result) => answerContact(d1, command.actorId, command.clientId, result),
  );
}

/** `DELETE /api/v1/clients/:clientId/contacts/:contactId`: empties the personal fields, of an archived client too. */
export function removeContact(
  d1: D1Database,
  command: ContactCommand,
): Promise<ClientOutcome<ClientContactRemovalResponse>> {
  return changeContact(
    d1,
    command,
    parseCommandRequest(command, clientContactRemoveRequestSchema),
    () => ({
      operation: CONTACT_OPERATIONS.removed,
      changes: { status: "removed", name: REMOVED_CONTACT_NAME, role_title: "", email: "", phone: "" },
    }),
    ({ resourceId }) => Promise.resolve({ ok: true, id: resourceId, status: "removed" }),
  );
}
