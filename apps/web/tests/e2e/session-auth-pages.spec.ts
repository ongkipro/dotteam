import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import {
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "../../src/app/features/auth-pages/password-policy";
import {
  authMain,
  collectUnexpectedPageErrors,
  expectTokenNotExposed,
  holdNextRequest,
  recordPageTraffic,
} from "./helpers/session-page-checks";
import {
  createInvitationUrl,
  createInvitedMember,
  handOffToken,
  issueRecoveryUrl,
  newPersona,
  openPersonaApi,
  OWNER_PERSONA,
  postAuthFrom,
  setMemberStatus,
  syntheticClientIp,
  userIdOf,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { clearSessionSnapshots, snapshotAtGateWidths } from "./helpers/session-snapshots";

// TASK-037: `/sign-in`, `/invite` and `/reset-password` against the local
// preview Worker. Every call reaches Better Auth through `/api/auth/*`.

const SIGN_IN_REJECTED =
  "Sign-in failed. Check your email and password. If this keeps happening, contact the workspace owner.";
const INVITATION_INVALID = "This invitation link is not valid. Ask the workspace owner for a new one.";
const RECOVERY_INVALID = "This recovery link is not valid. Ask the workspace owner for a new one.";
const RATE_LIMITED = "Too many attempts. Wait a minute, then try again.";

const SIGN_IN_PATH = "/api/auth/sign-in/email";
const ACCEPT_PATH = "/api/auth/invitation/accept";
const RESET_PATH = "/api/auth/reset-password";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await clearSessionSnapshots(["sign-in", "invite", "reset"]);
});

async function fillSignIn(page: Page, email: string, password: string): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
}

/** Submits the sign-in form and returns the Worker's status for it. */
async function submitSignIn(page: Page, email: string, password: string): Promise<number> {
  await fillSignIn(page, email, password);
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === SIGN_IN_PATH);
  await page.getByRole("button", { name: "Sign in" }).click();
  return (await response).status();
}

/** Worker account limits; loaded by URL because the module is typed for the Worker runtime. */
interface WorkerAccountLimits {
  AUTH_PASSWORD_MIN_LENGTH: number;
  AUTH_PASSWORD_MAX_LENGTH: number;
  normalizeAuthName(value: string): string | null;
}
const WORKER_ACCOUNT_LIMITS_URL = new URL("../../src/lib/auth/bootstrap-owner.ts", import.meta.url).href;

test("the client password and name limits equal the Worker's account limits", async () => {
  const worker = (await import(WORKER_ACCOUNT_LIMITS_URL)) as WorkerAccountLimits;
  expect(PASSWORD_MIN_LENGTH).toBe(worker.AUTH_PASSWORD_MIN_LENGTH);
  expect(PASSWORD_MAX_LENGTH).toBe(worker.AUTH_PASSWORD_MAX_LENGTH);
  expect(worker.normalizeAuthName("n".repeat(NAME_MAX_LENGTH))).not.toBeNull();
  expect(worker.normalizeAuthName("n".repeat(NAME_MAX_LENGTH + 1))).toBeNull();
});

test.describe("/sign-in", () => {
  test("the owner signs in from idle through submitting to /app", async ({ page }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    await useSyntheticClientIp(page.context());
    await page.goto("/sign-in");

    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "idle");
    await expect(authMain(page)).toHaveAttribute("data-route-id", "/sign-in");
    await expect(page.getByRole("img", { name: "dotteam." })).toBeVisible();
    // No sign-up, social login or self-service reset entry point.
    await expect(page.getByRole("link")).toHaveCount(0);
    await expect(page.getByRole("button")).toHaveCount(1);
    await expect(page.getByText(/sign up|register|google|github|continue with/i)).toHaveCount(0);
    const cardWidth = await page.locator("main section").evaluate((card) => card.getBoundingClientRect().width);
    expect(cardWidth).toBeLessThanOrEqual(400);
    await snapshotAtGateWidths(page, testInfo, "sign-in-idle");

    await fillSignIn(page, OWNER_PERSONA.email, OWNER_PERSONA.password);
    const held = await holdNextRequest(page, SIGN_IN_PATH);
    await page.getByRole("button", { name: "Sign in" }).click();
    await held.arrived;
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "submitting");
    await expect(page.getByRole("button", { name: "Signing in…" })).toBeDisabled();
    await snapshotAtGateWidths(page, testInfo, "sign-in-submitting");
    await held.release();

    await page.waitForURL(`${E2E_ORIGIN}/app`);
    await expect(page.getByText(`Signed in as ${OWNER_PERSONA.name}`)).toBeVisible();
    await expect(
      page.locator("main[data-route-id='/app/']").getByRole("heading", { level: 1, name: "Overview" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a wrong password, an unknown email and a suspended member get the same message", async ({
    page,
  }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    const suspended = await createInvitedMember("staff");
    await setMemberStatus(suspended, "suspended");
    await useSyntheticClientIp(page.context());
    await page.goto("/sign-in");

    const attempts: { label: string; email: string; password: string }[] = [
      { label: "wrong password", email: OWNER_PERSONA.email, password: "e2e-only-wrong-password-1" },
      { label: "unknown email", email: newPersona().email, password: "e2e-only-wrong-password-1" },
      // Right credentials of a suspended member: FAILED_TO_CREATE_SESSION.
      { label: "suspended member", email: suspended.email, password: suspended.password },
    ];
    for (const [index, attempt] of attempts.entries()) {
      expect(await submitSignIn(page, attempt.email, attempt.password), attempt.label).toBe(401);
      await expect(authMain(page)).toHaveAttribute("data-auth-state", "error");
      await expect(page.getByRole("alert"), attempt.label).toHaveText(SIGN_IN_REJECTED);
      await expect(page.getByLabel("Password"), attempt.label).toHaveValue("");
      await expect(page).toHaveURL(`${E2E_ORIGIN}/sign-in`);
      if (index === 0) {
        await snapshotAtGateWidths(page, testInfo, "sign-in-error");
      }
    }
    expect(errors).toEqual([]);
  });

  test("429 from the rate limiter shows retry guidance", async ({ page }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    const ip = await useSyntheticClientIp(page.context());
    // `/sign-in/email` allows 5 requests per 60 s window per client IP.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await postAuthFrom(page.context().request, ip, "/sign-in/email", {
        email: OWNER_PERSONA.email,
        password: "e2e-only-wrong-password-1",
      });
      expect(response.status()).toBe(401);
    }
    await page.goto("/sign-in");

    expect(await submitSignIn(page, OWNER_PERSONA.email, OWNER_PERSONA.password)).toBe(429);
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "rate-limited");
    await expect(page.getByRole("alert")).toHaveText(RATE_LIMITED);
    await snapshotAtGateWidths(page, testInfo, "sign-in-rate-limited");
    expect(errors).toEqual([]);
  });
});

test.describe("/invite", () => {
  test("an invited person creates an account and the token never leaves the fragment", async ({
    page,
  }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    const persona = newPersona("staff");
    const owner = await openPersonaApi(OWNER_PERSONA);
    const acceptUrl = await createInvitationUrl(owner, { email: persona.email, role: "staff" });
    await owner.dispose();
    const token = handOffToken(acceptUrl);
    expect(acceptUrl).toBe(`${E2E_ORIGIN}/invite#token=${encodeURIComponent(token)}`);
    const traffic = recordPageTraffic(page);
    await useSyntheticClientIp(page.context());

    await page.goto(acceptUrl);
    await expect(page.getByRole("heading", { level: 1, name: "Join the workspace" })).toBeVisible();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/invite`);
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "idle");
    await expect(authMain(page)).toHaveAttribute("data-route-id", "/invite");
    await expect(page.getByLabel("Name")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await snapshotAtGateWidths(page, testInfo, "invite-idle");

    await page.getByLabel("Name").fill(persona.name);
    await page.getByLabel("Password").fill(persona.password);
    const held = await holdNextRequest(page, ACCEPT_PATH);
    await page.getByRole("button", { name: "Create account" }).click();
    await held.arrived;
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "submitting");
    await expect(page.getByRole("button", { name: "Creating account…" })).toBeDisabled();
    await snapshotAtGateWidths(page, testInfo, "invite-submitting");
    const accepted = page.waitForResponse((r) => new URL(r.url()).pathname === ACCEPT_PATH);
    await held.release();
    expect((await accepted).status()).toBe(200);

    await expect(page.getByRole("heading", { level: 1, name: "Your account is ready" })).toBeVisible();
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "success");
    await snapshotAtGateWidths(page, testInfo, "invite-success");
    await expectTokenNotExposed(page, traffic, token);

    await page.getByRole("link", { name: "Continue to sign in" }).click();
    await page.waitForURL(`${E2E_ORIGIN}/sign-in`);
    expect(await submitSignIn(page, persona.email, persona.password)).toBe(200);
    await page.waitForURL(`${E2E_ORIGIN}/app`);
    await expect(page.getByText(`Signed in as ${persona.name}`)).toBeVisible();
    await expectTokenNotExposed(page, traffic, token);
    expect(errors).toEqual([]);
  });

  test("a missing, query-string, unknown or used token shows one neutral invalid-link state", async ({
    page,
  }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    await useSyntheticClientIp(page.context());
    const acceptRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === ACCEPT_PATH) acceptRequests.push(request.url());
    });
    const invalidHeading = page.getByRole("heading", { level: 1, name: "Invitation not valid" });

    await page.goto("/invite");
    await expect(invalidHeading).toBeVisible();
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "error");
    await expect(page.getByRole("alert")).toHaveText(INVITATION_INVALID);
    await expect(page.getByLabel("Password")).toHaveCount(0);
    await snapshotAtGateWidths(page, testInfo, "invite-error");

    // A token in the query string is never read (links carry it in the fragment).
    const persona = newPersona("staff");
    const owner = await openPersonaApi(OWNER_PERSONA);
    const queryToken = handOffToken(
      await createInvitationUrl(owner, { email: persona.email, role: "staff" }),
    );
    await page.goto(`/invite?token=${encodeURIComponent(queryToken)}`);
    await expect(invalidHeading).toBeVisible();
    expect(acceptRequests).toEqual([]);

    for (const token of ["e2e-unknown-invitation-token", queryToken]) {
      if (token === queryToken) {
        // Use the invitation first, so the browser presents a spent token.
        const used = await postAuthFrom(owner, syntheticClientIp(), "/invitation/accept", {
          token,
          name: persona.name,
          password: persona.password,
        });
        expect(used.status()).toBe(200);
      }
      await page.goto(`/invite#token=${encodeURIComponent(token)}`);
      await expect(page.getByRole("heading", { level: 1, name: "Join the workspace" })).toBeVisible();
      await page.getByLabel("Name").fill("Synthetic Invitee");
      await page.getByLabel("Password").fill("e2e-only-member-password-x");
      const response = page.waitForResponse((r) => new URL(r.url()).pathname === ACCEPT_PATH);
      await page.getByRole("button", { name: "Create account" }).click();
      expect((await response).status()).toBe(400);
      await expect(invalidHeading).toBeVisible();
      await expect(page.getByRole("alert")).toHaveText(INVITATION_INVALID);
    }
    await owner.dispose();
    expect(errors).toEqual([]);
  });

  test("429 from the rate limiter keeps the form with retry guidance", async ({ page }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    const ip = await useSyntheticClientIp(page.context());
    // `/invitation/accept` allows 5 requests per 60 s window per client IP.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await postAuthFrom(page.context().request, ip, "/invitation/accept", {
        token: `e2e-unknown-invitation-token-${attempt}`,
        name: "Synthetic Invitee",
        password: "e2e-only-member-password-x",
      });
      expect(response.status()).toBe(400);
    }
    await page.goto("/invite#token=e2e-unknown-invitation-token-x");
    await page.getByLabel("Name").fill("Synthetic Invitee");
    await page.getByLabel("Password").fill("e2e-only-member-password-x");
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === ACCEPT_PATH);
    await page.getByRole("button", { name: "Create account" }).click();
    expect((await response).status()).toBe(429);

    await expect(authMain(page)).toHaveAttribute("data-auth-state", "rate-limited");
    await expect(page.getByRole("alert")).toHaveText(RATE_LIMITED);
    await expect(page.getByRole("button", { name: "Create account" })).toBeEnabled();
    await snapshotAtGateWidths(page, testInfo, "invite-rate-limited");
    expect(errors).toEqual([]);
  });
});

test.describe("/reset-password", () => {
  async function recoveryUrlFor(member: Persona): Promise<string> {
    const memberApi = await openPersonaApi(member);
    const userId = await userIdOf(memberApi);
    await memberApi.dispose();
    const owner = await openPersonaApi(OWNER_PERSONA);
    try {
      return await issueRecoveryUrl(owner, userId);
    } finally {
      await owner.dispose();
    }
  }

  test("an owner-issued link sets a new password and ends the member's sessions", async ({
    page,
  }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    const member = await createInvitedMember("staff");
    const memberApi = await openPersonaApi(member);
    const resetUrl = await recoveryUrlFor(member);
    const token = handOffToken(resetUrl);
    expect(resetUrl).toBe(`${E2E_ORIGIN}/reset-password#token=${encodeURIComponent(token)}`);
    const traffic = recordPageTraffic(page);
    await useSyntheticClientIp(page.context());

    await page.goto(resetUrl);
    await expect(page.getByRole("heading", { level: 1, name: "Choose a new password" })).toBeVisible();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/reset-password`);
    await expect(authMain(page)).toHaveAttribute("data-route-id", "/reset-password");
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "idle");
    await snapshotAtGateWidths(page, testInfo, "reset-idle");

    const newPassword = "e2e-only-recovered-password-1";
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm new password").fill(`${newPassword}x`);
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page.getByText("The passwords do not match.")).toBeVisible();

    await page.getByLabel("Confirm new password").fill(newPassword);
    const held = await holdNextRequest(page, RESET_PATH);
    await page.getByRole("button", { name: "Save new password" }).click();
    await held.arrived;
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "submitting");
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await snapshotAtGateWidths(page, testInfo, "reset-submitting");
    const reset = page.waitForResponse((r) => new URL(r.url()).pathname === RESET_PATH);
    await held.release();
    expect((await reset).status()).toBe(200);

    await expect(page.getByRole("heading", { level: 1, name: "Password changed" })).toBeVisible();
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "success");
    await snapshotAtGateWidths(page, testInfo, "reset-success");
    await expectTokenNotExposed(page, traffic, token);

    // Every earlier session of the member ended with the reset.
    expect((await memberApi.get("/api/v1/me")).status()).toBe(401);
    await memberApi.dispose();

    await page.getByRole("link", { name: "Continue to sign in" }).click();
    expect(await submitSignIn(page, member.email, member.password)).toBe(401);
    await expect(page.getByRole("alert")).toHaveText(SIGN_IN_REJECTED);
    expect(await submitSignIn(page, member.email, newPassword)).toBe(200);
    await page.waitForURL(`${E2E_ORIGIN}/app`);
    await expect(page.getByText(`Signed in as ${member.name}`)).toBeVisible();
    await expectTokenNotExposed(page, traffic, token);
    expect(errors).toEqual([]);
  });

  test("a missing, unknown or used recovery token shows one neutral invalid-link state", async ({
    page,
  }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    await useSyntheticClientIp(page.context());
    const invalidHeading = page.getByRole("heading", { level: 1, name: "Recovery link not valid" });

    await page.goto("/reset-password");
    await expect(invalidHeading).toBeVisible();
    await expect(authMain(page)).toHaveAttribute("data-auth-state", "error");
    await expect(page.getByRole("alert")).toHaveText(RECOVERY_INVALID);
    // TASK-059: no dead end; the invalid link offers the way back to sign-in.
    const backToSignIn = page.getByRole("link", { name: "Back to sign in" });
    await expect(backToSignIn).toHaveAttribute("href", "/sign-in");
    await snapshotAtGateWidths(page, testInfo, "reset-error");

    const member = await createInvitedMember("staff");
    const usedToken = handOffToken(await recoveryUrlFor(member));
    const used = await postAuthFrom(page.context().request, syntheticClientIp(), "/reset-password", {
      token: usedToken,
      newPassword: "e2e-only-recovered-password-2",
    });
    expect(used.status()).toBe(200);

    for (const token of ["e2e-unknown-recovery-token", usedToken]) {
      await page.goto(`/reset-password#token=${encodeURIComponent(token)}`);
      await page.getByLabel("New password", { exact: true }).fill("e2e-only-recovered-password-3");
      await page.getByLabel("Confirm new password").fill("e2e-only-recovered-password-3");
      const response = page.waitForResponse((r) => new URL(r.url()).pathname === RESET_PATH);
      await page.getByRole("button", { name: "Save new password" }).click();
      expect((await response).status()).toBe(400);
      await expect(invalidHeading).toBeVisible();
      await expect(page.getByRole("alert")).toHaveText(RECOVERY_INVALID);
      await expect(backToSignIn).toBeVisible();
    }
    await backToSignIn.click();
    await page.waitForURL((url) => url.pathname === "/sign-in");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a recovery link of a suspended member is refused like an unknown one", async ({ page }) => {
    const member = await createInvitedMember("staff");
    const resetUrl = await recoveryUrlFor(member);
    await setMemberStatus(member, "suspended");
    await useSyntheticClientIp(page.context());

    await page.goto(resetUrl);
    await page.getByLabel("New password", { exact: true }).fill("e2e-only-recovered-password-4");
    await page.getByLabel("Confirm new password").fill("e2e-only-recovered-password-4");
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === RESET_PATH);
    await page.getByRole("button", { name: "Save new password" }).click();
    expect((await response).status()).toBe(400);
    await expect(page.getByRole("alert")).toHaveText(RECOVERY_INVALID);
  });

  test("429 from the rate limiter keeps the form with retry guidance", async ({ page }, testInfo) => {
    const errors = collectUnexpectedPageErrors(page);
    const ip = await useSyntheticClientIp(page.context());
    // `/reset-password` allows 3 requests per 60 s window per client IP.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await postAuthFrom(page.context().request, ip, "/reset-password", {
        token: `e2e-unknown-recovery-token-${attempt}`,
        newPassword: "e2e-only-recovered-password-5",
      });
      expect(response.status()).toBe(400);
    }
    await page.goto("/reset-password#token=e2e-unknown-recovery-token-x");
    await page.getByLabel("New password", { exact: true }).fill("e2e-only-recovered-password-5");
    await page.getByLabel("Confirm new password").fill("e2e-only-recovered-password-5");
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === RESET_PATH);
    await page.getByRole("button", { name: "Save new password" }).click();
    expect((await response).status()).toBe(429);

    await expect(authMain(page)).toHaveAttribute("data-auth-state", "rate-limited");
    await expect(page.getByRole("alert")).toHaveText(RATE_LIMITED);
    await snapshotAtGateWidths(page, testInfo, "reset-rate-limited");
    expect(errors).toEqual([]);
  });
});
