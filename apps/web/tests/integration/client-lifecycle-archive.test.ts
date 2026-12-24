import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  archiveProject,
  completeProject,
  createLeakageProject,
  createLink,
  listLinks,
  pageSources,
  prepareVersionFiles,
  publishVersion,
  readJourney,
  revokeLink,
  setupLeakageWorld,
  unarchiveProject,
  withdrawPublication,
  type IssuedLink,
  type LeakageProject,
  type LeakageWorld,
  type PublishedJourney,
  type VersionFiles,
} from "../helpers/client-leakage-fixture";
import {
  expectLinkDenied,
  expectLinkServes,
  expectNeutralDenial,
  expectUnlistedHeaders,
  forbiddenTexts,
  leaksIn,
  mediaPath,
  publicSourcesIn,
  readPublic,
  readUnknownTokenDenial,
  type PublicAnswer,
} from "../helpers/client-leakage-scan";

// AC-15 and AC-CJ-05 archive lifecycle (TASK-106): archiving revokes every
// link unless one is retained as the expiring `Final Handover`, and
// unarchiving reactivates nothing. Two links exist before each archive.

const DAY_MS = 86_400_000;

let world: LeakageWorld;
let reference: PublicAnswer;
let project: LeakageProject;
let published: PublishedJourney;
let first: IssuedLink;
let second: IssuedLink;
/** Files of a second version, attached before the project closes. */
let nextFiles: VersionFiles;
let projectCount = 0;

beforeAll(async () => {
  world = await setupLeakageWorld();
  reference = await readUnknownTokenDenial();
}, 60_000);

beforeEach(async () => {
  projectCount += 1;
  project = await createLeakageProject(world, `Z${projectCount}`, world.people.directorDelivery);
  published = await publishVersion(world, project, "v1");
  first = await createLink(world, project, "first");
  second = await createLink(world, project, "second", 300);
  nextFiles = await prepareVersionFiles(world, project, "v2");
  await completeProject(project);
}, 30_000);

afterEach(() => {
  vi.useRealTimers();
});

function setClock(instant: number): void {
  vi.useFakeTimers({ toFake: ["Date"], now: instant });
}

/** Archives with `first` retained and returns its expiry as epoch ms. */
async function archiveWithHandover(expiryDays?: number): Promise<number> {
  const { revokedLinkCount, finalHandoverLink } = await archiveProject(project, { linkId: first.link.id, ...(expiryDays === undefined ? {} : { expiryDays }) });
  expect(revokedLinkCount).toBe(1);
  expect(finalHandoverLink).toMatchObject({ id: first.link.id, status: "active", finalHandover: true, pinnedPubVersion: published.pubVersion });
  return Date.parse(finalHandoverLink!.expiresAt!);
}

describe("archive without a retained link", () => {
  it("denies every link on the next request", async () => {
    await expectLinkServes(world, project, first.token, published);
    await expectLinkServes(world, project, second.token, published);
    expect(await archiveProject(project)).toMatchObject({ revokedLinkCount: 2, finalHandoverLink: null });
    await expectLinkDenied(first.token, published, reference);
    await expectLinkDenied(second.token, published, reference);
  });

  it("stays denied after unarchive and a new version; only a new link serves", async () => {
    await archiveProject(project);
    await unarchiveProject(project);
    expect((await readJourney(project)).archivedAt).toBeNull();
    await expectLinkDenied(first.token, published, reference);
    const next = await publishVersion(world, project, "v2", { files: nextFiles });
    for (const { token } of [first, second]) {
      await expectLinkDenied(token, next, reference);
    }
    expect((await listLinks(project)).map((link) => link.status)).toEqual(["revoked", "revoked"]);
    await expectLinkServes(world, project, (await createLink(world, project, "third")).token, next);
  });
});

describe("archive with a Final Handover link", () => {
  it("keeps that link only, showing the pinned version without a leak", async () => {
    await archiveWithHandover();
    const page = await expectLinkServes(world, project, first.token, published);
    expect(publicSourcesIn(page, world)).toEqual(pageSources(project, "v1"));
    expect(leaksIn(page, await forbiddenTexts(world), [first.token, published.assets.image, published.assets.pdf])).toEqual([]);
    expectUnlistedHeaders(page);
    await expectLinkDenied(second.token, published, reference);
  });

  it("expires after 30 days by default and after the chosen days otherwise", async () => {
    const archivedAt = Date.now();
    const expiresAt = await archiveWithHandover();
    expect(Math.abs(expiresAt - archivedAt - 30 * DAY_MS)).toBeLessThan(60_000);
    setClock(expiresAt - 1000);
    await expectLinkServes(world, project, first.token, published);
    setClock(expiresAt);
    await expectLinkDenied(first.token, published, reference);
  });

  it("replaces the link's own longer or missing expiry with the chosen one", async () => {
    const { finalHandoverLink } = await archiveProject(project, { linkId: second.link.id, expiryDays: 2 });
    const expiresAt = Date.parse(finalHandoverLink!.expiresAt!);
    expect(Math.abs(expiresAt - Date.now() - 2 * DAY_MS)).toBeLessThan(60_000);
    await expectLinkDenied(first.token, published, reference);
    setClock(expiresAt);
    await expectLinkDenied(second.token, published, reference);
  });

  it("can still be revoked while the project is archived", async () => {
    await archiveWithHandover();
    const [handover] = (await listLinks(project)).filter((link) => link.finalHandover);
    await revokeLink(world, project, handover!);
    await expectLinkDenied(first.token, published, reference);
  });

  it("is denied once its pinned version is withdrawn", async () => {
    await archiveWithHandover();
    await withdrawPublication(world, project, published);
    await expectLinkDenied(first.token, published, reference);
  });
});

describe("unarchive after a Final Handover", () => {
  it("leaves the handover pinned and expiring, and reactivates no other link", async () => {
    const expiresAt = await archiveWithHandover(5);
    await unarchiveProject(project);
    const next = await publishVersion(world, project, "v2", { files: nextFiles });

    const page = await expectLinkServes(world, project, first.token, published);
    expect(publicSourcesIn(page, world)).toEqual(pageSources(project, "v1"));
    await expectLinkDenied(second.token, published, reference);
    await expectLinkDenied(second.token, next, reference);

    const fresh = await createLink(world, project, "fresh");
    await expectLinkServes(world, project, fresh.token, next);
    setClock(expiresAt);
    await expectLinkDenied(first.token, published, reference);
    await expectLinkServes(world, project, fresh.token, next);
  });

  it("does not serve the newer version's media to the handover link", async () => {
    await archiveWithHandover();
    await unarchiveProject(project);
    const next = await publishVersion(world, project, "v2", { files: nextFiles });
    for (const assetId of Object.values(next.assets)) {
      expectNeutralDenial(await readPublic(mediaPath(first.token, assetId)), reference);
    }
  });

  it("does not revive a revoked handover link", async () => {
    await archiveWithHandover(1);
    const [handover] = (await listLinks(project)).filter((link) => link.finalHandover);
    await revokeLink(world, project, handover!);
    await unarchiveProject(project);
    await publishVersion(world, project, "v2", { files: nextFiles });
    await expectLinkDenied(first.token, published, reference);
    expect((await listLinks(project)).map((link) => link.status)).toEqual(["revoked", "revoked"]);
  });
});
