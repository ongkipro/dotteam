import { CLIENT_DELIVERABLES_MAX, SHARE_LINK_ACTIVE_MAX } from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  CLIENT_SOURCE_SIGNATURE_FIELDS,
  readClientSourceSignature,
  type ClientSourceSignature,
} from "../../src/db/guarded-client-conditions";
import {
  orderGuardedRootConditions,
  renderGuardedRootCondition,
  validateCompositeStepRootConditions,
  validateGuardedRootConditions,
  type GuardedConditionSubject,
  type GuardedRootCondition,
} from "../../src/db/guarded-root-conditions";
import {
  CLIENT_PROJECTS,
  CLIENT_TASKS,
  CLIENT_USERS,
  JOURNEY_P,
  insertJourney,
  insertPublication,
  insertPublicationWithdrawal,
  insertPublishableRevision,
  insertShareLink,
  revisionOf,
  seedClientJourneyFixture,
  setProjectState,
} from "../helpers/db-mutation-client-fixture";
import { conditionHolds, insertMilestone } from "../helpers/db-mutation-coordination-fixture";
import {
  insertBlocker,
  insertFileEvidence,
  insertProjectUpdate,
  insertTask,
  removeTeamMember,
  setRowColumn,
  tombstoneFile,
  withdrawEvidence,
} from "../helpers/db-mutation-execution-fixture";

// TASK-097 client-journey root conditions (0007, `B04-L1-06`, `B04-L1-10`,
// `B04-L2-01`, `B04-L2-08`, `B04-L2-09`): each kind holds and fails in SQL on
// every root it is allowed on, `client_sources_unchanged` sees all seven
// sources, and the allowlist, field checks and evaluation order are pinned.
// `d1-mutation-client-journey.test.ts` and `d1-mutation-client-sharing.test.ts`
// run the kinds inside real writes and races.

const { owner, director, staff, cto, outsider, suspended } = CLIENT_USERS;
const { p, q, completed } = CLIENT_PROJECTS;
const LINK_P = "client-link-p";
const LINK_Q = "client-link-q";
const JOURNEY_Q = "client-journey-q";

const journeyRow: GuardedConditionSubject = { table: "client_journey", rowId: JOURNEY_P };
const linkRow: GuardedConditionSubject = { table: "share_link", rowId: LINK_P };
const projectRow = (rowId: string = p): GuardedConditionSubject => ({ table: "project", rowId });
const createIn = (table: "client_journey" | "share_link", projectId: string): GuardedConditionSubject => ({
  table,
  createValues: { project_id: projectId },
});

/** Every way a client-journey kind can be anchored on project P. */
const P_SUBJECTS: readonly [string, GuardedConditionSubject][] = [
  ["a client_journey update", journeyRow],
  ["a client_journey create", createIn("client_journey", p)],
  ["a share_link update", linkRow],
  ["a share_link create", createIn("share_link", p)],
  ["a project update", projectRow()],
];

function holds(condition: GuardedRootCondition, actorId: string, subject: GuardedConditionSubject): Promise<boolean> {
  return conditionHolds(renderGuardedRootCondition(condition, actorId, subject));
}

beforeEach(async () => {
  await seedClientJourneyFixture();
  await insertJourney(JOURNEY_Q, q);
  await insertShareLink(LINK_P, p);
  await insertShareLink(LINK_Q, q);
});

describe.each(P_SUBJECTS)("project-anchored kinds on %s", (_label, subject) => {
  it("client_journey_leader: an active owner, Director or CTO who sees the project", async () => {
    const condition: GuardedRootCondition = { kind: "client_journey_leader" };
    expect(await holds(condition, owner, subject)).toBe(true);
    expect(await holds(condition, director, subject)).toBe(true);
    expect(await holds(condition, cto, subject)).toBe(true);
    // Staff on the project's team sees it but never leads it.
    expect(await holds(condition, staff, subject)).toBe(false);
    expect(await holds(condition, outsider, subject)).toBe(false);
    // A leader who loses the project, or the active status, stops holding.
    await removeTeamMember("exec-team-x", director);
    expect(await holds(condition, director, subject)).toBe(false);
    await setRowColumn("member", cto, "status", "suspended");
    expect(await holds(condition, cto, subject)).toBe(false);
  });

  it("project_not_archived and project_archived are exact opposites on a stored project", async () => {
    expect(await holds({ kind: "project_not_archived" }, director, subject)).toBe(true);
    expect(await holds({ kind: "project_archived" }, director, subject)).toBe(false);
    await setProjectState(p, { archived: true });
    expect(await holds({ kind: "project_not_archived" }, director, subject)).toBe(false);
    expect(await holds({ kind: "project_archived" }, director, subject)).toBe(true);
  });

  it("project_closed holds only for completed and canceled", async () => {
    for (const [lifecycle, closed] of [
      ["draft", false],
      ["active", false],
      ["on_hold", false],
      ["completed", true],
      ["canceled", true],
    ] as const) {
      await setProjectState(p, { lifecycle });
      expect(await holds({ kind: "project_closed" }, director, subject), lifecycle).toBe(closed);
    }
  });

  it("project_owner_approval_satisfied: only an active owner on a strategic project", async () => {
    const condition: GuardedRootCondition = { kind: "project_owner_approval_satisfied" };
    expect(await holds(condition, director, subject)).toBe(true);
    await setProjectState(p, { requiresOwnerApproval: true });
    expect(await holds(condition, director, subject)).toBe(false);
    expect(await holds(condition, cto, subject)).toBe(false);
    expect(await holds(condition, owner, subject)).toBe(true);
    await setRowColumn("member", owner, "status", "suspended");
    expect(await holds(condition, owner, subject)).toBe(false);
  });
});

describe("absent and hidden rows", () => {
  it("never satisfies a project gate for an absent row", async () => {
    const absent: GuardedConditionSubject[] = [
      { table: "client_journey", rowId: "absent" },
      { table: "share_link", rowId: "absent" },
      projectRow("absent"),
      createIn("client_journey", "absent"),
    ];
    for (const subject of absent) {
      for (const kind of [
        "client_journey_leader",
        "project_not_archived",
        "project_archived",
        "project_closed",
        "project_owner_approval_satisfied",
      ] as const) {
        expect(await holds({ kind }, owner, subject), `${kind} ${JSON.stringify(subject)}`).toBe(false);
      }
    }
  });

  it("hides project Q from Director D on both roots", async () => {
    for (const subject of [
      { table: "client_journey", rowId: JOURNEY_Q },
      { table: "share_link", rowId: LINK_Q },
      createIn("client_journey", q),
      createIn("share_link", q),
    ] as const) {
      expect(await holds({ kind: "client_journey_leader" }, director, subject)).toBe(false);
      expect(await holds({ kind: "actor_sees_project" }, director, subject)).toBe(false);
      expect(await holds({ kind: "client_journey_leader" }, cto, subject)).toBe(true);
    }
    expect(await holds({ kind: "client_journey_leader" }, suspended, journeyRow)).toBe(false);
  });
});

describe("client_sources_unchanged (`B04-L1-06`)", () => {
  async function signatureOf(projectId: string): Promise<ClientSourceSignature> {
    const signature = await readClientSourceSignature(env.DB, projectId);
    if (signature === null) {
      throw new Error(`no signature for ${projectId}`);
    }
    return signature;
  }

  async function seedEverySource(): Promise<void> {
    await insertMilestone("sig-milestone", p);
    await insertBlocker(CLIENT_TASKS.t, "sig-blocker");
    await insertProjectUpdate("sig-update", p, staff);
    await insertKpi("sig-kpi", p);
    await insertBaseline("sig-baseline-1", p, 1);
  }

  async function insertKpi(id: string, projectId: string): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO project_period_kpi (id, project_id, name, period_start, period_end, target_value, created_by_user_id)
       VALUES (?, ?, 'Synthetic KPI', '2026-12-01', '2026-12-31', 5, ?)`,
    )
      .bind(id, projectId, director)
      .run();
  }

  async function insertBaseline(id: string, projectId: string, version: number): Promise<void> {
    await env.DB.prepare(
      "INSERT INTO project_baseline (id, project_id, baseline_version, reason, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(id, projectId, version, version > 1 ? "Scope added" : null, director)
      .run();
  }

  const bumpVersion = (table: string, id: string) =>
    env.DB.prepare(`UPDATE ${table} SET version = version + 1 WHERE id = ?`).bind(id).run();

  it("reads every field of the project's own rows", async () => {
    await seedEverySource();
    expect(await signatureOf(p)).toEqual({
      projectVersion: 1,
      baselineVersion: 1,
      milestoneCount: 1,
      milestoneVersionSum: 1,
      periodKpiCount: 1,
      periodKpiVersionSum: 1,
      taskCount: 2,
      taskVersionSum: 2,
      blockerCount: 1,
      blockerVersionSum: 1,
      updateCount: 1,
      updateVersionSum: 1,
    });
    // A project without any source rows reads zeros, and an absent one has no signature.
    expect(await signatureOf(completed)).toMatchObject({ projectVersion: 1, baselineVersion: 0, taskCount: 0, taskVersionSum: 0 });
    expect(await readClientSourceSignature(env.DB, "absent")).toBeNull();
  });

  it.each<[string, () => Promise<unknown>]>([
    ["a project write (lifecycle, health override, baseline or teams)", () => bumpVersion("project", p)],
    ["a new baseline version", () => insertBaseline("sig-baseline-2", p, 2)],
    ["a milestone verify", () => bumpVersion("milestone", "sig-milestone")],
    ["a new milestone", () => insertMilestone("sig-milestone-2", p)],
    ["a KPI edit", () => bumpVersion("project_period_kpi", "sig-kpi")],
    ["a new KPI", () => insertKpi("sig-kpi-2", p)],
    ["a task status change", () => bumpVersion("task", CLIENT_TASKS.t)],
    ["a new task", () => insertTask("sig-task-2", p)],
    ["a blocker edit", () => bumpVersion("blocker", "sig-blocker")],
    ["a raised blocker", () => insertBlocker(CLIENT_TASKS.t2, "sig-blocker-2")],
    ["a posted project update", () => bumpVersion("project_update", "sig-update")],
    ["a new project update", () => insertProjectUpdate("sig-update-2", p, director)],
  ])("stops holding after %s", async (_label, change) => {
    await seedEverySource();
    const condition: GuardedRootCondition = { kind: "client_sources_unchanged", signature: await signatureOf(p) };
    expect(await holds(condition, director, journeyRow)).toBe(true);
    await change();
    expect(await holds(condition, director, journeyRow)).toBe(false);
  });

  it.each(CLIENT_SOURCE_SIGNATURE_FIELDS)("compares %s on its own", async (field) => {
    await seedEverySource();
    const signature = await signatureOf(p);
    const changed = { ...signature, [field]: signature[field] + 1 };
    expect(await holds({ kind: "client_sources_unchanged", signature }, director, journeyRow)).toBe(true);
    expect(await holds({ kind: "client_sources_unchanged", signature: changed }, director, journeyRow)).toBe(false);
  });

  it("ignores another project's writes and never holds for an absent journey", async () => {
    await seedEverySource();
    const condition: GuardedRootCondition = { kind: "client_sources_unchanged", signature: await signatureOf(p) };
    await insertTask("sig-task-q", q);
    await insertMilestone("sig-milestone-q", q);
    await insertBlocker(CLIENT_TASKS.q, "sig-blocker-q");
    await insertKpi("sig-kpi-q", q);
    await insertProjectUpdate("sig-update-q", q, cto);
    await insertBaseline("sig-baseline-q", q, 1);
    await bumpVersion("project", q);
    expect(await holds(condition, director, journeyRow)).toBe(true);
    expect(await holds(condition, director, { table: "client_journey", rowId: "absent" })).toBe(false);
  });

  it.each<[string, unknown]>([
    ["a missing field", { projectVersion: 1 }],
    ["an extra field", "extra"],
    ["a negative value", -1],
    ["a fraction", 1.5],
    ["a numeric string", "1"],
    ["an unsafe integer", Number.MAX_SAFE_INTEGER + 1],
    ["null", null],
  ])("refuses a signature with %s", async (label, value) => {
    const signature = await signatureOf(p);
    const invalid =
      label === "a missing field" || value === null
        ? value
        : label === "an extra field"
          ? { ...signature, extra: 1 }
          : { ...signature, taskVersionSum: value };
    const errors = validateGuardedRootConditions(
      "client_journey",
      [{ kind: "client_sources_unchanged", signature: invalid }],
      "rootConditions",
      "update",
    );
    expect(errors.map((error) => error.field)).toEqual(["rootConditions[0].signature"]);
  });
});

describe("client_assets_publishable (`B04-L1-06`, `B04-L2-07`)", () => {
  const publishable = (...fileRevisionIds: string[]): GuardedRootCondition => ({
    kind: "client_assets_publishable",
    fileRevisionIds,
  });

  it("holds for live, non-withdrawn evidence revisions of the project's own tasks", async () => {
    const first = await insertPublishableRevision("asset-a");
    const second = await insertPublishableRevision("asset-b", CLIENT_TASKS.t2);
    expect(await holds(publishable(first), director, journeyRow)).toBe(true);
    expect(await holds(publishable(first, second), director, journeyRow)).toBe(true);
    // One unpublishable id fails the whole list.
    expect(await holds(publishable(first, "absent-revision"), director, journeyRow)).toBe(false);
  });

  it("fails for withdrawn evidence and for a tombstoned file", async () => {
    const revision = await insertPublishableRevision("asset-a");
    await withdrawEvidence("asset-a");
    expect(await holds(publishable(revision), director, journeyRow)).toBe(false);
    const other = await insertPublishableRevision("asset-b");
    await tombstoneFile("asset-b-file");
    expect(await holds(publishable(other), director, journeyRow)).toBe(false);
  });

  it("fails for another project's evidence, even for the workspace owner who can read it", async () => {
    await insertFileEvidence(CLIENT_TASKS.q, "asset-q");
    expect(await holds(publishable(revisionOf("asset-q")), owner, journeyRow)).toBe(false);
    expect(await holds(publishable(revisionOf("asset-q")), owner, { table: "client_journey", rowId: JOURNEY_Q })).toBe(true);
  });

  it("fails for a later revision of the same file that no evidence pins, even for its uploader", async () => {
    await insertPublishableRevision("asset-a");
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO upload_reservation
           (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
         VALUES ('asset-a-revision-2', 'replace', 'asset-a-file', 'files/asset-a-file/asset-a-revision-2', 'evidence.pdf', 1024, 'attached', ?)`,
      ).bind(staff),
      env.DB.prepare(
        `INSERT INTO file_revision
           (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
         VALUES ('asset-a-revision-2', 'asset-a-file', 2, 'files/asset-a-file/asset-a-revision-2', 'evidence.pdf', 'application/pdf', 1024, ?, ?)`,
      ).bind("e".repeat(64), staff),
    ]);
    expect(await holds(publishable("asset-a-revision-2"), staff, journeyRow)).toBe(false);
    expect(await holds(publishable(revisionOf("asset-a")), staff, journeyRow)).toBe(true);
  });

  it("never holds for a listed value that is not a JSON string", async () => {
    const revision = await insertPublishableRevision("asset-a");
    const smuggled = publishable(revision, null as unknown as string);
    expect(await holds(smuggled, director, journeyRow)).toBe(false);
  });

  it(`lists 1-${CLIENT_DELIVERABLES_MAX} revisions`, () => {
    const errorsFor = (count: number) =>
      validateGuardedRootConditions(
        "client_journey",
        [publishable(...Array.from({ length: count }, (_, index) => `revision-${index}`))],
        "rootConditions",
        "update",
      ).map((error) => error.field);
    expect(errorsFor(0)).toEqual(["rootConditions[0].fileRevisionIds"]);
    expect(errorsFor(CLIENT_DELIVERABLES_MAX)).toEqual([]);
    expect(errorsFor(CLIENT_DELIVERABLES_MAX + 1)).toEqual(["rootConditions[0].fileRevisionIds"]);
  });
});

describe("publication_of_journey and publication_is_current", () => {
  const ofJourney = (publicationId: string): GuardedRootCondition => ({ kind: "publication_of_journey", publicationId });
  const isCurrent = (publicationId: string): GuardedRootCondition => ({ kind: "publication_is_current", publicationId });

  beforeEach(async () => {
    await insertPublication("pub-1", p, 1, { current: true });
  });

  it("publication_of_journey holds for any non-withdrawn version of the project", async () => {
    expect(await holds(ofJourney("pub-1"), director, journeyRow)).toBe(true);
    await insertPublication("pub-2", p, 2, { current: true });
    expect(await holds(ofJourney("pub-1"), director, journeyRow)).toBe(true);
    await insertPublicationWithdrawal("pub-1", p);
    expect(await holds(ofJourney("pub-1"), director, journeyRow)).toBe(false);
    expect(await holds(ofJourney("pub-2"), director, journeyRow)).toBe(true);
  });

  it("publication_of_journey fails for another project's or an absent publication", async () => {
    await insertPublication("pub-q", q, 1, { current: true });
    expect(await holds(ofJourney("pub-q"), owner, journeyRow)).toBe(false);
    expect(await holds(ofJourney("absent"), owner, journeyRow)).toBe(false);
  });

  it("publication_is_current holds only for the version the project's journey points at", async () => {
    expect(await holds(isCurrent("pub-1"), director, linkRow)).toBe(true);
    await insertPublication("pub-2", p, 2, { current: true });
    expect(await holds(isCurrent("pub-1"), director, linkRow)).toBe(false);
    expect(await holds(isCurrent("pub-2"), director, linkRow)).toBe(true);
    // The pointer alone is not enough: a withdrawn publication is never current.
    await insertPublicationWithdrawal("pub-2", p);
    expect(await holds(isCurrent("pub-2"), director, linkRow)).toBe(false);
  });

  it("publication_is_current fails for another project's current publication and without a journey", async () => {
    await insertPublication("pub-q", q, 1, { current: true });
    expect(await holds(isCurrent("pub-q"), owner, linkRow)).toBe(false);
    await insertShareLink("client-link-completed", completed);
    expect(await holds(isCurrent("pub-1"), owner, { table: "share_link", rowId: "client-link-completed" })).toBe(false);
  });
});

describe("share-link kinds", () => {
  const listed = (...linkIds: string[]): GuardedRootCondition => ({ kind: "project_active_share_links_listed", linkIds });

  it.each<[string, GuardedConditionSubject]>([
    ["project", projectRow()],
    ["share_link", linkRow],
  ])("project_active_share_links_listed on a %s row fails for one unlisted active link", async (_label, subject) => {
    expect(await holds(listed(LINK_P), director, subject)).toBe(true);
    expect(await holds(listed(), director, subject)).toBe(false);
    await insertShareLink("client-link-late", p);
    expect(await holds(listed(LINK_P), director, subject)).toBe(false);
    expect(await holds(listed(LINK_P, "client-link-late"), director, subject)).toBe(true);
    // An expired link still counts as active: archive revokes it too.
    await insertShareLink("client-link-expired", p, { expiresAt: "2026-01-01T00:00:00Z" });
    expect(await holds(listed(LINK_P, "client-link-late"), director, subject)).toBe(false);
  });

  it("project_active_share_links_listed ignores revoked links and other projects' links", async () => {
    await insertShareLink("client-link-revoked", p, { revoked: true });
    expect(await holds(listed(LINK_P), director, projectRow())).toBe(true);
    // No active link at all: the empty list holds.
    expect(await holds(listed(), owner, projectRow(completed))).toBe(true);
  });

  it("project_active_share_links_listed is not hidden by a non-string listed value", async () => {
    expect(await holds(listed(null as unknown as string), director, projectRow())).toBe(false);
  });

  it(`share_link_count_below holds below ${SHARE_LINK_ACTIVE_MAX} active links and frees on revoke`, async () => {
    const condition: GuardedRootCondition = { kind: "share_link_count_below" };
    const create = createIn("share_link", p);
    for (let index = 1; index < SHARE_LINK_ACTIVE_MAX - 1; index += 1) {
      await insertShareLink(`client-link-${index}`, p);
    }
    await insertShareLink("client-link-old", p, { revoked: true });
    // 19 active links (LINK_P included), one revoked.
    expect(await holds(condition, director, create)).toBe(true);
    await insertShareLink("client-link-last", p);
    expect(await holds(condition, director, create)).toBe(false);
    expect(await holds(condition, director, createIn("share_link", q))).toBe(true);
    await env.DB.prepare("UPDATE share_link SET status = 'revoked', revoked_at = '2026-12-21T09:30:00Z', revoked_by_user_id = ? WHERE id = ?")
      .bind(director, LINK_P)
      .run();
    expect(await holds(condition, director, create)).toBe(true);
  });
});

describe("allowlist, limits and order", () => {
  const signature = Object.fromEntries(CLIENT_SOURCE_SIGNATURE_FIELDS.map((name) => [name, 1])) as unknown as ClientSourceSignature;
  const every: Record<string, GuardedRootCondition> = {
    client_journey_leader: { kind: "client_journey_leader" },
    project_owner_approval_satisfied: { kind: "project_owner_approval_satisfied" },
    project_not_archived: { kind: "project_not_archived" },
    project_archived: { kind: "project_archived" },
    project_closed: { kind: "project_closed" },
    publication_of_journey: { kind: "publication_of_journey", publicationId: "pub-1" },
    share_link_count_below: { kind: "share_link_count_below" },
    client_assets_publishable: { kind: "client_assets_publishable", fileRevisionIds: ["revision-1"] },
    publication_is_current: { kind: "publication_is_current", publicationId: "pub-1" },
    project_active_share_links_listed: { kind: "project_active_share_links_listed", linkIds: ["link-1"] },
    client_sources_unchanged: { kind: "client_sources_unchanged", signature },
  };
  const allowedOn = (table: "client_journey" | "share_link" | "project" | "task", shape: "create" | "update" | "composite") =>
    Object.values(every)
      .filter((condition) =>
        shape === "composite"
          ? validateCompositeStepRootConditions(table, [condition], "c").length === 0
          : validateGuardedRootConditions(table, [condition], "c", shape).length === 0,
      )
      .map((condition) => condition.kind);

  it("allows each kind only on the writes of its rule", () => {
    expect(allowedOn("client_journey", "create")).toEqual(["client_journey_leader", "project_not_archived"]);
    expect(allowedOn("client_journey", "update")).toEqual([
      "client_journey_leader",
      "project_owner_approval_satisfied",
      "project_not_archived",
      "publication_of_journey",
      "client_assets_publishable",
      "client_sources_unchanged",
    ]);
    expect(allowedOn("client_journey", "composite")).toEqual([]);
    expect(allowedOn("share_link", "create")).toEqual(["client_journey_leader", "project_not_archived", "share_link_count_below"]);
    expect(allowedOn("share_link", "update")).toEqual([
      "client_journey_leader",
      "project_owner_approval_satisfied",
      "publication_is_current",
      "project_active_share_links_listed",
    ]);
    expect(allowedOn("share_link", "composite")).toEqual(allowedOn("share_link", "update"));
    expect(allowedOn("project", "update")).toEqual([
      "client_journey_leader",
      "project_owner_approval_satisfied",
      "project_not_archived",
      "project_archived",
      "project_closed",
      "project_active_share_links_listed",
    ]);
    expect(allowedOn("project", "composite")).toEqual([
      "client_journey_leader",
      "project_owner_approval_satisfied",
      "project_not_archived",
      "project_closed",
      "project_active_share_links_listed",
    ]);
    for (const shape of ["create", "update", "composite"] as const) {
      expect(allowedOn("task", shape), shape).toEqual([]);
    }
  });

  it("orders visibility (404), authority (403), state (422) and race kinds (409)", () => {
    const shuffled: GuardedRootCondition[] = [
      ...Object.values(every).reverse(),
      { kind: "actor_sees_project" },
    ];
    expect(orderGuardedRootConditions(shuffled).map((condition) => condition.kind)).toEqual([
      "actor_sees_project",
      "client_journey_leader",
      "project_owner_approval_satisfied",
      "project_not_archived",
      "project_archived",
      "project_closed",
      "publication_of_journey",
      "share_link_count_below",
      "client_assets_publishable",
      "publication_is_current",
      "project_active_share_links_listed",
      "client_sources_unchanged",
    ]);
  });

  it("checks the publication id and the link id list", () => {
    const fieldsOf = (condition: unknown) =>
      validateGuardedRootConditions("share_link", [condition], "c", "update").map((error) => error.field);
    expect(fieldsOf({ kind: "publication_is_current", publicationId: "" })).toEqual(["c[0].publicationId"]);
    expect(fieldsOf({ kind: "publication_is_current" })).toEqual(["c[0].publicationId"]);
    const links = (count: number) => Array.from({ length: count }, (_, index) => `link-${index}`);
    expect(fieldsOf({ kind: "project_active_share_links_listed", linkIds: links(SHARE_LINK_ACTIVE_MAX) })).toEqual([]);
    expect(fieldsOf({ kind: "project_active_share_links_listed", linkIds: links(SHARE_LINK_ACTIVE_MAX + 1) })).toEqual([
      "c[0].linkIds",
    ]);
    expect(fieldsOf({ kind: "client_journey_leader", userId: owner })).toEqual(["c[0].userId"]);
  });
});
