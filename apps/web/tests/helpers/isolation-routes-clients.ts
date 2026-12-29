import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/clients.ts` (`clientsApi`, TASK-137). The directory has no reader
// below leader, the client of a project has every reader of it.

export const CLIENTS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/clients`, "restricted-detail", () => `${V1}/clients`),
  route("POST", `${V1}/clients`, "restricted-detail", () => `${V1}/clients`, () => ({ name: "Isolation new client" })),
  route("GET", `${V1}/clients/:clientId`, "restricted-detail", (t) => `${V1}/clients/${enc(t.clientId)}`),
  route("PATCH", `${V1}/clients/:clientId`, "restricted-detail", (t) => `${V1}/clients/${enc(t.clientId)}`, () => ({ notes: "Isolation note", ...version() })),
  route("POST", `${V1}/clients/:clientId/archive`, "restricted-detail", (t) => `${V1}/clients/${enc(t.clientId)}/archive`, version),
  route("POST", `${V1}/clients/:clientId/unarchive`, "restricted-detail", (t) => `${V1}/clients/${enc(t.clientId)}/unarchive`, version),
  route("POST", `${V1}/clients/:clientId/contacts`, "restricted-detail", (t) => `${V1}/clients/${enc(t.clientId)}/contacts`, () => ({ name: "Isolation new contact" })),
  route("PATCH", `${V1}/clients/:clientId/contacts/:contactId`, "restricted-detail", (t) => `${V1}/clients/${enc(t.clientId)}/contacts/${enc(t.contactId)}`, () => ({ roleTitle: "Isolation role", ...version() })),
  route("DELETE", `${V1}/clients/:clientId/contacts/:contactId`, "restricted-detail", (t) => `${V1}/clients/${enc(t.clientId)}/contacts/${enc(t.contactId)}`, version),
  route("GET", `${V1}/projects/:projectId/client-record`, "restricted-detail", (t) => `${V1}/projects/${enc(t.projectId)}/client-record`),
  route("PUT", `${V1}/projects/:projectId/client-record`, "restricted-detail", (t) => `${V1}/projects/${enc(t.projectId)}/client-record`, () => ({ clientId: null, ...version() })),
];
