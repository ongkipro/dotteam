import {
  blockerCommandResponseSchema,
  blockerListResponseSchema,
  type BlockerAllowedActions,
} from "@dotteam/shared/contracts/blockers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BLOCKER_PROJECTS,
  BLOCKER_TASKS,
  BLOCKER_USERS,
  blockerApi,
  insertBlockerRow,
  resetBlockerRows,
  setupBlockerApiFixture,
  wibDateFromToday,
  type BlockerApiFixture,
  type BlockerApiMember,
} from "../helpers/blocker-fixture";

// TASK-079 blocker `allowedActions` (`B02-L2-10`, FR-03): every blocker
// response carries `{ edit, mitigate, resolve }` computed by the server from
// `blocker-authority.ts`, the blocker's state and its project lifecycle. The
// matrix below pins the expected value per role and state, and each cell is
// checked against the write the API actually accepts, so the flags never
// disagree with server authority.

const B = "blocker-allowed";

let fixture: BlockerApiFixture;

beforeAll(async () => {
  fixture = await setupBlockerApiFixture();
});

beforeEach(async () => {
  await resetBlockerRows();
});

type MemberName = "owner" | "director" | "assignee" | "reviewer" | "teammate";
type Scenario = "open" | "mitigating" | "resolved" | "closedProject";
type BlockerAction = keyof BlockerAllowedActions;

const ALL: BlockerAllowedActions = { edit: true, mitigate: true, resolve: true };
const UNRESOLVED: BlockerAllowedActions = { edit: true, mitigate: false, resolve: true };
const NONE: BlockerAllowedActions = { edit: false, mitigate: false, resolve: false };

/** Change authority: the owner role, a Director, the raiser (assignee) and the blocker owner (reviewer). */
const CHANGERS: readonly MemberName[] = ["owner", "director", "assignee", "reviewer"];

function expectedActions(member: MemberName, scenario: Scenario): BlockerAllowedActions {
  if (!CHANGERS.includes(member)) return NONE;
  switch (scenario) {
    case "open":
      return ALL;
    case "mitigating":
      return UNRESOLVED;
    case "resolved":
    case "closedProject":
      return NONE;
  }
}

interface Answer {
  status: number;
  error?: string;
  reason?: string;
}

/**
 * The API's answer to a write: `200` when allowed; else `403 FORBIDDEN` for a
 * member without change authority (authority ranks before state), and
 * `422 TRANSITION_REJECTED` naming the state that refuses a changer.
 */
function expectedAnswer(member: MemberName, scenario: Scenario, allowed: boolean): Answer {
  if (allowed) return { status: 200 };
  if (!CHANGERS.includes(member)) return { status: 403, error: "FORBIDDEN" };
  return {
    status: 422,
    error: "TRANSITION_REJECTED",
    reason: scenario === "closedProject" ? "PROJECT_CLOSED" : "BLOCKER_RESOLVED",
  };
}

async function answerOf(response: Response): Promise<Answer> {
  if (response.status === 200) return { status: 200 };
  const body = (await response.json()) as { error: string; reason?: string };
  return { status: response.status, error: body.error, ...(body.reason === undefined ? {} : { reason: body.reason }) };
}

const SCENARIOS: readonly Scenario[] = ["open", "mitigating", "resolved", "closedProject"];
const MEMBERS: readonly MemberName[] = ["owner", "director", "assignee", "reviewer", "teammate"];

function projectOf(scenario: Scenario): string {
  return scenario === "closedProject" ? BLOCKER_PROJECTS.closed : BLOCKER_PROJECTS.p;
}

/** Raised by the assignee, owned by the reviewer, at version 1. */
async function seed(scenario: Scenario): Promise<void> {
  await insertBlockerRow({
    id: B,
    taskId: scenario === "closedProject" ? BLOCKER_TASKS.closed : BLOCKER_TASKS.t,
    raisedByUserId: BLOCKER_USERS.assignee,
    ownerUserId: BLOCKER_USERS.reviewer,
    status: scenario === "closedProject" ? "open" : scenario,
  });
}

async function listedActions(member: BlockerApiMember, scenario: Scenario): Promise<BlockerAllowedActions> {
  const response = await blockerApi(member, "GET", `/api/v1/projects/${projectOf(scenario)}/blockers`);
  expect(response.status).toBe(200);
  const page = blockerListResponseSchema.parse(await response.json());
  const listed = page.items.find((item) => item.id === B);
  if (listed === undefined) {
    throw new Error(`${B} is not listed for ${member.userId}`);
  }
  return listed.allowedActions;
}

function attempt(member: BlockerApiMember, action: BlockerAction): Promise<Response> {
  switch (action) {
    case "edit":
      return blockerApi(member, "PATCH", `/api/v1/blockers/${B}`, {
        body: { expectedVersion: 1, impact: "Edited synthetic impact" },
        idempotencyKey: "allowed-edit",
      });
    case "mitigate":
      return blockerApi(member, "PATCH", `/api/v1/blockers/${B}`, {
        body: { expectedVersion: 1, status: "mitigating" },
        idempotencyKey: "allowed-mitigate",
      });
    case "resolve":
      return blockerApi(member, "POST", `/api/v1/blockers/${B}/resolve`, {
        body: { expectedVersion: 1, resolutionReason: "Synthetic resolution" },
        idempotencyKey: "allowed-resolve",
      });
  }
}

describe("blocker allowedActions per role and state", () => {
  for (const scenario of SCENARIOS) {
    it.each(MEMBERS)(`lists the expected actions for %s on a ${scenario} blocker`, async (member) => {
      await seed(scenario);
      expect(await listedActions(fixture[member], scenario)).toEqual(expectedActions(member, scenario));
    });
  }

  // `mitigate` is the `open` → `mitigating` move; on a `mitigating` blocker
  // the same body is an edit that keeps the status, covered by `edit`.
  const CHECKED_WRITES: readonly [Scenario, BlockerAction][] = SCENARIOS.flatMap((scenario) =>
    (["edit", "mitigate", "resolve"] as const)
      .filter((action) => action !== "mitigate" || scenario !== "mitigating")
      .map((action): [Scenario, BlockerAction] => [scenario, action]),
  );

  it.each(CHECKED_WRITES)("agrees with the API's answer to each member's %s blocker %s", async (scenario, action) => {
    for (const member of MEMBERS) {
      await resetBlockerRows();
      await seed(scenario);
      const allowed = (await listedActions(fixture[member], scenario))[action];
      const answer = await answerOf(await attempt(fixture[member], action));
      expect({ member, allowed, answer }).toEqual({
        member,
        allowed,
        answer: expectedAnswer(member, scenario, allowed),
      });
      expect(allowed).toBe(expectedActions(member, scenario)[action]);
    }
  });
});

describe("blocker command responses carry allowedActions for the actor", () => {
  it("raises with every action for the raiser and answers the resolve with none", async () => {
    const raised = await blockerApi(fixture.reviewer, "POST", `/api/v1/tasks/${BLOCKER_TASKS.t}/blockers`, {
      body: { impact: "Synthetic impact", nextAction: "Synthetic next action", followUpDate: wibDateFromToday(2) },
      idempotencyKey: "allowed-raise",
    });
    expect(raised.status).toBe(201);
    const raisedBody = blockerCommandResponseSchema.parse(await raised.json());
    expect(raisedBody.blocker.allowedActions).toEqual(ALL);

    const mitigated = await blockerApi(fixture.director, "PATCH", `/api/v1/blockers/${raisedBody.blocker.id}`, {
      body: { expectedVersion: 1, status: "mitigating" },
      idempotencyKey: "allowed-mitigate-raised",
    });
    expect(mitigated.status).toBe(200);
    expect(blockerCommandResponseSchema.parse(await mitigated.json()).blocker.allowedActions).toEqual(UNRESOLVED);

    const resolved = await blockerApi(fixture.reviewer, "POST", `/api/v1/blockers/${raisedBody.blocker.id}/resolve`, {
      body: { expectedVersion: 2, resolutionReason: "Synthetic resolution" },
      idempotencyKey: "allowed-resolve-raised",
    });
    expect(resolved.status).toBe(200);
    expect(blockerCommandResponseSchema.parse(await resolved.json()).blocker.allowedActions).toEqual(NONE);
  });
});
