import { createHmac, randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { activityListResponseSchema } from "@dotteam/shared/contracts/activity";
import { githubWebhookResponseSchema } from "@dotteam/shared/contracts/github-evidence";
import {
  createGithubMappingResponseSchema,
  createPersonalAccessTokenResponseSchema,
} from "@dotteam/shared/contracts/integrations";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, request as playwrightRequest, test, type APIRequestContext, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import {
  ACTIVITY_API,
  activityPageFixture,
  changeMe,
  edgeActivityItemsFixture,
  fulfillActivityError,
  fulfillActivityPage,
  insertAuditEvent,
  insertOldTaskEvent,
  makeActivityItem,
  STRESS_HTML_AND_URL,
  STRESS_LONG_ACTOR,
  STRESS_LONG_VALUE_450,
} from "./activity-fixtures";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  openPersonaApi,
  OWNER_PERSONA,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { transitionTask } from "./task-detail-fixture";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-131 / TASK-131-B (`ui.activity-log`, `ui.settings-nav`): Settings > Activity.
// Tests 1–3 run against the real local Worker, creating real audit events
// across Web (session), CLI (Bearer PAT on REST), MCP (Bearer PAT on /mcp
// pinned to 2026-07-28), and GitHub (HMAC-SHA256 signed pull_request webhook).
// Test 4 mocks only states the real server cannot produce on demand.

const ACTIVITY_PAGE = "/app/settings/activity";
const TOKENS_API = "/api/v1/integrations/tokens";
const MAPPINGS_API = "/api/v1/integrations/github-mappings";
const GATE_GROUP = "activity-log";
const SHOTS_DIR = process.env.ACTIVITY_SHOTS_DIR;
const MCP_REVISION = "2026-07-28";

const MOBILE = { width: 390, height: 844 } as const;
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

function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

async function signIn(page: Page, persona: Persona): Promise<void> {
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
}

async function findProjectId(api: APIRequestContext, name: string): Promise<string> {
  const res = await api.get(`/api/v1/projects?limit=50&q=${encodeURIComponent(name)}`);
  expect(res.status(), `lookup project ${name}`).toBe(200);
  const body = (await res.json()) as { items: { id: string; name: string }[] };
  const found = body.items.find((item) => item.name === name);
  expect(found, `seeded project ${name} exists`).toBeDefined();
  return found!.id;
}

async function getOwnerUserId(api: APIRequestContext): Promise<string> {
  const res = await api.get("/api/v1/me");
  expect(res.status(), "GET /api/v1/me").toBe(200);
  const body = (await res.json()) as { user: { id: string } };
  return body.user.id;
}

async function createTaskSession(
  api: APIRequestContext,
  projectId: string,
  data: { title: string; description?: string },
): Promise<string> {
  const res = await api.post(`/api/v1/projects/${encodeURIComponent(projectId)}/tasks`, {
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-act-task:${randomUUID()}` },
    data: { ...data, priority: 1 },
  });
  expect(res.status(), `create task ${data.title}`).toBe(201);
  const body = (await res.json()) as { task: { id: string } };
  return body.task.id;
}

async function createPatApi(
  api: APIRequestContext,
  userId: string,
  label: string,
): Promise<{ id: string; version: number; token: string; tokenPrefix: string }> {
  const res = await api.post(TOKENS_API, {
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-act-pat:${randomUUID()}` },
    data: {
      userId,
      label,
      transportScope: "both",
      scopes: ["projects:read", "tasks:read", "tasks:write", "updates:read", "updates:write"],
      expiresInDays: 30,
    },
  });
  expect(res.status(), `create PAT: ${await res.text()}`).toBe(201);
  const parsed = createPersonalAccessTokenResponseSchema.parse(await res.json());
  return {
    id: parsed.personalAccessToken.id,
    version: parsed.personalAccessToken.version,
    token: parsed.token,
    tokenPrefix: parsed.personalAccessToken.tokenPrefix,
  };
}

async function revokePatApi(api: APIRequestContext, tokenId: string, version: number): Promise<void> {
  const res = await api.post(`${TOKENS_API}/${encodeURIComponent(tokenId)}/revoke`, {
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-act-pat-rev:${randomUUID()}` },
    data: { expectedVersion: version, reason: "E2E activity cleanup." },
  });
  expect([200, 422]).toContain(res.status());
}

async function createMappingApi(
  api: APIRequestContext,
  projectId: string,
  repoFullName: string,
): Promise<{ id: string; version: number; webhookUrl: string; webhookSecret: string }> {
  const res = await api.post(MAPPINGS_API, {
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-act-map:${randomUUID()}` },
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
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-act-map-rev:${randomUUID()}` },
    data: { expectedVersion: version, reason: "E2E activity cleanup." },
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

async function shot(page: Page, name: string, fullPage = true): Promise<void> {
  if (!SHOTS_DIR) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await settle(page);
  await captureEvidenceScreenshot(page, path.join(SHOTS_DIR, `${name}.png`), { fullPage });
}

async function captureState(
  page: Page,
  name: string,
  options: { fullPage?: boolean; widths?: readonly { width: number; height: number }[] } = {},
): Promise<void> {
  const fullPage = options.fullPage ?? true;
  const widths = options.widths ?? ALL_WIDTHS;
  for (const viewport of widths) {
    await page.setViewportSize(viewport);
    await settle(page);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, `${name} overflow at ${viewport.width}px`).toBeLessThanOrEqual(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await shot(page, `${name}-${viewport.width}`, fullPage);
  }
}

test("real API: four transports (Web, CLI, MCP, GitHub), WIB grouping, filters, bad URLs (A1), pagination, drawer and no secret leakage", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = collectUnexpectedPageErrors(page);
  const uid = shortId();
  const repoFullName = `dotteam-ops/act-gh-${uid}`;
  const webTitle = `Web Task ${uid} https://evil.example/${uid}`;
  const privateTaskBody = `Private body ${uid}`;
  const privateImpact = `Private impact ${uid}`;
  const privateNext = `Private next ${uid}`;
  const mcpTitle = `MCP Task ${uid}`;

  const owner = await openPersonaApi(OWNER_PERSONA);
  let pat: Awaited<ReturnType<typeof createPatApi>> | null = null;
  let mapping: Awaited<ReturnType<typeof createMappingApi>> | null = null;
  let cliCtx: APIRequestContext | null = null;
  let mcpClient: Client | null = null;

  try {
    const ownerUserId = await getOwnerUserId(owner);
    const deliveryProjectId = await findProjectId(owner, "Client Portal Refresh");

    // Seed enough filler comments first so page 1 has a real nextCursor while
    // keeping all four transport events at the top of page 1.
    const fillerTaskId = await createTaskSession(owner, deliveryProjectId, { title: `Filler ${uid}` });
    for (let i = 0; i < 24; i += 1) {
      const checkRes = await owner.get(`${ACTIVITY_API}?limit=25`);
      const checkParsed = activityListResponseSchema.parse(await checkRes.json());
      if (checkParsed.nextCursor !== null) break;
      const commentRes = await owner.post(`/api/v1/tasks/${encodeURIComponent(fillerTaskId)}/comments`, {
        headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-act-fill-${i}:${randomUUID()}` },
        data: { body: `Filler note ${uid} #${i}` },
      });
      expect(commentRes.status()).toBe(201);
    }

    // 1. Web session write.
    const webTaskId = await createTaskSession(owner, deliveryProjectId, {
      title: webTitle,
      description: privateTaskBody,
    });

    // 2. Real PAT + CLI write (Bearer only, no cookies).
    pat = await createPatApi(owner, ownerUserId, `Activity PAT ${uid}`);
    cliCtx = await playwrightRequest.newContext({ baseURL: E2E_ORIGIN });
    const cliRes = await cliCtx.post(`/api/v1/tasks/${encodeURIComponent(webTaskId)}/blockers`, {
      headers: {
        Authorization: `Bearer ${pat.token}`,
        "Idempotency-Key": `e2e-act-cli:${randomUUID()}`,
      },
      data: {
        impact: privateImpact,
        nextAction: privateNext,
        followUpDate: "2027-01-15",
        critical: true,
      },
    });
    expect(cliRes.status(), "CLI blocker raise").toBe(201);

    // 3. Real MCP write (pinned 2026-07-28 revision via Streamable HTTP).
    mcpClient = new Client(
      { name: "dotteam-e2e-activity", version: "1.0.0" },
      { versionNegotiation: { mode: { pin: MCP_REVISION } } },
    );
    await mcpClient.connect(
      new StreamableHTTPClientTransport(new URL(`${E2E_ORIGIN}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${pat.token}` } },
      }),
    );
    const mcpResult = await mcpClient.callTool({
      name: "create_task",
      arguments: {
        projectId: deliveryProjectId,
        title: mcpTitle,
        idempotencyKey: `e2e-act-mcp:${randomUUID()}`,
      },
    });
    expect(mcpResult.isError, "MCP create_task succeeded").not.toBe(true);

    // 4. Real HMAC-SHA256 signed GitHub pull_request webhook delivery.
    mapping = await createMappingApi(owner, deliveryProjectId, repoFullName);
    const webhookPayload = JSON.stringify({
      action: "opened",
      number: 42,
      pull_request: {
        id: 1042,
        number: 42,
        html_url: `https://github.com/${repoFullName}/pull/42`,
        state: "open",
        title: `Wire ${webTaskId}`,
        body: `Closes ${webTaskId}`,
        merged: false,
        draft: false,
        author_association: "MEMBER",
        updated_at: utcNow(),
        user: { login: "octo-author", id: 11 },
        head: {
          ref: `feat/act-${uid}`,
          sha: "1".repeat(40),
          repo: { id: 4501, full_name: repoFullName },
        },
        base: {
          ref: "main",
          sha: "0".repeat(40),
          repo: { id: 4501, full_name: repoFullName },
        },
      },
      repository: { id: 4501, full_name: repoFullName, private: true },
      sender: { login: "octo-dev", id: 12, type: "User" },
    });
    const signature = `sha256=${createHmac("sha256", mapping.webhookSecret).update(webhookPayload).digest("hex")}`;
    const ghRes = await fetch(mapping.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "GitHub-Hookshot/synthetic",
        "X-GitHub-Event": "pull_request",
        "X-GitHub-Delivery": randomUUID(),
        "X-Hub-Signature-256": signature,
      },
      body: webhookPayload,
    });
    expect(ghRes.status, "GitHub webhook delivery").toBe(200);
    const ghBody = githubWebhookResponseSchema.parse(await ghRes.json());
    expect("outcome" in ghBody && ghBody.outcome).toBe("attached");

    // Verify API carries the 4 events and a real cursor.
    const apiPageRes = await owner.get(`${ACTIVITY_API}?limit=25`);
    expect(apiPageRes.status()).toBe(200);
    const apiPage = activityListResponseSchema.parse(await apiPageRes.json());
    expect(apiPage.nextCursor, "real nextCursor exists for Load more").not.toBeNull();
    const ghEvent = apiPage.items.find(
      (item) =>
        item.transport === "github" &&
        item.changes.some((change) => change.field === "repository" && change.value === repoFullName),
    );
    expect(ghEvent, "GitHub audit event present on page 1").toBeDefined();

    // Sign in and verify A1: invalid URL search params never crash or send 422.
    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    const badUrlReqs: string[] = [];
    const badUrlStatuses: number[] = [];
    const onReq = (req: import("@playwright/test").Request) => {
      if (new URL(req.url()).pathname === ACTIVITY_API) badUrlReqs.push(req.url());
    };
    const onRes = (res: import("@playwright/test").Response) => {
      if (new URL(res.url()).pathname === ACTIVITY_API) badUrlStatuses.push(res.status());
    };
    page.on("request", onReq);
    page.on("response", onRes);

    await page.goto(`${ACTIVITY_PAGE}?from=abc`);
    await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
    await expect(page.locator(`[data-activity-row="${ghEvent!.id}"]`)).toBeVisible();
    expect(new URL(badUrlReqs.at(-1)!).searchParams.has("from"), "invalid from=abc dropped").toBe(false);

    await page.goto(`${ACTIVITY_PAGE}?transport=ftp&resourceType=bogus`);
    await expect(page.locator(`[data-activity-row="${ghEvent!.id}"]`)).toBeVisible();
    const ftpParams = new URL(badUrlReqs.at(-1)!).searchParams;
    expect(ftpParams.has("transport"), "invalid transport=ftp dropped").toBe(false);
    expect(ftpParams.has("resourceType"), "invalid resourceType=bogus dropped").toBe(false);

    await page.goto(`${ACTIVITY_PAGE}?from=2026-12-20&to=2026-12-10`);
    await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
    await expect.poll(() => badUrlStatuses.length).toBeGreaterThanOrEqual(3);
    expect(new URL(badUrlReqs.at(-1)!).searchParams.has("to"), "inverted to dropped").toBe(false);
    expect(badUrlStatuses.every((status) => status === 200), `bad URL statuses: ${badUrlStatuses.join(",")}`).toBe(
      true,
    );
    page.off("request", onReq);
    page.off("response", onRes);

    await page.goto(ACTIVITY_PAGE);

    const settingsNav = page.getByRole("navigation", { name: "Settings sections" });
    await expect(settingsNav.getByRole("link")).toHaveText([
      "Members",
      "Teams",
      "Integrations",
      "Activity",
    ]);
    await expect(settingsNav.getByRole("link", { name: "Activity" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
    await expect(page.locator("main")).toContainText("Organization activity across Web, CLI, MCP, and GitHub.");
    await expect(page.getByRole("heading", { level: 2 }).first()).toContainText("WIB");

    const ghRow = page.locator(`[data-activity-row="${ghEvent!.id}"]`);
    const cliRow = page.locator('[data-activity-transport="cli"]').filter({ hasText: "raised a blocker on" }).first();
    const mcpRow = page.locator('[data-activity-transport="mcp"]').filter({ hasText: mcpTitle }).first();
    const webRow = page.locator('[data-activity-transport="web"]').filter({ hasText: `Web Task ${uid}` }).first();

    await expect(ghRow).toBeVisible();
    await expect(ghRow).toContainText("attached GitHub evidence");
    await expect(ghRow.locator('[data-transport="github"]')).toContainText("GitHub");
    await expect(cliRow).toBeVisible();
    await expect(cliRow.locator('[data-transport="cli"]')).toContainText("CLI");
    await expect(mcpRow).toBeVisible();
    await expect(mcpRow).toContainText("created task");
    await expect(mcpRow.locator('[data-transport="mcp"]')).toContainText("MCP");
    await expect(webRow).toBeVisible();
    await expect(webRow.locator('[data-transport="web"]')).toContainText("Web");

    // V11: WIB in day heading only, never in row <time>.
    const rowTimes = await page.locator("[data-activity-row] time").allInnerTexts();
    expect(rowTimes.length).toBeGreaterThan(0);
    for (const timeText of rowTimes) {
      expect(timeText, `row time "${timeText}"`).toMatch(/^\d{2}:\d{2}$/);
    }

    // V10: All desktop filter controls share one height.
    const filterGroup = page.getByRole("group", { name: "Filter activity" });
    const controlHeights = await Promise.all([
      filterGroup.getByRole("button", { name: /^Source:/ }).boundingBox(),
      filterGroup.getByRole("button", { name: /^Record type:/ }).boundingBox(),
      page.getByLabel("From date (WIB)").boundingBox(),
      page.getByLabel("To date (WIB)").boundingBox(),
    ]);
    const heights = controlHeights.map((box) => box!.height);
    expect(Math.max(...heights) - Math.min(...heights), `filter heights: ${heights.join(",")}`).toBeLessThanOrEqual(
      1,
    );

    // No technical IDs, secrets, hashes, or private text anywhere in the DOM.
    const mainText = await page.locator("main").innerText();
    const mainHtml = await page.locator("main").innerHTML();
    for (const forbidden of [
      ghEvent!.mutationId,
      pat.token,
      pat.tokenPrefix,
      mapping.webhookSecret,
      privateTaskBody,
      privateImpact,
      privateNext,
    ]) {
      expect(mainText).not.toContain(forbidden);
      expect(mainHtml).not.toContain(forbidden);
    }
    await captureState(page, "owner-populated");

    // V5: At 390 px, all visible row times form a right-aligned column beside chevron.
    await page.setViewportSize(MOBILE);
    await settle(page);
    const mobileTimeRights = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-activity-row] time")).map(
        (el) => el.getBoundingClientRect().right,
      ),
    );
    expect(
      Math.max(...mobileTimeRights) - Math.min(...mobileTimeRights),
      `390px time right edges: ${mobileTimeRights.join(",")}`,
    ).toBeLessThanOrEqual(1);

    // Open mobile filter sheet and capture evidence PNG.
    await page.getByRole("button", { name: /^Filters/ }).click();
    await expect(page.getByRole("dialog", { name: "Filter activity" })).toBeVisible();
    await captureState(page, "mobile-filter-sheet", { fullPage: false, widths: [MOBILE] });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Filter activity" })).toHaveCount(0);

    // Open GitHub row with keyboard Enter; verify V3, V4, A2, V7 and lower drawer scroll.
    await page.setViewportSize(DESKTOP);
    await ghRow.focus();
    await page.keyboard.press("Enter");
    const drawer = page.locator("[data-activity-drawer]");
    await expect(drawer).toBeVisible();
    // V4: title includes record name; summary starts with Record, Project, Task (no duplicate Actor/Source/Occurred).
    await expect(drawer.locator("[data-slot=sheet-title], h2").first()).toContainText(
      ghEvent!.resource.label!,
    );
    const summaryLabels = await drawer.locator("[data-slot=activity-summary] dt").allInnerTexts();
    expect(summaryLabels.slice(0, 3)).toEqual(["Record", "Project", "Task"]);
    expect(summaryLabels).not.toContain("Actor");
    expect(summaryLabels).not.toContain("Source");
    expect(summaryLabels).not.toContain("Occurred");
    await expect(drawer.locator("[data-slot=activity-summary]")).toContainText(`Web Task ${uid}`);
    // V3: plain GitHub words + delivery actor explanation.
    await expect(drawer).toContainText("GitHub user");
    await expect(drawer).toContainText("octo-dev");
    await expect(drawer).toContainText("Pull request: #42");
    // E8: the reference already names the event.
    await expect(drawer.locator("[data-slot=activity-changes] dt").filter({ hasText: /^Event$/ })).toHaveCount(0);
    await expect(drawer).toContainText("Open");
    await expect(drawer.locator("[data-slot=github-actor-note]")).toContainText("who set up the GitHub mapping");
    // A2: Mutation ID and Version stay; Request ID is gone.
    await expect(drawer).toContainText(ghEvent!.mutationId);
    await expect(drawer).toContainText("Version");
    await expect(drawer).not.toContainText("Request ID");
    // V7: privacy note.
    await expect(drawer).toContainText("Passwords, tokens, email addresses and private text are never shown here.");
    await expect(drawer.getByRole("link", { name: "Open task" })).toBeVisible();
    await captureState(page, "owner-drawer", { fullPage: false });

    // Lower part of evidence drawer evidence PNG.
    await page.setViewportSize(DESKTOP);
    await drawer.locator(".overflow-y-auto").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await shot(page, "owner-drawer-lower-1366", false);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(ghRow).toBeFocused();

    // Stored URL in Web task title stays plain text, never a link.
    await webRow.click();
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(webTitle);
    await expect(drawer.locator(`a[href*="evil.example"]`)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);

    // Source filter removes non-matching rows, persists in URL and survives reload.
    await filterGroup.getByRole("button", { name: /^Source:/ }).click();
    await page.getByRole("menuitemradio", { name: "GitHub" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}?transport=github`);
    await expect(page.getByRole("list", { name: "Applied filters" })).toContainText("Source: GitHub");
    await expect(ghRow).toBeVisible();
    await expect(webRow).toHaveCount(0);
    await expect(cliRow).toHaveCount(0);
    await expect(mcpRow).toHaveCount(0);
    await shot(page, "filter-source-results-1366");
    await page.reload();
    await expect(page.getByRole("list", { name: "Applied filters" })).toContainText("Source: GitHub");
    await expect(ghRow).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}`);

    // Record type filter removes non-matching rows.
    await filterGroup.getByRole("button", { name: /^Record type:/ }).click();
    await page.getByRole("menuitemradio", { name: "Blocker" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}?resourceType=blocker`);
    await expect(cliRow).toBeVisible();
    await expect(ghRow).toHaveCount(0);
    await expect(mcpRow).toHaveCount(0);
    await shot(page, "filter-type-results-1366");
    await page.getByRole("button", { name: "Clear filters" }).click();

    // A7: Half-typed year sends zero requests; Clear filters resets a rejected date draft.
    const draftReqs: string[] = [];
    const onDraftReq = (req: import("@playwright/test").Request) => {
      if (new URL(req.url()).pathname === ACTIVITY_API) draftReqs.push(req.url());
    };
    page.on("request", onDraftReq);
    await page.getByLabel("From date (WIB)").fill("0202-01-15");
    await page.waitForTimeout(300);
    expect(draftReqs, "half-typed year sends zero requests").toEqual([]);
    page.off("request", onDraftReq);

    // E6: a full year before 1970, or a short one left behind, is refused with a message.
    const outOfRange = page.getByText("Choose a date from 1970 to 9999.");
    await expect(outOfRange).toHaveCount(0);
    await page.getByLabel("From date (WIB)").blur();
    await expect(outOfRange).toBeVisible();
    await page.getByLabel("From date (WIB)").fill("");
    await expect(outOfRange).toHaveCount(0);
    await page.getByLabel("From date (WIB)").fill("1969-12-31");
    await expect(outOfRange).toBeVisible();
    await expect(page.getByLabel("From date (WIB)")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("To date (WIB)")).not.toHaveAttribute("aria-invalid", "true");
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}`);
    // The message stays while the other field is edited, and the To field has the same rule.
    await page.getByLabel("From date (WIB)").fill("0500-01-01");
    await page.getByLabel("From date (WIB)").blur();
    await page.getByLabel("To date (WIB)").fill("2026-05-01");
    await expect(outOfRange).toBeVisible();
    await page.getByLabel("From date (WIB)").fill("");
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}?to=2026-05-01`);
    await expect(outOfRange).toHaveCount(0);
    await page.getByLabel("To date (WIB)").fill("1969-12-31");
    await expect(outOfRange).toBeVisible();
    await expect(page.getByLabel("To date (WIB)")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("From date (WIB)")).not.toHaveAttribute("aria-invalid", "true");
    await page.getByLabel("To date (WIB)").fill("");
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}`);
    await expect(outOfRange).toHaveCount(0);
    await page.getByLabel("To date (WIB)").fill("12026-01-15");
    await expect(outOfRange).toBeVisible();
    await expect(page.getByLabel("To date (WIB)")).toHaveAttribute("aria-invalid", "true");
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}`);
    await page.getByLabel("To date (WIB)").fill("");
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}`);

    await page.getByLabel("From date (WIB)").fill("2026-12-20");
    await page.getByLabel("To date (WIB)").fill("2026-12-10");
    await expect(page.getByText("Choose an end date on or after the start date.")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.getByText("Choose an end date on or after the start date.")).toHaveCount(0);
    await expect(page.getByLabel("From date (WIB)")).toHaveValue("");
    await expect(page.getByLabel("To date (WIB)")).toHaveValue("");

    // Date range filter with no matches removes all rows and shows filtered-empty state.
    await page.getByLabel("From date (WIB)").fill("2020-01-01");
    await page.getByLabel("To date (WIB)").fill("2020-01-02");
    await expect(page.getByText("No matching activity")).toBeVisible();
    await expect(ghRow).toHaveCount(0);
    await captureState(page, "owner-filtered-empty");
    await page.setViewportSize(DESKTOP);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(ghRow).toBeVisible();

    // Cursor pagination ("Load more"), then a new filter restarts without cursor.
    const initialCount = await page.locator("[data-activity-row]").count();
    const nextReqPromise = page.waitForRequest(
      (req) => new URL(req.url()).pathname === ACTIVITY_API && new URL(req.url()).searchParams.has("cursor"),
    );
    await page.getByRole("button", { name: "Load more" }).click();
    await nextReqPromise;
    await expect
      .poll(async () => page.locator("[data-activity-row]").count())
      .toBeGreaterThan(initialCount);

    const resetReqPromise = page.waitForRequest(
      (req) =>
        new URL(req.url()).pathname === ACTIVITY_API &&
        new URL(req.url()).searchParams.get("transport") === "mcp" &&
        !new URL(req.url()).searchParams.has("cursor"),
    );
    await filterGroup.getByRole("button", { name: /^Source:/ }).click();
    await page.getByRole("menuitemradio", { name: "MCP" }).click();
    await resetReqPromise;
    await expect(mcpRow).toBeVisible();
    await expect(ghRow).toHaveCount(0);
  } finally {
    if (mcpClient) await mcpClient.close().catch(() => undefined);
    if (cliCtx) await cliCtx.dispose().catch(() => undefined);
    if (mapping) await revokeMappingApi(owner, mapping.id, mapping.version);
    if (pat) await revokePatApi(owner, pat.id, pat.version);
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

/** The owner's member events exist, yet a leader who asks for them by URL gets the filtered-empty state. */
async function expectNoMemberRows(page: Page): Promise<void> {
  const answer = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === ACTIVITY_API &&
      new URL(res.url()).searchParams.get("resourceType") === "member",
  );
  await page.goto(`${ACTIVITY_PAGE}?resourceType=member`);
  const response = await answer;
  expect(response.status()).toBe(200);
  expect(activityListResponseSchema.parse(await response.json()).items).toEqual([]);
  await expect(page.locator("[data-activity-state=filtered-empty]")).toContainText("No matching activity");
  await expect(page.locator("[data-activity-row]")).toHaveCount(0);
}

test("real API: a From date alone removes an older row, and the drawer lists real field changes", async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectUnexpectedPageErrors(page);
  const uid = shortId();
  const longTitle = `Long title ${uid} ${"segment ".repeat(30)}`.slice(0, 199).trim();
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const projectId = await findProjectId(owner, "Client Portal Refresh");
    const title = `Field task ${uid}`;
    const taskId = await createTaskSession(owner, projectId, { title });
    const edits = [{ title: longTitle, priority: 0, startDate: "2027-01-15", dueDate: null }, { title }];
    for (const [index, edit] of edits.entries()) {
      const edited = await owner.patch(`/api/v1/tasks/${encodeURIComponent(taskId)}`, {
        headers: { Origin: E2E_ORIGIN, "Idempotency-Key": `e2e-act-edit:${randomUUID()}` },
        data: { expectedVersion: index + 1, ...edit },
      });
      expect(edited.status(), await edited.text()).toBe(200);
    }
    await transitionTask(owner, taskId, "canceled", { reason: `Synthetic reason ${uid}` });
    const oldId = await insertOldTaskEvent(taskId, await getOwnerUserId(owner), "2026-01-05T03:00:00Z");

    const events = activityListResponseSchema.parse(await (await owner.get(ACTIVITY_API)).json()).items;
    const edit = events.find((item) => item.changes.some((change) => change.value === longTitle));
    expect(edit, "the edit with the long title is on page 1").toBeDefined();

    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    await page.goto(ACTIVITY_PAGE);
    const statusRow = page.locator("[data-activity-row]").filter({ hasText: `changed the status of task ${title}` });
    const updatedRow = page.locator(`[data-activity-row="${edit!.id}"]`);
    const oldRow = page.locator(`[data-activity-row="${oldId}"]`);
    await expect(statusRow).toBeVisible();
    await expect(updatedRow).toContainText(`updated task ${title}`);

    const drawer = page.locator("[data-activity-drawer]");
    const values = async () =>
      Object.fromEntries(
        await drawer
          .locator("[data-slot=activity-changes] > div")
          .evaluateAll((rows) =>
            rows.map((row) => [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent]),
          ),
      ) as Record<string, string>;
    await statusRow.click();
    await expect(drawer).toBeVisible();
    expect(await values()).toEqual({ "Previous status": "Backlog", Status: "Canceled" });
    // A record that is the task itself names it once.
    expect(await drawer.locator("[data-slot=activity-summary] dt").allInnerTexts()).toEqual([
      "Record",
      "Project",
      "Record type",
    ]);
    await captureState(page, "owner-drawer-status-change", { fullPage: false });
    await page.setViewportSize(DESKTOP);
    await page.keyboard.press("Escape");
    await updatedRow.click();
    await expect(drawer).toBeVisible();
    expect(await values()).toEqual({
      Title: longTitle,
      Priority: "P0 Urgent",
      "Start date": "Jan 15, 2027",
      "Due date": "Not set",
    });
    // E8: label and value share the baseline of their first line, also beside a value of several lines.
    const longRow = drawer.locator("[data-slot=activity-changes] > div").filter({ hasText: longTitle });
    expect((await longRow.locator("dd").boundingBox())!.height, "the long value wraps").toBeGreaterThan(30);
    for (const row of [drawer.locator("[data-slot=activity-summary] > div").first(), longRow]) {
      const [label, value] = await row.evaluate((element) =>
        [...element.children].map((cell) => {
          const mark = document.createElement("span");
          mark.style.cssText = "display:inline-block;width:0;height:0";
          cell.prepend(mark);
          const { bottom } = mark.getBoundingClientRect();
          mark.remove();
          return bottom;
        }),
      );
      expect(Math.abs(label! - value!), `baselines ${label} and ${value}`).toBeLessThan(0.3);
    }
    await captureState(page, "owner-drawer-field-changes", { fullPage: false });
    await page.setViewportSize(DESKTOP);
    await page.keyboard.press("Escape");

    // The old row sits at the end of the log; page to it, then set only the start date.
    const loadMore = page.getByRole("button", { name: "Load more" });
    while ((await oldRow.count()) === 0) {
      const count = await page.locator("[data-activity-row]").count();
      await loadMore.click();
      await expect.poll(() => page.locator("[data-activity-row]").count()).toBeGreaterThan(count);
    }
    const filtered = page.waitForResponse((res) => {
      const url = new URL(res.url());
      return url.pathname === ACTIVITY_API && url.searchParams.get("from") === "2026-01-06";
    });
    await page.getByLabel("From date (WIB)").fill("2026-01-06");
    expect((await filtered).status()).toBe(200);
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}?from=2026-01-06`);
    // The old row leaves only when the filtered page is on screen.
    await expect(oldRow).toHaveCount(0);
    await expect(statusRow).toBeVisible();
    while ((await loadMore.count()) > 0) {
      const count = await page.locator("[data-activity-row]").count();
      await loadMore.click();
      await expect.poll(() => page.locator("[data-activity-row]").count()).toBeGreaterThan(count);
    }
    await expect(oldRow).toHaveCount(0);
    // The same day as start date keeps it: the limit is inclusive.
    await page.goto(`${ACTIVITY_PAGE}?from=2026-01-05&to=2026-01-05`);
    await expect(oldRow).toBeVisible();
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

/** Rows, a request that never ends, or a refusal, as the test decides. */
async function openAccessPage(page: Page) {
  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  const activity: { answer: "rows" | "hold" | "refuse" } = { answer: "rows" };
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, async (route) => {
    if (activity.answer === "refuse") return fulfillActivityError(route, 403, "FORBIDDEN", "Forbidden.");
    if (activity.answer === "hold") return; // never answers
    return fulfillActivityPage(route, activityPageFixture(edgeActivityItemsFixture()));
  });
  const rows = page.locator("[data-activity-row]");
  const drawer = page.locator("[data-activity-drawer]");
  return {
    activity,
    rows,
    drawer,
    lost: page.getByText("You no longer have access to activity"),
    neutral: page.locator("main[data-shell-state=not-found]"),
    settingsTabs: page.getByRole("navigation", { name: "Settings sections" }),
    /** Coming back to the tab reads `me` and the list again. */
    focusWindow: () => page.evaluate(() => void window.dispatchEvent(new Event("visibilitychange"))),
    /** Opens the page as the owner, with the drawer of the first row open. */
    async openDrawer() {
      await page.unroute(`${E2E_ORIGIN}/api/v1/me`);
      activity.answer = "rows";
      await page.goto(ACTIVITY_PAGE);
      await rows.first().click();
      await expect(drawer).toContainText("In review");
    },
  };
}

test("another role or another person never sees the rows or the drawer of the one before (E5)", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const { activity, rows, drawer, focusWindow, openDrawer } = await openAccessPage(page);
  const loading = page.locator('[data-slot="activity-loading"]');

  await openDrawer();
  activity.answer = "hold";
  await changeMe(page, "director");
  await focusWindow();
  await expect(page.locator("main")).toContainText("Showing activity for projects you can see.");
  await expect(loading).toBeVisible();
  await expect(rows).toHaveCount(0);
  await expect(drawer).toHaveCount(0);

  await openDrawer();
  activity.answer = "hold";
  await changeMe(page, "owner", "another-owner");
  await focusWindow();
  await expect(loading).toBeVisible();
  await expect(rows).toHaveCount(0);
  await expect(drawer).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a person who loses the right keeps the explanation until leaving, and no row or drawer stays (E2)", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const { activity, rows, drawer, lost, neutral, settingsTabs, focusWindow, openDrawer } = await openAccessPage(page);
  const expectOnlyExplanation = async () => {
    await expect(lost).toBeVisible();
    await expect(rows).toHaveCount(0);
    await expect(drawer).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(STRESS_LONG_ACTOR);
  };

  // `me` says Staff while the list has not answered yet.
  await openDrawer();
  activity.answer = "hold";
  await changeMe(page, "staff");
  await focusWindow();
  await expect(settingsTabs).toHaveCount(0);
  await expectOnlyExplanation();

  // The list is refused first, while `me` still says owner; then `me` says Staff.
  await openDrawer();
  activity.answer = "refuse";
  await focusWindow();
  await expectOnlyExplanation();
  await expect(settingsTabs).toHaveCount(1);
  await changeMe(page, "staff");
  // The refusal itself reads `me` again; a focus during that read starts no second one, so focus until it counts.
  await expect(async () => {
    await focusWindow();
    await expect(settingsTabs).toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await expectOnlyExplanation();
  await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
  await captureState(page, "owner-refused-staff");
  await page.setViewportSize(DESKTOP);

  // Leaving ends it: coming back is the neutral page, like opening the address directly.
  await page.getByRole("link", { name: "Back to workspace" }).click();
  await expect(lost).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}`);
  await expect(neutral).toHaveText("This page is not available.");
  await expect(lost).toHaveCount(0);

  // The right may also be gained and lost within one visit.
  activity.answer = "rows";
  await changeMe(page, "director");
  await focusWindow();
  await expect(rows.first()).toBeVisible();
  await changeMe(page, "staff");
  await focusWindow();
  await expectOnlyExplanation();

  // Another person, who never had it here, gets the neutral page.
  await changeMe(page, "staff", "another-person");
  await focusWindow();
  await expect(neutral).toBeVisible();
  await expect(lost).toHaveCount(0);

  expect(errors.filter((line) => !line.includes("status of 403"))).toEqual([]);
});

test("real API: owner sees token and member events; Director and CTO see neither", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const uid = shortId();
  const deliveryTitle = `DirVisible-${uid}`;
  const engTitle = `EngHidden-${uid}`;
  const patLabel = `OwnerOnlyPat-${uid}`;
  const owner = await openPersonaApi(OWNER_PERSONA);
  let pat: Awaited<ReturnType<typeof createPatApi>> | null = null;
  try {
    const ownerUserId = await getOwnerUserId(owner);
    const deliveryId = await findProjectId(owner, "Client Portal Refresh");
    const engId = await findProjectId(owner, "Core Platform Rewrite");
    await createTaskSession(owner, deliveryId, { title: deliveryTitle });
    await createTaskSession(owner, engId, { title: engTitle });
    pat = await createPatApi(owner, ownerUserId, patLabel);

    // Ensure at least one real member event exists (the seeded suspended Ops Director).
    const memberApiRes = await owner.get(`${ACTIVITY_API}?resourceType=member&limit=10`);
    expect(memberApiRes.status()).toBe(200);
    const memberEvents = activityListResponseSchema.parse(await memberApiRes.json()).items;
    const memberEvent = memberEvents[0];
    expect(memberEvent, "real seeded member event exists").toBeDefined();

    // Owner sees BOTH the PAT event and the member event.
    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    await page.goto(`${ACTIVITY_PAGE}?resourceType=personal_access_token`);
    await expect(page.locator("main")).toContainText(patLabel);
    await page.goto(`${ACTIVITY_PAGE}?resourceType=member`);
    await expect(page.locator(`[data-activity-row="${memberEvent!.id}"]`)).toBeVisible();

    const dirContext = await page.context().browser()!.newContext();
    try {
      const dirPage = await dirContext.newPage();
      const dirErrors = collectUnexpectedPageErrors(dirPage);
      await signIn(dirPage, SEED_E2E_PERSONAS.directorDelivery);
      await dirPage.setViewportSize(DESKTOP);
      await dirPage.goto(ACTIVITY_PAGE);
      await expect(dirPage.getByRole("navigation", { name: "Settings sections" }).getByRole("link")).toHaveText([
        "Integrations",
        "Activity",
      ]);
      await expect(dirPage.locator("main")).toContainText("Showing activity for projects you can see.");
      await expect(dirPage.locator("main")).toContainText(deliveryTitle);
      await expect(dirPage.locator("main")).not.toContainText(engTitle);
      await expect(dirPage.locator("main")).not.toContainText(patLabel);
      await expect(dirPage.locator(`[data-activity-row="${memberEvent!.id}"]`)).toHaveCount(0);
      await dirPage.getByRole("button", { name: /Record type:/ }).click();
      await expect(dirPage.getByRole("menuitemradio", { name: "Access token" })).toHaveCount(0);
      await expect(dirPage.getByRole("menuitemradio", { name: "Member" })).toHaveCount(0);
      await expect(dirPage.getByRole("menuitemradio", { name: "Team" })).toHaveCount(0);
      await expect(dirPage.getByRole("menuitemradio", { name: "Conversation" })).toHaveCount(0);
      await expect(dirPage.getByRole("menuitemradio", { name: "Message" })).toHaveCount(0);
      await dirPage.keyboard.press("Escape");
      await captureState(dirPage, "director-scoped");
      await dirPage.setViewportSize(DESKTOP);
      await expectNoMemberRows(dirPage);
      expect(dirErrors).toEqual([]);
    } finally {
      await dirContext.close();
    }

    const ctoContext = await page.context().browser()!.newContext();
    try {
      const ctoPage = await ctoContext.newPage();
      const ctoErrors = collectUnexpectedPageErrors(ctoPage);
      await signIn(ctoPage, SEED_E2E_PERSONAS.ctoEngineering);
      await ctoPage.setViewportSize(DESKTOP);
      await ctoPage.goto(ACTIVITY_PAGE);
      await expect(ctoPage.locator("main")).toContainText("Showing activity for projects you can see.");
      await expect(ctoPage.locator("main")).toContainText(engTitle);
      await expect(ctoPage.locator("main")).not.toContainText(deliveryTitle);
      await expect(ctoPage.locator("main")).not.toContainText(patLabel);
      await expect(ctoPage.locator(`[data-activity-row="${memberEvent!.id}"]`)).toHaveCount(0);
      await expectNoMemberRows(ctoPage);
      expect(ctoErrors).toEqual([]);
    } finally {
      await ctoContext.close();
    }
  } finally {
    if (pat) await revokePatApi(owner, pat.id, pat.version);
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("real API: only the owner finds room and message events, and messages only through their filter (TASK-191)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = collectUnexpectedPageErrors(page);
  const uid = shortId();
  const owner = await openPersonaApi(OWNER_PERSONA);
  const leaders = [
    await openPersonaApi(SEED_E2E_PERSONAS.directorDelivery),
    await openPersonaApi(SEED_E2E_PERSONAS.ctoEngineering),
  ];
  try {
    // No route writes these events yet, so the audit rows are planted without their records.
    const actorId = await getOwnerUserId(owner);
    const roomEvent = `evt-room-${uid}`;
    const messageEvent = `evt-message-${uid}`;
    for (const [id, resourceType] of [[roomEvent, "conversation"], [messageEvent, "message"]] as const) {
      await insertAuditEvent({ id, actorId, action: `${resourceType}.synthetic`, resourceType, resourceId: `${resourceType}-${uid}`, occurredAt: utcNow() });
    }
    for (const api of leaders) {
      for (const query of ["?limit=100", "?resourceType=conversation", "?resourceType=message"]) {
        const response = await api.get(`${ACTIVITY_API}${query}`);
        expect(response.status(), query).toBe(200);
        const { items } = activityListResponseSchema.parse(await response.json());
        expect(items.filter(({ resource }) => ["conversation", "message"].includes(resource.type)), query).toEqual([]);
      }
    }

    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    await page.goto(ACTIVITY_PAGE);
    const roomRow = page.locator(`[data-activity-row="${roomEvent}"]`);
    const messageRow = page.locator(`[data-activity-row="${messageEvent}"]`);
    await expect(roomRow).toContainText("made a change to a conversation");
    await expect(messageRow).toHaveCount(0);

    for (const viewport of [DESKTOP, WIDE]) {
      await page.setViewportSize(viewport);
      await page.getByRole("button", { name: /^Record type:/ }).click();
      const message = page.getByRole("menuitemradio", { name: "Message", exact: true });
      await message.scrollIntoViewIfNeeded();
      await expect(message).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("menuitemradio", { name: "Conversation", exact: true })).toBeInViewport({ ratio: 1 });
      // The last of the Batch 06 types is reachable in the same menu.
      const lastType = page.getByRole("menuitemradio", { name: "Export", exact: true });
      await lastType.scrollIntoViewIfNeeded();
      await expect(lastType).toBeInViewport({ ratio: 1 });
      await captureState(page, "owner-record-types", { fullPage: false, widths: [viewport] });
      await page.keyboard.press("Escape");
    }
    await page.setViewportSize(MOBILE);
    await page.getByRole("button", { name: /^Filters/ }).click();
    const sheet = page.getByRole("dialog", { name: "Filter activity" });
    const messageChoice = sheet.getByText("Message", { exact: true });
    await messageChoice.scrollIntoViewIfNeeded();
    await expect(messageChoice).toBeInViewport({ ratio: 1 });
    await expect(sheet.getByText("Conversation", { exact: true })).toBeInViewport({ ratio: 1 });
    const lastChoice = sheet.getByText("Export", { exact: true });
    await lastChoice.scrollIntoViewIfNeeded();
    await expect(lastChoice).toBeInViewport({ ratio: 1 });
    await captureState(page, "owner-record-types", { fullPage: false, widths: [MOBILE] });
    await page.keyboard.press("Escape");

    await page.setViewportSize(DESKTOP);
    await page.getByRole("button", { name: /^Record type:/ }).click();
    await page.getByRole("menuitemradio", { name: "Message", exact: true }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${ACTIVITY_PAGE}?resourceType=message`);
    await expect(messageRow).toContainText("made a change to a message");
    await expect(roomRow).toHaveCount(0);
    await captureState(page, "owner-message-filter");
  } finally {
    for (const api of [owner, ...leaders]) await api.dispose();
  }
  expect(errors).toEqual([]);
});

test("real API: Staff gets neutral ShellNotFound with zero activity requests", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const activityReqs: string[] = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith(ACTIVITY_API)) activityReqs.push(req.url());
  });
  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto(ACTIVITY_PAGE);
  const notFound = page.locator("main[data-shell-state=not-found]");
  await expect(notFound).toHaveText("This page is not available.");
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0);
  expect(activityReqs).toEqual([]);
  await captureState(page, "staff-denied");
  expect(errors).toEqual([]);
});

test("mocked unproducible states: V1/V2/A4/A6/V7/V9 edge rows, loading, Load more states, A5 stale alert, A3 offline, 5xx and mid-session 403", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, OWNER_PERSONA);

  // Edge rows: V1 archive share link, V2 unknown action, A4 null = "Not set",
  // A6 enum "In review", V7 plain copy, V9 deleted record with no link.
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, (route) =>
    fulfillActivityPage(route, activityPageFixture(edgeActivityItemsFixture())),
  );
  await page.setViewportSize(DESKTOP);
  await page.goto(ACTIVITY_PAGE);
  await expect(page.locator("main")).toContainText(STRESS_LONG_ACTOR);
  await expect(page.locator('[data-activity-row="evt-edge-archive-link"]')).toContainText(
    "updated share link Final handover contact when archiving the project",
  );
  await expect(page.locator('[data-activity-row="evt-edge-archive-link"]')).not.toContainText(
    "archived a project",
  );
  await expect(page.locator('[data-activity-row="evt-edge-unknown"]')).toContainText(
    "made a change to GitHub mapping",
  );
  await expect(page.locator('[data-activity-row="evt-edge-unknown"]')).not.toContainText(
    "deployment.preview_triggered",
  );
  // E3: no repeated noun, in the row and in the drawer title. E1: the TASK-129 action has its sentence.
  const invitationRow = page.locator('[data-activity-row="evt-edge-invitation"]');
  await expect(invitationRow.locator("> span").first()).toHaveText("Dara Delivery Director created an invitation");
  await invitationRow.click();
  await expect(page.locator("[data-activity-drawer] [data-slot=sheet-title]")).toHaveText(
    "Dara Delivery Director created an invitation",
  );
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-activity-row="evt-edge-accepted"]')).toContainText(
    "accepted task evidence on Prepare release notes",
  );
  await expect(page.locator("main")).toContainText("Name no longer available");
  await expect(page.locator(`a[href*="evil.example"]`)).toHaveCount(0);
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  await captureState(page, "owner-edge-cases");

  await page.setViewportSize(DESKTOP);
  await page.locator('[data-activity-row="evt-edge-long"]').click();
  await expect(page.locator("[data-activity-drawer]")).toContainText(STRESS_LONG_VALUE_450);
  await page.keyboard.press("Escape");

  await page.locator('[data-activity-row="evt-edge-html"]').click();
  await expect(page.locator("[data-activity-drawer]")).toContainText(STRESS_HTML_AND_URL);
  await expect(page.locator('[data-activity-drawer] a[href*="evil.example"]')).toHaveCount(0);
  await expect(page.locator('[data-activity-drawer] img[src="x"]')).toHaveCount(0);
  await expect(page.locator("[data-activity-drawer]")).toContainText("In review");
  await expect(page.locator("[data-activity-drawer]")).toContainText("Not set");
  await expect(page.locator("[data-activity-drawer]")).not.toContainText("Cleared");
  await expect(page.locator("[data-activity-drawer]")).not.toContainText("Value was cleared");
  await page.keyboard.press("Escape");

  // Unknown action puts raw name inside Technical details only.
  await page.locator('[data-activity-row="evt-edge-unknown"]').click();
  await expect(page.locator("[data-activity-drawer]")).toContainText("deployment.preview_triggered");
  await expect(page.locator('[data-slot="activity-omitted-note"]')).toHaveText(
    "No details were recorded for this change.",
  );
  await expect(page.locator("[data-activity-drawer]")).toContainText(
    "Passwords, tokens, email addresses and private text are never shown here.",
  );
  await page.keyboard.press("Escape");

  const deletedRow = page.locator('[data-activity-row="evt-edge-deleted"]');
  await deletedRow.click();
  const drawer = page.locator("[data-activity-drawer]");
  await expect(drawer).toContainText("Name no longer available");
  await expect(drawer.getByRole("link")).toHaveCount(0);
  await captureState(page, "owner-deleted-drawer", { fullPage: false });
  await page.setViewportSize(DESKTOP);
  await page.keyboard.press("Escape");
  await expect(deletedRow).toBeFocused();

  // Load more: running, failed with Retry, and finished.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const pageTwoItem = makeActivityItem({
    id: "evt-page-two",
    occurredAt: "2026-12-25T09:00:00Z",
    resource: { type: "task", id: "t-p2", label: "Second page task", version: 1 },
    task: { id: "t-p2", title: "Second page task" },
  });
  let releasePageTwo!: () => void;
  let pageTwoGate = new Promise<void>((resolve) => {
    releasePageTwo = resolve;
  });
  let pageTwoMode: "hold" | "fail" | "ok" = "hold";
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (!cursor) {
      return fulfillActivityPage(route, activityPageFixture(edgeActivityItemsFixture(), "cursor-2"));
    }
    if (pageTwoMode === "hold") {
      await pageTwoGate;
      return fulfillActivityError(route, 503, "TEMPORARILY_UNAVAILABLE", "Temporary outage.");
    }
    if (pageTwoMode === "fail") {
      return fulfillActivityError(route, 503, "TEMPORARILY_UNAVAILABLE", "Temporary outage.");
    }
    return fulfillActivityPage(route, activityPageFixture([pageTwoItem], null));
  });
  await page.setViewportSize(DESKTOP);
  await page.goto(ACTIVITY_PAGE);
  await expect(page.locator('[data-activity-row="evt-edge-html"]')).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByRole("button", { name: "Loading…" })).toBeDisabled();
  await shot(page, "load-more-running-1366");
  pageTwoMode = "fail";
  releasePageTwo();
  await expect(page.getByText("More activity could not be loaded.")).toBeVisible({ timeout: 20_000 });
  await shot(page, "load-more-failed-1366");
  pageTwoMode = "ok";
  pageTwoGate = Promise.resolve();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator('[data-activity-row="evt-page-two"]')).toBeVisible();
  await shot(page, "load-more-finished-1366");

  // A5: Failed background refresh with rows on screen shows stale-list alert + Retry.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  let failRefresh = false;
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, (route) => {
    if (failRefresh) {
      return fulfillActivityError(route, 503, "TEMPORARILY_UNAVAILABLE", "Temporary outage.");
    }
    return fulfillActivityPage(route, activityPageFixture(edgeActivityItemsFixture()));
  });
  await page.setViewportSize(DESKTOP);
  await page.goto(ACTIVITY_PAGE);
  await expect(page.locator('[data-activity-row="evt-edge-html"]')).toBeVisible();
  failRefresh = true;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator('[data-slot="stale-list-alert"]')).toContainText("This list may be out of date.", {
    timeout: 20_000,
  });
  await expect(page.locator('[data-activity-row="evt-edge-html"]')).toBeVisible();
  await shot(page, "owner-stale-alert-1366");
  failRefresh = false;
  await page.locator('[data-slot="stale-list-alert"]').getByRole("button", { name: "Retry" }).click();
  await expect(page.locator('[data-slot="stale-list-alert"]')).toHaveCount(0);

  // A3: Offline browser (setOffline): Load more fails visibly and filter change leaves skeleton.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  let simulatedOffline = false;
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, (route) => {
    if (simulatedOffline) return route.abort("internetdisconnected");
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (cursor) return fulfillActivityPage(route, activityPageFixture([pageTwoItem], null));
    return fulfillActivityPage(route, activityPageFixture(edgeActivityItemsFixture(), "cursor-off"));
  });
  try {
    await page.setViewportSize(DESKTOP);
    await page.goto(ACTIVITY_PAGE);
    await expect(page.locator('[data-activity-row="evt-edge-html"]')).toBeVisible();
    simulatedOffline = true;
    await page.context().setOffline(true);

    // Offline Load more fails immediately instead of hanging on "Loading…".
    await page.getByRole("button", { name: "Load more" }).click();
    await expect(page.getByText("More activity could not be loaded.")).toBeVisible({ timeout: 5_000 });

    // Offline filter change leaves skeleton immediately and shows offline error + Retry.
    await page.getByRole("group", { name: "Filter activity" }).getByRole("button", { name: /^Source:/ }).click();
    await page.getByRole("menuitemradio", { name: "GitHub" }).click();
    await expect(page.getByText("Activity could not be loaded.")).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText("You appear to be offline. Check your connection, then try again.")).toBeVisible();
    simulatedOffline = false;
    await page.context().setOffline(false);
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.locator('[data-activity-row="evt-edge-html"]')).toBeVisible();
  } finally {
    await page.context().setOffline(false);
  }

  // Empty log state.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, (route) =>
    fulfillActivityPage(route, activityPageFixture([])),
  );
  await page.goto(ACTIVITY_PAGE);
  await expect(page.getByText("No activity yet")).toBeVisible();
  await captureState(page, "owner-empty");

  // V8: Row-shaped loading placeholders inside bordered list.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  let releaseLoading!: () => void;
  const loadingGate = new Promise<void>((resolve) => {
    releaseLoading = resolve;
  });
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, async (route) => {
    await loadingGate;
    await fulfillActivityPage(route, activityPageFixture([]));
  });
  await page.setViewportSize(DESKTOP);
  await page.goto(ACTIVITY_PAGE);
  await expect(page.locator('[data-slot="activity-loading"]')).toBeVisible();
  // E8: placeholders are the border gray, not the near-white surface.
  await expect(page.locator('[data-slot="activity-loading"] [data-slot=skeleton]').first()).toHaveCSS(
    "background-color",
    "rgb(226, 232, 240)",
  );
  await captureState(page, "owner-loading");
  releaseLoading();
  await expect(page.getByText("No activity yet")).toBeVisible();

  // Server 503 with Retry recovering (does NOT blame connection).
  await page.unrouteAll({ behavior: "ignoreErrors" });
  let failServer = true;
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, (route) => {
    if (failServer) {
      return fulfillActivityError(route, 503, "TEMPORARILY_UNAVAILABLE", "Temporary outage.");
    }
    return fulfillActivityPage(route, activityPageFixture(edgeActivityItemsFixture()));
  });
  await page.setViewportSize(DESKTOP);
  await page.goto(ACTIVITY_PAGE);
  await expect(page.getByText("Activity could not be loaded.")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("main")).not.toContainText(/connection/i);
  await captureState(page, "owner-error");
  failServer = false;
  await page.setViewportSize(DESKTOP);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator('[data-activity-row="evt-edge-html"]')).toBeVisible();

  // Offline abort with Retry.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, (route) => route.abort("failed"));
  await page.setViewportSize(DESKTOP);
  await page.goto(ACTIVITY_PAGE);
  await expect(page.getByText("You appear to be offline. Check your connection, then try again.")).toBeVisible({
    timeout: 5_000,
  });
  await captureState(page, "owner-offline");

  // V6: Mid-session 403 arriving WITH rows on screen keeps Activity heading + way back.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  let refuseNow = false;
  await page.route(`${E2E_ORIGIN}${ACTIVITY_API}*`, (route) => {
    if (refuseNow) {
      return fulfillActivityError(route, 403, "FORBIDDEN", "Forbidden.");
    }
    return fulfillActivityPage(route, activityPageFixture(edgeActivityItemsFixture()));
  });
  await page.setViewportSize(DESKTOP);
  await page.goto(ACTIVITY_PAGE);
  await expect(page.locator('[data-activity-row="evt-edge-html"]')).toBeVisible();
  refuseNow = true;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
  await expect(page.getByText("You no longer have access to activity")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to workspace" })).toBeVisible();
  await expect(page.locator('[data-activity-row="evt-edge-html"]')).toHaveCount(0);
  await captureState(page, "owner-refused");

  const unexpected = errors.filter(
    (line) =>
      !line.includes("net::ERR_FAILED") &&
      !line.includes("net::ERR_INTERNET_DISCONNECTED") &&
      !line.includes("status of 503") &&
      !line.includes("status of 403"),
  );
  expect(unexpected).toEqual([]);
});
