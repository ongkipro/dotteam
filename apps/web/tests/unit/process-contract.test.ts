import { patRouteAccess } from "@dotteam/shared/contracts/integrations";
import * as documents from "@dotteam/shared/contracts/documents";
import * as modules from "@dotteam/shared/contracts/modules";
import * as scopes from "@dotteam/shared/contracts/resource-scope";
import * as runs from "@dotteam/shared/contracts/workflow-runs";
import * as workflows from "@dotteam/shared/contracts/workflows";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as f from "../helpers/process-contract-fixture";

// TASK-195: the contracts of scopes, modules, documents, templates and runs
// (`shared.resource-scope`, `shared.knowledge-contracts`,
// `shared.workflow-contracts`). This file covers what all of them share; the
// rules of each have their own file.

const CONTRACTS = { ...scopes, ...modules, ...documents, ...workflows, ...runs };
const page = (item: object) => ({ ok: true, items: [item], nextCursor: null });
const VERSION = { expectedVersion: 1 };
const committed = { version: 2, mutationId: "mutation-1" };
const teamBody = { scopeType: "team", teamId: "team-1" };
const projectBody = { scopeType: "project", projectId: "project-1" };

/** Valid values of every request, response and record; the first word is the file. */
const FIXTURES: Record<string, [schema: z.ZodType, ...values: (object | string)[]]> = {
  "scope: scope": [scopes.resourceScopeSchema, { scopeType: "project", projectId: "project-1" }, teamBody, { scopeType: "organization" }],
  "scope: label": [scopes.resourceScopeLabelSchema, f.projectScope, f.teamScope, f.organizationScope],
  "scope: list query": [scopes.resourceScopeListQuerySchema, {}, { q: "site", teamId: "team-1" }],
  "scope: list": [
    scopes.resourceScopeListResponseSchema,
    {
      ok: true,
      organization: { canLead: false, acceptsWrites: true },
      teams: [{ id: "team-1", name: "Studio", canLead: true, acceptsWrites: true }],
      projects: [{ id: "project-1", name: "Site", canLead: true, acceptsWrites: false }],
      truncated: true,
    },
    { ok: true, organization: null, teams: [], projects: [], truncated: false },
  ],
  "scope: people query": [scopes.resourceScopePeopleQuerySchema, { scopeType: "organization" }, { ...teamBody, q: "ayu" }, projectBody],
  "scope: member": [scopes.resourceScopeMemberSchema, { ...f.person, role: "staff" }, { ...f.person, name: "", role: "staff" }],
  "scope: people": [scopes.resourceScopePeopleResponseSchema, page({ ...f.person, role: "owner" }), page({ ...f.person, name: "", role: "owner" })],
  "module: list": [modules.moduleRegistryResponseSchema, { ok: true, enabled: ["knowledge"] }, { ok: true, enabled: [] }],
  "module: entry": [modules.moduleRegistryEntrySchema, { id: "clients", enabled: false, version: 1 }],
  "module: settings": [modules.moduleRegistrySettingsResponseSchema, { ok: true, modules: [{ id: "clients", enabled: true, version: 1 }] }],
  "module: switch": [modules.moduleRegistrySwitchRequestSchema, { enabled: true, ...VERSION }, { enabled: false, ...VERSION }],
  "module: switched": [
    modules.moduleRegistrySwitchResponseSchema,
    { ok: true, module: { id: "requests", enabled: true, version: 2 }, ...committed },
    { ok: true, module: { id: "requests", enabled: true, version: 1 }, version: 1, mutationId: null },
  ],
  "document: publication": [documents.documentPublicationSchema, f.publication],
  "document: publication of a draft reader": [documents.documentDraftReaderPublicationSchema, f.draftReaderPublication],
  "document: outline query": [documents.documentOutlineQuerySchema, { scopeType: "organization" }, { ...teamBody, archived: "include" }, projectBody],
  "document: node": [
    documents.documentNodeSchema,
    f.draftNode,
    { ...f.draftNode, published: null },
    { ...f.draftNode, unpublishedChanges: false, parentDocumentId: "document-0", reviewDueOn: null },
    f.publishedNode,
  ],
  "document: outline": [documents.documentOutlineResponseSchema, { ok: true, items: [f.draftNode, f.publishedNode] }, { ok: true, items: [] }],
  "document: attachment": [documents.documentAttachmentSchema, f.draftReaderDocument.attachments[0]!],
  "document: actions": [documents.documentAllowedActionsSchema, f.NO_DOCUMENT_ACTIONS],
  "document: detail": [
    documents.documentDetailSchema,
    f.draftReaderDocument,
    f.publishedReaderDocument,
    { ...f.draftReaderDocument, title: "Handbook", currentRevision: 1, draft: null, allowedActions: f.NO_DOCUMENT_ACTIONS },
    { ...f.draftReaderDocument, parent: { id: "document-0", title: "Root" }, linkedTasks: [], attachments: [], usedInWorkflows: [] },
  ],
  "document: read": [documents.documentDetailResponseSchema, { ok: true, document: f.publishedReaderDocument }],
  "document: version": [
    documents.documentVersionResponseSchema,
    { ok: true, access: "draft", publication: f.draftReaderPublication },
    { ok: true, access: "published", publication: f.publication },
  ],
  "document: revision item": [documents.documentRevisionItemSchema, revisionItem(null), revisionItem(publicationStamp())],
  "document: version item": [documents.documentVersionItemSchema, versionItemOf(f.publication)],
  "document: history": [
    documents.documentHistoryResponseSchema,
    { ...page(revisionItem(null)), access: "draft" },
    { ...page(versionItemOf(f.publication)), access: "published" },
  ],
  "document: revision": [documents.documentRevisionResponseSchema, { ok: true, revision: { ...revisionItem(null), bodyMarkdown: "" } }],
  "document: create": [
    documents.documentCreateRequestSchema,
    { scope: teamBody, title: "Handbook", bodyMarkdown: "" },
    { scope: { scopeType: "organization" }, parentDocumentId: "document-1", title: "Handbook", bodyMarkdown: "# Hello" },
    { scope: teamBody, parentDocumentId: null, title: "Handbook", bodyMarkdown: "" },
  ],
  "document: update": [
    documents.documentUpdateRequestSchema,
    { parentDocumentId: null, ...VERSION },
    { ownerUserId: "user-2", ...VERSION },
    { reviewDueOn: null, ...VERSION },
    { reviewDueOn: "2027-01-03", ...VERSION },
  ],
  "document: save": [documents.documentSaveRequestSchema, { baseRevision: 1, title: "Handbook", bodyMarkdown: "", ...VERSION }],
  "document: publish": [documents.documentPublishRequestSchema, { revision: 1, ...VERSION }, { revision: 2, changeNote: "New rule", ...VERSION }],
  "document: restore": [documents.documentRestoreRequestSchema, { publishedVersion: 1, changeNote: "Restored version 1", ...VERSION }],
  "document: versioned": [documents.documentVersionedRequestSchema, VERSION],
  "document: task link": [documents.documentTaskLinkRequestSchema, { taskId: "task-1", ...VERSION }],
  "document: attach": [documents.documentAttachRequestSchema, { fileRevisionId: "revision-1", ...VERSION }, { fileRevisionId: "revision-1", label: "Photo", ...VERSION }],
  "document: command": [
    documents.documentCommandResponseSchema,
    { ok: true, document: f.draftReaderDocument, ...committed },
    { ok: true, document: f.draftReaderDocument, version: 1, mutationId: null },
    { ok: true, document: f.publishedReaderDocument, mutationId: "mutation-1" },
  ],
  "document: unarchived": [
    documents.documentUnarchiveResponseSchema,
    { ok: true, document: f.draftReaderDocument, ...committed, movedToTopLevel: true },
    { ok: true, document: f.publishedReaderDocument, mutationId: "mutation-1", movedToTopLevel: false },
  ],
  "document: removed": [documents.documentRemovalResponseSchema, { ok: true, id: "task-1", status: "removed" }],
  "workflow: scope": [workflows.workflowScopeSchema, teamBody, { scopeType: "organization" }],
  "workflow: scope label": [workflows.workflowScopeLabelSchema, f.teamScope, f.organizationScope],
  "workflow: key": [workflows.workflowKeySchema, "0b0c7f0e-6a4c-4a53-9d53-0d1a0b6f2c11"],
  "workflow: draft step sent": [
    workflows.workflowDraftStepRequestSchema,
    f.stepRequest,
    { ...f.stepRequest, linkedDocument: "keep" },
    { ...f.stepRequest, title: "", instructions: "", expectedOutput: "", checklist: [], approverRoles: [], dueInDays: null, linkedDocument: null },
    { ...f.stepRequest, checklist: [{ key: "item-1", label: "" }] },
  ],
  "workflow: strict step": [
    workflows.workflowStepPublishSchema,
    f.stepRequest,
    { ...f.stepRequest, evidenceRule: "none", expectedOutput: "", checklist: [], approverRoles: [], dueInDays: 0, linkedDocument: null },
  ],
  "workflow: strict steps": [workflows.workflowStepsPublishSchema, f.steps(1), f.steps(30)],
  "workflow: linked document": [workflows.workflowLinkedDocumentSchema, f.step.linkedDocument, { state: "restricted" }],
  "workflow: draft step": [workflows.workflowDraftStepSchema, f.step, { ...f.step, title: "", instructions: "", checklist: [], linkedDocument: null }],
  "workflow: step": [workflows.workflowStepSchema, f.step, { ...f.step, linkedDocument: { state: "restricted" }, dueInDays: null }],
  "workflow: list query": [workflows.workflowListQuerySchema, {}, { ...teamBody, archived: "include", q: "on" }, { scopeType: "team" }],
  "workflow: list item": [
    workflows.workflowListItemSchema,
    f.leaderWorkflowItem,
    { ...f.leaderWorkflowItem, published: null, unpublishedChanges: true, canStart: false, stepCount: 0 },
    f.readerWorkflowItem,
  ],
  "workflow: list": [workflows.workflowListResponseSchema, page(f.leaderWorkflowItem), page(f.readerWorkflowItem)],
  "workflow: version item": [workflows.workflowVersionItemSchema, f.versionItem, { ...f.versionItem, version: 2, changeNote: "Shorter" }],
  "workflow: version": [workflows.workflowVersionDetailSchema, f.versionDetail],
  "workflow: version read": [workflows.workflowVersionResponseSchema, { ok: true, version: f.versionDetail }],
  "workflow: actions": [workflows.workflowAllowedActionsSchema, f.readerWorkflow.allowedActions],
  "workflow: detail": [
    workflows.workflowDetailSchema,
    f.leaderWorkflow,
    f.readerWorkflow,
    { ...f.leaderWorkflow, published: null, versions: [], allowedActions: { ...f.readerWorkflow.allowedActions, start: false } },
  ],
  "workflow: read": [workflows.workflowDetailResponseSchema, { ok: true, workflow: f.readerWorkflow }],
  "workflow: create": [workflows.workflowCreateRequestSchema, { scope: teamBody, name: "Onboarding" }, { scope: teamBody, name: "Onboarding", description: "" }],
  "workflow: update": [
    workflows.workflowUpdateRequestSchema,
    { name: "Onboarding", ...VERSION },
    { description: "", ...VERSION },
    { draftSteps: [], ...VERSION },
    { draftSteps: f.steps(30), ...VERSION },
  ],
  "workflow: publish": [workflows.workflowPublishRequestSchema, VERSION, { changeNote: "Shorter", ...VERSION }],
  "workflow: versioned": [workflows.workflowVersionedRequestSchema, VERSION],
  "workflow: command": [
    workflows.workflowCommandResponseSchema,
    { ok: true, workflow: f.leaderWorkflow, ...committed },
    { ok: true, workflow: f.leaderWorkflow, version: 1, mutationId: null },
    { ok: true, workflow: f.readerWorkflow, mutationId: "mutation-1" },
  ],
  "run: list query": [
    runs.workflowRunListQuerySchema,
    {},
    { state: "closed", scopeType: "project", projectId: "project-1", workflowId: "workflow-1", q: "ayu" },
    { person: "me", overdue: "true", needsPerson: "true" },
    teamBody,
    { scopeType: "team" },
  ],
  "run: list item": [
    runs.workflowRunListItemSchema,
    f.runItem,
    { ...f.runItem, status: "completed", currentStep: null, overdue: false },
    { ...f.runItem, workflow: { ...f.runItem.workflow, id: null }, currentStep: { ...f.currentStep, dueOn: null }, overdue: false },
  ],
  "run: list": [runs.workflowRunListResponseSchema, page(f.runItem)],
  "run: action": [runs.workflowRunActionSchema, { allowed: true, reason: null }, { allowed: false, reason: null }, { allowed: false, reason: "STEP_PROOF_MISSING" }],
  "run: proof": [
    runs.workflowRunEvidenceSchema,
    { ...f.evidence, kind: "file_revision", file: f.file },
    { ...f.evidence, kind: "external_url", url: "https://example.test/x", label: "Contract", withdrawnAt: f.AT },
  ],
  "run: tick": [runs.workflowRunCheckSchema, { attempt: 1, itemKey: "item-1", checkedBy: f.person, checkedAt: f.AT }],
  "run: step actions": [runs.workflowRunStepActionsSchema, f.stepActions()],
  "run: actions": [runs.workflowRunActionsSchema, f.runActions()],
  "run: step": [
    runs.workflowRunStepSchema,
    ...(["pending", "active", "in_review", "completed", "skipped", "failed", "superseded"] as const).map((status) => f.runStep(status)),
    f.runStep("active", {
      dueOn: "2026-12-29",
      evidence: [{ ...f.evidence, kind: "file_revision", file: f.file }],
      checks: [{ attempt: 1, itemKey: "item-1", checkedBy: f.person, checkedAt: f.AT }],
    }),
  ],
  "run: detail": [
    runs.workflowRunDetailSchema,
    ...(Object.keys(f.RUN_STATES) as f.RunStatus[]).map((status) => f.run(status)),
    f.run("active", { newerVersion: null, workflow: { id: null, name: "Onboarding", version: 1 } }),
  ],
  "run: read": [runs.workflowRunDetailResponseSchema, { ok: true, run: f.run("active") }],
  "run: event": [
    runs.workflowRunEventSchema,
    f.runEvent,
    { ...f.runEvent, kind: "step_returned", step: { id: "run-step-1", title: "Send" }, reason: "Wrong file" },
    { ...f.runEvent, kind: "run_migrated", reason: "Shorter", fromVersion: 1, toVersion: 3 },
  ],
  "run: events": [runs.workflowRunEventListResponseSchema, page(f.runEvent)],
  "run: create": [
    runs.workflowRunCreateRequestSchema,
    { workflowId: "workflow-1", workflowVersion: 1, scope: { scopeType: "organization" }, name: "Onboarding Ayu" },
    { workflowId: "workflow-1", workflowVersion: 2, scope: teamBody, name: "Onboarding", ownerUserId: "user-1", people: [{ stepKey: "step-1", userId: "user-2" }] },
  ],
  "run: update": [runs.workflowRunUpdateRequestSchema, { name: "New name", ...VERSION }, { ownerUserId: "user-2", ...VERSION }],
  "run: transition": [
    runs.workflowRunTransitionRequestSchema,
    { action: "pause", reason: "Waiting", ...VERSION },
    { action: "resume", ...VERSION },
    { action: "cancel", reason: "Stopped", ...VERSION },
    { action: "migrate", targetVersion: 2, reason: "Shorter", ...VERSION },
  ],
  "run: step transition": [
    runs.workflowRunStepTransitionRequestSchema,
    ...["complete", "submit", "approve", "retry"].map((action) => ({ action, ...VERSION })),
    ...["return", "fail", "skip"].map((action) => ({ action, reason: "Because", ...VERSION })),
  ],
  "run: assignee": [runs.workflowRunAssigneeRequestSchema, { userId: "user-2", ...VERSION }],
  "run: ticks": [runs.workflowRunChecksRequestSchema, { checkedItemKeys: [], ...VERSION }, { checkedItemKeys: ["item-1", "item-2"], ...VERSION }],
  "run: proof sent": [
    runs.workflowRunEvidenceRequestSchema,
    { kind: "file_revision", fileRevisionId: "revision-1", ...VERSION },
    { kind: "external_url", url: "https://example.test/x", label: "Contract", ...VERSION },
  ],
  "run: withdraw": [runs.workflowRunWithdrawRequestSchema, VERSION],
  "run: command": [
    runs.workflowRunCommandResponseSchema,
    { ok: true, run: f.run("active"), ...committed },
    { ok: true, run: f.run("active"), version: 5, mutationId: null },
  ],
};

/** Texts that nobody has to type, search words, and names of people as the directory has them. */
const MAY_BE_EMPTY_IN_ANSWERS =
  /(^|\.)(q|bodyMarkdown|description|expectedOutput|label)$|^(draft\.steps|workflow\.draft\.steps|draftSteps)\.\*\.(title|instructions)$|(^|\.)(owner|assignee|actor|startedBy|publishedBy|savedBy|addedBy|checkedBy|submittedBy|finishedBy|approvedBy)\.name$/;
/** Fields without a `null` in every fixture that nests them; the record's own fixtures have it. */
const MAY_BE_NULL = /(^|\.)(dueInDays|linkedDocument|reviewDueOn|published|mutationId|newerVersion|activatedAt|workflow\.id)$/;
const MAY_BE_ZERO = /(^|\.)(byteSize|dueInDays|stepCount)$/;
/** Every field that may be left out; no answer has one. */
const OPTIONAL_FIELDS: Record<string, string[]> = {
  "scope: list query": ["q", "teamId"],
  "scope: people query": ["q"],
  "document: outline query": ["archived"],
  "document: create": ["parentDocumentId"],
  "document: publish": ["changeNote"],
  "document: attach": ["label"],
  "workflow: list query": ["archived", "q", "scopeType", "teamId"],
  "workflow: create": ["description"],
  "workflow: publish": ["changeNote"],
  "run: list query": ["needsPerson", "overdue", "person", "projectId", "q", "scopeType", "state", "teamId", "workflowId"],
  "run: create": ["ownerUserId", "people"],
  "run: proof sent": ["label"],
};

function publicationStamp() {
  const { version, changeNote, publishedBy, publishedAt } = f.publication;
  return { version, changeNote, publishedBy, publishedAt };
}
function versionItemOf(publication: typeof f.publication) {
  return { ...publicationStamp(), title: publication.title };
}
function revisionItem(publication: object | null) {
  const { revision, title, savedBy, savedAt } = f.draft;
  return { revision, title, savedBy, savedAt, publication };
}

describe("schema fixtures", () => {
  it("covers every schema of the five contracts", () => {
    const covered = new Set(Object.values(FIXTURES).map(([schema]) => schema));
    const missing = Object.entries(CONTRACTS)
      .filter(([name, value]) => name.endsWith("Schema") && !covered.has(value as z.ZodType))
      .map(([name]) => name);
    // Plain values; their rules are tested where they are used.
    expect(missing).toEqual(["resourceScopeIdSchema", "resourceScopeSearchTextSchema", "moduleRegistryIdSchema"]);
  });

  it.each(Object.entries(FIXTURES))("%s accepts its fixtures and refuses an unknown field at every level", (_, [schema, ...values]) => {
    for (const value of values) {
      expect(schema.safeParse(value).error).toBeUndefined();
      if (typeof value === "string") continue;
      for (const changed of f.withUnknownField(value)) {
        expect(schema.safeParse(changed).success, JSON.stringify(changed).slice(0, 300)).toBe(false);
      }
    }
  });

  it.each(Object.entries(FIXTURES))("%s refuses a missing, empty or malformed value in every field", (name, [schema, ...values]) => {
    const fields = values.map((value) => f.fieldsOf(value));
    const seen = (path: string, value: unknown) => fields.some((list) => list.some((field) => field.path === path && field.value === value));
    const accepted = new Set<string>();
    const optional = new Set<string>();
    values.forEach((_value, index) => {
      for (const { path, value, change } of fields[index]!) {
        const wrong: unknown[] = seen(path, null) || MAY_BE_NULL.test(path) ? [] : [null];
        if (f.accepts(schema, change(undefined))) optional.add(path);
        if (typeof value === "string" && !seen(path, "") && !MAY_BE_EMPTY_IN_ANSWERS.test(path)) wrong.push("");
        if (value === f.AT) wrong.push("2026-12-27 03:00:00");
        if (typeof value === "number") wrong.push(-1, 1.5, ...(MAY_BE_ZERO.test(path) ? [] : [0]));
        for (const bad of wrong) {
          if (f.accepts(schema, change(bad))) accepted.add(`${path}: ${JSON.stringify(bad)}`);
        }
      }
    });
    expect([...accepted]).toEqual([]);
    expect([...optional].sort()).toEqual(OPTIONAL_FIELDS[name] ?? []);
  });

  it.each(Object.entries(FIXTURES))("%s can be published as JSON Schema by the OpenAPI generator", (_, [schema]) => {
    expect(z.toJSONSchema(schema, { io: "input" })).toBeTypeOf("object");
  });

  it("sends every answer as it is, without a default or transform", () => {
    const inBothDirections = Object.entries(CONTRACTS).filter(([key]) => key.endsWith("Schema") && !/(Request|Query)Schema$/.test(key));
    expect(inBothDirections.length).toBeGreaterThan(40);
    for (const [name, schema] of inBothDirections) {
      expect(z.toJSONSchema(schema as z.ZodType, { io: "output" }), name).toEqual(z.toJSONSchema(schema as z.ZodType, { io: "input" }));
    }
  });

  it("starts every export with the noun of its file", () => {
    const nouns = [
      [scopes, /^(resourceScope|RESOURCE_SCOPE)/],
      [modules, /^(moduleRegistry|MODULE_REGISTRY)/],
      [documents, /^(document|DOCUMENT)/],
      [workflows, /^(workflow(?!Run)|WORKFLOW(?!_RUN_))/],
      [runs, /^(workflowRun|WORKFLOW_RUN)/],
    ] as const;
    for (const [contract, noun] of nouns) {
      expect(Object.keys(contract).filter((name) => !noun.test(name))).toEqual([]);
    }
    const names = nouns.flatMap(([contract]) => Object.keys(contract));
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it("gives every query as one flat object, whose fields the generator lists", () => {
    for (const [name, schema] of Object.entries(CONTRACTS).filter(([key]) => key.endsWith("QuerySchema"))) {
      expect(z.toJSONSchema(schema as z.ZodType, { io: "input" }).properties, name).toBeTypeOf("object");
    }
  });
});

describe("limits of request texts", () => {
  const field = (name: string) => {
    const [schema, ...values] = FIXTURES[name]!;
    return [schema, values.at(-1) as Record<string, unknown>] as const;
  };
  const step = (change: object) => ({ draftSteps: [{ ...f.stepRequest, ...change }], ...VERSION });
  const at = (name: string, key: string): [z.ZodType, (text: string) => object] => {
    const [schema, value] = field(name);
    return [schema, (text) => ({ ...value, [key]: text })];
  };
  type Text = [max: number, schema: z.ZodType, build: (text: string) => object];
  const reasons = (of: string, schema: z.ZodType, actions: string[]): Record<string, Text> =>
    Object.fromEntries(actions.map((action) => [`reason to ${action} a ${of}`, [500, schema, (reason) => ({ action, reason, ...VERSION })]]));
  const TEXTS: Record<string, Text> = {
    "document create title": [120, ...at("document: create", "title")],
    "document create body": [50_000, ...at("document: create", "bodyMarkdown")],
    "document save title": [120, ...at("document: save", "title")],
    "document save body": [50_000, ...at("document: save", "bodyMarkdown")],
    "document publish note": [500, ...at("document: publish", "changeNote")],
    "document restore note": [500, ...at("document: restore", "changeNote")],
    "attachment label": [120, ...at("document: attach", "label")],
    "workflow create name": [120, ...at("workflow: create", "name")],
    "workflow create description": [2000, ...at("workflow: create", "description")],
    "workflow name": [120, workflows.workflowUpdateRequestSchema, (name) => ({ name, ...VERSION })],
    "workflow description": [2000, workflows.workflowUpdateRequestSchema, (description) => ({ description, ...VERSION })],
    "workflow publish note": [500, ...at("workflow: publish", "changeNote")],
    "draft step title": [120, workflows.workflowUpdateRequestSchema, (title) => step({ title })],
    "draft step instructions": [5000, workflows.workflowUpdateRequestSchema, (instructions) => step({ instructions })],
    "draft step expected output": [500, workflows.workflowUpdateRequestSchema, (expectedOutput) => step({ expectedOutput })],
    "draft checklist label": [200, workflows.workflowUpdateRequestSchema, (label) => step({ checklist: [{ key: "item-1", label }] })],
    "strict step title": [120, ...at("workflow: strict step", "title")],
    "strict step instructions": [5000, ...at("workflow: strict step", "instructions")],
    "strict step expected output": [500, ...at("workflow: strict step", "expectedOutput")],
    "strict checklist label": [200, workflows.workflowStepPublishSchema, (label) => ({ ...f.stepRequest, checklist: [{ key: "item-1", label }] })],
    "run create name": [120, ...at("run: create", "name")],
    "run name": [120, runs.workflowRunUpdateRequestSchema, (name) => ({ name, ...VERSION })],
    ...reasons("run", runs.workflowRunTransitionRequestSchema, ["pause", "cancel"]),
    "reason to migrate a run": [500, runs.workflowRunTransitionRequestSchema, (reason) => ({ action: "migrate", targetVersion: 2, reason, ...VERSION })],
    ...reasons("step", runs.workflowRunStepTransitionRequestSchema, ["return", "fail", "skip"]),
    "proof label": [200, ...at("run: proof sent", "label")],
  };
  const ONE_LINE = /title|name|label/;
  const MAY_BE_EMPTY = /body|description|draft step|draft checklist|expected output|attachment label|proof label/;

  it.each(Object.entries(TEXTS))("bounds the %s in code points", (_, [max, schema, build]) => {
    // Two UTF-16 units, one code point.
    expect(schema.safeParse(build("😀".repeat(max))).error).toBeUndefined();
    expect(f.accepts(schema, build("😀".repeat(max + 1)))).toBe(false);
    expect(f.accepts(schema, build("a".repeat(max + 1)))).toBe(false);
  });

  it.each(Object.entries(TEXTS))("refuses text in the %s that cannot be stored or shown", (name, [, schema, build]) => {
    const refused = ["a\u0000b", "a\u0007b", "a\u001bb", "a\u007fb", "a\ud800b", "a\udc00b"];
    const breaks = ["a\tb", "a\nb", "a\r\nb"];
    for (const text of refused) expect(f.accepts(schema, build(text)), JSON.stringify(text)).toBe(false);
    for (const text of breaks) expect(f.accepts(schema, build(text)), JSON.stringify(text)).toBe(!ONE_LINE.test(name));
    if (ONE_LINE.test(name)) expect(f.accepts(schema, build("a\u2028b"))).toBe(false);
  });

  it.each(Object.entries(TEXTS))("knows whether the %s may be blank", (name, [, schema, build]) => {
    for (const text of ["", "   "]) expect(f.accepts(schema, build(text)), JSON.stringify(text)).toBe(MAY_BE_EMPTY.test(name));
  });

  it("trims titles, names, labels, notes and reasons, and keeps Markdown as typed", () => {
    expect(documents.documentSaveRequestSchema.parse({ baseRevision: 1, title: "  Handbook ", bodyMarkdown: "    code\n", ...VERSION })).toEqual({
      baseRevision: 1,
      title: "Handbook",
      bodyMarkdown: "    code\n",
      ...VERSION,
    });
    expect(documents.documentRestoreRequestSchema.parse({ publishedVersion: 1, changeNote: ` ${"n".repeat(500)}\n`, ...VERSION }).changeNote).toBe("n".repeat(500));
    expect(runs.workflowRunTransitionRequestSchema.parse({ action: "pause", reason: " Waiting ", ...VERSION })).toHaveProperty("reason", "Waiting");
    expect(workflows.workflowUpdateRequestSchema.parse(step({ title: " Send ", instructions: "  - a" })).draftSteps![0]).toMatchObject({ title: "Send", instructions: "  - a" });
  });

  it.each(["document create title", "document save title", "workflow create name", "workflow name", "run create name", "run name"])(
    "refuses a %s whose comparison key would not fit its column",
    (name) => {
      // NFKC turns this one code point into 18.
      const [, schema, build] = TEXTS[name]!;
      expect(f.accepts(schema, build("\ufdfa".repeat(26)))).toBe(true);
      expect(Object.values(f.issuePaths(schema, build("\ufdfa".repeat(27))))).toEqual([["Use fewer special characters."]]);
    },
  );

  const IDS: [string, z.ZodType, (id: unknown) => object][] = [
    ["project scope", scopes.resourceScopeSchema, (projectId) => ({ scopeType: "project", projectId })],
    ["team scope", scopes.resourceScopeSchema, (teamId) => ({ scopeType: "team", teamId })],
    ["template scope", workflows.workflowScopeSchema, (teamId) => ({ scopeType: "team", teamId })],
    ["scope of a new template", workflows.workflowCreateRequestSchema, (teamId) => ({ scope: { scopeType: "team", teamId }, name: "Onboarding" })],
    ["scope list team", scopes.resourceScopeListQuerySchema, (teamId) => ({ teamId })],
    ["people project", scopes.resourceScopePeopleQuerySchema, (projectId) => ({ scopeType: "project", projectId })],
    ["people team", scopes.resourceScopePeopleQuerySchema, (teamId) => ({ scopeType: "team", teamId })],
    ["outline team", documents.documentOutlineQuerySchema, (teamId) => ({ scopeType: "team", teamId })],
    ["outline project", documents.documentOutlineQuerySchema, (projectId) => ({ scopeType: "project", projectId })],
    ["parent of a new document", ...at("document: create", "parentDocumentId")] as [string, z.ZodType, (id: unknown) => object],
    ["parent", documents.documentUpdateRequestSchema, (parentDocumentId) => ({ parentDocumentId, ...VERSION })],
    ["document owner", documents.documentUpdateRequestSchema, (ownerUserId) => ({ ownerUserId, ...VERSION })],
    ["linked task", documents.documentTaskLinkRequestSchema, (taskId) => ({ taskId, ...VERSION })],
    ["attached file", documents.documentAttachRequestSchema, (fileRevisionId) => ({ fileRevisionId, ...VERSION })],
    ["template list team", workflows.workflowListQuerySchema, (teamId) => ({ scopeType: "team", teamId })],
    ["linked document", workflows.workflowUpdateRequestSchema, (documentId) => step({ linkedDocument: { documentId } })],
    ["strict linked document", workflows.workflowStepPublishSchema, (documentId) => ({ ...f.stepRequest, linkedDocument: { documentId } })],
    ["run list team", runs.workflowRunListQuerySchema, (teamId) => ({ scopeType: "team", teamId })],
    ["run list project", runs.workflowRunListQuerySchema, (projectId) => ({ scopeType: "project", projectId })],
    ["run list template", runs.workflowRunListQuerySchema, (workflowId) => ({ workflowId })],
    ["template to start", ...at("run: create", "workflowId")] as [string, z.ZodType, (id: unknown) => object],
    ["run owner to start", ...at("run: create", "ownerUserId")] as [string, z.ZodType, (id: unknown) => object],
    ["step person to start", runs.workflowRunCreateRequestSchema, (userId) => ({ ...field("run: create")[1], people: [{ stepKey: "step-1", userId }] })],
    ["run owner", runs.workflowRunUpdateRequestSchema, (ownerUserId) => ({ ownerUserId, ...VERSION })],
    ["step person", runs.workflowRunAssigneeRequestSchema, (userId) => ({ userId, ...VERSION })],
    ["proof file", runs.workflowRunEvidenceRequestSchema, (fileRevisionId) => ({ kind: "file_revision", fileRevisionId, ...VERSION })],
  ];
  it.each(IDS)("takes only a real id of at most 128 characters as %s", (_, schema, build) => {
    expect(f.accepts(schema, build("i".repeat(128)))).toBe(true);
    for (const id of ["i".repeat(129), "", "   ", 7]) expect(f.accepts(schema, build(id)), JSON.stringify(id)).toBe(false);
  });

  it.each([
    ["scopes", scopes.resourceScopeListQuerySchema, {}],
    ["people", scopes.resourceScopePeopleQuerySchema, { scopeType: "organization" }],
    ["templates", workflows.workflowListQuerySchema, {}],
    ["runs", runs.workflowRunListQuerySchema, {}],
  ] as [string, z.ZodType, object][])("bounds the search text of %s at 120 characters", (_, schema, query) => {
    expect(f.accepts(schema, { ...query, q: "q".repeat(120) })).toBe(true);
    expect(f.accepts(schema, { ...query, q: "q".repeat(121) })).toBe(false);
  });
});

describe("commands", () => {
  const CREATES = ["document: create", "workflow: create", "run: create"];
  const COMMANDS = Object.entries(FIXTURES).filter(([, [, ...values]]) =>
    values.every((value) => typeof value === "object" && "expectedVersion" in value),
  );

  it("knows every command that sends a version", () => {
    expect(COMMANDS.map(([name]) => name)).toEqual([
      "module: switch",
      "document: update", "document: save", "document: publish", "document: restore", "document: versioned", "document: task link", "document: attach",
      "workflow: update", "workflow: publish", "workflow: versioned",
      "run: update", "run: transition", "run: step transition", "run: assignee", "run: ticks", "run: proof sent", "run: withdraw",
    ]);
  });

  it.each(COMMANDS)("%s takes a whole version from 1", (_, [schema, ...values]) => {
    for (const value of values as object[]) {
      for (const expectedVersion of [0, -1, 1.5, "1", null, undefined]) {
        expect(f.issuePaths(schema, { ...value, expectedVersion }), String(expectedVersion)).toHaveProperty("expectedVersion");
      }
    }
  });

  it.each(CREATES)("%s has no version to send", (name) => {
    const [schema, value] = FIXTURES[name]!;
    expect(f.accepts(schema, { ...(value as object), ...VERSION })).toBe(false);
  });

  it.each([
    ["document", documents.documentUpdateRequestSchema],
    ["template", workflows.workflowUpdateRequestSchema],
    ["run", runs.workflowRunUpdateRequestSchema],
  ] as [string, z.ZodType][])("refuses to change nothing about a %s", (_, schema) => {
    expect(f.issuePaths(schema, VERSION)).toEqual({ "": ["Change at least one field."] });
  });

  it.each([
    "GET /api/v1/modules",
    "GET /api/v1/settings/modules",
    "PUT /api/v1/settings/modules/:moduleId",
    "GET /api/v1/resource-scopes",
    "GET /api/v1/resource-scopes/people",
    "GET /api/v1/documents",
    "POST /api/v1/documents",
    "GET /api/v1/documents/:documentId",
    "GET /api/v1/workflows",
    "POST /api/v1/workflows",
    "GET /api/v1/workflow-runs",
    "POST /api/v1/workflow-runs",
  ])("opens %s to no token scope", (route) => {
    expect(patRouteAccess(route)).toBeNull();
  });
});
