import { randomBytes } from "node:crypto";
import { expect, request, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { ClientPreviewResponse, ShareLinkView } from "@dotteam/shared/contracts/client-journey";
import { E2E_ORIGIN } from "../../playwright.config";
import { projectApi, readJourney, send } from "./client-editor-fixture";
import { createInvitedMember, OWNER_PERSONA, openPersonaApi, type Persona } from "./helpers/session-personas";
import { addTeamMember, createTeam, directoryRow, shortId, type Viewport } from "./member-admin-fixture";
import { INTERNAL_MARK, type PublicJourneyCast } from "./public-journey-fixture";
import { addDays, wibToday } from "./task-detail-fixture";

// TASK-109 `client-journey-loop-*` fixture: the cast of the Batch 04 exit
// scenario, its private texts, and the only way the scenario reads `/p/*`.
// `PublicReader` opens every public address without a session and keeps each
// answer (status, headers, body) of the run, so the last step can prove that
// no private text is in any of them. A share address is a secret: it lives in
// variables only, `withoutTokens()` cleans every error, and
// `removeShareToken()` cleans the page before a snapshot is written.

export interface JourneyLoopCast extends PublicJourneyCast {
  directorPersona: Persona;
  staffPersona: Persona;
}

/** A fresh team with one Director and one Staff member, both invited for this run. */
export async function createJourneyLoopCast(): Promise<JourneyLoopCast> {
  const directorPersona = await createInvitedMember("director");
  const staffPersona = await createInvitedMember("staff");
  const owner = await openPersonaApi(OWNER_PERSONA);
  const director = await openPersonaApi(directorPersona);
  const staff = await openPersonaApi(staffPersona);
  let team = await createTeam(owner, `${INTERNAL_MARK} team ${shortId()}`);
  const directorId = (await directoryRow(owner, directorPersona.email)).id;
  team = await addTeamMember(owner, team, directorId);
  const staffId = (await directoryRow(owner, staffPersona.email)).id;
  team = await addTeamMember(owner, team, staffId);
  return {
    owner,
    director,
    staff,
    directorId,
    staffId,
    teamId: team.id,
    directorPersona,
    staffPersona,
    dispose: async () => {
      await Promise.all([owner.dispose(), director.dispose(), staff.dispose()]);
    },
  };
}

// ---------------------------------------------------------------------------
// Private texts. Letters, digits and `-` only, so URL, HTML and JSON encoding
// leave them unchanged and one lower-cased substring check finds them.

const run = shortId();
const sentinel = (source: string) => `Private-${run}-${source}`;

/** Texts written into internal records of the finite project; none may reach a client. */
export const PRIVATE_TEXTS = {
  taskTitle: sentinel("task-title"),
  taskDescription: sentinel("task-description"),
  comment: sentinel("comment"),
  blockerImpact: sentinel("blocker-impact"),
  blockerNextAction: sentinel("blocker-next-action"),
  draftHeadline: sentinel("draft-headline"),
  draftDetails: sentinel("draft-details"),
  changeNote: sentinel("change-note"),
} as const;

/** Every text the public side may never contain, by source. */
export function privateTexts(cast: JourneyLoopCast): Record<string, string> {
  const mailbox = (persona: Persona) => persona.email.split("@")[0]!;
  return {
    ...PRIVATE_TEXTS,
    // Project, brief, milestone, task, file, team and link names, and withdrawal reasons.
    internalNames: INTERNAL_MARK,
    directorEmail: mailbox(cast.directorPersona),
    staffEmail: mailbox(cast.staffPersona),
    ownerEmail: OWNER_PERSONA.email,
    memberNames: "Synthetic Member",
  };
}

/** A task with a comment and an open blocker, all holding private texts; returns the task id. */
export async function addPrivateRecords(cast: JourneyLoopCast, projectId: string): Promise<string> {
  const { task } = await send<{ task: { id: string } }>(
    cast.director,
    "post",
    projectApi(projectId, "/tasks"),
    { title: PRIVATE_TEXTS.taskTitle, description: PRIVATE_TEXTS.taskDescription, assigneeUserId: cast.staffId },
    201,
  );
  const taskPath = `/api/v1/tasks/${encodeURIComponent(task.id)}`;
  await send(cast.staff, "post", `${taskPath}/comments`, { body: PRIVATE_TEXTS.comment }, 201);
  await send(
    cast.staff,
    "post",
    `${taskPath}/blockers`,
    { impact: PRIVATE_TEXTS.blockerImpact, nextAction: PRIVATE_TEXTS.blockerNextAction, followUpDate: addDays(wibToday(), 3) },
    201,
  );
  return task.id;
}

/** Private texts no leader read of the project returns: their absence on `/p/*` would prove nothing. */
export async function privateTextsNotStored(cast: JourneyLoopCast, projectId: string, taskId: string): Promise<string[]> {
  const task = `/api/v1/tasks/${encodeURIComponent(taskId)}`;
  const answers: string[] = [];
  for (const path of [
    projectApi(projectId),
    projectApi(projectId, "/milestones"),
    projectApi(projectId, "/blockers"),
    projectApi(projectId, "/client"),
    projectApi(projectId, "/client/deliverable-candidates"),
    task,
    `${task}/comments`,
  ]) {
    const response = await cast.director.get(path);
    expect(response.status(), `leader read ${path}`).toBe(200);
    answers.push(await response.text());
  }
  // Emails are readable by `owner` only.
  for (const persona of [cast.directorPersona, cast.staffPersona]) {
    answers.push((await directoryRow(cast.owner, persona.email)).email);
  }
  answers.push(JSON.stringify(await (await cast.owner.get("/api/v1/me")).json()));
  const stored = answers.join("\n");
  return Object.entries(privateTexts(cast))
    .filter(([, text]) => !stored.includes(text))
    .map(([source]) => source);
}

// ---------------------------------------------------------------------------
// Reads through the member API.

export async function readPreview(api: APIRequestContext, projectId: string): Promise<ClientPreviewResponse> {
  const response = await api.get(projectApi(projectId, "/client/preview"));
  expect(response.status(), "client preview").toBe(200);
  return (await response.json()) as ClientPreviewResponse;
}

export async function readShareLinks(api: APIRequestContext, projectId: string): Promise<ShareLinkView[]> {
  const response = await api.get(projectApi(projectId, "/share-links"));
  expect(response.status(), "share links").toBe(200);
  return ((await response.json()) as { items: ShareLinkView[] }).items;
}

/** Status of each publication, newest first, such as `v2 withdrawn`. */
export async function publicationStates(api: APIRequestContext, projectId: string): Promise<string[]> {
  return (await readJourney(api, projectId)).history.map((entry) => `v${entry.pubVersion} ${entry.status}`);
}

// ---------------------------------------------------------------------------
// The public side.

const SHARE_ADDRESS = /\/p\/[A-Za-z0-9_-]{43}/g;
const SAFE_ADDRESS = "/p/share-token";

/**
 * Runs `action`; an error leaves it without any share address in its message,
 * its stack or the page outline a failed locator assertion carries, which
 * Playwright writes to `test-results/`.
 */
export async function withoutTokens<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof Error) {
      const clean = (text: string) => text.replace(SHARE_ADDRESS, SAFE_ADDRESS);
      error.message = clean(error.message);
      if (error.stack !== undefined) error.stack = clean(error.stack);
      const { matcherResult } = error as { matcherResult?: { ariaSnapshot?: string } };
      if (matcherResult?.ariaSnapshot !== undefined) matcherResult.ariaSnapshot = clean(matcherResult.ariaSnapshot);
    }
    throw error;
  }
}

export interface PublicAnswer {
  readonly kind: "page" | "media" | "brand";
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

function answerKind(url: string): PublicAnswer["kind"] {
  const { pathname } = new URL(url, E2E_ORIGIN);
  if (!pathname.startsWith("/p/")) return "brand";
  return pathname.includes("/assets/") ? "media" : "page";
}

export class PublicReader {
  /** Every answer a client got in this run, from browser pages and direct requests. */
  readonly answers: PublicAnswer[] = [];

  constructor(private readonly browser: Browser) {}

  /** One request without a session. */
  async get(path: string): Promise<PublicAnswer> {
    return withoutTokens(async () => {
      const api = await request.newContext({ baseURL: E2E_ORIGIN });
      try {
        const response = await api.get(path);
        const answer = { kind: answerKind(path), status: response.status(), headers: response.headers(), body: await response.body() };
        this.answers.push(answer);
        return answer;
      } finally {
        await api.dispose();
      }
    });
  }

  /** Opens a servable address in a fresh browser context: `200`, no cookie before or after, images loaded. */
  async open(path: string, viewport: Viewport, inspect: (page: Page) => Promise<void>): Promise<void> {
    await withoutTokens(async () => {
      const context = await this.browser.newContext({ baseURL: E2E_ORIGIN, viewport });
      try {
        const recorded = this.record(context);
        const page = await context.newPage();
        expect(await context.cookies()).toEqual([]);
        const response = await page.goto(path);
        expect(response?.status(), "public page status").toBe(200);
        await loadImages(page);
        await inspect(page);
        await recorded();
        expect(await context.cookies()).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  /** Keeps every answer `context` receives; the returned function waits for their bodies. */
  private record(context: BrowserContext): () => Promise<void> {
    const pending: Promise<PublicAnswer>[] = [];
    context.on("response", (response) => {
      const answer = Promise.all([response.allHeaders(), response.body()]).then(([headers, body]) => ({
        kind: answerKind(response.url()),
        status: response.status(),
        headers,
        body,
      }));
      // Awaited below; without a handler a failed read would end the worker first.
      answer.catch(() => undefined);
      pending.push(answer);
    });
    return async () => {
      this.answers.push(...(await Promise.all(pending)));
    };
  }

  /** The answer for a well-formed token nobody was given: what every denied address must return. */
  async unknownTokenDenial(): Promise<PublicAnswer> {
    return this.get(`/p/${randomBytes(32).toString("base64url")}`);
  }

  /** `path` answers exactly like an unknown token: same status, headers and bytes. */
  async expectDenied(path: string, what: string): Promise<void> {
    const reference = await this.unknownTokenDenial();
    const answer = await this.get(path);
    expect(reference.status).toBe(404);
    expect(answer.status, `${what} status`).toBe(404);
    // Compared as booleans: a diff could print an address.
    expect(answer.body.equals(reference.body), `${what} has the neutral body`).toBe(true);
    expect(stableHeaders(answer), `${what} headers`).toEqual(stableHeaders(reference));
  }

  /** `source in kind status` of every private text in any recorded header or body. */
  leaks(texts: Readonly<Record<string, string>>): string[] {
    const found = new Set<string>();
    for (const { kind, status, headers, body } of this.answers) {
      const haystack = `${Object.entries(headers).flat().join("\n")}\n${body.toString("utf8")}`.toLowerCase();
      for (const [source, text] of Object.entries(texts)) {
        if (haystack.includes(text.toLowerCase())) found.add(`${source} in ${kind} ${status}`);
      }
    }
    return [...found].sort();
  }
}

/** Headers without the ones that differ on every answer. */
function stableHeaders({ headers }: PublicAnswer): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => name !== "x-request-id" && name !== "date"));
}

async function loadImages(page: Page): Promise<void> {
  const images = page.locator("img");
  for (let index = 0; index < (await images.count()); index += 1) {
    await images.nth(index).scrollIntoViewIfNeeded();
  }
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    for (const image of document.images) image.decoding = "sync";
    await Promise.all([...document.images].map((image) => image.decode()));
  });
}

/** Address of the media a public page shows for the deliverable `title` (an image or a PDF). */
export async function mediaPathOf(page: Page, title: string): Promise<string> {
  const card = page.locator("[data-cj-deliverable]").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  const path = await card.evaluate((element) => {
    const media = element.querySelector("img[src], a[href]");
    return media?.getAttribute("src") ?? media?.getAttribute("href") ?? "";
  });
  expect(/^\/p\/[^/]+\/assets\/[^/]+$/.test(path), `${title} has a media address`).toBe(true);
  return path;
}

/**
 * What a reader sees in a journey document, line by line, in the editor's
 * preview frame or on `/p/*`. Left out: the draft banner, the footer note and
 * the card actions, which differ by design (`B04-L1-05`), and clock times.
 */
export function readableJourney(body: Element): string[] {
  const copy = body.cloneNode(true) as Element;
  copy
    .querySelectorAll("[data-cj-draft-banner], .cj-footer-note, .cj-card-action, .cj-card-kind, button, script")
    .forEach((element) => element.remove());
  copy.querySelectorAll("img").forEach((image) => image.replaceWith(`image: ${image.alt}`));
  const lines: string[] = [];
  const walker = copy.ownerDocument.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text !== "") lines.push(text.replace(/\d{1,2} \w{3} \d{4}, \d{2}:\d{2} WIB/g, "<time> WIB"));
  }
  return lines;
}

/**
 * Takes the share token out of an open public page before its snapshot is
 * written: images become `data:` URLs and addresses get a placeholder. The
 * page is of no further use afterwards.
 */
export async function removeShareToken(page: Page): Promise<void> {
  const clean = await page.evaluate((placeholder) => {
    const address = location.pathname;
    for (const image of document.querySelectorAll<HTMLImageElement>("img")) {
      if (!image.getAttribute("src")!.startsWith(address)) continue;
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d")!.drawImage(image, 0, 0);
      image.setAttribute("src", canvas.toDataURL("image/png"));
    }
    for (const link of document.querySelectorAll("a[href]")) {
      link.setAttribute("href", link.getAttribute("href")!.replace(address, placeholder));
    }
    return !document.documentElement.outerHTML.includes(address.replace("/p/", ""));
  }, SAFE_ADDRESS);
  expect(clean, "the snapshot holds no share token").toBe(true);
}
