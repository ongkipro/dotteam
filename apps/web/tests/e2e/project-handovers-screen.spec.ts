import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, openPersonaApi, signInPersona, useSyntheticClientIp, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { findProject } from "./project-overview-fixture";

// TASK-090: the project Handovers tab (`/app/projects/$projectId/handovers`)
// with the seeded personas (seed v3, TASK-085). The lifecycle runs on fresh
// handovers this suite creates in "Shared Packaging Redesign" (Delivery +
// Design, no seeded handovers), so the seeded handovers of "Shared Brand
// Launch" that other suites read keep their states; only the seeded stale
// offer gets its idempotent escalation stamp from the `owner` jobs API.
// Custody is read from the badge the kit renders from the server's
// `custodyTeam`. `gate:project-handovers` gates the snapshots this suite
// writes to `design/compare/ui-gate/project-handovers`; with
// `PROJECT_HANDOVERS_EVIDENCE_DIR` set (for example `docs/evidence/task-090`)
// the narrow and wide PNGs are written there too, so an ordinary run never
// rewrites tracked evidence.

const GATE_GROUP = "project-handovers";
const EVIDENCE_DIR = process.env.PROJECT_HANDOVERS_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
type Viewport = { width: number; height: number };

const DIRECTOR_DELIVERY = SEED_E2E_PERSONAS.directorDelivery;
const CTO_DESIGN = SEED_E2E_PERSONAS.ctoDesign;
const STAFF_DESIGN = SEED_E2E_PERSONAS.staffDesign;
const STAFF_DELIVERY = SEED_E2E_PERSONAS.staffDelivery;
/** Delivery + Design, no seeded handovers: this suite's own handovers live here. */
const SHARED_PROJECT = "Shared Packaging Redesign";
/** Delivery + Design with the four seeded handover states. */
const SEEDED_HANDOVER_PROJECT = "Shared Brand Launch";
const STALE_HANDOVER_TITLE = "Launch campaign asset pack";
/** A Delivery-only project: no handover can be drafted. */
const ONE_TEAM_PROJECT = "Brand Guidelines Rollout";
const RUN = randomUUID().slice(0, 8);

interface HandoverRow {
  id: string;
  title: string;
  status: string;
  version: number;
  custodyTeam: { id: string; name: string };
  allowedActions: Record<string, boolean>;
  events: { kind: string; reason: string | null }[];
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

async function projectOf(name: string): Promise<{ id: string; teams: { id: string; name: string }[] }> {
  return withApi(OWNER_PERSONA, async (api) => {
    const { id } = await findProject(api, name);
    const response = await api.get(`/api/v1/projects/${encodeURIComponent(id)}`);
    expect(response.status(), "project detail").toBe(200);
    return ((await response.json()) as { project: { id: string; teams: { id: string; name: string }[] } }).project;
  });
}

async function readHandover(persona: Persona, handoverId: string): Promise<HandoverRow> {
  return withApi(persona, async (api) => {
    const response = await api.get(`/api/v1/handovers/${encodeURIComponent(handoverId)}`);
    expect(response.status(), "handover detail").toBe(200);
    return ((await response.json()) as { handover: HandoverRow }).handover;
  });
}

async function createDraftThroughApi(persona: Persona, projectId: string, teams: { sending: string; receiving: string }, title: string) {
  return withApi(persona, async (api) => {
    const response = await api.post(`/api/v1/projects/${encodeURIComponent(projectId)}/handovers`, {
      headers: commandHeaders(),
      data: {
        title,
        sendingTeamId: teams.sending,
        receivingTeamId: teams.receiving,
        deliverables: "Synthetic e2e: dielines and print notes.",
        acceptanceCriteria: "Synthetic e2e: Design can start without a call.",
      },
    });
    expect(response.status(), "create handover").toBe(201);
    return ((await response.json()) as { handover: HandoverRow }).handover;
  });
}

function handoversMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/projects/$projectId/handovers']");
}

function drawer(page: Page): Locator {
  return page.locator("[data-handover-sheet]");
}

function drawerActions(page: Page): Promise<(string | null)[]> {
  return drawer(page)
    .locator("[data-handover-action]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-handover-action")));
}

function custody(scope: Locator): Locator {
  return scope.locator("[data-slot=handover-custody]").first();
}

function status(scope: Locator): Locator {
  return scope.locator("[data-slot=handover-status]").first();
}

async function openAs(page: Page, persona: Persona, pathname: string, viewport: Viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(pathname);
}

/** A page of its own for another persona (its own cookies). */
async function personaPage(browser: Browser, persona: Persona, pathname: string): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, persona, pathname);
  return { page, errors, close: () => context.close() };
}

function handoverPath(projectId: string, handoverId?: string): string {
  const base = `/app/projects/${encodeURIComponent(projectId)}/handovers`;
  return handoverId === undefined ? base : `${base}?handover=${encodeURIComponent(handoverId)}`;
}

async function expectPageFits(page: Page): Promise<void> {
  await expect(page.locator("main")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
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

/** Gate snapshot `<name>-<width>.html` at 390/1366/1536; narrow and wide PNGs only with the evidence directory set. */
async function snapshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await settle(page);
    await expectPageFits(page);
    await expect(handoversMain(page).locator("header")).toHaveCount(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `project-handovers-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

/** Runs one drawer action through its dialog and checks the dialog's Idempotency-Key. */
async function runAction(page: Page, action: string, confirmLabel: string, reason?: string): Promise<string> {
  await drawer(page).locator(`[data-handover-action=${action}]`).click();
  const dialog = page.locator(`[data-handover-dialog=${action}]`);
  await expect(dialog).toBeVisible();
  if (reason !== undefined) {
    await dialog.getByLabel(/^Reason/).fill(reason);
  }
  const segment = action.replace("_", "-");
  const sent = page.waitForRequest(
    (request) => request.method() === "POST" && new URL(request.url()).pathname.endsWith(`/${segment}`),
  );
  await dialog.getByRole("button", { name: confirmLabel, exact: true }).click();
  const key = (await sent).headers()["idempotency-key"] ?? "";
  expect(key).toMatch(new RegExp(`^web-handover-${segment}:[0-9a-f-]{36}$`));
  await expect(dialog).toHaveCount(0);
  return key;
}

let sharedProjectId = "";
let lifecycleHandoverId = "";

test("create → offer → request changes → re-offer → acknowledge: custody stays with the sender until Acknowledge; Staff has no Acknowledge", async ({
  page,
  browser,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const project = await projectOf(SHARED_PROJECT);
  sharedProjectId = project.id;
  expect(project.teams.map((team) => team.name).sort()).toEqual(["Delivery", "Design"]);

  // The Delivery Director drafts a handover in the dialog.
  await openAs(page, DIRECTOR_DELIVERY, handoverPath(sharedProjectId));
  const main = handoversMain(page);
  await expect(main).toHaveAttribute("data-handovers-state", /^(empty|ready)$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Handovers"]);
  await expect(main.locator("[data-slot=handovers-project-name]")).toHaveText(SHARED_PROJECT);
  await main.getByRole("button", { name: "New handover" }).click();
  const create = page.locator("[data-handover-dialog=create]");
  await expect(create).toBeVisible();
  // Nothing is sent while the title and teams are missing.
  let createRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/handovers")) createRequests += 1;
  });
  await create.getByRole("button", { name: "Save draft" }).click();
  await expect(create.getByText("Enter a title.")).toBeVisible();
  await expect(create.getByText("Choose a team.")).toHaveCount(2);
  expect(createRequests).toBe(0);

  const title = `Synthetic e2e handover ${RUN}`;
  await create.getByLabel("Title").fill(title);
  await create.getByRole("combobox", { name: "Sending team" }).click();
  await page.getByRole("option", { name: "Delivery", exact: true }).click();
  // Two teams: the other one becomes the receiving team.
  await expect(create.getByRole("combobox", { name: "Receiving team" })).toHaveText("Design");
  await create.getByLabel(/^Deliverables/).fill("Synthetic e2e: dielines, print notes and the colour proof.");
  await create.getByLabel(/^Acceptance criteria/).fill("Synthetic e2e: Design can start the mockups without a call.");
  await create.getByLabel(/^Pending items/).fill("Synthetic e2e: the final barcode.");
  const createSent = page.waitForRequest(
    (request) => request.method() === "POST" && new URL(request.url()).pathname.endsWith("/handovers"),
  );
  await create.getByRole("button", { name: "Save draft" }).click();
  expect((await createSent).headers()["idempotency-key"]).toMatch(/^web-handover-create:[0-9a-f-]{36}$/);
  await expect(create).toHaveCount(0);

  // The new draft opens in the drawer (`?handover=`): sender custody, Offer and Cancel for the sending leader.
  await expect(drawer(page).locator("[data-handover-detail]")).toHaveAttribute("data-handover-status", "draft");
  lifecycleHandoverId = (await drawer(page).locator("[data-handover-detail]").getAttribute("data-handover-detail")) ?? "";
  expect(new URL(page.url()).searchParams.get("handover")).toBe(lifecycleHandoverId);
  await expect(drawer(page).getByRole("heading", { name: title })).toBeVisible();
  await expect(status(drawer(page))).toHaveText("Draft");
  await expect(custody(drawer(page))).toHaveText("Custody: Delivery (sending team)");
  await expect(custody(drawer(page))).toHaveAttribute("data-custody", "sending");
  expect(await drawerActions(page)).toEqual(["offer", "cancel"]);
  // Metadata is one definition list; the drawer stays within eight blocks.
  await expect(drawer(page).locator("dl[data-handover-section=details]")).toHaveCount(1);
  expect(
    await drawer(page).locator("[data-handover-section]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-handover-section"))),
  ).toEqual(["details", "deliverables", "criteria", "pending", "tasks", "history"]);
  await expect(drawer(page).locator("[data-handover-section=pending]")).toContainText("the final barcode");
  await snapshot(page, testInfo, "drawer-draft-director");

  // Offer: the sender keeps custody; the sending leader may still cancel.
  await runAction(page, "offer", "Offer");
  await expect(drawer(page).locator("[data-slot=handover-notice]")).toHaveText("Handover offered.");
  await expect(status(drawer(page))).toHaveText("Offered");
  await expect(custody(drawer(page))).toHaveText("Custody: Delivery (sending team)");
  expect(await drawerActions(page)).toEqual(["cancel"]);
  expect((await readHandover(DIRECTOR_DELIVERY, lifecycleHandoverId)).custodyTeam.name).toBe("Delivery");

  // Design Staff sees the offer without Acknowledge or Request changes.
  const staff = await personaPage(browser, STAFF_DESIGN, handoverPath(sharedProjectId, lifecycleHandoverId));
  try {
    await expect(drawer(staff.page).locator("[data-handover-detail]")).toHaveAttribute("data-handover-status", "offered");
    await expect(custody(drawer(staff.page))).toHaveText("Custody: Delivery (sending team)");
    await expect(drawer(staff.page).locator("[data-handover-action]")).toHaveCount(0);
    await expect(drawer(staff.page).getByRole("button", { name: "Acknowledge" })).toHaveCount(0);
    await expect(drawer(staff.page).locator("[data-slot=handover-no-actions]")).toHaveText("You have no actions on this handover.");
    const staffView = await readHandover(STAFF_DESIGN, lifecycleHandoverId);
    expect(staffView.allowedActions.acknowledge).toBe(false);
    expect(staffView.allowedActions.requestChanges).toBe(false);
    await snapshot(staff.page, testInfo, "drawer-offered-staff");
    expect(staff.errors).toEqual([]);
  } finally {
    await staff.close();
  }

  // The Design CTO requests changes: the reason is required; the sender keeps custody.
  const cto = await personaPage(browser, CTO_DESIGN, handoverPath(sharedProjectId, lifecycleHandoverId));
  try {
    await expect(drawer(cto.page).locator("[data-handover-detail]")).toHaveAttribute("data-handover-status", "offered");
    expect(await drawerActions(cto.page)).toEqual(["request_changes", "acknowledge"]);
    await drawer(cto.page).locator("[data-handover-action=request_changes]").click();
    const requestDialog = cto.page.locator("[data-handover-dialog=request_changes]");
    let changeRequests = 0;
    cto.page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/request-changes")) changeRequests += 1;
    });
    await requestDialog.getByRole("button", { name: "Request changes", exact: true }).click();
    await expect(requestDialog.getByText("Enter a reason.")).toBeVisible();
    await expect(requestDialog.getByLabel("Reason")).toHaveAttribute("aria-invalid", "true");
    expect(changeRequests).toBe(0);
    await requestDialog.getByRole("button", { name: "Close" }).first().click();
    await expect(requestDialog).toHaveCount(0);
    const reason = `Synthetic e2e ${RUN}: the dielines miss the bleed.`;
    await runAction(cto.page, "request_changes", "Request changes", reason);
    await expect(status(drawer(cto.page))).toHaveText("Changes requested");
    await expect(custody(drawer(cto.page))).toHaveText("Custody: Delivery (sending team)");
    await expect(custody(drawer(cto.page))).toHaveAttribute("data-custody", "sending");
    expect(await drawerActions(cto.page)).toEqual([]);
    await expect(drawer(cto.page).locator("[data-handover-event=changes_requested] [data-slot=handover-event-reason]")).toHaveText(
      `Reason: ${reason}`,
    );
    await snapshot(cto.page, testInfo, "drawer-changes-requested-cto");

    // The Delivery Director offers it again.
    await page.reload();
    await expect(status(drawer(page))).toHaveText("Changes requested");
    expect(await drawerActions(page)).toEqual(["offer", "cancel"]);
    await runAction(page, "offer", "Offer");
    await expect(status(drawer(page))).toHaveText("Offered");
    await expect(custody(drawer(page))).toHaveText("Custody: Delivery (sending team)");

    // The Design CTO acknowledges: only now does custody move to the receiving team.
    await cto.page.reload();
    await expect(status(drawer(cto.page))).toHaveText("Offered");
    await expect(custody(drawer(cto.page))).toHaveText("Custody: Delivery (sending team)");
    await runAction(cto.page, "acknowledge", "Acknowledge");
    await expect(drawer(cto.page).locator("[data-slot=handover-notice]")).toHaveText(
      "Handover acknowledged. Custody moved to the receiving team.",
    );
    await expect(status(drawer(cto.page))).toHaveText("Acknowledged");
    await expect(custody(drawer(cto.page))).toHaveText("Custody: Design (receiving team)");
    await expect(custody(drawer(cto.page))).toHaveAttribute("data-custody", "receiving");
    expect(await drawerActions(cto.page)).toEqual(["close"]);
    expect(
      await drawer(cto.page)
        .locator("[data-handover-event]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-handover-event"))),
    ).toEqual(["created", "offered", "changes_requested", "offered", "acknowledged"]);
    await snapshot(cto.page, testInfo, "drawer-acknowledged-cto");

    // The list row shows the same status and custody once the drawer closes.
    await cto.page.keyboard.press("Escape");
    await expect(drawer(cto.page)).toHaveCount(0);
    expect(new URL(cto.page.url()).searchParams.has("handover")).toBe(false);
    const row = handoversMain(cto.page).locator(`[data-handover-id="${lifecycleHandoverId}"]`);
    await expect(status(row)).toHaveText("Acknowledged");
    await expect(custody(row)).toHaveText("Custody: Design (receiving team)");
    expect(cto.errors).toEqual([]);
  } finally {
    await cto.close();
  }

  const final = await readHandover(DIRECTOR_DELIVERY, lifecycleHandoverId);
  expect(final.status).toBe("acknowledged");
  expect(final.custodyTeam.name).toBe("Design");
  expect(errors).toEqual([]);
});

test("a 409 reloads the handover in the open dialog, which then sends the new version; Cancel keeps the history", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const project = await projectOf(SHARED_PROJECT);
  const teamId = (name: string) => project.teams.find((team) => team.name === name)!.id;
  const draft = await createDraftThroughApi(
    STAFF_DELIVERY,
    project.id,
    { sending: teamId("Delivery"), receiving: teamId("Design") },
    `Synthetic e2e conflict ${RUN}`,
  );

  await openAs(page, DIRECTOR_DELIVERY, handoverPath(project.id, draft.id));
  await expect(status(drawer(page))).toHaveText("Draft");
  await drawer(page).locator("[data-handover-action=offer]").click();
  const dialog = page.locator("[data-handover-dialog=offer]");
  await expect(dialog).toBeVisible();

  // Someone edits the draft while the dialog is open.
  await withApi(STAFF_DELIVERY, async (api) => {
    const response = await api.patch(`/api/v1/handovers/${encodeURIComponent(draft.id)}`, {
      headers: commandHeaders(),
      data: { expectedVersion: draft.version, pendingItems: "Synthetic e2e: one more proof." },
    });
    expect(response.status(), "concurrent edit").toBe(200);
  });

  const firstKey = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/offer"));
  const conflict = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/offer"));
  await dialog.getByRole("button", { name: "Offer", exact: true }).click();
  expect((await conflict).status()).toBe(409);
  await expect(dialog.locator("[data-handover-conflict]")).toContainText("This handover changed after you opened this dialog.");
  await expect(dialog.locator("[data-handover-conflict]")).toContainText("It has been reloaded. Check it, then confirm again.");
  const sentFirst = await firstKey;
  const firstBody = sentFirst.postDataJSON() as { expectedVersion: number };
  expect(firstBody.expectedVersion).toBe(draft.version);

  const secondRequest = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/offer"));
  await dialog.getByRole("button", { name: "Offer", exact: true }).click();
  const second = await secondRequest;
  expect((second.postDataJSON() as { expectedVersion: number }).expectedVersion).toBe(draft.version + 1);
  // The same dialog session keeps its key.
  expect(second.headers()["idempotency-key"]).toBe(sentFirst.headers()["idempotency-key"]);
  await expect(dialog).toHaveCount(0);
  await expect(status(drawer(page))).toHaveText("Offered");

  // Cancel before Acknowledge, with an optional reason; the history is kept.
  await runAction(page, "cancel", "Cancel handover", "Synthetic e2e: replaced by a combined handover.");
  await expect(status(drawer(page))).toHaveText("Canceled");
  await expect(custody(drawer(page))).toHaveText("Custody: Delivery (sending team)");
  expect(await drawerActions(page)).toEqual([]);
  await expect(drawer(page).locator("[data-handover-event]")).toHaveCount(4);
  await snapshot(page, testInfo, "drawer-canceled-director");
  expect(errors).toEqual([]);
});

test("the escalated stale offer shows the escalation badge in the list and in the drawer history", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await withApi(OWNER_PERSONA, async (api) => {
    const response = await api.post("/api/v1/jobs/handover_escalation/run", { headers: { Origin: E2E_ORIGIN } });
    expect(response.status(), "escalation job").toBe(200);
  });
  const project = await projectOf(SEEDED_HANDOVER_PROJECT);

  await openAs(page, CTO_DESIGN, handoverPath(project.id));
  const main = handoversMain(page);
  await expect(main).toHaveAttribute("data-handovers-state", "ready");
  const rows = main.locator("[data-handover-id]");
  // The four seeded states, each with status text and custody in words.
  for (const [statusLabel, custodyText] of [
    ["Offered", "Custody: Delivery (sending team)"],
    ["Changes requested", "Custody: Delivery (sending team)"],
    ["Acknowledged", "Custody: Design (receiving team)"],
  ] as const) {
    const row = rows.filter({ has: page.locator("[data-slot=handover-status]", { hasText: statusLabel }) }).first();
    await expect(custody(row)).toHaveText(custodyText);
  }
  const stale = rows.filter({ hasText: STALE_HANDOVER_TITLE });
  await expect(stale).toHaveCount(1);
  await expect(status(stale)).toHaveText("Offered");
  await expect(stale.locator("[data-slot=handover-escalation]")).toContainText("Escalated");
  // Only the stale offer is escalated.
  await expect(main.locator("[data-slot=handover-escalation]")).toHaveCount(1);
  await snapshot(page, testInfo, "list-escalated-cto");

  await stale.getByRole("link", { name: STALE_HANDOVER_TITLE }).click();
  await expect(drawer(page).locator("[data-handover-detail]")).toHaveAttribute("data-handover-status", "offered");
  await expect(drawer(page).locator("[data-slot=handover-escalation]")).toBeVisible();
  const escalated = drawer(page).locator("[data-handover-event=escalated]");
  await expect(escalated).toHaveCount(1);
  await expect(escalated).toContainText("Escalated to leadership · Scheduled check");
  // The receiving leader can still act; reading does not acknowledge.
  expect(await drawerActions(page)).toEqual(["request_changes", "acknowledge"]);
  await snapshot(page, testInfo, "drawer-escalated-cto");

  // Focus returns to the row link when the drawer closes.
  await page.keyboard.press("Escape");
  await expect(stale.getByRole("link", { name: STALE_HANDOVER_TITLE })).toBeFocused();
  expect(errors).toEqual([]);
});

test("a one-team project explains why no handover can be drafted; a hidden handover id is neutral", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const project = await projectOf(ONE_TEAM_PROJECT);
  await openAs(page, STAFF_DELIVERY, handoverPath(project.id));
  const main = handoversMain(page);
  await expect(main).toHaveAttribute("data-handovers-state", "empty");
  await expect(main.getByRole("button", { name: "New handover" })).toHaveCount(0);
  await expect(main.locator("[data-slot=handovers-create-gate]")).toHaveText(
    "Handovers need two participating teams; this project has one.",
  );
  await expect(main.getByText("No handovers yet")).toBeVisible();
  await snapshot(page, testInfo, "empty-one-team-staff");

  // A handover the viewer cannot see (or that does not exist) opens the neutral not-available drawer.
  await page.goto(handoverPath(project.id, "synthetic-handover-1"));
  await expect(drawer(page).locator("[data-handover-detail-state=not-found]")).toContainText("This handover is not available.");
  expect(await drawer(page).innerText()).not.toContain("synthetic-handover-1");
  expect(errors).toEqual([]);
});
