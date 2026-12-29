import {
  ACTIVITY_OWNER_RESOURCE_TYPES,
  ACTIVITY_PROJECT_RESOURCE_TYPES,
  ACTIVITY_RESOURCE_TYPES,
  type ActivityItem,
  type ActivityResourceType,
} from "@dotteam/shared/contracts/activity";
import { describe, expect, it } from "vitest";
import { activityActionTemplate } from "../../src/app/features/activity-log/activity-actions";
import {
  ACTIVITY_RESOURCE_LABELS,
  activitySentence,
  formatActivityChangeValue,
  recordDisplay,
  recordLink,
  resourceTypesForRole,
} from "../../src/app/features/activity-log/activity-logic";

// TASK-199 (DEC-041): a label for every type of the activity contract. The
// list of new types is written out, so a type that leaves the contract fails.

const PROJECT_TYPES = ["document", "workflow_run", "workflow_run_step", "workflow_step_evidence", "intake_item", "scope_change"] as const;
const OWNER_TYPES = ["workspace_module", "workflow", "client", "client_contact", "export"] as const;
const NEW_TYPES = [...PROJECT_TYPES, ...OWNER_TYPES];

function item(action: string, type: ActivityResourceType, label: string | null): ActivityItem {
  return {
    id: "evt-1",
    occurredAt: "2026-12-10T03:00:00Z",
    actor: { id: "u-1", name: "Synthetic Person" },
    transport: "web",
    action,
    resource: { type, id: "r-1", label, version: 1 },
    project: null,
    task: null,
    mutationId: "mut-1",
    changes: [],
  };
}

function read(action: string, type: ActivityResourceType, label: string | null): string {
  const { before, name, after } = activitySentence(item(action, type, label));
  return [before, name, after].filter(Boolean).join(" ");
}

describe("activity labels", () => {
  it("names every type of the contract once, in words", () => {
    expect(Object.keys(ACTIVITY_RESOURCE_LABELS).sort()).toEqual([...ACTIVITY_RESOURCE_TYPES].sort());
    const labels = Object.values(ACTIVITY_RESOURCE_LABELS);
    expect(new Set(labels).size).toBe(labels.length);
    for (const label of labels) expect(label).toMatch(/^[A-Z][A-Za-z -]+$/);
    for (const type of ACTIVITY_RESOURCE_TYPES) {
      expect(activityActionTemplate("unknown.action", type), type).toMatch(/^made a change to \{[^{}_]+\}$/);
    }
  });

  it("names the new types, and offers a leader only those of a project", () => {
    expect(NEW_TYPES.map((type) => ACTIVITY_RESOURCE_LABELS[type])).toEqual([
      "Document", "Workflow run", "Workflow step", "Workflow proof", "Request", "Scope change",
      "Module", "Workflow", "Client", "Client contact", "Export",
    ]);
    for (const type of PROJECT_TYPES) {
      expect(ACTIVITY_PROJECT_RESOURCE_TYPES).toContain(type);
      expect(resourceTypesForRole("director")).toContain(type);
    }
    for (const type of OWNER_TYPES) {
      expect(ACTIVITY_OWNER_RESOURCE_TYPES).toContain(type);
      expect(resourceTypesForRole("owner")).toContain(type);
      expect(resourceTypesForRole("cto")).not.toContain(type);
    }
  });

  it("reads as a sentence, and calls no record deleted because its module is off", () => {
    expect(read("document.published", "document", "Handbook")).toBe("published document Handbook");
    expect(read("workflow_run.step_submitted", "workflow_run_step", "Check")).toBe("submitted workflow step Check for review");
    expect(read("workflow_run.step_submitted", "workflow_run", "Launch")).toBe("submitted a step of workflow run Launch for review");
    expect(read("scope_change.approved", "project", "Website")).toBe("changed the plan of project Website by an approved scope change");
    expect(read("intake_item.accepted", "task", "New page")).toBe("created task New page from a request");
    expect(read("client_contact.removed", "client_contact", "Synthetic Client")).toBe("removed client contact Synthetic Client");
    expect(read("document.published", "document", null)).toBe("published a document");
    for (const type of NEW_TYPES.filter((type) => type !== "workspace_module" && type !== "export")) {
      expect(recordDisplay(item("unknown.action", type, null)), type).toEqual({
        name: null, source: "record", context: null, deleted: false,
      });
    }
  });

  it("links none of the new records yet", () => {
    for (const type of NEW_TYPES) expect(recordLink(item("unknown.action", type, "Name"), "owner"), type).toBeNull();
  });

  it("writes the new states, kinds and dates in words", () => {
    const text = (field: string, value: string) => formatActivityChangeValue(field, value).text;
    expect(["superseded", "in_review", "out_of_scope", "triage", "withdrawn", "canceled"].map((value) => text("status", value))).toEqual([
      "Replaced", "In review", "Out of scope", "Triage", "Withdrawn", "Canceled",
    ]);
    expect([text("kind", "idea"), text("kind", "external_url")]).toEqual(["Idea", "Link"]);
    expect(text("reviewDueDate", "2026-12-31")).toBe("Dec 31, 2026");
    expect(text("decidedAt", "2026-12-10T03:00:00Z")).toContain("WIB");
  });
});
