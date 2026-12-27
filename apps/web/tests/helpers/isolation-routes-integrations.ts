import type { IsolationTargets } from "./isolation-fixture";
import { PROBE_REASON, V1, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/integrations.ts` (`integrationsApi`, TASK-124). Tokens are the
// `owner`'s and mappings a leader's; the rows and refusals of both lists are
// asserted in `integrations-api.test.ts`, which also probes a real hidden
// mapping (the ids below name no row).

const TOKENS = `${V1}/integrations/tokens`;
const MAPPINGS = `${V1}/integrations/github-mappings`;
const TOKEN_ID = "iso-absent-pat";
const MAPPING_ID = "iso-absent-mapping";
const revocation = () => ({ expectedVersion: 1, reason: PROBE_REASON });

export const INTEGRATIONS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", TOKENS, "collection", () => TOKENS),
  route("POST", TOKENS, "write", () => TOKENS, (t: IsolationTargets) => ({
    userId: t.userId,
    label: "Isolation probe",
    scopes: ["projects:read"],
    transportScope: "cli",
  })),
  route("POST", `${TOKENS}/:tokenId/revoke`, "write", () => `${TOKENS}/${TOKEN_ID}/revoke`, revocation),
  route("GET", MAPPINGS, "collection", () => MAPPINGS),
  route("POST", MAPPINGS, "write", () => MAPPINGS, (t: IsolationTargets) => ({
    projectId: t.projectId,
    repoFullName: "synthetic-org/isolation-probe",
  })),
  route("POST", `${MAPPINGS}/:mappingId/revoke`, "write", () => `${MAPPINGS}/${MAPPING_ID}/revoke`, revocation),
  route("POST", `${MAPPINGS}/:mappingId/reveal-secret`, "write", () => `${MAPPINGS}/${MAPPING_ID}/reveal-secret`, () => ({})),
];
