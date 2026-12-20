import type { OrgRole } from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import {
  isShellNavActive,
  SHELL_MOBILE_TABS,
  SHELL_NAV_ITEMS,
  shellNavItemsFor,
  shellSectionTitle,
  type ShellNavItem,
} from "../../src/app/features/shell/nav-registry";

const NON_OWNER_ROLES: readonly OrgRole[] = ["director", "cto", "staff"];
const PLACEMENTS = ["sidebar", "more"] as const;

function ids(items: readonly ShellNavItem[]): string[] {
  return items.map((item) => item.id);
}

function itemById(id: ShellNavItem["id"]): ShellNavItem {
  const item = SHELL_NAV_ITEMS.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`no registry item ${id}`);
  return item;
}

describe("shell navigation registry (TASK-038, TASK-055)", () => {
  it("offers the daily destinations and Settings in the owner's sidebar, Updates and Settings in More", () => {
    expect(ids(shellNavItemsFor("owner", "sidebar"))).toEqual([
      "overview",
      "work",
      "inbox",
      "projects",
      "updates",
      "settings",
    ]);
    expect(ids(shellNavItemsFor("owner", "more"))).toEqual(["updates", "settings"]);
  });

  it.each(NON_OWNER_ROLES)("offers My Work, Inbox and Updates but never Settings to %s", (role) => {
    for (const placement of PLACEMENTS) {
      expect(ids(shellNavItemsFor(role, placement)), placement).not.toContain("settings");
    }
    expect(ids(shellNavItemsFor(role, "sidebar"))).toEqual(["overview", "work", "inbox", "projects", "updates"]);
    expect(ids(shellNavItemsFor(role, "more"))).toEqual(["updates"]);
  });

  it("labels the sidebar items and points each at its route", () => {
    expect(SHELL_NAV_ITEMS.map((item) => [item.label, item.to])).toEqual([
      ["Overview", "/app"],
      ["My Work", "/app/work"],
      ["Inbox", "/app/inbox"],
      ["Projects", "/app/projects"],
      ["Updates", "/app/updates"],
      ["Settings", "/app/settings/members"],
    ]);
  });

  it("gives a role outside the allow-lists nothing", () => {
    const unknownRole = "auditor" as OrgRole;
    for (const placement of PLACEMENTS) {
      expect(shellNavItemsFor(unknownRole, placement), placement).toEqual([]);
    }
  });

  it("lists only enabled Batch 02 destinations (DEC-018: no disabled module)", () => {
    expect(ids(SHELL_NAV_ITEMS)).toEqual(["overview", "work", "inbox", "projects", "updates", "settings"]);
    for (const item of SHELL_NAV_ITEMS) {
      expect(item.label, item.id).not.toMatch(/search|notification|command|calendar|finance|report/i);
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
    for (const path of ["/app/settings/members", "/app/settings/teams", "/app/settings/teams/", "/app/settings"]) {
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

  it("marks My Work, Inbox and Updates current only on their own page", () => {
    for (const [id, path] of [
      ["work", "/app/work"],
      ["inbox", "/app/inbox"],
      ["updates", "/app/updates"],
    ] as const) {
      const activeOn = itemById(id).activeOn;
      expect(isShellNavActive(activeOn, path), path).toBe(true);
      expect(isShellNavActive(activeOn, `${path}/`), path).toBe(true);
      expect(isShellNavActive(activeOn, `${path}x`), path).toBe(false);
      expect(isShellNavActive(activeOn, "/app/projects/p-1/updates"), path).toBe(false);
    }
  });

  it("keeps Projects current on every project tab and More current on the Updates and Settings pages it leads to", () => {
    const projects = itemById("projects").activeOn;
    for (const path of ["/app/projects/p-1", "/app/projects/p-1/tasks", "/app/projects/p-1/updates"]) {
      expect(isShellNavActive(projects, path), path).toBe(true);
    }
    const more = SHELL_MOBILE_TABS.find((tab) => tab.id === "more")!.activeOn;
    expect(isShellNavActive(more, "/app/more")).toBe(true);
    expect(isShellNavActive(more, "/app/updates")).toBe(true);
    expect(isShellNavActive(more, "/app/settings/members")).toBe(true);
    expect(isShellNavActive(more, "/app/work")).toBe(false);
    expect(isShellNavActive(more, "/app/projects/p-1/updates")).toBe(false);
  });

  it("names the header section of each shell path and none for an unknown path", () => {
    expect(shellSectionTitle("/app")).toBe("Overview");
    expect(shellSectionTitle("/app/work")).toBe("My Work");
    expect(shellSectionTitle("/app/inbox")).toBe("Inbox");
    expect(shellSectionTitle("/app/projects/p-1")).toBe("Projects");
    expect(shellSectionTitle("/app/projects/p-1/tasks")).toBe("Projects");
    expect(shellSectionTitle("/app/updates")).toBe("Updates");
    expect(shellSectionTitle("/app/tasks/t-1")).toBe("Task");
    expect(shellSectionTitle("/app/settings/teams")).toBe("Settings");
    expect(shellSectionTitle("/app/more")).toBe("More");
    expect(shellSectionTitle("/app/no-such-page")).toBeNull();
    expect(shellSectionTitle("/app/updatesx")).toBeNull();
  });
});
