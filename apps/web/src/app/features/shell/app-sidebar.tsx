import { Link } from "@tanstack/react-router";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import type { MeResponse } from "../session/session-query";
import { AccountMenu } from "./account-menu";
import { InboxUnreadCount, unreadCountDescription, useUnreadCountDescription } from "./inbox-unread-count";
import { isShellNavActive, shellNavItemsFor, type ShellNavItem } from "./nav-registry";
import { useShellFeatures } from "./use-shell-features";

// Navigation row (docs/spec/03 component table): text-secondary on the
// `#F8FAFC` sidebar, hover surface, current item brand on soft indigo plus a
// start-edge marker and `aria-current="page"`.
const NAV_ROW_CLASS =
  "relative h-9 hover:bg-muted hover:text-foreground active:bg-muted active:text-foreground data-[active=true]:bg-soft-indigo data-[active=true]:font-medium data-[active=true]:text-brand before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-brand before:opacity-0 data-[active=true]:before:opacity-100";

/**
 * One registry row. `unreadCount` (the Inbox row only) shows as text at the
 * row's end on the expanded sidebar and joins the tooltip of the collapsed
 * sidebar and rail; it stays outside the link, whose description it is.
 * The open tooltip also describes the link (Radix adds its id to
 * `aria-describedby`), so its accessible copy is the label alone: "N unread"
 * is announced once, from the link's own description (TASK-077).
 */
function SidebarNavLink({
  item,
  active,
  unreadCount = 0,
}: {
  item: ShellNavItem;
  active: boolean;
  unreadCount?: number;
}) {
  const Icon = item.icon;
  const { descriptionId, describedBy } = useUnreadCountDescription(unreadCount);
  const tooltip =
    unreadCount > 0
      ? { children: `${item.label}, ${unreadCountDescription(unreadCount)}`, "aria-label": item.label }
      : item.label;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={tooltip} className={NAV_ROW_CLASS}>
        <Link
          to={item.to}
          activeOptions={{ exact: true, includeSearch: false }}
          aria-current={active ? "page" : undefined}
          aria-describedby={describedBy}
        >
          <Icon aria-hidden="true" />
          <span>{item.label}</span>
        </Link>
      </SidebarMenuButton>
      <InboxUnreadCount
        count={unreadCount}
        descriptionId={descriptionId}
        className="absolute inset-e-2 top-2 flex h-5 min-w-5 items-center justify-center group-data-[collapsible=icon]:hidden"
      />
    </SidebarMenuItem>
  );
}

/**
 * Desktop sidebar (256 px, collapsible to 48 px) and tablet rail (48 px): the
 * registry items the member's role may use, and the account menu in the
 * footer. The collapsed width comes from the sidebar primitive's icon mode,
 * which also turns each row's label into a tooltip.
 */
export function AppSidebar({
  me,
  pathname,
  inboxUnreadCount,
}: {
  me: MeResponse;
  pathname: string;
  inboxUnreadCount: number;
}) {
  const items = shellNavItemsFor(me.membership.role, "sidebar", useShellFeatures());
  return (
    <Sidebar collapsible="icon" className="[&>[data-slot=sidebar-inner]]:bg-surface">
      <SidebarHeader className="h-16 justify-center border-b border-border px-4 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-2">
        <img
          src="/brand/dotteam-wordmark.svg"
          alt="dotteam."
          width={106}
          height={24}
          className="group-data-[collapsible=icon]:hidden"
        />
        <img
          src="/brand/dotteam-monogram.svg"
          alt="dotteam."
          width={24}
          height={24}
          className="hidden group-data-[collapsible=icon]:block"
        />
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Primary">
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {items.map((item) => (
                  <SidebarNavLink
                    key={item.id}
                    item={item}
                    active={isShellNavActive(item.activeOn, pathname)}
                    unreadCount={item.id === "inbox" ? inboxUnreadCount : 0}
                  />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </nav>
      </SidebarContent>
      <SidebarFooter className="border-t border-border">
        <AccountMenu me={me} />
      </SidebarFooter>
    </Sidebar>
  );
}
