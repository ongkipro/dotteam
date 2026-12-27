import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, openPersonaApi, userIdOf } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import {
  createProject,
  createTeam,
  openMemberAction,
  openMembersPage,
  shortId,
  signIn,
} from "./member-admin-fixture";
import { findProject } from "./project-overview-fixture";
import { createSharingFixture, createSharingProject, sharingPath } from "./client-sharing-fixture";
import { commandHeaders } from "./task-detail-fixture";

// REPAIR-UI-DIALOG-CONTROLS: proves the shared pinned-footer dialog frame
// (`responsive-dialog.tsx`) keeps title, Cancel/Close and submit inside both
// `390x844` and `390x600` (on-screen keyboard) viewports before any scroll,
// with a long scrolling body; proves focused fields and footer buttons stay
// reachable together at `390x600`; and proves mobile touch-target sizes (>= 44 px),
// `16 px` mobile field text, state tokens and unchanged `md`+ desktop geometry.

const MOBILE = { width: 390, height: 844 } as const;
const KEYBOARD = { width: 390, height: 600 } as const;
const TABLET = { width: 768, height: 1024 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;

const GATE_GROUP = "dialog-footer";
const SHOTS_DIR = process.env.REPAIR_SHOTS_DIR;

const BRAND = "rgb(79, 70, 229)";
const BRAND_HOVER = "rgb(67, 56, 202)";
const BRAND_PRESSED = "rgb(55, 48, 163)";
const CANVAS = "rgb(255, 255, 255)";
const SURFACE = "rgb(248, 250, 252)";
const MUTED = "rgb(241, 245, 249)";
const TEXT = "rgb(23, 32, 51)";
const TEXT_SECONDARY = "rgb(71, 85, 105)";
const CONTROL_BOUNDARY = "rgb(124, 140, 163)";

const BODY_SELECTOR =
  "[data-slot=responsive-dialog-body], [data-slot=timeline-dialog-body], [data-slot=project-teams-body]";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
});

async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await settle(page);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

function syntheticOwnedProjects(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(2, "0");
    return {
      id: `synthetic-owned-project-${n}`,
      name: `Synthetic Owned Project ${n} Delivery Rollout`,
      lifecycle: index % 2 === 0 ? "active" : "draft",
      needsOwner: false,
      version: 1,
      teamIds: ["synthetic-team-01"],
    };
  });
}

interface PinnedFrameOptions {
  label: string;
  cancel: Locator;
  submit?: Locator;
  bodySelector?: string;
  expectScrolls: boolean;
  focusLocator?: Locator;
  shotPrefix?: string;
}

async function expectPinnedFrame(page: Page, dialog: Locator, options: PinnedFrameOptions): Promise<void> {
  const { label, cancel, submit, bodySelector = BODY_SELECTOR, expectScrolls, focusLocator, shotPrefix } = options;
  for (const viewport of [MOBILE, KEYBOARD] as const) {
    await page.setViewportSize(viewport);
    await settle(page);
    await dialog.evaluate((node) => {
      for (const el of [node, ...node.querySelectorAll("*")]) el.scrollTop = 0;
    });
    const dialogBox = (await dialog.boundingBox())!;
    expect(dialogBox, `${label} ${viewport.width}x${viewport.height}: dialog visible`).not.toBeNull();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${label} ${viewport.width}x${viewport.height}: horizontal overflow`,
    ).toBe(0);

    const title = dialog.locator("[data-slot=dialog-title]");
    const checks: [string, Locator][] = [
      ["title", title],
      ["cancel", cancel],
      ...(submit ? ([["submit", submit]] as [string, Locator][]) : []),
    ];
    for (const [part, locator] of checks) {
      await expect(locator, `${label} ${viewport.width}x${viewport.height}: ${part} visible`).toBeVisible();
      const box = (await locator.boundingBox())!;
      expect(box.x, `${label} ${viewport.width}x${viewport.height}: ${part} left`).toBeGreaterThanOrEqual(-0.5);
      expect(box.x + box.width, `${label} ${viewport.width}x${viewport.height}: ${part} right`).toBeLessThanOrEqual(
        viewport.width + 0.5,
      );
      expect(box.y, `${label} ${viewport.width}x${viewport.height}: ${part} top`).toBeGreaterThanOrEqual(dialogBox.y - 0.5);
      expect(
        box.y + box.height,
        `${label} ${viewport.width}x${viewport.height}: ${part} bottom inside dialog`,
      ).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 0.5);
      expect(
        box.y + box.height,
        `${label} ${viewport.width}x${viewport.height}: ${part} bottom inside viewport`,
      ).toBeLessThanOrEqual(viewport.height + 0.5);
    }

    if (expectScrolls) {
      const dialogScroll = await dialog.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        overflowY: getComputedStyle(el).overflowY,
      }));
      expect(
        dialogScroll.overflowY === "hidden" || dialogScroll.scrollHeight <= dialogScroll.clientHeight + 1,
        `${label} ${viewport.width}x${viewport.height}: outer dialog must not scroll (got ${JSON.stringify(dialogScroll)})`,
      ).toBe(true);

      const body = dialog.locator(bodySelector).first();
      await expect(body, `${label} ${viewport.width}x${viewport.height}: scrolling body exists`).toHaveCount(1);
      const bodyScroll = await body.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }));
      expect(
        bodyScroll.scrollHeight,
        `${label} ${viewport.width}x${viewport.height}: body scrolls (${JSON.stringify(bodyScroll)})`,
      ).toBeGreaterThan(bodyScroll.clientHeight);
    }

    if (shotPrefix) {
      await shot(page, `${shotPrefix}-${viewport.width}x${viewport.height}`);
    }

    if (viewport.height === KEYBOARD.height && focusLocator) {
      await focusLocator.scrollIntoViewIfNeeded();
      await focusLocator.focus();
      await expect(focusLocator).toBeFocused();
      const fieldBox = (await focusLocator.boundingBox())!;
      const cancelBox = (await cancel.boundingBox())!;
      const submitBox = submit ? (await submit.boundingBox())! : cancelBox;
      const footerTop = Math.min(cancelBox.y, submitBox.y);
      expect(fieldBox.y, `${label} 390x600: focused field top`).toBeGreaterThanOrEqual(-0.5);
      expect(fieldBox.y + fieldBox.height, `${label} 390x600: focused field above footer`).toBeLessThanOrEqual(
        footerTop + 1,
      );
      expect(cancelBox.y + cancelBox.height, `${label} 390x600: cancel inside viewport after focus`).toBeLessThanOrEqual(
        KEYBOARD.height + 0.5,
      );
      expect(submitBox.y + submitBox.height, `${label} 390x600: submit inside viewport after focus`).toBeLessThanOrEqual(
        KEYBOARD.height + 0.5,
      );
    }
  }
}

async function expectCheckboxTargets(page: Page, scope: Locator, label: string): Promise<void> {
  await page.setViewportSize(MOBILE);
  await settle(page);
  const boxes = scope.locator("[data-slot=checkbox]");
  const count = await boxes.count();
  expect(count, `${label}: checkboxes present`).toBeGreaterThan(0);
  const rects: { x: number; y: number; width: number; height: number }[] = [];
  for (let i = 0; i < Math.min(count, 6); i += 1) {
    const box = boxes.nth(i);
    await box.scrollIntoViewIfNeeded();
    const rect = (await box.boundingBox())!;
    expect(rect.width, `${label} checkbox ${i} width at 390`).toBeGreaterThanOrEqual(44);
    expect(rect.height, `${label} checkbox ${i} height at 390`).toBeGreaterThanOrEqual(44);
    rects.push(rect);
    const visual = box.locator("[data-slot=checkbox-box]");
    if ((await visual.count()) === 1) {
      const vRect = (await visual.boundingBox())!;
      expect(Math.round(vRect.width), `${label} visual checkbox ${i} width`).toBe(16);
      expect(Math.round(vRect.height), `${label} visual checkbox ${i} height`).toBe(16);
    }
  }
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i]!;
      const b = rects[j]!;
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(overlapX > 1 && overlapY > 1, `${label}: checkbox ${i} overlaps checkbox ${j}`).toBe(false);
    }
  }
  await page.setViewportSize(DESKTOP);
  await settle(page);
  const desktopRect = (await boxes.first().boundingBox())!;
  expect(Math.round(desktopRect.width), `${label}: desktop checkbox width unchanged`).toBe(16);
  expect(Math.round(desktopRect.height), `${label}: desktop checkbox height unchanged`).toBe(16);
}

test("MemberDialog family: Suspend, Remove, Edit teams and Change role keep title, errors and footer pinned at 390x844 and 390x600", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors = collectUnexpectedPageErrors(page);
  const director = SEED_E2E_PERSONAS.directorDelivery;
  await signIn(page.context(), OWNER_PERSONA);

  const ownedMatcher = (url: URL) => url.pathname.startsWith("/api/v1/members/") && url.pathname.endsWith("/owned-projects");
  await page.route(ownedMatcher, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, items: syntheticOwnedProjects(16), truncated: false }),
    }),
  );

  await openMembersPage(page, MOBILE);
  await openMemberAction(page, director.name, "Suspend");
  const suspend = page.getByRole("dialog", { name: `Suspend ${director.name}` });
  await expect(suspend.getByRole("listitem")).toHaveCount(16);
  await expectPinnedFrame(page, suspend, {
    label: "Suspend 16 projects",
    cancel: suspend.getByRole("button", { name: "Cancel" }),
    submit: suspend.getByRole("button", { name: "Suspend member" }),
    expectScrolls: true,
    focusLocator: suspend.getByRole("textbox", { name: "Reason" }),
    shotPrefix: "suspend-16",
  });
  await page.setViewportSize(MOBILE);
  await saveUiGateSnapshot(page, GATE_GROUP, "suspend-16");
  // Empty submit keeps the error visible beside the pinned footer.
  await suspend.getByRole("button", { name: "Suspend member" }).click();
  await expect(suspend.getByRole("alert")).toContainText("Enter a reason.");
  await expect(suspend.getByRole("button", { name: "Cancel" })).toBeInViewport();
  await expect(suspend.getByRole("button", { name: "Suspend member" })).toBeInViewport();
  for (const vp of [TABLET, DESKTOP, WIDE] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    if (vp.width === 768 || vp.width === 1366) await shot(page, `suspend-16-${vp.width}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "suspend-16");
  }
  await page.keyboard.press("Escape");
  await expect(suspend).toHaveCount(0);

  // Remove member with 16 owned project transfer pickers.
  await page.setViewportSize(MOBILE);
  await openMemberAction(page, director.name, "Remove");
  const remove = page.getByRole("dialog", { name: `Remove ${director.name}` });
  await expect(remove.locator("[data-transfer-project]")).toHaveCount(16);
  await expectPinnedFrame(page, remove, {
    label: "Remove 16 projects",
    cancel: remove.getByRole("button", { name: "Cancel" }),
    submit: remove.getByRole("button", { name: "Remove member" }),
    expectScrolls: true,
    shotPrefix: "remove-16",
  });
  const transferTrigger = remove.locator("[data-slot=select-trigger]").first();
  await page.setViewportSize(MOBILE);
  expect((await transferTrigger.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(transferTrigger).toHaveCSS("font-size", "16px");
  for (const vp of [TABLET, DESKTOP] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    expect(Math.round((await transferTrigger.boundingBox())!.height), `Remove select ${vp.width}`).toBe(36);
    await expect(transferTrigger).toHaveCSS("font-size", "14px");
    await shot(page, `remove-16-${vp.width}`);
  }
  await page.keyboard.press("Escape");
  await expect(remove).toHaveCount(0);

  // Edit teams with 16 teams (checkbox target check).
  const teamsMatcher = (url: URL) => url.pathname === "/api/v1/teams";
  await page.route(teamsMatcher, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: Record<string, unknown>[]; nextCursor: string | null };
    if (body.nextCursor === null) {
      for (let i = 1; i <= 16; i += 1) {
        const n = String(i).padStart(2, "0");
        body.items.push({
          id: `synthetic-edit-team-${n}`,
          name: `Synthetic Edit Team ${n}`,
          memberCount: 1,
          isMember: false,
          version: 1,
        });
      }
    }
    await route.fulfill({ response, json: body });
  });
  await page.setViewportSize(MOBILE);
  await page.goto("/app/settings/members");
  await expect(page.getByRole("heading", { level: 1, name: "Members" })).toBeVisible();
  await openMemberAction(page, director.name, "Edit teams");
  const editTeams = page.getByRole("dialog", { name: `Edit teams of ${director.name}` });
  await expect(editTeams.locator("[data-slot=checkbox]").first()).toBeVisible();
  await expectPinnedFrame(page, editTeams, {
    label: "Edit teams 16",
    cancel: editTeams.getByRole("button", { name: "Cancel" }),
    submit: editTeams.getByRole("button", { name: "Save teams" }),
    expectScrolls: true,
    shotPrefix: "edit-teams-16",
  });
  await expectCheckboxTargets(page, editTeams, "Edit teams");
  await shot(page, "edit-teams-16-1366");
  await page.setViewportSize(TABLET);
  await shot(page, "edit-teams-16-768");
  await page.keyboard.press("Escape");
  await expect(editTeams).toHaveCount(0);
  await page.unroute(teamsMatcher);

  // Change role demoting to Staff with 16 owned projects.
  await page.setViewportSize(MOBILE);
  await openMemberAction(page, director.name, "Change role");
  const changeRole = page.getByRole("dialog", { name: `Change role of ${director.name}` });
  await changeRole.getByRole("combobox", { name: "New role" }).click();
  await page.getByRole("option", { name: "Staff", exact: true }).click();
  await expect(changeRole.locator("[data-transfer-project]")).toHaveCount(16);
  await expectPinnedFrame(page, changeRole, {
    label: "Change role 16",
    cancel: changeRole.getByRole("button", { name: "Cancel" }),
    submit: changeRole.getByRole("button", { name: "Save role" }),
    expectScrolls: true,
  });
  await page.keyboard.press("Escape");
  await page.unroute(ownedMatcher);
  expect(errors).toEqual([]);
});

test("TeamDialog family: Remove member (16 members), Add member and Create team stay pinned", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);

  let deliveryTeamId = "";
  const teamsResp = await page.request.get("/api/v1/teams?limit=100");
  const teamsJson = (await teamsResp.json()) as { items: { id: string; name: string }[] };
  deliveryTeamId = teamsJson.items.find((t) => t.name === "Delivery")!.id;

  const membersMatcher = (url: URL) => url.pathname === "/api/v1/members";
  await page.route(membersMatcher, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: Record<string, unknown>[]; nextCursor: string | null };
    if (body.nextCursor === null) {
      for (let i = 1; i <= 16; i += 1) {
        const n = String(i).padStart(2, "0");
        body.items.push({
          id: `synthetic-team-member-${n}`,
          name: `Synthetic Member ${n}`,
          email: `synthetic-member-${n}@example.test`,
          role: "staff",
          status: "active",
          teamIds: [deliveryTeamId],
          version: 1,
        });
      }
    }
    await route.fulfill({ response, json: body });
  });

  await page.setViewportSize(MOBILE);
  await page.goto("/app/settings/teams");
  await expect(page.getByRole("heading", { level: 1, name: "Teams" })).toBeVisible();
  await page.getByRole("button", { name: "Actions for Delivery", exact: true }).click();
  await page.getByRole("menuitem", { name: "Remove member" }).click();
  const removeMember = page.getByRole("dialog", { name: "Remove a member from Delivery" });
  await expect(removeMember.getByRole("listitem").first()).toBeVisible();
  await expectPinnedFrame(page, removeMember, {
    label: "Remove team member 16",
    cancel: removeMember.getByRole("button", { name: "Close" }),
    expectScrolls: true,
    shotPrefix: "team-remove-member-16",
  });
  await page.setViewportSize(TABLET);
  await shot(page, "team-remove-member-16-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "team-remove-member-16-1366");
  await page.keyboard.press("Escape");
  await page.unroute(membersMatcher);

  // Add member
  await page.setViewportSize(MOBILE);
  await page.getByRole("button", { name: "Actions for Delivery", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add member" }).click();
  const addMember = page.getByRole("dialog", { name: "Add a member to Delivery" });
  await expect(addMember.getByRole("combobox", { name: "Member" })).toBeVisible();
  await expectPinnedFrame(page, addMember, {
    label: "Add team member",
    cancel: addMember.getByRole("button", { name: "Cancel" }),
    submit: addMember.getByRole("button", { name: "Add member" }),
    expectScrolls: false,
  });
  await page.setViewportSize(MOBILE);
  expect((await addMember.getByRole("combobox", { name: "Member" }).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(addMember.getByRole("combobox", { name: "Member" })).toHaveCSS("font-size", "16px");
  await page.keyboard.press("Escape");

  // Create team
  await page.getByRole("button", { name: "Create team" }).click();
  const createTeamDialog = page.getByRole("dialog", { name: "Create team" });
  await expectPinnedFrame(page, createTeamDialog, {
    label: "Create team",
    cancel: createTeamDialog.getByRole("button", { name: "Cancel" }),
    submit: createTeamDialog.getByRole("button", { name: "Create team" }),
    expectScrolls: false,
    focusLocator: createTeamDialog.getByRole("textbox", { name: "Team name" }),
  });
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("Project Overview and Client Sharing dialogs keep title and footer pinned at 390x844 and 390x600", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectUnexpectedPageErrors(page);
  const sharing = await createSharingFixture();
  const sharingProject = await createSharingProject(sharing, { published: true, closed: true });
  const owner = await openPersonaApi(OWNER_PERSONA);
  let warehouseId: string;
  let warehouseTeamId: string;
  let overviewProjectId: string;
  try {
    const warehouse = await findProject(owner, "Warehouse Safety Review");
    warehouseId = warehouse.id;
    const warehouseDetailRes = await owner.get(`/api/v1/projects/${encodeURIComponent(warehouseId)}`);
    expect(warehouseDetailRes.status()).toBe(200);
    const warehouseDetail = (await warehouseDetailRes.json()) as {
      project: { teams: { id: string }[] };
    };
    warehouseTeamId = warehouseDetail.project.teams[0]!.id;

    const overviewTeam = await createTeam(owner, `Dialog Footer Overview ${shortId()}`);
    const overviewProject = await createProject(owner, {
      name: `Dialog Footer Overview Project ${shortId()}`,
      teamIds: [overviewTeam.id],
      ownerUserId: await userIdOf(owner),
    });
    overviewProjectId = overviewProject.id;

    await owner.post(`/api/v1/projects/${encodeURIComponent(sharingProject.id)}/share-links`, {
      headers: commandHeaders(),
      data: { label: "Synthetic Retention Link", expiryDays: 14 },
    });
  } finally {
    await owner.dispose();
  }
  await signIn(page.context(), OWNER_PERSONA);

  // AssignOwnerDialog with 16 augmented eligible owners (never submits on Warehouse Safety Review)
  const membersMatcher = (url: URL) => url.pathname === "/api/v1/members";
  await page.route(membersMatcher, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: Record<string, unknown>[]; nextCursor: string | null };
    if (body.nextCursor === null) {
      for (let i = 1; i <= 16; i += 1) {
        const n = String(i).padStart(2, "0");
        body.items.push({
          id: `synthetic-owner-${n}`,
          name: `Synthetic Owner ${n}`,
          email: `synthetic-owner-${n}@example.test`,
          role: "director",
          status: "active",
          teamIds: [warehouseTeamId],
          version: 1,
        });
      }
    }
    await route.fulfill({ response, json: body });
  });

  await page.setViewportSize(MOBILE);
  await page.goto(`/app/projects/${encodeURIComponent(warehouseId)}`);
  const main = page.locator("main[data-route-id='/app/projects/$projectId']");
  await expect(main).toHaveAttribute("data-project-state", "ready");
  await main.locator("[data-slot=needs-owner-notice]").getByRole("button", { name: "Assign owner" }).click();
  const assignOwner = page.getByRole("dialog", { name: "Assign accountable owner" });
  const ownerRadios = assignOwner.getByRole("radio");
  await expect(ownerRadios.first()).toBeVisible();
  expect(await ownerRadios.count(), "AssignOwnerDialog has >= 17 eligible owners").toBeGreaterThanOrEqual(17);
  await expectPinnedFrame(page, assignOwner, {
    label: "Assign owner",
    cancel: assignOwner.getByRole("button", { name: "Cancel" }),
    submit: assignOwner.getByRole("button", { name: "Assign owner" }),
    expectScrolls: true,
    shotPrefix: "assign-owner",
  });
  await page.setViewportSize(KEYBOARD);
  await settle(page);
  await assignOwner.getByRole("button", { name: "Assign owner" }).click();
  const ownerGroup = assignOwner.getByRole("group", { name: "New accountable owner" });
  await expect(ownerGroup).toHaveAttribute("aria-invalid", "true");
  await expect(ownerGroup).toContainText("Choose a new accountable owner.");
  for (const [part, loc] of [
    ["choice error", ownerGroup.getByText("Choose a new accountable owner.")],
    ["cancel", assignOwner.getByRole("button", { name: "Cancel" })],
    ["submit", assignOwner.getByRole("button", { name: "Assign owner" })],
  ] as const) {
    const box = (await loc.boundingBox())!;
    expect(box.y + box.height, `Assign owner 390x600: ${part} inside viewport`).toBeLessThanOrEqual(KEYBOARD.height + 0.5);
  }
  await page.setViewportSize(TABLET);
  await shot(page, "assign-owner-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "assign-owner-1366");
  await page.keyboard.press("Escape");
  await page.unroute(membersMatcher);

  // ProjectTeamsDialog with 16 teams
  const teamsMatcher = (url: URL) => url.pathname === "/api/v1/teams";
  await page.route(teamsMatcher, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: Record<string, unknown>[]; nextCursor: string | null };
    if (body.nextCursor === null) {
      for (let i = 1; i <= 16; i += 1) {
        const n = String(i).padStart(2, "0");
        body.items.push({
          id: `synthetic-scroll-team-${n}`,
          name: `Scroll Fixture Team ${n}`,
          memberCount: 0,
          isMember: false,
          version: 1,
        });
      }
    }
    await route.fulfill({ response, json: body });
  });
  await page.setViewportSize(MOBILE);
  await page.goto(`/app/projects/${encodeURIComponent(overviewProjectId)}`);
  await expect(main).toHaveAttribute("data-project-state", "ready");
  await main.getByRole("button", { name: "Manage teams" }).click();
  const teamsDialog = page.locator("[data-overview-dialog=project-teams]");
  await expect(teamsDialog.locator("[data-team-choice]").first()).toBeVisible();
  await expectPinnedFrame(page, teamsDialog, {
    label: "Project teams 16",
    cancel: teamsDialog.getByRole("button", { name: "Cancel" }),
    submit: teamsDialog.getByRole("button", { name: "Save teams" }),
    bodySelector: "[data-slot=project-teams-body]",
    expectScrolls: true,
    shotPrefix: "project-teams-16",
  });
  await page.setViewportSize(TABLET);
  await shot(page, "project-teams-16-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "project-teams-16-1366");
  await page.keyboard.press("Escape");
  await page.unroute(teamsMatcher);

  // HealthOverrideDialog
  await page.setViewportSize(MOBILE);
  await main.getByRole("button", { name: "Override health" }).click();
  const override = page.locator("[data-overview-dialog=health-override]");
  await expectPinnedFrame(page, override, {
    label: "Override health",
    cancel: override.getByRole("button", { name: "Cancel" }),
    submit: override.getByRole("button", { name: "Override for 7 days" }),
    expectScrolls: false,
    focusLocator: override.getByRole("textbox", { name: "Reason" }),
    shotPrefix: "health-override",
  });
  await page.setViewportSize(TABLET);
  await shot(page, "health-override-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "health-override-1366");
  await page.keyboard.press("Escape");

  // LifecycleDialog (Cancel project or Put on hold)
  const lifecycleBtn = main.getByRole("button", { name: "Cancel project" });
  if ((await lifecycleBtn.count()) > 0) {
    await page.setViewportSize(MOBILE);
    await lifecycleBtn.click();
    const lifecycle = page.locator("[data-overview-dialog=lifecycle-cancel]");
    await expectPinnedFrame(page, lifecycle, {
      label: "Lifecycle cancel",
      cancel: lifecycle.getByRole("button", { name: "Keep project" }),
      submit: lifecycle.getByRole("button", { name: "Cancel project" }),
      expectScrolls: false,
      focusLocator: lifecycle.getByRole("textbox", { name: "Reason" }),
    });
    await page.keyboard.press("Escape");
  }

  // Client Sharing: Archive project + Create link
  await page.setViewportSize(MOBILE);
  await page.goto(sharingPath(sharingProject.id));
  await expect(page.getByRole("heading", { level: 1, name: "Sharing" })).toBeVisible();
  await page.getByRole("button", { name: "Archive project" }).click();
  const archive = page.locator("[data-overview-dialog=archive]");
  await expect(archive).toBeVisible();
  await archive.getByLabel("Keep one Final Handover link").check();
  await expectPinnedFrame(page, archive, {
    label: "Archive project",
    cancel: archive.getByRole("button", { name: "Cancel" }),
    submit: archive.getByRole("button", { name: "Archive project" }),
    expectScrolls: false,
    focusLocator: archive.getByRole("textbox", { name: "Expires after (days)" }),
    shotPrefix: "archive-project",
  });
  await page.setViewportSize(TABLET);
  await shot(page, "archive-project-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "archive-project-1366");
  await page.keyboard.press("Escape");

  await page.setViewportSize(MOBILE);
  await page.getByRole("button", { name: "Create link" }).click();
  const newLink = page.locator("[data-overview-dialog=create-link]");
  await expectPinnedFrame(page, newLink, {
    label: "Create link",
    cancel: newLink.getByRole("button", { name: "Cancel" }),
    submit: newLink.getByRole("button", { name: "Create link" }),
    expectScrolls: false,
    focusLocator: newLink.getByRole("textbox", { name: "Label" }),
  });
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("TimelineDialog, TaskCommandDialog, AssignCommentDialog and Handover dialogs keep title and footer pinned at 390x844 and 390x600", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  let projectId: string;
  let taskId: string;
  try {
    const teamA = await createTeam(owner, `Dialog Footer A ${shortId()}`);
    const teamB = await createTeam(owner, `Dialog Footer B ${shortId()}`);
    const project = await createProject(owner, {
      name: `Dialog Footer Project ${shortId()}`,
      teamIds: [teamA.id, teamB.id],
      ownerUserId: await userIdOf(owner),
    });
    projectId = project.id;
    const taskRes = await owner.post(`/api/v1/projects/${encodeURIComponent(projectId)}/tasks`, {
      headers: commandHeaders(),
      data: { title: "Synthetic dialog footer task", description: "Long dialog check.", priority: 1 },
    });
    expect(taskRes.status()).toBe(201);
    taskId = ((await taskRes.json()) as { task: { id: string } }).task.id;
    const commentRes = await owner.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/comments`, {
      headers: commandHeaders(),
      data: { body: "Synthetic comment for assign dialog.", mentionUserIds: [] },
    });
    expect(commentRes.status()).toBe(201);
    const handoverRes = await owner.post(`/api/v1/projects/${encodeURIComponent(projectId)}/handovers`, {
      headers: commandHeaders(),
      data: {
        title: "Synthetic handover for dialog check",
        sendingTeamId: teamA.id,
        receivingTeamId: teamB.id,
        deliverables: "Spec",
        acceptanceCriteria: "Signed",
        pendingItems: "",
        taskIds: [taskId],
      },
    });
    expect(handoverRes.status()).toBe(201);
  } finally {
    await owner.dispose();
  }
  await signIn(page.context(), OWNER_PERSONA);

  // Timeline Create baseline v1 with 4 milestone rows
  await page.setViewportSize(MOBILE);
  await page.goto(`/app/projects/${encodeURIComponent(projectId)}/timeline`);
  const timeline = page.locator("main[data-route-id='/app/projects/$projectId/timeline']");
  await expect(timeline).toHaveAttribute("data-timeline-state", "empty");
  await timeline.getByRole("button", { name: "Create baseline v1" }).click();
  const baseline = page.locator("[data-timeline-dialog=create-baseline]");
  for (let i = 0; i < 3; i += 1) {
    await baseline.getByRole("button", { name: "Add milestone" }).click();
  }
  await expect(baseline.locator("[data-milestone-draft]")).toHaveCount(4);
  await expectPinnedFrame(page, baseline, {
    label: "Create baseline 4 rows",
    cancel: baseline.getByRole("button", { name: "Cancel" }),
    submit: baseline.getByRole("button", { name: "Create baseline" }),
    bodySelector: "[data-slot=timeline-dialog-body]",
    expectScrolls: true,
    focusLocator: baseline.locator("[data-milestone-draft='3'] input").first(),
    shotPrefix: "timeline-baseline-4",
  });
  await page.setViewportSize(TABLET);
  await shot(page, "timeline-baseline-4-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "timeline-baseline-4-1366");
  await page.keyboard.press("Escape");

  // Task detail: Edit, Raise blocker, Assign comment
  await page.setViewportSize(MOBILE);
  await page.goto(`/app/tasks/${encodeURIComponent(taskId)}`);
  const detail = page.locator("main[data-route-id='/app/tasks/$taskId'] [data-task-detail='page']");
  await expect(detail).toHaveAttribute("data-task-state", "ready");

  await detail.getByRole("button", { name: "Edit" }).click();
  const editTask = page.locator("[data-task-dialog='edit']");
  await expectPinnedFrame(page, editTask, {
    label: "Edit task",
    cancel: editTask.getByRole("button", { name: "Close" }),
    submit: editTask.getByRole("button", { name: "Save changes" }),
    expectScrolls: true,
    focusLocator: editTask.getByLabel("Description"),
    shotPrefix: "task-edit",
  });
  await page.setViewportSize(TABLET);
  await shot(page, "task-edit-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "task-edit-1366");
  await page.keyboard.press("Escape");

  await page.setViewportSize(MOBILE);
  await detail.locator("[data-blocker-action=raise]").click();
  const raiseBlocker = page.locator("[data-task-dialog='raise-blocker']");
  await expectPinnedFrame(page, raiseBlocker, {
    label: "Raise blocker",
    cancel: raiseBlocker.getByRole("button", { name: "Close" }),
    submit: raiseBlocker.getByRole("button", { name: "Raise blocker" }),
    expectScrolls: false,
    focusLocator: raiseBlocker.getByLabel("Impact"),
    shotPrefix: "raise-blocker",
  });
  await expectCheckboxTargets(page, raiseBlocker, "Raise blocker");
  await page.setViewportSize(TABLET);
  await shot(page, "raise-blocker-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "raise-blocker-1366");
  await page.keyboard.press("Escape");

  await page.setViewportSize(MOBILE);
  await detail.locator("[data-slot=assigned-comment-bar]").getByRole("button", { name: "Assign" }).click();
  const assignComment = page.locator("[data-task-dialog='assign-comment']");
  await expectPinnedFrame(page, assignComment, {
    label: "Assign comment",
    cancel: assignComment.locator("form").getByRole("button", { name: "Close" }),
    submit: assignComment.getByRole("button", { name: "Assign", exact: true }),
    expectScrolls: false,
    shotPrefix: "assign-comment",
  });
  expect((await assignComment.locator(":scope > [data-slot=dialog-close]").boundingBox())?.width).toBe(44);
  await page.setViewportSize(TABLET);
  await shot(page, "assign-comment-768");
  await page.setViewportSize(DESKTOP);
  await shot(page, "assign-comment-1366");
  await page.keyboard.press("Escape");

  // Handovers: New handover + HandoverTransitionDialog
  await page.setViewportSize(MOBILE);
  await page.goto(`/app/projects/${encodeURIComponent(projectId)}/handovers`);
  const handovers = page.locator("main[data-route-id='/app/projects/$projectId/handovers']");
  await expect(handovers).toHaveAttribute("data-handovers-state", "ready");
  await handovers.getByRole("button", { name: "New handover" }).click();
  const newHandover = page.locator("[data-handover-dialog=create]");
  await expectPinnedFrame(page, newHandover, {
    label: "New handover",
    cancel: newHandover.locator("form").getByRole("button", { name: "Close" }),
    submit: newHandover.getByRole("button", { name: "Save draft" }),
    expectScrolls: true,
    focusLocator: newHandover.getByLabel("Pending items (optional)"),
    shotPrefix: "new-handover",
  });
  await page.setViewportSize(MOBILE);
  expect((await newHandover.locator("[data-slot=select-trigger]").first().boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await expect(newHandover.locator("[data-slot=select-trigger]").first()).toHaveCSS("font-size", "16px");
  await saveUiGateSnapshot(page, GATE_GROUP, "new-handover");
  for (const vp of [TABLET, DESKTOP, WIDE] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    if (vp.width === 768 || vp.width === 1366) await shot(page, `new-handover-${vp.width}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "new-handover");
  }
  await page.keyboard.press("Escape");

  await page.setViewportSize(MOBILE);
  await handovers.getByRole("link", { name: "Synthetic handover for dialog check" }).click();
  const sheet = page.locator("[data-handover-sheet]");
  await expect(sheet).toBeVisible();
  await sheet.locator("[data-handover-action=offer]").click();
  const offerDialog = page.locator("[data-handover-dialog=offer]");
  await expectPinnedFrame(page, offerDialog, {
    label: "Offer handover",
    cancel: offerDialog.locator("form").getByRole("button", { name: "Close" }),
    submit: offerDialog.getByRole("button", { name: "Offer", exact: true }),
    expectScrolls: false,
  });
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("changed primitives: mobile 44 px targets, 16 px field text, opaque state tokens, non-shadow active tab and unchanged md+ geometry", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors = collectUnexpectedPageErrors(page);

  // Input + primary Button on /sign-in
  await page.setViewportSize(MOBILE);
  await page.goto("/sign-in");
  const email = page.getByLabel("Email");
  const signInBtn = page.getByRole("button", { name: "Sign in" });
  expect((await email.boundingBox())?.height, "Sign-in input height 390").toBe(44);
  await expect(email).toHaveCSS("font-size", "16px");
  await expect(signInBtn).toHaveCSS("background-color", BRAND);
  await expect(signInBtn).toHaveCSS("opacity", "1");
  await signInBtn.hover();
  await expect(signInBtn).toHaveCSS("background-color", BRAND_HOVER);
  await page.mouse.down();
  await expect(signInBtn).toHaveCSS("background-color", BRAND_PRESSED);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await shot(page, "primitive-signin-390x844");
  await saveUiGateSnapshot(page, GATE_GROUP, "signin-input");

  for (const vp of [TABLET, DESKTOP, WIDE] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    expect(Math.round((await email.boundingBox())!.height), `Sign-in input height ${vp.width}`).toBe(36);
    await expect(email).toHaveCSS("font-size", "14px");
    if (vp.width === 768 || vp.width === 1366) await shot(page, `primitive-signin-${vp.width}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "signin-input");
  }

  // Outline Button pressed state on /offline
  await page.setViewportSize(MOBILE);
  await page.goto("/offline");
  const retry = page.getByRole("link", { name: "Retry" });
  await expect(retry).toHaveCSS("background-color", CANVAS);
  await retry.hover();
  await expect(retry).toHaveCSS("background-color", SURFACE);
  await page.mouse.down();
  await expect(retry).toHaveCSS("background-color", MUTED);
  await expect(retry).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await page.mouse.up();

  // Signed-in primitives
  await signIn(page.context(), OWNER_PERSONA);

  // SelectTrigger on /app/search
  await page.setViewportSize(MOBILE);
  await page.goto("/app/search");
  const teamSelect = page.locator("[data-search-filter=team] [data-slot=select-trigger]");
  await expect(teamSelect).toBeVisible();
  expect((await teamSelect.boundingBox())?.height, "Search select height 390").toBe(44);
  await expect(teamSelect).toHaveCSS("font-size", "16px");
  await shot(page, "primitive-search-390x844");
  await saveUiGateSnapshot(page, GATE_GROUP, "search-controls");
  for (const vp of [TABLET, DESKTOP, WIDE] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    expect(Math.round((await teamSelect.boundingBox())!.height), `Search select height ${vp.width}`).toBe(36);
    await expect(teamSelect).toHaveCSS("font-size", "14px");
    if (vp.width === 768 || vp.width === 1366) await shot(page, `primitive-search-${vp.width}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "search-controls");
  }

  // Tabs on /app/inbox (active state recognizable without shadow and never by color alone)
  await page.setViewportSize(MOBILE);
  await page.goto("/app/inbox");
  const tabsList = page.locator("[data-slot=tabs-list]");
  const activeTab = page.locator("[data-slot=tabs-trigger][data-state=active]");
  const inactiveTab = page.locator("[data-slot=tabs-trigger][data-state=inactive]").first();
  await expect(activeTab).toBeVisible();
  const activeBox = (await activeTab.boundingBox())!;
  const inactiveBox = (await inactiveTab.boundingBox())!;
  expect(activeBox.height, "Inbox active tab height 390").toBeGreaterThanOrEqual(44);
  expect(activeBox.width, "Inbox active tab width 390").toBeGreaterThanOrEqual(44);
  expect(inactiveBox.height, "Inbox inactive tab height 390").toBeGreaterThanOrEqual(44);
  await expect(activeTab).toHaveCSS("font-weight", "600");
  await expect(inactiveTab).toHaveCSS("font-weight", "500");
  await expect(activeTab).toHaveCSS("color", TEXT);
  await expect(inactiveTab).toHaveCSS("color", TEXT_SECONDARY);
  await expect(activeTab).toHaveCSS("border-top-color", CONTROL_BOUNDARY);
  await expect(inactiveTab).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(activeTab).toHaveCSS("box-shadow", "none");
  const afterBar = await activeTab.evaluate((el) => {
    const style = getComputedStyle(el, "::after");
    return { height: style.height, backgroundColor: style.backgroundColor };
  });
  expect(Number.parseFloat(afterBar.height), "active tab ::after indicator height").toBeGreaterThanOrEqual(2);
  expect(afterBar.backgroundColor, "active tab ::after indicator color").toBe(BRAND);
  await shot(page, "primitive-inbox-tabs-390x844");
  await saveUiGateSnapshot(page, GATE_GROUP, "inbox-tabs");

  for (const vp of [TABLET, DESKTOP, WIDE] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    expect(Math.round((await tabsList.boundingBox())!.height), `Inbox TabsList height ${vp.width}`).toBe(36);
    if (vp.width === 768 || vp.width === 1366) await shot(page, `primitive-inbox-tabs-${vp.width}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "inbox-tabs");
  }

  // Secondary button state on Client Publication page (visible < 1024 px)
  const owner = await openPersonaApi(OWNER_PERSONA);
  let pubProjectId: string;
  try {
    const res = await owner.get("/api/v1/projects?limit=1");
    const json = (await res.json()) as { items: { id: string }[] };
    pubProjectId = json.items[0]!.id;
  } finally {
    await owner.dispose();
  }
  await page.setViewportSize(MOBILE);
  await page.goto(`/app/projects/${encodeURIComponent(pubProjectId)}/client`);
  const draftToggle = page.getByRole("button", { name: "Draft", exact: true });
  await expect(draftToggle).toBeVisible();
  await expect(draftToggle).toHaveCSS("background-color", MUTED);
  await draftToggle.hover();
  await expect(draftToggle).toHaveCSS("background-color", SURFACE);
  await page.mouse.down();
  await expect(draftToggle).toHaveCSS("background-color", MUTED);
  await expect(draftToggle).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await page.mouse.up();

  // Sheet close button on ProjectPeek (44x44 at 390, 36x36 at 768 & 1366) and MobileFilterSheet (44x44 at 390)
  await page.setViewportSize(MOBILE);
  await page.goto("/app/projects");
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  await page.getByRole("button", { name: /^Filters/ }).click();
  const filterClose = page.locator("[data-slot=sheet-content] [data-slot=sheet-close]");
  await expect(filterClose).toBeVisible();
  const filterCloseBox = (await filterClose.boundingBox())!;
  expect(Math.round(filterCloseBox.width), "MobileFilterSheet close width 390").toBe(44);
  expect(Math.round(filterCloseBox.height), "MobileFilterSheet close height 390").toBe(44);
  await shot(page, "primitive-filter-sheet-390x844");
  await page.keyboard.press("Escape");

  // ProjectPeek
  await page.locator("[data-peek-trigger]").first().click();
  const peek = page.locator("[data-project-peek]");
  await expect(peek).toBeVisible();
  const peekClose = peek.locator("[data-slot=sheet-close]");
  const peek390 = (await peekClose.boundingBox())!;
  expect(Math.round(peek390.width), "ProjectPeek close width 390").toBe(44);
  expect(Math.round(peek390.height), "ProjectPeek close height 390").toBe(44);
  await shot(page, "primitive-project-peek-390x844");
  await saveUiGateSnapshot(page, GATE_GROUP, "project-peek");
  for (const vp of [TABLET, DESKTOP, WIDE] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    const box = (await peekClose.boundingBox())!;
    expect(Math.round(box.width), `ProjectPeek close width ${vp.width}`).toBe(36);
    expect(Math.round(box.height), `ProjectPeek close height ${vp.width}`).toBe(36);
    if (vp.width === 768 || vp.width === 1366) await shot(page, `primitive-project-peek-${vp.width}`);
    await saveUiGateSnapshot(page, GATE_GROUP, "project-peek");
  }
  await page.keyboard.press("Escape");

  // Capture create-project-dialog at 390x844 and 390x600 as evidence for leaving it off the frame
  await page.setViewportSize(MOBILE);
  await page.getByRole("button", { name: "New project" }).click();
  const createProj = page.locator("[data-create-project]");
  await expect(createProj).toBeVisible();
  await expectPinnedFrame(page, createProj, {
    label: "Create project (existing body scroll)",
    cancel: createProj.getByRole("button", { name: "Cancel" }),
    submit: createProj.getByRole("button", { name: "Create project" }),
    bodySelector: "form > div.overflow-y-auto",
    expectScrolls: false,
    shotPrefix: "create-project-unchanged",
  });
  await page.keyboard.press("Escape");

  expect(errors).toEqual([]);
});
