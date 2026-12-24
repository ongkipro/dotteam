import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { publishReaderJourney, READER_HEADLINE } from "./client-journey-network-fixture";
import {
  measureMobileLoads,
  MOBILE_PROFILE,
  MOBILE_RUNS,
  percentile,
  SUMMARY_BUDGET_MS,
  type JourneyLoad,
  type MobileMeasurement,
} from "./client-journey-network-profile";
import { REPO_ROOT } from "./helpers/ui-gate-snapshot";

// TASK-108: the public journey summary on the recorded mobile-network profile,
// 10 cold and 10 warm loads on the small e2e state. The full-volume numbers
// come from `scripts/benchmark-client-journey.mjs`, which runs the same
// measurement. With `CLIENT_JOURNEY_NETWORK_EVIDENCE_DIR` set (relative to the
// repository root) the numbers and a phone screenshot are written there. The
// share token never reaches a title, message or artifact, so traces are off.

test.use({ trace: "off" });
test.describe.configure({ mode: "serial", timeout: 300_000 });

const EVIDENCE_DIR = process.env.CLIENT_JOURNEY_NETWORK_EVIDENCE_DIR
  ? path.resolve(REPO_ROOT, process.env.CLIENT_JOURNEY_NETWORK_EVIDENCE_DIR)
  : null;

let journeyUrl = "";
let measured: MobileMeasurement;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  const journey = await publishReaderJourney(1);
  journeyUrl = `${E2E_ORIGIN}${journey.paths[0]!}`;
  measured = await measureMobileLoads(browser, journeyUrl, MOBILE_RUNS);
});

function p75(loads: readonly JourneyLoad[], metric: "summaryMs" | "lcpMs"): number {
  return Math.round(percentile(loads.map((load) => load[metric]), 0.75));
}

test("the recorded network and CPU profile is active in every run", () => {
  expect(measured.cold).toHaveLength(MOBILE_RUNS);
  expect(measured.warm).toHaveLength(MOBILE_RUNS);
  for (const load of [...measured.cold, ...measured.warm]) {
    expect(load.ttfbMs).toBeGreaterThanOrEqual(MOBILE_PROFILE.latencyMs);
  }
  // A shared host makes one loop noisy; the median still separates 4x from none.
  expect(percentile(measured.cpuSlowdowns, 0.5)).toBeGreaterThan(MOBILE_PROFILE.cpuSlowdown / 2);
});

for (const visit of ["cold", "warm"] as const) {
  test(`${visit}: the summary is visible within ${SUMMARY_BUDGET_MS} ms at p75`, () => {
    const loads = measured[visit];
    console.log(`client-journey-network ${visit}: summary p75 ${p75(loads, "summaryMs")} ms, LCP p75 ${p75(loads, "lcpMs")} ms`);
    expect(p75(loads, "summaryMs")).toBeLessThanOrEqual(SUMMARY_BUDGET_MS);
  });
}

test("the phone shows the published summary in its first viewport", async ({ browser }) => {
  const { viewport, deviceScaleFactor } = MOBILE_PROFILE;
  const context = await browser.newContext({ viewport, deviceScaleFactor, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const response = await page.goto(journeyUrl).catch(() => null);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(READER_HEADLINE);
    await expect(page.locator("[data-cj-summary]")).toBeInViewport({ ratio: 1 });
    if (EVIDENCE_DIR) {
      await mkdir(EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: path.join(EVIDENCE_DIR, "client-journey-390.png") });
      await writeFile(
        path.join(EVIDENCE_DIR, "client-journey-network.json"),
        `${JSON.stringify({ measuredAt: new Date().toISOString(), profile: MOBILE_PROFILE, ...measured }, null, 2)}\n`,
      );
    }
  } finally {
    await context.close();
  }
});
