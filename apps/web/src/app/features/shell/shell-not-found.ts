import { createContext, useContext, useLayoutEffect } from "react";

/**
 * Counts the not-found states rendered inside the `/app` shell (TASK-055).
 * The header title follows the rendered page: while any page shows a
 * not-found state, the shell shows no section title, so a refused or missing
 * page is never labelled "Settings" or "Projects".
 */
export const ShellNotFoundContext = createContext<((change: 1 | -1) => void) | null>(null);

/**
 * Marks the calling page as a not-found state for as long as it is mounted.
 * A layout effect, so the header drops its title before the first paint.
 */
export function useShellNotFound(): void {
  const report = useContext(ShellNotFoundContext);
  useLayoutEffect(() => {
    if (report === null) return undefined;
    report(1);
    return () => report(-1);
  }, [report]);
}
