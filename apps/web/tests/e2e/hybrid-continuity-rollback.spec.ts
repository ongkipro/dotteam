import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CONVERSATION_FLAGS, type ConversationDetail, type TaskAudienceResponse } from "@dotteam/shared/contracts/conversations";
import { expect, request as playwrightRequest, test, type APIRequestContext, type APIResponse, type Page, type Request } from "@playwright/test";
import config from "../../playwright.config";
import { E2E_SHARD, E2E_STATE_PATH } from "./helpers/e2e-instance";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, syntheticClientIp, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, REPO_ROOT, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, commandHeaders, createProject, createTeam, shortId } from "./member-admin-fixture";
import { assignTask, capabilitiesAnswer, GATE_VIEWPORTS, invite, mention, mentionOnTask, openRoom, post, ROOMS_API, shown, TABS, withApi } from "./messages-fixture";

// TASK-121 (`HM-L1-05`, `HM-R5`): the rollback of Messages. The database holds
// rooms, messages, saves, alerts, mentions and linked tasks. Then a second
// server of the same build serves the same local D1 with every flag off, and
// after it a third one with them on. The server of the run itself stays as it
// is, so this spec belongs to the normal profile. `messages-off*` prove the
// screens of a workspace whose Worker started without the features.
// `gate:hybrid-continuity` gates the snapshots.

const GATE_GROUP = "hybrid-continuity-rollback";
const EVIDENCE_DIR = process.env.HYBRID_CONTINUITY_EVIDENCE_DIR;
/** Own port of every shard, outside the ports of the shards themselves (`helpers/e2e-instance.ts`). */
const PORT = 4200 + E2E_SHARD;
const ORIGIN = `http://localhost:${PORT}`;
const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));
// A letter first: the router reads a page address like `?q=11865525` (all digits, or `1e5…`) as a number and the search drops it.
const TOKEN = `t${shortId()}`;
/** In every message, room name and nowhere else. */
const SECRET = `Marigold${TOKEN}`;

test.describe.configure({ mode: "serial", timeout: 120_000 });

// ------------------------------------------------------------------- server

let server: ChildProcess | undefined;

async function serve(flags: string): Promise<void> {
  const { env } = config.webServer as { env: Record<string, string> };
  const child = spawn(
    process.execPath,
    [path.join(WEB_ROOT, "node_modules", "vite", "bin", "vite.js"), "preview", "--mode", "e2e", "--port", String(PORT), "--strictPort", "--bypass-lock"],
    { cwd: WEB_ROOT, env: { ...process.env, ...env, BETTER_AUTH_URL: ORIGIN, HYBRID_MESSAGES: flags }, stdio: "ignore" },
  );
  server = child;
  await expect
    .poll(
      async () => {
        expect(child.exitCode, "the server ended").toBeNull();
        return fetch(`${ORIGIN}/api/health`).then(({ status }) => status, () => 0);
      },
      { timeout: 60_000 },
    )
    .toBe(200);
}

async function stopServer(): Promise<void> {
  const child = server;
  server = undefined;
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, "exit");
  child.kill("SIGTERM");
  await Promise.race([ended, sleep(10_000).then(() => child.kill("SIGKILL"))]);
  await expect.poll(() => fetch(`${ORIGIN}/api/health`).then(() => "up", () => "down")).toBe("down");
}

const killServer = () => void server?.kill("SIGKILL");
process.on("exit", killServer);
test.afterAll(async () => {
  await stopServer();
  process.off("exit", killServer);
});

/**
 * Signs in at the second server. The server of the run has no request once the
 * fixture is there: two processes that write to one SQLite file at the same
 * moment lock each other out (`SQLITE_BUSY`, a `503`).
 */
async function signInHere(api: APIRequestContext, { email, password }: Persona): Promise<void> {
  const headers = { Origin: ORIGIN, "cf-connecting-ip": syntheticClientIp() };
  const response = await api.post(`${ORIGIN}/api/auth/sign-in/email`, { headers, data: { email, password } });
  expect(response.status(), await response.text()).toBe(200);
}

/** A client of the second server; dispose it after use. */
async function openApiHere(persona: Persona): Promise<APIRequestContext> {
  const api = await playwrightRequest.newContext({ baseURL: ORIGIN });
  await signInHere(api, persona);
  return api;
}

async function withApiHere<T>(persona: Persona, run: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await openApiHere(persona);
  try {
    return await run(api);
  } finally {
    await api.dispose();
  }
}

// ----------------------------------------------------------------- database

/** Every row of every table, or of the given ones, straight from the file that all servers share. */
function rowsOf(only?: readonly string[]): Record<string, unknown[]> {
  const dir = path.join(WEB_ROOT, E2E_STATE_PATH, "v3", "d1", "miniflare-D1DatabaseObject");
  const files = readdirSync(dir).filter((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  expect(files).toHaveLength(1);
  const db = new DatabaseSync(path.join(dir, files[0]!), { readOnly: true });
  try {
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%' ORDER BY name").all();
    return Object.fromEntries(
      names
        .map(({ name }) => name as string)
        .filter((name) => only === undefined || only.includes(name))
        .map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all().map((row) => JSON.stringify(row)).sort()]),
    );
  } finally {
    db.close();
  }
}

const MESSAGE_TABLES = [
  "conversation", "conversation_rate_limit", "conversation_read_state", "message", "message_mention", "message_save", "message_task_source", "thread_subscription",
] as const;
/** The rows of Messages, with the alerts that name a message. */
function messageRows(): Record<string, unknown[]> {
  const { notification, ...tables } = rowsOf([...MESSAGE_TABLES, "notification"]);
  return { ...tables, notification: notification!.filter((row) => (JSON.parse(row as string) as { message_id: string | null }).message_id !== null) };
}

// ------------------------------------------------------------------ fixture

interface Fixture {
  lead: Persona;
  reader: Persona;
  teamId: string;
  projectId: string;
  channel: ConversationDetail;
  discussionId: string;
  rootId: string;
  replyId: string;
  /** Mentions the reader; the lead has no part in its thread. */
  mentionId: string;
  taskId: string;
  taskTitle: string;
  plainTaskId: string;
  audienceRevision: string;
}

let fixture: Fixture;
let stored: Record<string, unknown[]>;
let answersBefore: Record<string, unknown>;

/** What a person reads of Messages, and of the screens around it. */
async function readEverything(api: APIRequestContext): Promise<Record<string, unknown>> {
  const { channel, discussionId, rootId, taskId, projectId } = fixture;
  const answers: Record<string, unknown> = {};
  for (const url of [
    `${ROOMS_API}?limit=100`,
    `${ROOMS_API}/${channel.id}`,
    `${ROOMS_API}/${channel.id}/messages`,
    `${ROOMS_API}/${channel.id}/messages?rootId=${rootId}`,
    `${ROOMS_API}/${discussionId}/messages`,
    "/api/v1/messages/saved",
    `/api/v1/search?type=message&q=${SECRET}`,
    `/api/v1/tasks/${taskId}/source`,
    `/api/v1/projects/${projectId}/task-audience?sourceMessageId=${rootId}`,
    "/api/v1/inbox?tab=updates&filter=messages",
    "/api/v1/inbox/unread-count",
  ]) {
    const response = await api.get(url);
    expect(response.status(), `${url}: ${await response.text()}`).toBe(200);
    answers[url] = await response.json();
  }
  return answers;
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
});

test("the database holds rooms, messages, saves, alerts, mentions and linked tasks", async () => {
  fixture = await withApi(OWNER_PERSONA, async (owner) => {
    const lead = await invite(owner, "director", "Lala Lead");
    const reader = await invite(owner, "staff", "Rani Reader");
    const [leadId, readerId] = (await Promise.all([lead, reader].map((persona) => withApi(persona, userIdOf)))) as [string, string];
    let team = await createTeam(owner, `Garden ${TOKEN}`);
    for (const id of [leadId, readerId]) team = await addTeamMember(owner, team, id);
    const project = await createProject(owner, { name: `Garden plan ${TOKEN}`, teamIds: [team.id], ownerUserId: leadId });
    return withApi(lead, (leadApi) =>
      withApi(reader, async (readerApi) => {
        const channel = await openRoom(leadApi, { kind: "team", teamId: team.id, name: `Channel ${SECRET}` });
        const discussion = await openRoom(leadApi, { kind: "project", projectId: project.id });
        const rootId = await post(readerApi, channel.id, `${SECRET}: the beds need water.`);
        const replyId = await post(leadApi, channel.id, `${SECRET}: I will look at it.`, rootId);
        await post(leadApi, discussion.id, `${SECRET}: the plan is online.`);
        const read = await leadApi.post(`${ROOMS_API}/${channel.id}/read`, { headers: commandHeaders(), data: { messageId: rootId } });
        expect(read.status(), await read.text()).toBe(200);
        const helper = await invite(owner, "staff", "Hadi Helper");
        await addTeamMember(owner, team, await withApi(helper, userIdOf));
        const mentionId = await withApi(helper, (api) => mention(api, channel.id, `${SECRET}: please look here.`, readerId));
        for (const api of [leadApi, readerApi]) {
          expect((await api.put(`/api/v1/messages/${rootId}/save`, { headers: commandHeaders() })).status()).toBe(200);
        }
        const audience = async () =>
          ((await (await leadApi.get(`/api/v1/projects/${project.id}/task-audience?sourceMessageId=${rootId}`)).json()) as TaskAudienceResponse).audienceRevision;
        const audienceRevision = await audience();
        const taskTitle = `Water the beds ${TOKEN}`;
        const made = await leadApi.post(`/api/v1/projects/${project.id}/tasks`, {
          headers: commandHeaders(),
          data: { title: taskTitle, assigneeUserId: readerId, sourceMessageId: rootId, audienceRevision },
        });
        expect(made.status(), await made.text()).toBe(201);
        const taskId = ((await made.json()) as { task: { id: string } }).task.id;
        const plainTaskId = await assignTask(leadApi, project.id, `Buy seeds ${TOKEN}`, readerId);
        // An update in the Inbox that is no message.
        await mentionOnTask(leadApi, plainTaskId, readerId);
        return {
          lead, reader, teamId: team.id, projectId: project.id, channel, discussionId: discussion.id,
          rootId, replyId, mentionId, taskId, taskTitle, plainTaskId, audienceRevision,
        };
      }),
    );
  });
  answersBefore = await withApi(fixture.reader, (api) => readEverything(api));
  stored = messageRows();
  for (const [table, rows] of Object.entries(stored)) expect(rows.length, table).toBeGreaterThan(0);
});

// ---------------------------------------------------------------- requests

interface FeatureRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  data?: unknown;
  /** Its answer while the feature is on. */
  on: number;
}

/**
 * A request for each operation of Messages, with real ids of a member and a
 * body that the feature takes: it can be refused only because the feature is
 * off. In an order in which all of them succeed one after another.
 */
function featureRequests(): Record<string, FeatureRequest> {
  const { channel, teamId, rootId, replyId, mentionId, taskId, projectId, audienceRevision } = fixture;
  const room = `${ROOMS_API}/${channel.id}`;
  return {
    listConversations: { method: "GET", url: ROOMS_API, on: 200 },
    openConversation: { method: "POST", url: ROOMS_API, data: { kind: "team", teamId, name: `Second ${SECRET}` }, on: 201 },
    getConversation: { method: "GET", url: room, on: 200 },
    listMessages: { method: "GET", url: `${room}/messages`, on: 200 },
    sendMessage: { method: "POST", url: `${room}/messages`, data: { text: `${SECRET}: later.` }, on: 201 },
    markConversationRead: { method: "POST", url: `${room}/read`, data: { messageId: mentionId }, on: 200 },
    markThreadRead: { method: "POST", url: `/api/v1/messages/${rootId}/read`, data: { messageId: replyId }, on: 200 },
    setThreadSubscription: { method: "POST", url: `/api/v1/messages/${mentionId}/subscription`, data: { choice: "follow", expectedVersion: 0 }, on: 200 },
    listSavedMessages: { method: "GET", url: "/api/v1/messages/saved", on: 200 },
    saveMessage: { method: "PUT", url: `/api/v1/messages/${mentionId}/save`, on: 200 },
    removeMessageSave: { method: "DELETE", url: `/api/v1/messages/${mentionId}/save`, on: 200 },
    getTaskAudience: { method: "GET", url: `/api/v1/projects/${projectId}/task-audience?sourceMessageId=${rootId}`, on: 200 },
    getTaskSource: { method: "GET", url: `/api/v1/tasks/${taskId}/source`, on: 200 },
    createTask: {
      method: "POST",
      url: `/api/v1/projects/${projectId}/tasks`,
      data: { title: `Linked later ${TOKEN}`, sourceMessageId: rootId, audienceRevision },
      on: 201,
    },
    search: { method: "GET", url: `/api/v1/search?type=message&q=${SECRET}`, on: 200 },
    renameConversation: { method: "PATCH", url: room, data: { name: `Renamed ${SECRET}`, expectedVersion: channel.version }, on: 200 },
    archiveConversation: { method: "POST", url: `${room}/archive`, data: { expectedVersion: channel.version + 1 }, on: 200 },
  };
}

function send(api: APIRequestContext, { method, url, data }: Omit<FeatureRequest, "on">): Promise<APIResponse> {
  return api.fetch(url, { method, headers: { ...commandHeaders(), Origin: ORIGIN }, data });
}

/** An answer without its request id: what tells two refusals apart. */
async function refusal(response: APIResponse) {
  const { requestId, ...body } = (await response.json()) as { requestId: string };
  expect(requestId).toBeTruthy();
  return { status: response.status(), type: response.headers()["content-type"], cache: response.headers()["cache-control"], body };
}

test("the requests below name every operation of Messages in the API document", () => {
  interface Operation {
    operationId: string;
    tags: string[];
    description?: string;
  }
  const document = JSON.parse(readFileSync(path.join(REPO_ROOT, "docs", "openapi.json"), "utf8")) as { paths: Record<string, Record<string, Operation>> };
  const named = Object.values(document.paths)
    .flatMap((operations) => Object.values(operations))
    // By tag, and outside it by the sentence that names the switch: "`404` while the feature is off".
    .filter(({ tags, description }) => tags.includes("Messages") || (description ?? "").includes("while the feature is off"))
    .map(({ operationId }) => operationId)
    .filter((id) => id !== "getConversationCapabilities");
  expect(Object.keys(featureRequests()).sort()).toEqual(named.sort());
});

// -------------------------------------------------------------------- off

test("off: capabilities say so, every other operation is an unknown route, and no row changes", async () => {
  await serve("");
  const apis = await Promise.all([fixture.lead, fixture.reader, OWNER_PERSONA].map(openApiHere));
  try {
    const before = rowsOf();
    for (const api of apis) {
      const capabilities = await api.get(`${ROOMS_API}/capabilities`);
      expect(capabilities.status()).toBe(200);
      expect(await capabilities.json()).toEqual({ ok: true, rooms: false, dms: false, saves: false, taskLinking: false, messageSearch: false });
      const unknown = await refusal(await api.get(`/api/v1/no-such-route`));
      expect(unknown.status).toBe(404);
      const tasks = `/api/v1/projects/${fixture.projectId}/tasks`;
      const requests: Record<string, Omit<FeatureRequest, "on">> = {
        ...featureRequests(),
        openDiscussion: { method: "POST", url: ROOMS_API, data: { kind: "project", projectId: fixture.projectId } },
        openDirect: { method: "POST", url: ROOMS_API, data: { kind: "dm", userId: "someone" } },
        listDirect: { method: "GET", url: "/api/v1/direct-messages" },
        // Either one of the pair is enough.
        createTaskSourceOnly: { method: "POST", url: tasks, data: { title: "Half", sourceMessageId: fixture.rootId } },
        createTaskAudienceOnly: { method: "POST", url: tasks, data: { title: "Half", audienceRevision: fixture.audienceRevision } },
      };
      for (const [name, request] of Object.entries(requests)) expect(await refusal(await send(api, request)), name).toEqual(unknown);
    }
    const after = rowsOf();
    // A session may note its last use.
    expect({ ...after, session: null }).toEqual({ ...before, session: null });
  } finally {
    await Promise.all(apis.map((api) => api.dispose()));
  }
});

test("off: the Inbox counts and marks only what is no message", async () => {
  await withApiHere(fixture.reader, async (api) => {
    const kinds: Record<string, string[]> = {};
    for (const tab of ["action", "updates"]) {
      const { items } = (await (await api.get(`/api/v1/inbox?tab=${tab}&limit=100`)).json()) as { items: { kind: string }[] };
      kinds[tab] = items.map(({ kind }) => kind).sort();
    }
    expect(kinds).toEqual({ action: ["task_assigned", "task_assigned"], updates: ["mentioned"] });
    const count = async () => (await (await api.get(`/api/v1/inbox/unread-count`)).json()) as unknown;
    expect(await count()).toEqual({ ok: true, unreadCount: 3, byTab: { action: 2, updates: 1 } });
    const filtered = await api.get(`/api/v1/inbox?tab=updates&filter=messages`);
    expect(((await filtered.json()) as { items: unknown[] }).items).toEqual([]);
  });
});

interface ApiTraffic {
  /** Path and query of every request, answered or not. */
  requests: string[];
  /** Requests still on their way; `settle` waits for none. */
  open: Set<Request>;
  answers: { url: string; status: number; body: Promise<{ text: string } | { unread: string }> }[];
  /** Requests that ended without an answer. The test aborts none, so each one is a failure. */
  failed: string[];
}

function recordTraffic(page: Page): ApiTraffic {
  const traffic: ApiTraffic = { requests: [], open: new Set(), answers: [], failed: [] };
  const apiUrl = (address: string) => {
    const { pathname, search } = new URL(address);
    return pathname.startsWith("/api/v1/") ? pathname + search : null;
  };
  page.on("request", (request) => {
    const url = apiUrl(request.url());
    if (url === null) return;
    traffic.requests.push(url);
    traffic.open.add(request);
  });
  page.on("response", (response) => {
    const url = apiUrl(response.url());
    if (url === null) return;
    const body = response.text().then(
      (text) => ({ text }),
      (error: unknown) => ({ unread: String(error) }),
    );
    traffic.answers.push({ url, status: response.status(), body });
  });
  page.on("requestfinished", (request) => void traffic.open.delete(request));
  page.on("requestfailed", (request) => {
    if (!traffic.open.delete(request)) return;
    traffic.failed.push(`${apiUrl(request.url())}: ${request.failure()?.errorText ?? "failed"}`);
  });
  return traffic;
}

/** Before the page is left: every API request answered and every answer read, so the next load gives none up. */
async function settle(traffic: ApiTraffic, name: string): Promise<void> {
  await expect.poll(() => [...traffic.open].map((request) => request.url()), { message: `${name}: requests on their way` }).toEqual([]);
  const unread = (await Promise.all(traffic.answers.map(async ({ url, body }) => ({ url, read: await body }))))
    .flatMap(({ url, read }) => ("unread" in read ? [`${url}: ${read.unread}`] : []));
  expect(unread, `${name}: answers that could not be read`).toEqual([]);
  expect(traffic.failed, `${name}: requests without an answer`).toEqual([]);
}

/** A request that only a feature of Messages has a reason to send (`HM-R5`). */
const FEATURE_REQUEST = /\/conversations(?!\/capabilities)|\/messages\/|\/direct-messages|\/task-audience|\/source(?:\?|$)|[?&](type=message|filter=messages)\b/;
/** The name of a way into Messages, also with a count behind it. */
const FEATURE_ENTRY = /^(messages?|saved|discussion|(start|open) (discussion|source)|new channel|(new )?direct messages?|create task from message|record decision)\b/i;
const FEATURE_PARTS = [
  'a[href^="/app/messages"]', "[data-task-source]", "[data-saved-section]", "[data-overview-section=conversations]", "[data-team-section=channels]",
  "[data-search-tab=message]",
].join(", ");

/** The whole page, with its navigation and whatever lies over it: no way into Messages, no text of it and no failure. */
async function expectNoMessages(page: Page, name: string): Promise<void> {
  await expect(page.locator("body"), name).not.toContainText(SECRET);
  await expect(page.locator(FEATURE_PARTS), name).toHaveCount(0);
  for (const role of ["link", "button", "tab", "menuitem", "option"] as const) {
    await expect(page.getByRole(role, { name: FEATURE_ENTRY }), `${name}: ${role}`).toHaveCount(0);
  }
  await expect(page.getByRole("alert"), name).toHaveCount(0);
  await expect(page.getByText(/could not/i), name).toHaveCount(0);
}

test("off: the screens around Messages show their own content, no error and nothing of a message", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = collectUnexpectedPageErrors(page);
  const traffic = recordTraffic(page);
  const { requests, answers } = traffic;
  const { taskId, taskTitle, projectId, teamId, channel, discussionId, rootId, replyId, mentionId } = fixture;
  const screens: readonly [name: string, path: string, ready: string, text: string][] = [
    ["off-overview", "/app", "[data-overview-section=my-next-work][data-section-state=ready]", taskTitle],
    ["off-my-work", "/app/work", "[data-my-work-state=ready]", taskTitle],
    ["off-task", `/app/tasks/${taskId}`, "[data-task-state=ready]", taskTitle],
    ["off-search", `/app/search?q=${TOKEN}&type=message`, "main[data-search-state=results]", taskTitle],
    ["off-team", `/app/teams/${teamId}`, "[data-team-workspace-state=ready]", `Garden ${TOKEN}`],
    ["off-inbox", "/app/inbox?tab=updates&filter=messages", "[data-inbox-list-state=ready]", `Buy seeds ${TOKEN}`],
    ["off-project", `/app/projects/${projectId}`, "main[data-project-state=ready]", `Garden plan ${TOKEN}`],
  ];
  for (const persona of [fixture.reader, fixture.lead]) {
    await page.context().clearCookies();
    await signInHere(page.context().request, persona);
    for (const [name, appPath, ready, text] of screens) {
      // The alert of the plain task is the reader's.
      if (persona === fixture.lead && ["off-inbox", "off-overview", "off-my-work"].includes(name)) continue;
      await page.setViewportSize(TABS);
      await settle(traffic, name);
      const known = capabilitiesAnswer(page);
      await page.goto(ORIGIN + appPath);
      await shown(page, known);
      const main = page.locator("main");
      for (const viewport of GATE_VIEWPORTS) {
        await page.setViewportSize(viewport);
        await expect(page.locator(ready).first(), name).toBeVisible();
        // No section of Overview still loads, then every answer of the screen is in and read.
        await expect(page.locator("[data-section-state=loading]"), name).toHaveCount(0);
        await settle(traffic, name);
        await expect(main, name).toContainText(text);
        await expectNoMessages(page, name);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), name).toBeLessThanOrEqual(0);
        if (persona !== fixture.reader) continue;
        await saveUiGateSnapshot(page, GATE_GROUP, name);
        if (EVIDENCE_DIR) await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage: true });
      }
    }
    // The palette is the one place that lists rooms beside projects. Off, it asks for none and offers nothing of
    // Messages; the project just opened shows once the palette's own read of the projects has arrived.
    await page.keyboard.press("Control+k");
    const shortcuts = page.getByRole("dialog", { name: "Shortcuts" });
    await expect(shortcuts.locator(`[data-shortcut="recent-project-${projectId}"]`), "palette").toBeVisible();
    await settle(traffic, "palette");
    await expectNoMessages(page, "palette");
    await page.keyboard.press("Escape");
    await expect(shortcuts).toHaveCount(0);
    // Links kept from before.
    for (const old of ["/app/messages", `/app/messages/${channel.id}?thread=${rootId}&at=${replyId}`, "/app/messages/saved"]) {
      await settle(traffic, old);
      const known = capabilitiesAnswer(page);
      await page.goto(ORIGIN + old);
      await shown(page, known);
      await expect(page.locator("main"), old).toHaveText("This page is not available.");
      await settle(traffic, old);
      await expectNoMessages(page, old);
    }
  }
  await settle(traffic, "the last screen");
  expect(requests.filter((url) => FEATURE_REQUEST.test(url))).toEqual([]);
  expect(answers.filter(({ status }) => status >= 400).map(({ url, status }) => `${status} ${url}`)).toEqual([]);
  expect(answers.length).toBeGreaterThan(20);
  for (const { url, body } of answers) {
    const read = await body;
    const text = "text" in read ? read.text : "";
    for (const secret of [SECRET, channel.id, discussionId, rootId, replyId, mentionId]) expect(text.includes(secret), url).toBe(false);
  }
  expect(errors).toEqual([]);
});

test("off: people go on working, and nothing of Messages is touched", async () => {
  await withApiHere(fixture.reader, async (api) => {
    const readAll = await api.post(`/api/v1/inbox/read-all`, { headers: { ...commandHeaders(), Origin: ORIGIN } });
    expect(readAll.status(), await readAll.text()).toBe(200);
    const plain = await api.post(`/api/v1/projects/${fixture.projectId}/tasks`, {
      headers: { ...commandHeaders(), Origin: ORIGIN },
      data: { title: `Made while off ${TOKEN}` },
    });
    expect(plain.status(), await plain.text()).toBe(201);
  });
  expect(messageRows()).toEqual(stored);
  await stopServer();
});

// ----------------------------------------------------------------- on again

test("on again: every room, message, save, alert and link is there, and every operation works", async ({ page }) => {
  await serve(CONVERSATION_FLAGS.join(","));
  await withApiHere(fixture.reader, async (api) => {
    const now = await readEverything(api);
    // The alerts of messages are still unread; the others were read meanwhile.
    const counts = "/api/v1/inbox/unread-count";
    const messages = (stored.notification as string[]).map((row) => JSON.parse(row) as { recipient_user_id: string; read_at: string | null });
    const readerId = await userIdOf(api);
    const unread = messages.filter((row) => row.recipient_user_id === readerId && row.read_at === null).length;
    expect(unread).toBeGreaterThan(0);
    expect(now[counts]).toEqual({ ok: true, unreadCount: unread, byTab: { action: 0, updates: unread } });
    expect({ ...now, [counts]: null }).toEqual({ ...answersBefore, [counts]: null });
  });
  expect(messageRows()).toEqual(stored);

  await page.setViewportSize(TABS);
  await signInHere(page.context().request, fixture.reader);
  await page.goto(`${ORIGIN}/app/tasks/${fixture.taskId}`);
  await page.getByRole("link", { name: "Open source" }).click();
  await expect(page.locator(`[data-message-id="${fixture.rootId}"]`).first()).toContainText(SECRET);

  // The very requests that were unknown routes a moment ago.
  await withApiHere(fixture.lead, async (api) => {
    for (const [name, request] of Object.entries(featureRequests())) {
      const response = await send(api, request);
      expect(response.status(), `${name}: ${await response.text()}`).toBe(request.on);
    }
  });
  await stopServer();
});
