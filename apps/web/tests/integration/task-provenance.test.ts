import { EVIDENCE_SOURCE_STATES } from "@dotteam/shared/contracts/github-evidence";
import { PAT_SCOPES, patRouteAccess } from "@dotteam/shared/contracts/integrations";
import {
  TASK_FLOW_REJECTION_REASONS,
  taskDetailResponseSchema,
  taskItemCommandResponseSchema,
  type TaskDetail,
} from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { publishableFileRevisionSql } from "../../src/db/guarded-columns";
import { listDeliverableCandidates } from "../../src/lib/client-journey/draft-candidates";
import { fileReadableByActorSql } from "../../src/lib/files/file-read-scope";
import { prepareGuardedMutation, runGuardedMutation, type GuardedMutationCommand } from "../../src/lib/guarded-mutation";
import { githubRepositoryUrl } from "../../src/lib/integrations/github-url";
import { acceptTaskEvidence, prepareAcceptTaskEvidence } from "../../src/lib/tasks/task-evidence";
import type { PreparedTaskFlowCommand } from "../../src/lib/tasks/task-flow-command";
import { prepareTransitionTask, readTransitionGates } from "../../src/lib/tasks/task-transition";
import { expectApiError } from "../helpers/api-envelope";
import { insertFileEvidence, insertSyntheticFileRows } from "../helpers/files-evidence";
import { insertPat, patApi } from "../helpers/pat-fixture";
import { PROJECT_USERS, type ProjectApiMember } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  TASK_USERS,
  envelopeWithoutRequestId,
  insertTasks,
  resetTaskRows,
  setupTaskApiFixture,
  taskApi,
  type SeededTask,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";
import {
  countFlowLedger,
  expectUnknownFlowField,
  flowApi,
  insertUrlEvidence,
  readFlowActivity,
  readFlowTask,
  transitionAs,
} from "../helpers/task-flow-fixture";

// TASK-129 (AC-18, DEC-022, `B05-L2-04`, `B05-L1-07`): GitHub evidence on the
// task answer, and the one human action that turns a candidate into evidence.
// Each refusal is proven by the stored provenance row and the ledger counts.

const T = "task-provenance-1";
const REPO = "acme/dotteam";
const URL_OF_PR = `https://github.com/${REPO}/pull/12`;
const DELIVERY_ID = "synthetic-delivery-1";
const HEAD_SHA = "c0ffee".repeat(7).slice(0, 40);
const UPDATED_AT = "2026-12-20T10:00:00Z";
const ACCEPT_ROUTE = "POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept";

let fixture: TaskApiFixture;

async function reset(): Promise<void> {
  await env.DB.batch(
    ["task_evidence_provenance", "personal_access_token"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await resetTaskRows();
}

beforeAll(async () => {
  await reset();
  fixture = await setupTaskApiFixture();
});
beforeEach(reset);
// Other suites do not expect provenance or token rows.
afterAll(reset);

function seed(overrides: Partial<SeededTask> = {}): Promise<void> {
  return insertTasks([
    {
      id: T,
      projectId: TASK_PROJECTS.x,
      status: "in_progress",
      assigneeUserId: TASK_USERS.staffX2,
      createdByUserId: PROJECT_USERS.directorX,
      ...overrides,
    },
  ]);
}

interface Source {
  taskId?: string;
  externalId?: string;
  state?: string;
  updatedAt?: string;
}

/** Marks an evidence row as attached by GitHub and not accepted. */
async function addProvenance(evidenceId: string, source: Source = {}): Promise<void> {
  const { taskId = T, externalId = "pr:12", state = "merged", updatedAt = UPDATED_AT } = source;
  await env.DB.prepare(
    `INSERT INTO task_evidence_provenance (id, task_evidence_id, task_id, provider, repo_full_name, external_id,
       event_type, source_actor, source_state, source_updated_at, delivery_id, head_sha)
     VALUES (?, ?, ?, 'github', ?, ?, ?, 'synthetic-dev', ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      evidenceId,
      taskId,
      REPO,
      externalId,
      externalId.startsWith("pr:") ? "pull_request" : "check_run",
      state,
      updatedAt,
      DELIVERY_ID,
      HEAD_SHA,
    )
    .run();
}

async function insertCandidate(options: Source & { url?: string; withdrawn?: boolean } = {}): Promise<string> {
  const { url = URL_OF_PR, withdrawn, ...source } = options;
  const evidenceId = await insertUrlEvidence(source.taskId ?? T, TASK_USERS.directorX, { url, withdrawn });
  await addProvenance(evidenceId, source);
  return evidenceId;
}

interface StoredAcceptance {
  accepted_at: string | null;
  accepted_by_user_id: string | null;
  version: number;
}

async function stored(evidenceId: string): Promise<StoredAcceptance> {
  const row = await env.DB.prepare(
    `SELECT source.accepted_at, source.accepted_by_user_id, evidence.version FROM task_evidence AS evidence
     LEFT JOIN task_evidence_provenance AS source ON source.task_evidence_id = evidence.id WHERE evidence.id = ?`,
  )
    .bind(evidenceId)
    .first<StoredAcceptance>();
  if (row === null) throw new Error(`evidence ${evidenceId} missing`);
  return row;
}

const CANDIDATE: StoredAcceptance = { accepted_at: null, accepted_by_user_id: null, version: 1 };

function acceptAs(
  member: ProjectApiMember,
  evidenceId: string,
  options: { body?: unknown; key?: string | null; taskId?: string } = {},
): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${options.taskId ?? T}/evidence/${evidenceId}/accept`, {
    body: options.body ?? { expectedVersion: 1 },
    idempotencyKey: options.key,
  });
}

async function expectAccepted(response: Response) {
  expect(response.status).toBe(200);
  return taskItemCommandResponseSchema.parse(await response.json());
}

/** Runs `attempt`, then proves that it changed neither the evidence nor any ledger table. */
async function expectNothingWritten(evidenceId: string, attempt: () => Promise<void>): Promise<void> {
  const before = { row: await stored(evidenceId), ledger: await countFlowLedger() };
  await attempt();
  expect({ row: await stored(evidenceId), ledger: await countFlowLedger() }).toEqual(before);
}

async function detailAs(member: ProjectApiMember): Promise<TaskDetail> {
  const response = await taskApi(member, `/api/v1/tasks/${T}`);
  expect(response.status).toBe(200);
  return taskDetailResponseSchema.parse(await response.json()).task;
}

function acceptCommand(actorId: string, evidenceId: string, idempotencyKey: string, transport: "web" | "cli" | "mcp" = "web") {
  return { actorId, transport, idempotencyKey, bodyText: JSON.stringify({ expectedVersion: 1 }), taskId: T, evidenceId };
}

function readyCommit(prepared: PreparedTaskFlowCommand) {
  if (prepared.status !== "ready") throw new Error(`already decided: ${JSON.stringify(prepared.outcome)}`);
  return prepared.commit;
}

describe("GET /api/v1/tasks/:taskId", () => {
  it("adds the GitHub source to its row only, without delivery or commit ids, and names the project", async () => {
    await seed();
    const candidate = await insertCandidate();
    const manual = await insertUrlEvidence(T, TASK_USERS.staffX2);
    const task = await detailAs(fixture.staffX);
    expect(task.projectName).toBe("Synthetic Task Project X");
    expect(task.evidence.find((item) => item.id === candidate)?.provenance).toEqual({
      provider: "github",
      repoFullName: REPO,
      externalId: "pr:12",
      event: "pull_request",
      sourceActor: "synthetic-dev",
      sourceState: "merged",
      sourceUpdatedAt: UPDATED_AT,
      url: URL_OF_PR,
      accepted: null,
    });
    // The body as sent, before any schema could drop a key.
    const raw = await (await taskApi(fixture.staffX, `/api/v1/tasks/${T}`)).text();
    expect(raw).toContain(URL_OF_PR);
    expect(raw).not.toContain(DELIVERY_ID);
    expect(raw).not.toContain(HEAD_SHA);
    expect(raw).not.toMatch(/delivery_?id|head_?sha/i);
    // Absent, not null: a reader that does not know the field sees the row it always saw.
    expect(Object.hasOwn(task.evidence.find((item) => item.id === manual) ?? {}, "provenance")).toBe(false);
  });

  it("answers all 12 states", async () => {
    await seed();
    for (const [index, state] of EVIDENCE_SOURCE_STATES.entries()) {
      await insertCandidate({ state, externalId: `${index < 3 ? "pr" : "check"}:${index + 1}` });
    }
    const states = (await detailAs(fixture.staffX)).evidence.map((item) => item.provenance?.sourceState);
    expect(states.sort()).toEqual([...EVIDENCE_SOURCE_STATES].sort());
  });

  it.each([
    ["another repository", "https://github.com/acme/other/pull/12"],
    ["another host", `https://github.com.example.test/${REPO}/pull/12`],
    ["http", `http://github.com/${REPO}/pull/12`],
    ["user info", `https://user@github.com/${REPO}/pull/12`],
    ["a port", `https://github.com:8443/${REPO}/pull/12`],
    ["no page below the repository", `https://github.com/${REPO}`],
    ["a path that climbs out", `https://github.com/${REPO}/../other/pull/12`],
    ["a percent-encoded path that climbs out", `https://github.com/${REPO}/%2e%2e/other/pull/12`],
    ["a repository whose name only starts the same", `https://github.com/${REPO}-evil/pull/12`],
    ["a bare repository and a slash", `https://github.com/${REPO}/`],
    ["a bare repository and a query", `https://github.com/${REPO}/?x=1`],
  ])("gives no GitHub link for a stored address with %s", async (_name, url) => {
    await seed();
    await insertCandidate({ url });
    const [item] = (await detailAs(fixture.staffX)).evidence;
    // Neither the GitHub link nor the row's own one.
    expect(item).toMatchObject({ url: null, provenance: { repoFullName: REPO, url: null } });
  });

  it("answers the same allowlisted link on the row and its source", async () => {
    await seed();
    await insertCandidate({ url: `https://GitHub.com/Acme/Dotteam/pull/12` });
    const [item] = (await detailAs(fixture.staffX)).evidence;
    expect(item?.url).toBe("https://github.com/Acme/Dotteam/pull/12");
    expect(item?.provenance?.url).toBe(item?.url);
    // The repository name compares without case on both sides.
    expect(githubRepositoryUrl(URL_OF_PR, "Acme/Dotteam")).toBe(URL_OF_PR);
  });

  it("hides the task, its project's name and its evidence from a member of another team", async () => {
    await seed({ projectId: TASK_PROJECTS.y, assigneeUserId: null });
    await insertCandidate();
    const hidden = await envelopeWithoutRequestId(await taskApi(fixture.staffX, `/api/v1/tasks/${T}`));
    expect(hidden).toEqual(await envelopeWithoutRequestId(await taskApi(fixture.staffX, "/api/v1/tasks/task-absent")));
    expect(hidden).toMatchObject({ status: 404 });
  });
});

describe("candidate evidence counts for nothing", () => {
  it("keeps In review closed until a person accepts it, and never moves the task itself", async () => {
    await seed({ assigneeUserId: TASK_USERS.staffX });
    const evidenceId = await insertCandidate();
    const submit = () => transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 });
    await expectNothingWritten(evidenceId, async () => {
      await expectApiError(await submit(), 422, "TRANSITION_REJECTED", {
        reason: TASK_FLOW_REJECTION_REASONS.evidenceRequired,
      });
    });
    await expectAccepted(await acceptAs(fixture.directorX, evidenceId));
    expect(await readFlowTask(T)).toMatchObject({ status: "in_progress", version: 1 });
    expect((await submit()).status).toBe(200);
    expect(await readFlowTask(T)).toMatchObject({ status: "in_review", version: 2 });
  });

  it("is not in the gate's read, and is once accepted", async () => {
    await seed();
    const evidenceId = await insertCandidate();
    const links = async () =>
      (await readTransitionGates(createDb(env.DB), T)).evidence.filter((item) => item.kind === "external_url");
    expect(await links()).toEqual([]);
    await expectAccepted(await acceptAs(fixture.directorX, evidenceId));
    expect(await links()).toEqual([{ kind: "external_url", url: URL_OF_PR }]);
  });

  it("does not stand in for evidence withdrawn between the read and the write of a submit", async () => {
    await seed({ assigneeUserId: TASK_USERS.staffX });
    const candidate = await insertCandidate();
    const manual = await insertUrlEvidence(T, TASK_USERS.staffX);
    const commit = readyCommit(
      await prepareTransitionTask(env.DB, {
        actorId: TASK_USERS.staffX,
        transport: "web",
        idempotencyKey: "submit-race",
        bodyText: JSON.stringify({ to: "in_review", expectedVersion: 1 }),
        taskId: T,
      }),
    );
    await env.DB.prepare("UPDATE task_evidence SET withdrawn_at = ?, withdrawn_by_user_id = ? WHERE id = ?")
      .bind(UPDATED_AT, TASK_USERS.staffX, manual)
      .run();
    await expectNothingWritten(candidate, async () => {
      expect(await commit()).toEqual({
        ok: false,
        code: "TRANSITION_REJECTED",
        reason: TASK_FLOW_REJECTION_REASONS.evidenceRequired,
      });
    });
    expect(await readFlowTask(T)).toMatchObject({ status: "in_progress", version: 1 });
  });

  // The webhook only stores links; these readers still refuse a file that says it came from GitHub.
  it("neither publishes a file to the client page nor opens it to the project", async () => {
    await seed();
    const revisionId = await insertSyntheticFileRows("provenance-file", TASK_USERS.staffX2);
    const evidenceId = await insertFileEvidence({ taskId: T, fileRevisionId: revisionId, addedByUserId: TASK_USERS.staffX2 });
    const readers = async () => {
      const publishable = await env.DB.prepare(`SELECT ${publishableFileRevisionSql("?", "?")} AS yes`)
        .bind(revisionId, TASK_PROJECTS.x)
        .first<{ yes: number }>();
      const readable = await env.DB.prepare(
        `SELECT ${fileReadableByActorSql("shown")} AS yes FROM file_object AS shown WHERE shown.id = 'provenance-file'`,
      )
        .bind(TASK_USERS.staffX)
        .first<{ yes: number }>();
      return {
        publishable: publishable?.yes,
        readable: readable?.yes,
        offered: (await listDeliverableCandidates(env.DB, TASK_PROJECTS.x)).map((item) => item.fileRevisionId),
      };
    };
    const counted = { publishable: 1, readable: 1, offered: [revisionId] };
    expect(await readers()).toEqual(counted);
    await addProvenance(evidenceId);
    expect(await readers()).toEqual({ publishable: 0, readable: 0, offered: [] });
    await expectAccepted(await acceptAs(fixture.directorX, evidenceId));
    expect(await readers()).toEqual(counted);
  });
});

describe(ACCEPT_ROUTE, () => {
  it("accepts one row for a Director, with one audit event, receipt and outbox event", async () => {
    await seed();
    const evidenceId = await insertCandidate();
    const other = await insertCandidate({ state: "open", updatedAt: "2026-12-20T09:00:00Z" });
    const body = await expectAccepted(await acceptAs(fixture.directorX, evidenceId));
    expect(body).toMatchObject({ itemId: evidenceId, version: 2 });
    const row = await stored(evidenceId);
    expect(row).toEqual({
      accepted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      accepted_by_user_id: TASK_USERS.directorX,
      version: 2,
    });
    expect(body.task.evidence.find((item) => item.id === evidenceId)?.provenance?.accepted).toEqual({
      at: row.accepted_at,
      by: { id: TASK_USERS.directorX, name: expect.any(String) },
    });
    // Another state of the same pull request stays a candidate.
    expect(await stored(other)).toEqual(CANDIDATE);
    const { results } = await env.DB.prepare(
      "SELECT actor_id, transport, action, resource_type, resource_id, resource_version FROM audit_event",
    ).all();
    expect(results).toEqual([
      {
        actor_id: TASK_USERS.directorX,
        transport: "web",
        action: "task_evidence.accepted",
        resource_type: "task_evidence",
        resource_id: evidenceId,
        resource_version: 2,
      },
    ]);
    expect(await countFlowLedger()).toMatchObject({ auditEvents: 1, mutationReceipts: 1, outboxEvents: 1 });
    expect(await readFlowActivity(T)).toEqual([]);
  });

  it("lets the owner, and the designated reviewer who is Staff, accept", async () => {
    await seed({ reviewerUserId: TASK_USERS.staffX });
    const first = await insertCandidate();
    const second = await insertCandidate({ externalId: "pr:13" });
    await expectAccepted(await acceptAs(fixture.owner, first));
    await expectAccepted(await acceptAs(fixture.staffX, second));
    expect((await stored(second)).accepted_by_user_id).toBe(TASK_USERS.staffX);
  });

  it.each(["backlog", "ready"] as const)("accepts on a task that is %s", async (status) => {
    await seed({ status });
    const evidenceId = await insertCandidate();
    await expectAccepted(await acceptAs(fixture.directorX, evidenceId));
    expect(await stored(evidenceId)).toMatchObject({ accepted_by_user_id: TASK_USERS.directorX, version: 2 });
  });

  it("lets a CTO accept", async () => {
    await seed({ projectId: TASK_PROJECTS.y, assigneeUserId: null });
    const evidenceId = await insertCandidate();
    await expectAccepted(await acceptAs(fixture.ctoY, evidenceId));
    expect((await stored(evidenceId)).accepted_by_user_id).toBe(TASK_USERS.ctoY);
  });

  describe.each([
    ["Director", TASK_PROJECTS.x, () => fixture.directorX],
    ["CTO", TASK_PROJECTS.y, () => fixture.ctoY],
    ["owner", TASK_PROJECTS.x, () => fixture.owner],
  ] as const)("the %s who is the assignee", (_role, projectId, memberOf) => {
    it("gets 403", async () => {
      const member = memberOf();
      await seed({ projectId, assigneeUserId: member.userId });
      const evidenceId = await insertCandidate();
      await expectNothingWritten(evidenceId, async () => {
        await expectApiError(await acceptAs(member, evidenceId), 403, "FORBIDDEN");
      });
    });

    it("gets 403 when the assignment lands between the check and the write", async () => {
      const member = memberOf();
      await seed({ projectId, assigneeUserId: null });
      const evidenceId = await insertCandidate();
      const commit = readyCommit(await prepareAcceptTaskEvidence(env.DB, acceptCommand(member.userId, evidenceId, "assigned-late")));
      await env.DB.prepare("UPDATE task SET assignee_user_id = ? WHERE id = ?").bind(member.userId, T).run();
      await expectNothingWritten(evidenceId, async () => {
        expect(await commit()).toEqual({ ok: false, code: "FORBIDDEN" });
      });
    });
  });

  it.each([
    ["a project member", {}],
    ["the assignee", { assigneeUserId: TASK_USERS.staffX }],
    ["the creator", { createdByUserId: TASK_USERS.staffX }],
  ])("is 403 for Staff who is only %s", async (_name, overrides) => {
    await seed(overrides);
    const evidenceId = await insertCandidate();
    await expectNothingWritten(evidenceId, async () => {
      await expectApiError(await acceptAs(fixture.staffX, evidenceId), 403, "FORBIDDEN");
    });
  });

  it("is the same 404 for a hidden task, evidence of another task and an unknown id", async () => {
    await seed();
    await insertTasks([
      { id: "task-provenance-x2", projectId: TASK_PROJECTS.x, status: "in_progress", createdByUserId: TASK_USERS.directorX },
      { id: "task-provenance-y", projectId: TASK_PROJECTS.y, status: "in_progress", createdByUserId: TASK_USERS.ctoY },
    ]);
    const crossTask = await insertCandidate({ taskId: "task-provenance-x2" });
    const hidden = await insertCandidate({ taskId: "task-provenance-y" });
    const absent = await envelopeWithoutRequestId(await acceptAs(fixture.directorX, "evidence-absent"));
    expect(absent).toMatchObject({ status: 404 });
    await expectNothingWritten(crossTask, async () => {
      expect(await envelopeWithoutRequestId(await acceptAs(fixture.directorX, crossTask))).toEqual(absent);
      // The hidden row is refused under its own task and under one the caller sees.
      expect(
        await envelopeWithoutRequestId(await acceptAs(fixture.directorX, hidden, { taskId: "task-provenance-y" })),
      ).toEqual(absent);
      expect(await envelopeWithoutRequestId(await acceptAs(fixture.directorX, hidden))).toEqual(absent);
    });
    expect(await stored(hidden)).toEqual(CANDIDATE);
  });

  it("refuses withdrawn evidence and evidence a person added with 422", async () => {
    await seed();
    const withdrawn = await insertCandidate({ withdrawn: true });
    const manual = await insertUrlEvidence(T, TASK_USERS.staffX2);
    for (const [evidenceId, reason] of [
      [withdrawn, TASK_FLOW_REJECTION_REASONS.evidenceWithdrawn],
      [manual, TASK_FLOW_REJECTION_REASONS.evidenceNotCandidate],
    ] as const) {
      await expectNothingWritten(evidenceId, async () => {
        await expectApiError(await acceptAs(fixture.directorX, evidenceId), 422, "TRANSITION_REJECTED", { reason });
      });
    }
  });

  it.each(["in_review", "done", "canceled"] as const)("leaves the evidence of a task that is %s locked", async (status) => {
    await seed({ status });
    const evidenceId = await insertCandidate();
    await expectNothingWritten(evidenceId, async () => {
      await expectApiError(await acceptAs(fixture.directorX, evidenceId), 422, "TRANSITION_REJECTED", {
        reason: TASK_FLOW_REJECTION_REASONS.taskLocked,
      });
    });
  });

  it("is 422 on a closed project", async () => {
    await seed({ projectId: TASK_PROJECTS.closed });
    const evidenceId = await insertCandidate();
    await expectNothingWritten(evidenceId, async () => {
      await expectApiError(await acceptAs(fixture.directorX, evidenceId), 422, "TRANSITION_REJECTED", {
        reason: TASK_FLOW_REJECTION_REASONS.projectClosed,
      });
    });
  });

  it("needs an idempotency key and exactly the expected version", async () => {
    await seed();
    const evidenceId = await insertCandidate();
    await expectNothingWritten(evidenceId, async () => {
      for (const [options, field] of [
        [{ key: null }, "idempotencyKey"],
        [{ body: {} }, "expectedVersion"],
        [{ body: { expectedVersion: 0 } }, "expectedVersion"],
      ] as const) {
        const response = await acceptAs(fixture.directorX, evidenceId, options);
        expect(response.status).toBe(422);
        expect(Object.keys(((await response.json()) as { fieldErrors: object }).fieldErrors)).toEqual([field]);
      }
      await expectUnknownFlowField(
        await acceptAs(fixture.directorX, evidenceId, { body: { expectedVersion: 1, acceptedByUserId: "x" } }),
        "acceptedByUserId",
      );
      await expectApiError(
        await acceptAs(fixture.directorX, evidenceId, { body: { expectedVersion: 2 } }),
        409,
        "VERSION_CONFLICT",
      );
    });
  });
});

describe("the first acceptance wins", () => {
  it("answers a second person with 409 at the old and at the new version, and replays the first key", async () => {
    await seed();
    const evidenceId = await insertCandidate();
    const first = await expectAccepted(await acceptAs(fixture.directorX, evidenceId, { key: "accept-1" }));
    await expectNothingWritten(evidenceId, async () => {
      for (const expectedVersion of [1, 2]) {
        await expectApiError(await acceptAs(fixture.owner, evidenceId, { body: { expectedVersion } }), 409, "VERSION_CONFLICT");
      }
      const again = await expectAccepted(await acceptAs(fixture.directorX, evidenceId, { key: "accept-1" }));
      expect(again).toEqual(first);
      await expectApiError(
        await acceptAs(fixture.directorX, evidenceId, { key: "accept-1", body: { expectedVersion: 2 } }),
        409,
        "VERSION_CONFLICT",
      );
    });
    expect((await stored(evidenceId)).accepted_by_user_id).toBe(TASK_USERS.directorX);
  });

  it("gives simultaneous requests one 200 and one 409", async () => {
    await seed();
    const evidenceId = await insertCandidate();
    const members = [fixture.directorX, fixture.owner];
    const statuses = (await Promise.all(members.map((member) => acceptAs(member, evidenceId)))).map((response) => response.status);
    expect([...statuses].sort()).toEqual([200, 409]);
    // The stored person is the one who was told so.
    expect((await stored(evidenceId)).accepted_by_user_id).toBe(members[statuses.indexOf(200)]?.userId);
    expect(await countFlowLedger()).toMatchObject({ auditEvents: 1, mutationReceipts: 1, outboxEvents: 1 });
  });

  const guarded = (evidenceId: string, expectedVersion: number): GuardedMutationCommand<"task_evidence"> => ({
    actorId: TASK_USERS.directorX,
    transport: "web",
    idempotencyKey: `guarded-${expectedVersion}`,
    operation: "task_evidence.accepted",
    resourceTable: "task_evidence",
    resourceId: evidenceId,
    expectedVersion,
    changes: {},
    children: [{ kind: "update", table: "task_evidence_provenance" }],
    rootConditions: [{ kind: "evidence_is_candidate" }],
  });
  /** An acceptance without a version change, so only the SQL condition can see it. */
  const acceptSilently = (evidenceId: string) =>
    env.DB.prepare("UPDATE task_evidence_provenance SET accepted_at = ?, accepted_by_user_id = ? WHERE task_evidence_id = ?")
      .bind(UPDATED_AT, TASK_USERS.staffX, evidenceId)
      .run();
  const REFUSED = { ok: false, code: "PRECONDITION_FAILED", condition: "evidence_is_candidate" };

  it("is decided in the SQL of the write, not only by the read or the version before it", async () => {
    await seed();
    const evidenceId = await insertCandidate();
    const service = readyCommit(
      await prepareAcceptTaskEvidence(env.DB, acceptCommand(TASK_USERS.directorX, evidenceId, "late-service")),
    );
    const guard = await prepareGuardedMutation(env.DB, guarded(evidenceId, 1));
    if (guard.status !== "ready") throw new Error("the guard must be ready");
    await acceptSilently(evidenceId);
    await expectNothingWritten(evidenceId, async () => {
      expect(await guard.commit()).toEqual(REFUSED);
      expect(await service()).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    });
  });

  it("is refused by the same condition for withdrawn evidence and for evidence without a source", async () => {
    await seed();
    for (const evidenceId of [await insertCandidate({ withdrawn: true }), await insertUrlEvidence(T, TASK_USERS.staffX2)]) {
      expect(await runGuardedMutation(env.DB, guarded(evidenceId, 1))).toEqual(REFUSED);
    }
  });

  it.each([
    ["the reviewer was replaced", "UPDATE task SET reviewer_user_id = NULL WHERE id = ?", { code: "FORBIDDEN" }],
    ["the reviewer became the assignee", `UPDATE task SET assignee_user_id = reviewer_user_id, reviewer_user_id = NULL WHERE id = ?`, { code: "FORBIDDEN" }],
    [
      "the task was submitted",
      "UPDATE task SET status = 'in_review' WHERE id = ?",
      { code: "TRANSITION_REJECTED", reason: TASK_FLOW_REJECTION_REASONS.taskLocked },
    ],
  ])("writes nothing when %s after the check", async (_name, change, refusal) => {
    await seed({ reviewerUserId: TASK_USERS.staffX });
    const evidenceId = await insertCandidate();
    const commit = readyCommit(await prepareAcceptTaskEvidence(env.DB, acceptCommand(TASK_USERS.staffX, evidenceId, "race")));
    await env.DB.prepare(change).bind(T).run();
    await expectNothingWritten(evidenceId, async () => {
      expect(await commit()).toEqual({ ok: false, ...refusal });
    });
  });
});

describe("no token accepts evidence", () => {
  it.each(["cli", "mcp", "both"] as const)("is 403 for the owner's %s token with every scope", async (transportScope) => {
    await seed();
    const evidenceId = await insertCandidate();
    const pat = await insertPat({ userId: fixture.owner.userId, scopes: PAT_SCOPES, transportScope });
    await expectNothingWritten(evidenceId, async () => {
      const response = await patApi(pat.token, `/api/v1/tasks/${T}/evidence/${evidenceId}/accept`, {
        method: "POST",
        body: { expectedVersion: 1 },
      });
      await expectApiError(response, 403, "FORBIDDEN");
    });
  });

  it("is refused by the command itself on every token transport", async () => {
    await seed();
    const evidenceId = await insertCandidate();
    await expectNothingWritten(evidenceId, async () => {
      for (const transport of ["cli", "mcp"] as const) {
        const command = acceptCommand(fixture.owner.userId, evidenceId, `token-${transport}`, transport);
        expect(await acceptTaskEvidence(env.DB, command)).toEqual({ ok: false, code: "FORBIDDEN" });
      }
    });
  });

  it("is in no scope, and no MCP source names it", () => {
    expect(patRouteAccess(ACCEPT_ROUTE)).toBeNull();
    // Covers the tool table as soon as it exists (TASK-125).
    const sources = import.meta.glob<string>(["../../worker/mcp.ts", "../../src/lib/mcp/**/*.ts"], {
      query: "?raw",
      import: "default",
      eager: true,
    });
    expect(Object.keys(sources)).toContain("../../worker/mcp.ts");
    for (const [file, source] of Object.entries(sources)) {
      expect(source, file).not.toMatch(/acceptTaskEvidence|task_evidence\.accepted|\/accept(?![\w-])/i);
    }
  });
});
