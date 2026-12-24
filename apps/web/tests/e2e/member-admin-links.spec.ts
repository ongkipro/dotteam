import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import {
  actionsButton,
  commandHeaders,
  directoryRow,
  documentContains,
  expectOneTimeUrlDropped,
  invitationRow,
  loadAllMembers,
  MEMBERS_API,
  memberRow,
  openMemberAction,
  openMembersPage,
  recordRequests,
  recordTraffic,
  shortId,
  signIn,
} from "./member-admin-fixture";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  newPersona,
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";

// TASK-047: one-time invitation and recovery URLs on the owner-only Members
// settings screen (`ui.member-admin`). Each URL is shown once in its dialog
// with a working copy button, lives only in that dialog's state and is gone
// after the dialog closes: not in the document, the TanStack Query client,
// Web Storage, cookies, the address bar, history state, console output or any
// request the page sends. Revoked and used links are refused by the API.
// Every invitee and member here is a fresh synthetic `example.test` persona.

const RECOVERY_INVALID_HEADING = "Recovery link not valid";

test.describe.configure({ mode: "serial" });

async function grantClipboard(page: Page): Promise<void> {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: E2E_ORIGIN });
}

async function clipboardText(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

/** Opens Invite member, sends the form and returns the URL the dialog shows. */
async function inviteThroughDialog(page: Page, persona: Persona, roleLabel: "Director" | "CTO" | "Staff"): Promise<string> {
  await page.getByRole("button", { name: "Invite member" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite member" });
  await dialog.getByRole("textbox", { name: "Email" }).fill(persona.email);
  if (roleLabel !== "Staff") {
    await dialog.getByRole("combobox", { name: "Role" }).click();
    await page.getByRole("option", { name: roleLabel, exact: true }).click();
  }
  const created = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/invitation/create");
  await dialog.getByRole("button", { name: "Create invitation link" }).click();
  expect((await created).status()).toBe(200);
  const linkDialog = page.getByRole("dialog", { name: "Invitation link" });
  const field = linkDialog.getByRole("textbox", { name: "Invitation link" });
  await expect(field).toBeVisible();
  return field.inputValue();
}

/** Accepts an invitation link in a fresh browser context; returns the page outcome heading. */
async function acceptInFreshContext(browser: Browser, url: string, persona: Persona): Promise<string> {
  const context = await browser.newContext();
  try {
    await useSyntheticClientIp(context);
    const page = await context.newPage();
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1, name: "Join the workspace" })).toBeVisible();
    await page.getByLabel("Name").fill(persona.name);
    await page.getByLabel("Password").fill(persona.password);
    await page.getByRole("button", { name: "Create account" }).click();
    const heading = page.getByRole("heading", { level: 1, name: /Your account is ready|Invitation not valid/ });
    await expect(heading).toBeVisible();
    return heading.innerText();
  } finally {
    await context.close();
  }
}

test("invite: the link is shown once with copy, gone after close, accepted once in a second context", async ({
  page,
  browser,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const traffic = recordTraffic(page);
  await grantClipboard(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  const invitee = newPersona("director");
  const creates = recordRequests(page, "POST", (pathname) => pathname === "/api/auth/invitation/create");

  const url = await inviteThroughDialog(page, invitee, "Director");
  expect(url).toMatch(new RegExp(`^${E2E_ORIGIN}/invite#token=[^&]+$`));
  expect(creates).toHaveLength(1);
  expect(JSON.parse(creates[0]?.body ?? "{}")).toEqual({ email: invitee.email, role: "director" });
  const linkDialog = page.getByRole("dialog", { name: "Invitation link" });
  await expect(linkDialog).toContainText(invitee.email);
  await expect(linkDialog).toContainText("Shown only once");
  // Focus moves to Copy link, and copy puts exactly the shown URL on the clipboard.
  const copyButton = linkDialog.getByRole("button", { name: "Copy link" });
  await expect(copyButton).toBeFocused();
  await copyButton.click();
  await expect(linkDialog.getByRole("status")).toHaveText("Link copied.");
  await expect(linkDialog.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await clipboardText(page)).toBe(url);
  // While open, the probes see the URL (they are not vacuous).
  expect(await documentContains(page, url)).toBe(true);

  await linkDialog.getByRole("button", { name: "Done" }).click();
  await expect(linkDialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Invite member" })).toBeFocused();
  // The pending invitation row is listed without the link.
  await expect(invitationRow(page, invitee.email)).toContainText("Pending");
  await expectOneTimeUrlDropped(page, traffic, url);
  // Opening Invite member again starts a fresh form; the earlier link is not brought back.
  await page.getByRole("button", { name: "Invite member" }).click();
  const reopened = page.getByRole("dialog", { name: "Invite member" });
  await expect(reopened.getByRole("textbox", { name: "Email" })).toHaveValue("");
  await expect(page.getByRole("dialog", { name: "Invitation link" })).toHaveCount(0);
  expect(await documentContains(page, url)).toBe(false);
  await page.keyboard.press("Escape");
  await expect(reopened).toHaveCount(0);

  // A second context accepts the copied link and signs in with the granted role.
  expect(await acceptInFreshContext(browser, await clipboardText(page), invitee)).toBe("Your account is ready");
  const memberContext = await browser.newContext();
  try {
    await useSyntheticClientIp(memberContext);
    await signInPersona(memberContext, invitee);
    const me = await memberContext.request.get("/api/v1/me");
    expect(me.status()).toBe(200);
    expect(((await me.json()) as { membership: { role: string } }).membership.role).toBe("director");
  } finally {
    await memberContext.close();
  }

  // The used link is refused by the API.
  expect(await acceptInFreshContext(browser, url, invitee)).toBe("Invitation not valid");

  await page.reload();
  await loadAllMembers(page);
  await expect(memberRow(page, invitee.email)).toContainText("Director");
  await expect(memberRow(page, invitee.email)).toContainText("Active");
  await expect(invitationRow(page, invitee.email)).toContainText("Accepted");
  await expect(invitationRow(page, invitee.email).getByRole("button", { name: /Revoke/ })).toHaveCount(0);
  await expectOneTimeUrlDropped(page, traffic, url);
  expect(errors).toEqual([]);
});

test("revoke: a confirmed revocation kills the link, and a stale revoke dialog is refused inline", async ({
  page,
  browser,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const traffic = recordTraffic(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  const invitee = newPersona("staff");
  const revokes = recordRequests(page, "POST", (pathname) => pathname === "/api/auth/invitation/revoke");

  const url = await inviteThroughDialog(page, invitee, "Staff");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectOneTimeUrlDropped(page, traffic, url);

  // Revoke asks for confirmation before any request.
  const row = invitationRow(page, invitee.email);
  await row.getByRole("button", { name: `Revoke invitation for ${invitee.email}` }).click();
  const confirm = page.getByRole("dialog", { name: "Revoke invitation" });
  await expect(confirm).toContainText(`Revoke the invitation for ${invitee.email}?`);
  expect(revokes).toHaveLength(0);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(row.getByRole("button", { name: `Revoke invitation for ${invitee.email}` })).toBeFocused();
  expect(revokes).toHaveLength(0);

  await row.getByRole("button", { name: `Revoke invitation for ${invitee.email}` }).click();
  const revoked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/invitation/revoke");
  await confirm.getByRole("button", { name: "Revoke invitation" }).click();
  expect((await revoked).status()).toBe(200);
  await expect(confirm).toHaveCount(0);
  await expect(row).toContainText("Revoked");
  await expect(row.getByRole("button", { name: /Revoke/ })).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]").first()).toContainText(`Invitation for ${invitee.email} revoked.`);
  expect(revokes).toHaveLength(1);

  // The revoked link is refused by the API.
  expect(await acceptInFreshContext(browser, url, invitee)).toBe("Invitation not valid");

  // A second invitation revoked elsewhere while its dialog is open: `409` inline, no retry offered.
  const other = newPersona("staff");
  const otherUrl = await inviteThroughDialog(page, other, "Staff");
  await page.getByRole("dialog", { name: "Invitation link" }).getByRole("button", { name: "Done" }).click();
  await expectOneTimeUrlDropped(page, traffic, otherUrl);
  await invitationRow(page, other.email).getByRole("button", { name: `Revoke invitation for ${other.email}` }).click();
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const list = (await (await owner.get("/api/v1/invitations?limit=100")).json()) as {
      items: { id: string; email: string; status: string }[];
    };
    const invitation = list.items.find((item) => item.email === other.email && item.status === "pending");
    expect(invitation).toBeDefined();
    const revokedElsewhere = await owner.post("/api/auth/invitation/revoke", {
      headers: { Origin: E2E_ORIGIN },
      data: { invitationId: invitation?.id },
    });
    expect(revokedElsewhere.status()).toBe(200);
  } finally {
    await owner.dispose();
  }
  const refused = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/invitation/revoke");
  await confirm.getByRole("button", { name: "Revoke invitation" }).click();
  expect((await refused).status()).toBe(409);
  const notice = confirm.locator("[data-notice=refusal]");
  await expect(notice).toHaveAttribute("role", "alert");
  await expect(notice).toContainText("This invitation is no longer pending");
  await expect(confirm.getByRole("button", { name: "Revoke invitation" })).toHaveCount(0);
  await confirm.getByRole("button", { name: "Close" }).click();
  await expect(invitationRow(page, other.email)).toContainText("Revoked");
  expect(errors).toEqual([]);
});

test("recovery: the link is shown once, gone after close, resets the password once and ends old sessions", async ({
  page,
  browser,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const traffic = recordTraffic(page);
  await grantClipboard(page);
  const member = await createInvitedMember("staff");
  const memberApi = await openPersonaApi(member);
  expect((await memberApi.get("/api/v1/me")).status()).toBe(200);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  // The owner's own row offers no action (never a target, no self-recovery).
  await expect(actionsButton(page, OWNER_PERSONA.name)).toHaveCount(0);

  const issues = recordRequests(page, "POST", (pathname) => pathname === "/api/auth/recovery/issue");
  await openMemberAction(page, member.name, "Issue recovery link");
  const confirm = page.getByRole("dialog", { name: "Issue recovery link" });
  await expect(confirm).toContainText(member.email);
  await expect(confirm).toContainText("expires after 60 minutes");
  expect(issues).toHaveLength(0);
  await confirm.getByRole("button", { name: "Issue recovery link" }).click();
  const linkDialog = page.getByRole("dialog", { name: "Recovery link" });
  const field = linkDialog.getByRole("textbox", { name: "Recovery link" });
  await expect(field).toBeVisible();
  const url = await field.inputValue();
  expect(url).toMatch(new RegExp(`^${E2E_ORIGIN}/reset-password#token=[^&]+$`));
  expect(issues).toHaveLength(1);
  await expect(linkDialog).toContainText("expires in 60 minutes");
  await linkDialog.getByRole("button", { name: "Copy link" }).click();
  await expect(linkDialog.getByRole("status")).toHaveText("Link copied.");
  expect(await clipboardText(page)).toBe(url);

  await linkDialog.getByRole("button", { name: "Done" }).click();
  await expect(linkDialog).toHaveCount(0);
  await expect(actionsButton(page, member.name)).toBeFocused();
  await expectOneTimeUrlDropped(page, traffic, url);
  // Opening the action again asks for confirmation; the earlier link is not brought back.
  await openMemberAction(page, member.name, "Issue recovery link");
  await expect(confirm.getByRole("button", { name: "Issue recovery link" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Recovery link", exact: true })).toHaveCount(0);
  expect(await documentContains(page, url)).toBe(false);
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  expect(issues).toHaveLength(1);

  // The member resets the password in a second context with the copied link.
  const newPassword = `e2e-only-recovered-${shortId()}`;
  const resetContext = await browser.newContext();
  try {
    await useSyntheticClientIp(resetContext);
    const resetPage = await resetContext.newPage();
    await resetPage.goto(await clipboardText(page));
    await expect(resetPage.getByRole("heading", { level: 1, name: "Choose a new password" })).toBeVisible();
    await resetPage.getByLabel("New password", { exact: true }).fill(newPassword);
    await resetPage.getByLabel("Confirm new password").fill(newPassword);
    await resetPage.getByRole("button", { name: "Save new password" }).click();
    await expect(resetPage.getByRole("heading", { level: 1, name: "Password changed" })).toBeVisible();

    // The used link is refused by the API.
    await resetPage.goto(url);
    await resetPage.getByLabel("New password", { exact: true }).fill(`${newPassword}-again`);
    await resetPage.getByLabel("Confirm new password").fill(`${newPassword}-again`);
    const reused = resetPage.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/reset-password");
    await resetPage.getByRole("button", { name: "Save new password" }).click();
    expect((await reused).status()).toBe(400);
    await expect(resetPage.getByRole("heading", { level: 1, name: RECOVERY_INVALID_HEADING })).toBeVisible();
  } finally {
    await resetContext.close();
  }

  // The earlier session ended; the new password signs in.
  expect((await memberApi.get("/api/v1/me")).status()).toBe(401);
  await memberApi.dispose();
  const signedIn = await openPersonaApi({ ...member, password: newPassword });
  expect((await signedIn.get("/api/v1/me")).status()).toBe(200);
  await signedIn.dispose();
  await expectOneTimeUrlDropped(page, traffic, url);
  expect(errors).toEqual([]);
});

test("recovery refusals stay inline: 409 for a member suspended behind the dialog, 400 and 429 from a Better Auth body", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const suspendedLater = await createInvitedMember("staff");
  const member = await createInvitedMember("staff");
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  const issues = recordRequests(page, "POST", (pathname) => pathname === "/api/auth/recovery/issue");

  // 409 MEMBER_NOT_ACTIVE: the member is suspended while the confirmation is open.
  await openMemberAction(page, suspendedLater.name, "Issue recovery link");
  let confirm = page.getByRole("dialog", { name: "Issue recovery link" });
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const row = await directoryRow(owner, suspendedLater.email);
    const suspended = await owner.post(`${MEMBERS_API}/${encodeURIComponent(row.id)}/suspend`, {
      headers: commandHeaders(),
      data: { reason: "Synthetic TASK-047 suspension behind a recovery dialog.", expectedVersion: row.version },
    });
    expect(suspended.status()).toBe(200);
  } finally {
    await owner.dispose();
  }
  const conflict = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/recovery/issue");
  await confirm.getByRole("button", { name: "Issue recovery link" }).click();
  expect((await conflict).status()).toBe(409);
  const refusal = confirm.locator("[data-notice=refusal]");
  await expect(refusal).toHaveAttribute("role", "alert");
  await expect(refusal).toContainText("No link issued");
  await expect(refusal).toContainText("A recovery link can only be issued for an active member.");
  await expect(confirm.getByRole("button", { name: "Issue recovery link" })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Recovery link", exact: true })).toHaveCount(0);
  await confirm.getByRole("button", { name: "Close" }).click();
  await expect(confirm).toHaveCount(0);

  // 400 and 429 (Better Auth `{ code, message }` bodies) are fulfilled locally and stay inline, retryable.
  await openMemberAction(page, member.name, "Issue recovery link");
  confirm = page.getByRole("dialog", { name: "Issue recovery link" });
  await page.route(
    (url) => url.pathname === "/api/auth/recovery/issue",
    (route) =>
      route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ code: "VALIDATION_FAILED", message: "userId is required" }),
      }),
    { times: 1 },
  );
  await confirm.getByRole("button", { name: "Issue recovery link" }).click();
  const notice = confirm.locator("[data-notice=error]");
  await expect(notice).toHaveAttribute("role", "alert");
  await expect(notice).toContainText("Check the details, then try again.");
  await page.route(
    (url) => url.pathname === "/api/auth/recovery/issue",
    (route) =>
      route.fulfill({
        status: 429,
        contentType: "application/json",
        body: JSON.stringify({ message: "Too many requests. Please try again later." }),
      }),
    { times: 1 },
  );
  await confirm.getByRole("button", { name: "Issue recovery link" }).click();
  await expect(notice).toContainText("Too many requests. Wait a minute, then try again.");
  await expect(confirm.getByRole("button", { name: "Issue recovery link" })).toBeEnabled();
  await expect(page.getByRole("dialog", { name: "Recovery link", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(actionsButton(page, member.name)).toBeFocused();
  expect(issues).toHaveLength(3);
  expect(errors).toEqual([]);
});
