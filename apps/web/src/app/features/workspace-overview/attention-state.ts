import { useState } from "react";
import { useConversationCapabilities } from "../../api/conversations";

// What a read of an attention section holds (`ui.attention`, TASK-118,
// AC-27), the same on Overview, My Work, Team Workspace and Inbox: a value
// that is not known is never shown as none.

/** The part of a TanStack Query result that says how far a read came. */
export interface AttentionRead {
  data: unknown;
  isError: boolean;
  /** `paused`: the browser is offline, so nothing was asked. */
  fetchStatus: "fetching" | "paused" | "idle";
  /** An answer or a final failure since the screen opened, not an attempt that is tried again. */
  isFetchedAfterMount: boolean;
}

export type AttentionState = "loading" | "error" | "empty" | "ready" | "stale";

/** The last read failed or could not start; what shows, if anything, is older. */
export function readFailed(read: Pick<AttentionRead, "isError" | "fetchStatus">): boolean {
  return read.isError || read.fetchStatus === "paused";
}

/**
 * Nothing was ever read. A first read that failed stays failed while it is
 * tried again: only the settled result says so, the status goes back to pending.
 */
export function neverRead(read: AttentionRead): boolean {
  return read.data === undefined && (readFailed(read) || read.isFetchedAfterMount);
}

export function attentionState(read: AttentionRead, count: number): AttentionState {
  if (read.data === undefined) return neverRead(read) ? "error" : "loading";
  if (readFailed(read)) return "stale";
  return count === 0 ? "empty" : "ready";
}

/**
 * The read without what an earlier visit left: private content shows only
 * once a read of this visit brought it, since access may have ended. A failure
 * counts as fetched after mount too, so the time of the data decides.
 */
export function useOwnRead<Data>(
  query: Omit<AttentionRead, "data"> & { data: Data | undefined; dataUpdatedAt: number },
): AttentionRead & { data: Data | undefined } {
  const [openedAt] = useState(() => Date.now());
  const { data, dataUpdatedAt, isError, fetchStatus, isFetchedAfterMount } = query;
  return { data: dataUpdatedAt >= openedAt ? data : undefined, isError, fetchStatus, isFetchedAfterMount };
}

/**
 * Whether a Messages feature is on (`HM-R5`): not before the server said so.
 * Its last answer holds when a later question fails, so a section that shows
 * stays and reports its own failure.
 */
export function useMessagesFeature(feature: "rooms" | "saves"): boolean {
  return useConversationCapabilities().data?.[feature] === true;
}

/**
 * A section that could not be read, in the warning text of the stale line, so
 * a failure never reads like an empty list (`DataState` keeps its title first).
 */
export const FAILED_STATE_CLASS = "py-0 [&>p:first-child]:text-warning-text";

/** A busy `aria-disabled` button looks muted like a `disabled` one, and keeps the focus. */
export const BUSY_BUTTON_CLASS = "aria-disabled:cursor-not-allowed aria-disabled:bg-muted aria-disabled:text-muted-foreground";

/** Whether it is still open which Messages features are on, so a section may yet come. */
export function useFeaturesPending(): boolean {
  const capabilities = useConversationCapabilities();
  return capabilities.data === undefined && !neverRead(capabilities);
}
