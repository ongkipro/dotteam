import { mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { shareLinkListResponseSchema } from "@dotteam/shared/contracts/client-journey";
import {
  commentAssignmentCommandResponseSchema,
  commentListResponseSchema,
} from "@dotteam/shared/contracts/comments";
import { calendarResponseSchema } from "@dotteam/shared/contracts/coordination";
import { baselineListResponseSchema, milestoneListResponseSchema } from "@dotteam/shared/contracts/milestones";
import {
  checkinCommandResponseSchema,
  checkinListResponseSchema,
  checkinTodayResponseSchema,
  projectUpdateListResponseSchema,
  type CheckinTodayResponse,
} from "@dotteam/shared/contracts/updates";
import { expect, test, type Page } from "@playwright/test";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { openPersonaApi, OWNER_PERSONA, signInPersona, useSyntheticClientIp, type Persona } from "./helpers/session-personas";

// Regression suite for REPAIR-UI-SCREENS (F-02, F-03, F-06, F-07, F-08, F-13,
// F-14). Every test runs independently (no serial mode) so all 7 execute in
// one pass against both the unmodified baseline and the repaired code.

const SHOTS_DIR = process.env.REPAIR_SHOTS_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const TABLET = { width: 768, height: 1024 } as const;
const LAPTOP = { width: 1024, height: 768 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const ALL_WIDTHS = [MOBILE, TABLET, DESKTOP, WIDE] as const;
const TABLE_WIDTHS = [TABLET, DESKTOP, WIDE] as const;

async function signIn(page: Page, persona: Persona): Promise<void> {
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
}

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

async function shot(
  page: Page,
  name: string,
  widths: readonly { readonly width: number; readonly height: number }[] = ALL_WIDTHS,
): Promise<void> {
  if (!SHOTS_DIR) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  for (const vp of widths) {
    await page.setViewportSize(vp);
    await settle(page);
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}-${vp.width}.png`), fullPage: true });
  }
}

async function expectHeadersClean(page: Page, label: string): Promise<void> {
  const issues = await page.evaluate((ctx) => {
    const problems: string[] = [];
    const tables = [...document.querySelectorAll("table")];
    for (const [tableIndex, table] of tables.entries()) {
      const ths = [...table.querySelectorAll("thead th")].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      for (let i = 0; i < ths.length; i += 1) {
        const th = ths[i]!;
        const rect = th.getBoundingClientRect();
        if (th.scrollWidth > th.clientWidth + 1) {
          problems.push(`${ctx} table#${tableIndex} header overflow "${th.textContent?.trim()}" (${th.scrollWidth}>${th.clientWidth})`);
        }
        const next = ths[i + 1];
        if (next && rect.right > next.getBoundingClientRect().left + 0.5) {
          problems.push(`${ctx} table#${tableIndex} header overlap "${th.textContent?.trim()}" -> "${next.textContent?.trim()}"`);
        }
      }
    }
    return problems;
  }, label);
  expect(issues, label).toEqual([]);
}

test("F-02: Project table and every DataTable keep headers separated; Name gets the most room and two lines", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const preferredRes = await owner.get("/api/v1/projects?limit=10&q=Design%20Token%20Migration");
    const preferredItems =
      preferredRes.status() === 200 ? ((await preferredRes.json()) as { items?: Record<string, unknown>[] }).items ?? [] : [];
    const listRes = await owner.get("/api/v1/projects?limit=50");
    expect(listRes.status()).toBe(200);
    const listJson = (await listRes.json()) as { items: Record<string, unknown>[] };
    const candidates = [...preferredItems, ...listJson.items];
    let sampleProject = candidates[0]!;
    for (const candidate of candidates) {
      const candidateId = String(candidate.id);
      const tasksRes = await owner.get(`/api/v1/projects/${encodeURIComponent(candidateId)}/tasks?limit=1`);
      if (tasksRes.status() === 200) {
        const tasksJson = (await tasksRes.json()) as { items?: unknown[] };
        if (Array.isArray(tasksJson.items) && tasksJson.items.length > 0) {
          sampleProject = candidate;
          break;
        }
      }
    }
    const projectId = String(sampleProject.id);

    // Prepend two siblings sharing a long prefix so single-line truncation would hide which is which,
    // and ensure Design Token Migration stays on page 1 even after earlier specs create projects.
    const overrideProject = candidates.find((p) => p.name === "Design Token Migration");
    await page.route(
      (url) => url.pathname === "/api/v1/projects",
      async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as { ok: boolean; items: Record<string, unknown>[]; nextCursor: string | null };
        const base = body.items[0] ?? sampleProject;
        const rest = body.items.filter((item) => item.name !== "Design Token Migration");
        body.items = [
          { ...base, id: "syn-sibling-a", name: "Members Remove Project Verification Rollout Program Alpha One" },
          { ...base, id: "syn-sibling-b", name: "Members Remove Project Verification Rollout Program Beta Two" },
          ...(overrideProject ? [overrideProject] : []),
          ...rest,
        ];
        await route.fulfill({ response: res, json: body });
      },
    );

    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(TABLET);
    await page.goto("/app/projects");
    await expect(page.locator("[data-slot=data-table]")).toBeVisible();

    await expect(page.getByRole("columnheader", { name: "Accountable owner" })).toHaveText("Owner");

    for (const vp of TABLE_WIDTHS) {
      await page.setViewportSize(vp);
      await settle(page);
      await expectHeadersClean(page, `projects@${vp.width}`);
      const widths = await page.locator("[data-slot=data-table] thead th").evaluateAll((ths) =>
        ths.map((th) => ({ text: th.textContent?.trim() ?? "", width: th.getBoundingClientRect().width })),
      );
      const nameWidth = widths.find((col) => col.text === "Name")?.width ?? 0;
      for (const other of widths.filter((col) => col.text !== "Name")) {
        expect(nameWidth, `projects@${vp.width}: Name (${nameWidth}) > ${other.text} (${other.width})`).toBeGreaterThan(
          other.width,
        );
      }
    }

    // Name buttons allow 3 lines (not nowrap single-line truncate).
    await page.setViewportSize(DESKTOP);
    const whiteSpace = await page
      .locator("[data-slot=data-table] tbody [data-peek-trigger]")
      .first()
      .evaluate((el) => getComputedStyle(el).whiteSpace);
    expect(whiteSpace).not.toBe("nowrap");

    // R2-4: At 768 px, both long sibling names are completely distinguishable without hover.
    await page.setViewportSize(TABLET);
    await settle(page);
    for (const siblingId of ["syn-sibling-a", "syn-sibling-b"]) {
      const btn = page.locator(`[data-slot=data-table] tbody tr[data-row-id='${siblingId}'] [data-peek-trigger]`);
      const clipped = await btn.evaluate(
        (el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1,
      );
      expect(clipped, `${siblingId}@768 must not truncate suffix`).toBe(false);
    }

    // R2-10: At 768 px, overridden health row hides the truncated reason and exposes full reason via hover & focus tooltip.
    const overrideRow = page.locator("[data-slot=data-table] tbody tr", { hasText: "Design Token Migration" });
    await expect(overrideRow).toBeVisible();
    const apiOverride = candidates.find((p) => p.name === "Design Token Migration") as
      | { health?: { computed?: { reason?: string } } }
      | undefined;
    const expectedReason = apiOverride?.health?.computed?.reason ?? "";
    expect(expectedReason.length).toBeGreaterThan(0);
    await expect(overrideRow.locator("[data-slot=health-reason]")).toBeHidden();
    const healthTrigger = overrideRow.locator("[data-slot=health-tooltip-trigger]");
    await healthTrigger.hover();
    await expect(page.getByRole("tooltip")).toContainText(expectedReason);
    await page.mouse.move(0, 0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await healthTrigger.focus();
    await expect(page.getByRole("tooltip")).toContainText(expectedReason);
    await page.keyboard.press("Escape");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // Owner and Teams cells wrap cleanly without hidden overflow.
    const clippedCells = await page.locator("[data-slot=data-table] tbody tr").first().evaluate((row) => {
      const problems: string[] = [];
      for (const span of row.querySelectorAll("td:nth-child(4) span, td:nth-child(5) span")) {
        if (span.scrollWidth > span.clientWidth + 1) {
          problems.push(`clipped: ${span.textContent} (${span.scrollWidth}>${span.clientWidth})`);
        }
      }
      return problems;
    });
    expect(clippedCells).toEqual([]);

    await shot(page, "f02-projects", ALL_WIDTHS);
    await page.unrouteAll({ behavior: "ignoreErrors" });

    // Check every other DataTable / admin table at 768, 1366, and 1536 px.
    await page.route(
      (url) => url.pathname === `/api/v1/projects/${projectId}/share-links`,
      async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as { ok: boolean; items: unknown[]; activeCount?: number };
        if (Array.isArray(body.items) && body.items.length === 0) {
          const seeded = shareLinkListResponseSchema.parse({
            ok: true,
            items: [
              {
                id: "syn-sl-1",
                label: "Weekly client review link",
                status: "active",
                createdAt: "2026-12-20T09:00:00Z",
                createdBy: { id: "syn-owner-1", name: OWNER_PERSONA.name },
                expiresAt: null,
                finalHandover: false,
                pinnedPubVersion: null,
                revokedAt: null,
                version: 1,
              },
            ],
            activeCount: 1,
          });
          await route.fulfill({ response: res, json: seeded });
          return;
        }
        await route.fulfill({ response: res, json: body });
      },
    );
    for (const [label, url] of [
      ["tasks", `/app/projects/${encodeURIComponent(projectId)}/tasks`],
      ["sharing", `/app/projects/${encodeURIComponent(projectId)}/client/sharing`],
      ["members", "/app/settings/members"],
      ["teams", "/app/settings/teams"],
    ] as const) {
      await page.setViewportSize(TABLET);
      await page.goto(url);
      await page.locator("table").first().waitFor({ state: "visible" });
      for (const vp of TABLE_WIDTHS) {
        await page.setViewportSize(vp);
        await settle(page);
        await expectHeadersClean(page, `${label}@${vp.width}`);
      }
      if (label === "tasks" || label === "sharing") {
        await shot(page, `f02-${label}`, TABLE_WIDTHS);
      }
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("F-03: Search type tabs wrap visibly at 390 px with 44 px targets and unchanged ArrowRight order", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(MOBILE);
  await page.goto("/app/search?q=launch");
  await expect(page.locator("main[data-search-state=results]")).toBeVisible();
  const main = page.locator("main");

  const tabList = main.getByRole("tablist", { name: "Result types" });
  const scrollInfo = await tabList.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(scrollInfo.scrollWidth).toBeLessThanOrEqual(scrollInfo.clientWidth + 1);

  const tabListBox = (await tabList.boundingBox())!;
  const resultsBox = (await main.locator("[data-slot=search-results]").boundingBox())!;
  expect(tabListBox.y + tabListBox.height, "tablist does not overlap results").toBeLessThanOrEqual(resultsBox.y + 1);

  const tabs = main.getByRole("tab");
  await expect(tabs).toHaveCount(6);
  const expectedOrder = ["All", "Projects", "Tasks", "Milestones", "Updates", "Handovers"];
  for (let i = 0; i < 6; i += 1) {
    const tab = tabs.nth(i);
    await expect(tab).toBeVisible();
    await expect(tab).toContainText(expectedOrder[i]!);
    const box = (await tab.boundingBox())!;
    expect(box.x, `${expectedOrder[i]} left`).toBeGreaterThanOrEqual(-0.5);
    expect(box.x + box.width, `${expectedOrder[i]} right`).toBeLessThanOrEqual(390.5);
    expect(box.y + box.height, `${expectedOrder[i]} inside tablist`).toBeLessThanOrEqual(
      tabListBox.y + tabListBox.height + 1,
    );
    expect(box.height, `${expectedOrder[i]} height`).toBeGreaterThanOrEqual(44);
    expect(box.width, `${expectedOrder[i]} width`).toBeGreaterThanOrEqual(44);
  }

  // Arrow-key traversal order stays unchanged.
  await tabs.nth(0).focus();
  for (let i = 1; i < 6; i += 1) {
    await page.keyboard.press("ArrowRight");
    await expect(tabs.nth(i)).toBeFocused();
  }

  await shot(page, "f03-search", ALL_WIDTHS);
  expect(errors).toEqual([]);
});

test("F-06: Calendar week is compact with Show N more; mobile agenda caps busy days, states total and jumps to Today", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const today = "2026-12-23";
  const yesterday = "2026-12-22";
  const makeItems = (date: string, count: number, prefix: string) =>
    Array.from({ length: count }, (_, idx) => ({
      kind: "task" as const,
      id: `${prefix}-${idx + 1}`,
      title: `${prefix} deliverable task ${idx + 1}`,
      date,
      status: "in_progress" as const,
      project: { id: "syn-cal-proj", name: "Shared Calendar Platform" },
      assignee: { id: "syn-user-1", name: "Dara Delivery" },
    }));
  const allItems = [...makeItems(yesterday, 7, "Tue"), ...makeItems(today, 12, "Wed")];

  await page.route(
    (url) => url.pathname === "/api/v1/calendar",
    async (route) => {
      const url = new URL(route.request().url());
      const from = url.searchParams.get("from") ?? "2026-12-21";
      const to = url.searchParams.get("to") ?? "2026-12-27";
      const body = calendarResponseSchema.parse({
        ok: true,
        calendar: {
          from,
          to,
          today,
          timeZone: "Asia/Jakarta",
          items: allItems.filter((item) => item.date >= from && item.date <= to),
          truncated: false,
        },
      });
      await route.fulfill({ status: 200, contentType: "application/json", json: body });
    },
  );

  await signIn(page, OWNER_PERSONA);
  // Desktop week view: compact entries (no project line), capped at 8 + day total + "Show 4 more".
  await page.setViewportSize(DESKTOP);
  await page.goto(`/app/calendar?view=week&date=${today}`);
  const main = page.locator("main[data-calendar-state=ready]");
  await expect(main).toBeVisible();
  const todayCol = main.locator(`[data-calendar-day='${today}']`);
  await expect(todayCol.locator("[data-slot=calendar-item]")).toHaveCount(8);
  await expect(todayCol.locator("[data-slot=calendar-item-project]")).toHaveCount(0);
  await expect(todayCol.locator("[data-slot=calendar-item-status]").first()).toHaveText("In progress");
  // R2-9a: accessible name carries kind, title, status and project.
  await expect(todayCol.locator("[data-slot=calendar-item]").first()).toHaveAccessibleName(
    "Task: Wed deliverable task 1 · In progress · Shared Calendar Platform",
  );
  // R2-5: capped week day states its total.
  await expect(todayCol.locator("[data-slot=calendar-day-total]")).toHaveText("12 items");
  const expandWeek = todayCol.locator("[data-slot=calendar-day-expand]");
  await expect(expandWeek).toHaveText("Show 4 more");
  // R2-7: screen-reader label names its day.
  await expect(expandWeek).toHaveAccessibleName("Show 4 more on Wednesday, Dec 23, 2026");
  await expect(expandWeek).toHaveAttribute("aria-expanded", "false");
  // R2-4: all shown week titles remain distinguishable without hover at 768 and 1366 px.
  for (const vp of [TABLET, DESKTOP]) {
    await page.setViewportSize(vp);
    await settle(page);
    const clippedTitles = await todayCol.locator("[data-slot=calendar-item-title]").evaluateAll((nodes) =>
      nodes
        .filter((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent ?? ""),
    );
    expect(clippedTitles, `week titles clipped@${vp.width}`).toEqual([]);
  }
  await shot(page, "f06-calendar-week", [TABLET, DESKTOP, WIDE]);
  await expandWeek.click();
  await expect(expandWeek).toHaveAttribute("aria-expanded", "true");
  await expect(todayCol.locator("[data-slot=calendar-item]")).toHaveCount(12);

  // Mobile agenda: Jump to Today, day total, capped at 5 + "Show 2 more".
  await page.setViewportSize(MOBILE);
  await page.goto(`/app/calendar?view=month&date=${today}`);
  await expect(page.locator("main[data-calendar-layout=agenda]")).toBeVisible();
  const jumpBtn = main.locator("[data-slot=calendar-jump-today]");
  await expect(jumpBtn).toBeVisible();
  const yesterdaySection = main.locator(`[data-calendar-day='${yesterday}']`);
  await expect(yesterdaySection.locator("[data-slot=calendar-day-total]")).toHaveText("7 items");
  await expect(yesterdaySection.locator("[data-slot=calendar-item]")).toHaveCount(5);
  const expandAgenda = yesterdaySection.locator("[data-slot=calendar-day-expand]");
  await expect(expandAgenda).toHaveText("Show 2 more");
  await expect(expandAgenda).toHaveAccessibleName("Show 2 more on Tuesday, Dec 22, 2026");
  await expect(expandAgenda).toHaveAttribute("aria-expanded", "false");
  await shot(page, "f06-calendar-agenda", [MOBILE]);
  await expandAgenda.click();
  await expect(yesterdaySection.locator("[data-slot=calendar-item]")).toHaveCount(7);
  await jumpBtn.click();
  await expect(main.locator(`[data-calendar-day='${today}'] h2`)).toBeFocused();
  expect(errors).toEqual([]);
});

test("F-07: Timeline has at most one primary Verify button and shows open required task count on the row", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const res = await owner.get("/api/v1/projects?limit=25");
    const projects = ((await res.json()) as { items: { id: string; reportingMode: string }[] }).items;
    const finiteProject = projects.find((project) => project.reportingMode === "finite")!;

    await page.route(
      (url) => url.pathname === `/api/v1/projects/${finiteProject.id}/milestones`,
      async (route) => {
        const body = milestoneListResponseSchema.parse({
          ok: true,
          progress: {
            reportingMode: "finite",
            showProgressBar: true,
            baselineVersion: 1,
            progress: { kind: "known", percent: 0, weightedVerified: 0, totalWeight: 100 },
          },
          nextMilestone: { id: "ms-1", name: "Blocked milestone", targetDate: "2026-12-28" },
          milestones: [
            {
              id: "ms-1",
              name: "Blocked milestone",
              criteria: "Finish required task.",
              weight: 30,
              startDate: "2026-12-20",
              targetDate: "2026-12-28",
              status: "active",
              verifiedAt: null,
              verifiedBy: null,
              tasks: [{ taskId: "t-open-1", title: "Open task", status: "in_progress", required: true }],
              version: 1,
              allowedActions: { verify: true, editTasks: true },
            },
            {
              id: "ms-2",
              name: "Ready milestone one",
              criteria: "All required tasks done.",
              weight: 40,
              startDate: "2026-12-29",
              targetDate: "2027-01-05",
              status: "active",
              verifiedAt: null,
              verifiedBy: null,
              tasks: [{ taskId: "t-done-1", title: "Done task", status: "done", required: true }],
              version: 1,
              allowedActions: { verify: true, editTasks: true },
            },
            {
              id: "ms-3",
              name: "Ready milestone two",
              criteria: "Also ready.",
              weight: 30,
              startDate: "2027-01-06",
              targetDate: "2027-01-12",
              status: "active",
              verifiedAt: null,
              verifiedBy: null,
              tasks: [],
              version: 1,
              allowedActions: { verify: true, editTasks: true },
            },
          ],
          projectVersion: 1,
          allowedActions: { createBaseline: true, managePeriodKpis: false },
          computedAt: "2026-12-27T06:00:00Z",
        });
        await route.fulfill({ status: 200, contentType: "application/json", json: body });
      },
    );

    await page.addInitScript(() => {
      const scrolled: string[] = [];
      (window as unknown as { __scrolledMilestoneIds: string[] }).__scrolledMilestoneIds = scrolled;
      const orig = HTMLElement.prototype.scrollIntoView;
      HTMLElement.prototype.scrollIntoView = function (arg?: boolean | ScrollIntoViewOptions) {
        const milestoneId = this.getAttribute("data-milestone-item");
        if (milestoneId) scrolled.push(milestoneId);
        return orig.call(this, arg);
      };
    });

    await page.route(
      (url) => url.pathname === `/api/v1/projects/${finiteProject.id}/baselines`,
      async (route) => {
        const body = baselineListResponseSchema.parse({
          ok: true,
          baselines: [
            {
              id: "bl-1",
              version: 1,
              reason: null,
              createdAt: "2026-12-20T06:00:00Z",
              createdBy: { id: "syn-owner-1", name: OWNER_PERSONA.name },
              milestones: [
                { id: "ms-1", name: "Blocked milestone", weight: 30, targetDate: "2026-12-28", status: "active" },
                { id: "ms-2", name: "Ready milestone one", weight: 40, targetDate: "2027-01-05", status: "active" },
                { id: "ms-3", name: "Ready milestone two", weight: 30, targetDate: "2027-01-12", status: "active" },
              ],
              progress: { kind: "known", percent: 0, weightedVerified: 0, totalWeight: 100 },
            },
          ],
          requiresOwnerApproval: false,
          projectVersion: 1,
          allowedActions: { createBaseline: true, managePeriodKpis: false },
        });
        await route.fulfill({ status: 200, contentType: "application/json", json: body });
      },
    );

    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    await page.goto(`/app/projects/${encodeURIComponent(finiteProject.id)}/timeline`);
    await expect(page.locator("main[data-timeline-state=ready]")).toBeVisible();

    await expect(page.locator("[data-verify-emphasis=primary]")).toHaveCount(1);
    await expect(
      page.locator("[data-milestone-item=ms-2] [data-verify-emphasis=primary]"),
    ).toHaveCount(1);
    await expect(
      page.locator("[data-milestone-item=ms-1] [data-verify-emphasis=secondary]"),
    ).toHaveCount(1);
    await expect(
      page.locator("[data-milestone-item=ms-3] [data-verify-emphasis=secondary]"),
    ).toHaveCount(1);
    await expect(page.locator("[data-milestone-item=ms-1] [data-slot=milestone-open-required]")).toHaveText(
      "1 required task open",
    );

    // R2-11: uniform light divider between every milestone row (Tailwind v4 divide-y sets border-bottom on :not(:last-child)).
    const dividers = await page.evaluate(() => {
      const list = document.querySelector("[data-timeline-section=milestones] ol");
      const listBorder = list ? getComputedStyle(list).borderTopColor : "";
      const rows = ["ms-1", "ms-2"].map((id) => {
        const el = document.querySelector(`[data-milestone-item='${id}']`);
        return el ? getComputedStyle(el).borderBottomColor : "";
      });
      return { listBorder, rows };
    });
    expect(dividers.rows).toEqual([dividers.listBorder, dividers.listBorder]);

    await shot(page, "f07-timeline", ALL_WIDTHS);

    // R2-9b: choosing a stage selects and scrolls its milestone row into view.
    await page.setViewportSize(DESKTOP);
    await page.locator("[data-timeline-section=stage-map] [data-stage-id=ms-3] button").click();
    await expect(page.locator("[data-milestone-item=ms-3]")).toHaveAttribute("data-selected", "true");
    const scrolledIds = await page.evaluate(
      () => (window as unknown as { __scrolledMilestoneIds: string[] }).__scrolledMilestoneIds,
    );
    expect(scrolledIds).toContain("ms-3");
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("F-08: Daily check-in starts collapsed before prompt and after submit, auto-opens when due, protects unsaved/amending state", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  let state: CheckinTodayResponse = checkinTodayResponseSchema.parse({
    ok: true,
    wibDate: "2026-12-27",
    promptOpen: false,
    autoList: [1, 2, 3].map((idx) => ({
      task: { id: `syn-t-${idx}`, title: `Task change ${idx}` },
      project: { id: "syn-p-1", name: "Daily Check-in Platform" },
      toStatus: "in_progress",
      changedAt: `2026-12-27T0${idx}:00:00Z`,
    })),
    autoListTruncated: false,
    checkin: null,
  });

  await page.route(
    (url) => url.pathname === "/api/v1/checkins/today",
    async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, contentType: "application/json", json: state });
        return;
      }
      const payload = JSON.parse(route.request().postData() ?? "{}") as { note?: string };
      const saved = {
        id: "syn-ci-1",
        user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
        wibDate: state.wibDate,
        note: payload.note ?? "",
        tasks: state.autoList.map(({ task, project, toStatus }) => ({ task, project, toStatus })),
        createdAt: "2026-12-27T09:42:00Z",
        updatedAt: "2026-12-27T09:42:00Z",
        version: 1,
      };
      state = checkinTodayResponseSchema.parse({ ...state, promptOpen: false, checkin: saved });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        json: checkinCommandResponseSchema.parse({ ok: true, checkin: saved, version: 1, mutationId: "mut-ci-1" }),
      });
    },
  );

  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(MOBILE);
  await page.goto("/app/work");
  const card = page.locator("[data-slot=daily-checkin]");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-checkin-expanded", "false");
  const toggle = card.locator("[data-slot=checkin-toggle]");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(card).toContainText("3 task changes");
  await expect(card).toContainText("Not checked in yet");
  await expect(card.locator("textarea")).toHaveCount(0);
  await shot(page, "f08-checkin-collapsed", ALL_WIDTHS);

  // R2-8: opening leaves focus on the toggle button (not an unnamed panel div).
  await page.setViewportSize(MOBILE);
  await toggle.click();
  await expect(card).toHaveAttribute("data-checkin-expanded", "true");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toBeFocused();
  await card.getByLabel("Note (optional)").fill("Draft note kept open");
  await expect(toggle).toBeDisabled();

  // Prompt due -> opens automatically.
  state = { ...state, promptOpen: true, checkin: null };
  await page.goto("/app/work");
  await expect(card).toHaveAttribute("data-checkin-expanded", "true");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await shot(page, "f08-checkin-prompt-open", [MOBILE, DESKTOP]);
  if (SHOTS_DIR) {
    await page.setViewportSize(TABLET);
    await settle(page);
    await page.screenshot({ path: path.join(SHOTS_DIR, "f08-checkin-open-768.png"), fullPage: true });
    await page.setViewportSize(MOBILE);
  }

  // Submitting collapses back to the header bar and focuses the receipt.
  await card.getByRole("button", { name: "Submit check-in" }).click();
  await expect(card).toHaveAttribute("data-checkin-expanded", "false");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(card.locator("[data-slot=checkin-receipt]")).toBeFocused();
  await expect(card.locator("[data-slot=checkin-receipt]")).toContainText("Checked in at 16:42 WIB");

  // Re-opening and starting an amendment locks it open.
  await toggle.click();
  await card.getByRole("button", { name: "Amend check-in" }).click();
  await expect(toggle).toBeDisabled();
  expect(errors).toEqual([]);
});

test("F-13: Updates underline task links only on hover/focus and cap check-in task changes at 5", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await page.route(
    (url) => url.pathname === "/api/v1/updates",
    async (route) => {
      const body = projectUpdateListResponseSchema.parse({
        ok: true,
        items: [
          {
            id: "upd-1",
            project: { id: "syn-p-1", name: "Shared Updates Platform" },
            author: { id: "syn-u-1", name: "Dara Delivery" },
            status: "posted",
            periodStart: "2026-12-21",
            periodEnd: "2026-12-27",
            summary: "Completed the weekly milestones cleanly.",
            activeWork: "",
            nextSteps: "",
            completedTasks: [{ id: "t-upd-1", title: "Shipped update row layout", status: "done" }],
            postedAt: "2026-12-26T10:00:00Z",
            amendedAt: null,
            revisionCount: 1,
            createdAt: "2026-12-26T10:00:00Z",
            updatedAt: "2026-12-26T10:00:00Z",
            version: 1,
          },
        ],
        nextCursor: null,
      });
      await route.fulfill({ status: 200, contentType: "application/json", json: body });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/v1/checkins",
    async (route) => {
      const body = checkinListResponseSchema.parse({
        ok: true,
        items: [
          {
            id: "ci-1",
            user: { id: "syn-owner-1", name: OWNER_PERSONA.name },
            wibDate: "2026-12-26",
            note: "Busy Friday.",
            tasks: Array.from({ length: 8 }, (_, idx) => ({
              task: { id: `ci-t-${idx + 1}`, title: `Check-in task ${idx + 1}` },
              project: { id: "syn-p-1", name: "Shared Updates Platform" },
              toStatus: "done" as const,
            })),
            createdAt: "2026-12-26T10:00:00Z",
            updatedAt: "2026-12-26T10:00:00Z",
            version: 1,
          },
        ],
        nextCursor: null,
      });
      await route.fulfill({ status: 200, contentType: "application/json", json: body });
    },
  );

  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/updates");
  const updateLink = page.locator("[data-slot=update-completed] a").first();
  const checkinSection = page.locator("[data-rollup-section=checkins]");
  const checkinLinks = checkinSection.locator("[data-checkin-id=ci-1] ul li a");
  await expect(updateLink).toBeVisible();
  await expect(checkinLinks).toHaveCount(5);

  const expandCheckin = checkinSection.locator("[data-checkin-id=ci-1] button[aria-expanded]");
  await expect(expandCheckin).toHaveText("Show all 8 task changes");
  await expect(expandCheckin).toHaveAttribute("aria-expanded", "false");

  expect(await updateLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");
  expect(await checkinLinks.first().evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");

  await updateLink.hover();
  expect(await updateLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain("underline");
  await checkinLinks.first().focus();
  expect(await checkinLinks.first().evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain("underline");

  await shot(page, "f13-updates", ALL_WIDTHS);
  // R2-6: task links on 390 px mobile have at least 44 px tap height.
  await page.setViewportSize(MOBILE);
  await settle(page);
  expect((await updateLink.boundingBox())!.height, "update task link height@390").toBeGreaterThanOrEqual(44);
  expect((await checkinLinks.first().boundingBox())!.height, "check-in task link height@390").toBeGreaterThanOrEqual(44);
  await page.setViewportSize(DESKTOP);
  await expandCheckin.click();
  await expect(expandCheckin).toHaveAttribute("aria-expanded", "true");
  await expect(expandCheckin).toHaveText("Show fewer task changes");
  await expect(checkinLinks).toHaveCount(8);
  expect(errors).toEqual([]);
});

test("F-14: Standalone role labels render capitalized as Owner in Members and Assign accountable owner", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    await page.goto("/app/settings/members");
    const ownerRow = page.locator("tbody tr", { hasText: OWNER_PERSONA.email });
    await expect(ownerRow.getByRole("cell").nth(1)).toHaveText("Owner");
    await shot(page, "f14-members", ALL_WIDTHS);

    await page.goto("/app/settings/teams");
    await expect(page.locator("table")).toBeVisible();
    await shot(page, "f14-teams", [MOBILE, DESKTOP]);

    const res = await owner.get("/api/v1/projects?limit=20");
    const projects = ((await res.json()) as { items: { id: string; lifecycle: string }[] }).items;
    const project =
      projects.find(
        (item) => item.lifecycle !== "completed" && item.lifecycle !== "cancelled" && item.lifecycle !== "archived",
      ) ?? projects[0]!;
    await page.route(
      (url) => url.pathname === `/api/v1/projects/${project.id}`,
      async (route) => {
        const projectRes = await route.fetch();
        const body = (await projectRes.json()) as { ok: boolean; project: Record<string, unknown> };
        body.project.needsOwner = true;
        await route.fulfill({ response: projectRes, json: body });
      },
    );
    await page.goto(`/app/projects/${encodeURIComponent(project.id)}`);
    await page.getByRole("button", { name: "Assign owner" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const ownerRadio = dialog.getByRole("radio", { name: new RegExp(OWNER_PERSONA.name) });
    await expect(ownerRadio).toBeVisible();
    const ownerLabel = ownerRadio.locator("xpath=ancestor::label[1]");
    await expect(ownerLabel).toContainText("Owner");
    expect(await ownerLabel.textContent()).not.toMatch(/\bowner\b/);
    await shot(page, "f14-assign-owner", [MOBILE, DESKTOP]);
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------------------
// REPAIR-UI-SCREENS-2 dedicated behavioral regression tests
// ---------------------------------------------------------------------------

async function expectTaskRowsClean(page: Page, scopeSelector: string, label: string): Promise<void> {
  for (const vp of [TABLET, LAPTOP, DESKTOP]) {
    await page.setViewportSize(vp);
    await settle(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${label}@${vp.width}: horizontal overflow`).toBeLessThanOrEqual(0);

    const problems = await page.locator(scopeSelector).evaluateAll((rows) => {
      const issues: string[] = [];
      for (const row of rows) {
        const rowBox = row.getBoundingClientRect();
        const padRight = Number.parseFloat(getComputedStyle(row).paddingRight) || 0;
        const rowRight = rowBox.right - padRight;
        const title = row.querySelector("[data-peek-trigger]");
        const status = row.querySelector("[data-slot=task-status]");
        const due = row.querySelector("[data-slot=task-due-date]");
        if (title) {
          const tBox = title.getBoundingClientRect();
          const colBox = (title.parentElement ?? title).getBoundingClientRect();
          if (colBox.width < 180) {
            issues.push(`narrow title column (${Math.round(colBox.width)} px): ${title.textContent?.slice(0, 30)}`);
          }
          if (status) {
            const sBox = status.getBoundingClientRect();
            const overlaps =
              tBox.left < sBox.right - 0.5 &&
              tBox.right > sBox.left + 0.5 &&
              tBox.top < sBox.bottom - 0.5 &&
              tBox.bottom > sBox.top + 0.5;
            if (overlaps) {
              issues.push(`title/status overlap: ${title.textContent?.slice(0, 30)}`);
            }
          }
        }
        if (due) {
          const range = document.createRange();
          range.selectNodeContents(due);
          if (range.getBoundingClientRect().right > rowRight + 0.5) {
            issues.push(`clipped due date (${Math.round(range.getBoundingClientRect().right)}>${Math.round(rowRight)}): ${due.textContent}`);
          }
        }
      }
      return issues;
    });
    expect(problems, `${label}@${vp.width}`).toEqual([]);
  }
}

test("R2-1: My Work and Overview TaskRows never overlap title/status, clip due dates, or overflow at 768, 1024, 1366 px", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(TABLET);
  await page.goto("/app/work");
  await expect(page.locator("[data-slot=task-row]").first()).toBeVisible();
  await expectTaskRowsClean(page, "[data-slot=task-row]", "my-work");

  await page.goto("/app");
  await expect(page.locator("[data-overview-section=my-next-work] [data-slot=task-row]").first()).toBeVisible();
  await expectTaskRowsClean(page, "[data-overview-section=my-next-work] [data-slot=task-row]", "overview");
  expect(errors).toEqual([]);
});

function makeCheckinState(overrides: Partial<CheckinTodayResponse> = {}): CheckinTodayResponse {
  return checkinTodayResponseSchema.parse({
    ok: true,
    wibDate: "2026-12-27",
    promptOpen: false,
    autoList: [
      {
        task: { id: "syn-t-1", title: "Task change 1" },
        project: { id: "syn-p-1", name: "Daily Check-in Platform" },
        toStatus: "in_progress",
        changedAt: "2026-12-27T01:00:00Z",
      },
    ],
    autoListTruncated: false,
    checkin: null,
    ...overrides,
  });
}

async function triggerWindowRefetch(page: Page, waitForNextGet: () => Promise<void>): Promise<void> {
  const next = waitForNextGet();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await next;
}

test("R2-3a: unsaved check-in note survives background refetch when another window submits today", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  let state = makeCheckinState();
  let resolveNextGet: (() => void) | null = null;
  await page.route(
    (url) => url.pathname === "/api/v1/checkins/today",
    async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", json: state });
      resolveNextGet?.();
      resolveNextGet = null;
    },
  );
  const waitForNextGet = () => new Promise<void>((resolve) => { resolveNextGet = resolve; });

  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  const card = page.locator("[data-slot=daily-checkin]");
  await card.locator("[data-slot=checkin-toggle]").click();
  await card.getByLabel("Note (optional)").fill("Unsaved draft before refetch");

  state = makeCheckinState({
    checkin: {
      id: "syn-other-1",
      user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
      wibDate: "2026-12-27",
      note: "Submitted elsewhere",
      tasks: [],
      createdAt: "2026-12-27T09:40:00Z",
      updatedAt: "2026-12-27T09:40:00Z",
      version: 1,
    },
  });
  await triggerWindowRefetch(page, waitForNextGet);

  await expect(card).toHaveAttribute("data-checkin-expanded", "true");
  await expect(card).toHaveAttribute("data-checkin-state", "amending");
  await expect(card.getByLabel("Note (optional)")).toHaveValue("Unsaved draft before refetch");
  await expect(card.locator("[data-slot=checkin-error]")).toContainText("another window");
  expect(errors).toEqual([]);
});

test("R2-3b: Hide check-in is re-enabled over submitted view when form unmounts after failure", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  let state = makeCheckinState();
  let resolveNextGet: (() => void) | null = null;
  await page.route(
    (url) => url.pathname === "/api/v1/checkins/today",
    async (route) => {
      if (route.request().method() === "PUT") {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          json: { ok: false, error: { code: "INTERNAL", message: "Synthetic failure." } },
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", json: state });
      resolveNextGet?.();
      resolveNextGet = null;
    },
  );
  const waitForNextGet = () => new Promise<void>((resolve) => { resolveNextGet = resolve; });

  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  const card = page.locator("[data-slot=daily-checkin]");
  const toggle = card.locator("[data-slot=checkin-toggle]");
  await toggle.click();
  await card.getByRole("button", { name: "Submit check-in" }).click();
  await expect(card.locator("[data-slot=checkin-error]")).toBeVisible();
  await expect(toggle).toBeDisabled();

  state = makeCheckinState({
    checkin: {
      id: "syn-other-2",
      user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
      wibDate: "2026-12-27",
      note: "Other window",
      tasks: [],
      createdAt: "2026-12-27T09:40:00Z",
      updatedAt: "2026-12-27T09:40:00Z",
      version: 1,
    },
  });
  await triggerWindowRefetch(page, waitForNextGet);

  await expect(card).toHaveAttribute("data-checkin-state", "submitted");
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(card).toHaveAttribute("data-checkin-expanded", "false");
  expect(errors).toEqual([]);
});

test("R2-3c: save in progress keeps check-in card open so failure is always shown", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const state = makeCheckinState();
  let releasePut: () => void = () => undefined;
  const putGate = new Promise<void>((resolve) => {
    releasePut = resolve;
  });
  let putStartedResolve: () => void = () => undefined;
  const putStarted = new Promise<void>((resolve) => {
    putStartedResolve = resolve;
  });
  await page.route(
    (url) => url.pathname === "/api/v1/checkins/today",
    async (route) => {
      if (route.request().method() === "PUT") {
        putStartedResolve();
        await putGate;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          json: { ok: false, error: { code: "INTERNAL", message: "Synthetic failure." } },
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", json: state });
    },
  );

  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  const card = page.locator("[data-slot=daily-checkin]");
  const toggle = card.locator("[data-slot=checkin-toggle]");
  await toggle.click();
  await card.getByRole("button", { name: "Submit check-in" }).click();
  await putStarted;
  await expect(toggle).toBeDisabled();
  releasePut();
  await expect(card).toHaveAttribute("data-checkin-expanded", "true");
  await expect(card.locator("[data-slot=checkin-error]")).toBeVisible();
  expect(errors).toEqual([]);
});

test("R2-3d: promptOpen turning true and new WIB day auto-open check-in even after user hid it", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  let state = makeCheckinState({ wibDate: "2026-12-27", promptOpen: false });
  let resolveNextGet: (() => void) | null = null;
  await page.route(
    (url) => url.pathname === "/api/v1/checkins/today",
    async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", json: state });
      resolveNextGet?.();
      resolveNextGet = null;
    },
  );
  const waitForNextGet = () => new Promise<void>((resolve) => { resolveNextGet = resolve; });

  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  const card = page.locator("[data-slot=daily-checkin]");
  const toggle = card.locator("[data-slot=checkin-toggle]");
  await toggle.click();
  await expect(card).toHaveAttribute("data-checkin-expanded", "true");
  await toggle.click();
  await expect(card).toHaveAttribute("data-checkin-expanded", "false");

  // Prompt becomes due -> auto-opens even though user hid it earlier.
  state = makeCheckinState({ wibDate: "2026-12-27", promptOpen: true });
  await triggerWindowRefetch(page, waitForNextGet);
  await expect(card).toHaveAttribute("data-checkin-expanded", "true");

  // Hiding after prompt is due still works.
  await toggle.click();
  await expect(card).toHaveAttribute("data-checkin-expanded", "false");

  // New WIB day with prompt due -> auto-opens again.
  state = makeCheckinState({ wibDate: "2026-12-28", promptOpen: true });
  await triggerWindowRefetch(page, waitForNextGet);
  await expect(card).toHaveAttribute("data-checkin-expanded", "true");
  expect(errors).toEqual([]);
});

test("R2-9: Update comment assignment notice receives focus after commit", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const res = await owner.get("/api/v1/projects?limit=10");
    const project = ((await res.json()) as { items: { id: string; name: string }[] }).items[0]!;
    const now = "2026-12-26T10:00:00Z";
    const assignment = {
      id: "asg-1",
      commentId: "cmt-1",
      status: "open" as const,
      assignee: { id: "syn-owner-1", name: OWNER_PERSONA.name },
      assignedBy: { id: "syn-dir-1", name: "Dara Delivery" },
      acknowledgedAt: null,
      resolvedAt: null,
      resolvedBy: null,
      reopenReason: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };

    await page.route(
      (url) => url.pathname === `/api/v1/projects/${project.id}/updates`,
      async (route) => {
        const body = projectUpdateListResponseSchema.parse({
          ok: true,
          items: [
            {
              id: "upd-assign-1",
              project: { id: project.id, name: project.name },
              author: { id: "syn-dir-1", name: "Dara Delivery" },
              status: "posted",
              periodStart: "2026-12-21",
              periodEnd: "2026-12-27",
              summary: "Update with assigned comment.",
              activeWork: "",
              nextSteps: "",
              completedTasks: [],
              postedAt: now,
              amendedAt: null,
              revisionCount: 1,
              createdAt: now,
              updatedAt: now,
              version: 1,
            },
          ],
          nextCursor: null,
        });
        await route.fulfill({ status: 200, contentType: "application/json", json: body });
      },
    );
    await page.route(
      (url) => url.pathname === "/api/v1/updates/upd-assign-1/comments",
      async (route) => {
        const body = commentListResponseSchema.parse({
          ok: true,
          items: [
            {
              id: "cmt-1",
              replyToCommentId: null,
              author: { id: "syn-dir-1", name: "Dara Delivery" },
              body: "Please acknowledge this note.",
              mentions: [],
              createdAt: now,
              replies: [],
              assignment,
              allowedActions: { assign: false, acknowledge: true, resolve: false, reopen: false },
            },
          ],
          nextCursor: null,
        });
        await route.fulfill({ status: 200, contentType: "application/json", json: body });
      },
    );
    await page.route(
      (url) => url.pathname === "/api/v1/comments/cmt-1/assignment/acknowledge",
      async (route) => {
        const body = commentAssignmentCommandResponseSchema.parse({
          ok: true,
          assignment: { ...assignment, status: "acknowledged", acknowledgedAt: now, version: 2 },
          allowedActions: { assign: false, acknowledge: false, resolve: true, reopen: false },
          version: 2,
          mutationId: "mut-asg-1",
        });
        await route.fulfill({ status: 200, contentType: "application/json", json: body });
      },
    );

    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(DESKTOP);
    await page.goto(`/app/projects/${encodeURIComponent(project.id)}/updates`);
    await page.getByRole("button", { name: "Comments" }).click();
    await page.getByRole("button", { name: "Acknowledge" }).click();
    const notice = page.locator("[data-slot=assignment-notice]");
    await expect(notice).toHaveText("Assignment acknowledged.");
    await expect(notice).toBeFocused();
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});
