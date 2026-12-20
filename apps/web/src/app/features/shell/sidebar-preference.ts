// Desktop sidebar collapse preference (TASK-038): one `localStorage` flag per
// browser, holding only "true" or "false" — never a name, email or role, so
// nothing private outlives sign-out in it.

export const SIDEBAR_EXPANDED_STORAGE_KEY = "dotteam.shell.sidebar-expanded";

/** `window.localStorage`, or `undefined` where reading it throws (blocked storage). */
export function sidebarPreferenceStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** The stored preference; expanded when nothing usable is stored or storage is unavailable. */
export function readSidebarExpanded(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(SIDEBAR_EXPANDED_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

/** Stores the preference; a storage that refuses the write (quota, privacy mode) is ignored. */
export function writeSidebarExpanded(
  storage: Pick<Storage, "setItem"> | undefined,
  expanded: boolean,
): void {
  try {
    storage?.setItem(SIDEBAR_EXPANDED_STORAGE_KEY, expanded ? "true" : "false");
  } catch {
    // The preference then lasts for this page only.
  }
}
