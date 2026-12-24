import { PUBLICATION_CADENCE_DAYS_MAX, SHARE_LINK_ACTIVE_MAX } from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  prepareGuardedComposite,
  prepareGuardedCreate,
  runGuardedComposite,
  runGuardedCreate,
  runGuardedMutation,
  type AnyGuardedUpdateCommandStep,
  type GuardedCompositeCommand,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import {
  CLIENT_PROJECTS,
  CLIENT_USERS,
  PUBLISHED_AT,
  insertPublication,
  insertPublicationWithdrawal,
  insertShareLink,
  ledgerCounts,
  readClientState,
  seedClientJourneyFixture,
  setProjectState,
} from "../helpers/db-mutation-client-fixture";
import { countRows } from "../helpers/db-mutation-coordination-fixture";
import { selectRows } from "../helpers/db-mutation-execution-fixture";

// TASK-097 guarded `share_link` and project archive writes (0007,
// `B04-L1-03`, `B04-L1-10`, `B04-L2-08`, `B04-L2-09`): a create stores only
// the token hash and stays below the active-link limit; no write turns a
// revoked link active; archive and revoke-all are one composite that fails as
// a whole when a link appears or the pinned publication changes between read
// and commit; and the project archive and cadence columns are typed.

const { owner, director, staff, cto } = CLIENT_USERS;
const { p, q } = CLIENT_PROJECTS;
const HANDOVER_EXPIRES_AT = "2027-01-20T09:30:00Z";

beforeEach(seedClientJourneyFixture);

function expectReady(prepared: PreparedGuardedMutation): () => Promise<GuardedMutationResult> {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready mutation, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

const precondition = (condition: string, stepIndex?: number) => ({
  ok: false,
  code: "PRECONDITION_FAILED",
  condition,
  ...(stepIndex === undefined ? {} : { stepIndex }),
});

function linkCreate(key: string, actorId: string, projectId: string = p): GuardedCreateCommand<"share_link"> {
  return {
    actorId,
    transport: "web",
    idempotencyKey: key,
    operation: "share_link.created",
    resourceTable: "share_link",
    values: { project_id: projectId, token_hash: "c4".repeat(32), label: "Client team", expires_at: null },
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "client_journey_leader" },
      { kind: "project_not_archived" },
      { kind: "share_link_count_below" },
    ],
  };
}

const revokeChanges = (actorId: string) => ({ status: "revoked", revoked_at: PUBLISHED_AT, revoked_by_user_id: actorId });

function linkUpdate(key: string, linkId: string, overrides: Partial<GuardedMutationCommand<"share_link">> = {}) {
  return runGuardedMutation(env.DB, {
    actorId: director,
    transport: "web",
    idempotencyKey: key,
    operation: "share_link.updated",
    resourceTable: "share_link",
    resourceId: linkId,
    expectedVersion: 1,
    changes: revokeChanges(director),
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }],
    ...overrides,
  });
}

describe("share_link create", () => {
  it("stores an active link with the hash, the label and the actor as creator", async () => {
    expect(await runGuardedCreate(env.DB, linkCreate("create-1", director))).toMatchObject({ ok: true, result: { version: 1 } });
    expect(
      await selectRows(
        "SELECT project_id, token_hash, label, status, final_handover, pinned_publication_id, revoked_at, created_by_user_id FROM share_link",
      ),
    ).toEqual([
      {
        project_id: p,
        token_hash: "c4".repeat(32),
        label: "Client team",
        status: "active",
        final_handover: 0,
        pinned_publication_id: null,
        revoked_at: null,
        created_by_user_id: director,
      },
    ]);
  });

  it("refuses a hidden project, Staff and an archived project in that order", async () => {
    const before = await readClientState();
    expect(await runGuardedCreate(env.DB, linkCreate("hidden", director, q))).toEqual(precondition("actor_sees_project"));
    expect(await runGuardedCreate(env.DB, linkCreate("staff", staff))).toEqual(precondition("client_journey_leader"));
    expect(await readClientState()).toEqual(before);
    await setProjectState(p, { archived: true });
    expect(await runGuardedCreate(env.DB, linkCreate("archived-staff", staff))).toEqual(precondition("client_journey_leader"));
    expect(await runGuardedCreate(env.DB, linkCreate("archived", director))).toEqual(precondition("project_not_archived"));
    expect(await countRows("share_link")).toBe(0);
  });

  it(`refuses link ${SHARE_LINK_ACTIVE_MAX + 1}, also when link ${SHARE_LINK_ACTIVE_MAX} lands after the pre-check`, async () => {
    for (let index = 1; index < SHARE_LINK_ACTIVE_MAX; index += 1) {
      await insertShareLink(`link-${index}`, p);
    }
    const commit = expectReady(await prepareGuardedCreate(env.DB, linkCreate("race", director)));
    await insertShareLink("link-concurrent", p);
    expect(await commit()).toEqual(precondition("share_link_count_below"));
    expect(await runGuardedCreate(env.DB, linkCreate("over", director))).toEqual(precondition("share_link_count_below"));
    expect(await countRows("share_link")).toBe(SHARE_LINK_ACTIVE_MAX);
    expect(await ledgerCounts()).toEqual({ audit: 0, receipts: 0, outbox: 0 });
  });

  it("refuses a status, revoke stamp, handover pin or plaintext token on create", async () => {
    const command = linkCreate("extra", director);
    for (const [column, value] of [
      ["status", "revoked"],
      ["revoked_at", PUBLISHED_AT],
      ["final_handover", 1],
      ["pinned_publication_id", "pub-1"],
      ["token", "plaintext"],
    ] as const) {
      const extra = { ...command, values: { ...command.values, [column]: value } };
      expect(await runGuardedCreate(env.DB, extra), column).toMatchObject({
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: [{ field: `values.${column}` }],
      });
    }
    // A 43-character token is not a hash.
    const token = { ...command, values: { ...command.values, token_hash: "t".repeat(43) } };
    expect(await runGuardedCreate(env.DB, token)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
  });
});

describe("share_link update", () => {
  beforeEach(async () => {
    await insertShareLink("link-1", p);
    await insertShareLink("link-2", p);
  });

  it("revokes one link with the actor's stamp and leaves the other active", async () => {
    // Revocation is never owner-gated and stays allowed while archived.
    await setProjectState(p, { archived: true, requiresOwnerApproval: true });
    expect(await linkUpdate("revoke-1", "link-1")).toMatchObject({ ok: true });
    expect(await selectRows("SELECT id, status, revoked_by_user_id FROM share_link ORDER BY id")).toEqual([
      { id: "link-1", status: "revoked", revoked_by_user_id: director },
      { id: "link-2", status: "active", revoked_by_user_id: null },
    ]);
  });

  it("never turns a revoked link active and never binds another member as revoker", async () => {
    await insertShareLink("link-revoked", p, { revoked: true });
    const before = await readClientState();
    expect(
      await linkUpdate("reactivate", "link-revoked", { changes: { status: "active", revoked_at: null, revoked_by_user_id: null } }),
    ).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "changes.status" }] });
    // Clearing only the stamp hits the revocation CHECK.
    expect(
      await linkUpdate("clear-stamp", "link-revoked", { changes: { revoked_at: null, revoked_by_user_id: null } }),
    ).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await linkUpdate("forged", "link-1", { changes: revokeChanges(owner) })).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "changes.revoked_by_user_id" }],
    });
    for (const column of ["token_hash", "project_id"] as const) {
      const changes = { [column]: "x".repeat(64) } as unknown as GuardedMutationCommand<"share_link">["changes"];
      expect(await linkUpdate(`rewrite-${column}`, "link-1", { changes }), column).toMatchObject({
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: [{ field: `changes.${column}` }],
      });
    }
    expect(await readClientState()).toEqual(before);
  });

  it("revoke-all fails as a whole when a link is created after the read", async () => {
    const revokeAll = (key: string, linkIds: string[]): GuardedCompositeCommand => ({
      actorId: director,
      transport: "web",
      idempotencyKey: key,
      operation: "share_link.revoked_all",
      steps: linkIds.map((linkId, index) => ({
        resourceTable: "share_link" as const,
        resourceId: linkId,
        expectedVersion: 1,
        changes: revokeChanges(director),
        rootConditions: [
          { kind: "actor_sees_project" as const },
          { kind: "client_journey_leader" as const },
          ...(index === 0 ? [{ kind: "project_active_share_links_listed" as const, linkIds }] : []),
        ],
      })),
    });
    const commit = expectReady(await prepareGuardedComposite(env.DB, revokeAll("revoke-race", ["link-1", "link-2"])));
    await insertShareLink("link-late", p);
    const before = await readClientState();
    expect(await commit()).toEqual(precondition("project_active_share_links_listed", 0));
    expect(await readClientState()).toEqual(before);
    expect(await runGuardedComposite(env.DB, revokeAll("revoke-all", ["link-1", "link-2", "link-late"]))).toMatchObject({ ok: true });
    expect(await countRows("share_link", "status = 'active'")).toBe(0);
  });
});

describe("project archive (`B04-L2-09`)", () => {
  /** The TASK-101 archive composite: the project step, then one step per active link. */
  function archiveCommand(
    key: string,
    options: { actorId?: string; revoke?: string[]; retain?: { linkId: string; publicationId: string } } = {},
  ): GuardedCompositeCommand {
    const actorId = options.actorId ?? director;
    const revoke = options.revoke ?? [];
    const linkIds = [...revoke, ...(options.retain === undefined ? [] : [options.retain.linkId])];
    const steps: AnyGuardedUpdateCommandStep[] = [
      {
        resourceTable: "project",
        resourceId: p,
        expectedVersion: 1,
        changes: { archived_at: PUBLISHED_AT, archived_by_user_id: actorId },
        rootConditions: [
          { kind: "actor_sees_project" },
          { kind: "client_journey_leader" },
          { kind: "project_not_archived" },
          { kind: "project_closed" },
          { kind: "project_active_share_links_listed", linkIds },
        ],
      },
      ...revoke.map(
        (linkId): AnyGuardedUpdateCommandStep => ({
          resourceTable: "share_link",
          resourceId: linkId,
          expectedVersion: 1,
          changes: revokeChanges(actorId),
        }),
      ),
    ];
    if (options.retain !== undefined) {
      steps.push({
        resourceTable: "share_link",
        resourceId: options.retain.linkId,
        expectedVersion: 1,
        changes: { final_handover: 1, pinned_publication_id: options.retain.publicationId, expires_at: HANDOVER_EXPIRES_AT },
        rootConditions: [
          { kind: "project_owner_approval_satisfied" },
          { kind: "publication_is_current", publicationId: options.retain.publicationId },
        ],
      });
    }
    return { actorId, transport: "web", idempotencyKey: key, operation: "project.archived", steps };
  }

  beforeEach(async () => {
    await setProjectState(p, { lifecycle: "completed" });
    await insertShareLink("link-1", p);
    await insertShareLink("link-2", p);
    await insertPublication("pub-1", p, 1, { current: true });
  });

  it("archives, revokes the other links and retains one pinned Final Handover link in one batch", async () => {
    const command = archiveCommand("archive", { revoke: ["link-1"], retain: { linkId: "link-2", publicationId: "pub-1" } });
    expect(await runGuardedComposite(env.DB, command)).toMatchObject({ ok: true });
    expect(await selectRows("SELECT archived_at, archived_by_user_id, version FROM project WHERE id = ?", p)).toEqual([
      { archived_at: PUBLISHED_AT, archived_by_user_id: director, version: 2 },
    ]);
    expect(
      await selectRows("SELECT id, status, final_handover, pinned_publication_id, expires_at FROM share_link ORDER BY id"),
    ).toEqual([
      { id: "link-1", status: "revoked", final_handover: 0, pinned_publication_id: null, expires_at: null },
      { id: "link-2", status: "active", final_handover: 1, pinned_publication_id: "pub-1", expires_at: HANDOVER_EXPIRES_AT },
    ]);
    expect(await ledgerCounts()).toEqual({ audit: 3, receipts: 1, outbox: 3 });
  });

  it(`archives a project with ${SHARE_LINK_ACTIVE_MAX} active links in one batch`, async () => {
    const linkIds = ["link-1", "link-2"];
    for (let index = 3; index <= SHARE_LINK_ACTIVE_MAX; index += 1) {
      await insertShareLink(`link-${index}`, p);
      linkIds.push(`link-${index}`);
    }
    expect(await runGuardedComposite(env.DB, archiveCommand("archive-max", { revoke: linkIds }))).toMatchObject({ ok: true });
    expect(await countRows("share_link", "status = 'revoked'")).toBe(SHARE_LINK_ACTIVE_MAX);
  });

  it("fails as a whole when a link is inserted between read and archive", async () => {
    const commit = expectReady(await prepareGuardedComposite(env.DB, archiveCommand("archive", { revoke: ["link-1", "link-2"] })));
    await insertShareLink("link-late", p);
    const before = await readClientState();
    expect(await commit()).toEqual(precondition("project_active_share_links_listed", 0));
    expect(await readClientState()).toEqual(before);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["a publish", () => insertPublication("pub-2", p, 2, { current: true })],
    ["a withdrawal", () => insertPublicationWithdrawal("pub-1", p)],
  ])("fails as a whole when %s lands between read and archive", async (_label, race) => {
    const command = archiveCommand("archive", { revoke: ["link-1"], retain: { linkId: "link-2", publicationId: "pub-1" } });
    const commit = expectReady(await prepareGuardedComposite(env.DB, command));
    await race();
    const before = await readClientState();
    expect(await commit()).toEqual(precondition("publication_is_current", 2));
    expect(await readClientState()).toEqual(before);
  });

  it("refuses an open project, a second archive, Staff and a Director's handover on a strategic project", async () => {
    const both = { revoke: ["link-1", "link-2"] };
    expect(await runGuardedComposite(env.DB, archiveCommand("staff", { ...both, actorId: staff }))).toEqual(
      precondition("client_journey_leader", 0),
    );
    await setProjectState(p, { lifecycle: "active" });
    expect(await runGuardedComposite(env.DB, archiveCommand("open", both))).toEqual(precondition("project_closed", 0));
    await setProjectState(p, { lifecycle: "canceled", archived: true });
    expect(await runGuardedComposite(env.DB, archiveCommand("second", both))).toEqual(precondition("project_not_archived", 0));

    await setProjectState(p, { archived: false, requiresOwnerApproval: true });
    const handover = { revoke: ["link-1"], retain: { linkId: "link-2", publicationId: "pub-1" } };
    const before = await readClientState();
    for (const actorId of [director, cto]) {
      expect(await runGuardedComposite(env.DB, archiveCommand(`strategic-${actorId}`, { ...handover, actorId }))).toEqual(
        precondition("project_owner_approval_satisfied", 2),
      );
    }
    expect(await readClientState()).toEqual(before);
    // Without a retained link the archive itself is not owner-gated.
    expect(await runGuardedComposite(env.DB, archiveCommand("owner", { ...handover, actorId: owner }))).toMatchObject({ ok: true });
  });

  it("refuses an archive stamp that names another member or misses a half", async () => {
    const forged = archiveCommand("forged", { revoke: ["link-1", "link-2"] });
    const [projectStep, ...linkSteps] = forged.steps;
    const withChanges = (changes: Record<string, string | null>): GuardedCompositeCommand => ({
      ...forged,
      steps: [{ ...projectStep, changes } as AnyGuardedUpdateCommandStep, ...linkSteps],
    });
    expect(
      await runGuardedComposite(env.DB, withChanges({ archived_at: PUBLISHED_AT, archived_by_user_id: owner })),
    ).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "steps[0].changes.archived_by_user_id" }] });
    expect(await runGuardedComposite(env.DB, withChanges({ archived_at: PUBLISHED_AT }))).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
    });
    expect(await countRows("project", "archived_at IS NOT NULL")).toBe(0);
  });
});

describe("unarchive and publication cadence", () => {
  const projectUpdate = (
    key: string,
    changes: GuardedMutationCommand<"project">["changes"],
    state: "project_archived" | "project_not_archived",
    expectedVersion = 1,
  ) =>
    runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: key,
      operation: "project.client_state_changed",
      resourceTable: "project",
      resourceId: p,
      expectedVersion,
      changes,
      rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }, { kind: state }],
    });

  it("clears the archive stamp of an archived project only and reactivates no link", async () => {
    const clear = { archived_at: null, archived_by_user_id: null };
    await insertShareLink("link-revoked", p, { revoked: true });
    expect(await projectUpdate("unarchive-open", clear, "project_archived")).toEqual(precondition("project_archived"));
    await setProjectState(p, { lifecycle: "completed", archived: true });
    expect(await projectUpdate("unarchive", clear, "project_archived")).toMatchObject({ ok: true });
    expect(await selectRows("SELECT archived_at, archived_by_user_id FROM project WHERE id = ?", p)).toEqual([clear]);
    expect(await countRows("share_link", "status = 'revoked'")).toBe(1);
  });

  it(`accepts a cadence of 1-${PUBLICATION_CADENCE_DAYS_MAX} days and refuses it on an archived project`, async () => {
    for (const days of [0, PUBLICATION_CADENCE_DAYS_MAX + 1, 1.5, null]) {
      expect(await projectUpdate(`cadence-${days}`, { publication_cadence_days: days }, "project_not_archived")).toMatchObject({
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: [{ field: "changes.publication_cadence_days" }],
      });
    }
    expect(await projectUpdate("cadence-1", { publication_cadence_days: 1 }, "project_not_archived")).toMatchObject({ ok: true });
    expect(
      await projectUpdate("cadence-max", { publication_cadence_days: PUBLICATION_CADENCE_DAYS_MAX }, "project_not_archived", 2),
    ).toMatchObject({ ok: true });
    expect(await selectRows("SELECT publication_cadence_days AS days FROM project WHERE id = ?", p)).toEqual([
      { days: PUBLICATION_CADENCE_DAYS_MAX },
    ]);
    await setProjectState(p, { archived: true });
    expect(await projectUpdate("cadence-archived", { publication_cadence_days: 7 }, "project_not_archived", 3)).toEqual(
      precondition("project_not_archived"),
    );
  });
});
