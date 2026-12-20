import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN, E2E_OWNER } from "../../playwright.config";
import { OWNER_PERSONA, signInPersona, useSyntheticClientIp } from "./helpers/session-personas";

/** Browser console errors, uncaught page errors and failed requests on a page. */
// Chrome's console line for an expected 404 answer (the unknown project id on
// `/app/projects/$projectId`, TASK-046); nothing else is tolerated.
const EXPECTED_404_CONSOLE = "Failed to load resource: the server responded with a status of 404 (Not Found)";

function collectPageErrors(page: Page, { allow404 = false }: { allow404?: boolean } = {}): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !(allow404 && message.text() === EXPECTED_404_CONSOLE)) {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) =>
    errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText ?? ""}`),
  );
  return errors;
}

// docs/spec/03 shell widths for UI evidence (DEC-031 (7)).
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
] as const;

for (const viewport of VIEWPORTS) {
  test(`/ shows the dotteam. wordmark on white at ${viewport.width} px`, async ({
    page,
  }, testInfo) => {
    const errors = collectPageErrors(page);
    await page.setViewportSize(viewport);
    await page.goto("/");

    await expect(page).toHaveTitle("DotTeam");
    const wordmark = page.getByRole("heading", { level: 1 }).getByRole("img", {
      name: "dotteam.",
    });
    await expect(wordmark).toBeVisible();
    expect(await wordmark.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

    const layout = await page.evaluate(() => {
      const wordmarkBox = document.querySelector("h1 img")!.getBoundingClientRect();
      return {
        rootFontSize: getComputedStyle(document.documentElement).fontSize,
        bodyBackground: getComputedStyle(document.body).backgroundColor,
        mainBackground: getComputedStyle(document.querySelector("main")!).backgroundColor,
        horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
        wordmarkCenterX: wordmarkBox.left + wordmarkBox.width / 2,
        wordmarkCenterY: wordmarkBox.top + wordmarkBox.height / 2,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    });
    expect(layout.rootFontSize).toBe("16px");
    expect(layout.bodyBackground).toBe("rgb(255, 255, 255)");
    expect(layout.mainBackground).toBe("rgb(255, 255, 255)");
    expect(layout.horizontalOverflow).toBe(0);
    expect(Math.abs(layout.wordmarkCenterX - layout.viewportWidth / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(layout.wordmarkCenterY - layout.viewportHeight / 2)).toBeLessThanOrEqual(1);

    await page.screenshot({
      path: testInfo.outputPath(`home-${viewport.width}.png`),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });
}

// Every Batch 01 path with the file route it must mount (routeTree.gen.ts ids).
// The auth pages render their own screen (TASK-037); a token-less invitation
// or recovery link shows its invalid-link state.
const AUTH_ROUTES = [
  { path: "/sign-in", routeId: "/sign-in", heading: "Sign in" },
  { path: "/invite", routeId: "/invite", heading: "Invitation not valid" },
  { path: "/reset-password", routeId: "/reset-password", heading: "Recovery link not valid" },
] as const;

// Private paths behind the `/app` session boundary (TASK-037). More holds Sign
// out since the shell (TASK-038); `hasScreen` marks paths whose screen landed
// (their own specs cover the content); the rest are still placeholders.
const APP_ROUTES = [
  { path: "/app", routeId: "/app/", hasScreen: true },
  { path: "/app/work", routeId: "/app/work" },
  { path: "/app/inbox", routeId: "/app/inbox" },
  { path: "/app/more", routeId: "/app/more", holdsSignOut: true },
  { path: "/app/projects", routeId: "/app/projects/", hasScreen: true },
  { path: "/app/projects/synthetic-project-1", routeId: "/app/projects/$projectId", projectNotFound: true },
  { path: "/app/settings/members", routeId: "/app/settings/members", hasScreen: true },
  { path: "/app/settings/teams", routeId: "/app/settings/teams", hasScreen: true },
] as const;

test("each declared Batch 01 path mounts its own route", async ({ page }, testInfo) => {
  const routeIds = [...AUTH_ROUTES, ...APP_ROUTES].map((route) => route.routeId);
  expect(new Set(routeIds).size).toBe(routeIds.length);
  const errors = collectPageErrors(page, { allow404: true });

  for (const route of AUTH_ROUTES) {
    await page.goto(route.path);
    const main = page.locator("main[data-route-id]");
    await expect(main, route.path).toHaveAttribute("data-route-id", route.routeId);
    await expect(page.getByRole("heading", { level: 1, name: route.heading }), route.path).toBeVisible();
    await expect(page, route.path).toHaveTitle("DotTeam");
  }

  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), OWNER_PERSONA);
  for (const route of APP_ROUTES) {
    await page.goto(route.path);
    const placeholder = page.locator("main[data-route-id]");
    await expect(placeholder, route.path).toHaveAttribute("data-route-id", route.routeId);
    if ("holdsSignOut" in route) {
      await expect(placeholder.getByRole("button", { name: "Sign out" }), route.path).toBeVisible();
    } else if ("projectNotFound" in route) {
      await expect(placeholder, route.path).toHaveAttribute("data-project-state", "not-found");
    } else if (!("hasScreen" in route)) {
      await expect(placeholder, route.path).toHaveText("Not available yet");
    }
    await expect(page, route.path).toHaveTitle("DotTeam");
    // A real screen fires its first queries on mount; let them settle so the
    // next goto does not cancel them (a cancelled request still counts as an
    // error here, on purpose).
    await page.waitForLoadState("networkidle");
  }

  for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
    await page.setViewportSize(viewport);
    await page.goto("/app/work");
    await expect(page.locator("main[data-route-id]")).toHaveText("Not available yet");
    await page.screenshot({ path: testInfo.outputPath(`placeholder-${viewport.width}.png`) });
  }
  expect(errors).toEqual([]);
});

test("a signed-out visit to a private path lands on /sign-in?next= with that same-origin path", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/app/settings/teams");
  await page.waitForURL((url) => url.pathname === "/sign-in");
  const landed = new URL(page.url());
  expect(landed.origin).toBe(E2E_ORIGIN);
  expect(landed.searchParams.get("next")).toBe("/app/settings/teams");
  await expect(page.locator("main[data-route-id]")).toHaveAttribute("data-route-id", "/sign-in");
  expect(pageErrors).toEqual([]);
});

test("the preview Worker has the process-env auth bindings and the seeded owner", async ({
  request,
}) => {
  // Better Auth refuses to start without BETTER_AUTH_SECRET and checks the
  // Origin against BETTER_AUTH_URL, so a successful owner sign-in proves both
  // reached the preview Worker and prepare-state.mjs migrated and seeded D1.
  const response = await request.post("/api/auth/sign-in/email", {
    headers: { Origin: E2E_ORIGIN },
    data: { email: E2E_OWNER.email, password: E2E_OWNER.password },
  });
  expect(response.status()).toBe(200);
  expect(response.headers()["set-cookie"]).toContain("better-auth.session_token=");
});
