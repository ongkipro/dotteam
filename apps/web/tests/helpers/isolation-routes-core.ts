import type { CoordinationApiMember } from "./coordination-fixture";
import type { IsolationMethod, IsolationTargets } from "./isolation-fixture";

// Entry type and builders of the TASK-087 isolation route catalogue; the
// entries live in one `isolation-routes-<module>.ts` file per Worker module
// (TASK-097) and `isolation-routes.ts` joins them. Every entry is a request
// that is valid apart from authority, so a refusal is never a body or key
// error.
//
// Kinds:
// - `detail`: a read of one record or of one project's records named by id;
//   a hidden id must be `404 NOT_FOUND`, exactly like an absent one.
// - `write`: a command on a record named by id; a hidden id must get the
//   same status and error code as an absent one (403 or 404), with no effect.
// - `scoped-read`: a read filtered by a member id (`/checkins?userId`); a
//   hidden member must be answered exactly like an absent one.
// - `collection`: no id in the path; the reader's scope decides the rows
//   (`cross-team-isolation-discovery.test.ts`).
// - `restricted-detail`: a route of the process modules (TASK-137) whose
//   handler is still `unfinishedRoute`: the neutral `404` for a hidden and an
//   absent id and for people inside too. The suite refuses this kind on a
//   finished handler, so the task that writes the handler also gives its entry
//   the final kind.
// - `org-directory`: a directory with no reader below `reader`; everybody else
//   gets the same `403` for every id, known or not.

export type IsolationRouteKind = "detail" | "write" | "scoped-read" | "collection" | "restricted-detail" | "org-directory";

/** The request that succeeds, where the catalogued one as the `owner` does not (`openapi-parity.test.ts`). */
export interface IsolationRouteSuccess {
  as?: "owner" | "deliveryDirector" | "dualStaff";
  /** Writes the state the request needs into the Shared records and names what differs. */
  prepare?: (targets: IsolationTargets) => Promise<{ path?: string; body?: unknown }>;
}

export interface IsolationRoute {
  method: IsolationMethod;
  /** The pattern as registered, with the `/api/v1` mount prefix. */
  route: string;
  kind: IsolationRouteKind;
  path: (targets: IsolationTargets) => string;
  body?: (targets: IsolationTargets) => unknown;
  /** A transport other than JSON (file upload and file delete). */
  send?: (member: CoordinationApiMember, targets: IsolationTargets) => Promise<Response>;
  /** Of an `org-directory`: who reads it, the `owner` or every leader. */
  reader?: "owner" | "leader";
  /** `422` for a create that names its record in the body: the same field error for hidden and absent (`KP-R2`). */
  refusal?: 422;
  success?: IsolationRouteSuccess;
}

export const V1 = "/api/v1";
export const enc = encodeURIComponent;
export const PROBE_REASON = "Isolation probe reason.";

export function route(
  method: IsolationMethod,
  pattern: string,
  kind: IsolationRouteKind,
  path: (targets: IsolationTargets) => string,
  body?: (targets: IsolationTargets) => unknown,
  options: Pick<IsolationRoute, "reader" | "refusal" | "success"> = {},
): IsolationRoute {
  return { method, route: pattern, kind, path, body, ...options };
}

export const version = () => ({ expectedVersion: 1 });
