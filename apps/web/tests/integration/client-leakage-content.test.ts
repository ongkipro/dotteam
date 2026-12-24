import { clientSnapshotSchema } from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  api,
  createLeakageProject,
  createLink,
  createRetainerProject,
  overrideHealth,
  pageSources,
  publicText,
  publishDraft,
  publishVersion,
  readJourney,
  recordApproval,
  saveDraft,
  saveUnpublishedDraft,
  setupLeakageWorld,
  withdrawAsset,
  type IssuedLink,
  type LeakageProject,
  type LeakageWorld,
  type PublishedJourney,
} from "../helpers/client-leakage-fixture";
import {
  expectNeutralDenial,
  expectUnlistedHeaders,
  forbiddenTexts,
  leaksIn,
  mediaPath,
  pagePath,
  pathsIn,
  privateSourcesNotReadBack,
  publicSourcesIn,
  readPublic,
  readUnknownTokenDenial,
  type PublicAnswer,
} from "../helpers/client-leakage-scan";
import { publicWorkerEnv } from "../helpers/public-journey-fixture";

// AC-08 content leakage (TASK-106): what a client link shows is exactly the
// published text, and no `/p/*` byte or header holds a private sentinel, an
// internal id, hash or key, a foreign token or an internal URL.

let world: LeakageWorld;
let a: LeakageProject;
let b: LeakageProject;
let v1: PublishedJourney;
let v2: PublishedJourney;
let foreign: PublishedJourney;
let link: IssuedLink;
let foreignLink: IssuedLink;

beforeAll(async () => {
  world = await setupLeakageWorld();
  a = await createLeakageProject(world, "A", world.people.directorDelivery);
  b = await createLeakageProject(world, "B", world.people.directorDesign);
  link = await createLink(world, a, "main");
  foreignLink = await createLink(world, b, "main");
  v1 = await publishVersion(world, a, "v1");
  await withdrawAsset(world, a, v1, "pdf");
  v2 = await publishVersion(world, a, "v2");
  await recordApproval(world, a, v2);
  await saveUnpublishedDraft(world, a, v2);
  foreign = await publishVersion(world, b, "v1");
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** No private text in `answer`, apart from the token and asset ids it is about, and the unlisted headers. */
async function expectClean(answer: PublicAnswer, allowed: readonly string[] = []): Promise<void> {
  expect(leaksIn(answer, await forbiddenTexts(world), allowed), `${answer.path.replace(/[\w-]{43}/, "<token>")} leaks`).toEqual([]);
  expectUnlistedHeaders(answer);
}

describe("fixture", () => {
  it("stores every private sentinel where a leader reads it back", async () => {
    expect(await privateSourcesNotReadBack(world, a, [a.unpublishedFile, v1.replacement, v2.replacement])).toEqual(["A lifecycle-reason"]);
    expect(await privateSourcesNotReadBack(world, b, [b.unpublishedFile, foreign.replacement])).toEqual(["B lifecycle-reason"]);
    // No read route returns a lifecycle event's reason, so only the row proves it is stored.
    for (const key of ["A", "B"]) {
      const text = world.texts.get(`${key} lifecycle-reason`)!.text;
      const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM project_lifecycle_event WHERE reason = ?").bind(text).first<{ n: number }>();
      expect(row?.n).toBe(1);
    }
  });

  it("stores the member names, emails and the check-in note", async () => {
    const members = await (await api(world.people.owner, "GET", "/members?limit=100")).text();
    const checkin = await (await api(world.people.directorDelivery, "GET", "/checkins/today")).text();
    const missing = [...world.texts.values()].filter(
      (entry) => entry.source.startsWith("person ") && !`${members}${checkin}`.includes(entry.core),
    );
    expect(missing).toEqual([]);
  });

  it("finds every forbidden text in each encoding, in the body and in a header", async () => {
    const texts = await forbiddenTexts(world);
    expect(texts.length).toBeGreaterThan(300);
    const answer = (body: string, header = ""): PublicAnswer => ({ path: "/p", status: 200, headers: { "x-test": header }, bytes: new Uint8Array(), body });
    for (const { name, forms } of texts) {
      for (const form of forms) {
        expect(leaksIn(answer(`<p>${form}</p>`), texts)).toContain(`${name} in body`);
        expect(leaksIn(answer("", form.toUpperCase()), texts)).toContain(`${name} in headers`);
      }
    }
    for (const url of ["/app/projects", "https://dotteam.test/api/v1", "%2Ffiles%2Fx", '\\/api"']) {
      expect(leaksIn(answer(url), [])).toEqual(["internal URL in body"]);
    }
    expect(leaksIn(answer("/brand/appendix.svg and /p/x/assets/files"), [])).toEqual(["internal URL in body"]);
    expect(leaksIn(answer("/brand/a.svg, /application, /p/x/assets/y"), [])).toEqual([]);
  }, 30_000);
});

describe("page", () => {
  it("shows exactly the current version's texts and its release log", async () => {
    const page = await readPublic(pagePath(link.token));
    expect(page.status).toBe(200);
    expect(publicSourcesIn(page, world)).toEqual(pageSources(a, "v2", { log: ["v1"] }));
    await expectClean(page, [link.token, v2.assets.image, v2.assets.pdf]);
  });

  it("links only its own media, the brand images and the published link", async () => {
    const page = await readPublic(pagePath(link.token));
    expect(pathsIn(page)).toEqual(
      [
        "/brand/dotteam-monogram.svg",
        "/brand/dotteam-wordmark.svg",
        mediaPath(link.token, v2.assets.image),
        mediaPath(link.token, v2.assets.pdf),
        world.texts.get("A v2.link-url")!.text.replaceAll("&", "&amp;"),
      ].sort(),
    );
  });

  it("does not change when a leader edits the draft after publishing", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const before = await readPublic(pagePath(foreignLink.token));
    await saveUnpublishedDraft(world, b, foreign);
    expect((await readJourney(b)).draft.headline).toBe(world.texts.get("B next-draft.headline")!.text);
    const after = await readPublic(pagePath(foreignLink.token));
    expect(after).toEqual(before);
    expect(publicSourcesIn(after, world)).toEqual(pageSources(b, "v1"));
    await expectClean(after, [foreignLink.token, foreign.assets.image, foreign.assets.pdf]);
  });

  it("answers a signed-in leader and the owner like anyone else", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    for (const path of [pagePath(link.token), mediaPath(link.token, v2.assets.image)]) {
      const anonymous = await readPublic(path);
      for (const member of [a.leader, world.people.owner]) {
        expect(await readPublic(path, { headers: { Cookie: member.cookie } })).toEqual(anonymous);
      }
    }
  });
});

describe("media", () => {
  it("serves the pinned bytes under the published title, never the file name or a newer revision", async () => {
    for (const [kind, type, disposition] of [
      ["image", "image/png", "inline"],
      ["pdf", "application/pdf", "attachment"],
    ] as const) {
      const media = await readPublic(mediaPath(link.token, v2.assets[kind]));
      expect(media.status).toBe(200);
      expect(media.bytes).toEqual(v2[kind].bytes);
      expect(publicSourcesIn(media, world)).toEqual([`A v2.${kind}-bytes`]);
      expect(media.headers["content-type"]).toBe(type);
      expect(media.headers["content-disposition"]).toMatch(new RegExp(`^${disposition}; .*Public-A-v2\\.${kind}-title~`));
      await expectClean(media);
    }
  });
});

describe("denied and failing states", () => {
  it("say nothing about the project, token or cause", async () => {
    const denied = [
      await readUnknownTokenDenial(),
      await readPublic("/p"),
      await readPublic(pagePath(`${link.token}x`)),
      await readPublic(mediaPath(link.token, v1.assets.image)),
      await readPublic(mediaPath(link.token, v1.assets.pdf)),
      await readPublic(mediaPath(link.token, v2.assets.link)),
      await readPublic(mediaPath(link.token, foreign.assets.image)),
    ];
    for (const answer of denied) {
      expectNeutralDenial(answer, denied[0]!);
      expect(publicSourcesIn(answer, world)).toEqual([]);
      await expectClean(answer);
    }
  });

  it("hide an internal error behind the neutral 503 page, also from the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secret = world.texts.get("A task-title")!.text;
    const { workerEnv } = publicWorkerEnv({ database: new Error(`${secret} ${a.projectId} /api/v1/projects`) });
    for (const path of [pagePath(link.token), mediaPath(link.token, v2.assets.image)]) {
      const answer = await readPublic(path, { workerEnv });
      expect(answer.status).toBe(503);
      expect(publicSourcesIn(answer, world)).toEqual([]);
      await expectClean(answer);
    }
    expect(log).toHaveBeenCalled();
    const logged: PublicAnswer = { path: "log", status: 0, headers: {}, bytes: new Uint8Array(), body: log.mock.calls.flat().map(String).join("\n") };
    expect(leaksIn(logged, await forbiddenTexts(world))).toEqual([]);
  });
});

describe("other published content", () => {
  it("shows the risk note at risk, never the override reason", async () => {
    await overrideHealth(world, b, "at_risk");
    const risky = await publishVersion(world, b, "risky", { riskNote: "public" });
    const page = await readPublic(pagePath(foreignLink.token));
    expect(page.body).toContain("At risk");
    expect(publicSourcesIn(page, world)).toEqual(pageSources(b, "risky", { log: ["v1"], added: ["risk-note"] }));
    await expectClean(page, [foreignLink.token, risky.assets.image, risky.assets.pdf]);
  });

  it("keeps only the title of withdrawn deliverables, never the reason", async () => {
    const partial = await publishVersion(world, b, "partial", { riskNote: "public" });
    for (const kind of ["image", "pdf", "link"] as const) {
      await withdrawAsset(world, b, partial, kind);
    }
    const page = await readPublic(pagePath(foreignLink.token));
    expect(page.status).toBe(200);
    expect(publicSourcesIn(page, world)).toEqual(
      pageSources(b, "partial", { log: ["v1", "risky"], added: ["risk-note"], omitted: ["image-alt", "link-url"] }),
    );
    expect(pathsIn(page)).toEqual(["/brand/dotteam-monogram.svg", "/brand/dotteam-wordmark.svg"]);
    await expectClean(page, [foreignLink.token]);
    const reference = await readUnknownTokenDenial();
    for (const assetId of Object.values(partial.assets)) {
      expectNeutralDenial(await readPublic(mediaPath(foreignLink.token, assetId)), reference);
    }
  });

  it("shows a retainer's period targets and nothing else of the project", async () => {
    const retainer = await createRetainerProject(world, "R");
    const retainerLink = await createLink(world, retainer, "main");
    const reference = await readUnknownTokenDenial();
    expectNeutralDenial(await readPublic(pagePath(retainerLink.token)), reference);
    const { draft } = await readJourney(retainer);
    await saveDraft(retainer, { ...draft, headline: publicText(world, "R", "headline"), objective: publicText(world, "R", "objective") });
    await publishDraft(retainer);
    const page = await readPublic(pagePath(retainerLink.token));
    expect(page.status).toBe(200);
    expect(publicSourcesIn(page, world)).toEqual(["R headline", "R kpi-name", "R kpi-source", "R kpi-unit", "R objective"]);
    await expectClean(page, [retainerLink.token]);
  });
});

/**
 * Every leaf of the published snapshot. Texts first, each with a public text
 * and (when a private source feeds or neighbours it) a sentinel in the
 * fixture; then the values the server computes or the leader picks.
 */
const SNAPSHOT_FIELDS = [
  ...["headline", "objective", "contact.name", "contact.channel", "health.riskNote", "latestUpdate.summary", "latestUpdate.details"],
  ...["milestones[].title", "nextAction.text", "deliverables[].title", "deliverables[].altText", "deliverables[].url"],
  ...["releaseLog[].headline", "releaseLog[].summary", "progress.kpis[].name", "progress.kpis[].unit", "progress.kpis[].measurementSource"],
  ...["schemaVersion", "pubVersion", "publishedAt", "timeZone", "lifecycle", "health.state", "health.computedAt"],
  ...["schedule.startDate", "schedule.targetDate", "reportingPeriod.start", "reportingPeriod.end"],
  ...["milestones[].status", "milestones[].targetDate", "nextAction.owner", "nextAction.dueDate"],
  ...["deliverables[].kind", "deliverables[].assetId", "deliverables[].available", "releaseLog[].version", "releaseLog[].publishedAt"],
  ...["progress.reportingMode", "progress.computedAt", "progress.percent", "progress.rounding"],
  ...["progress.basis.baselineVersion", "progress.basis.milestoneCount"],
  ...["progress.kpis[].periodStart", "progress.kpis[].periodEnd", "progress.kpis[].target", "progress.kpis[].actual"],
].sort();

type JsonSchema = { type?: string; properties?: Record<string, JsonSchema>; items?: JsonSchema; anyOf?: JsonSchema[]; oneOf?: JsonSchema[] };

/** Every leaf path of the snapshot DTO, `[]` for array items. */
function leafPaths(schema: JsonSchema, path = ""): string[] {
  const branches = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
  if (branches.length > 0) return branches.flatMap((branch) => leafPaths(branch, path));
  if (schema.properties) {
    return Object.entries(schema.properties).flatMap(([key, value]) => leafPaths(value, path === "" ? key : `${path}.${key}`));
  }
  if (schema.items) return leafPaths(schema.items, `${path}[]`);
  return schema.type === "null" ? [] : [path];
}

describe("snapshot fields", () => {
  it("are exactly the ones this suite covers; a new DTO field needs a sentinel case here", () => {
    const paths = [...new Set(leafPaths(z.toJSONSchema(clientSnapshotSchema) as JsonSchema))].sort();
    expect(paths).toEqual(SNAPSHOT_FIELDS);
  });
});
