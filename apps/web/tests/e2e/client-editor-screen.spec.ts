import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type {
  ClientPreviewResponse,
  ClientPublicationCommandResponse,
  PublishClientJourneyInput,
  SaveClientDraftInput,
} from "@dotteam/shared/contracts/client-journey";
import { expect, test, type FrameLocator, type Locator, type Page, type Request } from "@playwright/test";
import {
  createClientEditorFixture,
  projectApi,
  readJourney,
  readPlan,
  saveDraftElsewhere,
  send,
  verifyNextMilestone,
  withApi,
  type ClientEditorFixture,
} from "./client-editor-fixture";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, type Persona } from "./helpers/session-personas";
import { delayRenders } from "./helpers/late-renders";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { DESKTOP, settle, signIn, TABS, WIDE, type Viewport } from "./member-admin-fixture";
import { addDays, wibToday } from "./task-detail-fixture";

// TASK-103 (`ui.client-editor`, UI-10, AC-07, AC-CJ-03, AC-CJ-04, AC-CJ-06):
// the publication editor on projects this file creates through the API. Saves
// and their field errors; the exact preview in the sandboxed `srcdoc` frame
// (styles, session-gated image, no CSP violation, no script); publishing only
// through the confirmation dialog with the previewed version and signature
// (`contentHash` of the preview equals the published one); both `409`s
// without losing typed text; the owner gate; withdrawals, approvals, the
// archived and Staff views. `gate:client-editor` gates the snapshots in
// `design/compare/ui-gate/client-editor`; with `CLIENT_EDITOR_EVIDENCE_DIR`
// set, each is also written there as a PNG.

const GATE_GROUP = "client-editor";
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
const EVIDENCE_DIR = process.env.CLIENT_EDITOR_EVIDENCE_DIR;
const SOURCES_CHANGED = "Sources changed since preview — refresh preview";
const DRAFT_CHANGED = "The draft changed elsewhere";
const OWNER_ONLY = "Only the owner can publish";

/**
 * Playwright's tracing injects its snapshot script into every frame and the
 * sandbox refuses it; without tracing the preview logs nothing. Expected only
 * in the tests that open the preview, where `previewShown` proves that the
 * document itself carries no script.
 */
const TRACING_BLOCKED_IN_PREVIEW =
  "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set.";

let fixture: ClientEditorFixture;

test.describe.configure({ mode: "serial", timeout: 90_000 });

test.beforeAll(async () => {
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  fixture = await createClientEditorFixture();
});

function main(page: Page): Locator {
  return page.locator("main[data-client-page=publication]");
}

function strip(page: Page): Locator {
  return main(page).locator("[data-slot=publication-status-strip]");
}

function dialog(page: Page, slot: string): Locator {
  return page.locator(`[data-timeline-dialog=${slot}]`);
}

function frame(page: Page): FrameLocator {
  return main(page).frameLocator("iframe");
}

function preview(page: Page): Locator {
  return main(page).getByRole("region", { name: "Preview" });
}

function publishButton(page: Page): Locator {
  return main(page).getByRole("button", { name: "Publish…" });
}

function saveButton(page: Page): Locator {
  return main(page).getByRole("button", { name: "Save draft" });
}

function publication(page: Page, version: number): Locator {
  return main(page).locator(`[data-publication-version="${version}"]`);
}

async function openEditor(page: Page, persona: Persona, projectId: string, viewport: Viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(`/app/projects/${encodeURIComponent(projectId)}/client`);
  await expect(main(page)).toHaveAttribute("data-client-editor-state", "ready");
}

async function save(page: Page): Promise<void> {
  await saveButton(page).click();
  await expect(main(page).locator("[data-slot=draft-save-state]")).toHaveText("All changes saved");
}

async function previewShown(page: Page): Promise<void> {
  await expect(preview(page)).toHaveAttribute("data-preview-state", "shown");
  await expect(frame(page).locator("[data-cj-draft-banner]")).toHaveText("Draft preview — not published");
  const element = main(page).locator("iframe");
  await expect(element).toHaveAttribute("sandbox", "allow-same-origin");
  const srcdoc = (await element.getAttribute("srcdoc")) ?? "";
  expect(srcdoc).toContain("<!doctype html>");
  expect(srcdoc).not.toMatch(/<script/i);
  expect(srcdoc).not.toMatch(/javascript:/i);
  expect(srcdoc).not.toMatch(/<[^>]*\son[a-z]+\s*=/i);
}

async function expectPageFits(page: Page): Promise<void> {
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("main header")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

/** Gate snapshot and optional evidence PNG at each gate width; `panel` is what the 390 px toggle shows. */
async function snapshot(page: Page, name: string, options: { panel?: "Draft" | "Preview"; dialog?: boolean } = {}): Promise<void> {
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    if (viewport === TABS && options.panel !== undefined) {
      await main(page).getByRole("button", { name: options.panel, exact: true }).click();
    }
    if (options.dialog !== true) await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await expectPageFits(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `client-editor-${name}-${viewport.width}.png`), {
        fullPage: options.dialog !== true,
      });
    }
  }
  await page.setViewportSize(DESKTOP);
}

/** Every write to `pathname` the page sends: body and Idempotency-Key. */
function recordWrites<T>(page: Page, suffix: string): { body: T; key: string }[] {
  const writes: { body: T; key: string }[] = [];
  page.on("request", (request: Request) => {
    if (request.method() !== "GET" && new URL(request.url()).pathname.endsWith(suffix)) {
      writes.push({ body: request.postDataJSON() as T, key: request.headers()["idempotency-key"] ?? "" });
    }
  });
  return writes;
}

/** The last preview answer the page got. */
function recordPreviews(page: Page): ClientPreviewResponse[] {
  const previews: ClientPreviewResponse[] = [];
  page.on("response", (response) => {
    if (response.ok() && new URL(response.url()).pathname.endsWith("/client/preview")) {
      void response.json().then((body) => previews.push(body as ClientPreviewResponse));
    }
  });
  return previews;
}

test("first save: field errors at their fields, then the exact preview in a sandboxed frame", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page, [TRACING_BLOCKED_IN_PREVIEW]);
  const saves = recordWrites<SaveClientDraftInput>(page, "/client/draft");
  await openEditor(page, fixture.director, fixture.finite.id);
  expect((await page.request.get(page.url())).headers()["content-security-policy"]).toContain("script-src 'self'");
  await expect(strip(page)).toHaveText("Not published");
  await expect(preview(page)).toHaveAttribute("data-preview-state", "unsaved");
  await expect(publishButton(page)).toBeDisabled();
  await expect(saveButton(page)).toBeDisabled();
  await snapshot(page, "not-published", { panel: "Draft" });

  const form = main(page).getByRole("form", { name: "Client draft" });
  expect(await form.getByRole("heading", { level: 3 }).allTextContents()).toEqual([
    "Summary",
    "Latest update",
    "Next action",
    "Milestones",
    "Deliverables",
    "Contact",
    "Risk note",
  ]);
  // A refused save keeps the text and goes to the first field it names.
  await form.getByLabel("Headline").fill("The new site is taking shape");
  await form.getByLabel("Reporting period start").fill(wibToday());
  await saveButton(page).click();
  await expect(form.getByLabel("Reporting period end")).toBeFocused();
  await expect(form.getByLabel("Reporting period end")).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByLabel("Headline")).toHaveValue("The new site is taking shape");
  await form.getByLabel("Reporting period end").fill(addDays(wibToday(), 6));

  await form.getByLabel("Objective").fill("A faster site that the client team can edit.");
  await form.getByLabel("Update summary").fill("The home page design is ready to review.");
  await form.getByLabel("Who acts next").click();
  await page.getByRole("option", { name: "Client" }).click();
  await form.getByRole("textbox", { name: "Next action" }).fill("Review the home page design.");
  await form.getByLabel("Due date").fill(addDays(wibToday(), 7));
  await form.getByLabel("Contact name").fill("Synthetic Contact");
  await form.getByRole("checkbox", { name: /Show Design sign-off/ }).check();

  // Files come from task evidence; the image needs a description before anything can be previewed.
  const picker = form.getByLabel("Add a file");
  await picker.click();
  await expect(page.getByRole("option")).toHaveCount(2);
  await page.getByRole("option", { name: /home-design/ }).click();
  await picker.click();
  await page.getByRole("option", { name: /brand-guide/ }).click();
  await form.getByRole("button", { name: "Add link" }).click();
  const items = form.locator("[data-editor-deliverable]");
  await expect(items).toHaveCount(3);
  await items.nth(0).getByLabel("Deliverable title").fill("Home page design");
  await expect(items.nth(1).getByLabel("Image description")).toHaveCount(0);
  await items.nth(1).getByLabel("Deliverable title").fill("Brand guide");
  await items.nth(2).getByLabel("Deliverable title").fill("Staging site");
  await items.nth(2).getByLabel("Link address").fill("https://staging.example.test/");
  await save(page);
  await expect(preview(page)).toHaveAttribute("data-preview-state", "refused");
  await expect(publishButton(page)).toBeDisabled();
  const title = form.getByLabel("Client-facing title for Design sign-off");
  await expect(title).toBeFocused();
  await expect(form.getByText("Enter a client-facing title or hide this milestone.")).toBeVisible();
  const alt = items.nth(0).getByLabel("Image description");
  await expect(alt).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByText("Describe the image.")).toBeVisible();
  await snapshot(page, "preview-refused", { panel: "Draft" });

  await title.fill("Design approved");
  await expect(form.getByText("Enter a client-facing title or hide this milestone.")).toHaveCount(0);
  await alt.fill("Home page design with a large heading");
  await expect(publishButton(page)).toBeDisabled();
  await save(page);
  await previewShown(page);
  await expect(publishButton(page)).toBeEnabled();
  expect(saves.map((write) => write.body.expectedVersion)).toEqual([null, null, 1]);
  expect(new Set(saves.map((write) => write.key)).size).toBe(3);

  // The renderer runs styled in the real frame, loads the session-gated image and runs nothing.
  const element = main(page).locator("iframe");
  expect(await element.evaluate((node) => node.hasAttribute("srcdoc") && !node.hasAttribute("src"))).toBe(true);
  await expect(frame(page).getByRole("heading", { level: 1 })).toHaveText("The new site is taking shape");
  const image = frame(page).locator("[data-cj-deliverable=image] img");
  await image.scrollIntoViewIfNeeded();
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(48);
  await expect(image).toHaveAttribute("src", new RegExp(`/files/[^/]+/revisions/${fixture.finite.imageRevisionId}$`));
  await expect(image).toHaveAttribute("alt", "Home page design with a large heading");
  const styles = await frame(page).locator("body").evaluate((body) => ({
    sheets: body.ownerDocument.styleSheets.length,
    margin: getComputedStyle(body).marginTop,
    banner: getComputedStyle(body.querySelector("[data-cj-draft-banner]") as Element).backgroundColor,
  }));
  expect(styles).toMatchObject({ sheets: 1, margin: "0px" });
  expect(styles.banner).not.toBe("rgba(0, 0, 0, 0)");
  await expect(frame(page).locator("script, main a[href]")).toHaveCount(0);
  await snapshot(page, "preview", { panel: "Preview" });
  await snapshot(page, "draft-saved", { panel: "Draft" });

  // Below 1024 px one panel shows at a time; the toggle reaches the other.
  await page.setViewportSize(TABS);
  await expect(form).toBeVisible();
  await expect(preview(page)).toBeHidden();
  await main(page).getByRole("button", { name: "Preview", exact: true }).click();
  await expect(form).toBeHidden();
  await previewShown(page);
  await expect(publishButton(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test("publish only through the confirmation dialog; the published hash is the previewed one", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page, [TRACING_BLOCKED_IN_PREVIEW]);
  const publishes = recordWrites<PublishClientJourneyInput>(page, "/client/publications");
  const previews = recordPreviews(page);
  await openEditor(page, fixture.director, fixture.finite.id);
  // Sharing now holds "nothing published" in the query cache; the end of this test returns to it.
  const clientNav = page.getByRole("navigation", { name: "Client" });
  const nothingPublished = page.locator("[data-slot=nothing-published]");
  await clientNav.getByRole("link", { name: "Sharing" }).click();
  await expect(nothingPublished).toBeVisible();
  await clientNav.getByRole("link", { name: "Publication" }).click();
  await previewShown(page);

  // Unsaved text is not in the preview, so it cannot be published.
  const headline = main(page).getByLabel("Headline");
  await headline.fill("Something unsaved");
  await expect(publishButton(page)).toBeDisabled();
  await expect(main(page).locator("[data-slot=publish-note]")).toHaveText(/Save your changes first/);
  await headline.fill("The new site is taking shape");
  await expect(publishButton(page)).toBeEnabled();

  await publishButton(page).click();
  const confirm = dialog(page, "publish-client");
  await expect(confirm.getByRole("heading", { name: "Publish version 1" })).toBeVisible();
  const facts = confirm.locator("[data-slot=publish-facts]");
  await expect(facts).toContainText("v1");
  await expect(facts.locator("[data-slot=project-health]")).toContainText("On track");
  await expect(facts.locator("[data-slot=project-progress]")).toContainText("0%");
  await expect(facts.locator("[data-slot=baseline-version]")).toHaveText("Baseline v1");
  await expect(facts.locator("[data-slot=publish-deliverable-count]")).toHaveText("3");
  await snapshot(page, "publish-confirm", { dialog: true });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(publishButton(page)).toBeFocused();
  expect(publishes).toHaveLength(0);

  // A lost answer is retried with the same key.
  await publishButton(page).click();
  await confirm.getByLabel("Change note (optional)").fill("First version for the client.");
  await page.route((url) => url.pathname.endsWith("/client/publications"), (route) => route.abort("connectionreset"), { times: 1 });
  await confirm.getByRole("button", { name: "Publish version 1" }).click();
  await expect(confirm.locator("[data-publish-alert=refused]")).toContainText("Your entries are kept");
  const shown = previews.at(-1);
  const answer = page.waitForResponse((response) => response.url().endsWith("/client/publications") && response.ok());
  await confirm.getByRole("button", { name: "Publish version 1" }).click();
  const published = ((await (await answer).json()) as ClientPublicationCommandResponse).publication;
  await expect(confirm).toBeHidden();
  expect(publishes).toHaveLength(2);
  expect(publishes[0]?.key).toBe(publishes[1]?.key);
  expect(publishes[1]?.body).toEqual({
    expectedVersion: shown?.draftVersion,
    expectedSourceSignature: shown?.sourceSignature,
    changeNote: "First version for the client.",
  });
  expect(published.contentHash).toBe(shown?.contentHash);

  await expect(strip(page)).toHaveText(/^Published v1 · [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
  const entry = publication(page, 1);
  await expect(entry.locator("[data-slot=publication-status]")).toHaveText("Current");
  await expect(entry).toContainText(`by ${fixture.director.name}`);
  await expect(entry).toContainText("Change note: First version for the client.");
  await previewShown(page);
  await snapshot(page, "published", { panel: "Preview" });

  // Sharing shows the new version from the shared cache, before its own refetch answers.
  const held = await holdNextRequest(page, `/api/v1/projects/${encodeURIComponent(fixture.finite.id)}/client`);
  await clientNav.getByRole("link", { name: "Sharing" }).click();
  await expect(page.locator("main")).toHaveAttribute("data-sharing-state", "ready");
  await expect(nothingPublished).toHaveCount(0);
  await held.release();
  expect(errors.filter((error) => !error.includes("net::ERR_CONNECTION_RESET"))).toEqual([]);
});

test("sources changed: the draft and note stay, a new preview is one click, and it carries a new signature", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page, [TRACING_BLOCKED_IN_PREVIEW]);
  const publishes = recordWrites<PublishClientJourneyInput>(page, "/client/publications");
  await openEditor(page, fixture.director, fixture.finite.id);
  await main(page).getByLabel("Update summary").fill("The design is approved and the build has started.");
  await save(page);
  await previewShown(page);
  await withApi(fixture.director, (api) => verifyNextMilestone(api, fixture.finite.id));

  await publishButton(page).click();
  const confirm = dialog(page, "publish-client");
  await confirm.getByLabel("Change note (optional)").fill("Design is done.");
  await confirm.getByRole("button", { name: "Publish version 2" }).click();
  await expect(confirm.locator("[data-publish-alert=sources]")).toContainText(SOURCES_CHANGED);
  await expect(confirm.locator("[data-publish-alert=sources]")).not.toContainText(DRAFT_CHANGED);
  await expect(confirm.getByRole("button", { name: "Publish version 2" })).toHaveCount(0);
  await snapshot(page, "sources-changed", { dialog: true });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(preview(page).locator("[data-editor-alert=sources-changed]")).toContainText(SOURCES_CHANGED);
  await expect(publishButton(page)).toBeDisabled();
  await expect(main(page).getByLabel("Update summary")).toHaveValue("The design is approved and the build has started.");

  await preview(page).getByRole("button", { name: "Refresh preview" }).click();
  await expect(preview(page).locator("[data-editor-alert=sources-changed]")).toHaveCount(0);
  await expect(publishButton(page)).toBeEnabled();
  await publishButton(page).click();
  await expect(confirm.getByLabel("Change note (optional)")).toHaveValue("Design is done.");
  await confirm.getByRole("button", { name: "Publish version 2" }).click();
  await expect(confirm).toBeHidden();
  await expect(strip(page)).toContainText("Published v2");
  await expect(publication(page, 1).locator("[data-slot=publication-status]")).toHaveText("Superseded");
  expect(publishes).toHaveLength(2);
  expect(publishes[1]?.body.expectedSourceSignature).not.toBe(publishes[0]?.body.expectedSourceSignature);
  expect(publishes[1]?.key).not.toBe(publishes[0]?.key);
  expect(errors).toEqual([]);
});

test("a draft saved elsewhere never discards typed text, on save and on publish", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page, [TRACING_BLOCKED_IN_PREVIEW]);
  await openEditor(page, fixture.director, fixture.finite.id);
  await previewShown(page);
  const form = main(page).getByRole("form", { name: "Client draft" });
  await form.getByLabel("Headline").fill("My headline");
  await form.getByLabel("Update details").fill("Details typed here.");
  await withApi(OWNER_PERSONA, (api) =>
    saveDraftElsewhere(api, fixture.finite.id, { headline: "Their headline", objective: "Their objective." }),
  );
  await saveButton(page).click();
  const changed = form.locator("[data-editor-alert=draft-changed]");
  await expect(changed).toContainText(DRAFT_CHANGED);
  await expect(changed).not.toContainText("Sources changed");
  await expect(form.getByLabel("Headline")).toHaveValue("My headline");
  await expect(form.getByLabel("Update details")).toHaveValue("Details typed here.");
  await expect(publishButton(page)).toBeDisabled();
  await snapshot(page, "draft-conflict", { panel: "Draft" });

  await changed.getByRole("button", { name: "Load latest draft" }).click();
  await expect(changed).toHaveCount(0);
  await expect(form.getByLabel("Headline")).toHaveValue("My headline");
  await expect(form.getByLabel("Update details")).toHaveValue("Details typed here.");
  await expect(form.getByLabel("Objective")).toHaveValue("Their objective.");
  await expect(form.locator("[data-editor-alert=draft-merged]")).toContainText("Headline: Their headline");
  await save(page);
  const saved = await withApi(fixture.director, (api) => readJourney(api, fixture.finite.id));
  expect(saved.draft).toMatchObject({ headline: "My headline", objective: "Their objective." });

  // The same 409 on a publish: nothing is published, and the wording is the draft's.
  await previewShown(page);
  await publishButton(page).click();
  const confirm = dialog(page, "publish-client");
  await confirm.getByLabel("Change note (optional)").fill("Kept note.");
  await withApi(OWNER_PERSONA, (api) => saveDraftElsewhere(api, fixture.finite.id, { objective: "Their second objective." }));
  await confirm.getByRole("button", { name: "Publish version 3" }).click();
  await expect(confirm.locator("[data-publish-alert=draft]")).toContainText(DRAFT_CHANGED);
  await confirm.getByRole("button", { name: "Refresh preview" }).click();
  await expect(confirm).toBeHidden();
  await expect(form.getByLabel("Objective")).toHaveValue("Their second objective.");
  await expect(publishButton(page)).toBeEnabled();
  await publishButton(page).click();
  await expect(confirm.getByLabel("Change note (optional)")).toHaveValue("Kept note.");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  expect((await withApi(fixture.director, (api) => readJourney(api, fixture.finite.id))).history).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("a lost save is retried with the same key; leaving with unsaved text asks first", async ({ page }) => {
  const saves = recordWrites<SaveClientDraftInput>(page, "/client/draft");
  await openEditor(page, fixture.director, fixture.finite.id);
  const headline = main(page).getByLabel("Headline");
  await headline.fill("Saved on the second try");
  await page.route((url) => url.pathname.endsWith("/client/draft"), (route) => route.abort("connectionreset"), { times: 1 });
  await saveButton(page).click();
  await expect(main(page).locator("[data-editor-alert=save-failed]")).toContainText("Your entries are kept");
  await expect(headline).toHaveValue("Saved on the second try");
  await save(page);
  expect(saves).toHaveLength(2);
  expect(saves[0]?.key).toBe(saves[1]?.key);
  await headline.fill("Another change");
  await save(page);
  expect(saves[2]?.key).not.toBe(saves[1]?.key);

  await headline.fill("Unsaved change");
  const leave = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await page.getByRole("navigation", { name: "Client" }).getByRole("link", { name: "Sharing" }).click();
  await leave.getByRole("button", { name: "Keep editing" }).click();
  await expect(leave).toBeHidden();
  await expect(headline).toHaveValue("Unsaved change");
  await page.getByRole("navigation", { name: "Client" }).getByRole("link", { name: "Sharing" }).click();
  await leave.getByRole("button", { name: "Leave page" }).click();
  await expect(page).toHaveURL(/\/client\/sharing$/);
});

test("strategic project: a Director reviews but only the owner can publish", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page, [TRACING_BLOCKED_IN_PREVIEW]);
  const publishes = recordWrites<PublishClientJourneyInput>(page, "/client/publications");
  await openEditor(page, fixture.director, fixture.strategic.id);
  await main(page).getByLabel("Headline").fill("Strategic work is on track");
  await save(page);
  await previewShown(page);
  await expect(publishButton(page)).toHaveCount(0);
  await expect(main(page).locator("[data-slot=publish-note]")).toHaveText(OWNER_ONLY);
  await main(page).getByRole("button", { name: "Review publication" }).click();
  const confirm = dialog(page, "publish-client");
  await expect(confirm.locator("[data-slot=publish-refusal]")).toHaveText(OWNER_ONLY);
  await expect(confirm.getByRole("button", { name: "Publish version 1" })).toBeDisabled();
  // Without a baseline there is no number to show.
  await expect(confirm.locator("[data-slot=progress-value]")).toHaveText("Unknown");
  await snapshot(page, "owner-gated", { dialog: true });
  expect(publishes).toHaveLength(0);

  await page.context().clearCookies();
  await openEditor(page, OWNER_PERSONA, fixture.strategic.id);
  await previewShown(page);
  await publishButton(page).click();
  await expect(confirm.locator("[data-slot=publish-refusal]")).toHaveCount(0);
  await confirm.getByRole("button", { name: "Publish version 1" }).click();
  await expect(strip(page)).toContainText("Published v1");
  expect(errors).toEqual([]);
});

test("history: withdraw a deliverable, record an approval, withdraw the version without fallback", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page, [TRACING_BLOCKED_IN_PREVIEW]);
  await openEditor(page, fixture.director, fixture.finite.id);
  const current = publication(page, 2);
  await current.getByRole("button", { name: "Withdraw Brand guide from version 2" }).click();
  const withdraw = dialog(page, "withdraw-publication");
  await withdraw.getByRole("button", { name: "Withdraw deliverable" }).click();
  await expect(withdraw.getByText("Enter a reason.")).toBeVisible();
  await expect(withdraw.getByLabel("Reason")).toBeFocused();
  await withdraw.getByLabel("Reason").fill("The guide is outdated.");
  // The journey moves behind the open dialog: the reason stays and the retry works.
  await withApi(OWNER_PERSONA, (api) => saveDraftElsewhere(api, fixture.finite.id, { riskNote: "Not needed now." }));
  await withdraw.getByRole("button", { name: "Withdraw deliverable" }).click();
  await expect(withdraw.locator("[data-timeline-alert=conflict]")).toBeVisible();
  await expect(withdraw.getByLabel("Reason")).toHaveValue("The guide is outdated.");
  await withdraw.getByRole("button", { name: "Withdraw deliverable" }).click();
  await expect(withdraw).toBeHidden();
  await expect(current.locator("[data-publication-deliverable=withdrawn]")).toContainText("The guide is outdated.");
  await expect(current.locator("[data-slot=publication-status]")).toHaveText("Current");

  await current.getByRole("button", { name: "Record external approval for version 2" }).click();
  const approval = dialog(page, "record-approval");
  await expect(approval.getByRole("heading", { name: "Manually recorded external approval" })).toBeVisible();
  await approval.getByRole("button", { name: "Record approval" }).click();
  await expect(approval.getByLabel("Approved by")).toBeFocused();
  await approval.getByLabel("Approved by").fill("Synthetic Client Lead");
  await approval.getByLabel("Channel").click();
  await page.getByRole("option", { name: "WhatsApp" }).click();
  await approval.getByLabel("Evidence reference").fill("Synthetic chat, message 12");
  await approval.getByLabel("Applies to").click();
  await page.getByRole("option", { name: "Home page design" }).click();
  await approval.getByLabel("Approved on (WIB)").fill(addDays(wibToday(), 1));
  await approval.getByRole("button", { name: "Record approval" }).click();
  await expect(approval.getByLabel("Approved on (WIB)")).toHaveAttribute("aria-invalid", "true");
  await expect(approval.getByLabel("Approved by")).toHaveValue("Synthetic Client Lead");
  await snapshot(page, "approval-dialog", { dialog: true });
  await approval.getByLabel("Approved on (WIB)").fill(wibToday());
  await approval.getByRole("button", { name: "Record approval" }).click();
  await expect(approval).toBeHidden();
  const recorded = current.locator("[data-publication-approval]");
  await expect(recorded).toContainText("Manually recorded external approval");
  await expect(recorded).toContainText("Approved by Synthetic Client Lead via WhatsApp");
  await expect(recorded).toContainText("Home page design");
  await expect(recorded.locator("[data-slot=approval-recorder]")).toContainText(`Recorded by ${fixture.director.name}`);
  await snapshot(page, "history", { panel: "Draft" });

  await current.getByRole("button", { name: "Withdraw version 2" }).click();
  await expect(withdraw).toContainText("no earlier version takes its place");
  await withdraw.getByLabel("Reason").fill("Published too early.");
  await snapshot(page, "withdraw-dialog", { dialog: true });
  await withdraw.getByRole("button", { name: "Withdraw version" }).click();
  await expect(withdraw).toBeHidden();
  await expect(strip(page)).toHaveText("Not published");
  await expect(current.locator("[data-slot=publication-status]")).toHaveText("Withdrawn");
  await expect(current).toContainText("Published too early.");
  await expect(current.getByRole("button")).toHaveCount(0);
  await expect(publication(page, 1).locator("[data-slot=publication-status]")).toHaveText("Superseded");
  await previewShown(page);
  await snapshot(page, "withdrawn", { panel: "Preview" });
  expect(errors).toEqual([]);
});

test("a project at risk needs a risk note before it can be previewed", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page, [TRACING_BLOCKED_IN_PREVIEW]);
  await withApi(OWNER_PERSONA, async (api) => {
    const { project } = (await (await api.get(projectApi(fixture.strategic.id))).json()) as { project: { version: number } };
    await send(
      api,
      "post",
      projectApi(fixture.strategic.id, "/baselines"),
      { expectedVersion: project.version, addMilestones: [{ name: "Pilot", criteria: "", weight: 1, targetDate: addDays(wibToday(), 1) }] },
      201,
    );
    const { task } = await send<{ task: { id: string } }>(
      api,
      "post",
      projectApi(fixture.strategic.id, "/tasks"),
      { title: "Pilot run", description: "Synthetic.", priority: 1, assigneeUserId: fixture.directorId },
      201,
    );
    const [milestone] = (await readPlan(api, fixture.strategic.id)).milestones;
    await send(api, "put", projectApi(fixture.strategic.id, `/milestones/${milestone?.id}/tasks`), {
      expectedVersion: milestone?.version,
      add: [{ taskId: task.id, required: true }],
    });
  });
  await openEditor(page, OWNER_PERSONA, fixture.strategic.id);
  await expect(preview(page)).toHaveAttribute("data-preview-state", "refused");
  const note = main(page).getByRole("textbox", { name: "Risk note" });
  await expect(note).toHaveAttribute("aria-invalid", "true");
  await expect(publishButton(page)).toBeDisabled();
  await preview(page).getByRole("button", { name: "Go to the first field" }).click();
  await expect(note).toBeFocused();
  await note.fill("The pilot starts one day late; the launch date is unchanged.");
  await save(page);
  await previewShown(page);
  await expect(frame(page).getByText("The pilot starts one day late")).toBeVisible();
  await publishButton(page).click();
  await expect(dialog(page, "publish-client").locator("[data-slot=project-health]")).toContainText("At risk");
  expect(errors).toEqual([]);
});

test("retainer: unknown KPIs read Unknown in the dialog; archived is read-only", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page, [TRACING_BLOCKED_IN_PREVIEW]);
  await openEditor(page, fixture.director, fixture.retainer.id);
  await main(page).getByLabel("Headline").fill("Monthly report");
  await save(page);
  await previewShown(page);
  await publishButton(page).click();
  const confirm = dialog(page, "publish-client");
  const progress = confirm.locator("[data-slot=project-progress]");
  await expect(progress).toContainText("1 period KPI · 1 unknown actual");
  await expect(progress).not.toContainText("%");
  await expect(progress.getByRole("progressbar")).toHaveCount(0);
  await confirm.getByRole("button", { name: "Publish version 1" }).click();
  await expect(strip(page)).toContainText("Published v1");

  await withApi(OWNER_PERSONA, async (api) => {
    const { project } = (await (await api.get(projectApi(fixture.retainer.id))).json()) as { project: { version: number } };
    const canceled = await send<{ version: number }>(api, "post", projectApi(fixture.retainer.id, "/lifecycle"), {
      action: "cancel",
      reason: "Synthetic archive check.",
      expectedVersion: project.version,
    });
    await send(api, "post", projectApi(fixture.retainer.id, "/archive"), { expectedVersion: canceled.version });
  });
  await page.reload();
  await expect(strip(page)).toContainText("Archived");
  await expect(strip(page)).toContainText("Published v1");
  await expect(saveButton(page)).toHaveCount(0);
  await expect(publishButton(page)).toHaveCount(0);
  await expect(main(page).getByLabel("Headline")).toBeDisabled();
  await previewShown(page);
  await expect(publication(page, 1).getByRole("button", { name: "Withdraw version 1" })).toBeVisible();
  await snapshot(page, "archived", { panel: "Draft" });
  expect(errors).toEqual([]);
});

test("loading, error with retry, awaiting update, and Staff get the neutral not-found", async ({ page }) => {
  const journeyPath = projectApi(fixture.finite.id, "/client");
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), fixture.director);
  const held = await holdNextRequest(page, journeyPath);
  await page.goto(`/app/projects/${encodeURIComponent(fixture.finite.id)}/client`);
  await held.arrived;
  await expect(main(page)).toHaveAttribute("data-client-editor-state", "loading");
  await snapshot(page, "loading");
  await held.release();
  await expect(main(page)).toHaveAttribute("data-client-editor-state", "ready");

  await page.route(
    (url) => url.pathname === journeyPath,
    (route) => route.fulfill({ status: 404, json: { ok: false, error: { code: "NOT_FOUND", message: "Not found.", requestId: "synthetic" } } }),
  );
  await page.reload();
  await expect(main(page)).toHaveAttribute("data-client-editor-state", "error");
  await snapshot(page, "error");
  await page.unrouteAll({ behavior: "wait" });
  await main(page).getByRole("button", { name: "Retry" }).click();
  await expect(main(page)).toHaveAttribute("data-client-editor-state", "ready");

  // Freshness is the server's: its `awaiting_update` answer is shown as is.
  await page.route(
    (url) => url.pathname === projectApi(fixture.strategic.id, "/client"),
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { journey: { freshness: object } };
      body.journey.freshness = { state: "awaiting_update", daysSincePublication: 9, cadenceDays: 7, label: "Awaiting update" };
      await route.fulfill({ response, json: body });
    },
  );
  await page.goto(`/app/projects/${encodeURIComponent(fixture.strategic.id)}/client`);
  await expect(strip(page)).toContainText("Published v1");
  await expect(strip(page)).toContainText("Awaiting update");
  await page.unrouteAll({ behavior: "wait" });

  await page.context().clearCookies();
  await signIn(page.context(), fixture.staff);
  const clientReads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith(journeyPath)) clientReads.push(request.url());
  });
  await page.goto(`/app/projects/${encodeURIComponent(fixture.finite.id)}/client`);
  await expect(page.getByText("This page is not available.")).toBeVisible();
  await expect(main(page)).toHaveCount(0);
  expect(clientReads).toEqual([]);
});

// Last in the file: the delayed renders slow every later step of a page, and the snapshot flows above stay fast.
test("a refused save focuses the first invalid field even when its render comes late", async ({ page }) => {
  // No version of the finite project is published, whether the tests above ran or not.
  await openEditor(page, fixture.director, fixture.finite.id);
  await expect(strip(page)).toHaveText("Not published");
  const form = main(page).getByRole("form", { name: "Client draft" });
  const periodEnd = form.getByLabel("Reporting period end");
  await form.getByLabel("Headline").fill("A headline typed before a refused save");
  await form.getByLabel("Reporting period start").fill(wibToday());
  // A start without an end is what the save refuses; the tests above may have saved an end.
  await periodEnd.fill("");
  // The render that marks the field now comes long after the next animation frame.
  await delayRenders(page);
  await saveButton(page).click();
  await expect(periodEnd).toBeFocused();
  await expect(periodEnd).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByLabel("Headline")).toHaveValue("A headline typed before a refused save");
});
