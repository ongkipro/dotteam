import { mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { shareLinkListResponseSchema } from "@dotteam/shared/contracts/client-journey";
import {
  commentAssignmentCommandResponseSchema,
  commentListResponseSchema,
} from "@dotteam/shared/contracts/comments";
import { calendarResponseSchema, isoWeekdayOf } from "@dotteam/shared/contracts/coordination";
import { baselineListResponseSchema, milestoneListResponseSchema } from "@dotteam/shared/contracts/milestones";
import {
  checkinCommandResponseSchema,
  checkinListResponseSchema,
  checkinTodayResponseSchema,
  projectUpdateListResponseSchema,
  type CheckinTodayResponse,
} from "@dotteam/shared/contracts/updates";
import { expect, test, type Page, type Route } from "@playwright/test";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { openPersonaApi, OWNER_PERSONA, signInPersona, useSyntheticClientIp, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot } from "./helpers/ui-gate-snapshot";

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
  const expectedOrder = ["All", "Projects", "Tasks", "Milestones", "Updates", "Handovers", "Messages"];
  await expect(tabs).toHaveCount(expectedOrder.length);
  for (let i = 0; i < expectedOrder.length; i += 1) {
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
  for (let i = 1; i < expectedOrder.length; i += 1) {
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

  // The refused save is answered first; Cancel then unmounts the form.
  await expect(card.locator("[data-slot=checkin-error]")).toContainText("another window");
  await expect(card.getByLabel("Note (optional)")).toHaveValue("Other window");
  await card.getByRole("button", { name: "Cancel" }).click();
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

// ---------------------------------------------------------------------------
// REPAIR-UI-LOWS dedicated behavioral & visual regression tests
// ---------------------------------------------------------------------------

const LOWS_SHOTS_DIR = process.env.REPAIR_LOWS_SHOTS_DIR;
const LOWS_B_SHOTS_DIR = process.env.REPAIR_LOWS_B_SHOTS_DIR;
const LOWS_WIDTHS = [MOBILE, TABLET, DESKTOP] as const;

async function shotLows(
  page: Page,
  name: string,
  widths: readonly { readonly width: number; readonly height: number }[] = LOWS_WIDTHS,
): Promise<void> {
  if (!LOWS_SHOTS_DIR) return;
  await mkdir(LOWS_SHOTS_DIR, { recursive: true });
  for (const vp of widths) {
    await page.setViewportSize(vp);
    await settle(page);
    await page.screenshot({ path: path.join(LOWS_SHOTS_DIR, `${name}-${vp.width}.png`), fullPage: true });
  }
}

async function shotLowsB(
  page: Page,
  name: string,
  widths: readonly { readonly width: number; readonly height: number }[],
): Promise<void> {
  if (!LOWS_B_SHOTS_DIR) return;
  await mkdir(LOWS_B_SHOTS_DIR, { recursive: true });
  for (const vp of widths) {
    await page.setViewportSize(vp);
    await settle(page);
    await captureEvidenceScreenshot(page, path.join(LOWS_B_SHOTS_DIR, `${name}-${vp.width}.png`), { fullPage: true });
  }
}

test("LOWS-1: carrying a typed check-in note into an amendment keeps focus in the note field and never steals idle focus", async ({
  page,
}) => {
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
  const noteField = card.getByLabel("Note (optional)");
  await noteField.click();
  await noteField.fill("Typed before refetch");

  // Case A: focus IS in the textarea -> stays there and typing appends.
  state = makeCheckinState({
    checkin: {
      id: "syn-lows-1a",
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
  await expect(card).toHaveAttribute("data-checkin-state", "amending");
  await expect(card.locator("[data-slot=checkin-error]")).toContainText("another window");
  await expect(noteField).toBeFocused();
  await page.keyboard.type(" + kept");
  await expect(noteField).toHaveValue("Typed before refetch + kept");
  await shotLows(page, "lows-01-checkin-carried", LOWS_WIDTHS);

  // Case B: focus is NOT in the textarea -> refetch never steals focus into it.
  state = makeCheckinState();
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  await card.locator("[data-slot=checkin-toggle]").click();
  await noteField.fill("Draft while blurred");
  await noteField.blur();
  await expect(noteField).not.toBeFocused();
  state = makeCheckinState({
    checkin: {
      id: "syn-lows-1b",
      user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
      wibDate: "2026-12-27",
      note: "Other window 2",
      tasks: [],
      createdAt: "2026-12-27T09:41:00Z",
      updatedAt: "2026-12-27T09:41:00Z",
      version: 1,
    },
  });
  await triggerWindowRefetch(page, waitForNextGet);
  await expect(card).toHaveAttribute("data-checkin-state", "amending");
  await expect(noteField).not.toBeFocused();
  await expect(noteField).toHaveValue("Draft while blurred");
  expect(errors).toEqual([]);
});

test("LOWS-2: slow own check-in submit waits when refetch arrives first (receipt on success, uncertain notice on lost response)", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);

  // Branch A: slow PUT eventually succeeds -> shows receipt, never says "another window".
  let state = makeCheckinState();
  let releasePut: () => void = () => undefined;
  let putGate = new Promise<void>((resolve) => { releasePut = resolve; });
  let putStartedResolve: () => void = () => undefined;
  let putStarted = new Promise<void>((resolve) => { putStartedResolve = resolve; });
  let putOutcome: "ok" | "abort" = "ok";
  let resolveNextGet: (() => void) | null = null;
  const waitForNextGet = () => new Promise<void>((resolve) => { resolveNextGet = resolve; });

  const savedCheckin = (note: string) => ({
    id: "syn-lows-2",
    user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
    wibDate: "2026-12-27",
    note,
    tasks: [],
    createdAt: "2026-12-27T09:45:00Z",
    updatedAt: "2026-12-27T09:45:00Z",
    version: 1,
  });

  await page.route(
    (url) => url.pathname === "/api/v1/checkins/today",
    async (route) => {
      if (route.request().method() === "PUT") {
        const body = JSON.parse(route.request().postData() ?? "{}") as { note?: string };
        putStartedResolve();
        await putGate;
        if (putOutcome === "abort") {
          await route.abort("failed");
          return;
        }
        const saved = savedCheckin(body.note ?? "");
        state = makeCheckinState({ checkin: saved });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          json: checkinCommandResponseSchema.parse({ ok: true, checkin: saved, version: 1, mutationId: "mut-lows-2" }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", json: state });
      resolveNextGet?.();
      resolveNextGet = null;
    },
  );

  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  const card = page.locator("[data-slot=daily-checkin]");
  await card.locator("[data-slot=checkin-toggle]").click();
  await card.getByLabel("Note (optional)").fill("Slow own submit ok");
  await card.getByRole("button", { name: "Submit check-in" }).click();
  await putStarted;

  // Check-in arrives via refetch before our slow PUT finishes.
  state = makeCheckinState({ checkin: savedCheckin("Slow own submit ok") });
  await triggerWindowRefetch(page, waitForNextGet);
  await expect(card.locator("[data-slot=checkin-error]")).toHaveCount(0);
  await expect(card).toHaveAttribute("data-checkin-state", "open");
  await expect(card.getByRole("button", { name: "Saving…" })).toBeDisabled();

  releasePut();
  await expect(card).toHaveAttribute("data-checkin-state", "submitted");
  await expect(card.locator("[data-slot=checkin-receipt]")).toContainText("Checked in at 16:45 WIB");
  await expect(card.locator("[data-slot=checkin-error]")).toHaveCount(0);

  // Branch B: slow PUT response is lost after refetch already brought the check-in.
  state = makeCheckinState();
  putOutcome = "abort";
  putGate = new Promise<void>((resolve) => { releasePut = resolve; });
  putStarted = new Promise<void>((resolve) => { putStartedResolve = resolve; });
  await page.goto("/app/work");
  await card.locator("[data-slot=checkin-toggle]").click();
  await card.getByLabel("Note (optional)").fill("Slow own submit lost");
  await card.getByRole("button", { name: "Submit check-in" }).click();
  await putStarted;

  state = makeCheckinState({ checkin: savedCheckin("Slow own submit lost") });
  await triggerWindowRefetch(page, waitForNextGet);
  await expect(card.locator("[data-slot=checkin-error]")).toHaveCount(0);
  releasePut();

  await expect(card).toHaveAttribute("data-checkin-state", "submitted");
  await expect(card.locator("[data-slot=checkin-receipt]")).toContainText("Checked in at 16:45 WIB");
  await expect(card.locator("[data-slot=checkin-error]")).toHaveCount(0);
  await shotLows(page, "lows-02-checkin-lost", LOWS_WIDTHS);

  const unexpected = errors.filter((line) => !line.includes("net::ERR_FAILED"));
  expect(unexpected).toEqual([]);
});

test("LOWS-B-F2: status 0, 502, 504, and unreadable 200 show may-already-be-saved at once (initial and amend); 429 keeps could-not-be-saved", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  let state = makeCheckinState();
  let putBehavior: "abort" | "502" | "504" | "bad200" | "429" = "abort";
  let resolveNextGet: (() => void) | null = null;
  const waitForNextGet = () => new Promise<void>((resolve) => { resolveNextGet = resolve; });

  await page.route(
    (url) => url.pathname === "/api/v1/checkins/today",
    async (route) => {
      if (route.request().method() === "PUT") {
        if (putBehavior === "abort") {
          await route.abort("failed");
          return;
        }
        if (putBehavior === "502") {
          await route.fulfill({ status: 502, contentType: "text/plain", body: "Bad Gateway" });
          return;
        }
        if (putBehavior === "504") {
          await route.fulfill({ status: 504, contentType: "text/plain", body: "Gateway Timeout" });
          return;
        }
        if (putBehavior === "bad200") {
          await route.fulfill({ status: 200, contentType: "application/json", body: "{not-json" });
          return;
        }
        await route.fulfill({
          status: 429,
          contentType: "application/json",
          json: { ok: false, error: "RATE_LIMITED", message: "Too many requests.", requestId: "req-f2-429" },
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", json: state });
      resolveNextGet?.();
      resolveNextGet = null;
    },
  );

  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  const card = page.locator("[data-slot=daily-checkin]");
  const noteField = card.getByLabel("Note (optional)");

  // Initial submit: status 0, 502, and unreadable 200 (plus 504).
  for (const mode of ["abort", "502", "bad200", "504"] as const) {
    putBehavior = mode;
    state = makeCheckinState();
    await page.setViewportSize(DESKTOP);
    await page.goto("/app/work");
    await card.locator("[data-slot=checkin-toggle]").click();
    const draft = `Initial lost ${mode}`;
    await noteField.fill(draft);
    await card.getByRole("button", { name: "Submit check-in" }).click();
    await expect(card.locator("[data-slot=checkin-error]")).toHaveText(
      "The save response was lost, so your check-in may already be saved. Your note is kept: choose Submit check-in to try again.",
    );
    await expect(noteField).toHaveValue(draft);
    if (mode === "502") {
      await shotLowsB(page, "checkin-lost", [MOBILE, DESKTOP]);
      await page.setViewportSize(DESKTOP);
    }

    // Later refetch shows exact matching check-in -> switches to receipt and clears message.
    state = makeCheckinState({
      checkin: {
        id: `syn-f2-${mode}`,
        user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
        wibDate: "2026-12-27",
        note: draft,
        tasks: [],
        createdAt: "2026-12-27T09:50:00Z",
        updatedAt: "2026-12-27T09:50:00Z",
        version: 1,
      },
    });
    await triggerWindowRefetch(page, waitForNextGet);
    await expect(card).toHaveAttribute("data-checkin-state", "submitted");
    await expect(card.locator("[data-slot=checkin-receipt]")).toContainText("Checked in at 16:50 WIB");
    await expect(card.locator("[data-slot=checkin-error]")).toHaveCount(0);
  }

  // Amendment: 502 shows "Save amendment" button wording, then matching refetch clears message to receipt.
  putBehavior = "502";
  state = makeCheckinState({
    checkin: {
      id: "syn-f2-amend",
      user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
      wibDate: "2026-12-27",
      note: "Version 1 note",
      tasks: [],
      createdAt: "2026-12-27T09:50:00Z",
      updatedAt: "2026-12-27T09:50:00Z",
      version: 1,
    },
  });
  await page.goto("/app/work");
  await card.locator("[data-slot=checkin-toggle]").click();
  await card.getByRole("button", { name: "Amend check-in" }).click();
  await noteField.fill("Version 2 lost");
  await card.getByRole("button", { name: "Save amendment" }).click();
  await expect(card.locator("[data-slot=checkin-error]")).toHaveText(
    "The save response was lost, so your check-in may already be saved. Your note is kept: choose Save amendment to try again, or cancel.",
  );
  await expect(noteField).toHaveValue("Version 2 lost");
  state = makeCheckinState({
    checkin: {
      id: "syn-f2-amend",
      user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
      wibDate: "2026-12-27",
      note: "Version 2 lost",
      tasks: [],
      createdAt: "2026-12-27T09:50:00Z",
      updatedAt: "2026-12-27T09:55:00Z",
      version: 2,
    },
  });
  await triggerWindowRefetch(page, waitForNextGet);
  await expect(card).toHaveAttribute("data-checkin-state", "amended");
  await expect(card.locator("[data-slot=checkin-receipt]")).toContainText("Amended at 16:55 WIB");
  await expect(card.locator("[data-slot=checkin-error]")).toHaveCount(0);

  // Definite refusal (429): keeps "could not be saved".
  putBehavior = "429";
  state = makeCheckinState();
  await page.goto("/app/work");
  await card.locator("[data-slot=checkin-toggle]").click();
  await noteField.fill("Rate limited draft");
  await card.getByRole("button", { name: "Submit check-in" }).click();
  await expect(card.locator("[data-slot=checkin-error]")).toHaveText(
    "Your check-in could not be saved. Check your connection, then try again.",
  );
  await expect(noteField).toHaveValue("Rate limited draft");

  const unexpected = errors.filter(
    (line) =>
      !line.includes("net::ERR_FAILED") &&
      !line.includes("status of 502") &&
      !line.includes("status of 504") &&
      !line.includes("status of 429"),
  );
  expect(unexpected).toEqual([]);
});

// The rules themselves are proven on the model in
// `tests/unit/checkin-model.test.ts`; these run the same findings in the card.

function syntheticCheckin(note: string, version = 1, wibDate = "2026-12-27"): NonNullable<CheckinTodayResponse["checkin"]> {
  return {
    id: `syn-ci-${wibDate}`,
    user: { id: "syn-staff-1", name: SEED_E2E_PERSONAS.staffDelivery.name },
    wibDate,
    note,
    tasks: [],
    createdAt: `${wibDate}T09:40:00Z`,
    updatedAt: `${wibDate}T09:40:00Z`,
    version,
  };
}

/**
 * The check-in card over a synthetic server: `state` is what the next GET
 * returns, `onPut` answers a save. Each save is recorded with its key.
 */
async function openSyntheticCheckin(page: Page, initial: CheckinTodayResponse) {
  const errors = collectUnexpectedPageErrors(page);
  const server = {
    state: initial,
    gets: 0,
    failGets: false,
    puts: [] as unknown[],
    keys: [] as string[],
    onPut: (route: Route): Promise<void> => route.abort("failed"),
  };
  await page.route(
    (url) => url.pathname === "/api/v1/checkins/today",
    async (route) => {
      if (route.request().method() === "PUT") {
        server.puts.push(route.request().postDataJSON());
        server.keys.push(route.request().headers()["idempotency-key"] ?? "");
        await server.onPut(route);
        return;
      }
      server.gets += 1;
      if (server.failGets) return refuseCheckin(429, "RATE_LIMITED")(route);
      await route.fulfill({ status: 200, contentType: "application/json", json: server.state });
    },
  );
  // Counts loads the page has taken in, not responses on the wire: the query
  // cache is written in the microtasks after `json()`, so before this timer.
  await page.addInitScript(() => {
    const target = window as unknown as { checkinLoads: number };
    target.checkinLoads = 0;
    const json = Response.prototype.json;
    Response.prototype.json = async function (this: Response) {
      const body: unknown = await json.call(this);
      if (typeof body === "object" && body !== null && "promptOpen" in body) {
        setTimeout(() => { target.checkinLoads += 1; }, 0);
      }
      return body;
    };
  });
  const loads = () => page.evaluate(() => (window as unknown as { checkinLoads: number }).checkinLoads);
  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  const card = page.locator("[data-slot=daily-checkin]");
  await card.locator("[data-slot=checkin-toggle]").click();
  return {
    server,
    card,
    toggle: card.locator("[data-slot=checkin-toggle]"),
    note: card.getByLabel("Note (optional)"),
    message: card.locator("[data-slot=checkin-error]"),
    receipt: card.locator("[data-slot=checkin-receipt]"),
    storedNote: card.locator("[data-slot=checkin-stored-note]"),
    button: (name: string) => card.getByRole("button", { name, exact: true }),
    /** Changes what is stored and lets the card refetch it, as returning to the tab does. */
    refetch: async (state: CheckinTodayResponse) => {
      const before = await loads();
      server.state = state;
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
      await expect.poll(loads).toBe(before + 1);
    },
    /** No page error (a render loop is one) besides the failed saves the test made. */
    expectNoPageErrors: () =>
      expect(errors.filter((line) => !/net::ERR_FAILED|status of (409|429)/.test(line))).toEqual([]),
  };
}

/** Stores the note as the next version and answers like the API. */
const storeCheckin = (server: { state: CheckinTodayResponse }) => async (route: Route) => {
  const { note } = route.request().postDataJSON() as { note: string };
  const version = (server.state.checkin?.version ?? 0) + 1;
  const checkin = syntheticCheckin(note, version, server.state.wibDate);
  server.state = makeCheckinState({ wibDate: server.state.wibDate, checkin });
  await route.fulfill({
    status: version === 1 ? 201 : 200,
    contentType: "application/json",
    json: checkinCommandResponseSchema.parse({ ok: true, checkin, version, mutationId: `mut-${version}` }),
  });
};

const refuseCheckin = (status: number, error: string, reason?: string) => (route: Route) =>
  route.fulfill({
    status,
    contentType: "application/json",
    json: { ok: false, error, message: "Synthetic refusal.", requestId: "req-syn", ...(reason ? { reason } : {}) },
  });

const TODAY_EMPTY = () => makeCheckinState();
const TODAY_WITH = (note: string, version = 1) => makeCheckinState({ checkin: syntheticCheckin(note, version) });
const NEXT_DAY_EMPTY = () => makeCheckinState({ wibDate: "2026-12-28" });
const NEXT_DAY_WITH = (note: string) =>
  makeCheckinState({ wibDate: "2026-12-28", checkin: syntheticCheckin(note, 1, "2026-12-28") });

test("LOWS-C-1: an amendment refused after midnight keeps the typed note as today's submit", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_WITH("Yesterday's note"));
  await ui.button("Amend check-in").click();
  await ui.note.fill("Typed just before midnight");
  ui.server.onPut = async (route) => {
    ui.server.state = NEXT_DAY_EMPTY();
    await refuseCheckin(409, "VERSION_CONFLICT", "CHECKIN_NOT_SUBMITTED")(route);
  };
  await ui.button("Save amendment").click();

  await expect(ui.card).toHaveAttribute("data-checkin-state", "open");
  await expect(ui.card).toHaveAttribute("data-checkin-expanded", "true");
  await expect(ui.note).toHaveValue("Typed just before midnight");
  await expect(ui.message).toContainText("could not be saved. A new WIB day has started");
  await expect(ui.message).toContainText("Submit check-in");
  await expect(ui.button("Submit check-in")).toBeEnabled();
  await expect(ui.button("Cancel")).toHaveCount(0);
  await shotLowsB(page, "checkin-new-day", [MOBILE, DESKTOP]);
  ui.expectNoPageErrors();
});

test("LOWS-C-2: a draft stays when the new WIB day already has a check-in from another device", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  await ui.note.fill("Draft typed yesterday");
  await ui.refetch(NEXT_DAY_WITH("From the phone"));

  await expect(ui.card).toHaveAttribute("data-checkin-state", "amending");
  await expect(ui.note).toHaveValue("Draft typed yesterday");
  await expect(ui.message).toContainText("A new WIB day has started, and today already has a check-in");
  await expect(ui.storedNote).toContainText("From the phone");
  await shotLowsB(page, "checkin-new-day-checked-in", [MOBILE, DESKTOP]);
  expect(ui.server.puts).toEqual([]);
  ui.expectNoPageErrors();
});

test("LOWS-C-3: text edited after a lost save becomes an amendment once that save turns out stored", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  await ui.note.fill("sent A");
  await ui.button("Submit check-in").click();
  await expect(ui.message).toContainText("may already be saved");
  await expect(ui.message).toContainText("Submit check-in");
  await ui.note.fill("sent A plus more");
  await ui.refetch(TODAY_WITH("sent A"));

  await expect(ui.button("Save amendment")).toBeVisible();
  await expect(ui.message).toHaveCount(0);
  await expect(ui.note).toHaveValue("sent A plus more");
  await expect(ui.note).toBeFocused();
  ui.expectNoPageErrors();
});

test("LOWS-C-4: an untouched amend form takes the newest note, so Save never sends the old one", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_WITH("Version 1"));
  await ui.button("Amend check-in").click();
  await expect(ui.note).toHaveValue("Version 1");
  await ui.refetch(TODAY_WITH("Version 2 from another window", 2));

  await expect(ui.note).toHaveValue("Version 2 from another window");
  await expect(ui.message).toContainText("updated in another window");
  expect(ui.server.puts).toEqual([]);
  await shotLowsB(page, "checkin-updated-elsewhere", [MOBILE, DESKTOP]);
  await ui.button("Save amendment").click();
  await expect(ui.message).toContainText("may already be saved");
  expect(ui.server.puts).toEqual([{ note: "Version 2 from another window", expectedVersion: 2 }]);
  ui.expectNoPageErrors();
});

test("LOWS-C-5: an edited save refused because the lost one is stored does not blame another window", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  await ui.note.fill("Lost A");
  await ui.button("Submit check-in").click();
  await expect(ui.message).toContainText("may already be saved");
  await ui.note.fill("Edited B");
  ui.server.onPut = async (route) => {
    ui.server.state = TODAY_WITH("Lost A");
    await refuseCheckin(409, "VERSION_CONFLICT", "CHECKIN_ALREADY_SUBMITTED")(route);
  };
  await ui.button("Submit check-in").click();

  await expect(ui.card).toHaveAttribute("data-checkin-state", "amending");
  await expect(ui.note).toHaveValue("Edited B");
  await expect(ui.message).toContainText("Your earlier save went through");
  await expect(ui.message).not.toContainText("another window");
  await expect(ui.storedNote).toHaveCount(0);
  ui.server.onPut = storeCheckin(ui.server);
  await ui.button("Save amendment").click();
  await expect(ui.card).toHaveAttribute("data-checkin-state", "amended");
  expect(ui.server.puts.at(-1)).toEqual({ note: "Edited B", expectedVersion: 1 });
  ui.expectNoPageErrors();
});

for (const [name, answer, outcome] of [
  ["lost", (route: Route) => route.abort("failed"), "may already be saved"],
  ["rate limited", refuseCheckin(429, "RATE_LIMITED"), "could not be saved"],
] as const) {
  test(`LOWS-C-6: a save in flight across midnight still reports that it was ${name}`, async ({ page }) => {
    const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    ui.server.onPut = async (route) => {
      await released;
      await answer(route);
    };
    await ui.note.fill("Sent at 23:59");
    await ui.button("Submit check-in").click();
    await expect(ui.button("Saving…")).toBeDisabled();
    await expect(ui.note).toBeDisabled();
    // The page has taken the new day in, and still waits for the save.
    await ui.refetch(NEXT_DAY_EMPTY());
    await expect(ui.button("Saving…")).toBeDisabled();
    await expect(ui.message).toHaveCount(0);
    release();

    await expect(ui.message).toContainText(`Dec 27, 2026 ${outcome}`);
    await expect(ui.message).toContainText("A new WIB day has started");
    await expect(ui.note).toHaveValue("Sent at 23:59");
    await expect(ui.button("Submit check-in")).toBeEnabled();
    await expect(ui.card.locator("time").first()).toHaveAttribute("datetime", "2026-12-28");
    ui.expectNoPageErrors();
  });
}

test("LOWS-C-2b: a new WIB day keeps the typed note and drops yesterday's message and stored note", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  await ui.note.fill("Carry across midnight");
  await ui.refetch(TODAY_WITH("Yesterday's other window note"));
  await expect(ui.message).toContainText("another window");
  await expect(ui.storedNote).toContainText("Yesterday's other window note");
  await expect(ui.note).toHaveValue("Carry across midnight");
  await shotLowsB(page, "checkin-other-window", [MOBILE, DESKTOP]);
  await ui.refetch(NEXT_DAY_EMPTY());
  await expect(ui.card).toHaveAttribute("data-checkin-state", "open");
  await expect(ui.message).toContainText("A new WIB day has started");
  await expect(ui.message).not.toContainText("another window");
  await expect(ui.storedNote).toHaveCount(0);
  await expect(ui.note).toHaveValue("Carry across midnight");
  expect(ui.server.puts).toEqual([]);
  ui.expectNoPageErrors();
});

test("LOWS-C-7: yesterday's prefilled note in an untouched amend form does not become today's", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_WITH("Yesterday's stored note"));
  await ui.button("Amend check-in").click();
  await expect(ui.note).toHaveValue("Yesterday's stored note");
  await ui.refetch(NEXT_DAY_EMPTY());
  await expect(ui.card).toHaveAttribute("data-checkin-state", "open");
  // Nothing typed and no prompt yet: the new day starts collapsed.
  await expect(ui.card).toHaveAttribute("data-checkin-expanded", "false");
  await ui.toggle.click();
  await expect(ui.note).toHaveValue("");
  await expect(ui.message).toHaveCount(0);
  expect(ui.server.puts).toEqual([]);
  ui.expectNoPageErrors();
});

test("LOWS-C-8: submit and amend send one key per text, keep it on a retry, and move focus once", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  await ui.note.fill("First text");
  await ui.button("Submit check-in").click();
  await expect(ui.message).toContainText("may already be saved");
  await expect(ui.message).toHaveAttribute("role", "alert");
  ui.server.onPut = refuseCheckin(429, "RATE_LIMITED");
  await ui.button("Submit check-in").click();
  await expect(ui.message).toContainText("could not be saved");
  // The same text keeps its key; changed text gets a new one.
  await ui.note.fill("Changed text");
  ui.server.onPut = storeCheckin(ui.server);
  await ui.button("Submit check-in").click();
  await expect(ui.card).toHaveAttribute("data-checkin-state", "submitted");
  await expect(ui.receipt).toBeFocused();
  expect(ui.server.puts).toEqual([{ note: "First text" }, { note: "First text" }, { note: "Changed text" }]);
  const [first, retry, changed] = ui.server.keys;
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  expect(retry).toBe(first);
  expect(changed).toMatch(/^[0-9a-f-]{36}$/);
  expect(changed).not.toBe(first);

  // A later refetch leaves focus where the user put it.
  await ui.toggle.click();
  await expect(ui.toggle).toBeFocused();
  await ui.refetch(TODAY_WITH("Changed elsewhere", 2));
  await expect(ui.card.locator("[data-slot=checkin-note]")).toHaveText("Changed elsewhere");
  await expect(ui.toggle).toBeFocused();

  // Cancel drops the text, sends nothing and returns to Amend, also once only.
  await ui.button("Amend check-in").click();
  await expect(ui.note).toBeFocused();
  await ui.note.fill("Dropped by Cancel");
  await ui.button("Cancel").click();
  await expect(ui.card).toHaveAttribute("data-checkin-state", "amended");
  await expect(ui.button("Amend check-in")).toBeFocused();
  await ui.toggle.focus();
  await ui.refetch(TODAY_WITH("Changed again", 3));
  await expect(ui.card.locator("[data-slot=checkin-note]")).toHaveText("Changed again");
  await expect(ui.toggle).toBeFocused();
  expect(ui.server.puts).toHaveLength(3);

  // A refused amendment keeps its text and key; then it is confirmed.
  await ui.button("Amend check-in").click();
  await expect(ui.note).toHaveValue("Changed again");
  await ui.note.fill("Amended text");
  ui.server.onPut = refuseCheckin(429, "RATE_LIMITED");
  await ui.button("Save amendment").click();
  await expect(ui.message).toContainText("could not be saved");
  await expect(ui.note).toHaveValue("Amended text");
  ui.server.onPut = storeCheckin(ui.server);
  await ui.button("Save amendment").click();
  await expect(ui.card).toHaveAttribute("data-checkin-state", "amended");
  await expect(ui.message).toHaveCount(0);
  await expect(ui.receipt).toBeFocused();
  expect(ui.server.puts.slice(3)).toEqual([
    { note: "Amended text", expectedVersion: 3 },
    { note: "Amended text", expectedVersion: 3 },
  ]);
  expect(ui.server.keys[4]).toBe(ui.server.keys[3]);
  expect([first, changed]).not.toContain(ui.server.keys[3]);
  // No loop: the first load, two refetches and, after each confirmed save, the
  // hook's reload and My Work's own (`useRefreshOnWrites`); then it is quiet.
  await page.waitForLoadState("networkidle");
  const gets = ui.server.gets;
  expect(gets).toBeLessThanOrEqual(7);
  await page.waitForTimeout(500);
  expect(ui.server.gets).toBe(gets);
  ui.expectNoPageErrors();
});

test("LOWS-C-9: a typed amendment stays beside another window's newer note until the user saves it", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_WITH("Version 1"));
  await ui.button("Amend check-in").click();
  await ui.note.fill("My amendment");
  await ui.refetch(TODAY_WITH("Version 2 from another window", 2));
  await expect(ui.message).toContainText("changed in another window");
  await expect(ui.message).toHaveAttribute("role", "alert");
  await expect(ui.storedNote).toContainText("Version 2 from another window");
  await expect(ui.note).toHaveValue("My amendment");
  expect(ui.server.puts).toEqual([]);

  ui.server.onPut = storeCheckin(ui.server);
  await ui.button("Save amendment").click();
  await expect(ui.card).toHaveAttribute("data-checkin-state", "amended");
  expect(ui.server.puts).toEqual([{ note: "My amendment", expectedVersion: 2 }]);
  ui.expectNoPageErrors();
});

test("LOWS-C-10: a confirmed check-in stays when its reload failed and the next save is lost", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  ui.server.onPut = async (route) => {
    await storeCheckin(ui.server)(route);
    ui.server.failGets = true;
  };
  await ui.note.fill("Confirmed text");
  await ui.button("Submit check-in").click();
  await expect(ui.card).toHaveAttribute("data-checkin-state", "submitted");
  await ui.toggle.click();
  await ui.button("Amend check-in").click();
  await expect(ui.note).toHaveValue("Confirmed text");
  await ui.note.fill("Next text");
  ui.server.onPut = (route) => route.abort("failed");
  await ui.button("Save amendment").click();

  await expect(ui.message).toContainText("may already be saved");
  await expect(ui.message).toContainText("Save amendment");
  await expect(ui.card).toHaveAttribute("data-checkin-state", "amending");
  await expect(ui.note).toHaveValue("Next text");
  await ui.button("Save amendment").click();
  await expect.poll(() => ui.server.puts.length).toBe(3);
  expect(ui.server.puts.slice(1)).toEqual([
    { note: "Next text", expectedVersion: 1 },
    { note: "Next text", expectedVersion: 1 },
  ]);
  expect(ui.server.keys[2]).toBe(ui.server.keys[1]);
  ui.expectNoPageErrors();

  // The confirmed check-in is in the query cache too: leaving and returning shows it at once.
  await expect(ui.message).toContainText("may already be saved");
  await page.getByRole("link", { name: "Inbox" }).first().click();
  await expect(ui.card).toHaveCount(0);
  await page.getByRole("link", { name: "My Work" }).first().click();
  await expect(ui.card).toHaveAttribute("data-checkin-state", "submitted");
});

test("LOWS-C-11: two submits in one task send one save with one key", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  ui.server.onPut = storeCheckin(ui.server);
  await ui.note.fill("Only once");
  await ui.card.locator("[data-slot=checkin-form]").evaluate((form: HTMLFormElement) => {
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect(ui.card).toHaveAttribute("data-checkin-state", "submitted");
  await page.waitForLoadState("networkidle");
  expect(ui.server.puts).toEqual([{ note: "Only once" }]);
  ui.expectNoPageErrors();
});

test("LOWS-C-12: a lost save found by a refetch takes focus only from inside the card", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  const search = page.getByRole("link", { name: "Search" }).first();
  await ui.note.fill("Lost, then found");
  await ui.button("Submit check-in").click();
  await expect(ui.message).toContainText("may already be saved");
  await search.focus();
  await ui.refetch(TODAY_WITH("Lost, then found"));
  await expect(ui.card).toHaveAttribute("data-checkin-state", "submitted");
  await expect(search).toBeFocused();

  // The form that closes held the focus: the receipt takes it over.
  ui.server.state = TODAY_EMPTY();
  await page.goto("/app/work");
  await ui.toggle.click();
  await ui.note.fill("Lost, then found");
  await ui.button("Submit check-in").click();
  await expect(ui.message).toContainText("may already be saved");
  await ui.note.focus();
  await ui.refetch(TODAY_WITH("Lost, then found"));
  await expect(ui.receipt).toBeFocused();
  ui.expectNoPageErrors();
});

test("LOWS-C-13: a retry after midnight whose key was used reloads the new day and saves with a new key", async ({
  page,
}) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  await ui.note.fill("Stored before midnight");
  await ui.button("Submit check-in").click();
  await expect(ui.message).toContainText("may already be saved");
  const loads = ui.server.gets;
  ui.server.onPut = async (route) => {
    ui.server.state = NEXT_DAY_EMPTY();
    await refuseCheckin(409, "IDEMPOTENCY_CONFLICT")(route);
  };
  await ui.button("Submit check-in").click();
  await expect(ui.message).toContainText("Dec 27, 2026 may already be saved. A new WIB day has started");
  await expect(ui.note).toHaveValue("Stored before midnight");
  // The ordinary lost response did not reload; the used key did, once.
  expect(ui.server.gets).toBe(loads + 1);

  ui.server.onPut = storeCheckin(ui.server);
  await ui.button("Submit check-in").click();
  await expect(ui.card).toHaveAttribute("data-checkin-state", "submitted");
  const [first, retry, today] = ui.server.keys;
  expect(retry).toBe(first);
  expect(today).not.toBe(first);
  ui.expectNoPageErrors();
});

test("LOWS-C-14: a load that removes the focused field hands focus on inside the card, and only then", async ({ page }) => {
  // Another window's check-in closes the untouched submit form: the receipt.
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  await ui.note.focus();
  await ui.refetch(TODAY_WITH("Theirs"));
  await expect(ui.receipt).toBeFocused();

  // A new day collapses the untouched amend form and has no receipt: the toggle.
  await ui.button("Amend check-in").click();
  await expect(ui.note).toBeFocused();
  await ui.refetch(NEXT_DAY_EMPTY());
  await expect(ui.card).toHaveAttribute("data-checkin-expanded", "false");
  await expect(ui.toggle).toBeFocused();

  // Focus on a control that stays is left alone, also when the form closes.
  await ui.toggle.click();
  await ui.refetch(NEXT_DAY_WITH("From the phone"));
  await expect(ui.card).toHaveAttribute("data-checkin-state", "submitted");
  await expect(ui.toggle).toBeFocused();
  ui.expectNoPageErrors();
});

test("LOWS-C-15: focus stays in the card when the prompt ends", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_EMPTY());
  // Opened by the prompt, not by the user.
  ui.server.state = makeCheckinState({ promptOpen: true });
  await page.goto("/app/work");
  await ui.note.focus();
  await ui.refetch(TODAY_EMPTY());
  await expect(ui.card).toHaveAttribute("data-checkin-expanded", "false");
  await expect(ui.toggle).toBeFocused();
  ui.expectNoPageErrors();
});

test("LOWS-C-16: focus stays in the card when a new day replaces the submitted view", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_WITH("Yesterday's note"));
  await ui.button("Amend check-in").focus();
  await ui.refetch(NEXT_DAY_EMPTY());
  await expect(ui.card).toHaveAttribute("data-checkin-state", "open");
  await expect(ui.toggle).toBeFocused();
  ui.expectNoPageErrors();
});

test("LOWS-C-17: focus on Cancel goes to the kept note when a new day removes Cancel", async ({ page }) => {
  const ui = await openSyntheticCheckin(page, TODAY_WITH("Yesterday's note"));
  await ui.button("Amend check-in").click();
  await ui.note.fill("Typed text");
  await ui.button("Cancel").focus();
  await ui.refetch(NEXT_DAY_EMPTY());
  await expect(ui.button("Cancel")).toHaveCount(0);
  await expect(ui.note).toHaveValue("Typed text");
  await expect(ui.note).toBeFocused();
  ui.expectNoPageErrors();
});

test("LOWS-3: health badge is focusable with an accessible name only while its reason is hidden or clipped", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const longReason =
    "Multiple active milestones slipped past target dates while open review dependencies wait on stakeholder sign-off across Engineering, Design, and Delivery teams this quarter.";
  const shortReason = "All milestones on track.";

  await page.route(
    (url) => url.pathname === "/api/v1/projects",
    async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { ok: boolean; items: Record<string, unknown>[]; nextCursor: string | null };
      const base = body.items[0]!;
      body.items = [
        {
          ...base,
          id: "syn-health-short",
          name: "Short Health Reason Project",
          health: {
            basis: "live",
            effective: "on_track",
            label: "On track",
            computed: { health: "on_track", label: "On track", reason: shortReason },
            override: null,
            computedAt: "2026-12-27T10:00:00Z",
            timeZone: "Asia/Jakarta",
          },
        },
        {
          ...base,
          id: "syn-health-long",
          name: "Long Health Reason Project",
          health: {
            basis: "live",
            effective: "off_track",
            label: "Off track",
            computed: { health: "off_track", label: "Off track", reason: longReason },
            override: null,
            computedAt: "2026-12-27T10:00:00Z",
            timeZone: "Asia/Jakarta",
          },
        },
      ];
      await route.fulfill({ response: res, json: body });
    },
  );

  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/projects");
  await expect(page.locator("[data-slot=data-table]")).toBeVisible();
  await settle(page);

  const shortTrigger = page.locator("tr[data-row-id=syn-health-short] [data-slot=health-tooltip-trigger]");
  const longTrigger = page.locator("tr[data-row-id=syn-health-long] [data-slot=health-tooltip-trigger]");
  await expect(shortTrigger).not.toHaveAttribute("tabindex");
  await expect(longTrigger).toHaveAttribute("tabindex", "0");
  await expect(longTrigger).toHaveAttribute("aria-label", new RegExp(`Off track.*${longReason.slice(0, 30)}`));
  await longTrigger.focus();
  await expect(page.getByRole("tooltip")).toContainText(longReason);
  await page.keyboard.press("Escape");

  // 768 px rail hides computed reason -> both become focusable with accessible names.
  await page.setViewportSize(TABLET);
  await settle(page);
  await expect(shortTrigger).toHaveAttribute("tabindex", "0");
  await expect(shortTrigger).toHaveAttribute("aria-label", /On track.*All milestones on track/);
  await expect(longTrigger).toHaveAttribute("tabindex", "0");

  await shotLows(page, "lows-03-projects-health", [DESKTOP, TABLET]);

  // 390 px mobile cards show the reason in full -> no tooltip wrapper or tabindex.
  await page.setViewportSize(MOBILE);
  await settle(page);
  await expect(page.locator("li[data-row-id=syn-health-short] [data-slot=health-tooltip-trigger]")).toHaveCount(0);
  await expect(page.locator("li[data-row-id=syn-health-long] [data-slot=health-tooltip-trigger]")).toHaveCount(0);
  await shotLows(page, "lows-03-projects-health", [MOBILE]);
  expect(errors).toEqual([]);
});

test("LOWS-4: Project tasks at 768 px separate Priority and Assignee and show clean Due dates without redundant Due", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const res = await owner.get("/api/v1/projects?limit=10&q=Design%20Token%20Migration");
    const items = ((await res.json()) as { items?: { id: string }[] }).items ?? [];
    const fallbackRes = await owner.get("/api/v1/projects?limit=10");
    const projectId = (items[0] ?? ((await fallbackRes.json()) as { items: { id: string }[] }).items[0]!).id;

    await page.route(
      (url) => url.pathname === `/api/v1/projects/${projectId}/tasks`,
      async (route) => {
        const taskRes = await route.fetch();
        const body = (await taskRes.json()) as { ok: boolean; items: Record<string, unknown>[]; nextCursor: string | null };
        const base = body.items[0]!;
        const now = new Date();
        const isoOffset = (days: number) => new Date(now.getTime() + (days * 86_400_000) + (7 * 3_600_000)).toISOString().slice(0, 10);
        body.items = [
          { ...base, id: "syn-due-sched", title: "Scheduled task", status: "ready", priority: 1, dueDate: isoOffset(5) },
          { ...base, id: "syn-due-overdue", title: "Overdue task", status: "in_progress", priority: 0, dueDate: isoOffset(-3) },
          {
            ...base,
            id: "syn-due-today",
            title: "Today task",
            status: "ready",
            priority: 2,
            dueDate: isoOffset(0),
            assignee: { id: "syn-long-name", name: "Aleksander Ramadhan Pradana" },
          },
        ];
        await route.fulfill({ response: taskRes, json: body });
      },
    );

    await signIn(page, OWNER_PERSONA);
    await page.setViewportSize(TABLET);
    await page.goto(`/app/projects/${encodeURIComponent(projectId)}/tasks`);
    await expect(page.locator("[data-slot=data-table]")).toBeVisible();

    for (const vp of [TABLET, DESKTOP] as const) {
      await page.setViewportSize(vp);
      await settle(page);
      await shotLowsB(page, "project-tasks", [vp]);
      const check = await page.locator("tr[data-row-id]").evaluateAll((rows) => {
        const textRect = (el: Element): DOMRect => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node && !node.textContent?.trim()) node = walker.nextNode();
          const range = document.createRange();
          if (node) range.selectNodeContents(node);
          else range.selectNodeContents(el);
          return range.getBoundingClientRect();
        };
        return rows.map((row) => {
          const status = row.querySelector("[data-slot=task-status]")!;
          const priority = row.querySelector("[data-slot=task-priority]")!;
          const assignee = row.querySelector("[data-slot=task-assignee]")!;
          const assigneeNameSpan = assignee.querySelector("span:last-child")!;
          const due = row.querySelector("[data-slot=task-due-date]")!;
          const moveBtn = row.querySelector("td:last-child button")!;
          const statusBox = status.getBoundingClientRect();
          const priorityBox = priority.getBoundingClientRect();
          const assigneeBox = assignee.getBoundingClientRect();
          const dueRange = document.createRange();
          dueRange.selectNodeContents(due);
          const dueRight = dueRange.getBoundingClientRect().right;
          const moveLeft = moveBtn.getBoundingClientRect().left;
          const lineHeight = Number.parseFloat(getComputedStyle(due).lineHeight) || 20;
          const statusTextTop = textRect(status.querySelector("span:last-child") ?? status).top;
          const priorityTextTop = textRect(priority.querySelector("span:last-child") ?? priority).top;
          const assigneeTextTop = textRect(assigneeNameSpan).top;
          const timeEl = due.querySelector("time");
          const tableBox = row.closest("[data-slot=data-table]")!.getBoundingClientRect();
          const rowBox = row.getBoundingClientRect();
          const moveBox = moveBtn.getBoundingClientRect();
          return {
            moveTextOffset: textRect(moveBtn).top - statusTextTop,
            leftPadding: textRect(row.querySelector("[data-peek-trigger]")!).left - tableBox.left,
            rightPadding: tableBox.right - moveBox.right,
            // The 3 px focus ring stays inside the row.
            ringRoom: Math.min(moveBox.top - rowBox.top, rowBox.bottom - moveBox.bottom),
            id: row.getAttribute("data-row-id"),
            statusGap: priorityBox.left - statusBox.right,
            gap: assigneeBox.left - priorityBox.right,
            dueToMoveGap: moveLeft - dueRight,
            dueText: due.textContent?.trim() ?? "",
            lines: Math.round(due.getBoundingClientRect().height / lineHeight),
            dateWrapped: timeEl ? timeEl.getClientRects().length > 1 : false,
            assigneeCut:
              assigneeNameSpan.scrollWidth > assigneeNameSpan.clientWidth + 1 ||
              assigneeNameSpan.scrollHeight > assigneeNameSpan.clientHeight + 1,
            baselineSpread:
              Math.max(statusTextTop, priorityTextTop, assigneeTextTop) -
              Math.min(statusTextTop, priorityTextTop, assigneeTextTop),
          };
        });
      });
      for (const row of check) {
        expect(row.statusGap, `${vp.width} ${row.id} Status-Priority gap`).toBeGreaterThanOrEqual(12);
        expect(row.gap, `${vp.width} ${row.id} Priority-Assignee gap`).toBeGreaterThanOrEqual(20);
        expect(row.dueToMoveGap, `${vp.width} ${row.id} Due-to-Move gap`).toBeGreaterThanOrEqual(16);
        expect(row.dueText, `${vp.width} ${row.id} has no redundant Due prefix`).not.toMatch(/^Due\b/);
        expect(row.lines, `${vp.width} ${row.id} Due lines`).toBeLessThanOrEqual(2);
        expect(row.dateWrapped, `${vp.width} ${row.id} date stays on one line`).toBe(false);
        expect(row.assigneeCut, `${vp.width} ${row.id} Assignee is shown in full`).toBe(false);
        expect(row.baselineSpread, `${vp.width} ${row.id} Status/Priority/Assignee line 1 aligned`).toBeLessThanOrEqual(1.5);
        expect(Math.abs(row.moveTextOffset), `${vp.width} ${row.id} Move to on line 1`).toBeLessThanOrEqual(1.5);
        expect(Math.abs(row.rightPadding - row.leftPadding), `${vp.width} ${row.id} outer padding`).toBeLessThanOrEqual(1.5);
        expect(row.ringRoom, `${vp.width} ${row.id} room for the focus ring`).toBeGreaterThanOrEqual(3);
      }
    }

    await shotLows(page, "lows-04-project-tasks", LOWS_WIDTHS);
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("LOWS-5: My Work rows with Start and Blocked have equal vertical spacing above and below", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, SEED_E2E_PERSONAS.staffDelivery);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  await expect(page.locator("[data-slot=my-work-item]").first()).toBeVisible();

  for (const vp of [TABLET, DESKTOP] as const) {
    await page.setViewportSize(vp);
    await settle(page);
    const measurements = await page.locator("[data-slot=my-work-item]").evaluateAll((items) => {
      const textBottom = (el: Element): number => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && !node.textContent?.trim()) node = walker.nextNode();
        const range = document.createRange();
        if (node) range.selectNodeContents(node);
        else range.selectNodeContents(el);
        return range.getBoundingClientRect().bottom;
      };
      return items
        .filter((li) => li.querySelector("button")?.textContent?.startsWith("Start") || li.querySelector("[data-slot=task-blocked]"))
        .map((li) => {
          const box = li.getBoundingClientRect();
          const titleEl = li.querySelector("[data-peek-trigger]")!;
          const topEl = titleEl.getBoundingClientRect();
          const blockedEl = li.querySelector("[data-slot=task-blocked]");
          const proj = li.querySelector("[data-slot=my-work-project]")!.getBoundingClientRect();
          const startBtn = [...li.querySelectorAll("button")].find((btn) => btn.textContent?.trim().startsWith("Start"));
          const bottomEdge = startBtn ? Math.max(proj.bottom, startBtn.getBoundingClientRect().bottom) : proj.bottom;
          return {
            taskId: li.getAttribute("data-task-id"),
            kind: startBtn ? "start" : "blocked",
            topGap: Math.round(topEl.top - box.top),
            bottomGap: Math.round(box.bottom - bottomEdge),
            blockedDelta: blockedEl
              ? Math.abs(textBottom(titleEl) - textBottom(blockedEl.querySelector("span:last-child") ?? blockedEl))
              : null,
          };
        });
    });
    expect(measurements.length).toBeGreaterThan(0);
    for (const row of measurements) {
      expect(
        Math.abs(row.topGap - row.bottomGap),
        `my-work@${vp.width} ${row.kind} (${row.taskId}): top=${row.topGap} bottom=${row.bottomGap}`,
      ).toBeLessThanOrEqual(4);
      if (row.blockedDelta !== null) {
        expect(
          row.blockedDelta,
          `my-work@${vp.width} blocked baseline (${row.taskId})`,
        ).toBeLessThanOrEqual(1.5);
      }
    }
  }
  await shotLows(page, "lows-05-my-work", LOWS_WIDTHS);
  await shotLowsB(page, "my-work", [TABLET, DESKTOP]);
  expect(errors).toEqual([]);
});

test("LOWS-6: Updates task links use clear unfocused link color and focus ring clears the line below", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await page.route(
    (url) => url.pathname === "/api/v1/updates",
    async (route) => {
      const body = projectUpdateListResponseSchema.parse({
        ok: true,
        items: [
          {
            id: "upd-lows-1",
            project: { id: "syn-p-1", name: "Shared Updates Platform" },
            author: { id: "syn-u-1", name: "Dara Delivery" },
            status: "posted",
            periodStart: "2026-12-21",
            periodEnd: "2026-12-27",
            summary: "Completed weekly milestones.",
            activeWork: "",
            nextSteps: "",
            completedTasks: [
              { id: "t-upd-1", title: "Shipped update row layout", status: "done" },
              { id: "t-upd-2", title: "Aligned link focus spacing", status: "done" },
            ],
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
            id: "ci-lows-1",
            user: { id: "syn-owner-1", name: OWNER_PERSONA.name },
            wibDate: "2026-12-26",
            note: "Busy Friday.",
            tasks: [
              { task: { id: "ci-t-1", title: "Check-in task 1" }, project: { id: "syn-p-1", name: "Shared Updates Platform" }, toStatus: "done" },
              { task: { id: "ci-t-2", title: "Check-in task 2" }, project: { id: "syn-p-1", name: "Shared Updates Platform" }, toStatus: "done" },
            ],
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
  const checkinLink = page.locator("[data-rollup-section=checkins] [data-checkin-id=ci-lows-1] ul li a").first();
  const bodyColor = await page.locator("h2").first().evaluate((el) => getComputedStyle(el).color);

  for (const link of [updateLink, checkinLink]) {
    const style = await link.evaluate((el) => ({
      color: getComputedStyle(el).color,
      decoration: getComputedStyle(el).textDecorationLine,
    }));
    expect(style.color).not.toBe(bodyColor);
    expect(style.decoration).toBe("none");
  }

  await checkinLink.focus();
  const clearance = await checkinLink.evaluate((el) => {
    const linkRect = el.getBoundingClientRect();
    const nextRect = el.nextElementSibling!.getBoundingClientRect();
    return nextRect.top - (linkRect.bottom + 2);
  });
  expect(clearance, "focus ring clearance above project line").toBeGreaterThanOrEqual(3);
  await shotLows(page, "lows-06-updates", LOWS_WIDTHS);
  expect(errors).toEqual([]);
});

test("LOWS-7: Members Invitations table spreads Role, Status and Expires cleanly at 768 px", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, OWNER_PERSONA);
  await page.setViewportSize(TABLET);
  await page.goto("/app/settings/members");
  const invTable = page.getByRole("table", { name: "Invitations" });
  await expect(invTable).toBeVisible();
  await settle(page);

  const metrics = await invTable.evaluate((table) => {
    const ths = [...table.querySelectorAll("thead th")];
    const tableBox = table.getBoundingClientRect();
    const headers = ths.map((th) => {
      const r = th.getBoundingClientRect();
      return { text: th.textContent?.trim() ?? "", left: Math.round(r.left - tableBox.left), width: Math.round(r.width) };
    });
    const textBounds = (el: Element): DOMRect => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect();
    };
    const rowGaps = [...table.querySelectorAll("tbody tr")].map((row) => {
      const tds = [...row.querySelectorAll("td")];
      const emailRect = textBounds(tds[0]!);
      const roleRect = textBounds(tds[1]!);
      const statusRect = textBounds(tds[2]!);
      const expiresRect = textBounds(tds[3]!);
      return {
        emailToRole: Math.round(roleRect.left - emailRect.right),
        roleToStatus: Math.round(statusRect.left - roleRect.right),
        statusToExpires: Math.round(expiresRect.left - statusRect.right),
        expiresLines: tds[3] ? Math.round(tds[3].getBoundingClientRect().height / (Number.parseFloat(getComputedStyle(tds[3]).lineHeight) || 20)) : 1,
      };
    });
    return { scrollWidth: table.scrollWidth, clientWidth: table.clientWidth, headers, rowGaps };
  });
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  expect(metrics.headers.map((h) => h.text)).toEqual(["Email", "Role", "Status", "Expires", "Actions"]);
  expect(metrics.headers[1]!.width).toBeGreaterThanOrEqual(70);
  expect(metrics.headers[2]!.width).toBeGreaterThanOrEqual(75);
  expect(metrics.headers[3]!.width).toBeGreaterThanOrEqual(150);
  expect(metrics.rowGaps.length).toBeGreaterThan(0);
  for (const [idx, gaps] of metrics.rowGaps.entries()) {
    expect(gaps.emailToRole, `row ${idx} Email->Role text gap`).toBeGreaterThanOrEqual(16);
    expect(gaps.roleToStatus, `row ${idx} Role->Status text gap`).toBeGreaterThanOrEqual(24);
    expect(gaps.statusToExpires, `row ${idx} Status->Expires text gap`).toBeGreaterThanOrEqual(24);
  }

  await shotLowsB(page, "invitations", [TABLET]);

  // G6: at 390 px mobile, the expiry date stays intact on one line without breaking inside.
  await page.setViewportSize(MOBILE);
  await settle(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const mobileExpiryRects = await invTable.locator("tbody tr td:first-child span.whitespace-nowrap").evaluateAll((els) =>
    els.map((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()];
      const uniqueTops = new Set(rects.map((r) => Math.round(r.top))).size;
      return { text: el.textContent ?? "", rects: rects.length, uniqueTops };
    }),
  );
  expect(mobileExpiryRects.length).toBeGreaterThan(0);
  for (const entry of mobileExpiryRects) {
    expect(entry.uniqueTops, `expiry stays on one line: ${entry.text}`).toBe(1);
    expect(entry.rects, `expiry does not wrap inside: ${entry.text}`).toBe(1);
  }

  await shotLowsB(page, "invitations", [MOBILE]);
  await shotLows(page, "lows-07-members-invitations", LOWS_WIDTHS);
  expect(errors).toEqual([]);
});

test("LOWS-8: Calendar aligns weekdays, styles empty border cells, and disables shift buttons at 0100-01-01 and 9999-12-31", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page, OWNER_PERSONA);

  const checkGridAlignment = async (vp: { readonly width: number; readonly height: number }, label: string) => {
    await page.setViewportSize(vp);
    await settle(page);
    const cells = await page.locator("[data-slot=calendar-grid] ol > li").evaluateAll((els) =>
      els.map((el, index) => {
        const style = getComputedStyle(el);
        return {
          index,
          col: (index % 7) + 1,
          date: el.getAttribute("data-calendar-day"),
          empty: el.hasAttribute("data-calendar-empty"),
          bg: style.backgroundColor,
          borderRightWidth: Number.parseFloat(style.borderRightWidth) || 0,
          borderBottomWidth: Number.parseFloat(style.borderBottomWidth) || 0,
        };
      }),
    );
    expect(cells.length % 7, `${label} grid multiple of 7`).toBe(0);
    for (const cell of cells) {
      if (cell.date !== null) {
        expect(cell.col, `${label} ${cell.date} weekday column`).toBe(isoWeekdayOf(cell.date));
      } else {
        expect(cell.empty, `${label} empty cell marker`).toBe(true);
        expect(cell.bg, `${label} empty cell muted background`).not.toBe("rgba(0, 0, 0, 0)");
        const lastCol = cell.index % 7 === 6;
        const lastRow = cell.index >= cells.length - 7;
        if (!lastCol) expect(cell.borderRightWidth, `${label} empty cell right border`).toBeGreaterThan(0);
        if (!lastRow && label.includes("month")) {
          expect(cell.borderBottomWidth, `${label} empty cell bottom border`).toBeGreaterThan(0);
        }
      }
    }
    return cells;
  };

  const main = page.locator("main[data-calendar-state]");

  // Lower limit: 0100-01-01 (Friday) month & week.
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/calendar?date=0100-01-01");
  await expect(main).toBeVisible();
  await expect(main).toHaveAttribute("data-calendar-from", "0100-01-01");
  await expect(main.getByRole("button", { name: "Previous month" })).toBeDisabled();
  await expect(main.getByRole("button", { name: "Next month" })).toBeEnabled();
  const minMonthCells = await checkGridAlignment(TABLET, "0100-01 month@768");
  expect(minMonthCells.slice(0, 4).every((c) => c.empty)).toBe(true);
  await checkGridAlignment(DESKTOP, "0100-01 month@1366");
  await shotLowsB(page, "calendar-month-min", [TABLET, DESKTOP]);

  await page.setViewportSize(DESKTOP);
  await page.goto("/app/calendar?view=week&date=0100-01-01");
  await expect(main).toBeVisible();
  await expect(main).toHaveAttribute("data-calendar-from", "0100-01-01");
  await expect(main).toHaveAttribute("data-calendar-to", "0100-01-03");
  await expect(main.getByRole("button", { name: "Previous week" })).toBeDisabled();
  await checkGridAlignment(DESKTOP, "0100-01 week@1366");
  await main.getByRole("button", { name: "Next week" }).click();
  await expect(main).toHaveAttribute("data-calendar-from", "0100-01-04");
  await expect(main).toHaveAttribute("data-calendar-to", "0100-01-10");

  // Upper limit: 9999-12-31 (Friday) month & week.
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/calendar?date=9999-12-31");
  await expect(main).toBeVisible();
  await expect(main).toHaveAttribute("data-calendar-to", "9999-12-31");
  await expect(main.getByRole("button", { name: "Next month" })).toBeDisabled();
  await expect(main.getByRole("button", { name: "Previous month" })).toBeEnabled();
  const maxMonthCells = await checkGridAlignment(TABLET, "9999-12 month@768");
  expect(maxMonthCells.slice(-2).every((c) => c.empty)).toBe(true);
  await checkGridAlignment(DESKTOP, "9999-12 month@1366");
  await shotLows(page, "lows-08-calendar-month-max", LOWS_WIDTHS);
  await shotLowsB(page, "calendar-month-max", [TABLET, DESKTOP]);

  await page.setViewportSize(DESKTOP);
  await page.goto("/app/calendar?view=week&date=9999-12-31");
  await expect(main).toBeVisible();
  await expect(main).toHaveAttribute("data-calendar-to", "9999-12-31");
  await expect(main.getByRole("button", { name: "Next week" })).toBeDisabled();
  await checkGridAlignment(DESKTOP, "9999-12 week@1366");
  await shotLows(page, "lows-08-calendar-week-max", LOWS_WIDTHS);

  expect(errors).toEqual([]);
});
