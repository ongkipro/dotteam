import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import type { ShellTier } from "./use-shell-tier";

/**
 * 64 px shell header: the sidebar collapse control (desktop only; the tablet
 * rail is fixed) or the monogram (mobile, where the sidebar is absent), and
 * the current section's title. No search, notifications or command palette
 * (DEC-018: disabled modules are omitted).
 */
export function ShellHeader({ tier, title }: { tier: ShellTier; title: string | null }) {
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
