import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { wibTodayDate } from "./inbox-fixture";
import { createDeliveryProject } from "./task-detail-fixture";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { openPersonaApi, signInPersona, useSyntheticClientIp, userIdOf, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-073: the UI-06 blockers panel and comment thread inside task detail,
// with the seeded Delivery personas (seed v2, TASK-066). The spec creates its
// own Delivery project (TASK-091 fixture, owned by the Delivery Director) and
// its tasks through the Worker API, so no seeded record other suites read is
// changed. Proves a
// Staff-raised required blocker showing Blocked and refusing the Director's
// Accept with the blocker named, resolution with a reason then acceptance,
// blocker actions offered only to the actors the API allows (Staff: none on
// another person's blocker; the leader: Mark mitigating and Resolve), a
// mention creating exactly one inbox item for the mentioned persona, a reply,
// and no comment edit or delete control. TASK-103: a failed
// Assign retried from the same dialog sends the same key. TASK-091: blocker controls follow
// the API's `allowedActions` only (a mocked answer flips them for both
// personas), and an assigned comment moves Open → Acknowledged → Resolved →
// Open (reopen with a reason, `409` reload) through the kit
// `AssignedCommentBar` without changing the task. `gate:task-collab` gates the
// snapshots written to `design/compare/ui-gate/task-collab` (no blockers;
// open, mitigating and resolved with comments; the Accept refusal; at 390,
// 1366 and 1536 px); with `TASK_COLLAB_EVIDENCE_DIR` set (e.g. `docs/evidence/task-073`)
// the narrow and wide PNGs are written there.

const GATE_GROUP = "task-collab";
const EVIDENCE_DIR = process.env.TASK_COLLAB_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF = SEED_E2E_PERSONAS.staffDelivery;

interface TaskRow {
  id: string;
  version: number;
  status: string;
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
    projectId: (await createDeliveryProject("Task Collab", await userIdOf(director))).id,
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
  expect(response.status(), `transition to ${to}: ${await response.text()}`).toBe(200);
  return ((await response.json()) as { task: TaskRow }).task;
}

/** A fresh Delivery task assigned to the Delivery Staff and started by them. */
async function createStartedTask(title: string): Promise<TaskRow> {
  const response = await fixture.director.post(`/api/v1/projects/${encodeURIComponent(fixture.projectId)}/tasks`, {
    headers: commandHeaders(),
    data: {
      title: `${title} ${randomUUID().slice(0, 6)}`,
      description: "Synthetic blockers and comments check.",
      priority: 1,
      assigneeUserId: fixture.staffId,
    },
  });
  expect(response.status(), "task create").toBe(201);
  const task = ((await response.json()) as { task: TaskRow }).task;
  await transition(fixture.director, task.id, "ready");
  return transition(fixture.staff, task.id, "in_progress");
}

/** The Staff adds URL evidence and submits the task for review. */
async function submitForReview(taskId: string): Promise<void> {
  const evidence = await fixture.staff.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/evidence`, {
    headers: commandHeaders(),
    data: { kind: "external_url", url: "https://deliverables.example.test/portal-copy", label: "Portal copy" },
  });
  expect(evidence.status()).toBe(201);
  await transition(fixture.staff, taskId, "in_review");
}

interface RaisedBlocker {
  id: string;
  version: number;
}

async function raiseBlocker(
  api: APIRequestContext,
  taskId: string,
  input: { impact: string; nextAction: string; ownerUserId?: string; required?: boolean; critical?: boolean },
): Promise<RaisedBlocker> {
  const response = await api.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/blockers`, {
    headers: commandHeaders(),
    data: { followUpDate: wibTodayDate(), ...input },
  });
  expect(response.status(), `raise blocker: ${await response.text()}`).toBe(201);
  return ((await response.json()) as { blocker: RaisedBlocker }).blocker;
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

function blockers(detail: Locator): Locator {
  return detail.locator("[data-task-section='blockers']");
}

function blockerRow(detail: Locator, id: string): Locator {
  return blockers(detail).locator(`[data-blocker-id='${id}']`);
}

/** Section names in rendered order. */
async function sectionOrder(detail: Locator): Promise<string[]> {
  return detail.locator("[data-task-section]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-section") ?? ""));
}

test("a Staff required blocker shows Blocked and refuses the Director's Accept with the blocker named; resolving it lets Accept through", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createStartedTask("Publish the portal welcome copy");
  const impact = `Client brand assets are missing ${randomUUID().slice(0, 4)}`;

  const staffDetail = await openTask(page, STAFF, task.id);
  expect(await sectionOrder(staffDetail)).toEqual(["checklist", "blockers", "dependencies", "evidence", "activity", "comments"]);
  await expect(blockers(staffDetail).locator("[data-blockers-empty]")).toHaveText("No blockers.");
  await expect(field(staffDetail, "Blocked")).toHaveText("Not blocked");

  // Raise: owner chosen through the kit PersonPicker; required by default.
  await blockers(staffDetail).getByRole("button", { name: "Raise blocker" }).click();
  const raise = taskDialog(page, "raise-blocker");
  await expect(raise).toBeVisible();
  let blockerRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/blockers")) blockerRequests += 1;
  });
  await raise.getByRole("button", { name: "Raise blocker" }).click();
  await expect(raise.getByText("Describe the impact.")).toBeVisible();
  await expect(raise.getByText("Choose a follow-up date.")).toBeVisible();
  expect(blockerRequests).toBe(0);
  await raise.getByLabel("Impact").fill(impact);
  await raise.getByLabel("Next action").fill("Ask the client contact for the logo pack");
  const owner = raise.getByRole("combobox", { name: "Blocker owner" });
  await owner.fill(DIRECTOR.name.slice(0, 4));
  await owner.press("ArrowDown");
  await expect(raise.getByRole("option", { name: DIRECTOR.name })).toHaveAttribute("aria-selected", "true");
  await owner.press("Enter");
  await expect(raise.locator("[data-blocker-owner-choice]")).toHaveText(`Owner: ${DIRECTOR.name}`);
  await raise.getByLabel("Follow-up date").fill(wibTodayDate());
  await expect(raise.getByLabel("Required (blocks acceptance until resolved)")).toBeChecked();
  await raise.getByRole("button", { name: "Raise blocker" }).click();
  await expect(raise).toBeHidden();
  expect(blockerRequests).toBe(1);
  await expect(blockers(staffDetail).getByRole("button", { name: "Raise blocker" })).toBeFocused();

  // Blocked is a separate flag: the task status stays In progress.
  await expect(field(staffDetail, "Blocked")).toHaveText("Blocked");
  await expect(field(staffDetail, "Status")).toHaveText("In progress");
  const row = blockers(staffDetail).locator("[data-blocker-list='unresolved'] > li");
  await expect(row).toHaveCount(1);
  await expect(row.locator("[data-blocker-impact]")).toHaveText(impact);
  await expect(row.locator("[data-blocker-status]")).toHaveText("Open");
  await expect(row.locator("[data-blocker-required]")).toHaveText("Required");
  await expect(row.locator("[data-blocker-owner]")).toHaveText(DIRECTOR.name);
  await expect(row.locator("[data-blocker-next-action]")).toHaveText("Ask the client contact for the logo pack");
  await expect(row.locator("[data-blocker-age]")).toContainText("Open under an hour");
  await expect(row).toContainText(`Raised by${STAFF.name}`);
  await expect(staffDetail.locator("[data-activity-list]")).toContainText("raised a blocker");

  await submitForReview(task.id);

  // The Director's Accept is refused by the API and names the blocker.
  await page.context().clearCookies();
  const detail = await openTask(page, DIRECTOR, task.id);
  await expect(field(detail, "Status")).toHaveText("In review");
  await expect(field(detail, "Blocked")).toHaveText("Blocked");
  await action(detail, "Accept").click();
  const accept = taskDialog(page, "transition-done");
  await accept.getByRole("button", { name: "Accept" }).click();
  const refusal = accept.locator("[data-task-blocker-refusal]");
  await expect(refusal).toHaveText(
    `Accept was refused: the blocker “${impact}” (required, owner ${DIRECTOR.name}) is still open. Resolve it before accepting.`,
  );
  await expect(accept).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(accept).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("In review");

  // Resolve needs a reason; the resolved blocker collapses with it.
  const directorRow = blockers(detail).locator("[data-blocker-list='unresolved'] > li").first();
  await directorRow.getByRole("button", { name: "Resolve" }).click();
  const resolve = taskDialog(page, "resolve-blocker");
  await resolve.getByRole("button", { name: "Resolve" }).click();
  await expect(resolve.getByText("Enter why the blocker is resolved.")).toBeVisible();
  await resolve.getByLabel("Resolution reason").fill("The client sent the logo pack.");
  await resolve.getByRole("button", { name: "Resolve" }).click();
  await expect(resolve).toBeHidden();
  await expect(field(detail, "Blocked")).toHaveText("Not blocked");
  await expect(blockers(detail).locator("[data-blocker-list='unresolved']")).toHaveCount(0);
  const resolved = blockers(detail).locator("[data-blocker-resolved]");
  await expect(resolved).not.toHaveAttribute("open", /.*/);
  await expect(resolved.locator("summary")).toHaveText("Resolved blockers (1)");
  await resolved.locator("summary").click();
  await expect(resolved.locator("[data-blocker-resolution]")).toHaveText("Reason: The client sent the logo pack.");
  await expect(resolved).toContainText(`Resolved by ${DIRECTOR.name}`);
  await expect(detail.locator("[data-activity-list]")).toContainText("Reason: The client sent the logo pack.");

  await action(detail, "Accept").click();
  await accept.getByRole("button", { name: "Accept" }).click();
  await expect(accept).toBeHidden();
  await expect(field(detail, "Status")).toHaveText("Done");
  // A done task takes no new blocker.
  await expect(blockers(detail).getByRole("button", { name: "Raise blocker" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("blocker actions follow the API's rules: Staff sees none on another person's blocker, the leader marks it mitigating", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createStartedTask("Migrate portal help links");
  const critical = await raiseBlocker(fixture.director, task.id, {
    impact: "The help centre domain is not delegated yet",
    nextAction: "Request DNS delegation from IT",
    ownerUserId: fixture.directorId,
    critical: true,
  });

  const staffDetail = await openTask(page, STAFF, task.id);
  const staffRow = blockerRow(staffDetail, critical.id);
  await expect(staffRow.locator("[data-blocker-next-action]")).toHaveText("Request DNS delegation from IT");
  // Critical is danger text on the quiet row, never a fill; a critical blocker is always required.
  const label = staffRow.locator("[data-blocker-critical]");
  await expect(label).toHaveText("Critical");
  await expect(staffRow.locator("[data-blocker-required]")).toHaveText("Required");
  expect(await label.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  expect(await staffRow.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  // The Staff assignee may raise, but neither owns nor raised this blocker.
  await expect(blockers(staffDetail).getByRole("button", { name: "Raise blocker" })).toBeVisible();
  await expect(staffRow.locator("[data-blocker-action]")).toHaveCount(0);
  await expect(staffRow.getByRole("button")).toHaveCount(0);

  await page.context().clearCookies();
  const detail = await openTask(page, DIRECTOR, task.id);
  const row = blockerRow(detail, critical.id);
  await expect(row.getByRole("button", { name: "Mark mitigating" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Resolve" })).toBeVisible();
  await row.getByRole("button", { name: "Mark mitigating" }).click();
  const mitigate = taskDialog(page, "mitigate-blocker");
  await expect(mitigate).toContainText("The help centre domain is not delegated yet");
  await mitigate.getByRole("button", { name: "Mark mitigating" }).click();
  await expect(mitigate).toBeHidden();
  await expect(row.locator("[data-blocker-status]")).toHaveText("Mitigating");
  await expect(row.getByRole("button", { name: "Mark mitigating" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Resolve" })).toBeVisible();
  // Mitigating is still unresolved: the task stays Blocked.
  await expect(field(detail, "Blocked")).toHaveText("Blocked");
  expect(errors).toEqual([]);
});

test("a mention creates one inbox item for the mentioned persona; a reply nests under it; no edit or delete control", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createStartedTask("Confirm the portal launch checklist");
  const body = `Can you confirm the launch date ${randomUUID().slice(0, 4)}?`;

  const staffDetail = await openTask(page, STAFF, task.id);
  const comments = staffDetail.locator("[data-task-section='comments']");
  await expect(comments.getByRole("heading", { name: "Comments" })).toBeVisible();
  await expect(comments).toContainText("No comments yet.");
  const composer = comments.locator("[data-slot=comment-composer]").last();
  await composer.getByLabel("Comment", { exact: true }).fill(`${body} `);
  const mention = composer.getByRole("combobox", { name: "Mention someone" });
  await mention.fill(DIRECTOR.name.slice(0, 4));
  await mention.press("ArrowDown");
  await mention.press("Enter");
  await expect(composer.getByRole("list", { name: "Mentioned people" })).toContainText(`@${DIRECTOR.name}`);
  await composer.getByRole("button", { name: "Post comment" }).click();
  const thread = comments.getByRole("list", { name: "Comment threads" }).locator(":scope > li");
  await expect(thread).toHaveCount(1);
  await expect(thread.first()).toContainText(body);
  await expect(thread.first()).toContainText(`@${DIRECTOR.name}`);

  // Exactly one "Mentioned you" item for the Director on this task.
  const inbox = await fixture.director.get("/api/v1/inbox?tab=updates");
  expect(inbox.status()).toBe(200);
  const items = ((await inbox.json()) as { items: { kind: string; task: { id: string } | null }[] }).items;
  expect(items.filter((item) => item.kind === "mentioned" && item.task?.id === task.id)).toHaveLength(1);
  // The author is never notified of their own comment.
  const authorInbox = (await (await fixture.staff.get("/api/v1/inbox?tab=updates")).json()) as {
    items: { kind: string; task: { id: string } | null }[];
  };
  expect(authorInbox.items.filter((item) => item.task?.id === task.id)).toHaveLength(0);

  // The Director replies; the reply nests under the comment.
  await page.context().clearCookies();
  const detail = await openTask(page, DIRECTOR, task.id);
  const directorComments = detail.locator("[data-task-section='comments']");
  await directorComments.getByRole("button", { name: "Reply" }).click();
  const reply = directorComments.getByLabel(`Reply to ${STAFF.name}`);
  await expect(reply).toBeFocused();
  await reply.fill("Confirmed: launch stays on the agreed date.");
  await directorComments.getByRole("button", { name: "Post reply" }).click();
  const replies = directorComments.getByRole("list", { name: "Replies" });
  await expect(replies).toContainText("Confirmed: launch stays on the agreed date.");
  await expect(replies).toContainText(DIRECTOR.name);
  await expect(directorComments.getByRole("button", { name: "Reply" })).toBeFocused();

  // Append-only: no edit or delete affordance anywhere in the thread.
  await expect(directorComments.getByRole("button", { name: /edit|delete|remove comment/i })).toHaveCount(0);
  await expect(directorComments.getByRole("menuitem")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("UI gate: no blockers, then open, mitigating and resolved blockers with comments at 390, 1366 and 1536 px", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const empty = await createStartedTask("Review portal footer links");
  const task = await createStartedTask("Prepare the portal launch notes");
  await raiseBlocker(fixture.staff, task.id, {
    impact: "Legal has not approved the privacy wording",
    nextAction: "Send the wording to legal again",
    required: true,
  });
  const mitigating = await raiseBlocker(fixture.director, task.id, {
    impact: "The staging server is down for maintenance",
    nextAction: "Use the backup staging server",
    ownerUserId: fixture.directorId,
    critical: true,
  });
  const mitigated = await fixture.director.patch(`/api/v1/blockers/${mitigating.id}`, {
    headers: commandHeaders(),
    data: { expectedVersion: mitigating.version, status: "mitigating" },
  });
  expect(mitigated.status()).toBe(200);
  const done = await raiseBlocker(fixture.staff, task.id, {
    impact: "Waiting for the final screenshots",
    nextAction: "Ask design for the screenshots",
  });
  const resolvedResponse = await fixture.staff.post(`/api/v1/blockers/${done.id}/resolve`, {
    headers: commandHeaders(),
    data: { expectedVersion: done.version, resolutionReason: "Design delivered the screenshots." },
  });
  expect(resolvedResponse.status()).toBe(200);
  const review = await createStartedTask("Sign off the portal launch notes");
  await raiseBlocker(fixture.staff, review.id, {
    impact: "The client has not confirmed the launch date",
    nextAction: "Call the client on Monday",
    required: true,
  });
  await submitForReview(review.id);
  const comment = await fixture.staff.post(`/api/v1/tasks/${task.id}/comments`, {
    headers: commandHeaders(),
    data: { body: "Launch notes draft is in the shared folder.", mentionUserIds: [] },
  });
  expect(comment.status()).toBe(201);

  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), DIRECTOR);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.goto(`/app/tasks/${encodeURIComponent(empty.id)}`);
    const emptyDetail = page.locator("[data-task-detail='page']");
    await expect(emptyDetail).toHaveAttribute("data-task-state", "ready");
    await expect(blockers(emptyDetail).locator("[data-blockers-empty]")).toBeVisible();
    await expect(emptyDetail.locator("[data-task-section='comments']")).toContainText("No comments yet.");
    await saveUiGateSnapshot(page, GATE_GROUP, "no-blockers");

    await page.goto(`/app/tasks/${encodeURIComponent(task.id)}`);
    const detail = page.locator("[data-task-detail='page']");
    await expect(detail).toHaveAttribute("data-task-state", "ready");
    await expect(blockers(detail).locator("[data-blocker-list='unresolved'] > li")).toHaveCount(2);
    await expect(blockers(detail).locator("[data-blocker-next-action]")).toHaveCount(2);
    await expect(blockerRow(detail, mitigating.id).locator("[data-blocker-status]")).toHaveText("Mitigating");
    await expect(field(detail, "Status")).toHaveText("In progress");
    await expect(detail.locator("[data-task-section='comments']")).toContainText("Launch notes draft is in the shared folder.");
    await blockers(detail).locator("[data-blocker-resolved] summary").click();
    await expect(blockers(detail).locator("[data-blocker-resolution]")).toHaveText("Reason: Design delivered the screenshots.");
    await saveUiGateSnapshot(page, GATE_GROUP, "blockers");
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `task-collab-blockers-${viewport.width}.png`), fullPage: true });
    }

    await page.goto(`/app/tasks/${encodeURIComponent(review.id)}`);
    const reviewDetail = page.locator("[data-task-detail='page']");
    await expect(reviewDetail).toHaveAttribute("data-task-state", "ready");
    await action(reviewDetail, "Accept").click();
    const accept = taskDialog(page, "transition-done");
    await accept.getByRole("button", { name: "Accept" }).click();
    await expect(accept.locator("[data-task-blocker-refusal]")).toContainText("The client has not confirmed the launch date");
    await page.waitForTimeout(300); // let the dialog animation settle before the snapshot
    await saveUiGateSnapshot(page, GATE_GROUP, "accept-refused");
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `task-collab-accept-refused-${viewport.width}.png`) });
    }
    await page.keyboard.press("Escape");
    await expect(accept).toBeHidden();
  }
  expect(errors).toEqual([]);
});

test("blocker controls follow the API's allowedActions only: a mocked answer flips them for Staff and the Director", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createStartedTask("Check the portal sitemap");
  const raised = await raiseBlocker(fixture.director, task.id, {
    impact: "The sitemap generator fails on the new routes",
    nextAction: "Patch the generator",
    ownerUserId: fixture.directorId,
  });
  /** Pins this blocker's `allowedActions` and the task's `raiseBlocker` in the API answers the screen reads. */
  async function pin(blockerActions: { edit: boolean; mitigate: boolean; resolve: boolean }, raiseBlocker: boolean) {
    await page.unrouteAll({ behavior: "wait" });
    await page.route(
      (url) => url.pathname === `/api/v1/projects/${fixture.projectId}/blockers`,
      async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { items: { id: string; allowedActions: unknown }[] };
        for (const item of body.items) if (item.id === raised.id) item.allowedActions = blockerActions;
        await route.fulfill({ response, json: body });
      },
    );
    await page.route(
      (url) => url.pathname === `/api/v1/tasks/${task.id}`,
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const response = await route.fetch();
        const body = (await response.json()) as { task: { allowedActions: { raiseBlocker: boolean } } };
        body.task.allowedActions.raiseBlocker = raiseBlocker;
        await route.fulfill({ response, json: body });
      },
    );
  }

  // Staff, the assignee, neither owns nor raised it: the real API offers no row action.
  let detail = await openTask(page, STAFF, task.id);
  await expect(blockerRow(detail, raised.id).locator("[data-blocker-next-action]")).toHaveText("Patch the generator");
  await expect(blockerRow(detail, raised.id).getByRole("button")).toHaveCount(0);
  await expect(blockers(detail).getByRole("button", { name: "Raise blocker" })).toBeVisible();
  // A mocked answer that allows both row actions and refuses Raise is rendered as is.
  await pin({ edit: true, mitigate: true, resolve: true }, false);
  await page.reload();
  await expect(detail).toHaveAttribute("data-task-state", "ready");
  await expect(blockerRow(detail, raised.id).getByRole("button", { name: "Mark mitigating" })).toBeVisible();
  await expect(blockerRow(detail, raised.id).getByRole("button", { name: "Resolve" })).toBeVisible();
  await expect(blockers(detail).getByRole("button", { name: "Raise blocker" })).toHaveCount(0);

  // The Director, a leader: a mocked answer that allows nothing hides every control.
  await page.unrouteAll({ behavior: "wait" });
  await page.context().clearCookies();
  await pin({ edit: false, mitigate: false, resolve: false }, false);
  detail = await openTask(page, DIRECTOR, task.id);
  await expect(blockerRow(detail, raised.id).locator("[data-blocker-next-action]")).toHaveText("Patch the generator");
  await expect(blockerRow(detail, raised.id).getByRole("button")).toHaveCount(0);
  await expect(blockers(detail).getByRole("button", { name: "Raise blocker" })).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });
  expect(errors).toEqual([]);
});

interface ThreadRow {
  id: string;
  assignment: { status: string; version: number } | null;
}

async function readThread(api: APIRequestContext, taskId: string, commentId: string): Promise<ThreadRow> {
  const response = await api.get(`/api/v1/tasks/${encodeURIComponent(taskId)}/comments`);
  expect(response.status()).toBe(200);
  const thread = ((await response.json()) as { items: ThreadRow[] }).items.find((item) => item.id === commentId);
  expect(thread, "the fixture comment thread").toBeDefined();
  return thread as ThreadRow;
}

async function assignmentCommand(api: APIRequestContext, commentId: string, action: "resolve" | "reopen", data: object) {
  const response = await api.post(`/api/v1/comments/${encodeURIComponent(commentId)}/assignment/${action}`, {
    headers: commandHeaders(),
    data,
  });
  expect(response.status(), `assignment ${action}: ${await response.text()}`).toBe(200);
}

test("an assigned comment moves Open → Acknowledged → Resolved → Open (reason, 409 reload) and never changes the task", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createStartedTask("Answer the portal FAQ question");
  const posted = await fixture.staff.post(`/api/v1/tasks/${task.id}/comments`, {
    headers: commandHeaders(),
    data: { body: "Which FAQ entries move to the new portal?", mentionUserIds: [] },
  });
  expect(posted.status()).toBe(201);
  const commentId = ((await posted.json()) as { comment: { id: string } }).comment.id;
  const before = await readTask(fixture.director, task.id);
  const keys: { action: string; key: string }[] = [];
  page.on("request", (request) => {
    const match = /\/api\/v1\/comments\/[^/]+\/(assign|assignment\/[a-z]+)$/.exec(new URL(request.url()).pathname);
    if (request.method() === "POST" && match) keys.push({ action: match[1] ?? "", key: request.headers()["idempotency-key"] ?? "" });
  });
  const barOf = (detail: Locator) => detail.locator(`[data-slot=assigned-comment-bar][data-comment-id='${commentId}']`);

  // The Director assigns it to the Staff through the feature's assignee dialog.
  let detail = await openTask(page, DIRECTOR, task.id);
  let bar = barOf(detail);
  await expect(bar).toHaveAttribute("data-assignment", "none");
  await expect(bar).toContainText("Not assigned");
  await bar.getByRole("button", { name: "Assign" }).click();
  const assign = taskDialog(page, "assign-comment");
  await assign.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(assign.getByText("Choose who should answer this comment.")).toBeVisible();
  expect(keys).toHaveLength(0);
  const picker = assign.getByRole("combobox", { name: "Assignee" });
  await picker.fill(STAFF.name.slice(0, 5));
  await picker.press("ArrowDown");
  await picker.press("Enter");
  await expect(assign.locator("[data-comment-assignee-choice]")).toHaveText(`Chosen: ${STAFF.name}`);
  await assign.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(assign).toBeHidden();
  await expect(bar).toHaveAttribute("data-assignment", "open");
  await expect(bar).toContainText(`Assigned to ${STAFF.name} by ${DIRECTOR.name}`);
  await expect(bar.getByRole("button", { name: "Resolve" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Acknowledge" })).toBeVisible();
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(200);
    await saveUiGateSnapshot(page, GATE_GROUP, "assigned-comment");
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `task-collab-assigned-comment-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);

  // The Staff assignee acknowledges, then resolves.
  await page.context().clearCookies();
  detail = await openTask(page, STAFF, task.id);
  bar = barOf(detail);
  await bar.getByRole("button", { name: "Acknowledge" }).click();
  await expect(bar).toHaveAttribute("data-assignment", "acknowledged");
  await bar.getByRole("button", { name: "Resolve" }).click();
  await expect(bar).toHaveAttribute("data-assignment", "resolved");
  await expect(bar).toContainText(`Resolved by ${STAFF.name}`);
  // Resolving a comment never completes or changes the task.
  const afterResolve = await readTask(fixture.director, task.id);
  expect({ status: afterResolve.status, version: afterResolve.version }).toEqual({ status: before.status, version: before.version });
  await expect(field(detail, "Status")).toHaveText("In progress");

  // The Director reopens with a reason; a concurrent change answers 409 and reloads.
  await page.context().clearCookies();
  detail = await openTask(page, DIRECTOR, task.id);
  bar = barOf(detail);
  await bar.getByRole("button", { name: "Reopen" }).click();
  const reopen = taskDialog(page, "reopen-comment");
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen.getByText("Enter why the comment needs an answer again.")).toBeVisible();
  await reopen.getByLabel("Reason").fill("The legal FAQ entries are still missing.");
  const stale = await readThread(fixture.staff, task.id, commentId);
  await assignmentCommand(fixture.staff, commentId, "reopen", {
    expectedVersion: stale.assignment?.version,
    reason: "Reopened elsewhere for the check.",
  });
  const reopened = await readThread(fixture.staff, task.id, commentId);
  await assignmentCommand(fixture.staff, commentId, "resolve", { expectedVersion: reopened.assignment?.version });
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen.locator("[data-comment-assignment-error]")).toContainText("This assignment changed after you opened it.");
  await expect(reopen).toBeVisible();
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen).toBeHidden();
  await expect(bar).toHaveAttribute("data-assignment", "open");
  await expect(bar).toContainText("Reopened: The legal FAQ entries are still missing.");
  // One key per dialog opening, reused on its retry.
  const reopenKeys = keys.filter((entry) => entry.action === "assignment/reopen").map((entry) => entry.key);
  expect(reopenKeys).toHaveLength(2);
  expect(new Set(reopenKeys).size).toBe(1);
  const after = await readTask(fixture.director, task.id);
  expect({ status: after.status, version: after.version }).toEqual({ status: before.status, version: before.version });
  expect(errors).toEqual([]);
});

test("a failed Assign retried from the same dialog sends the same Idempotency-Key; a new dialog sends a new one", async ({
  page,
}) => {
  const task = await createStartedTask("Answer the portal pricing question");
  const posted = await fixture.staff.post(`/api/v1/tasks/${task.id}/comments`, {
    headers: commandHeaders(),
    data: { body: "Who confirms the pricing table?", mentionUserIds: [] },
  });
  expect(posted.status()).toBe(201);
  const commentId = ((await posted.json()) as { comment: { id: string } }).comment.id;
  const assignPath = `/api/v1/comments/${commentId}/assign`;
  const keys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === assignPath) {
      keys.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  const detail = await openTask(page, DIRECTOR, task.id);
  const bar = detail.locator(`[data-slot=assigned-comment-bar][data-comment-id='${commentId}']`);
  const assign = taskDialog(page, "assign-comment");
  async function chooseAndAssign(): Promise<void> {
    await bar.getByRole("button", { name: "Assign" }).click();
    const picker = assign.getByRole("combobox", { name: "Assignee" });
    await picker.fill(STAFF.name.slice(0, 5));
    await picker.press("ArrowDown");
    await picker.press("Enter");
    await expect(assign.locator("[data-comment-assignee-choice]")).toHaveText(`Chosen: ${STAFF.name}`);
    await assign.getByRole("button", { name: "Assign", exact: true }).click();
  }

  await page.route((url) => url.pathname === assignPath, (route) => route.abort("connectionreset"), { times: 2 });
  await chooseAndAssign();
  await expect(assign.locator("[data-comment-assignment-error]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(assign).toBeHidden();
  await chooseAndAssign();
  await expect(assign.locator("[data-comment-assignment-error]")).toBeVisible();
  await assign.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(assign).toBeHidden();
  await expect(bar).toHaveAttribute("data-assignment", "open");
  expect(keys).toHaveLength(3);
  expect(keys[0]).not.toBe("");
  expect(keys[1]).not.toBe(keys[0]);
  expect(keys[2]).toBe(keys[1]);
});
