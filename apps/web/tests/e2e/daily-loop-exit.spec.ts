import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { DELIVERY_PROJECT_NAME, readTask, readTodayCheckin } from "./my-work-fixture";
import { findProject } from "./project-overview-fixture";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { openPersonaApi, signInPersona, useSyntheticClientIp, userIdOf, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-074: the Batch 02 daily-loop exit scenario (AC-17), one serial run
// through the real screens with the seeded Delivery personas (seed v2,
// TASK-066). The Delivery Director creates a task on the seeded "Client
// Portal Refresh" Tasks tab (New task, assignee and reviewer), marks it
// Ready; the Delivery Staff starts it from My Work, uploads a file as
// evidence and submits it; the Director requests changes with a reason; the
// Staff resubmits; the Director accepts. The Staff's daily check-in lists the
// task as a read-only link (no typed task list), the Staff posts a project
// update whose completed task comes pre-checked from the suggestions, and a
// comment mention gives the Director exactly one inbox item. The unrelated
// Ops Staff then gets `404` on the task, its file, its comments and the
// update, and has no inbox item for any of them. The API is used only to
// read state and for the `404` probes (each with a positive control). Titles
// and summaries carry a fresh token. The Staff never submits a check-in here
// (`my-work-screen.spec.ts` submits Sasha's first one). `gate:daily-loop`
// gates the snapshots written to `design/compare/ui-gate/daily-loop`; with
// `DAILY_LOOP_EVIDENCE_DIR` set (e.g. `docs/evidence/batch-02`) the narrow
// and wide PNGs are written there too.

const GATE_GROUP = "daily-loop";
const EVIDENCE_DIR = process.env.DAILY_LOOP_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
/** The five most recent auto-list changes show before "Show all task changes". */
const CHECKIN_AUTO_LIST_SHOWN = 5;

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF = SEED_E2E_PERSONAS.staffDelivery;
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;

const TOKEN = `t${randomUUID().slice(0, 8)}`;
const TASK_TITLE = `Daily loop handover checklist ${TOKEN}`;
const CHANGES_REASON = `Add the client sign-off page ${TOKEN}.`;
const UPDATE_SUMMARY = `Synthetic daily loop ${TOKEN}: the handover checklist is accepted.`;
const COMMENT_BODY = `Synthetic daily loop ${TOKEN}: the accepted checklist is in the evidence.`;
const EVIDENCE_PDF = Buffer.from(`%PDF-1.4\n% synthetic daily loop evidence ${TOKEN}\n%%EOF\n`);
const EVIDENCE_FILENAME = `handover-checklist-${TOKEN}.pdf`;

interface TaskEvidence {
  id: string;
  kind: "file_revision" | "external_url";
  file: { fileId: string; revisionId: string; filename: string } | null;
}

interface InboxItem {
  id: string;
  kind: string;
  task: { id: string } | null;
  update: { id: string } | null;
  commentId: string | null;
}

interface CommentThread {
  id: string;
  body: string;
  mentions: { id: string }[];
}

/** What the scenario created, filled step by step. */
interface Loop {
  projectId: string;
  staffId: string;
  directorId: string;
  taskId: string;
  fileId: string;
  revisionId: string;
  updateId: string;
  commentId: string;
}

const loop: Loop = {
  projectId: "",
  staffId: "",
  directorId: "",
  taskId: "",
  fileId: "",
  revisionId: "",
  updateId: "",
  commentId: "",
};

let director: APIRequestContext;
let staff: APIRequestContext;

test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  director = await openPersonaApi(DIRECTOR);
  staff = await openPersonaApi(STAFF);
  loop.projectId = (await findProject(director, DELIVERY_PROJECT_NAME)).id;
  loop.staffId = await userIdOf(staff);
  loop.directorId = await userIdOf(director);
});

test.afterAll(async () => {
  await director.dispose();
  await staff.dispose();
});

async function signIn(page: Page, persona: Persona, viewport: { width: number; height: number } = DESKTOP): Promise<void> {
  await page.context().clearCookies();
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
}

/** Waits until no transition runs, so a snapshot and screenshot show the settled layout. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** Gate snapshot `<name>-<width>.html` at 390, 1366 and 1536 px; narrow and wide PNGs only with `DAILY_LOOP_EVIDENCE_DIR`. */
async function snapshotScreen(page: Page, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await settle(page);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${name} at ${viewport.width} px scrolls sideways`,
    ).toBeLessThanOrEqual(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `daily-loop-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

function tasksMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/projects/$projectId/tasks']");
}

function tasksContent(page: Page): Locator {
  return tasksMain(page).locator("[data-tasks-content]");
}

function workMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/work']");
}

function updatesMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/projects/$projectId/updates']");
}

function inboxMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/inbox']");
}

/** The full-page task detail at `/app/tasks/$taskId`, loaded. */
async function openTaskPage(page: Page, taskId: string): Promise<Locator> {
  await page.goto(`/app/tasks/${encodeURIComponent(taskId)}`);
  const detail = page.locator("main[data-route-id='/app/tasks/$taskId'] [data-task-detail='page']");
  await expect(detail).toHaveAttribute("data-task-state", "ready");
  return detail;
}

function field(detail: Locator, label: string): Locator {
  return detail.locator("[data-task-fields] > div").filter({ has: detail.page().locator(`dt:text-is("${label}")`) }).locator("dd");
}

function action(detail: Locator, name: string): Locator {
  return detail.getByRole("group", { name: "Task actions" }).getByRole("button", { name, exact: true });
}

function taskDialog(page: Page, name: string): Locator {
  return page.locator(`[data-task-dialog='${name}']`);
}

async function readEvidence(api: APIRequestContext, taskId: string): Promise<TaskEvidence[]> {
  const response = await api.get(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
  expect(response.status(), "task detail").toBe(200);
  return ((await response.json()) as { task: { evidence: TaskEvidence[] } }).task.evidence;
}

/** Every inbox item of the API client's member, both tabs. */
async function inboxItems(api: APIRequestContext): Promise<InboxItem[]> {
  const items: InboxItem[] = [];
  for (const tab of ["action", "updates"] as const) {
    const response = await api.get(`/api/v1/inbox?tab=${tab}&limit=100`);
    expect(response.status(), `inbox ${tab}`).toBe(200);
    items.push(...((await response.json()) as { items: InboxItem[] }).items);
  }
  return items;
}

test("1. the Director creates the task on the project Tasks tab with assignee and reviewer, then marks it Ready", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, DIRECTOR);
  await page.goto(`/app/projects/${encodeURIComponent(loop.projectId)}/tasks`);
  await expect(tasksContent(page)).toHaveAttribute("data-tasks-state", /^(ready|empty)$/);

  await tasksMain(page).getByRole("button", { name: "New task" }).click();
  const dialog = page.locator("[data-create-task]");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Title").fill(TASK_TITLE);
  await dialog.getByLabel("Description (optional)").fill("Synthetic daily loop task: collect the handover checklist.");
  await dialog.getByRole("combobox", { name: "Assignee (optional)" }).fill(STAFF.name.slice(0, 5));
  await page.getByRole("option", { name: STAFF.name }).click();
  await expect(dialog).toContainText(`Assignee: ${STAFF.name}`);
  await dialog.getByRole("combobox", { name: "Reviewer (optional)" }).fill(DIRECTOR.name.slice(0, 4));
  await page.getByRole("option", { name: DIRECTOR.name }).click();
  await expect(dialog).toContainText(`Reviewer: ${DIRECTOR.name}`);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toBeHidden();

  await tasksMain(page).getByRole("searchbox", { name: "Search tasks by title" }).fill(TOKEN);
  await expect(page).toHaveURL(new RegExp(`[?&]q=${TOKEN}`));
  const rows = tasksMain(page).locator("[data-slot=data-table] tbody tr");
  await expect(rows).toHaveCount(1);
  const row = rows.first();
  await expect(row).toContainText(TASK_TITLE);
  await expect(row).toContainText("Backlog");

  const listed = await director.get(
    `/api/v1/projects/${encodeURIComponent(loop.projectId)}/tasks?q=${encodeURIComponent(TOKEN)}&limit=100`,
  );
  expect(listed.status()).toBe(200);
  const items = ((await listed.json()) as {
    items: { id: string; title: string; status: string; assignee: { id: string } | null; reviewer: { id: string } | null }[];
  }).items;
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    title: TASK_TITLE,
    status: "backlog",
    assignee: { id: loop.staffId },
    reviewer: { id: loop.directorId },
  });
  loop.taskId = items[0]!.id;

  // Triage: Backlog → Ready through the row's "Move to" menu (sent at once).
  await row.getByRole("button", { name: `Move to: ${TASK_TITLE}` }).click();
  await expect(page.locator("[data-move-target=ready]")).toHaveAttribute("data-move-kind", "direct");
  await page.locator("[data-move-target=ready]").click();
  await expect(row).toContainText("Ready");
  expect((await readTask(director, loop.taskId)).status).toBe("ready");
  await snapshotScreen(page, "tasks-created");
  expect(errors).toEqual([]);
});

test("2. Staff starts it from My Work, uploads a file as evidence and submits it for review", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, STAFF);
  await page.goto("/app/work");
  await expect(workMain(page)).toHaveAttribute("data-my-work-state", "ready");
  const item = workMain(page).locator(`[data-slot=my-work-item][data-task-id='${loop.taskId}']`);
  await expect(item.locator("[data-slot=task-status]")).toHaveText("Ready");
  await item.getByRole("button", { name: /^Start/ }).click();
  await expect(item.locator("[data-slot=task-status]")).toHaveText("In progress");
  expect((await readTask(staff, loop.taskId)).status).toBe("in_progress");

  await item.getByRole("link", { name: /^Open/ }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/tasks/${loop.taskId}`);
  const detail = page.locator("main[data-route-id='/app/tasks/$taskId'] [data-task-detail='page']");
  await expect(detail).toHaveAttribute("data-task-state", "ready");
  await expect(field(detail, "Status")).toHaveText("In progress");
  await expect(action(detail, "Submit for review")).toBeDisabled();

  await detail.getByRole("button", { name: "Upload file" }).click();
  const upload = taskDialog(page, "upload-file");
  await upload.getByLabel("File").setInputFiles({ name: EVIDENCE_FILENAME, mimeType: "application/pdf", buffer: EVIDENCE_PDF });
  await upload.getByRole("button", { name: "Upload and add" }).click();
  await expect(upload).toBeHidden();
  const evidenceRow = detail.locator("[data-evidence-list] li").first();
  await expect(evidenceRow).toContainText(EVIDENCE_FILENAME);
  await expect(evidenceRow.locator("[data-evidence-file-meta]")).toHaveText(`PDF · ${EVIDENCE_PDF.byteLength} B`);
  const [evidence] = await readEvidence(staff, loop.taskId);
  expect(evidence?.kind).toBe("file_revision");
  expect(evidence?.file?.filename).toBe(EVIDENCE_FILENAME);
  loop.fileId = evidence!.file!.fileId;
  loop.revisionId = evidence!.file!.revisionId;

  await action(detail, "Submit for review").click();
  const submit = taskDialog(page, "transition-in_review");
  await expect(submit.getByRole("region", { name: "Evidence for review" })).toContainText(EVIDENCE_FILENAME);
  await submit.getByRole("button", { name: "Submit for review" }).click();
  await expect(submit).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In review");
  // No self sign-off: the Staff assignee is never offered Accept.
  await expect(action(detail, "Accept")).toHaveCount(0);
  expect((await readTask(staff, loop.taskId)).status).toBe("in_review");
  await snapshotScreen(page, "task-in-review");
  expect(errors).toEqual([]);
});

test("3. the Director requests changes with a reason, Staff resubmits, the Director accepts", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, DIRECTOR);
  let detail = await openTaskPage(page, loop.taskId);
  await expect(field(detail, "Status")).toHaveText("In review");
  await action(detail, "Request changes").click();
  const changes = taskDialog(page, "transition-in_progress");
  await changes.getByLabel("Reason (optional)").fill(CHANGES_REASON);
  await changes.getByRole("button", { name: "Request changes" }).click();
  await expect(changes).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In progress");
  await expect(detail.locator("[data-activity-list]")).toContainText(`Reason: ${CHANGES_REASON}`);
  // The evidence stays with the task.
  await expect(detail.locator("[data-evidence-list] li")).toHaveCount(1);

  await signIn(page, STAFF);
  detail = await openTaskPage(page, loop.taskId);
  await expect(field(detail, "Status")).toHaveText("In progress");
  await expect(detail.locator("[data-activity-list]")).toContainText(`Reason: ${CHANGES_REASON}`);
  await action(detail, "Submit for review").click();
  const resubmit = taskDialog(page, "transition-in_review");
  await expect(resubmit.getByRole("region", { name: "Evidence for review" })).toContainText(EVIDENCE_FILENAME);
  await resubmit.getByRole("button", { name: "Submit for review" }).click();
  await expect(resubmit).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In review");

  await signIn(page, DIRECTOR);
  detail = await openTaskPage(page, loop.taskId);
  await expect(field(detail, "Status")).toHaveText("In review");
  await action(detail, "Accept").click();
  const accept = taskDialog(page, "transition-done");
  await accept.getByRole("button", { name: "Accept" }).click();
  await expect(accept).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("Done");
  expect((await readTask(director, loop.taskId)).status).toBe("done");
  await snapshotScreen(page, "task-accepted");
  expect(errors).toEqual([]);
});

test("4. Staff's daily check-in lists the accepted task as a read-only link; no typed task list", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const today = await readTodayCheckin(staff);
  const position = today.autoList.findIndex((entry) => entry.task.id === loop.taskId);
  expect(position, "the accepted task is in the API's auto list").toBeGreaterThanOrEqual(0);
  expect(today.autoList[position]?.toStatus).toBe("done");

  await signIn(page, STAFF);
  await page.goto("/app/work");
  await expect(workMain(page)).toHaveAttribute("data-my-work-state", "ready");
  const card = workMain(page).locator("[data-slot=daily-checkin]");
  await expect(card).toHaveAttribute("data-checkin-state", "open");
  const toggle = card.locator("[data-slot=checkin-toggle]");
  if ((await toggle.getAttribute("aria-expanded")) === "false") {
    await toggle.click();
  }
  if (position >= CHECKIN_AUTO_LIST_SHOWN) {
    await card.getByRole("button", { name: "Show all task changes" }).click();
  }
  const entry = card.locator(`[data-slot=checkin-auto-item][data-task-id='${loop.taskId}']`);
  await expect(entry).toHaveCount(1);
  await expect(entry.getByRole("link", { name: TASK_TITLE, exact: true })).toHaveAttribute(
    "href",
    `/app/work?task=${loop.taskId}`,
  );
  await expect(entry).toContainText(DELIVERY_PROJECT_NAME);
  await expect(entry.locator("[data-slot=task-status]")).toHaveText("Done");
  // Untyped: the optional note is the only field; no task input or editable list.
  await expect(entry.locator("input, textarea, select, [contenteditable=true], [role=checkbox]")).toHaveCount(0);
  await expect(card.locator("textarea")).toHaveCount(1);
  await expect(card.getByLabel("Note (optional)")).toBeVisible();
  await expect(card.locator("input, select, [contenteditable=true], [role=checkbox]")).toHaveCount(0);
  // Accepted tasks leave My Work's own groups.
  await expect(workMain(page).locator(`[data-slot=my-work-item][data-task-id='${loop.taskId}']`)).toHaveCount(0);
  await snapshotScreen(page, "checkin-auto-list");

  // The link opens the task over My Work.
  await entry.getByRole("link", { name: TASK_TITLE, exact: true }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/work?task=${loop.taskId}`);
  const sheet = page.locator("[data-task-detail-sheet]");
  await expect(sheet.locator("[data-task-detail='sheet']")).toHaveAttribute("data-task-state", "ready");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  // The check-in itself is never submitted here.
  expect((await readTodayCheckin(staff)).checkin).toBeNull();
  expect(errors).toEqual([]);
});

test("5. Staff posts a project update whose completed task comes pre-checked from the suggestions", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, STAFF);
  await page.goto(`/app/projects/${encodeURIComponent(loop.projectId)}/updates`);
  const main = updatesMain(page);
  await expect(main).toHaveAttribute("data-updates-state", /^(empty|ready)$/);
  await main.getByRole("button", { name: "Write update" }).click();
  const form = page.locator("[data-slot=update-composer]");
  await expect(form).toHaveAttribute("data-composer-mode", "new");
  const suggested = form.locator(`[data-task-option='${loop.taskId}']`);
  await expect(suggested).toHaveCount(1);
  await expect(form.getByRole("checkbox", { name: TASK_TITLE })).toBeChecked();
  // Completed work is only the suggestion checkboxes: the typed fields are narrative.
  expect(
    await form.locator("textarea").evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLTextAreaElement).labels?.[0]?.textContent ?? ""),
    ),
  ).toEqual(["Summary", "Active work (optional)", "Next steps (optional)"]);
  await form.getByLabel("Summary").fill(UPDATE_SUMMARY);
  await form.getByRole("button", { name: "Post update" }).click();
  await expect(form).toHaveCount(0);
  await expect(main.locator("[data-slot=updates-notice]")).toHaveText("Update posted.");

  const posted = main.locator("article[data-update-id]").filter({ hasText: UPDATE_SUMMARY });
  await expect(posted).toHaveCount(1);
  await expect(posted.locator("[data-slot=update-author]")).toHaveText(STAFF.name);
  await expect(posted.getByRole("link", { name: TASK_TITLE })).toHaveAttribute("href", `/app/tasks/${loop.taskId}`);
  loop.updateId = (await posted.getAttribute("data-update-id")) ?? "";
  expect(loop.updateId).not.toBe("");

  const stored = await staff.get(`/api/v1/updates/${encodeURIComponent(loop.updateId)}`);
  expect(stored.status()).toBe(200);
  const update = ((await stored.json()) as {
    update: { status: string; summary: string; completedTasks: { id: string }[] };
  }).update;
  expect(update.status).toBe("posted");
  expect(update.summary).toBe(UPDATE_SUMMARY);
  expect(update.completedTasks.map((task) => task.id)).toContain(loop.taskId);
  await snapshotScreen(page, "update-posted");
  expect(errors).toEqual([]);
});

test("6. a comment mention on the task gives the mentioned Director exactly one inbox item", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, STAFF);
  const detail = await openTaskPage(page, loop.taskId);
  const comments = detail.locator("[data-task-section='comments']");
  const composer = comments.locator("[data-slot=comment-composer]").last();
  await composer.getByLabel("Comment", { exact: true }).fill(`${COMMENT_BODY} `);
  const mention = composer.getByRole("combobox", { name: "Mention someone" });
  await mention.fill(DIRECTOR.name.slice(0, 4));
  // The people list loads after typing: pick by keyboard once the option is there.
  const option = composer.getByRole("option", { name: DIRECTOR.name });
  await expect(option).toBeVisible();
  await mention.press("ArrowDown");
  await expect(option).toHaveAttribute("aria-selected", "true");
  await mention.press("Enter");
  await expect(composer.getByRole("list", { name: "Mentioned people" })).toContainText(`@${DIRECTOR.name}`);
  await composer.getByRole("button", { name: "Post comment" }).click();
  const threads = comments.getByRole("list", { name: "Comment threads" }).locator(":scope > li");
  await expect(threads.filter({ hasText: COMMENT_BODY })).toHaveCount(1);

  const listed = await staff.get(`/api/v1/tasks/${encodeURIComponent(loop.taskId)}/comments?limit=100`);
  expect(listed.status()).toBe(200);
  const comment = ((await listed.json()) as { items: CommentThread[] }).items.find((thread) => thread.body.startsWith(COMMENT_BODY));
  expect(comment, "the posted comment").toBeDefined();
  expect(comment!.mentions.map((person) => person.id)).toEqual([loop.directorId]);
  loop.commentId = comment!.id;

  // Exactly one item for the mention; the author gets none.
  const mentioned = (await inboxItems(director)).filter((item) => item.kind === "mentioned" && item.task?.id === loop.taskId);
  expect(mentioned).toHaveLength(1);
  expect(mentioned[0]?.commentId).toBe(loop.commentId);
  expect((await inboxItems(staff)).filter((item) => item.kind === "mentioned" && item.task?.id === loop.taskId)).toHaveLength(0);

  await signIn(page, DIRECTOR);
  await page.goto("/app/inbox?tab=updates");
  await expect(inboxMain(page).locator("[data-inbox-list-state]")).toHaveAttribute("data-inbox-list-state", "ready");
  const rows = inboxMain(page)
    .locator("[data-slot=inbox-item]")
    .filter({ has: page.locator("[data-slot=inbox-title]", { hasText: TASK_TITLE }) });
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute("data-kind", "mentioned");
  await expect(rows.first().locator("[data-slot=inbox-kind]")).toHaveText("Mentioned you");
  await expect(rows.first().locator("[data-slot=inbox-actor]")).toHaveText(STAFF.name);
  await snapshotScreen(page, "inbox-mention");
  expect(errors).toEqual([]);
});

test("7. the unrelated Ops Staff gets 404 on the task, its file, its comments and the update, and no inbox item", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const probes = [
    `/api/v1/tasks/${encodeURIComponent(loop.taskId)}`,
    `/files/${encodeURIComponent(loop.fileId)}`,
    `/files/${encodeURIComponent(loop.fileId)}/revisions/${encodeURIComponent(loop.revisionId)}`,
    `/api/v1/tasks/${encodeURIComponent(loop.taskId)}/comments`,
    `/api/v1/updates/${encodeURIComponent(loop.updateId)}`,
    `/api/v1/updates/${encodeURIComponent(loop.updateId)}/comments`,
  ];
  // Positive control: the Director reads every one of them.
  for (const probe of probes) {
    expect((await director.get(probe)).status(), `Director ${probe}`).toBe(200);
  }

  const ops = await openPersonaApi(STAFF_OPS);
  try {
    for (const probe of probes) {
      const response = await ops.get(probe);
      expect(response.status(), `Ops Staff ${probe}`).toBe(404);
      const body = await response.text();
      for (const secret of [TASK_TITLE, UPDATE_SUMMARY, COMMENT_BODY, EVIDENCE_FILENAME, DELIVERY_PROJECT_NAME]) {
        expect(body, `Ops Staff ${probe} leaks`).not.toContain(secret);
      }
    }
    // A reply to the comment is refused the same way, before any write.
    const reply = await ops.post(`/api/v1/tasks/${encodeURIComponent(loop.taskId)}/comments`, {
      headers: { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() },
      data: { body: "Synthetic Ops reply.", replyToCommentId: loop.commentId, mentionUserIds: [] },
    });
    expect(reply.status(), "Ops Staff comment reply").toBe(404);

    // No inbox item for the task, the comment or the update; nothing in the check-in.
    const items = await inboxItems(ops);
    expect(
      items.filter(
        (item) => item.task?.id === loop.taskId || item.update?.id === loop.updateId || item.commentId === loop.commentId,
      ),
    ).toEqual([]);
    const checkin = await readTodayCheckin(ops);
    expect(checkin.autoList.map((entry) => entry.task.id)).not.toContain(loop.taskId);
  } finally {
    await ops.dispose();
  }

  await signIn(page, STAFF_OPS);
  await page.goto(`/app/tasks/${encodeURIComponent(loop.taskId)}`);
  const detail = page.locator("[data-task-detail='page']");
  await expect(detail).toHaveAttribute("data-task-state", "not-found");
  await expect(detail).toContainText("This task is not available.");
  expect(await page.content()).not.toContain(TASK_TITLE);
  await snapshotScreen(page, "ops-not-found");

  for (const tab of ["action", "updates"] as const) {
    await page.goto(tab === "action" ? "/app/inbox" : "/app/inbox?tab=updates");
    await expect(inboxMain(page).locator("[data-inbox-list-state]")).toHaveAttribute(
      "data-inbox-list-state",
      /^(ready|empty)$/,
    );
    await expect(inboxMain(page), tab).not.toContainText(TASK_TITLE);
    await expect(inboxMain(page), tab).not.toContainText(DELIVERY_PROJECT_NAME);
  }
  expect(errors).toEqual([]);
});
