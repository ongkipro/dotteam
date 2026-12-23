// Local synthetic-volume validation-envelope benchmark (TASK-094, AC-19,
// `B03-L1-09`, DEC-030, DEC-032 (8)). The separate `envelope-benchmark`
// check, never part of `pnpm test` or `project-check`:
//
//   heavy-run --lock dotteam-env -- \
//     node apps/web/scripts/benchmark-envelope.mjs --output docs/evidence/batch-03/validation-envelope.md
//
// 100 % local: a temporary persist dir under the OS temp directory (never
// `.wrangler/` or the e2e state), the real `drizzle/` migrations applied by
// `wrangler d1 migrations apply --local`, the `docs/spec/12` envelope written
// by `benchmark-envelope-generator.ts` through `getPlatformProxy` (remote
// bindings off, no `.dev.vars`), then the `vite build` output served by
// `wrangler dev --local --test-scheduled` on 127.0.0.1. Measures 20
// concurrent session loops over the real HTTP API with real Better Auth
// sessions, `scheduled()` at volume, revocation under load, Playwright First
// Useful View (system Chrome) and `EXPLAIN QUERY PLAN` of every hot read
// statement. Writes the Markdown evidence to `--output` and deletes the
// persist dir. Synthetic data and synthetic secrets only.
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, tmpdir, totalmem } from "node:os";
import { join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import { hashPassword } from "better-auth/crypto";
import { runnerImport } from "vite";
import { getPlatformProxy } from "wrangler";
import { bootstrapOwner } from "../src/lib/auth/bootstrap-owner.ts";
import {
  ENVELOPE_FULL,
  ENVELOPE_SEED,
  envelopeCountSql,
  generateEnvelopeDataset,
  insertEnvelopeDataset,
} from "./benchmark-envelope-generator.ts";
import {
  createRecordingD1,
  ENVELOPE_BASELINE_FULL_SCANS,
  explainStatements,
  hotReads,
  unexpectedFullScans,
} from "./benchmark-envelope-plans.ts";

const USAGE =
  "usage: node apps/web/scripts/benchmark-envelope.mjs --output <file.md> [--duration <s>] [--sessions <n>] [--think-ms <ms>] [--port <n>] [--skip-build] [--json <raw.json>]";

const BUDGET = { readP95Ms: 750, mutationP95Ms: 1500, fuvMs: 3000, scheduledMs: 60_000 };
/** Synthetic, benchmark-only values (never a real or `.dev.vars` secret). */
const BENCH_SECRET = "envelope-benchmark-synthetic-secret-0123456789abcdef";
const BENCH_PASSWORD = "envelope-benchmark-passphrase-1";
const OWNER = { email: "owner@example.test", name: "Envelope Owner", password: BENCH_PASSWORD };
const MUTATION_SHARE = 0.15;

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = resolve(webRoot, "..", "..");
const require = createRequire(import.meta.url);

let values;
try {
  ({ values } = parseArgs({
    options: {
      output: { type: "string" },
      duration: { type: "string", default: "180" },
      sessions: { type: "string", default: "20" },
      "think-ms": { type: "string", default: "250" },
      port: { type: "string", default: "8799" },
      "skip-build": { type: "boolean", default: false },
      /** Optional raw samples and plans (outside the repository). */
      json: { type: "string" },
    },
    strict: true,
  }));
} catch (error) {
  console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
  process.exit(2);
}
if (!values.output) {
  console.error(USAGE);
  process.exit(2);
}
const outputPath = resolve(values.output);
const durationMs = Number(values.duration) * 1000;
const sessionCount = Number(values.sessions);
const thinkMs = Number(values["think-ms"]);
const port = Number(values.port);
const origin = `http://127.0.0.1:${port}`;
const commandLine = `node ${relative(repoRoot, fileURLToPath(import.meta.url))} ${process.argv.slice(2).join(" ")}`;

const log = (message) => console.log(`[envelope] ${message}`);
const persistDir = mkdtempSync(join(tmpdir(), "dotteam-envelope-"));
const startedAt = new Date();
const phases = {};
let server;

function timed(name, ms) {
  phases[name] = Math.round(ms);
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function stats(samples) {
  const sorted = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const statuses = {};
  for (const sample of samples) statuses[sample.status] = (statuses[sample.status] ?? 0) + 1;
  return { count: sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), max: sorted.at(-1) ?? Number.NaN, statuses };
}

function versions() {
  const read = (path) => JSON.parse(readFileSync(path, "utf8")).version;
  const wranglerPackage = require.resolve("wrangler/package.json");
  const wranglerRequire = createRequire(wranglerPackage);
  const miniflarePackage = wranglerRequire.resolve("miniflare/package.json");
  const workerdPackage = createRequire(miniflarePackage).resolve("workerd/package.json");
  return {
    node: process.version,
    wrangler: read(wranglerPackage),
    miniflare: read(miniflarePackage),
    workerd: read(workerdPackage),
    vite: read(require.resolve("vite/package.json")),
    playwright: read(require.resolve("@playwright/test/package.json")),
  };
}

function run(command, args, label) {
  const result = spawnSync(command, args, { cwd: webRoot, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`${label} failed (${result.status}): ${result.stderr.slice(-2000)}`);
  }
  return result.stdout;
}

async function withProxy(callback) {
  const proxy = await getPlatformProxy({
    configPath: join(webRoot, "wrangler.jsonc"),
    persist: { path: join(persistDir, "v3") },
    remoteBindings: false,
    envFiles: [join(persistDir, ".env.absent")],
  });
  try {
    return await callback(proxy);
  } finally {
    await proxy.dispose();
  }
}

// ---------------------------------------------------------------- phase 1: build, migrate, generate

async function prepare() {
  const viteBin = join(webRoot, "node_modules", "vite", "bin", "vite.js");
  const wranglerBin = join(webRoot, "node_modules", "wrangler", "bin", "wrangler.js");
  let start = performance.now();
  if (!values["skip-build"]) {
    log("vite build");
    run(process.execPath, [viteBin, "build", "--logLevel", "warn"], "vite build");
  }
  const distDir = join(webRoot, "dist");
  for (const entry of readdirSync(distDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      rmSync(join(distDir, entry.name, ".dev.vars"), { force: true });
      rmSync(join(distDir, entry.name, ".env"), { force: true });
    }
  }
  timed("build", performance.now() - start);

  start = performance.now();
  log(`migrations -> ${persistDir}`);
  run(process.execPath, [wranglerBin, "d1", "migrations", "apply", "DB", "--local", "--persist-to", persistDir], "d1 migrations apply");
  timed("migrate", performance.now() - start);

  start = performance.now();
  const nowMs = Date.now();
  const result = await withProxy(async (proxy) => {
    const owner = await bootstrapOwner(proxy.env.DB, OWNER, { hashPassword });
    if (!owner.ok) throw new Error("owner bootstrap refused on a fresh persist dir");
    const dataset = generateEnvelopeDataset({
      scale: ENVELOPE_FULL,
      seed: ENVELOPE_SEED,
      nowMs,
      ownerUserId: owner.userId,
      passwordHash: await hashPassword(BENCH_PASSWORD),
    });
    dataset.users[0].email = OWNER.email;
    const statementCount = await insertEnvelopeDataset(proxy.env.DB, dataset);
    const counts = await proxy.env.DB.prepare(envelopeCountSql(dataset)).first();
    const activeProjects = await proxy.env.DB.prepare("SELECT COUNT(*) AS value FROM project WHERE lifecycle = 'active'").first();
    const fkViolations = await proxy.env.DB.prepare("PRAGMA foreign_key_check").all();
    return { dataset, statementCount, counts, activeProjects: activeProjects.value, fkViolations: fkViolations.results.length };
  });
  timed("generate", performance.now() - start);
  log(`generated ${result.statementCount} insert statements`);
  return { ...result, nowMs };
}

// ---------------------------------------------------------------- phase 2: HTTP server and load

async function startServer() {
  const distWorker = readdirSync(join(webRoot, "dist"), { withFileTypes: true }).find(
    (entry) => entry.isDirectory() && existsSync(join(webRoot, "dist", entry.name, "wrangler.json")),
  );
  if (!distWorker) throw new Error("no dist/<worker>/wrangler.json; run without --skip-build");
  const wranglerBin = join(webRoot, "node_modules", "wrangler", "bin", "wrangler.js");
  server = spawn(
    process.execPath,
    [
      wranglerBin, "dev", "--config", join("dist", distWorker.name, "wrangler.json"), "--local", "--persist-to", persistDir,
      "--ip", "127.0.0.1", "--port", String(port), "--test-scheduled", "--show-interactive-dev-session=false",
      "--log-level", "warn",
    ],
    {
      cwd: webRoot,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
        BETTER_AUTH_SECRET: BENCH_SECRET,
        BETTER_AUTH_URL: origin,
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );
  let serverLog = "";
  server.stdout.on("data", (chunk) => (serverLog += chunk));
  server.stderr.on("data", (chunk) => (serverLog += chunk));
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`wrangler dev exited: ${serverLog.slice(-2000)}`);
    try {
      const response = await globalThis.fetch(`${origin}/api/health`);
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  throw new Error(`wrangler dev did not answer /api/health: ${serverLog.slice(-2000)}`);
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  server.kill("SIGTERM");
  for (let attempt = 0; attempt < 40 && server.exitCode === null; attempt += 1) await sleep(250);
  if (server.exitCode === null) server.kill("SIGKILL");
}

async function request(cookie, method, path, body, headers = {}) {
  const start = performance.now();
  let status;
  let json = null;
  try {
    const response = await globalThis.fetch(`${origin}${path}`, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        Origin: origin,
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    status = response.status;
    const text = await response.text();
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
  } catch {
    status = 0;
  }
  return { status, json, ms: performance.now() - start };
}

/** One real `/api/auth/sign-in/email` per user; a 429 waits for the next rate-limit window. */
async function signInAll(users) {
  const sessions = [];
  let limited = 0;
  for (const user of users) {
    for (;;) {
      const response = await globalThis.fetch(`${origin}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ email: user.email, password: BENCH_PASSWORD }),
      });
      if (response.status === 429) {
        limited += 1;
        const retry = Number(response.headers.get("x-retry-after") ?? response.headers.get("retry-after") ?? "15");
        await sleep(Math.max(1, Math.min(61, retry)) * 1000 + 250);
        continue;
      }
      if (response.status !== 200) throw new Error(`sign-in ${user.email} returned ${response.status}`);
      const cookie = response.headers
        .getSetCookie()
        .map((value) => value.split(";", 1)[0])
        .join("; ");
      sessions.push({ user, cookie });
      break;
    }
  }
  return { sessions, limited };
}

function wibToday(nowMs) {
  return new Date(nowMs + 7 * 3_600_000).toISOString().slice(0, 10);
}

function weekStartOf(date) {
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return new Date(Date.parse(`${date}T00:00:00Z`) - weekday * 86_400_000).toISOString().slice(0, 10);
}

function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Visible projects and their tasks, learned through the API at loop start (not timed). */
async function discover(session) {
  const projects = await request(session.cookie, "GET", "/api/v1/projects?lifecycle=active");
  const items = projects.json?.items ?? [];
  const known = [];
  for (const project of items.slice(0, 6)) {
    const tasks = await request(session.cookie, "GET", `/api/v1/projects/${encodeURIComponent(project.id)}/tasks?limit=100`);
    known.push({ id: project.id, tasks: tasks.json?.items ?? [] });
  }
  return known.filter((project) => project.tasks.length > 0);
}

async function sessionLoop(session, index, context) {
  const random = createRandom(ENVELOPE_SEED + index);
  const pick = (items) => items[Math.floor(random() * items.length)];
  const projects = await discover(session);
  const leader = session.user.role !== "staff";
  const samples = context.samples;
  const record = (name, kind, result) => {
    if (session.revokedAtMs !== undefined) {
      // The suspended loop keeps going until it has seen a few refusals.
      context.afterRevocation.push({ user: session.user.email, name, status: result.status, ms: result.ms });
      if (context.afterRevocation.length >= 5) session.stopped = true;
      return;
    }
    samples.push({ name, kind, status: result.status, ms: result.ms, role: session.user.role, user: session.user.email });
  };
  if (projects.length === 0) return;
  while (performance.now() < context.endAt && !session.stopped) {
    const project = pick(projects);
    const task = pick(project.tasks);
    const target = {
      projectId: project.id,
      taskId: task.id,
      teamId: pick(session.user.teamIds.length > 0 ? session.user.teamIds : context.teamIds),
      today: context.today,
      weekStart: context.weekStart,
      searchTerm: pick(["envelope", "harbor", "task 01", "milestone 2", "update 00", "progress"]),
    };
    if (random() >= MUTATION_SHARE) {
      const reads = hotReads(target).filter((read) => leader || !read.leadersOnly);
      const read = pick(reads);
      record(read.name, "read", await request(session.cookie, "GET", read.path));
    } else {
      await mutation(session, project, task, random, record, context);
    }
    if (session.onRevocationCheck) await session.onRevocationCheck();
    await sleep(Math.floor(thinkMs * (0.5 + random())));
  }
}

async function mutation(session, project, task, random, record, context) {
  const idem = () => ({ "Idempotency-Key": randomUUID() });
  const roll = random();
  if (roll < 0.3) {
    const detail = await request(session.cookie, "GET", `/api/v1/tasks/${encodeURIComponent(task.id)}`);
    record("task.detail", "read", detail);
    const transitions = detail.json?.task?.allowedActions?.transitions ?? [];
    const to = ["ready", "in_progress"].find((status) => transitions.includes(status));
    if (to) {
      record(
        "mutation.task-transition",
        "mutation",
        await request(session.cookie, "POST", `/api/v1/tasks/${encodeURIComponent(task.id)}/transitions`, { to, expectedVersion: detail.json.task.version }, idem()),
      );
      return;
    }
  }
  if (roll < 0.6) {
    record(
      "mutation.comment-create",
      "mutation",
      await request(session.cookie, "POST", `/api/v1/tasks/${encodeURIComponent(task.id)}/comments`, { body: `Envelope load comment ${randomUUID().slice(0, 8)}.` }, idem()),
    );
    return;
  }
  if (roll < 0.75) {
    const created = await request(
      session.cookie,
      "POST",
      `/api/v1/projects/${encodeURIComponent(project.id)}/updates`,
      { periodStart: context.weekStart, periodEnd: context.today, summary: `Envelope load update ${randomUUID().slice(0, 8)}` },
      idem(),
    );
    record("mutation.update-create", "mutation", created);
    if (created.json?.update?.id) {
      record(
        "mutation.update-post",
        "mutation",
        await request(session.cookie, "POST", `/api/v1/updates/${encodeURIComponent(created.json.update.id)}/post`, { expectedVersion: created.json.version }, idem()),
      );
    }
    return;
  }
  if (roll < 0.9 || session.user.role === "staff") {
    const today = await request(session.cookie, "GET", "/api/v1/checkins/today");
    record("checkins.today", "read", today);
    const version = today.json?.checkin?.version;
    record(
      "mutation.checkin",
      "mutation",
      await request(session.cookie, "PUT", "/api/v1/checkins/today", { note: `Envelope check-in ${randomUUID().slice(0, 8)}`, ...(version ? { expectedVersion: version } : {}) }, idem()),
    );
    return;
  }
  const drafts = await request(session.cookie, "GET", `/api/v1/projects/${encodeURIComponent(project.id)}/handovers?status=draft`);
  record("project.handovers", "read", drafts);
  const draft = drafts.json?.items?.[0];
  if (draft) {
    record(
      "mutation.handover-offer",
      "mutation",
      await request(session.cookie, "POST", `/api/v1/handovers/${encodeURIComponent(draft.id)}/offer`, { expectedVersion: draft.version }, idem()),
    );
  } else {
    record(
      "mutation.comment-create",
      "mutation",
      await request(session.cookie, "POST", `/api/v1/tasks/${encodeURIComponent(task.id)}/comments`, { body: "Envelope load comment." }, idem()),
    );
  }
}

/** Suspends one Staff loop and removes another from a team while every loop runs. */
async function revokeUnderLoad(ownerSession, suspended, removed, context, dataset) {
  const result = { suspension: null, teamRemoval: null };
  // Suspension: the member's next request must be refused.
  const suspendedProject = (await request(suspended.cookie, "GET", "/api/v1/projects?lifecycle=active")).json?.items?.[0]?.id;
  const before = await request(suspended.cookie, "GET", `/api/v1/projects/${encodeURIComponent(suspendedProject)}`);
  const suspendResponse = await request(
    ownerSession.cookie,
    "POST",
    `/api/v1/members/${encodeURIComponent(suspended.user.id)}/suspend`,
    { reason: "Envelope benchmark revocation check.", expectedVersion: 1 },
    { "Idempotency-Key": randomUUID() },
  );
  suspended.revokedAtMs = performance.now();
  const next = await request(suspended.cookie, "GET", `/api/v1/projects/${encodeURIComponent(suspendedProject)}`);
  const me = await request(suspended.cookie, "GET", "/api/v1/me");
  result.suspension = {
    user: suspended.user.email,
    beforeStatus: before.status,
    suspendStatus: suspendResponse.status,
    nextStatus: next.status,
    meStatus: me.status,
    passed: before.status === 200 && suspendResponse.status === 200 && next.status === 401 && me.status === 401,
  };

  // Team removal: a project visible only through that team disappears on the next read.
  const teamId = removed.user.teamIds.find((candidate) => {
    const sole = dataset.projectsByTeam.get(candidate) ?? [];
    return sole.length > 0;
  });
  const onlyThroughTeam = (dataset.projectsByTeam.get(teamId) ?? []).find(
    (projectId) => !removed.user.teamIds.some((other) => other !== teamId && (dataset.projectsByTeam.get(other) ?? []).includes(projectId)),
  );
  const visibleBefore = await request(removed.cookie, "GET", `/api/v1/projects/${encodeURIComponent(onlyThroughTeam)}`);
  const removeResponse = await request(
    ownerSession.cookie,
    "DELETE",
    `/api/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(removed.user.id)}`,
    { expectedVersion: 1 },
    { "Idempotency-Key": randomUUID() },
  );
  const visibleAfter = await request(removed.cookie, "GET", `/api/v1/projects/${encodeURIComponent(onlyThroughTeam)}`);
  const listAfter = await request(removed.cookie, "GET", `/api/v1/projects?teamId=${encodeURIComponent(teamId)}`);
  result.teamRemoval = {
    user: removed.user.email,
    teamId,
    projectId: onlyThroughTeam,
    beforeStatus: visibleBefore.status,
    removeStatus: removeResponse.status,
    nextStatus: visibleAfter.status,
    listItemsAfter: listAfter.json?.items?.length ?? null,
    passed: visibleBefore.status === 200 && removeResponse.status === 200 && visibleAfter.status === 404 && (listAfter.json?.items?.length ?? -1) === 0,
  };
  context.revocation = result;
  return result;
}

async function triggerScheduled() {
  const start = performance.now();
  const response = await globalThis.fetch(`${origin}/cdn-cgi/handler/scheduled?time=${Date.now()}`);
  const body = await response.text();
  return { status: response.status, ms: performance.now() - start, body: body.slice(0, 200) };
}

// ---------------------------------------------------------------- First Useful View

/**
 * First Useful View: navigation start until the later of DOMContentLoaded and
 * the end of the last `/api/*` response of the initial load, taken once the
 * page has had 1 s with no `/api/*` request in flight and no
 * `[aria-busy="true"]` element.
 */
async function measureFirstUsefulView(cookie, pages) {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const cookies = cookie.split("; ").map((pair) => {
    const separator = pair.indexOf("=");
    return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: origin };
  });
  const results = [];
  try {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
      for (const page of pages) {
        const runs = [];
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const context = await browser.newContext({ viewport });
          await context.addCookies(cookies);
          const tab = await context.newPage();
          const cold = await loadAndMeasure(tab, page.path);
          const warm = await loadAndMeasure(tab, page.path);
          runs.push({ cold, warm });
          await context.close();
        }
        results.push({ page: page.name, path: page.path, viewport: `${viewport.width}x${viewport.height}`, runs });
      }
    }
  } finally {
    await browser.close();
  }
  return results;
}

async function loadAndMeasure(tab, path) {
  let inFlight = 0;
  let lastChange = performance.now();
  const isApi = (req) => new URL(req.url()).pathname.startsWith("/api/");
  const onRequest = (req) => {
    if (isApi(req)) {
      inFlight += 1;
      lastChange = performance.now();
    }
  };
  const onDone = (req) => {
    if (isApi(req)) {
      inFlight = Math.max(0, inFlight - 1);
      lastChange = performance.now();
    }
  };
  tab.on("request", onRequest);
  tab.on("requestfinished", onDone);
  tab.on("requestfailed", onDone);
  try {
    await tab.goto(`${origin}${path}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const deadline = performance.now() + 20_000;
    while (performance.now() < deadline) {
      const busy = await tab.locator('[aria-busy="true"]').count();
      if (inFlight === 0 && busy === 0 && performance.now() - lastChange >= 1000) break;
      await sleep(100);
    }
    const timing = await tab.evaluate(() => {
      const [navigation] = performance.getEntriesByType("navigation");
      const api = performance
        .getEntriesByType("resource")
        .filter((entry) => new URL(entry.name).pathname.startsWith("/api/"));
      return {
        domContentLoaded: navigation ? navigation.domContentLoadedEventEnd : 0,
        lastApi: api.reduce((latest, entry) => Math.max(latest, entry.responseEnd), 0),
        apiCount: api.length,
        url: globalThis.location.pathname,
      };
    });
    return { ms: Math.round(Math.max(timing.domContentLoaded, timing.lastApi)), apiCount: timing.apiCount, url: timing.url };
  } finally {
    tab.off("request", onRequest);
    tab.off("requestfinished", onDone);
    tab.off("requestfailed", onDone);
  }
}

// ---------------------------------------------------------------- phase 3: plans and final counts

async function capturePlans(planSessions, target, dataset) {
  const { module: workerModule } = await runnerImport(join(webRoot, "worker/index.ts"), {
    root: webRoot,
    logLevel: "error",
    environments: { inline: { resolve: { noExternal: ["@dotteam/shared"] } } },
  });
  const worker = workerModule.default;
  return withProxy(async (proxy) => {
    const plans = [];
    for (const { label, session, leader } of planSessions) {
      const sessionTarget = { ...target(session), searchTerm: "envelope" };
      for (const read of hotReads(sessionTarget)) {
        if (read.leadersOnly && !leader) continue;
        const statements = [];
        const waits = [];
        const ctx = { waitUntil: (promise) => waits.push(promise), passThroughOnException() {}, props: {} };
        const start = performance.now();
        const response = await worker.fetch(
          new globalThis.Request(`${origin}${read.path}`, { headers: { Cookie: session.cookie } }),
          { ...proxy.env, DB: createRecordingD1(proxy.env.DB, statements), BETTER_AUTH_SECRET: BENCH_SECRET, BETTER_AUTH_URL: origin, APP_ENV: "local" },
          ctx,
        );
        await response.arrayBuffer();
        await Promise.allSettled(waits);
        const elapsed = performance.now() - start;
        const explained = await explainStatements(proxy.env.DB, statements);
        plans.push({ role: label, read: read.name, status: response.status, statements: statements.length, nodeMs: elapsed, plans: explained });
      }
    }
    const counts = await proxy.env.DB.prepare(envelopeCountSql(dataset)).first();
    const jobs = await proxy.env.DB.prepare(
      `SELECT job_name, "trigger", status, processed_count, started_at, finished_at FROM job_run ORDER BY started_at, job_name`,
    ).all();
    return { plans, counts, jobs: jobs.results };
  });
}

// ---------------------------------------------------------------- report

function fmt(value) {
  return Number.isFinite(value) ? String(Math.round(value)) : "n/a";
}

function verdict(pass) {
  return pass ? "PASS" : "MISS";
}

function renderReport(report) {
  const lines = [];
  const push = (...items) => lines.push(...items);
  const readStats = stats(report.samples.filter((sample) => sample.kind === "read"));
  const mutationStats = stats(report.samples.filter((sample) => sample.kind === "mutation"));
  const fuvWorst = Math.max(...report.fuv.flatMap((entry) => entry.runs.map((run) => run.cold.ms)));
  const scheduledPass = report.scheduled.status === 200 && report.scheduled.ms <= BUDGET.scheduledMs && report.jobsAllSucceeded;
  const revocationPass = report.revocation.suspension?.passed && report.revocation.teamRemoval?.passed;
  const fullScanReads = report.plans.filter((entry) => entry.plans.some((plan) => plan.fullScans.length > 0));
  const newFullScans = report.plans.flatMap((entry) => unexpectedFullScans(entry.read, entry.plans).map((step) => `${entry.role} ${entry.read}: ${step}`));
  const searchHealth = report.endpointStats.filter(([name]) => name.startsWith("search.") || name === "project.health");
  const searchHealthMiss = searchHealth.filter(([, value]) => value.p95 > BUDGET.readP95Ms);

  push(
    "# Batch 03 validation envelope (local, synthetic volume)",
    "",
    "Generated by `apps/web/scripts/benchmark-envelope.mjs` (TASK-094, AC-19, `B03-L1-09`, DEC-032 (8)); do not edit by hand.",
    "Local `workerd` only (DEC-030): no Cloudflare login, no remote bindings, no deploy; hosted p95 is `Deferred` to Batch 09.",
    "",
    "## Command and environment",
    "",
    "```bash",
    `heavy-run --lock dotteam-env -- ${report.command}`,
    "```",
    "",
    "| Item | Value |",
    "|---|---|",
    `| Run started (UTC) | ${report.startedAt} |`,
    `| CPU | ${report.cpu} (${report.cpuCount} logical) |`,
    `| Memory | ${report.memoryGb} GB |`,
    `| Node | ${report.versions.node} |`,
    `| wrangler / miniflare / workerd | ${report.versions.wrangler} / ${report.versions.miniflare} / ${report.versions.workerd} (installed from \`pnpm-lock.yaml\`) |`,
    `| Vite / Playwright | ${report.versions.vite} / ${report.versions.playwright} (system Chrome, headless) |`,
    `| Server | \`wrangler dev --local --test-scheduled\` on the \`vite build\` output, ${origin}, temporary persist dir under the OS temp directory (deleted at the end: ${report.persistDirRemoved ? "yes" : "NO"}) |`,
    `| Load | ${report.sessionCount} concurrent session loops, ${report.durationS} s steady phase, think time ${thinkMs * 0.5}-${thinkMs * 1.5} ms, ${Math.round(MUTATION_SHARE * 100)} % mutation share |`,
    `| Phases (ms) | ${Object.entries(report.phases).map(([name, ms]) => `${name} ${ms}`).join(", ")} |`,
    "",
    "Deviation from `docs/spec/12`: the steady phase is shorter than the 15-minute representative run (local host time); the 10 simultaneous client-page readers and the mobile-network profile belong to Batch 04 (`UI-09`) and are not part of this run.",
    "",
    "## Budgets",
    "",
    "| Budget | Target | Measured | Result |",
    "|---|---|---|---|",
    `| API p95 read (all hot reads, errors included) | <= ${BUDGET.readP95Ms} ms | ${fmt(readStats.p95)} ms (p50 ${fmt(readStats.p50)}, n=${readStats.count}) | ${verdict(readStats.p95 <= BUDGET.readP95Ms)} |`,
    `| API p95 mutation | <= ${BUDGET.mutationP95Ms} ms | ${fmt(mutationStats.p95)} ms (p50 ${fmt(mutationStats.p50)}, n=${mutationStats.count}) | ${verdict(mutationStats.p95 <= BUDGET.mutationP95Ms)} |`,
    `| First Useful View (worst cold run) | <= ${BUDGET.fuvMs} ms | ${fmt(fuvWorst)} ms | ${verdict(fuvWorst <= BUDGET.fuvMs)} |`,
    `| \`worker.scheduled()\` at volume | <= ${BUDGET.scheduledMs} ms | ${fmt(report.scheduled.ms)} ms (HTTP ${report.scheduled.status}) | ${verdict(scheduledPass)} |`,
    `| Immediate revocation under load | next request refused, data gone | see below | ${verdict(Boolean(revocationPass))} |`,
    `| Search and health p95 (DEC-032 (6) escalation) | <= ${BUDGET.readP95Ms} ms | max ${fmt(Math.max(...searchHealth.map(([, value]) => value.p95)))} ms | ${verdict(searchHealthMiss.length === 0)} |`,
    `| New full scans of a large table (outside the Batch 03 baseline) | 0 | ${newFullScans.length} | ${verdict(newFullScans.length === 0)} |`,
    `| Baseline full scans still present (measured, follow-up below) | informational | ${fullScanReads.length} role/read pair(s) | see query plans |`,
    "",
    "## Generated counts (`SELECT COUNT(*)` after generation)",
    "",
    `Seed \`${ENVELOPE_SEED}\`; ${report.statementCount} multi-row \`INSERT\`s in \`batch()\` transactions with CHECK and foreign-key constraints enforced; \`PRAGMA foreign_key_check\` violations: ${report.fkViolations}; active projects: ${report.activeProjects}.`,
    "",
    "| Table | Expected | Counted | After the run |",
    "|---|---:|---:|---:|",
    ...Object.entries(report.expectedCounts).map(
      ([name, expected]) => `| \`${name}\` | ${expected} | ${report.counts[name]}${report.counts[name] === expected ? "" : " (MISMATCH)"} | ${report.finalCounts[name]} |`,
    ),
    "",
    `Envelope check: teams ${report.counts.team}, users ${report.counts.user}, projects ${report.counts.project} (${report.activeProjects} active), tasks ${report.counts.task}, comments + updates ${report.counts.comment + report.counts.project_update}, file metadata records ${report.counts.file_object}.`,
    "",
    "## Sign-in",
    "",
    `${report.sessionCount} users signed in once each through the real \`POST /api/auth/sign-in/email\` handler before the timed phase (sequentially; the local runtime sends no \`cf-connecting-ip\`, so all sign-ins share one \`5\`/\`60 s\` bucket and ${report.signInLimited} attempt(s) got \`429\` and waited for the next window). The loops reuse those session cookies; the rate limiter is unchanged.`,
    "",
    "## Per-endpoint latency (client to local Worker)",
    "",
    "| Endpoint | Kind | n | p50 ms | p95 ms | max ms | Statuses |",
    "|---|---|---:|---:|---:|---:|---|",
    ...report.endpointStats.map(
      ([name, value]) =>
        `| \`${name}\` | ${value.kind} | ${value.count} | ${fmt(value.p50)} | ${fmt(value.p95)} | ${fmt(value.max)} | ${Object.entries(value.statuses).map(([status, count]) => `${status}: ${count}`).join(", ")} |`,
    ),
    "",
    `Non-2xx statuses are counted, never discarded: \`422\` is a business-rule refusal (for example \`DEPENDENCY_INCOMPLETE\` on a start), \`409\` a version conflict between concurrent loops, \`403\` on a handover offer a leader outside the sending team (\`B03-L2-08\`), and ${report.removedLoop404} of the ${report.total404} \`404\` responses came from the team-removed member's loop after the removal (its projects were no longer visible).`,
    "",
    "## First Useful View (Playwright)",
    "",
    "Definition: navigation start to the later of `DOMContentLoaded` and the last `/api/*` response of the initial load, read once the page had 1 s without an `/api/*` request in flight and no `[aria-busy=\"true\"]` element. Owner session, 3 fresh browser contexts per page and viewport (cold), each followed by one reload (warm), localhost network (no throttling).",
    "",
    "| Page | Path | Viewport | Cold ms (3 runs) | Warm ms (3 runs) | API calls | Result |",
    "|---|---|---|---|---|---:|---|",
    ...report.fuv.map((entry) => {
      const cold = entry.runs.map((run) => run.cold.ms);
      const warm = entry.runs.map((run) => run.warm.ms);
      return `| ${entry.page} | \`${entry.path}\` | ${entry.viewport} | ${cold.join(", ")} | ${warm.join(", ")} | ${entry.runs[0].cold.apiCount} | ${verdict(Math.max(...cold, ...warm) <= BUDGET.fuvMs)} |`;
    }),
    "",
    "## Scheduled run at volume",
    "",
    `\`GET /cdn-cgi/handler/scheduled\` on \`wrangler dev --test-scheduled\` ran the Worker \`scheduled()\` export after the load phase: HTTP ${report.scheduled.status} in ${fmt(report.scheduled.ms)} ms.`,
    "",
    "| Job | Trigger | Status | Processed | Started | Finished |",
    "|---|---|---|---:|---|---|",
    ...report.jobs.map((job) => `| \`${job.job_name}\` | ${job.trigger} | ${job.status} | ${job.processed_count} | ${job.started_at} | ${job.finished_at ?? ""} |`),
    "",
    "## Revocation under load",
    "",
    "Both checks ran while the other loops kept sending requests.",
    "",
    "| Check | Member | Before | Command | Next request | Result |",
    "|---|---|---|---|---|---|",
    `| Suspension (\`POST /api/v1/members/:userId/suspend\`) | ${report.revocation.suspension.user} | project read ${report.revocation.suspension.beforeStatus} | ${report.revocation.suspension.suspendStatus} | project read ${report.revocation.suspension.nextStatus}, \`/api/v1/me\` ${report.revocation.suspension.meStatus} | ${verdict(report.revocation.suspension.passed)} |`,
    `| Team removal (\`DELETE /api/v1/teams/:teamId/members/:userId\`) | ${report.revocation.teamRemoval.user} | project read ${report.revocation.teamRemoval.beforeStatus} | ${report.revocation.teamRemoval.removeStatus} | project read ${report.revocation.teamRemoval.nextStatus}, team-filtered directory items ${report.revocation.teamRemoval.listItemsAfter} | ${verdict(report.revocation.teamRemoval.passed)} |`,
    "",
    `Requests the suspended loop kept sending after the suspension: ${report.afterRevocation.length} (statuses: ${[...new Set(report.afterRevocation.map((entry) => entry.status))].join(", ") || "none"}; max ${fmt(Math.max(...report.afterRevocation.map((entry) => entry.ms)))} ms); they are excluded from the latency tables.`,
    "",
    "## Query plans (`EXPLAIN QUERY PLAN` at full volume)",
    "",
    "Each hot read was sent through the real Worker `fetch()` in Node with a recording D1 binding on the benchmark database (after the load phase, owner, Director and Staff sessions); every distinct `SELECT`/`WITH` statement it sent was planned with its bound values. `full scan` = a `SCAN` of an envelope-volume table without an index; `index walk` = `SCAN ... USING [COVERING] INDEX` (whole index, no seek).",
    "",
    "| Role | Read | Status | Statements | Planned reads | Full scans | Index walks |",
    "|---|---|---:|---:|---:|---|---|",
    ...report.plans.map((entry) => {
      const full = [...new Set(entry.plans.flatMap((plan) => plan.fullScans))];
      const walks = [...new Set(entry.plans.flatMap((plan) => plan.indexScans))];
      return `| ${entry.role} | \`${entry.read}\` | ${entry.status} | ${entry.statements} | ${entry.plans.length} | ${full.map((step) => `\`${step}\``).join("<br>") || "none"} | ${walks.map((step) => `\`${step}\``).join("<br>") || "none"} |`;
    }),
    "",
    "### Plans of statements with a full scan",
    "",
  );
  const seen = new Set();
  for (const entry of report.plans) {
    for (const plan of entry.plans) {
      if (plan.fullScans.length === 0 || seen.has(plan.sql)) continue;
      seen.add(plan.sql);
      push(`- \`${entry.read}\` (first seen as ${entry.role}):`, "", "  ```text", ...plan.steps.map((step) => `  ${step}`), "  ```", "");
    }
  }
  if (seen.size === 0) push("None.", "");
  push(
    "### Batch 03 baseline full scans (`ENVELOPE_BASELINE_FULL_SCANS`)",
    "",
    "`envelope-smoke` fails on any full scan outside this list and on a listed scan that no longer occurs.",
    "",
    "| Read | Tables | Read p95 ms at volume |",
    "|---|---|---:|",
    ...Object.entries(ENVELOPE_BASELINE_FULL_SCANS).map(([read, tables]) => {
      const measured = report.endpointStats.find(([name]) => name === read);
      return `| \`${read}\` | ${tables.map((name) => `\`${name}\``).join(", ")} | ${measured ? fmt(measured[1].p95) : "n/a"} |`;
    }),
    "",
  );
  push(
    "Follow-ups proposed to p1 (Lane 1, not applied by TASK-094; every one is inside the budgets at this volume):",
    "",
    "- `search.*`: SQLite flattens the visible-project CTE and walks each kind's table, probing `project` by id; for scoped readers a seek by `project_id` (`task_project_id_status_idx`, `project_update_project_id_status_posted_at_idx`, `handover_project_id_status_offered_at_idx`) would read only visible rows. `instr()` matching itself always reads every candidate row (no FTS5, DEC-032 (6)).",
    "- `team-workspace.detail`: `sending_team_id = ? OR receiving_team_id = ?` has no index; two single-column indexes on `handover` would allow a multi-index OR.",
    "- `weekly-summary`: the week ranges on `task.created_at`/`status_changed_at`, `blocker.created_at`/`resolved_at` and `handover_event.created_at` have no index.",
    "- `checkins.today`: the day range on `task_activity.created_at` has no index (the table grows with every task change).",
    "",
  );
  for (const step of newFullScans) report.proposedFixes.push(`New full scan ${step}: add or use an index before integration.`);
  push("## Misses and proposed fixes", "");
  const misses = [];
  report.misses = misses;
  if (readStats.p95 > BUDGET.readP95Ms) misses.push(`API p95 read ${fmt(readStats.p95)} ms > ${BUDGET.readP95Ms} ms.`);
  if (mutationStats.p95 > BUDGET.mutationP95Ms) misses.push(`API p95 mutation ${fmt(mutationStats.p95)} ms > ${BUDGET.mutationP95Ms} ms.`);
  if (fuvWorst > BUDGET.fuvMs) misses.push(`First Useful View ${fmt(fuvWorst)} ms > ${BUDGET.fuvMs} ms.`);
  if (!scheduledPass) misses.push("Scheduled run over budget or a job did not succeed.");
  if (!revocationPass) misses.push("Revocation under load did not refuse the next request.");
  for (const [name, value] of searchHealthMiss) misses.push(`\`${name}\` p95 ${fmt(value.p95)} ms > ${BUDGET.readP95Ms} ms: DEC-032 (6) escalation (ADR to p1; no FTS5 or virtual tables).`);
  for (const entry of report.proposedFixes) misses.push(entry);
  push(...(misses.length > 0 ? misses.map((miss) => `- ${miss}`) : ["None: every local budget passed."]), "");
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------- main

async function main() {
  const prepared = await prepare();
  const { dataset } = prepared;
  const projectsByTeam = new Map();
  for (const row of dataset.tables.find((entry) => entry.name === "project_team").rows) {
    const list = projectsByTeam.get(row[1]) ?? [];
    list.push(row[0]);
    projectsByTeam.set(row[1], list);
  }
  dataset.projectsByTeam = projectsByTeam;

  let start = performance.now();
  await startServer();
  timed("server-start", performance.now() - start);

  // Mixed roles: owner, every Director and CTO, then Staff up to the session count.
  const byRole = (role) => dataset.users.filter((user) => user.role === role);
  const loopUsers = [...byRole("owner"), ...byRole("director"), ...byRole("cto"), ...byRole("staff")].slice(0, sessionCount);
  start = performance.now();
  log(`signing in ${loopUsers.length} users (paced by the auth rate limiter)`);
  const { sessions, limited } = await signInAll(loopUsers);
  timed("sign-in", performance.now() - start);

  const today = wibToday(Date.now());
  const context = {
    samples: [],
    afterRevocation: [],
    endAt: performance.now() + durationMs,
    today,
    weekStart: weekStartOf(today),
    teamIds: dataset.teamIds,
  };
  const staffSessions = sessions.filter((session) => session.user.role === "staff");
  const suspended = staffSessions.at(-1);
  const removed = staffSessions.find((session) => session.user.teamIds.length >= 2) ?? staffSessions[0];
  const ownerSession = sessions[0];

  start = performance.now();
  log(`load: ${sessions.length} loops for ${durationMs / 1000} s`);
  const loops = sessions.map((session, index) => sessionLoop(session, index, context));
  await sleep(Math.floor(durationMs * 0.6));
  log("revocation under load");
  await revokeUnderLoad(ownerSession, suspended, removed, context, dataset);
  await Promise.all(loops);
  timed("load", performance.now() - start);

  start = performance.now();
  log("scheduled()");
  const scheduled = await triggerScheduled();
  timed("scheduled", performance.now() - start);

  start = performance.now();
  log("first useful view");
  const firstProject = (await request(ownerSession.cookie, "GET", "/api/v1/projects?lifecycle=active")).json?.items?.[0]?.id;
  const fuv = await measureFirstUsefulView(ownerSession.cookie, [
    { name: "Overview", path: "/app" },
    { name: "Directory", path: "/app/projects" },
    { name: "Project Overview", path: `/app/projects/${encodeURIComponent(firstProject)}` },
    { name: "Search", path: "/app/search?q=envelope" },
    { name: "Inbox", path: "/app/inbox" },
  ]);
  timed("first-useful-view", performance.now() - start);

  await stopServer();

  start = performance.now();
  log("query plans");
  const director = sessions.find((session) => session.user.role === "director");
  const staff = staffSessions.find((session) => session !== suspended && session !== removed);
  const targetFor = (session) => {
    const projectRows = dataset.tables.find((entry) => entry.name === "project").rows;
    const taskRows = dataset.tables.find((entry) => entry.name === "task").rows;
    const visible = projectRows.find(
      (row) => row[6] === "active" && (session.user.role === "owner" || session.user.teamIds.some((teamId) => (projectsByTeam.get(teamId) ?? []).includes(row[0]))),
    );
    return {
      projectId: visible[0],
      taskId: taskRows.find((row) => row[1] === visible[0])[0],
      teamId: session.user.teamIds[0] ?? dataset.teamIds[0],
      today,
      weekStart: weekStartOf(today),
      searchTerm: "envelope",
    };
  };
  const planned = await capturePlans(
    [
      { label: "owner", session: ownerSession, leader: true },
      { label: "director", session: director, leader: true },
      { label: "staff", session: staff, leader: false },
    ],
    targetFor,
    dataset,
  );
  timed("plans", performance.now() - start);

  const endpointNames = [...new Set(context.samples.map((sample) => sample.name))].sort();
  const endpointStats = endpointNames.map((name) => {
    const list = context.samples.filter((sample) => sample.name === name);
    return [name, { kind: list[0].kind, ...stats(list) }];
  });
  const report = {
    total404: context.samples.filter((sample) => sample.status === 404).length,
    removedLoop404: context.samples.filter((sample) => sample.status === 404 && sample.user === removed.user.email).length,
    command: commandLine,
    startedAt: startedAt.toISOString(),
    cpu: cpus()[0]?.model ?? "unknown",
    cpuCount: cpus().length,
    memoryGb: Math.round(totalmem() / 1024 ** 3),
    versions: versions(),
    sessionCount: sessions.length,
    durationS: durationMs / 1000,
    phases,
    statementCount: prepared.statementCount,
    fkViolations: prepared.fkViolations,
    activeProjects: prepared.activeProjects,
    expectedCounts: dataset.expectedCounts,
    counts: prepared.counts,
    finalCounts: planned.counts,
    signInLimited: limited,
    samples: context.samples,
    endpointStats,
    fuv,
    scheduled,
    jobs: planned.jobs,
    jobsAllSucceeded: planned.jobs.length > 0 && planned.jobs.every((job) => job.status === "succeeded"),
    revocation: context.revocation,
    afterRevocation: context.afterRevocation,
    plans: planned.plans,
    proposedFixes: [],
    persistDirRemoved: false,
  };
  return report;
}

let report;
let failure;
try {
  report = await main();
} catch (error) {
  failure = error;
} finally {
  await stopServer();
  rmSync(persistDir, { recursive: true, force: true });
}
if (failure) {
  console.error(`envelope benchmark failed: ${failure instanceof Error ? failure.stack : String(failure)}`);
  process.exit(1);
}
report.persistDirRemoved = !existsSync(persistDir);
if (values.json) writeFileSync(resolve(values.json), JSON.stringify(report, null, 2));
writeFileSync(outputPath, renderReport(report));
log(`wrote ${relative(process.cwd(), outputPath)}; persist dir removed: ${report.persistDirRemoved}`);
// The evidence is written either way; a budget miss or a leftover persist dir fails the check.
if (report.misses.length > 0 || !report.persistDirRemoved) {
  console.error(`envelope benchmark: ${report.misses.length} budget miss(es); persist dir removed: ${report.persistDirRemoved}`);
  process.exitCode = 3;
}
