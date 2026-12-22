import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page, type Request } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { findProject } from "./project-overview-fixture";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, openPersonaApi, signInPersona, useSyntheticClientIp, userIdOf, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-072: the project Tasks tab with the seeded Delivery personas (TASK-041,
// seed v2 TASK-066). Each test creates its own tasks in the seeded "Client
// Portal Refresh" project through the Worker API (titles carry a fresh token,
// and the page is filtered by it), so no seeded task other suites read is
// changed. Proves filters in the URL surviving refresh and Back, a Staff
// create without assignee fields (one idempotency key per form across a
// retry), a Director create with assignee and reviewer (inline 422 and 409),
// Ready → In progress by the "Move to" menu (keyboard) and by native drag, a
// drag to In review without evidence refused in the evidence dialog, a drag
// to a status that is not a next step refused with its reason, a 409 on a
// stale move, and Ops Staff getting the neutral not-found on a Delivery
// project. `gate:project-tasks` gates the snapshots written to
// `design/compare/ui-gate/project-tasks`; with `PROJECT_TASKS_EVIDENCE_DIR`
// set (e.g. `docs/evidence/task-072`) the narrow and wide PNGs go there too.

const GATE_GROUP = "project-tasks";
const EVIDENCE_DIR = process.env.PROJECT_TASKS_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
const PROJECT_NAME = "Client Portal Refresh";
const NO_READY_EVIDENCE_REASON = "Add at least one evidence link or file before submitting for review.";

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF = SEED_E2E_PERSONAS.staffDelivery;
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;

interface TaskRow {
  id: string;
  title: string;
  version: number;
  status: string;
  priority: number;
  dueDate: string | null;
  assignee: { id: string; name: string } | null;
  reviewer: { id: string; name: string } | null;
}

interface Fixture {
  director: APIRequestContext;
  staff: APIRequestContext;
  projectId: string;
  staffId: string;
  directorId: string;
}

let fixture: Fixture;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  const director = await openPersonaApi(DIRECTOR);
  const staff = await openPersonaApi(STAFF);
  fixture = {
    director,
    staff,
    projectId: (await findProject(director, PROJECT_NAME)).id,
    staffId: await userIdOf(staff),
    directorId: await userIdOf(director),
  };
});

test.afterAll(async () => {
  await fixture.director.dispose();
  await fixture.staff.dispose();
});

function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

/** A fresh token for titles; starts with a letter so the URL keeps it a string. */
function newToken(): string {
  return `t${randomUUID().slice(0, 8)}`;
}

async function readTask(api: APIRequestContext, taskId: string): Promise<TaskRow> {
  const response = await api.get(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { task: TaskRow }).task;
}

async function transition(api: APIRequestContext, taskId: string, to: string): Promise<TaskRow> {
  const current = await readTask(api, taskId);
  const response = await api.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/transitions`, {
    headers: commandHeaders(),
    data: { to, expectedVersion: current.version },
  });
  expect(response.status(), `transition to ${to}`).toBe(200);
  return ((await response.json()) as { task: TaskRow }).task;
}

/** A Delivery task created by the Director, moved to `status`. */
async function createTask(
  title: string,
  status: "backlog" | "ready" | "in_progress",
  options: { assigned?: boolean; priority?: number; dueDate?: string } = {},
): Promise<TaskRow> {
  const assigned = options.assigned ?? true;
  const response = await fixture.director.post(`/api/v1/projects/${encodeURIComponent(fixture.projectId)}/tasks`, {
    headers: commandHeaders(),
    data: {
      title,
      description: "Synthetic project tasks check.",
      priority: options.priority ?? 1,
      ...(options.dueDate === undefined ? {} : { dueDate: options.dueDate }),
      ...(assigned ? { assigneeUserId: fixture.staffId } : {}),
    },
  });
  expect(response.status(), "task create").toBe(201);
  let task = ((await response.json()) as { task: TaskRow }).task;
  if (status !== "backlog") task = await transition(fixture.director, task.id, "ready");
  if (status === "in_progress") task = await transition(fixture.staff, task.id, "in_progress");
  return task;
}

/** Tasks of the project whose title contains `q`, as `api` sees them. */
async function findTasks(api: APIRequestContext, q: string): Promise<TaskRow[]> {
  const response = await api.get(
    `/api/v1/projects/${encodeURIComponent(fixture.projectId)}/tasks?q=${encodeURIComponent(q)}&limit=100`,
  );
  expect(response.status()).toBe(200);
  return ((await response.json()) as { items: TaskRow[] }).items;
}

function tasksPath(projectId = fixture.projectId, query = ""): string {
  return `/app/projects/${encodeURIComponent(projectId)}/tasks${query}`;
}

function tasksMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/projects/$projectId/tasks']");
}

function tasksContent(page: Page): Locator {
  return tasksMain(page).locator("[data-tasks-content]");
}

async function signIn(page: Page, persona: Persona, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
}

async function openTasks(page: Page, query: string, state: RegExp | string = "ready"): Promise<Locator> {
  await page.goto(tasksPath(fixture.projectId, query));
  const content = tasksContent(page);
  await expect(content).toHaveAttribute("data-tasks-state", state);
  return content;
}

async function chooseFilter(page: Page, field: string, option: string): Promise<void> {
  await page.locator(`[data-filter-chip="${field}"]`).click();
  await page.getByRole("menuitemradio", { name: option, exact: true }).click();
}

function tableRows(page: Page): Locator {
  return tasksMain(page).locator("[data-slot=data-table] tbody tr");
}

function boardColumn(page: Page, status: string): Locator {
  return tasksMain(page).locator(`[data-board-column="${status}"]`);
}

function boardCard(page: Page, taskId: string): Locator {
  return tasksMain(page).locator(`[data-board-card="${taskId}"]`);
}

/** Drags a board card by its empty footer corner (not a button) onto a column. */
async function dragCard(page: Page, taskId: string, status: string): Promise<void> {
  const card = boardCard(page, taskId);
  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  await card.dragTo(boardColumn(page, status), {
    sourcePosition: { x: 10, y: (box?.height ?? 20) - 10 },
    targetPosition: { x: 40, y: 12 },
  });
}

async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), label).toBeLessThanOrEqual(0);
}

test("filters live in the URL and survive refresh and Back; a row opens the task sheet", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  const alpha = await createTask(`Filter alpha ${token}`, "backlog", { priority: 1 });
  await createTask(`Filter beta ${token}`, "backlog", { assigned: false, priority: 3 });

  await signIn(page, DIRECTOR, DESKTOP);
  await openTasks(page, "", /^(ready|empty)$/);
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-view", "table");

  await tasksMain(page).getByRole("searchbox", { name: "Search tasks by title" }).fill(token);
  await expect(page).toHaveURL(new RegExp(`[?&]q=${token}`));
  await expect(tableRows(page)).toHaveCount(2);

  await chooseFilter(page, "Priority", "P1 High");
  await expect(page).toHaveURL(/[?&]priority=1(&|$)/);
  await expect(tableRows(page)).toHaveCount(1);
  await chooseFilter(page, "Assignee", "Sasha Delivery Staff");
  await expect(page).toHaveURL(/[?&]assignee=/);
  await chooseFilter(page, "Status", "Backlog");
  await expect(page).toHaveURL(/[?&]status=backlog(&|$)/);
  await expect(tableRows(page)).toHaveCount(1);
  await expect(tableRows(page).first()).toContainText(alpha.title);
  const filteredUrl = page.url();

  // Refresh keeps every filter, in the URL and in the controls.
  await page.reload();
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-state", "ready");
  await expect(tableRows(page)).toHaveCount(1);
  await expect(page.locator('[data-filter-chip="Priority"]')).toHaveText(/Priority: P1 High/);
  await expect(page.locator('[data-filter-chip="Status"]')).toHaveText(/Status: Backlog/);
  await expect(page.locator('[data-filter-chip="Assignee"]')).toHaveText(/Assignee: Sasha Delivery Staff/);
  await expect(tasksMain(page).getByRole("searchbox", { name: "Search tasks by title" })).toHaveValue(token);

  // A row opens TaskDetailSheet through ?task=; Escape closes it and keeps the filters.
  await tableRows(page).first().getByRole("button", { name: alpha.title, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]task=${alpha.id}`));
  const sheet = page.locator("[data-task-detail-sheet]");
  await expect(sheet.locator("[data-task-detail='sheet']")).toHaveAttribute("data-task-state", "ready");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/[?&]task=/);
  await expect(page).toHaveURL(/[?&]status=backlog(&|$)/);
  await expect(tableRows(page).first().getByRole("button", { name: alpha.title, exact: true })).toBeFocused();

  // Back after leaving the tab returns to the same filtered list.
  await page.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Updates" }).click();
  await expect(page).toHaveURL(/\/updates$/);
  await page.goBack();
  await expect(page).toHaveURL(filteredUrl);
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-state", "ready");
  await expect(tableRows(page)).toHaveCount(1);

  // The board view is in the URL too; the status filter is the board's columns.
  await page.locator("[data-view-option=board]").click();
  await expect(page).toHaveURL(/[?&]view=board(&|$)/);
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-view", "board");
  await expect(page.locator('[data-filter-chip="Status"]')).toHaveCount(0);
  await expect(boardColumn(page, "backlog").locator(`[data-board-card="${alpha.id}"]`)).toBeVisible();
  await page.reload();
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-view", "board");
  await expect(boardCard(page, alpha.id)).toBeVisible();
  await page.locator("[data-view-option=list]").click();
  await expect(page).not.toHaveURL(/[?&]view=/);
  await expect(tableRows(page)).toHaveCount(1);

  // Filtered empty, then Reset filters.
  await chooseFilter(page, "Priority", "P0 Urgent");
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-state", "filtered-empty");
  await expect(tasksContent(page)).toContainText("No tasks match these filters");
  await tasksContent(page).getByRole("button", { name: "Reset filters" }).click();
  await expect(page).not.toHaveURL(/[?&](q|priority|status|assignee)=/);
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-state", "ready");

  // A hand-edited URL with invalid values renders without those filters.
  await openTasks(page, `?priority=9&status=sideways&view=grid&q=${token}`);
  await expect(page.locator('[data-filter-chip="Priority"]')).toHaveText(/Priority: Any/);
  await expect(tableRows(page)).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("Staff creates a Backlog task without assignee fields; a retry reuses the form's idempotency key", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  await signIn(page, STAFF, MOBILE);
  await openTasks(page, "", /^(ready|empty)$/);
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-view", "cards");
  await expect(page.locator("[data-view-option]")).toHaveCount(0);
  await expectNoSidewaysScroll(page, "list at 390");

  await tasksMain(page).getByRole("button", { name: "New task" }).click();
  const dialog = page.locator("[data-create-task]");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Title")).toBeVisible();
  await expect(dialog.getByLabel("Description (optional)")).toBeVisible();
  // Staff sends title and description only (`B02-L2-01`): no leader field renders.
  await expect(dialog.locator("[data-create-task-field]")).toHaveCount(0);
  await expect(dialog.getByText(/Assignee|Reviewer|Priority/)).toHaveCount(0);
  await expect(dialog.getByRole("combobox")).toHaveCount(0);

  // An empty title is refused at the field, without a request.
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog.getByText("Enter a task title.")).toBeVisible();
  await expect(dialog.getByLabel("Title")).toHaveAttribute("aria-invalid", "true");

  const createPath = `/api/v1/projects/${fixture.projectId}/tasks`;
  const keys: string[] = [];
  const onRequest = (request: Request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === createPath) {
      keys.push(request.headers()["idempotency-key"] ?? "");
    }
  };
  page.on("request", onRequest);
  await page.route((url) => url.pathname === createPath, (route) => route.fulfill({ status: 503, body: "unavailable" }), {
    times: 1,
  });

  const title = `Staff note ${token}`;
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByLabel("Description (optional)").fill("Synthetic note from the Staff member.");
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog.locator("[data-create-task-alert]")).toContainText("Try again. Your entries are kept.");
  await expect(dialog.getByLabel("Title")).toHaveValue(title);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toBeHidden();
  page.off("request", onRequest);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^web-task-create:/);
  expect(keys[1]).toBe(keys[0]);

  const [created] = await findTasks(fixture.staff, token);
  expect(created).toMatchObject({ title, status: "backlog", priority: 2, assignee: null, reviewer: null });

  await tasksMain(page).getByRole("searchbox", { name: "Search tasks by title" }).fill(token);
  const card = tasksMain(page).locator(`[data-task-item="${created?.id}"]`);
  await expect(card).toContainText("Backlog");
  await expect(card).toContainText("Unassigned");
  await expect(card).toContainText("P2 Normal");
  await expectNoSidewaysScroll(page, "cards at 390");

  // Mobile status action: the menu lists every other status; Staff may move none of them here.
  await card.getByRole("button", { name: `Move to: ${title}` }).click();
  await expect(page.locator("[data-move-target=ready]")).toHaveAttribute("data-move-kind", "disabled");
  await expect(page.locator("[data-move-target=ready]")).toContainText("Staff cannot triage and assign a task.");
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("a Director creates an assigned task with reviewer, priority and due date; 422 and 409 show inline", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  await signIn(page, DIRECTOR, DESKTOP);
  await openTasks(page, "", /^(ready|empty)$/);
  await tasksMain(page).getByRole("button", { name: "New task" }).click();
  const dialog = page.locator("[data-create-task]");
  await expect(dialog.locator("[data-create-task-field=assignee]")).toBeVisible();
  await expect(dialog.locator("[data-create-task-field=reviewer]")).toBeVisible();

  const createPath = `/api/v1/projects/${fixture.projectId}/tasks`;
  const keys: string[] = [];
  const onRequest = (request: Request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === createPath) {
      keys.push(request.headers()["idempotency-key"] ?? "");
    }
  };
  page.on("request", onRequest);
  const envelope = (error: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ ok: false, error, message: "Refused.", requestId: "e2e-project-tasks", ...extra });
  await page.route(
    (url) => url.pathname === createPath,
    (route) =>
      route.fulfill({
        status: 422,
        contentType: "application/json",
        body: envelope("VALIDATION_FAILED", { fieldErrors: { title: ["Use a title the team can recognise."] } }),
      }),
    { times: 1 },
  );

  const title = `Prepare handover ${token}`;
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog.getByText("Use a title the team can recognise.")).toBeVisible();
  await expect(dialog.getByLabel("Title")).toHaveAttribute("aria-invalid", "true");

  await page.route(
    (url) => url.pathname === createPath,
    (route) => route.fulfill({ status: 409, contentType: "application/json", body: envelope("IDEMPOTENCY_CONFLICT") }),
    { times: 1 },
  );
  await dialog.getByRole("button", { name: "Create task" }).click();
  const conflict = dialog.locator("[data-create-task-alert=conflict]");
  await expect(conflict).toContainText("This form was already submitted.");
  await conflict.getByRole("button", { name: "Submit as a new task" }).click();
  await expect(conflict).toHaveCount(0);

  // Priority, a due date, the assignee and the reviewer from the project people.
  await dialog.getByRole("combobox", { name: "Priority" }).click();
  await page.getByRole("option", { name: "P1 High" }).click();
  const due = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await dialog.getByLabel("Due date (optional)").fill(due);
  await dialog.getByRole("combobox", { name: "Assignee (optional)" }).fill("Sasha");
  await page.getByRole("option", { name: "Sasha Delivery Staff" }).click();
  await expect(dialog).toContainText("Assignee: Sasha Delivery Staff");
  await dialog.getByRole("combobox", { name: "Reviewer (optional)" }).fill("Dara");
  await page.getByRole("option", { name: "Dara Delivery Director" }).click();
  await expect(dialog).toContainText("Reviewer: Dara Delivery Director");
  await page.setViewportSize(DESKTOP);
  await saveUiGateSnapshot(page, GATE_GROUP, "new-task-leader");
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toBeHidden();
  page.off("request", onRequest);
  expect(keys).toHaveLength(3);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[1]);

  const [created] = await findTasks(fixture.director, token);
  expect(created).toMatchObject({
    title,
    status: "backlog",
    priority: 1,
    dueDate: due,
    assignee: { id: fixture.staffId },
    reviewer: { id: fixture.directorId },
  });
  expect(errors).toEqual([]);
});

test("Ready → In progress by the Move to menu (keyboard) and by native drag on the board", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  const byMenu = await createTask(`Start by menu ${token}`, "ready");
  const byDrag = await createTask(`Start by drag ${token}`, "ready");

  await signIn(page, STAFF, DESKTOP);
  await openTasks(page, `?view=board&q=${token}`);
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-view", "board");
  await expect(boardColumn(page, "ready").locator("[data-column-count]")).toHaveText("2");
  await expect(boardColumn(page, "in_progress").locator("[data-column-count]")).toHaveText("0");
  await expect(boardColumn(page, "canceled")).toHaveCount(0);

  // Keyboard: open the menu, read the disabled reasons, pick In progress.
  const trigger = boardCard(page, byMenu.id).getByRole("button", { name: `Move to: ${byMenu.title}` });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const inProgress = page.locator("[data-move-target=in_progress]");
  await expect(inProgress).toHaveAttribute("data-move-kind", "direct");
  await expect(page.locator("[data-move-target=backlog]")).toHaveAttribute("data-move-kind", "disabled");
  await expect(page.locator("[data-move-target=backlog]")).toContainText("Ready tasks move to In progress or Canceled.");
  await expect(page.locator("[data-move-target=canceled]")).toContainText("Staff cannot cancel this task.");
  await expect(page.locator("[data-move-target=backlog]")).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator("[data-move-target=backlog]")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(inProgress).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(boardColumn(page, "in_progress").locator(`[data-board-card="${byMenu.id}"]`)).toBeVisible();
  await expect(tasksMain(page).locator("[data-slot=tasks-notice]")).toHaveText(`Moved “${byMenu.title}” to In progress.`);
  await expect(boardCard(page, byMenu.id).getByRole("button", { name: `Move to: ${byMenu.title}` })).toBeFocused();
  expect((await readTask(fixture.staff, byMenu.id)).status).toBe("in_progress");

  // Native drag on a fine pointer: the same transition command.
  await expect(boardCard(page, byDrag.id)).toHaveAttribute("draggable", "true");
  await dragCard(page, byDrag.id, "in_progress");
  await expect(boardColumn(page, "in_progress").locator(`[data-board-card="${byDrag.id}"]`)).toBeVisible();
  await expect(boardColumn(page, "in_progress").locator("[data-column-count]")).toHaveText("2");
  await expect(boardColumn(page, "ready").locator("[data-column-count]")).toHaveText("0");
  expect((await readTask(fixture.staff, byDrag.id)).status).toBe("in_progress");
  await saveUiGateSnapshot(page, GATE_GROUP, "board-moved");
  expect(errors).toEqual([]);
});

test("a drag to In review without evidence is refused in the evidence dialog; a drag to Done shows its reason", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  const task = await createTask(`Submit without evidence ${token}`, "in_progress");

  await signIn(page, STAFF, DESKTOP);
  await openTasks(page, `?view=board&q=${token}`);
  await expect(boardColumn(page, "in_progress").locator(`[data-board-card="${task.id}"]`)).toBeVisible();

  await dragCard(page, task.id, "in_review");
  const dialog = page.locator('[data-task-dialog="transition-in_review"]');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-task-blocked-reason]")).toHaveText(NO_READY_EVIDENCE_REASON);
  await expect(dialog.getByRole("button", { name: "Submit for review" })).toBeDisabled();
  await saveUiGateSnapshot(page, GATE_GROUP, "submit-refused");
  await dialog.locator("form").getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(boardColumn(page, "in_progress").locator(`[data-board-card="${task.id}"]`)).toBeVisible();
  expect((await readTask(fixture.staff, task.id)).status).toBe("in_progress");

  // Done is not a next step from In progress: refused with the reason, nothing sent.
  await dragCard(page, task.id, "done");
  const refusal = tasksMain(page).locator("[data-tasks-move-refusal]");
  await expect(refusal).toHaveText(
    `“${task.title}” cannot move to Done. In progress tasks move to In review or Canceled.`,
  );
  await expect(boardColumn(page, "in_progress").locator(`[data-board-card="${task.id}"]`)).toBeVisible();
  expect((await readTask(fixture.staff, task.id)).status).toBe("in_progress");
  expect(errors).toEqual([]);
});

test("a move with a stale version shows the conflict and refreshes; the retry succeeds", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  const task = await createTask(`Stale move ${token}`, "ready");

  await signIn(page, DIRECTOR, DESKTOP);
  await openTasks(page, `?q=${token}`);
  const trigger = tableRows(page).first().getByRole("button", { name: `Move to: ${task.title}` });
  await trigger.click();
  await expect(page.locator("[data-move-target=in_progress]")).toHaveAttribute("data-move-kind", "direct");
  // Someone else edits the task while the menu is open.
  const current = await readTask(fixture.director, task.id);
  const edited = await fixture.director.patch(`/api/v1/tasks/${encodeURIComponent(task.id)}`, {
    headers: commandHeaders(),
    data: { expectedVersion: current.version, priority: 0 },
  });
  expect(edited.status()).toBe(200);
  await page.locator("[data-move-target=in_progress]").click();
  const refusal = tasksMain(page).locator("[data-tasks-move-refusal]");
  await expect(refusal).toContainText("This task changed after the list loaded.");
  await expect(tableRows(page).first()).toContainText("P0 Urgent");
  expect((await readTask(fixture.director, task.id)).status).toBe("ready");

  await trigger.click();
  await page.locator("[data-move-target=in_progress]").click();
  await expect(tableRows(page).first()).toContainText("In progress");
  await expect(refusal).toHaveCount(0);
  expect((await readTask(fixture.director, task.id)).status).toBe("in_progress");
  expect(errors).toEqual([]);
});

test("Ops Staff gets the neutral not-found on a Delivery project's Tasks tab", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  const task = await createTask(`Hidden from Ops ${token}`, "backlog");
  await signIn(page, STAFF_OPS, DESKTOP);
  for (const query of ["", `?view=board&q=${token}&task=${task.id}`]) {
    await page.goto(tasksPath(fixture.projectId, query));
    const main = page.locator("main[data-project-state]");
    await expect(main, query).toHaveAttribute("data-project-state", "not-found");
    await expect(page.getByRole("navigation", { name: "Project" })).toHaveCount(0);
    await expect(page.locator("[data-task-detail-sheet]")).toHaveCount(0);
    await expect(page.locator("[data-tasks-page]")).toHaveCount(0);
    const html = await page.content();
    expect(html).not.toContain(task.title);
    expect(html).not.toContain(PROJECT_NAME);
  }
  expect(errors).toEqual([]);
});

test("390 px: a saved toast ends above the mobile tab bar and leaves every tab visible", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask(`Toast clearance ${newToken()}`, "ready");
  await signIn(page, STAFF, MOBILE);
  await page.goto(`/app/tasks/${encodeURIComponent(task.id)}`);
  const detail = page.locator("main[data-route-id='/app/tasks/$taskId'] [data-task-detail='page']");
  await expect(detail).toHaveAttribute("data-task-state", "ready");
  await detail.getByRole("group", { name: "Task actions" }).getByRole("button", { name: "Start", exact: true }).click();
  const dialog = page.locator("[data-task-dialog='transition-in_progress']");
  await dialog.getByRole("button", { name: "Start" }).click();
  await expect(dialog).toBeHidden();

  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Start: saved." });
  const tabBar = page.locator("[data-slot=mobile-tab-bar]");
  await expect(toast).toBeVisible();
  await expect(tabBar).toBeVisible();
  // The toast slides in; once settled its box ends above the bar's top edge.
  await expect
    .poll(async () => {
      const [toastBox, barBox] = [await toast.boundingBox(), await tabBar.boundingBox()];
      return toastBox !== null && barBox !== null && toastBox.y + toastBox.height <= barBox.y;
    })
    .toBe(true);
  // Every tab's centre still hits the tab bar, not the toast.
  const covered = await tabBar.locator("a").evaluateAll((links) =>
    links
      .map((link) => {
        const box = link.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return hit?.closest("[data-slot=mobile-tab-bar]") ? null : link.textContent;
      })
      .filter((label) => label !== null),
  );
  expect(covered).toEqual([]);
  expect(errors).toEqual([]);
});

test("1366 px owner with the expanded sidebar: a long title and the due date stay inside their cells", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  const title = `Review the shared platform integration notes and the vendor handover checklist ${token}`;
  const due = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  await createTask(title, "ready", { dueDate: due });
  await signIn(page, OWNER_PERSONA, DESKTOP);
  await openTasks(page, `?q=${token}`);
  await expect(page.locator("[data-slot=sidebar][data-state=expanded]")).toBeVisible();
  const rows = tableRows(page);
  await expect(rows).toHaveCount(1);

  const cells = await rows.first().locator("td").evaluateAll((tds) =>
    tds.map((td) => ({
      text: td.textContent ?? "",
      right: td.getBoundingClientRect().right,
      overflows: td.scrollWidth > td.clientWidth,
      // A box that hides its own overflow (the title clamp) still clips glyphs.
      clipped: Array.from(td.querySelectorAll("*")).some((child) => child.scrollWidth > child.clientWidth + 1),
      contentRight: Math.max(
        ...Array.from(td.querySelectorAll("*"), (child) => child.getBoundingClientRect().right),
        td.getBoundingClientRect().left,
      ),
    })),
  );
  // Columns: Title, Status, Priority, Assignee, Due, Updated, Actions.
  expect(cells).toHaveLength(7);
  const [titleCell, , , , dueCell] = cells as [(typeof cells)[number], ...(typeof cells)[number][]];
  if (dueCell === undefined) throw new Error("The task row has no due cell.");
  expect(titleCell.text).toContain(token);
  expect(dueCell.text).toContain(due.slice(0, 4));
  for (const cell of [titleCell, dueCell]) {
    expect(cell.overflows, `${cell.text} overflows its cell`).toBe(false);
    expect(cell.clipped, `${cell.text} is clipped inside its cell`).toBe(false);
    expect(cell.contentRight, `${cell.text} runs into the next cell`).toBeLessThanOrEqual(cell.right + 0.5);
  }
  // The clamp ends the title in an ellipsis inside the cell; its full text stays the accessible name.
  await expect(rows.first().getByRole("button", { name: title, exact: true })).toBeVisible();

  // TASK-077 (Batch 02 visual Low): with no filter set (no Reset filters
  // button widening the group), the search field and the filters share one
  // row at 1366 px, on the list and on the board.
  const filters = page.getByRole("group", { name: "Filter tasks" });
  for (const view of ["", "?view=board"]) {
    await openTasks(page, view);
    await expect(filters.getByRole("button", { name: "Reset filters" })).toHaveCount(0);
    await expect(page.locator('[data-filter-chip="Priority"]'), view).toHaveText(/Priority: Any/);
    const controls = [
      filters.getByRole("searchbox", { name: "Search tasks by title" }),
      ...(view === "" ? [page.locator('[data-filter-chip="Status"]')] : []),
      page.locator('[data-filter-chip="Assignee"]'),
      page.locator('[data-filter-chip="Priority"]'),
    ];
    const centres: number[] = [];
    for (const control of controls) {
      const box = (await control.boundingBox())!;
      centres.push(Math.round(box.y + box.height / 2));
    }
    expect(new Set(centres).size, `${view || "list"}: filter row centres ${centres.join(", ")}`).toBe(1);
  }
  expect(errors).toEqual([]);
});

test("UI gate: list, board, empty project and filtered empty at 390, 1366 and 1536 px", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const token = newToken();
  await createTask(`Gate review copy ${token}`, "in_progress");
  await createTask(`Gate triage intake ${token}`, "backlog", { assigned: false, priority: 2 });
  await createTask(`Gate publish notes ${token}`, "ready", { priority: 0 });

  const teams = await fixture.director.get("/api/v1/teams?limit=100");
  expect(teams.status()).toBe(200);
  const delivery = ((await teams.json()) as { items: { id: string; name: string }[] }).items.find(
    (team) => team.name === "Delivery",
  );
  expect(delivery).toBeDefined();
  const projectResponse = await fixture.director.post("/api/v1/projects", {
    headers: commandHeaders(),
    data: { name: `Empty tasks ${token}`, teamIds: [delivery?.id], ownerUserId: fixture.directorId },
  });
  expect(projectResponse.status()).toBe(201);
  const emptyProjectId = ((await projectResponse.json()) as { project: { id: string } }).project.id;

  await signIn(page, DIRECTOR, DESKTOP);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    const label = `${viewport.width}`;

    await openTasks(page, "");
    await expect(tasksContent(page), label).toHaveAttribute("data-tasks-view", viewport.width < 768 ? "cards" : "table");
    await expectNoSidewaysScroll(page, `list ${label}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "list");
    if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `project-tasks-list-${label}.png`), fullPage: true });

    await openTasks(page, "?view=board");
    if (viewport.width < 1024) {
      // Below 1024 px the board is not offered; the list with status actions shows.
      await expect(tasksContent(page), label).toHaveAttribute("data-tasks-view", "cards");
      await expect(page.locator("[data-view-option]")).toHaveCount(0);
    } else {
      await expect(tasksContent(page), label).toHaveAttribute("data-tasks-view", "board");
      for (const status of ["backlog", "ready", "in_progress", "in_review", "done"]) {
        await expect(boardColumn(page, status), `${label} ${status}`).toBeVisible();
      }
      await expect(boardColumn(page, "canceled")).toHaveCount(0);
      await expectNoSidewaysScroll(page, `board ${label}`);
      await saveUiGateSnapshot(page, GATE_GROUP, "board");
      if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `project-tasks-board-${label}.png`), fullPage: true });
      await tasksMain(page).getByRole("button", { name: "Show canceled" }).click();
      await expect(boardColumn(page, "canceled")).toBeVisible();
      await expect(tasksMain(page).getByRole("button", { name: "Show canceled" })).toHaveAttribute("aria-pressed", "true");
      await expectNoSidewaysScroll(page, `board with canceled ${label}`);
    }

    await openTasks(page, `?q=${token}-none`, "filtered-empty");
    await expectNoSidewaysScroll(page, `filtered empty ${label}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "filtered-empty");

    await page.goto(tasksPath(emptyProjectId));
    await expect(tasksContent(page)).toHaveAttribute("data-tasks-state", "empty");
    await expect(tasksContent(page)).toContainText("No tasks yet");
    await expect(tasksMain(page).getByRole("button", { name: "New task" })).toBeEnabled();
    await expectNoSidewaysScroll(page, `empty ${label}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "empty");
    if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `project-tasks-empty-${label}.png`), fullPage: true });
  }
  expect(errors).toEqual([]);
});
