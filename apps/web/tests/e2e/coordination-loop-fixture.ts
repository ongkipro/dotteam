import { execFile } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, type APIRequestContext } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { postJson } from "./project-updates-fixture";
import { E2E_STATE_PATH } from "./helpers/e2e-instance";
import { createInvitedMember, openPersonaApi, userIdOf, type Persona } from "./helpers/session-personas";

// TASK-095 `coordination-loop-*` fixture: the scenario's own cast and the
// one local-D1 seam it needs. `createCoordinationLoopCast` builds a sending
// ("Loop Delivery") and a receiving ("Loop Design") team of fresh invited
// members through the owner's API, so the scenario's project is visible to no
// seeded persona (other suites count the seeded personas' projects). `executeOnE2eState` follows
// `helpers/session-personas.ts` (`wrangler d1 execute DB --local
// --persist-to <e2e state>`) and is used for exactly three things, always on
// rows the scenario itself created: moving its own handover's `offered_at`
// and its own upload reservations' `created_at` back in time (UTC text in
// the `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` format, DEC-029), and reading
// outbox dispatch receipts and upload reservations, which no API exposes.
// Seeded rows are never written.

const execFileAsync = promisify(execFile);
const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WRANGLER_BIN = path.join(WEB_ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
/** `persistState` path of `vite preview --mode e2e` (vite.config.ts, prepare-state.mjs). */
const E2E_STATE_DIR = path.join(WEB_ROOT, E2E_STATE_PATH);
/** The UTC text format every D1 timestamp uses (DEC-029). */
const UTC_TEXT_FORMAT = "'%Y-%m-%dT%H:%M:%SZ'";
/** Ids and filenames the SQL helper accepts (generated ids and the scenario's own filenames). */
const SQL_SAFE_VALUE = /^[A-Za-z0-9._-]+$/;

export async function withApi<T>(persona: Persona, run: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await openPersonaApi(persona);
  try {
    return await run(api);
  } finally {
    await api.dispose();
  }
}

function sqlValue(value: string): string {
  if (!SQL_SAFE_VALUE.test(value)) {
    throw new Error(`coordination-loop fixture: refusing SQL value ${value}`);
  }
  return `'${value}'`;
}

/** Runs one statement on the local e2e D1 and returns its result rows. */
async function executeOnE2eState<T>(sql: string): Promise<T[]> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [WRANGLER_BIN, "d1", "execute", "DB", "--local", "--persist-to", E2E_STATE_DIR, "--json", "--command", sql],
    { cwd: WEB_ROOT, maxBuffer: 16 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout.slice(stdout.indexOf("["))) as { results: T[] }[];
  return parsed[0]?.results ?? [];
}

/**
 * Moves the scenario's own `offered` handover's latest offer `days` days back,
 * so its 24 WIB working-hour window has passed whatever weekday it is.
 */
export async function ageHandoverOffer(handoverId: string, days: number): Promise<string> {
  await executeOnE2eState(
    `UPDATE handover SET offered_at = strftime(${UTC_TEXT_FORMAT}, 'now', '-${days} days')
     WHERE id = ${sqlValue(handoverId)} AND status = 'offered' AND escalated_at IS NULL`,
  );
  const [row] = await executeOnE2eState<{ offered_at: string }>(
    `SELECT offered_at FROM handover WHERE id = ${sqlValue(handoverId)}`,
  );
  return row?.offered_at ?? "";
}

export interface UploadReservationRow {
  id: string;
  status: string;
  failure_reason: string | null;
  created_at: string;
}

/** The upload reservations of the scenario's own uniquely named upload. */
export async function uploadReservationsNamed(filename: string): Promise<UploadReservationRow[]> {
  return executeOnE2eState<UploadReservationRow>(
    `SELECT id, status, failure_reason, created_at FROM upload_reservation
     WHERE original_filename = ${sqlValue(filename)} ORDER BY created_at, id`,
  );
}

/** Moves the scenario's own upload reservation `hours` hours back (past the 24 h orphan age). */
export async function ageUploadReservation(reservationId: string, hours: number): Promise<void> {
  await executeOnE2eState(
    `UPDATE upload_reservation SET created_at = strftime(${UTC_TEXT_FORMAT}, 'now', '-${hours} hours')
     WHERE id = ${sqlValue(reservationId)}`,
  );
}

export interface OutboxReceiptRow {
  event_id: string;
  status: string;
  outcome: string | null;
}

/** Outbox events (and their in-app receipts) of one of the scenario's own resources. */
export async function outboxReceiptsOf(resourceType: string, resourceId: string): Promise<OutboxReceiptRow[]> {
  return executeOnE2eState<OutboxReceiptRow>(
    `SELECT e.id AS event_id, e.status AS status, r.outcome AS outcome
     FROM outbox_event e LEFT JOIN outbox_dispatch_receipt r ON r.outbox_event_id = e.id AND r.consumer_name = 'in_app'
     WHERE e.resource_type = ${sqlValue(resourceType)} AND e.resource_id = ${sqlValue(resourceId)}
     ORDER BY e.created_at, e.id`,
  );
}

interface JobRun {
  status: string;
  processedCount: number;
}

/** `POST /api/v1/jobs/:jobName/run` as the owner; returns the finished run. */
export async function runJob(owner: APIRequestContext, jobName: string): Promise<JobRun> {
  const response = await owner.post(`/api/v1/jobs/${jobName}/run`, { headers: { Origin: E2E_ORIGIN } });
  expect(response.status(), `${jobName} run: ${await response.text()}`).toBe(200);
  return ((await response.json()) as { run: JobRun }).run;
}

/**
 * Runs a bounded job until a run finds nothing left (every job takes at most
 * `JOB_BATCH_LIMIT` rows per run, and other suites may have queued older
 * rows); returns the number of runs.
 */
export async function runJobUntilIdle(owner: APIRequestContext, jobName: string, maxRuns = 400): Promise<number> {
  for (let runs = 1; runs <= maxRuns; runs += 1) {
    const run = await runJob(owner, jobName);
    expect(run.status, `${jobName} run status`).toBe("succeeded");
    if (run.processedCount === 0) return runs;
  }
  throw new Error(`${jobName} still had work after ${maxRuns} runs`);
}

export interface LoopTeam {
  id: string;
  name: string;
}

export interface CoordinationLoopCast {
  /** Sending team: `director` (the project's accountable owner) and `staff`. */
  sendingTeam: LoopTeam;
  /** Receiving team: `cto`. */
  receivingTeam: LoopTeam;
  director: Persona;
  staff: Persona;
  cto: Persona;
}

/** A team of fresh invited members, created by `owner`. */
async function createLoopTeam(owner: APIRequestContext, name: string, memberIds: string[]): Promise<LoopTeam> {
  let team = (await postJson<{ team: { id: string; name: string; version: number } }>(owner, "/api/v1/teams", { name }, "team create", 201))
    .team;
  for (const userId of memberIds) {
    team = (
      await postJson<{ team: { id: string; name: string; version: number } }>(
        owner,
        `/api/v1/teams/${encodeURIComponent(team.id)}/members`,
        { userId, expectedVersion: team.version },
        "team member add",
      )
    ).team;
  }
  return { id: team.id, name: team.name };
}

export async function createCoordinationLoopCast(owner: APIRequestContext, token: string): Promise<CoordinationLoopCast> {
  const director = await createInvitedMember("director");
  const staff = await createInvitedMember("staff");
  const cto = await createInvitedMember("cto");
  const [directorId, staffId, ctoId] = [
    await withApi(director, userIdOf),
    await withApi(staff, userIdOf),
    await withApi(cto, userIdOf),
  ];
  return {
    sendingTeam: await createLoopTeam(owner, `Loop Delivery ${token}`, [directorId, staffId]),
    receivingTeam: await createLoopTeam(owner, `Loop Design ${token}`, [ctoId]),
    director,
    staff,
    cto,
  };
}
