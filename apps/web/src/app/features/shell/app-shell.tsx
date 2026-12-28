import { useRouterState } from "@tanstack/react-router";
import { useCallback, useState, type ReactNode } from "react";
import { SkipLink } from "@/components/layout/skip-link";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import type { MeResponse } from "../session/session-query";
import { AppSidebar } from "./app-sidebar";
import { useShellInboxUnreadCount } from "./inbox-unread-count";
import { MOBILE_TAB_BAR_CLEARANCE, MobileTabBar } from "./mobile-tab-bar";
import { shellSectionTitle } from "./nav-registry";
import { ShellHeader } from "./shell-header";
import { ShellNotFoundContext } from "./shell-not-found";
import {
  readSidebarExpanded,
  sidebarPreferenceStorage,
  writeSidebarExpanded,
} from "./sidebar-preference";
import { useShellTier } from "./use-shell-tier";

/** `id` of the content region the skip link focuses. */
export const SHELL_CONTENT_ID = "app-content";

/**
 * Responsive three-tier `/app` shell (`ui.shell`, TASK-038): sidebar at
 * >= 1024 px (expanded or collapsed, kept in `localStorage`), fixed 48 px
 * rail at 768–1023 px, five bottom tabs below 768 px. The routed page renders
 * inside the content region and owns the page's single `<main>`.
 */
export function AppShell({ me, children }: { me: MeResponse; children: ReactNode }) {
  const tier = useShellTier();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const inboxUnreadCount = useShellInboxUnreadCount();
  const [expanded, setExpanded] = useState(() => readSidebarExpanded(sidebarPreferenceStorage()));
  const [notFoundPages, setNotFoundPages] = useState(0);
  const reportNotFound = useCallback((change: 1 | -1) => setNotFoundPages((count) => count + change), []);

  // The rail never expands, so neither its tier nor the keyboard shortcut of
  // the sidebar primitive may change the stored desktop preference.
  function changeExpanded(next: boolean) {
    if (tier !== "sidebar") return;
    setExpanded(next);
    writeSidebarExpanded(sidebarPreferenceStorage(), next);
  }

  return (
    <SidebarProvider open={tier === "sidebar" && expanded} onOpenChange={changeExpanded}>
      <SkipLink targetId={SHELL_CONTENT_ID}>Skip to content</SkipLink>
      {tier === "tabs" ? null : <AppSidebar me={me} pathname={pathname} inboxUnreadCount={inboxUnreadCount} />}
      <SidebarInset>
        <ShellHeader
          tier={tier}
          title={notFoundPages > 0 ? null : shellSectionTitle(pathname)}
          me={me}
          contentId={SHELL_CONTENT_ID}
        />
        <div
          id={SHELL_CONTENT_ID}
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col outline-none"
          style={tier === "tabs" ? { paddingBottom: MOBILE_TAB_BAR_CLEARANCE } : undefined}
        >
          <ShellNotFoundContext value={reportNotFound}>{children}</ShellNotFoundContext>
        </div>
        {tier === "tabs" ? <MobileTabBar pathname={pathname} inboxUnreadCount={inboxUnreadCount} /> : null}
      </SidebarInset>
    </SidebarProvider>
  );
}
