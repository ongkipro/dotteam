import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test, type Page } from "@playwright/test";
import { emptyClientJourneyDraft, type ClientJourneyDraft } from "@dotteam/shared/contracts/client-journey";
import { E2E_ORIGIN } from "../../playwright.config";
import { REPO_ROOT, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import {
  addDeliverableFiles,
  addPeriodKpi,
  archiveWithFinalHandover,
  changeLifecycle,
  createActiveProject,
  createBaselineWithWork,
  createPublicJourneyCast,
  createShareLink,
  imageDeliverable,
  INTERNAL_MARK,
  pdfDeliverable,
  publishDraft,
  syntheticPng,
  SYNTHETIC_PDF,
  withdrawDeliverable,
  type PublicJourneyCast,
  type SharedJourney,
} from "./public-journey-fixture";
import { addDays, wibToday } from "./task-detail-fixture";

// TASK-105: `UI-09` on the local Worker with real published data. Every
// record goes through the Batch 04 API as the Director or `owner`
// (`public-journey-fixture.ts`); every page is `/p/<token>` in a fresh
// browser context without a session. States: finite `v1` at 50 %, a strategic
// retainer with an `Unknown` actual, withdrawn deliverables and a
// `Final Handover` link; `Awaiting update` stays with TASK-098 and TASK-102,
// because no route accepts a clock. `gate:public-journey` gates the
// `public-*` snapshots in `design/compare/ui-gate/public-journey`; with
// `PUBLIC_JOURNEY_EVIDENCE_DIR` set (for example `docs/evidence/task-105`,
// relative to the repository root) the PNGs are written there too. The share
// token never reaches a title, message, snapshot or PNG, so traces are off.

test.use({ trace: "off" });
test.describe.configure({ mode: "serial", timeout: 120_000 });

const GATE_GROUP = "public-journey";
const EVIDENCE_DIR = process.env.PUBLIC_JOURNEY_EVIDENCE_DIR
  ? path.resolve(REPO_ROOT, process.env.PUBLIC_JOURNEY_EVIDENCE_DIR)
  : null;
const PHONE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** `B04-L1-11` widths. */
const VIEWPORTS = [{ width: 360, height: 800 }, PHONE, DESKTOP, WIDE] as const;
/** The printable width of A4 inside the `@page` margins: 210 mm − 2 × 16 mm at 96 dpi. */
const A4_PRINT = { width: 672, height: 1001 } as const;
/** What replaces the token in snapshots and messages. */
const TOKEN_PLACEHOLDER = "share-token";
const MIN_TOUCH_PX = 44;
const WORDMARK_FILE = path.join(REPO_ROOT, "apps", "web", "public", "brand", "dotteam-wordmark.svg");

type StateName = "finite-v1-50" | "retainer-unknown" | "withdrawn-deliverable" | "final-handover";
const STATE_NAMES = ["finite-v1-50", "retainer-unknown", "withdrawn-deliverable", "final-handover"] as const satisfies readonly StateName[];

const shared = {} as Record<StateName, SharedJourney>;
let cast: PublicJourneyCast;
/** A link of the archived project that the archive revoked. */
let revokedPath = "";
/** Media paths of the withdrawn project that worked before the withdrawal. */
const withdrawnMedia: string[] = [];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const today = wibToday();
const PERIOD = { start: `${today.slice(0, 7)}-01`, end: endOfMonth(today) };

function endOfMonth(date: string): string {
  const [year, month] = date.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** `2026-12-24` → `24 Dec 2026`, computed independently of the renderer. */
function shownDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** A UTC instant as the page shows it in WIB, computed independently of the renderer. */
function shownInstant(instant: string | number): string {
  const wib = new Date(new Date(instant).getTime() + 7 * 3_600_000).toISOString();
  return `${shownDate(wib.slice(0, 10))}, ${wib.slice(11, 16)} WIB`;
}

const SHOWN_PERIOD = `${shownDate(PERIOD.start)} – ${shownDate(PERIOD.end)}`;

function draftWith(fields: Partial<ClientJourneyDraft>): ClientJourneyDraft {
  return { ...emptyClientJourneyDraft(), reportingPeriod: PERIOD, ...fields };
}

const CONTACT = { name: "Rina, project lead", channel: "WhatsApp group: Northwind relaunch" };

async function publishFinite(images: { homepage: Buffer; checkout: Buffer }): Promise<SharedJourney> {
  const projectId = await createActiveProject(cast, { startInDays: -60, targetInDays: 45 });
  const milestoneIds = await createBaselineWithWork(cast, projectId, [
    { weight: 20, inDays: 2, work: "verified" },
    { weight: 30, inDays: 4, work: "verified" },
    { weight: 25, inDays: 20, work: "started" },
    { weight: 15, inDays: 45, work: "none" },
    { weight: 10, inDays: 45, work: "none" },
  ]);
  const [homepage, checkout, plan] = await addDeliverableFiles(cast, projectId, [
    { extension: "png", bytes: images.homepage },
    { extension: "png", bytes: images.checkout },
    { extension: "pdf", bytes: SYNTHETIC_PDF },
  ]);
  const titles = ["Discovery and content plan", "Visual design", "Storefront build", "Launch and handover", ""];
  const publication = await publishDraft(
    cast.director,
    projectId,
    draftWith({
      headline: "Storefront relaunch for Northwind Tea",
      objective: "Launch a faster storefront with a simpler checkout before the next seasonal campaign.",
      latestUpdate: {
        summary: "The new product pages are built and reviewed. Checkout work started this week.",
        details:
          "Completed: product listing, product detail and search pages.\n\nIn progress: the two-step checkout and the order confirmation email.",
      },
      nextAction: { owner: "client", text: "Confirm the final product photos for the tea gift sets.", dueDate: addDays(today, 10) },
      contact: CONTACT,
      // The fifth milestone stays hidden; the progress basis still counts it.
      milestones: milestoneIds.map((milestoneId, index) => ({ milestoneId, publicTitle: titles[index]!, visible: index < 4 })),
      deliverables: [
        imageDeliverable(homepage!, "Homepage design", "Homepage with a wide banner above three product cards"),
        imageDeliverable(checkout!, "Checkout on a phone", "Checkout form with address fields and one button"),
        pdfDeliverable(plan!, "Content plan"),
        { kind: "link", url: "https://staging.example.com/northwind/storefront", title: "Staging preview" },
      ],
    }),
  );
  return { projectId, publication, path: (await createShareLink(cast.director, projectId)).path };
}

async function publishRetainer(): Promise<SharedJourney> {
  const projectId = await createActiveProject(cast, {
    reportingMode: "retainer",
    requiresOwnerApproval: true,
    startInDays: -120,
  });
  const period = { periodStart: PERIOD.start, periodEnd: PERIOD.end };
  await addPeriodKpi(cast.director, projectId, { ...period, name: "Organic sessions", target: 12_000, actual: 9_450, unit: "sessions", measurementSource: "Analytics export" });
  await addPeriodKpi(cast.director, projectId, { ...period, name: "Qualified enquiries", target: 40, actual: null, unit: "enquiries", measurementSource: "CRM report, not received yet" });
  await addPeriodKpi(cast.director, projectId, { ...period, name: "Articles published", target: 6, actual: 0, unit: "articles", measurementSource: "" });
  await addPeriodKpi(cast.director, projectId, { ...period, name: "Online revenue", target: 1_250_000_000, actual: 1_180_500_000, unit: "IDR", measurementSource: "Store export" });
  const draft = draftWith({
    headline: "Search and social retainer",
    objective: "Grow qualified enquiries from search and social each month.",
    latestUpdate: { summary: "The content calendar for this month is agreed.", details: "" },
    nextAction: { owner: "agency", text: "We publish the first two articles.", dueDate: addDays(today, 5) },
    contact: { name: CONTACT.name, channel: "" },
    deliverables: [{ kind: "link", url: "https://docs.example.com/calendar", title: "Content calendar" }],
  });
  // A strategic project (`requiresOwnerApproval`): only `owner` publishes.
  await publishDraft(cast.owner, projectId, draft);
  const publication = await publishDraft(cast.owner, projectId, {
    ...draft,
    headline: "Search and social retainer: mid-month results",
    latestUpdate: { summary: "Organic sessions are ahead of the monthly pace.", details: "" },
  });
  return { projectId, publication, path: (await createShareLink(cast.owner, projectId)).path };
}

async function publishWithdrawn(images: { homepage: Buffer; checkout: Buffer }): Promise<SharedJourney> {
  const projectId = await createActiveProject(cast, { startInDays: -20, targetInDays: 40 });
  const [first, second, brief] = await addDeliverableFiles(cast, projectId, [
    { extension: "png", bytes: images.homepage },
    { extension: "png", bytes: images.checkout },
    { extension: "pdf", bytes: SYNTHETIC_PDF },
  ]);
  const publication = await publishDraft(
    cast.director,
    projectId,
    draftWith({
      headline: "Campaign site for Northwind Tea",
      objective: "One campaign page with a store finder.",
      latestUpdate: { summary: "Two layout options are ready for review.", details: "" },
      deliverables: [
        imageDeliverable(first!, "Layout option A", "Campaign page with a wide banner"),
        imageDeliverable(second!, "Layout option B", "Campaign page with one form"),
        pdfDeliverable(brief!, "Campaign brief"),
        { kind: "link", url: "https://preview.example.com/campaign", title: "Clickable preview" },
      ],
      reportingPeriod: null,
    }),
  );
  return { projectId, publication, path: (await createShareLink(cast.director, projectId)).path };
}

const WITHDRAWN_TITLES = ["Layout option A", "Campaign brief", "Clickable preview"] as const;

async function publishFinalHandover(images: { homepage: Buffer }): Promise<SharedJourney> {
  const projectId = await createActiveProject(cast, { startInDays: -90, targetInDays: 1 });
  const milestoneIds = await createBaselineWithWork(cast, projectId, [
    { weight: 60, inDays: 1, work: "verified" },
    { weight: 40, inDays: 1, work: "verified" },
  ]);
  const [final] = await addDeliverableFiles(cast, projectId, [{ extension: "png", bytes: images.homepage }]);
  await changeLifecycle(cast.director, projectId, "complete");
  const publication = await publishDraft(
    cast.director,
    projectId,
    draftWith({
      headline: "Brand guide handover for Northwind Tea",
      objective: "A brand guide the in-house team can use without us.",
      latestUpdate: { summary: "Every agreed file is delivered. Thank you for the quick reviews.", details: "" },
      contact: CONTACT,
      milestones: milestoneIds.map((milestoneId, index) => ({
        milestoneId,
        publicTitle: ["Brand guide", "Template files"][index]!,
        visible: true,
      })),
      deliverables: [imageDeliverable(final!, "Brand guide cover", "Cover page of the brand guide")],
    }),
  );
  const handover = await createShareLink(cast.director, projectId);
  const other = await createShareLink(cast.director, projectId);
  const archived = await archiveWithFinalHandover(cast.director, projectId, handover.id);
  expect(archived.revokedLinkCount).toBe(1);
  expect(archived.finalHandoverLink?.pinnedPubVersion).toBe(1);
  revokedPath = other.path;
  return { projectId, publication, path: handover.path };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  // A wide and a tall image: neither has the 4:3 shape of the card.
  const images = {
    homepage: await syntheticPng(browser, "deliverable-homepage.svg", { width: 1440, height: 810 }),
    checkout: await syntheticPng(browser, "deliverable-checkout.svg", { width: 750, height: 1334 }),
  };
  cast = await createPublicJourneyCast();
  shared["finite-v1-50"] = await publishFinite(images);
  shared["retainer-unknown"] = await publishRetainer();
  shared["withdrawn-deliverable"] = await publishWithdrawn(images);
  shared["final-handover"] = await publishFinalHandover(images);
});

test.afterAll(async () => {
  await cast?.dispose();
});

function tokenOf(journeyPath: string): string {
  return journeyPath.slice("/p/".length);
}

function redact(text: string): string {
  return [...Object.values(shared).map((journey) => journey.path), revokedPath]
    .filter((journeyPath) => journeyPath !== "")
    .reduce((result, journeyPath) => result.replaceAll(tokenOf(journeyPath), TOKEN_PLACEHOLDER), text);
}

interface PageRecord {
  /** Console errors and warnings, page errors, failed requests and requests outside the page's own paths. */
  problems: string[];
  violations: string[];
}

/** Records what `page` does from now on, with the token redacted. */
async function recordPage(page: Page, journeyPath: string): Promise<PageRecord> {
  const record: PageRecord = { problems: [], violations: [] };
  await page.exposeBinding("__reportCspViolation", (_source, violation: string) => {
    record.violations.push(redact(violation));
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __reportCspViolation: (value: string) => void }).__reportCspViolation(
        `${event.effectiveDirective} ${event.blockedURI} ${event.sample}`,
      );
    });
  });
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      record.problems.push(redact(`console ${message.type()}: ${message.text()}`));
    }
  });
  page.on("pageerror", (error) => record.problems.push(redact(`pageerror: ${error.message}`)));
  page.on("requestfailed", (request) => record.problems.push(redact(`requestfailed: ${request.url()}`)));
  page.on("request", (request) => {
    const url = new URL(request.url());
    const own = url.pathname === journeyPath || url.pathname.startsWith(`${journeyPath}/assets/`) || url.pathname.startsWith("/brand/");
    if (url.origin !== E2E_ORIGIN || !own) record.problems.push(redact(`unexpected request: ${request.url()}`));
  });
  return record;
}

function expectCleanRecord(record: PageRecord): void {
  expect(record.violations).toEqual([]);
  expect(record.problems).toEqual([]);
}

/** Opens `/p/<token>` as a client: no cookie before or after, the hash CSP and the unlisted headers. */
async function openJourney(page: Page, journeyPath: string): Promise<void> {
  expect(await page.context().cookies()).toEqual([]);
  const response = await page.goto(journeyPath).catch((error: Error) => {
    throw new Error(redact(error.message));
  });
  expect(response?.status()).toBe(200);
  const headers = response!.headers();
  expect(headers["content-security-policy"]).toMatch(
    /^default-src 'none'; style-src 'sha256-[^' ]+'; script-src 'sha256-[^' ]+'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'$/,
  );
  expect(headers["cache-control"]).toBe("private, no-store");
  expect(headers["set-cookie"]).toBeUndefined();
  // The button is hidden until the hash-allowed script runs.
  await expect(page.getByRole("button", { name: "Print PDF" })).toBeVisible();
}

/** Loads every lazy image and expects all of them to decode and carry an alt text. */
async function expectImages(page: Page): Promise<void> {
  const images = page.locator("img");
  for (let index = 0; index < (await images.count()); index += 1) {
    await images.nth(index).scrollIntoViewIfNeeded();
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  // An async decode can finish after a screenshot: `complete` alone does not mean painted.
  await page.evaluate(async () => {
    for (const image of document.images) image.decoding = "sync";
    await Promise.allSettled([...document.images].map((image) => image.decode()));
  });
  await expect.poll(() => page.evaluate(() => [...document.images].every((image) => image.complete))).toBe(true);
  const broken = await page.evaluate(() =>
    [...document.images].flatMap((image, index) => [
      ...(image.naturalWidth === 0 ? [`image ${index} did not load`] : []),
      ...((image.getAttribute("alt") ?? "").trim() === "" ? [`image ${index} has no alt text`] : []),
    ]),
  );
  expect(broken).toEqual([]);
}

/** Left inset of the wordmark's text inside its SVG, as a share of the image width, with this browser's system font. */
async function wordmarkInset(page: Page): Promise<number> {
  const svg = await readFile(WORDMARK_FILE, "utf8");
  const probe = await page.context().newPage();
  try {
    await probe.setContent(`<body>${svg}</body>`);
    return await probe.evaluate(() => {
      const root = document.querySelector("svg")!;
      return root.querySelector("text")!.getBBox().x / root.viewBox.baseVal.width;
    });
  } finally {
    await probe.close();
  }
}

/** The visible logo starts on the left edge of the `h1` text (within 1 px). */
async function expectWordmarkAligned(page: Page, inset: number): Promise<void> {
  const boxes = await page.evaluate(() => {
    const image = document.querySelector("img.cj-wordmark")!.getBoundingClientRect();
    const title = document.createRange();
    title.selectNodeContents(document.querySelector("h1")!);
    return { imageLeft: image.left, imageWidth: image.width, titleLeft: title.getBoundingClientRect().left };
  });
  expect(boxes.imageWidth).toBe(106);
  expect(Math.abs(boxes.imageLeft + inset * boxes.imageWidth - boxes.titleLeft), "logo text to h1 text offset in px").toBeLessThanOrEqual(1);
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/** Dates of a reporting or KPI period that wrap in the middle, such as `31 Dec` / `2026`. */
async function datesBrokenAcrossLines(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const broken: string[] = [];
    const walker = document.createTreeWalker(document.querySelector("main")!.parentElement!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent!;
      if (!/^\d+\s\w{3}\s\d{4}\s–\s\d+\s\w{3}\s\d{4}$/.test(text)) continue;
      for (const match of text.matchAll(/\d+\s\w{3}\s\d{4}/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) broken.push(match[0]);
      }
    }
    return broken;
  });
}

/** KPI numbers and `Unknown` labels split across lines, such as `Unknow` / `n`. */
async function figuresBrokenAcrossLines(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll(".cj-num")].flatMap((cell) => {
      // The number or `Unknown` is the first word of the cell.
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const text = walker.nextNode()!;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, text.textContent!.split(" ")[0]!.length);
      const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
      return lines.size > 1 ? [range.toString()] : [];
    }),
  );
}

/** No internal chrome, link, id, name or token in anything a client can see or read aloud. */
async function expectNoInternals(page: Page, journey: SharedJourney): Promise<void> {
  const seen = await page.evaluate(() => ({
    text: document.body.innerText,
    markup: document.documentElement.outerHTML,
    internalLinks: [...document.querySelectorAll("[href], [src]")]
      .map((element) => new URL(element.getAttribute("href") ?? element.getAttribute("src")!, document.baseURI))
      .filter((url) => url.origin === location.origin && /^\/(?:app|api|files)\b/.test(url.pathname)).length,
    chrome: document.querySelectorAll("nav, aside, [role=navigation], [data-slot]").length,
  }));
  expect(seen.internalLinks).toBe(0);
  expect(seen.chrome).toBe(0);
  const leaks = [INTERNAL_MARK, journey.projectId, journey.publication.id, journey.publication.contentHash, cast.directorId, cast.teamId, "example.test"].filter(
    (value) => seen.markup.includes(value),
  );
  expect(leaks).toEqual([]);
  expect(seen.text.includes(tokenOf(journey.path)), "the token is not visible text").toBe(false);
}

async function writeEvidence(page: Page, name: string): Promise<void> {
  if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`), fullPage: true });
}

/** Saves a gate snapshot and takes the token out of its HTML and its copied media path. */
async function saveRedactedSnapshot(page: Page, name: string, journeyPath: string): Promise<void> {
  // The gate measures the expanded update too: text inside a closed <details> has no paint to measure.
  await page.evaluate(() => document.querySelectorAll("details").forEach((details) => (details.open = true)));
  const mediaRoot = path.join(UI_GATE_DIR, GATE_GROUP, "p");
  try {
    const file = await saveUiGateSnapshot(page, GATE_GROUP, name);
    await writeFile(file, redact(await readFile(file, "utf8")));
  } finally {
    const copied = path.join(mediaRoot, tokenOf(journeyPath));
    if ((await readdir(mediaRoot).catch(() => [] as string[])).includes(tokenOf(journeyPath))) {
      const target = path.join(mediaRoot, TOKEN_PLACEHOLDER);
      await mkdir(target, { recursive: true });
      // Every state of the group shares one placeholder folder; public asset ids are unique.
      await mkdir(path.join(target, "assets"), { recursive: true });
      for (const asset of await readdir(path.join(copied, "assets"))) {
        await rename(path.join(copied, "assets", asset), path.join(target, "assets", asset));
      }
      await rm(copied, { recursive: true });
    }
  }
}

test("withdrawing deliverables denies their media on the next request", async ({ page }) => {
  const journey = shared["withdrawn-deliverable"];
  const record = await recordPage(page, journey.path);
  await openJourney(page, journey.path);
  await expect(page.locator("[data-cj-deliverable='unavailable']")).toHaveCount(0);
  for (const title of WITHDRAWN_TITLES) {
    const asset = journey.publication.deliverables.find((deliverable) => deliverable.title === title)!;
    if (asset.kind !== "link") withdrawnMedia.push(`${journey.path}/assets/${asset.assetId}`);
    expect(asset.kind === "link" || (await page.request.get(withdrawnMedia.at(-1)!)).status() === 200, title).toBe(true);
  }
  expectCleanRecord(record);

  for (const title of WITHDRAWN_TITLES) {
    await withdrawDeliverable(cast.director, journey.projectId, journey.publication, title);
  }
  for (const [index, media] of withdrawnMedia.entries()) {
    expect((await page.request.get(media)).status(), `withdrawn file ${index + 1}`).toBe(404);
  }
});

/** What each state must show, on top of the checks every state shares. */
const STATE_CHECKS: Record<StateName, (page: Page) => Promise<void>> = {
  "finite-v1-50": async (page) => {
    await expect(page.locator("[data-cj-health]")).toHaveText("On track");
    await expect(page.locator("[data-cj-percent]")).toHaveText("50%");
    await expect(page.getByRole("progressbar", { name: "Verified progress 50%" })).toBeVisible();
    await expect(page.locator("[data-cj-progress-basis]")).toContainText("Progress covers all 5 agreed milestones (baseline version 1)");
    await expect(page.locator(".cj-stage-title")).toHaveText(["Discovery and content plan", "Visual design", "Storefront build", "Launch and handover"]);
    await expect(page.locator(".cj-stage-status")).toHaveText(["Completed", "Completed", "In progress", "Upcoming"]);
    // The rail ends with its last milestone: no extra gap above the next section.
    await expect(page.locator(".cj-stage").last()).toHaveCSS("padding-bottom", "0px");
    await expect(page.locator("#cj-next")).toContainText(`Due ${shownDate(addDays(today, 10))}`);
    await expect(page.locator("#cj-log")).toContainText("This is the first published version.");
    await expect(page.locator("[data-cj-deliverable='image'] img")).toHaveCount(2);
  },
  "retainer-unknown": async (page) => {
    await expect(page.locator("progress, [role='progressbar'], [data-cj-percent]")).toHaveCount(0);
    const rows = page.locator("[data-cj-kpis] tbody tr");
    await expect(rows).toHaveCount(4);
    await expect(rows.filter({ hasText: "Organic sessions" }).locator(".cj-num")).toHaveText(["12,000 sessions", "9,450 sessions"]);
    await expect(rows.filter({ hasText: "Qualified enquiries" }).locator(".cj-num")).toHaveText(["40 enquiries", "Unknown"]);
    await expect(rows.filter({ hasText: "Online revenue" }).locator(".cj-num")).toHaveText(["1,250,000,000 IDR", "1,180,500,000 IDR"]);
    // On a phone each value sits below the measure under its own label; wider screens use the column headers.
    const labels = await rows.first().locator(".cj-num").evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell, "::before").content));
    expect(labels).toEqual(page.viewportSize()!.width <= 480 ? ['"Target"', '"Actual"'] : ["none", "none"]);
    // A recorded zero stays a zero; only a missing actual is `Unknown`.
    await expect(rows.filter({ hasText: "Articles published" }).locator(".cj-num")).toHaveText(["6 articles", "0 articles"]);
    await expect(page.locator("#cj-progress")).not.toContainText("%");
    await expect(page.locator("#cj-log li")).toHaveCount(1);
    await expect(page.locator("#cj-log li")).toContainText("Version 1");
  },
  "withdrawn-deliverable": async (page) => {
    const unavailable = page.locator("[data-cj-deliverable='unavailable']");
    await expect(unavailable.locator("h3")).toHaveText([...WITHDRAWN_TITLES]);
    await expect(unavailable.filter({ hasText: "This file is no longer available." })).toHaveCount(2);
    await expect(unavailable.filter({ hasText: "This link is no longer available." })).toHaveCount(1);
    await expect(unavailable.locator("a, img, [href], [src]")).toHaveCount(0);
    await expect(page.locator("#cj-deliverables img")).toHaveCount(1);
    // A withdrawn card keeps its own height beside a tall image card instead of drawing an empty frame.
    const heights = await unavailable.evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThan(120);
    const markup = await page.content();
    expect(withdrawnMedia.filter((media) => markup.includes(media)).length, "withdrawn media paths in the page").toBe(0);
    expect(markup).not.toContain("preview.example.com");
    await expect(page.locator("[data-cj-progress-basis='none']")).toHaveText("Progress basis not set yet");
    // No milestone is shared, so nothing may point to "the milestones below".
    await expect(page.locator("#cj-progress")).not.toContainText("milestones below");
    await expect(page.locator("#cj-journey")).toContainText("No milestones are shared in this version.");
    await expect(page.locator("#cj-next")).toContainText("No action needed");
  },
  "final-handover": async (page) => {
    await expect(page.locator(".cj-status")).toContainText("Completed");
    await expect(page.locator("[data-cj-health]")).toHaveCount(0);
    await expect(page.locator("[data-cj-percent]")).toHaveText("100%");
    await expect(page.locator(".cj-stage-status")).toHaveText(["Completed", "Completed"]);
    await expect(page.locator("#cj-next")).toContainText("No action needed");
  },
};

for (const name of STATE_NAMES) {
  for (const viewport of VIEWPORTS) {
    test(`${name} at ${viewport.width} px renders real data for a client without a session`, async ({ page }) => {
      const journey = shared[name];
      const inset = await wordmarkInset(page);
      const record = await recordPage(page, journey.path);
      await page.setViewportSize(viewport);
      const openedAt = Date.now();
      await openJourney(page, journey.path);
      const loadedAt = Date.now();

      await expect(page.locator("[data-cj-freshness='current']")).toContainText(
        `Published ${shownInstant(journey.publication.publishedAt)} · Version ${journey.publication.pubVersion}`,
      );
      await STATE_CHECKS[name](page);
      const facts = page.locator("[data-cj-print-facts]");
      await expect(facts.locator("dt")).toHaveText(["Version", "Published", "Reporting period", "Time zone", "Generated"]);
      const values = (await facts.locator("dd").allTextContents()).map((value) => value.replaceAll("\u00a0", " "));
      expect(values.slice(0, 4)).toEqual([
        `Version ${journey.publication.pubVersion}`,
        shownInstant(journey.publication.publishedAt),
        name === "withdrawn-deliverable" ? "Not set" : SHOWN_PERIOD,
        "Asia/Jakarta (WIB)",
      ]);
      expect([shownInstant(openedAt), shownInstant(loadedAt)]).toContain(values[4]);

      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      expect(await datesBrokenAcrossLines(page)).toEqual([]);
      expect(await figuresBrokenAcrossLines(page)).toEqual([]);
      await expectWordmarkAligned(page, inset);
      const layout = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? null;
        const progress = (box("[data-cj-progress-basis]") ?? box("[data-cj-kpis] tbody tr"))!;
        return {
          canvas: getComputedStyle(document.body).backgroundColor,
          bodyFontSize: getComputedStyle(document.body).fontSize,
          sections: document.querySelectorAll("main section").length,
          statusBottom: box("[data-cj-summary]")!.bottom,
          progressBottom: progress.bottom,
          mediaTop: box(".cj-card-media")?.top ?? null,
          smallTargets: [...document.querySelectorAll("a, button, summary")]
            .map((element) => element.getBoundingClientRect().height)
            .filter((height) => height < 44).length,
        };
      });
      expect(layout.canvas).toBe("rgb(255, 255, 255)");
      expect(layout.bodyFontSize).toBe("16px");
      expect(layout.sections).toBeLessThanOrEqual(8);
      // Freshness, status and progress at a glance sit in the first phone viewport, ahead of any media.
      expect(layout.statusBottom).toBeLessThanOrEqual(viewport.height);
      if (viewport.width === PHONE.width) expect(layout.progressBottom).toBeLessThanOrEqual(PHONE.height);
      if (layout.mediaTop !== null) expect(layout.progressBottom).toBeLessThanOrEqual(layout.mediaTop);
      if (viewport.width < 640) expect(layout.smallTargets, `targets under ${MIN_TOUCH_PX} px`).toBe(0);

      await expectImages(page);
      await expectNoInternals(page, journey);
      await writeEvidence(page, `public-${name}-${viewport.width}`);
      expectCleanRecord(record);
      expect(await page.context().cookies()).toEqual([]);
      await saveRedactedSnapshot(page, `public-${name}`, journey.path);
    });
  }
}

test("a link the archive revoked answers the neutral page while the Final Handover link works", async ({ page }) => {
  const response = await page.goto(revokedPath).catch((error: Error) => {
    throw new Error(redact(error.message));
  });
  expect(response?.status()).toBe(404);
  await expect(page.locator("body")).not.toContainText("Northwind");
  await expect(page.locator("[data-cj-summary]")).toHaveCount(0);
});

test("the client downloads the published PDF under its published title", async ({ page }) => {
  const journey = shared["finite-v1-50"];
  const record = await recordPage(page, journey.path);
  await openJourney(page, journey.path);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: /^Download PDF\s*: Content plan$/ }).click({ timeout: 10_000 }),
  ]);
  expect(download.suggestedFilename()).toBe("Content plan.pdf");
  expect((await readFile(await download.path())).equals(SYNTHETIC_PDF)).toBe(true);
  // Chrome reports the navigation that became a download as an aborted request.
  expect(record.violations).toEqual([]);
  expect(record.problems.filter((problem) => !problem.startsWith("requestfailed: ") || !problem.includes("/assets/"))).toEqual([]);
});

test("keyboard order follows the reading order with a visible focus ring, and reduced motion removes transitions", async ({ page }) => {
  const journey = shared["finite-v1-50"];
  const record = await recordPage(page, journey.path);
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openJourney(page, journey.path);
  const order: string[] = [];
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement;
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return {
        text: element.textContent.trim(),
        outline: `${style.outlineStyle} ${style.outlineWidth}`,
        transition: style.transitionDuration,
        inView: box.top >= 0 && box.bottom <= window.innerHeight,
      };
    });
    expect(focused, focused.text).toMatchObject({ outline: "solid 2px", transition: "0s", inView: true });
    order.push(focused.text);
  }
  expect(order).toEqual([
    "Read the full update",
    "Download PDF: Content plan",
    "Visit staging.example.com: Staging preview",
    "Print PDF",
  ]);
  // Enter opens the update from the keyboard.
  await page.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("In progress: the two-step checkout")).toBeVisible();
  expectCleanRecord(record);
});

test("200 % zoom, 200 % text and a 320 px reflow keep every state inside the page width", async ({ browser }) => {
  // Browser zoom halves the CSS viewport and doubles the pixel ratio.
  const zoomed = [DESKTOP, WIDE].map(({ width, height }) => ({
    label: `${width} px at 200 % zoom`,
    viewport: { width: width / 2, height: height / 2 },
    deviceScaleFactor: 2,
    textScale: "100%",
  }));
  const cases = [
    ...zoomed,
    { label: "390 px with 200 % text", viewport: PHONE, deviceScaleFactor: 1, textScale: "200%" },
    { label: "320 px reflow", viewport: { width: 320, height: 640 }, deviceScaleFactor: 1, textScale: "100%" },
  ];
  for (const { label, viewport, deviceScaleFactor, textScale } of cases) {
    const context = await browser.newContext({ baseURL: E2E_ORIGIN, viewport, deviceScaleFactor });
    try {
      for (const name of STATE_NAMES) {
        const page = await context.newPage();
        const record = await recordPage(page, shared[name].path);
        await openJourney(page, shared[name].path);
        // Through CSSOM, which the hash CSP allows.
        await page.evaluate((size) => (document.documentElement.style.fontSize = size), textScale);
        await page.evaluate(() => document.querySelectorAll("details").forEach((details) => (details.open = true)));
        expect(await horizontalOverflow(page), `${name}, ${label}`).toBeLessThanOrEqual(0);
        const clipped = await page.evaluate(() =>
          [...document.querySelectorAll("h1, h2, h3, p, dt, dd, td, th, a, button, summary")]
            // The KPI table may scroll inside its own box; the page itself may not.
            .filter((element) => !element.closest(".cj-sr-only, .cj-kpis-scroll") && element.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
            .map((element) => element.textContent.trim().slice(0, 40)),
        );
        expect(clipped, `${name}, ${label}`).toEqual([]);
        expect(await figuresBrokenAcrossLines(page), `${name}, ${label}`).toEqual([]);
        if (textScale === "100%") {
          const tableOverflow = await page.evaluate(() => {
            const box = document.querySelector(".cj-kpis-scroll");
            return box ? box.scrollWidth - box.clientWidth : 0;
          });
          expect(tableOverflow, `${name}, ${label}: the KPI table fits`).toBeLessThanOrEqual(0);
        }
        if (name === "finite-v1-50" && viewport.width === DESKTOP.width / 2) {
          await expectImages(page);
          await writeEvidence(page, `public-${name}-1366-zoom-200`);
        }
        expectCleanRecord(record);
        await page.close();
      }
    } finally {
      await context.close();
    }
  }
});

test("print shows version, reporting period, WIB time zone and generation time with the logo on the text edge", async ({ page }) => {
  const inset = await wordmarkInset(page);
  await page.setViewportSize(A4_PRINT);
  for (const name of STATE_NAMES) {
    const journey = shared[name];
    await page.emulateMedia({ media: null });
    const openedAt = Date.now();
    await openJourney(page, journey.path);
    const loadedAt = Date.now();
    await page.emulateMedia({ media: "print" });
    // The fixed print script opens every collapsed detail before printing.
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    await expect(page.getByRole("button", { name: "Print PDF", includeHidden: true })).toBeHidden();
    const facts = page.locator("[data-cj-print-facts]");
    await expect(facts).toBeVisible();
    for (const fact of [
      `Version ${journey.publication.pubVersion}`,
      name === "withdrawn-deliverable" ? "Not set" : SHOWN_PERIOD,
      "Asia/Jakarta (WIB)",
    ]) {
      await expect(facts.getByText(fact, { exact: true })).toBeVisible();
    }
    const generated = facts.locator("div", { has: page.getByText("Generated", { exact: true }) }).locator("dd");
    await expect(generated).toBeVisible();
    expect([shownInstant(openedAt), shownInstant(loadedAt)]).toContain(await generated.textContent());
    await expectWordmarkAligned(page, inset);
    expect(await figuresBrokenAcrossLines(page), name).toEqual([]);
    expect(await horizontalOverflow(page), name).toBeLessThanOrEqual(0);
    await expectImages(page);
    await expectNoInternals(page, journey);
    if (name === "finite-v1-50") await expect(page.getByText("In progress: the two-step checkout")).toBeVisible();
    await writeEvidence(page, `print-${name}-a4`);
  }
});

test("no snapshot holds a share token", async () => {
  const tokens = [...Object.values(shared).map((journey) => tokenOf(journey.path)), tokenOf(revokedPath)];
  expect(tokens.every((token) => token.length === 43)).toBe(true);
  const files = await readdir(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true });
  expect(files.filter((file) => file.endsWith(".html"))).toHaveLength(STATE_NAMES.length * VIEWPORTS.length);
  for (const file of files) {
    expect(tokens.some((token) => file.includes(token)), "token in a snapshot path").toBe(false);
    if (!file.endsWith(".html")) continue;
    const content = await readFile(path.join(UI_GATE_DIR, GATE_GROUP, file), "utf8");
    expect(tokens.some((token) => content.includes(token)), `token in ${file}`).toBe(false);
  }
});
