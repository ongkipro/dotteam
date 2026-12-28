import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, openPersonaApi, signInPersona, useSyntheticClientIp, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { findProject } from "./project-overview-fixture";

// TASK-090: authorized global search (`/app/search`, `B03-L2-12`) with the
// seeded personas (seed v3). Expected hits and counts come from the persona's
// own `GET /api/v1/search` in the same test, never from hard-coded seed
// numbers. The `Include closed` case uses a handover this suite drafts and
// cancels in "Shared Packaging Redesign" under a unique token, so no seeded
// record changes. `gate:search-screen` gates the snapshots this suite writes
// to `design/compare/ui-gate/search-screen`; with `SEARCH_EVIDENCE_DIR` set
// (for example `docs/evidence/task-090`) the narrow and wide PNGs are written
// there too, so an ordinary run never rewrites tracked evidence.

const GATE_GROUP = "search-screen";
const EVIDENCE_DIR = process.env.SEARCH_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
type Viewport = { width: number; height: number };

const STAFF_DELIVERY = SEED_E2E_PERSONAS.staffDelivery;
const DIRECTOR_DELIVERY = SEED_E2E_PERSONAS.directorDelivery;
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;
/** A Delivery-only seeded project title (hidden from Ops). */
const DELIVERY_TITLE = "Client Portal Refresh";
/** Delivery + Design: the suite's own canceled handover lives here. */
const SHARED_PROJECT = "Shared Packaging Redesign";
/** Matches the seeded Shared Brand Launch handovers, tasks and milestones. */
const LAUNCH_QUERY = "launch";
/** Matches more than one page (25) of the Delivery Staff's tasks (`(delivery-NN)` titles). */
const PAGED_QUERY = "delivery";
const TOKEN = `zq${randomUUID().replace(/-/g, "").slice(0, 10)}`;
const KINDS = ["all", "project", "task", "milestone", "update", "handover"] as const;
/** Messages (TASK-192) keeps its own count and request; `message-search.spec.ts` covers it. */
const TAB_NAMES = ["All", "Projects", "Tasks", "Milestones", "Updates", "Handovers", "Messages"];

interface SearchBody {
  items: { kind: string; id: string; title: string; status: string; project: { id: string } }[];
  counts: Record<(typeof KINDS)[number], number>;
  nextCursor: string | null;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
});

function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

async function withApi<T>(persona: Persona, run: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await openPersonaApi(persona);
  try {
    return await run(api);
  } finally {
    await api.dispose();
  }
}

async function apiSearch(persona: Persona, query: string): Promise<SearchBody> {
  return withApi(persona, async (api) => {
    const response = await api.get(`/api/v1/search${query}`);
    expect(response.status(), `search ${query}`).toBe(200);
    return (await response.json()) as SearchBody;
  });
}

function searchMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/search']");
}

function results(page: Page): Locator {
  return searchMain(page).locator("[data-search-result]");
}

function tabCounts(page: Page): Promise<string[]> {
  return searchMain(page)
    .locator("[data-slot=search-tab-count]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-count") ?? ""));
}

async function openAs(page: Page, persona: Persona, pathname: string, viewport: Viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(pathname);
}

async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** Gate snapshot `<name>-<width>.html` at 390/1366/1536; narrow and wide PNGs only with `SEARCH_EVIDENCE_DIR`. */
async function snapshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await settle(page);
    await expect(page.locator("main")).toHaveCount(1);
    await expect(searchMain(page).locator("header")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${viewport.width}`).toBeLessThanOrEqual(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `search-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

test("initial state until two characters; results with scoped tab counts, a type tab and deep links", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  let searchRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/search") searchRequests += 1;
  });
  await openAs(page, STAFF_DELIVERY, "/app/search");
  const main = searchMain(page);
  await expect(main).toHaveAttribute("data-search-state", "initial");
  await expect(main).toHaveAttribute("data-include-closed", "false");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Search"]);
  await expect(main.getByRole("switch", { name: "Include closed" })).toHaveAttribute("aria-checked", "false");
  // No counts before a search ran.
  await expect(main.getByRole("tab")).toHaveText(TAB_NAMES);
  await snapshot(page, testInfo, "initial-staff");

  // One character never searches.
  await main.getByLabel("Search", { exact: true }).fill("l");
  await main.getByLabel("Search", { exact: true }).press("Enter");
  await expect(page).toHaveURL(/[?&]q=l(&|$)/);
  await expect(main).toHaveAttribute("data-search-state", "initial");
  expect(searchRequests).toBe(0);

  const expected = await apiSearch(STAFF_DELIVERY, `?q=${LAUNCH_QUERY}`);
  expect(expected.counts.handover).toBeGreaterThan(0);
  expect(expected.counts.task).toBeGreaterThan(0);
  await main.getByLabel("Search", { exact: true }).fill(LAUNCH_QUERY);
  await expect(main).toHaveAttribute("data-search-state", "results");
  await expect(page).toHaveURL(new RegExp(`[?&]q=${LAUNCH_QUERY}(&|$)`));
  expect(await tabCounts(page)).toEqual(KINDS.map((kind) => String(expected.counts[kind])));
  await expect(results(page)).toHaveCount(Math.min(25, expected.counts.all));
  await snapshot(page, testInfo, "results-staff");

  // The Handovers tab: only handovers; each links to its project's drawer.
  await main.getByRole("tab", { name: /^Handovers/ }).click();
  await expect(page).toHaveURL(/[?&]type=handover(&|$)/);
  await expect(results(page)).toHaveCount(expected.counts.handover);
  expect(new Set(await results(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-search-result"))))).toEqual(
    new Set(["handover"]),
  );
  // Counts stay scoped to the query, whatever the tab.
  expect(await tabCounts(page)).toEqual(KINDS.map((kind) => String(expected.counts[kind])));
  const handover = (await apiSearch(STAFF_DELIVERY, `?q=${LAUNCH_QUERY}&type=handover`)).items[0]!;
  const handoverLink = main.locator(`[data-result-id="${handover.id}"]`);
  await expect(handoverLink.getByRole("link")).toHaveAttribute(
    "href",
    `/app/projects/${handover.project.id}/handovers?handover=${handover.id}`,
  );

  // The Tasks tab links to the task page.
  await main.getByRole("tab", { name: /^Tasks/ }).click();
  const task = (await apiSearch(STAFF_DELIVERY, `?q=${LAUNCH_QUERY}&type=task`)).items[0]!;
  await expect(main.locator(`[data-result-id="${task.id}"]`).getByRole("link")).toHaveAttribute("href", `/app/tasks/${task.id}`);

  // Following a handover hit opens its drawer.
  await main.getByRole("tab", { name: /^Handovers/ }).click();
  await handoverLink.getByRole("link").click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/projects/${handover.project.id}/handovers?handover=${handover.id}`);
  await expect(page.locator("[data-handover-sheet] [data-handover-detail]")).toHaveAttribute("data-handover-detail", handover.id);
  // Back returns to the same search.
  await page.goBack();
  await expect(searchMain(page)).toHaveAttribute("data-search-state", "results");
  await expect(page).toHaveURL(/[?&]type=handover(&|$)/);
  expect(errors).toEqual([]);
});

test("cursor pagination loads the next page without repeats", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const expected = await apiSearch(STAFF_DELIVERY, `?q=${PAGED_QUERY}`);
  expect(expected.counts.all, "the paged query spans more than one page").toBeGreaterThan(25);
  await openAs(page, STAFF_DELIVERY, `/app/search?q=${PAGED_QUERY}`);
  const main = searchMain(page);
  await expect(main).toHaveAttribute("data-search-state", "results");
  await expect(results(page)).toHaveCount(25);
  await main.getByRole("button", { name: "Load more results" }).click();
  await expect(results(page)).toHaveCount(Math.min(50, expected.counts.all));
  const keys = await results(page).evaluateAll((nodes) =>
    nodes.map((node) => `${node.getAttribute("data-search-result")}:${node.getAttribute("data-result-id")}`),
  );
  expect(new Set(keys).size).toBe(keys.length);
  expect(errors).toEqual([]);
});

test("Include closed (off by default) adds a canceled handover and its count", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  // A canceled handover under a unique token.
  await withApi(DIRECTOR_DELIVERY, async (api) => {
    const project = await findProject(api, SHARED_PROJECT);
    const detail = (await (await api.get(`/api/v1/projects/${encodeURIComponent(project.id)}`)).json()) as {
      project: { teams: { id: string; name: string }[] };
    };
    const teamId = (name: string) => detail.project.teams.find((team) => team.name === name)!.id;
    const created = await api.post(`/api/v1/projects/${encodeURIComponent(project.id)}/handovers`, {
      headers: commandHeaders(),
      data: { title: `Synthetic e2e ${TOKEN} handover`, sendingTeamId: teamId("Delivery"), receivingTeamId: teamId("Design") },
    });
    expect(created.status(), "create").toBe(201);
    const handover = ((await created.json()) as { handover: { id: string; version: number } }).handover;
    const canceled = await api.post(`/api/v1/handovers/${encodeURIComponent(handover.id)}/cancel`, {
      headers: commandHeaders(),
      data: { expectedVersion: handover.version },
    });
    expect(canceled.status(), "cancel").toBe(200);
  });

  await openAs(page, DIRECTOR_DELIVERY, `/app/search?q=${TOKEN}`);
  const main = searchMain(page);
  await expect(main).toHaveAttribute("data-search-state", "empty");
  expect(await tabCounts(page)).toEqual(KINDS.map(() => "0"));
  await expect(main.getByText("turn on Include closed to search them too")).toBeVisible();
  await snapshot(page, testInfo, "empty-director");

  const toggle = main.getByRole("switch", { name: "Include closed" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page).toHaveURL(/[?&]includeClosed=true(&|$)/);
  await expect(main).toHaveAttribute("data-include-closed", "true");
  await expect(main).toHaveAttribute("data-search-state", "results");
  await expect(results(page)).toHaveCount(1);
  await expect(results(page).first()).toHaveAttribute("data-search-result", "handover");
  await expect(results(page).first().locator("[data-slot=handover-status]")).toHaveText("Canceled");
  expect(await tabCounts(page)).toEqual(["1", "0", "0", "0", "0", "1"]);
  await expect(main.locator("[data-slot=search-closed-note]")).toBeVisible();
  await snapshot(page, testInfo, "closed-included-director");

  // The switch by keyboard turns it off again.
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(main).toHaveAttribute("data-search-state", "empty");
  expect(new URL(page.url()).searchParams.has("includeClosed")).toBe(false);
  expect(errors).toEqual([]);
});

test("Ops Staff gets zero hits and zero counts for Delivery titles, also with a hidden team filter and Include closed", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  // The same query finds the Delivery project for Delivery Staff.
  expect((await apiSearch(STAFF_DELIVERY, `?q=${encodeURIComponent(DELIVERY_TITLE)}`)).counts.project).toBeGreaterThan(0);
  const zero = { all: 0, project: 0, task: 0, milestone: 0, update: 0, handover: 0 };
  const deliveryTeamId = await withApi(OWNER_PERSONA, async (api) => {
    const response = await api.get("/api/v1/teams?limit=100");
    const body = (await response.json()) as { items: { id: string; name: string }[] };
    return body.items.find((team) => team.name === "Delivery")!.id;
  });
  for (const query of [
    `?q=${encodeURIComponent(DELIVERY_TITLE)}`,
    `?q=${encodeURIComponent(DELIVERY_TITLE)}&includeClosed=true`,
    `?q=${encodeURIComponent(DELIVERY_TITLE)}&teamId=${encodeURIComponent(deliveryTeamId)}&includeClosed=true`,
  ]) {
    const body = await apiSearch(STAFF_OPS, query);
    expect(body.items, query).toEqual([]);
    expect(body.counts, query).toEqual(zero);
  }

  await openAs(page, STAFF_OPS, `/app/search?q=${encodeURIComponent(DELIVERY_TITLE)}&includeClosed=true`);
  const main = searchMain(page);
  await expect(main).toHaveAttribute("data-search-state", "empty");
  expect(await tabCounts(page)).toEqual(KINDS.map(() => "0"));
  expect(await main.innerText()).not.toContain(DELIVERY_TITLE.split(" ")[1]!);

  // A hidden team filter: still nothing, and nothing about it leaks.
  await page.goto(`/app/search?q=${encodeURIComponent(DELIVERY_TITLE)}&teamId=${encodeURIComponent(deliveryTeamId)}`);
  await expect(main).toHaveAttribute("data-search-state", "empty");
  expect(await tabCounts(page)).toEqual(KINDS.map(() => "0"));
  await snapshot(page, testInfo, "hidden-scope-ops-staff");

  // Ops Staff still finds an Ops project.
  await page.goto("/app/search?q=office%20network");
  await expect(main).toHaveAttribute("data-search-state", "results");
  await expect(results(page).filter({ hasText: "Office Network Refresh" })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("loading and error states: a failed search offers Retry and recovers", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  let failNext = true;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/api/v1/search" && url.searchParams.get("type") !== "message",
    async (route) => {
      if (failNext) {
        failNext = false;
        await held;
        // A 4xx refusal is not retried by the query client, so the error state shows at once.
        await route.fulfill({
          status: 429,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: "RATE_LIMITED", message: "Too many requests.", requestId: "synthetic-request-1" }),
        });
        return;
      }
      await route.continue();
    },
  );
  await openAs(page, STAFF_DELIVERY, `/app/search?q=${LAUNCH_QUERY}`);
  const main = searchMain(page);
  await expect(main).toHaveAttribute("data-search-state", "loading");
  await expect(main.locator("[aria-busy=true]")).toHaveCount(1);
  await snapshot(page, testInfo, "loading-staff");
  release();
  await expect(main).toHaveAttribute("data-search-state", "error");
  await expect(main.getByRole("alert")).toContainText("Search could not be completed.");
  await snapshot(page, testInfo, "error-staff");
  await main.getByRole("button", { name: "Retry" }).click();
  await expect(main).toHaveAttribute("data-search-state", "results");
  expect(errors).toEqual([]);
});
