import { CLIENT_DELIVERABLES_MAX } from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { readClientSourceSignature, type ClientSourceSignature } from "../../src/db/guarded-client-conditions";
import {
  prepareGuardedMutation,
  runGuardedCreate,
  runGuardedMutation,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import {
  CLIENT_PROJECTS,
  CLIENT_TASKS,
  CLIENT_USERS,
  JOURNEY_P,
  PUBLISHED_AT,
  insertPublication,
  insertPublicationAsset,
  insertPublishableRevision,
  ledgerCounts,
  readClientState,
  revisionOf,
  seedClientJourneyFixture,
  setProjectState,
} from "../helpers/db-mutation-client-fixture";
import { countRows } from "../helpers/db-mutation-coordination-fixture";
import {
  insertFileEvidence,
  insertTask,
  removeTeamMember,
  selectRows,
  setRowColumn,
  withdrawEvidence,
} from "../helpers/db-mutation-execution-fixture";

// TASK-097 guarded `client_journey` writes (0007, `B04-L1-02`, `B04-L1-06`,
// `B04-L1-15`): the first draft save creates the journey; a publish moves the
// deferred `current_publication_id` pointer and inserts the publication and
// its deliverables in one batch, or writes nothing; withdrawals and external
// approvals are insert-only children bound to the journey's project; and the
// publish conditions are checked again inside the batch, so a concurrent
// source, draft, archive, approval or evidence change loses nothing.

const { owner, director, staff, cto } = CLIENT_USERS;
const { p, q } = CLIENT_PROJECTS;
const HASH = "a1".repeat(32);

type JourneyCommand = GuardedMutationCommand<"client_journey">;
type JourneyChildren = NonNullable<JourneyCommand["children"]>;

beforeEach(seedClientJourneyFixture);

function expectReady(prepared: PreparedGuardedMutation): () => Promise<GuardedMutationResult> {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready mutation, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

async function signatureOfP(): Promise<ClientSourceSignature> {
  const signature = await readClientSourceSignature(env.DB, p);
  if (signature === null) {
    throw new Error("project P has no signature");
  }
  return signature;
}

function publicationChild(overrides: Partial<{ content_hash: string; previous_publication_id: string | null }> = {}) {
  return {
    kind: "insert" as const,
    table: "client_publication" as const,
    values: {
      payload_json: '{"headline":"Synthetic"}',
      content_hash: HASH,
      source_versions_json: '{"projectVersion":1}',
      change_note: null,
      previous_publication_id: null,
      ...overrides,
    },
  };
}

function assetChild(publicId: string, fileRevisionId: string | null, kind: "image" | "pdf" | "link" = "pdf") {
  return {
    kind: "insert" as const,
    table: "client_publication_asset" as const,
    values: { public_id: publicId.padEnd(16, "_"), kind: fileRevisionId === null ? "link" : kind, file_revision_id: fileRevisionId },
  };
}

/** The TASK-100 publish step: pointer, publication and assets, with every publish condition. */
async function publishCommand(
  publicationId: string,
  options: {
    actorId?: string;
    expectedVersion?: number;
    revisions?: string[];
    children?: JourneyChildren;
    signature?: ClientSourceSignature;
  } = {},
): Promise<JourneyCommand> {
  const revisions = options.revisions ?? [];
  return {
    actorId: options.actorId ?? director,
    transport: "web",
    idempotencyKey: `publish-${publicationId}`,
    operation: "client_journey.published",
    resourceTable: "client_journey",
    resourceId: JOURNEY_P,
    expectedVersion: options.expectedVersion ?? 1,
    changes: { current_publication_id: publicationId, last_published_at: PUBLISHED_AT },
    children: options.children ?? [
      publicationChild(),
      ...revisions.map((revision, index) => assetChild(`deliverable-${index}`, revision)),
    ],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "client_journey_leader" },
      { kind: "project_owner_approval_satisfied" },
      { kind: "project_not_archived" },
      { kind: "client_sources_unchanged", signature: options.signature ?? (await signatureOfP()) },
      ...(revisions.length === 0 ? [] : [{ kind: "client_assets_publishable" as const, fileRevisionIds: revisions }]),
    ],
  };
}

function journeyUpdate(key: string, children: JourneyChildren, overrides: Partial<JourneyCommand> = {}): JourneyCommand {
  return {
    actorId: director,
    transport: "web",
    idempotencyKey: key,
    operation: "client_journey.updated",
    resourceTable: "client_journey",
    resourceId: JOURNEY_P,
    expectedVersion: 1,
    changes: {},
    children,
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }],
    ...overrides,
  };
}

const precondition = (condition: string) => ({ ok: false, code: "PRECONDITION_FAILED", condition });

describe("draft saves", () => {
  function createDraft(actorId: string, projectId: string, key = `draft-${actorId}`) {
    return runGuardedCreate(env.DB, {
      actorId,
      transport: "web",
      idempotencyKey: key,
      operation: "client_journey.created",
      resourceTable: "client_journey",
      values: { project_id: projectId, draft_json: '{"headline":"First"}' },
      rootConditions: [
        { kind: "actor_sees_project" },
        { kind: "client_journey_leader" },
        { kind: "project_not_archived" },
      ],
    });
  }

  it("creates the journey at version 1 with the actor as creator, once per project", async () => {
    expect(await createDraft(cto, q)).toMatchObject({ ok: true, result: { resourceType: "client_journey", version: 1 } });
    expect(
      await selectRows(
        "SELECT draft_json, current_publication_id, last_published_at, created_by_user_id, version FROM client_journey WHERE project_id = ?",
        q,
      ),
    ).toEqual([
      {
        draft_json: '{"headline":"First"}',
        current_publication_id: null,
        last_published_at: null,
        created_by_user_id: cto,
        version: 1,
      },
    ]);
    const before = await readClientState();
    expect(await createDraft(owner, q)).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "values.project_id", message: "is already taken" }],
    });
    expect(await readClientState()).toEqual(before);
  });

  it("refuses a hidden project first, then Staff, then an archived project", async () => {
    await env.DB.prepare("DELETE FROM client_journey").run();
    const before = await readClientState();
    expect(await createDraft(director, q)).toEqual(precondition("actor_sees_project"));
    expect(await createDraft(staff, p)).toEqual(precondition("client_journey_leader"));
    expect(await readClientState()).toEqual(before);
    await setProjectState(p, { archived: true });
    expect(await createDraft(staff, p, "draft-staff-archived")).toEqual(precondition("client_journey_leader"));
    expect(await createDraft(director, p)).toEqual(precondition("project_not_archived"));
    expect(await countRows("client_journey")).toBe(0);
  });

  it("updates the draft at the expected version only", async () => {
    const save = (key: string, expectedVersion: number, draft: string) =>
      runGuardedMutation(env.DB, journeyUpdate(key, [], { expectedVersion, changes: { draft_json: draft }, children: undefined }));
    expect(await save("save-1", 1, '{"headline":"Second"}')).toMatchObject({ ok: true, result: { version: 2 } });
    expect(await save("save-stale", 1, '{"headline":"Lost"}')).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 2 });
    expect(await selectRows("SELECT draft_json FROM client_journey WHERE id = ?", JOURNEY_P)).toEqual([
      { draft_json: '{"headline":"Second"}' },
    ]);
  });

  it("never moves a journey to another project", async () => {
    const moved = await runGuardedMutation(
      env.DB,
      journeyUpdate("move", [], { changes: { project_id: q } as unknown as JourneyCommand["changes"] }),
    );
    expect(moved).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "changes.project_id" }] });
  });
});

describe("publish", () => {
  it("commits the pointer, the publication and its deliverables in one batch", async () => {
    const revision = await insertPublishableRevision("asset-a");
    const command = await publishCommand("pub-1", {
      revisions: [revision],
      children: [publicationChild(), assetChild("report", revision), assetChild("site", null)],
    });
    expect(await runGuardedMutation(env.DB, command)).toMatchObject({ ok: true, replayed: false, result: { version: 2 } });
    expect(
      await selectRows("SELECT current_publication_id, last_published_at, version FROM client_journey WHERE id = ?", JOURNEY_P),
    ).toEqual([{ current_publication_id: "pub-1", last_published_at: PUBLISHED_AT, version: 2 }]);
    expect(
      await selectRows(
        "SELECT id, project_id, pub_version, content_hash, previous_publication_id, published_by_user_id, published_at FROM client_publication",
      ),
    ).toEqual([
      {
        id: "pub-1",
        project_id: p,
        pub_version: 1,
        content_hash: HASH,
        previous_publication_id: null,
        published_by_user_id: director,
        published_at: PUBLISHED_AT,
      },
    ]);
    expect(
      await selectRows("SELECT publication_id, project_id, public_id, kind, file_revision_id FROM client_publication_asset ORDER BY public_id"),
    ).toEqual([
      { publication_id: "pub-1", project_id: p, public_id: "report__________", kind: "pdf", file_revision_id: revision },
      { publication_id: "pub-1", project_id: p, public_id: "site____________", kind: "link", file_revision_id: null },
    ]);
    expect(await ledgerCounts()).toEqual({ audit: 1, receipts: 1, outbox: 1 });
    // A retry replays the stored receipt and adds no version.
    expect(await runGuardedMutation(env.DB, command)).toMatchObject({ ok: true, replayed: true });
    expect(await countRows("client_publication")).toBe(1);
  });

  it("numbers versions per project and links the previous publication of this project only", async () => {
    await insertPublication("pub-q", q, 7);
    expect(await runGuardedMutation(env.DB, await publishCommand("pub-1"))).toMatchObject({ ok: true });
    const second = await publishCommand("pub-2", {
      expectedVersion: 2,
      children: [publicationChild({ previous_publication_id: "pub-1" })],
    });
    expect(await runGuardedMutation(env.DB, second)).toMatchObject({ ok: true });
    expect(
      await selectRows("SELECT id, pub_version, previous_publication_id FROM client_publication WHERE project_id = ? ORDER BY pub_version", p),
    ).toEqual([
      { id: "pub-1", pub_version: 1, previous_publication_id: null },
      { id: "pub-2", pub_version: 2, previous_publication_id: "pub-1" },
    ]);
    const before = await readClientState();
    const foreign = await publishCommand("pub-3", {
      expectedVersion: 3,
      children: [publicationChild({ previous_publication_id: "pub-q" })],
    });
    expect(await runGuardedMutation(env.DB, foreign)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await readClientState()).toEqual(before);
  });

  it.each<[string, () => JourneyChildren]>([
    ["a publication CHECK (content hash)", () => [publicationChild({ content_hash: "Z".repeat(64) })]],
    ["a deliverable CHECK (public id alphabet)", () => [publicationChild(), assetChild("report", null), assetChild("bad id!", null)]],
    ["a duplicate public id", () => [publicationChild(), assetChild("report", null), assetChild("report", null)]],
  ])("keeps the pointer and every row unchanged when the batch hits %s", async (_label, children) => {
    await insertPublication("pub-0", p, 1, { current: true });
    const before = await readClientState();
    const command = await publishCommand("pub-1", { expectedVersion: 2, children: children() });
    expect(await runGuardedMutation(env.DB, command)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await readClientState()).toEqual(before);
  });

  it("rolls everything back when the pointer names no publication at COMMIT", async () => {
    // The deferred key fails at COMMIT, which D1 reports without a SQLite
    // cause, so the guard rethrows instead of naming a constraint.
    const before = await readClientState();
    const command = await publishCommand("pub-1");
    await expect(runGuardedMutation(env.DB, { ...command, children: undefined })).rejects.toThrow();
    expect(await readClientState()).toEqual(before);
  });

  it("aborts on an unpublishable revision even without client_assets_publishable", async () => {
    const withdrawn = await insertPublishableRevision("asset-withdrawn");
    await withdrawEvidence("asset-withdrawn");
    await insertFileEvidence(CLIENT_TASKS.q, "asset-q");
    const before = await readClientState();
    for (const revision of [withdrawn, revisionOf("asset-q"), "absent-revision"]) {
      const command = await publishCommand(`pub-${revision}`, { children: [publicationChild(), assetChild("report", revision)] });
      expect(await runGuardedMutation(env.DB, command), revision).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    }
    expect(await readClientState()).toEqual(before);
  });

  it("aborts on a link that names a file revision, publishable or not, instead of dropping the id", async () => {
    const publishable = await insertPublishableRevision("asset-publishable");
    const before = await readClientState();
    for (const revision of [publishable, "absent-revision"]) {
      const child = assetChild("site", null);
      const command = await publishCommand(`pub-${revision}`, {
        children: [publicationChild(), { ...child, values: { ...child.values, file_revision_id: revision } }],
      });
      expect(await runGuardedMutation(env.DB, command), revision).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    }
    expect(await readClientState()).toEqual(before);
  });

  it(`publishes ${CLIENT_DELIVERABLES_MAX} deliverables with every condition and refuses one more`, async () => {
    const revisions: string[] = [];
    for (let index = 0; index < CLIENT_DELIVERABLES_MAX; index += 1) {
      revisions.push(await insertPublishableRevision(`asset-${index}`));
    }
    const over = await publishCommand("pub-over", {
      revisions,
      children: [publicationChild(), ...revisions.map((id, index) => assetChild(`d-${index}`, id)), assetChild("d-over", null)],
    });
    expect(await runGuardedMutation(env.DB, over)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await runGuardedMutation(env.DB, await publishCommand("pub-1", { revisions }))).toMatchObject({ ok: true });
    expect(await countRows("client_publication_asset", "publication_id = 'pub-1'")).toBe(CLIENT_DELIVERABLES_MAX);
  });

  it("refuses two publications in one write", async () => {
    const command = await publishCommand("pub-1", { children: [publicationChild(), publicationChild()] });
    expect(await runGuardedMutation(env.DB, command)).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "children[1]" }],
    });
  });

  it("refuses a Director or CTO on a strategic project and lets the owner publish", async () => {
    await setProjectState(p, { requiresOwnerApproval: true });
    const before = await readClientState();
    for (const actorId of [director, cto]) {
      expect(await runGuardedMutation(env.DB, await publishCommand(`pub-${actorId}`, { actorId }))).toEqual(
        precondition("project_owner_approval_satisfied"),
      );
    }
    expect(await readClientState()).toEqual(before);
    expect(await runGuardedMutation(env.DB, await publishCommand("pub-1", { actorId: owner }))).toMatchObject({ ok: true });
  });

  it.each<[string, string, () => Promise<unknown>]>([
    ["the project became strategic", "project_owner_approval_satisfied", () => setProjectState(p, { requiresOwnerApproval: true })],
    ["the project was archived", "project_not_archived", () => setProjectState(p, { archived: true })],
    ["the actor was demoted to Staff", "client_journey_leader", () =>
      env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(director).run()],
    ["the actor lost the project", "actor_sees_project", () => removeTeamMember("exec-team-x", director)],
    ["a task was added", "client_sources_unchanged", () => insertTask("late-task", p)],
    ["the evidence was withdrawn", "client_assets_publishable", () => withdrawEvidence("asset-a")],
  ])("fails inside the batch when %s after the pre-check", async (_label, condition, race) => {
    const revision = await insertPublishableRevision("asset-a");
    const commit = expectReady(await prepareGuardedMutation(env.DB, await publishCommand("pub-1", { revisions: [revision] })));
    await race();
    const before = await readClientState();
    expect(await commit()).toEqual(precondition(condition));
    expect(await readClientState()).toEqual(before);
  });

  it("commits one of two concurrent publishes of the same draft version", async () => {
    const first = expectReady(await prepareGuardedMutation(env.DB, await publishCommand("pub-1")));
    const second = expectReady(await prepareGuardedMutation(env.DB, await publishCommand("pub-2")));
    expect(await first()).toMatchObject({ ok: true });
    expect(await second()).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 2 });
    expect(await selectRows("SELECT id, pub_version FROM client_publication")).toEqual([{ id: "pub-1", pub_version: 1 }]);
  });

  it("refuses a suspended actor", async () => {
    const command = await publishCommand("pub-1");
    await setRowColumn("member", director, "status", "suspended");
    expect(await runGuardedMutation(env.DB, command)).toEqual({ ok: false, code: "FORBIDDEN" });
  });
});

describe("withdrawals and external approvals", () => {
  beforeEach(async () => {
    await insertPublication("pub-1", p, 1);
    await insertPublicationAsset("asset-1", "pub-1", p);
    await insertPublication("pub-q", q, 1);
    await insertPublicationAsset("asset-q", "pub-q", q);
  });

  const withdrawal = (publicationId: string) => ({
    kind: "insert" as const,
    table: "client_publication_withdrawal" as const,
    values: { publication_id: publicationId, reason: "Wrong client wording" },
  });
  const assetWithdrawal = (assetId: string) => ({
    kind: "insert" as const,
    table: "client_asset_withdrawal" as const,
    values: { asset_id: assetId, reason: "Outdated file" },
  });
  const approval = (publicationId: string, assetId: string | null) => ({
    kind: "insert" as const,
    table: "client_external_approval" as const,
    values: {
      publication_id: publicationId,
      asset_id: assetId,
      approver_name: "Synthetic Client",
      channel: "email",
      evidence_reference: "Synthetic email reference",
      approved_on_date: "2026-12-21",
      note: null,
    },
  });

  it("withdraws the current publication and clears the pointer, once", async () => {
    await env.DB.prepare("UPDATE client_journey SET current_publication_id = 'pub-1', last_published_at = ? WHERE id = ?")
      .bind(PUBLISHED_AT, JOURNEY_P)
      .run();
    const withdraw = (key: string, expectedVersion: number) =>
      runGuardedMutation(
        env.DB,
        journeyUpdate(key, [withdrawal("pub-1")], {
          expectedVersion,
          changes: { current_publication_id: null },
          rootConditions: [
            { kind: "actor_sees_project" },
            { kind: "client_journey_leader" },
            { kind: "publication_of_journey", publicationId: "pub-1" },
          ],
        }),
      );
    // Withdrawal stays allowed on an archived, strategic project (`B04-L2-01`, `B04-L2-09`).
    await setProjectState(p, { archived: true, requiresOwnerApproval: true });
    expect(await withdraw("withdraw-1", 1)).toMatchObject({ ok: true });
    expect(await selectRows("SELECT publication_id, project_id, withdrawn_by_user_id FROM client_publication_withdrawal")).toEqual([
      { publication_id: "pub-1", project_id: p, withdrawn_by_user_id: director },
    ]);
    expect(await selectRows("SELECT current_publication_id, last_published_at FROM client_journey WHERE id = ?", JOURNEY_P)).toEqual([
      { current_publication_id: null, last_published_at: PUBLISHED_AT },
    ]);
    expect(await withdraw("withdraw-2", 2)).toEqual(precondition("publication_of_journey"));
  });

  it("records an asset withdrawal and an approval bound to the journey's project and the actor", async () => {
    const command = journeyUpdate("children", [assetWithdrawal("asset-1"), approval("pub-1", "asset-1"), approval("pub-1", null)]);
    expect(await runGuardedMutation(env.DB, command)).toMatchObject({ ok: true });
    expect(await selectRows("SELECT asset_id, project_id, withdrawn_by_user_id FROM client_asset_withdrawal")).toEqual([
      { asset_id: "asset-1", project_id: p, withdrawn_by_user_id: director },
    ]);
    expect(
      await selectRows("SELECT publication_id, project_id, asset_id, recorded_by_user_id FROM client_external_approval ORDER BY asset_id"),
    ).toEqual([
      { publication_id: "pub-1", project_id: p, asset_id: null, recorded_by_user_id: director },
      { publication_id: "pub-1", project_id: p, asset_id: "asset-1", recorded_by_user_id: director },
    ]);
  });

  it.each<[string, () => JourneyChildren]>([
    ["a publication withdrawal", () => [withdrawal("pub-q")]],
    ["an asset withdrawal", () => [assetWithdrawal("asset-q")]],
    ["an approval of a publication", () => [approval("pub-q", null)]],
    ["an approval of an asset", () => [approval("pub-1", "asset-q")]],
  ])("refuses %s of another project, writing nothing", async (_label, children) => {
    const before = await readClientState();
    expect(await runGuardedMutation(env.DB, journeyUpdate("foreign", children()))).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
    });
    expect(await readClientState()).toEqual(before);
  });

  it("keeps every child insert-only and its guard-bound columns out of the caller's hands", async () => {
    const remove = (table: string, where: object) =>
      runGuardedMutation(
        env.DB,
        journeyUpdate(`delete-${table}`, [{ kind: "delete", table, where }] as unknown as JourneyChildren),
      );
    for (const [table, where] of [
      ["client_publication", { content_hash: HASH }],
      ["client_publication_asset", { kind: "link" }],
      ["client_publication_withdrawal", { publication_id: "pub-1" }],
      ["client_asset_withdrawal", { asset_id: "asset-1" }],
      ["client_external_approval", { publication_id: "pub-1" }],
    ] as const) {
      expect(await remove(table, where), table).toMatchObject({
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: [{ field: "children[0].kind" }],
      });
    }
    const forged = { ...withdrawal("pub-1") };
    const command = journeyUpdate("forged", [
      { ...forged, values: { ...forged.values, project_id: q, withdrawn_by_user_id: owner } },
    ] as unknown as JourneyChildren);
    expect(await runGuardedMutation(env.DB, command)).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "children[0].values.project_id" }, { field: "children[0].values.withdrawn_by_user_id" }],
    });
  });
});
