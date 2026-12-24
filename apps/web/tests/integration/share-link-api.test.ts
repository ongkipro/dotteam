import { epochMsToInstant, sha256Hex } from "@dotteam/shared";
import {
  SHARE_LINK_ACTIVE_MAX,
  createShareLinkResponseSchema,
  revokeAllShareLinksResponseSchema,
  shareLinkCommandResponseSchema,
  shareLinkListResponseSchema,
} from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createShareLink,
  prepareRevokeAllShareLinks,
  revokeAllShareLinks,
} from "../../src/lib/client-journey/share-link-commands";
import { listShareLinks } from "../../src/lib/client-journey/share-link-read";
import { expectApiError } from "../helpers/api-envelope";
import { readClientState } from "../helpers/db-mutation-client-fixture";
import { PLAN_USERS, planApi, planMemberName, type PlanApiFixture, type PlanApiMember } from "../helpers/milestone-fixture";
import {
  FIXTURE_AT,
  NOW,
  NOW_MS,
  SHARING_PROJECTS,
  dumpDatabase,
  insertLink,
  linkRows,
  markArchived,
  publish,
  requireOwnerApproval,
  resetSharingRows,
  setupSharingFixture,
  sharingCommand,
} from "../helpers/share-link-fixture";

// TASK-101 share links (`B04-L1-03`, `B04-L1-10`, `B04-L2-08`, AC-09): the
// token is in the create answer only, a retried create never makes a second
// link, the limit, revoke one, revoke all with its race, and the role matrix.

const { open, closed, other } = SHARING_PROJECTS;
const linksPath = (projectId: string) => `/api/v1/projects/${projectId}/share-links`;
const revokePath = (projectId: string, linkId: string) => `${linksPath(projectId)}/${linkId}/revoke`;
const revokeAllPath = (projectId: string) => `${linksPath(projectId)}/revocations`;

let fixture: PlanApiFixture;
let director: PlanApiMember;

beforeAll(async () => {
  fixture = await setupSharingFixture();
  director = fixture.directorDelivery;
});

beforeEach(resetSharingRows);

afterEach(() => {
  vi.restoreAllMocks();
});

function create(key: string, body: object = { label: "Client team" }, projectId: string = open, member = director) {
  return planApi(member, linksPath(projectId), { body, idempotencyKey: key });
}

async function created(key: string, body?: object) {
  const response = await create(key, body);
  expect(response.status).toBe(201);
  return createShareLinkResponseSchema.parse(await response.json());
}

async function list(projectId: string = open, member = director) {
  const response = await planApi(member, linksPath(projectId));
  expect(response.status).toBe(200);
  const text = await response.text();
  return { text, ...shareLinkListResponseSchema.parse(JSON.parse(text)) };
}

describe("create", () => {
  it("returns the token once and stores only its SHA-256", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    const { link, token, path } = await created("create-1");

    expect(path).toBe(`/p/${token}`);
    expect(link).toMatchObject({
      label: "Client team",
      status: "active",
      createdBy: { id: director.userId, name: planMemberName(director.userId) },
      expiresAt: null,
      finalHandover: false,
      pinnedPubVersion: null,
      revokedAt: null,
      version: 1,
    });
    const hash = await sha256Hex(token);
    expect(await env.DB.prepare("SELECT token_hash FROM share_link WHERE id = ?").bind(link.id).first("token_hash")).toBe(hash);

    const listed = await list();
    expect(listed.items).toEqual([link]);
    expect(listed.text).not.toContain(token);
    expect(listed.text).not.toContain(hash);

    // The audit row names the link and holds the hash; no table and no log line holds the token.
    const audit = await env.DB.prepare("SELECT payload_json FROM audit_event WHERE action = 'share_link.created' AND resource_id = ?")
      .bind(link.id)
      .first<string>("payload_json");
    expect(audit).toContain(hash);
    const dump = await dumpDatabase();
    expect(dump).toContain(hash);
    expect(dump).not.toContain(token);
    expect(JSON.stringify(logs.map((spy) => spy.mock.calls))).not.toContain(token);
  });

  it("gives every link its own token", async () => {
    const first = await created("unique-1");
    const second = await created("unique-2");
    expect(second.token).not.toBe(first.token);
    expect((await list()).activeCount).toBe(2);
  });

  it.each([
    [1, "2026-12-25T03:04:05Z"],
    [365, "2027-12-24T03:04:05Z"],
  ])("expires a link %i day(s) after the service clock", async (expiryDays, expiresAt) => {
    const outcome = await createShareLink(
      env.DB,
      sharingCommand(director, open, `expiry-${expiryDays}`, { label: "Dated", expiryDays }),
    );
    expect(outcome).toMatchObject({ ok: true, link: { expiresAt, status: "active" } });
  });

  it.each([
    [{ label: "  " }, "label"],
    [{ label: "x".repeat(81) }, "label"],
    [{ label: "Link", expiryDays: 0 }, "expiryDays"],
    [{ label: "Link", expiryDays: 366 }, "expiryDays"],
    [{ label: "Link", token: "mine" }, "token"],
  ])("answers 422 for %j", async (body, field) => {
    await expectApiError(await create("invalid", body), 422, "VALIDATION_FAILED", {
      fieldErrors: { [field]: [expect.any(String)] },
    });
    expect(await linkRows(open)).toEqual([]);
  });

  it("answers a retry of a committed create without a token and without a second link", async () => {
    const { link } = await created("retry");
    const before = await readClientState();

    const retry = await create("retry");
    const body = await expectApiError(retry, 422, "TRANSITION_REJECTED", { reason: "share_link_already_created" });
    expect(JSON.stringify(body)).not.toMatch(/\/p\/|token/);
    expect(await readClientState()).toEqual(before);

    // Still listed and revocable.
    expect((await list()).items.map((item) => item.id)).toEqual([link.id]);
    const revoked = await planApi(director, revokePath(open, link.id), { body: { expectedVersion: 1 }, idempotencyKey: "retry-revoke" });
    expect(revoked.status).toBe(200);

    // The same key for another request stays a conflict.
    await expectApiError(await create("retry", { label: "Another" }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    await expectApiError(await create("retry", { label: "Client team", expiryDays: 5 }), 409, "IDEMPOTENCY_CONFLICT", {
      reason: "PAYLOAD_MISMATCH",
    });
  });

  it("makes one link for two concurrent creates with the same key", async () => {
    const statuses = (await Promise.all([create("twin"), create("twin")])).map((response) => response.status).sort();
    expect(statuses).toEqual([201, 422]);
    expect(await linkRows(open)).toHaveLength(1);
  });

  it(`refuses link ${SHARE_LINK_ACTIVE_MAX + 1}, counting expired links, and lets the same key succeed later`, async () => {
    for (let index = 1; index < SHARE_LINK_ACTIVE_MAX; index += 1) {
      await insertLink(`link-${index}`, open, index === 1 ? { expiresAt: "2026-12-21T00:00:00Z" } : {});
    }
    await insertLink("link-revoked", open, { revoked: true });
    await insertLink("link-other", closed);
    await created("limit-20");
    await expectApiError(await create("limit-21"), 422, "TRANSITION_REJECTED", { reason: "share_link_limit" });
    expect((await list()).activeCount).toBe(SHARE_LINK_ACTIVE_MAX);

    const revoked = await planApi(director, revokePath(open, "link-1"), { body: { expectedVersion: 1 }, idempotencyKey: "free-one" });
    expect(revoked.status).toBe(200);
    // The refused attempt wrote nothing, so its key is still free.
    await created("limit-21");
  });

  it("refuses an archived project but still reports a committed create as such", async () => {
    const response = await create("before-archive", { label: "Early" }, closed);
    expect(response.status).toBe(201);
    await markArchived(closed);
    await expectApiError(await create("archived", { label: "Late" }, closed), 422, "TRANSITION_REJECTED", {
      reason: "project_archived",
    });
    await expectApiError(await create("before-archive", { label: "Early" }, closed), 422, "TRANSITION_REJECTED", {
      reason: "share_link_already_created",
    });
  });
});

describe("list", () => {
  it("shows every link newest first with its display status and pin, for its project only", async () => {
    await publish("pub-1", open, 1);
    await insertLink("link-a", open, { createdAt: "2026-12-10T00:00:00Z", expiresAt: NOW });
    await insertLink("link-b", open, { createdAt: "2026-12-11T00:00:00Z", expiresAt: "2026-12-24T03:04:06Z" });
    await insertLink("link-c", open, { createdAt: "2026-12-12T00:00:00Z", revoked: true });
    await insertLink("link-d", open, { createdAt: "2026-12-13T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z" });
    await env.DB.prepare("UPDATE share_link SET final_handover = 1, pinned_publication_id = 'pub-1' WHERE id = 'link-d'").run();
    await insertLink("link-closed", closed);

    const outcome = await listShareLinks(env.DB, { actorId: director.userId, projectId: open, now: NOW_MS });
    if (!outcome.ok) throw new Error("list refused");
    expect(outcome.items.map(({ id, status, finalHandover, pinnedPubVersion }) => [id, status, finalHandover, pinnedPubVersion])).toEqual([
      ["link-d", "active", true, 1],
      ["link-c", "revoked", false, null],
      ["link-b", "active", false, null],
      ["link-a", "expired", false, null],
    ]);
    // Expired links still count towards the limit, revoke-all and archive.
    expect(outcome.activeCount).toBe(3);
    shareLinkListResponseSchema.parse(outcome);
  });

  it("stays readable while the project is archived", async () => {
    await insertLink("link-1", closed);
    await markArchived(closed);
    expect((await list(closed)).items).toHaveLength(1);
  });
});

describe("revoke one", () => {
  beforeEach(async () => {
    await insertLink("link-1", open);
    await insertLink("link-2", open);
    await insertLink("link-other", other);
  });

  const revoke = (key: string, linkId: string, body: object = { expectedVersion: 1 }, projectId: string = open) =>
    planApi(director, revokePath(projectId, linkId), { body, idempotencyKey: key });

  it("revokes that link with the actor's stamp and reason, leaves the others active and replays", async () => {
    const response = await revoke("revoke-1", "link-1", { expectedVersion: 1, reason: "Sent to the wrong contact" });
    expect(response.status).toBe(200);
    const first = shareLinkCommandResponseSchema.parse(await response.json());
    expect(first.link).toMatchObject({ id: "link-1", status: "revoked", version: 2 });
    const rows = await linkRows(open);
    expect(rows).toMatchObject([
      { id: "link-1", status: "revoked", revoked_by_user_id: director.userId, revoke_reason: "Sent to the wrong contact" },
      { id: "link-2", status: "active", revoked_at: null, version: 1 },
    ]);

    const before = await readClientState();
    const replay = await revoke("revoke-1", "link-1", { expectedVersion: 1, reason: "Sent to the wrong contact" });
    expect(shareLinkCommandResponseSchema.parse(await replay.json())).toEqual(first);
    await expectApiError(await revoke("revoke-1", "link-1", { expectedVersion: 1, reason: "Other" }), 409, "IDEMPOTENCY_CONFLICT", {
      reason: "PAYLOAD_MISMATCH",
    });
    expect(await readClientState()).toEqual(before);
  });

  it("keeps the first revocation when a revoked link is revoked again, and refuses a stale version", async () => {
    const first = shareLinkCommandResponseSchema.parse(await (await revoke("first", "link-1")).json());
    const before = await readClientState();
    await expectApiError(await revoke("stale", "link-1"), 409, "VERSION_CONFLICT");
    const again = await revoke("again", "link-1", { expectedVersion: 2, reason: "Second thoughts" });
    expect(again.status).toBe(200);
    expect(shareLinkCommandResponseSchema.parse(await again.json())).toEqual(first);
    expect(await readClientState()).toEqual(before);
  });

  it("never waits for the owner or for an unarchive", async () => {
    await requireOwnerApproval(open);
    await markArchived(open);
    expect((await revoke("archived", "link-1")).status).toBe(200);
  });

  it("answers another project's link like an absent one", async () => {
    const hidden = await expectApiError(await revoke("cross", "link-other"), 404, "NOT_FOUND");
    const absent = await expectApiError(await revoke("absent", "link-absent"), 404, "NOT_FOUND");
    expect({ ...hidden, requestId: "" }).toEqual({ ...absent, requestId: "" });
    expect(await linkRows(other)).toMatchObject([{ status: "active" }]);
  });
});

it("revokes no link through another project's path, for a leader who sees both projects", async () => {
  await insertLink("link-of-closed", closed);
  const [stored] = await linkRows(closed);
  if (stored === undefined) throw new Error("link missing");
  // The Director sees both projects, so the guard's own visibility check would let this write through.
  for (const projectId of [open, closed]) expect((await list(projectId)).activeCount).toBe(projectId === closed ? 1 : 0);
  const body = { expectedVersion: stored.version, reason: "Wrong project" };

  const before = await readClientState();
  await expectApiError(
    await planApi(director, revokePath(open, stored.id), { body, idempotencyKey: "cross-project" }),
    404,
    "NOT_FOUND",
  );
  // Links, projects, audit, receipts and outbox alike.
  expect(await readClientState()).toEqual(before);

  // The same request on the link's own project succeeds, so only the path was wrong.
  const own = await planApi(director, revokePath(closed, stored.id), { body, idempotencyKey: "cross-project" });
  expect(own.status).toBe(200);
});

describe("revoke all", () => {
  it("revokes every active link of the project, expired ones included, in one mutation and replays its count", async () => {
    await insertLink("link-1", open);
    await insertLink("link-2", open, { expiresAt: "2026-12-21T00:00:00Z" });
    await insertLink("link-old", open, { revoked: true });
    await insertLink("link-closed", closed);
    const send = () => planApi(director, revokeAllPath(open), { body: { reason: "Contract ended" }, idempotencyKey: "all-1" });

    const first = revokeAllShareLinksResponseSchema.parse(await (await send()).json());
    expect(first.revokedCount).toBe(2);
    expect(await linkRows(open)).toMatchObject([
      { id: "link-1", status: "revoked", revoke_reason: "Contract ended", revoked_by_user_id: director.userId },
      { id: "link-2", status: "revoked", revoke_reason: "Contract ended" },
      { id: "link-old", status: "revoked", revoked_at: FIXTURE_AT, revoke_reason: null, version: 1 },
    ]);
    expect(await linkRows(closed)).toMatchObject([{ status: "active" }]);

    // A later link survives a retry of the committed request.
    await insertLink("link-later", open);
    const before = await readClientState();
    expect(revokeAllShareLinksResponseSchema.parse(await (await send()).json())).toEqual(first);
    expect(await readClientState()).toEqual(before);
  });

  it("replays with no active link left, and records a revoke-all that found none", async () => {
    await insertLink("link-1", open);
    const first = await revokeAllShareLinks(env.DB, sharingCommand(director, open, "all-2", {}));
    expect(first).toMatchObject({ ok: true, replayed: false, revokedCount: 1 });
    const before = await readClientState();
    expect(await revokeAllShareLinks(env.DB, sharingCommand(director, open, "all-2", {}))).toMatchObject({
      ok: true,
      replayed: true,
      revokedCount: 1,
    });
    expect(await readClientState()).toEqual(before);
    expect(await revokeAllShareLinks(env.DB, sharingCommand(director, open, "all-3", {}))).toMatchObject({
      ok: true,
      replayed: false,
      revokedCount: 0,
    });
  });

  it.each([
    ["with other active links", ["link-1", "link-2"]],
    ["with no other active link", []],
  ])("fails as a whole when a link is created after the read, %s", async (_label, existing) => {
    for (const id of existing) await insertLink(id, open);
    const prepared = await prepareRevokeAllShareLinks(env.DB, sharingCommand(director, open, "race", {}));
    if (prepared.status !== "ready") throw new Error("expected ready");
    await insertLink("link-concurrent", open);
    const before = await readClientState();
    expect(await prepared.commit()).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readClientState()).toEqual(before);
  });

  it("without an active link, changes only the project's version and stamps and records the request", async () => {
    await insertLink("link-old", open, { revoked: true });
    await markArchived(open);
    const readProject = () => env.DB.prepare("SELECT * FROM project WHERE id = ?").bind(open).first<Record<string, unknown>>();
    const beforeProject = await readProject();
    const before = await readClientState();

    const outcome = await revokeAllShareLinks(env.DB, sharingCommand(director, open, "none", {}));
    if (!outcome.ok) throw new Error("revoke-all refused");
    expect(outcome.revokedCount).toBe(0);
    expect(await readProject()).toEqual({
      ...beforeProject,
      version: Number(beforeProject?.version) + 1,
      last_mutation_id: outcome.mutationId,
      updated_at: expect.any(String),
    });
    const after = await readClientState();
    expect(after.links).toEqual(before.links);
    for (const ledger of ["audit", "receipts", "outbox"] as const) {
      expect(after[ledger]).toHaveLength(before[ledger].length + 1);
    }

    // The receipt is why it is recorded: a link created later survives a retry.
    await insertLink("link-later", open);
    const settled = await readClientState();
    expect(await revokeAllShareLinks(env.DB, sharingCommand(director, open, "none", {}))).toMatchObject({
      ok: true,
      replayed: true,
      revokedCount: 0,
    });
    expect(await readClientState()).toEqual(settled);
  });

  it("revokes a full set of links", async () => {
    for (let index = 0; index < SHARE_LINK_ACTIVE_MAX; index += 1) await insertLink(`link-${index}`, open);
    expect(await revokeAllShareLinks(env.DB, sharingCommand(director, open, "full", {}))).toMatchObject({
      revokedCount: SHARE_LINK_ACTIVE_MAX,
    });
  });
});

describe("authority", () => {
  it("answers 404 for a hidden project, 403 for Staff, 401 without a session, and writes nothing", async () => {
    await insertLink("link-1", open);
    const before = await readClientState();
    const requests = [
      [linksPath(open), "GET", undefined],
      [linksPath(open), "POST", { label: "Probe" }],
      [revokeAllPath(open), "POST", {}],
      [revokePath(open, "link-1"), "POST", { expectedVersion: 1 }],
    ] as const;
    for (const [path, method, body] of requests) {
      const send = (member: PlanApiMember) => planApi(member, path, { method, body, idempotencyKey: `role-${method}` });
      await expectApiError(await send(fixture.staffDelivery), 403, "FORBIDDEN");
      for (const outsider of [fixture.staffOps, fixture.directorDesign, fixture.ctoEng]) {
        await expectApiError(await send(outsider), 404, "NOT_FOUND");
      }
      await expectApiError(await send({ ...director, cookie: "" }), 401, "AUTH_REQUIRED");
    }
    expect(await readClientState()).toEqual(before);
  });

  it("lets the owner and a shared-team Director manage links", async () => {
    for (const [index, member] of [fixture.owner, fixture.directorDual].entries()) {
      expect((await create(`leader-${index}`, undefined, open, member)).status).toBe(201);
    }
  });

  it("needs an Idempotency-Key on every write", async () => {
    await insertLink("link-1", open);
    for (const [path, body] of [
      [linksPath(open), { label: "No key" }],
      [revokeAllPath(open), {}],
      [revokePath(open, "link-1"), { expectedVersion: 1 }],
    ] as const) {
      await expectApiError(await planApi(director, path, { body }), 422, "VALIDATION_FAILED", {
        fieldErrors: { idempotencyKey: [expect.any(String)] },
      });
    }
  });

  it("refuses a member demoted between the request's checks and its write", async () => {
    await insertLink("link-1", open);
    const prepared = await prepareRevokeAllShareLinks(env.DB, sharingCommand(fixture.directorDual, open, "demoted", {}));
    if (prepared.status !== "ready") throw new Error("expected ready");
    await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(PLAN_USERS.directorDual).run();
    try {
      expect(await prepared.commit()).toEqual({ ok: false, code: "FORBIDDEN" });
    } finally {
      await env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(PLAN_USERS.directorDual).run();
    }
    expect(await linkRows(open)).toMatchObject([{ status: "active" }]);
  });
});

it("uses the injected clock text form", () => {
  expect(epochMsToInstant(NOW_MS)).toBe(NOW);
});
