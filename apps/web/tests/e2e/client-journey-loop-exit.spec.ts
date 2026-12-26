import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  emptyClientJourneyDraft,
  type ClientJourneyDraft,
  type ClientPublicationCommandResponse,
  type ShareLinkView,
} from "@dotteam/shared/contracts/client-journey";
import { E2E_ORIGIN } from "../../playwright.config";
import { projectApi, readJourney, readPlan, saveDraftElsewhere, verifyNextMilestone } from "./client-editor-fixture";
import {
  addPrivateRecords,
  createJourneyLoopCast,
  mediaPathOf,
  PRIVATE_TEXTS,
  privateTexts,
  privateTextsNotStored,
  publicationStates,
  PublicReader,
  readableJourney,
  readPreview,
  readShareLinks,
  removeShareToken,
  withoutTokens,
  type JourneyLoopCast,
} from "./client-journey-loop-fixture";
import { createLink, sharingPath } from "./client-sharing-fixture";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, REPO_ROOT, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { commandHeaders, DESKTOP, settle, signIn, TABS, WIDE, type Viewport } from "./member-admin-fixture";
import {
  addDeliverableFiles,
  addPeriodKpi,
  changeLifecycle,
  createActiveProject,
  createBaselineWithWork,
  imageDeliverable,
  INTERNAL_MARK,
  pdfDeliverable,
  publishDraft,
  syntheticPng,
  SYNTHETIC_PDF,
} from "./public-journey-fixture";
import { addDays, wibToday } from "./task-detail-fixture";

// TASK-109: the Batch 04 exit scenario (AC-17), one serial run on four
// projects of its own team, created through the API:
//
//  1. the Director drafts the finite project's journey in the editor, previews
//     it, publishes `v1` (50 %) and creates a link; the public page shows what
//     the preview showed;
//  2. an anonymous browser opens the link at 360, 390, 1366 and 1536 px;
//  3. a milestone verified between preview and publish answers `409
//     sources_changed` and `v1` stays public; after a new preview `v2` is out;
//  4. `requiresOwnerApproval`: the Director gets no Publish and a `403`, the
//     owner publishes;
//  5. a retainer shows its KPI table with `Unknown` and no progress bar;
//  6. a withdrawn deliverable and a withdrawn `v2`, without fallback to `v1`;
//  7. a revoked link denies the next page and the next media request;
//  8. archive keeps one `Final Handover` link for 30 days, pinned to its
//     version; unarchive reactivates nothing;
// 10. print shows version, period and generation time;
//  9. no private text is in any public answer of the run (last, so that it
//     covers the answers of every other step).
//
// `Awaiting update` is proven by TASK-098, TASK-102 and TASK-107: no route
// accepts a clock. `gate:client-journey-loop` gates the snapshots in
// `design/compare/ui-gate/client-journey-loop`; with
// `CLIENT_JOURNEY_LOOP_EVIDENCE_DIR` set (relative to the repository root) the
// PNGs are written there too. A share address never reaches a title, message,
// snapshot or PNG (`client-journey-loop-fixture.ts`), so traces, videos and
// failure screenshots are off.

test.use({ trace: "off", video: "off", screenshot: "off" });
test.describe.configure({ mode: "serial", timeout: 180_000 });

const GATE_GROUP = "client-journey-loop";
const EVIDENCE_DIR = process.env.CLIENT_JOURNEY_LOOP_EVIDENCE_DIR
  ? path.resolve(REPO_ROOT, process.env.CLIENT_JOURNEY_LOOP_EVIDENCE_DIR)
  : null;
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
/** `B04-L1-11` widths of the client page. */
const PUBLIC_VIEWPORTS = [{ width: 360, height: 800 }, TABS, DESKTOP, WIDE] as const;
/** The printable width of A4 inside the `@page` margins: 210 mm − 2 × 16 mm at 96 dpi. */
const A4_PRINT = { width: 672, height: 1001 } as const;
const DAY_MS = 86_400_000;
const SOURCES_CHANGED = "Sources changed since preview — refresh preview";
const OWNER_ONLY = "Only the owner can publish";

const today = wibToday();
const PERIOD = { start: addDays(today, -6), end: today };
const CLIENT_LINK = `${INTERNAL_MARK} client board`;
const SECOND_LINK = `${INTERNAL_MARK} finance reviewer`;
const HANDOVER_LINK = `${INTERNAL_MARK} final files`;
const WORKING_LINKS = [`${INTERNAL_MARK} working group`, `${INTERNAL_MARK} weekly call`] as const;

const V1 = {
  headline: "Storefront relaunch for Northwind Tea",
  objective: "Launch a faster storefront with a simpler checkout.",
  summary: "The new product pages are built and reviewed.",
  details: "Completed: product listing and search pages.",
};
const V2_SUMMARY = "Checkout is approved and the launch plan has started.";
const IMAGE_TITLE = "Homepage design";
const PDF_TITLE = "Content plan";
/** Client-facing titles of the first three milestones; the fourth stays hidden. */
const MILESTONE_TITLES = ["Discovery and content plan", "Visual design", "Storefront build"];

let cast: JourneyLoopCast;
let reader: PublicReader;
let artwork: Buffer;

/** What the scenario created, filled step by step. Addresses are secrets: never print them. */
const finite = { id: "", privateTaskId: "", imageRevisionId: "", pdfRevisionId: "", link: "", secondLink: "", image: "", pdf: "" };

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  reader = new PublicReader(browser);
  artwork = await syntheticPng(browser, "deliverable-homepage.svg", { width: 960, height: 540 });
  cast = await createJourneyLoopCast();
});

test.afterAll(async () => {
  await cast?.dispose();
});

function draftWith(fields: Partial<ClientJourneyDraft>): ClientJourneyDraft {
  return {
    ...emptyClientJourneyDraft(),
    reportingPeriod: PERIOD,
    contact: { name: "Rina, project lead", channel: "WhatsApp group: Northwind relaunch" },
    ...fields,
  };
}

function shot(name: string): string {
  return path.join(EVIDENCE_DIR!, `client-journey-loop-${name}.png`);
}

// --- Client tab ------------------------------------------------------------

function editor(page: Page): Locator {
  return page.locator("main[data-client-page=publication]");
}

function strip(page: Page): Locator {
  return editor(page).locator("[data-slot=publication-status-strip]");
}

function publication(page: Page, version: number): Locator {
  return editor(page).locator(`[data-publication-version="${version}"]`);
}

function dialog(page: Page, slot: "publish-client" | "withdraw-publication"): Locator {
  return page.locator(`[data-timeline-dialog=${slot}]`);
}

function publishButton(page: Page): Locator {
  return editor(page).getByRole("button", { name: "Publish…" });
}

async function openEditor(page: Page, persona: Persona, projectId: string): Promise<void> {
  await page.context().clearCookies();
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), persona);
  await page.goto(`/app/projects/${encodeURIComponent(projectId)}/client`);
  await expect(editor(page)).toHaveAttribute("data-client-editor-state", "ready");
}

async function previewShown(page: Page): Promise<void> {
  await expect(editor(page).getByRole("region", { name: "Preview" })).toHaveAttribute("data-preview-state", "shown");
  await expect(editor(page).frameLocator("iframe").locator("[data-cj-draft-banner]")).toHaveText("Draft preview — not published");
}

async function saveDraft(page: Page): Promise<void> {
  await editor(page).getByRole("button", { name: "Save draft" }).click();
  await expect(editor(page).locator("[data-slot=draft-save-state]")).toHaveText("All changes saved");
  await previewShown(page);
}

/** Publishes the shown preview through the confirmation dialog and returns the Worker's answer. */
async function confirmPublish(page: Page, version: number, changeNote?: string): Promise<{ status: number; body: unknown }> {
  await publishButton(page).click();
  const confirm = dialog(page, "publish-client");
  if (changeNote !== undefined) await confirm.getByLabel("Change note (optional)").fill(changeNote);
  const answered = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/client/publications"),
  );
  await confirm.getByRole("button", { name: `Publish version ${version}` }).click();
  const answer = await answered;
  return { status: answer.status(), body: await answer.json() };
}

async function publishVersion(page: Page, version: number, changeNote?: string): Promise<ClientPublicationCommandResponse["publication"]> {
  const answer = await confirmPublish(page, version, changeNote);
  expect(answer.status, `publish v${version}`).toBe(201);
  await expect(dialog(page, "publish-client")).toBeHidden();
  await expect(strip(page)).toContainText(`Published v${version}`);
  return (answer.body as ClientPublicationCommandResponse).publication;
}

async function withdraw(page: Page, action: string, reason: string, confirmLabel: string): Promise<void> {
  await editor(page).getByRole("button", { name: action, exact: true }).click();
  const confirm = dialog(page, "withdraw-publication");
  await confirm.getByLabel("Reason").fill(`${INTERNAL_MARK} reason: ${reason}`);
  await confirm.getByRole("button", { name: confirmLabel }).click();
  await expect(confirm).toBeHidden();
}

async function openSharing(page: Page, persona: Persona, projectId: string): Promise<void> {
  await page.context().clearCookies();
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), persona);
  await page.goto(sharingPath(projectId));
  await expect(page.locator("main[data-client-page=sharing]")).toHaveAttribute("data-sharing-state", "ready");
}

function linkRow(page: Page, label: string): Locator {
  return page.getByRole("table", { name: "Share links" }).getByRole("row").filter({ hasText: label });
}

/** Creates a link in the Sharing page and returns its public path; the dialog that shows it is closed again. */
async function createLinkOnScreen(page: Page, label: string): Promise<string> {
  await page.getByRole("button", { name: "Create link" }).click();
  const create = page.getByRole("dialog", { name: "Create link" });
  await create.getByRole("textbox", { name: "Label" }).fill(label);
  await create.getByRole("button", { name: "Create link" }).click();
  const address = await withoutTokens(async () => {
    const shown = page.getByRole("dialog", { name: "Client link" });
    const value = await shown.getByRole("textbox", { name: "Link address" }).inputValue();
    await shown.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    return value;
  }).catch(async (error: unknown) => {
    // A failed test writes an outline of the open page: it must not show the address.
    await page.goto("about:blank");
    throw error;
  });
  expect(address.startsWith(`${E2E_ORIGIN}/p/`), "the dialog shows a public address").toBe(true);
  await expect(linkRow(page, label)).toContainText("Active");
  return new URL(address).pathname;
}

/** Gate snapshot of an internal screen at the gate widths, and PNGs with the evidence directory set. */
async function snapshot(page: Page, name: string, options: { panel?: "Draft" | "Preview"; dialog?: boolean } = {}): Promise<void> {
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    if (viewport === TABS && options.panel !== undefined) {
      await editor(page).getByRole("button", { name: options.panel, exact: true }).click();
    }
    if (options.dialog !== true) await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await expect(page.locator("main")).toHaveCount(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${name} fits ${viewport.width} px`,
    ).toBeLessThanOrEqual(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, shot(`${name}-${viewport.width}`), { fullPage: options.dialog !== true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

// --- Client page -----------------------------------------------------------

/** No internal chrome and no internal address, on a page that fits its width. */
async function expectClientPage(page: Page): Promise<void> {
  const seen = await page.evaluate(() => ({
    chrome: document.querySelectorAll("nav, aside, [role=navigation], [data-slot]").length,
    internalLinks: [...document.querySelectorAll("[href], [src]")]
      .map((element) => new URL(element.getAttribute("href") ?? element.getAttribute("src")!, document.baseURI))
      .filter((url) => url.origin === location.origin && !/^\/(?:p|brand)\//.test(url.pathname)).length,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  expect(seen).toMatchObject({ chrome: 0, internalLinks: 0 });
  expect(seen.overflow, "horizontal scroll in px").toBeLessThanOrEqual(0);
}

/** Opens `address` at every client width: shared checks, `inspect`, then the `public-<name>` snapshot. */
async function publicScreens(address: string, name: string, inspect: (page: Page, viewport: Viewport) => Promise<void>): Promise<void> {
  for (const viewport of PUBLIC_VIEWPORTS) {
    await reader.open(address, viewport, async (page) => {
      await expectClientPage(page);
      await inspect(page, viewport);
      if (EVIDENCE_DIR) await page.screenshot({ path: shot(`public-${name}-${viewport.width}`), fullPage: true });
      // The gate measures the expanded update too: text inside a closed <details> has no paint to measure.
      await page.evaluate(() => document.querySelectorAll("details").forEach((details) => (details.open = true)));
      await removeShareToken(page);
      await saveUiGateSnapshot(page, GATE_GROUP, `public-${name}`);
    });
  }
}

async function expectVersion(page: Page, version: number, headline: string): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(headline);
  await expect(page.locator("[data-cj-freshness=current]")).toContainText(`Version ${version}`);
}

/**
 * `readableJourney` lines split at the two places where a draft and a
 * publication differ by design: the status line under the hidden `Status`
 * heading, and the footer fact after `Version` (`Status` on a draft,
 * `Published` on the client page). `content` is everything else.
 */
function splitPublicationStatus(lines: readonly string[], footerTerm: "Status" | "Published") {
  const content = [...lines];
  const footer = content.splice(content.lastIndexOf(footerTerm), 2);
  const status = content.splice(content.indexOf("Status") + 1, 2);
  return { content, status, footer };
}

/** Saves private text into the shared draft, on top of what is published. */
async function keepPrivateDraft(): Promise<void> {
  const { draft } = await readJourney(cast.director, finite.id);
  await saveDraftElsewhere(cast.director, finite.id, {
    headline: PRIVATE_TEXTS.draftHeadline,
    latestUpdate: { ...draft.latestUpdate, details: PRIVATE_TEXTS.draftDetails },
  });
}

test("1. the Director drafts, previews and publishes v1 at 50 % and shares it; the client page equals the preview", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  finite.id = await createActiveProject(cast, { startInDays: -40, targetInDays: 45 });
  await createBaselineWithWork(cast, finite.id, [
    { weight: 20, inDays: 2, work: "verified" },
    { weight: 30, inDays: 4, work: "verified" },
    { weight: 25, inDays: 25, work: "none" },
    { weight: 25, inDays: 45, work: "none" },
  ]);
  const [image, pdf] = await addDeliverableFiles(cast, finite.id, [
    { extension: "png", bytes: artwork },
    { extension: "pdf", bytes: SYNTHETIC_PDF },
  ]);
  [finite.imageRevisionId, finite.pdfRevisionId] = [image!, pdf!];
  finite.privateTaskId = await addPrivateRecords(cast, finite.id);

  await openEditor(page, cast.directorPersona, finite.id);
  await expect(strip(page)).toHaveText("Not published");
  const form = editor(page).getByRole("form", { name: "Client draft" });
  await form.getByLabel("Headline").fill(V1.headline);
  await form.getByLabel("Objective").fill(V1.objective);
  await form.getByLabel("Reporting period start").fill(PERIOD.start);
  await form.getByLabel("Reporting period end").fill(PERIOD.end);
  await form.getByLabel("Update summary").fill(V1.summary);
  await form.getByLabel("Update details").fill(V1.details);
  await form.getByLabel("Who acts next").click();
  await page.getByRole("option", { name: "Client" }).click();
  await form.getByRole("textbox", { name: "Next action" }).fill("Confirm the final product photos.");
  await form.getByLabel("Contact name").fill("Rina, project lead");
  for (const [index, title] of MILESTONE_TITLES.entries()) {
    await form.getByRole("checkbox", { name: `Show ${INTERNAL_MARK} milestone ${index + 1}` }).check();
    await form.getByLabel(`Client-facing title for ${INTERNAL_MARK} milestone ${index + 1}`).fill(title);
  }
  const items = form.locator("[data-editor-deliverable]");
  for (const [index, file] of [`${INTERNAL_MARK}-1.png`, `${INTERNAL_MARK}-2.pdf`].entries()) {
    await form.getByLabel("Add a file").click();
    await page.getByRole("option", { name: new RegExp(file.replace(".", "\\.")) }).click();
    await expect(items).toHaveCount(index + 1);
  }
  await items.nth(0).getByLabel("Deliverable title").fill(IMAGE_TITLE);
  await items.nth(0).getByLabel("Image description").fill("Homepage with a wide banner above three product cards");
  await items.nth(1).getByLabel("Deliverable title").fill(PDF_TITLE);
  await saveDraft(page);

  const frame = editor(page).frameLocator("iframe");
  await expect(frame.locator("[data-cj-percent]")).toHaveText("50%");
  const previewedLines = await frame.locator("body").evaluate(readableJourney);
  // A draft never claims to be published or current.
  const { content: previewed, ...draftStatus } = splitPublicationStatus(previewedLines, "Status");
  expect(draftStatus).toEqual({ status: ["Not published yet", "Preview of Version 1"], footer: ["Status", "Not published yet"] });
  const previewHash = (await readPreview(cast.director, finite.id)).contentHash;
  await snapshot(page, "editor-preview-director", { panel: "Preview" });

  const v1 = await publishVersion(page, 1, PRIVATE_TEXTS.changeNote);
  expect(v1.contentHash, "the published content is the previewed content").toBe(previewHash);
  await expect(publication(page, 1)).toContainText(PRIVATE_TEXTS.changeNote);

  await page.getByRole("navigation", { name: "Client" }).getByRole("link", { name: "Sharing" }).click();
  await expect(page.locator("main[data-client-page=sharing]")).toHaveAttribute("data-sharing-state", "ready");
  finite.link = await createLinkOnScreen(page, CLIENT_LINK);
  finite.secondLink = await createLinkOnScreen(page, SECOND_LINK);
  await snapshot(page, "sharing-active-director");

  await reader.open(finite.link, DESKTOP, async (client) => {
    const shown = splitPublicationStatus(await client.locator("body").evaluate(readableJourney), "Published");
    // Everything but the publication status is what the preview showed.
    expect(shown.content).toEqual(previewed);
    expect(shown.status).toEqual(["Current", "Published <time> WIB · Version 1"]);
    expect(shown.footer).toEqual(["Published", "<time> WIB"]);
    for (const text of [V1.headline, V1.objective, V1.summary, V1.details, ...MILESTONE_TITLES, IMAGE_TITLE, PDF_TITLE]) {
      expect(previewed, "the preview shows what was typed").toContain(text);
    }
    finite.image = await mediaPathOf(client, IMAGE_TITLE);
    finite.pdf = await mediaPathOf(client, PDF_TITLE);
  });
  for (const [what, address, bytes] of [
    ["image", finite.image, artwork],
    ["PDF", finite.pdf, SYNTHETIC_PDF],
  ] as const) {
    const media = await reader.get(address);
    expect(media.status, `published ${what}`).toBe(200);
    expect(media.body.equals(bytes), `published ${what} bytes`).toBe(true);
  }
  expect(errors).toEqual([]);
});

test("2. an anonymous browser opens the link at 360, 390, 1366 and 1536 px without internal chrome or horizontal scroll", async () => {
  await publicScreens(finite.link, "finite-v1", async (page) => {
    await expectVersion(page, 1, V1.headline);
    await expect(page.locator("[data-cj-percent]")).toHaveText("50%");
    await expect(page.getByRole("progressbar", { name: "Verified progress 50%" })).toBeVisible();
    await expect(page.locator("[data-cj-progress-basis]")).toContainText("Progress covers all 4 agreed milestones");
    await expect(page.locator(".cj-stage-title")).toHaveText(MILESTONE_TITLES);
    await expect(page.locator("[data-cj-deliverable=image] img")).toBeVisible();
  });
});

test("3. a source change between preview and publish answers 409 sources_changed and keeps v1 public; a new preview publishes v2", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await openEditor(page, cast.directorPersona, finite.id);
  await previewShown(page);
  await editor(page).getByLabel("Update summary").fill(V2_SUMMARY);
  await saveDraft(page);
  await verifyNextMilestone(cast.director, finite.id);

  const refused = await confirmPublish(page, 2);
  expect({ status: refused.status, body: refused.body }).toMatchObject({
    status: 409,
    body: { ok: false, error: "VERSION_CONFLICT", reason: "sources_changed" },
  });
  const confirm = dialog(page, "publish-client");
  await expect(confirm.locator("[data-publish-alert=sources]")).toContainText(SOURCES_CHANGED);
  await expect(confirm.getByRole("button", { name: "Publish version 2" })).toHaveCount(0);
  await snapshot(page, "sources-changed-director", { dialog: true });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(editor(page).locator("[data-editor-alert=sources-changed]")).toContainText(SOURCES_CHANGED);
  await expect(publishButton(page)).toBeDisabled();
  await expect(strip(page)).toContainText("Published v1");
  expect(await publicationStates(cast.director, finite.id)).toEqual(["v1 current"]);
  await reader.open(finite.link, DESKTOP, async (client) => {
    await expectVersion(client, 1, V1.headline);
    await expect(client.locator("[data-cj-percent]")).toHaveText("50%");
    await expect(client.locator("body")).not.toContainText(V2_SUMMARY);
  });

  await editor(page).getByRole("button", { name: "Refresh preview" }).click();
  await expect(editor(page).locator("[data-editor-alert=sources-changed]")).toHaveCount(0);
  await expect(editor(page).frameLocator("iframe").locator("[data-cj-percent]")).toHaveText("75%");
  await expect(publishButton(page)).toBeEnabled();
  await publishVersion(page, 2);
  expect(await publicationStates(cast.director, finite.id)).toEqual(["v2 current", "v1 superseded"]);

  // An unpublished draft on top of v2 stays private.
  await keepPrivateDraft();
  expect(await privateTextsNotStored(cast, finite.id, finite.privateTaskId)).toEqual([]);
  await reader.open(finite.link, DESKTOP, async (client) => {
    await expectVersion(client, 2, V1.headline);
    await expect(client.locator("[data-cj-percent]")).toHaveText("75%");
    await expect(client.locator("#cj-update")).toContainText(V2_SUMMARY);
    await expect(client.locator("#cj-log li")).toHaveCount(1);
    await expect(client.locator("#cj-log li")).toContainText("Version 1");
  });
  expect(errors).toEqual([]);
});

test("4. requiresOwnerApproval: the Director is offered no publish and gets 403; the owner publishes", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const projectId = await createActiveProject(cast, { startInDays: -5, targetInDays: 60, requiresOwnerApproval: true });
  await openEditor(page, cast.directorPersona, projectId);
  const headline = "Regional rollout for Northwind Tea";
  await editor(page).getByLabel("Headline").fill(headline);
  await saveDraft(page);
  await expect(publishButton(page)).toHaveCount(0);
  await expect(editor(page).locator("[data-slot=publish-note]")).toHaveText(OWNER_ONLY);
  await editor(page).getByRole("button", { name: "Review publication" }).click();
  const review = dialog(page, "publish-client");
  await expect(review.locator("[data-slot=publish-refusal]")).toHaveText(OWNER_ONLY);
  await expect(review.getByRole("button", { name: "Publish version 1" })).toBeDisabled();
  await snapshot(page, "owner-approval-director", { dialog: true });

  // The same publish straight at the API, with a preview that is current.
  const preview = await readPreview(cast.director, projectId);
  const attempt = await cast.director.post(projectApi(projectId, "/client/publications"), {
    headers: commandHeaders(),
    data: { expectedVersion: preview.draftVersion, expectedSourceSignature: preview.sourceSignature },
  });
  expect(attempt.status(), "Director publish on a requiresOwnerApproval project").toBe(403);
  expect(await publicationStates(cast.owner, projectId)).toEqual([]);
  const link = await createLink(cast.director, projectId, CLIENT_LINK);
  await reader.expectDenied(link.path, "a link before the first publication");

  await openEditor(page, OWNER_PERSONA, projectId);
  await previewShown(page);
  await publishVersion(page, 1);
  await reader.open(link.path, DESKTOP, (client) => expectVersion(client, 1, headline));
  expect(errors).toEqual([]);
});

test("5. a retainer shows its KPI table with Unknown and no progress bar", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const projectId = await createActiveProject(cast, { startInDays: -90, reportingMode: "retainer" });
  const kpi = { periodStart: PERIOD.start, periodEnd: PERIOD.end, measurementSource: "Analytics export" };
  await addPeriodKpi(cast.director, projectId, { ...kpi, name: "Organic sessions", target: 12_000, actual: 9_450, unit: "sessions" });
  await addPeriodKpi(cast.director, projectId, { ...kpi, name: "Qualified enquiries", target: 40, actual: null, unit: "enquiries" });
  await openEditor(page, cast.directorPersona, projectId);
  const headline = "Search and social retainer";
  await editor(page).getByLabel("Headline").fill(headline);
  await saveDraft(page);
  await publishVersion(page, 1);
  const link = await createLink(cast.director, projectId, CLIENT_LINK);
  await publicScreens(link.path, "retainer", async (client) => {
    await expectVersion(client, 1, headline);
    const rows = client.locator("[data-cj-kpis] tbody tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: "Organic sessions" }).locator(".cj-num")).toHaveText(["12,000 sessions", "9,450 sessions"]);
    await expect(rows.filter({ hasText: "Qualified enquiries" }).locator(".cj-num")).toHaveText(["40 enquiries", "Unknown"]);
    await expect(client.locator("progress, [role=progressbar], [data-cj-percent]")).toHaveCount(0);
    await expect(client.locator("#cj-progress")).not.toContainText("%");
  });
  expect(errors).toEqual([]);
});

test("6. a withdrawn deliverable is gone with its media; a withdrawn v2 leaves the neutral 404, never v1", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  expect((await reader.get(finite.image)).status, "image of v2 before its withdrawal").toBe(200);
  await openEditor(page, cast.directorPersona, finite.id);
  await withdraw(page, `Withdraw ${IMAGE_TITLE} from version 2`, "wrong banner", "Withdraw deliverable");
  await expect(publication(page, 2).locator("[data-publication-deliverable=withdrawn]")).toContainText(IMAGE_TITLE);
  await expect(publication(page, 2).locator("[data-slot=publication-status]")).toHaveText("Current");
  await reader.expectDenied(finite.image, "media of a withdrawn deliverable");
  expect((await reader.get(finite.pdf)).status, "the other deliverable").toBe(200);
  await publicScreens(finite.link, "deliverable-withdrawn", async (client) => {
    await expectVersion(client, 2, V1.headline);
    const unavailable = client.locator("[data-cj-deliverable=unavailable]");
    await expect(unavailable).toHaveCount(1);
    await expect(unavailable.getByRole("heading")).toHaveText(IMAGE_TITLE);
    await expect(unavailable).toContainText("This file is no longer available.");
    await expect(unavailable.locator("a, img")).toHaveCount(0);
    await expect(client.locator("#cj-deliverables img")).toHaveCount(0);
  });

  await withdraw(page, "Withdraw version 2", "published too early", "Withdraw version");
  await expect(strip(page)).toHaveText("Not published");
  await expect(publication(page, 2).locator("[data-slot=publication-status]")).toHaveText("Withdrawn");
  await expect(publication(page, 1).locator("[data-slot=publication-status]")).toHaveText("Superseded");
  await snapshot(page, "history-withdrawn-director", { panel: "Draft" });
  expect(await publicationStates(cast.director, finite.id)).toEqual(["v2 withdrawn", "v1 superseded"]);
  await reader.expectDenied(finite.link, "the link after v2 was withdrawn");
  await reader.expectDenied(finite.pdf, "media after v2 was withdrawn");
  await reader.expectDenied(finite.image, "media of v1 after v2 was withdrawn");
  expect(errors).toEqual([]);
});

test("7. a revoked link denies the next page and the next media request; another link of the project keeps working", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const { milestones } = await readPlan(cast.director, finite.id);
  // The correction after a withdrawal is a new version, and it brings both links back.
  const v3 = await publishDraft(
    cast.director,
    finite.id,
    draftWith({
      headline: V1.headline,
      objective: V1.objective,
      latestUpdate: { summary: "The corrected homepage design is ready.", details: "" },
      milestones: MILESTONE_TITLES.map((publicTitle, index) => ({
        milestoneId: milestones.find((row) => row.name === `${INTERNAL_MARK} milestone ${index + 1}`)!.id,
        publicTitle,
        visible: true,
      })),
      deliverables: [
        imageDeliverable(finite.imageRevisionId, IMAGE_TITLE, "Homepage with a wide banner above three product cards"),
        pdfDeliverable(finite.pdfRevisionId, PDF_TITLE),
      ],
    }),
  );
  expect(v3.pubVersion).toBe(3);
  await keepPrivateDraft();
  let secondMedia = "";
  for (const address of [finite.link, finite.secondLink]) {
    await reader.open(address, DESKTOP, async (client) => {
      await expectVersion(client, 3, V1.headline);
      // The withdrawn v2 is out of the release log.
      await expect(client.locator("#cj-log li")).toHaveCount(1);
      await expect(client.locator("#cj-log li")).toContainText("Version 1");
      secondMedia = await mediaPathOf(client, PDF_TITLE);
      if (address === finite.link) {
        finite.image = await mediaPathOf(client, IMAGE_TITLE);
        finite.pdf = secondMedia;
      }
    });
  }
  for (const address of [finite.image, finite.pdf, secondMedia]) {
    expect((await reader.get(address)).status, "media of v3").toBe(200);
  }

  await openSharing(page, cast.directorPersona, finite.id);
  await page.getByRole("button", { name: `Revoke ${CLIENT_LINK}` }).click();
  const confirm = page.getByRole("dialog", { name: "Revoke link" });
  await confirm.getByRole("button", { name: "Revoke link" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(linkRow(page, CLIENT_LINK)).toContainText("Revoked");
  await expect(linkRow(page, SECOND_LINK)).toContainText("Active");
  await reader.expectDenied(finite.link, "the page of a revoked link");
  await reader.expectDenied(finite.image, "the image of a revoked link");
  await reader.expectDenied(finite.pdf, "the PDF of a revoked link");
  await reader.open(finite.secondLink, DESKTOP, (client) => expectVersion(client, 3, V1.headline));
  expect((await reader.get(secondMedia)).status, "media of the other link").toBe(200);
  await snapshot(page, "sharing-revoked-director");
  expect(errors).toEqual([]);
});

test("8. archive keeps one Final Handover link for 30 days on its version; unarchive reactivates nothing and a new version does not move it", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const projectId = await createActiveProject(cast, { startInDays: -90, targetInDays: 1 });
  await createBaselineWithWork(cast, projectId, [{ weight: 100, inDays: 1, work: "verified" }]);
  const [cover] = await addDeliverableFiles(cast, projectId, [{ extension: "png", bytes: artwork }]);
  await changeLifecycle(cast.director, projectId, "complete");
  const draft = draftWith({
    headline: "Brand guide handover for Northwind Tea",
    latestUpdate: { summary: "Every agreed file is delivered.", details: "" },
    deliverables: [imageDeliverable(cover!, "Brand guide cover", "Cover page of the brand guide")],
  });
  await publishDraft(cast.director, projectId, draft);
  const handover = await createLink(cast.director, projectId, HANDOVER_LINK);
  const working: { id: string; path: string }[] = [];
  for (const label of WORKING_LINKS) working.push(await createLink(cast.director, projectId, label));
  let handoverMedia = "";
  await reader.open(handover.path, DESKTOP, async (client) => {
    handoverMedia = await mediaPathOf(client, "Brand guide cover");
  });
  const workingMedia = working.map((link) => handoverMedia.replace(handover.path, link.path));
  for (const address of [...working.map((link) => link.path), ...workingMedia]) {
    expect((await reader.get(address)).status, "a working link before the archive").toBe(200);
  }

  await openSharing(page, cast.directorPersona, projectId);
  await page.getByRole("button", { name: "Archive project" }).click();
  const archive = page.getByRole("dialog", { name: "Archive project" });
  await archive.getByRole("checkbox", { name: "Keep one Final Handover link" }).check();
  await expect(archive.getByRole("textbox", { name: "Expires after (days)" })).toHaveValue("30");
  await archive.getByRole("combobox", { name: "Link to keep" }).click();
  await page.getByRole("option", { name: new RegExp(HANDOVER_LINK) }).click();
  await expect(archive.locator("[data-slot=archive-consequence]")).toContainText("2 links will be revoked");
  await snapshot(page, "archive-final-handover-director", { dialog: true });
  // Stored instants have whole seconds.
  const archivedFrom = Math.floor(Date.now() / 1_000) * 1_000;
  await archive.getByRole("button", { name: "Archive project" }).click();
  await expect(archive).toHaveCount(0);
  const archivedTo = Date.now();

  const linksAfterArchive = await readShareLinks(cast.director, projectId);
  const state = (links: readonly ShareLinkView[]) =>
    Object.fromEntries(
      links.map(({ label, status, finalHandover, pinnedPubVersion }) => [label, { status, finalHandover, pinnedPubVersion }]),
    );
  const expectedState = {
    [HANDOVER_LINK]: { status: "active", finalHandover: true, pinnedPubVersion: 1 },
    ...Object.fromEntries(WORKING_LINKS.map((label) => [label, { status: "revoked", finalHandover: false, pinnedPubVersion: null }])),
  };
  expect(state(linksAfterArchive)).toEqual(expectedState);
  const expiresAt = linksAfterArchive.find((link) => link.id === handover.id)!.expiresAt!;
  expect(Date.parse(expiresAt), "expiry 30 days after the archive").toBeGreaterThanOrEqual(archivedFrom + 30 * DAY_MS);
  expect(Date.parse(expiresAt), "expiry 30 days after the archive").toBeLessThanOrEqual(archivedTo + 30 * DAY_MS);
  await expect(linkRow(page, HANDOVER_LINK)).toContainText("Expires in 30 days");
  await expect(linkRow(page, HANDOVER_LINK)).toContainText("Frozen on version 1");
  await snapshot(page, "archived-director");
  const expectWorkingLinksDenied = async (when: string) => {
    for (const address of [...working.map((link) => link.path), ...workingMedia]) {
      await reader.expectDenied(address, `a working link ${when}`);
    }
  };
  await expectWorkingLinksDenied("after the archive");
  const showsHandover = async (client: Page) => {
    await expectVersion(client, 1, draft.headline);
    await expect(client.locator(".cj-status")).toContainText("Completed");
    await expect(client.locator("[data-cj-deliverable=image] img")).toHaveCount(1);
  };
  await publicScreens(handover.path, "final-handover", showsHandover);

  await page.getByRole("button", { name: "Unarchive project" }).click();
  await page.getByRole("dialog", { name: "Unarchive project" }).getByRole("button", { name: "Unarchive project" }).click();
  await expect(page.locator("[data-slot=archived-notice]")).toHaveCount(0);
  const linksAfterUnarchive = await readShareLinks(cast.director, projectId);
  expect(state(linksAfterUnarchive)).toEqual(expectedState);
  expect(linksAfterUnarchive.find((link) => link.id === handover.id)!.expiresAt).toBe(expiresAt);
  await expectWorkingLinksDenied("after the unarchive");

  // A new version reaches a new link, never the handover page or its media.
  const later = "Brand guide, second edition";
  expect((await publishDraft(cast.director, projectId, { ...draft, headline: later, deliverables: [] })).pubVersion).toBe(2);
  const fresh = await createLink(cast.director, projectId, CLIENT_LINK);
  await reader.open(fresh.path, DESKTOP, (client) => expectVersion(client, 2, later));
  await reader.open(handover.path, DESKTOP, showsHandover);
  expect((await reader.get(handoverMedia)).status, "handover media after a new version").toBe(200);
  await expectWorkingLinksDenied("after a new version");
  expect(errors).toEqual([]);
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-24` as the page shows it, computed independently of the renderer. */
function shownDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

function shownInstant(instant: number): string {
  const wib = new Date(instant + 7 * 3_600_000).toISOString();
  return `${shownDate(wib.slice(0, 10))}, ${wib.slice(11, 16)} WIB`;
}

test("10. print shows version, reporting period and generation time", async () => {
  const openedAt = Date.now();
  await reader.open(finite.secondLink, A4_PRINT, async (page) => {
    const loadedAt = Date.now();
    await page.emulateMedia({ media: "print" });
    // The fixed print script opens every collapsed detail before printing.
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    await expect(page.getByRole("button", { name: "Print PDF", includeHidden: true })).toBeHidden();
    const facts = page.locator("[data-cj-print-facts]");
    const fact = (term: string) => facts.locator("div", { has: page.getByText(term, { exact: true }) }).locator("dd");
    for (const term of ["Version", "Reporting period", "Generated"]) await expect(fact(term), term).toBeVisible();
    await expect(fact("Version")).toHaveText("Version 3");
    await expect(fact("Reporting period")).toHaveText(`${shownDate(PERIOD.start)} – ${shownDate(PERIOD.end)}`);
    expect([shownInstant(openedAt), shownInstant(loadedAt)]).toContain((await fact("Generated").innerText()).replaceAll("\u00a0", " "));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    if (EVIDENCE_DIR) await page.screenshot({ path: shot("print-finite-a4"), fullPage: true });
  });
});

test("9. no private text is in any public answer of the run, and no snapshot holds a share token", async () => {
  // Not vacuous: every private text is stored, and the scan finds what a client may see.
  expect(await privateTextsNotStored(cast, finite.id, finite.privateTaskId)).toEqual([]);
  const count = (kind: string, status: number) => reader.answers.filter((answer) => answer.kind === kind && answer.status === status).length;
  for (const kind of ["page", "media"]) {
    for (const status of [200, 404]) expect(count(kind, status), `${kind} answers with ${status}`).toBeGreaterThan(5);
  }
  expect(reader.leaks({ headline: V1.headline, pdfTitle: PDF_TITLE })).toEqual(["headline in page 200", "pdfTitle in media 200", "pdfTitle in page 200"]);
  expect(reader.leaks(privateTexts(cast))).toEqual([]);

  const root = path.join(UI_GATE_DIR, GATE_GROUP);
  const files = await readdir(root, { recursive: true });
  expect(files.filter((file) => /^public-.*\.html$/.test(file))).toHaveLength(4 * PUBLIC_VIEWPORTS.length);
  for (const file of files.filter((name) => name.endsWith(".html"))) {
    expect(/\/p\/[A-Za-z0-9_-]{43}/.test(await readFile(path.join(root, file), "utf8")), `share address in ${file}`).toBe(false);
  }
  expect(files.filter((file) => file.split(path.sep)[0] === "p")).toEqual([]);
});
