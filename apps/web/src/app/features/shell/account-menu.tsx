import { ROLE_LABELS, type OrgRole } from "@dotteam/shared";
import { ChevronsUpDown } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import type { MeResponse } from "../session/session-query";
import { SignOutButton } from "../session/sign-out-button";

/** Up to two initials of a display name, for the avatar fallback. */
export function initialsOf(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
  return initials || "?";
}

/**
 * The role as the account surfaces (this menu, mobile More) show it: the
 * shared `ROLE_LABELS` spelling with a capital first letter, so the
 * lowercase owner label reads capitalized like every other role.
 * `ROLE_LABELS` itself stays unchanged for the sentences that use it.
 */
export function accountRoleLabel(role: OrgRole): string {
  const label = ROLE_LABELS[role];
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Sidebar-footer account menu (desktop sidebar and tablet rail): a popover
 * with the signed-in member's name, email and role and the TASK-037
 * `SignOutButton`, which signs out, leaves `/app` and clears the query cache.
 * Radix moves focus into the popover, closes it on Escape and returns focus
 * to the trigger.
 */
export function AccountMenu({ me }: { me: MeResponse }) {
  const { name, email } = me.user;
  const role = accountRoleLabel(me.membership.role);
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Popover>
          <PopoverTrigger asChild>
            <SidebarMenuButton
              size="lg"
              tooltip="Account"
              className="hover:bg-muted data-[state=open]:bg-muted data-[state=open]:hover:bg-muted"
            >
              <Avatar aria-hidden="true" className="size-8">
                <AvatarFallback className="text-xs font-medium text-foreground">
                  {initialsOf(name)}
                </AvatarFallback>
              </Avatar>
              <span className="grid min-w-0 flex-1 leading-tight">
                <span className="truncate font-medium text-foreground">
                  <span className="sr-only">Account menu, signed in as </span>
                  {name}
                </span>
                <span className="truncate text-xs text-text-secondary">{role}</span>
              </span>
              <ChevronsUpDown aria-hidden="true" className="ms-auto" />
            </SidebarMenuButton>
          </PopoverTrigger>
          <PopoverContent side="right" align="end" sideOffset={8} aria-label="Account" className="w-64 p-3">
            <div className="grid gap-0.5">
              <p className="truncate text-sm font-medium text-foreground">{name}</p>
              <p className="truncate text-sm text-text-secondary">{email}</p>
              <p className="text-xs text-text-secondary">Role: {role}</p>
            </div>
            <Separator className="my-3" />
            <div className="[&>button]:w-full">
              <SignOutButton />
            </div>
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
