import type { OrgRole } from "@dotteam/shared";
import { MODULE_REGISTRY_IDS } from "@dotteam/shared/contracts/modules";
import { BookOpen, Building2, MessageSquarePlus, Workflow } from "lucide-react";
import { describe, expect, it } from "vitest";
import {
  firstSettingsPathFor,
  settingsSectionsFor,
} from "../../src/app/features/settings-nav/settings-sections";
import {
  isShellNavActive,
  SHELL_MOBILE_TABS,
  SHELL_NAV_ITEMS,
  shellModuleItem,
  shellNavItemsFor,
  shellNavSectionsFor,
  shellSectionTitle,
  type ShellFeature,
  type ShellNavItem,
} from "../../src/app/features/shell/nav-registry";

const LEADER_ROLES: readonly OrgRole[] = ["director", "cto"];
const PLACEMENTS = ["sidebar", "more"] as const;

function ids(items: readonly ShellNavItem[]): string[] {
  return items.map((item) => item.id);
}

function itemById(id: ShellNavItem["id"]): ShellNavItem {
  const item = SHELL_NAV_ITEMS.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`no registry item ${id}`);
  return item;
}

describe("shell navigation registry (TASK-038, TASK-055, TASK-077)", () => {
  it("offers the daily destinations, Calendar, Teams, Search and Settings in the owner's sidebar and More", () => {
    expect(ids(shellNavItemsFor("owner", "sidebar"))).toEqual([
      "overview",
      "work",
      "inbox",
      "projects",
      "updates",
      "calendar",
      "teams",
      "search",
      "settings",
    ]);
    expect(ids(shellNavItemsFor("owner", "more"))).toEqual(["updates", "calendar", "teams", "search", "settings"]);
    expect(shellNavItemsFor("owner", "sidebar").find((item) => item.id === "settings")?.to).toBe(
      "/app/settings/members",
    );
    expect(shellNavItemsFor("owner", "more").find((item) => item.id === "settings")?.to).toBe("/app/settings/members");
  });

  it.each(LEADER_ROLES)("offers Settings pointing to Integrations for %s in sidebar and More", (role) => {
    expect(ids(shellNavItemsFor(role, "sidebar"))).toEqual([
      "overview",
      "work",
      "inbox",
      "projects",
      "updates",
      "calendar",
      "teams",
      "search",
      "settings",
    ]);
    expect(ids(shellNavItemsFor(role, "more"))).toEqual(["updates", "calendar", "teams", "search", "settings"]);
    for (const placement of PLACEMENTS) {
      expect(shellNavItemsFor(role, placement).find((item) => item.id === "settings")?.to, placement).toBe(
        "/app/settings/integrations",
      );
    }
  });

  it("offers My Work, Inbox, Updates, Calendar, Teams and Search but never Settings to staff", () => {
    for (const placement of PLACEMENTS) {
      expect(ids(shellNavItemsFor("staff", placement)), placement).not.toContain("settings");
    }
    expect(ids(shellNavItemsFor("staff", "sidebar"))).toEqual([
      "overview",
      "work",
      "inbox",
      "projects",
      "updates",
      "calendar",
      "teams",
      "search",
    ]);
    expect(ids(shellNavItemsFor("staff", "more"))).toEqual(["updates", "calendar", "teams", "search"]);
  });

  it("scopes settings sections by role and picks the first allowed destination", () => {
    expect(settingsSectionsFor("owner").map((section) => section.id)).toEqual([
      "members",
      "teams",
      "integrations",
      "activity",
    ]);
    expect(firstSettingsPathFor("owner")).toBe("/app/settings/members");
    for (const role of LEADER_ROLES) {
      expect(settingsSectionsFor(role).map((section) => section.id), role).toEqual(["integrations", "activity"]);
      expect(firstSettingsPathFor(role), role).toBe("/app/settings/integrations");
    }
    expect(settingsSectionsFor("staff")).toEqual([]);
    expect(firstSettingsPathFor("staff")).toBeNull();
    expect(settingsSectionsFor("auditor" as OrgRole)).toEqual([]);
    expect(firstSettingsPathFor("auditor" as OrgRole)).toBeNull();
  });

  it("offers Messages after Inbox to every role, only while rooms are on (TASK-114, HM-R5)", () => {
    const rooms = new Set(["rooms"] as const);
    for (const role of ["owner", "director", "cto", "staff"] as const) {
      expect(ids(shellNavItemsFor(role, "sidebar", rooms)).slice(1, 5), role).toEqual([
        "work",
        "inbox",
        "messages",
        "projects",
      ]);
      expect(ids(shellNavItemsFor(role, "more", rooms)).slice(0, 2), role).toEqual(["messages", "updates"]);
      for (const placement of PLACEMENTS) {
        expect(ids(shellNavItemsFor(role, placement)), role).not.toContain("messages");
        expect(ids(shellNavItemsFor(role, placement, new Set())), role).not.toContain("messages");
      }
    }
    expect(shellNavItemsFor("auditor" as OrgRole, "sidebar", rooms)).toEqual([]);
    expect(SHELL_MOBILE_TABS.map((tab) => tab.id)).not.toContain("messages");
  });

  it("labels the sidebar items and points each at its route", () => {
    expect(SHELL_NAV_ITEMS.map((item) => [item.label, item.to])).toEqual([
      ["Overview", "/app"],
      ["My Work", "/app/work"],
      ["Inbox", "/app/inbox"],
      ["Messages", "/app/messages"],
      ["Projects", "/app/projects"],
      ["Updates", "/app/updates"],
      ["Calendar", "/app/calendar"],
      ["Teams", "/app/teams"],
      ["Workflows", "/app/workflows"],
      ["Requests", "/app/requests"],
      ["Clients", "/app/clients"],
      ["Knowledge", "/app/knowledge"],
      ["Search", "/app/search"],
      ["Settings", "/app/settings/members"],
    ]);
  });

  it("gives a role outside the allow-lists nothing", () => {
    const unknownRole = "auditor" as OrgRole;
    for (const placement of PLACEMENTS) {
      expect(shellNavItemsFor(unknownRole, placement), placement).toEqual([]);
    }
  });

  it("lists the destinations in order, an optional module only behind its own switch (DEC-018)", () => {
    expect(ids(SHELL_NAV_ITEMS)).toEqual([
      "overview",
      "work",
      "inbox",
      "messages",
      "projects",
      "updates",
      "calendar",
      "teams",
      "workflows",
      "requests",
      "clients",
      "knowledge",
      "search",
      "settings",
    ]);
    expect(SHELL_NAV_ITEMS.flatMap((item) => (item.feature === undefined ? [] : [[item.id, item.feature]]))).toEqual([
      ["messages", "rooms"],
      ["workflows", "workflows"],
      ["requests", "requests"],
      ["clients", "clients"],
      ["knowledge", "knowledge"],
    ]);
    for (const item of SHELL_NAV_ITEMS.filter(({ feature }) => feature === undefined)) {
      expect(item.label, item.id).not.toMatch(
        /notification|command|finance|report|workflow|client|asset|knowledge|integration|operation|resource/i,
      );
    }
  });

  it("keeps the five labelled mobile tabs in order", () => {
    expect(SHELL_MOBILE_TABS.map((tab) => [tab.label, tab.to])).toEqual([
      ["Home", "/app"],
      ["Work", "/app/work"],
      ["Projects", "/app/projects"],
      ["Inbox", "/app/inbox"],
      ["More", "/app/more"],
    ]);
  });

  it("marks Settings current on every /app/settings/* page and nowhere else", () => {
    const settings = itemById("settings").activeOn;
    for (const path of [
      "/app/settings/members",
      "/app/settings/teams",
      "/app/settings/teams/",
      "/app/settings/integrations",
      "/app/settings/activity",
      "/app/settings",
    ]) {
      expect(isShellNavActive(settings, path), path).toBe(true);
    }
    for (const path of ["/app", "/app/settingsx", "/app/projects", "/settings/members"]) {
      expect(isShellNavActive(settings, path), path).toBe(false);
    }
  });

  it("marks Overview current only on /app and Projects on its section", () => {
    const overview = itemById("overview").activeOn;
    expect(isShellNavActive(overview, "/app")).toBe(true);
    expect(isShellNavActive(overview, "/app/")).toBe(true);
    expect(isShellNavActive(overview, "/app/projects")).toBe(false);
    expect(isShellNavActive(overview, "/app/work")).toBe(false);

    const projects = itemById("projects").activeOn;
    expect(isShellNavActive(projects, "/app/projects")).toBe(true);
    expect(isShellNavActive(projects, "/app/projects/")).toBe(true);
    expect(isShellNavActive(projects, "/app/projects/p-1")).toBe(true);
    expect(isShellNavActive(projects, "/app/projectsx")).toBe(false);
  });

  it("marks My Work, Inbox, Updates, Calendar and Search current only on their own page", () => {
    for (const [id, path] of [
      ["work", "/app/work"],
      ["inbox", "/app/inbox"],
      ["updates", "/app/updates"],
      ["calendar", "/app/calendar"],
      ["search", "/app/search"],
    ] as const) {
      const activeOn = itemById(id).activeOn;
      expect(isShellNavActive(activeOn, path), path).toBe(true);
      expect(isShellNavActive(activeOn, `${path}/`), path).toBe(true);
      expect(isShellNavActive(activeOn, `${path}x`), path).toBe(false);
      expect(isShellNavActive(activeOn, "/app/projects/p-1/updates"), path).toBe(false);
    }
  });

  it("marks Teams current on the workspace list and every team, on a segment boundary", () => {
    const teams = itemById("teams").activeOn;
    for (const path of ["/app/teams", "/app/teams/", "/app/teams/t-1"]) {
      expect(isShellNavActive(teams, path), path).toBe(true);
    }
    for (const path of ["/app/teamsx", "/app/settings/teams", "/app"]) {
      expect(isShellNavActive(teams, path), path).toBe(false);
    }
  });

  it("keeps Projects current on all five project tabs and More current on the pages it leads to", () => {
    const projects = itemById("projects").activeOn;
    for (const tab of ["", "/tasks", "/updates", "/timeline", "/handovers"]) {
      expect(isShellNavActive(projects, `/app/projects/p-1${tab}`), tab).toBe(true);
    }
    const more = SHELL_MOBILE_TABS.find((tab) => tab.id === "more")!.activeOn;
    for (const path of [
      "/app/more",
      "/app/messages",
      "/app/messages/r-1",
      "/app/updates",
      "/app/calendar",
      "/app/teams",
      "/app/teams/t-1",
      "/app/workflows/runs/r-1",
      "/app/requests",
      "/app/clients/c-1",
      "/app/knowledge/d-1",
      "/app/search",
      "/app/settings/members",
    ]) {
      expect(isShellNavActive(more, path), path).toBe(true);
    }
    expect(isShellNavActive(more, "/app/work")).toBe(false);
    expect(isShellNavActive(more, "/app/projects/p-1/updates")).toBe(false);
    expect(isShellNavActive(more, "/app/projects/p-1/timeline")).toBe(false);
  });

  it("keeps exactly five mobile tabs: Calendar, Teams and Search live in More (DEC-018, B03-L2-14)", () => {
    expect(SHELL_MOBILE_TABS).toHaveLength(5);
    expect(SHELL_MOBILE_TABS.map((tab) => tab.id)).not.toContain("calendar");
    expect(SHELL_MOBILE_TABS.map((tab) => tab.id)).not.toContain("search");
  });

  it("names the header section of each shell path and none for an unknown path", () => {
    expect(shellSectionTitle("/app")).toBe("Overview");
    expect(shellSectionTitle("/app/work")).toBe("My Work");
    expect(shellSectionTitle("/app/inbox")).toBe("Inbox");
    expect(shellSectionTitle("/app/messages")).toBe("Messages");
    expect(shellSectionTitle("/app/messages/r-1")).toBe("Messages");
    expect(shellSectionTitle("/app/messagesx")).toBeNull();
    expect(shellSectionTitle("/app/projects/p-1")).toBe("Projects");
    expect(shellSectionTitle("/app/projects/p-1/tasks")).toBe("Projects");
    expect(shellSectionTitle("/app/projects/p-1/timeline")).toBe("Projects");
    expect(shellSectionTitle("/app/projects/p-1/handovers")).toBe("Projects");
    expect(shellSectionTitle("/app/updates")).toBe("Updates");
    expect(shellSectionTitle("/app/calendar")).toBe("Calendar");
    expect(shellSectionTitle("/app/teams")).toBe("Teams");
    expect(shellSectionTitle("/app/teams/t-1")).toBe("Teams");
    expect(shellSectionTitle("/app/search")).toBe("Search");
    expect(shellSectionTitle("/app/workflows/runs/r-1")).toBe("Workflows");
    expect(shellSectionTitle("/app/requests")).toBe("Requests");
    expect(shellSectionTitle("/app/clients/c-1")).toBe("Clients");
    expect(shellSectionTitle("/app/knowledge")).toBe("Knowledge");
    expect(shellSectionTitle("/app/projects/p-1/workflow")).toBe("Projects");
    expect(shellSectionTitle("/app/tasks/t-1")).toBe("Task");
    expect(shellSectionTitle("/app/settings/teams")).toBe("Settings");
    expect(shellSectionTitle("/app/settings/integrations")).toBe("Settings");
    expect(shellSectionTitle("/app/settings/activity")).toBe("Settings");
    expect(shellSectionTitle("/app/more")).toBe("More");
    expect(shellSectionTitle("/app/no-such-page")).toBeNull();
    expect(shellSectionTitle("/app/updatesx")).toBeNull();
    expect(shellSectionTitle("/app/searchx")).toBeNull();
  });
});

describe("optional modules in the navigation (TASK-202, KP-R1, DEC-018)", () => {
  const ALL: ReadonlySet<ShellFeature> = new Set<ShellFeature>(["rooms", ...MODULE_REGISTRY_IDS]);
  const EVERY_ROLE = ["owner", "director", "cto", "staff"] as const;

  function shape(role: OrgRole, placement: (typeof PLACEMENTS)[number], features: ReadonlySet<ShellFeature>, loading = false) {
    return shellNavSectionsFor(role, placement, features, loading).map(({ label, items, pending }) => [label, ids(items), pending]);
  }

  it("groups them between Teams and Search, with Clients for leaders only", () => {
    for (const role of EVERY_ROLE) {
      const staff = role === "staff";
      const groups = [
        ["Operations", staff ? ["workflows", "requests"] : ["workflows", "requests", "clients"], 0],
        ["Resources", ["knowledge"], 0],
        [null, staff ? ["search"] : ["search", "settings"], 0],
      ];
      expect(shape(role, "sidebar", ALL), role).toEqual([
        [null, ["overview", "work", "inbox", "messages", "projects", "updates", "calendar", "teams"], 0],
        ...groups,
      ]);
      expect(shape(role, "more", ALL), role).toEqual([[null, ["messages", "updates", "calendar", "teams"], 0], ...groups]);
    }
    expect(shape("auditor" as OrgRole, "sidebar", ALL, true)).toEqual([]);
  });

  it("drops the entry of a module that is off, and a group without entries", () => {
    for (const off of MODULE_REGISTRY_IDS) {
      const features = new Set([...ALL].filter((feature) => feature !== off));
      const shown = shellNavSectionsFor("owner", "sidebar", features, false).flatMap((section) => ids(section.items));
      expect(shown, off).toEqual(ids(shellNavItemsFor("owner", "sidebar", ALL)).filter((id) => id !== off));
    }
    const labels = (role: OrgRole, features: ShellFeature[]) =>
      shellNavSectionsFor(role, "sidebar", new Set(features), false).map(({ label }) => label);
    expect(labels("owner", [])).toEqual([null, null]);
    expect(labels("owner", ["clients"])).toEqual([null, "Operations", null]);
    expect(labels("staff", ["clients"])).toEqual([null, null]);
    expect(labels("staff", ["knowledge"])).toEqual([null, "Resources", null]);
  });

  it("holds as many places as the role could get while the modules load, and none afterwards", () => {
    expect(shape("owner", "more", new Set()).map(([, , pending]) => pending)).toEqual([0, 0]);
    expect(shape("owner", "more", new Set(), true).slice(1)).toEqual([
      ["Operations", [], 3],
      ["Resources", [], 1],
      [null, ["search", "settings"], 0],
    ]);
    expect(shape("staff", "sidebar", new Set(), true).slice(1, 3)).toEqual([
      ["Operations", [], 2],
      ["Resources", [], 1],
    ]);
  });

  it("gives each module its own icon", () => {
    expect(shellModuleItem("workflows").icon).toBe(Workflow);
    expect(shellModuleItem("requests").icon).toBe(MessageSquarePlus);
    expect(shellModuleItem("clients").icon).toBe(Building2);
    expect(shellModuleItem("knowledge").icon).toBe(BookOpen);
  });

  it("names the roles that may open the pages of each module", () => {
    expect(MODULE_REGISTRY_IDS.map((id) => [id, shellModuleItem(id).label, shellModuleItem(id).roles])).toEqual([
      ["knowledge", "Knowledge", EVERY_ROLE],
      ["workflows", "Workflows", EVERY_ROLE],
      ["clients", "Clients", ["owner", "director", "cto"]],
      ["requests", "Requests", EVERY_ROLE],
    ]);
  });
});
