import * as contract from "@dotteam/shared/contracts/requests";
import { createBaselineRequestSchema } from "@dotteam/shared/contracts/milestones";
import { describe, expect, it } from "vitest";
import { accepts, AT, issuePaths, person } from "../helpers/process-contract-fixture";
import * as f from "../helpers/records-contract-fixture";

// TASK-196: requests and scope changes; who sees what, and which states exist.

const detail = contract.intakeItemDetailSchema;
const command = contract.intakeItemCommandResponseSchema;
const propose = (change: object) => ({ ...f.scopeChangeRequest, ...change });
const milestones = (count: number) => Array.from({ length: count }, () => f.milestone);

describe("frozen names and limits", () => {
  it("keeps every enum, limit and reason", () => {
    expect(contract.INTAKE_ITEM_KINDS).toEqual(["request", "idea"]);
    expect(contract.INTAKE_ITEM_STATUSES).toEqual(["captured", "triage", "in_scope", "out_of_scope", "rejected"]);
    expect(contract.INTAKE_ITEM_ACCESS).toEqual(["leader", "staff"]);
    expect(contract.INTAKE_ITEM_LIST_STATES).toEqual(["open", "decided", "all"]);
    expect(contract.INTAKE_ITEM_EDITABLE_FIELDS).toEqual(["kind", "title", "description", "sourceRef", "projectId", "clientId"]);
    expect(contract.SCOPE_CHANGE_STATUSES).toEqual(["proposed", "approved", "rejected"]);
    const limits = Object.fromEntries(Object.entries(contract).filter(([, value]) => typeof value === "number"));
    expect(limits).toEqual({
      INTAKE_ITEM_TITLE_MAX_LENGTH: 120,
      INTAKE_ITEM_DESCRIPTION_MAX_LENGTH: 4000,
      INTAKE_ITEM_SOURCE_REF_MAX_LENGTH: 500,
      INTAKE_ITEM_REASON_MAX_LENGTH: 500,
      SCOPE_CHANGE_REASON_MAX_LENGTH: 500,
      SCOPE_CHANGE_SCHEDULE_DAYS_MAX: 3650,
      SCOPE_CHANGE_ADDED_MILESTONES_MAX: 20,
    });
    expect(contract.INTAKE_ITEM_REJECTION_REASONS).toEqual({
      projectClosed: "PROJECT_CLOSED",
      notEditable: "REQUEST_NOT_EDITABLE",
      transitionNotAllowed: "REQUEST_TRANSITION_NOT_ALLOWED",
      notInTriage: "REQUEST_NOT_IN_TRIAGE",
      projectRequired: "REQUEST_PROJECT_REQUIRED",
      projectFixed: "REQUEST_PROJECT_FIXED",
    });
    expect(contract.SCOPE_CHANGE_REJECTION_REASONS).toEqual({
      baselineMissing: "SCOPE_CHANGE_BASELINE_MISSING",
      stale: "SCOPE_CHANGE_STALE",
      notOpen: "SCOPE_CHANGE_NOT_OPEN",
    });
  });
});

describe("list", () => {
  it("shows open requests unless asked otherwise, and has no switch that is off", () => {
    expect(contract.intakeItemListQuerySchema.parse({ mine: "true" })).toEqual({ state: "open", mine: true });
    for (const query of [{ state: "closed" }, { kind: "bug" }, { mine: "false" }, { mine: true }, { mine: "" }]) {
      expect(accepts(contract.intakeItemListQuerySchema, query), JSON.stringify(query)).toBe(false);
    }
  });

  it("names no client, amount or impact in a row, and nothing of a hidden project", () => {
    for (const extra of [{ client: f.clientRef }, { client: null }, { costImpactIdr: 1 }, { costVisible: false }, { planImpact: null }]) {
      expect(accepts(contract.intakeItemListItemSchema, { ...f.requestItem, ...extra }), JSON.stringify(extra)).toBe(false);
      expect(accepts(contract.intakeItemListItemSchema, { ...f.hiddenRequestItem, ...extra }), JSON.stringify(extra)).toBe(false);
    }
    for (const extra of [{ project: null }, { project: f.requestItem.project }, { scopeChangeStatus: null }, { scopeChangeStatus: "approved" }, { task: null }]) {
      expect(accepts(contract.intakeItemListItemSchema, { ...f.hiddenRequestItem, ...extra }), JSON.stringify(extra)).toBe(false);
    }
  });

  it("has rows whose status, project and scope change fit", () => {
    const row = (status: string, scopeChangeStatus: string | null, project: object | null = f.requestItem.project) =>
      accepts(contract.intakeItemListItemSchema, { ...f.requestItem, status, scopeChangeStatus, project });
    for (const status of f.REQUEST_STATUSES) {
      const isOut = status === "out_of_scope";
      expect(row(status, null), status).toBe(!isOut);
      for (const change of ["proposed", "approved"]) expect(row(status, change), `${status} ${change}`).toBe(isOut);
      expect(row(status, "rejected"), status).toBe(false);
      expect(row(status, isOut ? "proposed" : null, null), status).toBe(!isOut && status !== "in_scope");
    }
  });
});

describe("requests", () => {
  it("name a kind and take no null on capture", () => {
    for (const kind of ["bug", "", null, undefined]) {
      expect(issuePaths(contract.intakeItemCreateRequestSchema, { kind, title: "Shop" })).toHaveProperty("kind");
      if (kind !== undefined) expect(issuePaths(contract.intakeItemUpdateRequestSchema, { kind, ...f.VERSION })).toHaveProperty("kind");
    }
    for (const field of ["description", "sourceRef", "projectId", "clientId"]) {
      expect(issuePaths(contract.intakeItemCreateRequestSchema, { kind: "idea", title: "Shop", [field]: null })).toHaveProperty(field);
    }
  });

  it("send a reason exactly with a rejection", () => {
    const accepted = (schema: typeof contract.intakeItemTransitionRequestSchema | typeof contract.scopeChangeDecisionRequestSchema, value: object) =>
      accepts(schema, { ...value, ...f.VERSION });
    expect(accepted(contract.intakeItemTransitionRequestSchema, { action: "start_triage", reason: "Because" })).toBe(false);
    expect(accepted(contract.scopeChangeDecisionRequestSchema, { decision: "approve", reason: "Because" })).toBe(false);
    for (const reason of [undefined, null, "", " \n"]) {
      expect(accepted(contract.intakeItemTransitionRequestSchema, { action: "reject", reason }), String(reason)).toBe(false);
      expect(accepted(contract.scopeChangeDecisionRequestSchema, { decision: "reject", reason }), String(reason)).toBe(false);
    }
    for (const action of ["accept", "reopen", undefined]) expect(accepted(contract.intakeItemTransitionRequestSchema, { action })).toBe(false);
    for (const decision of ["withdraw", undefined]) expect(accepted(contract.scopeChangeDecisionRequestSchema, { decision })).toBe(false);
  });

  it("are accepted with one task that has a person", () => {
    const accept = contract.intakeItemAcceptRequestSchema;
    const create = (task: object) => ({ mode: "create", task: { title: "Translate", assigneeUserId: "user-2", ...task }, ...f.VERSION });
    expect(accepts(accept, create({ description: "Both", priority: 1, dueDate: "2027-01-31", reviewerUserId: "user-1" }))).toBe(true);
    for (const assigneeUserId of [undefined, null]) {
      expect(issuePaths(accept, create({ assigneeUserId }))).toEqual({ "task.assigneeUserId": ["Choose who does the task."] });
    }
    // The rules of a new task stay.
    expect(issuePaths(accept, create({ title: " " }))).toHaveProperty(["task.title"]);
    expect(issuePaths(accept, create({ reviewerUserId: "user-2" }))).toHaveProperty(["task.reviewerUserId"]);
    expect(accepts(accept, create({ status: "done" }))).toBe(false);
    expect(accepts(accept, { ...create({}), taskId: "task-1" })).toBe(false);
    expect(accepts(accept, { mode: "link", taskId: "task-1", task: {}, ...f.VERSION })).toBe(false);
    expect(accepts(accept, { mode: "link", ...f.VERSION })).toBe(false);
  });
});

describe("proposal of a scope change", () => {
  const schema = contract.scopeChangeCreateRequestSchema;

  it("has a signed amount in whole rupiah, never a text", () => {
    for (const costImpactIdr of [0, 1, -1, 2_500_000, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) {
      expect(schema.parse(propose({ costImpactIdr })).costImpactIdr).toBe(costImpactIdr);
    }
    for (const costImpactIdr of [1.5, "1000", "1.000", "", 1e21, 2 ** 53, -(2 ** 53), NaN, Infinity, true, null, undefined]) {
      expect(issuePaths(schema, propose({ costImpactIdr })), String(costImpactIdr)).toEqual({ costImpactIdr: ["Enter the cost change in whole rupiah."] });
    }
  });

  it("has whole days within ten years, earlier or later", () => {
    for (const scheduleImpactDays of [-3650, 0, 3650]) expect(accepts(schema, propose({ scheduleImpactDays }))).toBe(true);
    for (const scheduleImpactDays of [-3651, 3651, 1.5, "14", null, undefined]) {
      expect(issuePaths(schema, propose({ scheduleImpactDays })), String(scheduleImpactDays)).toHaveProperty("scheduleImpactDays");
    }
  });

  it("adds at most 20 milestones with the rules of a plan revision", () => {
    expect(accepts(schema, propose({ addMilestones: milestones(20) }))).toBe(true);
    expect(issuePaths(schema, propose({ addMilestones: milestones(21) }))).toEqual({ addMilestones: ["Add at most 20 milestones."] });
    expect(schema.parse(propose({ addMilestones: [{ name: " Launch ", weight: 25, targetDate: "2027-03-31" }] })).addMilestones).toEqual([f.milestone]);
    const revision = (addMilestones: object[]) => ({ addMilestones, ...f.VERSION });
    expect(accepts(createBaselineRequestSchema, revision([f.milestone]))).toBe(true);
    for (const change of [{ weight: 0 }, { weight: 1.5 }, { name: " " }, { targetDate: "2027-02-30" }, { startDate: "2027-04-01" }, { id: "milestone-1" }]) {
      const addMilestones = [{ ...f.milestone, ...change }];
      const problems = issuePaths(schema, propose({ addMilestones }));
      expect(Object.keys(problems)).not.toEqual([]);
      expect(Object.keys(problems).every((path) => path.startsWith("addMilestones.0")), JSON.stringify(change)).toBe(true);
      expect(issuePaths(createBaselineRequestSchema, revision(addMilestones)), JSON.stringify(change)).toEqual(problems);
    }
  });

  it("takes each milestone out once, and at most as many as a plan has", () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `milestone-${index}`);
    expect(accepts(schema, propose({ excludeMilestoneIds: ids(24) }))).toBe(true);
    expect(accepts(schema, propose({ excludeMilestoneIds: ids(25) }))).toBe(false);
    expect(issuePaths(schema, propose({ excludeMilestoneIds: ["milestone-1", "milestone-1"] }))).toEqual({ excludeMilestoneIds: ["Choose each milestone only once."] });
    for (const id of ["", "i".repeat(129), 7]) expect(accepts(schema, propose({ excludeMilestoneIds: [id] }))).toBe(false);
  });

  it("says every impact on purpose", () => {
    for (const field of Object.keys(f.scopeChangeRequest)) {
      expect(issuePaths(schema, propose({ [field]: undefined }))).toHaveProperty(field);
    }
  });
});

describe("a scope change in an answer", () => {
  const withCost = contract.scopeChangeWithCostSchema;
  const withoutCost = contract.scopeChangeWithoutCostSchema;

  it("has an amount exactly for those who may see it", () => {
    for (const costImpactIdr of [-1, 0, 2_500_000]) {
      expect(accepts(withCost, f.scopeChange("proposed", { costImpactIdr }))).toBe(true);
      expect(accepts(withCost, f.scopeChange("proposed", { costVisible: false, costImpactIdr }))).toBe(false);
      expect(accepts(withoutCost, f.scopeChange("proposed", { costVisible: false, costImpactIdr }))).toBe(false);
      expect(accepts(withoutCost, f.scopeChange("proposed", { costVisible: true, costImpactIdr }))).toBe(false);
    }
    for (const costImpactIdr of [null, 1.5, "1000", 2 ** 53, undefined]) expect(accepts(withCost, f.scopeChange("proposed", { costImpactIdr }))).toBe(false);
    expect(accepts(withoutCost, f.scopeChange("proposed", { costVisible: true, costImpactIdr: null }))).toBe(false);
  });

  const DECISION = "Exactly a decided scope change has a person and time of the decision.";
  const REASON = "Exactly a rejected scope change has a reason of the decision.";
  const APPROVAL = "An approval makes the next plan version.";
  it.each([
    ["proposed", { decidedBy: person }, DECISION],
    ["proposed", { decidedAt: AT }, DECISION],
    ["approved", { decidedBy: null }, DECISION],
    ["approved", { decidedAt: null }, DECISION],
    ["rejected", { decidedBy: null, decidedAt: null }, DECISION],
    ["proposed", { decidedReason: "No" }, REASON],
    ["approved", { decidedReason: "No" }, REASON],
    ["rejected", { decidedReason: null }, REASON],
    ["approved", { stale: true }, "Only an open scope change is stale."],
    ["rejected", { stale: true }, "Only an open scope change is stale."],
    ["approved", { approvedBaselineVersion: null }, APPROVAL],
    ["approved", { approvedBaselineVersion: 1 }, APPROVAL],
    ["approved", { approvedBaselineVersion: 3 }, APPROVAL],
    ["approved", { ...f.withoutPlan, approvedBaselineVersion: 1 }, APPROVAL],
    ["proposed", { approvedBaselineVersion: 2 }, APPROVAL],
    ["rejected", { approvedBaselineVersion: 2 }, APPROVAL],
    ["proposed", { ...f.withoutPlan, addMilestones: [f.milestone] }, "A scope change without a plan has no milestones."],
    ["proposed", { ...f.withoutPlan, excludeMilestones: [{ id: "milestone-1", name: "Review" }] }, "A scope change without a plan has no milestones."],
  ] as const)("cannot be %s with %j", (status, change, message) => {
    expect(issuePaths(withCost, f.scopeChange(status, change))).toEqual({ "": [message] });
    expect(issuePaths(withoutCost, f.scopeChange(status, { ...f.withoutCost, ...change }))).toEqual({ "": [message] });
  });

  it("can be stale while it is open, and approved without a plan", () => {
    expect(accepts(withCost, f.scopeChange("proposed", { stale: true }))).toBe(true);
    expect(accepts(withCost, f.scopeChange("approved", f.withoutPlan))).toBe(true);
  });

  it("keeps the limits of a proposal", () => {
    expect(accepts(withCost, f.scopeChange("proposed", { addMilestones: milestones(20) }))).toBe(true);
    expect(accepts(withCost, f.scopeChange("proposed", { addMilestones: milestones(21) }))).toBe(false);
    for (const scheduleImpactDays of [-3651, 3651]) expect(accepts(withCost, f.scopeChange("proposed", { scheduleImpactDays }))).toBe(false);
  });
});

describe("who reads what of a request", () => {
  const visible = f.leaderRequest("out_of_scope", { planImpact: f.planImpact });

  it.each(["project", "task", "client", "scopeChanges", "planImpact"] as const)("hides the %s with the project", (part) => {
    // Only a request in scope has a task, and only one out of scope an impact.
    const status = part === "task" ? "in_scope" : "out_of_scope";
    const value = part === "task" ? f.leaderRequest("in_scope").task : visible[part];
    expect(value).toBeTypeOf("object");
    expect(value).not.toBeNull();
    for (const sent of [value, null]) {
      const hidden = f.hiddenRequest(status, { [part]: sent });
      expect(accepts(detail, hidden), JSON.stringify(sent)).toBe(false);
      expect(accepts(command, { ok: true, request: hidden, mutationId: null })).toBe(false);
    }
  });

  it("hides the version, the decision on the scope change and every action with the project", () => {
    expect(accepts(detail, f.hiddenRequest("captured", { version: 1 }))).toBe(false);
    expect(accepts(detail, f.hiddenRequest("captured", { access: "staff" }))).toBe(false);
    expect(accepts(command, { ok: true, request: f.hiddenRequest("captured"), ...f.committed })).toBe(false);
    expect(issuePaths(detail, f.hiddenRequest("out_of_scope", { decidedBy: person, decidedAt: AT }))).toEqual({
      "": ["A decision on the scope change is not named."],
    });
    for (const action of f.REQUEST_ACTIONS) {
      for (const status of f.REQUEST_STATUSES) {
        expect(accepts(detail, f.hiddenRequest(status, { allowedActions: f.requestActions(action) })), `${status} ${action}`).toBe(false);
      }
    }
  });

  it("gives Staff no client and no amount", () => {
    for (const client of [f.clientRef, { name: "Toko Example" }, null]) expect(accepts(detail, f.staffRequest("triage", { client }))).toBe(false);
    expect(accepts(detail, f.staffRequest("out_of_scope"))).toBe(true);
    for (const cost of [{ costVisible: true, costImpactIdr: 1 }, { costVisible: true, costImpactIdr: null }, { costVisible: false, costImpactIdr: 1 }, { costVisible: false, costImpactIdr: 0 }]) {
      expect(accepts(detail, f.staffRequest("out_of_scope", { scopeChanges: [f.scopeChange("proposed", cost)] })), JSON.stringify(cost)).toBe(false);
    }
  });

  it("gives a leader every amount, and a client only while the module is on", () => {
    expect(accepts(detail, f.leaderRequest("out_of_scope", { scopeChanges: [f.scopeChange("proposed", f.withoutCost)] }))).toBe(false);
    const withoutClient = f.without(f.leaderRequest("triage"), "client");
    expect(accepts(detail, withoutClient)).toBe(true);
    const allowedActions = f.requestActions("changeClient");
    expect(accepts(detail, f.leaderRequest("triage", { allowedActions }))).toBe(true);
    expect(accepts(detail, f.leaderRequest("triage", { allowedActions, client: null }))).toBe(true);
    expect(issuePaths(detail, { ...withoutClient, allowedActions })).toEqual({ "": ["Without the module there is no client to change."] });
  });

  it("needs to say which shape it has", () => {
    for (const change of [{ access: undefined }, { access: "owner" }, { projectHidden: undefined }, { projectHidden: true }]) {
      expect(accepts(detail, f.leaderRequest("triage", change)), JSON.stringify(change)).toBe(false);
    }
  });
});

describe("state of a request", () => {
  const SHAPES = [["leader", f.leaderRequest, {}], ["staff", f.staffRequest, f.withoutCost]] as const;

  describe.each(SHAPES)("for %s", (_, build, cost) => {
    const change = (status: f.ScopeChangeStatus, changes: object = {}) => f.scopeChange(status, { ...changes, ...cost });
    const problems = (status: f.RequestStatus, changes: object) => issuePaths(detail, build(status, changes));
    const SCOPE_CHANGES = "Exactly a request out of scope has one scope change that is not rejected.";
    const FIXED = "A request with a scope change keeps its project.";
    const IMPACT = "Only an open scope change on the current plan has an impact.";

    it("has a project when it is in or out of scope", () => {
      for (const status of ["captured", "triage", "rejected"] as const) expect(accepts(detail, build(status, { project: null })), status).toBe(true);
      expect(problems("in_scope", { project: null })).toEqual({ "": ["A request in or out of scope has a project."] });
      expect(problems("out_of_scope", { project: null })[""]).toContain("A request in or out of scope has a project.");
    });

    it("has a task exactly in scope", () => {
      const task = { id: "task-1", title: "Translate" };
      for (const status of f.REQUEST_STATUSES) {
        expect(accepts(detail, build(status, { task })), status).toBe(status === "in_scope");
        expect(accepts(detail, build(status, { task: null })), status).toBe(status !== "in_scope");
      }
    });

    it("has one scope change that is not rejected exactly out of scope, and it is the newest", () => {
      for (const status of f.REQUEST_STATUSES) {
        const isOut = status === "out_of_scope";
        for (const running of ["proposed", "approved"] as const) {
          expect(accepts(detail, build(status, { scopeChanges: [change(running), change("rejected")] })), `${status} ${running}`).toBe(isOut);
        }
        expect(accepts(detail, build(status, { scopeChanges: [change("rejected")] })), status).toBe(!isOut);
        expect(accepts(detail, build(status, { scopeChanges: [] })), status).toBe(!isOut);
      }
      expect(problems("out_of_scope", { scopeChanges: [change("proposed"), change("approved")] })).toEqual({ "": [SCOPE_CHANGES] });
      expect(problems("out_of_scope", { scopeChanges: [change("rejected"), change("proposed")] })).toEqual({ "": [SCOPE_CHANGES] });
      expect(problems("triage", { scopeChanges: [change("rejected"), change("proposed")] })).toEqual({ "": [SCOPE_CHANGES] });
    });

    it("keeps its project once a scope change was proposed", () => {
      expect(problems("triage", { scopeChanges: [change("rejected")], project: null })).toEqual({ "": [FIXED] });
    });

    it("shows an impact only for an open scope change on the current plan", () => {
      const { planImpact } = f;
      expect(accepts(detail, build("out_of_scope", { planImpact }))).toBe(true);
      for (const scopeChanges of [[change("proposed", { stale: true })], [change("proposed", f.withoutPlan)], [change("approved")]]) {
        expect(problems("out_of_scope", { planImpact, scopeChanges })).toEqual({ "": [IMPACT] });
        expect(accepts(detail, build("out_of_scope", { scopeChanges }))).toBe(true);
      }
      expect(problems("triage", { planImpact })).toEqual({ "": [IMPACT] });
      expect(problems("triage", { planImpact, scopeChanges: [change("rejected")] })).toEqual({ "": [IMPACT] });
    });
  });

  it.each([...SHAPES, ["the person who captured it", f.hiddenRequest, {}]] as const)("has a decision that fits its status, for %s", (_, build) => {
    const pair = "Person and time of the decision go together.";
    expect(issuePaths(detail, build("in_scope", { decidedBy: null }))).toEqual({ "": [pair] });
    expect(issuePaths(detail, build("captured", { decidedBy: person }))).toEqual({ "": [pair] });
    for (const status of ["captured", "triage"] as const) {
      expect(issuePaths(detail, build(status, { decidedBy: person, decidedAt: AT })), status).toEqual({ "": ["An open request has no decision."] });
    }
    for (const status of ["in_scope", "rejected"] as const) {
      expect(issuePaths(detail, build(status, { decidedBy: null, decidedAt: null })), status).toEqual({ "": ["A decided request has a person and time of the decision."] });
    }
    for (const status of f.REQUEST_STATUSES) {
      const decisionReason = status === "rejected" ? null : "Because";
      expect(issuePaths(detail, build(status, { decisionReason })), status).toEqual({ "": ["Exactly a rejected request has a reason."] });
    }
  });

  it("can name who decided on the scope change where the project is visible", () => {
    for (const build of [f.leaderRequest, f.staffRequest]) expect(accepts(detail, build("out_of_scope", { decidedBy: person, decidedAt: AT }))).toBe(true);
  });
});

describe("actions a request offers", () => {
  const OFFERED: Record<f.RequestAction, readonly f.RequestStatus[]> = {
    edit: ["captured", "triage"],
    changeProject: ["captured", "triage"],
    changeClient: ["captured", "triage"],
    startTriage: ["captured"],
    reject: ["captured", "triage"],
    accept: ["triage"],
    proposeScopeChange: ["triage"],
    approveScopeChange: ["out_of_scope"],
    rejectScopeChange: ["out_of_scope"],
  };
  const project = f.leaderRequest("triage").project;

  it.each(f.REQUEST_ACTIONS)("offers a leader %s only in its statuses and never in a closed project", (action) => {
    const allowedActions = f.requestActions(action);
    for (const status of f.REQUEST_STATUSES) {
      expect(accepts(detail, f.leaderRequest(status, { allowedActions })), status).toBe(OFFERED[action].includes(status));
      expect(accepts(detail, f.leaderRequest(status, { allowedActions, project: { ...project, closed: true } })), status).toBe(false);
      expect(accepts(detail, f.leaderRequest(status, { project: { ...project, closed: true } })), status).toBe(true);
    }
  });

  it("offers Staff only to edit what is not in triage yet", () => {
    for (const action of f.REQUEST_ACTIONS) {
      for (const status of f.REQUEST_STATUSES) {
        expect(accepts(detail, f.staffRequest(status, { project: { ...project, closed: true } })), status).toBe(true);
        const request = f.staffRequest(status, { allowedActions: f.requestActions(action) });
        expect(accepts(detail, request), `${status} ${action}`).toBe(action === "edit" && status === "captured");
        expect(accepts(detail, { ...request, project: { ...project, closed: true } }), `${status} ${action}`).toBe(false);
      }
    }
  });

  it("offers to accept, propose and edit without a project, which the screen asks for", () => {
    const allowedActions = f.requestActions("edit", "changeProject", "accept", "proposeScopeChange");
    expect(accepts(detail, f.leaderRequest("triage", { project: null, allowedActions }))).toBe(true);
  });

  it("keeps the project after a scope change, and decides an open one only", () => {
    const refused = (status: f.RequestStatus, action: f.RequestAction, scopeChanges: object[]) =>
      issuePaths(detail, f.leaderRequest(status, { scopeChanges, allowedActions: f.requestActions(action) }));
    expect(refused("triage", "changeProject", [f.scopeChange("rejected")])).toEqual({ "": ["A request with a scope change keeps its project."] });
    expect(refused("out_of_scope", "approveScopeChange", [f.scopeChange("approved")])).toEqual({ "": ["Only an open scope change on the current plan is approved."] });
    expect(refused("out_of_scope", "approveScopeChange", [f.scopeChange("proposed", { stale: true })])).toEqual({ "": ["Only an open scope change on the current plan is approved."] });
    expect(refused("out_of_scope", "rejectScopeChange", [f.scopeChange("approved")])).toEqual({ "": ["Only an open scope change is rejected."] });
    const stale = f.leaderRequest("out_of_scope", { scopeChanges: [f.scopeChange("proposed", { stale: true })], allowedActions: f.requestActions("rejectScopeChange") });
    expect(accepts(detail, stale)).toBe(true);
  });
});
