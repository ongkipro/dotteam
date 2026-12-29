import { normalizeName } from "@dotteam/shared/contracts/common";
import {
  CLIENT_CONTACTS_MAX,
  CLIENT_RECORD_NAME_MAX_LENGTH,
  type ClientContact,
  type ClientRecordDetail,
  type ClientRecordListItem,
  type ClientRecordListQuery,
  type ClientRecordStatus,
} from "@dotteam/shared/contracts/clients";
import { sql, type SQL } from "drizzle-orm";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { openProjectSql } from "../permissions/conversation-access-sql";
import {
  activeMemberSeesProjectSql,
  visibilitySqlToDrizzle,
  type RenderedVisibilitySql,
} from "../permissions/project-visibility-sql";
import { activePersonSql, leaderRoleSql, projectRightSql } from "../permissions/scope-visibility-sql";

// Client directory reads (TASK-141, `api.client-records`, DEC-023, DEC-025,
// `KP-R1`, `KP-R3`). Only a leader (`owner`, Director, CTO) reads a client or a
// contact; everybody else is refused alike for every id. A leader sees the
// linked projects they read, and nothing says that there are others. Every read
// is one D1 batch whose first statement decides access.

/** Cursor binding of the list (`api.pagination`). */
export const CLIENT_LIST_RESOURCE = "clients";
export const CLIENT_LIST_SORT = "name_normalized:asc,id:asc";

const bound = (value: string): RenderedVisibilitySql => ({ sql: "?", params: [value] });

/** `actorId` is an active `owner`, Director or CTO. */
export const leadsSql = (actorId: string): SQL =>
  visibilitySqlToDrizzle(activePersonSql(bound(actorId), [], "reader", leaderRoleSql));

/** `actorId` reads the project of the row `alias`. */
export const seesProjectSql = (actorId: string, alias: string): SQL =>
  visibilitySqlToDrizzle(activeMemberSeesProjectSql(bound(actorId), { sql: `"${alias}"."id"`, params: [] }, "viewer"));

/** `actorId` leads the project of the row `alias`, and it is open: they may link and unlink its client. */
export function changesClientSql(actorId: string, alias: string): SQL {
  const leads = activePersonSql(bound(actorId), [alias], "leader", (person) =>
    projectRightSql("lead", `"${alias}"."id"`, person, "leader"),
  );
  return sql`(${sql.raw(openProjectSql(alias))} AND ${visibilitySqlToDrizzle(leads)})`;
}

/** The first statement of every read of the directory: one row for a leader. */
const probeSql = (actorId: string) => sql`SELECT 1 AS "leads" WHERE ${leadsSql(actorId)}`;

export type ClientReadRefusal = { ok: false; code: "FORBIDDEN" | "NOT_FOUND" };
const FORBIDDEN: ClientReadRefusal = { ok: false, code: "FORBIDDEN" };
const NOT_FOUND: ClientReadRefusal = { ok: false, code: "NOT_FOUND" };

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export interface ClientListPage {
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

export interface ListedClient {
  item: ClientRecordListItem;
  position: { sortValue: string; id: string };
}

interface ListRow {
  id: string;
  name: string;
  status: ClientRecordStatus;
  service_package: string;
  contract_end_on: string | null;
  sort_key: string;
  contact_count: number;
  project_count: number;
}

/** Up to `fetchLimit` clients after `after`, by name, then id; `null` for somebody who is no leader. */
export async function listClients(
  d1: D1Database,
  actorId: string,
  { status, q }: ClientRecordListQuery,
  { after, fetchLimit }: ClientListPage,
): Promise<ListedClient[] | null> {
  const conditions: SQL[] = [sql`1 = 1`];
  if (status !== "all") {
    conditions.push(sql`"listed"."status" = ${status}`);
  }
  if (q !== undefined) {
    conditions.push(sql`instr("listed"."name_normalized", ${normalizeName(q)}) > 0`);
  }
  // The key of 120 characters can hold 480, more than a cursor carries; its beginning orders as well.
  const sortKey = sql`substr("listed"."name_normalized", 1, ${CLIENT_RECORD_NAME_MAX_LENGTH})`;
  if (after !== null) {
    conditions.push(sql`(${sortKey}, "listed"."id") > (${after.sortValue}, ${after.id})`);
  }
  // Contacts and projects are counted for the rows of the page only.
  const [leads, rows] = await readScopedRows<[unknown[], ListRow[]]>(d1, [
    probeSql(actorId),
    sql`SELECT "page".*,
        (SELECT COUNT(*) FROM "client_contact" AS "person" WHERE "person"."client_id" = "page"."id" AND "person"."status" = 'active') AS "contact_count",
        (SELECT COUNT(*) FROM "project" AS "linked" WHERE "linked"."client_id" = "page"."id" AND ${seesProjectSql(actorId, "linked")}) AS "project_count"
      FROM (SELECT "listed"."id", "listed"."name", "listed"."status", "listed"."service_package", "listed"."contract_end_on", ${sortKey} AS "sort_key"
        FROM "client" AS "listed" WHERE ${sql.join(conditions, sql` AND `)} ORDER BY "sort_key", "listed"."id" LIMIT ${fetchLimit}) AS "page"
      ORDER BY "page"."sort_key", "page"."id"`,
  ]);
  if (leads.length === 0) {
    return null;
  }
  return rows.map((row) => ({
    item: {
      id: row.id,
      name: row.name,
      status: row.status,
      servicePackage: row.service_package,
      contractEndOn: row.contract_end_on,
      contactCount: row.contact_count,
      projectCount: row.project_count,
    },
    position: { sortValue: row.sort_key, id: row.id },
  }));
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

export interface StoredClient {
  id: string;
  version: number;
  name: string;
  status: ClientRecordStatus;
  contract_reference: string;
  contract_start_on: string | null;
  contract_end_on: string | null;
  service_package: string;
  scope_summary: string;
  notes: string;
  updated_at: string;
}

export interface StoredContact {
  id: string;
  version: number;
  name: string;
  role_title: string;
  email: string;
  phone: string;
  status: "active" | "removed";
}

const clientSql = (clientId: string) =>
  sql`SELECT "record"."id", "record"."version", "record"."name", "record"."status", "record"."contract_reference",
      "record"."contract_start_on", "record"."contract_end_on", "record"."service_package", "record"."scope_summary",
      "record"."notes", "record"."updated_at"
    FROM "client" AS "record" WHERE "record"."id" = ${clientId}`;

const contactsSql = (clientId: string, rest: SQL) =>
  sql`SELECT "person"."id", "person"."version", "person"."name", "person"."role_title", "person"."email", "person"."phone", "person"."status"
    FROM "client_contact" AS "person" WHERE "person"."client_id" = ${clientId} ${rest}`;

const contactView = ({ id, name, role_title: roleTitle, email, phone, version }: StoredContact): ClientContact => ({
  id,
  name,
  roleTitle,
  email,
  phone,
  version,
});

interface LinkedProjectRow {
  id: string;
  name: string;
  version: number;
  can_unlink: number;
}

/** `GET /api/v1/clients/:clientId`: the client with its contacts and the linked projects `actorId` sees. */
export async function readClient(
  d1: D1Database,
  actorId: string,
  clientId: string,
): Promise<{ ok: true; client: ClientRecordDetail } | ClientReadRefusal> {
  const [leads, [row], contacts, projects] = await readScopedRows<
    [unknown[], StoredClient[], StoredContact[], LinkedProjectRow[]]
  >(d1, [
    probeSql(actorId),
    clientSql(clientId),
    contactsSql(clientId, sql`AND "person"."status" = 'active' ORDER BY "person"."name", "person"."id"`),
    sql`SELECT "linked"."id", "linked"."name", "linked"."version", ${changesClientSql(actorId, "linked")} AS "can_unlink"
      FROM "project" AS "linked" WHERE "linked"."client_id" = ${clientId} AND ${seesProjectSql(actorId, "linked")}
      ORDER BY "linked"."name_normalized", "linked"."id"`,
  ]);
  if (leads.length === 0) {
    return FORBIDDEN;
  }
  if (row === undefined) {
    return NOT_FOUND;
  }
  const open = row.status === "active";
  return {
    ok: true,
    client: {
      id: row.id,
      name: row.name,
      status: row.status,
      contractReference: row.contract_reference,
      contractStartOn: row.contract_start_on,
      contractEndOn: row.contract_end_on,
      servicePackage: row.service_package,
      scopeSummary: row.scope_summary,
      notes: row.notes,
      contacts: contacts.map(contactView),
      projects: projects.map(({ id, name, version, can_unlink }) => ({ id, name, version, canUnlink: can_unlink === 1 })),
      allowedActions: {
        edit: open,
        archive: open,
        unarchive: !open,
        addContact: open && contacts.length < CLIENT_CONTACTS_MAX,
        editContact: open,
        removeContact: true,
      },
      version: row.version,
      updatedAt: row.updated_at,
    },
  };
}

/**
 * What a command plans from: the client, and its contact `contactId` in any
 * state, `null` when the client has none with that id.
 */
export async function readStoredClient(
  d1: D1Database,
  actorId: string,
  clientId: string,
  contactId = "",
): Promise<{ ok: true; client: StoredClient; contact: StoredContact | null } | ClientReadRefusal> {
  const [leads, [client], [contact]] = await readScopedRows<[unknown[], StoredClient[], StoredContact[]]>(d1, [
    probeSql(actorId),
    clientSql(clientId),
    contactsSql(clientId, sql`AND "person"."id" = ${contactId}`),
  ]);
  if (leads.length === 0) {
    return FORBIDDEN;
  }
  return client === undefined ? NOT_FOUND : { ok: true, client, contact: contact ?? null };
}

/** One contact that is not removed, as a leader sees it now. */
export async function readContact(
  d1: D1Database,
  actorId: string,
  clientId: string,
  contactId: string,
): Promise<{ ok: true; contact: ClientContact } | ClientReadRefusal> {
  const stored = await readStoredClient(d1, actorId, clientId, contactId);
  if (!stored.ok) {
    return stored;
  }
  return stored.contact?.status === "active" ? { ok: true, contact: contactView(stored.contact) } : NOT_FOUND;
}
