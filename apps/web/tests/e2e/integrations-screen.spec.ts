import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { activityListResponseSchema, type ActivityItem } from "@dotteam/shared/contracts/activity";
import {
  createGithubMappingResponseSchema,
  createPersonalAccessTokenResponseSchema,
  githubMappingCommandResponseSchema,
  PAT_TOKEN_PATTERN,
  personalAccessTokenCommandResponseSchema,
  revealGithubMappingSecretResponseSchema,
} from "@dotteam/shared/contracts/integrations";
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  openPersonaApi,
  OWNER_PERSONA,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import {
  emptyMappingsFixture,
  emptyTokensFixture,
  fulfillApiError,
  fulfillJson,
  installIntegrationsMocks,
  makeMappingRow,
  populatedMappingsFixture,
  populatedTokensFixture,
  STRESS_LABEL_80,
  syntheticPlaintextToken,
  syntheticWebhookSecret,
} from "./integrations-fixtures";
import { browserStateText, documentContains, queryClientDump, recordTraffic } from "./member-admin-fixture";

// TASK-130-B (`ui.integrations`, `ui.settings-nav`): Settings > Integrations.
// Main journeys (owner PAT create/copy/clear/revoke, owner GitHub mapping
// create/URL+secret/reveal/revoke with and without reason, Director/CTO scope
// + neutral 409, Staff denial, and GET /api/v1/activity audit proof) run
// against the real Worker with unique per-test labels/repositories.
// Route mocks are kept only for states the real server cannot produce on
// demand: slow loading, offline abort, 5xx, 503 without master secret,
// version conflict, unknown webhook event names, and stress lengths.

const INTEGRATIONS_PAGE = "/app/settings/integrations";
const TOKENS_API = "/api/v1/integrations/tokens";
const MAPPINGS_API = "/api/v1/integrations/github-mappings";
const GATE_GROUP = "integrations";
const SHOTS_DIR = process.env.INTEGRATIONS_SHOTS_DIR;

const MOBILE = { width: 390, height: 844 } as const;
const KEYBOARD = { width: 390, height: 600 } as const;
const TABLET = { width: 768, height: 1024 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const ALL_WIDTHS = [MOBILE, TABLET, DESKTOP, WIDE] as const;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
});

function shortId(): string {
  return randomUUID().slice(0, 8);
}

async function signIn(page: Page, persona: Persona): Promise<void> {
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
}

async function grantClipboard(page: Page): Promise<void> {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: E2E_ORIGIN });
}

async function findProjectId(api: APIRequestContext, name: string): Promise<string> {
  const res = await api.get(`/api/v1/projects?limit=50&q=${encodeURIComponent(name)}`);
  expect(res.status(), `lookup project ${name}`).toBe(200);
  const body = (await res.json()) as { items: { id: string; name: string }[] };
  const found = body.items.find((item) => item.name === name);
  expect(found, `seeded project ${name} exists`).toBeDefined();
  return found!.id;
}

async function fetchActivity(
  api: APIRequestContext,
  resourceType: "personal_access_token" | "github_repo_mapping",
): Promise<ActivityItem[]> {
  const res = await api.get(`/api/v1/activity?resourceType=${encodeURIComponent(resourceType)}&limit=50`);
  expect(res.status(), `GET /api/v1/activity?resourceType=${resourceType}`).toBe(200);
  const parsed = activityListResponseSchema.parse(await res.json());
  return parsed.items;
}

async function createMappingApi(
  api: APIRequestContext,
  projectId: string,
  repoFullName: string,
): Promise<{ id: string; version: number; webhookUrl: string; webhookSecret: string }> {
  const res = await api.post(MAPPINGS_API, {
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-map-create:${randomUUID()}` },
    data: { projectId, repoFullName },
  });
  expect(res.status(), `create mapping ${repoFullName}`).toBe(201);
  const parsed = createGithubMappingResponseSchema.parse(await res.json());
  return {
    id: parsed.mapping.id,
    version: parsed.mapping.version,
    webhookUrl: parsed.webhookUrl,
    webhookSecret: parsed.webhookSecret,
  };
}

async function revokeMappingApi(api: APIRequestContext, mappingId: string, version: number): Promise<void> {
  const res = await api.post(`${MAPPINGS_API}/${encodeURIComponent(mappingId)}/revoke`, {
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-map-revoke:${randomUUID()}` },
    data: { expectedVersion: version, reason: "E2E cleanup." },
  });
  expect([200, 422]).toContain(res.status());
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

const GENERIC_UNAVAILABLE_MESSAGE = "The service is temporarily unavailable. Try again shortly.";

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await settle(page);
  await captureEvidenceScreenshot(page, path.join(SHOTS_DIR, `${name}.png`), {
    fullPage: !name.includes("dialog"),
  });
}

async function captureState(page: Page, name: string, viewports = ALL_WIDTHS): Promise<void> {
  for (const vp of viewports) {
    await page.setViewportSize(vp);
    await settle(page);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${name} ${vp.width}px horizontal overflow`,
    ).toBe(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await shot(page, `${name}-${vp.width}`);
  }
}

async function expectPinnedDialog(
  page: Page,
  dialog: Locator,
  {
    label,
    cancel,
    submit,
    focusLocator,
    shotPrefix,
  }: {
    label: string;
    cancel: Locator;
    submit?: Locator;
    focusLocator?: Locator;
    shotPrefix?: string;
  },
): Promise<void> {
  for (const vp of [MOBILE, KEYBOARD] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    await dialog.evaluate((node) => {
      for (const el of [node, ...node.querySelectorAll("*")]) el.scrollTop = 0;
    });
    const dialogBox = (await dialog.boundingBox())!;
    expect(dialogBox, `${label} ${vp.width}x${vp.height}: dialog visible`).not.toBeNull();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${label} ${vp.width}x${vp.height}: overflow`,
    ).toBe(0);
    const checks: [string, Locator][] = [
      ["title", dialog.locator("[data-slot=dialog-title]")],
      ["cancel", cancel],
      ...(submit ? ([["submit", submit]] as [string, Locator][]) : []),
    ];
    for (const [part, locator] of checks) {
      await expect(locator, `${label} ${vp.width}x${vp.height}: ${part}`).toBeVisible();
      const box = (await locator.boundingBox())!;
      expect(box.y, `${label} ${vp.width}x${vp.height}: ${part} top`).toBeGreaterThanOrEqual(dialogBox.y - 0.5);
      expect(box.y + box.height, `${label} ${vp.width}x${vp.height}: ${part} bottom`).toBeLessThanOrEqual(
        vp.height + 0.5,
      );
    }
    if (shotPrefix) await shot(page, `${shotPrefix}-dialog-${vp.width}x${vp.height}`);
    if (vp.height === KEYBOARD.height && focusLocator) {
      await focusLocator.scrollIntoViewIfNeeded();
      await focusLocator.focus();
      await expect(focusLocator).toBeFocused();
      const fieldBox = (await focusLocator.boundingBox())!;
      const cancelBox = (await cancel.boundingBox())!;
      const submitBox = submit ? (await submit.boundingBox())! : cancelBox;
      const footerTop = Math.min(cancelBox.y, submitBox.y);
      expect(fieldBox.y + fieldBox.height, `${label} 390x600: focused field above footer`).toBeLessThanOrEqual(
        footerTop + 1,
      );
      expect(cancelBox.y + cancelBox.height, `${label} 390x600: cancel in view`).toBeLessThanOrEqual(
        KEYBOARD.height + 0.5,
      );
      expect(submitBox.y + submitBox.height, `${label} 390x600: submit in view`).toBeLessThanOrEqual(
        KEYBOARD.height + 0.5,
      );
    }
  }
}

async function expectSecretCleared(
  page: Page,
  traffic: { console: string[]; requests: string[] },
  secret: string,
): Promise<void> {
  expect(await documentContains(page, secret), "DOM must not contain secret").toBe(false);
  const dump = await queryClientDump(page);
  expect(dump, "query client dump must be non-vacuous").toContain('"integrations"');
  expect(dump.includes(secret), "query and mutation cache must not contain secret").toBe(false);
  const state = await browserStateText(page);
  expect(state.localStorage.includes(secret), "localStorage").toBe(false);
  expect(state.sessionStorage.includes(secret), "sessionStorage").toBe(false);
  expect(state.cookie.includes(secret), "cookie").toBe(false);
  expect(state.location.includes(secret), "location").toBe(false);
  expect(state.historyState.includes(secret), "history.state").toBe(false);
  expect(traffic.console.filter((line) => line.includes(secret)), "console").toEqual([]);
  expect(traffic.requests.filter((line) => line.includes(secret)), "requests").toEqual([]);
}

test("real API: owner creates, copies, clears and revokes tokens with audit events", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const traffic = recordTraffic(page);
  await grantClipboard(page);
  const uid = shortId();
  const labelOne = `Release CLI ${uid}`;
  const labelTwo = `MCP Escape ${uid}`;
  const revokeReason = `Laptop rotation ${uid}`;
  let tokenPostCount = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === TOKENS_API) {
      tokenPostCount += 1;
    }
  });

  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    // Start on Members and navigate via the tab so browser Back returns to Members while a secret is on screen.
    await page.goto("/app/settings/members");
    const settingsNav = page.getByRole("navigation", { name: "Settings sections" });
    await expect(settingsNav.getByRole("link")).toHaveText(["Members", "Teams", "Integrations", "Activity"]);
    await settingsNav.getByRole("link", { name: "Integrations" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${INTEGRATIONS_PAGE}`);

    await expect(page.locator("main")).toHaveAttribute("data-route-id", INTEGRATIONS_PAGE);
    await expect(settingsNav.getByRole("link", { name: "Integrations" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1, name: "Integrations" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Access tokens" })).toBeVisible();
    await expect(page.locator("main")).toContainText(
      "Let a member's command-line tool or AI assistant connect to dotteam. Each token is shown only once.",
    );
    await expect(page.getByRole("heading", { level: 2, name: "GitHub repositories" })).toBeVisible();
    await expect(page.locator("main")).toContainText(
      "GitHub activity is attached to tasks as suggested evidence. A person always reviews it.",
    );

    // I7 & D5: open by keyboard; initial focus moves to Member with a visible focus ring.
    const createBtn = page.getByRole("button", { name: "Create token" });
    await createBtn.focus();
    await page.keyboard.press("Enter");
    const dialog = page.locator("[data-integration-dialog=create-token]");
    await expect(dialog).toBeVisible();
    const memberTrigger = dialog.getByRole("combobox", { name: "Member" });
    await expect(memberTrigger).toBeFocused();
    const memberFocus = await memberTrigger.evaluate((el) => ({
      focusVisible: el.matches(":focus-visible"),
      boxShadow: getComputedStyle(el).boxShadow,
    }));
    expect(memberFocus.focusVisible, "Member trigger matches :focus-visible on keyboard open").toBe(true);
    expect(memberFocus.boxShadow, "Member trigger shows visible focus ring").not.toBe("none");

    // No transport preselected; expiry defaults to 30 days.
    for (const radio of await dialog.getByRole("radio").all()) {
      await expect(radio).not.toBeChecked();
    }
    await expect(dialog.getByLabel("Expires after (days)")).toHaveValue("30");
    await captureState(page, "create-token-form-dialog");

    await expectPinnedDialog(page, dialog, {
      label: "Create token",
      cancel: dialog.getByRole("button", { name: "Cancel" }),
      submit: dialog.getByRole("button", { name: "Create token" }),
      focusLocator: dialog.getByLabel("Expires after (days)"),
      shotPrefix: "create-token",
    });

    // D1: After scrolling down and failing submit at 390x844 and 390x600,
    // outer dialog scrollTop stays 0, header/close stay inside viewport,
    // footer stays pinned at the bottom, and first invalid field (Member) is focused.
    for (const vp of [MOBILE, KEYBOARD] as const) {
      await page.setViewportSize(vp);
      await settle(page);
      await dialog.getByLabel("Expires after (days)").scrollIntoViewIfNeeded();
      await dialog.getByRole("button", { name: "Create token" }).click();
      await expect(dialog).toContainText("Choose a value.");
      await expect(dialog).toContainText("Enter a label.");
      await expect(dialog).toContainText("Choose where the token can be used.");
      await expect(dialog).toContainText("Choose at least one scope.");
      await expect(memberTrigger, `D1 first invalid field focused at ${vp.width}x${vp.height}`).toBeFocused();
      await settle(page);
      const outerMetrics = await dialog.evaluate((node) => ({
        scrollTop: node.scrollTop,
        overflowY: getComputedStyle(node).overflowY,
      }));
      expect(outerMetrics.scrollTop, `D1 outer dialog scrollTop at ${vp.width}x${vp.height}`).toBe(0);
      const titleBox = (await dialog.locator("[data-slot=dialog-title]").boundingBox())!;
      const closeBox = (await dialog.getByRole("button", { name: "Close", exact: true }).boundingBox())!;
      const footerBox = (await dialog.locator("[data-slot=responsive-dialog-pinned]").boundingBox())!;
      expect(titleBox.y, `D1 title top at ${vp.width}x${vp.height}`).toBeGreaterThanOrEqual(0);
      expect(titleBox.y + titleBox.height, `D1 title bottom at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(
        vp.height,
      );
      expect(closeBox.y, `D1 close top at ${vp.width}x${vp.height}`).toBeGreaterThanOrEqual(0);
      expect(closeBox.y + closeBox.height, `D1 close bottom at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(
        vp.height,
      );
      expect(footerBox.y + footerBox.height, `D1 footer bottom at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(
        vp.height + 1,
      );
      expect(footerBox.y + footerBox.height, `D1 footer no blank band at ${vp.width}x${vp.height}`).toBeGreaterThanOrEqual(
        vp.height - 40,
      );
      expect(outerMetrics.overflowY, `D1 outer dialog overflowY at ${vp.width}x${vp.height}`).toBe("clip");
      if (vp.height === KEYBOARD.height) {
        await shot(page, "create-token-validation-dialog-390x600");
      }
    }
    await captureState(page, "create-token-validation-dialog");
    for (const vp of [TABLET, DESKTOP, WIDE] as const) {
      await page.setViewportSize(vp);
      await settle(page);
      const outerMetrics = await dialog.evaluate((node) => ({
        scrollTop: node.scrollTop,
        overflowY: getComputedStyle(node).overflowY,
      }));
      expect(outerMetrics.scrollTop, `D1 outer dialog scrollTop at ${vp.width}x${vp.height}`).toBe(0);
      expect(outerMetrics.overflowY, `D1 outer dialog overflowY at ${vp.width}x${vp.height}`).toBe("clip");
    }

    // 81-char label rejected inline with no POST sent.
    await page.setViewportSize(DESKTOP);
    await dialog.getByRole("combobox", { name: "Member" }).click();
    await page.getByRole("option", { name: "Dara Delivery Director" }).click();
    await dialog.getByLabel("Label").fill("x".repeat(81));
    await dialog.getByRole("radio", { name: /^CLI\b/ }).first().check();
    await dialog.getByRole("checkbox", { name: /projects:read/ }).check();
    await dialog.getByRole("button", { name: "Create token" }).click();
    await expect(dialog).toContainText("Use at most 80 characters.");
    expect(tokenPostCount).toBe(0);

    // C1: blank and non-integer expiry inputs fail inline with zero POSTs (never default to 30).
    await dialog.getByLabel("Label").fill(labelOne);
    for (const badExpiry of ["", "7.5", "7 days", "-1", "1e1"]) {
      await dialog.getByLabel("Expires after (days)").fill(badExpiry);
      await dialog.getByRole("button", { name: "Create token" }).click();
      await expect(dialog, `bad expiry ${JSON.stringify(badExpiry)}`).toContainText("Use whole days.");
      expect(tokenPostCount, `zero POSTs for bad expiry ${JSON.stringify(badExpiry)}`).toBe(0);
    }

    // Real POST /api/v1/integrations/tokens (201).
    await dialog.getByLabel("Expires after (days)").fill("30");
    const createOnePromise = page.waitForResponse(
      (res) => res.request().method() === "POST" && new URL(res.url()).pathname === TOKENS_API,
    );
    await dialog.getByRole("button", { name: "Create token" }).click();
    const createOneRes = await createOnePromise;
    expect(createOneRes.status()).toBe(201);
    const createdOne = createPersonalAccessTokenResponseSchema.parse(await createOneRes.json());
    const tokenOne = createdOne.token;
    const tokenOneId = createdOne.personalAccessToken.id;
    expect(tokenOne).toMatch(PAT_TOKEN_PATTERN);

    const copyBtn = dialog.getByRole("button", { name: "Copy token" });
    await expect(copyBtn).toBeFocused();
    // I1: whole value shown wrapped in a read-only selectable textbox.
    await expect(dialog.locator("[data-slot=one-time-token] [role=textbox]")).toHaveText(tokenOne);
    expect(await documentContains(page, tokenOne)).toBe(true);
    await copyBtn.click();
    // I9: button becomes "Copied", status stays sr-only, and button reverts back after 2.5s.
    await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    const copyStatus = dialog.getByRole("status");
    await expect(copyStatus).toHaveText("Access token copied.");
    await expect(copyStatus).toHaveClass(/sr-only/);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(tokenOne);

    await expectPinnedDialog(page, dialog, {
      label: "Access token created",
      cancel: dialog.getByRole("button", { name: "Done" }),
      shotPrefix: "token-once",
    });
    await captureState(page, "token-once-dialog");
    await expect(dialog.getByRole("button", { name: "Copy token" })).toBeVisible({ timeout: 5_000 });
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(createBtn).toBeFocused();
    await expectSecretCleared(page, traffic, tokenOne);

    const rowOne = page.getByRole("row", { name: new RegExp(labelOne) });
    await expect(rowOne).toContainText(createdOne.personalAccessToken.tokenPrefix);
    await expect(rowOne.locator("[data-token-status=active]")).toContainText("Active");

    // Second real token: Escape clears plaintext from DOM, cache, storage and URL.
    await page.setViewportSize(DESKTOP);
    await createBtn.click();
    await dialog.getByRole("combobox", { name: "Member" }).click();
    await page.getByRole("option", { name: "Dara Delivery Director" }).click();
    await dialog.getByLabel("Label").fill(labelTwo);
    await dialog.getByRole("radio", { name: /^MCP\b/ }).check();
    await dialog.getByRole("checkbox", { name: /tasks:read/ }).check();
    const createTwoPromise = page.waitForResponse(
      (res) => res.request().method() === "POST" && new URL(res.url()).pathname === TOKENS_API,
    );
    await dialog.getByRole("button", { name: "Create token" }).click();
    const createTwoRes = await createTwoPromise;
    expect(createTwoRes.status()).toBe(201);
    const createdTwo = createPersonalAccessTokenResponseSchema.parse(await createTwoRes.json());
    const tokenTwo = createdTwo.token;
    await expect(dialog.getByRole("button", { name: "Copy token" })).toBeVisible();
    expect(await documentContains(page, tokenTwo)).toBe(true);

    // Repaired route-change check: navigate Back WHILE secret is visibly on screen.
    await page.goBack();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/settings/members`);
    await expect(dialog).toHaveCount(0);
    await expectSecretCleared(page, traffic, tokenTwo);
    await page.goForward();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${INTEGRATIONS_PAGE}`);
    await expectSecretCleared(page, traffic, tokenTwo);
    await expect(page.getByRole("row", { name: new RegExp(labelOne) })).toBeVisible();
    await expect(page.getByRole("row", { name: new RegExp(labelTwo) })).toBeVisible();

    // Revoke first token with a reason via UI (I8: label says required).
    await page.setViewportSize(MOBILE);
    const revokeBtn = page.getByRole("button", { name: `Revoke ${labelOne}` });
    await revokeBtn.click();
    const revokeDialog = page.locator("[data-integration-dialog=revoke-token]");
    await expect(revokeDialog).toContainText("Reason (required)");
    await expectPinnedDialog(page, revokeDialog, {
      label: "Revoke token",
      cancel: revokeDialog.getByRole("button", { name: "Cancel" }),
      submit: revokeDialog.getByRole("button", { name: "Revoke token" }),
      focusLocator: revokeDialog.getByLabel("Reason (required)"),
      shotPrefix: "revoke-token",
    });
    await revokeDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(revokeDialog).toHaveCount(0);
    await expect(revokeBtn).toBeFocused();

    await page.setViewportSize(DESKTOP);
    await revokeBtn.click();
    await captureState(page, "revoke-token-confirm-dialog");
    await page.setViewportSize(DESKTOP);
    await revokeDialog.getByRole("button", { name: "Revoke token" }).click();
    await expect(revokeDialog).toContainText("Enter a reason.");
    await expect(revokeDialog.getByLabel("Reason (required)")).toBeFocused();
    expect(await revokeDialog.evaluate((node) => node.scrollTop)).toBe(0);
    await revokeDialog.getByLabel("Reason (required)").fill(revokeReason);
    const revokeOnePromise = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" && new URL(res.url()).pathname === `${TOKENS_API}/${tokenOneId}/revoke`,
    );
    await revokeDialog.getByRole("button", { name: "Revoke token" }).click();
    const revokeOneRes = await revokeOnePromise;
    expect(revokeOneRes.status()).toBe(200);
    personalAccessTokenCommandResponseSchema.parse(await revokeOneRes.json());
    await expect(revokeDialog).toHaveCount(0);
    await expect(
      page.getByRole("row", { name: new RegExp(labelOne) }).locator("[data-token-status=revoked]"),
    ).toContainText(revokeReason);

    // Clean up second test token via UI so no active test token remains.
    await page.getByRole("button", { name: `Revoke ${labelTwo}` }).click();
    await revokeDialog.getByLabel("Reason (required)").fill(`Cleanup ${uid}`);
    const revokeTwoPromise = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        new URL(res.url()).pathname === `${TOKENS_API}/${createdTwo.personalAccessToken.id}/revoke`,
    );
    await revokeDialog.getByRole("button", { name: "Revoke token" }).click();
    expect((await revokeTwoPromise).status()).toBe(200);
    await expect(revokeDialog).toHaveCount(0);

    // Verify audit log entries via GET /api/v1/activity (no plaintext token ever logged).
    const activity = await fetchActivity(owner, "personal_access_token");
    const oneEvents = activity.filter((item) => item.resource.id === tokenOneId);
    expect(oneEvents.some((item) => item.action === "personal_access_token.created" && item.transport === "web")).toBe(
      true,
    );
    expect(oneEvents.some((item) => item.action === "personal_access_token.revoked" && item.transport === "web")).toBe(
      true,
    );
    const serializedActivity = JSON.stringify(activity);
    expect(serializedActivity.includes(tokenOne)).toBe(false);
    expect(serializedActivity.includes(tokenTwo)).toBe(false);
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("real API: owner maps GitHub repo, reveals secret, revokes without and with reason, and audits all events", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const traffic = recordTraffic(page);
  await grantClipboard(page);
  const uid = shortId();
  const rawRepoOne = `Dotteam-Ops/Int-Main-${uid}`;
  const repoOne = rawRepoOne.toLowerCase();
  const repoTwo = `dotteam-ops/int-reason-${uid}`;
  const revokeReason = `Moved repo ${uid}`;
  const mappingRequests: { method: string; pathname: string; headers: Record<string, string>; body: string }[] = [];
  page.on("request", (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith(MAPPINGS_API)) {
      mappingRequests.push({
        method: req.method(),
        pathname,
        headers: req.headers(),
        body: req.postData() ?? "",
      });
    }
  });

  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const sharedProjectId = await findProjectId(owner, "Shared Delivery Platform");
    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    await page.goto(INTEGRATIONS_PAGE);

    const mapBtn = page.getByRole("button", { name: "Map repository" });
    await mapBtn.focus();
    await page.keyboard.press("Enter");
    const createDialog = page.locator("[data-integration-dialog=create-mapping]");
    await expect(createDialog).toBeVisible();
    const repoInput = createDialog.getByRole("textbox", { name: "Repository" });
    await expect(repoInput).toBeFocused();
    const repoFocus = await repoInput.evaluate((el) => ({
      focusVisible: el.matches(":focus-visible"),
      boxShadow: getComputedStyle(el).boxShadow,
    }));
    expect(repoFocus.focusVisible, "Repository input matches :focus-visible on keyboard open").toBe(true);
    expect(repoFocus.boxShadow, "Repository input shows visible focus ring").not.toBe("none");
    await captureState(page, "create-mapping-form-dialog");
    await expectPinnedDialog(page, createDialog, {
      label: "Map repository",
      cancel: createDialog.getByRole("button", { name: "Cancel" }),
      submit: createDialog.getByRole("button", { name: "Map repository" }),
      focusLocator: createDialog.getByRole("textbox", { name: "Repository" }),
      shotPrefix: "create-mapping",
    });

    await page.setViewportSize(DESKTOP);
    await createDialog.getByRole("textbox", { name: "Repository" }).fill(rawRepoOne);
    await createDialog.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "Client Portal Refresh" }).first().click();

    const createPromise = page.waitForResponse(
      (res) => res.request().method() === "POST" && new URL(res.url()).pathname === MAPPINGS_API,
    );
    await createDialog.getByRole("button", { name: "Map repository" }).click();
    const createRes = await createPromise;
    expect(createRes.status()).toBe(201);
    const created = createGithubMappingResponseSchema.parse(await createRes.json());
    const mappingOneId = created.mapping.id;
    const webhookSecret = created.webhookSecret;
    expect(created.webhookUrl).toBe(`${E2E_ORIGIN}/api/webhooks/github/${mappingOneId}`);

    const copyUrl = createDialog.getByRole("button", { name: "Copy URL" });
    await expect(copyUrl).toBeFocused();
    await expect(createDialog.locator("ol li")).toHaveCount(4);
    await expect(createDialog.locator("ol li").nth(2)).toContainText(
      'Choose "Let me select individual events", then tick Pull requests and Check runs.',
    );
    await expect(createDialog.locator("[data-slot=one-time-webhook-secret] [role=textbox]")).toHaveText(webhookSecret);
    expect(await documentContains(page, webhookSecret)).toBe(true);
    await copyUrl.click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(created.webhookUrl);
    await createDialog.getByRole("button", { name: "Copy secret" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(webhookSecret);

    await expectPinnedDialog(page, createDialog, {
      label: "Webhook setup",
      cancel: createDialog.getByRole("button", { name: "Done" }),
      shotPrefix: "webhook-setup",
    });
    await captureState(page, "webhook-setup-dialog");
    await createDialog.getByRole("button", { name: "Done" }).click();
    await expect(createDialog).toHaveCount(0);
    await expect(mapBtn).toBeFocused();
    await expectSecretCleared(page, traffic, webhookSecret);

    // Accessible name has NO space inside `owner/repo` (`<wbr>` fix).
    const mappingOneRow = page.locator(`[data-row-id="${mappingOneId}"]`);
    await expect(mappingOneRow.getByRole("cell", { name: repoOne, exact: true })).toBeVisible();
    await expect(mappingOneRow).toContainText("No verified deliveries yet");
    await expect(mappingOneRow.locator("[data-mapping-status=active]")).toContainText("Active");
    await expect(mappingOneRow.locator("[data-mapping-status=active] [data-slot=status-dot]")).toHaveAttribute(
      "data-tone",
      "info",
    );
    await expect(page.locator("main")).not.toContainText(/Connected/i);

    // Reveal secret (audited, no Idempotency-Key, same derived secret, cleared on close).
    await page.setViewportSize(MOBILE);
    const revealTrigger = page.getByRole("button", { name: `Reveal secret for ${repoOne}` });
    await revealTrigger.click();
    const revealDialog = page.locator("[data-integration-dialog=reveal-secret]");
    await expect(revealDialog).toContainText("recorded in the audit log");
    await expectPinnedDialog(page, revealDialog, {
      label: "Reveal secret confirm",
      cancel: revealDialog.getByRole("button", { name: "Cancel" }),
      submit: revealDialog.getByRole("button", { name: "Reveal secret" }),
      shotPrefix: "reveal-secret",
    });
    await revealDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(revealDialog).toHaveCount(0);
    await expect(revealTrigger).toBeFocused();

    await page.setViewportSize(DESKTOP);
    await revealTrigger.click();
    const revealPromise = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        new URL(res.url()).pathname === `${MAPPINGS_API}/${mappingOneId}/reveal-secret`,
    );
    await revealDialog.getByRole("button", { name: "Reveal secret" }).click();
    const revealRes = await revealPromise;
    expect(revealRes.status()).toBe(200);
    const revealed = revealGithubMappingSecretResponseSchema.parse(await revealRes.json());
    expect(revealed.webhookSecret).toBe(webhookSecret);
    const revealReqs = mappingRequests.filter((req) => req.pathname === `${MAPPINGS_API}/${mappingOneId}/reveal-secret`);
    expect(revealReqs).toHaveLength(1);
    expect(revealReqs[0]!.headers["idempotency-key"]).toBeUndefined();

    const copySecret = revealDialog.getByRole("button", { name: "Copy secret" });
    await expect(copySecret).toBeFocused();
    await expect(revealDialog.locator("[data-slot=revealed-webhook-url]")).toHaveCount(0);
    await expect(revealDialog.getByRole("button", { name: "Copy URL" })).toHaveCount(0);
    await copySecret.click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(webhookSecret);
    await revealDialog.getByRole("button", { name: "Done" }).click();
    await expect(revealDialog).toHaveCount(0);
    await expect(revealTrigger).toBeFocused();
    await expectSecretCleared(page, traffic, webhookSecret);

    // Revoke mapping without reason (reason field omitted from request body).
    await page.setViewportSize(MOBILE);
    const revokeTrigger = page.getByRole("button", { name: `Revoke ${repoOne}` });
    await revokeTrigger.click();
    const revokeDialog = page.locator("[data-integration-dialog=revoke-mapping]");
    await expect(revokeDialog).toContainText("Attached evidence stays");
    await expectPinnedDialog(page, revokeDialog, {
      label: "Revoke mapping",
      cancel: revokeDialog.getByRole("button", { name: "Cancel" }),
      submit: revokeDialog.getByRole("button", { name: "Revoke mapping" }),
      focusLocator: revokeDialog.getByLabel("Reason (optional)"),
      shotPrefix: "revoke-mapping",
    });
    await revokeDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(revokeDialog).toHaveCount(0);
    await expect(revokeTrigger).toBeFocused();

    await page.setViewportSize(DESKTOP);
    await revokeTrigger.click();
    await captureState(page, "revoke-mapping-confirm-dialog");
    await page.setViewportSize(DESKTOP);
    const revokeNoReasonPromise = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" && new URL(res.url()).pathname === `${MAPPINGS_API}/${mappingOneId}/revoke`,
    );
    await revokeDialog.getByRole("button", { name: "Revoke mapping" }).click();
    const revokeNoReasonRes = await revokeNoReasonPromise;
    expect(revokeNoReasonRes.status()).toBe(200);
    githubMappingCommandResponseSchema.parse(await revokeNoReasonRes.json());
    await expect(revokeDialog).toHaveCount(0);
    const revokeNoReasonReq = mappingRequests.find((req) => req.pathname === `${MAPPINGS_API}/${mappingOneId}/revoke`)!;
    expect("reason" in (JSON.parse(revokeNoReasonReq.body) as Record<string, unknown>)).toBe(false);
    await expect(mappingOneRow.locator("[data-mapping-status=revoked]")).toContainText("Revoked");

    // Second mapping: capture confirm and revealed secret across all 4 widths, then revoke WITH a reason through UI.
    const mappingTwo = await createMappingApi(owner, sharedProjectId, repoTwo);
    await page.reload();
    const mappingTwoRow = page.locator(`[data-row-id="${mappingTwo.id}"]`);
    await expect(mappingTwoRow.getByRole("cell", { name: repoTwo, exact: true })).toBeVisible();
    await page.getByRole("button", { name: `Reveal secret for ${repoTwo}` }).click();
    await captureState(page, "reveal-secret-confirm-dialog");
    await page.setViewportSize(DESKTOP);
    await revealDialog.getByRole("button", { name: "Reveal secret" }).click();
    await expect(revealDialog.getByRole("button", { name: "Copy secret" })).toBeVisible();
    await captureState(page, "reveal-secret-revealed-dialog");
    await page.setViewportSize(DESKTOP);
    await revealDialog.getByRole("button", { name: "Done" }).click();
    await expect(revealDialog).toHaveCount(0);
    await expectSecretCleared(page, traffic, mappingTwo.webhookSecret);

    await page.getByRole("button", { name: `Revoke ${repoTwo}` }).click();
    await revokeDialog.getByLabel("Reason (optional)").fill(revokeReason);
    const revokeWithReasonPromise = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" && new URL(res.url()).pathname === `${MAPPINGS_API}/${mappingTwo.id}/revoke`,
    );
    await revokeDialog.getByRole("button", { name: "Revoke mapping" }).click();
    expect((await revokeWithReasonPromise).status()).toBe(200);
    await expect(revokeDialog).toHaveCount(0);
    const revokeWithReasonReq = mappingRequests.find(
      (req) => req.pathname === `${MAPPINGS_API}/${mappingTwo.id}/revoke`,
    )!;
    expect((JSON.parse(revokeWithReasonReq.body) as Record<string, unknown>).reason).toBe(revokeReason);
    await expect(mappingTwoRow.locator("[data-mapping-status=revoked]")).toContainText(revokeReason);

    // Verify audit log entries via GET /api/v1/activity (no webhook secret ever logged).
    const activity = await fetchActivity(owner, "github_repo_mapping");
    const oneEvents = activity.filter((item) => item.resource.id === mappingOneId);
    expect(oneEvents.some((item) => item.action === "github_repo_mapping.created")).toBe(true);
    expect(
      oneEvents.some((item) => item.action === "github_mapping.secret_revealed" && item.changes.length === 0),
    ).toBe(true);
    expect(oneEvents.some((item) => item.action === "github_repo_mapping.revoked")).toBe(true);
    const twoEvents = activity.filter((item) => item.resource.id === mappingTwo.id);
    expect(twoEvents.some((item) => item.action === "github_repo_mapping.created")).toBe(true);
    expect(twoEvents.some((item) => item.action === "github_repo_mapping.revoked")).toBe(true);
    expect(JSON.stringify(activity).includes(webhookSecret)).toBe(false);
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("real API: Director and CTO see only scoped mappings with zero PAT requests, and hidden repo returns neutral 409", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const uid = shortId();
  const deliveryRepo = `dotteam-ops/dir-vis-${uid}`;
  const engineeringRepo = `dotteam-ops/eng-hid-${uid}`;
  const owner = await openPersonaApi(OWNER_PERSONA);
  const created: { id: string; version: number }[] = [];
  try {
    const deliveryProjectId = await findProjectId(owner, "Client Portal Refresh");
    const engineeringProjectId = await findProjectId(owner, "Core Platform Rewrite");
    const dirMap = await createMappingApi(owner, deliveryProjectId, deliveryRepo);
    created.push({ id: dirMap.id, version: dirMap.version });
    const engMap = await createMappingApi(owner, engineeringProjectId, engineeringRepo);
    created.push({ id: engMap.id, version: engMap.version });

    // Delivery Director: sees only Delivery mapping, zero PAT requests, neutral 409 on hidden Engineering repo.
    const dirContext = await page.context().browser()!.newContext();
    try {
      const dirPage = await dirContext.newPage();
      const dirErrors = collectUnexpectedPageErrors(dirPage);
      const dirTokenReqs: string[] = [];
      dirPage.on("request", (req) => {
        if (new URL(req.url()).pathname.startsWith(TOKENS_API)) dirTokenReqs.push(req.url());
      });
      await signIn(dirPage, SEED_E2E_PERSONAS.directorDelivery);
      await dirPage.setViewportSize(DESKTOP);
      await dirPage.goto("/app");

      const settingsLink = dirPage.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Settings" });
      await expect(settingsLink).toHaveAttribute("href", INTEGRATIONS_PAGE);
      await settingsLink.click();
      await expect(dirPage).toHaveURL(`${E2E_ORIGIN}${INTEGRATIONS_PAGE}`);
      const settingsNav = dirPage.getByRole("navigation", { name: "Settings sections" });
      await expect(settingsNav.getByRole("link")).toHaveText(["Integrations", "Activity"]);
      await expect(dirPage.getByRole("heading", { level: 2, name: "GitHub repositories" })).toBeVisible();
      await expect(dirPage.getByRole("heading", { level: 2, name: "Access tokens" })).toHaveCount(0);
      await expect(dirPage.getByRole("button", { name: "Create token" })).toHaveCount(0);
      await expect(dirPage.locator("main")).toContainText(deliveryRepo);
      await expect(dirPage.locator("main")).not.toContainText(engineeringRepo);
      expect(dirTokenReqs).toEqual([]);
      await captureState(dirPage, "director-scoped");

      // Duplicate repository in hidden Engineering project yields neutral 409.
      await dirPage.setViewportSize(DESKTOP);
      await dirPage.getByRole("button", { name: "Map repository" }).click();
      const mapDialog = dirPage.locator("[data-integration-dialog=create-mapping]");
      await mapDialog.getByRole("textbox", { name: "Repository" }).fill(engineeringRepo);
      await mapDialog.getByRole("combobox", { name: "Project" }).click();
      await dirPage.getByRole("option", { name: "Client Portal Refresh" }).first().click();
      const conflictPromise = dirPage.waitForResponse(
        (res) => res.request().method() === "POST" && new URL(res.url()).pathname === MAPPINGS_API,
      );
      await mapDialog.getByRole("button", { name: "Map repository" }).click();
      expect((await conflictPromise).status()).toBe(409);
      await expect(mapDialog).toContainText("This repository already has an active mapping.");
      await expect(mapDialog).not.toContainText("Core Platform Rewrite");
      await mapDialog.getByRole("button", { name: "Cancel" }).click();
      await expect(mapDialog).toHaveCount(0);

      // Mobile More links to Integrations; Members and Teams stay owner-only.
      await dirPage.setViewportSize(MOBILE);
      await dirPage.goto("/app/more");
      await expect(
        dirPage.getByRole("navigation", { name: "More destinations" }).getByRole("link", { name: "Settings" }),
      ).toHaveAttribute("href", INTEGRATIONS_PAGE);
      await dirPage.goto("/app/settings/members");
      await expect(dirPage.locator("main[data-shell-state=not-found]")).toBeVisible();
      await dirPage.goto("/app/settings/teams");
      await expect(dirPage.locator("main[data-shell-state=not-found]")).toBeVisible();
      expect(dirTokenReqs).toEqual([]);
      expect(dirErrors).toEqual([]);
    } finally {
      await dirContext.close();
    }

    // Engineering CTO: sees only Engineering mapping, zero PAT requests.
    const ctoContext = await page.context().browser()!.newContext();
    try {
      const ctoPage = await ctoContext.newPage();
      const ctoErrors = collectUnexpectedPageErrors(ctoPage);
      const ctoTokenReqs: string[] = [];
      ctoPage.on("request", (req) => {
        if (new URL(req.url()).pathname.startsWith(TOKENS_API)) ctoTokenReqs.push(req.url());
      });
      await signIn(ctoPage, SEED_E2E_PERSONAS.ctoEngineering);
      await ctoPage.setViewportSize(DESKTOP);
      await ctoPage.goto(INTEGRATIONS_PAGE);
      await expect(ctoPage.getByRole("heading", { level: 2, name: "GitHub repositories" })).toBeVisible();
      await expect(ctoPage.getByRole("heading", { level: 2, name: "Access tokens" })).toHaveCount(0);
      await expect(ctoPage.locator("main")).toContainText(engineeringRepo);
      await expect(ctoPage.locator("main")).not.toContainText(deliveryRepo);
      expect(ctoTokenReqs).toEqual([]);
      expect(ctoErrors).toEqual([]);
    } finally {
      await ctoContext.close();
    }
  } finally {
    for (const item of created) {
      await revokeMappingApi(owner, item.id, item.version);
    }
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("real API: Staff has no Settings entry and gets neutral ShellNotFound with zero integration requests", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const integrationReqs: string[] = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/v1/integrations/")) integrationReqs.push(req.url());
  });
  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app");
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);

  await page.goto(INTEGRATIONS_PAGE);
  const notFound = page.locator("main[data-shell-state=not-found]");
  await expect(notFound).toHaveText("This page is not available.");
  await expect(page.getByRole("banner").locator("[data-slot=shell-title]")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0);
  expect(integrationReqs).toEqual([]);
  await captureState(page, "staff-denied");

  await page.setViewportSize(MOBILE);
  await page.goto("/app/more");
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
  expect(integrationReqs).toEqual([]);
  expect(errors).toEqual([]);
});

test("mocked stress and event labels: long names, expired/revoked rows, unknown events and RepoFullName wrapping", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await installIntegrationsMocks(page);
  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto(INTEGRATIONS_PAGE);

  expect(STRESS_LABEL_80).toHaveLength(80);
  await expect(page.locator("main")).toContainText(STRESS_LABEL_80);
  await expect(page.locator("main")).toContainText("No verified deliveries yet");
  await expect(page.locator("main")).toContainText("Pull request · Attached");
  await expect(page.locator("main")).toContainText("Check run · Ignored");
  await expect(page.locator("main")).not.toContainText("pull_request");
  await expect(page.locator("main")).not.toContainText("check_run");
  await expect(page.locator("main")).toContainText("Replaced after laptop rotation.");
  await expect(page.locator("main")).toContainText("Repository archived on GitHub.");
  await expect(page.locator("main")).not.toContainText(/Connected/i);
  await expect(page.locator("[data-token-status=expired]")).toContainText("Expired");
  await expect(page.locator("[data-token-status=revoked]")).toContainText("Revoked");
  await expect(page.locator("[data-mapping-status=revoked]")).toContainText("Revoked");

  // I11: active rows render before expired and revoked rows even when fixtures put inactive rows first.
  const tokenOrder = await page
    .locator("[data-slot=tokens-section] tbody tr [data-token-status]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-token-status")));
  expect(tokenOrder).toEqual(["active", "active", "expired", "revoked"]);
  const mappingOrder = await page
    .locator("[data-slot=github-mappings-section] tbody tr [data-mapping-status]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-mapping-status")));
  expect(mappingOrder).toEqual(["active", "active", "revoked"]);

  // I5: Active status dot uses the exact same tone in both tables.
  await expect(
    page.locator("[data-slot=tokens-section] [data-token-status=active] [data-slot=status-dot]").first(),
  ).toHaveAttribute("data-tone", "info");
  await expect(
    page.locator("[data-slot=github-mappings-section] [data-mapping-status=active] [data-slot=status-dot]").first(),
  ).toHaveAttribute("data-tone", "info");

  // I4: time and "WIB" stay together on one line at 1366px inside token table.
  const wibLineCounts = await page
    .locator("[data-slot=tokens-section] tbody time span.whitespace-nowrap")
    .evaluateAll((spans) =>
      spans.map((span) => {
        const range = document.createRange();
        range.selectNodeContents(span);
        return range.getClientRects().length;
      }),
    );
  expect(wibLineCounts.length).toBeGreaterThan(0);
  expect(wibLineCounts.every((count) => count === 1), `WIB wrapped: ${JSON.stringify(wibLineCounts)}`).toBe(true);

  // Plain text + `<wbr>` keeps exact accessible name with zero space inside `owner/repo`.
  const repoCell = page.getByRole("cell", { name: "dotteam-ops/dotteam-platform", exact: true });
  await expect(repoCell).toBeVisible();
  const repoCode = repoCell.locator("code");
  await expect(repoCode.locator("wbr")).toHaveCount(1);
  const repoLineRects = await repoCode.evaluate((code) => {
    const wbr = code.querySelector("wbr");
    const repoText = wbr?.nextSibling;
    if (!repoText || repoText.nodeType !== Node.TEXT_NODE) return -1;
    const range = document.createRange();
    range.selectNodeContents(repoText);
    return range.getClientRects().length;
  });
  expect(repoLineRects, "dotteam-platform after <wbr> must stay on one line at 1366px").toBe(1);

  // D7: zero horizontal overflow at 1024 px as well as 1366 px after merging Status & Actions.
  await page.setViewportSize({ width: 1024, height: 768 });
  await settle(page);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    "owner-populated 1024px horizontal overflow",
  ).toBe(0);

  // The status text and the row actions never paint over each other, at any desktop table width.
  const rowsWithActions = page.locator("main tbody tr").filter({ has: page.getByRole("button") });
  expect(await rowsWithActions.count()).toBeGreaterThan(2);
  for (const width of [1024, 1064, 1152, 1200, 1264, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    await settle(page);
    const overlaps = await rowsWithActions.evaluateAll((rows) =>
      rows.flatMap((row) => {
        const cell = row.lastElementChild!;
        const buttons = [...cell.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        const found: string[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.parentElement?.closest("button")) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const text of range.getClientRects()) {
            if (buttons.some((b) => text.left < b.right && b.left < text.right && text.top < b.bottom && b.top < text.bottom)) {
              found.push(node.textContent ?? "");
            }
          }
        }
        return found;
      }),
    );
    expect(overlaps, `status text under a button at ${width}px`).toEqual([]);
  }

  await captureState(page, "owner-populated");

  // I10: mobile stacked cards say "Last verified delivery" like the desktop table.
  await page.setViewportSize(MOBILE);
  await expect(page.locator("[data-slot=github-mappings-section] dt").filter({ hasText: "Last verified delivery" })).toHaveCount(3);

  // Known non-configured event ("push" -> "Push") and unknown event keeps raw name.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await installIntegrationsMocks(page, {
    tokens: emptyTokensFixture().items,
    mappings: [
      makeMappingRow({
        id: "map-push-1",
        repoFullName: "dotteam-ops/push-service",
        lastDelivery: { event: "push", outcome: "ignored", receivedAt: "2026-12-26T09:15:00Z" },
      }),
      makeMappingRow({
        id: "map-unknown-2",
        repoFullName: "dotteam-ops/custom-service",
        lastDelivery: { event: "custom_deploy_hook", outcome: "ignored", receivedAt: "2026-12-26T09:16:00Z" },
      }),
    ],
  });
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.locator("main")).toContainText("Push · Ignored");
  await expect(page.locator("main")).toContainText("custom_deploy_hook · Ignored");
  expect(errors).toEqual([]);
});

test("mocked 409 conflict reloads (token and mapping assert expectedVersion 2 and new Idempotency-Key) and close refreshes", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  let tokenRevokeCalls = 0;
  let mappingRevokeCalls = 0;
  const tokenRevokeAttempts: { expectedVersion: number; key: string | undefined }[] = [];
  const mappingRevokeAttempts: { expectedVersion: number; key: string | undefined }[] = [];
  let tokenGetCount = 0;
  let mappingGetCount = 0;

  const mock = await installIntegrationsMocks(page, {
    onTokensGet: async (route) => {
      tokenGetCount += 1;
      return fulfillJson(route, 200, { ok: true, items: mock.tokens, nextCursor: null });
    },
    onMappingsGet: async (route) => {
      mappingGetCount += 1;
      return fulfillJson(route, 200, { ok: true, items: mock.mappings, nextCursor: null });
    },
    onTokenRevoke: async (route, tokenId) => {
      tokenRevokeCalls += 1;
      const body = JSON.parse(route.request().postData() ?? "{}") as { expectedVersion: number };
      tokenRevokeAttempts.push({
        expectedVersion: body.expectedVersion,
        key: route.request().headers()["idempotency-key"],
      });
      if (tokenRevokeCalls === 1) {
        mock.tokens = mock.tokens.map((item) => (item.id === tokenId ? { ...item, version: 2 } : item));
        return fulfillApiError(
          route,
          409,
          "VERSION_CONFLICT",
          "This record changed since it was loaded. Reload it and try again.",
        );
      }
      return fulfillApiError(route, 404, "NOT_FOUND", "The requested resource was not found.");
    },
    onMappingRevoke: async (route, mappingId) => {
      mappingRevokeCalls += 1;
      const body = JSON.parse(route.request().postData() ?? "{}") as { expectedVersion: number };
      mappingRevokeAttempts.push({
        expectedVersion: body.expectedVersion,
        key: route.request().headers()["idempotency-key"],
      });
      if (mappingRevokeCalls === 1) {
        mock.mappings = mock.mappings.map((item) => (item.id === mappingId ? { ...item, version: 2 } : item));
        return fulfillApiError(
          route,
          409,
          "VERSION_CONFLICT",
          "This record changed since it was loaded. Reload it and try again.",
        );
      }
      return fulfillApiError(route, 404, "NOT_FOUND", "The requested resource was not found.");
    },
  });

  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto(INTEGRATIONS_PAGE);

  // Token revoke: 409 conflict reload -> asserts expectedVersion 2 and new Idempotency-Key -> 404 close refreshes list.
  await page.getByRole("button", { name: "Revoke Delivery CLI workstation" }).click();
  const revokeTokenDialog = page.locator("[data-integration-dialog=revoke-token]");
  await revokeTokenDialog.getByLabel("Reason (required)").fill("Laptop lost");
  await revokeTokenDialog.getByRole("button", { name: "Revoke token" }).click();
  await expect(revokeTokenDialog).toContainText("Token changed");
  await captureState(page, "revoke-conflict-dialog");
  await page.setViewportSize(DESKTOP);
  await revokeTokenDialog.getByRole("button", { name: "Reload token" }).click();
  await expect(revokeTokenDialog.getByRole("button", { name: "Revoke token" })).toBeEnabled();
  await revokeTokenDialog.getByRole("button", { name: "Revoke token" }).click();
  await expect(revokeTokenDialog).toContainText("This token is no longer available.");
  expect(tokenRevokeAttempts).toHaveLength(2);
  expect(tokenRevokeAttempts[0]!.expectedVersion).toBe(1);
  expect(tokenRevokeAttempts[1]!.expectedVersion).toBe(2);
  expect(tokenRevokeAttempts[0]!.key).toBeTruthy();
  expect(tokenRevokeAttempts[1]!.key).toBeTruthy();
  expect(tokenRevokeAttempts[1]!.key).not.toBe(tokenRevokeAttempts[0]!.key);
  const tokenGetsBeforeClose = tokenGetCount;
  await revokeTokenDialog.locator("form").getByRole("button", { name: "Close" }).click();
  await expect(revokeTokenDialog).toHaveCount(0);
  await expect.poll(() => tokenGetCount).toBeGreaterThan(tokenGetsBeforeClose);

  // Mapping revoke: 409 conflict reload -> asserts expectedVersion 2 and new Idempotency-Key -> 404 close refreshes list.
  await page.getByRole("button", { name: "Revoke dotteam-ops/dotteam-platform" }).click();
  const revokeMapDialog = page.locator("[data-integration-dialog=revoke-mapping]");
  await revokeMapDialog.getByRole("button", { name: "Revoke mapping" }).click();
  await expect(revokeMapDialog).toContainText("Mapping changed");
  await revokeMapDialog.getByRole("button", { name: "Reload mapping" }).click();
  await expect(revokeMapDialog.getByRole("button", { name: "Revoke mapping" })).toBeEnabled();
  await revokeMapDialog.getByRole("button", { name: "Revoke mapping" }).click();
  await expect(revokeMapDialog).toContainText("This repository mapping is no longer available.");
  expect(mappingRevokeAttempts).toHaveLength(2);
  expect(mappingRevokeAttempts[0]!.expectedVersion).toBe(1);
  expect(mappingRevokeAttempts[1]!.expectedVersion).toBe(2);
  expect(mappingRevokeAttempts[0]!.key).toBeTruthy();
  expect(mappingRevokeAttempts[1]!.key).toBeTruthy();
  expect(mappingRevokeAttempts[1]!.key).not.toBe(mappingRevokeAttempts[0]!.key);
  const mapGetsBeforeClose = mappingGetCount;
  await revokeMapDialog.locator("form").getByRole("button", { name: "Close" }).click();
  await expect(revokeMapDialog).toHaveCount(0);
  await expect.poll(() => mappingGetCount).toBeGreaterThan(mapGetsBeforeClose);

  expect(errors).toEqual([]);
});

test("mocked C3 failed refetch after 201 shows stale-list alert with Retry and C2 503 neutral webhook copy", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const errors = collectUnexpectedPageErrors(page);
  let failTokenRefetch = false;
  let failMappingRefetch = false;
  const mock = await installIntegrationsMocks(page, {
    onTokensGet: async (route) => {
      if (failTokenRefetch) {
        return fulfillApiError(route, 503, "TEMPORARILY_UNAVAILABLE", GENERIC_UNAVAILABLE_MESSAGE);
      }
      return fulfillJson(route, 200, { ok: true, items: mock.tokens, nextCursor: null });
    },
    onMappingsGet: async (route) => {
      if (failMappingRefetch) {
        return fulfillApiError(route, 503, "TEMPORARILY_UNAVAILABLE", GENERIC_UNAVAILABLE_MESSAGE);
      }
      return fulfillJson(route, 200, { ok: true, items: mock.mappings, nextCursor: null });
    },
    onMappingCreate: async (route) =>
      fulfillApiError(route, 503, "TEMPORARILY_UNAVAILABLE", GENERIC_UNAVAILABLE_MESSAGE),
    onRevealSecret: async (route) =>
      fulfillApiError(route, 503, "TEMPORARILY_UNAVAILABLE", GENERIC_UNAVAILABLE_MESSAGE),
  });

  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.getByText("Delivery CLI workstation")).toBeVisible();

  // C3: failed refetch after token 201 shows visible stale-list alert with Retry.
  failTokenRefetch = true;
  await page.getByRole("button", { name: "Create token" }).click();
  const createDialog = page.locator("[data-integration-dialog=create-token]");
  await createDialog.getByRole("combobox", { name: "Member" }).click();
  await page.getByRole("option", { name: "Dara Delivery Director" }).click();
  await createDialog.getByLabel("Label").fill("Refetch fail check");
  await createDialog.getByRole("radio", { name: /^CLI\b/ }).first().check();
  await createDialog.getByRole("checkbox", { name: /projects:read/ }).check();
  await createDialog.getByRole("button", { name: "Create token" }).click();
  await expect(createDialog.getByRole("button", { name: "Copy token" })).toBeVisible();
  await createDialog.getByRole("button", { name: "Done" }).click();

  const tokenStaleAlert = page.locator("[data-slot=tokens-section] [data-slot=stale-list-alert]");
  await expect(tokenStaleAlert).toContainText("This list may be out of date.", { timeout: 20_000 });
  await expect(tokenStaleAlert).not.toContainText(/connection/i);
  failTokenRefetch = false;
  await tokenStaleAlert.getByRole("button", { name: "Retry" }).click();
  await expect(tokenStaleAlert).toHaveCount(0);
  await expect(page.getByText("Refetch fail check")).toBeVisible();

  // C2: 503 with real generic envelope message shows neutral webhook copy on create and reveal.
  await page.getByRole("button", { name: "Map repository" }).click();
  const mapDialog = page.locator("[data-integration-dialog=create-mapping]");
  await mapDialog.getByRole("textbox", { name: "Repository" }).fill("dotteam-ops/unconfigured-svc");
  await mapDialog.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("option", { name: "Shared Delivery Platform" }).first().click();
  await mapDialog.getByRole("button", { name: "Map repository" }).click();
  await expect(mapDialog).toContainText(
    "Webhooks are temporarily unavailable. If this continues, check the server webhook secret.",
  );
  await mapDialog.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Reveal secret for dotteam-ops/dotteam-platform" }).click();
  const revealDialog = page.locator("[data-integration-dialog=reveal-secret]");
  await revealDialog.getByRole("button", { name: "Reveal secret" }).click();
  await expect(revealDialog).toContainText(
    "Webhooks are temporarily unavailable. If this continues, check the server webhook secret.",
  );
  await revealDialog.getByRole("button", { name: "Cancel" }).click();

  // C3: mapping list stale alert on failed refetch.
  failMappingRefetch = true;
  await page.getByRole("button", { name: "Revoke dotteam-ops/dotteam-platform" }).click();
  const revokeMap = page.locator("[data-integration-dialog=revoke-mapping]");
  await revokeMap.getByRole("button", { name: "Revoke mapping" }).click();
  const mapStaleAlert = page.locator("[data-slot=github-mappings-section] [data-slot=stale-list-alert]");
  await expect(mapStaleAlert).toContainText("This list may be out of date.", { timeout: 20_000 });
  failMappingRefetch = false;
  await mapStaleAlert.getByRole("button", { name: "Retry" }).click();
  await expect(mapStaleAlert).toHaveCount(0);

  expect(errors).toEqual([]);
});

test("mocked double submission sends only one POST for token and mapping create", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  let tokenPosts = 0;
  let mappingPosts = 0;
  let releaseTokenPost!: () => void;
  let releaseMappingPost!: () => void;
  const holdToken = new Promise<void>((resolve) => (releaseTokenPost = resolve));
  const holdMapping = new Promise<void>((resolve) => (releaseMappingPost = resolve));
  const mock = await installIntegrationsMocks(page, {
    onTokenCreate: async (route) => {
      tokenPosts += 1;
      await holdToken;
      return fulfillJson(route, 201, {
        ok: true,
        personalAccessToken: mock.tokens[2]!,
        token: syntheticPlaintextToken("D"),
        mutationId: "mut-double-tok",
      });
    },
    onMappingCreate: async (route) => {
      mappingPosts += 1;
      await holdMapping;
      return fulfillJson(route, 201, {
        ok: true,
        mapping: mock.mappings[1]!,
        webhookUrl: `${E2E_ORIGIN}/api/webhooks/github/map-double`,
        webhookSecret: syntheticWebhookSecret("double"),
        mutationId: "mut-double-map",
      });
    },
  });

  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto(INTEGRATIONS_PAGE);

  // Token create double submission.
  await page.getByRole("button", { name: "Create token" }).click();
  const tokDialog = page.locator("[data-integration-dialog=create-token]");
  await tokDialog.getByRole("combobox", { name: "Member" }).click();
  await page.getByRole("option", { name: "Dara Delivery Director" }).click();
  await tokDialog.getByLabel("Label").fill("Double submit token");
  await tokDialog.getByRole("radio", { name: /^CLI\b/ }).first().check();
  await tokDialog.getByRole("checkbox", { name: /projects:read/ }).check();
  const tokForm = tokDialog.locator("form");
  await tokDialog.getByRole("button", { name: "Create token" }).click();
  await expect(tokDialog.getByRole("button", { name: "Creating…" })).toBeDisabled();
  await tokForm.evaluate((form) => (form as HTMLFormElement).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await expect.poll(() => tokenPosts).toBe(1);
  releaseTokenPost();
  await expect(tokDialog.getByRole("button", { name: "Copy token" })).toBeVisible();
  expect(tokenPosts).toBe(1);
  await tokDialog.getByRole("button", { name: "Done" }).click();

  // Mapping create double submission.
  await page.getByRole("button", { name: "Map repository" }).click();
  const mapDialog = page.locator("[data-integration-dialog=create-mapping]");
  await mapDialog.getByRole("textbox", { name: "Repository" }).fill("dotteam-ops/double-submit");
  await mapDialog.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("option", { name: "Shared Delivery Platform" }).first().click();
  const mapForm = mapDialog.locator("form");
  await mapDialog.getByRole("button", { name: "Map repository" }).click();
  await expect(mapDialog.getByRole("button", { name: "Mapping…" })).toBeDisabled();
  await mapForm.evaluate((form) => (form as HTMLFormElement).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await expect.poll(() => mappingPosts).toBe(1);
  releaseMappingPost();
  await expect(mapDialog.getByRole("button", { name: "Copy URL" })).toBeVisible();
  expect(mappingPosts).toBe(1);
  await mapDialog.getByRole("button", { name: "Done" }).click();

  expect(errors).toEqual([]);
});

test("mocked C4 offline browser (setOffline): command fails immediately with zero replay on reconnect, and first load leaves skeleton", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  let revokeCallsAfterReconnect = 0;
  let trackingReconnect = false;
  let simulatedOffline = false;
  await installIntegrationsMocks(page, {
    onTokenRevoke: async (route) => {
      if (trackingReconnect) revokeCallsAfterReconnect += 1;
      if (simulatedOffline) return route.abort("internetdisconnected");
      return fulfillApiError(route, 503, "TEMPORARILY_UNAVAILABLE", GENERIC_UNAVAILABLE_MESSAGE);
    },
    onMappingRevoke: async (route) => {
      if (trackingReconnect) revokeCallsAfterReconnect += 1;
      if (simulatedOffline) return route.abort("internetdisconnected");
      return fulfillApiError(route, 503, "TEMPORARILY_UNAVAILABLE", GENERIC_UNAVAILABLE_MESSAGE);
    },
  });

  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.getByText("Delivery CLI workstation")).toBeVisible();

  // Command failure while browser reports offline: never hangs on "Revoking…" and never replays on reconnect.
  try {
    simulatedOffline = true;
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "Revoke Delivery CLI workstation" }).click();
    const revokeTok = page.locator("[data-integration-dialog=revoke-token]");
    await revokeTok.getByLabel("Reason (required)").fill("Offline check");
    await revokeTok.getByRole("button", { name: "Revoke token" }).click();
    await expect(revokeTok).toContainText("You appear to be offline.", { timeout: 5_000 });
    await expect(revokeTok.getByRole("button", { name: "Revoke token" })).toBeEnabled();
    await revokeTok.getByRole("button", { name: "Cancel" }).click();

    await page.getByRole("button", { name: "Revoke dotteam-ops/dotteam-platform" }).click();
    const revokeMap = page.locator("[data-integration-dialog=revoke-mapping]");
    await revokeMap.getByRole("button", { name: "Revoke mapping" }).click();
    await expect(revokeMap).toContainText("You appear to be offline.", { timeout: 5_000 });
    await expect(revokeMap.getByRole("button", { name: "Revoke mapping" })).toBeEnabled();
    await revokeMap.getByRole("button", { name: "Cancel" }).click();

    trackingReconnect = true;
    simulatedOffline = false;
    await page.context().setOffline(false);
    await page.waitForTimeout(500);
    expect(revokeCallsAfterReconnect).toBe(0);

    // First load while offline leaves skeleton immediately and shows Retry.
    // Hold the initial list fetches so the lazy Integrations route chunk loads
    // into memory while both queries remain pending (no cached data), then
    // navigate away to Members (cancelling them cleanly), go offline, and
    // navigate back to Integrations client-side.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    let releaseHold!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    await installIntegrationsMocks(page, {
      onTokensGet: async (route) => {
        await held;
        await route.abort("failed").catch(() => undefined);
      },
      onMappingsGet: async (route) => {
        await held;
        await route.abort("failed").catch(() => undefined);
      },
    });
    await page.goto(INTEGRATIONS_PAGE);
    await expect(page.locator("[data-slot=tokens-section] [data-status=loading]")).toBeVisible();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Members" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Members" })).toBeVisible();
    releaseHold();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.context().setOffline(true);
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Integrations" }).click();
    await expect(page.locator("[data-slot=tokens-section] [data-status=error]")).toContainText("offline", {
      timeout: 5_000,
    });
    await expect(page.locator("[data-slot=github-mappings-section] [data-status=error]")).toContainText("offline", {
      timeout: 5_000,
    });
    await installIntegrationsMocks(page);
    await page.context().setOffline(false);
    await page.locator("[data-slot=tokens-section] [data-status=error]").getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("Delivery CLI workstation")).toBeVisible();
  } finally {
    await page.context().setOffline(false);
  }

  const unexpected = errors.filter(
    (line) =>
      !line.includes("net::ERR_INTERNET_DISCONNECTED") &&
      !line.includes("net::ERR_FAILED") &&
      !line.includes("net::ERR_ABORTED"),
  );
  expect(unexpected).toEqual([]);
});

test("mocked empty, slow loading, 5xx non-connection error, offline abort and mid-session 403", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);

  // Empty
  await installIntegrationsMocks(page, {
    tokens: emptyTokensFixture().items,
    mappings: emptyMappingsFixture().items,
  });
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.getByText("No access tokens yet")).toBeVisible();
  await expect(page.getByText("No GitHub repositories mapped")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/candidate evidence/i);
  await expect(page.locator("main")).not.toContainText(/CLI or MCP endpoint/i);
  await captureState(page, "owner-empty");

  // Slow loading
  await page.unrouteAll({ behavior: "ignoreErrors" });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await installIntegrationsMocks(page, {
    onTokensGet: async (route) => {
      await held;
      return fulfillJson(route, 200, emptyTokensFixture());
    },
    onMappingsGet: async (route) => {
      await held;
      return fulfillJson(route, 200, emptyMappingsFixture());
    },
  });
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.locator("[data-slot=tokens-section] [data-status=loading]")).toBeVisible();
  await expect(page.locator("[data-slot=github-mappings-section] [data-status=loading]")).toBeVisible();
  await captureState(page, "owner-loading");
  release();
  await expect(page.getByText("No access tokens yet")).toBeVisible();

  // 5xx error with Retry recovery (I12: does NOT blame connection)
  await page.unrouteAll({ behavior: "ignoreErrors" });
  let failFirst = true;
  await installIntegrationsMocks(page, {
    onTokensGet: async (route) => {
      if (failFirst) {
        return fulfillApiError(route, 503, "TEMPORARILY_UNAVAILABLE", GENERIC_UNAVAILABLE_MESSAGE);
      }
      return fulfillJson(route, 200, emptyTokensFixture());
    },
  });
  await page.goto(INTEGRATIONS_PAGE);
  const tokensError = page.locator("[data-slot=tokens-section] [data-status=error]");
  await expect(tokensError).toContainText("Access tokens could not be loaded.", { timeout: 20_000 });
  await expect(tokensError).not.toContainText(/connection/i);
  await captureState(page, "owner-error");
  failFirst = false;
  await tokensError.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("No access tokens yet")).toBeVisible();

  // Offline (network abort)
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await installIntegrationsMocks(page, {
    onMappingsGet: async (route) => route.abort("failed"),
  });
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.locator("[data-slot=github-mappings-section] [data-status=error]")).toContainText("offline", {
    timeout: 5_000,
  });
  await captureState(page, "owner-offline");

  // Mid-session 403 refusal hides both sections with neutral not-available
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await installIntegrationsMocks(page, {
    onTokensGet: async (route) => fulfillApiError(route, 403, "FORBIDDEN", "You do not have access to this action."),
  });
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.locator("main [data-status=not-available]")).toHaveText("This page is not available.");
  await expect(page.getByRole("heading", { level: 2, name: "GitHub repositories" })).toHaveCount(0);
  await captureState(page, "owner-forbidden");

  const unexpected = errors.filter(
    (line) => line !== `requestfailed: ${E2E_ORIGIN}/api/v1/integrations/github-mappings net::ERR_FAILED`,
  );
  expect(unexpected).toEqual([]);
});

test("mocked D2 offline picker, D3 delayed focus safety, D4 close refresh on lost revoke answer, and D1 mapping invalid focus", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  let membersOffline = true;
  let releaseMembers!: () => void;
  let holdMembers = false;
  let membersGate = Promise.resolve();
  let tokenListGets = 0;
  let mappingListGets = 0;
  let refuseReason = true;
  const refusedReason = (route: Route) =>
    fulfillApiError(route, 422, "VALIDATION_FAILED", "Check the marked fields.", {
      fieldErrors: { reason: ["Use another reason."] },
    });

  await installIntegrationsMocks(page, {
    onTokensGet: async (route) => {
      tokenListGets += 1;
      return fulfillJson(route, 200, populatedTokensFixture());
    },
    onMappingsGet: async (route) => {
      mappingListGets += 1;
      return fulfillJson(route, 200, populatedMappingsFixture());
    },
    onTokenRevoke: async (route) => (refuseReason ? refusedReason(route) : route.abort("failed")),
    onMappingRevoke: async (route) => (refuseReason ? refusedReason(route) : route.abort("failed")),
  });
  await page.route(`${E2E_ORIGIN}/api/v1/members*`, async (route) => {
    if (membersOffline) return route.abort("internetdisconnected");
    if (holdMembers) await membersGate;
    return route.continue();
  });

  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.getByText("Delivery CLI workstation")).toBeVisible();

  // D2: Offline Member picker with no cache leaves skeleton and shows Retry.
  try {
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "Create token" }).click();
    const tokDialog = page.locator("[data-integration-dialog=create-token]");
    await expect(tokDialog).toContainText("Active members could not be loaded.", { timeout: 5_000 });
    await expect(tokDialog).toContainText("You appear to be offline.");
    await shot(page, "offline-picker-1366");
    await page.setViewportSize(MOBILE);
    await shot(page, "offline-picker-390");
    await page.setViewportSize(DESKTOP);

    membersOffline = false;
    await page.context().setOffline(false);
    await tokDialog.getByRole("button", { name: "Retry" }).click();
    await expect(tokDialog.getByRole("combobox", { name: "Member" })).toBeVisible();
    await tokDialog.getByRole("button", { name: "Cancel" }).click();

    // A list that was read once stays usable when its refresh fails.
    membersOffline = true;
    const failedRefresh = page.waitForEvent("requestfailed", (request) => request.url().includes("/api/v1/members"));
    await page.getByRole("button", { name: "Create token" }).click();
    await failedRefresh;
    await settle(page);
    await tokDialog.getByRole("combobox", { name: "Member" }).click();
    await page.getByRole("option", { name: "Dara Delivery Director" }).click();
    await expect(tokDialog).not.toContainText("Active members could not be loaded.");
    await tokDialog.getByRole("button", { name: "Cancel" }).click();
    membersOffline = false;
  } finally {
    await page.context().setOffline(false);
  }

  // D3: Delayed member load does not steal focus from a field the user is already editing.
  await page.goto(INTEGRATIONS_PAGE);
  await expect(page.getByText("Delivery CLI workstation")).toBeVisible();
  holdMembers = true;
  membersGate = new Promise<void>((resolve) => {
    releaseMembers = resolve;
  });
  await page.getByRole("button", { name: "Create token" }).click();
  const tokDialog2 = page.locator("[data-integration-dialog=create-token]");
  const expiry = tokDialog2.getByLabel("Expires after (days)");
  await expiry.click();
  await expiry.fill("4");
  releaseMembers();
  await expect(tokDialog2.getByRole("combobox", { name: "Member" })).toBeVisible();
  await page.keyboard.type("5");
  await expect(expiry).toBeFocused();
  await expect(expiry).toHaveValue("45");
  await tokDialog2.getByRole("button", { name: "Cancel" }).click();

  // D1 on Map repository: failed submit keeps outer dialog scrollTop 0 and focuses Repository.
  await page.getByRole("button", { name: "Map repository" }).click();
  const mapDialog = page.locator("[data-integration-dialog=create-mapping]");
  await expect(mapDialog).toContainText("Its pull requests and checks arrive as suggested evidence");
  await mapDialog.getByRole("button", { name: "Map repository" }).click();
  await expect(mapDialog.getByRole("textbox", { name: "Repository" })).toBeFocused();
  expect(await mapDialog.evaluate((node) => node.scrollTop)).toBe(0);
  await mapDialog.getByRole("button", { name: "Cancel" }).click();

  // D4: Revoke whose answer was lost (status 0) refreshes the list on dialog close (tokens & mappings).
  const beforeTokenGets = tokenListGets;
  await page.getByRole("button", { name: "Revoke Delivery CLI workstation" }).click();
  const revokeTok = page.locator("[data-integration-dialog=revoke-token]");
  await revokeTok.getByLabel("Reason (required)").fill("Lost response check");
  // A reason the server refuses is marked and gets the focus, for tokens and mappings.
  await revokeTok.getByRole("button", { name: "Revoke token" }).click();
  await expect(revokeTok).toContainText("Use another reason.");
  await expect(revokeTok.getByLabel("Reason (required)")).toBeFocused();
  refuseReason = false;
  await revokeTok.getByRole("button", { name: "Revoke token" }).click();
  await expect(revokeTok).toContainText("You appear to be offline.");
  await revokeTok.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => tokenListGets).toBeGreaterThan(beforeTokenGets);

  const beforeMappingGets = mappingListGets;
  await page.getByRole("button", { name: "Revoke dotteam-ops/dotteam-platform" }).click();
  const revokeMap = page.locator("[data-integration-dialog=revoke-mapping]");
  refuseReason = true;
  await revokeMap.getByRole("button", { name: "Revoke mapping" }).click();
  await expect(revokeMap).toContainText("Use another reason.");
  await expect(revokeMap.getByLabel("Reason (optional)")).toBeFocused();
  refuseReason = false;
  await revokeMap.getByRole("button", { name: "Revoke mapping" }).click();
  await expect(revokeMap).toContainText("You appear to be offline.");
  await revokeMap.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => mappingListGets).toBeGreaterThan(beforeMappingGets);

  const unexpected = errors.filter(
    (line) => !line.includes("net::ERR_INTERNET_DISCONNECTED") && !line.includes("net::ERR_FAILED"),
  );
  expect(unexpected).toEqual([]);
});
