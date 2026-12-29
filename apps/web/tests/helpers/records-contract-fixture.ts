import { AT, other, person } from "./process-contract-fixture";

// Valid values for the records contract tests (TASK-196). Plain data: a test
// spreads a value and changes one thing.

export const VERSION = { expectedVersion: 1 };
export const committed = { version: 2, mutationId: "mutation-1" };
export const without = (value: object, key: string) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
export const page = (item: object) => ({ ok: true, items: [item], nextCursor: null });

// Clients --------------------------------------------------------------------

export const clientRef = { id: "client-1", name: "Toko Example", status: "active" };
export const clientItem = { ...clientRef, servicePackage: "Care plan", contractEndOn: "2027-01-31", contactCount: 2, projectCount: 0 };
export const contact = {
  id: "contact-1",
  name: "Citra Example",
  roleTitle: "Manager",
  email: "citra@example.test",
  phone: "+62 000 0000",
  version: 1,
};
export const NO_CLIENT_ACTIONS = { edit: false, archive: false, unarchive: false, addContact: false, editContact: false, removeContact: false };
export const client = {
  ...clientRef,
  contractReference: "C-1",
  contractStartOn: "2026-02-01",
  contractEndOn: "2027-01-31",
  servicePackage: "Care plan",
  scopeSummary: "Site and\nshop",
  notes: "Calls on Monday",
  contacts: [contact],
  projects: [{ id: "project-1", name: "Site", version: 4, canUnlink: true }],
  allowedActions: { ...NO_CLIENT_ACTIONS, edit: true, archive: true, addContact: true, editContact: true, removeContact: true },
  version: 3,
  updatedAt: AT,
};
export const leaderClientOfProject = { ok: true, access: "leader", client: clientRef, allowedActions: { link: true, unlink: true } };
export const staffClientOfProject = { ok: true, access: "staff", client: { name: "Toko Example" }, allowedActions: { link: false, unlink: false } };

// Requests -------------------------------------------------------------------

export const REQUEST_ACTIONS = [
  "edit", "changeProject", "changeClient", "startTriage", "reject", "accept", "proposeScopeChange", "approveScopeChange", "rejectScopeChange",
] as const;
export type RequestAction = (typeof REQUEST_ACTIONS)[number];
export const requestActions = (...allowed: RequestAction[]) =>
  Object.fromEntries(REQUEST_ACTIONS.map((name) => [name, allowed.includes(name)]));

export const milestone = { name: "Launch", criteria: "", weight: 25, startDate: null, targetDate: "2027-03-31" };
const DECIDED = { decidedBy: other, decidedAt: AT };
/** Fields that belong to each status of a scope change on plan version 1. */
const SCOPE_CHANGE_STATES = {
  proposed: {},
  approved: { ...DECIDED, approvedBaselineVersion: 2 },
  rejected: { ...DECIDED, decidedReason: "Too late" },
} as const;
export type ScopeChangeStatus = keyof typeof SCOPE_CHANGE_STATES;
export const scopeChange = (status: ScopeChangeStatus, changes: object = {}) => ({
  id: `scope-change-${status}`,
  scheduleImpactDays: 14,
  costVisible: true,
  costImpactIdr: 2_500_000,
  reason: "A second language",
  addMilestones: [milestone],
  excludeMilestones: [{ id: "milestone-1", name: "Review" }],
  baseBaselineVersion: 1,
  approvedBaselineVersion: null,
  stale: false,
  proposedBy: person,
  proposedAt: AT,
  decidedBy: null,
  decidedAt: null,
  decidedReason: null,
  version: 1,
  ...SCOPE_CHANGE_STATES[status],
  status,
  ...changes,
});
/** What Staff get of a scope change. */
export const withoutCost = { costVisible: false, costImpactIdr: null };
/** What a scope change of a retainer has instead of a plan. */
export const withoutPlan = { baseBaselineVersion: null, approvedBaselineVersion: null, addMilestones: [], excludeMilestones: [] };
export const planImpact = {
  before: { progress: { kind: "known", percent: 50, weightedVerified: 50, totalWeight: 100 }, lastTargetDate: "2027-01-31" },
  after: { progress: { kind: "known", percent: 40, weightedVerified: 50, totalWeight: 125 }, lastTargetDate: "2027-03-31" },
};

const requestBase = { id: "request-1", kind: "request", title: "Add a second language", capturedBy: person, updatedAt: AT };
const project = { id: "project-1", name: "Site" };
export const requestItem = { ...requestBase, status: "triage", projectHidden: false, project, scopeChangeStatus: null };
export const hiddenRequestItem = { ...requestBase, status: "out_of_scope", projectHidden: true };

const detailBase = {
  ...requestBase,
  description: "English and Indonesian",
  sourceRef: "Call on Monday",
  createdAt: AT,
  decidedBy: null,
  decidedAt: null,
  decisionReason: null,
};
/** Fields that belong to each status of a request. */
const REQUEST_STATES = {
  captured: {},
  triage: {},
  in_scope: { ...DECIDED, task: { id: "task-1", title: "Translate" } },
  out_of_scope: { scopeChanges: [scopeChange("proposed")] },
  rejected: { ...DECIDED, decisionReason: "Not this year" },
} as const;
export type RequestStatus = keyof typeof REQUEST_STATES;
export const REQUEST_STATUSES = Object.keys(REQUEST_STATES) as RequestStatus[];
export const leaderRequest = (status: RequestStatus, changes: object = {}) => ({
  ...detailBase,
  projectHidden: false,
  access: "leader",
  project: { ...project, closed: false, requiresOwnerApproval: true },
  client: clientRef,
  task: null,
  scopeChanges: [] as object[],
  planImpact: null,
  allowedActions: requestActions(),
  version: 5,
  ...REQUEST_STATES[status],
  status,
  ...changes,
});
export const staffRequest = (status: RequestStatus, changes: object = {}) => {
  const request = leaderRequest(status);
  return { ...without(request, "client"), access: "staff", scopeChanges: request.scopeChanges.map((change) => ({ ...change, ...withoutCost })), ...changes };
};
export const hiddenRequest = (status: RequestStatus, changes: object = {}) => {
  const { decidedBy, decidedAt, decisionReason } = leaderRequest(status);
  return { ...detailBase, projectHidden: true, allowedActions: requestActions(), decidedBy, decidedAt, decisionReason, status, ...changes };
};

export const scopeChangeRequest = {
  scheduleImpactDays: 14,
  costImpactIdr: 2_500_000,
  reason: "A second language",
  addMilestones: [milestone],
  excludeMilestoneIds: ["milestone-1"],
  ...VERSION,
};

// Saved views ----------------------------------------------------------------

/** Every filter of each list. */
export const FILTERS = {
  projects: { q: "site", lifecycle: "active", teamId: "team-1", needsOwner: false, health: "at_risk", archived: "include" },
  requests: { state: "decided", kind: "idea", projectId: "project-1", clientId: "client-1", mine: true, q: "language" },
  workflow_runs: {
    state: "closed", person: "me", scopeType: "team", teamId: "team-1", workflowId: "workflow-1", overdue: true, needsPerson: true, q: "ayu",
  },
} as const;
export type Surface = keyof typeof FILTERS;
export const SURFACES = Object.keys(FILTERS) as Surface[];
export const view = (surface: Surface, changes: object = {}) => ({
  id: "view-1",
  name: "My list",
  version: 1,
  valid: true,
  surface,
  filters: FILTERS[surface],
  ...changes,
});
export const invalidView = { id: "view-2", name: "Old list", version: 1, valid: false, surface: "requests" };
