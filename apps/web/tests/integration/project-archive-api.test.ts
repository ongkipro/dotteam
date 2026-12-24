import { FINAL_HANDOVER_DEFAULT_DAYS, addDays } from "@dotteam/shared";
import { SHARE_LINK_ACTIVE_MAX, archiveProjectResponseSchema } from "@dotteam/shared/contracts/client-journey";
import { projectCommandResponseSchema } from "@dotteam/shared/contracts/projects";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { archiveProject, prepareProjectArchive } from "../../src/lib/client-journey/project-archive-commands";
import { expectApiError } from "../helpers/api-envelope";
import { readClientState } from "../helpers/db-mutation-client-fixture";
import { planApi, type PlanApiFixture, type PlanApiMember } from "../helpers/milestone-fixture";
import {
  NOW,
  SHARING_PROJECTS,
  insertLink,
  linkRows,
  markArchived,
  patchProject,
  projectVersion,
  publish,
  requireOwnerApproval,
  resetSharingRows,
  setupSharingFixture,
  sharingCommand,
  withdraw,
} from "../helpers/share-link-fixture";

// TASK-101 archive, unarchive and cadence (`B04-L1-10`, `B04-L2-04`,
// `B04-L2-09`, AC-15): links are revoked in the archive's own batch, one may
// stay as `Final Handover`, and a race with a link or a publication fails it.

const { open, closed } = SHARING_PROJECTS;
const path = (projectId: string, action: string) => `/api/v1/projects/${projectId}/${action}`;

let fixture: PlanApiFixture;
let director: PlanApiMember;

beforeAll(async () => {
  fixture = await setupSharingFixture();
  director = fixture.directorDelivery;
});

beforeEach(resetSharingRows);

async function archive(key: string, extra: object = {}, projectId: string = closed, member = director) {
  return archiveProject(
    env.DB,
    sharingCommand(member, projectId, key, { expectedVersion: await projectVersion(projectId), ...extra }),
  );
}

/** Live health is computed per request (TASK-081), so only its `computedAt` may differ in a replayed answer. */
function exceptHealthClock<Body extends { project: { health: object } }>(body: Body) {
  return { ...body, project: { ...body.project, health: { ...body.project.health, computedAt: expect.any(String) as string } } };
}

async function expectNothingWritten(act: () => Promise<unknown>): Promise<void> {
  const before = await readClientState();
  await act();
  expect(await readClientState()).toEqual(before);
}

describe("archive", () => {
  it("revokes every active link by default over HTTP and replays the same answer", async () => {
    await publish("pub-1", closed, 1);
    await insertLink("link-1", closed);
    await insertLink("link-2", closed, { expiresAt: "2026-12-21T00:00:00Z" });
    await insertLink("link-old", closed, { revoked: true });
    await insertLink("link-open", open);
    const version = await projectVersion(closed);
    const send = () =>
      planApi(director, path(closed, "archive"), { body: { expectedVersion: version }, idempotencyKey: "archive-1" });

    const response = await send();
    expect(response.status).toBe(200);
    const body = archiveProjectResponseSchema.parse(await response.json());
    expect(body).toMatchObject({ revokedLinkCount: 2, finalHandoverLink: null, version: version + 1 });
    expect(body.project.archivedAt).not.toBeNull();
    expect(body.project.allowedActions.clientJourney).toMatchObject({ archive: false, unarchive: true, publish: false });
    expect((await linkRows(closed)).map((link) => [link.id, link.status, link.version])).toEqual([
      ["link-1", "revoked", 2],
      ["link-2", "revoked", 2],
      ["link-old", "revoked", 1],
    ]);
    expect(await linkRows(open)).toMatchObject([{ status: "active" }]);
    expect(
      await env.DB.prepare("SELECT archived_by_user_id FROM project WHERE id = ?").bind(closed).first("archived_by_user_id"),
    ).toBe(director.userId);

    await expectNothingWritten(async () => {
      expect(archiveProjectResponseSchema.parse(await (await send()).json())).toEqual(exceptHealthClock(body));
    });
  });

  it("archives a project without links or a publication", async () => {
    expect(await archive("bare")).toMatchObject({ ok: true, revokedLinkCount: 0, finalHandoverLink: null });
  });

  it("retains one Final Handover link pinned to the current publication for 30 days by default", async () => {
    await publish("pub-1", closed, 1);
    await publish("pub-2", closed, 2);
    for (let index = 0; index < SHARE_LINK_ACTIVE_MAX; index += 1) await insertLink(`link-${index}`, closed);

    const outcome = await archive("retain", { finalHandover: { linkId: "link-7" } });
    const expiresAt = addDays(NOW, FINAL_HANDOVER_DEFAULT_DAYS);
    expect(expiresAt).toBe("2027-01-23T03:04:05Z");
    expect(outcome).toMatchObject({
      ok: true,
      revokedLinkCount: SHARE_LINK_ACTIVE_MAX - 1,
      finalHandoverLink: { id: "link-7", status: "active", finalHandover: true, pinnedPubVersion: 2, expiresAt },
    });
    const rows = await linkRows(closed);
    expect(rows.filter((link) => link.status === "active")).toEqual([
      expect.objectContaining({
        id: "link-7",
        final_handover: 1,
        pinned_publication_id: "pub-2",
        expires_at: expiresAt,
        revoked_at: null,
      }),
    ]);
  });

  it.each([
    [1, "2026-12-25T03:04:05Z"],
    [90, "2027-03-24T03:04:05Z"],
  ])("accepts a retention of %i day(s)", async (expiryDays, expiresAt) => {
    await publish("pub-1", closed, 1);
    await insertLink("link-1", closed);
    expect(await archive("bound", { finalHandover: { linkId: "link-1", expiryDays } })).toMatchObject({
      ok: true,
      finalHandoverLink: { expiresAt },
    });
  });

  it.each([0, 91, 1.5])("refuses a retention of %d days", async (expiryDays) => {
    await publish("pub-1", closed, 1);
    await insertLink("link-1", closed);
    await expectNothingWritten(async () => {
      expect(await archive("bound", { finalHandover: { linkId: "link-1", expiryDays } })).toMatchObject({
        ok: false,
        code: "VALIDATION_FAILED",
      });
    });
  });

  it("refuses to retain a link that is revoked, expired, absent or another project's", async () => {
    await publish("pub-1", closed, 1);
    await insertLink("link-revoked", closed, { revoked: true });
    await insertLink("link-expired", closed, { expiresAt: NOW });
    await insertLink("link-open", open);
    await expectNothingWritten(async () => {
      for (const linkId of ["link-revoked", "link-expired", "link-open", "link-absent"]) {
        expect(await archive(`retain-${linkId}`, { finalHandover: { linkId } })).toMatchObject({
          ok: false,
          code: "VALIDATION_FAILED",
          fieldErrors: { finalHandover: [expect.any(String)] },
        });
      }
    });
  });

  it("cannot retain another project's link, for a leader who sees both projects, and writes nothing", async () => {
    await publish("pub-1", closed, 1);
    await publish("pub-open", open, 1);
    await insertLink("link-closed", closed);
    await insertLink("link-of-open", open);
    const expectedVersion = await projectVersion(closed);
    await expectNothingWritten(async () => {
      await expectApiError(
        await planApi(director, path(closed, "archive"), {
          body: { expectedVersion, finalHandover: { linkId: "link-of-open" } },
          idempotencyKey: "cross-project",
        }),
        422,
        "VALIDATION_FAILED",
        { fieldErrors: { finalHandover: [expect.any(String)] } },
      );
    });
  });

  it("needs a current, not withdrawn publication to retain a link", async () => {
    await insertLink("link-1", closed);
    const retain = { finalHandover: { linkId: "link-1" } };
    const refused = { ok: false, code: "TRANSITION_REJECTED", reason: "no_current_publication" };
    expect(await archive("none", retain)).toEqual(refused);
    await publish("pub-1", closed, 1);
    await withdraw("pub-1", closed, false);
    expect(await archive("withdrawn", retain)).toEqual(refused);
    expect(await linkRows(closed)).toMatchObject([{ status: "active", version: 1 }]);
  });

  it.each(["draft", "active", "on_hold"])("refuses a project that is %s", async (lifecycle) => {
    await patchProject(closed, "lifecycle = ?", lifecycle);
    await insertLink("link-1", closed);
    await expectNothingWritten(async () => {
      const refused = { ok: false, code: "TRANSITION_REJECTED", reason: "project_not_closed" };
      expect(await archive("open")).toEqual(refused);
      // The lifecycle is answered before a bad link choice or a missing publication.
      for (const linkId of ["link-1", "link-absent"]) {
        expect(await archive(`open-${linkId}`, { finalHandover: { linkId } })).toEqual(refused);
      }
    });
  });

  it("accepts a canceled project", async () => {
    await patchProject(closed, "lifecycle = 'canceled'");
    expect(await archive("canceled")).toMatchObject({ ok: true });
  });

  it("refuses a second archive and a stale version", async () => {
    const stale = await projectVersion(closed);
    expect(await archive("first")).toMatchObject({ ok: true });
    await expectNothingWritten(async () => {
      expect(await archive("second")).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "project_archived" });
      for (const expectedVersion of [stale, stale + 5]) {
        expect(await archive(`version-${expectedVersion}`, { expectedVersion })).toEqual({ ok: false, code: "VERSION_CONFLICT" });
      }
    });
  });
});

describe("archive races", () => {
  async function ready(key: string, extra: object = {}, member = director) {
    const prepared = await prepareProjectArchive(
      env.DB,
      sharingCommand(member, closed, key, { expectedVersion: await projectVersion(closed), ...extra }),
    );
    if (prepared.status !== "ready") throw new Error("expected ready");
    return prepared;
  }

  it.each([["with links", ["link-1"]], ["without links", []]])(
    "fails as a whole when a link is created after the read, %s",
    async (_label, existing) => {
      for (const id of existing) await insertLink(id, closed);
      const prepared = await ready("race-link");
      await insertLink("link-concurrent", closed);
      await expectNothingWritten(async () => {
        expect(await prepared.commit()).toEqual({ ok: false, code: "VERSION_CONFLICT" });
      });
    },
  );

  it("fails as a whole when a newer version is published or the pinned one is withdrawn after the read", async () => {
    await publish("pub-1", closed, 1);
    await insertLink("link-1", closed);
    await insertLink("link-2", closed);
    const retain = { finalHandover: { linkId: "link-1" } };

    const beforePublish = await ready("race-publish", retain);
    await publish("pub-2", closed, 2);
    await expectNothingWritten(async () => {
      expect(await beforePublish.commit()).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    });

    const beforeWithdraw = await ready("race-withdraw", retain);
    await withdraw("pub-2", closed, false);
    await expectNothingWritten(async () => {
      expect(await beforeWithdraw.commit()).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    });
  });

  it("answers 403, not 422, when the project turns strategic and archived after the read", async () => {
    await publish("pub-1", closed, 1);
    await insertLink("link-1", closed);
    const prepared = await ready("race-strategic", { finalHandover: { linkId: "link-1" } });
    await requireOwnerApproval(closed);
    await markArchived(closed);
    await publish("pub-2", closed, 2);
    expect(await prepared.commit()).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await linkRows(closed)).toMatchObject([{ status: "active", version: 1 }]);
  });

  it("never prepares a write for a version the project has not reached", async () => {
    await insertLink("link-1", closed);
    const expectedVersion = (await projectVersion(closed)) + 1;
    expect(await prepareProjectArchive(env.DB, sharingCommand(director, closed, "future", { expectedVersion }))).toEqual({
      status: "resolved",
      outcome: { ok: false, code: "VERSION_CONFLICT" },
    });
  });

  it("answers project_archived when the project is archived after the read", async () => {
    const prepared = await ready("race-archived");
    await markArchived(closed);
    await expectNothingWritten(async () => {
      expect(await prepared.commit()).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "project_archived" });
    });
  });

  it("answers project_not_closed when the project reopens after the read", async () => {
    const prepared = await ready("race-reopen");
    await patchProject(closed, "lifecycle = 'active'");
    expect(await prepared.commit()).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "project_not_closed" });
  });
});

describe("strategic projects", () => {
  beforeEach(async () => {
    await requireOwnerApproval(closed);
    await insertLink("link-1", closed);
  });

  it("refuses a Director's retention with 403 before every 422 the request also earns", async () => {
    await patchProject(closed, "lifecycle = 'active'");
    await expectNothingWritten(async () => {
      for (const linkId of ["link-1", "link-absent"]) {
        expect(await archive(`strategic-${linkId}`, { finalHandover: { linkId } })).toEqual({ ok: false, code: "FORBIDDEN" });
      }
    });
    await markArchived(closed);
    expect(await archive("strategic-archived", { finalHandover: { linkId: "link-1" } })).toEqual({ ok: false, code: "FORBIDDEN" });
  });

  it("lets a Director archive and revoke everything, and the owner retain a link", async () => {
    await publish("pub-1", closed, 1);
    const owner = await archive("owner", { finalHandover: { linkId: "link-1" } }, closed, fixture.owner);
    expect(owner).toMatchObject({ ok: true, finalHandoverLink: { id: "link-1" } });
    await patchProject(closed, "archived_at = NULL, archived_by_user_id = NULL");
    expect(await archive("director")).toMatchObject({ ok: true, revokedLinkCount: 1 });
  });
});

describe("unarchive", () => {
  const unarchive = async (key: string, projectId: string = closed) =>
    planApi(director, path(projectId, "unarchive"), {
      body: { expectedVersion: await projectVersion(projectId) },
      idempotencyKey: key,
    });

  it("clears the stamp and changes no link: revoked stay revoked, the retained one stays frozen", async () => {
    await publish("pub-1", closed, 1);
    for (const id of ["link-1", "link-2", "link-3"]) await insertLink(id, closed);
    expect(await archive("before", { finalHandover: { linkId: "link-2" } })).toMatchObject({ ok: true });
    const links = await linkRows(closed);

    const response = await unarchive("unarchive-1");
    expect(response.status).toBe(200);
    const body = projectCommandResponseSchema.parse(await response.json());
    expect(body.project.archivedAt).toBeNull();
    expect(await linkRows(closed)).toEqual(links);
    expect(links.map((link) => link.status)).toEqual(["revoked", "active", "revoked"]);
    expect(
      await env.DB.prepare("SELECT archived_by_user_id FROM project WHERE id = ?").bind(closed).first("archived_by_user_id"),
    ).toBeNull();

    // A second archive revokes the earlier Final Handover link too.
    expect(await archive("again")).toMatchObject({ ok: true, revokedLinkCount: 1 });
  });

  it("refuses a project that is not archived and replays a committed unarchive", async () => {
    await expectApiError(await unarchive("not-archived", open), 422, "TRANSITION_REJECTED", { reason: "project_not_archived" });
    await expectApiError(await unarchive("not-archived-closed"), 422, "TRANSITION_REJECTED", { reason: "project_not_archived" });
    await markArchived(closed);
    const expectedVersion = await projectVersion(closed);
    const send = () => planApi(director, path(closed, "unarchive"), { body: { expectedVersion }, idempotencyKey: "replayed" });
    const first = projectCommandResponseSchema.parse(await (await send()).json());
    expect(projectCommandResponseSchema.parse(await (await send()).json())).toEqual(exceptHealthClock(first));
  });
});

describe("publication cadence", () => {
  const cadence = (key: string, body: object, projectId: string = open, member = director) =>
    planApi(member, path(projectId, "publication-cadence"), { method: "PUT", body, idempotencyKey: key });
  const stored = () =>
    env.DB.prepare("SELECT publication_cadence_days FROM project WHERE id = ?").bind(open).first("publication_cadence_days");

  it("stores 1 to 30 days and refuses anything else", async () => {
    for (const cadenceDays of [1, 30]) {
      const response = await cadence(`ok-${cadenceDays}`, { cadenceDays, expectedVersion: await projectVersion(open) });
      expect(response.status).toBe(200);
      projectCommandResponseSchema.parse(await response.json());
      expect(await stored()).toBe(cadenceDays);
    }
    for (const cadenceDays of [0, 31, 2.5]) {
      await expectApiError(
        await cadence(`bad-${cadenceDays}`, { cadenceDays, expectedVersion: await projectVersion(open) }),
        422,
        "VALIDATION_FAILED",
        { fieldErrors: { cadenceDays: [expect.any(String)] } },
      );
    }
    expect(await stored()).toBe(30);
  });

  it("refuses an archived project and a stale version", async () => {
    const expectedVersion = await projectVersion(open);
    await expectApiError(await cadence("stale", { cadenceDays: 3, expectedVersion: expectedVersion + 1 }), 409, "VERSION_CONFLICT");
    await markArchived(open);
    await expectApiError(await cadence("archived", { cadenceDays: 3, expectedVersion }), 422, "TRANSITION_REJECTED", {
      reason: "project_archived",
    });
  });
});

it("answers 403 to Staff and 404 to outsiders on archive, unarchive and cadence, and writes nothing", async () => {
  await expectNothingWritten(async () => {
    for (const [method, action, body] of [
      ["POST", "archive", { expectedVersion: 1 }],
      ["POST", "unarchive", { expectedVersion: 1 }],
      ["PUT", "publication-cadence", { expectedVersion: 1, cadenceDays: 3 }],
    ] as const) {
      const send = (member: PlanApiMember) =>
        planApi(member, path(closed, action), { method, body, idempotencyKey: `role-${action}` });
      await expectApiError(await send(fixture.staffDelivery), 403, "FORBIDDEN");
      await expectApiError(await send(fixture.staffOps), 404, "NOT_FOUND");
      await expectApiError(await send(fixture.directorDesign), 404, "NOT_FOUND");
    }
  });
});
