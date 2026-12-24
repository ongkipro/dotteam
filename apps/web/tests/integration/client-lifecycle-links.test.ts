import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLeakageProject,
  createLink,
  listLinks,
  pageSources,
  publishVersion,
  revokeAllLinks,
  revokeLink,
  setupLeakageWorld,
  withdrawPublication,
  type LeakageProject,
  type LeakageWorld,
  type PublishedJourney,
} from "../helpers/client-leakage-fixture";
import {
  expectLinkDenied,
  expectLinkServes,
  expectNeutralDenial,
  mediaPath,
  pagePath,
  publicSourcesIn,
  readPublic,
  readUnknownTokenDenial,
  type PublicAnswer,
} from "../helpers/client-leakage-scan";

// AC-09 link lifecycle (TASK-106): revocation, expiry and withdrawal take
// effect on the next request, page and media alike, with the same neutral 404
// as an unknown token, and nothing later turns a dead link or version back on.

let world: LeakageWorld;
let reference: PublicAnswer;
let project: LeakageProject;
let published: PublishedJourney;
let projectCount = 0;

beforeAll(async () => {
  world = await setupLeakageWorld();
  reference = await readUnknownTokenDenial();
}, 60_000);

beforeEach(async () => {
  projectCount += 1;
  project = await createLeakageProject(world, `L${projectCount}`, world.people.directorDelivery);
  published = await publishVersion(world, project, "v1");
}, 30_000);

afterEach(() => {
  vi.useRealTimers();
});

/** Sets the Worker clock (link expiry is compared in whole seconds). */
function setClock(instant: number): void {
  vi.useFakeTimers({ toFake: ["Date"], now: instant });
}

describe("revocation", () => {
  it("of one link denies it on the next request and leaves the others", async () => {
    const revoked = await createLink(world, project, "one");
    const kept = await createLink(world, project, "two");
    await expectLinkServes(world, project, revoked.token, published);
    await revokeLink(world, project, revoked.link);
    await expectLinkDenied(revoked.token, published, reference);
    await expectLinkServes(world, project, kept.token, published);
  });

  it("of all links denies every one, and only a new link serves again", async () => {
    const links = [await createLink(world, project, "one"), await createLink(world, project, "two", 7)];
    for (const { token } of links) {
      await expectLinkServes(world, project, token, published);
    }
    expect(await revokeAllLinks(world, project)).toBe(2);
    const fresh = await createLink(world, project, "three");
    const next = await publishVersion(world, project, "v2");
    for (const { token } of links) {
      await expectLinkDenied(token, published, reference);
      await expectLinkDenied(token, next, reference);
    }
    await expectLinkServes(world, project, fresh.token, next);
    expect((await listLinks(project)).map((link) => link.status).sort()).toEqual(["active", "revoked", "revoked"]);
  });

  it("does not reach another project's links", async () => {
    const other = await createLeakageProject(world, `L${projectCount}-other`, world.people.directorDelivery);
    const otherVersion = await publishVersion(world, other, "v1");
    const otherLink = await createLink(world, other, "main");
    const own = await createLink(world, project, "main");
    await revokeAllLinks(world, project);
    await expectLinkDenied(own.token, published, reference);
    await expectLinkServes(world, other, otherLink.token, otherVersion);
  });
});

describe("expiry", () => {
  it("denies page and media from the expiry second on", async () => {
    const expiring = await createLink(world, project, "expiring", 1);
    const lasting = await createLink(world, project, "lasting");
    const expiresAt = Date.parse(expiring.link.expiresAt!);
    expect(Math.abs(expiresAt - Date.now() - 86_400_000)).toBeLessThan(60_000);
    expect(lasting.link.expiresAt).toBeNull();

    setClock(expiresAt - 1000);
    await expectLinkServes(world, project, expiring.token, published);
    setClock(expiresAt);
    await expectLinkDenied(expiring.token, published, reference);
    setClock(expiresAt + 86_400_000);
    await expectLinkDenied(expiring.token, published, reference);
    await expectLinkServes(world, project, lasting.token, published);
  });

  it("is not lifted by a new version", async () => {
    const expiring = await createLink(world, project, "expiring", 1);
    const next = await publishVersion(world, project, "v2");
    setClock(Date.parse(expiring.link.expiresAt!) + 1000);
    await expectLinkDenied(expiring.token, published, reference);
    await expectLinkDenied(expiring.token, next, reference);
  });
});

describe("versions", () => {
  it("a link made before the first publish is denied until then", async () => {
    const empty = await createLeakageProject(world, `L${projectCount}-empty`, world.people.directorDelivery);
    const link = await createLink(world, empty, "early");
    expectNeutralDenial(await readPublic(pagePath(link.token)), reference);
    const first = await publishVersion(world, empty, "v1");
    await expectLinkServes(world, empty, link.token, first);
  });

  it("superseding moves every link to the new version and closes the old media", async () => {
    const link = await createLink(world, project, "main");
    await expectLinkServes(world, project, link.token, published);
    const next = await publishVersion(world, project, "v2");
    const page = await expectLinkServes(world, project, link.token, next);
    expect(publicSourcesIn(page, world)).toEqual(pageSources(project, "v2", { log: ["v1"] }));
    for (const assetId of Object.values(published.assets)) {
      expectNeutralDenial(await readPublic(mediaPath(link.token, assetId)), reference);
    }
  });

  it("withdrawing the current version denies the link without falling back to an earlier one", async () => {
    const link = await createLink(world, project, "main");
    const wrong = await publishVersion(world, project, "v2");
    await withdrawPublication(world, project, wrong);
    await expectLinkDenied(link.token, wrong, reference);
    await expectLinkDenied(link.token, published, reference);

    const fixed = await publishVersion(world, project, "v3");
    const page = await expectLinkServes(world, project, link.token, fixed);
    expect(publicSourcesIn(page, world)).toEqual(pageSources(project, "v3", { log: ["v1"] }));
    for (const assetId of Object.values(wrong.assets)) {
      expectNeutralDenial(await readPublic(mediaPath(link.token, assetId)), reference);
    }
  });

  it("withdrawing a superseded version removes it from the current page's release log", async () => {
    const link = await createLink(world, project, "main");
    const next = await publishVersion(world, project, "v2");
    await withdrawPublication(world, project, published);
    const page = await expectLinkServes(world, project, link.token, next);
    expect(publicSourcesIn(page, world)).toEqual(pageSources(project, "v2"));
  });
});
