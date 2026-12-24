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

export type IsolationRouteKind = "detail" | "write" | "scoped-read" | "collection";

export interface IsolationRoute {
  method: IsolationMethod;
  /** The pattern as registered, with the `/api/v1` mount prefix. */
  route: string;
  kind: IsolationRouteKind;
  path: (targets: IsolationTargets) => string;
  body?: (targets: IsolationTargets) => unknown;
  /** A transport other than JSON (file upload and file delete). */
  send?: (member: CoordinationApiMember, targets: IsolationTargets) => Promise<Response>;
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
): IsolationRoute {
  return { method, route: pattern, kind, path, body };
}

export const version = () => ({ expectedVersion: 1 });
