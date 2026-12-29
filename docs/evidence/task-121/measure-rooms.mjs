// Local measurement of the room routes (TASK-121, AC-29): what TASK-119 did
// not measure of the `docs/spec/08` envelope. TASK-119 has message search, the
// send and the time from send to search hit. This one has the reads and small
// writes behind the Messages screens, 20 sessions that refresh them, and the
// time from a send to the next read of another person. About a minute, from
// the repository root after `pnpm run build`, on a quiet machine:
//
//   node docs/evidence/task-121/measure-rooms.mjs docs/evidence/task-121/rooms.json
//
// Local and synthetic like `apps/web/scripts/benchmark-message-search.mjs`,
// with the same volume: a temporary D1 with the real migrations, served by
// `wrangler dev --local`. The output names no machine and no path.
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const output = process.argv[2];
if (!output) {
  console.error("usage: node docs/evidence/task-121/measure-rooms.mjs <file.json>");
  process.exit(2);
}
const web = fileURLToPath(new URL("../../../apps/web/", import.meta.url));
const require = createRequire(join(web, "package.json"));
const { getPlatformProxy } = await import(pathToFileURL(require.resolve("wrangler")).href);
const wrangler = join(web, "node_modules", "wrangler", "bin", "wrangler.js");
const RUNS = 100;
const SESSIONS = 20;
const ROOMS = 130;
/** `MESSAGE_WORKLOAD_ENVELOPE` and `MESSAGE_FRESHNESS_SECONDS` of the shared contract. */
const BUDGET = { readP95Ms: 750, mutationP95Ms: 1500, freshnessMs: 30_000 };
const PORT = 8798;
const origin = `http://127.0.0.1:${PORT}`;
const SECRET = `rooms-measurement-${randomUUID()}`;
const state = mkdtempSync(join(tmpdir(), "dotteam-rooms-"));
let server;

const user = (n) => `u${String(n).padStart(2, "0")}`;
/** In every team, so in every room. */
const READER = user(1);
const WRITER = user(12);
const room = (n) => `room-${String(n).padStart(3, "0")}`;
const message = (n) => `m${String(n).padStart(5, "0")}`;
const seq = (count) => `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${count - 1})`;
const U = (expression) => `printf('u%02d', ${expression})`;
// The rows of TASK-119, then what its measurement had no use for: progress, saves, linked tasks and alerts.
const SEED = [
  `${seq(50)} INSERT INTO user (id, name, email) SELECT ${U("n")}, printf('Synthetic Person %02d', n), printf('person-%02d@example.test', n) FROM seq`,
  `${seq(50)} INSERT INTO member (id, user_id, role, status) SELECT ${U("n")}, ${U("n")}, CASE WHEN n = 0 THEN 'owner' WHEN n < 11 THEN 'director' ELSE 'staff' END, 'active' FROM seq`,
  `${seq(50)} INSERT INTO session (id, token, user_id, expires_at) SELECT ${U("n")}, 'token-' || ${U("n")}, ${U("n")}, '2099-01-01T00:00:00Z' FROM seq`,
  `${seq(10)} INSERT INTO team (id, name, name_normalized) SELECT 'team-' || n, 'Team ' || n, 'team ' || n FROM seq`,
  `${seq(50)} INSERT INTO team_membership (team_id, user_id) SELECT 'team-' || (n % 10), ${U("n")} FROM seq WHERE n > 0`,
  `INSERT OR IGNORE INTO team_membership (team_id, user_id) SELECT id, '${READER}' FROM team`,
  `${seq(100)} INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle) SELECT 'project-' || n, 'Project ' || n, 'project ' || n, ${U("2 + n % 9")}, 'u00', iif(n % 4 = 0, 'active', 'draft') FROM seq`,
  `${seq(100)} INSERT INTO project_team (project_id, team_id) SELECT 'project-' || n, 'team-' || (n % 10) FROM seq`,
  `${seq(ROOMS)} INSERT INTO conversation (id, kind, project_id, team_id, name, name_normalized, created_by_user_id)
     SELECT printf('room-%03d', n), iif(n < 100, 'project', 'team'), iif(n < 100, 'project-' || n, NULL), iif(n < 100, NULL, 'team-' || (n % 10)), iif(n < 100, NULL, 'Channel ' || n), iif(n < 100, NULL, 'channel ' || n), 'u00' FROM seq`,
  `${seq(50_000)} INSERT INTO message (id, conversation_id, sequence, root_message_id, sender_user_id, body, body_normalized, created_at, updated_at)
     SELECT printf('m%05d', n), printf('room-%03d', n % ${ROOMS}), n / ${ROOMS} + 1, iif(n / ${ROOMS} % 5 = 4, printf('m%05d', n - ${ROOMS}), NULL), ${U("n % 50")}, body, lower(body), at, at
     FROM (SELECT n, substr(replace(hex(zeroblob(220)), '00', 'Lorem ipsum dolor '), 1, CASE WHEN n % 100 = 7 THEN 3900 WHEN n % 5 = 0 THEN 800 ELSE 150 END) || ' end' AS body,
       strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01T00:00:00Z', '+' || (n * 10) || ' minutes') AS at FROM seq)`,
  `INSERT INTO conversation_read_state (actor_id, conversation_id, last_read_sequence) SELECT user.id, conversation.id, 300 FROM user CROSS JOIN conversation`,
  `INSERT INTO thread_subscription (actor_id, conversation_id, root_id, choice, version) SELECT '${READER}', conversation_id, root_message_id, 'follow', 1 FROM message WHERE root_message_id IS NOT NULL AND sequence > 340`,
  `INSERT INTO message_save (actor_id, message_id) SELECT '${READER}', id FROM message WHERE sequence = 200`,
  `${seq(200)} INSERT INTO task (id, project_id, title, title_normalized, created_by_user_id) SELECT 'task-' || n, 'project-0', 'Synthetic task ' || n, 'synthetic task ' || n, 'u00' FROM seq`,
  `${seq(200)} INSERT INTO message_task_source (task_id, message_id) SELECT 'task-' || n, printf('m%05d', ${ROOMS} * (184 + n)) FROM seq`,
  `INSERT INTO notification (id, recipient_user_id, kind, action_required, conversation_id, message_id, actor_user_id, dedup_key) SELECT 'alert-' || id, '${READER}', 'message_replied', 0, conversation_id, id, sender_user_id, 'alert-' || id FROM message WHERE root_message_id IS NOT NULL AND sequence > 340 AND sender_user_id <> '${READER}'`,
];

const cookieOf = (id) =>
  `better-auth.session_token=${encodeURIComponent(`token-${id}.${createHmac("sha256", SECRET).update(`token-${id}`).digest("base64")}`)}`;

async function call(id, method, path, body) {
  const started = performance.now();
  const response = await fetch(`${origin}/api/v1${path}`, {
    method,
    headers: { Cookie: cookieOf(id), Origin: origin, ...(method !== "GET" && { "Content-Type": "application/json", "Idempotency-Key": randomUUID() }) },
    body: body && JSON.stringify(body),
  });
  const json = await response.json();
  return { ms: performance.now() - started, status: response.status, json };
}

const round = (value) => Math.round(value * 10) / 10;
function summary(samples, budgetMs, expected = 200) {
  const sorted = samples.map(({ ms }) => ms).sort((left, right) => left - right);
  const at = (fraction) => round(sorted[Math.ceil(sorted.length * fraction) - 1]);
  const failures = samples.filter(({ status }) => status !== expected).length;
  return { runs: samples.length, failures, p50Ms: at(0.5), p95Ms: at(0.95), maxMs: at(1), budgetP95Ms: budgetMs, withinBudget: failures === 0 && at(0.95) <= budgetMs };
}

/** One request at a time after one that is not counted. */
async function measure(run, budgetMs, expected) {
  const first = await run(RUNS);
  if (first.status !== (expected ?? 200)) throw new Error(`answered ${first.status}: ${JSON.stringify(first.json).slice(0, 300)}`);
  const samples = [];
  for (let index = 0; index < RUNS; index += 1) samples.push(await run(index));
  return summary(samples, budgetMs, expected);
}

/** What an open Messages screen asks for: the list, the room and its newest messages, every 25 s. Here with a pause of about a second. */
async function refreshes() {
  const samples = [];
  const started = performance.now();
  await Promise.all(
    Array.from({ length: SESSIONS }, async (_, session) => {
      await sleep(session * 50);
      for (let index = 0; index < 5; index += 1) {
        // A project of team 0 to 9 whose people hold the number of the team.
        const id = user(session + 1);
        const place = room((session + 1) % 10);
        samples.push(...(await Promise.all([call(id, "GET", "/conversations"), call(id, "GET", `/conversations/${place}`), call(id, "GET", `/conversations/${place}/messages`)])));
        await sleep(500 + ((index * 7 + session) % 20) * 50);
      }
    }),
  );
  return { sessions: SESSIONS, requestsPerSecond: round((samples.length * 1000) / (performance.now() - started)), ...summary(samples, BUDGET.readP95Ms) };
}

/** From the send of one person to the first read of another one that has it. */
async function freshness() {
  const samples = [];
  let firstRead = 0;
  for (let index = 0; index < 25; index += 1) {
    const text = `Synthetic ${randomUUID()}`;
    const started = performance.now();
    const sent = await call(WRITER, "POST", `/conversations/${room(2)}/messages`, { text });
    const [list, history] = await Promise.all([call(READER, "GET", "/conversations"), call(READER, "GET", `/conversations/${room(2)}/messages`)]);
    const seen = sent.status === 201 && list.json.items[0].preview.excerpt === text && history.json.items.at(-1).text === text;
    if (seen) firstRead += 1;
    samples.push({ ms: performance.now() - started, status: seen ? 200 : 0 });
  }
  return { ...summary(samples, BUDGET.freshnessMs), shownByFirstRead: firstRead };
}

async function stop() {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    for (let attempt = 0; attempt < 40 && server.exitCode === null; attempt += 1) await sleep(250);
    if (server.exitCode === null) server.kill("SIGKILL");
  }
  rmSync(state, { recursive: true, force: true });
}
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) process.on(signal, () => void stop().finally(() => process.exit(code)));

try {
  const migrated = spawnSync(process.execPath, [wrangler, "d1", "migrations", "apply", "DB", "--local", "--persist-to", state], { cwd: web, encoding: "utf8" });
  if (migrated.status !== 0) throw new Error(migrated.stderr.slice(-2000));
  const proxy = await getPlatformProxy({ configPath: join(web, "wrangler.jsonc"), persist: { path: join(state, "v3") }, remoteBindings: false, envFiles: [join(state, ".env.absent")] });
  const volume = {};
  try {
    for (const statement of SEED) await proxy.env.DB.prepare(statement).run();
    for (const table of ["member", "team", "project", "conversation", "message", "message_save", "message_task_source", "thread_subscription", "notification"]) {
      volume[table] = (await proxy.env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n;
    }
  } finally {
    await proxy.dispose();
  }

  const variables = join(state, "worker-variables");
  writeFileSync(variables, `BETTER_AUTH_SECRET=${SECRET}\nBETTER_AUTH_URL=${origin}\nGITHUB_WEBHOOK_MASTER_SECRET=${SECRET}\n`);
  const dist = join(web, "dist");
  const worker = readdirSync(dist).find((name) => existsSync(join(dist, name, "wrangler.json")));
  server = spawn(
    process.execPath,
    [wrangler, "dev", "--config", join("dist", worker, "wrangler.json"), "--local", "--persist-to", state, "--env-file", variables, "--ip", "127.0.0.1", "--port", String(PORT),
      "--var", "HYBRID_MESSAGES:rooms,saves,taskLinking,messageSearch", "--show-interactive-dev-session=false", "--log-level", "warn"],
    { cwd: web, stdio: "ignore", env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: tmpdir(), WRANGLER_SEND_METRICS: "false" } },
  );
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) throw new Error("wrangler dev ended");
    if (await fetch(`${origin}/api/health`).then(({ ok }) => ok, () => false)) break;
    await sleep(250);
  }

  const read = (path) => measure(() => call(READER, "GET", path), BUDGET.readP95Ms);
  const source = message(ROOMS * 185);
  const reads = {
    roomList: await read("/conversations"),
    roomListOf100: await read("/conversations?limit=100"),
    room: await read(`/conversations/${room(0)}`),
    newestMessages: await read(`/conversations/${room(0)}/messages`),
    messagesAround: await read(`/conversations/${room(0)}/messages?around=${source}&limit=50`),
    thread: await read(`/conversations/${room(0)}/messages?rootId=${message(ROOMS * 3)}`),
    savedMessages: await read("/messages/saved"),
    taskSource: await read("/tasks/task-1/source"),
    taskAudience: await read(`/projects/project-0/task-audience?sourceMessageId=${source}`),
    inboxOfMessages: await read("/inbox?tab=updates&filter=messages"),
    inboxUnreadCount: await read("/inbox/unread-count"),
  };
  const audience = await call(READER, "GET", `/projects/project-0/task-audience?sourceMessageId=${source}`);
  const writes = {
    markRoomRead: await measure((index) => call(READER, "POST", `/conversations/${room(0)}/read`, { messageId: message(ROOMS * (280 + (index % 100) - (index % 5 === 4 ? 1 : 0))) }), BUDGET.mutationP95Ms),
    save: await measure((index) => call(READER, "PUT", `/messages/${message(index)}/save`), BUDGET.mutationP95Ms),
    createTaskFromMessage: await measure(
      (index) => call(READER, "POST", "/projects/project-0/tasks", { title: `Synthetic ${index}`, sourceMessageId: source, audienceRevision: audience.json.audienceRevision }),
      BUDGET.mutationP95Ms,
      201,
    ),
  };
  const report = {
    task: "TASK-121",
    measured: "Room routes over HTTP: the built Worker in local workerd with local D1, client on the same machine",
    versions: { node: process.version, wrangler: JSON.parse(readFileSync(require.resolve("wrangler/package.json"), "utf8")).version },
    reader: "member of every team, so of every room",
    volume,
    reads,
    writes,
    load: await refreshes(),
    sentToRead: await freshness(),
    alreadyMeasured: "message search, send and send to search hit: docs/evidence/task-119/message-search.json",
  };
  writeFileSync(resolve(output), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 1));
} finally {
  await stop();
}
