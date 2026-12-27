import { createHmac, randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { addUrlEvidence, commandHeaders, createDeliveryProject, transitionTask } from "./task-detail-fixture";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { openPersonaApi, signInPersona, useSyntheticClientIp, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-129 (`ui.task-github-evidence`, `B05-L2-04`): GitHub evidence on the
// UI-06 page and sheet. The rows come from signed webhook deliveries to a real
// mapping, so every state shown is one the webhook can store: all 12 states
// beside evidence a person added, each with its text, icon, repository, GitHub
// login, WIB time and link; one pull request with an earlier update; the
// accept control, its confirmation and focus return; submit locked until a
// person accepts; no control for the Staff assignee; an unknown state and a
// link outside the repository. Snapshots go to the `task-github-badge` gate
// group at 390, 1366 and 1536 px.

const GATE_GROUP = "task-github-badge";
/** With `TASK_GITHUB_BADGE_EVIDENCE_DIR` set (e.g. `docs/evidence/task-129`), the PNGs are written there. */
const EVIDENCE_DIR = process.env.TASK_GITHUB_BADGE_EVIDENCE_DIR;
const GATE_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
] as const;

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF = SEED_E2E_PERSONAS.staffDelivery;

const GITHUB_LOGIN = "synthetic-dev[bot]";
const CANDIDATE = "Candidate evidence — human review required";
const HEAD_SHA = "a".repeat(40);
const SUBMIT_REASON =
  "Add at least one evidence link or file before submitting for review. GitHub evidence counts only after the reviewer, a Director, a CTO or the owner accepts it.";

/** Every check conclusion the webhook stores, `null` while the run is still going. */
const CHECKS = [
  { id: 201, conclusion: "success", state: "passed", label: "Passed" },
  { id: 202, conclusion: "failure", state: "failed", label: "Failed" },
  { id: 203, conclusion: null, state: "pending", label: "Pending" },
  { id: 204, conclusion: "cancelled", state: "cancelled", label: "Cancelled" },
  { id: 205, conclusion: "skipped", state: "skipped", label: "Skipped" },
  { id: 206, conclusion: "neutral", state: "neutral", label: "Neutral" },
  { id: 207, conclusion: "timed_out", state: "timed_out", label: "Timed out" },
  { id: 208, conclusion: "action_required", state: "action_required", label: "Action required" },
  { id: 209, conclusion: "stale", state: "stale", label: "Stale" },
] as const;

const PULLS = [
  { number: 11, state: "open", merged: false, shown: "open", label: "Open" },
  { number: 12, state: "closed", merged: false, shown: "closed", label: "Closed" },
  { number: 13, state: "closed", merged: true, shown: "merged", label: "Merged" },
] as const;

interface Fixture {
  director: APIRequestContext;
  staff: APIRequestContext;
  staffId: string;
  project: { id: string; name: string };
  repo: string;
  webhook: { path: string; secret: string };
}

let fixture: Fixture;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  const director = await openPersonaApi(DIRECTOR);
  const staff = await openPersonaApi(STAFF);
  const project = await createDeliveryProject("GitHub Evidence", await userIdOf(director));
  // Long on purpose: the repository name must wrap in the 390 px sheet.
  const repo = `synthetic-org/launch-site-with-a-long-repository-name-${randomUUID().slice(0, 8)}`;
  const created = await director.post("/api/v1/integrations/github-mappings", {
    headers: commandHeaders(),
    data: { projectId: project.id, repoFullName: repo },
  });
  expect(created.status(), `mapping create: ${await created.text()}`).toBe(201);
  const { webhookUrl, webhookSecret } = (await created.json()) as { webhookUrl: string; webhookSecret: string };
  fixture = {
    director,
    staff,
    staffId: await userIdOf(staff),
    project,
    repo,
    webhook: { path: new URL(webhookUrl).pathname, secret: webhookSecret },
  };
});

test.afterAll(async () => {
  await fixture.director.dispose();
  await fixture.staff.dispose();
});

async function createTask(title: string): Promise<{ id: string; title: string }> {
  const response = await fixture.director.post(`/api/v1/projects/${encodeURIComponent(fixture.project.id)}/tasks`, {
    headers: commandHeaders(),
    data: {
      title: `${title} ${randomUUID().slice(0, 6)}`,
      description: "Synthetic GitHub evidence check.",
      priority: 1,
      assigneeUserId: fixture.staffId,
    },
  });
  expect(response.status(), "task create").toBe(201);
  const { task } = (await response.json()) as { task: { id: string; title: string } };
  await transitionTask(fixture.director, task.id, "ready");
  await transitionTask(fixture.staff, task.id, "in_progress");
  return task;
}

/** Sends one signed delivery, as GitHub does, and expects it to attach evidence. */
async function deliver(event: "pull_request" | "check_run", payload: object): Promise<void> {
  const body = JSON.stringify({
    repository: { id: 4242, full_name: fixture.repo },
    sender: { login: GITHUB_LOGIN },
    ...payload,
  });
  const signature = createHmac("sha256", fixture.webhook.secret).update(body).digest("hex");
  const response = await fixture.director.post(fixture.webhook.path, {
    headers: {
      "Content-Type": "application/json",
      "X-GitHub-Event": event,
      "X-GitHub-Delivery": randomUUID(),
      "X-Hub-Signature-256": `sha256=${signature}`,
    },
    data: body,
  });
  expect(response.status(), `delivery: ${await response.text()}`).toBe(200);
  expect(await response.json()).toEqual({ outcome: "attached" });
}

async function deliverPull(
  taskId: string,
  pull: { number: number; state: "open" | "closed"; merged: boolean },
  updatedAt: string,
): Promise<void> {
  await deliver("pull_request", {
    pull_request: {
      number: pull.number,
      html_url: `https://github.com/${fixture.repo}/pull/${pull.number}`,
      title: `Launch page change ${pull.number}`,
      body: `Task ${taskId}`,
      state: pull.state,
      merged: pull.merged,
      author_association: "MEMBER",
      updated_at: updatedAt,
      head: { ref: `work/change-${pull.number}`, sha: HEAD_SHA },
    },
  });
}

async function deliverCheck(taskId: string, check: { id: number; conclusion: string | null }): Promise<void> {
  const url = `https://github.com/${fixture.repo}/actions/runs/${check.id}`;
  await deliver("check_run", {
    check_run: {
      id: check.id,
      name: `build ${check.id}`,
      head_sha: "b".repeat(40),
      status: check.conclusion === null ? "in_progress" : "completed",
      conclusion: check.conclusion,
      started_at: "2027-01-11T03:00:00Z",
      completed_at: check.conclusion === null ? null : "2027-01-11T03:05:00Z",
      details_url: url,
      html_url: url,
      output: { title: null },
      pull_requests: [],
      check_suite: { head_branch: `work/${taskId}`, pull_requests: [] },
    },
  });
}

async function signIn(page: Page, persona: Persona): Promise<void> {
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
}

async function openTaskPage(page: Page, taskId: string): Promise<Locator> {
  await page.goto(`/app/tasks/${encodeURIComponent(taskId)}`);
  const detail = page.locator("[data-task-detail='page']");
  await expect(detail).toHaveAttribute("data-task-state", "ready");
  return detail;
}

/** The group of one pull request (`pr:<number>`) or check run (`check:<id>`). */
function source(detail: Locator, externalId: string): Locator {
  return detail.locator(`[data-evidence-source='${fixture.repo}#${externalId}']`);
}

function acceptDialog(page: Page): Locator {
  return page.locator("[data-task-dialog='accept-evidence']");
}

/** A control is at least 44 px high below 768 px. */
async function expectTouchTarget(control: Locator): Promise<void> {
  expect((await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
}

/** The sheet scrolled to its evidence keeps its heading on top, opaque, with the close button inside it. */
async function expectPinnedHeading(page: Page, sheet: Locator): Promise<void> {
  const scroll = sheet.locator("[data-task-sheet-scroll]");
  await scroll.evaluate((element) => element.scrollTo(0, 700));
  expect(await scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(400);
  const heading = sheet.locator("[data-task-heading]");
  const close = sheet.getByRole("button", { name: "Close", exact: true });
  const [sheetBox, headingBox, closeBox] = [await sheet.boundingBox(), await heading.boundingBox(), await close.boundingBox()];
  if (sheetBox === null || headingBox === null || closeBox === null) throw new Error("the sheet heading must be visible");
  expect(Math.abs(headingBox.y - sheetBox.y)).toBeLessThanOrEqual(1);
  expect(closeBox.y + closeBox.height).toBeLessThanOrEqual(headingBox.y + headingBox.height);
  expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(headingBox.x + headingBox.width + 1);
  expect(await heading.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgb(255, 255, 255)");
  await expect(heading.getByRole("heading")).toBeInViewport({ ratio: 1 });
  await expect(heading.locator("[data-task-full-page]")).toBeInViewport({ ratio: 1 });
  // What lies at the heading's points is the heading, not the content below it; the close button takes its own.
  const hits = await page.evaluate(
    ([left, right, y, closeX, closeY]) => ({
      heading: [left, right].map((x) => document.elementFromPoint(x!, y!)?.closest("[data-task-heading]") !== null),
      close: document.elementFromPoint(closeX!, closeY!)?.closest("[data-slot='sheet-close']") !== null,
    }),
    [
      headingBox.x + 4,
      headingBox.x + headingBox.width - 4,
      headingBox.y + headingBox.height - 4,
      closeBox.x + closeBox.width / 2,
      closeBox.y + closeBox.height / 2,
    ],
  );
  expect(hits).toEqual({ heading: [true, true], close: true });
}

/** All 12 states and the manual link, each as text beside an icon, with source, time and link. */
async function expectEveryState(detail: Locator): Promise<void> {
  const rows = [
    ...PULLS.map((pull) => ({
      externalId: `pr:${pull.number}`,
      state: pull.shown,
      label: pull.label,
      href: `https://github.com/${fixture.repo}/pull/${pull.number}`,
    })),
    ...CHECKS.map((check) => ({
      externalId: `check:${check.id}`,
      state: check.state,
      label: check.label,
      href: `https://github.com/${fixture.repo}/actions/runs/${check.id}`,
    })),
  ];
  expect(new Set(rows.map((row) => row.state)).size).toBe(12);
  await expect(detail.locator("[data-evidence-source]")).toHaveCount(rows.length);
  for (const row of rows) {
    // The latest row of the group; an earlier update is inside `<details>`.
    const latest = source(detail, row.externalId).locator("> [data-evidence-id]");
    const badge = latest.locator(`[data-github-state='${row.state}']`);
    await expect(badge).toHaveText(row.label);
    await expect(badge.locator("svg[aria-hidden='true']")).toHaveCount(1);
    await expect(latest.locator("[data-github-repo]")).toHaveText(fixture.repo);
    await expect(latest.locator("[data-github-actor]")).toHaveText(GITHUB_LOGIN);
    await expect(latest.locator("time").first()).toHaveText(/^Jan 11, 2027, (?:09:00|10:00|10:05) WIB$/);
    // A passed check is a candidate like any other state.
    await expect(latest.locator("[data-evidence-acceptance='candidate']")).toHaveText(CANDIDATE);
    const link = latest.getByRole("link");
    await expect(link).toHaveAttribute("href", row.href);
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(latest.getByRole("button", { name: /^Accept as evidence/ })).toBeVisible();
  }
  const manual = detail.locator("[data-evidence-list] > li").filter({ hasText: "Release checklist" });
  await expect(manual).toHaveCount(1);
  await expect(manual.locator("[data-github-state], [data-evidence-acceptance]")).toHaveCount(0);
}

/** Nothing in `root` is wider than it, and the document does not scroll sideways. */
async function expectNoSidewaysScroll(page: Page, root: Locator): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const wide = await root.evaluate((element) => {
    const right = element.getBoundingClientRect().right;
    return [...element.querySelectorAll("*")]
      .filter((node) => node.getBoundingClientRect().right > right + 1 && node.closest("svg, .sr-only") === null)
      .map((node) => `${node.tagName} ${node.textContent?.slice(0, 40)}`);
  });
  expect(wide).toEqual([]);
}

test("page and sheet show all 12 GitHub states beside manual evidence with the accept control at 390, 1366 and 1536 px", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Publish the launch page");
  await addUrlEvidence(fixture.staff, task.id, "Release checklist");
  await deliverPull(task.id, { number: 13, state: "open", merged: false }, "2027-01-11T01:00:00Z");
  for (const pull of PULLS) await deliverPull(task.id, pull, "2027-01-11T02:00:00Z");
  for (const check of CHECKS) await deliverCheck(task.id, check);

  await signIn(page, DIRECTOR);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    const detail = await openTaskPage(page, task.id);
    await expect(detail.locator("[data-activity-list]")).toBeVisible();
    await expect(detail.locator("[data-task-project]")).toHaveText(fixture.project.name);
    await expectEveryState(detail);
    await expectNoSidewaysScroll(page, detail);

    // One pull request, one entry: its latest state first, the earlier one behind a stated count.
    const merged = source(detail, "pr:13");
    const summary = merged.locator("summary");
    await expect(summary).toHaveText("1 earlier update from GitHub");
    await expect(merged.locator("[data-github-state='open']")).toBeHidden();
    await saveUiGateSnapshot(page, GATE_GROUP, "page");
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `page-${viewport.width}.png`), { fullPage: true });
    }
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(merged.locator("[data-github-state='open']")).toBeVisible();
    await expectNoSidewaysScroll(page, detail);
    await saveUiGateSnapshot(page, GATE_GROUP, "earlier");

    // The sheet over the project's Tasks list.
    await page.goto(`/app/projects/${encodeURIComponent(fixture.project.id)}/tasks?task=${encodeURIComponent(task.id)}`);
    const sheet = page.locator("[data-task-detail-sheet]");
    const sheetDetail = sheet.locator("[data-task-detail='sheet']");
    await expect(sheetDetail).toHaveAttribute("data-task-state", "ready");
    await expect(sheetDetail.locator("[data-activity-list]")).toBeVisible();
    await page.waitForTimeout(600); // let the open animation settle
    await expectEveryState(sheetDetail);
    await expectNoSidewaysScroll(page, sheet);
    await saveUiGateSnapshot(page, GATE_GROUP, "sheet");
    if (viewport.width < 768) {
      await expectTouchTarget(sheetDetail.locator("[data-task-full-page]"));
      for (const link of await sheetDetail.locator("[data-evidence-list] a").all()) {
        if (await link.isVisible()) await expectTouchTarget(link);
      }
    }
    await expectPinnedHeading(page, sheet);
    if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `sheet-scrolled-${viewport.width}.png`) });
    if (EVIDENCE_DIR) {
      await sheet.locator("[data-task-sheet-scroll]").evaluate((element) => element.scrollTo(0, 0));
      // Tall enough to hold the sheet's own scroll area in one picture.
      await page.setViewportSize({ width: viewport.width, height: 3600 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `sheet-${viewport.width}.png`) });
      await page.setViewportSize(viewport);
    }

    // The confirmation, opened and closed from the keyboard, returns focus to its button.
    const accept = source(sheetDetail, "check:201").getByRole("button", { name: /^Accept as evidence/ });
    await accept.focus();
    await page.keyboard.press("Enter");
    await expect(acceptDialog(page)).toBeVisible();
    await expect(acceptDialog(page).locator("[data-github-state='passed']")).toHaveText("Passed");
    await page.waitForTimeout(300);
    await saveUiGateSnapshot(page, GATE_GROUP, "accept-dialog");
    if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `accept-dialog-${viewport.width}.png`) });
    await page.keyboard.press("Escape");
    await expect(acceptDialog(page)).toBeHidden();
    await expect(accept).toBeFocused();
  }
  expect(errors).toEqual([]);
});

test("a merged pull request does not open Submit for review until a Director accepts it", async ({ page, browser }) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Merge the pricing table");
  await deliverPull(task.id, { number: 31, state: "closed", merged: true }, "2027-01-11T02:00:00Z");

  // The Staff assignee sees the candidate, the reason and no accept control.
  await signIn(page, STAFF);
  const staffDetail = await openTaskPage(page, task.id);
  const staffRow = source(staffDetail, "pr:31");
  await expect(staffRow.locator("[data-evidence-acceptance='candidate']")).toHaveText(CANDIDATE);
  await expect(staffRow.getByRole("button", { name: /^Accept as evidence/ })).toHaveCount(0);
  const submit = staffDetail.getByRole("group", { name: "Task actions" }).getByRole("button", { name: "Submit for review" });
  await expect(submit).toBeDisabled();
  await expect(staffDetail.locator("[data-task-submit-reason]")).toHaveText(SUBMIT_REASON);

  const directorContext = await browser.newContext();
  try {
    const directorPage = await directorContext.newPage();
    const directorErrors = collectUnexpectedPageErrors(directorPage);
    await signIn(directorPage, DIRECTOR);
    const detail = await openTaskPage(directorPage, task.id);
    const row = source(detail, "pr:31");
    const accept = row.getByRole("button", { name: /^Accept as evidence/ });
    await accept.focus();
    await directorPage.keyboard.press("Enter");
    await acceptDialog(directorPage).getByRole("button", { name: "Accept as evidence" }).click();
    await expect(acceptDialog(directorPage)).toBeHidden();
    await expect(row.locator("[data-evidence-acceptance='accepted']")).toContainText("Accepted evidence");
    await expect(row.locator("[data-evidence-acceptance='accepted']")).toContainText(DIRECTOR.name);
    await expect(row.locator("[data-evidence-acceptance='accepted'] time")).toHaveText(
      /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB$/,
    );
    await expect(accept).toHaveCount(0);
    // The button is gone, so focus goes to the section heading, not to the page.
    await expect(detail.getByRole("heading", { name: "Evidence", exact: true })).toBeFocused();
    if (EVIDENCE_DIR) {
      await directorPage.waitForTimeout(600); // let the confirmation toast finish fading in
      await captureEvidenceScreenshot(directorPage, path.join(EVIDENCE_DIR, "accepted-1280.png"), { fullPage: true });
    }
    expect(directorErrors).toEqual([]);
  } finally {
    await directorContext.close();
  }

  await page.reload();
  await expect(submit).toBeEnabled();
  await expect(staffDetail.locator("[data-task-submit-reason]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("an unknown state shows its stored name and a link outside the repository is plain text", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createTask("Check the odd row");
  await deliverPull(task.id, { number: 41, state: "open", merged: false }, "2027-01-11T02:00:00Z");
  await page.route(`**/api/v1/tasks/${task.id}`, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { task: { evidence: { provenance: { sourceState: string; url: string } }[] } };
    for (const { provenance } of body.task.evidence) {
      provenance.sourceState = "<b>queued_elsewhere</b>";
      provenance.url = "https://github.com/another-org/another-site/pull/41";
    }
    await route.fulfill({ response, json: body });
  });
  await signIn(page, DIRECTOR);
  const row = source(await openTaskPage(page, task.id), "pr:41");
  await expect(row.locator("[data-github-state]")).toHaveText("<b>queued_elsewhere</b>");
  await expect(row.locator("[data-github-state] svg")).toHaveCount(1);
  await expect(row.getByText("PR #41: Launch page change 41")).toBeVisible();
  await expect(row.getByRole("link")).toHaveCount(0);
  // A background refetch may still be in the handler when the test ends.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(errors).toEqual([]);
});
