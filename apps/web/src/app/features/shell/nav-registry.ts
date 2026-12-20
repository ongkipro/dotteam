import type { OrgRole } from "@dotteam/shared";
import {
  Ellipsis,
  FolderKanban,
  House,
  Inbox,
  LayoutDashboard,
  ListChecks,
  Settings,
  type LucideIcon,
} from "lucide-react";

// Navigation registry of the `/app` shell (`ui.navigation`, TASK-038). Only
// enabled Batch 01 destinations are listed; a disabled module has no entry,
// so no surface can render it (DEC-018). Role gates are allow-lists: a role
// not named in `roles` (including an unknown one) never sees the item.

/** Where a registry item renders: the desktop sidebar / tablet rail, or the mobile More screen. */
export type ShellNavPlacement = "sidebar" | "more";

/**
 * How a destination decides it is current. `exact`: only that path (with or
 * without a trailing slash). `section`: that path and anything below it, on a
 * segment boundary (`/app/projects/x`, never `/app/projectsx`).
 */
export interface ShellNavMatch {
  kind: "exact" | "section";
  path: string;
}

export interface ShellNavItem {
  id: "overview" | "projects" | "settings";
  label: string;
  to: "/app" | "/app/projects" | "/app/settings/members";
  icon: LucideIcon;
  roles: readonly OrgRole[];
  placements: readonly ShellNavPlacement[];
  /** Every one of these marks the item current. */
  activeOn: readonly ShellNavMatch[];
}

export interface ShellTab {
  id: "home" | "work" | "projects" | "inbox" | "more";
  label: string;
  to: "/app" | "/app/work" | "/app/projects" | "/app/inbox" | "/app/more";
  icon: LucideIcon;
  activeOn: readonly ShellNavMatch[];
}

const EVERY_ROLE: readonly OrgRole[] = ["owner", "director", "cto", "staff"];

const SETTINGS_SECTION: ShellNavMatch = { kind: "section", path: "/app/settings" };

export const SHELL_NAV_ITEMS: readonly ShellNavItem[] = [
  {
    id: "overview",
    label: "Overview",
    to: "/app",
    icon: LayoutDashboard,
    roles: EVERY_ROLE,
    placements: ["sidebar"],
    activeOn: [{ kind: "exact", path: "/app" }],
  },
  {
    id: "projects",
    label: "Projects",
    to: "/app/projects",
    icon: FolderKanban,
    roles: EVERY_ROLE,
    placements: ["sidebar"],
    activeOn: [{ kind: "section", path: "/app/projects" }],
  },
  {
    id: "settings",
    label: "Settings",
    to: "/app/settings/members",
    icon: Settings,
    roles: ["owner"],
    placements: ["sidebar", "more"],
    activeOn: [SETTINGS_SECTION],
  },
];

/**
 * The five fixed mobile destinations (< 768 px), the same for every role
 * (docs/spec/03, docs/spec/09 Lane 2 row). More also stays current on the
 * Settings pages it leads to.
 */
export const SHELL_MOBILE_TABS: readonly ShellTab[] = [
  { id: "home", label: "Home", to: "/app", icon: House, activeOn: [{ kind: "exact", path: "/app" }] },
  { id: "work", label: "Work", to: "/app/work", icon: ListChecks, activeOn: [{ kind: "exact", path: "/app/work" }] },
  {
    id: "projects",
    label: "Projects",
    to: "/app/projects",
    icon: FolderKanban,
    activeOn: [{ kind: "section", path: "/app/projects" }],
  },
  { id: "inbox", label: "Inbox", to: "/app/inbox", icon: Inbox, activeOn: [{ kind: "exact", path: "/app/inbox" }] },
  {
    id: "more",
    label: "More",
    to: "/app/more",
    icon: Ellipsis,
    activeOn: [{ kind: "exact", path: "/app/more" }, SETTINGS_SECTION],
  },
];

/** Registry items `role` may use at `placement`, in registry order. */
export function shellNavItemsFor(role: OrgRole, placement: ShellNavPlacement): ShellNavItem[] {
  return SHELL_NAV_ITEMS.filter(
    (item) => item.roles.includes(role) && item.placements.includes(placement),
  );
}

function withoutTrailingSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

function matchesPath(match: ShellNavMatch, pathname: string): boolean {
  const current = withoutTrailingSlash(pathname);
  if (match.kind === "exact") {
    return current === match.path;
  }
  return current === match.path || current.startsWith(`${match.path}/`);
}

/** Whether a destination is the current one for `pathname`. */
export function isShellNavActive(activeOn: readonly ShellNavMatch[], pathname: string): boolean {
  return activeOn.some((match) => matchesPath(match, pathname));
}

const SECTION_TITLES: readonly { title: string; match: ShellNavMatch }[] = [
  { title: "Overview", match: { kind: "exact", path: "/app" } },
  { title: "Projects", match: { kind: "section", path: "/app/projects" } },
  { title: "Settings", match: SETTINGS_SECTION },
  { title: "Work", match: { kind: "exact", path: "/app/work" } },
  { title: "Inbox", match: { kind: "exact", path: "/app/inbox" } },
  { title: "More", match: { kind: "exact", path: "/app/more" } },
];

/** Header title of the section `pathname` belongs to; `null` for a path outside every section. */
export function shellSectionTitle(pathname: string): string | null {
  return SECTION_TITLES.find((section) => matchesPath(section.match, pathname))?.title ?? null;
}
