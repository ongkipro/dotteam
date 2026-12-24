import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPublicJourney } from "../../src/lib/client-journey/public-journey-read";
import {
  PUBLIC_JOURNEY_FAILURE_LOG_LABEL,
  SHARE_LINK_UNAVAILABLE_HTML,
} from "../../worker/share-link-denial";
import {
  PUBLIC_NOW,
  comparable,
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
  setPublicCadence,
  type PublicBindingFaults,
  type PublicLink,
  type PublicProject,
  type PublishedVersion,
} from "../helpers/public-journey-fixture";

// The neutral `503` of the real `/p/*` routes (`B04-L1-08`): a failing
// binding, a stored payload that is not a `clientSnapshotSchema` DTO or a
// renderer refusal never shows a partial page, never keeps a header of the
// failed handler and logs the fixed label and the request id only.

let project: PublicProject;
let version: PublishedVersion;
let link: PublicLink;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: PUBLIC_NOW });
  await resetPublicJourneyState();
  project = await insertPublicProject("A");
  version = await publishVersion(project, 1);
  link = await insertPublicLink(project.projectId);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function expectUnavailable(path: string, faults: PublicBindingFaults = {}): Promise<void> {
  const logs = (["log", "info", "warn", "error"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined),
  );
  const response = await requestPublic(path, { workerEnv: publicWorkerEnv(faults).workerEnv });
  expect(logs.flatMap((log) => log.mock.calls)).toEqual([
    [PUBLIC_JOURNEY_FAILURE_LOG_LABEL, response.headers.get("x-request-id")],
  ]);
  expect(await comparable(response)).toEqual({
    status: 503,
    body: SHARE_LINK_UNAVAILABLE_HTML,
    headers: {
      "cache-control": "private, no-store",
      "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "content-type": "text/html; charset=UTF-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "x-robots-tag": "noindex, noarchive",
    },
  });
}

/** Makes a publication with `payload` current. */
async function publishRaw(payload: unknown): Promise<void> {
  await insertPublicationRow({
    publicationId: "pub-raw",
    projectId: project.projectId,
    pubVersion: 2,
    payloadJson: JSON.stringify(payload),
    publishedAt: "2026-12-23T07:05:00Z",
  });
  await setCurrentPublication(project.projectId, "pub-raw");
}

describe("/p/* failures through the real Worker", () => {
  it("answers 503 when D1 fails on the page and on media", async () => {
    const database = new Error(`D1 failed for ${link.token}`);
    await expectUnavailable(pagePath(link.token), { database });
    vi.restoreAllMocks();
    await expectUnavailable(mediaPath(link.token, version.assets.image), { database });
  });

  it("answers 503 when R2 fails", async () => {
    await expectUnavailable(mediaPath(link.token, version.assets.pdf), {
      files: (key) => Promise.reject(new Error(`R2 failed for ${key}`)),
    });
  });

  it("answers 503 without the media headers when the object body cannot be read", async () => {
    await expectUnavailable(mediaPath(link.token, version.assets.pdf), {
      files: async (key) => {
        const object = (await env.FILES.get(key))!;
        await object.body.cancel();
        return {
          size: object.size,
          get body(): ReadableStream {
            throw new Error(`body failed for ${key}`);
          },
        } as R2ObjectBody;
      },
    });
  });

  it.each([
    ["an unknown field", (payload: object) => ({ ...payload, internalNote: "SENTINEL" })],
    ["a missing field", (payload: object) => ({ ...payload, progress: undefined })],
    ["an empty object", () => ({})],
  ])("answers 503, never a partial page, for a stored payload with %s", async (_label, change) => {
    await publishRaw(change({ ...version.snapshot, pubVersion: 2 }));
    // Refused by the read itself, not only by the renderer behind it.
    await expect(readPublicJourney(env.DB, link.token, PUBLIC_NOW)).rejects.toThrow();
    await expectUnavailable(pagePath(link.token));
  });

  it("answers 503 when the renderer refuses its input", async () => {
    await setPublicCadence(project.projectId, 31);
    await expectUnavailable(pagePath(link.token));
  });
});
