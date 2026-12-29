import { expect } from "vitest";
import { z } from "zod";

// Valid values and helpers for the process contract tests (TASK-195). Plain
// data: a test spreads a value and changes one thing.

export const AT = "2026-12-27T03:00:00Z";
export const person = { id: "user-1", name: "Ayu Example" };
export const other = { id: "user-2", name: "Budi Example" };
export const projectScope = { scopeType: "project", project: { id: "project-1", name: "Site" } };
export const teamScope = { scopeType: "team", team: { id: "team-1", name: "Studio" } };
export const organizationScope = { scopeType: "organization" };
export const file = {
  fileId: "file-1",
  revisionId: "revision-1",
  revisionNumber: 1,
  filename: "photo.png",
  contentType: "image/png",
  byteSize: 10,
  deleted: false,
};

/** `path.to.field` → messages of a refused value; fails when it is accepted. */
export function issuePaths(schema: z.ZodType, value: unknown): Record<string, string[]> {
  const result = schema.safeParse(value);
  expect(result.success, JSON.stringify(value)?.slice(0, 300)).toBe(false);
  const paths: Record<string, string[]> = {};
  for (const issue of result.error?.issues ?? []) (paths[issue.path.join(".")] ??= []).push(issue.message);
  return paths;
}

export const accepts = (schema: z.ZodType, value: unknown): boolean => schema.safeParse(value).success;

/** Copies of a value, each with one unknown field in one of its objects. */
export function withUnknownField(value: object): object[] {
  const nested = Object.entries(value).flatMap(([key, child]: [string, unknown]) =>
    typeof child === "object" && child !== null
      ? withUnknownField(child).map((changed) => {
          const copy = structuredClone(value) as Record<string, unknown>;
          copy[key] = changed;
          return Array.isArray(value) ? Object.values(copy) : copy;
        })
      : [],
  );
  return Array.isArray(value) ? nested : [{ ...value, unknown: true }, ...nested];
}

interface Field {
  /** Path with `*` for every array index. */
  path: string;
  value: unknown;
  /** The whole value with another value in this field. */
  change: (value: unknown) => unknown;
}
/** Every field at every level of a value, objects included. */
export function fieldsOf(root: unknown): Field[] {
  if (typeof root !== "object" || root === null) return [];
  return Object.entries(root).flatMap(([key, value]) => {
    const name = Array.isArray(root) ? "*" : key;
    const change = (next: unknown) => {
      const copy = (Array.isArray(root) ? [...root] : { ...root }) as Record<string, unknown>;
      copy[key] = next;
      return copy;
    };
    const nested = fieldsOf(value).map((field) => ({
      ...field,
      path: `${name}.${field.path}`,
      change: (next: unknown) => change(field.change(next)),
    }));
    return [{ path: name, value, change }, ...nested];
  });
}

// Documents ------------------------------------------------------------------

export const publication = {
  version: 1,
  title: "Handbook",
  changeNote: null,
  publishedBy: person,
  publishedAt: AT,
  bodyMarkdown: "# Hello",
};
export const draftReaderPublication = { ...publication, revision: 1, savedBy: other };
export const draft = { revision: 2, title: "Handbook 2", bodyMarkdown: "# Changed", savedBy: other, savedAt: AT };
export const NO_DOCUMENT_ACTIONS = {
  edit: false,
  changeDetails: false,
  publish: false,
  restore: false,
  archive: false,
  unarchive: false,
};
const documentBase = {
  id: "document-1",
  owner: person,
  needsReassignment: false,
  reviewDueOn: null,
  archivedAt: null,
  scope: teamScope,
  parent: null,
  readOnlyReason: null,
  linkedTasks: [{ id: "task-1", title: "Prepare", status: "backlog" }],
  attachments: [{ id: "attachment-1", label: "", file, addedBy: person, createdAt: AT }],
  usedInWorkflows: [{ id: "workflow-1", name: "Onboarding", version: 2 }],
};
/** Version 1 is published and revision 2 is a draft. */
export const draftReaderDocument = {
  ...documentBase,
  access: "draft",
  title: "Handbook 2",
  currentRevision: 2,
  published: draftReaderPublication,
  draft,
  allowedActions: { ...NO_DOCUMENT_ACTIONS, edit: true, changeDetails: true, publish: true, archive: true },
  version: 3,
  updatedAt: AT,
};
export const publishedReaderDocument = {
  ...documentBase,
  access: "published",
  published: publication,
  allowedActions: NO_DOCUMENT_ACTIONS,
};
const nodeBase = {
  id: "document-1",
  owner: person,
  needsReassignment: false,
  reviewDueOn: "2027-01-03",
  archivedAt: null,
  parentDocumentId: null,
  title: "Handbook",
  published: { version: 1, publishedAt: AT },
};
export const draftNode = { ...nodeBase, access: "draft", unpublishedChanges: true, updatedAt: AT };
export const publishedNode = { ...nodeBase, access: "published" };

// Templates ------------------------------------------------------------------

export const stepRequest = {
  stepKey: "step-1",
  title: "Send the contract",
  instructions: "Send it.",
  expectedOutput: "A signed copy",
  evidenceRule: "checklist",
  checklist: [{ key: "item-1", label: "Signed" }],
  approverRoles: ["director", "cto"],
  dueInDays: 2,
  linkedDocument: { documentId: "document-1" },
};
export const step = { ...stepRequest, linkedDocument: { state: "readable", documentId: "document-1", title: "Handbook" } };
export const steps = (count: number) => Array.from({ length: count }, (_, index) => ({ ...stepRequest, stepKey: `step-${index}` }));
export const versionItem = { version: 1, changeNote: null, stepCount: 1, publishedBy: person, publishedAt: AT };
export const versionDetail = { ...versionItem, name: "Onboarding", description: "", steps: [step] };
export const leaderWorkflow = {
  access: "draft",
  id: "workflow-1",
  scope: teamScope,
  archivedAt: null,
  versions: [versionItem],
  published: versionDetail,
  draft: { name: "Onboarding 2", description: "", steps: [step], unpublishedChanges: true },
  allowedActions: { edit: true, publish: true, archive: true, unarchive: false, start: true },
  version: 4,
  updatedAt: AT,
};
export const readerWorkflow = {
  access: "published",
  id: "workflow-1",
  scope: organizationScope,
  archivedAt: null,
  versions: [versionItem],
  published: versionDetail,
  allowedActions: { edit: false, publish: false, archive: false, unarchive: false, start: true },
};
const workflowItemBase = {
  id: "workflow-1",
  scope: teamScope,
  name: "Onboarding",
  stepCount: 1,
  archivedAt: null,
  canStart: true,
  published: { version: 1, publishedAt: AT },
};
export const leaderWorkflowItem = { ...workflowItemBase, access: "draft", unpublishedChanges: false, updatedAt: AT };
export const readerWorkflowItem = { ...workflowItemBase, access: "published" };

// Runs -----------------------------------------------------------------------

const YES = { allowed: true, reason: null };
const NO = { allowed: false, reason: null };
export const STEP_ACTIONS = [
  "complete", "submit", "approve", "return", "fail", "retry", "skip", "changePerson", "check", "addEvidence", "withdrawEvidence",
] as const;
export const RUN_ACTIONS = ["rename", "changeOwner", "pause", "resume", "cancel", "migrate"] as const;
const actions = (names: readonly string[], allowed: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, allowed.includes(name) ? YES : NO]));
export const stepActions = (...allowed: (typeof STEP_ACTIONS)[number][]) => actions(STEP_ACTIONS, allowed);
export const runActions = (...allowed: (typeof RUN_ACTIONS)[number][]) => actions(RUN_ACTIONS, allowed);

/** Fields that belong to each step status. */
const STEP_STATES = {
  pending: {},
  active: { activatedAt: AT },
  in_review: { activatedAt: AT, submittedBy: person, submittedAt: AT },
  completed: { activatedAt: AT, finishedBy: person, finishedAt: AT },
  skipped: { activatedAt: AT, finishedBy: person, finishedAt: AT, skipReason: "Not needed" },
  failed: { activatedAt: AT, finishedBy: person, finishedAt: AT },
  superseded: { setAside: true },
} as const;
export type StepStatus = keyof typeof STEP_STATES;
export const runStep = (status: StepStatus, changes: object = {}) => ({
  ...step,
  id: `run-step-${status}`,
  position: 1,
  setAside: false,
  attempt: 1,
  assignee: person,
  needsReassignment: false,
  activatedAt: null,
  dueOn: null,
  submittedBy: null,
  submittedAt: null,
  finishedBy: null,
  finishedAt: null,
  approvedBy: null,
  skipReason: null,
  evidence: [],
  checks: [],
  allowedActions: stepActions(),
  ...STEP_STATES[status],
  status,
  ...changes,
});
export const evidence = {
  id: "evidence-1",
  attempt: 1,
  label: "",
  addedBy: person,
  createdAt: AT,
  withdrawnAt: null,
};
const runBase = {
  id: "run-1",
  name: "Onboarding Ayu",
  scope: projectScope,
  projectClosed: false,
  workflow: { id: "workflow-1", name: "Onboarding", version: 1 },
  owner: person,
  needsReassignment: false,
  stepCount: 1,
  updatedAt: AT,
};
/** The step that is current while a run has each status, and the fields of the status. */
export const RUN_STATES = {
  active: ["active", {}],
  paused: ["active", { pausedAt: AT }],
  failed: ["failed", {}],
  completed: ["completed", { finishedAt: AT }],
  canceled: ["active", { finishedAt: AT }],
} as const;
export type RunStatus = keyof typeof RUN_STATES;
export const run = (status: RunStatus, changes: object = {}) => ({
  ...runBase,
  newerVersion: 2,
  startedBy: person,
  startedAt: AT,
  pausedAt: null,
  finishedAt: null,
  steps: [runStep(RUN_STATES[status][0])],
  allowedActions: runActions(),
  version: 5,
  ...RUN_STATES[status][1],
  status,
  ...changes,
});
export const currentStep = {
  id: "run-step-1",
  position: 1,
  title: "Send the contract",
  status: "active",
  assignee: person,
  needsReassignment: false,
  dueOn: "2026-12-20",
};
export const runItem = { ...runBase, status: "active", currentStep, overdue: true };
export const runEvent = {
  id: "event-1",
  kind: "run_started",
  actor: person,
  step: null,
  reason: null,
  fromVersion: null,
  toVersion: null,
  createdAt: AT,
};
