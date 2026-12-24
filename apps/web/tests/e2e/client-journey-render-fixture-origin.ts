import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, Request } from "@playwright/test";
import {
  CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE,
  CLIENT_JOURNEY_STYLE_CSP_SOURCE,
  renderClientJourneyDocument,
  type ClientJourneyRenderMode,
} from "../../src/lib/client-journey/render";
import {
  FIXTURE_IMAGE_FILES,
  FIXTURE_TOKEN,
  fixtureAssetUrl,
  type ClientJourneyRenderFixture,
} from "./fixtures/client-journey/render-fixtures";

// Routed origin for the TASK-098 renderer fixtures: `page.route` fulfils the
// rendered document at `/p/<token>`, `/brand/*` from `apps/web/public/brand/`
// and the synthetic deliverable images, with the `B04-L1-04` hash CSP, so the
// page has an origin (a relative URL has none under `page.setContent`). A
// loopback server answers the same bytes for `saveUiGateSnapshot`, whose
// `page.request` copies bypass `page.route`.

const BRAND_DIR = fileURLToPath(new URL("../../public/brand/", import.meta.url));
const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/client-journey/", import.meta.url));
const BRAND_FILES = new Set(["dotteam-wordmark.svg", "dotteam-monogram.svg"]);

/** Document path of the fixture page (the `/p/<token>` shape). */
export const FIXTURE_PAGE_PATH = `/p/${FIXTURE_TOKEN}`;

/** The `/p/*` page CSP of `B04-L1-04` with the renderer's exported hash sources. */
export const FIXTURE_PAGE_CSP = [
  "default-src 'none'",
  `style-src ${CLIENT_JOURNEY_STYLE_CSP_SOURCE}`,
  `script-src ${CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE}`,
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

interface FixtureResponse {
  status: number;
  contentType: string;
  body: Buffer;
}

const NOT_FOUND: FixtureResponse = { status: 404, contentType: "text/plain", body: Buffer.from("Not found") };

/** Static bytes of the fixture origin: the brand files and the synthetic deliverable images. */
async function staticResponse(pathname: string): Promise<FixtureResponse> {
  const brand = /^\/brand\/([a-z0-9-]+\.svg)$/.exec(pathname);
  if (brand && BRAND_FILES.has(brand[1]!)) {
    return { status: 200, contentType: "image/svg+xml", body: await readFile(path.join(BRAND_DIR, brand[1]!)) };
  }
  for (const [assetId, file] of Object.entries(FIXTURE_IMAGE_FILES)) {
    if (pathname === fixtureAssetUrl(assetId)) {
      return { status: 200, contentType: "image/svg+xml", body: await readFile(path.join(FIXTURE_DIR, file)) };
    }
  }
  return NOT_FOUND;
}

export interface FixtureOrigin {
  readonly origin: string;
  close(): Promise<void>;
}

/** Starts the loopback server that backs `saveUiGateSnapshot`'s asset copies. */
export async function startFixtureOrigin(): Promise<FixtureOrigin> {
  const server: Server = createServer((request, response) => {
    void staticResponse(new URL(request.url ?? "/", "http://127.0.0.1").pathname).then((answer) => {
      response.writeHead(answer.status, { "Content-Type": answer.contentType });
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

export function renderFixtureDocument(fixture: ClientJourneyRenderFixture, mode: ClientJourneyRenderMode): string {
  return renderClientJourneyDocument(fixture.snapshot, {
    mode,
    assetUrl: fixtureAssetUrl,
    now: fixture.now,
    cadenceDays: fixture.cadenceDays,
  });
}

/** True for a request the fixture page may make: its own document, `/brand/*` and its media paths. */
export function isAllowedFixtureRequest(origin: string, request: Request): boolean {
  const url = new URL(request.url());
  return (
    url.origin === origin &&
    (url.pathname === FIXTURE_PAGE_PATH || url.pathname.startsWith(`${FIXTURE_PAGE_PATH}/assets/`) || url.pathname.startsWith("/brand/"))
  );
}

/** Routes the fixture origin for `page` and opens the rendered document. */
export async function openFixturePage(
  page: Page,
  origin: string,
  fixture: ClientJourneyRenderFixture,
  mode: ClientJourneyRenderMode,
): Promise<void> {
  const document = renderFixtureDocument(fixture, mode);
  await page.unrouteAll();
  await page.route(`${origin}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === FIXTURE_PAGE_PATH) {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        headers: { "Content-Security-Policy": FIXTURE_PAGE_CSP, "Cache-Control": "private, no-store" },
        body: document,
      });
      return;
    }
    const answer = await staticResponse(pathname);
    await route.fulfill({ status: answer.status, contentType: answer.contentType, body: answer.body });
  });
  await page.goto(`${origin}${FIXTURE_PAGE_PATH}`);
}
