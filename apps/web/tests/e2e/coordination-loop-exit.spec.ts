import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import {
  ageHandoverOffer,
  ageUploadReservation,
  createCoordinationLoopCast,
  outboxReceiptsOf,
  runJobUntilIdle,
  uploadReservationsNamed,
  withApi,
  type CoordinationLoopCast,
} from "./coordination-loop-fixture";
import { allInboxItemsOf, type InboxApiItem } from "./inbox-fixture";
import { changeTeams } from "./project-overview-fixture";
import { postJson } from "./project-updates-fixture";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  userIdOf,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import {
  addDays,
  addDependency,
  addUrlEvidence,
  commandHeaders,
  readTask,
  transitionTask,
  wibToday,
} from "./task-detail-fixture";

// TASK-095: the Batch 03 coordination-loop exit scenario (AC-17), one serial
// run through the real Batch 03 screens on a two-team project of its own,
// created by `owner` through the API with `requiresOwnerApproval`: a sending
// "Loop Delivery" team (a Director, the accountable owner, and a Staff
// member) and a receiving "Loop Design" team (a CTO), all fresh invited
// members (`createCoordinationLoopCast`), so no seeded persona's project list
// or inbox changes; the seeded Ops Staff is the unrelated reader:
//
//  1. the Director starts the draft project in the Project Overview dialog;
//  2. Timeline: `v1` 20/30/50 with the first two milestones verified (50%);
//     the Director sees no Revise and gets 403, the owner revises to `v2`
//     (+25, 40%) and `v1` stays readable at 20/30/50 and 50%;
//  3. Task Detail Reopen of the done predecessor names the done successor and
//     the verified milestone; the server moves both back (24%);
//  4. WIB health on the Overview and the Director's 7-day override with the
//     base health beside the attribution; Staff see no control and get 403;
//  5. a Loop Delivery → Loop Design handover: Offered → Changes requested (sender
//     custody) → re-offered → aged past 24 WIB working hours → escalated by
//     System in the receiving CTO's Inbox → Acknowledge (receiver custody);
//  6. an assigned task comment is acknowledged and resolved; the task keeps
//     its status, assignee and version;
//  7. Weekly summary and Missing check-ins equal the reader's API answer;
//     Staff have no Missing check-ins;
//  8. Ops Staff (no team on the project) get 404 on the project, task,
//     handover, comments and update (each proven 200 for a reader first),
//     zero search hits and no count change on Search, Overview and Inbox;
//  9. a member removed from the project's team before dispatch: their queued
//     comment event ends `skipped_unauthorized` and they have no inbox item;
// 10. an unattached upload aged past 24 h is cleaned up while an attached
//     file still downloads.
//
// Seeded records are never written (the seeded Ops Staff only reads); the
// extra team and member of step 9 are the scenario's own too. Time travel and the
// two reads no API exposes go through `coordination-loop-fixture.ts`.
// `gate:coordination-loop` gates the snapshots written to
// `design/compare/ui-gate/coordination-loop`; with
// `COORDINATION_LOOP_EVIDENCE_DIR` set (e.g.
// `docs/evidence/batch-03/coordination-loop`) the narrow and wide PNGs are
// written there too.

const GATE_GROUP = "coordination-loop";
const EVIDENCE_DIR = process.env.COORDINATION_LOOP_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
type Viewport = { width: number; height: number };

/** Seeded Ops Staff: in no team of the scenario project (read-only outsider). */
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;

const TOKEN = `cl${randomUUID().replace(/-/g, "").slice(0, 10)}`;
const PROJECT_NAME = `Coordination Loop ${TOKEN}`;
const REOPEN_REASON = `Synthetic ${TOKEN}: the dieline bleed was wrong.`;
const OVERRIDE_REASON = `Synthetic ${TOKEN}: the print vendor moved the press date.`;
const CHANGES_REASON = `Synthetic ${TOKEN}: add the barcode placement.`;
const REVISION_REASON = `Synthetic ${TOKEN}: the retailer asked for a sample check.`;
/** Far enough back that no weekend or WIB working-hour window can keep the offer under 24 working hours. */
const OFFER_AGE_DAYS = 14;
/** Past the 24 h orphan age (DEC-027). */
const RESERVATION_AGE_HOURS = 30;
const ORPHAN_FILENAME = `orphan-${TOKEN}.pdf`;
const ATTACHED_FILENAME = `attached-${TOKEN}.pdf`;
const EVIDENCE_LABEL = "Press proof";
const ATTACHED_PDF = Buffer.from(`%PDF-1.4\n% synthetic coordination loop proof ${TOKEN}\n%%EOF\n`);
const MISSING_CHECKINS_COPY = "Coordination check only — not an employee performance metric";
const SEARCH_KINDS = ["all", "project", "task", "milestone", "update", "handover"] as const;

interface TaskRow {
  id: string;
  title: string;
  status: string;
  version: number;
  assignee?: { id: string } | null;
}

interface MilestoneRow {
  id: string;
  name: string;
  status: string;
  version: number;
}

interface PlanAnswer {
  progress: { progress?: { kind: string; percent?: number } };
  milestones: MilestoneRow[];
}

interface HandoverRow {
  id: string;
  title: string;
  status: string;
  version: number;
  custodyTeam: { id: string; name: string };
  escalatedAt: string | null;
}

interface SummaryCounts {
  total: number;
  lifecycleCounts: Record<string, number>;
}

/** What the scenario created, filled step by step. */
const loop = {
  projectId: "",
  directorId: "",
  staffId: "",
  /** A (done predecessor) → B (done successor, required on M1); C required on M2; E stays in progress. */
  tasks: { a: "", b: "", c: "", e: "" },
  milestones: { m1: "", m2: "", m3: "" },
  handoverId: "",
  handoverTitle: "",
  commentId: "",
  updateId: "",
  opsSummaryBefore: null as SummaryCounts | null,
};

let cast: CoordinationLoopCast;
let director: APIRequestContext;
let staff: APIRequestContext;
let owner: APIRequestContext;

test.describe.configure({ mode: "serial", timeout: 180_000 });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  owner = await openPersonaApi(OWNER_PERSONA);
  cast = await createCoordinationLoopCast(owner, TOKEN);
  director = await openPersonaApi(cast.director);
  staff = await openPersonaApi(cast.staff);
  loop.directorId = await userIdOf(director);
  loop.staffId = await userIdOf(staff);
  loop.opsSummaryBefore = await withApi(STAFF_OPS, opsSummary);

  const created = await postJson<{ project: { id: string } }>(
    owner,
    "/api/v1/projects",
    {
      name: PROJECT_NAME,
      brief: `Synthetic TASK-095 coordination loop ${TOKEN}: packaging handed from Loop Delivery to Loop Design.`,
      teamIds: [cast.sendingTeam.id, cast.receivingTeam.id],
      ownerUserId: loop.directorId,
      reportingMode: "finite",
      requiresOwnerApproval: true,
    },
    "project create",
    201,
  );
  loop.projectId = created.project.id;
});

test.afterAll(async () => {
  await Promise.all([director?.dispose(), staff?.dispose(), owner?.dispose()]);
});

async function opsSummary(api: APIRequestContext): Promise<SummaryCounts> {
  const response = await api.get("/api/v1/projects/summary");
  expect(response.status(), "project summary").toBe(200);
  const { summary } = (await response.json()) as { summary: SummaryCounts };
  return { total: summary.total, lifecycleCounts: summary.lifecycleCounts };
}

async function signIn(page: Page, persona: Persona, viewport: Viewport = DESKTOP): Promise<void> {
  await page.context().clearCookies();
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
}

/** Waits until no transition runs, so a snapshot and screenshot show the settled layout. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.mouse.move(1, 1);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** Gate snapshot `<name>-<width>.html` at 390, 1366 and 1536 px; narrow and wide PNGs only with the evidence directory set. */
async function snapshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await settle(page);
    await expect(page.locator("main")).toHaveCount(1);
    await expect(page.locator("main header")).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${name} fits ${viewport.width} px`,
    ).toBeLessThanOrEqual(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `coordination-loop-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

function overviewMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/projects/$projectId']");
}

function overviewProperty(page: Page, name: string): Locator {
  return overviewMain(page).locator(`[data-property="${name}"] dd`);
}

function healthBlock(page: Page): Locator {
  return overviewMain(page).locator("[data-property=health] [data-slot=project-health]");
}

async function openOverview(page: Page): Promise<void> {
  await page.goto(`/app/projects/${encodeURIComponent(loop.projectId)}`);
  await expect(overviewMain(page)).toHaveAttribute("data-project-state", "ready");
}

function timelineMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/projects/$projectId/timeline']");
}

function timelineProgress(page: Page): Locator {
  return timelineMain(page).locator("[data-timeline-section=progress] [data-slot=progress-value]");
}

async function openTimeline(page: Page): Promise<void> {
  await page.goto(`/app/projects/${encodeURIComponent(loop.projectId)}/timeline`);
  await expect(timelineMain(page)).toHaveAttribute("data-timeline-state", "ready");
}

function milestoneItem(page: Page, milestoneId: string): Locator {
  return timelineMain(page).locator(`[data-milestone-item="${milestoneId}"]`);
}

async function openTask(page: Page, taskId: string): Promise<Locator> {
  await page.goto(`/app/tasks/${encodeURIComponent(taskId)}`);
  const detail = page.locator("main[data-route-id='/app/tasks/$taskId'] [data-task-detail='page']");
  await expect(detail).toHaveAttribute("data-task-state", "ready");
  return detail;
}

function taskField(detail: Locator, label: string): Locator {
  return detail.locator("[data-task-fields] > div").filter({ has: detail.page().locator(`dt:text-is("${label}")`) }).locator("dd");
}

function taskAction(detail: Locator, name: string): Locator {
  return detail.getByRole("group", { name: "Task actions" }).getByRole("button", { name, exact: true });
}

function handoverDrawer(page: Page): Locator {
  return page.locator("[data-handover-sheet]");
}

function handoverCustody(page: Page): Locator {
  return handoverDrawer(page).locator("[data-slot=handover-custody]").first();
}

function handoverStatus(page: Page): Locator {
  return handoverDrawer(page).locator("[data-slot=handover-status]").first();
}

async function openHandover(page: Page, status: string): Promise<void> {
  await page.goto(
    `/app/projects/${encodeURIComponent(loop.projectId)}/handovers?handover=${encodeURIComponent(loop.handoverId)}`,
  );
  await expect(handoverDrawer(page).locator("[data-handover-detail]")).toHaveAttribute("data-handover-status", status);
}

/** Runs one handover drawer action through its dialog. */
async function runHandoverAction(page: Page, action: string, confirmLabel: string, reason?: string): Promise<void> {
  await handoverDrawer(page).locator(`[data-handover-action=${action}]`).click();
  const dialog = page.locator(`[data-handover-dialog=${action}]`);
  await expect(dialog).toBeVisible();
  if (reason !== undefined) await dialog.getByLabel(/^Reason/).fill(reason);
  await dialog.getByRole("button", { name: confirmLabel, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

async function readHandover(api: APIRequestContext): Promise<HandoverRow> {
  const response = await api.get(`/api/v1/handovers/${encodeURIComponent(loop.handoverId)}`);
  expect(response.status(), "handover detail").toBe(200);
  return ((await response.json()) as { handover: HandoverRow }).handover;
}

async function readPlan(api: APIRequestContext): Promise<PlanAnswer> {
  const response = await api.get(`/api/v1/projects/${encodeURIComponent(loop.projectId)}/milestones`);
  expect(response.status(), "milestone plan").toBe(200);
  return (await response.json()) as PlanAnswer;
}

async function milestoneStatuses(api: APIRequestContext): Promise<Record<string, string>> {
  const plan = await readPlan(api);
  return Object.fromEntries(plan.milestones.map((milestone) => [milestone.id, milestone.status]));
}

/** A task on the scenario project, assigned to the sending team's Staff. */
async function createTask(title: string, assigneeUserId = loop.staffId): Promise<TaskRow> {
  const created = await postJson<{ task: TaskRow }>(
    director,
    `/api/v1/projects/${encodeURIComponent(loop.projectId)}/tasks`,
    { title: `${title} ${TOKEN}`, description: "Synthetic TASK-095 coordination loop task.", assigneeUserId },
    "task create",
    201,
  );
  return created.task;
}

/** Ready → started by the Staff assignee → URL evidence → review → the Director's sign-off. */
async function completeTask(taskId: string): Promise<void> {
  await transitionTask(director, taskId, "ready");
  await transitionTask(staff, taskId, "in_progress");
  await addUrlEvidence(staff, taskId, "Synthetic proof");
  await transitionTask(staff, taskId, "in_review");
  await transitionTask(director, taskId, "done");
}

async function linkRequiredTask(milestoneId: string, taskId: string): Promise<void> {
  const milestone = (await readPlan(director)).milestones.find((row) => row.id === milestoneId)!;
  const response = await director.put(
    `/api/v1/projects/${encodeURIComponent(loop.projectId)}/milestones/${encodeURIComponent(milestoneId)}/tasks`,
    { headers: commandHeaders(), data: { expectedVersion: milestone.version, add: [{ taskId, required: true }] } },
  );
  expect(response.status(), `milestone link: ${await response.text()}`).toBe(200);
}

async function projectVersion(api: APIRequestContext): Promise<number> {
  const response = await api.get(`/api/v1/projects/${encodeURIComponent(loop.projectId)}`);
  expect(response.status(), "project detail").toBe(200);
  return ((await response.json()) as { project: { version: number } }).project.version;
}

function inboxMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/inbox']");
}

/** Follows Load more until the row of `item` is listed. */
async function inboxRow(page: Page, item: InboxApiItem): Promise<Locator> {
  const row = inboxMain(page).locator(`[data-slot=inbox-item][data-inbox-item-id="${item.id}"]`);
  await expect(inboxMain(page).locator("[data-inbox-list-state]")).toHaveAttribute("data-inbox-list-state", "ready");
  const loadMore = inboxMain(page).getByRole("button", { name: "Load more" });
  while ((await row.count()) === 0 && (await loadMore.count()) > 0) {
    await loadMore.click();
    await expect(loadMore.or(row).first()).toBeVisible();
  }
  return row;
}

async function projectInboxItems(api: APIRequestContext): Promise<InboxApiItem[]> {
  return [...(await allInboxItemsOf(api, "action")), ...(await allInboxItemsOf(api, "updates"))].filter(
    (item) => item.project.id === loop.projectId,
  );
}

test("1. cross-team activation: the Director starts the two-team draft in the Project Overview dialog", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const detail = (await (await director.get(`/api/v1/projects/${loop.projectId}`)).json()) as {
    project: { lifecycle: string; teams: { name: string }[]; requiresOwnerApproval: boolean };
  };
  expect(detail.project.lifecycle).toBe("draft");
  expect(detail.project.teams.map((team) => team.name).sort()).toEqual([cast.sendingTeam.name, cast.receivingTeam.name]);
  expect(detail.project.requiresOwnerApproval).toBe(true);

  await signIn(page, cast.director);
  await openOverview(page);
  await expect(overviewProperty(page, "lifecycle")).toHaveText("Draft");
  await overviewMain(page).getByRole("group", { name: "Project actions" }).getByRole("button", { name: "Start", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Start project" });
  await dialog.getByRole("button", { name: "Start project" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(overviewProperty(page, "lifecycle")).toHaveText("Active");
  const after = (await (await director.get(`/api/v1/projects/${loop.projectId}`)).json()) as { project: { lifecycle: string } };
  expect(after.project.lifecycle).toBe("active");
  await snapshot(page, testInfo, "overview-active-director");
  expect(errors).toEqual([]);
});

test("2. baselines: v1 20/30/50 at 50%; the Director gets no Revise and 403; the owner revises to v2 at 40% with v1 unchanged", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  // Setup through the API: A → B (both done), C done, E in progress.
  const a = await createTask("Approve the dieline");
  const b = await createTask("Print the dieline");
  const c = await createTask("Sign the colour proof");
  const e = await createTask("Collect the vendor quotes");
  loop.tasks = { a: a.id, b: b.id, c: c.id, e: e.id };
  await addDependency(director, b.id, a.id);
  await completeTask(a.id);
  await completeTask(b.id);
  await completeTask(c.id);
  await transitionTask(director, e.id, "ready");
  await transitionTask(staff, e.id, "in_progress");

  const today = wibToday();
  await postJson(
    director,
    `/api/v1/projects/${loop.projectId}/baselines`,
    {
      expectedVersion: await projectVersion(director),
      addMilestones: [
        { name: "Dieline approved", weight: 20, targetDate: addDays(today, 7) },
        { name: "Colour proof signed", weight: 30, targetDate: addDays(today, 14) },
        { name: "Print run delivered", weight: 50, targetDate: addDays(today, 28) },
      ],
    },
    "baseline v1",
    201,
  );
  const byName = new Map((await readPlan(director)).milestones.map((row) => [row.name, row.id]));
  loop.milestones = {
    m1: byName.get("Dieline approved")!,
    m2: byName.get("Colour proof signed")!,
    m3: byName.get("Print run delivered")!,
  };
  await linkRequiredTask(loop.milestones.m1, b.id);
  await linkRequiredTask(loop.milestones.m2, c.id);

  // The Director verifies the first two milestones on the Timeline: 50 / 100.
  await signIn(page, cast.director);
  await openTimeline(page);
  await expect(timelineProgress(page)).toHaveText("0%");
  for (const milestoneId of [loop.milestones.m1, loop.milestones.m2]) {
    await milestoneItem(page, milestoneId).getByRole("button", { name: /^Verify/ }).click();
    const verify = page.locator("[data-timeline-dialog=verify-milestone]");
    await verify.getByRole("button", { name: "Verify milestone" }).click();
    await expect(verify).toHaveCount(0);
    await expect(milestoneItem(page, milestoneId).locator("[data-slot=milestone-status]")).toHaveText("Verified");
  }
  await expect(timelineProgress(page)).toHaveText("50%");
  expect((await readPlan(director)).progress.progress).toMatchObject({ kind: "known", percent: 50 });

  // requiresOwnerApproval: the Director sees the reason and no Revise; the API refuses with 403 and writes nothing.
  const main = timelineMain(page);
  await expect(main.locator("[data-slot=requires-owner-approval]")).toHaveText("Revisions need owner approval.");
  await expect(main.locator("[data-slot=owner-approval-refusal]")).toBeVisible();
  await expect(main.getByRole("button", { name: "Revise baseline" })).toHaveCount(0);
  await snapshot(page, testInfo, "timeline-verified-50-director");
  const versionBefore = await projectVersion(director);
  const refused = await director.post(`/api/v1/projects/${loop.projectId}/baselines`, {
    headers: commandHeaders(),
    data: {
      expectedVersion: versionBefore,
      reason: `Synthetic ${TOKEN}: a Director tries the revision.`,
      addMilestones: [{ name: "Not allowed", weight: 25, targetDate: addDays(today, 21) }],
    },
  });
  expect(refused.status(), "Director revision on a requiresOwnerApproval project").toBe(403);
  expect(await projectVersion(director)).toBe(versionBefore);

  // The owner revises: +25 → 50 / 125 = 40 %.
  await signIn(page, OWNER_PERSONA);
  await openTimeline(page);
  await main.getByRole("button", { name: "Revise baseline" }).click();
  const revise = page.locator("[data-timeline-dialog=revise-baseline]");
  await revise.getByRole("button", { name: "Add milestone" }).click();
  const added = revise.getByRole("group", { name: "New milestone 1" });
  await added.getByLabel("Name").fill("Retail sample check");
  await added.getByLabel("Weight").fill("25");
  await added.getByLabel("Target date").fill(addDays(today, 21));
  await revise.getByLabel("Reason for this revision").fill(REVISION_REASON);
  await expect(revise.locator("[data-slot=baseline-preview]")).toContainText("40% (verified weight 50 of 125)");
  await revise.getByRole("button", { name: "Save revision" }).click();
  await expect(revise).toHaveCount(0);
  await expect(timelineProgress(page)).toHaveText("40%");
  await expect(main.locator("[data-timeline-section=progress] [data-slot=baseline-version]")).toHaveText("Baseline v2");
  const v1 = main.locator("[data-baseline-version='1']");
  await expect(v1.locator("[data-slot=baseline-progress]")).toHaveText("50% at this version's weights");
  await expect(main.locator("[data-baseline-version='2'] [data-slot=baseline-reason]")).toHaveText(`Reason: ${REVISION_REASON}`);
  await v1.getByText("3 milestones in v1").click();
  expect(
    await v1.locator("[data-baseline-milestone] td:nth-child(2)").evaluateAll((cells) => cells.map((cell) => cell.textContent?.trim())),
  ).toEqual(["20", "30", "50"]);
  await snapshot(page, testInfo, "timeline-revised-40-owner");

  // v1 is unchanged on the server; v2 is current at 40 %.
  const baselines = (await (await director.get(`/api/v1/projects/${loop.projectId}/baselines`)).json()) as {
    baselines: { version: number; reason: string | null; milestones: { weight: number }[]; progress: { percent?: number } }[];
  };
  expect(baselines.baselines.map((baseline) => baseline.version)).toEqual([2, 1]);
  expect(baselines.baselines[1]?.milestones.map((milestone) => milestone.weight)).toEqual([20, 30, 50]);
  expect(baselines.baselines[1]?.reason).toBeNull();
  expect(baselines.baselines[1]?.progress.percent).toBe(50);
  expect(baselines.baselines[0]?.progress.percent).toBe(40);
  expect((await readPlan(director)).progress.progress).toMatchObject({ kind: "known", percent: 40 });
  expect(errors).toEqual([]);
});

test("3. reopen: Task Detail Reopen names the done successor and the verified milestone; the server moves both back (24%)", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  expect((await readTask(director, loop.tasks.b)).status).toBe("done");
  expect((await milestoneStatuses(director))[loop.milestones.m1]).toBe("verified");

  await signIn(page, cast.director);
  const detail = await openTask(page, loop.tasks.a);
  await expect(taskField(detail, "Status")).toHaveText("Done");
  await taskAction(detail, "Reopen").click();
  const reopen = page.locator("[data-task-dialog='transition-in_progress']");
  const notice = reopen.locator("[data-reopen-notice='impact']");
  await expect(notice.locator(`[data-reopen-successor='${loop.tasks.b}']`)).toBeVisible();
  await expect(notice.locator(`[data-reopen-milestone='${loop.milestones.m1}']`)).toHaveText("Dieline approved");
  await snapshot(page, testInfo, "task-reopen-notice-director");
  await reopen.getByLabel("Reason").fill(REOPEN_REASON);
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen).toBeHidden();
  await expect(taskField(detail, "Status")).toHaveText("In progress");

  // The server's resulting states: A and B back in progress, M1 active, M2 still verified; 30 / 125 = 24 %.
  expect((await readTask(director, loop.tasks.a)).status).toBe("in_progress");
  expect((await readTask(director, loop.tasks.b)).status).toBe("in_progress");
  expect((await readTask(director, loop.tasks.c)).status).toBe("done");
  const statuses = await milestoneStatuses(director);
  expect([statuses[loop.milestones.m1], statuses[loop.milestones.m2], statuses[loop.milestones.m3]]).toEqual([
    "active",
    "verified",
    "active",
  ]);
  expect((await readPlan(director)).progress.progress).toMatchObject({ kind: "known", percent: 24 });

  // Staff read the same progress on the Timeline and the Overview.
  await signIn(page, cast.staff);
  await openTimeline(page);
  await expect(timelineProgress(page)).toHaveText("24%");
  await expect(milestoneItem(page, loop.milestones.m1).locator("[data-slot=milestone-status]")).toHaveText("Active");
  await snapshot(page, testInfo, "timeline-reopened-staff");
  await openOverview(page);
  await expect(overviewMain(page).locator("[data-property=progress] [data-slot=progress-value]")).toHaveText("24%");
  expect(errors).toEqual([]);
});

test("4. health: WIB-computed health on the Overview; the Director's 7-day override keeps the base health beside the attribution; Staff see no control and get 403", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const healthPath = `/api/v1/projects/${loop.projectId}/health`;
  const before = (await (await director.get(healthPath)).json()) as {
    health: { basis: string; computed: { health: string; label: string; reason: string }; override: unknown; timeZone: string };
    allowedActions: { override: boolean };
  };
  expect(before.health.basis).toBe("live");
  expect(before.health.timeZone).toBe("Asia/Jakarta");
  expect(before.health.override).toBeNull();
  expect(before.allowedActions.override).toBe(true);

  await signIn(page, cast.director);
  await openOverview(page);
  const badge = healthBlock(page);
  await expect(badge.locator("span").first()).toHaveText(before.health.computed.label);
  await expect(badge.locator("[data-slot=health-reason]")).toHaveText(before.health.computed.reason);
  await expect(overviewMain(page).locator("[data-slot=health-computed-at]")).toHaveText(
    /^Computed [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB$/,
  );

  const target = before.health.computed.health === "off_track" ? { value: "at_risk", label: "At risk" } : { value: "off_track", label: "Off track" };
  await overviewMain(page).getByRole("button", { name: "Override health" }).click();
  const dialog = page.getByRole("dialog", { name: "Override health" });
  await expect(dialog.locator("[data-slot=override-computed]")).toContainText(before.health.computed.label);
  await dialog.getByRole("radio", { name: target.label }).check();
  await dialog.getByLabel("Reason").fill(OVERRIDE_REASON);
  await dialog.getByRole("button", { name: "Override for 7 days" }).click();
  await expect(dialog).toHaveCount(0);

  const after = (await (await director.get(healthPath)).json()) as {
    health: {
      effective: string;
      label: string;
      computed: { label: string; reason: string };
      override: { health: string; reason: string; actorRole: string; recordedAt: string; expiresAt: string };
    };
  };
  expect(after.health.override).toMatchObject({ health: target.value, reason: OVERRIDE_REASON, actorRole: "director" });
  expect(Date.parse(after.health.override.expiresAt) - Date.parse(after.health.override.recordedAt)).toBe(7 * 86_400_000);
  const attribution = after.health.label.split(" · ")[1];
  expect(attribution).toBe(`Manual override by Director (computed: ${after.health.computed.label})`);
  await expect(badge).toHaveAttribute("data-health", target.value);
  await expect(badge.locator("span").first()).toHaveText(target.label);
  await expect(badge.locator("[data-slot=health-override]")).toHaveText(attribution!);
  await expect(badge.locator("[data-slot=health-override-reason]")).toHaveText(`Override reason: ${OVERRIDE_REASON}`);
  await expect(badge.locator("[data-slot=health-reason]")).toHaveText(`Computed reason: ${after.health.computed.reason}`);
  await expect(badge.locator("[data-slot=health-override-expiry]")).toHaveText(/^Override expires .+ WIB$/);
  await snapshot(page, testInfo, "overview-override-director");

  // The sending team's Staff: the same attribution and base health, no control; the API refuses the override.
  await signIn(page, cast.staff);
  await openOverview(page);
  await expect(healthBlock(page).locator("[data-slot=health-override]")).toHaveText(attribution!);
  await expect(healthBlock(page).locator("[data-slot=health-reason]")).toHaveText(`Computed reason: ${after.health.computed.reason}`);
  await expect(overviewMain(page).getByRole("button", { name: "Override health" })).toHaveCount(0);
  await expect(overviewMain(page).getByRole("button")).toHaveCount(0);
  const staffAttempt = await staff.post(`${healthPath}/override`, {
    headers: commandHeaders(),
    data: { health: "on_track", reason: "Synthetic Staff attempt.", expectedVersion: await projectVersion(staff) },
  });
  expect(staffAttempt.status(), "Staff override").toBe(403);
  await snapshot(page, testInfo, "overview-override-staff");
  expect(errors).toEqual([]);
});

test("5. handover Loop Delivery → Loop Design: changes requested keeps sender custody; an offer past 24 WIB working hours escalates by System; Acknowledge moves custody", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors = collectUnexpectedPageErrors(page);
  loop.handoverTitle = `Packaging print files ${TOKEN}`;
  const draft = await postJson<{ handover: HandoverRow }>(
    director,
    `/api/v1/projects/${loop.projectId}/handovers`,
    {
      title: loop.handoverTitle,
      sendingTeamId: cast.sendingTeam.id,
      receivingTeamId: cast.receivingTeam.id,
      deliverables: "Synthetic e2e: dielines and print notes.",
      acceptanceCriteria: "Synthetic e2e: Design can start the mockups without a call.",
    },
    "handover create",
    201,
  );
  loop.handoverId = draft.handover.id;

  // The sending Director offers it: the sender keeps custody.
  await signIn(page, cast.director);
  await openHandover(page, "draft");
  await runHandoverAction(page, "offer", "Offer");
  await expect(handoverStatus(page)).toHaveText("Offered");
  await expect(handoverCustody(page)).toHaveText(`Custody: ${cast.sendingTeam.name} (sending team)`);

  // The receiving CTO requests changes with a reason: custody stays with the sender.
  await signIn(page, cast.cto);
  await openHandover(page, "offered");
  await runHandoverAction(page, "request_changes", "Request changes", CHANGES_REASON);
  await expect(handoverStatus(page)).toHaveText("Changes requested");
  await expect(handoverCustody(page)).toHaveText(`Custody: ${cast.sendingTeam.name} (sending team)`);
  const requested = await readHandover(director);
  expect([requested.status, requested.custodyTeam.name]).toEqual(["changes_requested", cast.sendingTeam.name]);
  await snapshot(page, testInfo, "handover-changes-requested-cto");

  // The Director offers again.
  await signIn(page, cast.director);
  await openHandover(page, "changes_requested");
  await runHandoverAction(page, "offer", "Offer");
  await expect(handoverStatus(page)).toHaveText("Offered");

  // Time travel on this handover only: the re-offer is now older than 24 WIB working hours.
  const offeredAt = await ageHandoverOffer(loop.handoverId, OFFER_AGE_DAYS);
  expect(offeredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  expect(Date.now() - Date.parse(offeredAt)).toBeGreaterThan((OFFER_AGE_DAYS - 1) * 86_400_000);
  expect((await readHandover(director)).escalatedAt).toBeNull();
  await runJobUntilIdle(owner, "handover_escalation");
  const escalated = await readHandover(director);
  expect(escalated.status).toBe("offered");
  expect(escalated.escalatedAt).not.toBeNull();
  expect(escalated.custodyTeam.name).toBe(cast.sendingTeam.name);

  // The receiving leader's Inbox: the escalated item by System, with the badge.
  const ctoApi = await openPersonaApi(cast.cto);
  let item: InboxApiItem | undefined;
  try {
    item = (await allInboxItemsOf(ctoApi, "action")).find(
      (row) => row.kind === "handover_escalated" && row.handover?.id === loop.handoverId,
    );
  } finally {
    await ctoApi.dispose();
  }
  expect(item, "the escalated inbox item").toBeDefined();
  expect(item!.actor).toBeNull();
  await signIn(page, cast.cto);
  await page.goto("/app/inbox");
  const row = await inboxRow(page, item!);
  await expect(row.locator("[data-slot=inbox-kind]")).toHaveText("Handover escalated");
  await expect(row.locator("[data-slot=inbox-title]")).toHaveText(loop.handoverTitle);
  await expect(row.locator("[data-slot=inbox-actor]")).toHaveText("System");
  await expect(row.locator("[data-slot=handover-escalation]")).toContainText("Escalated");
  await expect(row.locator("[data-slot=handover-escalation] time")).toHaveAttribute("datetime", escalated.escalatedAt!);
  await snapshot(page, testInfo, "inbox-escalated-cto");

  // Acknowledge: only now does custody move to the receiving team.
  await openHandover(page, "offered");
  await expect(handoverDrawer(page).locator("[data-handover-event=escalated]")).toHaveCount(1);
  await runHandoverAction(page, "acknowledge", "Acknowledge");
  await expect(handoverStatus(page)).toHaveText("Acknowledged");
  await expect(handoverCustody(page)).toHaveText(`Custody: ${cast.receivingTeam.name} (receiving team)`);
  const acknowledged = await readHandover(director);
  expect([acknowledged.status, acknowledged.custodyTeam.name]).toEqual(["acknowledged", cast.receivingTeam.name]);
  await snapshot(page, testInfo, "handover-acknowledged-cto");
  expect(errors).toEqual([]);
});

test("6. assigned comment: assigned, acknowledged and resolved; the task keeps its status, assignee and version", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const posted = await postJson<{ comment: { id: string } }>(
    staff,
    `/api/v1/tasks/${loop.tasks.e}/comments`,
    { body: `Which vendor quote should we take? ${TOKEN}`, mentionUserIds: [] },
    "task comment",
    201,
  );
  loop.commentId = posted.comment.id;
  const before = (await (await director.get(`/api/v1/tasks/${loop.tasks.e}`)).json()) as { task: TaskRow };
  const barOf = (detail: Locator) => detail.locator(`[data-slot=assigned-comment-bar][data-comment-id='${loop.commentId}']`);

  await signIn(page, cast.director);
  let detail = await openTask(page, loop.tasks.e);
  let bar = barOf(detail);
  await expect(bar).toHaveAttribute("data-assignment", "none");
  await bar.getByRole("button", { name: "Assign" }).click();
  const assign = page.locator("[data-task-dialog='assign-comment']");
  const picker = assign.getByRole("combobox", { name: "Assignee" });
  await picker.fill(cast.staff.name);
  await picker.press("ArrowDown");
  await picker.press("Enter");
  await expect(assign.locator("[data-comment-assignee-choice]")).toHaveText(`Chosen: ${cast.staff.name}`);
  await assign.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(assign).toBeHidden();
  await expect(bar).toHaveAttribute("data-assignment", "open");

  await signIn(page, cast.staff);
  detail = await openTask(page, loop.tasks.e);
  bar = barOf(detail);
  await bar.getByRole("button", { name: "Acknowledge" }).click();
  await expect(bar).toHaveAttribute("data-assignment", "acknowledged");
  await bar.getByRole("button", { name: "Resolve" }).click();
  await expect(bar).toHaveAttribute("data-assignment", "resolved");
  await expect(bar).toContainText(`Resolved by ${cast.staff.name}`);
  await expect(taskField(detail, "Status")).toHaveText("In progress");
  await snapshot(page, testInfo, "task-assigned-comment-staff");

  const after = (await (await director.get(`/api/v1/tasks/${loop.tasks.e}`)).json()) as { task: TaskRow };
  expect({ status: after.task.status, assignee: after.task.assignee?.id, version: after.task.version }).toEqual({
    status: before.task.status,
    assignee: before.task.assignee?.id,
    version: before.task.version,
  });
  expect(after.task.assignee?.id).toBe(loop.staffId);
  expect(errors).toEqual([]);
});

interface WeeklySummaryAnswer {
  basis: string;
  projectCount: number;
  tasks: { completed: number; created: number; dueInWeek: number };
  updates: { posted: number };
  blockers: { raised: number; resolved: number };
  handovers: { offered: number; acknowledged: number; escalated: number };
  milestones: { verified: number; dueInWeek: number };
  staleProjects: { items: { id: string }[] };
}

function expectedSummaryCounts(summary: WeeklySummaryAnswer): Record<string, string> {
  return {
    "tasks.completed": String(summary.tasks.completed),
    "tasks.created": String(summary.tasks.created),
    "tasks.dueInWeek": String(summary.tasks.dueInWeek),
    "updates.posted": String(summary.updates.posted),
    "blockers.raised": String(summary.blockers.raised),
    "blockers.resolved": String(summary.blockers.resolved),
    "handovers.offered": String(summary.handovers.offered),
    "handovers.acknowledged": String(summary.handovers.acknowledged),
    "handovers.escalated": String(summary.handovers.escalated),
    "milestones.verified": String(summary.milestones.verified),
    "milestones.dueInWeek": String(summary.milestones.dueInWeek),
  };
}

async function shownSummaryCounts(main: Locator): Promise<Record<string, string>> {
  const pairs = await main
    .locator("[data-summary-count]")
    .evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-summary-count") ?? "", node.textContent ?? ""]));
  return Object.fromEntries(pairs);
}

async function weeklySummaryOf(api: APIRequestContext): Promise<WeeklySummaryAnswer> {
  const response = await api.get("/api/v1/weekly-summary");
  expect(response.status(), "weekly summary").toBe(200);
  return ((await response.json()) as { summary: WeeklySummaryAnswer }).summary;
}

test("7. Weekly summary and Missing check-ins: the Director's counts equal their API answer with the Missing check-ins section; Staff have none", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  // The Director posts this week's update on the scenario project.
  const today = wibToday();
  const draft = await postJson<{ update: { id: string; version: number } }>(
    director,
    `/api/v1/projects/${loop.projectId}/updates`,
    { periodStart: addDays(today, -6), periodEnd: today, summary: `Synthetic coordination loop ${TOKEN}: the handover is acknowledged.` },
    "update create",
    201,
  );
  await postJson(director, `/api/v1/updates/${draft.update.id}/post`, { expectedVersion: draft.update.version }, "update post");
  loop.updateId = draft.update.id;

  const rollup = page.locator("main[data-route-id='/app/updates']");
  await signIn(page, cast.director);
  await page.goto("/app/updates?tab=summary");
  await expect(rollup).toHaveAttribute("data-rollup-tab", "summary");
  await expect(rollup.locator("[data-summary-state]")).toHaveAttribute("data-summary-state", "ready");
  const summary = await weeklySummaryOf(director);
  expect(summary.updates.posted).toBeGreaterThanOrEqual(1);
  await expect.poll(() => shownSummaryCounts(rollup)).toEqual(expectedSummaryCounts(summary));
  await expect(rollup.locator("[data-slot=summary-project-count]")).toHaveText(
    `${summary.projectCount} ${summary.projectCount === 1 ? "project" : "projects"}`,
  );
  await expect(rollup.locator("[data-slot=summary-basis]")).toContainText(summary.basis);
  expect(
    await rollup.locator("[data-summary-section]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-summary-section"))),
  ).toEqual(["counts", "stale", "missing-checkins"]);
  const missingResponse = await director.get("/api/v1/checkins/missing");
  expect(missingResponse.status(), "missing check-ins").toBe(200);
  const missing = ((await missingResponse.json()) as { missingCheckins: { disclaimer: string; items: { user: { id: string } }[] } })
    .missingCheckins;
  const section = rollup.locator("[data-summary-section=missing-checkins]");
  await expect(section).toHaveAttribute("data-missing-checkins-state", missing.items.length === 0 ? "empty" : "ready");
  await expect(section.locator("[data-slot=missing-checkins-disclaimer]")).toHaveText(MISSING_CHECKINS_COPY);
  expect(
    await section.locator("[data-missing-checkin-user]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-missing-checkin-user"))),
  ).toEqual(missing.items.map((entry) => entry.user.id));
  await snapshot(page, testInfo, "summary-director");

  // Staff: their own summary, no Missing check-ins section, and the API refuses it.
  await signIn(page, cast.staff);
  await page.goto("/app/updates?tab=summary");
  await expect(rollup.locator("[data-summary-state]")).toHaveAttribute("data-summary-state", "ready");
  await expect.poll(async () => shownSummaryCounts(rollup)).toEqual(expectedSummaryCounts(await weeklySummaryOf(staff)));
  await expect(rollup.locator("[data-summary-section]")).toHaveCount(2);
  await expect(rollup.locator("[data-summary-section=missing-checkins]")).toHaveCount(0);
  await expect(rollup).not.toContainText("Missing check-ins");
  expect((await staff.get("/api/v1/checkins/missing")).status()).toBe(403);
  await snapshot(page, testInfo, "summary-staff");
  expect(errors).toEqual([]);
});

test("8. Ops Staff (no team on the project): 404 on every record, zero search hits and no count leak on Search, Overview and Inbox", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const reads = [
    `/api/v1/projects/${loop.projectId}`,
    `/api/v1/tasks/${loop.tasks.e}`,
    `/api/v1/handovers/${loop.handoverId}`,
    `/api/v1/tasks/${loop.tasks.e}/comments`,
    `/api/v1/updates/${loop.updateId}`,
    `/api/v1/updates/${loop.updateId}/comments`,
  ];
  for (const read of reads) {
    expect((await director.get(read)).status(), `reader ${read}`).toBe(200);
  }
  const search = `/api/v1/search?q=${encodeURIComponent(TOKEN)}&includeClosed=true`;
  const directorHits = (await (await director.get(search)).json()) as { counts: Record<string, number> };
  expect(directorHits.counts.project).toBe(1);
  expect(directorHits.counts.task).toBeGreaterThan(0);
  expect(directorHits.counts.handover).toBe(1);

  const ops = await openPersonaApi(STAFF_OPS);
  try {
    for (const read of reads) {
      expect((await ops.get(read)).status(), `Ops Staff ${read}`).toBe(404);
    }
    // A write on the hidden comment is the same 404.
    const acknowledge = await ops.post(`/api/v1/comments/${loop.commentId}/assignment/acknowledge`, {
      headers: commandHeaders(),
      data: { expectedVersion: 1 },
    });
    expect(acknowledge.status(), "Ops Staff comment acknowledge").toBe(404);
    for (const query of [`?q=${encodeURIComponent(TOKEN)}`, `?q=${encodeURIComponent(TOKEN)}&includeClosed=true`]) {
      const response = await ops.get(`/api/v1/search${query}`);
      expect(response.status()).toBe(200);
      const body = (await response.json()) as { items: unknown[]; counts: Record<string, number> };
      expect(body.items, query).toEqual([]);
      expect(body.counts, query).toEqual(Object.fromEntries(SEARCH_KINDS.map((kind) => [kind, 0])));
    }
    expect(await opsSummary(ops)).toEqual(loop.opsSummaryBefore);
    expect(await projectInboxItems(ops)).toEqual([]);
  } finally {
    await ops.dispose();
  }

  await signIn(page, STAFF_OPS);
  await page.goto(`/app/search?q=${encodeURIComponent(TOKEN)}&includeClosed=true`);
  const searchMain = page.locator("main[data-route-id='/app/search']");
  await expect(searchMain).toHaveAttribute("data-search-state", "empty");
  expect(
    await searchMain.locator("[data-slot=search-tab-count]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-count"))),
  ).toEqual(SEARCH_KINDS.map(() => "0"));
  await snapshot(page, testInfo, "search-hidden-ops-staff");

  await page.goto(`/app/projects/${encodeURIComponent(loop.projectId)}`);
  await expect(page.locator("main[data-project-state=not-found]")).toContainText("This project is not available.");
  expect(await page.locator("body").innerText()).not.toContain(TOKEN);
  await snapshot(page, testInfo, "project-not-found-ops-staff");

  for (const appPath of ["/app", "/app/inbox", "/app/projects"]) {
    await page.goto(appPath);
    await expect(page.locator("main")).toHaveCount(1);
    await page.waitForLoadState("networkidle");
    expect(await page.locator("body").innerText(), appPath).not.toContain(TOKEN);
  }
  expect(errors).toEqual([]);
});

test("9. mid-flight revocation: a member removed before dispatch leaves a skipped_unauthorized event and no inbox item", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors = collectUnexpectedPageErrors(page);
  // A fresh team and Staff member of the scenario's own join the project.
  const member = await createInvitedMember("staff");
  const memberApi = await openPersonaApi(member);
  try {
    const memberId = await userIdOf(memberApi);
    let team = (
      await postJson<{ team: { id: string; version: number } }>(owner, "/api/v1/teams", { name: `Loop Extra ${TOKEN}` }, "team create", 201)
    ).team;
    team = (
      await postJson<{ team: { id: string; version: number } }>(
        owner,
        `/api/v1/teams/${team.id}/members`,
        { userId: memberId, expectedVersion: team.version },
        "team member add",
      )
    ).team;
    expect(await changeTeams(owner, loop.projectId, [cast.sendingTeam.id, cast.receivingTeam.id, team.id])).toBe(200);

    // The Director assigns the member a task (their inbox item), and the member comments with a mention: a queued event.
    const task = await createTask("Pack the press samples", memberId);
    await transitionTask(director, task.id, "ready");
    expect((await projectInboxItems(memberApi)).map((item) => [item.kind, item.task?.id])).toEqual([["task_assigned", task.id]]);
    const comment = await postJson<{ comment: { id: string } }>(
      memberApi,
      `/api/v1/tasks/${task.id}/comments`,
      { body: `@${cast.director.name} the samples are boxed ${TOKEN}.`, mentionUserIds: [loop.directorId] },
      "member comment",
      201,
    );
    const queued = await outboxReceiptsOf("comment", comment.comment.id);
    expect(queued.map((row) => [row.status, row.outcome])).toEqual([["pending", null]]);

    // Removed from the project's team before the dispatcher runs.
    const removed = await owner.delete(`/api/v1/teams/${team.id}/members/${memberId}`, {
      headers: commandHeaders(),
      data: { expectedVersion: team.version },
    });
    expect(removed.status(), `team member removal: ${await removed.text()}`).toBe(200);
    expect((await memberApi.get(`/api/v1/tasks/${task.id}`)).status()).toBe(404);
    expect(await projectInboxItems(memberApi)).toEqual([]);

    await runJobUntilIdle(owner, "outbox_dispatch");
    expect((await outboxReceiptsOf("comment", comment.comment.id)).map((row) => [row.status, row.outcome])).toEqual([
      ["dispatched", "skipped_unauthorized"],
    ]);
    // Positive control: the Director's own task events were dispatched.
    const taskEvents = await outboxReceiptsOf("task", task.id);
    expect(taskEvents.length).toBeGreaterThan(0);
    expect(taskEvents.every((row) => row.status === "dispatched" && row.outcome === "dispatched")).toBe(true);
    expect(await projectInboxItems(memberApi)).toEqual([]);
    const unread = await memberApi.get("/api/v1/inbox/unread-count");
    expect(unread.status()).toBe(200);
    expect(JSON.stringify(await unread.json())).not.toContain(loop.projectId);

    await signIn(page, member);
    await page.goto("/app/inbox");
    await expect(inboxMain(page).locator("[data-inbox-list-state]")).toHaveAttribute("data-inbox-list-state", /^(empty|ready)$/);
    await expect(inboxMain(page)).not.toContainText(TOKEN);
    await snapshot(page, testInfo, "inbox-revoked-member");
  } finally {
    await memberApi.dispose();
  }
  expect(errors).toEqual([]);
});

test("10. orphan upload cleanup: an unattached upload older than 24 h goes; the attached file still downloads", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors = collectUnexpectedPageErrors(page);
  const upload = (filename: string, body: Buffer) =>
    staff.post(`/api/v1/files?filename=${encodeURIComponent(filename)}`, {
      headers: { ...commandHeaders(), "Content-Type": "application/octet-stream" },
      data: body,
    });

  // An upload that is never attached: its bytes are not the PDF its name claims.
  const orphanResponse = await upload(ORPHAN_FILENAME, Buffer.from(`synthetic bytes that are not a pdf ${TOKEN}`));
  expect(orphanResponse.status(), `orphan upload: ${await orphanResponse.text()}`).toBe(422);
  const [orphan] = await uploadReservationsNamed(ORPHAN_FILENAME);
  expect(orphan, "the orphan reservation").toBeDefined();
  expect(orphan!.status).toBe("failed");

  // A file attached as evidence on task E.
  const attachedResponse = await upload(ATTACHED_FILENAME, ATTACHED_PDF);
  expect(attachedResponse.status(), `attached upload: ${await attachedResponse.text()}`).toBe(201);
  const attached = (await attachedResponse.json()) as { file: { id: string }; revision: { id: string } };
  await postJson(
    staff,
    `/api/v1/tasks/${loop.tasks.e}/evidence`,
    { kind: "file_revision", fileRevisionId: attached.revision.id, label: EVIDENCE_LABEL },
    "file evidence",
    201,
  );
  const download = async (api: APIRequestContext) => api.get(`/files/${encodeURIComponent(attached.file.id)}`);
  const first = await download(director);
  expect(first.status(), "authorized download").toBe(200);
  expect(Buffer.compare(await first.body(), ATTACHED_PDF)).toBe(0);
  const [attachedReservation] = await uploadReservationsNamed(ATTACHED_FILENAME);
  expect(attachedReservation?.status).toBe("attached");

  // Time travel on both reservations of this scenario: older than 24 h.
  await ageUploadReservation(orphan!.id, RESERVATION_AGE_HOURS);
  await ageUploadReservation(attachedReservation!.id, RESERVATION_AGE_HOURS);
  await runJobUntilIdle(owner, "orphan_upload_cleanup");

  expect(await uploadReservationsNamed(ORPHAN_FILENAME)).toEqual([]);
  expect((await uploadReservationsNamed(ATTACHED_FILENAME)).map((row) => [row.id, row.status])).toEqual([
    [attachedReservation!.id, "attached"],
  ]);
  const after = await download(director);
  expect(after.status(), "download after the cleanup").toBe(200);
  expect(Buffer.compare(await after.body(), ATTACHED_PDF)).toBe(0);
  const opsDownload = await withApi(STAFF_OPS, download);
  expect(opsDownload.status(), "Ops Staff download").toBe(404);

  await signIn(page, cast.director);
  const detail = await openTask(page, loop.tasks.e);
  await expect(detail.locator("[data-evidence-list]")).toContainText(`${EVIDENCE_LABEL}PDF · ${ATTACHED_PDF.length} B`);
  await snapshot(page, testInfo, "task-evidence-after-cleanup-director");
  expect(errors).toEqual([]);
});
