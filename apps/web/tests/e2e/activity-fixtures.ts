import { execFile } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  activityListResponseSchema,
  type ActivityItem,
  type ActivityListResponse,
} from "@dotteam/shared/contracts/activity";
import { apiErrorBodySchema, type ApiErrorCode } from "@dotteam/shared/contracts/common";
import type { Page, Route } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { E2E_STATE_PATH } from "./helpers/e2e-instance";

// Isolated fixture & route-mock helper for `activity-log-screen.spec.ts`
// (TASK-131 / TASK-131-B). Main journeys run against the real Worker API; this
// helper is used only for states the real server cannot produce on demand.
// Every synthetic payload is parsed through `packages/shared/src/contracts/activity.ts`.

export const ACTIVITY_API = "/api/v1/activity";

export const STRESS_LONG_ACTOR =
  "Cleo Engineering Operations Lead Coordinator For Cross-Region Rollouts";
export const STRESS_LONG_VALUE_450 =
  `Synthetic long audit value ${"segment-value-".repeat(31)}end`;
export const STRESS_HTML_AND_URL =
  '<img src=x onerror=alert(1)> https://evil.example/phish-check';

export function makeActivityItem(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    id: "evt-synth-01",
    occurredAt: "2026-12-26T09:10:00Z",
    actor: { id: "user-synth-1", name: "Dara Delivery Director" },
    transport: "web",
    action: "task.created",
    resource: {
      type: "task",
      id: "task-synth-1",
      label: "Prepare release notes",
      version: 1,
    },
    project: { id: "proj-synth-1", name: "Client Portal Refresh" },
    task: { id: "task-synth-1", title: "Prepare release notes" },
    mutationId: "mut-synth-0001",
    changes: [{ field: "title", value: "Prepare release notes" }],
    ...overrides,
  };
}

export function activityPageFixture(
  items: ActivityItem[],
  nextCursor: string | null = null,
): ActivityListResponse {
  return activityListResponseSchema.parse({ ok: true, items, nextCursor });
}

export function edgeActivityItemsFixture(): ActivityItem[] {
  return [
    makeActivityItem({
      id: "evt-edge-html",
      occurredAt: "2026-12-26T10:15:00Z",
      actor: { id: "user-edge-1", name: STRESS_LONG_ACTOR },
      transport: "cli",
      action: "task.transitioned",
      resource: {
        type: "task",
        id: "task-edge-1",
        label: STRESS_HTML_AND_URL,
        version: 4,
      },
      project: {
        id: "proj-edge-1",
        name: "Payment Gateway Upgrade For Cross Region Delivery Rollout",
      },
      task: { id: "task-edge-1", title: STRESS_HTML_AND_URL },
      mutationId: "mut-edge-html-0001",
      changes: [
        { field: "fromStatus", value: "in_progress" },
        { field: "status", value: "in_review" },
        { field: "onHoldReviewDate", value: null },
      ],
    }),
    makeActivityItem({
      id: "evt-edge-archive-link",
      occurredAt: "2026-12-26T10:05:00Z",
      transport: "web",
      action: "project.archived",
      resource: {
        type: "share_link",
        id: "link-edge-1",
        label: "Final handover contact",
        version: 2,
      },
      project: { id: "proj-edge-1", name: "Client Portal Refresh" },
      task: null,
      mutationId: "mut-edge-archive-link-0001",
      changes: [
        { field: "status", value: "revoked" },
        { field: "finalHandover", value: false },
      ],
    }),
    makeActivityItem({
      id: "evt-edge-long",
      occurredAt: "2026-12-26T09:50:00Z",
      transport: "mcp",
      action: "project.created",
      resource: {
        type: "project",
        id: "proj-edge-long",
        label: "Long value stress check",
        version: 1,
      },
      project: { id: "proj-edge-long", name: "Long value stress check" },
      task: null,
      mutationId: "mut-edge-long-0002",
      changes: [{ field: "name", value: STRESS_LONG_VALUE_450 }],
    }),
    makeActivityItem({
      id: "evt-edge-unknown",
      occurredAt: "2026-12-26T08:30:00Z",
      transport: "github",
      action: "deployment.preview_triggered",
      resource: {
        type: "github_repo_mapping",
        id: "map-edge-1",
        label: "dotteam-ops/very-long-synthetic-service-repository-name-for-audit-wrap",
        version: 2,
      },
      project: { id: "proj-edge-1", name: "Client Portal Refresh" },
      task: null,
      mutationId: "mut-edge-unknown-0003",
      changes: [],
    }),
    makeActivityItem({
      id: "evt-edge-secret",
      occurredAt: "2026-12-25T17:15:00Z",
      transport: "web",
      action: "github_mapping.secret_revealed",
      resource: {
        type: "github_repo_mapping",
        id: "map-edge-1",
        label: "dotteam-ops/dotteam-platform",
        version: 2,
      },
      project: { id: "proj-edge-1", name: "Client Portal Refresh" },
      task: null,
      mutationId: "mut-edge-secret-0004",
      changes: [],
    }),
    makeActivityItem({
      id: "evt-edge-invitation",
      occurredAt: "2026-12-25T17:10:00Z",
      action: "identity.invitation_created",
      resource: { type: "invitation", id: "inv-edge-1", label: null, version: 1 },
      project: null,
      task: null,
      mutationId: "mut-edge-invitation-0006",
      changes: [{ field: "role", value: "staff" }],
    }),
    makeActivityItem({
      id: "evt-edge-accepted",
      occurredAt: "2026-12-25T17:05:00Z",
      action: "task_evidence.accepted",
      resource: { type: "task_evidence", id: "evd-edge-1", label: null, version: 2 },
      mutationId: "mut-edge-accepted-0007",
      changes: [],
    }),
    makeActivityItem({
      id: "evt-edge-deleted",
      occurredAt: "2026-12-25T16:50:00Z",
      transport: "web",
      action: "task_checklist_item.updated",
      resource: {
        type: "task_checklist_item",
        id: "gone-item-0001",
        label: null,
        version: 3,
      },
      project: null,
      task: null,
      mutationId: "mut-edge-deleted-0005",
      changes: [],
    }),
  ];
}

const execFileAsync = promisify(execFile);
const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WRANGLER_BIN = path.join(WEB_ROOT, "node_modules", "wrangler", "bin", "wrangler.js");

interface AuditEventRow {
  id: string;
  actorId: string;
  action: string;
  resourceType: ActivityItem["resource"]["type"];
  resourceId: string;
  occurredAt: string;
}

/** Adds one audit row straight into the local e2e D1 (as `coordination-loop-fixture.ts` does). */
export async function insertAuditEvent(row: AuditEventRow): Promise<void> {
  const { id, actorId, action, resourceType, resourceId, occurredAt } = row;
  for (const value of Object.values(row)) {
    if (!/^[A-Za-z0-9._:-]+$/.test(value)) throw new Error(`activity fixture: refusing SQL value ${value}`);
  }
  const sql = `INSERT INTO audit_event (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json, occurred_at)
    VALUES ('${id}', '${actorId}', 'web', '${action}', '${resourceType}', '${resourceId}', 1, 'mut-${id}', '{}', '${occurredAt}')`;
  await execFileAsync(
    process.execPath,
    [WRANGLER_BIN, "d1", "execute", "DB", "--local", "--persist-to", path.join(WEB_ROOT, E2E_STATE_PATH), "--command", sql],
    { cwd: WEB_ROOT },
  );
}

/** One old audit row for a task the test created: no API can write the past. */
export async function insertOldTaskEvent(taskId: string, actorId: string, occurredAt: string): Promise<string> {
  const id = `evt-old-${taskId}`;
  await insertAuditEvent({ id, actorId, action: "task.updated", resourceType: "task", resourceId: taskId, occurredAt });
  return id;
}

/** From now on `GET /api/v1/me` answers with another role, and another person when `userId` is given. */
export async function changeMe(
  page: Page,
  role: "owner" | "director" | "staff",
  userId?: string,
): Promise<void> {
  await page.unroute(`${E2E_ORIGIN}/api/v1/me`);
  await page.route(`${E2E_ORIGIN}/api/v1/me`, async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as { user: { id: string }; membership: object };
    await route.fulfill({
      response,
      json: {
        ...me,
        user: { ...me.user, id: userId ?? me.user.id },
        membership: { ...me.membership, role },
      },
    });
  });
}

export async function fulfillActivityPage(
  route: Route,
  body: ActivityListResponse,
  requestId = "11111111-1111-4111-8111-111111111111",
): Promise<void> {
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: {
      "Cache-Control": "private, no-store",
      "X-Request-Id": requestId,
    },
    body: JSON.stringify(activityListResponseSchema.parse(body)),
  });
}

export async function fulfillActivityError(
  route: Route,
  status: number,
  error: ApiErrorCode,
  message: string,
  requestId = "22222222-2222-4222-8222-222222222222",
): Promise<void> {
  const body = apiErrorBodySchema.parse({ ok: false, error, message, requestId });
  await route.fulfill({
    status,
    contentType: "application/json",
    headers: {
      "Cache-Control": "private, no-store",
      "X-Request-Id": requestId,
    },
    body: JSON.stringify(body),
  });
}
