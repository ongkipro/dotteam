import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";

// TASK-071 `my-work-*` fixture: reads My Work and today's check-in through
// the Worker API, and creates the tasks the Start and drawer checks change.
// Like the TASK-068 suite, every task it changes is a fresh task in the
// seeded "Client Portal Refresh" project, created by the Delivery Director
// and assigned to the Delivery Staff, so no seeded task another suite reads
// is changed and no project is added to any directory.

export const DELIVERY_PROJECT_NAME = "Client Portal Refresh";

/** Unsafe `/api/v1/*` methods need the serving `Origin` and one idempotency key. */
function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

export interface WorkItem {
  id: string;
  title: string;
  status: string;
  assignee: { id: string; name: string } | null;
  projectName: string;
  version: number;
}

export interface WorkResponse {
  ok: true;
  today: string;
  groups: { group: string; items: WorkItem[] }[];
  truncated: boolean;
}

export interface TodayCheckin {
  ok: true;
  wibDate: string;
  promptOpen: boolean;
  autoList: { task: { id: string; title: string }; project: { id: string; name: string }; toStatus: string; changedAt: string }[];
  autoListTruncated: boolean;
  checkin: { id: string; note: string; version: number; createdAt: string; updatedAt: string } | null;
}

interface TaskRow {
  id: string;
  title: string;
  status: string;
  version: number;
}

export async function readMyWork(api: APIRequestContext): Promise<WorkResponse> {
  const response = await api.get("/api/v1/me/work");
  expect(response.status(), "GET /api/v1/me/work").toBe(200);
  return (await response.json()) as WorkResponse;
}

export async function readTodayCheckin(api: APIRequestContext): Promise<TodayCheckin> {
  const response = await api.get("/api/v1/checkins/today");
  expect(response.status(), "GET /api/v1/checkins/today").toBe(200);
  return (await response.json()) as TodayCheckin;
}

export async function readTask(api: APIRequestContext, taskId: string): Promise<TaskRow> {
  const response = await api.get(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
  expect(response.status(), "task detail").toBe(200);
  return ((await response.json()) as { task: TaskRow }).task;
}

async function transition(api: APIRequestContext, taskId: string, to: string): Promise<TaskRow> {
  const current = await readTask(api, taskId);
  const response = await api.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/transitions`, {
    headers: commandHeaders(),
    data: { to, expectedVersion: current.version },
  });
  expect(response.status(), `transition to ${to}`).toBe(200);
  return ((await response.json()) as { task: TaskRow }).task;
}

/** A fresh `ready` Delivery task assigned to `assigneeId`, due `dueDate` (or undated). */
export async function createReadyTask(
  director: APIRequestContext,
  projectId: string,
  assigneeId: string,
  title: string,
  dueDate: string | null,
): Promise<TaskRow> {
  const response = await director.post(`/api/v1/projects/${encodeURIComponent(projectId)}/tasks`, {
    headers: commandHeaders(),
    data: {
      title: `${title} ${randomUUID().slice(0, 6)}`,
      description: "Synthetic My Work check.",
      priority: 1,
      assigneeUserId: assigneeId,
      ...(dueDate !== null ? { dueDate } : {}),
    },
  });
  expect(response.status(), "task create").toBe(201);
  const task = ((await response.json()) as { task: TaskRow }).task;
  return transition(director, task.id, "ready");
}

/** Every task id of `work`, group by group, in the API's order. */
export function workIds(work: WorkResponse): string[] {
  return work.groups.flatMap((group) => group.items.map((item) => item.id));
}

/** The API's groups that hold a task, in order. */
export function filledGroups(work: WorkResponse): string[] {
  return work.groups.filter((group) => group.items.length > 0).map((group) => group.group);
}
