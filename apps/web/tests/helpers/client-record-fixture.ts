import {
  clientContactCommandResponseSchema,
  clientContactRemovalResponseSchema,
  clientRecordCommandResponseSchema,
  clientRecordDetailResponseSchema,
  clientRecordLinkResponseSchema,
  clientRecordListResponseSchema,
  clientRecordProjectResponseSchema,
  type ClientContact,
  type ClientRecordCommandResponse,
  type ClientRecordDetail,
  type ClientRecordLinkResponse,
  type ClientRecordListResponse,
  type ClientRecordProjectResponse,
} from "@dotteam/shared/contracts/clients";
import type { ApiErrorCode } from "@dotteam/shared/contracts/common";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import type { z } from "zod";
import { expectApiError, type ExpectedApiErrorDetails } from "./api-envelope";
import { AUTH_ORIGIN } from "./auth-fixtures";
import { beforeBatch, GUARDED_WRITE } from "./conversation-race";
import {
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "./coordination-fixture";
import { resetIntegrationTables } from "./db-integrations-reset";
import { resetProcessTables } from "./db-process-reset";
import { callWorker, everyRow } from "./integrations-security-fixture";

// Clients, contacts and project links made through the API (TASK-141) for the
// people, teams and projects of the coordination fixture.

export const CLIENTS = "/api/v1/clients";
export const clientPath = (clientId: string, rest = "") => `${CLIENTS}/${encodeURIComponent(clientId)}${rest}`;
export const contactPath = (clientId: string, contactId: string) => clientPath(clientId, `/contacts/${encodeURIComponent(contactId)}`);
export const recordPath = (projectId: string) => `/api/v1/projects/${encodeURIComponent(projectId)}/client-record`;

let ownerUserId = "";
export async function setupClientFixture(): Promise<CoordinationApiFixture> {
  await resetIntegrationTables();
  await resetProcessTables();
  const people = await setupCoordinationApiFixture();
  ownerUserId = people.owner.userId;
  return people;
}

/** No client and no written event, every project as seeded, and the module `clients` on. */
export async function resetClientRows(): Promise<void> {
  await resetIntegrationTables();
  await resetProcessTables();
  await resetCoordinationRows();
  await env.DB.batch([
    env.DB.prepare("UPDATE project SET version = 1, owner_user_id = ?, archived_at = NULL, archived_by_user_id = NULL").bind(ownerUserId),
    ...["audit_event", "outbox_event", "mutation_receipt"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  ]);
  await switchClients(1);
}

export const runSql = (text: string, ...values: unknown[]) =>
  env.DB.prepare(text)
    .bind(...values)
    .run();
export const switchClients = (enabled: 0 | 1) => runSql("UPDATE workspace_module SET enabled = ? WHERE id = 'clients'", enabled);

// --- Requests ---------------------------------------------------------------

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
export interface SendOptions {
  /** `null` sends no `Idempotency-Key`. */
  key?: string | null;
  DB?: D1Database;
}

export function send(
  member: CoordinationApiMember,
  method: Method,
  path: string,
  body?: unknown,
  { key = `client-${crypto.randomUUID()}`, DB }: SendOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { Cookie: member.cookie };
  if (method !== "GET") {
    Object.assign(headers, { Origin: AUTH_ORIGIN, "Content-Type": "application/json" }, key === null ? {} : { "Idempotency-Key": key });
  }
  return callWorker(path, { method, headers, body, workerEnv: DB === undefined ? env : { ...env, DB } });
}

/** One command of these routes: its method, path and body. */
export type Command = readonly [method: Method, path: string, body: object];
export const sendCommand = (member: CoordinationApiMember, [method, path, body]: Command, options?: SendOptions) =>
  send(member, method, path, body, options);

/** Every command of the directory, each valid for a client at `version` and a contact at `contactVersion`. */
export function directoryCommands(clientId: string, contactId: string, version = 1, contactVersion = 1): Record<string, Command> {
  return {
    create: ["POST", CLIENTS, { name: "Another client" }],
    update: ["PATCH", clientPath(clientId), { notes: "Changed notes", expectedVersion: version }],
    archive: ["POST", clientPath(clientId, "/archive"), { expectedVersion: version }],
    unarchive: ["POST", clientPath(clientId, "/unarchive"), { expectedVersion: version }],
    addContact: ["POST", clientPath(clientId, "/contacts"), { name: "Another contact" }],
    updateContact: ["PATCH", contactPath(clientId, contactId), { phone: "0800", expectedVersion: contactVersion }],
    removeContact: ["DELETE", contactPath(clientId, contactId), { expectedVersion: contactVersion }],
  };
}

/** The body of an answer that succeeded, checked against its contract. */
async function bodyOf<Schema extends z.ZodType>(response: Response, schema: Schema, status: number): Promise<z.output<Schema>> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return schema.parse(JSON.parse(text));
}
export const committed = (response: Response, status = 200): Promise<ClientRecordCommandResponse> =>
  bodyOf(response, clientRecordCommandResponseSchema, status);
export const contactCommitted = (response: Response, status = 200) => bodyOf(response, clientContactCommandResponseSchema, status);
export const removalCommitted = (response: Response) => bodyOf(response, clientContactRemovalResponseSchema, 200);
export const linkCommitted = (response: Response): Promise<ClientRecordLinkResponse> => bodyOf(response, clientRecordLinkResponseSchema, 200);

export async function createClient(member: CoordinationApiMember, name: string, fields: object = {}): Promise<ClientRecordDetail> {
  return (await committed(await send(member, "POST", CLIENTS, { name, ...fields }), 201)).client;
}
export async function addContact(member: CoordinationApiMember, clientId: string, name: string, fields: object = {}): Promise<ClientContact> {
  return (await contactCommitted(await send(member, "POST", clientPath(clientId, "/contacts"), { name, ...fields }), 201)).contact;
}
export async function archiveClient(member: CoordinationApiMember, { id, version }: ClientRecordDetail): Promise<ClientRecordDetail> {
  return (await committed(await send(member, "POST", clientPath(id, "/archive"), { expectedVersion: version }))).client;
}
export const clientOf = async (member: CoordinationApiMember, id: string): Promise<ClientRecordDetail> =>
  (await bodyOf(await send(member, "GET", clientPath(id)), clientRecordDetailResponseSchema, 200)).client;
export const clientsOf = async (member: CoordinationApiMember, query = ""): Promise<ClientRecordListResponse> =>
  bodyOf(await send(member, "GET", `${CLIENTS}${query}`), clientRecordListResponseSchema, 200);
export const recordOf = async (member: CoordinationApiMember, projectId: string): Promise<ClientRecordProjectResponse> =>
  bodyOf(await send(member, "GET", recordPath(projectId)), clientRecordProjectResponseSchema, 200);

/** Links a project through the API as `member`, at the version it has now. */
export async function linkProject(member: CoordinationApiMember, projectId: string, clientId: string | null): Promise<ClientRecordLinkResponse> {
  const project = await env.DB.prepare("SELECT version FROM project WHERE id = ?").bind(projectId).first<{ version: number }>();
  return linkCommitted(await send(member, "PUT", recordPath(projectId), { clientId, expectedVersion: project?.version }));
}

// --- What was written -------------------------------------------------------

/** Runs `attempt` and checks that no row of any table and no file changed. */
export async function writesNothing<Result>(attempt: () => Promise<Result>): Promise<Result> {
  const before = await everyRow();
  const result = await attempt();
  expect(await everyRow()).toEqual(before);
  return result;
}

/** An error body as every caller must get it, without the id of the request. */
const comparable = (body: object): string => JSON.stringify({ ...body, requestId: "" });

/** Checks that `attempt` is refused so and that nothing was written; gives the body without its request id. */
export function refused(
  attempt: () => Promise<Response>,
  status: number,
  code: ApiErrorCode,
  details?: ExpectedApiErrorDetails,
): Promise<string> {
  return writesNothing(async () => comparable(await expectApiError(await attempt(), status, code, details)));
}

/**
 * Sends with a database where `change` happens right before the guarded write,
 * and checks the refusal and that no row of any table changed after `change`.
 */
export async function refusedAfter(
  change: () => Promise<unknown>,
  attempt: (DB: D1Database) => Promise<Response>,
  status: number,
  code: ApiErrorCode,
  details?: ExpectedApiErrorDetails,
): Promise<void> {
  let before: unknown;
  const { DB, fired } = beforeBatch(GUARDED_WRITE, async () => {
    await change();
    before = await everyRow();
  });
  const response = await attempt(DB);
  expect(fired()).toBe(true);
  await expectApiError(response, status, code, details);
  expect(await everyRow()).toEqual(before);
}

/** Runs `attempt` and counts the rows that each table gained; a table without a change is left out. */
export async function rowsWritten(attempt: () => Promise<unknown>): Promise<Record<string, number>> {
  const before = await everyRow();
  await attempt();
  const changed = Object.entries(await everyRow()).filter(([table, rows]) => JSON.stringify(rows) !== JSON.stringify(before[table]));
  return Object.fromEntries(changed.map(([table, rows]) => [table, rows.length - (before[table]?.length ?? 0)]));
}
/** What one command leaves beside the row it writes. */
export const ONE_COMMAND = { audit_event: 1, outbox_event: 1, mutation_receipt: 1 };
