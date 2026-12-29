import type { ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import type { ShellFeature } from "./nav-registry";

// The items behind the project tab "More" (`ui.project-tabs`, TASK-202, DEC-018),
// each present only while its module is on. Free of React, for the unit tests.

export interface ProjectMoreItem {
  label: string;
  module: ModuleRegistryId;
  /** Path segment right after the project id; `null` for Documents, which leaves the project for Knowledge. */
  segment: "workflow" | "requests" | null;
}

export const PROJECT_MORE_ITEMS: readonly ProjectMoreItem[] = [
  { label: "Workflow", module: "workflows", segment: "workflow" },
  { label: "Requests", module: "requests", segment: "requests" },
  { label: "Documents", module: "knowledge", segment: null },
];

/** The items of the modules that are on, in order; without any the tab is not drawn. */
export function projectMoreItemsFor(features: ReadonlySet<ShellFeature>): readonly ProjectMoreItem[] {
  return PROJECT_MORE_ITEMS.filter((item) => features.has(item.module));
}

/** Whether the pages of a path segment belong to More. */
export function isProjectMoreSegment(segment: string): boolean {
  return PROJECT_MORE_ITEMS.some((item) => item.segment === segment);
}
