// Sharded Playwright run (REPAIR-E2E-SHARDS), from the repository root:
//
//   heavy-run --lock dotteam-env -- node apps/web/tests/e2e/run-shards.mjs [shards] [spec filter ...]
//
// `vite build` runs once, then one Playwright process per shard (default and
// most: 8) runs side by side. Shard N has one worker, port 418N with its own
// BETTER_AUTH_URL and local D1/R2 state (helpers/e2e-instance.ts), freshly
// prepared by prepare-state.mjs, and its results in
// `apps/web/test-results/shards/` (`shard-N/`, `shard-N.log`, `shard-N.json`).
// A spec file is never split. A filter is a Playwright file filter, for example
// `calendar-screen` or `project-`. `DOTTEAM_E2E_SHARD_TIMEOUT_S` (default 1200)
// ends a shard that hangs.
//
// The run passes only when every test that `playwright test --list` names ran
// exactly once and passed. An empty list, a missing, repeated, skipped or failed
// test, a crashed or hung shard, and a UI gate snapshot group written by two
// shards each fail it.
//
// Every process of the run carries `DOTTEAM_E2E_RUN` in its environment and is
// killed when the runner ends, whatever ended it.
//
// Exit: 0 every listed test passed once, 1 anything else, 2 usage error,
// 128 + n after signal n.
import { spawn } from "node:child_process";
import console from "node:console";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import { MAX_SHARDS } from "./helpers/e2e-instance.ts";

const USAGE = `usage: node apps/web/tests/e2e/run-shards.mjs [shards 1-${MAX_SHARDS}] [spec filter ...]`;
/** Specs that reset and write one UI gate snapshot group together stay in one shard. */
const SHARED_GROUP_SPECS = ["member-admin-", "session-"];
/** A shard, the listing or the build that runs longer hangs; the whole suite in one shard needs about 13 min. */
const TIME_LIMIT_S = Number(process.env.DOTTEAM_E2E_SHARD_TIMEOUT_S ?? 1200);
/** Time Playwright gets after SIGINT to close its browsers and its web server. */
const STOP_GRACE_MS = 5_000;
const RUN_VARIABLE = "DOTTEAM_E2E_RUN";

const script = fileURLToPath(import.meta.url);
const webRoot = fileURLToPath(new URL("../../", import.meta.url));
const outDir = join(webRoot, "test-results", "shards");
const playwrightBin = join(webRoot, "node_modules", "@playwright", "test", "cli.js");
const viteBin = join(webRoot, "node_modules", "vite", "bin", "vite.js");

// ---------------------------------------------------------------- rules

/** Whole spec files for at most `count` shards: heaviest first, each to the lightest shard so far. */
export function assignSpecs(weights, count) {
  const units = new Map();
  for (const [file, weight] of weights) {
    const key = SHARED_GROUP_SPECS.find((prefix) => file.startsWith(prefix)) ?? file;
    const unit = units.get(key) ?? { files: [], weight: 0 };
    unit.files.push(file);
    unit.weight += weight;
    units.set(key, unit);
  }
  const shards = Array.from({ length: Math.min(count, units.size) }, () => ({ files: [], weight: 0 }));
  for (const unit of [...units.values()].sort((a, b) => b.weight - a.weight)) {
    const lightest = shards.reduce((a, b) => (b.weight < a.weight ? b : a));
    lightest.files.push(...unit.files);
    lightest.weight += unit.weight;
  }
  return shards.map((shard) => shard.files);
}

/** Every test of a Playwright JSON report: `runs` holds the status of each run, `groups` the snapshot groups it wrote. */
export function testsOf(report) {
  const tests = [];
  const visit = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const { results, annotations } of spec.tests) {
        const runs = results.map(({ status }) => status);
        const groups = annotations.filter(({ type }) => type === "ui-gate-group").map(({ description }) => description);
        tests.push({ id: spec.id, file: titles[0], title: [...titles, spec.title].join(" › "), runs, groups });
      }
    }
    for (const child of suite.suites ?? []) visit(child, [...titles, child.title]);
  };
  for (const file of report?.suites ?? []) visit(file, [file.title]);
  return tests;
}

/** Why the run fails: empty only when each listed test ran once and passed, and no shard ended badly. */
export function findProblems(listed, shards) {
  const problems = listed.length === 0 ? ["no test listed"] : [];
  const runsOf = new Map(listed.map(({ id }) => [id, []]));
  const writers = new Map();
  for (const { shard, end, tests } of shards) {
    if (end !== "exit 0") problems.push(`shard ${shard} ended with ${end}`);
    for (const { id, title, runs, groups } of tests) {
      if (!runsOf.has(id)) problems.push(`not listed: ${title}`);
      runsOf.get(id)?.push(...runs);
      for (const group of groups) writers.set(group, (writers.get(group) ?? new Set()).add(shard));
    }
  }
  for (const { id, title } of listed) {
    const [status = "missing", ...more] = runsOf.get(id);
    if (more.length > 0) problems.push(`repeated: ${title}`);
    else if (status !== "passed") problems.push(`${status}: ${title}`);
  }
  for (const [group, by] of writers) {
    if (by.size > 1) problems.push(`snapshot group ${group} written by shards ${[...by].join(" and ")}: extend SHARED_GROUP_SPECS`);
  }
  return problems;
}

// ---------------------------------------------------------------- processes

const runId = randomUUID();
const running = new Set();
let stopping = false;

/**
 * SIGKILLs every process that carries run `id` in its environment, whoever its parent is by now.
 * lazy: reads /proc, so Linux only. Elsewhere only Playwright's own stop on SIGINT cleans up;
 * add that system's process list here when the suite has to run there.
 */
function killRun(id) {
  const marker = `${RUN_VARIABLE}=${id}\0`;
  const carriesMarker = (pid) => {
    try {
      return readFileSync(`/proc/${pid}/environ`, "latin1").includes(marker);
    } catch {
      return false; // It ended, or it is another user's process.
    }
  };
  for (let attempt = 0; attempt < 100 && existsSync("/proc"); attempt += 1) {
    const pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name) && carriesMarker(name));
    if (pids.length === 0) return;
    for (const pid of pids) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // It ended by itself.
      }
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

function stop(child) {
  child.kill("SIGINT");
  setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS).unref();
}

async function stopRun(signal) {
  if (stopping) return;
  stopping = true;
  console.error(`e2e-shards: ${signal}, stopping`);
  const ends = [...running].map((child) => once(child, "exit"));
  running.forEach(stop);
  await Promise.all(ends);
  process.exit(128 + constants.signals[signal]);
}

/** Runs `node <args>` in `apps/web` with its output in `<name>.log`; resolves with how it ended. */
async function run(name, args, env = {}) {
  const log = openSync(join(outDir, `${name}.log`), "w");
  const child = spawn(process.execPath, args, {
    cwd: webRoot,
    env: { ...process.env, ...env, [RUN_VARIABLE]: runId },
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  running.add(child);
  let hung = false;
  const limit = setTimeout(() => {
    hung = true;
    stop(child);
  }, TIME_LIMIT_S * 1000);
  const [code, signal] = await once(child, "exit");
  clearTimeout(limit);
  running.delete(child);
  if (stopping) await new Promise(() => {}); // `stopRun` ends the process.
  return hung ? `timeout after ${TIME_LIMIT_S} s` : (signal ?? `exit ${code}`);
}

// ---------------------------------------------------------------- main

function readTests(name) {
  try {
    return testsOf(JSON.parse(readFileSync(join(outDir, `${name}.json`), "utf8")));
  } catch {
    return []; // Playwright writes the report at its very end, so a crashed run has none.
  }
}

function printLog(name) {
  console.log(`--- ${name}.log\n${readFileSync(join(outDir, `${name}.log`), "utf8").trimEnd()}\n---`);
}

async function runShard(shard, files, listed) {
  const started = performance.now();
  const name = `shard-${shard}`;
  const end = await run(
    name,
    [playwrightBin, "test", "--reporter=failures,json", `--output=${join(outDir, name)}`, ...files.map((file) => `tests/e2e/${file}`)],
    { DOTTEAM_E2E_SHARD: String(shard), PLAYWRIGHT_JSON_OUTPUT_FILE: join(outDir, `${name}.json`) },
  );
  const tests = readTests(name);
  const passed = tests.flatMap(({ runs }) => runs).filter((status) => status === "passed").length;
  const expected = listed.filter(({ file }) => files.includes(file)).length;
  const seconds = Math.round((performance.now() - started) / 1000);
  console.log(`shard ${shard}: ${passed} of ${expected} tests passed, ${seconds} s${end === "exit 0" ? "" : `, ${end}`}`);
  if (end !== "exit 0") printLog(name);
  return { shard, end, tests, passed };
}

async function main(args) {
  const hasCount = /^\d+$/.test(args[0] ?? "");
  const count = hasCount ? Number(args[0]) : MAX_SHARDS;
  const filters = hasCount ? args.slice(1) : args;
  // An option or a line number would shorten the list, but not what the shards run.
  if (count < 1 || count > MAX_SHARDS || filters.some((filter) => /^-|:\d+$/.test(filter)) || !(TIME_LIMIT_S > 0)) {
    console.error(USAGE);
    return 2;
  }

  // The runner sweeps before it returns, so its ports are free by then. Killed with SIGKILL it cannot:
  // the watchdog outlives it, sees the end of its stdin and sweeps instead.
  process.on("exit", () => killRun(runId));
  spawn(process.execPath, [script, "--watchdog", runId], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stopRun);

  const started = performance.now();
  const seconds = () => Math.round((performance.now() - started) / 1000);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const steps = {
    list: run("list", [playwrightBin, "test", "--list", "--forbid-only", "--reporter=json", ...filters], {
      PLAYWRIGHT_JSON_OUTPUT_FILE: join(outDir, "list.json"),
    }),
    build: run("build", [viteBin, "build"]),
  };
  for (const [name, step] of Object.entries(steps)) {
    const end = await step;
    if (end !== "exit 0") {
      printLog(name);
      console.log(`e2e-shards: FAIL, ${name} ended with ${end}`);
      return 1;
    }
  }

  const listed = readTests("list");
  // File size stands for time: unlike a table of measured seconds it cannot go stale.
  const weights = new Map(listed.map(({ file }) => [file, statSync(join(webRoot, "tests", "e2e", file)).size]));
  const specs = assignSpecs(weights, count);
  console.log(`e2e-shards: ${listed.length} tests of ${weights.size} spec files in ${specs.length} shards, built in ${seconds()} s`);
  const shards = await Promise.all(specs.map((files, index) => runShard(index + 1, files, listed)));

  const problems = findProblems(listed, shards);
  for (const problem of problems) console.log(problem);
  const passed = shards.reduce((sum, shard) => sum + shard.passed, 0);
  console.log(`e2e-shards: ${problems.length === 0 ? "PASS" : "FAIL"}, ${passed} of ${listed.length} tests passed, ${seconds()} s`);
  return problems.length === 0 ? 0 : 1;
}

// The real path: behind a symlink a plain comparison would skip the run and exit 0.
if (process.argv[1] && realpathSync(process.argv[1]) === script) {
  const [command, id] = process.argv.slice(2);
  if (command === "--watchdog") process.stdin.resume().on("close", () => killRun(id));
  else process.exit(await main(process.argv.slice(2)));
}
