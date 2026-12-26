import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import {
  apiPath,
  createLink,
  createSharingFixture,
  createSharingProject,
  expectAddressDropped,
  expectNeutral404,
  listLinks,
  openAnonymously,
  projectVersion,
  publish,
  send,
  sharingPath,
  type SharingFixture,
} from "./client-sharing-fixture";
import { DESKTOP, recordRequests, recordTraffic, settle, signIn, TABS, WIDE, type Viewport } from "./member-admin-fixture";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-104 (`ui.client-sharing`, UI-10): share links with a one-time address,
// revoke, rotate and lost answers, cadence, archive with Final Handover, the
// owner gate and unarchive, against the real Worker and `/p/*`. Snapshots go
// to `design/compare/ui-gate/client-sharing`, and as PNGs to
// `CLIENT_SHARING_EVIDENCE_DIR` when it is set. No snapshot shows a real
// address: the token dialog is captured with a synthetic create answer.

const GATE_GROUP = "client-sharing";
const EVIDENCE_DIR = process.env.CLIENT_SHARING_EVIDENCE_DIR;
const SYNTHETIC_TOKEN = "SYNTHETIC-EXAMPLE-NOT-A-REAL-LINK-000000000";

let fixture: SharingFixture;

test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  fixture = await createSharingFixture();
});

test.afterAll(async () => {
  await fixture.owner.dispose();
});

async function openSharing(page: Page, projectId: string, persona: Persona = OWNER_PERSONA, viewport: Viewport = DESKTOP) {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(sharingPath(projectId));
  await expect(page.locator("main[data-client-page=sharing]")).toHaveAttribute("data-sharing-state", "ready");
}

async function snapshot(page: Page, name: string): Promise<void> {
  // A toast would cover the page in the capture: Sonner dismisses it on its own.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  // A dialog fills the viewport; a page is captured whole, from its top.
  const fullPage = (await page.getByRole("dialog").count()) === 0;
  for (const viewport of [TABS, DESKTOP, WIDE]) {
    await page.setViewportSize(viewport);
    if (fullPage) await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), name).toBeLessThanOrEqual(0);
    // A dialog scrolls on its own, so the page check above does not see it.
    for (const dialog of await page.getByRole("dialog").all()) {
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth), `${name} dialog`).toBeLessThanOrEqual(0);
    }
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `client-sharing-${name}-${viewport.width}.png`), { fullPage });
    }
  }
  await page.setViewportSize(DESKTOP);
}

function row(page: Page, label: string): Locator {
  return page.getByRole("table", { name: "Share links" }).getByRole("row").filter({ hasText: label });
}

function toast(page: Page, text: string): Locator {
  return page.locator("[data-sonner-toast]").filter({ hasText: text });
}

function createRequests(page: Page, projectId: string) {
  return recordRequests(page, "POST", (pathname) => pathname === apiPath(projectId, "/share-links"));
}

function revokeRequests(page: Page) {
  return recordRequests(page, "POST", (pathname) => /\/share-links\/(.+\/revoke|revocations)$/.test(pathname));
}

const UNAVAILABLE = {
  status: 503,
  contentType: "application/json",
  body: JSON.stringify({
    ok: false,
    error: "TEMPORARILY_UNAVAILABLE",
    message: "Synthetic outage.",
    requestId: "synthetic-request-104",
  }),
};

/** Fails the next create; with `commit` the Worker still runs it and only the answer is lost. */
async function loseNextCreate(page: Page, projectId: string, commit: boolean): Promise<void> {
  const linksUrl = (url: URL) => url.pathname === apiPath(projectId, "/share-links");
  let lost = false;
  // Not `times: 1`: a refetch of the list would use it up.
  await page.route(linksUrl, async (route: Route) => {
    if (lost || route.request().method() !== "POST") return route.fallback();
    lost = true;
    if (commit) expect((await route.fetch()).status()).toBe(201);
    await route.fulfill(UNAVAILABLE);
  });
}

async function shownAddress(page: Page): Promise<string> {
  const field = page.getByRole("dialog", { name: "Client link" }).getByRole("textbox", { name: "Link address" });
  await expect(field).toBeVisible();
  return field.inputValue();
}

test("create, copy, open anonymously, revoke with confirmation, then the same address is the neutral 404", async ({
  page,
  browser,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const traffic = recordTraffic(page);
  const project = await createSharingProject(fixture);
  const creates = createRequests(page, project.id);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: E2E_ORIGIN });
  await openSharing(page, project.id);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sharing");
  await expect(page.locator("main header")).toHaveCount(0);
  await expect(page.getByText("No links yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Revoke all" })).toBeDisabled();
  await expect(page.locator("[data-slot=nothing-published]")).toHaveCount(0);
  const revokes = revokeRequests(page);

  const createButton = page.getByRole("button", { name: "Create link" });
  await createButton.click();
  const dialog = page.getByRole("dialog", { name: "Create link" });
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(dialog.getByText("Enter a label.")).toBeVisible();
  await dialog.getByRole("textbox", { name: "Label" }).fill("Client board");
  await dialog.getByRole("textbox", { name: /Expires after/ }).fill("400");
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(dialog.getByText("Use at most 365 days.")).toBeVisible();
  await dialog.getByRole("textbox", { name: /Expires after/ }).fill("10");
  // Two submits and a close in one tick, before React renders the pending state.
  await dialog.evaluate((element) => {
    const form = element.querySelector("form")!;
    form.requestSubmit();
    form.requestSubmit();
    [...element.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click();
  });

  const url = await shownAddress(page);
  expect(url).toMatch(new RegExp(`^${E2E_ORIGIN}/p/[A-Za-z0-9_-]{43}$`));
  expect(creates).toHaveLength(1);
  const linkDialog = page.getByRole("dialog", { name: "Client link" });
  await expect(linkDialog).toContainText("You will not see this link again");
  await expect(linkDialog.getByRole("button", { name: "Copy link" })).toBeFocused();
  await linkDialog.getByRole("button", { name: "Copy link" }).click();
  await expect(linkDialog.getByRole("status")).toHaveText("Link copied.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await linkDialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(createButton).toBeFocused();
  await expectAddressDropped(page, traffic, url);
  await expect(row(page, "Client board")).toContainText("Expires in 10 days");
  await expect(row(page, "Client board")).toContainText("Active");

  // A reopened dialog is a fresh form.
  await createButton.click();
  await expect(dialog.getByRole("textbox", { name: "Label" })).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const opened = await openAnonymously(browser, url);
  expect(opened.status).toBe(200);
  expect(opened.text).toContain("Synthetic launch");

  await page.getByRole("button", { name: "Revoke Client board" }).click();
  const confirm = page.getByRole("dialog", { name: "Revoke link" });
  await expect(confirm).toContainText("cannot recall files already downloaded, prints or screenshots");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: "Revoke Client board" })).toBeFocused();
  expect(revokes).toHaveLength(0);
  await page.getByRole("button", { name: "Revoke Client board" }).click();
  expect(revokes).toHaveLength(0);
  await confirm.getByRole("button", { name: "Revoke link" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(row(page, "Client board")).toContainText("Revoked");
  await expect(row(page, "Client board").getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Share links" })).toBeFocused();
  expect(revokes).toHaveLength(1);
  await expectNeutral404(browser, url);
  await expectAddressDropped(page, traffic, url);
  expect(errors).toEqual([]);
});

test("rotate replaces the address; a create that fails after the revoke says so and retries with the same key", async ({
  page,
  browser,
}) => {
  const traffic = recordTraffic(page);
  const project = await createSharingProject(fixture);
  const first = await createLink(fixture.owner, project.id, "Rotated link", 30);
  await openSharing(page, project.id);
  const creates = createRequests(page, project.id);

  await page.getByRole("button", { name: "Rotate Rotated link" }).click();
  const dialog = page.getByRole("dialog", { name: "Rotate link" });
  await expect(dialog.getByRole("textbox", { name: "Label" })).toHaveValue("Rotated link");
  await expect(dialog.getByRole("textbox", { name: /Expires after/ })).toHaveValue("30");
  await dialog.getByRole("button", { name: "Revoke and create new link" }).click();
  const second = await shownAddress(page);
  await expectNeutral404(browser, `${E2E_ORIGIN}${first.path}`);
  expect((await openAnonymously(browser, second)).status).toBe(200);
  await page.keyboard.press("Escape");
  await expectAddressDropped(page, traffic, second);

  await loseNextCreate(page, project.id, false);
  await page.getByRole("button", { name: "Rotate Rotated link" }).click();
  await dialog.getByRole("button", { name: "Revoke and create new link" }).click();
  await expect(dialog.locator("[data-sharing-alert=already-revoked]")).toContainText("The old link is already revoked");
  await expectNeutral404(browser, second);
  // The outcome is unknown, so the same request is all that can be sent again.
  await expect(dialog.getByRole("textbox", { name: "Label" })).toHaveAttribute("readonly", "");
  await dialog.getByRole("button", { name: "Retry create" }).click();
  const third = await shownAddress(page);
  expect((await openAnonymously(browser, third)).status).toBe(200);
  expect(creates).toHaveLength(3);
  expect(creates[2]!.idempotencyKey).toBe(creates[1]!.idempotencyKey);
  expect(creates[1]!.idempotencyKey).not.toBe(creates[0]!.idempotencyKey);
  await page.getByRole("button", { name: "Done" }).click();
  await expectAddressDropped(page, traffic, third);
  expect((await listLinks(fixture.owner, project.id)).map((link) => link.status).toSorted()).toEqual([
    "active",
    "revoked",
    "revoked",
  ]);
});

test("a create whose answer is lost leaves one link and offers to revoke it; an ambiguous one is the user's choice", async ({
  page,
}) => {
  const project = await createSharingProject(fixture);
  await openSharing(page, project.id);
  const creates = createRequests(page, project.id);
  const dialog = page.getByRole("dialog", { name: "Create link" });

  async function loseCreate(label: string) {
    await loseNextCreate(page, project.id, true);
    await page.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("textbox", { name: "Label" }).fill(label);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.locator("[data-sharing-alert=create-failed]")).toContainText("The link may have been created");
  }

  await loseCreate("Lost link");
  await dialog.getByRole("button", { name: "Retry create" }).click();
  const lost = dialog.locator("[data-sharing-alert=already-created]");
  await expect(lost).toContainText("The link was created, but its address can no longer be shown.");
  await expect(lost).toContainText("It is Lost link, created");
  expect(creates[1]!.idempotencyKey).toBe(creates[0]!.idempotencyKey);
  expect(await listLinks(fixture.owner, project.id)).toHaveLength(1);
  await expect(page.locator("tr[data-row-id]")).toHaveCount(1);
  await snapshot(page, "address-lost");

  // A revoke that fails keeps the step, and with it the name of the link and the locked fields; a retry keeps its key.
  const revokes = revokeRequests(page);
  await page.route((url) => url.pathname.endsWith("/revoke"), (route) => route.fulfill(UNAVAILABLE), { times: 1 });
  await dialog.getByRole("button", { name: "Revoke it and create a new link" }).click();
  await expect(dialog.locator("[data-sharing-alert=create-failed]")).toContainText("No new link created");
  await expect(lost).toContainText("It is Lost link, created");
  await expect(dialog.getByRole("textbox", { name: "Label" })).toHaveAttribute("readonly", "");
  expect(creates).toHaveLength(2);
  await dialog.getByRole("button", { name: "Revoke it and create a new link" }).click();
  await shownAddress(page);
  expect(revokes).toHaveLength(2);
  expect(revokes[1]!.idempotencyKey).toBe(revokes[0]!.idempotencyKey);
  expect(creates[2]!.idempotencyKey).not.toBe(creates[0]!.idempotencyKey);
  await page.getByRole("button", { name: "Done" }).click();
  expect((await listLinks(fixture.owner, project.id)).map((link) => link.status)).toEqual(["active", "revoked"]);

  // The same member makes a second link with this label meanwhile: nothing is preselected.
  await loseCreate("Twin link");
  await createLink(fixture.owner, project.id, "Twin link");
  await dialog.getByRole("button", { name: "Retry create" }).click();
  const choice = dialog.getByRole("group", { name: /Choose the one to revoke/ });
  await expect(choice.getByRole("radio")).toHaveCount(3);
  await expect(choice.getByRole("radio", { checked: true })).toHaveCount(0);
  // The twins share label and may share their second of creation: every choice still reads differently.
  const labels = await choice.locator("label").allInnerTexts();
  expect(labels).toHaveLength(3);
  expect(labels[2]).toBe("Revoke none of them");
  expect(new Set(labels).size, labels.join(" | ")).toBe(labels.length);
  // Until a choice is made the button revokes nothing, so it neither says so nor can be pressed.
  const proceed = dialog.getByRole("button", { name: "Continue" });
  await expect(proceed).toBeDisabled();
  await expect(proceed).not.toHaveClass(/(?:^|\s)bg-destructive(?:\s|$)/);
  await expect(dialog.getByRole("button", { name: "Revoke it and create a new link" })).toHaveCount(0);
  await snapshot(page, "address-lost-choice");
  revokes.length = 0;
  // A submit that gets past the disabled button is still refused.
  await dialog.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(dialog.getByText("Choose which of these links to revoke.")).toBeVisible();
  expect(revokes).toHaveLength(0);
  const chosen = await choice.getByRole("radio").nth(1).getAttribute("value");
  await choice.getByRole("radio").nth(1).check();
  await expect(dialog.getByRole("button", { name: "Revoke it and create a new link" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Revoke it and create a new link" }).click();
  await shownAddress(page);
  expect(revokes.map((request) => request.pathname)).toEqual([apiPath(project.id, `/share-links/${chosen}/revoke`)]);
  await page.getByRole("button", { name: "Done" }).click();

  // One of two matches is revoked already: the lost link may be that one, so the other can be kept.
  await loseCreate("Kept link");
  const other = await createLink(fixture.owner, project.id, "Kept link");
  await send(fixture.owner, "POST", apiPath(project.id, `/share-links/${other.id}/revoke`), { expectedVersion: 1 });
  await dialog.getByRole("button", { name: "Retry create" }).click();
  revokes.length = 0;
  await dialog.getByRole("radio", { name: "Revoke none of them" }).check();
  await dialog.getByRole("button", { name: "Create a new link" }).click();
  await shownAddress(page);
  expect(revokes).toHaveLength(0);
});

test("revoke conflicts and revoke all: a stale dialog reloads, and every link stops at once", async ({ page, browser }) => {
  const project = await createSharingProject(fixture);
  const links = [];
  for (const label of ["First", "Second", "Third"]) links.push(await createLink(fixture.owner, project.id, label));
  await openSharing(page, project.id);

  // Another leader revokes it while the confirmation is open.
  await page.getByRole("button", { name: "Revoke First" }).click();
  await send(fixture.owner, "POST", apiPath(project.id, `/share-links/${links[0]!.id}/revoke`), { expectedVersion: 1 });
  const confirm = page.getByRole("dialog", { name: "Revoke link" });
  await confirm.getByRole("button", { name: "Revoke link" }).click();
  await expect(confirm.getByText("This link is already revoked.")).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Revoke link" })).toHaveCount(0);
  await confirm.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Revoke all" }).click();
  const all = page.getByRole("dialog", { name: "Revoke all links" });
  await expect(all).toContainText("Revoke 2 links?");
  await snapshot(page, "revoke-all-dialog");
  await all.getByRole("button", { name: "Revoke all links" }).click();
  await expect(toast(page, "2 links revoked.")).toBeVisible();
  await expect(page.locator("[data-link-status=revoked]")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Revoke all" })).toBeDisabled();
  for (const link of links) await expectNeutral404(browser, `${E2E_ORIGIN}${link.path}`);
  await snapshot(page, "revoked");
});

test("cadence: 1 to 30 days, and a 409 keeps what was typed", async ({ page }) => {
  const project = await createSharingProject(fixture, { published: false });
  await openSharing(page, project.id, fixture.director);
  await expect(page.locator("[data-slot=nothing-published]")).toContainText("Nothing is published");
  const section = page.locator("[data-slot=cadence]");
  await expect(section).toContainText("Every 7 days");
  await section.getByRole("button", { name: "Change cadence" }).click();
  const dialog = page.getByRole("dialog", { name: "Change update cadence" });
  const field = dialog.getByRole("textbox", { name: "Days between updates" });
  for (const [value, message] of [
    ["", "Use whole days."],
    ["1.5", "Use whole days."],
    ["0", "Use at least 1 day."],
    ["31", "Use at most 30 days."],
  ] as const) {
    await field.fill(value);
    await dialog.getByRole("button", { name: "Save cadence" }).click();
    await expect(dialog.locator("[data-slot=field-error]")).toHaveText(message);
  }
  await field.fill("14");
  await send(fixture.owner, "PUT", apiPath(project.id, "/publication-cadence"), {
    cadenceDays: 21,
    expectedVersion: await projectVersion(fixture.owner, project.id),
  });
  await dialog.getByRole("button", { name: "Save cadence" }).click();
  await expect(dialog.locator("[data-overview-alert=conflict]")).toBeVisible();
  await expect(field).toHaveValue("14");
  await dialog.getByRole("button", { name: "Save cadence" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(section).toContainText("Every 14 days");
  // An open project cannot be archived.
  await expect(page.locator("[data-slot=archive]")).toContainText("Available once the project is completed or canceled.");
  await expect(page.getByRole("button", { name: "Archive project" })).toHaveCount(0);
});

test("archive revokes every link by default, and unarchive turns none back on", async ({ page, browser }) => {
  const project = await createSharingProject(fixture, { closed: true });
  const link = await createLink(fixture.owner, project.id, "Before archive");
  await openSharing(page, project.id);
  await page.getByRole("button", { name: "Archive project" }).click();
  const dialog = page.getByRole("dialog", { name: "Archive project" });
  await expect(dialog.getByRole("checkbox", { name: "Keep one Final Handover link" })).not.toBeChecked();
  await expect(dialog.locator("[data-slot=archive-consequence]")).toContainText("1 link will be revoked");
  await snapshot(page, "archive-default");
  await dialog.getByRole("button", { name: "Archive project" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-slot=archived-notice]")).toContainText("Archived on");
  await expect(row(page, "Before archive")).toContainText("Revoked");
  for (const name of ["Create link", "Change cadence", "Archive project"]) {
    await expect(page.getByRole("button", { name, exact: true }), name).toHaveCount(0);
  }
  await expectNeutral404(browser, `${E2E_ORIGIN}${link.path}`);
  await snapshot(page, "archived");

  await page.goto(`/app/projects/${encodeURIComponent(project.id)}`);
  await expect(page.locator("main [data-slot=archived-badge]")).toHaveText("Archived");
  await page.goto(sharingPath(project.id));
  await page.getByRole("button", { name: "Unarchive project" }).click();
  const unarchive = page.getByRole("dialog", { name: "Unarchive project" });
  await expect(unarchive).toContainText("Revoked links stay revoked");
  await unarchive.getByRole("button", { name: "Unarchive project" }).click();
  await expect(page.locator("[data-slot=archived-notice]")).toHaveCount(0);
  await expect(row(page, "Before archive")).toContainText("Revoked");
  await expect(page.getByRole("button", { name: "Create link" })).toBeEnabled();
  await expectNeutral404(browser, `${E2E_ORIGIN}${link.path}`);
});

test("archive keeps one Final Handover link for 30 days by default, frozen also after unarchive", async ({
  page,
  browser,
}) => {
  const project = await createSharingProject(fixture, { closed: true });
  const kept = await createLink(fixture.owner, project.id, "Final files");
  const dropped = await createLink(fixture.owner, project.id, "Working group");
  await openSharing(page, project.id);
  await page.getByRole("button", { name: "Archive project" }).click();
  const dialog = page.getByRole("dialog", { name: "Archive project" });
  await dialog.getByRole("checkbox", { name: "Keep one Final Handover link" }).check();
  const days = dialog.getByRole("textbox", { name: "Expires after (days)" });
  await expect(days).toHaveValue("30");
  await days.fill("91");
  await dialog.getByRole("button", { name: "Archive project" }).click();
  await expect(dialog.getByText("Choose the link to keep.")).toBeVisible();
  await expect(dialog.getByText("Use at most 90 days.")).toBeVisible();
  await days.fill("30");
  await dialog.getByRole("combobox", { name: "Link to keep" }).click();
  await page.getByRole("option", { name: /Final files/ }).click();
  await expect(dialog.locator("[data-slot=archive-consequence]")).toContainText("1 link will be revoked");
  await expect(dialog).toContainText("version 1");
  await snapshot(page, "archive-retained");

  // A newer version is published meanwhile: a 409 names it as soon as it says the latest was loaded.
  await publish(fixture.owner, project.id);
  await send(fixture.owner, "PUT", apiPath(project.id, "/publication-cadence"), {
    cadenceDays: 21,
    expectedVersion: await projectVersion(fixture.owner, project.id),
  });
  await page.route(
    (url) => url.pathname === apiPath(project.id, "/client"),
    async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.fulfill({ response });
    },
  );
  await dialog.getByRole("button", { name: "Archive project" }).click();
  await expect(dialog.locator("[data-overview-alert=conflict]")).toBeVisible();
  expect(await dialog.textContent()).toContain("stays frozen on version 2");
  await expect(days).toHaveValue("30");
  await dialog.getByRole("button", { name: "Archive project" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, "Final files").locator("[data-slot=final-handover-badge]")).toHaveText("Final Handover");
  await expect(row(page, "Final files")).toContainText("Expires in 30 days");
  await expect(row(page, "Final files")).toContainText("Frozen on version 2");
  await expect(row(page, "Working group")).toContainText("Revoked");
  expect((await openAnonymously(browser, `${E2E_ORIGIN}${kept.path}`)).status).toBe(200);
  await expectNeutral404(browser, `${E2E_ORIGIN}${dropped.path}`);
  await snapshot(page, "final-handover");

  await page.getByRole("button", { name: "Unarchive project" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Unarchive project" }).click();
  await expect(page.locator("[data-slot=archived-notice]")).toHaveCount(0);
  await expect(row(page, "Final files")).toContainText("Frozen on version 2");
  // A frozen link is revoked or left alone, never rotated.
  await expect(row(page, "Final files").getByRole("button")).toHaveText(["Revoke"]);
  await expect(row(page, "Working group")).toContainText("Revoked");
});

test("a Director on a project that requires owner approval gets the notice, and can still archive and revoke", async ({
  page,
}) => {
  const project = await createSharingProject(fixture, { closed: true, strategic: true });
  await createLink(fixture.owner, project.id, "Strategic A");
  await createLink(fixture.owner, project.id, "Strategic B");
  await openSharing(page, project.id, fixture.director);
  await page.getByRole("button", { name: "Revoke Strategic A" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke link" }).click();
  await expect(row(page, "Strategic A")).toContainText("Revoked");
  await page.getByRole("button", { name: "Archive project" }).click();
  const dialog = page.getByRole("dialog", { name: "Archive project" });
  await expect(dialog.locator("[data-slot=retain-unavailable]")).toContainText("only the workspace owner can keep");
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await snapshot(page, "archive-owner-gated");
  await dialog.getByRole("button", { name: "Archive project" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, "Strategic B")).toContainText("Revoked");
});

test("visual states: no links, active and expired links, a full limit and the token dialog with a synthetic address", async ({
  page,
}) => {
  const project = await createSharingProject(fixture, { published: false });
  await openSharing(page, project.id);
  await snapshot(page, "no-links");

  await createLink(fixture.owner, project.id, "Client steering group with a long label that wraps in a narrow column");
  await createLink(fixture.owner, project.id, "Finance reviewer", 45);
  const listUrl = (url: URL) => url.pathname === apiPath(project.id, "/share-links");
  const real = (await (await fixture.owner.get(apiPath(project.id, "/share-links"))).json()) as {
    ok: true;
    items: Record<string, unknown>[];
    activeCount: number;
  };
  const expired = { ...real.items[0], id: "synthetic-expired", label: "Old reviewer", status: "expired", expiresAt: "2026-01-05T03:00:00Z" };
  await page.route(listUrl, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { ...real, items: [...real.items, expired], activeCount: 20 } })
      : route.fallback(),
  );
  await page.reload();
  await expect(page.locator("[data-slot=link-slots]")).toContainText("20 of 20 links in use, including 1 expired.");
  await expect(page.getByRole("button", { name: "Create link" })).toBeDisabled();
  await expect(row(page, "Old reviewer")).toContainText("Expired");
  await expect(row(page, "Old reviewer").getByRole("button")).toHaveText(["Revoke"]);
  await snapshot(page, "links-active-expired");

  await page.setViewportSize(TABS);
  await expect(page.getByRole("list", { name: "Share links" }).getByRole("listitem")).toHaveCount(3);
  await settle(page);
  for (const button of await page.locator("main[data-client-page] button").all()) {
    expect((await button.boundingBox())!.height, await button.innerText()).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize(DESKTOP);
  // Rotate needs no free slot.
  await page.getByRole("button", { name: "Rotate Finance reviewer" }).click();
  await snapshot(page, "rotate-dialog");
  await page.keyboard.press("Escape");

  await page.unroute(listUrl);
  await page.reload();
  await page.route(listUrl, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 201,
          json: { ok: true, link: real.items[0], token: SYNTHETIC_TOKEN, path: `/p/${SYNTHETIC_TOKEN}`, mutationId: "synthetic" },
        })
      : route.fallback(),
  );
  await page.getByRole("button", { name: "Create link" }).click();
  const dialog = page.getByRole("dialog", { name: "Create link" });
  await dialog.getByRole("textbox", { name: "Label" }).fill("Synthetic");
  await snapshot(page, "create-dialog");
  await dialog.getByRole("button", { name: "Create link" }).click();
  expect(await shownAddress(page)).toBe(`${E2E_ORIGIN}/p/${SYNTHETIC_TOKEN}`);
  await snapshot(page, "token-once");
});

test("leaving the page drops an address that is still shown", async ({ page }) => {
  const traffic = recordTraffic(page);
  const project = await createSharingProject(fixture);
  await openSharing(page, project.id);
  await page.goto(`/app/projects/${encodeURIComponent(project.id)}/client`);
  await page.getByRole("navigation", { name: "Client" }).getByRole("link", { name: "Sharing" }).click();
  await page.getByRole("button", { name: "Create link" }).click();
  const dialog = page.getByRole("dialog", { name: "Create link" });
  await dialog.getByRole("textbox", { name: "Label" }).fill("Left open");
  await dialog.getByRole("button", { name: "Create link" }).click();
  const url = await shownAddress(page);
  await page.goBack();
  await expect(page.locator("main[data-client-page=sharing]")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectAddressDropped(page, traffic, url);
  await page.goForward();
  await expect(row(page, "Left open")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectAddressDropped(page, traffic, url);
});
