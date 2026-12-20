import { mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, openPersonaApi } from "./helpers/session-personas";
import {
  createLeaderFixture,
  createProject,
  DESKTOP,
  openMemberAction,
  openMembersPage,
  shortId,
  signIn,
  TABS,
  type Viewport,
} from "./member-admin-fixture";
import { createNeedsOwnerFixture, reassignProjectOwner } from "./project-overview-fixture";

// TASK-053: the `ui.primitives` button and select states on real Batch 01
// screens, per `docs/spec/03` component states (A1a): disabled primary and
// secondary buttons are `text-muted` on `muted` with no opacity reduction,
// outline buttons carry the `control-boundary` border (not the hairline), and
// a long select value ends in an ellipsis before the chevron. TASK-059: a
// disabled input is `text-muted` on `muted` at full opacity with unchanged
// geometry, the destructive button hovers and presses on the solid danger
// tokens, a destructive alert's text is solid danger text, and the offline
// Retry has a `muted` pressed state. With `UI_PRIMITIVES_EVIDENCE_DIR` set,
// each state is also written as a PNG there.

/** `docs/spec/03` token values; the runtime `--color-*` custom properties must resolve to the same colours. */
const MUTED = "rgb(241, 245, 249)";
const TEXT_MUTED = "rgb(89, 106, 130)";
const BRAND = "rgb(79, 70, 229)";
const CANVAS = "rgb(255, 255, 255)";
const DANGER_TEXT = "rgb(185, 28, 28)";
const DANGER_HOVER = "rgb(153, 27, 27)";
const DANGER_PRESSED = "rgb(127, 29, 29)";
const SURFACE = "rgb(248, 250, 252)";
const CONTROL_BOUNDARY = "rgb(124, 140, 163)";
const PROJECTS_PATH = "/api/v1/projects";
const EVIDENCE_DIR = process.env.UI_PRIMITIVES_EVIDENCE_DIR;

test.describe.configure({ mode: "serial" });

/** Computed `rgb(...)` of an A1a custom property (`--color-<token>`), read from the running app. */
async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(--color-${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

async function evidence(page: Page, name: string): Promise<void> {
  if (!EVIDENCE_DIR) return;
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.mouse.move(0, 0);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`) });
}

/** Disabled button contract: `text-muted` on `muted`, no opacity fade, no pointer events. */
async function expectQuietDisabled(page: Page, button: Locator): Promise<void> {
  await expect(button).toBeDisabled();
  expect(await tokenColor(page, "muted")).toBe(MUTED);
  expect(await tokenColor(page, "text-muted")).toBe(TEXT_MUTED);
  await expect(button).toHaveCSS("opacity", "1");
  await expect(button).toHaveCSS("background-color", MUTED);
  await expect(button).toHaveCSS("color", TEXT_MUTED);
  await expect(button).toHaveCSS("pointer-events", "none");
}

test("project overview assign conflict: the disabled primary button is text-muted on muted at full opacity", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await createNeedsOwnerFixture();
  const context = await browser.newContext();
  await signIn(context, OWNER_PERSONA);
  const page = await context.newPage();
  const errors = collectUnexpectedPageErrors(page);
  const ownerApi = await openPersonaApi(OWNER_PERSONA);
  try {
    await page.setViewportSize(DESKTOP);
    await page.goto(`/app/projects/${encodeURIComponent(fixture.conflictProject.id)}`);
    const main = page.locator("main[data-route-id='/app/projects/$projectId']");
    await expect(main).toHaveAttribute("data-project-state", "ready");
    await main.locator("[data-slot=needs-owner-notice]").getByRole("button", { name: "Assign owner" }).click();
    const dialog = page.getByRole("dialog", { name: "Assign accountable owner" });
    await dialog.getByRole("radio", { name: fixture.cto.name }).check();

    // Enabled primary stays white on brand at full opacity (contrast reference).
    const submit = dialog.getByRole("button", { name: "Assign owner" });
    await expect(submit).toBeEnabled();
    await expect(submit).toHaveCSS("opacity", "1");
    await expect(submit).toHaveCSS("background-color", BRAND);
    await expect(submit).toHaveCSS("color", CANVAS);
    await evidence(page, "primary-enabled-assign-1366");

    await reassignProjectOwner(ownerApi, fixture.conflictProject.id, fixture.workspaceOwnerId);
    const conflicted = page.waitForResponse((response) => response.request().method() === "PUT");
    await submit.click();
    expect((await conflicted).status()).toBe(409);
    await expect(dialog.getByRole("alert")).toContainText("This project changed after you opened this dialog.");
    await expectQuietDisabled(page, submit);
    // DEC-029 dialog button geometry is unchanged by the state.
    expect((await submit.boundingBox())?.height).toBe(36);
    await evidence(page, "assign-conflict-disabled-primary-1366");
    expect(errors).toEqual([]);
  } finally {
    await ownerApi.dispose();
    await context.close();
  }
});

test("workspace overview: the disabled Refreshing… secondary button is text-muted on muted; the outline button carries the control boundary", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), OWNER_PERSONA);

  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const continued: Promise<void>[] = [];
  const projectRequests = (url: URL) => url.pathname.startsWith(PROJECTS_PATH);
  const hold = async (route: Route) => {
    const done = released.then(() => route.continue());
    continued.push(done);
    await done;
  };
  await page.route(projectRequests, hold);
  await page.goto("/app");
  const main = page.locator("main[data-route-id='/app/']");
  const refreshing = main.getByRole("button", { name: "Refreshing…" });
  await expectQuietDisabled(page, refreshing);
  await evidence(page, "workspace-refreshing-disabled-secondary-1366");
  release();
  await Promise.all(continued);
  await page.unroute(projectRequests, hold);

  const refresh = main.getByRole("button", { name: "Refresh" });
  await expect(refresh).toBeEnabled();
  const boundary = await tokenColor(page, "control-boundary");
  const hairline = await tokenColor(page, "border");
  expect(boundary).toBe("rgb(124, 140, 163)");
  expect(boundary).not.toBe(hairline);
  await expect(refresh).toHaveCSS("border-top-color", boundary);
  await expect(refresh).toHaveCSS("border-bottom-color", boundary);
  await expect(refresh).toHaveCSS("background-color", CANVAS);
  await expect(refresh).toHaveCSS("opacity", "1");
  expect((await refresh.boundingBox())?.height).toBe(36);
  await evidence(page, "workspace-outline-refresh-1366");
  expect(errors).toEqual([]);
});

test("member admin transfer required: a long new-owner value ends in an ellipsis before the chevron at 390 and 1366", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createLeaderFixture("Primitives");
  const { director, cto, team, project } = fixture;
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  await openMemberAction(page, director.name, "Remove");
  const dialog = page.getByRole("dialog", { name: `Remove ${director.name}` });
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const lateProject = await createProject(owner, {
      name: `Members Primitives Late ${shortId()}`,
      teamIds: [team.id],
      ownerUserId: fixture.directorId,
    });
    const picker = dialog.getByRole("combobox", { name: `New owner for ${project.name}` });
    const longLabel = `${cto.name} · CTO · ${team.name}`;
    await picker.click();
    await page.getByRole("option", { name: longLabel, exact: true }).click();
    await dialog.getByRole("textbox", { name: "Reason" }).fill("Synthetic TASK-053 removal.");
    const refused = page.waitForResponse((response) => {
      const { pathname } = new URL(response.url());
      return pathname.startsWith("/api/v1/members/") && pathname.endsWith("/remove");
    });
    await dialog.getByRole("button", { name: "Remove member" }).click();
    expect((await refused).status()).toBe(422);
    await expect(dialog.getByRole("combobox", { name: `New owner for ${lateProject.name}` })).toHaveAttribute(
      "aria-invalid",
      "true",
    );

    // TASK-059: the refusal alert's text and the destructive button use solid danger tokens, no `/90` tint.
    await expect(dialog.locator("[data-notice=refusal] [data-slot=alert-description]")).toHaveCSS("color", DANGER_TEXT);
    const remove = dialog.getByRole("button", { name: "Remove member" });
    await expect(remove).toHaveCSS("background-color", DANGER_TEXT);
    await remove.hover();
    await expect(remove).toHaveCSS("background-color", DANGER_HOVER);
    await page.mouse.down();
    await expect(remove).toHaveCSS("background-color", DANGER_PRESSED);
    await expect(remove).toHaveCSS("opacity", "1");
    await evidence(page, "member-admin-destructive-pressed-1366");
    // Release outside the button, so nothing is submitted.
    await page.mouse.move(0, 0);
    await page.mouse.up();

    const value = picker.locator("[data-slot=select-value]");
    for (const viewport of [DESKTOP, TABS] as Viewport[]) {
      await page.setViewportSize(viewport);
      // The full label stays in the DOM (and the accessible tree); only the painted line is cut.
      await expect(value).toHaveText(longLabel);
      await expect(value).toHaveCSS("text-overflow", "ellipsis");
      await expect(value).toHaveCSS("white-space", "nowrap");
      await expect(value).toHaveCSS("overflow-x", "hidden");
      const box = await value.evaluate((el) => {
        const chevron = el.parentElement?.querySelector(":scope > svg");
        return {
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          right: el.getBoundingClientRect().right,
          chevronLeft: chevron?.getBoundingClientRect().left ?? Number.NaN,
        };
      });
      expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
      expect(box.right).toBeLessThanOrEqual(box.chevronLeft);
      // DEC-029: owner pickers stay 44 px below 768 px and 36 px from 768 px.
      expect((await picker.boundingBox())?.height).toBe(viewport.width < 768 ? 44 : 36);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await evidence(page, `member-admin-transfer-required-ellipsis-${viewport.width}`);
    }
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("a disabled input is text-muted on the muted surface at opacity 1, with unchanged geometry", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  for (const viewport of [DESKTOP, TABS] as Viewport[]) {
    await page.setViewportSize(viewport);
    await page.goto("/sign-in");
    const email = page.getByLabel("Email");
    await email.fill("synthetic@example.test");
    await expect(email).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const enabledBox = await email.boundingBox();
    // The `ui.primitives` input in the disabled state (no Batch 01 screen disables one yet).
    await email.evaluate((input: HTMLInputElement) => {
      input.disabled = true;
    });
    await expect(email).toBeDisabled();
    expect(await tokenColor(page, "muted")).toBe(MUTED);
    await expect(email).toHaveCSS("opacity", "1");
    await expect(email).toHaveCSS("background-color", MUTED);
    await expect(email).toHaveCSS("color", TEXT_MUTED);
    await expect(email).toHaveCSS("cursor", "not-allowed");
    // Geometry unchanged by the state; the control boundary stays.
    expect(await email.boundingBox()).toEqual(enabledBox);
    await expect(email).toHaveCSS("border-top-color", CONTROL_BOUNDARY);
    await evidence(page, `disabled-input-${viewport.width}`);
  }
  expect(errors).toEqual([]);
});

test("the offline page Retry: hover surface, pressed muted, control boundary and height unchanged", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  for (const viewport of [DESKTOP, TABS] as Viewport[]) {
    await page.setViewportSize(viewport);
    await page.goto("/offline");
    const retry = page.getByRole("link", { name: "Retry" });
    await expect(retry).toHaveCSS("background-color", CANVAS);
    const height = (await retry.boundingBox())?.height;
    expect(height).toBe(viewport.width < 768 ? 44 : 36);
    await retry.hover();
    await expect(retry).toHaveCSS("background-color", SURFACE);
    await page.mouse.down();
    await expect(retry).toHaveCSS("background-color", MUTED);
    await expect(retry).toHaveCSS("border-top-color", CONTROL_BOUNDARY);
    await expect(retry).toHaveCSS("opacity", "1");
    expect((await retry.boundingBox())?.height).toBe(height);
    await evidence(page, `offline-retry-pressed-${viewport.width}`);
    // Release away from the link, so it does not navigate.
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  expect(errors).toEqual([]);
});
