import { expect, test } from "@playwright/test";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf } from "./helpers/session-personas";
import { createProject, createTeam, shortId } from "./member-admin-fixture";
import { capabilitiesAnswer, comeBack, DESKTOP, recordApi, ROOMS_API, shown, signIn, storeDiscussion, TABS, withApi } from "./messages-fixture";

// TASK-120 (`HM-R5`, `HM-R6`): with every Messages feature off the palette has
// projects, pages and the other commands, and nothing of Messages. Runs only
// with `DOTTEAM_E2E_MESSAGES=off`.

test("the palette has no message command, asks for no room and reports no failure", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const project = await withApi(OWNER_PERSONA, async (owner) => {
    const ownerId = await userIdOf(owner);
    const team = await createTeam(owner, `Off ${shortId()}`);
    const made = await createProject(owner, { name: `Silent work ${shortId()}`, teamIds: [team.id], ownerUserId: ownerId });
    // From a time when rooms were on.
    await storeDiscussion(made.id, ownerId);
    return made;
  });
  await signIn(page.context(), OWNER_PERSONA);
  const calls = recordApi(page);
  const palette = page.getByRole("dialog", { name: "Shortcuts" });
  const field = palette.getByRole("combobox");
  const option = (key: string) => palette.locator(`[data-shortcut="${key}"]`);
  for (const viewport of [TABS, DESKTOP]) {
    await page.setViewportSize(viewport);
    await page.goto("/app/updates");
    const answer = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/projects");
    const known = viewport === TABS ? capabilitiesAnswer(page) : null;
    await page.getByRole("button", { name: "Shortcuts", exact: true }).click();
    await shown(page, answer);
    if (known !== null) await shown(page, known);
    await expect(palette.locator("[data-slot=shortcuts-note]")).toHaveText("What you open in this session shows here.");
    await expect(palette.getByRole("option")).toHaveText(["New project"]);
    for (const text of ["message", "channel", "saved", "conversation"]) {
      await field.fill(text);
      await expect(palette.getByRole("option")).toHaveText([`Search everything for “${text}”`]);
    }
    await field.fill(project.name);
    await expect(palette.getByRole("option")).toHaveText([project.name, `Search everything for “${project.name}”`]);
    await option(`match-project-${project.id}`).click();
    await expect(page).toHaveURL(new RegExp(`/app/projects/${project.id}$`));
    await page.getByRole("button", { name: "Shortcuts", exact: true }).click();
    await expect(option(`recent-project-${project.id}`)).toBeVisible();
    const answers = ["/api/v1/me", "/api/v1/projects"].map((path) =>
      page.waitForResponse((response) => new URL(response.url()).pathname === path),
    );
    await comeBack(page);
    for (const refreshed of answers) await shown(page, refreshed);
    await expect(palette.getByRole("alert")).toHaveCount(0);
    await expect(palette).not.toContainText(/conversation|message|channel/i);
  }
  expect(calls).toContain(`GET ${ROOMS_API}/capabilities`);
  expect(calls.filter((call) => /\/conversations(?!\/capabilities)|\/messages\//.test(call))).toEqual([]);
  expect(errors).toEqual([]);
});
