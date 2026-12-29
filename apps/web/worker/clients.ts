import { Hono } from "hono";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute, withModule } from "./module-gate";

// Client record routes (TASK-137), mounted at `/api/v1` after the member gate.
// Every handler is wrapped by `withModule("clients", ...)`; none calls `use()`.
// A route that still has `unfinishedRoute` answers the neutral `404`; its task
// replaces that handler here.

export const clientsApi = new Hono<WorkerEnv>();

export const CLIENTS_PATH = "/clients" as const;
export const CLIENT_PATH = "/clients/:clientId" as const;
export const CLIENT_ARCHIVE_PATH = "/clients/:clientId/archive" as const;
export const CLIENT_UNARCHIVE_PATH = "/clients/:clientId/unarchive" as const;
export const CLIENT_CONTACTS_PATH = "/clients/:clientId/contacts" as const;
export const CLIENT_CONTACT_PATH = "/clients/:clientId/contacts/:contactId" as const;
export const PROJECT_CLIENT_RECORD_PATH = "/projects/:projectId/client-record" as const;

clientsApi.get(CLIENTS_PATH, withModule("clients", unfinishedRoute));
clientsApi.post(CLIENTS_PATH, withModule("clients", unfinishedRoute));
clientsApi.get(CLIENT_PATH, withModule("clients", unfinishedRoute));
clientsApi.patch(CLIENT_PATH, withModule("clients", unfinishedRoute));
clientsApi.post(CLIENT_ARCHIVE_PATH, withModule("clients", unfinishedRoute));
clientsApi.post(CLIENT_UNARCHIVE_PATH, withModule("clients", unfinishedRoute));
clientsApi.post(CLIENT_CONTACTS_PATH, withModule("clients", unfinishedRoute));
clientsApi.patch(CLIENT_CONTACT_PATH, withModule("clients", unfinishedRoute));
clientsApi.delete(CLIENT_CONTACT_PATH, withModule("clients", unfinishedRoute));
clientsApi.get(PROJECT_CLIENT_RECORD_PATH, withModule("clients", unfinishedRoute));
clientsApi.put(PROJECT_CLIENT_RECORD_PATH, withModule("clients", unfinishedRoute));
