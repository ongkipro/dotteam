import { expect, test } from "@playwright/test";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf } from "./helpers/session-personas";
import { createProject, createTeam, shortId } from "./member-admin-fixture";
import { assignTask, capabilitiesAnswer, comeBack, DESKTOP, recordApi, shown, signIn, storeDiscussion, TABS, withApi } from "./messages-fixture";

// TASK-118 (`HM-R5`, `HM-R6`): with every Messages feature off the attention
// screens show their work, ask for no room and no save, and report no failure.
// Runs only with `DOTTEAM_E2E_MESSAGES=off`.

test("Overview, My Work, Teams and Inbox work without a room, a save or a failure", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const { team, title } = await withApi(OWNER_PERSONA, async (owner) => {
    const ownerId = await userIdOf(owner);
    const made = await createTeam(owner, `Off ${shortId()}`);
    const project = await createProject(owner, { name: `Quiet work ${shortId()}`, teamIds: [made.id], ownerUserId: ownerId });
    // From a time when rooms were on.
    await storeDiscussion(project.id, ownerId);
    const name = `Plain task ${shortId()}`;
    await assignTask(owner, project.id, name, ownerId);
    return { team: made, title: name };
  });
  await signIn(page.context(), OWNER_PERSONA);
  const calls = recordApi(page);
  const screens = [
    ["/app", "[data-overview-section=my-next-work][data-section-state=ready]"],
    ["/app/work", "[data-my-work-state=ready]"],
    ["/app/teams", "[data-teams-state=ready]"],
    [`/app/teams/${team.id}`, "[data-team-workspace-state=ready]"],
    ["/app/inbox?tab=updates&filter=messages", "[data-inbox-list-state=ready], [data-inbox-list-state=empty]"],
  ] as const;
  for (const viewport of [TABS, DESKTOP]) {
    await page.setViewportSize(viewport);
    for (const [path, ready] of screens) {
      // The list of teams has no part of Messages, so on a phone nothing asks.
      const answer = path === "/app/teams" ? null : capabilitiesAnswer(page);
      await page.goto(path);
      if (answer !== null) expect(await (await shown(page, answer)).json(), path).toMatchObject({ ok: true, rooms: false, saves: false });
      const main = page.locator("main");
      await expect(page.locator(ready).first(), path).toBeVisible();
      await comeBack(page);
      if (path === "/app/work") await expect(main).toContainText(title);
      await expect(page.locator("[data-overview-section=conversations], [data-saved-section], [data-team-section=channels]"), path).toHaveCount(0);
      await expect(main.getByText(/conversation|saved message|channels|messages/i), path).toHaveCount(0);
      await expect(main.getByText(/could not/i), path).toHaveCount(0);
      await expect(main.getByRole("alert"), path).toHaveCount(0);
      await expect(main, path).not.toContainText(/\bRp\b|\bIDR\b/);
    }
  }
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.filter((call) => /\/conversations(?!\/capabilities)|\/messages\//.test(call))).toEqual([]);
  expect(errors).toEqual([]);
});
