import {
  clientRecordListQuerySchema,
  type ClientRecordDetailResponse,
  type ClientRecordListResponse,
} from "@dotteam/shared/contracts/clients";
import { normalizeName } from "@dotteam/shared/contracts/common";
import { Hono, type Context } from "hono";
import {
  archiveClient,
  createClient,
  unarchiveClient,
  updateClient,
  type ClientCommandBase,
  type ClientOutcome,
} from "../src/lib/clients/client-commands";
import { CLIENT_LIST_RESOURCE, CLIENT_LIST_SORT, listClients, readClient } from "../src/lib/clients/client-read";
import { createContact, removeContact, updateContact } from "../src/lib/clients/contact-commands";
import { changeProjectClient, readProjectClient } from "../src/lib/clients/project-client";
import { requestFieldErrors } from "../src/lib/updates/update-request";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { withModule, type ModuleRouteHandler } from "./module-gate";
import { readTextKeyedPage } from "./teams";

// Client record routes (`api.client-records`, TASK-141, AC-14, DEC-025),
// mounted by TASK-137 at `/api/v1` after the member gate. Every handler is
// wrapped by `withModule("clients", ...)`; none calls `use()`, and none is in
// `PAT_SCOPE_ROUTES`. Then each answers in the order of `KP-R2`: request `422`,
// then `403` for everybody who is no leader, whatever the id, then `404`. The
// client of a project is for its readers instead, and hidden is absent there.

export const clientsApi = new Hono<WorkerEnv>();

export const CLIENTS_PATH = "/clients" as const;
export const CLIENT_PATH = "/clients/:clientId" as const;
export const CLIENT_ARCHIVE_PATH = "/clients/:clientId/archive" as const;
export const CLIENT_UNARCHIVE_PATH = "/clients/:clientId/unarchive" as const;
export const CLIENT_CONTACTS_PATH = "/clients/:clientId/contacts" as const;
export const CLIENT_CONTACT_PATH = "/clients/:clientId/contacts/:contactId" as const;
export const PROJECT_CLIENT_RECORD_PATH = "/projects/:projectId/client-record" as const;

/** `GET /api/v1/clients?status&q&cursor&limit`: the directory by name; `q` matches the client name only. */
clientsApi.get(
  CLIENTS_PATH,
  withModule("clients", async (c) => {
    // `readTextKeyedPage` reads these two; every other field is judged by the strict schema.
    const filters = { ...c.req.query() };
    delete filters.limit;
    delete filters.cursor;
    const parsed = clientRecordListQuerySchema.safeParse(filters);
    if (!parsed.success) {
      return apiError(c, "VALIDATION_FAILED", { fieldErrors: requestFieldErrors(parsed.error) });
    }
    const query = parsed.data;
    const { status, q } = query;
    const actorId = c.get("principal").user.id;
    const page = await readTextKeyedPage(c, {
      actorId,
      resource: CLIENT_LIST_RESOURCE,
      filters: { status, q: q === undefined ? undefined : normalizeName(q) },
      sort: CLIENT_LIST_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rows = await listClients(c.env.DB, actorId, query, { after: page.after, fetchLimit: page.page.fetchLimit });
    if (rows === null) {
      return apiError(c, "FORBIDDEN");
    }
    const listed = await page.page.toPage(rows, ({ position }) => position);
    const body: ClientRecordListResponse = { ...listed, items: listed.items.map(({ item }) => item) };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/clients/:clientId`: the fields, the contacts and the linked projects the leader sees. */
clientsApi.get(
  CLIENT_PATH,
  withModule("clients", async (c) => {
    const read = await readClient(c.env.DB, c.get("principal").user.id, c.req.param("clientId") ?? "");
    if (!read.ok) {
      return apiError(c, read.code);
    }
    const body: ClientRecordDetailResponse = read;
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/projects/:projectId/client-record`: the client of a project the reader sees. */
clientsApi.get(
  PROJECT_CLIENT_RECORD_PATH,
  withModule("clients", async (c) => {
    const body = await readProjectClient(c.env.DB, c.get("principal").user.id, c.req.param("projectId") ?? "");
    return body === null ? apiError(c, "NOT_FOUND") : c.json(body, 200);
  }),
);

function outcomeResponse(c: Context<WorkerEnv>, outcome: ClientOutcome<{ ok: true }>, status: 200 | 201): Response {
  if (outcome.ok) {
    return c.json(outcome, status);
  }
  switch (outcome.code) {
    case "VALIDATION_FAILED":
      return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
    case "IDEMPOTENCY_CONFLICT":
    case "TRANSITION_REJECTED":
      return apiError(c, outcome.code, { reason: outcome.reason });
    default:
      return apiError(c, outcome.code);
  }
}

/** A command with the ids of its path; an id a path does not have is empty and never read. */
type PathCommand = ClientCommandBase & { clientId: string; contactId: string; projectId: string };

const command = (
  run: (d1: D1Database, command: PathCommand) => Promise<ClientOutcome<{ ok: true }>>,
  status: 200 | 201 = 200,
): ModuleRouteHandler =>
  withModule("clients", async (c) =>
    outcomeResponse(
      c,
      await run(c.env.DB, {
        actorId: c.get("principal").user.id,
        transport: "web",
        idempotencyKey: c.req.header("Idempotency-Key"),
        bodyText: await c.req.text(),
        clientId: c.req.param("clientId") ?? "",
        contactId: c.req.param("contactId") ?? "",
        projectId: c.req.param("projectId") ?? "",
      }),
      status,
    ),
  );

/** `POST /api/v1/clients`: `201`, also for a replay. */
clientsApi.post(CLIENTS_PATH, command(createClient, 201));

/** `PATCH /api/v1/clients/:clientId` with the changed fields and `expectedVersion`. */
clientsApi.patch(CLIENT_PATH, command(updateClient));

/** `POST /api/v1/clients/:clientId/archive` with `{ expectedVersion }`. */
clientsApi.post(CLIENT_ARCHIVE_PATH, command(archiveClient));

/** `POST /api/v1/clients/:clientId/unarchive` with `{ expectedVersion }`. */
clientsApi.post(CLIENT_UNARCHIVE_PATH, command(unarchiveClient));

/** `POST /api/v1/clients/:clientId/contacts`: `201`, also for a replay. */
clientsApi.post(CLIENT_CONTACTS_PATH, command(createContact, 201));

/** `PATCH /api/v1/clients/:clientId/contacts/:contactId` with the changed fields and the version of the contact. */
clientsApi.patch(CLIENT_CONTACT_PATH, command(updateContact));

/** `DELETE /api/v1/clients/:clientId/contacts/:contactId` with `{ expectedVersion }`: `{ id, status }` alone. */
clientsApi.delete(CLIENT_CONTACT_PATH, command(removeContact));

/** `PUT /api/v1/projects/:projectId/client-record` with `{ clientId, expectedVersion }`, the version of the project. */
clientsApi.put(PROJECT_CLIENT_RECORD_PATH, command(changeProjectClient));
