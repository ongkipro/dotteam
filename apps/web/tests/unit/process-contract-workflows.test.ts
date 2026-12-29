import * as contract from "@dotteam/shared/contracts/workflows";
import { describe, expect, it } from "vitest";
import * as f from "../helpers/process-contract-fixture";

// TASK-195: workflow templates. A draft may be incomplete; the strict form is
// what gets published.

const VERSION = { expectedVersion: 1 };
const update = (draftSteps: unknown) => ({ draftSteps, ...VERSION });
const draftAccepts = (change: object) => f.accepts(contract.workflowUpdateRequestSchema, update([{ ...f.stepRequest, ...change }]));
const strictAccepts = (change: object) => f.accepts(contract.workflowStepPublishSchema, { ...f.stepRequest, ...change });
const items = (count: number, label = "Signed") => Array.from({ length: count }, (_, index) => ({ key: `item-${index}`, label }));

describe("frozen names and limits", () => {
  it("keeps every enum, limit and reason", () => {
    expect(contract.WORKFLOW_ACCESS).toEqual(["draft", "published"]);
    expect(contract.WORKFLOW_SCOPE_TYPES).toEqual(["team", "organization"]);
    expect(contract.WORKFLOW_EVIDENCE_RULES).toEqual(["none", "file", "external_url", "checklist", "any"]);
    expect(contract.WORKFLOW_APPROVER_ROLES).toEqual(["director", "cto"]);
    expect(contract.WORKFLOW_EDITABLE_FIELDS).toEqual(["name", "description", "draftSteps"]);
    const limits = Object.fromEntries(Object.entries(contract).filter(([, value]) => typeof value === "number"));
    expect(limits).toEqual({
      WORKFLOW_NAME_MAX_LENGTH: 120,
      WORKFLOW_DESCRIPTION_MAX_LENGTH: 2000,
      WORKFLOW_CHANGE_NOTE_MAX_LENGTH: 500,
      WORKFLOW_STEPS_MAX: 30,
      WORKFLOW_KEY_MAX_LENGTH: 64,
      WORKFLOW_STEP_TITLE_MAX_LENGTH: 120,
      WORKFLOW_INSTRUCTIONS_MAX_LENGTH: 5000,
      WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH: 500,
      WORKFLOW_CHECKLIST_ITEMS_MAX: 20,
      WORKFLOW_CHECKLIST_LABEL_MAX_LENGTH: 200,
      WORKFLOW_DUE_IN_DAYS_MAX: 365,
      WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH: 700_000,
      WORKFLOW_VERSIONS_LISTED_MAX: 50,
    });
    expect(contract.WORKFLOW_REJECTION_REASONS).toEqual({
      archived: "WORKFLOW_ARCHIVED",
      notArchived: "WORKFLOW_NOT_ARCHIVED",
      nothingToPublish: "NOTHING_TO_PUBLISH",
    });
  });
});

describe("steps of a draft and of a version", () => {
  it.each([
    ["draft", draftAccepts],
    ["strict", strictAccepts],
  ] as const)("have the same rules for lists, enums and numbers in the %s form", (_, accepts) => {
    expect(accepts({ checklist: items(20) })).toBe(true);
    expect(accepts({ checklist: items(21) })).toBe(false);
    expect(accepts({ checklist: [...items(1), ...items(1)] })).toBe(false);
    for (const evidenceRule of contract.WORKFLOW_EVIDENCE_RULES) expect(accepts({ evidenceRule }), evidenceRule).toBe(true);
    for (const evidenceRule of ["photo", null, undefined]) expect(accepts({ evidenceRule })).toBe(false);
    for (const approverRoles of [[], ["director"], ["cto"], ["cto", "director"]]) expect(accepts({ approverRoles })).toBe(true);
    for (const approverRoles of [["owner"], ["staff"], ["Director"], ["cto", "cto"], "cto", null]) expect(accepts({ approverRoles }), JSON.stringify(approverRoles)).toBe(false);
    for (const dueInDays of [null, 0, 365]) expect(accepts({ dueInDays })).toBe(true);
    for (const dueInDays of [-1, 366, 1.5, "2", undefined]) expect(accepts({ dueInDays }), String(dueInDays)).toBe(false);
  });

  it.each([
    ["draft step", (key: string) => draftAccepts({ stepKey: key })],
    ["draft item", (key: string) => draftAccepts({ checklist: [{ key, label: "Signed" }] })],
    ["strict step", (key: string) => strictAccepts({ stepKey: key })],
    ["strict item", (key: string) => strictAccepts({ checklist: [{ key, label: "Signed" }] })],
  ])("have a plain key of at most 64 characters: %s", (_, accepts) => {
    expect(accepts(crypto.randomUUID())).toBe(true);
    expect(accepts("k".repeat(64))).toBe(true);
    for (const key of ["k".repeat(65), "", " ", "a b", "a.b", "a\n", "é", "\"key\""]) expect(accepts(key), JSON.stringify(key)).toBe(false);
  });

  it("are at most 30, with every key used once", () => {
    const strict = contract.workflowStepsPublishSchema;
    expect(f.accepts(contract.workflowUpdateRequestSchema, update(f.steps(30)))).toBe(true);
    expect(f.accepts(contract.workflowUpdateRequestSchema, update(f.steps(31)))).toBe(false);
    expect(f.accepts(strict, f.steps(31))).toBe(false);
    const repeated = [...f.steps(2), ...f.steps(1)];
    expect(f.issuePaths(contract.workflowUpdateRequestSchema, update(repeated))).toEqual({ draftSteps: ["Use each step key only once."] });
    expect(f.issuePaths(strict, repeated)).toEqual({ "": ["Use each step key only once."] });
    expect(f.issuePaths(strict, [])).toEqual({ "": ["Add at least one step."] });
  });

  it("may be incomplete only in a draft", () => {
    for (const change of [{ title: "" }, { title: "   " }, { instructions: "" }, { instructions: " \n" }, { checklist: [] }, { checklist: items(1, "") }, { checklist: items(1, "   ") }]) {
      expect(draftAccepts(change), JSON.stringify(change)).toBe(true);
      expect(strictAccepts(change), JSON.stringify(change)).toBe(false);
    }
  });

  it("need checklist items only for the rule checklist", () => {
    for (const evidenceRule of contract.WORKFLOW_EVIDENCE_RULES) {
      expect(strictAccepts({ evidenceRule, checklist: [] }), evidenceRule).toBe(evidenceRule !== "checklist");
    }
  });

  it("report every problem at once with its step", () => {
    const steps = f.steps(31) as object[];
    steps[0] = { ...steps[0], title: "", instructions: "", checklist: [] };
    steps[3] = { ...steps[3], stepKey: "step-2", checklist: items(1, "") };
    expect(f.issuePaths(contract.workflowStepsPublishSchema, steps)).toEqual({
      "0.title": ["Enter a step title."],
      "0.instructions": ["Write the instructions."],
      "0.checklist": ["Add at least one checklist item."],
      "3.checklist.0.label": ["Name this item."],
      "": ["Use at most 30 steps.", "Use each step key only once."],
    });
  });

  it("link a document by id, by nothing or, in a draft, by what is stored", () => {
    for (const linkedDocument of [{ documentId: "document-1" }, null]) {
      expect(draftAccepts({ linkedDocument })).toBe(true);
      expect(strictAccepts({ linkedDocument })).toBe(true);
    }
    expect(draftAccepts({ linkedDocument: "keep" })).toBe(true);
    expect(strictAccepts({ linkedDocument: "keep" })).toBe(false);
    for (const linkedDocument of ["drop", "document-1", {}, undefined, { state: "restricted" }, f.step.linkedDocument]) {
      expect(draftAccepts({ linkedDocument }), JSON.stringify(linkedDocument)).toBe(false);
      expect(strictAccepts({ linkedDocument }), JSON.stringify(linkedDocument)).toBe(false);
    }
  });

  it("fit their column at every limit with every character escaped", () => {
    const text = (length: number) => '"'.repeat(length);
    const key = (index: number) => `${index}`.padStart(64, "k");
    const full = Array.from({ length: 30 }, (_, index) => ({
      stepKey: key(index),
      title: text(120),
      instructions: text(5000),
      expectedOutput: text(500),
      evidenceRule: "external_url",
      checklist: Array.from({ length: 20 }, (_item, item) => ({ key: key(item), label: text(200) })),
      approverRoles: ["director", "cto"],
      dueInDays: 365,
      linkedDocument: { documentId: text(128) },
    }));
    expect(contract.workflowUpdateRequestSchema.safeParse(update(full)).error).toBeUndefined();
    expect(contract.workflowStepsPublishSchema.safeParse(full).error).toBeUndefined();
    expect(JSON.stringify(full).length).toBeGreaterThan(600_000);
    expect(JSON.stringify(full).length).toBeLessThanOrEqual(contract.WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH);
  });
});

describe("steps in an answer", () => {
  it("have item labels that are empty only in a draft", () => {
    const step = { ...f.step, checklist: items(1, "") };
    expect(f.accepts(contract.workflowDraftStepSchema, step)).toBe(true);
    expect(f.accepts(contract.workflowStepSchema, step)).toBe(false);
  });
});

describe("linked document in an answer", () => {
  it("shows neither id nor title when it is restricted", () => {
    const linked = (value: unknown) => f.accepts(contract.workflowStepSchema, { ...f.step, linkedDocument: value });
    expect(linked({ state: "restricted" })).toBe(true);
    expect(linked(null)).toBe(true);
    expect(linked({ state: "restricted", documentId: "document-1" })).toBe(false);
    expect(linked({ state: "restricted", title: "Handbook" })).toBe(false);
    expect(linked({ state: "readable", documentId: "document-1" })).toBe(false);
    expect(linked("keep")).toBe(false);
  });
});

describe("answers for people who do not lead the scope", () => {
  const detail = (value: object) => f.accepts(contract.workflowDetailSchema, value);

  it.each<[string, object]>([
    ["a version of the working row", { version: 4 }],
    ["a time of the working row", { updatedAt: f.AT }],
    ["a draft", { draft: f.leaderWorkflow.draft }],
    ["an empty draft", { draft: null }],
    ["a name beside that of the version", { name: "Onboarding 2" }],
    ["unpublished changes", { unpublishedChanges: true }],
    ["nothing published", { published: null, versions: [] }],
  ])("hold no detail with %s", (_, leak) => {
    expect(detail(f.readerWorkflow)).toBe(true);
    expect(detail({ ...f.readerWorkflow, ...leak })).toBe(false);
  });

  it("allow nothing but a start", () => {
    for (const action of ["edit", "publish", "archive", "unarchive"]) {
      expect(detail({ ...f.readerWorkflow, allowedActions: { ...f.readerWorkflow.allowedActions, [action]: true } }), action).toBe(false);
    }
  });

  it("hold no trace of a draft in the list and after a command", () => {
    const item = (change: object) => f.accepts(contract.workflowListItemSchema, { ...f.readerWorkflowItem, ...change });
    expect(item({})).toBe(true);
    for (const leak of [{ version: 4 }, { updatedAt: f.AT }, { unpublishedChanges: false }, { published: null, canStart: false }, { stepCount: 0 }]) {
      expect(item(leak), JSON.stringify(leak)).toBe(false);
    }
    const answer = { ok: true, workflow: f.readerWorkflow, mutationId: "mutation-1" };
    expect(f.accepts(contract.workflowCommandResponseSchema, answer)).toBe(true);
    expect(f.accepts(contract.workflowCommandResponseSchema, { ...answer, version: 4 })).toBe(false);
    expect(f.accepts(contract.workflowCommandResponseSchema, { ...answer, workflow: f.leaderWorkflow })).toBe(false);
    expect(f.accepts(contract.workflowCommandResponseSchema, { ...answer, workflow: f.leaderWorkflow, version: 4 })).toBe(true);
  });
});

describe("state of a template", () => {
  const NONE = { edit: false, publish: false, archive: false, unarchive: false, start: false };
  const detail = (value: object) => f.accepts(contract.workflowDetailSchema, value);
  const unchanged = { ...f.leaderWorkflow, draft: { ...f.leaderWorkflow.draft, unpublishedChanges: false } };
  const neverPublished = { ...f.leaderWorkflow, published: null, versions: [] };

  it.each<[string, object, string[]]>([
    ["with a changed draft", f.leaderWorkflow, ["edit", "publish", "archive", "start"]],
    ["with an unchanged draft", unchanged, ["edit", "archive", "start"]],
    ["that was never published", neverPublished, ["edit", "publish", "archive"]],
    ["that is archived", { ...f.leaderWorkflow, archivedAt: f.AT }, ["unarchive"]],
    ["that a reader sees", f.readerWorkflow, ["start"]],
    ["that a reader sees archived", { ...f.readerWorkflow, archivedAt: f.AT }, []],
  ])("offers for a template %s only the actions it can take", (_, value, possible) => {
    expect(detail({ ...value, allowedActions: NONE })).toBe(true);
    for (const action of Object.keys(NONE)) {
      expect(detail({ ...value, allowedActions: { ...NONE, [action]: true } }), action).toBe(possible.includes(action));
    }
  });

  it.each([
    ["leader", f.leaderWorkflowItem],
    ["reader", f.readerWorkflowItem],
  ])("starts from the list of a %s only when published and not archived", (_, item) => {
    const listed = (change: object) => f.accepts(contract.workflowListItemSchema, { ...item, ...change });
    expect(listed({ archivedAt: f.AT, canStart: false })).toBe(true);
    expect(listed({ archivedAt: f.AT })).toBe(false);
  });

  it("always has unpublished changes while nothing is published", () => {
    const listed = (change: object) => f.accepts(contract.workflowListItemSchema, { ...f.leaderWorkflowItem, published: null, ...change });
    expect(listed({ canStart: false, unpublishedChanges: true })).toBe(true);
    expect(listed({ canStart: false, unpublishedChanges: false })).toBe(false);
    expect(listed({ canStart: true, unpublishedChanges: true })).toBe(false);
    const allowedActions = { ...NONE, edit: true };
    expect(detail({ ...neverPublished, allowedActions })).toBe(true);
    expect(detail({ ...neverPublished, allowedActions, draft: unchanged.draft })).toBe(false);
  });

  it.each([
    ["leader", f.leaderWorkflow],
    ["reader", f.readerWorkflow],
  ])("lists for a %s at most 50 versions, the published one first", (_, workflow) => {
    const versions = (count: number, newest: number) =>
      Array.from({ length: count }, (_item, index) => ({ ...f.versionItem, version: newest - index, changeNote: "Shorter" }));
    const published = { ...f.versionDetail, version: 60, changeNote: "Shorter" };
    expect(detail({ ...workflow, published, versions: versions(50, 60) })).toBe(true);
    expect(detail({ ...workflow, published, versions: versions(51, 60) })).toBe(false);
    expect(detail({ ...workflow, published, versions: versions(50, 59) })).toBe(false);
    expect(detail({ ...workflow, versions: [] })).toBe(false);
  });

  const shown = (count: number) => Array.from({ length: count }, (_, index) => ({ ...f.step, stepKey: `step-${index}` }));
  it("shows at most 30 steps of a draft, each key once", () => {
    const draft = (steps: object[]) => detail({ ...f.leaderWorkflow, draft: { ...f.leaderWorkflow.draft, steps } });
    expect(draft(shown(30))).toBe(true);
    expect(draft(shown(31))).toBe(false);
    expect(draft([...shown(2), ...shown(1)])).toBe(false);
  });

  it("shows each step key of a version once", () => {
    const version = (steps: object[]) => f.accepts(contract.workflowVersionDetailSchema, { ...f.versionDetail, steps, stepCount: steps.length });
    expect(version(shown(30))).toBe(true);
    expect(version([...shown(2), ...shown(1)])).toBe(false);
  });

  it.each([
    ["leader", f.leaderWorkflowItem],
    ["reader", f.readerWorkflowItem],
  ])("counts at most 30 steps in the list of a %s", (_, item) => {
    expect(f.accepts(contract.workflowListItemSchema, { ...item, stepCount: 30 })).toBe(true);
    expect(f.accepts(contract.workflowListItemSchema, { ...item, stepCount: 31 })).toBe(false);
  });

  it("has a note on every version after the first, and the steps it counts", () => {
    for (const [schema, value] of [
      [contract.workflowVersionItemSchema, f.versionItem],
      [contract.workflowVersionDetailSchema, f.versionDetail],
    ] as const) {
      expect(f.accepts(schema, { ...value, version: 2 })).toBe(false);
      expect(f.accepts(schema, { ...value, version: 2, changeNote: "" })).toBe(false);
      expect(f.accepts(schema, { ...value, version: 2, changeNote: "Shorter" })).toBe(true);
    }
    expect(f.accepts(contract.workflowVersionDetailSchema, { ...f.versionDetail, stepCount: 2 })).toBe(false);
    for (const stepCount of [0, 31]) expect(f.accepts(contract.workflowVersionItemSchema, { ...f.versionItem, stepCount })).toBe(false);
  });
});

describe("requests", () => {
  it("have no place for a version, an owner or other steps", () => {
    for (const change of [{ scope: { scopeType: "organization" } }, { steps: [] }, { approverRoles: [] }]) {
      expect(f.accepts(contract.workflowUpdateRequestSchema, { name: "Onboarding", ...change, ...VERSION })).toBe(false);
    }
    expect(f.accepts(contract.workflowCreateRequestSchema, { scope: { scopeType: "organization" }, name: "Onboarding", draftSteps: [] })).toBe(false);
  });

  it("take no other archive filter than include", () => {
    for (const archived of ["only", "true", ""]) {
      expect(f.issuePaths(contract.workflowListQuerySchema, { archived })).toHaveProperty("archived");
    }
  });
});
