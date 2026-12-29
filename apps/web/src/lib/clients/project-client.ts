import {
  clientRecordLinkRequestSchema,
  type ClientRecordLinkResponse,
  type ClientRecordProjectResponse,
  type ClientRecordStatus,
} from "@dotteam/shared/contracts/clients";
import { sql } from "drizzle-orm";
import { MAX_IDENTIFIER_LENGTH } from "../../db/guarded-columns";
import { readScopedRows } from "../coordination/scoped-statements";
import { prepareGuardedMutation } from "../guarded-mutation";
import { parseCommandRequest } from "../updates/update-request";
import { commitPlanned, invalid, type ClientCommandBase, type ClientOutcome } from "./client-commands";
import { changesClientSql, leadsSql, seesProjectSql } from "./client-read";

// The client of a project (TASK-141, `api.client-records`, DEC-040 (4),
// `B06-L1-12`). Every reader of the project learns the name of its client, and
// only a leader more. Linking and unlinking are one guarded update of
// `project.client_id` with the version of the project; the public client page
// (`/projects/:projectId/client`) is never read or written here.

/** Audit action of linking and unlinking; the Activity labels know it. */
export const PROJECT_CLIENT_CHANGED_OPERATION = "project.client_changed";

/** A hidden or absent client cannot differ here, because the sender leads the project; an archived one gets the same. */
export const CLIENT_NOT_LINKABLE_MESSAGE = "Choose an active client.";

/** Stands for a client id longer than any stored one, so it is judged as absent in its place. */
const NO_CLIENT = "-";

interface ProjectClientRow {
  version: number;
  client_id: string | null;
  name: string | null;
  status: ClientRecordStatus | null;
  is_leader: number;
  may_change: number;
}

/** The project `actorId` reads with its client, in one statement; `null` when it is absent or hidden. */
async function readProjectRow(d1: D1Database, actorId: string, projectId: string): Promise<ProjectClientRow | null> {
  const [[row]] = await readScopedRows<[ProjectClientRow[]]>(d1, [
    sql`SELECT "own"."version", "own"."client_id", "linked"."name", "linked"."status",
        ${leadsSql(actorId)} AS "is_leader", ${changesClientSql(actorId, "own")} AS "may_change"
      FROM "project" AS "own" LEFT JOIN "client" AS "linked" ON "linked"."id" = "own"."client_id"
      WHERE "own"."id" = ${projectId} AND ${seesProjectSql(actorId, "own")}`,
  ]);
  return row ?? null;
}

/** `GET /api/v1/projects/:projectId/client-record`; `null` when `actorId` cannot read the project. */
export async function readProjectClient(
  d1: D1Database,
  actorId: string,
  projectId: string,
): Promise<ClientRecordProjectResponse | null> {
  const row = await readProjectRow(d1, actorId, projectId);
  if (row === null) {
    return null;
  }
  const { client_id: id, name, status } = row;
  const linked = id === null || name === null || status === null ? null : { id, name, status };
  if (row.is_leader !== 1) {
    return {
      ok: true,
      access: "staff",
      client: linked && { name: linked.name },
      allowedActions: { link: false, unlink: false },
    };
  }
  const link = row.may_change === 1;
  return { ok: true, access: "leader", client: linked, allowedActions: { link, unlink: link && linked !== null } };
}

export interface ProjectClientCommand extends ClientCommandBase {
  /** The project id of the path. */
  projectId: string;
}

/** `PUT /api/v1/projects/:projectId/client-record`: links an active client, or unlinks with `null`. */
export async function changeProjectClient(
  d1: D1Database,
  command: ProjectClientCommand,
): Promise<ClientOutcome<ClientRecordLinkResponse>> {
  const parsed = parseCommandRequest(command, clientRecordLinkRequestSchema);
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { actorId, transport, projectId } = command;
  const { clientId, expectedVersion } = parsed.request;
  const stored = await readProjectRow(d1, actorId, projectId);
  if (stored === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const prepared = await prepareGuardedMutation(d1, {
    actorId,
    transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: PROJECT_CLIENT_CHANGED_OPERATION,
    resourceTable: "project",
    resourceId: projectId,
    expectedVersion,
    // The schema counts characters, the guard UTF-16 units; no stored id is longer.
    changes: { client_id: clientId !== null && clientId.length > MAX_IDENTIFIER_LENGTH ? NO_CLIENT : clientId },
    rootConditions: [
      { kind: "actor_reads_scope" },
      { kind: "actor_leads_scope" },
      { kind: "scope_open" },
      { kind: "client_linkable" },
    ],
    requestPayload: parsed.request,
  });
  return commitPlanned<ClientRecordLinkResponse>(
    prepared,
    {
      references: { client_linkable: ["clientId", CLIENT_NOT_LINKABLE_MESSAGE] },
      row: { id: projectId, version: stored.version, expectedVersion },
      unchanged: stored.client_id === clientId,
    },
    async ({ version, mutationId }) => {
      const now = await readProjectClient(d1, actorId, projectId);
      return now === null ? { ok: false, code: "NOT_FOUND" } : { ...now, version, mutationId };
    },
  );
}
