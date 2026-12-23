import { normalizeName } from "@dotteam/shared/contracts/common";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ENVELOPE_EMAIL_DOMAIN,
  ENVELOPE_SEED,
  ENVELOPE_SMOKE,
  envelopeCountSql,
  envelopeInsertStatements,
  generateEnvelopeDataset,
  insertEnvelopeDataset,
  type EnvelopeDataset,
  type EnvelopeUser,
} from "../../scripts/benchmark-envelope-generator";
import {
  createRecordingD1,
  ENVELOPE_BASELINE_FULL_SCANS,
  explainStatements,
  scannedTable,
  unexpectedFullScans,
  hotReads,
  type HotReadTarget,
  type RecordedStatement,
  type StatementPlan,
} from "../../scripts/benchmark-envelope-plans";
import { createAuth } from "../../src/lib/auth/create-auth";
import worker from "../../worker/index";
import { AUTH_ORIGIN, bootstrapTestOwner, cookieHeaderFrom, signIn, TEST_OWNER } from "../helpers/auth-fixtures";

// `envelope-smoke` (TASK-094, AC-19, `B03-L1-09`): the validation-envelope
// generator on a scaled slice, in `workerd` with the config-defined D1. It
// checks the generated counts and constraint validity, and that every read
// statement the hot API reads send keeps an index (`EXPLAIN QUERY PLAN` has no
// plain `SCAN` of an envelope-volume table). The full-volume run is
// `scripts/benchmark-envelope.mjs` (outside `pnpm test`).

const SMOKE_PASSWORD = "envelope-smoke-passphrase-1";
const SMOKE_NOW_MS = Date.now();

// Every table the generator or the hot reads write, children first.
const RESET_TABLES_CHILD_FIRST = [
  "notification", "comment_assignment", "comment_mention", "handover_event", "handover_task", "handover",
  "daily_checkin_task", "daily_checkin", "comment", "project_update_task", "project_update_revision",
  "project_update", "task_evidence", "file_revision", "file_object", "upload_reservation", "blocker",
  "task_dependency", "milestone_task", "project_baseline_milestone", "project_baseline", "milestone",
  "task_activity", "task_checklist_item", "task", "project_period_kpi", "project_health_override",
  "project_lifecycle_event", "project_team", "team_membership", "project", "team", "outbox_dispatch_receipt",
  "outbox_event", "job_run", "audit_event", "mutation_receipt", "invitation", "member", "session", "account",
  "verification", "auth_rate_limit", "user",
] as const;

let dataset: EnvelopeDataset;
let countsAfterInsert: Record<string, number> | null;
const plans = new Map<string, StatementPlan[]>();

async function sessionCookie(email: string, ip: string): Promise<string> {
  const response = await signIn({ email, password: SMOKE_PASSWORD }, { ip });
  expect(response.status, `sign-in ${email}`).toBe(200);
  return cookieHeaderFrom(response);
}

/** Calls each hot read through the real Worker with a recording `DB`; returns the statements per read. */
async function recordHotReads(cookie: string, target: HotReadTarget, leader: boolean): Promise<Map<string, RecordedStatement[]>> {
  const recorded = new Map<string, RecordedStatement[]>();
  for (const read of hotReads(target)) {
    if (read.leadersOnly && !leader) continue;
    const statements: RecordedStatement[] = [];
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      new Request(`${AUTH_ORIGIN}${read.path}`, { headers: { Cookie: cookie } }),
      { ...env, DB: createRecordingD1(env.DB, statements) },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(response.status, `${read.name} ${read.path}`).toBe(200);
    recorded.set(read.name, statements);
  }
  return recorded;
}

function smokeTarget(user: EnvelopeUser): HotReadTarget {
  const projectRows = dataset.tables.find((entry) => entry.name === "project")?.rows ?? [];
  const teamRows = dataset.tables.find((entry) => entry.name === "project_team")?.rows ?? [];
  const taskRows = dataset.tables.find((entry) => entry.name === "task")?.rows ?? [];
  const visibleProject = projectRows.find(
    (row) => row[6] === "active" && (user.role === "owner" || teamRows.some((team) => team[0] === row[0] && user.teamIds.includes(String(team[1])))),
  );
  const projectId = String(visibleProject?.[0]);
  const today = new Date(SMOKE_NOW_MS + 7 * 3_600_000).toISOString().slice(0, 10);
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  return {
    projectId,
    taskId: String(taskRows.find((row) => row[1] === projectId)?.[0]),
    teamId: user.teamIds[0] ?? dataset.teamIds[0] ?? "",
    today,
    weekStart: new Date(Date.parse(`${today}T00:00:00Z`) - weekday * 86_400_000).toISOString().slice(0, 10),
    searchTerm: "envelope",
  };
}

describe("envelope-smoke: validation-envelope generator and hot query plans (TASK-094)", () => {
  beforeAll(async () => {
    await env.DB.batch(RESET_TABLES_CHILD_FIRST.map((name) => env.DB.prepare(`DELETE FROM "${name}"`)));
    const owner = await bootstrapTestOwner({ ...TEST_OWNER, password: SMOKE_PASSWORD });
    if (!owner.ok) throw new Error("owner bootstrap refused on a reset database");
    const context = await createAuth(env).$context;
    dataset = generateEnvelopeDataset({
      scale: ENVELOPE_SMOKE,
      seed: ENVELOPE_SEED,
      nowMs: SMOKE_NOW_MS,
      ownerUserId: owner.userId,
      passwordHash: await context.password.hash(SMOKE_PASSWORD),
    });
    await insertEnvelopeDataset(env.DB, dataset);
    // Counted before any sign-in adds a session row.
    countsAfterInsert = await env.DB.prepare(envelopeCountSql(dataset)).first<Record<string, number>>();

    const director = dataset.users.find((user) => user.role === "director") as EnvelopeUser;
    const staff = dataset.users.find((user) => user.role === "staff") as EnvelopeUser;
    const sessions: [string, EnvelopeUser, string, boolean][] = [
      ["owner", { ...(dataset.users[0] as EnvelopeUser), email: TEST_OWNER.email }, "192.0.2.91", true],
      ["director", director, "192.0.2.92", true],
      ["staff", staff, "192.0.2.93", false],
    ];
    for (const [label, user, ip, leader] of sessions) {
      const recorded = await recordHotReads(await sessionCookie(user.email, ip), smokeTarget(user), leader);
      for (const [name, statements] of recorded) {
        plans.set(`${label}:${name}`, await explainStatements(env.DB, statements));
      }
    }
  }, 120_000);

  it("is deterministic for a fixed seed and clock", () => {
    const again = generateEnvelopeDataset({
      scale: ENVELOPE_SMOKE,
      seed: ENVELOPE_SEED,
      nowMs: SMOKE_NOW_MS,
      ownerUserId: dataset.users[0]?.id ?? "",
      passwordHash: "unused",
    });
    // The account rows carry the (salted) password hash; every other row must match.
    const statements = (value: EnvelopeDataset) =>
      envelopeInsertStatements({ ...value, tables: value.tables.filter((entry) => entry.name !== "account") }).map(
        (statement) => statement.sql + JSON.stringify(statement.values),
      );
    expect(statements(again)).toEqual(statements(dataset));
  });

  it("writes exactly the generated rows (SELECT COUNT(*) per table)", async () => {
    expect(countsAfterInsert).toEqual(dataset.expectedCounts);
    expect(dataset.expectedCounts.task).toBe(ENVELOPE_SMOKE.tasks);
    expect((dataset.expectedCounts.comment ?? 0) + (dataset.expectedCounts.project_update ?? 0)).toBe(ENVELOPE_SMOKE.commentsAndUpdates);
    expect(dataset.expectedCounts.file_object).toBe(ENVELOPE_SMOKE.files);
    expect(dataset.expectedCounts.user).toBe(ENVELOPE_SMOKE.users);
    expect(dataset.expectedCounts.team).toBe(ENVELOPE_SMOKE.teams);
    expect(dataset.expectedCounts.project).toBe(ENVELOPE_SMOKE.projects);
    const active = await env.DB.prepare("SELECT COUNT(*) AS value FROM project WHERE lifecycle = 'active'").first<{ value: number }>();
    expect(active?.value).toBe(ENVELOPE_SMOKE.activeProjects);
  });

  it("keeps foreign keys, normalized columns and synthetic emails valid", async () => {
    const violations = await env.DB.prepare("PRAGMA foreign_key_check").all();
    expect(violations.results).toEqual([]);
    for (const [tableName, column, source] of [
      ["project", "name_normalized", "name"],
      ["task", "title_normalized", "title"],
      ["team", "name_normalized", "name"],
      ["milestone", "name_normalized", "name"],
      ["handover", "title_normalized", "title"],
      ["project_update", "summary_normalized", "summary"],
    ] as const) {
      const rows = await env.DB.prepare(`SELECT "${source}" AS source, "${column}" AS normalized FROM "${tableName}"`).all<{ source: string; normalized: string }>();
      for (const row of rows.results) expect(row.normalized).toBe(normalizeName(row.source));
    }
    for (const user of dataset.users.slice(1)) expect(user.email.endsWith(`@${ENVELOPE_EMAIL_DOMAIN}`)).toBe(true);
  });

  it("plans every hot read statement with an index outside the Batch 03 baseline (no new plain SCAN of an envelope-volume table)", () => {
    expect(plans.size).toBeGreaterThan(60);
    const regressions = [...plans].flatMap(([key, list]) => {
      const read = key.slice(key.indexOf(":") + 1);
      return unexpectedFullScans(read, list).map((step) => `${key}: ${step}`);
    });
    expect(regressions).toEqual([]);
  });

  it("still sees every baseline full scan (the baseline lists only real scans)", () => {
    const seen = new Set(
      [...plans].flatMap(([key, list]) =>
        list.flatMap((plan) => plan.fullScans.map((step) => `${key.slice(key.indexOf(":") + 1)}:${scannedTable(step)}`)),
      ),
    );
    const stale = Object.entries(ENVELOPE_BASELINE_FULL_SCANS).flatMap(([read, tables]) =>
      tables.filter((name) => !seen.has(`${read}:${name}`)).map((name) => `${read}:${name}`),
    );
    expect(stale).toEqual([]);
  });
});
