import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { createProjectResponseSchema } from "@dotteam/shared/contracts/projects";
import { env, exports } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  UNKNOWN_FIELD_MESSAGE,
  createProject,
  type CreateProjectOutcome,
} from "../../src/lib/projects/project-create";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import {
  EMPTY_PROJECT_LEDGER,
  PROJECT_TEAMS,
  PROJECT_USERS,
  countProjectLedger,
  memberName,
  projectApi,
  resetProjectRows,
  setupProjectApiFixture,
  type ProjectApiFixture,
  type ProjectApiMember,
} from "../helpers/project-fixture";

// TASK-039 `POST /api/v1/projects`: guarded, idempotent draft-project create
// (AC-INT-03) with TASK-050 authority and eligibility checks.

const PROJECTS_PATH = "/api/v1/projects";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ONE_CREATE_LEDGER = {
  projects: 1,
  projectTeams: 2,
  auditEvents: 1,
  mutationReceipts: 1,
  outboxEvents: 1,
};

let fixture: ProjectApiFixture;

beforeAll(async () => {
  fixture = await setupProjectApiFixture();
});

beforeEach(async () => {
  await resetProjectRows();
});

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "  Synthetic   Launch  ",
    brief: "Synthetic brief",
    teamIds: [PROJECT_TEAMS.w, PROJECT_TEAMS.x],
    ownerUserId: PROJECT_USERS.directorX,
    startDate: "2027-01-04",
    targetDate: "2027-03-31",
    ...overrides,
  };
}

function createAs(
  member: ProjectApiMember,
  body: unknown,
  /** `null` sends no `Idempotency-Key` header. */
  idempotencyKey: string | null = "create-key-1",
): Promise<Response> {
  return projectApi(member, PROJECTS_PATH, {
    method: "POST",
    body,
    idempotencyKey: idempotencyKey ?? undefined,
  });
}

async function expectCreated(response: Response) {
  expect(response.status).toBe(201);
  return createProjectResponseSchema.parse(await response.json());
}

/**
 * `body` as JSON text plus a raw `"__proto__":1` member; in an object literal
 * `__proto__` would set the prototype instead of adding a key.
 */
function withRawProtoKey(body: Record<string, unknown>): string {
  return `${JSON.stringify(body).slice(0, -1)},"__proto__":1}`;
}

/**
 * Asserts a 422 that names exactly `field`, checked by own keys:
 * `expectApiError` compares with object literals, where `__proto__` is no key.
 */
async function expectUnknownFieldNamed(response: Response, field: string): Promise<void> {
  expect(response.status).toBe(422);
  const body = (await response.json()) as {
    ok: boolean;
    error: string;
    requestId: string;
    fieldErrors: Record<string, string[]>;
  };
  expect(Object.keys(body).sort()).toEqual(["error", "fieldErrors", "message", "ok", "requestId"]);
  expect(body.ok).toBe(false);
  expect(body.error).toBe("VALIDATION_FAILED");
  expect(response.headers.get("x-request-id")).toBe(body.requestId);
  expect(Object.keys(body.fieldErrors)).toEqual([field]);
  expect(Object.getOwnPropertyDescriptor(body.fieldErrors, field)?.value).toEqual([UNKNOWN_FIELD_MESSAGE]);
}

describe("POST /api/v1/projects success", () => {
  it("creates a draft project with its teams, one audit, one receipt and one outbox event", async () => {
    const body = await expectCreated(await createAs(fixture.owner, validBody()));

    expect(body.version).toBe(1);
    expect(body.mutationId).toMatch(UUID_PATTERN);
    expect(body.project).toEqual({
      id: expect.stringMatching(UUID_PATTERN),
      name: "Synthetic   Launch",
      lifecycle: "draft",
      reportingMode: "finite",
      needsOwner: false,
      requiresOwnerApproval: false,
      owner: { id: PROJECT_USERS.directorX, name: memberName(PROJECT_USERS.directorX) },
      teams: [
        { id: PROJECT_TEAMS.x, name: "Delivery" },
        { id: PROJECT_TEAMS.w, name: "Design" },
      ],
      startDate: "2027-01-04",
      targetDate: "2027-03-31",
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      version: 1,
      health: {
        basis: "unknown",
        effective: "unknown",
        label: "Unknown",
        computed: {
          health: "unknown",
          label: "Unknown",
          reason: "No milestone or open blocker to compute health from yet.",
        },
        override: null,
        computedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
        timeZone: "Asia/Jakarta",
      },
      progress: {
        reportingMode: "finite",
        baselineVersion: null,
        progress: { kind: "unknown", reason: "no_baseline" },
      },
      nextMilestone: null,
      brief: "Synthetic brief",
      publicationCadenceDays: 7,
      updateCadenceDays: 7,
      onHoldReviewDate: null,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      archivedAt: null,
      allowedActions: {
        lifecycle: ["start", "cancel"],
        editTeams: true,
        toggleableTeamIds: null,
        overrideHealth: true,
        createBaseline: true,
        clientJourney: {
          view: true,
          editDraft: true,
          publish: true,
          manageLinks: true,
          archive: false,
          unarchive: false,
        },
      },
    });
    expect(await countProjectLedger()).toEqual(ONE_CREATE_LEDGER);

    const stored = await env.DB.prepare(
      `SELECT p.name_normalized, p.created_by_user_id, p.last_mutation_id,
              a.action, a.actor_id, a.transport, a.resource_type, a.resource_id,
              o.event_type, r.idempotency_key, r.operation
       FROM project p, audit_event a, outbox_event o, mutation_receipt r
       WHERE p.id = ?`,
    )
      .bind(body.project.id)
      .first();
    expect(stored).toEqual({
      name_normalized: "synthetic launch",
      created_by_user_id: fixture.owner.userId,
      last_mutation_id: body.mutationId,
      action: "project.created",
      actor_id: fixture.owner.userId,
      transport: "web",
      resource_type: "project",
      resource_id: body.project.id,
      event_type: "project.created",
      idempotency_key: "create-key-1",
      operation: "project.created",
    });
  });

  it("lets a Director create on their own team with column defaults", async () => {
    const body = await expectCreated(
      await createAs(fixture.directorX, {
        name: "Director Draft",
        teamIds: [PROJECT_TEAMS.x],
        ownerUserId: PROJECT_USERS.directorX,
      }),
    );

    expect(body.project).toMatchObject({
      name: "Director Draft",
      brief: "",
      lifecycle: "draft",
      reportingMode: "finite",
      requiresOwnerApproval: false,
      startDate: null,
      targetDate: null,
      publicationCadenceDays: 7,
      teams: [{ id: PROJECT_TEAMS.x, name: "Delivery" }],
    });
    const creator = await env.DB.prepare("SELECT created_by_user_id FROM project WHERE id = ?")
      .bind(body.project.id)
      .first<{ created_by_user_id: string }>();
    expect(creator?.created_by_user_id).toBe(PROJECT_USERS.directorX);
  });

  it("lets the owner require owner approval, pick retainer reporting and own the project", async () => {
    const body = await expectCreated(
      await createAs(
        fixture.owner,
        validBody({
          teamIds: [PROJECT_TEAMS.z],
          ownerUserId: fixture.owner.userId,
          requiresOwnerApproval: true,
          reportingMode: "retainer",
          startDate: null,
          targetDate: null,
        }),
      ),
    );

    expect(body.project).toMatchObject({
      requiresOwnerApproval: true,
      reportingMode: "retainer",
      owner: { id: fixture.owner.userId },
      startDate: null,
      targetDate: null,
    });
  });

  it("lets a CTO name the owner as accountable owner", async () => {
    const body = await expectCreated(
      await createAs(
        fixture.ctoY,
        validBody({ teamIds: [PROJECT_TEAMS.y], ownerUserId: fixture.owner.userId }),
      ),
    );

    expect(body.project.owner.id).toBe(fixture.owner.userId);
  });
});

describe("POST /api/v1/projects idempotency", () => {
  it("replays the same key and payload without writing again", async () => {
    const first = await createAs(fixture.owner, validBody());
    const firstBody = await expectCreated(first);

    const replay = await createAs(fixture.owner, validBody());

    // Live health is computed per request (TASK-081), so only its `computedAt` may differ.
    expect(await expectCreated(replay)).toEqual({
      ...firstBody,
      project: { ...firstBody.project, health: { ...firstBody.project.health, computedAt: expect.any(String) } },
    });
    expect(await countProjectLedger()).toEqual(ONE_CREATE_LEDGER);
  });

  it("replays when the same teams arrive in another order", async () => {
    const firstBody = await expectCreated(await createAs(fixture.owner, validBody()));

    const replay = await createAs(
      fixture.owner,
      validBody({ teamIds: [PROJECT_TEAMS.x, PROJECT_TEAMS.w] }),
    );

    expect((await expectCreated(replay)).project.id).toBe(firstBody.project.id);
    expect(await countProjectLedger()).toEqual(ONE_CREATE_LEDGER);
  });

  it("answers 409 IDEMPOTENCY_CONFLICT for the same key with a changed payload", async () => {
    await expectCreated(await createAs(fixture.owner, validBody()));

    const conflict = await createAs(fixture.owner, validBody({ brief: "Changed brief" }));

    await expectApiError(conflict, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    expect(await countProjectLedger()).toEqual(ONE_CREATE_LEDGER);
  });

  it("scopes a key to its actor: another actor's same key creates its own project", async () => {
    await expectCreated(await createAs(fixture.owner, validBody({ teamIds: [PROJECT_TEAMS.x] })));

    await expectCreated(await createAs(fixture.directorX, validBody({ teamIds: [PROJECT_TEAMS.x] })));

    expect((await countProjectLedger()).projects).toBe(2);
  });

  it("creates one project for two simultaneous identical requests", async () => {
    const [left, right] = await Promise.all([
      createAs(fixture.owner, validBody()),
      createAs(fixture.owner, validBody()),
    ]);
    const leftBody = await expectCreated(left);
    const rightBody = await expectCreated(right);

    expect(rightBody.project.id).toBe(leftBody.project.id);
    expect(rightBody.mutationId).toBe(leftBody.mutationId);
    expect(await countProjectLedger()).toEqual(ONE_CREATE_LEDGER);
  });

  it("answers 422 when the Idempotency-Key header is missing", async () => {
    const response = await createAs(fixture.owner, validBody(), null);

    await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] },
    });
    expect(await countProjectLedger()).toEqual(EMPTY_PROJECT_LEDGER);
  });

  it("answers 422 for a malformed Idempotency-Key header", async () => {
    const response = await createAs(fixture.owner, validBody(), "not a valid key!");

    await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: { idempotencyKey: ["Use 1-128 characters: letters, digits, '.', '_', ':' or '-'."] },
    });
    expect(await countProjectLedger()).toEqual(EMPTY_PROJECT_LEDGER);
  });
});

describe("POST /api/v1/projects authority", () => {
  it.each([
    [
      "Staff, who cannot create projects",
      "staffX",
      validBody({ teamIds: [PROJECT_TEAMS.x] }),
    ],
    [
      "a Director attaching a team they do not belong to",
      "directorX",
      validBody({ teamIds: [PROJECT_TEAMS.x, PROJECT_TEAMS.y] }),
    ],
    [
      "a Director attaching a team id that does not exist",
      "directorX",
      validBody({ teamIds: ["project-team-absent"] }),
    ],
    [
      "a Director setting requiresOwnerApproval",
      "directorX",
      validBody({ teamIds: [PROJECT_TEAMS.x], requiresOwnerApproval: true }),
    ],
    [
      "a CTO setting requiresOwnerApproval",
      "ctoY",
      validBody({ teamIds: [PROJECT_TEAMS.y], ownerUserId: PROJECT_USERS.ctoY, requiresOwnerApproval: true }),
    ],
  ] as const)("answers 403 for %s and writes nothing", async (_label, persona, body) => {
    const response = await createAs(fixture[persona], body);

    await expectApiError(response, 403, "FORBIDDEN");
    expect(await countProjectLedger()).toEqual(EMPTY_PROJECT_LEDGER);
  });

  it("answers 403 to Staff before reading the Idempotency-Key or body", async () => {
    const response = await createAs(fixture.staffX, "{", null);

    await expectApiError(response, 403, "FORBIDDEN");
  });

  it("refuses a cross-origin create before any handler runs", async () => {
    const response = await exports.default.fetch(`${AUTH_ORIGIN}${PROJECTS_PATH}`, {
      method: "POST",
      headers: {
        Cookie: fixture.owner.cookie,
        "Content-Type": "application/json",
        "Idempotency-Key": "create-key-1",
        Origin: "https://evil.example",
      },
      body: JSON.stringify(validBody()),
    });

    await expectApiError(response, 403, "FORBIDDEN", { reason: "ORIGIN_MISMATCH" });
    expect(await countProjectLedger()).toEqual(EMPTY_PROJECT_LEDGER);
  });
});

const ANY_MESSAGE = [expect.any(String)];

const FIELD_ERROR_CASES: [label: string, body: unknown, fieldErrors: FieldErrors][] = [
  ["a blank name", validBody({ name: "   " }), { name: ["Enter a project name."] }],
  ["a missing name", validBody({ name: undefined }), { name: ANY_MESSAGE }],
  ["a 121-character name", validBody({ name: "n".repeat(121) }), { name: ["Use at most 120 characters."] }],
  ["a 4001-character brief", validBody({ brief: "b".repeat(4001) }), { brief: ["Use at most 4000 characters."] }],
  ["no teams", validBody({ teamIds: [] }), { teamIds: ["Choose at least one team."] }],
  [
    "eleven teams",
    validBody({ teamIds: Array.from({ length: 11 }, (_, index) => `project-team-${index}`) }),
    { teamIds: ["Choose at most 10 teams."] },
  ],
  [
    "a repeated team",
    validBody({ teamIds: [PROJECT_TEAMS.x, PROJECT_TEAMS.x] }),
    { teamIds: ["Choose each team only once."] },
  ],
  [
    "a team that does not exist",
    validBody({ teamIds: [PROJECT_TEAMS.x, "project-team-absent"] }),
    { teamIds: ["Choose existing teams."] },
  ],
  [
    "an impossible calendar date",
    validBody({ startDate: "2027-02-30" }),
    { startDate: ["Use a calendar date in the form YYYY-MM-DD."] },
  ],
  [
    "a timestamp instead of a date",
    validBody({ targetDate: "2027-03-31T00:00:00Z" }),
    { targetDate: ["Use a calendar date in the form YYYY-MM-DD."] },
  ],
  [
    "a target date before the start date",
    validBody({ startDate: "2027-03-31", targetDate: "2027-01-04" }),
    { targetDate: ["The target date cannot be before the start date."] },
  ],
  ["an unknown reporting mode", validBody({ reportingMode: "weekly" }), { reportingMode: ANY_MESSAGE }],
  [
    "a non-boolean approval flag",
    validBody({ requiresOwnerApproval: "yes" }),
    { requiresOwnerApproval: ANY_MESSAGE },
  ],
  [
    "a client-sent creator",
    validBody({ createdByUserId: PROJECT_USERS.directorX }),
    { createdByUserId: ["This field is not accepted."] },
  ],
  [
    "a client-sent cadence and lifecycle",
    validBody({ publicationCadenceDays: 3, lifecycle: "active" }),
    {
      publicationCadenceDays: ["This field is not accepted."],
      lifecycle: ["This field is not accepted."],
    },
  ],
  [
    "a Staff accountable owner",
    validBody({ ownerUserId: PROJECT_USERS.staffX }),
    { ownerUserId: ["The accountable owner must be the owner, a Director or a CTO."] },
  ],
  [
    "a CTO outside every participating team",
    validBody({ ownerUserId: PROJECT_USERS.ctoY }),
    { ownerUserId: ["The accountable owner must belong to a team participating in the project."] },
  ],
  [
    "a suspended Director",
    validBody({ teamIds: [PROJECT_TEAMS.x], ownerUserId: PROJECT_USERS.suspendedDirector }),
    { ownerUserId: ["The accountable owner must be an active member."] },
  ],
  [
    "an unknown accountable owner",
    validBody({ ownerUserId: "project-user-absent" }),
    { ownerUserId: ["The accountable owner must be an active member."] },
  ],
  ["a body that is not JSON", "{", { body: ["Send a JSON object."] }],
  ["a JSON array body", [], { body: ANY_MESSAGE }],
];

describe("POST /api/v1/projects field errors", () => {
  it.each(FIELD_ERROR_CASES)("answers 422 for %s and writes nothing", async (_label, body, fieldErrors) => {
    const response = await createAs(fixture.owner, body);

    await expectApiError(response, 422, "VALIDATION_FAILED", { fieldErrors });
    expect(await countProjectLedger()).toEqual(EMPTY_PROJECT_LEDGER);
  });
});

/**
 * Forwards to `d1`, running `change` right before batch number `beforeBatch`.
 * `createProject` batches: 1 actor scope, 2 guard pre-check (inactive actor,
 * receipt, root conditions), 3 the guarded create.
 */
function changingBeforeBatch(
  d1: D1Database,
  beforeBatch: number,
  change: () => Promise<void>,
): { db: D1Database; fired: () => boolean } {
  let batches = 0;
  let fired = false;
  const db = new Proxy(d1, {
    get(target, property) {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          batches += 1;
          if (batches === beforeBatch) {
            fired = true;
            await change();
          }
          return target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db, fired: () => fired };
}

const GUARDED_CREATE_BATCH = 3;

async function setMemberStatus(userId: string, status: "active" | "suspended"): Promise<void> {
  await env.DB.prepare("UPDATE member SET status = ? WHERE user_id = ?").bind(status, userId).run();
}

describe("POST /api/v1/projects retry after a membership change", () => {
  it("replays a committed create after the accountable owner is suspended; a new key answers 422", async () => {
    const committed = await expectCreated(await createAs(fixture.owner, validBody(), "create-replay-1"));
    await setMemberStatus(PROJECT_USERS.directorX, "suspended");
    try {
      const replay = await createAs(fixture.owner, validBody(), "create-replay-1");

      // Live health is computed per request (TASK-081), so only its `computedAt` may differ.
      expect(await expectCreated(replay)).toEqual({
        ...committed,
        project: { ...committed.project, health: { ...committed.project.health, computedAt: expect.any(String) } },
      });
      expect(await countProjectLedger()).toEqual(ONE_CREATE_LEDGER);

      const fresh = await createAs(fixture.owner, validBody(), "create-replay-2");

      await expectApiError(fresh, 422, "VALIDATION_FAILED", {
        fieldErrors: { ownerUserId: ["The accountable owner must be an active member."] },
      });
      expect(await countProjectLedger()).toEqual(ONE_CREATE_LEDGER);
    } finally {
      await setMemberStatus(PROJECT_USERS.directorX, "active");
    }
  });

  it("rechecks caller authority before a replay: a Director who left an attached team gets 403", async () => {
    const body = validBody({ teamIds: [PROJECT_TEAMS.x] });
    await expectCreated(await createAs(fixture.directorX, body, "create-replay-3"));
    await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?")
      .bind(PROJECT_TEAMS.x, PROJECT_USERS.directorX)
      .run();
    try {
      const replay = await createAs(fixture.directorX, body, "create-replay-3");

      await expectApiError(replay, 403, "FORBIDDEN");
      expect((await countProjectLedger()).projects).toBe(1);
    } finally {
      await env.DB.prepare("INSERT OR IGNORE INTO team_membership (team_id, user_id) VALUES (?, ?)")
        .bind(PROJECT_TEAMS.x, PROJECT_USERS.directorX)
        .run();
    }
  });
});

describe("POST /api/v1/projects membership change after the pre-check", () => {
  async function createRacing(
    actor: ProjectApiMember,
    body: Record<string, unknown>,
    change: () => Promise<void>,
  ): Promise<CreateProjectOutcome> {
    const racing = changingBeforeBatch(env.DB, GUARDED_CREATE_BATCH, change);
    const outcome = await createProject(racing.db, {
      actorId: actor.userId,
      transport: "web",
      idempotencyKey: "create-race-1",
      bodyText: JSON.stringify(body),
    });
    expect(racing.fired()).toBe(true);
    return outcome;
  }

  it("answers 422 ownerUserId and writes nothing when the accountable owner is suspended", async () => {
    try {
      const outcome = await createRacing(fixture.owner, validBody(), () =>
        setMemberStatus(PROJECT_USERS.directorX, "suspended"),
      );

      expect(outcome).toEqual({
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: { ownerUserId: ["The accountable owner must be an active member."] },
      });
      expect(await countProjectLedger()).toEqual(EMPTY_PROJECT_LEDGER);
    } finally {
      await setMemberStatus(PROJECT_USERS.directorX, "active");
    }
  });

  it("answers 403 and writes nothing when the Director leaves an attached team", async () => {
    const removeFromTeamX = () =>
      env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?")
        .bind(PROJECT_TEAMS.x, PROJECT_USERS.directorX)
        .run()
        .then(() => undefined);
    try {
      // The Director stays eligible as owner through team W; only the team X attachment fails.
      const outcome = await createRacing(fixture.directorX, validBody(), removeFromTeamX);

      expect(outcome).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await countProjectLedger()).toEqual(EMPTY_PROJECT_LEDGER);
    } finally {
      await env.DB.prepare("INSERT OR IGNORE INTO team_membership (team_id, user_id) VALUES (?, ?)")
        .bind(PROJECT_TEAMS.x, PROJECT_USERS.directorX)
        .run();
    }
  });

  it("still creates when nothing changes between the pre-check and the batch", async () => {
    const outcome = await createRacing(fixture.directorX, validBody(), async () => undefined);

    expect(outcome).toMatchObject({ ok: true, replayed: false });
    expect(await countProjectLedger()).toEqual(ONE_CREATE_LEDGER);
  });
});

describe("POST /api/v1/projects unknown fields named like Object members", () => {
  it.each([
    ["constructor", JSON.stringify({ ...validBody(), constructor: 1 })],
    ["__proto__", withRawProtoKey(validBody())],
  ])("answers a %s field with 422, not 503, and writes nothing", async (field, bodyText) => {
    await expectUnknownFieldNamed(await createAs(fixture.owner, bodyText), field);
    expect(await countProjectLedger()).toEqual(EMPTY_PROJECT_LEDGER);
  });
});
