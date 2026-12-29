import { expect, test } from "@playwright/test";
import { createInboxFixture } from "./inbox-fixture";
import { createProject, createTeam, shortId } from "./member-admin-fixture";
import { capabilitiesAnswer, DESKTOP, recordApi, shown, signIn, storeDiscussion, TABS, withApi } from "./messages-fixture";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf } from "./helpers/session-personas";

// TASK-190 (`HM-R5`, `HM-R6`): with every Messages feature off a project has
// no Discussion tab and no Start discussion, the Inbox has no Messages filter,
// and a link to Record decision opens the plain Updates tab. Runs only with
// `DOTTEAM_E2E_MESSAGES=off`.

test("no Discussion tab, no Start discussion, no Record decision and no Messages filter", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  // Its Staff recipient has two updates that are no messages; its project has a posted update.
  const inbox = await createInboxFixture();
  // One project without a discussion, and one that has one from before.
  const quiet = await withApi(OWNER_PERSONA, async (owner) => {
    const team = await createTeam(owner, `Off ${shortId()}`);
    const ownerId = await userIdOf(owner);
    await storeDiscussion(inbox.project.id, ownerId);
    return createProject(owner, { name: `Quiet work ${shortId()}`, teamIds: [team.id], ownerUserId: ownerId });
  });
  const calls = recordApi(page);
  const lists: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/inbox") lists.push(url.search);
  });
  /** A full page load, looked at only after the page knows that rooms are off. */
  async function open(path: string): Promise<void> {
    const answer = capabilitiesAnswer(page);
    await page.goto(path);
    expect(await (await shown(page, answer)).json(), path).toMatchObject({ ok: true, rooms: false });
  }
  for (const viewport of [TABS, DESKTOP]) {
    await page.setViewportSize(viewport);
    await signIn(page.context(), OWNER_PERSONA);
    for (const path of [
      `/app/projects/${quiet.id}`,
      `/app/projects/${inbox.project.id}`,
      `/app/projects/${inbox.project.id}/updates?discussion=a-room&message=a-message`,
    ]) {
      await open(path);
      const tabs = page.getByRole("navigation", { name: "Project", exact: true });
      await expect(tabs.getByRole("link", { name: "Updates" })).toBeVisible();
      await expect(tabs.getByRole("link", { name: "Discussion" })).toHaveCount(0);
      await expect(tabs.getByRole("button", { name: "Start discussion" })).toHaveCount(0);
      if (path.includes("/updates")) await expect(page.locator("[data-updates-state=ready]")).toBeVisible();
      await expect(page.locator("[data-slot=update-composer], [data-slot=decision-source]")).toHaveCount(0);
    }
    await signIn(page.context(), inbox.recipient);
    await open("/app/inbox?tab=updates&filter=messages");
    await expect(page.getByRole("tab", { name: /^Updates/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("button", { name: "Messages" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
    await expect(page.locator("[data-slot=inbox-item][data-kind=mentioned]")).toHaveCount(2);
  }
  // The filter of the address reaches no request.
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.filter((query) => query.includes("filter"))).toEqual([]);
  expect(calls.filter((call) => call.includes("/conversations") && !call.endsWith("/capabilities"))).toEqual([]);
  expect(errors).toEqual([]);
});
