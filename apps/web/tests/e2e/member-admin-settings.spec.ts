import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { STATIC_APP_CONTENT_SECURITY_POLICY } from "../../worker/security-headers";
import {
  actionsButton,
  clearGateSnapshots,
  DESKTOP,
  directoryRow,
  documentContains,
  GATE_VIEWPORTS,
  INVITATIONS_API,
  invitationsTable,
  MEMBERS_API,
  MEMBERS_PAGE,
  memberRow,
  membersTable,
  NOT_AVAILABLE,
  openMembersPage,
  queryClientDump,
  recordRequests,
  signIn,
  snapshot,
  TABS,
} from "./member-admin-fixture";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { newPersona, OWNER_PERSONA, openPersonaApi } from "./helpers/session-personas";

// TASK-047: the owner-only Members settings screen (`ui.member-admin`) and its
// Members | Teams tabs (`ui.settings-nav`): the member and invitation tables,
// not-found for a Director, honest loading, empty, error and not-owner states,
// inline invitation refusals (400, 409, 429), the URL-shown-once state,
// responsive dialogs and the CSP measurement with a modal open. Seeded
// personas are only read; invitees are fresh synthetic `example.test` emails.

const CREATE_INVITATION_PATH = "/api/auth/invitation/create";
/** A syntactically valid, never-issued link for the URL-shown snapshot (no real token reaches evidence). */
const SYNTHETIC_ACCEPT_URL = `${E2E_ORIGIN}/invite#token=synthetic-screenshot-token-never-issued`;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await clearGateSnapshots("settings-");
});

function envelope(status: number, error: string, message: string) {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify({ ok: false, error, message, requestId: "synthetic-request-id" }),
  };
}

test("owner sees the tabs, the member table with role, status and teams as text, and the invitations", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);

  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("main")).toHaveAttribute("data-route-id", MEMBERS_PAGE);
  const settingsNav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(settingsNav.getByRole("link")).toHaveText(["Members", "Teams", "Integrations", "Activity"]);
  await expect(settingsNav.getByRole("link", { name: "Members" })).toHaveAttribute("aria-current", "page");
  await expect(settingsNav.getByRole("link", { name: "Teams" })).not.toHaveAttribute("aria-current");
  // The tabs row is the first child of <main>.
  await expect(page.locator("main > :first-child")).toHaveAttribute("data-slot", "settings-nav");

  await expect(membersTable(page).getByRole("columnheader")).toHaveText(["Member", "Role", "Status", "Teams", "Actions"]);
  const director = SEED_E2E_PERSONAS.directorDelivery;
  await expect(memberRow(page, director.email).getByRole("cell").nth(1)).toHaveText("Director");
  await expect(memberRow(page, director.email).getByRole("cell").nth(2)).toHaveText("Active");
  await expect(memberRow(page, director.email).getByRole("cell").nth(3)).toHaveText("Delivery");
  const suspended = SEED_E2E_PERSONAS.directorOps;
  await expect(memberRow(page, suspended.email).getByRole("cell").nth(2)).toHaveText("Suspended");
  // Standalone role label is capitalized consistently across tables and menus (F-14).
  await expect(memberRow(page, OWNER_PERSONA.email).getByRole("cell").nth(1)).toHaveText("Owner");
  await expect(actionsButton(page, OWNER_PERSONA.name)).toHaveCount(0);
  // Status is plain text: no badge, no colored chip.
  await expect(membersTable(page).locator("[data-slot=badge]")).toHaveCount(0);
  const statusStyle = await memberRow(page, suspended.email)
    .getByRole("cell")
    .nth(2)
    .evaluate((cell) => ({ background: getComputedStyle(cell).backgroundColor }));
  expect(statusStyle.background).toBe("rgba(0, 0, 0, 0)");
  // Active members offer every action the API accepts for them.
  await actionsButton(page, director.name).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Change role", "Edit teams", "Issue recovery link", "Suspend", "Remove"]);
  await page.keyboard.press("Escape");

  await expect(page.getByRole("heading", { level: 2, name: "Invitations" })).toBeVisible();
  await expect(invitationsTable(page).getByRole("columnheader")).toHaveText(["Email", "Role", "Status", "Expires", "Actions"]);
  // No danger color outside a confirmation.
  await expect(page.locator("main .bg-destructive")).toHaveCount(0);

  await snapshot(page, testInfo, "settings-members-owner", GATE_VIEWPORTS);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
  }
  // Below 768 px role, status and teams fold into the member cell.
  await page.setViewportSize(TABS);
  await expect(memberRow(page, director.email).getByRole("cell").first()).toContainText("Director · Active · Delivery");
  expect(errors).toEqual([]);
});

test("a Director gets the shell not-found state, no member request, and 403 from the member and invitation APIs", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const director = SEED_E2E_PERSONAS.directorDelivery;
  await signIn(page.context(), director);
  const privateRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith(MEMBERS_API) || pathname.startsWith(INVITATIONS_API) || pathname.startsWith("/api/v1/teams")) {
      privateRequests.push(pathname);
    }
  });

  await page.setViewportSize(DESKTOP);
  await page.goto(MEMBERS_PAGE);
  const notFound = page.locator("main[data-shell-state=not-found]");
  await expect(notFound).toHaveText(NOT_AVAILABLE);
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0);
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Invite member" })).toHaveCount(0);
  await snapshot(page, testInfo, "settings-director-not-found", GATE_VIEWPORTS);
  expect(privateRequests).toEqual([]);

  // The API is the authority: a Director's invitation and suspension are refused.
  const invite = await page.request.post(CREATE_INVITATION_PATH, {
    headers: { Origin: E2E_ORIGIN },
    data: { email: newPersona().email, role: "staff" },
  });
  expect(invite.status()).toBe(403);
  const owner = await openPersonaApi(OWNER_PERSONA);
  const target = await directoryRow(owner, SEED_E2E_PERSONAS.staffDelivery.email);
  await owner.dispose();
  const suspend = await page.request.post(`${MEMBERS_API}/${target.id}/suspend`, {
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": crypto.randomUUID() },
    data: { reason: "Synthetic refused suspension.", expectedVersion: target.version },
  });
  expect(suspend.status()).toBe(403);
  expect(errors).toEqual([]);
});

test("loading, error with retry, empty invitations and a non-owner answer show honest states", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  const membersMatcher = (url: URL) => url.pathname === MEMBERS_API;
  const invitationsMatcher = (url: URL) => url.pathname === INVITATIONS_API;

  // Loading: a skeleton with a status line, no fabricated rows.
  const held = await holdNextRequest(page, MEMBERS_API);
  await page.goto(MEMBERS_PAGE);
  await held.arrived;
  await expect(page.getByRole("status").filter({ hasText: "Loading members…" })).toBeVisible();
  await expect(membersTable(page)).toHaveCount(0);
  // The skeleton stays still (no endless pulse without a pause control, WCAG 2.2.2).
  const skeletons = page.locator("[data-slot=data-state][data-status=loading] [data-slot=skeleton]");
  expect(await skeletons.count()).toBeGreaterThan(0);
  expect(
    await skeletons.evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).animationName === "none")),
  ).toBe(true);
  await snapshot(page, testInfo, "settings-loading", GATE_VIEWPORTS);
  await page.setViewportSize(DESKTOP);
  await held.release();
  await expect(membersTable(page)).toBeVisible();

  // Error: named, with a user-initiated retry (queries retry 5xx three times first).
  await page.route(membersMatcher, (route) =>
    route.fulfill(envelope(503, "TEMPORARILY_UNAVAILABLE", "The service is temporarily unavailable. Try again shortly.")),
  );
  await page.goto(MEMBERS_PAGE);
  const errorState = page.locator("[data-slot=data-state][data-status=error]");
  await expect(errorState).toContainText("Members could not be loaded.", { timeout: 20_000 });
  await snapshot(page, testInfo, "settings-error", [DESKTOP]);
  await page.unroute(membersMatcher);
  await errorState.getByRole("button", { name: "Retry" }).click();
  await expect(membersTable(page)).toBeVisible();

  // Empty invitations: first-run guidance, Invite member stays the one primary action.
  await page.route(invitationsMatcher, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, items: [], nextCursor: null }) }),
  );
  await page.goto(MEMBERS_PAGE);
  const emptyState = page.locator("[data-slot=data-state][data-status=empty]");
  await expect(emptyState).toContainText("No invitations yet");
  await expect(page.getByRole("button", { name: "Invite member" })).toHaveCount(1);
  // The invitations section sits below the member table: bring it into the screenshot.
  await emptyState.scrollIntoViewIfNeeded();
  await snapshot(page, testInfo, "settings-invitations-empty", [DESKTOP]);
  await page.unroute(invitationsMatcher);

  // Invitations failing alone keep the member table.
  await page.route(invitationsMatcher, (route) =>
    route.fulfill(envelope(503, "TEMPORARILY_UNAVAILABLE", "The service is temporarily unavailable. Try again shortly.")),
  );
  await page.goto(MEMBERS_PAGE);
  await expect(page.locator("[data-slot=data-state][data-status=error]")).toContainText("Invitations could not be loaded.", {
    timeout: 20_000,
  });
  await expect(membersTable(page)).toBeVisible();
  await page.unroute(invitationsMatcher);

  // A directory answered with the non-owner row shape (the role changed meanwhile) shows nothing of it.
  await page.route(membersMatcher, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        items: [{ id: "synthetic-member", name: "Synthetic Hidden Member", role: "staff", teamIds: [] }],
        nextCursor: null,
      }),
    }),
  );
  await page.goto(MEMBERS_PAGE);
  await expect(page.locator("main")).toContainText(NOT_AVAILABLE);
  await expect(page.getByText("Synthetic Hidden Member")).toHaveCount(0);
  await page.unroute(membersMatcher);

  // A 403 answer does the same.
  await page.route(membersMatcher, (route) => route.fulfill(envelope(403, "FORBIDDEN", "Forbidden.")));
  await page.goto(MEMBERS_PAGE);
  await expect(page.locator("main")).toContainText(NOT_AVAILABLE);
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.unroute(membersMatcher);
  expect(errors).toEqual([]);
});

test("invite refusals stay inline: client checks, 409 pending and registered, 400 and 429", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  const creates = recordRequests(page, "POST", (pathname) => pathname === CREATE_INVITATION_PATH);
  const invitee = newPersona("staff");

  await page.getByRole("button", { name: "Invite member" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite member" });
  const email = dialog.getByRole("textbox", { name: "Email" });
  await expect(dialog.getByRole("combobox", { name: "Role" })).toHaveText("Staff");
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  await expect(dialog).toContainText("Enter an email address.");
  await email.fill("not-an-email");
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  await expect(dialog).toContainText("Enter a valid email address.");
  expect(creates).toHaveLength(0);
  await snapshot(page, testInfo, "settings-invite-form", GATE_VIEWPORTS);
  await page.setViewportSize(DESKTOP);

  // 409: an account with this email exists (a seeded persona).
  await email.fill(SEED_E2E_PERSONAS.staffOps.email);
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  await expect(dialog).toContainText("An account with this email already exists.");
  await expect(email).toHaveAttribute("aria-invalid", "true");

  // 409: a pending invitation exists for this email.
  const owner = await openPersonaApi(OWNER_PERSONA);
  const pending = await owner.post(CREATE_INVITATION_PATH, {
    headers: { Origin: E2E_ORIGIN },
    data: { email: invitee.email, role: "staff" },
  });
  expect(pending.status()).toBe(200);
  await owner.dispose();
  await email.fill(invitee.email);
  const conflict = page.waitForResponse((response) => new URL(response.url()).pathname === CREATE_INVITATION_PATH);
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  expect((await conflict).status()).toBe(409);
  await expect(dialog).toContainText("A pending invitation for this email exists. Revoke it first, then invite again.");
  expect(creates).toHaveLength(2);

  // 400 and 429 (the Better Auth `{ code, message }` body) are fulfilled locally.
  await page.route(
    (url) => url.pathname === CREATE_INVITATION_PATH,
    (route) =>
      route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ code: "VALIDATION_FAILED", message: "role must be one of owner, director, cto, staff" }),
      }),
    { times: 1 },
  );
  await email.fill(newPersona().email);
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  await expect(dialog).toContainText("Choose Director, CTO or Staff.");
  await page.route(
    (url) => url.pathname === CREATE_INVITATION_PATH,
    (route) =>
      route.fulfill({
        status: 429,
        contentType: "application/json",
        body: JSON.stringify({ message: "Too many requests. Please try again later." }),
      }),
    { times: 1 },
  );
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  const notice = dialog.locator("[data-notice=error]");
  await expect(notice).toHaveAttribute("role", "alert");
  await expect(notice).toContainText("Too many requests. Wait a minute, then try again.");
  await expect(dialog.getByRole("button", { name: "Create invitation link" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Invite member" })).toBeFocused();
  expect(errors).toEqual([]);
});

test("the URL-shown-once state, and a link to another origin is never shown", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  const invitee = newPersona("staff");
  const respondWith = (acceptUrl: string) =>
    page.route(
      (url) => url.pathname === CREATE_INVITATION_PATH,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            invitation: {
              id: "synthetic-invitation",
              email: invitee.email,
              role: "staff",
              status: "pending",
              expiresAt: "2027-01-18T02:30:00Z",
            },
            acceptUrl,
          }),
        }),
      { times: 1 },
    );

  // A link outside this origin's /invite page is refused, not shown.
  await respondWith("https://elsewhere.example.test/invite#token=synthetic-foreign-token");
  await page.getByRole("button", { name: "Invite member" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite member" });
  await dialog.getByRole("textbox", { name: "Email" }).fill(invitee.email);
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  await expect(dialog.locator("[data-notice=error]")).toContainText("The request did not complete.");
  expect(await documentContains(page, "synthetic-foreign-token")).toBe(false);

  await respondWith(SYNTHETIC_ACCEPT_URL);
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  const linkDialog = page.getByRole("dialog", { name: "Invitation link" });
  await expect(linkDialog.getByRole("textbox", { name: "Invitation link" })).toHaveValue(SYNTHETIC_ACCEPT_URL);
  await expect(linkDialog).toContainText("Shown only once: it disappears when you close this dialog.");
  await expect(linkDialog).toContainText("Jan 18, 2027, 09:30 WIB");
  await snapshot(page, testInfo, "settings-invite-link-shown", GATE_VIEWPORTS);
  await page.setViewportSize(DESKTOP);
  await page.keyboard.press("Escape");
  await expect(linkDialog).toHaveCount(0);
  expect(await documentContains(page, "synthetic-screenshot-token-never-issued")).toBe(false);
  expect(await queryClientDump(page)).not.toContain("synthetic-screenshot-token-never-issued");
  expect(errors).toEqual([]);
});

test("dialogs are full-screen below 768 px and centered from 768 px; Escape returns focus", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page, TABS);
  const director = SEED_E2E_PERSONAS.directorDelivery;

  const inviteButton = page.getByRole("button", { name: "Invite member" });
  expect((await inviteButton.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect((await actionsButton(page, director.name).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await inviteButton.click();
  const dialog = page.getByRole("dialog", { name: "Invite member" });
  await expect(dialog).toBeVisible();
  expect(await dialog.boundingBox()).toEqual({ x: 0, y: 0, width: TABS.width, height: TABS.height });
  // Form controls are 44 px touch targets below 768 px.
  for (const control of [dialog.getByRole("textbox", { name: "Email" }), dialog.getByRole("combobox", { name: "Role" })]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(inviteButton).toBeFocused();

  // A row action's dialog returns focus to that row's actions button.
  await actionsButton(page, director.name).click();
  await page.getByRole("menuitem", { name: "Suspend" }).click();
  const suspend = page.getByRole("dialog", { name: `Suspend ${director.name}` });
  await expect(suspend.getByRole("button", { name: "Suspend member" })).toBeVisible();
  expect(await suspend.boundingBox()).toEqual({ x: 0, y: 0, width: TABS.width, height: TABS.height });
  await snapshot(page, testInfo, "settings-suspend-dialog", [TABS]);
  await page.keyboard.press("Escape");
  await expect(suspend).toHaveCount(0);
  await expect(actionsButton(page, director.name)).toBeFocused();

  await page.setViewportSize({ width: 768, height: 1024 });
  await inviteButton.click();
  const box = await dialog.boundingBox();
  expect(box?.width).toBe(512);
  expect(Math.abs((box?.x ?? 0) + (box?.width ?? 0) / 2 - 384)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(inviteButton).toBeFocused();
  expect(errors).toEqual([]);
});

interface CspViolation {
  directive: string;
  blockedURI: string;
  sample: string;
}

async function recordCspViolations(context: BrowserContext): Promise<CspViolation[]> {
  const violations: CspViolation[] = [];
  await context.exposeBinding("__memberAdminCspViolation", (_source, violation: CspViolation) => {
    violations.push(violation);
  });
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __memberAdminCspViolation: (value: unknown) => void }).__memberAdminCspViolation({
        directive: event.effectiveDirective,
        blockedURI: event.blockedURI,
        sample: event.sample,
      });
    });
  });
  return violations;
}

async function openModalOverlays(page: Page): Promise<void> {
  const letStylesReport = () => page.waitForTimeout(500);
  const director = SEED_E2E_PERSONAS.directorDelivery;
  await actionsButton(page, director.name).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await letStylesReport();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Invite member" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite member" });
  await expect(dialog.getByRole("combobox", { name: "Role" })).toBeVisible();
  await letStylesReport();
  await dialog.getByRole("combobox", { name: "Role" }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await letStylesReport();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

test("CSP: the current policy gives zero violations with the row menu, the invite dialog and its select open", async ({
  page,
}) => {
  const violations = await recordCspViolations(page.context());
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  expect((await page.request.get(MEMBERS_PAGE)).headers()["content-security-policy"]).toBe(
    STATIC_APP_CONTENT_SECURITY_POLICY,
  );
  await openModalOverlays(page);
  expect(violations).toEqual([]);
});
