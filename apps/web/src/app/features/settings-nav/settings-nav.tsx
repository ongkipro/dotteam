import { Link, useRouterState } from "@tanstack/react-router";

// Settings sub-navigation (`ui.settings-nav`, TASK-052): the owner-only
// Members and Teams pages share one row of tabs under the shell. Each tab is a
// route link, not an ARIA tab: it changes the URL and the page's `<main>`, so
// the current one carries `aria-current="page"`. The shell's Settings item
// (TASK-038) stays current on both pages; this row names which one is open.

export interface SettingsSection {
  id: "members" | "teams";
  label: string;
  to: "/app/settings/members" | "/app/settings/teams";
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "members", label: "Members", to: "/app/settings/members" },
  { id: "teams", label: "Teams", to: "/app/settings/teams" },
];

function withoutTrailingSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

/**
 * The Members | Teams tab row. Render it as the first child of a settings
 * page's `<main>`, above the page heading.
 */
export function SettingsNav() {
  const pathname = useRouterState({ select: (state) => withoutTrailingSlash(state.location.pathname) });
  return (
    <nav aria-label="Settings sections" data-slot="settings-nav" className="border-b border-border">
      <ul className="-mb-px flex gap-4">
        {SETTINGS_SECTIONS.map((section) => {
          const current = pathname === section.to;
          return (
            <li key={section.id}>
              <Link
                to={section.to}
                activeOptions={{ exact: true, includeSearch: false }}
                aria-current={current ? "page" : undefined}
                data-active={current}
                className="flex h-11 items-center border-b-2 border-transparent px-1 text-base font-medium text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[active=true]:border-brand data-[active=true]:text-foreground md:h-10 md:text-sm"
              >
                {section.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
