import { Link } from "@tanstack/react-router";
import { InboxUnreadCount, useUnreadCountDescription } from "./inbox-unread-count";
import { isShellNavActive, SHELL_MOBILE_TABS, type ShellTab } from "./nav-registry";

/** Height of the tab row; the safe-area inset is added below it. */
export const MOBILE_TAB_BAR_HEIGHT = "3.5rem";
const SAFE_AREA_BOTTOM = "env(safe-area-inset-bottom)";

/** Bottom padding that keeps page content (and focus) clear of the fixed tab bar. */
export const MOBILE_TAB_BAR_CLEARANCE = `calc(${MOBILE_TAB_BAR_HEIGHT} + 1px + ${SAFE_AREA_BOTTOM})`;

/**
 * One tab. `unreadCount` (the Inbox tab only) shows as text beside the icon,
 * outside the link, whose description it is.
 */
function MobileTab({ tab, active, unreadCount }: { tab: ShellTab; active: boolean; unreadCount: number }) {
  const Icon = tab.icon;
  const { descriptionId, describedBy } = useUnreadCountDescription(unreadCount);
  return (
    <li className="relative">
      <Link
        to={tab.to}
        activeOptions={{ exact: true, includeSearch: false }}
        aria-current={active ? "page" : undefined}
        aria-describedby={describedBy}
        data-active={active}
        style={{ height: MOBILE_TAB_BAR_HEIGHT }}
        className="relative flex min-w-11 flex-col items-center justify-center gap-1 text-xs font-medium whitespace-nowrap text-text-secondary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[active=true]:text-brand before:absolute before:inset-x-4 before:top-0 before:h-0.5 before:rounded-full before:bg-brand before:opacity-0 data-[active=true]:before:opacity-100"
      >
        <Icon aria-hidden="true" className="size-5" />
        <span>{tab.label}</span>
      </Link>
      <InboxUnreadCount
        count={unreadCount}
        descriptionId={descriptionId}
        className="absolute start-[calc(50%+0.875rem)] top-1.5 leading-4"
      />
    </li>
  );
}

/**
 * Mobile navigation (< 768 px): the five fixed labelled destinations, each at
 * least 44 x 44 px, above the bottom safe-area inset.
 */
export function MobileTabBar({ pathname, inboxUnreadCount }: { pathname: string; inboxUnreadCount: number }) {
  return (
    <nav
      aria-label="Primary"
      data-slot="mobile-tab-bar"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background"
      style={{ paddingBottom: SAFE_AREA_BOTTOM }}
    >
      <ul className="grid grid-cols-5">
        {SHELL_MOBILE_TABS.map((tab) => (
          <MobileTab
            key={tab.id}
            tab={tab}
            active={isShellNavActive(tab.activeOn, pathname)}
            unreadCount={tab.id === "inbox" ? inboxUnreadCount : 0}
          />
        ))}
      </ul>
    </nav>
  );
}
