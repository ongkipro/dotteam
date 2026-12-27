// Local measurement of message search (TASK-119, AC-26, `HM-L1-04`): the
// `docs/spec/08` envelope of Messages over the real HTTP API. A check of its
// own, never part of `pnpm test` or `project-check`; about a minute and a half:
//
//   heavy-run --lock dotteam-env -- \
//     node apps/web/scripts/benchmark-message-search.mjs --output docs/evidence/task-119/message-search.json
//
// Like `benchmark-envelope.mjs` it is 100 % local: a temporary persist dir, the
// real migrations, synthetic rows, then the `vite build` output served by
// `wrangler dev --local` on 127.0.0.1. Sessions are written as rows and signed
// with the synthetic secret, so no sign-in limit slows it down. The output
// names no machine and no path. It exits 0 also above a budget: the JSON says so.
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import { runnerImport } from "vite";
import { getPlatformProxy } from "wrangler";

const { values } = parseArgs({
  options: { output: { type: "string" }, port: { type: "string", default: "8797" }, "skip-build": { type: "boolean", default: false } },
});
if (!values.output) {
  console.error("usage: node apps/web/scripts/benchmark-message-search.mjs --output <file.json> [--port <n>] [--skip-build]");
  process.exit(2);
}

const RUNS = 200;
const FRESHNESS_RUNS = 50;
const THINK_MS = 1000;
/** Synthetic and new in every run, so no other server accepts the sessions of this one. */
const SECRET = `message-search-benchmark-${randomUUID()}`;
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const bin = (name) => join(webRoot, "node_modules", name, "bin", `${name}.js`);
const origin = `http://127.0.0.1:${values.port}`;
const outputPath = resolve(values.output);
const persistDir = mkdtempSync(join(tmpdir(), "dotteam-message-search-"));
const log = (text) => console.log(`[message-search] ${text}`);
let server;

// ------------------------------------------------------------------- volume

const { module: contract } = await load("../../packages/shared/src/contracts/conversations.ts");
const envelope = contract.MESSAGE_WORKLOAD_ENVELOPE;
const CHANNELS_PER_TEAM = 3;
const ROOMS = envelope.projects + envelope.teams * CHANNELS_PER_TEAM;
const user = (n) => `u${String(n).padStart(2, "0")}`;
/** Who searches: in every room, in the rooms of one team, and the owner, who is in no team. */
const PEOPLE = { everyRoom: user(1), oneTeam: user(12), owner: user(0) };

const seq = (count) => `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${count - 1})`;
const U = (expression) => `printf('u%02d', ${expression})`;
const BODY = `CASE WHEN n % 100 = 7 THEN 3900 WHEN n % 5 = 0 THEN 800 ELSE 150 END`;
const ROOM_OF = `printf('room-%03d', n % ${ROOMS})`;
const SEED = [
  `${seq(envelope.users)} INSERT INTO user (id, name, email) SELECT ${U("n")}, printf('Synthetic Person %02d', n), printf('person-%02d@example.test', n) FROM seq`,
  `${seq(envelope.users)} INSERT INTO member (id, user_id, role, status)
     SELECT ${U("n")}, ${U("n")}, CASE WHEN n = 0 THEN 'owner' WHEN n < 11 THEN 'director' ELSE 'staff' END, 'active' FROM seq`,
  `${seq(envelope.users)} INSERT INTO session (id, token, user_id, expires_at) SELECT ${U("n")}, 'token-' || ${U("n")}, ${U("n")}, '2099-01-01T00:00:00Z' FROM seq`,
  `${seq(envelope.teams)} INSERT INTO team (id, name, name_normalized) SELECT 'team-' || n, 'Team ' || n, 'team ' || n FROM seq`,
  `${seq(envelope.users)} INSERT INTO team_membership (team_id, user_id) SELECT 'team-' || (n % ${envelope.teams}), ${U("n")} FROM seq WHERE n > 0`,
  `INSERT OR IGNORE INTO team_membership (team_id, user_id) SELECT id, '${PEOPLE.everyRoom}' FROM team`,
  `${seq(envelope.projects)} INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle)
     SELECT 'project-' || n, 'Project ' || n, 'project ' || n, ${U(`2 + n % 9`)}, '${PEOPLE.owner}',
       CASE WHEN n % ${envelope.projects / envelope.activeProjects} = 0 THEN 'active' ELSE 'draft' END FROM seq`,
  `${seq(envelope.projects)} INSERT INTO project_team (project_id, team_id) SELECT 'project-' || n, 'team-' || (n % ${envelope.teams}) FROM seq`,
  `${seq(ROOMS)} INSERT INTO conversation (id, kind, project_id, team_id, name, name_normalized, created_by_user_id)
     SELECT printf('room-%03d', n), iif(n < ${envelope.projects}, 'project', 'team'), iif(n < ${envelope.projects}, 'project-' || n, NULL),
       iif(n < ${envelope.projects}, NULL, 'team-' || (n % ${envelope.teams})), iif(n < ${envelope.projects}, NULL, 'Channel ' || n),
       iif(n < ${envelope.projects}, NULL, 'channel ' || n), '${PEOPLE.owner}' FROM seq`,
  // One reply in five. "lorem" is in every message, "comet" at the end of one in 51.
  `${seq(envelope.messages)} INSERT INTO message (id, conversation_id, sequence, root_message_id, sender_user_id, body, body_normalized, created_at, updated_at)
     SELECT printf('m%05d', n), ${ROOM_OF}, n / ${ROOMS} + 1,
       iif(n / ${ROOMS} % 5 = 4, printf('m%05d', n - ${ROOMS}), NULL), ${U(`n % ${envelope.users}`)}, body, lower(body), at, at
     FROM (SELECT n, substr(replace(hex(zeroblob(220)), '00', 'Lorem ipsum dolor '), 1, ${BODY}) || iif(n % 51 = 3, ' comet', ' end') AS body,
       strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01T00:00:00Z', '+' || (n * 10) || ' minutes') AS at FROM seq)`,
];
const QUERIES = { common: "lorem", rare: "comet", absent: "quasar" };

// ----------------------------------------------------------------- machinery

function load(path) {
  return runnerImport(join(webRoot, path), {
    root: webRoot,
    logLevel: "error",
    environments: { inline: { resolve: { noExternal: ["@dotteam/shared"] } } },
  });
}

function run(args, label) {
  const result = spawnSync(process.execPath, args, { cwd: webRoot, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${label} failed: ${result.stderr.slice(-2000)}`);
}

async function withDatabase(callback) {
  const proxy = await getPlatformProxy({
    configPath: join(webRoot, "wrangler.jsonc"),
    persist: { path: join(persistDir, "v3") },
    remoteBindings: false,
    envFiles: [join(persistDir, ".env.absent")],
  });
  try {
    return await callback(proxy.env.DB);
  } finally {
    await proxy.dispose();
  }
}

/** Throws when something already listens on the port. */
function assertPortFree() {
  return new Promise((free, taken) => {
    const probe = createServer();
    probe.once("error", () => taken(new Error(`port ${values.port} is in use; pass another --port`)));
    probe.listen(Number(values.port), "127.0.0.1", () => probe.close(free));
  });
}

async function startServer() {
  await assertPortFree();
  // The Worker gets these variables and nothing of the shell.
  const workerVariables = join(persistDir, "worker-variables");
  writeFileSync(workerVariables, `BETTER_AUTH_SECRET=${SECRET}\nBETTER_AUTH_URL=${origin}\nGITHUB_WEBHOOK_MASTER_SECRET=${SECRET}\n`);
  const dist = join(webRoot, "dist");
  const worker = readdirSync(dist, { withFileTypes: true }).find((entry) => entry.isDirectory() && existsSync(join(dist, entry.name, "wrangler.json")));
  if (!worker) throw new Error("no built Worker; run without --skip-build");
  server = spawn(
    process.execPath,
    [
      bin("wrangler"), "dev", "--config", join("dist", worker.name, "wrangler.json"), "--local", "--persist-to", persistDir, "--env-file", workerVariables, "--ip", "127.0.0.1",
      "--port", values.port, "--var", "HYBRID_MESSAGES:rooms,messageSearch", "--show-interactive-dev-session=false", "--log-level", "warn",
    ],
    {
      cwd: webRoot,
      stdio: "ignore",
      env: { PATH: process.env.PATH, HOME: process.env.HOME, WRANGLER_SEND_METRICS: "false" },
    },
  );
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) throw new Error("wrangler dev exited");
    try {
      if ((await globalThis.fetch(`${origin}/api/health`)).ok) break;
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  // Only the started Worker knows this run's secret and session.
  const { status } = await call(PEOPLE.owner, "/me");
  if (status !== 200 || server.exitCode !== null) throw new Error(`the started Worker did not answer on port ${values.port} (${status})`);
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  server.kill("SIGTERM");
  for (let attempt = 0; attempt < 40 && server.exitCode === null; attempt += 1) await sleep(250);
  if (server.exitCode === null) server.kill("SIGKILL");
}

const cookieOf = (id) => {
  const token = `token-${id}`;
  return `better-auth.session_token=${encodeURIComponent(`${token}.${createHmac("sha256", SECRET).update(token).digest("base64")}`)}`;
};

async function call(id, path, body) {
  const start = performance.now();
  const response = await globalThis.fetch(`${origin}/api/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Cookie: cookieOf(id), Origin: origin, ...(body && { "Content-Type": "application/json", "Idempotency-Key": randomUUID() }) },
    body: body && JSON.stringify(body),
  });
  const json = await response.json();
  return { ms: performance.now() - start, status: response.status, json };
}
const search = (id, q, more = "") => call(id, `/search?type=message&q=${encodeURIComponent(q)}${more}`);

const round = (value) => Math.round(value * 10) / 10;
function summary(samples, budgetMs, expected = 200) {
  const sorted = samples.map(({ ms }) => ms).sort((left, right) => left - right);
  const at = (fraction) => round(sorted[Math.ceil(sorted.length * fraction) - 1]);
  const failures = samples.filter(({ status }) => status !== expected).length;
  return { runs: samples.length, failures, p50Ms: at(0.5), p95Ms: at(0.95), maxMs: at(1), budgetP95Ms: budgetMs, withinBudget: at(0.95) <= budgetMs && failures === 0 };
}

// --------------------------------------------------------------- measurement

/** One request at a time, `RUNS` for each line and a warm-up not counted: every query over every room, then the slowest for the others. */
async function oneAtATime() {
  const results = [];
  for (const [person, id] of Object.entries(PEOPLE)) {
    for (const term of person === "everyRoom" ? Object.keys(QUERIES) : ["rare"]) {
      const q = QUERIES[term];
      const first = await search(id, q);
      const samples = [];
      for (let index = 0; index < RUNS; index += 1) samples.push(await search(id, q));
      results.push({ person, term, hits: first.json.count, ...summary(samples, envelope.readP95Ms) });
    }
  }
  return results;
}

/** Every session sends its next search `thinkMs` (on average) after the last answer. */
async function underLoad(people, thinkMs, requests) {
  const samples = [];
  const started = performance.now();
  let finished = started;
  let sent = 0;
  const terms = Object.values(QUERIES);
  await Promise.all(
    people.map(async (id, session) => {
      await sleep((thinkMs * session) / people.length);
      while (sent < requests) {
        const index = sent++;
        samples.push(await search(id, terms[index % terms.length]));
        finished = performance.now();
        if (sent >= requests) break;
        // Fixed spread of 0.5 to 1.5 times the pause, the same in every run.
        await sleep(thinkMs * (0.5 + ((index * 7) % 20) / 20));
      }
    }),
  );
  const seconds = (finished - started) / 1000;
  return { sessions: people.length, thinkMs, requestsPerSecond: round(samples.length / seconds), ...summary(samples, envelope.readP95Ms) };
}

/** Sends a message, then searches for its own word until it is found. */
async function freshness() {
  const sends = [];
  const found = [];
  let onFirstSearch = 0;
  for (let index = 0; index < FRESHNESS_RUNS; index += 1) {
    const word = `fresh${randomUUID().slice(0, 8)}`;
    const room = `room-${String((index % (envelope.projects / 4)) * 4).padStart(3, "0")}`;
    const started = performance.now();
    const sent = await call(PEOPLE.everyRoom, `/conversations/${room}/messages`, { text: `Synthetic ${word}` });
    sends.push(sent);
    let hit = false;
    for (let attempt = 1; sent.status === 201 && !hit && attempt <= 5; attempt += 1) {
      hit = (await search(PEOPLE.everyRoom, word)).json.count === 1;
      if (hit && attempt === 1) onFirstSearch += 1;
    }
    // A message that was not found is a failure, not a missing sample.
    found.push({ ms: performance.now() - started, status: hit ? 200 : 0 });
  }
  return {
    send: summary(sends, envelope.mutationP95Ms, 201),
    sentToFound: { ...summary(found, contract.MESSAGE_FRESHNESS_SECONDS * 1000), foundByFirstSearch: onFirstSearch },
  };
}

async function plans(db) {
  const { module: service } = await load("src/lib/search/message-search.ts");
  const { module: scoped } = await load("src/lib/coordination/scoped-statements.ts");
  const { page, count } = service.messageSearchSql(PEOPLE.everyRoom, {
    q: QUERIES.common,
    after: { sortValue: "2026-12-01T00:00:00Z", id: "m40000" },
    fetchLimit: 26,
  });
  const explained = {};
  for (const [name, statement] of Object.entries({ page, count })) {
    const { sql, params } = scoped.renderScopedStatement(statement);
    const { results } = await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all();
    explained[name] = { boundParameters: params.length, steps: results.map(({ detail }) => detail) };
  }
  return explained;
}

const scalar = async (db, sql) => Object.values(await db.prepare(sql).first())[0];

async function cleanUp() {
  await stopServer();
  rmSync(persistDir, { recursive: true, force: true });
}
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  // `on`, not `once`: a library of wrangler ends the process at once when it finds no other listener.
  process.on(signal, () => void cleanUp().finally(() => process.exit(code)));
}

try {
  if (!values["skip-build"]) {
    log("build");
    run([bin("vite"), "build", "--logLevel", "warn"], "vite build");
  }
  log("migrate and seed");
  run([bin("wrangler"), "d1", "migrations", "apply", "DB", "--local", "--persist-to", persistDir], "migrations");
  const stored = await withDatabase(async (db) => {
    for (const statement of SEED) await db.prepare(statement).run();
    const count = (table) => scalar(db, `SELECT COUNT(*) FROM ${table}`);
    return {
      volume: {
        people: await count("member"),
        teams: await count("team"),
        projects: await count("project"),
        rooms: { teamChannels: ROOMS - envelope.projects, projectDiscussions: envelope.projects },
        messages: await count("message"),
        replies: await scalar(db, "SELECT COUNT(*) FROM message WHERE root_message_id IS NOT NULL"),
        averageCharacters: Math.round(await scalar(db, "SELECT AVG(length(body)) FROM message")),
        longestCharacters: await scalar(db, "SELECT MAX(length(body)) FROM message"),
      },
      virtualTables: await scalar(db, "SELECT COUNT(*) FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL%'"),
      foreignKeyViolations: (await db.prepare("PRAGMA foreign_key_check").all()).results.length,
      queryPlans: await plans(db),
    };
  });
  log("serve");
  await startServer();
  log("one at a time");
  const sequential = await oneAtATime();
  log("under load");
  const mixed = Array.from({ length: envelope.concurrentSessions }, (_, index) => user(index));
  const load20 = {
    everyone: await underLoad(mixed, THINK_MS, 2 * RUNS),
    everyRoomWithoutPause: await underLoad(mixed.map(() => PEOPLE.everyRoom), 0, RUNS),
  };
  log("freshness");
  const fresh = await freshness();
  const wranglerPath = require.resolve("wrangler/package.json");
  const report = {
    task: "TASK-119",
    measured: "GET /api/v1/search?type=message over HTTP: the built Worker in local workerd with local D1, client on the same machine",
    versions: { node: process.version, wrangler: JSON.parse(readFileSync(wranglerPath, "utf8")).version },
    people: { everyRoom: "member of every team", oneTeam: "member of one team", owner: "owner in no team: project discussions only" },
    terms: { common: "in every message", rare: "at the end of one message in 51", absent: "in no message" },
    ...stored,
    oneAtATime: sequential,
    load: load20,
    freshness: fresh,
  };
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ sequential, load20, fresh, volume: stored.volume }, null, 1));
} finally {
  await cleanUp();
}
