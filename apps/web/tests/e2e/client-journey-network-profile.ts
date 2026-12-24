import type { Browser, CDPSession, Page } from "@playwright/test";

// TASK-108: the recorded mobile-network profile of the public journey page and
// its measurement (`B04-L1-13`, `docs/spec/12` "First useful view"). Shared by
// `client-journey-network-summary.spec.ts` and
// `scripts/benchmark-client-journey.mjs`, which Node loads directly: type-only
// imports and erasable TypeScript only. Results hold numbers, never a URL,
// because the page address is a secret.

/** Fixed by `B04-L1-13`; never tune it to pass a budget. */
export const MOBILE_PROFILE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  latencyMs: 150,
  downloadBitsPerSecond: 1_600_000,
  uploadBitsPerSecond: 750_000,
  cpuSlowdown: 4,
} as const;

/** Summary visible on the mobile profile, p75 (`docs/spec/12`). */
export const SUMMARY_BUDGET_MS = 3_000;
/** Cold and warm runs each. */
export const MOBILE_RUNS = 10;

const LOAD_TIMEOUT_MS = 30_000;
/** LCP candidates are read this long after the load event. */
const LCP_SETTLE_MS = 1_000;

/** One page load; milliseconds since navigation start. */
export interface JourneyLoad {
  /** The frame after the one that first laid out the complete `[data-cj-summary]` section, never before `fcpMs`. */
  summaryMs: number;
  lcpMs: number;
  fcpMs: number;
  /** Response start; at least `latencyMs` when the network profile is active. */
  ttfbMs: number;
  loadMs: number;
  documentBytes: number;
  /** Deliverable media requested before the timings were read. */
  mediaRequests: number;
}

export interface MobileMeasurement {
  cold: JourneyLoad[];
  warm: JourneyLoad[];
  /** Measured slowdown of a fixed CPU loop, per run (nominal `cpuSlowdown`). */
  cpuSlowdowns: number[];
}

/** Nearest-rank percentile (`fraction` 0-1) of unsorted `values`; `NaN` without values. */
export function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length, Math.max(1, Math.ceil(fraction * sorted.length))) - 1] ?? Number.NaN;
}

interface JourneyTimings {
  summaryMs: number | null;
  lcpMs: number | null;
}

/** Runs before the page's own code; CDP injection is not subject to the page CSP. */
function observeJourney(): void {
  const timings: JourneyTimings = { summaryMs: null, lcpMs: null };
  (window as unknown as { __journeyTimings: JourneyTimings }).__journeyTimings = timings;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) timings.lcpMs = entry.startTime;
  }).observe({ type: "largest-contentful-paint", buffered: true });
  const watch = () => {
    const summary = document.querySelector("[data-cj-summary]");
    // Complete once something follows it or parsing ended; visible once it has a box in the viewport.
    const complete = summary !== null && (summary.nextElementSibling !== null || document.readyState !== "loading");
    const box = complete ? summary.getBoundingClientRect() : null;
    if (box !== null && box.height > 0 && box.top < window.innerHeight) {
      requestAnimationFrame(() => {
        timings.summaryMs = performance.now();
      });
      return;
    }
    requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
}

/** Milliseconds of a fixed CPU loop, median of five. */
function cpuLoopMs(page: Page): Promise<number> {
  return page.evaluate(() => {
    const times: number[] = [];
    for (let round = 0; round < 5; round += 1) {
      const start = performance.now();
      let value = 1;
      for (let index = 0; index < 4_000_000; index += 1) value = (value * 31 + index) % 1_000_003;
      times.push(performance.now() - start + (value < 0 ? 1 : 0));
    }
    return times.sort((a, b) => a - b)[2]!;
  });
}

async function applyProfile(session: CDPSession): Promise<void> {
  await session.send("Network.enable");
  await session.send("Network.emulateNetworkConditionsByRule", {
    matchedNetworkConditions: [
      {
        urlPattern: "",
        latency: MOBILE_PROFILE.latencyMs,
        downloadThroughput: MOBILE_PROFILE.downloadBitsPerSecond / 8,
        uploadThroughput: MOBILE_PROFILE.uploadBitsPerSecond / 8,
      },
    ],
  });
  await session.send("Emulation.setCPUThrottlingRate", { rate: MOBILE_PROFILE.cpuSlowdown });
}

async function loadJourney(page: Page, url: string): Promise<JourneyLoad> {
  await page.goto("about:blank");
  const response = await page.goto(url, { waitUntil: "load", timeout: LOAD_TIMEOUT_MS }).catch((error: Error) => {
    throw new Error(error.message.replaceAll(url, "<journey page>").replaceAll(new URL(url).pathname, "<journey page>"));
  });
  if (response?.status() !== 200) throw new Error(`journey page answered ${response?.status() ?? "nothing"}`);
  await page.waitForTimeout(LCP_SETTLE_MS);
  const load = await page.evaluate(() => {
    const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    const timings = (window as unknown as { __journeyTimings: JourneyTimings }).__journeyTimings;
    return {
      summaryMs: timings.summaryMs,
      lcpMs: timings.lcpMs,
      fcpMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null,
      ttfbMs: navigation!.responseStart,
      loadMs: navigation!.loadEventEnd,
      documentBytes: navigation!.transferSize,
      mediaRequests: performance.getEntriesByType("resource").filter((entry) => entry.name.includes("/assets/")).length,
    };
  });
  const { summaryMs, lcpMs, fcpMs } = load;
  if (summaryMs === null || lcpMs === null || fcpMs === null) {
    throw new Error(`journey page never showed its summary (summary ${summaryMs}, LCP ${lcpMs}, FCP ${fcpMs})`);
  }
  // A frame callback runs just before its paint, so nothing counts as visible before the first contentful paint.
  return { ...load, summaryMs: Math.max(summaryMs, fcpMs), lcpMs, fcpMs };
}

/**
 * `runs` times: a fresh browser context (empty cache) opens `url` cold, then
 * opens it again warm, both under {@link MOBILE_PROFILE}.
 */
export async function measureMobileLoads(browser: Browser, url: string, runs: number): Promise<MobileMeasurement> {
  const result: MobileMeasurement = { cold: [], warm: [], cpuSlowdowns: [] };
  for (let run = 0; run < runs; run += 1) {
    const context = await browser.newContext({
      viewport: MOBILE_PROFILE.viewport,
      deviceScaleFactor: MOBILE_PROFILE.deviceScaleFactor,
      isMobile: true,
      hasTouch: true,
    });
    try {
      const page = await context.newPage();
      const unthrottledMs = await cpuLoopMs(page);
      const session = await context.newCDPSession(page);
      await applyProfile(session);
      result.cpuSlowdowns.push((await cpuLoopMs(page)) / unthrottledMs);
      await page.addInitScript(observeJourney);
      result.cold.push(await loadJourney(page, url));
      result.warm.push(await loadJourney(page, url));
    } finally {
      await context.close();
    }
  }
  return result;
}
