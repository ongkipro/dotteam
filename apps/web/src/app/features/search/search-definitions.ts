import { PROJECT_LIFECYCLE_LABELS, TASK_STATUS_LABELS } from "@dotteam/shared";
import { normalizeName } from "@dotteam/shared/contracts/common";
import { PROJECT_ID_MAX_LENGTH } from "@dotteam/shared/contracts/projects";
import {
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_QUERY_MIN_LENGTH,
  SEARCH_QUERY_RAW_MAX_LENGTH,
  SEARCH_TYPES,
  type SearchCounts,
  type SearchItem,
  type SearchRequest,
  type SearchType,
} from "@dotteam/shared/contracts/search";
import { handoverStatusLabel } from "@/components/coordination/logic/handover";
import { milestoneStatusLabel } from "@/components/coordination/logic/milestone";
import { z } from "zod";

// Global search state and display rules (`ui.search`, TASK-090, AC-01,
// AC-14, `B03-L2-12`). The URL is the only search state (query, tab, team,
// project, Include closed), so a search survives refresh, Back and a shared
// link. The server scopes every hit and count to what the viewer sees; the
// screen shows exactly its items and counts, never a guess.

/**
 * Tabs of the page. Messages (TASK-192) has a request and a count of its own
 * and is no member of `SEARCH_TYPES`; without `messageSearch` the page treats
 * it as All.
 */
export const SEARCH_PAGE_TYPES = [...SEARCH_TYPES, "message"] as const;
export type SearchPageType = (typeof SEARCH_PAGE_TYPES)[number];

const identifierSchema = z.string().min(1).max(PROJECT_ID_MAX_LENGTH);

/** `/app/search` URL search; an invalid value falls back to "not set". */
export const searchPageSearchSchema = z.object({
  q: z.string().max(SEARCH_QUERY_RAW_MAX_LENGTH).optional().catch(undefined),
  type: z.enum(SEARCH_PAGE_TYPES).optional().catch(undefined),
  teamId: identifierSchema.optional().catch(undefined),
  projectId: identifierSchema.optional().catch(undefined),
  includeClosed: z.boolean().optional().catch(undefined),
});
export type SearchPageSearch = z.infer<typeof searchPageSearchSchema>;

/** Drops unset values, so the URL only carries what is set (`includeClosed` only when on). */
export function canonicalSearchPage(search: SearchPageSearch): SearchPageSearch {
  return {
    ...(search.q !== undefined && search.q !== "" ? { q: search.q } : {}),
    ...(search.type !== undefined && search.type !== "all" ? { type: search.type } : {}),
    ...(search.teamId ? { teamId: search.teamId } : {}),
    ...(search.projectId ? { projectId: search.projectId } : {}),
    ...(search.includeClosed === true ? { includeClosed: true } : {}),
  };
}

/** Whether the query is long enough to send (the server's own normalization). */
export function isSearchableQuery(q: string | undefined): boolean {
  const length = normalizeName(q ?? "").length;
  return length >= SEARCH_QUERY_MIN_LENGTH && length <= SEARCH_QUERY_MAX_LENGTH;
}

/** The API request of a URL search (the query trimmed; the server normalizes it again). Beside Messages it is All, for the counts. */
export function searchRequestOf(search: SearchPageSearch): SearchRequest {
  return {
    q: (search.q ?? "").trim(),
    type: search.type === undefined || search.type === "message" ? "all" : search.type,
    ...(search.teamId ? { teamId: search.teamId } : {}),
    ...(search.projectId ? { projectId: search.projectId } : {}),
    includeClosed: search.includeClosed === true,
  };
}

/** Tab labels in tab order (`SEARCH_PAGE_TYPES`). */
export const SEARCH_TAB_LABELS: Readonly<Record<SearchPageType, string>> = {
  all: "All",
  project: "Projects",
  task: "Tasks",
  milestone: "Milestones",
  update: "Updates",
  handover: "Handovers",
  message: "Messages",
};

export const SEARCH_KIND_LABELS: Readonly<Record<SearchItem["kind"], string>> = {
  project: "Project",
  task: "Task",
  milestone: "Milestone",
  update: "Update",
  handover: "Handover",
};

/** The count a tab shows. */
export function tabCount(counts: SearchCounts, type: SearchType): number {
  return counts[type];
}

/** The result's status in words. */
export function searchStatusText(item: SearchItem): string {
  switch (item.kind) {
    case "project":
      return PROJECT_LIFECYCLE_LABELS[item.status];
    case "task":
      return TASK_STATUS_LABELS[item.status];
    case "milestone":
      return milestoneStatusLabel(item.status);
    case "update":
      return "Posted";
    case "handover":
      return handoverStatusLabel(item.status);
  }
}

/** Where a result opens (a deep link the viewer's own access decides again). */
export type SearchResultLink =
  | { to: "/app/projects/$projectId"; params: { projectId: string } }
  | { to: "/app/tasks/$taskId"; params: { taskId: string } }
  | { to: "/app/projects/$projectId/timeline"; params: { projectId: string } }
  | { to: "/app/projects/$projectId/updates"; params: { projectId: string } }
  | { to: "/app/projects/$projectId/handovers"; params: { projectId: string }; search: { handover: string } };

export function searchResultLink(item: SearchItem): SearchResultLink {
  switch (item.kind) {
    case "project":
      return { to: "/app/projects/$projectId", params: { projectId: item.id } };
    case "task":
      return { to: "/app/tasks/$taskId", params: { taskId: item.id } };
    case "milestone":
      return { to: "/app/projects/$projectId/timeline", params: { projectId: item.project.id } };
    case "update":
      return { to: "/app/projects/$projectId/updates", params: { projectId: item.project.id } };
    case "handover":
      return {
        to: "/app/projects/$projectId/handovers",
        params: { projectId: item.project.id },
        search: { handover: item.id },
      };
  }
}
