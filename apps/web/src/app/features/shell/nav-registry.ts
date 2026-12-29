import type { OrgRole } from "@dotteam/shared";
import type { ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import {
  BookOpen,
  Building2,
  CalendarDays,
  Ellipsis,
  FolderKanban,
  House,
  Inbox,
  LayoutDashboard,
  ListChecks,
  MessageSquarePlus,
  MessagesSquare,
  Newspaper,
  Search,
  Settings,
  UsersRound,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { firstSettingsPathFor } from "../settings-nav/settings-sections";

// Navigation registry of the `/app` shell (`ui.navigation`, TASK-038,
// TASK-055, TASK-077). Only enabled destinations are listed, in the
// docs/spec/04 shell order (Overview, My Work, Inbox, Projects, Updates,
// Calendar, Teams, …, Settings) with Search before Settings (B03-L2-14); a
// disabled module has no entry, so no surface can render it (DEC-018). Role
// gates are allow-lists: a role not named in `roles` (including an unknown
// one) never sees the item. An item with a `feature` also needs that server
// flag (TASK-114): the list itself stays static and hides it by default. The
// optional modules (TASK-202) are such features, in the labelled groups
// Operations and Resources between Teams and Search.

/** What a destination depends on: `rooms` of `GET /api/v1/conversations/capabilities`, or a module of `GET /api/v1/modules`. */
export type ShellFeature = "rooms" | ModuleRegistryId;

/** Where a registry item renders: the desktop sidebar / tablet rail, or the mobile More screen. */
export type ShellNavPlacement = "sidebar" | "more";

/** The sections of the navigation in order; one with a label holds optional modules only. */
const SHELL_NAV_SECTIONS = [
  { id: "daily", label: null },
  { id: "operations", label: "Operations" },
  { id: "resources", label: "Resources" },
  { id: "tools", label: null },
] as const;

export type ShellNavSectionId = (typeof SHELL_NAV_SECTIONS)[number]["id"];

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
  id:
    | "overview"
    | "work"
    | "inbox"
    | "messages"
    | "projects"
    | "updates"
    | "calendar"
    | "teams"
    | ModuleRegistryId
    | "search"
    | "settings";
  label: string;
  to:
    | "/app"
    | "/app/work"
    | "/app/inbox"
    | "/app/messages"
    | "/app/projects"
    | "/app/updates"
    | "/app/calendar"
    | "/app/teams"
    | "/app/workflows"
    | "/app/requests"
    | "/app/clients"
    | "/app/knowledge"
    | "/app/search"
    | "/app/settings/members"
    | "/app/settings/integrations";
  icon: LucideIcon;
  roles: readonly OrgRole[];
  /** Shown only while this feature is on; absent for a destination that is always enabled. */
  feature?: ShellFeature;
  section: ShellNavSectionId;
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
const LEADERS: readonly OrgRole[] = ["owner", "director", "cto"];

const SETTINGS_SECTION: ShellNavMatch = { kind: "section", path: "/app/settings" };
const WORK_PAGE: ShellNavMatch = { kind: "exact", path: "/app/work" };
const INBOX_PAGE: ShellNavMatch = { kind: "exact", path: "/app/inbox" };
const MESSAGES_SECTION: ShellNavMatch = { kind: "section", path: "/app/messages" };
const UPDATES_PAGE: ShellNavMatch = { kind: "exact", path: "/app/updates" };
const CALENDAR_PAGE: ShellNavMatch = { kind: "exact", path: "/app/calendar" };
const TEAMS_SECTION: ShellNavMatch = { kind: "section", path: "/app/teams" };
const WORKFLOWS_SECTION: ShellNavMatch = { kind: "section", path: "/app/workflows" };
const REQUESTS_SECTION: ShellNavMatch = { kind: "section", path: "/app/requests" };
const CLIENTS_SECTION: ShellNavMatch = { kind: "section", path: "/app/clients" };
const KNOWLEDGE_SECTION: ShellNavMatch = { kind: "section", path: "/app/knowledge" };
const SEARCH_PAGE: ShellNavMatch = { kind: "exact", path: "/app/search" };

export const SHELL_NAV_ITEMS: readonly ShellNavItem[] = [
  {
    id: "overview",
    label: "Overview",
    to: "/app",
    icon: LayoutDashboard,
    roles: EVERY_ROLE,
    section: "daily",
    placements: ["sidebar"],
    activeOn: [{ kind: "exact", path: "/app" }],
  },
  {
    id: "work",
    label: "My Work",
    to: "/app/work",
    icon: ListChecks,
    roles: EVERY_ROLE,
    section: "daily",
    placements: ["sidebar"],
    activeOn: [WORK_PAGE],
  },
  {
    id: "inbox",
    label: "Inbox",
    to: "/app/inbox",
    icon: Inbox,
    roles: EVERY_ROLE,
    section: "daily",
    placements: ["sidebar"],
    activeOn: [INBOX_PAGE],
  },
  {
    id: "messages",
    label: "Messages",
    to: "/app/messages",
    icon: MessagesSquare,
    roles: EVERY_ROLE,
    feature: "rooms",
    section: "daily",
    placements: ["sidebar", "more"],
    activeOn: [MESSAGES_SECTION],
  },
  {
    id: "projects",
    label: "Projects",
    to: "/app/projects",
    icon: FolderKanban,
    roles: EVERY_ROLE,
    section: "daily",
    placements: ["sidebar"],
    activeOn: [{ kind: "section", path: "/app/projects" }],
  },
  {
    id: "updates",
    label: "Updates",
    to: "/app/updates",
    icon: Newspaper,
    roles: EVERY_ROLE,
    section: "daily",
    placements: ["sidebar", "more"],
    activeOn: [UPDATES_PAGE],
  },
  {
    id: "calendar",
    label: "Calendar",
    to: "/app/calendar",
    icon: CalendarDays,
    roles: EVERY_ROLE,
    section: "daily",
    placements: ["sidebar", "more"],
    activeOn: [CALENDAR_PAGE],
  },
  {
    id: "teams",
    label: "Teams",
    to: "/app/teams",
    icon: UsersRound,
    roles: EVERY_ROLE,
    section: "daily",
    placements: ["sidebar", "more"],
    activeOn: [TEAMS_SECTION],
  },
  {
    id: "workflows",
    label: "Workflows",
    to: "/app/workflows",
    icon: Workflow,
    roles: EVERY_ROLE,
    feature: "workflows",
    section: "operations",
    placements: ["sidebar", "more"],
    activeOn: [WORKFLOWS_SECTION],
  },
  {
    id: "requests",
    label: "Requests",
    to: "/app/requests",
    icon: MessageSquarePlus,
    roles: EVERY_ROLE,
    feature: "requests",
    section: "operations",
    placements: ["sidebar", "more"],
    activeOn: [REQUESTS_SECTION],
  },
  {
    id: "clients",
    label: "Clients",
    to: "/app/clients",
    icon: Building2,
    roles: LEADERS,
    feature: "clients",
    section: "operations",
    placements: ["sidebar", "more"],
    activeOn: [CLIENTS_SECTION],
  },
  {
    id: "knowledge",
    label: "Knowledge",
    to: "/app/knowledge",
    icon: BookOpen,
    roles: EVERY_ROLE,
    feature: "knowledge",
    section: "resources",
    placements: ["sidebar", "more"],
    activeOn: [KNOWLEDGE_SECTION],
  },
  {
    id: "search",
    label: "Search",
    to: "/app/search",
    icon: Search,
    roles: EVERY_ROLE,
    section: "tools",
    placements: ["sidebar", "more"],
    activeOn: [SEARCH_PAGE],
  },
  {
    id: "settings",
    label: "Settings",
    to: "/app/settings/members",
    icon: Settings,
    roles: LEADERS,
    section: "tools",
    placements: ["sidebar", "more"],
    activeOn: [SETTINGS_SECTION],
  },
];

/**
 * The five fixed mobile destinations (< 768 px), the same for every role
 * (docs/spec/03, docs/spec/09 Lane 2 row, DEC-018). More also stays current
 * on the Messages, Updates, Calendar, Teams, module, Search and Settings pages it leads to.
 */
export const SHELL_MOBILE_TABS: readonly ShellTab[] = [
  { id: "home", label: "Home", to: "/app", icon: House, activeOn: [{ kind: "exact", path: "/app" }] },
  { id: "work", label: "Work", to: "/app/work", icon: ListChecks, activeOn: [WORK_PAGE] },
  {
    id: "projects",
    label: "Projects",
    to: "/app/projects",
    icon: FolderKanban,
    activeOn: [{ kind: "section", path: "/app/projects" }],
  },
  { id: "inbox", label: "Inbox", to: "/app/inbox", icon: Inbox, activeOn: [INBOX_PAGE] },
  {
    id: "more",
    label: "More",
    to: "/app/more",
    icon: Ellipsis,
    activeOn: [
      { kind: "exact", path: "/app/more" },
      MESSAGES_SECTION,
      UPDATES_PAGE,
      CALENDAR_PAGE,
      TEAMS_SECTION,
      WORKFLOWS_SECTION,
      REQUESTS_SECTION,
      CLIENTS_SECTION,
      KNOWLEDGE_SECTION,
      SEARCH_PAGE,
      SETTINGS_SECTION,
    ],
  },
];

function settingsLandingFor(role: OrgRole): ShellNavItem["to"] {
  const first = firstSettingsPathFor(role);
  if (first === "/app/settings/members" || first === "/app/settings/integrations") {
    return first;
  }
  return "/app/settings/members";
}

const NO_FEATURES: ReadonlySet<ShellFeature> = new Set();

/**
 * Registry items `role` may use at `placement`, in registry order, without
 * those whose feature is not in `features`. Settings opens the role's first
 * allowed section.
 */
export function shellNavItemsFor(
  role: OrgRole,
  placement: ShellNavPlacement,
  features: ReadonlySet<ShellFeature> = NO_FEATURES,
): ShellNavItem[] {
  return SHELL_NAV_ITEMS.filter(
    (item) =>
      item.roles.includes(role) &&
      item.placements.includes(placement) &&
      (item.feature === undefined || features.has(item.feature)),
  ).map((item) => (item.id === "settings" ? { ...item, to: settingsLandingFor(role) } : item));
}

export interface ShellNavSection {
  id: ShellNavSectionId;
  label: string | null;
  items: readonly ShellNavItem[];
  /** Entries `role` could get here, to hold their place while the modules load; otherwise 0. */
  pending: number;
}

/** `shellNavItemsFor` by section; a section without an entry, now or pending, is left out. */
export function shellNavSectionsFor(
  role: OrgRole,
  placement: ShellNavPlacement,
  features: ReadonlySet<ShellFeature>,
  modulesLoading: boolean,
): ShellNavSection[] {
  const items = shellNavItemsFor(role, placement, features);
  const possible = modulesLoading
    ? SHELL_NAV_ITEMS.filter((item) => item.roles.includes(role) && item.placements.includes(placement))
    : [];
  return SHELL_NAV_SECTIONS.map(({ id, label }) => ({
    id,
    label,
    items: items.filter((item) => item.section === id),
    pending: label === null ? 0 : possible.filter((item) => item.section === id).length,
  })).filter((section) => section.items.length + section.pending > 0);
}

/** The registry item of a module: its name and the roles that may open its pages. */
export function shellModuleItem(module: ModuleRegistryId): ShellNavItem {
  const item = SHELL_NAV_ITEMS.find(({ feature }) => feature === module);
  if (item === undefined) throw new Error(`no navigation item for module ${module}`);
  return item;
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
  { title: "My Work", match: WORK_PAGE },
  { title: "Inbox", match: INBOX_PAGE },
  { title: "Messages", match: MESSAGES_SECTION },
  { title: "Projects", match: { kind: "section", path: "/app/projects" } },
  { title: "Updates", match: UPDATES_PAGE },
  { title: "Calendar", match: CALENDAR_PAGE },
  { title: "Teams", match: TEAMS_SECTION },
  { title: "Workflows", match: WORKFLOWS_SECTION },
  { title: "Requests", match: REQUESTS_SECTION },
  { title: "Clients", match: CLIENTS_SECTION },
  { title: "Knowledge", match: KNOWLEDGE_SECTION },
  { title: "Search", match: SEARCH_PAGE },
  { title: "Task", match: { kind: "section", path: "/app/tasks" } },
  { title: "Settings", match: SETTINGS_SECTION },
  { title: "More", match: { kind: "exact", path: "/app/more" } },
];

/**
 * Header title of the section `pathname` belongs to; `null` for a path
 * outside every section. The shell drops it while the page renders a
 * not-found state (`useShellNotFound`), so no section names a missing page.
 */
export function shellSectionTitle(pathname: string): string | null {
  return SECTION_TITLES.find((section) => matchesPath(section.match, pathname))?.title ?? null;
}
