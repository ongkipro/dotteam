import { readFileSync } from "node:fs";
import type { Blocker } from "@dotteam/shared/contracts/blockers";
import type { Milestone } from "@dotteam/shared/contracts/milestones";
import {
  TASK_FLOW_REJECTION_REASONS,
  TASK_REOPEN_MAX_SUCCESSORS,
  taskDetailSchema,
  type ProjectDependencyItem,
  type TaskDependencyLink,
  type TaskDetail,
  type TaskEvidenceItem,
  type TaskListItem,
} from "@dotteam/shared/contracts/tasks";
import type { TaskStatus } from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import {
  acceptanceBlockers,
  acceptanceRefusal,
  evidenceEntries,
  earlierUpdatesLabel,
  githubSourceName,
  noReadyEvidenceReason,
  NO_READY_EVIDENCE_REASON,
  blockerActionsOf,
  blockerOpenAge,
  commandFailureOf,
  dependencyCandidates,
  describeTaskChanges,
  formatByteSize,
  incompletePredecessors,
  isDependencyComplete,
  isReadyTaskEvidence,
  itemsEditable,
  lockedItemsNote,
  milestoneLinkLabel,
  NO_BLOCKER_ACTIONS,
  offeredTransitions,
  reopenInvalidation,
  startNeedsOverride,
  startOverrideNotice,
  startWaitingReason,
  taskBlockerViews,
  taskItemRights,
  transitionAction,
  urlHost,
} from "../../src/app/features/task-detail/task-detail-model";

// TASK-091 (TASK-068 carry): the pure rules of UI-06 task detail, covered so
// far by e2e only: transitions, item rights, server-driven blocker actions
// (no client blocker authority), finish-to-start dependencies, the reopen
// invalidation notice, the milestone label and the command failures.
// Synthetic ids and titles.

const NOW = "2027-01-11T02:00:00Z";
const ASSIGNEE = { id: "user-assignee", name: "Sam Assignee" };
const LEADER = { id: "user-leader", name: "Lee Leader" };

function task(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return taskDetailSchema.parse({
    id: "task-a",
    projectId: "project-1",
    projectName: "Launch campaign",
    title: "Draft the launch copy",
    status: "in_progress",
    priority: 2,
    assignee: ASSIGNEE,
    reviewer: null,
    startDate: null,
    dueDate: null,
    blocked: false,
    needsReassignment: false,
    updatedAt: NOW,
    version: 3,
    description: "",
    createdBy: LEADER,
    statusChangedAt: NOW,
    createdAt: NOW,
    checklist: [],
    evidence: [],
    blockers: [],
    predecessors: [],
    successors: [],
    milestone: null,
    allowedActions: {
      edit: ["description"],
      assign: false,
      unassign: false,
      transitions: ["in_review", "canceled"],
      raiseBlocker: true,
      manageDependencies: false,
    },
    ...overrides,
  });
}

function link(id: string, status: TaskStatus, title = `Task ${id}`): TaskDependencyLink {
  return { dependencyId: `dep-${id}`, task: { id, title, status, version: 1 } };
}

function evidence(overrides: Partial<TaskEvidenceItem> = {}): TaskEvidenceItem {
  return {
    id: "evidence-1",
    kind: "external_url",
    label: "Copy draft",
    url: "https://deliverables.example.test/copy",
    file: null,
    addedBy: ASSIGNEE,
    createdAt: NOW,
    withdrawnAt: null,
    version: 1,
    ...overrides,
  };
}

function blocker(overrides: Partial<Blocker> = {}): Blocker {
  return {
    id: "blocker-1",
    task: { id: "task-a", title: "Draft the launch copy" },
    projectId: "project-1",
    status: "open",
    impact: "Brand assets missing",
    nextAction: "Ask the client",
    followUpDate: "2027-01-12",
    required: true,
    critical: false,
    owner: LEADER,
    raisedBy: ASSIGNEE,
    resolutionReason: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    allowedActions: { edit: true, mitigate: true, resolve: true },
    ...overrides,
  };
}

function listItem(id: string, status: TaskStatus): TaskListItem {
  return {
    id,
    projectId: "project-1",
    title: `Task ${id}`,
    status,
    priority: 2,
    assignee: null,
    reviewer: null,
    startDate: null,
    dueDate: null,
    blocked: false,
    needsReassignment: false,
    updatedAt: NOW,
    version: 1,
  };
}

function edge(predecessor: string, successor: string, successorStatus: TaskStatus): Pick<ProjectDependencyItem, "predecessor" | "successor"> {
  return {
    predecessor: { id: predecessor, title: `Task ${predecessor}`, status: "done", version: 1 },
    successor: { id: successor, title: `Task ${successor}`, status: successorStatus, version: 1 },
  };
}

function milestone(
  id: string,
  status: Milestone["status"],
  tasks: { taskId: string; required: boolean }[],
): Pick<Milestone, "id" | "name" | "status" | "tasks"> {
  return {
    id,
    name: `Milestone ${id}`,
    status,
    tasks: tasks.map((entry) => ({ ...entry, title: `Task ${entry.taskId}`, status: "done" })),
  };
}

function apiError(init: Partial<ConstructorParameters<typeof ApiError>[0]> & { code: ApiError["code"] }): ApiError {
  return new ApiError({ status: 422, message: "Refused.", requestId: null, ...init });
}

describe("transitions", () => {
  it("offers the API's transitions in order with Cancel last", () => {
    const actions = offeredTransitions(task({ allowedActions: { ...task().allowedActions, transitions: ["canceled", "in_review"] } }));
    expect(actions.map((action) => action.to)).toEqual(["in_review", "canceled"]);
    expect(actions.map((action) => action.label)).toEqual(["Submit for review", "Cancel task"]);
  });

  it("asks for a reason on Reopen and Cancel, optionally on Request changes", () => {
    expect(transitionAction("done", "in_progress")).toMatchObject({ label: "Reopen", reason: "required" });
    expect(transitionAction("in_review", "in_progress")).toMatchObject({ label: "Request changes", reason: "optional" });
    expect(transitionAction("ready", "canceled")).toMatchObject({ reason: "required", destructive: true });
    expect(transitionAction("ready", "in_progress")).toMatchObject({ label: "Start", reason: "none" });
  });
});

describe("evidence and checklist rights", () => {
  it("counts only live URL or file evidence as ready", () => {
    expect(isReadyTaskEvidence(evidence())).toBe(true);
    expect(isReadyTaskEvidence(evidence({ withdrawnAt: NOW }))).toBe(false);
    expect(isReadyTaskEvidence(evidence({ kind: "file_revision", url: null, file: null }))).toBe(false);
  });

  it("lets the assignee add evidence and tick items but only a leader add items", () => {
    const assigneeRights = taskItemRights(task(), ASSIGNEE.id);
    expect(assigneeRights).toMatchObject({ addEvidence: true, toggleChecklist: true, addChecklistItem: false });
    const leaderTask = task({ allowedActions: { ...task().allowedActions, assign: true, edit: ["title", "description"] } });
    expect(taskItemRights(leaderTask, LEADER.id)).toMatchObject({ addEvidence: true, addChecklistItem: true });
    expect(taskItemRights(task(), "user-other")).toMatchObject({ addEvidence: false, toggleChecklist: false });
  });

  it("locks items outside Backlog, Ready and In progress and says why", () => {
    const review = task({ status: "in_review" });
    expect(itemsEditable(review)).toBe(false);
    expect(taskItemRights(review, ASSIGNEE.id).addEvidence).toBe(false);
    expect(lockedItemsNote(review)).toBe("Evidence and checklist are locked while the task is in review.");
    expect(lockedItemsNote(task())).toBeNull();
  });
});

describe("GitHub evidence waits for a person", () => {
  function github(
    id: string,
    source: Partial<NonNullable<TaskEvidenceItem["provenance"]>> = {},
    overrides: Partial<TaskEvidenceItem> = {},
  ): TaskEvidenceItem {
    return evidence({
      id,
      url: "https://github.com/example-org/launch-site/pull/12",
      provenance: {
        provider: "github",
        repoFullName: "example-org/launch-site",
        externalId: "pr:12",
        event: "pull_request",
        sourceActor: "example-dev",
        sourceState: "open",
        sourceUpdatedAt: NOW,
        url: "https://github.com/example-org/launch-site/pull/12",
        accepted: null,
        ...source,
      },
      ...overrides,
    });
  }
  const accepted = { at: NOW, by: LEADER };
  const leaderActions = { ...task().allowedActions, assign: true };

  it("counts it as ready only once accepted, whatever its state", () => {
    expect(isReadyTaskEvidence(github("e1", { sourceState: "passed" }))).toBe(false);
    expect(isReadyTaskEvidence(github("e1", { accepted }))).toBe(true);
    expect(isReadyTaskEvidence(github("e1", { accepted }, { withdrawnAt: NOW }))).toBe(false);
    // The server counts an accepted row whose link it withholds, so the screen does too.
    expect(isReadyTaskEvidence(github("e1", { accepted, url: null }, { url: null }))).toBe(true);
  });

  it("names the waiting evidence as the reason Submit is unavailable", () => {
    expect(noReadyEvidenceReason(task())).toBe(NO_READY_EVIDENCE_REASON);
    expect(noReadyEvidenceReason(task({ evidence: [github("e1", {}, { withdrawnAt: NOW })] }))).toBe(NO_READY_EVIDENCE_REASON);
    expect(noReadyEvidenceReason(task({ evidence: [github("e1")] }))).toContain("GitHub evidence counts only after");
  });

  it("offers Accept to a leader or the reviewer, never to the assignee, a member or for a settled row", () => {
    const candidate = github("e1");
    const reviewer = { id: "user-reviewer", name: "Rae Reviewer" };
    const reviewed = task({ reviewer });
    expect(taskItemRights(task({ allowedActions: leaderActions }), LEADER.id).acceptEvidence(candidate)).toBe(true);
    expect(taskItemRights(reviewed, reviewer.id).acceptEvidence(candidate)).toBe(true);
    expect(taskItemRights(reviewed, ASSIGNEE.id).acceptEvidence(candidate)).toBe(false);
    expect(taskItemRights(reviewed, "user-other").acceptEvidence(candidate)).toBe(false);
    expect(taskItemRights(task({ reviewer: ASSIGNEE }), ASSIGNEE.id).acceptEvidence(candidate)).toBe(false);
    // A leader's own task, and a reviewer on a project that takes no writes.
    expect(taskItemRights(task({ assignee: LEADER, allowedActions: leaderActions }), LEADER.id).acceptEvidence(candidate)).toBe(false);
    const closed = task({ reviewer, allowedActions: { ...task().allowedActions, edit: [], transitions: [], raiseBlocker: false } });
    expect(taskItemRights(closed, reviewer.id).acceptEvidence(candidate)).toBe(false);
    const leader = taskItemRights(task({ allowedActions: leaderActions }), LEADER.id);
    expect(leader.acceptEvidence(evidence())).toBe(false);
    expect(leader.acceptEvidence(github("e1", { accepted }))).toBe(false);
    expect(leader.acceptEvidence(github("e1", {}, { withdrawnAt: NOW }))).toBe(false);
    const inReview = task({ status: "in_review", allowedActions: leaderActions });
    expect(taskItemRights(inReview, LEADER.id).acceptEvidence(candidate)).toBe(false);
  });

  it("groups one pull request or check under its latest GitHub state, a finished state after pending", () => {
    const check = { externalId: "check:7", event: "check_run" } as const;
    const list = [
      github("old", { sourceUpdatedAt: "2027-01-10T02:00:00Z", accepted }),
      evidence({ id: "manual" }),
      github("done", { ...check, sourceState: "failed" }),
      github("waiting", { ...check, sourceState: "pending" }),
      github("new", { sourceState: "merged" }),
      github("other-repo", { repoFullName: "example-org/other" }),
    ];
    const entries = evidenceEntries(list).map((entry) =>
      entry.kind === "manual" ? entry.item.id : [entry.latest.id, ...entry.earlier.map((item) => item.id)],
    );
    expect(entries).toEqual([["new", "old"], "manual", ["done", "waiting"], ["other-repo"]]);
  });

  it("states how many earlier updates there are and names the source", () => {
    const [first] = evidenceEntries([
      github("new", { sourceUpdatedAt: "2027-01-12T02:00:00Z" }),
      github("old", { accepted }),
      github("older", { sourceUpdatedAt: "2027-01-10T02:00:00Z" }),
    ]);
    if (first?.kind !== "github") throw new Error("expected one GitHub group");
    expect(earlierUpdatesLabel(first.earlier)).toBe("2 earlier updates from GitHub, 1 accepted");
    expect(earlierUpdatesLabel(first.earlier.slice(1))).toBe("1 earlier update from GitHub");
    expect(githubSourceName({ event: "pull_request", externalId: "pr:12" })).toBe("Pull request #12");
    expect(githubSourceName({ event: "check_run", externalId: "check:345" })).toBe("Check 345");
  });
});

describe("blocker actions come from the API", () => {
  const summary = {
    id: "blocker-1",
    status: "open" as const,
    impact: "Brand assets missing",
    required: true,
    critical: false,
    owner: LEADER,
    followUpDate: "2027-01-12",
    createdAt: NOW,
  };

  it("reads mitigate, resolve and edit from the blocker's allowedActions only", () => {
    const [view] = taskBlockerViews(task({ blockers: [summary] }), [
      blocker({ allowedActions: { edit: false, mitigate: false, resolve: true } }),
    ]);
    expect(view).toBeDefined();
    expect(blockerActionsOf(view!)).toEqual({ edit: false, mitigate: false, resolve: true });
  });

  it("offers nothing while the full blocker row has not loaded", () => {
    const [view] = taskBlockerViews(task({ blockers: [summary] }), undefined);
    expect(view?.detail).toBeNull();
    expect(blockerActionsOf(view!)).toEqual(NO_BLOCKER_ACTIONS);
  });

  it("never derives blocker authority on the client", () => {
    const source = readFileSync(new URL("../../src/app/features/task-detail/task-detail-model.ts", import.meta.url), "utf8");
    const section = readFileSync(new URL("../../src/app/features/task-detail/task-blockers-section.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("blockerRights");
    expect(section).not.toContain("blockerRights");
    expect(section).toContain("task.allowedActions.raiseBlocker");
  });

  it("adds a blocker raised since the task was read and sorts oldest first", () => {
    const later = blocker({ id: "blocker-2", createdAt: "2027-01-11T05:00:00Z" });
    const views = taskBlockerViews(task({ blockers: [summary] }), [later, blocker({ task: { id: "task-b", title: "Other" }, id: "x" })]);
    expect(views.map((view) => view.id)).toEqual(["blocker-1", "blocker-2"]);
  });

  it("names the open required blockers that refuse Accept", () => {
    const blocking = acceptanceBlockers(task({ blockers: [summary, { ...summary, id: "b2", status: "resolved" }] }));
    expect(blocking).toHaveLength(1);
    expect(acceptanceRefusal(blocking)).toBe(
      "Accept was refused: the blocker “Brand assets missing” (required, owner Lee Leader) is still open. Resolve it before accepting.",
    );
    expect(acceptanceRefusal([])).toBeNull();
  });

  it("words the open age in hours, then days", () => {
    const created = "2027-01-10T00:00:00Z";
    expect(blockerOpenAge(created, Date.parse("2027-01-10T00:30:00Z"))).toBe("Open under an hour");
    expect(blockerOpenAge(created, Date.parse("2027-01-10T05:00:00Z"))).toBe("Open 5 hours");
    expect(blockerOpenAge(created, Date.parse("2027-01-12T01:00:00Z"))).toBe("Open 2 days");
  });
});

describe("dependencies", () => {
  const ready = (overrides: Partial<TaskDetail["allowedActions"]> = {}, predecessors = [link("p1", "in_progress")]) =>
    task({
      status: "ready",
      predecessors,
      allowedActions: { ...task().allowedActions, transitions: ["in_progress", "canceled"], ...overrides },
    });

  it("counts done and canceled predecessors as complete", () => {
    expect(isDependencyComplete({ status: "done" })).toBe(true);
    expect(isDependencyComplete({ status: "canceled" })).toBe(true);
    expect(isDependencyComplete({ status: "in_review" })).toBe(false);
    const current = ready({}, [link("p1", "done"), link("p2", "canceled"), link("p3", "ready")]);
    expect(incompletePredecessors(current).map((entry) => entry.task.id)).toEqual(["p3"]);
  });

  it("asks a leader for an override reason when a predecessor is not finished", () => {
    const leader = ready({ manageDependencies: true });
    expect(startNeedsOverride(leader)).toBe(true);
    expect(startWaitingReason(leader)).toBeNull();
    expect(startOverrideNotice(leader)).toBe(
      "A predecessor is not finished: “Task p1”. Starting now overrides the dependency; the reason is recorded in the activity.",
    );
    expect(startNeedsOverride(ready({ manageDependencies: true }, [link("p1", "done")]))).toBe(false);
  });

  it("tells Staff why Start waits and never offers them the override", () => {
    const staff = ready();
    expect(startNeedsOverride(staff)).toBe(false);
    expect(startWaitingReason(staff)).toBe(
      "This task waits for “Task p1” to finish. A Director, a CTO or the owner can start it early with a reason.",
    );
    expect(startWaitingReason(ready({}, [link("p1", "canceled")]))).toBeNull();
    // Start not offered: no reason at all.
    expect(startWaitingReason(ready({ transitions: ["canceled"] }))).toBeNull();
  });

  it("offers predecessors that are not the task, not linked yet and not canceled", () => {
    const current = task({ predecessors: [link("b", "done")] });
    const options = dependencyCandidates(current, [
      listItem("task-a", "in_progress"),
      listItem("b", "done"),
      listItem("c", "canceled"),
      listItem("d", "backlog"),
    ]);
    expect(options.map((option) => option.id)).toEqual(["d"]);
  });
});

describe("reopen invalidation", () => {
  it("follows done and in-review successors transitively and stops at other statuses", () => {
    const links = [edge("a", "b", "done"), edge("b", "c", "in_review"), edge("a", "d", "in_progress"), edge("d", "e", "done")];
    const impact = reopenInvalidation("a", links, []);
    expect(impact.successors.map((successor) => successor.id)).toEqual(["b", "c"]);
    expect(impact.tooMany).toBe(false);
  });

  it("names verified milestones with a required link to the task or an invalidated successor", () => {
    const impact = reopenInvalidation("a", [edge("a", "b", "done")], [
      milestone("m1", "verified", [{ taskId: "b", required: true }]),
      milestone("m2", "verified", [{ taskId: "a", required: false }]),
      milestone("m3", "active", [{ taskId: "a", required: true }]),
      milestone("m4", "verified", [{ taskId: "a", required: true }]),
    ]);
    expect(impact.milestones).toEqual([
      { id: "m1", name: "Milestone m1" },
      { id: "m4", name: "Milestone m4" },
    ]);
  });

  it("never loops on a cycle back to the reopened task", () => {
    const impact = reopenInvalidation("a", [edge("a", "b", "done"), edge("b", "a", "done")], []);
    expect(impact.successors.map((successor) => successor.id)).toEqual(["b"]);
  });

  it(`flags more than ${TASK_REOPEN_MAX_SUCCESSORS} successors as refused`, () => {
    const links = Array.from({ length: TASK_REOPEN_MAX_SUCCESSORS + 1 }, (_, index) => edge("a", `s${index}`, "done"));
    const impact = reopenInvalidation("a", links, []);
    expect(impact.tooMany).toBe(true);
    expect(impact.successors).toHaveLength(TASK_REOPEN_MAX_SUCCESSORS);
  });
});

describe("milestone, failures and formatting", () => {
  it("labels the milestone link with its status and whether it gates verification", () => {
    expect(milestoneLinkLabel({ id: "m1", name: "Launch", status: "verified", required: true })).toBe(
      "Verified · Required for verification",
    );
    expect(milestoneLinkLabel({ id: "m1", name: "Launch", status: "active", required: false })).toBe("Active · Optional link");
  });

  it("maps API refusals to inline failures", () => {
    expect(commandFailureOf(apiError({ code: "VERSION_CONFLICT", status: 409 }))).toEqual({ kind: "conflict" });
    expect(
      commandFailureOf(apiError({ code: "TRANSITION_REJECTED", reason: TASK_FLOW_REJECTION_REASONS.dependencyIncomplete })),
    ).toEqual({
      kind: "gate",
      message:
        "A predecessor is not finished yet, so this task cannot start. A Director, a CTO or the owner can start it early with a reason.",
    });
    expect(
      commandFailureOf(apiError({ code: "VALIDATION_FAILED", fieldErrors: { predecessorTaskId: ["This dependency would create a cycle."] } })),
    ).toEqual({ kind: "field", field: "predecessorTaskId", message: "This dependency would create a cycle." });
    expect(commandFailureOf(apiError({ code: "NOT_FOUND", status: 404 }))).toEqual({ kind: "not-found" });
  });

  it("explains a 409 by the fields that changed, dependencies included", () => {
    const before = task();
    const after = task({ priority: 0, predecessors: [link("p1", "done")] });
    expect(describeTaskChanges(before, after)).toEqual([
      { label: "Priority", before: "P2 Normal", after: "P0 Urgent" },
      { label: "Predecessors", before: "0", after: "1" },
    ]);
  });

  it("formats byte sizes and evidence hosts", () => {
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(urlHost("https://deliverables.example.test/a")).toBe("deliverables.example.test");
    expect(urlHost("not a url")).toBe("not a url");
  });
});
