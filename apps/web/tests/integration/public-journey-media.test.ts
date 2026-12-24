import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileContentType } from "../../src/db/files-schema";
import { publicMediaPresentation } from "../../src/lib/client-journey/public-media-presentation";
import { PUBLIC_ASSET_HEADERS, UNLISTED_ROUTE_BASE_HEADERS } from "../../worker/security-headers";
import { PUBLIC_MEDIA_MISSING_LOG_LABEL } from "../../worker/share-link-denial";
import { syntheticJpeg, syntheticWebp } from "../helpers/files-fixtures";
import {
  INTERNAL_MARK,
  PUBLIC_NOW,
  comparable,
  insertPublicAsset,
  insertPublicFile,
  insertPublicLink,
  insertPublicProject,
  insertPublicationRow,
  mediaPath,
  pagePath,
  publicWorkerEnv,
  publishVersion,
  requestPublic,
  resetPublicJourneyState,
  setCurrentPublication,
  tombstonePublicFile,
  withdrawPublicAsset,
  type ComparableResponse,
  type PublicLink,
  type PublicProject,
  type PublishedVersion,
} from "../helpers/public-journey-fixture";

// `GET /p/:token/assets/:assetId` (`B04-L1-07`): the pinned revision of a
// deliverable of the publication the link serves, checked again on every
// request, with safe media headers and no internal file name.

let project: PublicProject;
let version: PublishedVersion;
let link: PublicLink;
let denial: ComparableResponse;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: PUBLIC_NOW });
  await resetPublicJourneyState();
  project = await insertPublicProject("A");
  version = await publishVersion(project, 1);
  link = await insertPublicLink(project.projectId);
  denial = await comparable(await requestPublic("/p"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function expectDenied(token: string, assetId: string): Promise<void> {
  expect(await comparable(await requestPublic(mediaPath(token, assetId)))).toEqual(denial);
}

function mediaHeaders(contentType: string, byteSize: number, disposition: string): Record<string, unknown> {
  return {
    ...Object.fromEntries(
      Object.entries({ ...UNLISTED_ROUTE_BASE_HEADERS, ...PUBLIC_ASSET_HEADERS }).map(([name, value]) => [name.toLowerCase(), value]),
    ),
    "content-type": contentType,
    "content-length": String(byteSize),
    "content-disposition": disposition,
    "x-request-id": expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
  };
}

describe("GET /p/:token/assets/:assetId", () => {
  it("streams a png inline with the media headers only", async () => {
    const response = await requestPublic(mediaPath(link.token, version.assets.image));
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual(
      mediaHeaders("image/png", 2048, "inline; filename=\"Homepage design.png\"; filename*=UTF-8''Homepage%20design.png"),
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(version.image.bytes);
    expect(JSON.stringify([...response.headers])).not.toMatch(INTERNAL_MARK);
  });

  it("sends a pdf as an attachment named after its published title", async () => {
    const response = await requestPublic(mediaPath(link.token, version.assets.pdf));
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual(
      mediaHeaders("application/pdf", 1024, "attachment; filename=\"Content plan.pdf\"; filename*=UTF-8''Content%20plan.pdf"),
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(version.pdf.bytes);
  });

  it.each([
    ["image/jpeg", syntheticJpeg(), "jpg"],
    ["image/webp", syntheticWebp(), "webp"],
  ] as const)("serves %s inline", async (contentType, bytes, extension) => {
    const assetId = "syntheticExtraAsset01";
    const extra = await publishVersion(project, 2, {
      deliverables: [{ kind: "image", assetId, title: "Extra", altText: "Extra", available: true }],
    });
    const file = await insertPublicFile(extension, contentType, bytes);
    await insertPublicAsset(extra.publicationId, project.projectId, assetId, "image", file.revisionId);
    const response = await requestPublic(mediaPath(link.token, assetId));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(contentType);
    expect(response.headers.get("content-disposition")).toMatch(new RegExp(`^inline; filename="Extra\\.${extension}"`));
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it("answers a range request with the whole file and offers no ranges", async () => {
    const response = await requestPublic(mediaPath(link.token, version.assets.pdf), {
      headers: { Range: "bytes=0-9", "If-None-Match": "*" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("accept-ranges")).toBeNull();
    expect(response.headers.get("content-range")).toBeNull();
    expect((await response.arrayBuffer()).byteLength).toBe(1024);
  });

  it("denies HEAD without reading D1 or R2", async () => {
    const { workerEnv, trace } = publicWorkerEnv();
    const response = await requestPublic(mediaPath(link.token, version.assets.image), { method: "HEAD", workerEnv });
    expect(await comparable(response)).toEqual({ ...denial, body: "" });
    expect(trace).toEqual({ prepared: [], batches: [], r2Gets: [] });
  });

  it("never serves another client's deliverable, in either direction", async () => {
    const other = await insertPublicProject("B");
    const otherVersion = await publishVersion(other, 1);
    const otherLink = await insertPublicLink(other.projectId);
    await expectDenied(otherLink.token, version.assets.image);
    await expectDenied(otherLink.token, version.assets.pdf);
    await expectDenied(link.token, otherVersion.assets.image);
    expect((await requestPublic(mediaPath(otherLink.token, otherVersion.assets.image))).status).toBe(200);
  });

  it("resolves an asset id inside the served publication, even when another client's publication uses the same id", async () => {
    const other = await insertPublicProject("B");
    const otherVersion = await publishVersion(other, 1);
    const otherLink = await insertPublicLink(other.projectId);
    const shared = "sharedPublicAssetId01";
    const deliverables = [{ kind: "image" as const, assetId: shared, title: "Shared", altText: "Shared", available: true }];
    const mine = await publishVersion(project, 2, { deliverables });
    const theirs = await publishVersion(other, 2, { deliverables });
    await insertPublicAsset(mine.publicationId, project.projectId, shared, "image", version.image.revisionId);
    await insertPublicAsset(theirs.publicationId, other.projectId, shared, "pdf", otherVersion.pdf.revisionId);

    await withdrawPublicAsset(mine.publicationId, shared, project.projectId);

    await expectDenied(link.token, shared);
    expect(await (await requestPublic(pagePath(link.token))).text()).not.toContain(shared);
    const response = await requestPublic(mediaPath(otherLink.token, shared));
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(otherVersion.pdf.bytes);
  });

  it("serves only the version the link resolves to: the pointer, or the Final Handover pin", async () => {
    const handover = await insertPublicLink(project.projectId, { pinnedPublicationId: version.publicationId });
    const second = await publishVersion(project, 2);
    await expectDenied(link.token, version.assets.image);
    expect((await requestPublic(mediaPath(link.token, second.assets.image))).status).toBe(200);
    expect((await requestPublic(mediaPath(handover.token, version.assets.image))).status).toBe(200);
    await expectDenied(handover.token, second.assets.image);
  });

  it("denies a withdrawn deliverable and keeps its siblings", async () => {
    await withdrawPublicAsset(version.publicationId, version.assets.image, project.projectId);
    await expectDenied(link.token, version.assets.image);
    expect((await requestPublic(mediaPath(link.token, version.assets.pdf))).status).toBe(200);
  });

  it("denies a tombstoned file and keeps its siblings", async () => {
    await tombstonePublicFile(version.pdf.fileId);
    await expectDenied(link.token, version.assets.pdf);
    expect((await requestPublic(mediaPath(link.token, version.assets.image))).status).toBe(200);
  });

  it("denies a link deliverable, an unknown id, internal ids and a deliverable the payload does not list", async () => {
    await expectDenied(link.token, version.assets.link);
    await expectDenied(link.token, "unknownAssetId0000001");
    await expectDenied(link.token, version.image.revisionId);
    const unlisted = "unlistedAssetId000001";
    await insertPublicAsset(version.publicationId, project.projectId, unlisted, "image", version.image.revisionId);
    await expectDenied(link.token, unlisted);
  });

  it("denies a deliverable the payload marks unavailable, as the page does", async () => {
    const assetId = "unavailableAssetId001";
    const next = await publishVersion(project, 2, {
      deliverables: [{ kind: "image", assetId, title: "Gone", altText: "Gone", available: false }],
    });
    await insertPublicAsset(next.publicationId, project.projectId, assetId, "image", version.image.revisionId);
    await expectDenied(link.token, assetId);
    expect(await (await requestPublic(pagePath(link.token))).text()).not.toContain(assetId);
  });

  it("answers the neutral 503 for a broken stored title before it opens the R2 object", async () => {
    const assetId = "brokenTitleAssetId001";
    const payload = {
      ...version.snapshot,
      pubVersion: 2,
      deliverables: [{ kind: "image", assetId, title: 7, altText: "Broken", available: true }],
    };
    await insertPublicationRow({
      publicationId: "pub-broken-title",
      projectId: project.projectId,
      pubVersion: 2,
      payloadJson: JSON.stringify(payload),
      publishedAt: version.snapshot.publishedAt,
    });
    await insertPublicAsset("pub-broken-title", project.projectId, assetId, "image", version.image.revisionId);
    await setCurrentPublication(project.projectId, "pub-broken-title");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { workerEnv, trace } = publicWorkerEnv();
    expect((await requestPublic(mediaPath(link.token, assetId), { workerEnv })).status).toBe(503);
    expect(trace.r2Gets).toEqual([]);
  });

  it.each([
    ["missing", (key: string) => env.FILES.delete(key)],
    ["of another size", (key: string) => env.FILES.put(key, new Uint8Array(3))],
  ])("denies a deliverable whose object is %s and logs the label and request id only", async (_label, change) => {
    await change(version.image.objectKey);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await requestPublic(mediaPath(link.token, version.assets.image));
    expect(log.mock.calls).toEqual([[PUBLIC_MEDIA_MISSING_LOG_LABEL, response.headers.get("x-request-id")]]);
    expect(await comparable(response)).toEqual(denial);
    // The page itself still renders.
    expect((await requestPublic(pagePath(link.token))).status).toBe(200);
  });
});

describe("publicMediaPresentation", () => {
  it.each<[FileContentType, string, string, string]>([
    ["image/png", "Homepage design", "inline", "Homepage design.png"],
    ["application/pdf", "../../etc/pass\\wd", "attachment", "etc pass wd.pdf"],
    ["application/pdf", 'a"b\r\nSet-Cookie: x=1', "attachment", "a b Set-Cookie x=1.pdf"],
    ["image/jpeg", "in\u202Egnp.exe", "inline", "in gnp.exe.jpg"],
    ["image/webp", "Desain beranda é\uD800", "inline", "Desain beranda é.webp"],
    ["application/pdf", " .\u200B/ ", "attachment", "deliverable.pdf"],
  ])("%s %j becomes %s %j", (contentType, title, disposition, fileName) => {
    expect(publicMediaPresentation(contentType, title)).toEqual({ disposition, fileName });
  });
});
