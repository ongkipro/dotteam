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
import { isShellNavActive, shellNavItemsFor, type ShellNavItem } from "./nav-registry";

// Navigation row (docs/spec/03 component table): text-secondary on the
// `#F8FAFC` sidebar, hover surface, current item brand on soft indigo plus a
// start-edge marker and `aria-current="page"`.
const NAV_ROW_CLASS =
  "relative h-9 hover:bg-muted hover:text-foreground active:bg-muted active:text-foreground data-[active=true]:bg-soft-indigo data-[active=true]:font-medium data-[active=true]:text-brand before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-brand before:opacity-0 data-[active=true]:before:opacity-100";

function SidebarNavLink({ item, active }: { item: ShellNavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={item.label} className={NAV_ROW_CLASS}>
        <Link
          to={item.to}
          activeOptions={{ exact: true, includeSearch: false }}
          aria-current={active ? "page" : undefined}
        >
          <Icon aria-hidden="true" />
          <span>{item.label}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * Desktop sidebar (256 px, collapsible to 48 px) and tablet rail (48 px): the
 * registry items the member's role may use, and the account menu in the
 * footer. The collapsed width comes from the sidebar primitive's icon mode,
 * which also turns each row's label into a tooltip.
 */
export function AppSidebar({ me, pathname }: { me: MeResponse; pathname: string }) {
  const items = shellNavItemsFor(me.membership.role, "sidebar");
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
