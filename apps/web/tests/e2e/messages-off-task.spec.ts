import { expect, test } from "@playwright/test";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf } from "./helpers/session-personas";
import { commandHeaders, createProject, createTeam, shortId } from "./member-admin-fixture";
import { capabilitiesAnswer, DESKTOP, recordApi, shown, signIn, storeTaskSource, TABS, withApi } from "./messages-fixture";

// TASK-116 (`HM-R5`, `HM-R6`): with every Messages feature off a task that was
// made from a message shows nothing of it and asks nothing, a new task is a
// plain one, and there is no list of saved messages. Runs only with
// `DOTTEAM_E2E_MESSAGES=off`.

test("task detail asks for no source, a new task names none, and Saved does not exist", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const { project, taskId, title } = await withApi(OWNER_PERSONA, async (owner) => {
    const ownerId = await userIdOf(owner);
    const team = await createTeam(owner, `Off ${shortId()}`);
    const made = await createProject(owner, { name: `Quiet work ${shortId()}`, teamIds: [team.id], ownerUserId: ownerId });
    const name = `Old linked task ${shortId()}`;
    const response = await owner.post(`/api/v1/projects/${made.id}/tasks`, { headers: commandHeaders(), data: { title: name } });
    expect(response.status(), await response.text()).toBe(201);
    const { task } = (await response.json()) as { task: { id: string } };
    // From a time when the feature was on.
    await storeTaskSource(made.id, ownerId, task.id);
    return { project: made, taskId: task.id, title: name };
  });
  await signIn(page.context(), OWNER_PERSONA);
  const calls = recordApi(page);
  async function open(path: string): Promise<void> {
    const answer = capabilitiesAnswer(page);
    await page.goto(path);
    expect(await (await shown(page, answer)).json(), path).toMatchObject({ ok: true, saves: false, taskLinking: false });
  }
  for (const viewport of [TABS, DESKTOP]) {
    await page.setViewportSize(viewport);
    for (const path of [`/app/tasks/${taskId}`, `/app/projects/${project.id}/tasks?task=${taskId}`]) {
      await open(path);
      await expect(page.locator("[data-task-state=ready]")).toBeVisible();
      await expect(page.getByRole("heading", { name: title }).first()).toBeVisible();
      await expect(page.locator("[data-task-source]")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Open source" })).toHaveCount(0);
    }
    await open("/app/messages/saved");
    await expect(page.getByText("This page is not available.")).toBeVisible();
    await expect(page.locator("[data-saved-state], [data-slot=saved-link]")).toHaveCount(0);
  }

  await open(`/app/projects/${project.id}/tasks`);
  await page.getByRole("button", { name: "New task" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("[data-slot=task-source-preview], [data-slot=task-audience]")).toHaveCount(0);
  await dialog.getByLabel("Title").fill("A plain task");
  const creating = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith(`/projects/${project.id}/tasks`));
  await dialog.getByRole("button", { name: "Create task" }).click();
  expect(Object.keys((await creating).postDataJSON() as object).sort()).toEqual(["priority", "title"]);
  await expect(dialog).toHaveCount(0);

  const feature = /\/source$|\/task-audience$|\/messages\/|\/conversations(?!\/capabilities)/;
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.filter((call) => feature.test(call))).toEqual([]);
  expect(errors).toEqual([]);
});
