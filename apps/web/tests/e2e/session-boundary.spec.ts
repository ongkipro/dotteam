import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { safeNextPath } from "../../src/app/features/session/next-path";
import { authMain, collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  OWNER_PERSONA,
  revokeSessions,
  setMemberStatus,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { clearSessionSnapshots, snapshotAtGateWidths } from "./helpers/session-snapshots";

// TASK-037: the `/app` session boundary. `beforeLoad` asks `/api/v1/me`;
// `401` → `/sign-in?next=`, `403` → access removed; a later `401` from any
// query goes the same way; sign-out leaves no cached private data.

const ME_PATH = "/api/v1/me";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await clearSessionSnapshots(["app"]);
});

async function signInThroughPage(page: Page, persona: Persona): Promise<void> {
  await page.getByLabel("Email").fill(persona.email);
  await page.getByLabel("Password").fill(persona.password);
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/sign-in/email");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await response).status()).toBe(200);
}

/** Tells TanStack Query the tab regained visibility, as returning to it would. */
async function returnToTab(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
}

type TextWatch = { seen: boolean; observer?: MutationObserver };

/**
 * Records whether the page's rendered text contains `text` (case-insensitive)
 * now or after any later DOM change. Replaces an earlier watch of this page.
 */
async function watchForText(page: Page, text: string): Promise<() => Promise<boolean>> {
  await page.evaluate((needle) => {
    const target = window as unknown as { __privateTextSeen?: TextWatch };
    target.__privateTextSeen?.observer?.disconnect();
    const lowered = needle.toLowerCase();
    const watch: TextWatch = { seen: false };
    const check = () => {
      if (document.body.innerText.toLowerCase().includes(lowered)) watch.seen = true;
    };
    check();
    watch.observer = new MutationObserver(check);
    watch.observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    target.__privateTextSeen = watch;
  }, text);
  return () =>
    page.evaluate(
      () => (window as unknown as { __privateTextSeen: TextWatch }).__privateTextSeen.seen,
    );
}

test("safeNextPath keeps same-origin /app paths only", () => {
  const accepted: [string, string][] = [
    ["/app", "/app"],
    ["/app/", "/app/"],
    ["/app/projects/p-1", "/app/projects/p-1"],
    ["/app/projects?lifecycle=draft", "/app/projects?lifecycle=draft"],
    ["/app/work#token=secret", "/app/work"],
    ["/app/./work", "/app/work"],
  ];
  for (const [input, expected] of accepted) {
    expect(safeNextPath(input), input).toBe(expected);
  }
  const rejected: unknown[] = [
    undefined,
    null,
    42,
    "",
    "app",
    "https://evil.example/app",
    "//evil.example/app",
    "/\\evil.example/app",
    "/app\\..\\..\\evil",
    "/\t/evil.example/app",
    "/app\n/work",
    "javascript:alert(1)",
    "/sign-in",
    "/application",
    "/app/../sign-in",
    "/app/%2e%2e/sign-in",
    `/app/${"x".repeat(2048)}`,
  ];
  for (const input of rejected) {
    expect(safeNextPath(input), JSON.stringify(input)).toBeNull();
  }
});

test("a signed-out visit to /app goes to /sign-in?next= and returns there after sign-in", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await useSyntheticClientIp(page.context());

  await page.goto("/app/projects/synthetic-project-1");
  await page.waitForURL((url) => url.pathname === "/sign-in");
  expect(new URL(page.url()).searchParams.get("next")).toBe("/app/projects/synthetic-project-1");
  await expect(authMain(page)).toHaveAttribute("data-auth-state", "idle");

  await signInThroughPage(page, OWNER_PERSONA);
  await page.waitForURL(`${E2E_ORIGIN}/app/projects/synthetic-project-1`);
  // The deep link lands on its own route; the unknown id gets the neutral
  // not-found (TASK-046) without echoing the id or any project data.
  const projectMain = page.locator("main[data-route-id='/app/projects/$projectId']");
  await expect(projectMain).toHaveAttribute("data-project-state", "not-found");
  await expect(projectMain).toContainText("This project is not available.");
  expect(await projectMain.innerText()).not.toContain("synthetic-project-1");
  expect(errors).toEqual([]);
});

test("an external or non-/app next is ignored and sign-in lands on /app", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  for (const next of ["https://evil.example/app", "//evil.example/app", "/\\evil.example/app", "/sign-in"]) {
    // Leave /app first: its in-flight reads answering 401 after clearCookies would redirect and abort the goto.
    await page.goto("about:blank");
    await page.context().clearCookies();
    await useSyntheticClientIp(page.context());
    await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
    await signInThroughPage(page, OWNER_PERSONA);
    await page.waitForURL(`${E2E_ORIGIN}/app`);
    await expect(page.getByText(`Signed in as ${OWNER_PERSONA.name}`), next).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("sign-out ends the session and leaves no cached /api/v1/me data", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await useSyntheticClientIp(page.context());
  await page.goto("/sign-in");
  await signInThroughPage(page, OWNER_PERSONA);
  await page.waitForURL(`${E2E_ORIGIN}/app`);
  const signedInAs = `Signed in as ${OWNER_PERSONA.name}`;
  await expect(page.getByText(signedInAs)).toBeVisible();
  await snapshotAtGateWidths(page, testInfo, "app-signed-in");
  // Positive control: the watch below sees the member's name the mounted
  // shell renders (account menu), so its `false` after sign-out means something.
  const sawNameWhileSignedIn = await watchForText(page, OWNER_PERSONA.name);
  expect(await sawNameWhileSignedIn()).toBe(true);

  const meStatuses: number[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === ME_PATH) meStatuses.push(response.status());
  });
  const signOut = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/sign-out");
  // Sign out sits in the shell's account menu (TASK-038).
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  expect((await signOut).status()).toBe(200);
  await page.waitForURL(`${E2E_ORIGIN}/sign-in`);
  await expect(authMain(page)).toHaveAttribute("data-auth-state", "idle");
  const sawPrivateText = await watchForText(page, OWNER_PERSONA.name);
  expect(await sawPrivateText()).toBe(false);

  // Back is a same-document navigation into /app: with a cached /api/v1/me
  // answer the boundary would render it without asking the Worker.
  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/sign-in" && url.searchParams.get("next") === "/app");
  expect(meStatuses).toEqual([401]);
  expect(await sawPrivateText()).toBe(false);
  await expect(page.getByText(signedInAs)).toHaveCount(0);
  const stored = await page.evaluate(() =>
    JSON.stringify({ ...window.localStorage, ...window.sessionStorage }),
  );
  expect(stored).not.toContain(OWNER_PERSONA.email);
  expect(stored).not.toContain(OWNER_PERSONA.name);
  expect((await page.context().request.get(ME_PATH)).status()).toBe(401);
  expect(errors).toEqual([]);
});

test("a member suspended while signed in sees the access-removed screen and can sign out", async ({
  page,
}, testInfo) => {
  // React 19 reports an error caught by an error boundary on the console; the
  // `/app` boundary renders `AccessRemovedError` through its errorComponent.
  const errors = collectUnexpectedPageErrors(page, ["AccessRemovedError"]);
  const member = await createInvitedMember("staff");
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), member);
  await page.goto("/app/work");
  await expect(page.getByText(`Signed in as ${member.name}`)).toBeVisible();
  await expect(page.locator("main[data-route-id='/app/work']")).toHaveAttribute("data-my-work-state", "nothing-assigned");

  await setMemberStatus(member, "suspended");
  // The next /api/v1/me answer (403) reaches the boundary without a navigation.
  const reloaded = page.waitForEvent("load");
  await returnToTab(page);
  await reloaded;

  await expect(page.getByRole("heading", { level: 1, name: "Access removed" })).toBeVisible();
  await expect(authMain(page)).toHaveAttribute("data-auth-state", "access-removed");
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/work`);
  await expect(page.getByText(member.name)).toHaveCount(0);
  await expect(page.locator("[data-my-work-state]")).toHaveCount(0);
  await snapshotAtGateWidths(page, testInfo, "app-access-removed");

  // A fresh load of any /app path shows the same screen (`beforeLoad` 403).
  await page.goto("/app");
  await expect(authMain(page)).toHaveAttribute("data-auth-state", "access-removed");

  const signOut = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/sign-out");
  await page.getByRole("button", { name: "Sign out" }).click();
  expect((await signOut).status()).toBe(200);
  await page.waitForURL(`${E2E_ORIGIN}/sign-in`);
  expect((await page.context().request.get(ME_PATH)).status()).toBe(401);
  expect(errors).toEqual([]);
});

test("a session revoked while the page is open sends the next query to /sign-in?next=", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const member = await createInvitedMember("staff");
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), member);
  await page.goto("/app/inbox");
  await expect(page.getByText(`Signed in as ${member.name}`)).toBeVisible();

  await revokeSessions(member);
  await returnToTab(page);

  await page.waitForURL((url) => url.pathname === "/sign-in" && url.searchParams.get("next") === "/app/inbox");
  await expect(authMain(page)).toHaveAttribute("data-auth-state", "idle");
  await expect(page.getByText(member.name)).toHaveCount(0);

  // Signing in again returns to the page the member was on.
  await signInThroughPage(page, member);
  await page.waitForURL(`${E2E_ORIGIN}/app/inbox`);
  await expect(page.locator("main[data-route-id='/app/inbox'] [data-inbox-list-state]")).toHaveAttribute("data-inbox-list-state", "empty");
  expect(errors).toEqual([]);
});
