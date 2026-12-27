import { expect, test } from "@playwright/test";
import { capabilitiesAnswer, DESKTOP, recordApi, shown, signIn, TABS } from "./messages-fixture";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA } from "./helpers/session-personas";

// TASK-114 (`HM-R5`, `HM-R6`): with every Messages feature off the shell has no
// entry, the routes show the neutral unavailable state, and the client asks
// for nothing but the capabilities. Runs only with `DOTTEAM_E2E_MESSAGES=off`.

test("no Messages entry on desktop or mobile, and the routes are not available", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const calls = recordApi(page);
  /** A full page load, looked at only after the page knows that rooms are off. */
  async function open(path: string): Promise<void> {
    const answer = capabilitiesAnswer(page);
    await page.goto(path);
    expect(await (await shown(page, answer)).json(), path).toMatchObject({ ok: true, rooms: false });
  }
  await signIn(page.context(), OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await open("/app/work");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(nav.getByRole("link", { name: "Inbox" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Messages" })).toHaveCount(0);

  await page.setViewportSize(TABS);
  await open("/app/more");
  await expect(page.getByRole("navigation", { name: "More destinations" }).getByRole("link").first()).toHaveText("Updates");
  await expect(page.getByRole("link", { name: "Messages" })).toHaveCount(0);

  for (const viewport of [TABS, DESKTOP]) {
    await page.setViewportSize(viewport);
    for (const path of ["/app/messages", "/app/messages/any-room"]) {
      await open(path);
      await expect(page.locator("main"), path).toHaveText("This page is not available.");
      await expect(page.locator("[data-slot=shell-title]"), path).toHaveCount(0);
    }
  }
  expect(calls.filter((call) => call.includes("/conversations") && !call.endsWith("/capabilities"))).toEqual([]);
  expect(calls.filter((call) => call.endsWith("/teams"))).toEqual([]);
  expect(errors).toEqual([]);
});
