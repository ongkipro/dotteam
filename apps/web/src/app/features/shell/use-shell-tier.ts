import { useSyncExternalStore } from "react";

/**
 * Navigation tier of the `/app` shell (TASK-038, `design/admin-contract.json`):
 * - `sidebar` (>= 1024 px): 256 px sidebar, collapsible to 48 px;
 * - `rail` (768–1023 px): fixed 48 px icon rail with tooltip labels;
 * - `tabs` (< 768 px): five labelled bottom tabs, no sidebar.
 * The 768 px edge is the `useIsMobile` breakpoint the sidebar primitive uses.
 */
export type ShellTier = "sidebar" | "rail" | "tabs";

const SIDEBAR_QUERY = "(min-width: 1024px)";
const RAIL_QUERY = "(min-width: 768px)";

function currentTier(): ShellTier {
  if (window.matchMedia(SIDEBAR_QUERY).matches) return "sidebar";
  if (window.matchMedia(RAIL_QUERY).matches) return "rail";
  return "tabs";
}

function subscribe(onChange: () => void): () => void {
  const queries = [window.matchMedia(SIDEBAR_QUERY), window.matchMedia(RAIL_QUERY)];
  for (const query of queries) query.addEventListener("change", onChange);
  return () => {
    for (const query of queries) query.removeEventListener("change", onChange);
  };
}

export function useShellTier(): ShellTier {
  return useSyncExternalStore(subscribe, currentTier, () => "sidebar");
}
