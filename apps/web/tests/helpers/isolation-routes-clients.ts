import { env } from "cloudflare:workers";
import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/clients.ts` (`clientsApi`, TASK-141). The directory has no reader
// below leader, so everybody else gets one `403` whatever the id; the client of
// a project has every reader of that project.

const leaders = { reader: "leader" } as const;

export const CLIENTS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/clients`, "org-directory", () => `${V1}/clients`, undefined, leaders),
  route("POST", `${V1}/clients`, "org-directory", () => `${V1}/clients`, () => ({ name: "Isolation new client" }), leaders),
  route("GET", `${V1}/clients/:clientId`, "org-directory", (t) => `${V1}/clients/${enc(t.clientId)}`, undefined, leaders),
  route("PATCH", `${V1}/clients/:clientId`, "org-directory", (t) => `${V1}/clients/${enc(t.clientId)}`, () => ({ notes: "Isolation note", ...version() }), leaders),
  route("POST", `${V1}/clients/:clientId/archive`, "org-directory", (t) => `${V1}/clients/${enc(t.clientId)}/archive`, version, leaders),
  route("POST", `${V1}/clients/:clientId/unarchive`, "org-directory", (t) => `${V1}/clients/${enc(t.clientId)}/unarchive`, version, {
    ...leaders,
    success: {
      prepare: async ({ clientId }) => {
        await env.DB.prepare("UPDATE client SET status = 'archived' WHERE id = ?").bind(clientId).run();
        return {};
      },
    },
  }),
  route("POST", `${V1}/clients/:clientId/contacts`, "org-directory", (t) => `${V1}/clients/${enc(t.clientId)}/contacts`, () => ({ name: "Isolation new contact" }), leaders),
  route("PATCH", `${V1}/clients/:clientId/contacts/:contactId`, "org-directory", (t) => `${V1}/clients/${enc(t.clientId)}/contacts/${enc(t.contactId)}`, () => ({ roleTitle: "Isolation role", ...version() }), leaders),
  route("DELETE", `${V1}/clients/:clientId/contacts/:contactId`, "org-directory", (t) => `${V1}/clients/${enc(t.clientId)}/contacts/${enc(t.contactId)}`, version, leaders),
  route("GET", `${V1}/projects/:projectId/client-record`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/client-record`),
  route("PUT", `${V1}/projects/:projectId/client-record`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/client-record`, () => ({ clientId: null, ...version() })),
];
