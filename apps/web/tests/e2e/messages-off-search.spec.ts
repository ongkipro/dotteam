import { expect, test } from "@playwright/test";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA } from "./helpers/session-personas";
import { capabilitiesAnswer, DESKTOP, shown, signIn, TABS } from "./messages-fixture";

// TASK-192 (`HM-R5`, `HM-R6`): with `messageSearch` off Search has no Messages
// type, says nothing of messages and asks for none, also when the address
// names the type. Runs only with `DOTTEAM_E2E_MESSAGES=off`.

test("Search has its six types and asks for no messages", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const searches: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/search") searches.push(url.searchParams.get("type") ?? "all");
  });
  await signIn(page.context(), OWNER_PERSONA);
  for (const viewport of [TABS, DESKTOP]) {
    await page.setViewportSize(viewport);
    for (const path of ["/app/search?q=launch", "/app/search?q=launch&type=message"]) {
      const answer = capabilitiesAnswer(page);
      await page.goto(path);
      expect(await (await shown(page, answer)).json(), path).toMatchObject({ ok: true, messageSearch: false });
      const main = page.locator("main[data-route-id='/app/search']");
      await expect(main).toHaveAttribute("data-search-state", "results");
      await expect(main.getByRole("tab")).toHaveText([/^All/, /^Projects/, /^Tasks/, /^Milestones/, /^Updates/, /^Handovers/]);
      await expect(main.getByRole("tab", { name: /^All/ })).toHaveAttribute("aria-selected", "true");
      await expect(main.locator("[data-search-result]").first()).toBeVisible();
      await expect(main.locator("[data-search-result=message], [data-slot=message-results]")).toHaveCount(0);
      await expect(main.getByText("Projects, tasks, milestones, updates and handovers you can see.")).toBeVisible();
      await expect(main.getByRole("alert")).toHaveCount(0);
    }
  }
  // A new query asks for the other types only.
  const before = searches.length;
  const answer = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/v1/search" && url.searchParams.get("q") === "review";
  });
  await page.getByLabel("Search", { exact: true }).fill("review");
  await shown(page, answer);
  await expect(page.locator("main[data-route-id='/app/search']")).toHaveAttribute("data-search-state", /^(results|empty)$/);
  expect(searches.slice(before)).toEqual(["all"]);
  expect(searches.filter((type) => type === "message")).toEqual([]);
  expect(errors).toEqual([]);
});
