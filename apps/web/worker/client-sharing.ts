import type {
  ArchiveProjectResponse,
  CreateShareLinkResponse,
  RevokeAllShareLinksResponse,
  ShareLinkCommandResponse,
  ShareLinkListResponse,
} from "@dotteam/shared/contracts/client-journey";
import type { ProjectCommandResponse } from "@dotteam/shared/contracts/projects";
import { Hono, type Context } from "hono";
import { setPublicationCadence } from "../src/lib/client-journey/cadence-command";
import { archiveProject, unarchiveProject } from "../src/lib/client-journey/project-archive-commands";
import { createShareLink, revokeAllShareLinks, revokeShareLink } from "../src/lib/client-journey/share-link-commands";
import type { ProjectSharingOutcome, SharingCommand } from "../src/lib/client-journey/share-link-project";
import { listShareLinks } from "../src/lib/client-journey/share-link-read";
import type { PlanFailure } from "../src/lib/projects/plan-command";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Client sharing routes (`api.client-sharing`, TASK-101): share links,
// revocation, archive, unarchive and publication cadence under
// `/projects/:projectId`. `worker/index.ts` mounts this sub-app at `/api/v1`
// after the session and active-member gate, so every route here is gated and
// its path is relative to `/api/v1`. An unmatched path falls through to the
// TASK-035 `/api/*` 404 envelope. A hidden project is the same 404 as an
// absent one, then `Staff` gets 403. Writes need an `Idempotency-Key` header.
// Only the create answer carries a token; nothing here logs a request or an
// outcome.

export const clientSharingApi = new Hono<WorkerEnv>();

export const SHARE_LINKS_PATH = "/projects/:projectId/share-links" as const;
export const SHARE_LINK_REVOCATIONS_PATH = "/projects/:projectId/share-links/revocations" as const;
export const SHARE_LINK_REVOKE_PATH = "/projects/:projectId/share-links/:linkId/revoke" as const;
export const PROJECT_ARCHIVE_PATH = "/projects/:projectId/archive" as const;
export const PROJECT_UNARCHIVE_PATH = "/projects/:projectId/unarchive" as const;
export const PUBLICATION_CADENCE_PATH = "/projects/:projectId/publication-cadence" as const;

function failureResponse(c: Context<WorkerEnv>, failure: PlanFailure): Response {
  switch (failure.code) {
    case "VALIDATION_FAILED":
      return apiError(c, failure.code, { fieldErrors: failure.fieldErrors });
    case "TRANSITION_REJECTED":
    case "IDEMPOTENCY_CONFLICT":
      return apiError(c, failure.code, { reason: failure.reason });
    default:
      return apiError(c, failure.code);
  }
}

async function commandOf(c: Context<WorkerEnv>): Promise<SharingCommand> {
  return {
    actorId: c.get("principal").user.id,
    transport: "web",
    idempotencyKey: c.req.header("Idempotency-Key"),
    bodyText: await c.req.text(),
    projectId: c.req.param("projectId") ?? "",
  };
}

function projectResponse(c: Context<WorkerEnv>, outcome: ProjectSharingOutcome): Response {
  if (!outcome.ok) return failureResponse(c, outcome);
  const { project, version, mutationId } = outcome;
  const body: ProjectCommandResponse = { ok: true, project, version, mutationId };
  return c.json(body, 200);
}

clientSharingApi.get(SHARE_LINKS_PATH, async (c) => {
  const outcome = await listShareLinks(c.env.DB, {
    actorId: c.get("principal").user.id,
    projectId: c.req.param("projectId"),
  });
  if (!outcome.ok) return failureResponse(c, outcome);
  const body: ShareLinkListResponse = { ok: true, items: outcome.items, activeCount: outcome.activeCount };
  return c.json(body, 200);
});

clientSharingApi.post(SHARE_LINKS_PATH, async (c) => {
  const outcome = await createShareLink(c.env.DB, await commandOf(c));
  if (!outcome.ok) return failureResponse(c, outcome);
  const { link, token, path, mutationId } = outcome;
  const body: CreateShareLinkResponse = { ok: true, link, token, path, mutationId };
  return c.json(body, 201);
});

clientSharingApi.post(SHARE_LINK_REVOCATIONS_PATH, async (c) => {
  const outcome = await revokeAllShareLinks(c.env.DB, await commandOf(c));
  if (!outcome.ok) return failureResponse(c, outcome);
  const { revokedCount, mutationId } = outcome;
  const body: RevokeAllShareLinksResponse = { ok: true, revokedCount, mutationId };
  return c.json(body, 200);
});

clientSharingApi.post(SHARE_LINK_REVOKE_PATH, async (c) => {
  const outcome = await revokeShareLink(c.env.DB, { ...(await commandOf(c)), linkId: c.req.param("linkId") });
  if (!outcome.ok) return failureResponse(c, outcome);
  const { link, mutationId } = outcome;
  const body: ShareLinkCommandResponse = { ok: true, link, mutationId };
  return c.json(body, 200);
});

clientSharingApi.post(PROJECT_ARCHIVE_PATH, async (c) => {
  const outcome = await archiveProject(c.env.DB, await commandOf(c));
  if (!outcome.ok) return failureResponse(c, outcome);
  const { project, version, mutationId, revokedLinkCount, finalHandoverLink } = outcome;
  const body: ArchiveProjectResponse = { ok: true, project, version, mutationId, revokedLinkCount, finalHandoverLink };
  return c.json(body, 200);
});

clientSharingApi.post(PROJECT_UNARCHIVE_PATH, async (c) =>
  projectResponse(c, await unarchiveProject(c.env.DB, await commandOf(c))),
);

clientSharingApi.put(PUBLICATION_CADENCE_PATH, async (c) =>
  projectResponse(c, await setPublicationCadence(c.env.DB, await commandOf(c))),
);
