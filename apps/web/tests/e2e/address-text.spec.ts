import { randomInt } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { signInPersona, useSyntheticClientIp, userIdOf, OWNER_PERSONA } from "./helpers/session-personas";
import { addTeamMember, commandHeaders, createProject, createTeam, shortId } from "./member-admin-fixture";
import { invite, withApi } from "./messages-fixture";

// REPAIR-SEARCH-DIGITS: a word in an address that looks like a number, a flag
// or nothing at all is a word: typed, shared, loaded again and after sign-in.

const SEARCH_API = "/api/v1/search";
const searchField = (page: Page) => page.locator("main[data-route-id='/app/search']").getByLabel("Search", { exact: true });

/** The words that the page asked the server for. */
function askedWords(page: Page, pathname: string): (string | null)[] {
  const words: (string | null)[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === pathname) words.push(url.searchParams.get("q"));
  });
  return words;
}

test("global search reads any word of an address as it stands, also after a reload", async ({ page }) => {
  test.setTimeout(120_000);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), OWNER_PERSONA);
  const asked = askedWords(page, SEARCH_API);
  for (const word of ["2026", "0012", "1e5", "true", "null", "12345678901234567890"]) {
    // Bare as a person types it, and quoted as the app writes it.
    for (const written of [word, `%22${word}%22`]) {
      asked.length = 0;
      await page.goto(`/app/search?q=${written}&includeClosed=true`);
      await expect(searchField(page)).toHaveValue(word);
      await expect(page.locator("main[data-search-state]")).toHaveAttribute("data-search-state", /^(results|empty)$/);
      await expect(page.locator("main[data-search-state]")).toHaveAttribute("data-include-closed", "true");
      await page.reload();
      await expect(searchField(page)).toHaveValue(word);
      await expect(page.locator("main[data-search-state]")).toHaveAttribute("data-search-state", /^(results|empty)$/);
      expect(asked.length).toBeGreaterThan(1);
      expect(new Set(asked)).toEqual(new Set([word]));
    }
  }
});

test("a shared address with a number finds its task after sign-in, beside a number that is meant as one", async ({ page }) => {
  // 20 digits, more than a number can hold.
  const digits = `9${Array.from({ length: 19 }, () => randomInt(0, 10)).join("")}`;
  const { staff, projectId, title } = await withApi(OWNER_PERSONA, async (owner) => {
    const person = await invite(owner, "staff", "Nina Numbers");
    const team = await createTeam(owner, `Numbers ${shortId()}`);
    await addTeamMember(owner, team, await withApi(person, userIdOf));
    const project = await createProject(owner, { name: `Numbers ${shortId()}`, teamIds: [team.id], ownerUserId: await userIdOf(owner) });
    const create = async (name: string, priority: number) => {
      const response = await owner.post(`/api/v1/projects/${project.id}/tasks`, { headers: commandHeaders(), data: { title: name, priority } });
      expect(response.status(), await response.text()).toBe(201);
    };
    await create(`Invoice ${digits}`, 1);
    await create(`Old invoice ${digits}`, 2);
    await create("Another task", 1);
    return { staff: person, projectId: project.id, title: `Invoice ${digits}` };
  });
  await useSyntheticClientIp(page.context());
  await page.goto(`/app/projects/${projectId}/tasks?q=${digits}&priority=1`);
  await page.waitForURL((url) => url.pathname === "/sign-in");
  await page.getByLabel("Email").fill(staff.email);
  await page.getByLabel("Password").fill(staff.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  const main = page.locator("main[data-route-id='/app/projects/$projectId/tasks']");
  const only = async () => {
    await expect(main.getByRole("searchbox", { name: "Search tasks by title" })).toHaveValue(digits);
    await expect(main.locator("[data-filter-chip=Priority]")).toHaveText(/Priority: P1 High/);
    await expect(main.locator("[data-slot=data-table] tbody tr")).toHaveCount(1);
    await expect(main.locator("[data-slot=data-table] tbody tr")).toContainText(title);
  };
  await page.setViewportSize({ width: 1366, height: 768 });
  await only();
  await page.reload();
  await only();
});
