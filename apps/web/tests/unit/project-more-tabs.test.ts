import { MODULE_REGISTRY_IDS } from "@dotteam/shared/contracts/modules";
import { describe, expect, it } from "vitest";
import type { ShellFeature } from "../../src/app/features/shell/nav-registry";
import { isProjectMoreSegment, PROJECT_MORE_ITEMS, projectMoreItemsFor } from "../../src/app/features/shell/project-more-tabs";

function labels(...features: ShellFeature[]): string[] {
  return projectMoreItemsFor(new Set(features)).map((item) => item.label);
}

describe("project tab More (TASK-202, DEC-018)", () => {
  it("pins the items, their module and their place in the project", () => {
    expect(PROJECT_MORE_ITEMS).toEqual([
      { label: "Workflow", module: "workflows", segment: "workflow" },
      { label: "Requests", module: "requests", segment: "requests" },
      { label: "Documents", module: "knowledge", segment: null },
    ]);
  });

  it("offers an item only while its module is on", () => {
    expect(labels(...MODULE_REGISTRY_IDS)).toEqual(["Workflow", "Requests", "Documents"]);
    expect(labels("requests")).toEqual(["Requests"]);
    expect(labels("knowledge", "workflows")).toEqual(["Workflow", "Documents"]);
    expect(labels("clients", "rooms")).toEqual([]);
    expect(labels()).toEqual([]);
  });

  it("owns the pages of Workflow and Requests and no other", () => {
    expect(["workflow", "requests"].map(isProjectMoreSegment)).toEqual([true, true]);
    expect(["", "tasks", "client", "documents", "workflows"].some(isProjectMoreSegment)).toBe(false);
  });
});
