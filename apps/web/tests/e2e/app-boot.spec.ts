import type { ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import { expect, test, type Locator, type Page, type Request } from "@playwright/test";
import { E2E_ORIGIN, E2E_OWNER } from "../../playwright.config";
import { ALL_MODULES, setModules } from "./helpers/modules";
import { OWNER_PERSONA, openPersonaApi, signInPersona, useSyntheticClientIp } from "./helpers/session-personas";
import { findProject } from "./project-overview-fixture";

let modulesBefore: ModuleRegistryId[];

test.beforeAll(async () => {
  modulesBefore = await setModules(ALL_MODULES);
});

test.afterAll(async () => {
  await setModules(modulesBefore);
});

/**
 * Tracks the page's in-flight `/api/` requests. The returned check resolves
 * once none is pending, so the next `page.goto` never aborts a request a screen
 * started (for example the drafts read on an unknown project's Updates tab).
 */
// Settled = nothing in flight and no /api/ request for a quiet window: complete-list readers
// (Calendar, Search) chain the next cursor page right after the previous one finishes, so an
// instantaneous "0 in flight" could pass between two pages and the next goto would abort one.
const API_QUIET_MS = 300;

function trackApiRequests(page: Page): () => Promise<void> {
  const inFlight = new Set<Request>();
  let lastActivity = Date.now();
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) {
      inFlight.add(request);
      lastActivity = Date.now();
    }
  });
  const settle = (request: Request) => {
    if (inFlight.delete(request)) lastActivity = Date.now();
  };
  page.on("requestfinished", settle);
  page.on("requestfailed", settle);
  return () =>
    expect
      .poll(() => inFlight.size === 0 && Date.now() - lastActivity >= API_QUIET_MS, {
        message: "in-flight /api/ requests",
      })
      .toBe(true);
}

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

/** Seeded project the owner sees (TASK-041), whose tab paths must mount their own routes. */
const SEEDED_PROJECT_NAME = "Shared Delivery Platform";

// Private paths behind the `/app` session boundary (TASK-037). More holds Sign
// out since the shell (TASK-038); `hasScreen` marks paths whose screen landed
// (their own specs cover the content); the rest are still placeholders.
// `{projectId}` is the seeded project's id. The project overview (the index of
// the TASK-055 project layout) keeps the project route's id as its hook.
// `ready` is the screen's own loaded state (TASK-070): the shell polls the
// inbox unread count, so the network never has to fall idle and a route is
// done when its screen says so (see `expectAppRouteReady`).
interface AppRoute {
  path: string;
  routeId: string;
  hasScreen?: true;
  holdsSignOut?: true;
  ready?: (main: Locator) => Promise<void>;
}

/** A project tab route is ready once the project has loaded and its tab row shows. */
function projectTabsReady(main: Locator): Promise<void> {
  return expect(main.page().getByRole("navigation", { name: "Project" }).locator("[data-slot=project-tabs]")).toBeVisible();
}

const APP_ROUTES: readonly AppRoute[] = [
  {
    path: "/app",
    routeId: "/app/",
    hasScreen: true,
    ready: async (main) => {
      await expect(main).toHaveAttribute("data-overview-state", /^(ready|no-projects)$/);
      await expect(main.locator("[data-section-state=loading]")).toHaveCount(0);
    },
  },
  {
    path: "/app/work",
    routeId: "/app/work",
    hasScreen: true,
    ready: async (main) => {
      await expect(main).toHaveAttribute("data-my-work-state", /^(ready|nothing-assigned)$/);
      await expect(main.locator("[data-slot=daily-checkin]")).toHaveAttribute(
        "data-checkin-state",
        /^(open|submitted|amended)$/,
      );
    },
  },
  {
    path: "/app/inbox",
    routeId: "/app/inbox",
    hasScreen: true,
    ready: (main) =>
      expect(main.locator("[data-inbox-list-state]")).toHaveAttribute("data-inbox-list-state", /^(ready|empty)$/),
  },
  {
    path: "/app/updates",
    routeId: "/app/updates",
    hasScreen: true,
    ready: (main) => expect(main).toHaveAttribute("data-rollup-state", /^(empty|ready)$/),
  },
  { path: "/app/more", routeId: "/app/more", holdsSignOut: true },
  {
    path: "/app/projects",
    routeId: "/app/projects/",
    hasScreen: true,
    ready: (main) =>
      expect(main.locator("[data-directory-state]")).toHaveAttribute(
        "data-directory-state",
        /^(list|first-run-empty|filtered-empty)$/,
      ),
  },
  {
    path: "/app/projects/{projectId}",
    routeId: "/app/projects/$projectId",
    hasScreen: true,
    ready: (main) => expect(main).toHaveAttribute("data-project-state", "ready"),
  },
  // The project tabs render once the project has loaded (TASK-055 layout).
  {
    path: "/app/projects/{projectId}/tasks",
    routeId: "/app/projects/$projectId/tasks",
    hasScreen: true,
    ready: async (main) => {
      await projectTabsReady(main);
      await expect(main.locator("[data-tasks-content]")).toHaveAttribute("data-tasks-state", /^(ready|empty)$/);
    },
  },
  {
    path: "/app/projects/{projectId}/updates",
    routeId: "/app/projects/$projectId/updates",
    hasScreen: true,
    ready: async (main) => {
      await projectTabsReady(main);
      await expect(main).toHaveAttribute("data-updates-state", /^(empty|ready)$/);
    },
  },
  // Batch 03 project tabs (TASK-089, TASK-090).
  {
    path: "/app/projects/{projectId}/timeline",
    routeId: "/app/projects/$projectId/timeline",
    hasScreen: true,
    ready: async (main) => {
      await projectTabsReady(main);
      await expect(main).toHaveAttribute("data-timeline-state", /^(empty|ready)$/);
    },
  },
  {
    path: "/app/projects/{projectId}/handovers",
    routeId: "/app/projects/$projectId/handovers",
    hasScreen: true,
    ready: async (main) => {
      await projectTabsReady(main);
      await expect(main).toHaveAttribute("data-handovers-state", /^(empty|ready)$/);
    },
  },
  // Batch 04 Client tab (TASK-099): Publication (TASK-103) and Sharing (TASK-104).
  {
    path: "/app/projects/{projectId}/client",
    routeId: "/app/projects/$projectId/client/",
    hasScreen: true,
    ready: async (main) => {
      await projectTabsReady(main);
      await expect(main).toHaveAttribute("data-client-page", "publication");
      await expect(main).toHaveAttribute("data-client-editor-state", "ready");
    },
  },
  {
    path: "/app/projects/{projectId}/client/sharing",
    routeId: "/app/projects/$projectId/client/sharing",
    hasScreen: true,
    ready: async (main) => {
      await projectTabsReady(main);
      await expect(main).toHaveAttribute("data-client-page", "sharing");
      await expect(main).toHaveAttribute("data-sharing-state", "ready");
    },
  },
  {
    path: "/app/tasks/synthetic-task-1",
    routeId: "/app/tasks/$taskId",
    hasScreen: true,
    // An unknown id shows the neutral not-found (TASK-068) from an expected API 404.
    ready: (main) =>
      expect(main.locator("[data-task-detail='page']")).toHaveAttribute("data-task-state", "not-found"),
  },
  {
    path: "/app/settings/members",
    routeId: "/app/settings/members",
    hasScreen: true,
    ready: (main) => expect(main.getByRole("table").first()).toBeVisible(),
  },
  {
    path: "/app/settings/teams",
    routeId: "/app/settings/teams",
    hasScreen: true,
    ready: (main) => expect(main.getByRole("table").first()).toBeVisible(),
  },
  // Batch 03 screens (TASK-088, TASK-090); an unknown team shows the neutral not-found from an expected API 404.
  {
    path: "/app/teams",
    routeId: "/app/teams/",
    hasScreen: true,
    ready: (main) => expect(main).toHaveAttribute("data-teams-state", /^(ready|empty)$/),
  },
  {
    path: "/app/teams/synthetic-team-1",
    routeId: "/app/teams/$teamId",
    hasScreen: true,
    ready: (main) => expect(main).toHaveAttribute("data-team-workspace-state", "not-found"),
  },
  {
    path: "/app/calendar",
    routeId: "/app/calendar",
    hasScreen: true,
    ready: (main) => expect(main).toHaveAttribute("data-calendar-state", /^(ready|empty)$/),
  },
  {
    path: "/app/search",
    routeId: "/app/search",
    hasScreen: true,
    ready: (main) => expect(main).toHaveAttribute("data-search-state", "initial"),
  },
  // Batch 06 module pages (TASK-202), empty until their screens land.
  { path: "/app/knowledge", routeId: "/app/knowledge/" },
  { path: "/app/knowledge/synthetic-document-1", routeId: "/app/knowledge/$documentId" },
  { path: "/app/workflows", routeId: "/app/workflows/" },
  { path: "/app/workflows/synthetic-workflow-1", routeId: "/app/workflows/$workflowId" },
  { path: "/app/workflows/runs/synthetic-run-1", routeId: "/app/workflows/runs/$runId" },
  { path: "/app/clients", routeId: "/app/clients/" },
  { path: "/app/clients/synthetic-client-1", routeId: "/app/clients/$clientId" },
  { path: "/app/requests", routeId: "/app/requests" },
  { path: "/app/projects/{projectId}/workflow", routeId: "/app/projects/$projectId/workflow", ready: projectTabsReady },
  { path: "/app/projects/{projectId}/requests", routeId: "/app/projects/$projectId/requests", ready: projectTabsReady },
];

/** The shell's inbox unread count request (TASK-070), fired once per page load inside `/app`. */
const UNREAD_COUNT_PATH = "/api/v1/inbox/unread-count";

/** Resolves when the next unread-count request has fully finished (body read). */
function unreadCountFinished(page: Page): Promise<unknown> {
  return page.waitForEvent("requestfinished", (request) => new URL(request.url()).pathname === UNREAD_COUNT_PATH);
}

/**
 * A route inside the shell is ready when its screen shows its loaded state
 * (`ready`), no loading state is left in `main`, and the shell's unread-count
 * request finished, so the next `goto` cancels no request (a cancelled request
 * still counts as an error here, on purpose).
 */
async function expectAppRouteReady(
  main: Locator,
  countFinished: Promise<unknown>,
  ready: AppRoute["ready"],
): Promise<void> {
  if (ready !== undefined) {
    await ready(main);
  }
  await expect(main.locator("[aria-busy=true]")).toHaveCount(0);
  await countFinished;
}

/** An unknown project id: the neutral not-found of the project layout, on every tab path. */
const UNKNOWN_PROJECT_PATHS = [
  "/app/projects/synthetic-project-1",
  "/app/projects/synthetic-project-1/tasks",
  "/app/projects/synthetic-project-1/updates",
  "/app/projects/synthetic-project-1/timeline",
  "/app/projects/synthetic-project-1/handovers",
  "/app/projects/synthetic-project-1/client",
  "/app/projects/synthetic-project-1/client/sharing",
  "/app/projects/synthetic-project-1/workflow",
  "/app/projects/synthetic-project-1/requests",
] as const;

async function seededProjectId(): Promise<string> {
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    return (await findProject(owner, SEEDED_PROJECT_NAME)).id;
  } finally {
    await owner.dispose();
  }
}

test("each declared Batch 01, Batch 02, Batch 03, Batch 04 and Batch 06 path mounts its own route", async ({ page }) => {
  const routeIds = [...AUTH_ROUTES, ...APP_ROUTES].map((route) => route.routeId);
  expect(new Set(routeIds).size).toBe(routeIds.length);
  const errors = collectPageErrors(page, { allow404: true });
  const apiSettled = trackApiRequests(page);
  const projectId = await seededProjectId();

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
    const path = route.path.replace("{projectId}", encodeURIComponent(projectId));
    const countFinished = unreadCountFinished(page);
    await page.goto(path);
    const main = page.locator("main[data-route-id]");
    await expect(main, path).toHaveAttribute("data-route-id", route.routeId);
    if (route.holdsSignOut) {
      await expect(main.getByRole("button", { name: "Sign out" }), path).toBeVisible();
    } else if (!route.hasScreen) {
      await expect(main, path).toHaveText("Not available yet");
    }
    await expect(page, path).toHaveTitle("DotTeam");
    await expectAppRouteReady(main, countFinished, route.ready);
    await apiSettled();
  }

  for (const path of UNKNOWN_PROJECT_PATHS) {
    const countFinished = unreadCountFinished(page);
    await page.goto(path);
    const notFound = page.locator("main[data-route-id]");
    await expect(notFound, path).toHaveAttribute("data-route-id", "/app/projects/$projectId");
    await expect(notFound, path).toHaveAttribute("data-project-state", "not-found");
    await expect(page.getByRole("navigation", { name: "Project" }), path).toHaveCount(0);
    expect(await notFound.innerText(), path).not.toContain("synthetic-project-1");
    await expectAppRouteReady(notFound, countFinished, undefined);
    await apiSettled();
  }

  expect(errors).toEqual([]);
});

test("a signed-out visit to a private path lands on /sign-in?next= with that same-origin path", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // The Batch 02 (TASK-055), Batch 03 (TASK-077) and Batch 04 (TASK-099) paths sit behind the same session boundary.
  for (const path of [
    "/app/settings/teams",
    "/app/updates",
    "/app/tasks/synthetic-task-1",
    "/app/projects/synthetic-project-1/tasks",
    "/app/projects/synthetic-project-1/updates",
    "/app/projects/synthetic-project-1/timeline",
    "/app/projects/synthetic-project-1/handovers",
    "/app/projects/synthetic-project-1/client",
    "/app/projects/synthetic-project-1/client/sharing",
    "/app/teams",
    "/app/teams/synthetic-team-1",
    "/app/calendar",
    "/app/search",
    "/app/knowledge/synthetic-document-1",
    "/app/workflows/runs/synthetic-run-1",
    "/app/clients",
    "/app/requests",
    "/app/projects/synthetic-project-1/workflow",
  ]) {
    await page.goto(path);
    await page.waitForURL((url) => url.pathname === "/sign-in");
    const landed = new URL(page.url());
    expect(landed.origin, path).toBe(E2E_ORIGIN);
    expect(landed.searchParams.get("next"), path).toBe(path);
    await expect(page.locator("main[data-route-id]"), path).toHaveAttribute("data-route-id", "/sign-in");
  }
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
