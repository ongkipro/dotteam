import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { generateShareLinkToken } from "../../src/lib/client-journey/share-link-token";
import { api, type LeakageFile, type LeakageProject, type LeakageWorld, type PublishedJourney } from "./client-leakage-fixture";
import { planApi } from "./milestone-fixture";
import { requestPublic } from "./public-journey-fixture";

// TASK-106 leak scanner: reads `/p/*` through the real Worker entry and names
// every private source found in a response, in the plain, URL-encoded,
// HTML-escaped or JSON-escaped form. The forbidden set is the private
// sentinels, every internal id, hash and object key now stored in D1 (read
// only to know what must not appear), other share tokens and other
// publications' public asset ids.

export interface PublicAnswer {
  readonly path: string;
  readonly status: number;
  /** Every response header except the per-request `X-Request-Id`. */
  readonly headers: Record<string, string>;
  readonly bytes: Uint8Array;
  /** The body, decoded as UTF-8 (binary bytes become replacement characters around their ASCII text). */
  readonly body: string;
}

export const pagePath = (token: string): string => `/p/${token}`;
export const mediaPath = (token: string, assetId: string): string => `/p/${token}/assets/${assetId}`;

export async function readPublic(path: string, options: Parameters<typeof requestPublic>[1] = {}): Promise<PublicAnswer> {
  const response = await requestPublic(path, options);
  const headers = Object.fromEntries(response.headers);
  expect(headers["x-request-id"], `${path} request id`).toMatch(/^[0-9a-f-]{36}$/);
  delete headers["x-request-id"];
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { path, status: response.status, headers, bytes, body: new TextDecoder().decode(bytes) };
}

/** What `/p/*` answers for a well-formed token nobody was ever given: the reference of every denial. */
export async function readUnknownTokenDenial(): Promise<PublicAnswer> {
  return readPublic(pagePath(generateShareLinkToken()));
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** `text` as a page, header, URL or JSON body could carry it, lower-cased. */
function encodedForms(text: string): string[] {
  const forms = [
    text,
    encodeURI(text),
    encodeURIComponent(text),
    text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character),
    JSON.stringify(text).slice(1, -1),
  ];
  return [...new Set(forms.map((form) => form.toLowerCase()))];
}

export interface ForbiddenText {
  readonly name: string;
  readonly forms: readonly string[];
}

const forbidden = (name: string, text: string): ForbiddenText => ({ name, forms: encodedForms(text) });

/** Columns that hold an id, a hash, a key or a source signature; `public_id` is the client-facing one. */
const INTERNAL_COLUMN = /^(?:id|key|token|.*_id|.*_key|.*_hash|sha256|source_versions_json)$/;

/**
 * Everything no `/p/*` response may contain now: private sentinels, internal
 * ids, hashes and keys of every table, and every share token and public asset
 * id (the caller allows the ones a response is about).
 */
export async function forbiddenTexts(world: LeakageWorld): Promise<ForbiddenText[]> {
  const entries: ForbiddenText[] = [];
  for (const entry of world.texts.values()) {
    if (entry.visibility === "private") {
      entries.push({ name: entry.source, forms: [...new Set([...encodedForms(entry.core), ...encodedForms(entry.text)])] });
    }
  }
  for (const [name, token] of world.tokens) {
    entries.push(forbidden(name, token));
  }
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' ORDER BY name",
  ).all<{ name: string }>();
  const internal = new Map<string, string>();
  for (const { name: table } of tables) {
    const { results } = await env.DB.prepare(`SELECT * FROM "${table}"`).all();
    for (const row of results) {
      for (const [column, value] of Object.entries(row)) {
        if (typeof value === "string" && value.length >= 8 && INTERNAL_COLUMN.test(column)) {
          internal.set(value, `${table}.${column} ${value.slice(0, 60)}`);
        }
      }
    }
  }
  for (const [value, name] of internal) {
    entries.push(forbidden(name, value));
  }
  return entries;
}

/** Internal route families; the only paths a client page may hold are `/p/<token>/assets/*` and `/brand/*`. */
const INTERNAL_URL = /(?:\/|%2f|\\\/|&#x2f;)(?:app|api|files|mcp|\.well-known)(?![a-z0-9])/i;

/** Names of the private sources, tokens, ids and internal URLs in `answer`, body and headers. */
export function leaksIn(answer: PublicAnswer, texts: readonly ForbiddenText[], allowed: readonly string[] = []): string[] {
  const permitted = new Set(allowed.map((text) => text.toLowerCase()));
  const places: [string, string][] = [
    ["body", answer.body.toLowerCase()],
    ["headers", Object.entries(answer.headers).flat().join("\n").toLowerCase()],
  ];
  const found = new Set<string>();
  for (const [place, haystack] of places) {
    for (const { name, forms } of texts) {
      if (forms.some((form) => !permitted.has(form) && haystack.includes(form))) {
        found.add(`${name} in ${place}`);
      }
    }
    if (INTERNAL_URL.test(haystack)) {
      found.add(`internal URL in ${place}`);
    }
  }
  return [...found].sort();
}

/** Sources of the published texts in the body, so a page can be compared with exactly what it may show. */
export function publicSourcesIn(answer: PublicAnswer, world: LeakageWorld): string[] {
  const haystack = answer.body.toLowerCase();
  return [...world.texts.values()]
    .filter((entry) => entry.visibility === "public" && encodedForms(entry.core).some((form) => haystack.includes(form)))
    .map((entry) => entry.source)
    .sort();
}

/** Every `src`, `href` and other same-origin path in the markup, sorted. */
export function pathsIn(page: PublicAnswer): string[] {
  return [...new Set([...page.body.matchAll(/(?<![\w-])(?:src|href|action|srcset|poster|data)\s*=\s*"([^"]*)"/gi)].map((match) => match[1] ?? ""))].sort();
}

/** Headers any `/p/*` response may have; a new one needs a decision, not a silent pass. */
const PUBLIC_HEADER_NAMES = [
  "cache-control",
  "content-disposition",
  "content-length",
  "content-security-policy",
  "content-type",
  "cross-origin-resource-policy",
  "referrer-policy",
  "x-content-type-options",
  "x-frame-options",
  "x-robots-tag",
];

/** The unlisted header contract of every `/p/*` response (`B04-L1-08`). */
export function expectUnlistedHeaders(answer: PublicAnswer): void {
  expect(answer.headers, `${answer.path} headers`).toMatchObject({
    "cache-control": "private, no-store",
    "x-robots-tag": "noindex, noarchive",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  });
  expect(answer.headers["content-security-policy"], `${answer.path} CSP`).toMatch(/default-src 'none'/);
  const unexpected = Object.keys(answer.headers).filter((name) => !PUBLIC_HEADER_NAMES.includes(name));
  expect(unexpected, `${answer.path} unexpected headers`).toEqual([]);
}

/** `answer` is the neutral `404`: the same status, headers and bytes as for a token nobody was given. */
export function expectNeutralDenial(answer: PublicAnswer, reference: PublicAnswer): void {
  expect(answer.status, `${answer.path} status`).toBe(404);
  expect({ status: answer.status, headers: answer.headers, body: answer.body }, `${answer.path} is the neutral denial`).toEqual({
    status: reference.status,
    headers: reference.headers,
    body: reference.body,
  });
}

/** Page and media of `published` under `token` are denied. */
export async function expectLinkDenied(token: string, published: PublishedJourney, reference: PublicAnswer): Promise<void> {
  expectNeutralDenial(await readPublic(pagePath(token)), reference);
  for (const assetId of Object.values(published.assets)) {
    expectNeutralDenial(await readPublic(mediaPath(token, assetId)), reference);
  }
}

/** The page answers 200 and shows the headline of `label`; image and PDF bytes are the published ones. */
export async function expectLinkServes(world: LeakageWorld, project: LeakageProject, token: string, published: PublishedJourney): Promise<PublicAnswer> {
  const page = await readPublic(pagePath(token));
  expect(page.status, `page of ${published.label}`).toBe(200);
  expect(publicSourcesIn(page, world)).toContain(`${project.key} ${published.label}.headline`);
  for (const [assetId, file] of [
    [published.assets.image, published.image],
    [published.assets.pdf, published.pdf],
  ] as const) {
    const media = await readPublic(mediaPath(token, assetId));
    expect(media.status, `media of ${published.label}`).toBe(200);
    expect(media.bytes).toEqual(file.bytes);
  }
  return page;
}

/** API reads that together return every private record text of a seeded project. */
function leaderReads(project: LeakageProject): string[] {
  const root = `/projects/${project.projectId}`;
  const reads = [
    root,
    ...["/baselines", "/milestones", "/health", "/handovers", "/blockers", "/updates", "/client", "/client/preview", "/client/deliverable-candidates", "/share-links"].map(
      (suffix) => `${root}${suffix}`,
    ),
    `/updates/${project.draftUpdateId}`,
    `/updates/${project.postedUpdateId}`,
    `/updates/${project.postedUpdateId}/comments`,
    `/handovers/${project.handoverId}`,
    "/teams",
  ];
  for (const taskId of [project.taskId, project.blockedTaskId]) {
    reads.push(`/tasks/${taskId}`, `/tasks/${taskId}/comments`, `/tasks/${taskId}/activity`);
  }
  return reads;
}

/**
 * Private sources of `project` that no leader read returns (records, and the
 * names and bytes of `files`), so their absence on `/p/*` would prove nothing.
 */
export async function privateSourcesNotReadBack(
  world: LeakageWorld,
  project: LeakageProject,
  files: readonly LeakageFile[],
): Promise<string[]> {
  const answers: string[] = [];
  for (const path of leaderReads(project)) {
    const response = await api(project.leader, "GET", path);
    expect(response.status, `leader read ${path}`).toBe(200);
    answers.push(await response.text());
  }
  for (const { fileId, revisionId } of files) {
    const response = await planApi(project.leader, `/files/${fileId}/revisions/${revisionId}`);
    expect(response.status, `leader download ${revisionId}`).toBe(200);
    answers.push(response.headers.get("Content-Disposition") ?? "", new TextDecoder().decode(await response.arrayBuffer()));
  }
  const stored = answers.join("\n").toLowerCase();
  return [...world.texts.values()]
    .filter((entry) => entry.visibility === "private" && entry.source.startsWith(`${project.key} `))
    .filter((entry) => !stored.includes(entry.core.toLowerCase()))
    .map((entry) => entry.source)
    .sort();
}
