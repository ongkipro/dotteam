import {
  ACTIVITY_RESOURCE_TYPES,
  type ActivityItem,
  type ActivityResourceType,
} from "@dotteam/shared/contracts/activity";
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_ACTION_RESOURCE_TYPES,
  ACTIVITY_ACTION_SENTENCES,
  ACTIVITY_FIELD_LABELS,
  ACTIVITY_PRIVACY_NOTE,
  NO_DETAILS_RECORDED_COPY,
  activityActionTemplate,
  activityFieldLabel,
} from "../../src/app/features/activity-log/activity-actions";
import {
  ACTIVITY_RESOURCE_LABELS,
  activityDateProblem,
  activitySentence,
  EMPTY_ACTIVITY_SEARCH,
  formatActivityChangeValue,
  formatActivityRowTime,
  groupActivityByWibDay,
  isActivityFilterDate,
  parseActivitySearch,
  recordDisplay,
  recordLink,
  resourceTypesForRole,
  shownActivityChanges,
} from "../../src/app/features/activity-log/activity-logic";

// TASK-131 / TASK-131-B (`ui.activity-log`): locks every action, multi-resource
// (action, resourceType) sentence noun, field label, strict search parsing,
// field-name formatting, and deleted-record display to `ACTIVITY_FIELDS`.

function makeItem(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    id: "evt-1",
    occurredAt: "2026-12-10T03:00:00Z",
    actor: { id: "u-1", name: "Dara Delivery" },
    transport: "web",
    action: "task.created",
    resource: { type: "task", id: "t-1", label: "Launch page", version: 1 },
    project: { id: "p-1", name: "Client Portal Refresh" },
    task: { id: "t-1", title: "Launch page" },
    mutationId: "mut-1",
    changes: [],
    ...overrides,
  };
}

/** The whole sentence as a reader sees it, without the actor. */
function read(overrides: Partial<ActivityItem>): string {
  const { before, name, after } = activitySentence(makeItem(overrides));
  return [before, name, after].filter(Boolean).join(" ");
}

function record(type: ActivityResourceType, label: string | null): ActivityItem["resource"] {
  return { type, id: "r-1", label, version: 1 };
}

const RESOURCE_NOUN_PATTERNS: Readonly<Record<ActivityResourceType, RegExp>> = {
  project: /\bproject\b/i,
  milestone: /\bmilestone\b/i,
  project_period_kpi: /\bperiod kpi\b/i,
  task: /\btask\b/i,
  task_checklist_item: /\bchecklist item\b/i,
  task_evidence: /\bevidence\b/i,
  blocker: /\bblocker\b/i,
  comment: /\bcomment\b/i,
  comment_assignment: /\bcomment assignment\b/i,
  project_update: /\bproject update\b/i,
  handover: /\bhandover\b/i,
  client_journey: /\bclient journey\b/i,
  share_link: /\bshare link\b/i,
  github_repo_mapping: /\bgithub mapping\b/i,
  member: /\bmember\b/i,
  team: /\bteam\b/i,
  invitation: /\binvitation\b/i,
  user: /\buser\b/i,
  personal_access_token: /\baccess token\b/i,
  daily_checkin: /\bdaily check-in\b/i,
  file_object: /\bfile\b/i,
  conversation: /\bconversation\b/i,
  message: /\bmessage\b/i,
  document: /\bdocument\b/i,
  workflow_run: /\bworkflow run\b/i,
  workflow_run_step: /\bworkflow step\b/i,
  workflow_step_evidence: /\bproof\b/i,
  intake_item: /\brequest\b/i,
  scope_change: /\bscope change\b/i,
  workspace_module: /\bmodule\b/i,
  workflow: /\bworkflow\b/i,
  client: /\bclient\b/i,
  client_contact: /\bclient contact\b/i,
  export: /\bexport\b/i,
};

describe("activity action sentences, resource-type nouns, and field labels", () => {
  it("covers every action, resource-type combination, and field key in ACTIVITY_FIELDS (V1)", async () => {
    const { ACTIVITY_FIELDS } = (await import("../../src/lib/integrations/activity-read" as string)) as {
      ACTIVITY_FIELDS: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    };
    const serverActions = Object.keys(ACTIVITY_FIELDS).sort();
    expect(Object.keys(ACTIVITY_ACTION_SENTENCES).sort()).toEqual(serverActions);
    expect(Object.keys(ACTIVITY_ACTION_RESOURCE_TYPES).sort()).toEqual(serverActions);

    for (const action of serverActions) {
      const resourceTypes = ACTIVITY_ACTION_RESOURCE_TYPES[action]!;
      expect(resourceTypes.length, action).toBeGreaterThan(0);
      for (const resourceType of resourceTypes) {
        const template = activityActionTemplate(action, resourceType);
        // One group in braces, and the noun of the record inside it: the name is put there.
        const group = /^[a-z][^{}]* \{([^{}]+)\}[^{}]*$/.exec(template)?.[1];
        expect(group, `"${template}" for (${action}, ${resourceType})`).toMatch(
          RESOURCE_NOUN_PATTERNS[resourceType],
        );
      }
    }

    const serverFields = new Set<string>();
    for (const fields of Object.values(ACTIVITY_FIELDS)) {
      for (const field of Object.keys(fields)) serverFields.add(field);
    }
    for (const field of serverFields) {
      expect(ACTIVITY_FIELD_LABELS[field]?.trim(), field).toBeTruthy();
      expect(activityFieldLabel(field), field).toBe(ACTIVITY_FIELD_LABELS[field]);
    }
    expect(activityFieldLabel("sourceActor")).toBe("GitHub user");
  });

  it("uses plain fallback wording for unknown actions and plain privacy copy (V2, V7)", () => {
    const mapping = record("github_repo_mapping", "dotteam-ops/portal");
    expect(read({ action: "deployment.unknown_event", resource: mapping })).toBe(
      "made a change to GitHub mapping dotteam-ops/portal",
    );
    expect(read({ action: "toString" })).toBe("made a change to task Launch page");
    expect(activityFieldLabel("customField")).toBe("Custom field");
    expect(NO_DETAILS_RECORDED_COPY).toBe("No details were recorded for this change.");
    expect(ACTIVITY_PRIVACY_NOTE).toBe(
      "Passwords, tokens, email addresses and private text are never shown here.",
    );
  });
});

describe("activity sentence with its name", () => {
  it("puts the name right after its own noun, before any other clause (E4)", () => {
    const link = record("share_link", "Final handover contact");
    const project = record("project", "Website");
    const milestone = record("milestone", "Launch");
    const cases: [action: string, resource: ActivityItem["resource"], expected: string][] = [
      ["project.archived", link, "updated share link Final handover contact when archiving the project"],
      ["share_link.revoked_all", link, "revoked share link Final handover contact when revoking all links"],
      ["project.archived", project, "archived project Website"],
      ["project.lifecycle_changed", project, "changed the status of project Website"],
      ["project.lifecycle_changed", milestone, "confirmed milestone Launch when completing the project"],
      ["project.baseline_created", milestone, "excluded milestone Launch from a new baseline"],
      ["task.transitioned", milestone, "reopened milestone Launch after a task was reopened"],
      ["member.suspended", project, "marked project Website as needing an owner after a member was suspended"],
      ["member.removed", project, "changed the accountable owner of project Website after a member was removed"],
      ["github_mapping.secret_revealed", record("github_repo_mapping", "ops/api"), "showed the webhook secret of GitHub mapping ops/api"],
      ["task_evidence.accepted", record("task_evidence", "Test report"), "accepted task evidence Test report"],
    ];
    for (const [action, resource, expected] of cases) {
      expect(read({ action, resource })).toBe(expected);
    }
  });

  it("says 'on' or 'for' when the name is the parent's (E4)", () => {
    const on = (action: string, type: ActivityResourceType) => read({ action, resource: record(type, null) });
    expect(on("blocker.raised", "blocker")).toBe("raised a blocker on Launch page");
    expect(on("comment.assigned", "comment_assignment")).toBe("created a comment assignment on Launch page");
    expect(on("task_evidence.accepted", "task_evidence")).toBe("accepted task evidence on Launch page");
    expect(on("update.posted", "project_update")).toBe("posted a project update for Client Portal Refresh");
    expect(on("client_journey.published", "client_journey")).toBe(
      "published a client journey for Client Portal Refresh",
    );
  });

  it("shows only the sentence for a record without a name, for every action and type (E3)", () => {
    const pairs = [
      ...Object.entries(ACTIVITY_ACTION_RESOURCE_TYPES).flatMap(([action, types]) =>
        types.map((type) => [action, type] as const),
      ),
      ...ACTIVITY_RESOURCE_TYPES.map((type) => ["unknown.action", type] as const),
    ];
    expect(new Set(pairs.map(([, type]) => type)).size).toBe(ACTIVITY_RESOURCE_TYPES.length);
    for (const [action, type] of pairs) {
      const item = makeItem({ action, resource: record(type, null), project: null, task: null });
      const { before, name, after } = activitySentence(item);
      expect([name, after], `${action} on ${type}`).toEqual([null, ""]);
      expect(before, `${action} on ${type}`).toBe(activityActionTemplate(action, type).replace(/[{}]/g, ""));
      expect(before.endsWith(ACTIVITY_RESOURCE_LABELS[type]), `${action} on ${type}: ${before}`).toBe(
        // "GitHub mapping" is spelled the same in a sentence; no other type ends with its label.
        type === "github_repo_mapping",
      );
    }
    expect(read({ action: "identity.invitation_created", resource: record("invitation", null) })).toBe(
      "created an invitation",
    );
    expect(read({ action: "file.attached", resource: record("file_object", null) })).toBe("attached a file");
  });

  it("does not name the GitHub event twice (E8)", () => {
    const changes = [
      { field: "externalId", value: "pr:42" },
      { field: "event", value: "pull_request" },
      { field: "state", value: "open" },
    ];
    expect(shownActivityChanges(makeItem({ changes })).map((change) => change.field)).toEqual(["externalId", "state"]);
    const other = [changes[0]!, { field: "event", value: "check_run" }];
    expect(shownActivityChanges(makeItem({ changes: other }))).toEqual(other);
    expect(shownActivityChanges(makeItem({ changes: [changes[1]!] }))).toEqual([changes[1]]);
  });
});

describe("activity filtering, grouping, formatting and links", () => {
  it("always returns all four search keys with undefined for invalid or inverted values (A1, A7)", () => {
    expect(
      parseActivitySearch({
        transport: "github",
        resourceType: "task",
        from: "2026-12-01",
        to: "2026-12-10",
      }),
    ).toEqual({
      transport: "github",
      resourceType: "task",
      from: "2026-12-01",
      to: "2026-12-10",
    });

    const invalid = parseActivitySearch({
      transport: "ftp",
      resourceType: "session",
      from: "abc",
      to: "2026-12-10",
    });
    expect(Object.keys(invalid).sort()).toEqual(["from", "resourceType", "to", "transport"]);
    expect(invalid).toEqual({
      transport: undefined,
      resourceType: undefined,
      from: undefined,
      to: "2026-12-10",
    });

    const inverted = parseActivitySearch({ from: "2026-12-12", to: "2026-12-10" });
    expect(Object.keys(inverted).sort()).toEqual(["from", "resourceType", "to", "transport"]);
    expect(inverted).toEqual({
      transport: undefined,
      resourceType: undefined,
      from: "2026-12-12",
      to: undefined,
    });

    expect(parseActivitySearch({ from: "0202-01-15" })).toEqual(EMPTY_ACTIVITY_SEARCH);
    expect(isActivityFilterDate("0202-01-15")).toBe(false);
    expect(isActivityFilterDate("2026-12-10")).toBe(true);
    const outOfRange = "Choose a date from 1970 to 9999.";
    expect(activityDateProblem("1969-12-31", true)).toBe(outOfRange);
    expect(activityDateProblem("0202-01-15", true)).toBeNull();
    expect(activityDateProblem("0202-01-15")).toBe(outOfRange);
    expect(activityDateProblem("12026-01-15", true)).toBe(outOfRange);
    expect(activityDateProblem("1970-01-01")).toBeNull();
    expect(activityDateProblem("")).toBeNull();
  });

  it("groups entries by WIB calendar day and omits WIB from row time (V11)", () => {
    const groups = groupActivityByWibDay([
      makeItem({ id: "a", occurredAt: "2026-12-09T17:00:00Z" }),
      makeItem({ id: "b", occurredAt: "2026-12-09T16:59:59Z" }),
    ]);
    expect(groups.map((group) => [group.day, group.heading, group.items.map((e) => e.id)])).toEqual([
      ["2026-12-10", "Dec 10, 2026", ["a"]],
      ["2026-12-09", "Dec 9, 2026", ["b"]],
    ]);
    expect(formatActivityRowTime("2026-12-10T03:00:00Z")).toBe("10:00");
    expect(formatActivityRowTime("2026-12-10T03:00:00Z")).not.toContain("WIB");
  });

  it("hides owner-only resource types from leaders", () => {
    expect(resourceTypesForRole("owner")).toContain("personal_access_token");
    expect(resourceTypesForRole("owner")).toContain("member");
    expect(resourceTypesForRole("director")).not.toContain("personal_access_token");
    expect(resourceTypesForRole("cto")).not.toContain("member");
    for (const type of ["conversation", "message"] as const) {
      expect(resourceTypesForRole("owner")).toContain(type);
      expect(resourceTypesForRole("director")).not.toContain(type);
      expect(resourceTypesForRole("cto")).not.toContain(type);
    }
  });

  it("shows honest deleted copy with parent task context when sent (V9)", () => {
    const deletedOrphan = makeItem({
      action: "task_checklist_item.updated",
      resource: { type: "task_checklist_item", id: "gone-1", label: null, version: 2 },
      project: null,
      task: null,
    });
    expect(recordDisplay(deletedOrphan)).toEqual({
      name: null,
      source: "record",
      context: "Checklist item",
      deleted: true,
    });
    expect(recordLink(deletedOrphan, "owner")).toBeNull();

    const deletedWithParent = makeItem({
      action: "task_checklist_item.updated",
      resource: { type: "task_checklist_item", id: "gone-2", label: null, version: 3 },
      project: { id: "p-1", name: "Client Portal Refresh" },
      task: { id: "t-1", title: "Release checklist" },
    });
    expect(recordDisplay(deletedWithParent)).toEqual({
      name: null,
      source: "record",
      context: "Checklist item · Release checklist · Client Portal Refresh",
      deleted: true,
    });

    const pat = makeItem({
      resource: { type: "personal_access_token", id: "pat-1", label: "Laptop CLI", version: 1 },
      project: null,
      task: null,
    });
    expect(recordLink(pat, "owner")).toEqual({
      label: "Open integrations",
      to: "/app/settings/integrations",
    });
    expect(recordLink(pat, "director")).toBeNull();

    const invite = makeItem({
      resource: { type: "invitation", id: "inv-1", label: null, version: 1 },
      project: null,
      task: null,
    });
    expect(recordDisplay(invite)).toEqual({
      name: null,
      source: "record",
      context: null,
      deleted: false,
    });
    expect(recordLink(invite, "owner")).toBeNull();

    // A project discussion and a message have no name of their own, which does not mean they are gone.
    for (const type of ["conversation", "message"] as const) {
      const unnamed = makeItem({ resource: { type, id: "r-1", label: null, version: 1 }, project: null, task: null });
      expect(recordDisplay(unnamed), type).toEqual({ name: null, source: "record", context: null, deleted: false });
      expect(recordLink(unnamed, "owner"), type).toBeNull();
    }
    const channel = makeItem({
      resource: { type: "conversation", id: "r-2", label: "Launch channel", version: 1 },
      project: null,
      task: null,
    });
    expect(recordDisplay(channel)).toMatchObject({ name: "Launch channel", source: "record", deleted: false });
    expect(recordLink(channel, "owner")).toBeNull();
  });

  it("formats null as Not set and formats values strictly by field name with canonical enum labels (A4, A6, V3)", () => {
    expect(formatActivityChangeValue("onHoldReviewDate", null)).toEqual({ text: "Not set", muted: true });
    expect(formatActivityChangeValue("actualValue", null)).toEqual({ text: "Not set", muted: true });
    expect(formatActivityChangeValue("critical", true)).toEqual({ text: "Yes" });
    expect(formatActivityChangeValue("transport", "both")).toEqual({ text: "CLI and MCP" });

    // Free-text fields are never sniffed as dates or instants.
    expect(formatActivityChangeValue("title", "2027-01-15")).toEqual({ text: "2027-01-15" });
    expect(formatActivityChangeValue("name", "2027-01-15T09:00:00Z")).toEqual({
      text: "2027-01-15T09:00:00Z",
    });
    expect(formatActivityChangeValue("title", "<img src=x onerror=alert(1)>")).toEqual({
      text: "<img src=x onerror=alert(1)>",
    });

    // Date and enum fields use the canonical labels shared across the app.
    expect(formatActivityChangeValue("dueDate", "2027-01-15")).toEqual({ text: "Jan 15, 2027" });
    expect(formatActivityChangeValue("status", "in_review")).toEqual({ text: "In review" });
    expect(formatActivityChangeValue("fromStatus", "in_progress")).toEqual({ text: "In progress" });
    expect(formatActivityChangeValue("lifecycle", "on_hold")).toEqual({ text: "On hold" });
    expect(formatActivityChangeValue("health", "at_risk")).toEqual({ text: "At risk" });
    expect(formatActivityChangeValue("reportingMode", "retainer")).toEqual({ text: "Retainer" });
    expect(formatActivityChangeValue("priority", 1)).toEqual({ text: "P1 High" });
    expect(formatActivityChangeValue("channel", "whatsapp")).toEqual({ text: "WhatsApp" });
    expect(formatActivityChangeValue("kind", "external_url")).toEqual({ text: "Link" });
    expect(formatActivityChangeValue("state", "open")).toEqual({ text: "Open" });
    expect(formatActivityChangeValue("state", "timed_out")).toEqual({ text: "Timed out" });
    expect(formatActivityChangeValue("externalId", "pr:42")).toEqual({ text: "Pull request: #42" });
    expect(formatActivityChangeValue("externalId", "check:99")).toEqual({ text: "Check run: 99" });
  });
});
