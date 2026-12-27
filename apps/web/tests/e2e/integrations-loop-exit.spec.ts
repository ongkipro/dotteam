import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { activityListResponseSchema, type ActivityItem } from "@dotteam/shared/contracts/activity";
import {
  createGithubMappingResponseSchema,
  createPersonalAccessTokenResponseSchema,
  githubMappingListResponseSchema,
  personalAccessTokenListResponseSchema,
  type DryRunResponse,
  type GithubMapping,
  type PersonalAccessToken,
} from "@dotteam/shared/contracts/integrations";
import type { TaskCommandResponse, TaskDetailResponse, TaskListResponse } from "@dotteam/shared/contracts/tasks";
import { expect, test, type APIRequestContext, type APIResponse, type Locator, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, REPO_ROOT, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import {
  callTool,
  connectMcp,
  createIntegrationsLoopCast,
  createToken,
  deliverMergedPull,
  dotteam,
  jsonOf,
  MCP_REVISION,
  storedRows,
  wrongSecret,
  type IntegrationsLoopCast,
  type McpPair,
  type PullRequestDelivery,
} from "./integrations-loop-exit-fixture";
import {
  commandHeaders,
  DESKTOP,
  directoryRow,
  documentContains,
  GATE_VIEWPORTS,
  memberRow,
  NOT_AVAILABLE,
  openMemberAction,
  openMembersPage,
  settle,
  shortId,
  signIn,
} from "./member-admin-fixture";
import { transitionTask } from "./task-detail-fixture";

// TASK-133: the Batch 05 exit scenario (AC-11), one serial run on two teams
// and projects of its own, with no mocked route:
//
//  1. the owner creates an access token for the assignee on Integrations; it
//     shows once, its row shows prefix and scopes; the owner maps a repository;
//  2. `dotteam` reads the tasks with it; a dry run writes nothing, the real
//     start commits, its replay and a stale version change nothing;
//  3. a 2026-07-28 MCP client over `dotteam mcp serve --stdio` and over `/mcp`
//     lists the tools of the scopes, reads that task and comments once;
//  4. a signed GitHub delivery attaches a merged pull request as a candidate:
//     no transport can submit the task on it;
//  5. no token accepts it, the Director's neither; the Director accepts it in
//     the task sheet and the refused submit now works;
//  6. Activity shows web, CLI, MCP and GitHub with their actors and a redacted
//     drawer; the Director sees only their projects, Staff no such page;
//  7. a revoked token and the token of a suspended member fail on the very next
//     CLI and MCP call.
//
// `gate:integrations-loop` gates the snapshots in
// `design/compare/ui-gate/integrations-loop`; with
// `INTEGRATIONS_LOOP_EVIDENCE_DIR` set (relative to the repository root) the
// PNGs are written there too. Tokens and the webhook secret are on screen only
// in the one-time dialogs, which are never captured, so traces, videos and
// failure screenshots are off.

test.use({ trace: "off", video: "off", screenshot: "off" });
test.describe.configure({ mode: "serial", timeout: 180_000 });

const GATE_GROUP = "integrations-loop";
const EVIDENCE_DIR = process.env.INTEGRATIONS_LOOP_EVIDENCE_DIR
  ? path.resolve(REPO_ROOT, process.env.INTEGRATIONS_LOOP_EVIDENCE_DIR)
  : null;
const INTEGRATIONS_PAGE = "/app/settings/integrations";
const ACTIVITY_PAGE = "/app/settings/activity";
const TOKENS_API = "/api/v1/integrations/tokens";
const MAPPINGS_API = "/api/v1/integrations/github-mappings";
const ACTIVITY_API = "/api/v1/activity";
const CANDIDATE = "Candidate evidence — human review required";

const RUN = shortId();
const TOKEN_LABEL = `Pricing assistant ${RUN}`;
const DIRECTOR_TOKEN_LABEL = `Director assistant ${RUN}`;
const LEAVER_TOKEN_LABEL = `Leaver laptop ${RUN}`;
const TASK_TITLE = `Publish the pricing page ${RUN}`;
const HIDDEN_TASK_TITLE = `Reconcile the invoices ${RUN}`;
const COMMENT_BODY = `Private note ${RUN}: the price table waits for legal.`;
const REPO = `synthetic-org/launch-site-${RUN}`;
const HIDDEN_REPO = `synthetic-org/billing-${RUN}`;

/** `tasks:read` and `tasks:write` for a Staff member (assigning needs a leader), and the one tool every token has. */
const TOOLS_OF_TASK_SCOPES = [
  "add_task_evidence",
  "comment_on_task",
  "create_task",
  "get_my_priorities",
  "get_task",
  "get_workspace_context",
  "list_blockers",
  "list_project_people",
  "list_task_comments",
  "list_tasks",
  "raise_blocker",
  "start_task",
  "submit_for_review",
  "update_blocker",
  "update_task",
];

let cast: IntegrationsLoopCast;
let mcp: McpPair;
let leaverMcp: McpPair | undefined;

/** What the scenario created, filled step by step. `token` and `webhookSecret` are secrets: never print them. */
const loop = { token: "", tokenId: "", tokenPrefix: "", directorToken: "", taskId: "", webhookUrl: "", webhookSecret: "", evidenceId: "" };
const secrets: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  cast = await createIntegrationsLoopCast();
  loop.taskId = await createTask(cast.director, cast.project.id, TASK_TITLE, cast.staffId);
  await transitionTask(cast.director, loop.taskId, "ready");
  await createTask(cast.owner, cast.hiddenProject.id, HIDDEN_TASK_TITLE);
});

test.afterAll(async () => {
  await mcp?.close();
  await leaverMcp?.close();
  await cast?.dispose();
});

async function createTask(api: APIRequestContext, projectId: string, title: string, assigneeUserId?: string): Promise<string> {
  const response = await api.post(`/api/v1/projects/${encodeURIComponent(projectId)}/tasks`, {
    headers: commandHeaders(),
    data: { title, priority: 1, assigneeUserId },
  });
  expect(response.status(), `task ${title}`).toBe(201);
  return ((await response.json()) as TaskCommandResponse).task.id;
}

async function readTask(): Promise<TaskDetailResponse["task"]> {
  const response = await cast.staff.get(`/api/v1/tasks/${encodeURIComponent(loop.taskId)}`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as TaskDetailResponse).task;
}

/** Fails when `text` holds one of `values`; the message names no value. */
function expectWithout(text: string, values: readonly string[], where: string): void {
  expect(values.some((value) => text.includes(value)), `private text in ${where}`).toBe(false);
}

/** What no list, drawer or refusal may carry: every secret, the prefix of the story's token and the comment. */
const privateValues = (): string[] => [...secrets, loop.tokenPrefix, COMMENT_BODY];

async function listTokens(): Promise<PersonalAccessToken[]> {
  const response = await cast.owner.get(`${TOKENS_API}?limit=100`);
  expect(response.status()).toBe(200);
  const text = await response.text();
  expectWithout(text, secrets, "the token list");
  return personalAccessTokenListResponseSchema.parse(JSON.parse(text)).items;
}

async function listActivity(api: APIRequestContext, query = ""): Promise<ActivityItem[]> {
  const response = await api.get(`${ACTIVITY_API}?limit=100${query}`);
  expect(response.status()).toBe(200);
  const text = await response.text();
  expectWithout(text, privateValues(), "the activity list");
  return activityListResponseSchema.parse(JSON.parse(text)).items;
}

async function listMappings(api: APIRequestContext): Promise<GithubMapping[]> {
  const response = await api.get(`${MAPPINGS_API}?limit=100`);
  expect(response.status()).toBe(200);
  const text = await response.text();
  expectWithout(text, privateValues(), "the mapping list");
  return githubMappingListResponseSchema.parse(JSON.parse(text)).items;
}

const REQUEST_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The whole `403` envelope and nothing beside it, so no record, name or count of what the caller may not see. */
async function expectForbidden(response: APIResponse, where: string): Promise<void> {
  expect(response.status(), where).toBe(403);
  const text = await response.text();
  expectWithout(text, [...privateValues(), REPO, HIDDEN_REPO, TOKEN_LABEL, TASK_TITLE], `the refusal of ${where}`);
  const requestId = response.headers()["x-request-id"];
  expect(requestId, where).toMatch(REQUEST_ID);
  expect(JSON.parse(text), where).toEqual({
    ok: false,
    error: "FORBIDDEN",
    message: "You do not have access to this action.",
    requestId,
  });
}

/** Signs in on a clean browser context and opens `address` at the desktop width. */
async function open(page: Page, persona: Persona, address: string): Promise<void> {
  await page.context().clearCookies();
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), persona);
  await page.goto(address);
}

/** Gate snapshot at the three gate widths, and PNGs with the evidence directory set. */
async function snapshot(page: Page, name: string, options: { overlay?: boolean; frame?: () => Promise<void> } = {}): Promise<void> {
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await settle(page);
    await options.frame?.();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${name} fits ${viewport.width} px`,
    ).toBeLessThanOrEqual(0);
    for (const secret of secrets) expect(await documentContains(page, secret), `${name}: a secret on screen`).toBe(false);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `integrations-loop-${name}-${viewport.width}.png`), {
        fullPage: options.overlay !== true,
      });
    }
  }
  await page.setViewportSize(DESKTOP);
}

const tokenRow = (page: Page, label: string): Locator =>
  page.getByRole("table", { name: "Access tokens" }).getByRole("row").filter({ hasText: label });

/** The dialog value a person copies; the dialog is closed again before anything else can fail. */
async function takeOneTimeValue(page: Page, dialog: Locator, slot: string): Promise<string> {
  const value = (await dialog.locator(`[data-slot=${slot}] [role=textbox]`).textContent()) ?? "";
  secrets.push(value);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
  return value;
}

/** The error of a call that must fail before any tool runs, and all its text: message and data. */
async function rejectionOf(client: McpPair["http"], name: string, args: Record<string, unknown>) {
  try {
    await client.callTool({ name, arguments: args });
  } catch (error) {
    const { message, code, data } = error as Error & { code?: unknown; data?: unknown };
    return { code, data, all: `${message}\n${JSON.stringify(data)}` };
  }
  throw new Error(`${name} was answered`);
}

/**
 * Call it directly after the answer that ended the access. A read on both open
 * connections and in the CLI goes out at once, before any slower work, so a
 * short-lived cache of the token would still answer it. The writes follow and
 * must leave no row.
 */
async function expectAccessEnded(token: string, clients: McpPair): Promise<void> {
  const hidden = [...privateValues(), token.slice(0, loop.tokenPrefix.length)];
  const expectRefused = async (tool: string, args: Record<string, unknown>, command: string[]): Promise<void> => {
    const [http, stdio, cli] = await Promise.all([
      rejectionOf(clients.http, tool, args),
      rejectionOf(clients.stdio, tool, args),
      dotteam(token, ...command),
    ]);
    const { status, text } = http.data as { status: number; text: string };
    expect(status, `${tool} over /mcp`).toBe(401);
    expect(JSON.parse(text)).toMatchObject({ ok: false, error: "AUTH_REQUIRED" });
    expectWithout(`${text}\n${http.all}`, hidden, `the /mcp answer to ${tool}`);
    expect(stdio, `${tool} over stdio`).toMatchObject({ code: -32603, data: { error: "AUTH_REQUIRED", status: 401 } });
    expectWithout(stdio.all, hidden, `the stdio answer to ${tool}`);
    expect({ code: cli.code, stdout: cli.stdout }, command[0]).toEqual({ code: 3, stdout: "" });
    expect(cli.stderr).toContain("[AUTH_REQUIRED, request ");
    expectWithout(cli.stderr, hidden, `stderr of ${command[0]}`);
  };
  await expectRefused("get_workspace_context", {}, ["whoami"]);
  const before = await storedRows();
  const text = `After the end ${RUN}`;
  await expectRefused(
    "comment_on_task",
    { taskId: loop.taskId, body: text, idempotencyKey: randomUUID() },
    ["task", "create", "--project", cast.project.id, "--title", text],
  );
  expect(await storedRows()).toEqual(before);
}

/** The access still works on every agent transport; called right before the command that ends it. */
async function expectAccess(token: string, clients: McpPair): Promise<void> {
  expect((await dotteam(token, "whoami")).code).toBe(0);
  for (const client of [clients.stdio, clients.http]) {
    expect(await callTool(client, "get_task", { taskId: loop.taskId })).toMatchObject({ refused: false });
  }
}

test("1. the owner creates a token that shows once and maps a repository", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await open(page, OWNER_PERSONA, INTEGRATIONS_PAGE);

  await page.getByRole("button", { name: "Create token" }).click();
  const create = page.locator("[data-integration-dialog=create-token]");
  await create.getByRole("combobox", { name: "Member" }).click();
  await page.getByRole("option", { name: cast.staffPersona.name }).click();
  await create.getByLabel("Label").fill(TOKEN_LABEL);
  await create.getByRole("radio", { name: /^CLI and MCP\b/ }).check();
  await create.getByRole("checkbox", { name: /tasks:read/ }).check();
  await create.getByRole("checkbox", { name: /tasks:write/ }).check();
  const created = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname === TOKENS_API,
  );
  await create.getByRole("button", { name: "Create token" }).click();
  const answer = await created;
  expect(answer.status()).toBe(201);
  const { token, personalAccessToken } = createPersonalAccessTokenResponseSchema.parse(await answer.json());
  loop.token = await takeOneTimeValue(page, create, "one-time-token");
  expect(loop.token === token, "the dialog showed the created token").toBe(true);
  loop.tokenId = personalAccessToken.id;
  loop.tokenPrefix = token.slice(0, 12);

  // Gone from the page, also after a reload; the row keeps the prefix and the scopes.
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    const row = tokenRow(page, TOKEN_LABEL);
    await expect(row.locator("code")).toHaveText(loop.tokenPrefix);
    await expect(row.getByRole("listitem")).toHaveText(["tasks:read", "tasks:write"]);
    await expect(row).toContainText(cast.staffPersona.name);
    await expect(row.locator("[data-token-status=active]")).toHaveText("Active");
    expect(await documentContains(page, loop.token), "the token after Done").toBe(false);
  }
  expect((await listTokens()).find(({ id }) => id === loop.tokenId)).toEqual(personalAccessToken);

  await page.getByRole("button", { name: "Map repository" }).click();
  const map = page.locator("[data-integration-dialog=create-mapping]");
  await map.getByRole("textbox", { name: "Repository" }).fill(REPO);
  await map.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("option", { name: cast.project.name }).click();
  const mapped = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname === MAPPINGS_API,
  );
  await map.getByRole("button", { name: "Map repository" }).click();
  const mapping = await mapped;
  expect(mapping.status()).toBe(201);
  loop.webhookUrl = createGithubMappingResponseSchema.parse(await mapping.json()).webhookUrl;
  loop.webhookSecret = await takeOneTimeValue(page, map, "one-time-webhook-secret");
  await expect(page.getByRole("cell", { name: REPO, exact: true })).toBeVisible();
  expect(await documentContains(page, loop.webhookSecret), "the webhook secret after Done").toBe(false);
  expect(errors).toEqual([]);
});

test("2. the CLI reads the tasks, dry-runs without a write, starts the task once and replays it", async () => {
  const listed = jsonOf<TaskListResponse>(await dotteam(loop.token, "task", "list", "--project", cast.project.id, "--json"));
  const task = await readTask();
  expect(listed.items.map(({ id, title, status, version }) => ({ id, title, status, version }))).toEqual([
    { id: loop.taskId, title: TASK_TITLE, status: "ready", version: task.version },
  ]);

  const start = ["task", "start", loop.taskId, "--expected-version", String(task.version), "--json"];
  const once = [...start, "--idempotency-key", `loop-start-${RUN}`];
  const before = await storedRows();
  expect(jsonOf<DryRunResponse>(await dotteam(loop.token, ...once, "--dry-run"))).toMatchObject({
    ok: true,
    dryRun: true,
    wouldWrite: {
      action: "task.transitioned",
      resourceType: "task",
      resourceId: loop.taskId,
      changes: expect.arrayContaining([{ field: "status", value: "in_progress" }]),
    },
    expectedVersion: task.version,
    currentVersion: task.version,
  });
  expect(await storedRows(), "a dry run").toEqual(before);
  expect(await readTask()).toEqual(task);

  // The dry run left no receipt, so the same key commits now.
  const started = await dotteam(loop.token, ...once);
  expect(jsonOf<TaskCommandResponse>(started)).toMatchObject({
    version: task.version + 1,
    task: { id: loop.taskId, status: "in_progress", version: task.version + 1 },
  });
  const after = await storedRows();
  expect(after).toMatchObject({
    task: before.task,
    taskVersions: before.taskVersions! + 1,
    audit_event: before.audit_event! + 1,
    mutation_receipt: before.mutation_receipt! + 1,
  });

  expect(await dotteam(loop.token, ...once), "a replay").toEqual(started);
  const stale = await dotteam(loop.token, ...start);
  expect({ code: stale.code, stdout: stale.stdout }).toEqual({ code: 4, stdout: "" });
  expect(stale.stderr).toContain("[VERSION_CONFLICT, request ");
  expect(await storedRows(), "a replay and a stale version").toEqual(after);
  expect(await readTask()).toMatchObject({ status: "in_progress", version: task.version + 1 });
});

test("3. a 2026-07-28 MCP client lists the tools of the scopes and calls them over stdio and /mcp", async () => {
  mcp = await connectMcp(loop.token);
  const task = await readTask();
  for (const [over, client] of [["stdio", mcp.stdio], ["/mcp", mcp.http]] as const) {
    expect(client.getNegotiatedProtocolVersion(), over).toBe(MCP_REVISION);
    expect(client.getServerVersion(), over).toMatchObject({ name: "dotteam" });
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name).sort(), over).toEqual(TOOLS_OF_TASK_SCOPES);
    expect(await callTool(client, "get_task", { taskId: loop.taskId }), over).toMatchObject({
      refused: false,
      body: { ok: true, task: { id: loop.taskId, status: "in_progress", version: task.version } },
    });
    // A tool outside the scopes is refused, not only hidden.
    expect(await callTool(client, "list_projects", {}), over).toMatchObject({ refused: true, body: { error: "FORBIDDEN" } });
  }

  // One comment, sent over stdio and repeated over HTTP.
  const comment = { taskId: loop.taskId, body: COMMENT_BODY, idempotencyKey: `loop-comment-${RUN}` };
  const before = await storedRows();
  const sent = await callTool(mcp.stdio, "comment_on_task", comment);
  expect(sent).toMatchObject({ refused: false, body: { ok: true, version: 1 } });
  const after = await storedRows();
  expect(after).toMatchObject({ comment: before.comment! + 1, audit_event: before.audit_event! + 1 });
  expect(await callTool(mcp.http, "comment_on_task", comment), "a replay over /mcp").toEqual(sent);
  expect(await storedRows(), "a replay over /mcp").toEqual(after);

  const comments = await cast.director.get(`/api/v1/tasks/${encodeURIComponent(loop.taskId)}/comments`);
  expect(comments.status()).toBe(200);
  const { items } = (await comments.json()) as { items: { id: string; body: string }[] };
  expect(items.map(({ id, body }) => ({ id, body }))).toEqual([
    { id: (sent.body.comment as { id: string }).id, body: COMMENT_BODY },
  ]);
});

/** The evidence group of the pull request in a task page or sheet. */
const pullRequest = (detail: Locator): Locator => detail.locator(`[data-evidence-source='${REPO}#pr:7']`);

/** Submitting without accepted evidence is refused on the web API, the CLI and both MCP connections, without a write. */
async function expectSubmitRefused(): Promise<void> {
  const { version, status } = await readTask();
  expect(status).toBe("in_progress");
  const before = await storedRows();
  const web = await cast.staff.post(`/api/v1/tasks/${encodeURIComponent(loop.taskId)}/transitions`, {
    headers: commandHeaders(),
    data: { to: "in_review", expectedVersion: version },
  });
  expect(web.status()).toBe(422);
  const refusal = { error: "TRANSITION_REJECTED", reason: "EVIDENCE_REQUIRED" };
  expect(await web.json()).toMatchObject({ ok: false, ...refusal });
  const cli = await dotteam(loop.token, "task", "submit", loop.taskId, "--expected-version", String(version));
  expect({ code: cli.code, stdout: cli.stdout }).toEqual({ code: 2, stdout: "" });
  expect(cli.stderr).toContain("[TRANSITION_REJECTED EVIDENCE_REQUIRED, request ");
  for (const client of [mcp.stdio, mcp.http]) {
    const args = { taskId: loop.taskId, expectedVersion: version, idempotencyKey: randomUUID() };
    expect(await callTool(client, "submit_for_review", args)).toMatchObject({ refused: true, body: refusal });
  }
  expect(await storedRows(), "refused submits").toEqual(before);
}

test("4. a signed delivery attaches a merged pull request as a candidate that submits nothing", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const delivery: PullRequestDelivery = {
    webhookUrl: loop.webhookUrl,
    repo: REPO,
    deliveryId: randomUUID(),
    taskId: loop.taskId,
    number: 7,
  };
  const before = await storedRows();
  const forged = await deliverMergedPull(delivery, wrongSecret());
  expect(forged).toMatchObject({ status: 401, body: { ok: false, error: "AUTH_REQUIRED" } });
  expect(await storedRows(), "a wrong signature").toEqual(before);

  expect(await deliverMergedPull(delivery, loop.webhookSecret)).toEqual({ status: 200, body: { outcome: "attached" } });
  expect(await deliverMergedPull(delivery, loop.webhookSecret)).toEqual({ status: 200, body: { outcome: "duplicate" } });
  expect(await storedRows()).toMatchObject({
    task_evidence: before.task_evidence! + 1,
    task_evidence_provenance: before.task_evidence_provenance! + 1,
    audit_event: before.audit_event! + 1,
    taskVersions: before.taskVersions,
  });
  const { evidence, status } = await readTask();
  expect(status).toBe("in_progress");
  expect(evidence).toMatchObject([
    { version: 1, provenance: { repoFullName: REPO, externalId: "pr:7", sourceActor: "synthetic-dev", sourceState: "merged", accepted: null } },
  ]);
  loop.evidenceId = evidence[0]!.id;

  await open(page, cast.staffPersona, `/app/tasks/${encodeURIComponent(loop.taskId)}`);
  const detail = page.locator("[data-task-detail='page']");
  const row = pullRequest(detail);
  await expect(row.locator("[data-github-state=merged]")).toHaveText("Merged");
  await expect(row.locator("[data-evidence-acceptance=candidate]")).toHaveText(CANDIDATE);
  await expect(row.getByRole("button", { name: /^Accept as evidence/ })).toHaveCount(0);
  const submit = detail.getByRole("group", { name: "Task actions" }).getByRole("button", { name: "Submit for review" });
  await expect(submit).toBeDisabled();
  await expect(detail.locator("[data-task-submit-reason]")).toBeVisible();
  await expectSubmitRefused();
  expect(errors).toEqual([]);
});

test("5. no token accepts the evidence; the Director does, and the same submit works", async ({ page, request }) => {
  const errors = collectUnexpectedPageErrors(page);
  // The Director may accept it in person, so only the transport refuses this token.
  const { token } = await createToken(cast.owner, cast.directorId, DIRECTOR_TOKEN_LABEL, [
    "projects:read",
    "tasks:read",
    "updates:read",
    "reports:read",
    "client:preview",
    "tasks:write",
    "updates:write",
  ]);
  secrets.push(token);
  loop.directorToken = token;
  const acceptPath = `/api/v1/tasks/${encodeURIComponent(loop.taskId)}/evidence/${encodeURIComponent(loop.evidenceId)}/accept`;
  const directorMcp = await connectMcp(token);
  try {
    const before = await storedRows();
    // `request` has no session cookie: the token is the only credential.
    for (const [whose, agentToken] of [["the assignee's token", loop.token], ["the Director's token", token]] as const) {
      const refused = await request.post(`${E2E_ORIGIN}${acceptPath}`, {
        headers: { Authorization: `Bearer ${agentToken}`, "Idempotency-Key": randomUUID() },
        data: { expectedVersion: 1 },
      });
      await expectForbidden(refused, `accepting with ${whose}`);
    }
    const command = await dotteam(token, "task", "accept", loop.taskId);
    expect({ code: command.code, stdout: command.stdout }, "the CLI has no such command").toEqual({ code: 2, stdout: "" });
    expect(command.stderr).toContain("Unknown command.");
    expectWithout(command.stderr, privateValues(), "stderr of an unknown command");
    for (const client of [directorMcp.stdio, directorMcp.http]) {
      const { tools } = await client.listTools();
      expect(tools.filter(({ name }) => name.includes("accept"))).toEqual([]);
      const args = { taskId: loop.taskId, evidenceId: loop.evidenceId, expectedVersion: 1, idempotencyKey: randomUUID() };
      const refused = await callTool(client, "accept_task_evidence", args);
      expect(refused.body.requestId).toMatch(REQUEST_ID);
      expect(refused).toEqual({
        refused: true,
        body: {
          ok: false,
          error: "FORBIDDEN",
          message: "You do not have access to this action.",
          requestId: refused.body.requestId,
        },
      });
      expectWithout(
        JSON.stringify(refused),
        [...privateValues(), token.slice(0, loop.tokenPrefix.length), REPO, TASK_TITLE, String(args.taskId), String(args.evidenceId)],
        "the refusal of accept_task_evidence",
      );
    }
    expect(await storedRows(), "refused acceptances").toEqual(before);
  } finally {
    await directorMcp.close();
  }
  await expectSubmitRefused();

  const sheetPath = `/app/projects/${encodeURIComponent(cast.project.id)}/tasks?task=${encodeURIComponent(loop.taskId)}`;
  await open(page, cast.directorPersona, sheetPath);
  const sheet = page.locator("[data-task-detail-sheet]");
  const row = pullRequest(sheet);
  const showRow = () => row.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(row.locator("[data-evidence-acceptance=candidate]")).toHaveText(CANDIDATE);
  const accept = row.getByRole("button", { name: /^Accept as evidence/ });
  await expect(accept).toBeVisible();
  await snapshot(page, "task-sheet-candidate-director", {
    overlay: true,
    frame: async () => {
      await showRow();
      await expect(accept).toBeInViewport({ ratio: 1 });
    },
  });

  await accept.click();
  const confirm = page.locator("[data-task-dialog=accept-evidence]");
  const accepted = page.waitForResponse((response) => new URL(response.url()).pathname === acceptPath);
  await confirm.getByRole("button", { name: "Accept as evidence" }).click();
  expect((await accepted).status()).toBe(200);
  await expect(confirm).toBeHidden();
  const acceptance = row.locator("[data-evidence-acceptance=accepted]");
  await expect(acceptance).toContainText(cast.directorPersona.name);
  await expect(accept).toHaveCount(0);
  await snapshot(page, "task-sheet-accepted-director", {
    overlay: true,
    frame: async () => {
      await showRow();
      await expect(acceptance).toBeInViewport({ ratio: 1 });
    },
  });

  // Accepting moved nothing by itself; the assignee's refused command now commits.
  const task = await readTask();
  expect(task.status).toBe("in_progress");
  expect(task.evidence[0]?.provenance?.accepted?.by).toEqual({ id: cast.directorId, name: cast.directorPersona.name });
  const submitted = jsonOf<TaskCommandResponse>(
    await dotteam(loop.token, "task", "submit", loop.taskId, "--expected-version", String(task.version), "--json"),
  );
  expect(submitted).toMatchObject({ version: task.version + 1, task: { id: loop.taskId, status: "in_review" } });
  expect((await readTask()).status).toBe("in_review");
  expect(errors).toEqual([]);
});

/** Opens the drawer of one event and requires no secret, token prefix or private text in the page. */
async function openDrawer(page: Page, event: ActivityItem): Promise<Locator> {
  await page.locator(`[data-activity-row="${event.id}"]`).click();
  const drawer = page.locator("[data-activity-drawer]");
  await expect(drawer).toContainText(event.mutationId);
  for (const hidden of privateValues()) {
    expect(await documentContains(page, hidden), "private text in Activity").toBe(false);
  }
  return drawer;
}

async function closeDrawer(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-activity-drawer]")).toHaveCount(0);
}

test("6. Activity names every transport and actor; the Director sees their scope and Staff no page", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const hidden = await cast.owner.post(MAPPINGS_API, {
    headers: commandHeaders(),
    data: { projectId: cast.hiddenProject.id, repoFullName: HIDDEN_REPO },
  });
  expect(hidden.status()).toBe(201);
  secrets.push(createGithubMappingResponseSchema.parse(await hidden.json()).webhookSecret);

  // Exactly these events of the task: no dry run, replay, forged delivery or refusal left one.
  const events = await listActivity(cast.owner);
  const ofTask = events.filter(({ task }) => task?.id === loop.taskId);
  const [director, staff] = [cast.directorPersona.name, cast.staffPersona.name];
  const lines = ofTask.map(({ transport, action, actor }) => `${transport} ${action} ${actor.name}`);
  expect(lines.sort()).toEqual(
    [
      `web task.created ${director}`,
      `web task.transitioned ${director}`,
      `cli task.transitioned ${staff}`,
      `mcp comment.created ${staff}`,
      `github task_evidence.github_attached ${OWNER_PERSONA.name}`,
      `web task_evidence.accepted ${director}`,
      `cli task.transitioned ${staff}`,
    ].sort(),
  );
  const event = (action: string): ActivityItem => {
    const found = ofTask.find((item) => item.action === action);
    if (found === undefined) throw new Error(`no ${action} event`);
    return found;
  };
  const tokenEvent = events.find(({ resource }) => resource.id === loop.tokenId)!;
  expect(tokenEvent).toMatchObject({ action: "personal_access_token.created", transport: "web" });
  const hiddenEvent = events.find(({ task }) => task?.title === HIDDEN_TASK_TITLE)!;
  expect(hiddenEvent.action).toBe("task.created");

  await open(page, OWNER_PERSONA, ACTIVITY_PAGE);
  await expect(page.locator(`[data-activity-row="${event("task_evidence.accepted").id}"]`)).toBeVisible();
  await snapshot(page, "activity-owner");
  // The cast alone nearly fills a page, and events of one second have no fixed order: the oldest may be on the next one.
  await page.getByRole("button", { name: "Load more" }).click();
  for (const item of ofTask) {
    const row = page.locator(`[data-activity-row="${item.id}"]`);
    await expect(row).toHaveAttribute("data-activity-transport", item.transport);
    await expect(row.locator(`[data-transport=${item.transport}]`)).toBeVisible();
    await expect(row).toContainText(item.actor.name);
    await expect(row).toContainText(TASK_TITLE);
  }
  await expect(page.locator(`[data-activity-row="${tokenEvent.id}"]`)).toContainText(TOKEN_LABEL);
  await expect(page.locator(`[data-activity-row="${hiddenEvent.id}"]`)).toContainText(HIDDEN_TASK_TITLE);

  // The comment's text is withheld; the delivery shows its source; the token event only what the row shows.
  const commentDrawer = await openDrawer(page, event("comment.created"));
  await expect(commentDrawer.locator("[data-slot=activity-omitted-note]")).toBeVisible();
  await expect(commentDrawer.locator("[data-slot=activity-changes]")).toHaveCount(0);
  await snapshot(page, "activity-drawer-redacted-owner", { overlay: true });
  await closeDrawer(page);
  const githubDrawer = await openDrawer(page, event("task_evidence.github_attached"));
  await expect(githubDrawer.locator("[data-slot=activity-changes]")).toContainText(REPO);
  await expect(githubDrawer.locator("[data-slot=activity-changes]")).toContainText("synthetic-dev");
  await expect(githubDrawer.locator("[data-slot=github-actor-note]")).toContainText(OWNER_PERSONA.name);
  await snapshot(page, "activity-drawer-github-owner", { overlay: true });
  await closeDrawer(page);
  const tokenDrawer = await openDrawer(page, tokenEvent);
  await expect(tokenDrawer.locator("[data-slot=activity-changes]").getByRole("listitem")).toHaveText(["tasks:read", "tasks:write"]);
  await closeDrawer(page);

  await page.goto(INTEGRATIONS_PAGE);
  await expect(tokenRow(page, TOKEN_LABEL)).toBeVisible();
  await expect(page.getByRole("cell", { name: REPO, exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: HIDDEN_REPO, exact: true })).toBeVisible();
  await snapshot(page, "integrations-owner");

  // The Director: the same task events, nothing of the other project and no token anywhere.
  const directorEvents = await listActivity(cast.director);
  expect(directorEvents.filter(({ task }) => task?.id === loop.taskId)).toEqual(ofTask);
  expect(new Set(directorEvents.map(({ project }) => project?.id))).toEqual(new Set([cast.project.id]));
  expect(await listActivity(cast.director, "&resourceType=personal_access_token")).toEqual([]);
  await expectForbidden(await cast.director.get(TOKENS_API), `${TOKENS_API} for the Director`);
  expect((await listMappings(cast.owner)).map(({ repoFullName }) => repoFullName)).toEqual(expect.arrayContaining([REPO, HIDDEN_REPO]));
  expect((await listMappings(cast.director)).map(({ repoFullName }) => repoFullName)).toEqual([REPO]);
  await open(page, cast.directorPersona, ACTIVITY_PAGE);
  await expect(page.locator("[data-activity-row]")).toHaveCount(directorEvents.length);
  await expect(page.locator(`[data-activity-row="${event("comment.created").id}"]`)).toBeVisible();
  for (const item of [tokenEvent, hiddenEvent]) await expect(page.locator(`[data-activity-row="${item.id}"]`)).toHaveCount(0);
  await snapshot(page, "activity-director");
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.getByRole("cell", { name: REPO, exact: true })).toBeVisible();
  for (const text of [HIDDEN_REPO, cast.hiddenProject.name, TOKEN_LABEL]) {
    expect(await documentContains(page, text), `${text} for the Director`).toBe(false);
  }
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["GitHub repositories"]);
  await snapshot(page, "integrations-director");

  // Staff: the neutral page on both addresses, without one request for the data.
  const requested: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/v1/integrations/") || pathname === ACTIVITY_API) requested.push(pathname);
  });
  for (const [name, address] of [["integrations", INTEGRATIONS_PAGE], ["activity", ACTIVITY_PAGE]] as const) {
    await open(page, cast.staffPersona, address);
    await expect(page.locator("main[data-shell-state=not-found]")).toHaveText(NOT_AVAILABLE);
    await expect(page.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0);
    await snapshot(page, `${name}-staff-not-found`);
  }
  expect(requested).toEqual([]);
  for (const address of [ACTIVITY_API, TOKENS_API, MAPPINGS_API]) {
    await expectForbidden(await cast.staff.get(address), `${address} for Staff`);
  }
  expect(errors).toEqual([]);
});

test("7. a revoked token and a suspended member's token fail on the very next CLI and MCP call", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await open(page, OWNER_PERSONA, INTEGRATIONS_PAGE);
  await page.getByRole("button", { name: `Revoke ${TOKEN_LABEL}` }).click();
  const revoke = page.locator("[data-integration-dialog=revoke-token]");
  await revoke.getByLabel("Reason (required)").fill("The assistant is no longer used.");
  // The connections opened in step 3 still work up to the revocation.
  await expectAccess(loop.token, mcp);
  const revoked = page.waitForResponse((response) => new URL(response.url()).pathname === `${TOKENS_API}/${loop.tokenId}/revoke`);
  await revoke.getByRole("button", { name: "Revoke token" }).click();
  expect((await revoked).status()).toBe(200);
  await expectAccessEnded(loop.token, mcp);
  // Only that token ended: the member's session and the Director's token go on.
  expect((await cast.staff.get("/api/v1/me")).status()).toBe(200);
  expect((await dotteam(loop.directorToken, "whoami")).code).toBe(0);
  await expect(revoke).toHaveCount(0);
  await expect(tokenRow(page, TOKEN_LABEL).locator("[data-token-status=revoked]")).toContainText("The assistant is no longer used.");
  await snapshot(page, "integrations-revoked-owner");

  const { token, record } = await createToken(cast.owner, cast.leaverId, LEAVER_TOKEN_LABEL, ["tasks:read", "tasks:write"]);
  secrets.push(token);
  leaverMcp = await connectMcp(token);
  await openMembersPage(page);
  await openMemberAction(page, cast.leaverPersona.name, "Suspend");
  const suspend = page.getByRole("dialog", { name: `Suspend ${cast.leaverPersona.name}` });
  await suspend.getByRole("textbox", { name: "Reason" }).fill("Left the company.");
  await expectAccess(token, leaverMcp);
  const suspended = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/members/${cast.leaverId}/suspend`);
  await suspend.getByRole("button", { name: "Suspend member" }).click();
  expect((await suspended).status()).toBe(200);
  await expectAccessEnded(token, leaverMcp);
  await expect(memberRow(page, cast.leaverPersona.email)).toContainText("Suspended");
  expect((await directoryRow(cast.owner, cast.leaverPersona.email)).status).toBe("suspended");
  // The suspension revoked the token in the same write (`B05-L1-05`); nobody had to revoke it by hand.
  expect((await listTokens()).find(({ id }) => id === record.id)).toMatchObject({
    status: "revoked",
    revokeReason: "Member suspended or removed",
    revokedBy: { name: OWNER_PERSONA.name },
    version: record.version + 1,
  });

  // No secret of the run is in a saved snapshot.
  const directory = path.join(UI_GATE_DIR, GATE_GROUP);
  const files = (await readdir(directory)).filter((file) => file.endsWith(".html"));
  expect(files).toHaveLength(11 * GATE_VIEWPORTS.length);
  for (const file of files) {
    const html = await readFile(path.join(directory, file), "utf8");
    expect(secrets.some((secret) => html.includes(secret)), `a secret in ${file}`).toBe(false);
  }
  expect(secrets.every((secret) => secret.length >= 32), "every secret was recorded").toBe(true);
  expect(errors).toEqual([]);
});
