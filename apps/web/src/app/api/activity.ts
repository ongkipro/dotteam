import {
  activityListResponseSchema,
  type ActivityListQuery,
  type ActivityListResponse,
} from "@dotteam/shared/contracts/activity";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ApiError, apiRequest } from "./client";

// Activity audit log API of the web client (`ui.activity-log`, TASK-131):
// `GET /api/v1/activity?transport&resourceType&from&to&cursor`, routed through
// the shared `apiRequest` client (no custom fetch or per-response request ID).

const ACTIVITY_PATH = "/api/v1/activity";
const MAX_READ_RETRIES = 2;

/** Who reads the log: rows read under another role or person are never reused. */
export interface ActivityViewer {
  userId: string;
  role: "owner" | "director" | "cto";
}

export const activityQueryKeys = {
  all: ["activity"] as const,
  list: (viewer: ActivityViewer, filters: ActivityListQuery) =>
    [
      "activity",
      "list",
      { userId: viewer.userId, role: viewer.role },
      {
        transport: filters.transport ?? null,
        resourceType: filters.resourceType ?? null,
        from: filters.from ?? null,
        to: filters.to ?? null,
      },
    ] as const,
};

function buildActivityPath(filters: ActivityListQuery, cursor: string | null): string {
  const params = new URLSearchParams();
  if (filters.transport) params.set("transport", filters.transport);
  if (filters.resourceType) params.set("resourceType", filters.resourceType);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return query ? `${ACTIVITY_PATH}?${query}` : ACTIVITY_PATH;
}

function shouldRetryActivityRead(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && (error.status === 0 || (error.status >= 400 && error.status < 500))) {
    return false;
  }
  return failureCount < MAX_READ_RETRIES;
}

/** Fetches one cursor page from `GET /api/v1/activity` through the standard API client. */
export function fetchActivityPage(
  filters: ActivityListQuery,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ActivityListResponse> {
  return apiRequest<ActivityListResponse>(buildActivityPath(filters, cursor), {
    signal,
    schema: activityListResponseSchema,
  });
}

/** Paged activity audit log; `networkMode: "always"` fails visibly while offline instead of hanging. */
export function useActivityList(
  viewer: ActivityViewer,
  filters: ActivityListQuery,
  options: { enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: activityQueryKeys.list(viewer, filters),
    enabled: options.enabled ?? true,
    networkMode: "always",
    retry: shouldRetryActivityRead,
    queryFn: ({ pageParam, signal }) => fetchActivityPage(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}
