import type {
  ClientJourneyResponse,
  DeliverableCandidatesResponse,
} from "@dotteam/shared/contracts/client-journey";
import { Hono, type Context } from "hono";
import { listDeliverableCandidates } from "../src/lib/client-journey/draft-candidates";
import { saveClientDraft } from "../src/lib/client-journey/draft-commands";
import { previewClientJourney } from "../src/lib/client-journey/draft-preview";
import { recordExternalApproval } from "../src/lib/client-journey/external-approval-commands";
import { loadLeaderAccess, type ClientJourneyFailure } from "../src/lib/client-journey/publication-access";
import {
  publishClientJourney,
  withdrawClientAsset,
  withdrawClientPublication,
} from "../src/lib/client-journey/publication-commands";
import { readClientJourney } from "../src/lib/client-journey/publication-read";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Client Project Journey routes (`api.client-journey`, TASK-100): draft,
// preview, deliverable candidates, publish, withdrawal, history and external
// approvals under `/projects/:projectId/client`.
// Pre-mounted by TASK-097 so the Batch 04 API lanes edit only their module:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path is
// relative to `/api/v1`. An unmatched path falls through to the TASK-035
// `/api/*` 404 envelope.
//
// Leaders only: a hidden project is the same 404 as an absent one, then
// `Staff` is 403. Writes need an `Idempotency-Key` header and the journey's
// `expectedVersion`. No route accepts a clock.

export const clientJourneyApi = new Hono<WorkerEnv>();

export const CLIENT_JOURNEY_PATH = "/projects/:projectId/client" as const;
export const CLIENT_DRAFT_PATH = "/projects/:projectId/client/draft" as const;
export const CLIENT_PREVIEW_PATH = "/projects/:projectId/client/preview" as const;
export const CLIENT_CANDIDATES_PATH = "/projects/:projectId/client/deliverable-candidates" as const;
export const CLIENT_PUBLICATIONS_PATH = "/projects/:projectId/client/publications" as const;
export const CLIENT_PUBLICATION_WITHDRAW_PATH =
  "/projects/:projectId/client/publications/:publicationId/withdraw" as const;
export const CLIENT_ASSET_WITHDRAW_PATH =
  "/projects/:projectId/client/publications/:publicationId/assets/:assetId/withdraw" as const;
export const CLIENT_APPROVALS_PATH = "/projects/:projectId/client/publications/:publicationId/approvals" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

function failureResponse(c: Context<WorkerEnv>, failure: ClientJourneyFailure): Response {
  return apiError(c, failure.code, {
    ...("reason" in failure ? { reason: failure.reason } : {}),
    ...("fieldErrors" in failure ? { fieldErrors: failure.fieldErrors } : {}),
  });
}

async function commandBase(c: Context<WorkerEnv>) {
  return {
    actorId: c.get("principal").user.id,
    transport: "web" as const,
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
    projectId: c.req.param("projectId") ?? "",
    publicationId: c.req.param("publicationId") ?? "",
  };
}

/** `GET /api/v1/projects/:projectId/client`: draft, current publication, freshness, history, allowed actions. */
export async function handleGetClientJourney(c: Context<WorkerEnv>): Promise<Response> {
  const leader = await loadLeaderAccess(c.env.DB, c.get("principal").user.id, c.req.param("projectId") ?? "");
  if (!leader.ok) return failureResponse(c, leader.failure);
  const journey = await readClientJourney(c.env.DB, leader.scope, leader.access.projectId);
  if (journey === null) return apiError(c, "NOT_FOUND");
  const body: ClientJourneyResponse = { ok: true, journey };
  return c.json(body, 200);
}

/** `PUT /api/v1/projects/:projectId/client/draft` with `{ draft, expectedVersion }`. */
export async function handleSaveClientDraft(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await saveClientDraft(c.env.DB, await commandBase(c));
  return outcome.ok ? c.json(outcome, 200) : failureResponse(c, outcome);
}

/** `GET /api/v1/projects/:projectId/client/preview`: what the stored draft would publish now. */
export async function handlePreviewClientJourney(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await previewClientJourney(c.env.DB, {
    actorId: c.get("principal").user.id,
    projectId: c.req.param("projectId") ?? "",
  });
  return outcome.ok ? c.json(outcome, 200) : failureResponse(c, outcome);
}

/** `GET /api/v1/projects/:projectId/client/deliverable-candidates`. */
export async function handleDeliverableCandidates(c: Context<WorkerEnv>): Promise<Response> {
  const leader = await loadLeaderAccess(c.env.DB, c.get("principal").user.id, c.req.param("projectId") ?? "");
  if (!leader.ok) return failureResponse(c, leader.failure);
  const body: DeliverableCandidatesResponse = {
    ok: true,
    items: await listDeliverableCandidates(c.env.DB, leader.access.projectId),
  };
  return c.json(body, 200);
}

/** `POST /api/v1/projects/:projectId/client/publications` with `{ expectedVersion, expectedSourceSignature, changeNote? }`. */
export async function handlePublishClientJourney(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await publishClientJourney(c.env.DB, await commandBase(c));
  return outcome.ok ? c.json(outcome, 201) : failureResponse(c, outcome);
}

/** `POST …/client/publications/:publicationId/withdraw` with `{ expectedVersion, reason }`. */
export async function handleWithdrawClientPublication(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await withdrawClientPublication(c.env.DB, await commandBase(c));
  return outcome.ok ? c.json(outcome, 200) : failureResponse(c, outcome);
}

/** `POST …/client/publications/:publicationId/assets/:assetId/withdraw` with `{ expectedVersion, reason }`. */
export async function handleWithdrawClientAsset(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await withdrawClientAsset(c.env.DB, {
    ...(await commandBase(c)),
    assetId: c.req.param("assetId") ?? "",
  });
  return outcome.ok ? c.json(outcome, 200) : failureResponse(c, outcome);
}

/** `POST …/client/publications/:publicationId/approvals`: a manually recorded external approval. */
export async function handleRecordExternalApproval(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await recordExternalApproval(c.env.DB, await commandBase(c));
  return outcome.ok ? c.json(outcome, 201) : failureResponse(c, outcome);
}

clientJourneyApi.get(CLIENT_JOURNEY_PATH, handleGetClientJourney);
clientJourneyApi.put(CLIENT_DRAFT_PATH, handleSaveClientDraft);
clientJourneyApi.get(CLIENT_PREVIEW_PATH, handlePreviewClientJourney);
clientJourneyApi.get(CLIENT_CANDIDATES_PATH, handleDeliverableCandidates);
clientJourneyApi.post(CLIENT_PUBLICATIONS_PATH, handlePublishClientJourney);
clientJourneyApi.post(CLIENT_PUBLICATION_WITHDRAW_PATH, handleWithdrawClientPublication);
clientJourneyApi.post(CLIENT_ASSET_WITHDRAW_PATH, handleWithdrawClientAsset);
clientJourneyApi.post(CLIENT_APPROVALS_PATH, handleRecordExternalApproval);
