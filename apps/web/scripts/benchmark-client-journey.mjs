// Local validation envelope of the public Client Project Journey (TASK-108,
// `B04-L1-13`, AC-CJ-08, AC-17, DEC-030, DEC-032 (8)). The separate
// `client-journey-benchmark` check, never part of `pnpm test` or
// `project-check`:
//
//   heavy-run --lock dotteam-env -- \
//     node apps/web/scripts/benchmark-client-journey.mjs --output docs/evidence/batch-04/client-journey-envelope.md
//
// 100 % local: `vite build`, the `e2e` persist path of vite.config.ts recreated
// with the `drizzle/` migrations and the Batch 03 synthetic volume, then
// `vite preview --mode e2e` on local `workerd`. The shared journey is created
// through the Worker API (`tests/e2e/client-journey-network-fixture.ts`).
// Measures 10 concurrent anonymous readers (page + two media) in a steady and a
// burst phase, cold and warm phone loads on the recorded mobile-network profile
// and `EXPLAIN QUERY PLAN` of every statement of both public routes. A budget
// miss writes the evidence and exits 3. Share addresses stay in memory: every
// message is redacted and the report is refused if it holds one.
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, loadavg, totalmem } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import { MOBILE_PROFILE, MOBILE_RUNS, percentile, SUMMARY_BUDGET_MS } from "../tests/e2e/client-journey-network-profile.ts";
import { E2E_STATE_PATH } from "../tests/e2e/helpers/e2e-instance.ts";

const USAGE =
  "usage: node apps/web/scripts/benchmark-client-journey.mjs --output <file.md> [--duration <s>] [--burst <s>] [--readers <n>] [--think-ms <ms>] [--mobile-runs <n>] [--skip-build] [--json <raw.json>]";

/** The run `B04-L1-13` asks for; anything smaller is labelled as no evidence. */
const CONTRACT = { durationS: 300, burstS: 30, readers: 10, mobileRuns: MOBILE_RUNS };
export const READ_BUDGET_MS = 750;
/** A read without a complete body by then is a timeout. */
export const READ_TIMEOUT_MS = 10_000;
/** Synthetic, benchmark-only secret (never a real or `.dev.vars` value). */
const BENCH_SECRET = "journey-benchmark-synthetic-secret-0123456789abcdef";
const SHARE_PREFIX = "/p/";

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = resolve(webRoot, "..", "..");
const stateDir = join(webRoot, E2E_STATE_PATH);
const require = createRequire(import.meta.url);

// ---------------------------------------------------------------- reads

/**
 * One anonymous `GET`, timed until its whole body arrived. `check(response, body)`
 * returns whether the 200 answer is the expected one. Never throws: the
 * outcome is `ok`, `timeout`, `network`, `wrong-status` or `wrong-body`.
 */
export async function timedRead(kind, url, check, timeoutMs = READ_TIMEOUT_MS) {
  const start = performance.now();
  let status = 0;
  let outcome;
  let ms;
  try {
    const response = await globalThis.fetch(url, { redirect: "manual", signal: globalThis.AbortSignal.timeout(timeoutMs) });
    status = response.status;
    const body = globalThis.Buffer.from(await response.arrayBuffer());
    ms = performance.now() - start;
    outcome = status !== 200 ? "wrong-status" : check(response, body) ? "ok" : "wrong-body";
  } catch (error) {
    ms = performance.now() - start;
    outcome = error?.name === "TimeoutError" ? "timeout" : "network";
  }
  return { kind, outcome, status, ms };
}

/** Latency and failures of `samples`. A failed read counts as at least `READ_TIMEOUT_MS`, so a fast error cannot improve a percentile. */
export function summarizeReads(samples) {
  const latencies = samples.map((sample) => (sample.outcome === "ok" ? sample.ms : Math.max(sample.ms, READ_TIMEOUT_MS)));
  const outcomes = {};
  for (const { outcome } of samples) outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  return {
    count: samples.length,
    failed: samples.length - (outcomes.ok ?? 0),
    outcomes,
    p50: percentile(latencies, 0.5),
    p95: percentile(latencies, 0.95),
    max: percentile(latencies, 1),
  };
}

/** One reader until `endAt`: the page and its two media together, then a think time. */
async function readerLoop(reader, journeyPath, journey, context) {
  const base = `${context.origin}${journeyPath}`;
  const checkPage = (response, body) => {
    const html = body.toString("utf8");
    return (
      (response.headers.get("content-type") ?? "").startsWith("text/html") &&
      html.includes("data-cj-summary") &&
      html.includes(context.headline) &&
      journey.media.every((media) => html.includes(`${journeyPath}/assets/${media.assetId}`))
    );
  };
  while (performance.now() < context.endAt) {
    const reads = [await timedRead("page", base, checkPage)];
    reads.push(
      ...(await Promise.all(
        journey.media.map((media) =>
          timedRead(
            "media",
            `${base}/assets/${media.assetId}`,
            (response, body) => response.headers.get("content-type") === "image/png" && body.equals(media.bytes),
          ),
        ),
      )),
    );
    for (const read of reads) context.samples.push({ ...read, reader });
    if (context.thinkMs > 0) await sleep(context.thinkMs * (0.5 + Math.random()));
  }
}

async function readerPhase(name, journey, options) {
  const samples = [];
  const loadBefore = loadavg()[0];
  const start = performance.now();
  const context = { ...options, samples, endAt: start + options.durationMs };
  await Promise.all(journey.paths.map((path, reader) => readerLoop(reader, path, journey, context)));
  const elapsedS = (performance.now() - start) / 1000;
  return { name, samples, elapsedS, thinkMs: options.thinkMs, loadBefore, loadAfter: loadavg()[0] };
}

// ---------------------------------------------------------------- query plans

/** The lookups each public statement must do through an index: the link by token hash, its publication by id. */
const REQUIRED_LOOKUPS = [/^SEARCH l USING INDEX share_link_token_hash_uq \(token_hash=\?\)/, /^SEARCH pub USING (?:COVERING )?INDEX \S+ \(id=\?/];

/** What is wrong with the plan of one public statement; empty when every table is read through an index. */
export function planViolations(steps) {
  const violations = steps.filter(
    // `d` is `json_each` over the one served payload; an automatic index is a missing one.
    (step) => (/^SCAN /.test(step) && !/^SCAN d VIRTUAL TABLE/.test(step)) || / USING AUTOMATIC /.test(step),
  );
  for (const lookup of REQUIRED_LOOKUPS) {
    if (!steps.some((step) => lookup.test(step))) violations.push(`no step matches ${lookup.source}`);
  }
  return violations;
}

// ---------------------------------------------------------------- report

function fmt(value) {
  return Number.isFinite(value) ? String(Math.round(value)) : "n/a";
}

function p75(loads, metric) {
  return percentile(loads.map((load) => load[metric]), 0.75);
}

/** Every budget with its measured value; a value that was not measured fails. */
export function evaluateBudgets(report) {
  const rows = [];
  for (const phase of report.phases) {
    const all = summarizeReads(phase.samples);
    rows.push({
      name: `${phase.name}: read p95 (page and media, failures counted)`,
      target: `<= ${READ_BUDGET_MS} ms`,
      measured: `${fmt(all.p95)} ms (n=${all.count})`,
      pass: all.p95 <= READ_BUDGET_MS,
    });
    rows.push({
      name: `${phase.name}: failed reads (timeout, network, wrong status, wrong body)`,
      target: "0",
      measured: `${all.failed} of ${all.count}`,
      pass: all.count > 0 && all.failed === 0,
    });
  }
  for (const visit of ["cold", "warm"]) {
    const value = p75(report.mobile[visit], "summaryMs");
    rows.push({
      name: `Phone, ${visit}: summary visible, p75 of ${report.mobile[visit].length}`,
      target: `<= ${SUMMARY_BUDGET_MS} ms`,
      measured: `${fmt(value)} ms`,
      pass: value <= SUMMARY_BUDGET_MS,
    });
  }
  const violations = report.plans.flatMap((plan) => planViolations(plan.steps));
  rows.push({
    name: "Public statements without index use",
    target: "0 of 4",
    measured: `${violations.length} violation(s) in ${report.plans.length} statement(s)`,
    pass: report.plans.length === 4 && violations.length === 0,
  });
  return rows;
}

/** Throws when `text` holds a share address or one of `tokens`; the message never repeats it. */
export function assertNoShareAddress(text, tokens) {
  if (text.includes(SHARE_PREFIX) || tokens.some((token) => text.includes(token))) {
    throw new Error("the output holds a share address or token; nothing was written");
  }
}

function phaseRows(phase) {
  const kinds = [
    ["page", phase.samples.filter((sample) => sample.kind === "page")],
    ["media", phase.samples.filter((sample) => sample.kind === "media")],
    ["all", phase.samples],
  ];
  return kinds.map(([kind, samples]) => {
    const value = summarizeReads(samples);
    const outcomes = Object.entries(value.outcomes).map(([outcome, count]) => `${outcome}: ${count}`).join(", ");
    return `| ${phase.name} | ${kind} | ${value.count} | ${fmt(value.p50)} | ${fmt(value.p95)} | ${fmt(value.max)} | ${value.failed} | ${outcomes} |`;
  });
}

function loadRows(visit, loads) {
  return loads.map(
    (load, index) =>
      `| ${visit} ${index + 1} | ${fmt(load.summaryMs)} | ${fmt(load.lcpMs)} | ${fmt(load.fcpMs)} | ${fmt(load.ttfbMs)} | ${fmt(load.loadMs)} | ${load.documentBytes} | ${load.mediaRequests} |`,
  );
}

export function renderReport(report) {
  const budgets = evaluateBudgets(report);
  const misses = budgets.filter((row) => !row.pass);
  const readersSeen = (phase) => {
    const cycles = new Map();
    for (const sample of phase.samples) {
      if (sample.kind === "page") cycles.set(sample.reader, (cycles.get(sample.reader) ?? 0) + 1);
    }
    return `${cycles.size} readers, ${Math.min(...cycles.values())}-${Math.max(...cycles.values())} visits each`;
  };
  const { viewport, deviceScaleFactor, latencyMs, downloadBitsPerSecond, uploadBitsPerSecond, cpuSlowdown } = MOBILE_PROFILE;
  const lines = [
    "# Client journey validation envelope (local, synthetic volume)",
    "",
    "Generated by `apps/web/scripts/benchmark-client-journey.mjs` (TASK-108, FR-06, AC-CJ-08, AC-17, `B04-L1-13`, DEC-032 (8)); do not edit by hand.",
    "Local `workerd` only (DEC-030); hosted p95 and real devices are `Deferred` to Batch 09. Share addresses and tokens are never written here.",
    "",
    ...(report.isContractRun ? [] : ["**Shortened run: not acceptance evidence.**", ""]),
    "## Budgets",
    "",
    "| Budget | Target | Measured | Result |",
    "|---|---|---|---|",
    ...budgets.map((row) => `| ${row.name} | ${row.target} | ${row.measured} | ${row.pass ? "PASS" : "FAIL"} |`),
    "",
    "## Repairs to queue",
    "",
    ...(misses.length === 0 ? ["None: every budget passed."] : misses.map((row) => `- ${row.name}: measured ${row.measured}, target ${row.target}.`)),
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
    `| Commit | \`${report.commit}\`${report.changedPaths.length > 0 ? ` plus uncommitted ${report.changedPaths.map((path) => `\`${path}\``).join(", ")}` : ""} |`,
    `| Host | ${report.cpu} (${report.cpuCount} logical), ${report.memoryGb} GB, shared desktop |`,
    `| Load average, 1 min | ${report.phases.map((phase) => `${phase.name} ${phase.loadBefore.toFixed(1)} -> ${phase.loadAfter.toFixed(1)}`).join(", ")}, phone runs ${report.mobileLoad.map((value) => value.toFixed(1)).join(" -> ")} |`,
    `| Versions | ${Object.entries(report.versions).map(([name, version]) => `${name} ${version}`).join(", ")} |`,
    "| Server | `vite preview --mode e2e` on the `vite build` output, loopback HTTP/1.1; one machine-wide lock held for the whole run |",
    `| Volume | Batch 03 envelope: ${report.volume}; table counts as generated: ${report.countsMatch ? "yes" : "NO"} |`,
    `| Journey | One finite project created through the Worker API: 2 publications, ${report.readers} share links, 4 milestones, 4 deliverables; the two images are ${report.mediaBytes.join(" and ")} bytes |`,
    "",
    "## Simultaneous anonymous readers",
    "",
    `${report.readers} concurrent loops without a session, each on its own share link: the page, then both images together. A read ends when its whole body arrived and fails on a ${READ_TIMEOUT_MS / 1000} s timeout, a network error, a status other than 200 or a wrong body (page: summary, headline and both image addresses; image: the exact uploaded bytes). A failed read counts as at least ${READ_TIMEOUT_MS} ms in the percentiles.`,
    "",
    ...report.phases.map(
      (phase) =>
        `- ${phase.name}: ${phase.elapsedS.toFixed(1)} s, ${readersSeen(phase)}, think time ${phase.thinkMs === 0 ? "none" : `${phase.thinkMs * 0.5}-${phase.thinkMs * 1.5} ms`}, ${(phase.samples.length / phase.elapsedS).toFixed(1)} reads/s.`,
    ),
    "",
    "| Phase | Read | n | p50 ms | p95 ms | max ms | Failed | Outcomes |",
    "|---|---|---:|---:|---:|---:|---:|---|",
    ...report.phases.flatMap(phaseRows),
    "",
    "## Phone on the mobile-network profile",
    "",
    "| Item | Value |",
    "|---|---|",
    `| Device | Emulated phone in headless Chrome ${report.chrome}: ${viewport.width}x${viewport.height} CSS px, scale ${deviceScaleFactor}, touch |`,
    `| Network (CDP) | ${latencyMs} ms latency per request, ${downloadBitsPerSecond / 1e6} Mbit/s down, ${uploadBitsPerSecond / 1e3} kbit/s up |`,
    `| CPU (CDP) | ${cpuSlowdown}x slowdown; measured on a fixed loop: median ${percentile(report.mobile.cpuSlowdowns, 0.5).toFixed(1)}x (${report.mobile.cpuSlowdowns.map((value) => value.toFixed(1)).join(", ")}) |`,
    "| Cold / warm | Cold: a fresh browser context with an empty cache. Warm: the same context opens the page again |",
    "| Summary visible | Navigation start to the frame after the complete status section first had a box in the viewport |",
    "",
    "| p75 | Summary ms | LCP ms | FCP ms | TTFB ms | Load ms |",
    "|---|---:|---:|---:|---:|---:|",
    ...["cold", "warm"].map(
      (visit) =>
        `| ${visit} | ${["summaryMs", "lcpMs", "fcpMs", "ttfbMs", "loadMs"].map((metric) => fmt(p75(report.mobile[visit], metric))).join(" | ")} |`,
    ),
    "",
    "| Run | Summary ms | LCP ms | FCP ms | TTFB ms | Load ms | Document bytes | Media requests |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...loadRows("cold", report.mobile.cold),
    ...loadRows("warm", report.mobile.warm),
    "",
    "The images load lazily, so a load with 0 media requests left both to a later scroll and nothing competed with the summary; image time on this profile was not measured. LCP has no budget in `docs/spec/12`; it is recorded for comparison. INP was not measured.",
    "",
    "## Query plans at volume",
    "",
    "Both public routes ran through the real Worker `fetch()` in Node with a recording D1 binding on the benchmark database; every statement was planned with its bound values. `l` is `share_link`, `p` `project`, `j` `client_journey`, `pub` `client_publication`, `a` `client_publication_asset`, `r` `file_revision`, `f` `file_object`, `w` a withdrawal table and `d` `json_each` over the one served payload.",
    "",
    ...report.plans.flatMap((plan) => {
      const violations = planViolations(plan.steps);
      return [
        `### ${plan.route} statement ${plan.index}: ${violations.length === 0 ? "index use on every table" : `${violations.length} violation(s)`}`,
        "",
        "```text",
        ...plan.steps,
        ...violations.map((violation) => `VIOLATION ${violation}`),
        "```",
        "",
      ];
    }),
    "## How this differs from a hosted run",
    "",
    "- Reader latency has no TLS, edge or wide-area time: clients and Worker share one machine and its CPU.",
    "- D1 and R2 are local files; a hosted read adds a network hop to each and has other cache behavior.",
    "- The CDP profile delays each request but does not emulate DNS, TCP slow start, TLS or packet loss, and the local server uses HTTP/1.1 without compression.",
    "- The phone is desktop Chrome with a CPU slowdown, not a real midrange device.",
    "- `docs/spec/12` pairs the 10 readers with 20 internal sessions for 15 minutes; this run has the readers alone for the `B04-L1-13` duration. The internal-session envelope is Batch 08.",
    "",
  ];
  return lines.join("\n");
}

// ---------------------------------------------------------------- server and data

const log = (message) => console.log(`[client-journey] ${message}`);
const viteBin = join(webRoot, "node_modules", "vite", "bin", "vite.js");
const wranglerBin = join(webRoot, "node_modules", "wrangler", "bin", "wrangler.js");
let server;

function run(args, label) {
  const result = spawnSync(process.execPath, args, { cwd: webRoot, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${label} failed (${result.status}): ${result.stderr.slice(-2000)}`);
}

function git(...args) {
  return spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" }).stdout.trimEnd();
}

function versions() {
  const read = (path) => JSON.parse(readFileSync(path, "utf8")).version;
  const wranglerPackage = require.resolve("wrangler/package.json");
  const miniflarePackage = createRequire(wranglerPackage).resolve("miniflare/package.json");
  return {
    Node: process.version,
    Vite: read(require.resolve("vite/package.json")),
    wrangler: read(wranglerPackage),
    workerd: read(createRequire(miniflarePackage).resolve("workerd/package.json")),
    Playwright: read(require.resolve("@playwright/test/package.json")),
  };
}

async function withProxy(callback) {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy({
    configPath: join(webRoot, "wrangler.jsonc"),
    persist: { path: join(stateDir, "v3") },
    remoteBindings: false,
    // A non-empty list of an absent file: no local secret file is read.
    envFiles: [join(stateDir, ".env.absent")],
  });
  try {
    return await callback(proxy);
  } finally {
    await proxy.dispose();
  }
}

/** Builds the app and recreates the e2e state with migrations, owner and the Batch 03 volume. */
async function prepareVolume(owner, skipBuild) {
  if (!skipBuild) {
    log("vite build");
    run([viteBin, "build", "--logLevel", "warn"], "vite build");
  }
  for (const entry of readdirSync(join(webRoot, "dist"), { withFileTypes: true })) {
    if (entry.isDirectory()) rmSync(join(webRoot, "dist", entry.name, ".dev.vars"), { force: true });
  }
  log("migrations and synthetic volume");
  rmSync(stateDir, { recursive: true, force: true });
  run([wranglerBin, "d1", "migrations", "apply", "DB", "--local", "--persist-to", stateDir], "d1 migrations apply");
  const { hashPassword } = await import("better-auth/crypto");
  const { bootstrapOwner } = await import("../src/lib/auth/bootstrap-owner.ts");
  const generator = await import("./benchmark-envelope-generator.ts");
  return withProxy(async (proxy) => {
    const bootstrapped = await bootstrapOwner(proxy.env.DB, owner, { hashPassword });
    if (!bootstrapped.ok) throw new Error("owner bootstrap refused on a fresh state");
    const dataset = generator.generateEnvelopeDataset({
      scale: generator.ENVELOPE_FULL,
      seed: generator.ENVELOPE_SEED,
      nowMs: Date.now(),
      ownerUserId: bootstrapped.userId,
      passwordHash: await hashPassword(owner.password),
    });
    await generator.insertEnvelopeDataset(proxy.env.DB, dataset);
    const counts = await proxy.env.DB.prepare(generator.envelopeCountSql(dataset)).first();
    return {
      volume: `${counts.user} users, ${counts.team} teams, ${counts.project} projects, ${counts.task} tasks, ${counts.comment + counts.project_update} comments and updates, ${counts.file_object} file records`,
      countsMatch: Object.entries(dataset.expectedCounts).every(([name, expected]) => counts[name] === expected),
    };
  });
}

async function startServer(origin) {
  server = spawn(process.execPath, [viteBin, "preview", "--mode", "e2e", "--port", new URL(origin).port, "--strictPort"], {
    cwd: webRoot,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, CLOUDFLARE_INCLUDE_PROCESS_ENV: "true", BETTER_AUTH_SECRET: BENCH_SECRET, BETTER_AUTH_URL: origin },
  });
  let serverLog = "";
  server.stdout.on("data", (chunk) => (serverLog += chunk));
  server.stderr.on("data", (chunk) => (serverLog += chunk));
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) break;
    const response = await globalThis.fetch(`${origin}/api/health`).catch(() => null);
    if (response?.ok) return;
    await sleep(500);
  }
  throw new Error(`vite preview did not answer /api/health: ${serverLog.slice(-2000)}`);
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  server.kill("SIGTERM");
  for (let attempt = 0; attempt < 40 && server.exitCode === null && server.signalCode === null; attempt += 1) await sleep(250);
  if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
}

/** Loads a TypeScript module of the app or its test helpers through Vite. */
async function importTypeScript(path) {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(join(webRoot, path), {
    root: webRoot,
    logLevel: "error",
    environments: { inline: { resolve: { noExternal: ["@dotteam/shared"] } } },
  });
  return module;
}

async function capturePlans(origin, journeyPath, assetId) {
  const { default: worker } = await importTypeScript("worker/index.ts");
  const { createRecordingD1, explainStatements } = await import("./benchmark-envelope-plans.ts");
  return withProxy(async (proxy) => {
    const plans = [];
    for (const [route, path] of [["Page", journeyPath], ["Media", `${journeyPath}/assets/${assetId}`]]) {
      const statements = [];
      const response = await worker.fetch(
        new globalThis.Request(`${origin}${path}`),
        { ...proxy.env, DB: createRecordingD1(proxy.env.DB, statements), BETTER_AUTH_SECRET: BENCH_SECRET, BETTER_AUTH_URL: origin, APP_ENV: "local" },
        { waitUntil() {}, passThroughOnException() {}, props: {} },
      );
      await response.arrayBuffer();
      if (response.status !== 200) throw new Error(`${route} answered ${response.status} while its plans were captured`);
      const explained = await explainStatements(proxy.env.DB, statements);
      plans.push(...explained.map((plan, index) => ({ route, index: index + 1, steps: plan.steps })));
    }
    return plans;
  });
}

// ---------------------------------------------------------------- main

function parseOptions() {
  const { values } = parseArgs({
    options: {
      output: { type: "string" },
      duration: { type: "string", default: String(CONTRACT.durationS) },
      burst: { type: "string", default: String(CONTRACT.burstS) },
      readers: { type: "string", default: String(CONTRACT.readers) },
      "think-ms": { type: "string", default: "500" },
      "mobile-runs": { type: "string", default: String(CONTRACT.mobileRuns) },
      "skip-build": { type: "boolean", default: false },
      /** Optional raw samples (outside the repository). */
      json: { type: "string" },
    },
    strict: true,
  });
  const numbers = {
    durationS: Number(values.duration),
    burstS: Number(values.burst),
    readers: Number(values.readers),
    thinkMs: Number(values["think-ms"]),
    mobileRuns: Number(values["mobile-runs"]),
  };
  if (!values.output || Object.values(numbers).some((value) => !Number.isInteger(value) || value < 0) || numbers.readers < 1 || numbers.mobileRuns < 1) {
    throw new Error("missing or invalid option");
  }
  return { ...numbers, output: resolve(values.output), json: values.json && resolve(values.json), skipBuild: values["skip-build"] };
}

async function benchmark(options, tokens) {
  const startedAt = new Date().toISOString();
  const { E2E_ORIGIN: origin, E2E_OWNER: owner } = await importTypeScript("playwright.config.ts");
  const prepared = await prepareVolume(owner, options.skipBuild);
  await startServer(origin);
  log("publishing the reader journey through the API");
  const fixture = await importTypeScript("tests/e2e/client-journey-network-fixture.ts");
  const journey = await fixture.publishReaderJourney(options.readers);
  tokens.push(...journey.paths.map((path) => path.slice(SHARE_PREFIX.length)));

  const phase = (name, durationS, thinkMs) => {
    log(`${name}: ${options.readers} readers for ${durationS} s`);
    return readerPhase(name, journey, { origin, headline: fixture.READER_HEADLINE, durationMs: durationS * 1000, thinkMs });
  };
  const phases = [await phase("Steady", options.durationS, options.thinkMs), await phase("Burst", options.burstS, 0)];

  log(`phone: ${options.mobileRuns} cold and warm loads`);
  const { chromium } = await import("@playwright/test");
  const { measureMobileLoads } = await import("../tests/e2e/client-journey-network-profile.ts");
  const mobileLoad = [loadavg()[0]];
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  let mobile;
  const chrome = browser.version();
  try {
    mobile = await measureMobileLoads(browser, `${origin}${journey.paths[0]}`, options.mobileRuns);
  } finally {
    await browser.close();
  }
  mobileLoad.push(loadavg()[0]);
  await stopServer();

  log("query plans");
  const plans = await capturePlans(origin, journey.paths[0], journey.media[0].assetId);
  const outputPath = relative(repoRoot, options.output);
  return {
    startedAt,
    command: `node ${relative(repoRoot, fileURLToPath(import.meta.url))} ${process.argv.slice(2).join(" ")}`,
    commit: git("rev-parse", "HEAD"),
    changedPaths: git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((line) => line.slice(3)).filter((path) => path !== outputPath),
    cpu: cpus()[0]?.model ?? "unknown",
    cpuCount: cpus().length,
    memoryGb: Math.round(totalmem() / 1024 ** 3),
    versions: versions(),
    ...prepared,
    readers: options.readers,
    mediaBytes: journey.media.map((media) => media.bytes.length),
    isContractRun:
      options.durationS >= CONTRACT.durationS && options.burstS >= CONTRACT.burstS && options.readers >= CONTRACT.readers && options.mobileRuns >= CONTRACT.mobileRuns,
    phases,
    mobile,
    mobileLoad,
    chrome,
    plans,
  };
}

async function main() {
  let options;
  try {
    options = parseOptions();
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  const tokens = [];
  try {
    const report = await benchmark(options, tokens);
    const markdown = renderReport(report);
    const raw = JSON.stringify(report, null, 2);
    assertNoShareAddress(markdown, tokens);
    assertNoShareAddress(raw, tokens);
    mkdirSync(dirname(options.output), { recursive: true });
    writeFileSync(options.output, markdown);
    if (options.json) writeFileSync(options.json, raw);
    log(`wrote ${relative(process.cwd(), options.output)}`);
    const budgets = evaluateBudgets(report);
    for (const row of budgets) log(`${row.pass ? "PASS" : "FAIL"} ${row.name}: ${row.measured} (target ${row.target})`);
    return budgets.every((row) => row.pass) && report.countsMatch ? 0 : 3;
  } catch (error) {
    const message = tokens.reduce((text, token) => text.replaceAll(token, "<token>"), error instanceof Error ? (error.stack ?? error.message) : String(error));
    console.error(`client journey benchmark failed: ${message}`);
    return 1;
  } finally {
    await stopServer();
    rmSync(stateDir, { recursive: true, force: true });
    if (existsSync(stateDir)) console.error("the e2e state directory could not be removed");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
