// `/app/updates` search (`ui.project-updates`, TASK-093, `B03-L2-14`): the
// tab lives in the URL (`?tab=summary`, else Project updates), so Back from an
// opened update or project returns to the same tab.

export const UPDATES_ROLLUP_TABS = ["updates", "summary"] as const;
export type UpdatesRollupTab = (typeof UPDATES_ROLLUP_TABS)[number];

export const UPDATES_ROLLUP_TAB_LABELS: Readonly<Record<UpdatesRollupTab, string>> = {
  updates: "Project updates",
  summary: "Weekly summary",
};

/** `tab` is `summary` or absent (Project updates). */
export interface UpdatesRollupSearch {
  tab?: "summary";
}

/** Any value but `summary` falls back to the default Project updates tab, without an error. */
export function validateUpdatesRollupSearch(search: Record<string, unknown>): UpdatesRollupSearch {
  return search.tab === "summary" ? { tab: "summary" } : {};
}

/**
 * The router keeps unvalidated keys next to the validated ones, so a raw
 * `?tab=bogus` can still reach the route: only `summary` selects the summary.
 */
export function updatesRollupTabOf(search: UpdatesRollupSearch): UpdatesRollupTab {
  return search.tab === "summary" ? "summary" : "updates";
}
