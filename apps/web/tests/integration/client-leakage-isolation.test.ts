import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createLeakageProject,
  createLink,
  listLinks,
  pageSources,
  publishVersion,
  readJourney,
  saveUnpublishedDraft,
  setupLeakageWorld,
  withdrawPublication,
  type IssuedLink,
  type LeakageProject,
  type LeakageWorld,
  type PublishedJourney,
} from "../helpers/client-leakage-fixture";
import {
  expectLinkServes,
  expectNeutralDenial,
  forbiddenTexts,
  leaksIn,
  mediaPath,
  pagePath,
  publicSourcesIn,
  readPublic,
  readUnknownTokenDenial,
  type PublicAnswer,
} from "../helpers/client-leakage-scan";

// AC-08 and AC-CJ-02 isolation (TASK-106): a client link reaches its own
// project's current version only. Another client's assets and versions,
// guessed internal ids, and superseded or withdrawn versions are the neutral
// 404 on every `/p/*` path. `v1` is superseded, `v2` withdrawn, `v3` current.

interface Client {
  project: LeakageProject;
  link: IssuedLink;
  superseded: PublishedJourney;
  withdrawn: PublishedJourney;
  current: PublishedJourney;
}

let world: LeakageWorld;
let a: Client;
let b: Client;
let reference: PublicAnswer;

async function seedClient(key: string, leader: LeakageProject["leader"]): Promise<Client> {
  const project = await createLeakageProject(world, key, leader);
  const link = await createLink(world, project, "main");
  const superseded = await publishVersion(world, project, "v1");
  const withdrawn = await publishVersion(world, project, "v2");
  await withdrawPublication(world, project, withdrawn);
  const current = await publishVersion(world, project, "v3");
  await saveUnpublishedDraft(world, project, current);
  return { project, link, superseded, withdrawn, current };
}

beforeAll(async () => {
  world = await setupLeakageWorld();
  a = await seedClient("A", world.people.directorDelivery);
  b = await seedClient("B", world.people.directorDesign);
  reference = await readUnknownTokenDenial();
}, 60_000);

const pairs = (): [Client, Client][] => [
  [a, b],
  [b, a],
];

const versionsOf = (client: Client): PublishedJourney[] => [client.superseded, client.withdrawn, client.current];

async function expectAllDenied(paths: readonly string[]): Promise<void> {
  const texts = await forbiddenTexts(world);
  for (const path of paths) {
    const answer = await readPublic(path);
    expectNeutralDenial(answer, reference);
    expect(leaksIn(answer, texts)).toEqual([]);
  }
}

describe("two clients", () => {
  it("each see only their own current version", async () => {
    for (const own of [a, b]) {
      const page = await expectLinkServes(world, own.project, own.link.token, own.current);
      expect(publicSourcesIn(page, world)).toEqual(pageSources(own.project, "v3", { log: ["v1"] }));
      const allowed = [own.link.token, own.current.assets.image, own.current.assets.pdf];
      expect(leaksIn(page, await forbiddenTexts(world), allowed)).toEqual([]);
    }
  });

  it("cannot read the other client's assets, in any version", async () => {
    for (const [own, other] of pairs()) {
      await expectAllDenied(versionsOf(other).flatMap(({ assets }) => Object.values(assets).map((id) => mediaPath(own.link.token, id))));
    }
  });

  it("cannot read the other client's publications by id, number or token", async () => {
    for (const [own, other] of pairs()) {
      await expectAllDenied([
        ...versionsOf(other).flatMap(({ publicationId, pubVersion, assets }) => [
          pagePath(publicationId),
          `/p/${own.link.token}/${publicationId}`,
          `/p/${own.link.token}/publications/${publicationId}`,
          `/p/${own.link.token}/publications/${publicationId}/assets/${assets.image}`,
          `/p/${other.project.projectId}/${pubVersion}`,
        ]),
        `/p/${own.link.token}/${other.link.token}`,
        `/p/${other.project.projectId}/${own.link.token}`,
      ]);
    }
  });
});

describe("superseded and withdrawn versions", () => {
  it("serve no media", async () => {
    await expectAllDenied(
      [a.superseded, a.withdrawn].flatMap(({ assets }) => Object.values(assets).map((id) => mediaPath(a.link.token, id))),
    );
  });

  it("have no path of their own", async () => {
    const token = a.link.token;
    await expectAllDenied(
      [a.superseded, a.withdrawn].flatMap(({ publicationId, pubVersion, assets }) => [
        pagePath(publicationId),
        ...["", "v", "versions/", "version/", "publications/", "history/"].map((prefix) => `/p/${token}/${prefix}${pubVersion}`),
        ...["", "publications/", "versions/"].map((prefix) => `/p/${token}/${prefix}${publicationId}`),
        mediaPath(publicationId, assets.image),
        `/p/${token}/versions/${pubVersion}/assets/${assets.image}`,
        `${mediaPath(token, assets.image)}/${pubVersion}`,
      ]),
    );
  });

  it("cannot be selected with a query", async () => {
    const current = pageSources(a.project, "v3", { log: ["v1"] });
    for (const { publicationId, pubVersion, assets } of [a.superseded, a.withdrawn]) {
      for (const query of [`version=${pubVersion}`, `v=${pubVersion}`, `pubVersion=${pubVersion}`, `publicationId=${publicationId}`, `publication=${publicationId}`]) {
        const page = await readPublic(`${pagePath(a.link.token)}?${query}`);
        expect(page.status).toBe(200);
        expect(publicSourcesIn(page, world)).toEqual(current);
        expectNeutralDenial(await readPublic(`${mediaPath(a.link.token, assets.image)}?${query}`), reference);
      }
    }
  });
});

describe("guessed identifiers", () => {
  it("open nothing: no stored id, hash, key or signature works as a token or an asset id", async () => {
    const values = new Set<string>();
    for (const table of [
      "project", "client_journey", "client_publication", "client_publication_asset", "client_publication_withdrawal",
      "share_link", "file_object", "file_revision", "milestone", "task", "handover", "project_update", "team", "user",
    ]) {
      const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all();
      for (const row of results) {
        for (const [column, value] of Object.entries(row)) {
          if (typeof value === "string" && /^(?:id|.*_id|.*_hash|object_key|sha256)$/.test(column)) values.add(value);
        }
      }
    }
    const { history } = await readJourney(a.project);
    for (const required of [
      a.project.projectId, b.project.projectId, a.withdrawn.publicationId, a.current.image.revisionId, a.current.image.fileId,
      a.project.unpublishedFile.revisionId, (await listLinks(a.project))[0]!.id, history[0]!.contentHash,
    ]) {
      expect(values).toContain(required);
    }
    const served = new Set<string>([a.current.assets.image, a.current.assets.pdf]);
    const guesses = [...values].filter((value) => !served.has(value)).map((value) => encodeURIComponent(value));
    expect(guesses.length).toBeGreaterThan(100);
    await expectAllDenied(guesses.flatMap((guess) => [pagePath(guess), mediaPath(a.link.token, guess), mediaPath(guess, a.current.assets.image)]));
  }, 60_000);

  it("do not turn a near-miss token or another method into an answer", async () => {
    const { token } = a.link;
    const flipped = [...token].map((character) => (character === character.toLowerCase() ? character.toUpperCase() : character.toLowerCase())).join("");
    await expectAllDenied([
      ...[flipped, token.slice(0, -1), `${token}A`, `${token}%20`, `${token}%00`, `%2e%2e%2f${token}`].map(pagePath),
      `/p/${token}/`,
      `/p/${token}/assets`,
      `/p/${token}/assets/`,
      `/p/${token}/draft`,
      `/p/${token}/preview`,
      `/p/${token}/files/${a.current.image.fileId}`,
    ]);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      for (const path of [pagePath(token), mediaPath(token, a.current.assets.image)]) {
        expectNeutralDenial(await readPublic(path, { method }), reference);
      }
    }
  });
});
