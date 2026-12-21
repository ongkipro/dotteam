import { useId } from "react";
import { useInboxUnreadCount } from "../../api/inbox";
import { cn } from "@/lib/utils";

// Inbox unread count of the shell (`ui.shell`, TASK-070, DEC-032 (6)): plain
// text beside the Inbox nav item and the Inbox tab, hidden at 0; no bell, no
// colored badge, no toast. The count comes from the Worker, which counts only
// items the caller can see now, so a count never survives access loss.

/** Foreground polling interval; TanStack Query pauses it while the page is hidden and refetches on focus. */
export const INBOX_UNREAD_POLL_MS = 30_000;

/** Counts above this show as `99+`. */
const UNREAD_DISPLAY_MAX = 99;

/** The caller's unread inbox count; 0 (hidden) until the first answer arrives. */
export function useShellInboxUnreadCount(): number {
  return useInboxUnreadCount({ refetchInterval: INBOX_UNREAD_POLL_MS }).data ?? 0;
}

/** Visible count text: `7`, or `99+` above 99. */
export function unreadCountText(count: number): string {
  return count > UNREAD_DISPLAY_MAX ? `${UNREAD_DISPLAY_MAX}+` : String(count);
}

/** Accessible description of the Inbox destination: `7 unread`. */
export function unreadCountDescription(count: number): string {
  return `${count} unread`;
}

/**
 * The count beside an Inbox destination. The visible digits are
 * `aria-hidden`; the destination link names this element's `descriptionId`
 * in `aria-describedby`, so its accessible name stays "Inbox" and the count
 * is announced as its description. Renders nothing at 0.
 */
export function InboxUnreadCount({
  count,
  descriptionId,
  className,
}: {
  count: number;
  descriptionId: string;
  className?: string;
}) {
  if (count <= 0) {
    return null;
  }
  return (
    <>
      <span
        aria-hidden="true"
        data-slot="inbox-unread-count"
        className={cn("pointer-events-none text-xs font-semibold text-foreground tabular-nums select-none", className)}
      >
        {unreadCountText(count)}
      </span>
      <span id={descriptionId} hidden>
        {unreadCountDescription(count)}
      </span>
    </>
  );
}

/** A stable id for the description, and the `aria-describedby` value to pass while the count shows. */
export function useUnreadCountDescription(count: number): { descriptionId: string; describedBy: string | undefined } {
  const descriptionId = useId();
  return { descriptionId, describedBy: count > 0 ? descriptionId : undefined };
}
