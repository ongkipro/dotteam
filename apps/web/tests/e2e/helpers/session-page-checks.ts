import { expect, type Locator, type Page } from "@playwright/test";

// Page-level probes shared by the TASK-037 `session-*` specs.

/** The page `main` of an auth page or of the access-removed screen. */
export function authMain(page: Page): Locator {
  return page.locator("main[data-auth-state]");
}

/**
 * Console errors, uncaught page errors and failed requests. Not collected:
 * Chrome's "Failed to load resource" line for every `4xx` fetch (the specs
 * expect those refusals), requests aborted by a page load the spec caused,
 * and console lines starting with one of `expectedConsolePrefixes`.
 */
export function collectUnexpectedPageErrors(
  page: Page,
  expectedConsolePrefixes: readonly string[] = [],
): string[] {
  const errors: string[] = [];
  const expected = ["Failed to load resource", ...expectedConsolePrefixes];
  page.on("console", (message) => {
    if (message.type() === "error" && !expected.some((prefix) => message.text().startsWith(prefix))) {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "";
    if (failure !== "net::ERR_ABORTED") {
      errors.push(`requestfailed: ${request.url()} ${failure}`);
    }
  });
  return errors;
}

export interface HeldRequest {
  /** Resolves once the browser sent the request and it is being held. */
  arrived: Promise<void>;
  /** Lets the held request continue to the Worker. */
  release(): Promise<void>;
}

/** Holds the next request to `pathname` so the page's submitting state can be observed. */
export async function holdNextRequest(page: Page, pathname: string): Promise<HeldRequest> {
  let markArrived!: () => void;
  let markReleased!: () => void;
  const arrived = new Promise<void>((resolve) => (markArrived = resolve));
  const released = new Promise<void>((resolve) => (markReleased = resolve));
  const matcher = (url: URL) => url.pathname === pathname;
  await page.route(
    matcher,
    async (route) => {
      markArrived();
      await released;
      await route.continue();
    },
    { times: 1 },
  );
  return {
    arrived,
    release: async () => {
      markReleased();
    },
  };
}

/** Records every request URL, Referer and console line of a page, for token exposure checks. */
export function recordPageTraffic(page: Page): { urls: string[]; referers: string[]; console: string[] } {
  const traffic = { urls: [] as string[], referers: [] as string[], console: [] as string[] };
  page.on("request", (request) => {
    traffic.urls.push(request.url());
    const referer = request.headers()["referer"];
    if (referer) traffic.referers.push(referer);
  });
  page.on("console", (message) => traffic.console.push(message.text()));
  return traffic;
}

/**
 * Asserts a hand-off token reached no query string, address bar, history
 * state, Web Storage, script-readable cookie, request URL, Referer or console
 * line (TASK-037 Reopen Condition).
 */
export async function expectTokenNotExposed(
  page: Page,
  traffic: { urls: string[]; referers: string[]; console: string[] },
  token: string,
): Promise<void> {
  const encoded = encodeURIComponent(token);
  const leaks = (value: string) => value.includes(token) || value.includes(encoded);

  expect(leaks(page.url()), "address bar").toBe(false);
  const browserState = await page.evaluate(() => {
    const storage = (store: Storage) =>
      Array.from({ length: store.length }, (_, index) => {
        const key = store.key(index) ?? "";
        return `${key}=${store.getItem(key) ?? ""}`;
      });
    return {
      search: window.location.search,
      hash: window.location.hash,
      historyState: JSON.stringify(window.history.state ?? null),
      localStorage: storage(window.localStorage),
      sessionStorage: storage(window.sessionStorage),
      cookie: document.cookie,
    };
  });
  expect(browserState.hash, "fragment still in the address bar").toBe("");
  expect(leaks(browserState.search), "location.search").toBe(false);
  expect(leaks(browserState.historyState), "history.state").toBe(false);
  expect(browserState.localStorage.filter(leaks), "localStorage").toEqual([]);
  expect(browserState.sessionStorage.filter(leaks), "sessionStorage").toEqual([]);
  expect(leaks(browserState.cookie), "document.cookie").toBe(false);
  expect(traffic.urls.filter(leaks), "request URLs").toEqual([]);
  expect(traffic.referers.filter(leaks), "Referer headers").toEqual([]);
  expect(traffic.console.filter(leaks), "console output").toEqual([]);
}
