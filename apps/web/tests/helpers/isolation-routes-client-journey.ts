import { emptyClientJourneyDraft } from "@dotteam/shared/contracts/client-journey";
import type { IsolationTargets } from "./isolation-fixture";
import { PROBE_REASON, V1, enc, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/client-journey.ts` (`clientJourneyApi`, TASK-100). The three
// reads are leader-only (`B04-L2-01`): a `Staff` reader inside
// the project gets 403, so they are `scoped-read` (hidden answers exactly like
// absent), not `detail` (every reader inside gets 200); their 404 for a hidden
// project is asserted in `client-publication-access.test.ts`.

const PUBLICATION_ID = "iso-absent-publication";
const ASSET_ID = "iso-absent-asset-000";

const client = (t: IsolationTargets) => `${V1}/projects/${enc(t.projectId)}/client`;

export const CLIENT_JOURNEY_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/projects/:projectId/client`, "scoped-read", client),
  route("PUT", `${V1}/projects/:projectId/client/draft`, "write", (t) => `${client(t)}/draft`, () => ({
    draft: emptyClientJourneyDraft(),
    expectedVersion: null,
  })),
  route("GET", `${V1}/projects/:projectId/client/preview`, "scoped-read", (t) => `${client(t)}/preview`),
  route(
    "GET",
    `${V1}/projects/:projectId/client/deliverable-candidates`,
    "scoped-read",
    (t) => `${client(t)}/deliverable-candidates`,
  ),
  route("POST", `${V1}/projects/:projectId/client/publications`, "write", (t) => `${client(t)}/publications`, () => ({
    expectedVersion: 1,
    expectedSourceSignature: "s1.probe",
  })),
  route(
    "POST",
    `${V1}/projects/:projectId/client/publications/:publicationId/withdraw`,
    "write",
    (t) => `${client(t)}/publications/${PUBLICATION_ID}/withdraw`,
    () => ({ expectedVersion: 1, reason: PROBE_REASON }),
  ),
  route(
    "POST",
    `${V1}/projects/:projectId/client/publications/:publicationId/assets/:assetId/withdraw`,
    "write",
    (t) => `${client(t)}/publications/${PUBLICATION_ID}/assets/${ASSET_ID}/withdraw`,
    () => ({ expectedVersion: 1, reason: PROBE_REASON }),
  ),
  route(
    "POST",
    `${V1}/projects/:projectId/client/publications/:publicationId/approvals`,
    "write",
    (t) => `${client(t)}/publications/${PUBLICATION_ID}/approvals`,
    () => ({
      expectedVersion: 1,
      approverName: "Synthetic Client",
      channel: "email",
      evidenceReference: "Synthetic reference",
      approvedOn: "2026-12-01",
    }),
  ),
];
