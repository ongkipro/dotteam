import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateShareLinkToken } from "../../src/lib/client-journey/share-link-token";
import { SHARE_LINK_DENIAL_HTML } from "../../worker/share-link-denial";
import {
  PUBLIC_NOW,
  comparable,
  insertPublicLink,
  insertPublicProject,
  mediaPath,
  pagePath,
  publicWorkerEnv,
  publishVersion,
  requestPublic,
  resetPublicJourneyState,
  revokePublicLink,
  setCurrentPublication,
  setPublicProjectArchived,
  withdrawPublicVersion,
  type ComparableResponse,
  type PublicLink,
  type PublicProject,
  type PublishedVersion,
} from "../helpers/public-journey-fixture";

// Neutral denial of `/p/*` (`B04-L2-05`): every state that cannot be served
// answers the same body, status and headers on the page and on its media, a
// malformed token costs no D1 read, and every well-formed token costs the same.

let project: PublicProject;
let version: PublishedVersion;
let link: PublicLink;
let reference: ComparableResponse;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: PUBLIC_NOW });
  await resetPublicJourneyState();
  project = await insertPublicProject("A");
  version = await publishVersion(project, 1);
  link = await insertPublicLink(project.projectId);
  reference = await comparable(await requestPublic("/p"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function expectServed(token: string, assetId = version.assets.image): Promise<void> {
  for (const path of [pagePath(token), mediaPath(token, assetId)]) {
    const response = await requestPublic(path);
    expect(response.status).toBe(200);
    await response.arrayBuffer();
  }
}

async function expectDenied(token: string, assetId = version.assets.image): Promise<void> {
  for (const path of [pagePath(token), mediaPath(token, assetId)]) {
    expect(await comparable(await requestPublic(path))).toEqual(reference);
  }
}

/** Each builds one non-servable state from a served one and returns the token to try. */
const DENIED_STATES: readonly [string, () => Promise<string>][] = [
  ["unknown", () => Promise.resolve(generateShareLinkToken())],
  [
    "revoked",
    async () => {
      await revokePublicLink(link.linkId);
      return link.token;
    },
  ],
  ["expired", async () => (await insertPublicLink(project.projectId, { expiresAt: "2026-12-24T01:59:59Z" })).token],
  [
    "unpublished",
    async () => {
      await setCurrentPublication(project.projectId, null);
      return link.token;
    },
  ],
  [
    "withdrawn current with a stale pointer",
    async () => {
      await withdrawPublicVersion(version.publicationId, project.projectId);
      return link.token;
    },
  ],
  [
    "withdrawn current with a cleared pointer and an earlier version",
    async () => {
      const second = await publishVersion(project, 2);
      await withdrawPublicVersion(second.publicationId, project.projectId);
      await setCurrentPublication(project.projectId, null);
      return link.token;
    },
  ],
  [
    "archived without Final Handover",
    async () => {
      await setPublicProjectArchived(project.projectId, true);
      return link.token;
    },
  ],
  [
    "expired Final Handover",
    async () => {
      await setPublicProjectArchived(project.projectId, true);
      return (
        await insertPublicLink(project.projectId, {
          pinnedPublicationId: version.publicationId,
          expiresAt: "2026-12-24T01:59:59Z",
        })
      ).token;
    },
  ],
  [
    "revoked Final Handover",
    async () => {
      const handover = await insertPublicLink(project.projectId, { pinnedPublicationId: version.publicationId });
      await revokePublicLink(handover.linkId);
      return handover.token;
    },
  ],
  [
    "Final Handover with a withdrawn pin while another version is current",
    async () => {
      const handover = await insertPublicLink(project.projectId, { pinnedPublicationId: version.publicationId });
      await publishVersion(project, 2);
      await withdrawPublicVersion(version.publicationId, project.projectId);
      return handover.token;
    },
  ],
  [
    "Final Handover pinned to another project's publication",
    async () => {
      const other = await insertPublicProject("B");
      return (await insertPublicLink(other.projectId, { pinnedPublicationId: version.publicationId })).token;
    },
  ],
];

describe("/p/* denial states", () => {
  it("compares against the neutral page without a request id", () => {
    expect(reference.status).toBe(404);
    expect(reference.body).toBe(SHARE_LINK_DENIAL_HTML);
    expect(reference.headers).toEqual({
      "cache-control": "private, no-store",
      "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "content-type": "text/html; charset=UTF-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "x-robots-tag": "noindex, noarchive",
    });
  });

  it.each(DENIED_STATES)("%s: page and media answer the identical 404", async (_state, prepare) => {
    await expectServed(link.token);
    await expectDenied(await prepare());
  });

  it("denies at the expiry second and serves one second before it", async () => {
    const expiring = await insertPublicLink(project.projectId, { expiresAt: "2026-12-24T02:00:01Z" });
    vi.setSystemTime(Date.parse("2026-12-24T02:00:00.999Z"));
    await expectServed(expiring.token);
    vi.setSystemTime(Date.parse("2026-12-24T02:00:01Z"));
    await expectDenied(expiring.token);
  });

  it("denies the next page and media request after a revocation", async () => {
    await expectServed(link.token);
    await revokePublicLink(link.linkId);
    await expectDenied(link.token);
  });

  it("logs nothing for a denial", async () => {
    const calls = (["log", "info", "warn", "error"] as const).map((method) => vi.spyOn(console, method));
    await revokePublicLink(link.linkId);
    await expectDenied(link.token);
    for (const call of calls) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["short token", (token: string) => pagePath(token.slice(1))],
    ["long token", (token: string) => pagePath(`${token}A`)],
    ["token with a foreign character", (token: string) => pagePath(`${token.slice(1)}~`)],
    ["encoded newline after the token", (token: string) => pagePath(`${token}%0A`)],
    ["malformed token on media", (token: string) => mediaPath(token.slice(1), version.assets.image)],
    ["malformed asset id", (token: string) => mediaPath(token, "short")],
  ])("refuses a %s without a D1 or R2 read", async (_label, path) => {
    const { workerEnv, trace } = publicWorkerEnv();
    expect(await comparable(await requestPublic(path(link.token), { workerEnv }))).toEqual(reference);
    expect(trace).toEqual({ prepared: [], batches: [], r2Gets: [] });
  });

  it("does the same D1 work for a served, revoked and unknown token", async () => {
    const work = async (token: string) => {
      const page = publicWorkerEnv();
      await (await requestPublic(pagePath(token), { workerEnv: page.workerEnv })).text();
      const media = publicWorkerEnv();
      await (await requestPublic(mediaPath(token, version.assets.image), { workerEnv: media.workerEnv })).arrayBuffer();
      return { page: page.trace, prepared: media.trace.prepared };
    };
    const served = await work(link.token);
    const unknown = await work(generateShareLinkToken());
    await revokePublicLink(link.linkId);
    expect(await work(link.token)).toEqual(served);
    expect(unknown).toEqual(served);
    expect(served.page.batches).toEqual([3]);
    expect(served.prepared).toHaveLength(1);
  });

  it("finds the link and its publication through indexes", async () => {
    const { workerEnv, trace } = publicWorkerEnv();
    await (await requestPublic(pagePath(link.token), { workerEnv })).text();
    await (await requestPublic(mediaPath(link.token, version.assets.image), { workerEnv })).arrayBuffer();
    expect(trace.prepared).toHaveLength(4);
    for (const sql of trace.prepared) {
      const parameters = sql.includes("?3") ? ["hash", "now", "asset"] : ["hash", "now"];
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...parameters).all<{ detail: string }>();
      const details = results.map((row) => row.detail);
      expect(details.filter((detail) => /^SCAN (?!d VIRTUAL TABLE)/.test(detail)), sql).toEqual([]);
      expect(details.join("\n")).toContain("share_link_token_hash_uq");
    }
  });
});
