import {
  documentCommandResponseSchema,
  documentDetailResponseSchema,
  documentHistoryResponseSchema,
  documentOutlineResponseSchema,
  type DocumentCommandResponse,
  type DocumentDetail,
  type DocumentHistoryResponse,
  type DocumentNode,
} from "@dotteam/shared/contracts/documents";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { expectApiError } from "./api-envelope";
import { AUTH_ORIGIN } from "./auth-fixtures";
import { neutral404 } from "./conversation-fixture";
import { GUARDED_WRITE, beforeBatch } from "./conversation-race";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "./coordination-fixture";
import { resetIntegrationTables } from "./db-integrations-reset";
import { resetProcessTables } from "./db-process-reset";
import { VALID_ROWS, insertStatement, type Row, type StorageTable } from "./db-process-rows";
import { callWorker, everyRow } from "./integrations-security-fixture";

// Documents of TASK-138, written with direct SQL (synthetic data only) on top
// of the TASK-084 people. In the organization the `owner`, the Delivery
// Director and the Design CTO lead, so they read drafts; everybody else reads
// published versions unless they are the document owner.

export const DOCUMENTS = "/api/v1/documents";
export const documentPath = (id: string, rest = "") => `${DOCUMENTS}/${id}${rest}`;

export const PROJECT = (projectId: string = COORD_PROJECTS.shared) => ({ scopeType: "project", projectId });
export const TEAM = (teamId: string = COORD_TEAMS.delivery) => ({ scopeType: "team", teamId });
export const ORGANIZATION = { scopeType: "organization" };
export interface ScopeSeed {
  scopeType: string;
  projectId?: string;
  teamId?: string;
}
export const outlinePath = (scope: ScopeSeed, extra: Record<string, string> = {}) =>
  `${DOCUMENTS}?${new URLSearchParams({ ...scope, ...extra }).toString()}`;

/** Seeded times; no command writes them. */
export const SEEDED_AT = "2026-12-01T03:00:00Z";
/** Unlike any other number of a seeded document, so that it can be looked for in an answer. */
export const SEEDED_VERSION = 77;

export interface DocumentSeed {
  id: string;
  scope: ScopeSeed;
  /** Title and text of each revision; the last one is the newest. */
  revisions?: readonly (readonly [title: string, body: string])[];
  /** The revisions published as versions 1, 2, ... */
  published?: readonly number[];
  parent?: string;
  owner?: string;
  author?: string;
  archived?: boolean;
}

export const row = (table: StorageTable, values: Row) =>
  insertStatement(table, {
    ...Object.fromEntries(Object.entries(VALID_ROWS[table]).filter(([name]) => !["scope_type", "project_id", "team_id"].includes(name))),
    ...values,
  });

export function documentStatements(seed: DocumentSeed): D1PreparedStatement[] {
  const { id, scope, revisions = [[id, `Text of ${id}`]], published = [], owner = COORD_USERS.deliveryDirector } = seed;
  const author = seed.author ?? COORD_USERS.designCto;
  const newest = revisions[revisions.length - 1]!;
  return [
    row("document", {
      id,
      scope_type: scope.scopeType,
      project_id: scope.projectId ?? null,
      team_id: scope.teamId ?? null,
      parent_document_id: seed.parent ?? null,
      title: newest[0],
      title_normalized: newest[0].toLowerCase(),
      owner_user_id: owner,
      current_revision: revisions.length,
      published_version: published.length === 0 ? null : published.length,
      published_revision: published[published.length - 1] ?? null,
      archived_at: seed.archived ? SEEDED_AT : null,
      archived_by_user_id: seed.archived ? COORD_USERS.deliveryDirector : null,
      created_by_user_id: author,
      version: SEEDED_VERSION,
      created_at: SEEDED_AT,
      updated_at: "2026-12-09T09:09:09Z",
    }),
    ...revisions.map(([title, body], index) =>
      row("document_revision", {
        document_id: id,
        revision: index + 1,
        title,
        body_markdown: body,
        created_by_user_id: author,
        created_at: "2026-12-08T08:08:08Z",
      }),
    ),
    ...published.map((revision, index) =>
      row("document_publication", {
        document_id: id,
        version: index + 1,
        revision,
        title: revisions[revision - 1]![0],
        title_normalized: revisions[revision - 1]![0].toLowerCase(),
        change_note: index === 0 ? null : `Note ${index + 1}`,
        published_by_user_id: COORD_USERS.deliveryDirector,
        published_at: `2026-12-02T03:00:0${index + 1}Z`,
      }),
    ),
  ];
}

export async function insertDocuments(...seeds: DocumentSeed[]): Promise<void> {
  await env.DB.batch(seeds.flatMap(documentStatements));
}

export const run = (text: string, ...values: unknown[]) =>
  env.DB.prepare(text)
    .bind(...values)
    .run();
export const all = async <Result>(text: string, ...values: unknown[]) =>
  (await env.DB.prepare(text).bind(...values).all<Result>()).results;

export const switchModule = (id: "knowledge" | "workflows", enabled: 0 | 1) =>
  run("UPDATE workspace_module SET enabled = ? WHERE id = ?", enabled, id);

export async function setupDocumentFixture(): Promise<CoordinationApiFixture> {
  await resetProcessTables();
  await resetIntegrationTables();
  return setupCoordinationApiFixture();
}

/** The seeded people, no document, no audit row or receipt, and the two modules on. */
export async function resetDocumentRows(): Promise<void> {
  await resetProcessTables();
  await env.DB.batch(["mutation_receipt", "outbox_event", "audit_event"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  await resetCoordinationRows();
  await run("UPDATE project SET archived_at = NULL, archived_by_user_id = NULL WHERE archived_at IS NOT NULL");
  await switchModule("knowledge", 1);
  await switchModule("workflows", 1);
}

/** An uploaded file of `userId` without a stored object; returns the id of its revision. File rows outlive a reset. */
export async function insertFile(id: string, userId: string, deleted = false): Promise<string> {
  const shared = { object_key: `files/${id}`, original_filename: `${id}.pdf` };
  const file = `of-${id}`;
  await run("INSERT OR IGNORE INTO upload_reservation (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id) VALUES (?, 'create', ?, ?, ?, 1024, 'attached', ?)", id, file, shared.object_key, shared.original_filename, userId);
  await run("INSERT OR IGNORE INTO file_object (id, created_by_user_id, deleted_at, deleted_by_user_id) VALUES (?, ?, ?, ?)", file, userId, deleted ? SEEDED_AT : null, deleted ? userId : null);
  await run("INSERT OR IGNORE INTO file_revision (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id) VALUES (?, ?, 1, ?, ?, 'application/pdf', 1024, ?, ?)", id, file, shared.object_key, shared.original_filename, "c".repeat(64), userId);
  return id;
}

// Requests -------------------------------------------------------------------

export interface SendOptions {
  key?: string | null;
  DB?: D1Database;
}

export const get = (member: CoordinationApiMember, path: string, options: { DB?: D1Database } = {}): Promise<Response> =>
  callWorker(path, { headers: { Cookie: member.cookie }, workerEnv: { ...env, ...options } });

/** One command as `member`; a new key unless one is given, none for `null`. */
export function send(member: CoordinationApiMember, method: "POST" | "PATCH", path: string, body: unknown, { key = crypto.randomUUID(), DB }: SendOptions = {}): Promise<Response> {
  return callWorker(path, {
    method,
    body,
    headers: { Cookie: member.cookie, Origin: AUTH_ORIGIN, "Content-Type": "application/json", ...(key === null ? {} : { "Idempotency-Key": key }) },
    workerEnv: DB === undefined ? env : { ...env, DB },
  });
}
export const create = (member: CoordinationApiMember, body: object, options?: SendOptions) =>
  send(member, "POST", DOCUMENTS, { title: "New document", bodyMarkdown: "New text", ...body }, options);
export const save = (member: CoordinationApiMember, id: string, body: object, options?: SendOptions) =>
  send(member, "POST", documentPath(id, "/revisions"), { title: "Saved title", bodyMarkdown: "Saved text", baseRevision: 1, expectedVersion: SEEDED_VERSION, ...body }, options);
export const change = (member: CoordinationApiMember, id: string, body: object, options?: SendOptions) =>
  send(member, "PATCH", documentPath(id), { expectedVersion: SEEDED_VERSION, ...body }, options);

/** The text of an answer with `status`. */
export async function textOf(response: Response, status = 200): Promise<string> {
  const text = await response.text();
  expect(response.status, text.slice(0, 300)).toBe(status);
  return text;
}
const bodyOf = async (response: Response, status = 200): Promise<unknown> => JSON.parse(await textOf(response, status));

export const readDetail = async (member: CoordinationApiMember, id: string): Promise<DocumentDetail> =>
  documentDetailResponseSchema.parse(await bodyOf(await get(member, documentPath(id)))).document;
export const readOutline = async (member: CoordinationApiMember, scope: ScopeSeed, extra?: Record<string, string>): Promise<DocumentNode[]> =>
  documentOutlineResponseSchema.parse(await bodyOf(await get(member, outlinePath(scope, extra)))).items;
export const readHistory = async (member: CoordinationApiMember, id: string, query = ""): Promise<DocumentHistoryResponse> =>
  documentHistoryResponseSchema.parse(await bodyOf(await get(member, documentPath(id, `/revisions${query}`))));
export const commandOf = async (response: Response, status = 200): Promise<DocumentCommandResponse> =>
  documentCommandResponseSchema.parse(await bodyOf(response, status));

/** A neutral `404` with its headers, without the request ID. */
export async function hiddenAnswer(response: Response) {
  const headers = Object.fromEntries([...response.headers].filter(([name]) => name !== "x-request-id"));
  return { headers, body: await neutral404(response) };
}

/** Runs `act` and proves that no row of any table changed. */
export async function withoutEffect<Result>(act: () => Promise<Result>): Promise<Result> {
  const before = await everyRow();
  const result = await act();
  expect(await everyRow()).toEqual(before);
  return result;
}

type ErrorDetails = Parameters<typeof expectApiError>[3];
export type Refusal = readonly [status: number, code: Parameters<typeof expectApiError>[2], details?: ErrorDetails];

/** `act` is refused with exactly this answer and leaves every row of every table as it was. */
export const expectRefused = (act: () => Promise<Response>, refusal: Refusal): Promise<void> =>
  withoutEffect(async () => {
    await expectApiError(await act(), ...refusal);
  });

/** The same for a request that passed every check before `disturb` ran, right before its guarded write. */
export async function expectRefusedInWrite(disturb: () => Promise<unknown>, act: (DB: D1Database) => Promise<Response>, refusal: Refusal): Promise<void> {
  let before: unknown;
  const { DB, fired } = beforeBatch(GUARDED_WRITE, async () => {
    await disturb();
    before = await everyRow();
  });
  const response = await act(DB);
  expect(fired(), "the request reached its guarded write").toBe(true);
  await expectApiError(response, ...refusal);
  expect(await everyRow()).toEqual(before);
}

/** The real D1 that notes every execution, in a batch or alone, with the text and the bound values of each statement. */
export function recordingDb(): { DB: D1Database; executions: { by: string; statements: { text: string; bound: number }[] }[] } {
  const executions: { by: string; statements: { text: string; bound: number }[] }[] = [];
  const known = new Map<D1PreparedStatement, { real: D1PreparedStatement; text: string; bound: number }>();
  const wrap = (real: D1PreparedStatement, text: string, bound: number): D1PreparedStatement => {
    const statement = new Proxy(real, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const result = (value as (...values: unknown[]) => unknown).apply(target, args);
          if (property === "bind") return wrap(result as D1PreparedStatement, text, args.length);
          executions.push({ by: String(property), statements: [{ text, bound }] });
          return result;
        };
      },
    });
    known.set(statement, { real, text, bound });
    return statement;
  };
  const DB = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") return (text: string) => wrap(target.prepare(text), text, 0);
      if (property === "batch") {
        return (list: D1PreparedStatement[]) => {
          const statements = list.map((statement) => known.get(statement)!);
          executions.push({ by: "batch", statements: statements.map(({ text, bound }) => ({ text, bound })) });
          return target.batch(statements.map(({ real }) => real));
        };
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        executions.push({ by: String(property), statements: [] });
        return (value as (...values: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { DB, executions };
}
