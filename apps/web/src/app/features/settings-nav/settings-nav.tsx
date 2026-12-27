import { Link, useRouterState } from "@tanstack/react-router";
import { useShellMe } from "../shell/use-shell-me";
import {
  firstSettingsPathFor,
  SETTINGS_SECTIONS,
  settingsSectionsFor,
  type SettingsSection,
} from "./settings-sections";

// Settings sub-navigation (`ui.settings-nav`, TASK-052, TASK-130, TASK-131):
// Members and Teams are owner-only; Integrations and Activity are open to
// owner, Director and CTO. Each tab is a route link, not an ARIA tab: it
// changes the URL and the page's `<main>`, so the current one carries
// `aria-current="page"`. The shell's Settings item (TASK-038) stays current on
// all four pages; this row names which one is open.

export { firstSettingsPathFor, SETTINGS_SECTIONS, settingsSectionsFor, type SettingsSection };

function withoutTrailingSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

/**
 * Role-scoped settings tab row. Render it as the first child of a settings
 * page's `<main>`, above the page heading.
 */
export function SettingsNav() {
  const me = useShellMe();
  const pathname = useRouterState({ select: (state) => withoutTrailingSlash(state.location.pathname) });
  const sections = settingsSectionsFor(me.membership.role);
  if (sections.length === 0) return null;
  return (
    <nav aria-label="Settings sections" data-slot="settings-nav" className="border-b border-border">
      <ul className="-mb-px flex flex-wrap gap-x-3 gap-y-1 md:flex-nowrap md:gap-x-4">
        {sections.map((section) => {
          const current = pathname === section.to;
          return (
            <li key={section.id}>
              <Link
                to={section.to}
                activeOptions={{ exact: true, includeSearch: false }}
                aria-current={current ? "page" : undefined}
                data-active={current}
                className="flex h-11 items-center border-b-2 border-transparent px-1 text-base font-medium whitespace-nowrap text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[active=true]:border-brand data-[active=true]:text-foreground md:h-10 md:text-sm"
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
