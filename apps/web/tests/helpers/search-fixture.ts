import { searchResponseSchema, type SearchResponse } from "@dotteam/shared/contracts/search";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { coordinationApi, type CoordinationApiMember } from "./coordination-fixture";

// TASK-084 search helpers over the shared coordination fixture: the search
// URL, a parsed 200 page, and direct inserts of extra searchable tasks.

export const SEARCH_PATH = "/api/v1/search";

/** `GET /api/v1/search` with the given query parameters (values URL-encoded). */
export function searchPath(params: Readonly<Record<string, string | undefined>>): string {
  const pairs = Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return `${SEARCH_PATH}?${pairs.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&")}`;
}

/** Searches as `member`, expects 200 and returns the parsed page. */
export async function searchAs(
  member: CoordinationApiMember,
  params: Readonly<Record<string, string | undefined>>,
): Promise<SearchResponse> {
  const response = await coordinationApi(member, searchPath(params));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  return searchResponseSchema.parse(await response.json());
}

export const ZERO_SEARCH_COUNTS = Object.freeze({ all: 0, project: 0, task: 0, milestone: 0, update: 0, handover: 0 });

/** Inserts tasks with the given titles (normalized like the service) into `projectId`. */
export async function insertSearchTasks(
  projectId: string,
  createdBy: string,
  tasks: readonly { id: string; title: string; updatedAt?: string }[],
): Promise<void> {
  await env.DB.batch(
    tasks.map((seeded) =>
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, created_by_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?)`,
      ).bind(
        seeded.id,
        projectId,
        seeded.title,
        seeded.title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase(),
        createdBy,
        seeded.updatedAt ?? "2026-12-02T03:00:00Z",
        seeded.updatedAt ?? "2026-12-02T03:00:00Z",
      ),
    ),
  );
}
