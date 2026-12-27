/// <reference types="vite/client" />
import { activityListResponseSchema } from "@dotteam/shared/contracts/activity";
import { env } from "cloudflare:workers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  call,
  createLeakageProject,
  createLink,
  publishVersion,
  readJourney,
  setupLeakageWorld,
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
  publicSourcesIn,
  readPublic,
  readUnknownTokenDenial,
  type ForbiddenText,
  type PublicAnswer,
} from "../helpers/client-leakage-scan";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { deliverGithub, everyRow, githubCheckPayload, githubPullPayload } from "../helpers/integrations-security-fixture";
import type { PlanApiMember } from "../helpers/milestone-fixture";
import { publicWorkerEnv } from "../helpers/public-journey-fixture";

// TASK-132 GitHub leakage (AC-08, AC-18, AC-INT-12): two projects get evidence
// from signed deliveries whose every text is a unique sentinel. No byte or
// header of `/p/*` holds one, before or after a publish, and a Director finds
// none of the project they may not see in the activity log, the mapping list
// or the search.

/** Every text GitHub, or DotTeam's GitHub mapping, brings into one project. */
interface GithubTexts {
  repo: string;
  /** The two parts of `repo`, each a leak of its own. */
  repoOwner: string;
  repoName: string;
  title: string;
  body: string;
  branch: string;
  sha: string;
  /** The first seven characters, as GitHub shows a commit. */
  shortSha: string;
  page: string;
  sender: string;
  author: string;
  checkName: string;
  checkBranch: string;
  checkOutput: string;
  checkPage: string;
  checkSender: string;
  secret: string;
}

interface GithubProject {
  readonly project: LeakageProject;
  readonly mappingId: string;
  readonly texts: GithubTexts;
  /** Ids of the evidence the deliveries attached. */
  readonly evidenceIds: string[];
}

let world: LeakageWorld;
let a: GithubProject;
let b: GithubProject;
let link: IssuedLink;
let v1: PublishedJourney;
let v2: PublishedJourney;
let pageBeforeGithub: PublicAnswer;
let pageAfterGithub: PublicAnswer;
/** The page of v2, published when the evidence was already there and accepted. */
let page: PublicAnswer;

async function connectGithub(project: LeakageProject, sha: string): Promise<GithubProject> {
  const key = project.key.toLowerCase();
  const mark = (source: string) => `gh-leak-${key}-${source}`;
  const [repoOwner, repoName] = [mark("owner"), mark("repo")];
  const repo = `${repoOwner}/${repoName}`;
  const { mapping, webhookSecret } = await call<{ mapping: { id: string }; webhookSecret: string }>(project.leader, "POST", "/integrations/github-mappings", {
    projectId: project.projectId,
    repoFullName: repo,
  });
  const texts: GithubTexts = {
    repo,
    repoOwner,
    repoName,
    title: mark("pull-title"),
    body: mark("pull-body"),
    branch: mark("pull-branch"),
    sha,
    shortSha: sha.slice(0, 7),
    page: mark("pull-page"),
    sender: mark("sender"),
    author: mark("author"),
    checkName: mark("check-name"),
    checkBranch: mark("check-branch"),
    checkOutput: mark("check-output"),
    checkPage: mark("check-page"),
    checkSender: mark("check-sender"),
    secret: webhookSecret,
  };
  for (const [source, text] of Object.entries(texts)) {
    world.texts.set(`${key} github ${source}`, { source: `${key} github ${source}`, visibility: "private", core: text, text });
  }
  return { project, mappingId: mapping.id, texts, evidenceIds: [] };
}

async function deliverEvidence({ project, mappingId, texts, evidenceIds }: GithubProject): Promise<void> {
  const pull = githubPullPayload({
    repo: texts.repo,
    body: `${texts.body} ${project.taskId}`,
    title: texts.title,
    branch: texts.branch,
    sha: texts.sha,
    page: `pull/7/${texts.page}`,
    sender: texts.sender,
    author: texts.author,
    merged: true,
  });
  const check = githubCheckPayload({
    repo: texts.repo,
    branch: `${texts.checkBranch}/${project.taskId}`,
    name: texts.checkName,
    sha: texts.sha,
    page: `actions/${texts.checkPage}`,
    sender: texts.checkSender,
    outputTitle: texts.checkOutput,
  });
  for (const [event, payload] of [
    ["pull_request", pull],
    ["check_run", check],
  ] as const) {
    const response = await deliverGithub(mappingId, event, payload);
    expect(await response.json(), event).toEqual({ outcome: "attached" });
  }
  const { results } = await env.DB.prepare("SELECT task_evidence_id AS id FROM task_evidence_provenance WHERE task_id = ?")
    .bind(project.taskId)
    .all<{ id: string }>();
  evidenceIds.push(...results.map(({ id }) => id));
}

/** The owner accepts it, because nobody accepts evidence of their own task and the leader is its assignee. */
async function acceptEvidence({ project, evidenceIds }: GithubProject): Promise<void> {
  expect(evidenceIds).toHaveLength(2);
  for (const id of evidenceIds) {
    await call(world.people.owner, "POST", `/tasks/${project.taskId}/evidence/${id}/accept`, { expectedVersion: 1 });
  }
}

beforeAll(async () => {
  await resetIntegrationTables();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  world = await setupLeakageWorld();
  const projectA = await createLeakageProject(world, "A", world.people.directorDelivery);
  const projectB = await createLeakageProject(world, "B", world.people.directorDesign);
  link = await createLink(world, projectA, "main");
  v1 = await publishVersion(world, projectA, "v1");
  pageBeforeGithub = await readPublic(pagePath(link.token));
  a = await connectGithub(projectA, "a1".repeat(20));
  b = await connectGithub(projectB, "b2".repeat(20));
  await deliverEvidence(a);
  await deliverEvidence(b);
  pageAfterGithub = await readPublic(pagePath(link.token));
  await acceptEvidence(a);
  await acceptEvidence(b);
  v2 = await publishVersion(world, projectA, "v2");
  page = await readPublic(pagePath(link.token));
}, 60_000);

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());
// Other suites do not expect mappings and provenance.
afterAll(resetIntegrationTables);

/** `find` replaced in `text` by the character of its code; an impossible code stays as it is. */
const unescaped = (text: string, find: RegExp, radix: number) =>
  text.replace(find, (whole, code: string) => {
    const point = parseInt(code, radix);
    return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
const ENTITIES: Readonly<Record<string, string>> = { "&sol;": "/", "&lowbar;": "_", "&hyphen;": "-", "&amp;": "&", "&quot;": '"' };
/** Every run that can be base64 or base64url, read from its character `offset`: a prefix such as `v1_` moves the frame. */
const base64From = (offset: number) => (text: string) =>
  [...text.matchAll(/[\w+/-]{8,}/g)]
    .map(([run]) => {
      const plain = run.slice(offset).replaceAll("-", "+").replaceAll("_", "/");
      return atob(plain.slice(0, plain.length % 4 === 1 ? -1 : undefined));
    })
    .join("\n");
/** Ways to write a text so that a plain search misses it, each undone. */
const DECODERS: readonly ((text: string) => string)[] = [
  (text) => unescaped(text, /%([0-9a-f]{2})/gi, 16),
  (text) => unescaped(unescaped(text, /&#x([0-9a-f]{1,6});/gi, 16), /&#(\d{1,7});/g, 10).replace(/&\w+;/g, (name) => ENTITIES[name] ?? name),
  (text) => unescaped(text, /\\u([0-9a-f]{4})/gi, 16).replaceAll("\\/", "/"),
  ...[0, 1, 2, 3].map(base64From),
];
/** Encodings undone inside one another; more than any answer has a reason for. */
const MAX_LAYERS = 4;
/** `text` as sent and with each encoding undone, again and again until nothing new appears. */
function readings(text: string): string {
  const seen = new Set([text]);
  let latest = [text];
  for (let layer = 0; layer < MAX_LAYERS && latest.length > 0; layer += 1) {
    latest = [...new Set(latest.flatMap((reading) => DECODERS.map((decode) => decode(reading))))].filter((reading) => !seen.has(reading));
    latest.forEach((reading) => seen.add(reading));
  }
  return [...seen].join("\n");
}

/** Which GitHub texts of a project `haystack` holds, in any encoding. */
function namesIn(haystack: string, { texts }: GithubProject): string[] {
  const read = readings(haystack).toLowerCase();
  return (Object.keys(texts) as (keyof GithubTexts)[]).filter((name) => read.includes(texts[name].toLowerCase())).sort();
}
/** Which ids of a project `haystack` holds: of itself, its task, its mapping and its GitHub evidence. */
function idsIn(haystack: string, { project, mappingId, evidenceIds }: GithubProject): string[] {
  const read = readings(haystack).toLowerCase();
  return [project.projectId, project.taskId, mappingId, ...evidenceIds].filter((id) => read.includes(id.toLowerCase()));
}
/** Status, headers and body of an answer, in one text. */
async function answerText(response: Response, status = 200): Promise<string> {
  const text = `${JSON.stringify([...response.headers])}\n${await response.text()}`;
  expect(response.status, text).toBe(status);
  return text;
}

/** `leaksIn` over every reading of the body and the headers. */
const leaksOf = (answer: PublicAnswer, texts: readonly ForbiddenText[], allowed: readonly string[] = []) =>
  leaksIn({ ...answer, body: readings(answer.body), headers: { all: readings(Object.entries(answer.headers).flat().join("\n")) } }, texts, allowed);

describe("the fixture", () => {
  it("stored what GitHub sent, for both projects", async () => {
    const stored = JSON.stringify(await everyRow());
    const kept = ["checkName", "checkPage", "checkSender", "page", "repo", "repoName", "repoOwner", "sender", "sha", "shortSha", "title"];
    expect({ a: namesIn(stored, a), b: namesIn(stored, b) }).toEqual({ a: kept, b: kept });
    const { results } = await env.DB.prepare(
      `SELECT t.project_id AS project, COUNT(*) AS evidence FROM task_evidence_provenance p INNER JOIN task t ON t.id = p.task_id GROUP BY 1`,
    ).all();
    expect(results).toHaveLength(2);
    expect(results).toEqual(
      expect.arrayContaining([a, b].map(({ project }) => ({ project: project.projectId, evidence: 2 }))),
    );
  });

  const base64url = (text: string) => btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  it.each<[string, (text: string) => string]>([
    ["plain", (text) => text],
    ["upper-case", (text) => text.toUpperCase()],
    ["URL-encoded", encodeURIComponent],
    ["HTML-escaped", (text) => text.replaceAll("/", "&#x2f;").replaceAll("-", "&#45;")],
    ["JSON-escaped", (text) => text.replaceAll("/", "\\/").replaceAll("-", "\\u002d")],
    ["base64url", (text) => `${base64url(JSON.stringify({ v: 1, id: text }))}.c2lnbmF0dXJl`],
    ["base64", (text) => btoa(`x:${text}`)],
    ["URL-encoded base64", (text) => encodeURIComponent(btoa(encodeURIComponent(text)))],
    ["cursor with a one-character prefix", (text) => `/${base64url(JSON.stringify({ id: text }))}`],
    ["cursor with a two-character prefix", (text) => `c-${base64url(JSON.stringify({ id: text }))}`],
    ["cursor with a three-character prefix", (text) => `v1_${base64url(JSON.stringify({ id: text }))}`],
    // Three layers, and the base64 in the middle holds a `/` and a `+`, which the outer one encodes.
    ["three times encoded", (text) => encodeURIComponent(btoa(`aa?aa>${encodeURIComponent(text)}`))],
  ])("has a scanner that finds each %s sentinel and id in a body and a header", async (_form, encode) => {
    const texts = await forbiddenTexts(world);
    for (const [source, text] of Object.entries(a.texts)) {
      const planted = (place: Partial<PublicAnswer>): PublicAnswer => ({ ...page, body: "", headers: {}, ...place });
      expect(leaksOf(planted({ body: `<p>${encode(text)}</p>` }), texts), source).toContain(`a github ${source} in body`);
      expect(leaksOf(planted({ headers: { "x-test": encode(text) } }), texts), source).toContain(`a github ${source} in headers`);
      expect(namesIn(`{"x":"${encode(text)}"}`, a)).toContain(source);
    }
    for (const id of [a.project.projectId, a.mappingId, ...a.evidenceIds]) expect(idsIn(encode(id), a)).toContain(id);
  });
});

it("the three-layer case really holds a slash and a plus in its base64", () => {
  expect(btoa(`aa?aa>${encodeURIComponent(a.texts.repo)}`)).toMatch(/^YWE\/YWE\+/);
});

describe("/p/*", () => {
  let texts: ForbiddenText[];
  beforeAll(async () => {
    texts = await forbiddenTexts(world);
  });
  const expectClean = (answer: PublicAnswer, allowed: readonly string[] = []) => {
    expect(leaksOf(answer, texts, allowed), answer.path.replace(/[\w-]{43}/, "<token>")).toEqual([]);
    expectUnlistedHeaders(answer);
  };
  const ownIds = () => [link.token, ...Object.values(v1.assets), ...Object.values(v2.assets)];

  it("does not change by a byte when evidence arrives", () => {
    expect(pageBeforeGithub.status).toBe(200);
    expect(pageAfterGithub.headers).toEqual(pageBeforeGithub.headers);
    // Only the minute of the request may differ between the two reads.
    const generated = /<dt>Generated<\/dt><dd>[^<]+<\/dd>/g;
    const bodies = [pageBeforeGithub.body, pageAfterGithub.body];
    expect(bodies.map((body) => body.match(generated)?.length)).toEqual([1, 1]);
    const [before, after] = bodies.map((body) => body.replace(generated, ""));
    expect(after).toBe(before);
  });

  it("shows no GitHub text on a page published after it, which is also the printed page", async () => {
    expect(page.status).toBe(200);
    expect(publicSourcesIn(page, world)).toContain("A v2.headline");
    expect(page.body).toContain("@media print");
    expectClean(page, ownIds());
  });

  it("has none in the media it serves nor in any file its page loads", async () => {
    for (const assetId of [v2.assets.image, v2.assets.pdf]) {
      const media = await readPublic(mediaPath(link.token, assetId));
      expect(media.status).toBe(200);
      // The bytes are the published file's own; only what the Worker adds is checked beside them.
      expect(media.bytes).toEqual(assetId === v2.assets.image ? v2.image.bytes : v2.pdf.bytes);
      expect([...namesIn(media.body, a), ...namesIn(media.body, b)]).toEqual([]);
      expectClean({ ...media, body: "" }, ownIds());
    }
    const links = pathsIn(page);
    const brand = links.filter((path) => path.startsWith("/brand/"));
    expect(brand.length).toBeGreaterThan(0);
    // Static files, the same for every client; the page names no other file that is not there.
    const files = import.meta.glob<string>("../../public/brand/*", { query: "?raw", import: "default", eager: true });
    for (const path of brand) {
      const file = files[`../../public${path}`];
      expect(file, path).toContain("<svg");
      expect([...namesIn(file!, a), ...namesIn(file!, b)], path).toEqual([]);
    }
    const others = links.filter((path) => !path.startsWith(`/p/${link.token}/assets/`) && !brand.includes(path));
    // The one link out is the one the leader published.
    const published = world.texts.get("A v2.link-url")!.text;
    expect(others).toEqual([published.replaceAll("&", "&amp;")]);
  });

  it("has none in a refusal or a failure, also when the token is a GitHub value", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reference = await readUnknownTokenDenial();
    for (const path of [pagePath(a.texts.secret), pagePath(a.texts.sha), mediaPath(link.token, a.mappingId)]) {
      const denied = await readPublic(path);
      expectNeutralDenial(denied, reference);
      expectClean(denied);
    }
    // Only GET is served; HEAD and POST get the neutral 404.
    for (const method of ["HEAD", "POST"]) {
      const refused = await readPublic(pagePath(link.token), { method });
      expect(refused.status, method).toBe(404);
      expectClean(refused);
    }
    const { workerEnv } = publicWorkerEnv({ database: new Error(`synthetic failure near ${a.texts.repo}`) });
    const failed = await readPublic(pagePath(link.token), { workerEnv });
    expect(failed.status).toBe(503);
    expectClean(failed);
  });
});

describe("a Director who may not see the project", () => {
  /** Every page of the log as raw text, small pages so cursors are read too; each must be the strict contract, without an unknown field. */
  async function readActivity(member: PlanApiMember, query = ""): Promise<{ text: string; pages: number }> {
    const texts: string[] = [];
    let cursor: string | null = null;
    do {
      const next: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const response = await api(member, "GET", `/activity?limit=5${query}${next}`);
      const raw: unknown = await response.clone().json();
      const body = activityListResponseSchema.parse(raw);
      // Also when a schema drops an unknown field instead of refusing it.
      expect(raw).toEqual(body);
      texts.push(await answerText(response));
      cursor = body.nextCursor;
    } while (cursor !== null);
    return { text: texts.join("\n"), pages: texts.length };
  }

  it("finds none of its GitHub texts or ids in the activity log, with any filter", async () => {
    const { directorDelivery, directorDesign } = world.people;
    for (const [query, ownIds] of [
      ["", 5],
      ["&resourceType=task_evidence", 4],
      ["&resourceType=github_repo_mapping", 2],
      ["&transport=github", 4],
    ] as const) {
      for (const [member, own, hidden] of [
        [directorDelivery, a, b],
        [directorDesign, b, a],
      ] as const) {
        const { text, pages } = await readActivity(member, query);
        expect({ names: namesIn(text, hidden), ids: idsIn(text, hidden) }, query).toEqual({ names: [], ids: [] });
        // Their own project's repository and ids are there, so the log is not simply empty.
        expect(namesIn(text, own), query).toContain("repo");
        expect(idsIn(text, own), query).toHaveLength(ownIds);
        if (query === "") expect(pages).toBeGreaterThan(2);
      }
    }
  });

  it("sees the GitHub source of their own project's task", async () => {
    const text = await answerText(await api(world.people.directorDelivery, "GET", `/tasks/${a.project.taskId}`));
    // The commit, branch, body, author and secret stay out of the task as well.
    expect(namesIn(text, a)).toEqual(["checkName", "checkPage", "checkSender", "page", "repo", "repoName", "repoOwner", "sender", "title"]);
    expect({ names: namesIn(text, b), ids: idsIn(text, b) }).toEqual({ names: [], ids: [] });
  });

  it("finds none in the mapping list, the search or the project itself", async () => {
    const { directorDelivery } = world.people;
    const search = (text: string) => `/search?q=${encodeURIComponent(text)}`;
    const nameOf = (key: string) => world.texts.get(`${key} project-name`)!.text;
    // Beside each question about the hidden project, the same one about their own, which is answered.
    const mappings = await answerText(await api(directorDelivery, "GET", "/integrations/github-mappings"));
    expect(namesIn(mappings, a)).toEqual(["repo", "repoName", "repoOwner"]);
    expect(idsIn(mappings, a)).toEqual([a.project.projectId, a.mappingId]);
    const own = await answerText(await api(directorDelivery, "GET", search(nameOf("A"))));
    expect(idsIn(own, a)).toContain(a.project.projectId);
    const answers = [mappings, own];
    for (const text of [nameOf("B"), "gh-leak-b", b.texts.title, b.texts.repo, b.texts.shortSha]) {
      answers.push(await answerText(await api(directorDelivery, "GET", search(text))));
    }
    for (const path of [`/tasks/${b.project.taskId}`, `/tasks/${b.project.taskId}/activity`, `/projects/${b.project.projectId}`]) {
      answers.push(await answerText(await api(directorDelivery, "GET", path), 404));
    }
    // The search repeats no query, so any hit would be a stored text.
    for (const text of answers) expect({ names: namesIn(text, b), ids: idsIn(text, b) }, text).toEqual({ names: [], ids: [] });
  });

  it("and even the owner's log keeps the link, the branch, the commit, the author and the secret out", async () => {
    const { text } = await readActivity(world.people.owner);
    const shown = ["checkName", "checkSender", "repo", "repoName", "repoOwner", "sender", "title"];
    expect({ a: namesIn(text, a), b: namesIn(text, b) }).toEqual({ a: shown, b: shown });
  });
});

it("a client journey the leader edits names no GitHub evidence to publish", async () => {
  /** Nothing of project B, and of A's own GitHub side neither a text nor the mapping or an evidence id. */
  const expectNoGithub = (text: string) => {
    expect([...namesIn(text, a), ...namesIn(text, b), ...idsIn(text, b)]).toEqual([]);
    expect(idsIn(text, a).filter((id) => a.evidenceIds.includes(id) || id === a.mappingId)).toEqual([]);
  };
  const journey = await answerText(await api(a.project.leader, "GET", `/projects/${a.project.projectId}/client`));
  expect(journey).toContain((await readJourney(a.project)).history[0]!.id);
  expectNoGithub(journey);
  const response = await api(a.project.leader, "GET", `/projects/${a.project.projectId}/client/deliverable-candidates`);
  // The file evidence is offered, so the list is not simply empty.
  expect(await response.clone().json()).toMatchObject({ items: expect.arrayContaining([expect.any(Object)]) as object });
  expectNoGithub(await answerText(response));
});
