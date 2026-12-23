import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { OWNER_PERSONA, openPersonaApi } from "./helpers/session-personas";

// TASK-091 `task-detail-*` / `task-collab-*` fixture: a fresh finite Delivery
// project per spec file, created by `owner` through the Worker API and owned
// by the Delivery Director, so the specs that write (tasks, evidence,
// blockers, dependencies, reopen, baselines, comments and assignments) never
// change a seeded project, task or persona's team membership that another
// suite counts (brief: test data isolation).

export interface FixtureTask {
  id: string;
  title: string;
  version: number;
  status: string;
}

/** Unsafe `/api/v1/*` methods need the serving `Origin` and one idempotency key. */
export function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

/** Today's WIB calendar date, computed independently of the app. */
export function wibToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
}

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A fresh `draft` finite project shared with the seeded Delivery team and owned by `ownerUserId`. */
export async function createDeliveryProject(label: string, ownerUserId: string): Promise<{ id: string; name: string }> {
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const teams = await owner.get("/api/v1/teams?limit=100");
    expect(teams.status(), "team list").toBe(200);
    const delivery = ((await teams.json()) as { items: { id: string; name: string }[] }).items.find(
      (team) => team.name === "Delivery",
    );
    expect(delivery, "the seeded Delivery team").toBeDefined();
    const response = await owner.post("/api/v1/projects", {
      headers: commandHeaders(),
      data: {
        name: `${label} ${randomUUID().slice(0, 8)}`,
        brief: "Synthetic TASK-091 task detail fixture project.",
        teamIds: [delivery?.id],
        ownerUserId,
        reportingMode: "finite",
      },
    });
    expect(response.status(), "project create").toBe(201);
    return ((await response.json()) as { project: { id: string; name: string } }).project;
  } finally {
    await owner.dispose();
  }
}

export async function readTask(api: APIRequestContext, taskId: string): Promise<FixtureTask> {
  const response = await api.get(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { task: FixtureTask }).task;
}

export async function transitionTask(
  api: APIRequestContext,
  taskId: string,
  to: string,
  extra: { reason?: string; dependencyOverrideReason?: string } = {},
): Promise<FixtureTask> {
  const current = await readTask(api, taskId);
  const response = await api.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/transitions`, {
    headers: commandHeaders(),
    data: { to, expectedVersion: current.version, ...extra },
  });
  expect(response.status(), `transition to ${to}: ${await response.text()}`).toBe(200);
  return ((await response.json()) as { task: FixtureTask }).task;
}

/** Adds `predecessorId` as a predecessor of `successorId` (a leader's API). */
export async function addDependency(api: APIRequestContext, successorId: string, predecessorId: string): Promise<void> {
  const successor = await readTask(api, successorId);
  const response = await api.post(`/api/v1/tasks/${encodeURIComponent(successorId)}/dependencies`, {
    headers: commandHeaders(),
    data: { predecessorTaskId: predecessorId, expectedVersion: successor.version },
  });
  expect(response.status(), `dependency add: ${await response.text()}`).toBe(201);
}

/** Adds a URL evidence item as `api` (the assignee). */
export async function addUrlEvidence(api: APIRequestContext, taskId: string, label: string): Promise<void> {
  const response = await api.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/evidence`, {
    headers: commandHeaders(),
    data: { kind: "external_url", url: `https://deliverables.example.test/${randomUUID().slice(0, 8)}`, label },
  });
  expect(response.status(), `evidence add: ${await response.text()}`).toBe(201);
}
