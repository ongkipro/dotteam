import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_JOURNEY_UNAVAILABLE_FILE_LABEL, CLIENT_JOURNEY_UNAVAILABLE_LINK_LABEL, renderClientJourneyDocument } from "../../src/lib/client-journey/render";
import { PUBLIC_JOURNEY_CSP } from "../../worker/public-journey";
import { UNLISTED_ROUTE_BASE_HEADERS } from "../../worker/security-headers";
import { SHARE_LINK_DENIAL_HTML } from "../../worker/share-link-denial";
import {
  INTERNAL_MARK,
  PUBLIC_NOW,
  insertPublicLink,
  insertPublicProject,
  mediaPath,
  pagePath,
  publicWorkerEnv,
  publishVersion,
  requestPublic,
  resetPublicJourneyState,
  setPublicCadence,
  setPublicProjectArchived,
  tombstonePublicFile,
  withdrawPublicAsset,
  withdrawPublicVersion,
  type PublicLink,
  type PublicProject,
  type PublishedVersion,
} from "../helpers/public-journey-fixture";

// `GET /p/:token` (`security.public-journey`, TASK-102): the TASK-098 document
// of the publication the link serves, with its own CSP and the unlisted
// headers, unavailable deliverables and withdrawn versions removed at read time.

let project: PublicProject;
let version: PublishedVersion;
let link: PublicLink;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: PUBLIC_NOW });
  await resetPublicJourneyState();
  project = await insertPublicProject("A");
  await publishVersion(project, 1);
  await publishVersion(project, 2);
  version = await publishVersion(project, 3);
  link = await insertPublicLink(project.projectId);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function pageBody(token = link.token): Promise<string> {
  const response = await requestPublic(pagePath(token));
  expect(response.status).toBe(200);
  return response.text();
}

async function inlineHash(document: string, tag: "style" | "script"): Promise<string> {
  const blocks = [...document.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))];
  expect(blocks).toHaveLength(1);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(blocks[0]![1]));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
}

describe("GET /p/:token", () => {
  it("serves the TASK-098 document byte for byte for the same DTO and clock", async () => {
    const response = await requestPublic(pagePath(link.token));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      renderClientJourneyDocument(version.snapshot, {
        mode: "public",
        assetUrl: (assetId) => mediaPath(link.token, assetId),
        now: PUBLIC_NOW,
        cadenceDays: 7,
      }),
    );
  });

  it("carries its own hash CSP, the unlisted headers and no cookie, validator or internal text", async () => {
    const log = vi.spyOn(console, "error");
    const response = await requestPublic(pagePath(link.token));
    const body = await response.text();

    expect(Object.fromEntries(response.headers)).toEqual({
      ...Object.fromEntries(Object.entries(UNLISTED_ROUTE_BASE_HEADERS).map(([name, value]) => [name.toLowerCase(), value])),
      "content-security-policy": PUBLIC_JOURNEY_CSP,
      "content-type": "text/html; charset=UTF-8",
      "x-request-id": expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    });
    // The one inline style and script are exactly the ones the CSP allows.
    expect(PUBLIC_JOURNEY_CSP).toBe(
      `default-src 'none'; style-src ${await inlineHash(body, "style")}; script-src ${await inlineHash(body, "script")}; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );
    expect(body).not.toMatch(/\sstyle="|\son[a-z]+="|<script[^>]+src/);
    expect(`${body}${JSON.stringify([...response.headers])}`).not.toMatch(INTERNAL_MARK);
    expect(log).not.toHaveBeenCalled();
  });

  it("ignores a session cookie and reads one D1 batch without any identity table", async () => {
    const { workerEnv, trace } = publicWorkerEnv();
    const response = await requestPublic(pagePath(link.token), {
      workerEnv,
      headers: { Cookie: "better-auth.session_token=synthetic" },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(trace.batches).toEqual([3]);
    expect(trace.prepared).toHaveLength(3);
    expect(trace.prepared.join("\n")).not.toMatch(/\b(session|user|member|account)\b/);
    expect(trace.r2Gets).toEqual([]);
  });

  it("resolves the current publication on each request, so an old link shows a new version", async () => {
    expect(await pageBody()).toContain("Client headline A v3");
    await publishVersion(project, 4);
    expect(await pageBody()).toContain("Client headline A v4");
  });

  it("removes withdrawn superseded versions from the release log", async () => {
    const before = await pageBody();
    expect(before).toContain("Log headline 1");
    expect(before).toContain("Log headline 2");

    await withdrawPublicVersion(`pub-${project.projectId}-v2`, project.projectId);

    const after = await pageBody();
    expect(after).toContain("Log headline 1");
    expect(after).not.toContain("Log headline 2");
    expect(after).not.toContain("Log summary 2");
  });

  it("keeps the release log when another project withdraws the same version number", async () => {
    const other = await insertPublicProject("B");
    const otherV1 = await publishVersion(other, 1);
    await withdrawPublicVersion(otherV1.publicationId, other.projectId);
    expect(await pageBody()).toContain("Log headline 1");
  });

  it("shows the unavailable card for a withdrawn deliverable, a tombstoned file and a withdrawn link", async () => {
    await withdrawPublicAsset(version.publicationId, version.assets.image, project.projectId);
    await tombstonePublicFile(version.pdf.fileId);
    await withdrawPublicAsset(version.publicationId, version.assets.link, project.projectId);

    const body = await pageBody();

    expect(body.split(CLIENT_JOURNEY_UNAVAILABLE_FILE_LABEL)).toHaveLength(3);
    expect(body).toContain(CLIENT_JOURNEY_UNAVAILABLE_LINK_LABEL);
    expect(body).not.toContain("/assets/");
    expect(body).not.toContain("staging.example.com");
    expect(body).toContain("Homepage design");
  });

  it("shows the unavailable card for a listed deliverable without an asset row", async () => {
    await env.DB.prepare("DELETE FROM client_publication_asset WHERE publication_id = ? AND public_id = ?")
      .bind(version.publicationId, version.assets.image)
      .run();
    const body = await pageBody();
    expect(body).toContain(CLIENT_JOURNEY_UNAVAILABLE_FILE_LABEL);
    expect(body).not.toContain(version.assets.image);
    expect(body).toContain(version.assets.pdf);
  });

  it("marks a publication stale after the project's current cadence in WIB days", async () => {
    await publishVersion(project, 4, { publishedAt: "2026-12-17T03:00:00Z" });
    // 17 Dec to 24 Dec WIB is 7 days: still current with the default cadence.
    expect(await pageBody()).toContain('data-cj-freshness="current"');
    // 00:30 WIB on 25 Dec is the 8th day.
    vi.setSystemTime(Date.parse("2026-12-24T17:30:00Z"));
    expect(await pageBody()).toContain('data-cj-freshness="awaiting_update"');
    await setPublicCadence(project.projectId, 14);
    expect(await pageBody()).toContain('data-cj-freshness="current"');
  });

  it("keeps a Final Handover link on its pinned version, archived or not", async () => {
    const handover = await insertPublicLink(project.projectId, { pinnedPublicationId: version.publicationId });
    await setPublicProjectArchived(project.projectId, true);
    expect(await pageBody(handover.token)).toContain("Client headline A v3");

    await setPublicProjectArchived(project.projectId, false);
    await publishVersion(project, 4);
    expect(await pageBody(handover.token)).toContain("Client headline A v3");
    expect(await pageBody()).toContain("Client headline A v4");
  });

  it("serves GET only: HEAD, other methods and longer paths of a live link are the denial", async () => {
    const head = await requestPublic(pagePath(link.token), { method: "HEAD" });
    expect(head.status).toBe(404);
    expect(await head.text()).toBe("");
    for (const [method, path] of [
      ["POST", pagePath(link.token)],
      ["OPTIONS", pagePath(link.token)],
      ["GET", `${pagePath(link.token)}/`],
      ["GET", `${pagePath(link.token)}/assets`],
      ["GET", `${pagePath(link.token)}/files/${version.pdf.revisionId}`],
    ] as const) {
      const response = await requestPublic(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.text(), `${method} ${path}`).toBe(SHARE_LINK_DENIAL_HTML);
    }
  });
});
