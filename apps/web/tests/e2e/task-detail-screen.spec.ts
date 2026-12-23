import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { findProject } from "./project-overview-fixture";
import { addDays, addDependency, addUrlEvidence, createDeliveryProject, transitionTask, wibToday } from "./task-detail-fixture";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  userIdOf,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-068: UI-06 task detail with the seeded Delivery personas (TASK-041,
// seed v2 TASK-066). The spec creates its own Delivery project (TASK-091
// fixture, owned by the Delivery Director) and its tasks through the Worker
// API, so no seeded project or task other suites read is changed. Proves the Staff start →
// URL evidence → submit flow, submit refused without evidence, a Director
// requesting changes then accepting, no Accept for the Staff assignee,
// reopen needing a reason, a failed upload leaving no evidence row, the
// `409` reload, the neutral not-found, and drawer/full-page parity with
// focus return at 390, 1366 and 1536 px. TASK-091 adds the Dependencies
// section (a Director adds a predecessor, a cycle is refused `422` inline,
// Start needs an override reason; Staff sees no dependency or override
// control and Start waits with the reason), the Milestone chip and the Reopen
// notice naming the dependent task and verified milestone it invalidates.
// `TaskDetailSheet` is captured over the project's Tasks list (a row opens
// it with `?task=`). `gate:task-detail` gates the snapshots written to
// `design/compare/ui-gate/task-detail`; the sheet must stay within the UI
// gate's eight page sections (`section-count`).

const GATE_GROUP = "task-detail";
/** With `TASK_DETAIL_EVIDENCE_DIR` set (e.g. `docs/evidence/task-068`), the narrow and wide PNGs are written there. */
const EVIDENCE_DIR = process.env.TASK_DETAIL_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
const CYCLE_MESSAGE = "This link would create a dependency cycle.";

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF = SEED_E2E_PERSONAS.staffDelivery;
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;

interface TaskRow {
  id: string;
  title: string;
  version: number;
  status: string;
}

interface Fixture {
  director: APIRequestContext;
  staff: APIRequestContext;
  projectId: string;
  staffId: string;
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
    projectId: (await createDeliveryProject("Task Detail", await userIdOf(director))).id,
    staffId: await userIdOf(staff),
  };
});

test.afterAll(async () => {
  await fixture.director.dispose();
  await fixture.staff.dispose();
});

function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

async function readTask(api: APIRequestContext, taskId: string): Promise<TaskRow> {
  const response = await api.get(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { task: TaskRow }).task;
}

async function transition(api: APIRequestContext, taskId: string, to: string, reason?: string): Promise<TaskRow> {
  const current = await readTask(api, taskId);
  const response = await api.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/transitions`, {
    headers: commandHeaders(),
    data: { to, expectedVersion: current.version, ...(reason ? { reason } : {}) },
  });
  expect(response.status(), `transition to ${to}`).toBe(200);
  return ((await response.json()) as { task: TaskRow }).task;
}

/** A fresh Delivery task assigned to the Delivery Staff, moved to `status` (backlog, ready or in_progress). */
async function createTask(
  title: string,
  status: "backlog" | "ready" | "in_progress",
  options: { assigned?: boolean } = {},
): Promise<TaskRow> {
  const assigned = options.assigned ?? true;
  const response = await fixture.director.post(`/api/v1/projects/${encodeURIComponent(fixture.projectId)}/tasks`, {
    headers: commandHeaders(),
    data: {
      title: `${title} ${randomUUID().slice(0, 6)}`,
      description: "Synthetic task detail check.",
      priority: 1,
      ...(assigned ? { assigneeUserId: fixture.staffId } : {}),
    },
  });
  expect(response.status(), "task create").toBe(201);
  let task = ((await response.json()) as { task: TaskRow }).task;
  if (status !== "backlog") task = await transition(fixture.director, task.id, "ready");
  if (status === "in_progress") task = await transition(fixture.staff, task.id, "in_progress");
  return task;
}

async function openTask(page: Page, persona: Persona, taskId: string, viewport = DESKTOP): Promise<Locator> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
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

test("Staff starts, adds URL evidence and submits; submit is refused without evidence; no Accept for the assignee", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Draft the onboarding email", "ready");
  const detail = await openTask(page, STAFF, task.id);

  // Status, priority and Blocked are separate labelled values.
  await expect(field(detail, "Status")).toHaveText("Ready");
  await expect(field(detail, "Priority")).toHaveText("P1 High");
  await expect(field(detail, "Blocked")).toHaveText("Not blocked");
  await expect(field(detail, "Assignee")).toContainText(STAFF.name);
  await expect(detail.locator("[role=progressbar], progress")).toHaveCount(0);
  await expect(action(detail, "Accept")).toHaveCount(0);

  await action(detail, "Start").click();
  const startDialog = taskDialog(page, "transition-in_progress");
  await expect(startDialog).toBeVisible();
  await startDialog.getByRole("button", { name: "Start" }).click();
  await expect(startDialog).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In progress");
  // Focus returns to a stable control once Start has left the toolbar.
  await expect(detail.locator("[data-task-status-value]")).toBeFocused();

  // Submit for review is refused without ready evidence, with the reason shown.
  const submit = action(detail, "Submit for review");
  await expect(submit).toBeDisabled();
  await expect(detail.locator("[data-task-submit-reason]")).toHaveText(
    "Add at least one evidence link or file before submitting for review.",
  );
  await expect(detail.locator("[data-evidence-empty]")).toBeVisible();
  await expect(action(detail, "Accept")).toHaveCount(0);

  await detail.getByRole("button", { name: "Add link" }).click();
  const linkDialog = taskDialog(page, "add-link");
  await linkDialog.getByLabel("URL").fill("https://deliverables.example.test/onboarding-email");
  await linkDialog.getByLabel("Label (optional)").fill("Onboarding email draft");
  await linkDialog.getByRole("button", { name: "Add link" }).click();
  await expect(linkDialog).toBeHidden();
  await expect(detail.getByRole("button", { name: "Add link" })).toBeFocused();
  const row = detail.locator("[data-evidence-list] li").first();
  await expect(row).toContainText("Onboarding email draft");
  await expect(row.locator("[data-evidence-host]")).toHaveText("deliverables.example.test");

  await expect(submit).toBeEnabled();
  await submit.click();
  const submitDialog = taskDialog(page, "transition-in_review");
  await expect(submitDialog.getByRole("region", { name: "Evidence for review" })).toContainText("Onboarding email draft");
  await submitDialog.getByRole("button", { name: "Submit for review" }).click();
  await expect(submitDialog).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In review");
  await expect(detail.getByRole("button", { name: "Add link" })).toHaveCount(0);
  await expect(detail).toContainText("Evidence and checklist are locked while the task is in review.");
  // The Staff assignee never sees Accept (no self sign-off).
  await expect(action(detail, "Accept")).toHaveCount(0);
  // The assignee may still edit the description (`allowedActions.edit`); no status change is offered.
  await expect(detail.locator("[data-task-actions] button")).toHaveText(["Edit"]);
  expect(errors).toEqual([]);
});

test("a gate refusal from the API shows inline in the dialog", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Collect partner logos", "in_progress");
  const detail = await openTask(page, STAFF, task.id);
  await detail.getByRole("button", { name: "Add link" }).click();
  await taskDialog(page, "add-link").getByLabel("URL").fill("https://deliverables.example.test/logos");
  await taskDialog(page, "add-link").getByRole("button", { name: "Add link" }).click();
  await expect(taskDialog(page, "add-link")).toBeHidden();
  await action(detail, "Submit for review").click();
  const submitDialog = taskDialog(page, "transition-in_review");
  await expect(submitDialog).toBeVisible();

  // The evidence is withdrawn elsewhere while the dialog is open.
  const fresh = (await (await fixture.staff.get(`/api/v1/tasks/${task.id}`)).json()) as {
    task: { evidence: { id: string; version: number }[] };
  };
  const evidence = fresh.task.evidence[0];
  expect(evidence).toBeDefined();
  const withdrawn = await fixture.staff.post(`/api/v1/tasks/${task.id}/evidence/${evidence?.id}/withdraw`, {
    headers: commandHeaders(),
    data: { expectedVersion: evidence?.version },
  });
  expect(withdrawn.status()).toBe(200);

  await submitDialog.getByRole("button", { name: "Submit for review" }).click();
  // Withdrawing evidence does not change the task version, so the API's gate
  // (422 TRANSITION_REJECTED, EVIDENCE_REQUIRED) refuses it, shown inline.
  const gate = submitDialog.locator("[data-task-gate]");
  await expect(gate).toHaveText("Add at least one evidence link or file before submitting for review.");
  await expect(submitDialog.getByRole("button", { name: "Submit for review" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(field(detail, "Status")).toHaveText("In progress");
  expect(errors).toEqual([]);
});

test("a Director requests changes, then accepts; reopening a done task needs a reason", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Proofread release notes", "in_progress");
  const evidence = await fixture.staff.post(`/api/v1/tasks/${task.id}/evidence`, {
    headers: commandHeaders(),
    data: { kind: "external_url", url: "https://deliverables.example.test/release-notes", label: "Release notes" },
  });
  expect(evidence.status()).toBe(201);
  await transition(fixture.staff, task.id, "in_review");

  const detail = await openTask(page, DIRECTOR, task.id);
  await expect(field(detail, "Status")).toHaveText("In review");
  await action(detail, "Request changes").click();
  const changes = taskDialog(page, "transition-in_progress");
  await expect(changes.getByLabel("Reason (optional)")).toBeVisible();
  await changes.getByLabel("Reason (optional)").fill("Fix the release date wording.");
  await changes.getByRole("button", { name: "Request changes" }).click();
  await expect(changes).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In progress");
  // Request changes keeps the evidence.
  await expect(detail.locator("[data-evidence-list] li")).toHaveCount(1);
  await expect(detail.locator("[data-activity-list]")).toContainText("Reason: Fix the release date wording.");

  await transition(fixture.staff, task.id, "in_review");
  await page.reload();
  await expect(field(detail, "Status")).toHaveText("In review");
  await action(detail, "Accept").click();
  await taskDialog(page, "transition-done").getByRole("button", { name: "Accept" }).click();
  await expect(taskDialog(page, "transition-done")).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("Done");

  // Read-only done: no evidence or checklist writes, only Reopen.
  await expect(detail.getByRole("button", { name: "Add link" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Upload file" })).toHaveCount(0);
  await expect(detail).toContainText("This task is done. Evidence and checklist are read-only.");
  await action(detail, "Reopen").click();
  const reopen = taskDialog(page, "transition-in_progress");
  let transitionRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/transitions")) transitionRequests += 1;
  });
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen.getByText("Enter a reason.")).toBeVisible();
  await expect(reopen.getByLabel("Reason")).toHaveAttribute("aria-invalid", "true");
  expect(transitionRequests).toBe(0);
  await reopen.getByLabel("Reason").fill("The client found a typo after sign-off.");
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In progress");
  expect(transitionRequests).toBe(1);
  expect(errors).toEqual([]);
});

test("a failed upload leaves no evidence row; a valid PDF is uploaded and listed", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Attach acceptance notes", "in_progress");
  const detail = await openTask(page, STAFF, task.id);

  await detail.getByRole("button", { name: "Upload file" }).click();
  const upload = taskDialog(page, "upload-file");
  await upload.getByLabel("File").setInputFiles({
    name: "not-really.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("plain text pretending to be a PDF"),
  });
  const failed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/files" && response.request().method() === "POST",
  );
  await upload.getByRole("button", { name: "Upload and add" }).click();
  expect((await failed).status()).toBe(422);
  await expect(upload.locator("[data-upload-error]")).toBeVisible();
  await expect(upload).toBeVisible();
  // Nothing was linked: the evidence list is still empty behind the dialog.
  const fresh = (await (await fixture.staff.get(`/api/v1/tasks/${task.id}`)).json()) as { task: { evidence: unknown[] } };
  expect(fresh.task.evidence).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(upload).toBeHidden();
  await expect(detail.locator("[data-evidence-empty]")).toBeVisible();
  await expect(detail.locator("[data-evidence-list]")).toHaveCount(0);

  const pdf = Buffer.from("%PDF-1.4\n% synthetic acceptance notes\n%%EOF\n");
  await detail.getByRole("button", { name: "Upload file" }).click();
  await upload.getByLabel("File").setInputFiles({ name: "acceptance-notes.pdf", mimeType: "application/pdf", buffer: pdf });
  await upload.getByRole("button", { name: "Upload and add" }).click();
  await expect(upload).toBeHidden();
  const row = detail.locator("[data-evidence-list] li").first();
  await expect(row).toContainText("acceptance-notes.pdf");
  await expect(row.locator("[data-evidence-file-meta]")).toHaveText(`PDF · ${pdf.byteLength} B`);
  expect(errors).toEqual([]);
});

test("a 409 reloads the task and shows what changed; the retry then succeeds", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Update help centre articles", "ready");
  const detail = await openTask(page, STAFF, task.id);
  await action(detail, "Start").click();
  const startDialog = taskDialog(page, "transition-in_progress");
  await expect(startDialog).toBeVisible();

  const current = await readTask(fixture.director, task.id);
  const edit = await fixture.director.patch(`/api/v1/tasks/${task.id}`, {
    headers: commandHeaders(),
    data: { expectedVersion: current.version, priority: 0 },
  });
  expect(edit.status()).toBe(200);

  await startDialog.getByRole("button", { name: "Start" }).click();
  const conflict = startDialog.locator("[data-task-conflict]");
  await expect(conflict).toContainText("This task changed after you opened this dialog.");
  await expect(conflict).toContainText("Priority: P1 High → P0 Urgent");
  await expect(field(detail, "Priority")).toHaveText("P0 Urgent");
  await expect(field(detail, "Status")).toHaveText("Ready");
  await startDialog.getByRole("button", { name: "Start" }).click();
  await expect(startDialog).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In progress");
  expect(errors).toEqual([]);
});

test("a Director assigns through the person picker inside the dialog", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Triage partner logo request", "backlog", { assigned: false });
  const detail = await openTask(page, DIRECTOR, task.id);
  await expect(field(detail, "Assignee")).toHaveText("Unassigned");
  await action(detail, "Assign").click();
  const dialog = taskDialog(page, "assign");
  const picker = dialog.getByRole("combobox", { name: "New assignee" });
  await picker.fill(STAFF.name.slice(0, 5));
  await picker.press("ArrowDown");
  const option = dialog.getByRole("option", { name: STAFF.name });
  await expect(option).toHaveAttribute("aria-selected", "true");
  // The list is not clipped by the dialog: the option's centre hits the option.
  const box = await option.boundingBox();
  expect(box).not.toBeNull();
  const hit = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest("[role=option]")?.textContent ?? null,
    { x: (box?.x ?? 0) + (box?.width ?? 0) / 2, y: (box?.y ?? 0) + (box?.height ?? 0) / 2 },
  );
  expect(hit).toBe(STAFF.name);
  await picker.press("Enter");
  await expect(dialog.locator("[data-assign-choice]")).toHaveText(`Chosen: ${STAFF.name}`);
  await dialog.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(field(detail, "Assignee")).toContainText(STAFF.name);
  await expect(action(detail, "Reassign")).toBeFocused();
  expect(errors).toEqual([]);
});

test("a hidden or unknown task id shows the neutral not-found", async ({ page }) => {
  const task = await createTask("Hidden from Ops", "backlog");
  await page.setViewportSize(DESKTOP);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), STAFF_OPS);
  for (const id of [task.id, "synthetic-task-missing"]) {
    await page.goto(`/app/tasks/${encodeURIComponent(id)}`);
    const detail = page.locator("[data-task-detail='page']");
    await expect(detail).toHaveAttribute("data-task-state", "not-found");
    await expect(detail).toContainText("This task is not available.");
    expect(await detail.innerText()).not.toContain(id);
  }
});

test("the seeded needs-reassignment task says so and offers Assign to the owner", async ({ page }) => {
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const project = await findProject(owner, "Office Network Refresh");
    const list = await owner.get(`/api/v1/projects/${project.id}/tasks?q=${encodeURIComponent("network maintenance window")}`);
    const items = ((await list.json()) as { items: { id: string; needsReassignment: boolean }[] }).items;
    const seeded = items.find((item) => item.needsReassignment);
    expect(seeded, "seeded needs-reassignment task").toBeDefined();
    const detail = await openTask(page, OWNER_PERSONA, seeded?.id ?? "");
    await expect(detail.locator("[data-task-needs-reassignment]")).toContainText("Needs reassignment");
    await expect(field(detail, "Assignee")).toContainText("Needs reassignment");
    await expect(action(detail, "Assign")).toBeVisible();
    await saveUiGateSnapshot(page, GATE_GROUP, "needs-reassignment");
  } finally {
    await owner.dispose();
  }
});

/** Visible field labels and values, then the action names, of one detail. */
async function detailSummary(detail: Locator): Promise<{ fields: string[]; actions: string[] }> {
  const fields = await detail.locator("[data-task-fields] > div").allInnerTexts();
  const actions = await detail.locator("[data-task-actions] button").allInnerTexts();
  return { fields: fields.map((text) => text.replace(/\s+/g, " ").trim()), actions };
}

function tasksListPath(projectId: string): string {
  return `/app/projects/${encodeURIComponent(projectId)}/tasks`;
}

test("drawer over the Tasks list and full page render the same detail; the sheet returns focus on close at 390, 1366 and 1536 px", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Review account settings flow", "in_progress");
  const added = await fixture.staff.post(`/api/v1/tasks/${task.id}/evidence`, {
    headers: commandHeaders(),
    data: { kind: "external_url", url: "https://deliverables.example.test/account-settings", label: "Settings flow walkthrough" },
  });
  expect(added.status()).toBe(201);
  const checklist = await fixture.director.post(`/api/v1/tasks/${task.id}/checklist`, {
    headers: commandHeaders(),
    data: { label: "Screens match the agreed copy", required: true },
  });
  expect(checklist.status()).toBe(201);

  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), DIRECTOR);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.goto(`/app/tasks/${encodeURIComponent(task.id)}`);
    const pageDetail = page.locator("[data-task-detail='page']");
    await expect(pageDetail).toHaveAttribute("data-task-state", "ready");
    await expect(pageDetail.locator("[data-activity-list]")).toBeVisible();
    const fromPage = await detailSummary(pageDetail);
    expect(fromPage.actions).toEqual(["Submit for review", "Cancel task", "Reassign", "Edit"]);
    await saveUiGateSnapshot(page, GATE_GROUP, "page");
    if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `task-detail-page-${viewport.width}.png`), fullPage: true });

    // The sheet opens from the project's Tasks list, which stays behind it.
    await page.goto(tasksListPath(fixture.projectId));
    const list = page.locator("main[data-route-id='/app/projects/$projectId/tasks'] [data-tasks-content]");
    await expect(list).toHaveAttribute("data-tasks-state", "ready");
    const opener = list.getByRole("button", { name: task.title, exact: true }).first();
    await opener.focus();
    await page.keyboard.press("Enter");
    const sheet = page.locator("[data-task-detail-sheet]");
    await expect(sheet).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`[?&]task=${task.id}(&|$)`));
    const sheetDetail = sheet.locator("[data-task-detail='sheet']");
    await expect(sheetDetail).toHaveAttribute("data-task-state", "ready");
    await expect(sheetDetail.locator("[data-activity-list]")).toBeVisible();
    await expect(sheet.getByRole("heading", { name: /Review account settings flow/ })).toBeVisible();
    expect(await detailSummary(sheetDetail)).toEqual(fromPage);
    await expect(sheetDetail.locator("[data-task-full-page]")).toBeVisible();

    const box = await sheet.boundingBox();
    expect(box).not.toBeNull();
    if (viewport.width < 768) {
      // Full screen below 768 px.
      expect(Math.round(box?.x ?? -1)).toBe(0);
      expect(Math.round(box?.width ?? 0)).toBe(viewport.width);
      expect(Math.round(box?.height ?? 0)).toBe(viewport.height);
    } else {
      // A right sheet from 1024 px: flush right, the page visible to its left.
      expect(Math.round((box?.x ?? 0) + (box?.width ?? 0))).toBe(viewport.width);
      expect(box?.x ?? 0).toBeGreaterThan(viewport.width / 3);
    }
    await page.waitForTimeout(600); // let the open animation settle before the snapshot
    await saveUiGateSnapshot(page, GATE_GROUP, "sheet");
    if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `task-detail-sheet-${viewport.width}.png`) });

    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page).not.toHaveURL(/[?&]task=/);
    await expect(opener).toBeFocused();
  }
  expect(errors).toEqual([]);
});

/** Gate snapshot `<name>-<width>.html` at 390, 1366 and 1536 px (narrow and wide PNGs with `TASK_DETAIL_EVIDENCE_DIR`), back at 1366 px. */
async function snapshotAtGateWidths(page: Page, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(300); // let layout and any dialog animation settle
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `task-detail-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

function dependencies(detail: Locator): Locator {
  return detail.locator("[data-task-section='dependencies']");
}

test("dependencies: a Director adds a predecessor, a cycle is refused inline (422), Start needs an override reason; Staff sees no dependency control and Start waits", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const first = await createTask("Draft the dieline", "in_progress");
  const second = await createTask("Print the dieline", "ready");

  // The Director adds the first task as a predecessor of the second.
  let detail = await openTask(page, DIRECTOR, second.id);
  await expect(dependencies(detail).locator("[data-dependencies-empty]")).toHaveText("No dependencies.");
  await dependencies(detail).getByRole("button", { name: "Add predecessor" }).click();
  const add = taskDialog(page, "add-dependency");
  await add.getByRole("combobox", { name: "Must finish first" }).click();
  await page.getByRole("option", { name: first.title }).click();
  await add.getByRole("button", { name: "Add predecessor" }).click();
  await expect(add).toBeHidden();
  await expect(dependencies(detail).getByRole("button", { name: "Add predecessor" })).toBeFocused();
  const predecessor = dependencies(detail).locator(`[data-dependency-list='predecessors'] [data-dependency-task='${first.id}']`);
  await expect(predecessor).toContainText(first.title);
  await expect(predecessor.locator("[data-dependency-finished]")).toHaveText("Not finished");
  await expect(predecessor.locator("[data-slot=task-status]")).toHaveText("In progress");
  await snapshotAtGateWidths(page, "dependencies");

  // The reverse link closes a cycle: 422 inline at the chosen task, nothing added.
  detail = await openTask(page, DIRECTOR, first.id);
  await expect(dependencies(detail).locator(`[data-dependency-list='successors'] [data-dependency-task='${second.id}']`)).toBeVisible();
  await dependencies(detail).getByRole("button", { name: "Add predecessor" }).click();
  await add.getByRole("combobox", { name: "Must finish first" }).click();
  await page.getByRole("option", { name: second.title }).click();
  await add.getByRole("button", { name: "Add predecessor" }).click();
  await expect(add.locator("[data-dependency-error]")).toHaveText(CYCLE_MESSAGE);
  await expect(add.getByRole("combobox", { name: "Must finish first" })).toHaveAttribute("aria-invalid", "true");
  await snapshotAtGateWidths(page, "dependency-cycle");
  await page.keyboard.press("Escape");
  await expect(add).toBeHidden();
  const listed = await fixture.director.get(`/api/v1/projects/${fixture.projectId}/dependencies?limit=100`);
  const links = ((await listed.json()) as { items: { predecessor: { id: string }; successor: { id: string } }[] }).items;
  expect(links.filter((item) => [first.id, second.id].includes(item.successor.id))).toHaveLength(1);

  // Staff reads the links but has no add, remove or override; Start waits with the reason.
  await page.context().clearCookies();
  detail = await openTask(page, STAFF, second.id);
  await expect(dependencies(detail).locator(`[data-dependency-task='${first.id}']`)).toBeVisible();
  await expect(dependencies(detail).locator("[data-dependency-action]")).toHaveCount(0);
  await expect(dependencies(detail).getByRole("button")).toHaveCount(0);
  await expect(action(detail, "Start")).toBeDisabled();
  await expect(detail.locator("[data-task-start-reason]")).toHaveText(
    `This task waits for “${first.title}” to finish. A Director, a CTO or the owner can start it early with a reason.`,
  );
  await snapshotAtGateWidths(page, "dependency-staff");

  // The Director starts it anyway: the override reason is mandatory and recorded.
  await page.context().clearCookies();
  detail = await openTask(page, DIRECTOR, second.id);
  await action(detail, "Start").click();
  const start = taskDialog(page, "transition-in_progress");
  await expect(start.locator("[data-start-override-notice]")).toContainText(`“${first.title}”`);
  let transitionRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/transitions")) transitionRequests += 1;
  });
  await start.getByRole("button", { name: "Start" }).click();
  await expect(start.getByText("Enter why this task starts before its predecessors finish.")).toBeVisible();
  expect(transitionRequests).toBe(0);
  await start.getByLabel("Override reason").fill("The printer slot is booked for today.");
  await start.getByRole("button", { name: "Start" }).click();
  await expect(start).toBeHidden();
  expect(transitionRequests).toBe(1);
  await expect(field(detail, "Status")).toHaveText("In progress");
  await expect(detail.locator("[data-activity-list]")).toContainText("started the task despite an incomplete dependency");
  await expect(detail.locator("[data-activity-list]")).toContainText("Reason: The printer slot is booked for today.");

  // The Director removes the link.
  await dependencies(detail).locator(`[data-dependency-task='${first.id}']`).getByRole("button", { name: /^Remove/ }).click();
  const remove = taskDialog(page, "remove-dependency");
  await remove.getByRole("button", { name: "Remove dependency" }).click();
  await expect(remove).toBeHidden();
  await expect(dependencies(detail).locator("[data-dependencies-empty]")).toBeVisible();
  expect(errors).toEqual([]);
});

/** Moves a started task through evidence, review and the Director's sign-off. */
async function completeTask(taskId: string): Promise<void> {
  await addUrlEvidence(fixture.staff, taskId, "Delivered file");
  await transitionTask(fixture.staff, taskId, "in_review");
  await transitionTask(fixture.director, taskId, "done");
}

test("reopen names the dependent task and verified milestone it invalidates; the milestone chip shows the link", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  // A baseline with one milestone on this spec's own project (finite, Director-owned).
  const project = (await (await fixture.director.get(`/api/v1/projects/${fixture.projectId}`)).json()) as {
    project: { version: number };
  };
  const milestoneName = `Print run approved ${randomUUID().slice(0, 4)}`;
  const baseline = await fixture.director.post(`/api/v1/projects/${fixture.projectId}/baselines`, {
    headers: commandHeaders(),
    data: {
      expectedVersion: project.project.version,
      addMilestones: [{ name: milestoneName, weight: 100, targetDate: addDays(wibToday(), 14) }],
    },
  });
  expect(baseline.status(), `baseline: ${await baseline.text()}`).toBe(201);

  const upstream = await createTask("Approve the proof", "in_progress");
  const downstream = await createTask("Run the print job", "ready");
  await addDependency(fixture.director, downstream.id, upstream.id);
  await completeTask(upstream.id);
  await transitionTask(fixture.staff, downstream.id, "in_progress");
  await completeTask(downstream.id);

  const milestones = (await (await fixture.director.get(`/api/v1/projects/${fixture.projectId}/milestones`)).json()) as {
    milestones: { id: string; name: string; version: number }[];
  };
  const milestone = milestones.milestones.find((item) => item.name === milestoneName);
  expect(milestone, "the fixture milestone").toBeDefined();
  const linked = await fixture.director.put(`/api/v1/projects/${fixture.projectId}/milestones/${milestone?.id}/tasks`, {
    headers: commandHeaders(),
    data: { expectedVersion: milestone?.version, add: [{ taskId: downstream.id, required: true }] },
  });
  expect(linked.status(), `milestone link: ${await linked.text()}`).toBe(200);
  const linkedVersion = ((await linked.json()) as { milestone: { version: number } }).milestone.version;
  const verified = await fixture.director.post(`/api/v1/projects/${fixture.projectId}/milestones/${milestone?.id}/verify`, {
    headers: commandHeaders(),
    data: { expectedVersion: linkedVersion },
  });
  expect(verified.status(), `milestone verify: ${await verified.text()}`).toBe(200);

  // The linked task shows the milestone chip with its status and link kind.
  let detail = await openTask(page, DIRECTOR, downstream.id);
  await expect(field(detail, "Milestone").locator("[data-task-milestone-chip]")).toHaveText(milestoneName);
  await expect(field(detail, "Milestone").locator("[data-task-milestone-status]")).toHaveText(
    "Verified · Required for verification",
  );
  await snapshotAtGateWidths(page, "milestone");

  // Reopening the upstream task names what moves back.
  detail = await openTask(page, DIRECTOR, upstream.id);
  await expect(field(detail, "Milestone")).toHaveText("No milestone");
  await action(detail, "Reopen").click();
  const reopen = taskDialog(page, "transition-in_progress");
  const notice = reopen.locator("[data-reopen-notice='impact']");
  await expect(notice.locator(`[data-reopen-successor='${downstream.id}']`)).toHaveText(downstream.title);
  await expect(notice.locator(`[data-reopen-milestone='${milestone?.id}']`)).toHaveText(milestoneName);
  await snapshotAtGateWidths(page, "reopen-notice");
  await reopen.getByLabel("Reason").fill("The proof had the wrong bleed.");
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In progress");

  // The API moved the successor back and returned the milestone to Active.
  const after = (await (await fixture.director.get(`/api/v1/tasks/${downstream.id}`)).json()) as {
    task: { status: string; milestone: { status: string } | null };
  };
  expect(after.task.status).toBe("in_progress");
  expect(after.task.milestone?.status).toBe("active");
  expect(errors).toEqual([]);
});
