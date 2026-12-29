import { describe, expect, it } from "vitest";
import { validateGuardedCreate, type GuardedResourceTable } from "../../src/db/guarded-columns";
import {
  PROCESS_CONDITION_KEYS, PROCESS_CONDITION_KINDS, PROCESS_CONDITION_TARGETS, followsProcessOrder, processConditionRank, validateProcessCondition, type ProcessConditionKind, type ProcessRank,
} from "../../src/db/guarded-process-conditions";
import { validateCompositeStepRootConditions, validateGuardedRootConditions } from "../../src/db/guarded-root-conditions";

// TASK-136: the step of `KP-R2` that each condition of Register B belongs to,
// and the shape of the conditions that a caller fills in.

const REGISTER_B: Record<ProcessRank, readonly string[]> = {
  access: ["actor_reads_scope", "actor_reads_document", "actor_reads_draft", "actor_reads_workflow", "actor_reads_intake", "saved_view_owned", "workflow_usable_in_scope"],
  right: [
    "actor_leads_scope", "actor_leads_intake", "actor_is_leader", "actor_edits_document", "actor_edits_intake",
    "actor_works_on_run", "actor_manages_run", "actor_decides_step", "actor_skips_step", "actor_moves_run",
  ],
  absent: ["row_present", "document_task_present", "document_attachment_present"],
  conflict: ["document_base_revision_matches", "workflow_version_is_latest"],
  state: [
    "scope_open", "intake_has_project", "intake_project_open", "row_in_statuses", "intake_editable", "intake_project_free", "run_accepts_work", "not_archived", "is_archived",
    "document_publishable", "workflow_publishable", "below_document_limit", "no_open_child_documents", "step_evidence_present", "step_checklist_closed", "scope_change_base_valid",
  ],
  reference: [
    "scope_members_eligible", "document_place_valid", "target_project_led", "target_project_open", "publish_note_present", "client_name_free",
    "documents_linkable", "task_linkable", "file_revision_linkable", "client_linkable", "below_limit",
  ],
};

describe("steps of KP-R2", () => {
  it("place every condition where Register B lists it, in its order", () => {
    // On a table without a rule of its own.
    const ranked = Object.keys(REGISTER_B).map((rank) => [rank, PROCESS_CONDITION_KINDS.filter((kind) => processConditionRank(kind, "document") === rank)]);
    expect(Object.fromEntries(ranked)).toEqual(REGISTER_B);
  });

  it.each([
    ["actor_is_leader", "client", {}, "access"],
    ["actor_is_leader", "client_contact", {}, "access"],
    ["actor_is_leader", "intake_item", {}, "right"],
    ["actor_is_owner", "workspace_module", {}, "access"],
    ["actor_sees_project", "project", {}, "access"],
    ["actor_sees_project", "task", {}, "reference"],
    ["client_name_free", "client", { status: "active" }, "state"],
    ["client_name_free", "client", { name: "Acme" }, "reference"],
    ["client_name_free", "client", { name: "Acme", name_normalized: "acme" }, "reference"],
    ["project_owner_approval_satisfied", "scope_change", {}, "right"],
    ["eligible_project_owner_of_row", "project", {}, "right"],
    ["eligible_task_member", "task", {}, "reference"],
    ["project_accepts_task_writes", "task", {}, "state"],
    ["milestone_in_statuses", "milestone", {}, "state"],
  ] as [string, GuardedResourceTable, object, ProcessRank][])("%s on %s with %o is %s", (kind, table, changes, rank) => {
    expect(processConditionRank(kind, table, changes as Record<string, unknown>)).toBe(rank);
  });

  it("apply to the new roots and conditions only", () => {
    expect(followsProcessOrder(["task"], ["actor_sees_project"])).toBe(false);
    expect(followsProcessOrder(["project"], ["project_owner_approval_satisfied"])).toBe(false);
    expect(followsProcessOrder(["task", "intake_item"], [])).toBe(true);
    expect(followsProcessOrder(["project"], ["client_linkable"])).toBe(true);
  });
});

describe("the name of a new client", () => {
  it("is always a reference: a create cannot name the status that makes it a state", () => {
    const values = { name: "Acme", name_normalized: "acme" };
    expect(validateGuardedCreate("client", values, undefined)).toEqual([]);
    expect(validateGuardedCreate("client", { ...values, status: "active" } as never, undefined).map(({ field }) => field)).toEqual(["values.status"]);
  });
});

describe("conditions that a caller fills in", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, index) => `id-${index}`);
  const long = "x".repeat(300);
  const refused: [ProcessConditionKind, GuardedResourceTable, object][] = [
    ...[0, 1.5, "1", undefined].map((baseRevision) => ["document_base_revision_matches", "document", { baseRevision }] as [ProcessConditionKind, GuardedResourceTable, object]),
    ...["yes", 1, undefined].map((hasNote) => ["publish_note_present", "document", { hasNote }] as [ProcessConditionKind, GuardedResourceTable, object]),
    ["below_limit", "document", { list: "step_evidence" }],
    ["below_limit", "document", { list: "toString" }],
    ["row_in_statuses", "client", { statuses: ["captured"] }],
    ["row_in_statuses", "client", { statuses: [] }],
    ["row_in_statuses", "client", { statuses: ["active", "active"] }],
    ["scope_members_eligible", "workflow_run", { userIds: ids(32) }],
    ["scope_members_eligible", "workflow_run", { userIds: [] }],
    ["scope_members_eligible", "workflow_run", { userIds: ["same", "same"] }],
    ["scope_members_eligible", "workflow_run", { userIds: "staff" }],
    ["documents_linkable", "workflow", { documentIds: ids(31) }],
    ["documents_linkable", "workflow", { documentIds: [long] }],
    ["task_linkable", "document", { taskId: "" }],
    ["file_revision_linkable", "document", { fileRevisionId: long }],
    ["document_task_present", "document", {}],
    ["document_attachment_present", "document", { attachmentId: 1 }],
  ];
  it.each(refused)("%s on %s refuses %o", (kind, table, fields) => {
    const errors = validateProcessCondition(kind, { kind, ...fields }, table, "rootConditions[0]");
    expect(errors).toHaveLength(1);
  });

  // Every kind with a field, on a table that takes it, refuses a planted text without saying it.
  const filled = PROCESS_CONDITION_KINDS.flatMap((kind) => {
    const [, field] = PROCESS_CONDITION_KEYS[kind];
    const [table] = PROCESS_CONDITION_TARGETS[kind].update ?? [];
    return field === undefined || table === undefined ? [] : [{ kind, field, table }];
  });
  it.each(filled)("$kind never repeats what stands in $field", ({ kind, field, table }) => {
    for (const planted of [long, [long], { [long]: long }]) {
      const errors = validateProcessCondition(kind, { kind, [field]: planted }, table, "rootConditions[0]");
      expect(errors.map((error) => error.field)).toEqual([`rootConditions[0].${field}`]);
      expect(JSON.stringify(errors)).not.toContain(long);
    }
  });

  it("have a planted text for all ten of them", () => {
    expect(filled).toHaveLength(10);
  });

  it("take the most that a command can need: 31 people and 30 documents", () => {
    expect(validateProcessCondition("scope_members_eligible", { userIds: ids(31) }, "workflow_run", "at")).toEqual([]);
    expect(validateProcessCondition("documents_linkable", { documentIds: ids(30) }, "workflow", "at")).toEqual([]);
    expect(validateProcessCondition("row_in_statuses", { statuses: ["active", "archived"] }, "client", "at")).toEqual([]);
  });

  it("refuse a table, a field and a kind that do not belong together", () => {
    expect(validateGuardedRootConditions("client", [{ kind: "scope_open" }] as never)).toHaveLength(1);
    expect(validateGuardedRootConditions("document", [{ kind: "scope_open", taskId: "x" }] as never)).toHaveLength(1);
    expect(validateCompositeStepRootConditions("client", [{ kind: "scope_open" }] as never, "steps[0].rootConditions")).toHaveLength(1);
    expect(validateCompositeStepRootConditions("document", [{ kind: "scope_open" }], "steps[0].rootConditions")).toEqual([]);
  });
});
