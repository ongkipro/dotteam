import { Link } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import type { MeResponse } from "../session/session-query";
import { Shortcuts } from "./shortcuts";
import type { ShellTier } from "./use-shell-tier";

/**
 * 64 px shell header: the sidebar collapse control (desktop only; the tablet
 * rail is fixed) or the monogram (mobile, where the sidebar is absent), the
 * current section's title, the button of the command palette (TASK-120) and a
 * link to the Search page (B03-L2-14). No search field and no notifications
 * (DEC-018: disabled modules are omitted).
 */
export function ShellHeader({
  tier,
  title,
  me,
  contentId,
}: {
  tier: ShellTier;
  title: string | null;
  me: MeResponse;
  contentId: string;
}) {
  return (
    <header className="sticky top-0 z-10 flex h-16 shrink-0 items-center gap-3 border-b border-border bg-background px-4 md:px-6">
      {tier === "sidebar" ? <SidebarToggle /> : null}
      {tier === "tabs" ? (
        <img src="/brand/dotteam-monogram.svg" alt="dotteam." width={24} height={24} />
      ) : null}
      {title ? (
        <p data-slot="shell-title" className="truncate text-base font-semibold text-foreground">
          {title}
        </p>
      ) : null}
      <div className="ms-auto flex shrink-0 items-center gap-1">
        <Shortcuts me={me} contentId={contentId} />
        <Link
          to="/app/search"
          activeOptions={{ exact: true, includeSearch: false }}
          activeProps={{ "aria-current": "page" }}
          data-slot="shell-search-link"
          className="inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium text-text-secondary outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:h-9"
        >
          <Search aria-hidden="true" className="size-4" />
          Search
        </Link>
      </div>
    </header>
  );
}

function SidebarToggle() {
  const { open } = useSidebar();
  return (
    <SidebarTrigger
      aria-label={open ? "Collapse sidebar" : "Expand sidebar"}
      aria-expanded={open}
      className="-ms-2 size-9 focus-visible:ring-2 focus-visible:ring-ring"
    />
  );
}
