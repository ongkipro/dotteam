import {
  PAGE_CURSOR_INVALID_MESSAGE,
  PAGE_CURSOR_MAX_LENGTH,
  type Page,
} from "@dotteam/shared/contracts/common";
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  deriveCursorKey,
  signCursor,
  verifyCursor,
  CursorSecretError,
  type CursorPosition,
  type CursorScope,
} from "../../src/lib/api/cursor";
import { readPageRequest } from "../../src/lib/api/page-request";
import { requireSecret } from "../../src/lib/auth/require-secret";
import { apiError, assignRequestId } from "../../worker/api-error";
import type { AuthenticatedPrincipal, WorkerEnv } from "../../worker/auth";
import { expectApiError } from "../helpers/api-envelope";

// TASK-035 signed cursors in `workerd` (WebCrypto HKDF + HMAC), at function
// level and through a Worker list route built from the shared pieces.

const SCOPE: CursorScope = {
  actorId: "user-a",
  resource: "items",
  filters: { group: "alpha" },
  sort: "updated_at:desc,id:desc",
};
const POSITION: CursorPosition = { sortValue: "2026-12-20T08:00:00Z", id: "item-07" };
const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function differentChar(char: string): string {
  return char === "A" ? "B" : "A";
}

describe("cursor signing in workerd", () => {
  it("round-trips a position for the same actor, list and query", async () => {
    const key = await deriveCursorKey(env.BETTER_AUTH_SECRET);
    const cursor = await signCursor(key, SCOPE, POSITION);

    expect(cursor).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(await verifyCursor(key, SCOPE, cursor)).toEqual(POSITION);
    // An absent (`undefined`) filter hashes like an omitted one.
    expect(
      await verifyCursor(key, { ...SCOPE, filters: { group: "alpha", status: undefined } }, cursor),
    ).toEqual(POSITION);
  });

  it("rejects every one-character alteration of the cursor", async () => {
    const key = await deriveCursorKey(env.BETTER_AUTH_SECRET);
    const cursor = await signCursor(key, SCOPE, POSITION);

    for (let index = 0; index < cursor.length; index += 1) {
      const original = cursor.charAt(index);
      const replacement = original === "." ? "A" : differentChar(original);
      const altered = cursor.slice(0, index) + replacement + cursor.slice(index + 1);
      expect(await verifyCursor(key, SCOPE, altered), `position ${index}`).toBeNull();
    }
  });

  it("rejects a cursor whose final character only flips unused bits", async () => {
    const key = await deriveCursorKey(env.BETTER_AUTH_SECRET);
    const cursor = await signCursor(key, SCOPE, POSITION);
    const last = cursor.at(-1) ?? "";
    // The 43rd character of a 32-byte signature carries 4 data bits; the
    // neighbouring alphabet entry differs only in the 2 unused low bits.
    const sibling = BASE64URL_ALPHABET.charAt(BASE64URL_ALPHABET.indexOf(last) ^ 1);

    expect(await verifyCursor(key, SCOPE, cursor.slice(0, -1) + sibling)).toBeNull();
  });

  it.each([
    ["truncated", (cursor: string) => cursor.slice(0, -1)],
    ["without its signature", (cursor: string) => cursor.split(".")[0] ?? ""],
    ["with an extra segment", (cursor: string) => `${cursor}.AAAA`],
    ["padded", (cursor: string) => `${cursor}=`],
    ["empty", () => ""],
  ] as const)("rejects a cursor %s", async (_label, mutate) => {
    const key = await deriveCursorKey(env.BETTER_AUTH_SECRET);
    const cursor = await signCursor(key, SCOPE, POSITION);

    expect(await verifyCursor(key, SCOPE, mutate(cursor))).toBeNull();
  });

  it("rejects a cursor longer than PAGE_CURSOR_MAX_LENGTH before decoding it", async () => {
    const key = await deriveCursorKey(env.BETTER_AUTH_SECRET);
    // Validly signed, so only the length cap can reject it.
    const longPosition: CursorPosition = { sortValue: POSITION.sortValue, id: "i".repeat(900) };
    const longCursor = await signCursor(key, SCOPE, longPosition);
    expect(longCursor.length).toBeGreaterThan(PAGE_CURSOR_MAX_LENGTH);

    expect(await verifyCursor(key, SCOPE, longCursor)).toBeNull();
    expect(await verifyCursor(key, SCOPE, "A".repeat(PAGE_CURSOR_MAX_LENGTH + 1))).toBeNull();
  });

  it.each([
    ["another actor", { ...SCOPE, actorId: "user-b" }],
    ["another resource", { ...SCOPE, resource: "other-items" }],
    ["another filter", { ...SCOPE, filters: { group: "beta" } }],
    ["an added filter", { ...SCOPE, filters: { group: "alpha", status: "open" } }],
    ["another sort", { ...SCOPE, sort: "name:asc,id:asc" }],
  ] as const)("rejects a cursor presented for %s", async (_label, scope) => {
    const key = await deriveCursorKey(env.BETTER_AUTH_SECRET);
    const cursor = await signCursor(key, SCOPE, POSITION);

    expect(await verifyCursor(key, scope, cursor)).toBeNull();
  });

  it("rejects a cursor signed under another secret", async () => {
    const otherKey = await deriveCursorKey(`${env.BETTER_AUTH_SECRET}-rotated`);
    const cursor = await signCursor(otherKey, SCOPE, POSITION);
    const key = await deriveCursorKey(env.BETTER_AUTH_SECRET);

    expect(await verifyCursor(key, SCOPE, cursor)).toBeNull();
  });

  it("does not sign with the raw secret: the HMAC key is HKDF-derived", async () => {
    const key = await deriveCursorKey(env.BETTER_AUTH_SECRET);
    const cursor = await signCursor(key, SCOPE, POSITION);
    const rawKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.BETTER_AUTH_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );

    expect(await verifyCursor(rawKey, SCOPE, cursor)).toBeNull();
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["shorter than 32 characters after trimming", `${" ".repeat(20)}short-secret${" ".repeat(20)}`],
    ["the .dev.vars.example placeholder", "replace-with-local-random-secret-of-32-plus-characters"],
  ] as const)("refuses a %s secret", async (_label, secret) => {
    await expect(deriveCursorKey(secret)).rejects.toBeInstanceOf(CursorSecretError);
  });

  // TASK-056: cursors and Better Auth share `requireSecret`, so a secret is
  // usable for one exactly when it is usable for the other.
  it.each([
    // Tuple order is label, usable, secret so the title never prints the secret.
    ["missing", false, undefined],
    ["31-character", false, "x".repeat(31)],
    [".dev.vars.example placeholder", false, "replace-with-local-random-secret-of-32-plus-characters"],
    ["32 characters after trimming", true, ` ${"x".repeat(32)}\n`],
    ["test", true, env.BETTER_AUTH_SECRET],
  ] as const)("treats the %s secret like requireSecret (usable: %s)", async (_label, usable, secret) => {
    if (usable) {
      expect(requireSecret(secret)).toBe(secret?.trim());
      await expect(deriveCursorKey(secret)).resolves.toBeDefined();
    } else {
      expect(() => requireSecret(secret)).toThrow(/^BETTER_AUTH_SECRET /);
      await expect(deriveCursorKey(secret)).rejects.toBeInstanceOf(CursorSecretError);
    }
  });
});

// A list route assembled from the shared pieces: request ID, envelope and
// `readPageRequest` over 60 synthetic rows ordered by `updatedAt` desc, `id` desc.

interface Item {
  id: string;
  group: "alpha" | "beta";
  updatedAt: string;
}

const ITEMS: readonly Item[] = Array.from({ length: 60 }, (_, index) => ({
  id: `item-${String(index).padStart(2, "0")}`,
  group: index % 2 === 0 ? "alpha" : "beta",
  // Pairs share a timestamp so the `id` tiebreaker matters.
  updatedAt: `2026-12-${String(1 + Math.floor(index / 4)).padStart(2, "0")}T08:00:00Z`,
}));

function compareDescending(left: Item, right: Item): number {
  if (left.updatedAt !== right.updatedAt) {
    return left.updatedAt < right.updatedAt ? 1 : -1;
  }
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

function isAfter(item: Item, after: CursorPosition): boolean {
  const sortValue = String(after.sortValue);
  return item.updatedAt < sortValue || (item.updatedAt === sortValue && item.id < after.id);
}

function listApp(secret: string | undefined): Hono<WorkerEnv> {
  const app = new Hono<WorkerEnv>();
  app.use("/api/*", assignRequestId);
  app.use("/api/v1/*", async (c, next) => {
    c.set("principal", {
      user: { id: c.req.header("X-Test-Actor") ?? "user-a", email: "", name: "" },
      sessionId: "session",
      membership: { status: "active" },
    } as AuthenticatedPrincipal);
    await next();
  });
  app.get("/api/v1/:resource", async (c) => {
    const group = c.req.query("group");
    const page = await readPageRequest(
      secret,
      { limit: c.req.query("limit"), cursor: c.req.query("cursor") },
      {
        actorId: c.get("principal").user.id,
        resource: c.req.param("resource"),
        filters: { group },
        sort: "updated_at:desc,id:desc",
      },
    );
    if (!page.ok) {
      return page.code === "VALIDATION_FAILED"
        ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
        : apiError(c, page.code);
    }
    const { after, fetchLimit } = page.page;
    const rows = ITEMS.filter((item) => group === undefined || item.group === group)
      .toSorted(compareDescending)
      .filter((item) => after === null || isAfter(item, after))
      .slice(0, fetchLimit);
    return c.json(
      await page.page.toPage(rows, (item) => ({ sortValue: item.updatedAt, id: item.id })),
    );
  });
  return app;
}

async function getList(
  app: Hono<WorkerEnv>,
  path: string,
  actor = "user-a",
): Promise<Response> {
  return app.request(`https://dotteam.test${path}`, { headers: { "X-Test-Actor": actor } }, env);
}

async function firstCursor(app: Hono<WorkerEnv>, path: string): Promise<string> {
  const response = await getList(app, path);
  expect(response.status).toBe(200);
  const page = (await response.json()) as Page<Item>;
  expect(page.nextCursor).toEqual(expect.any(String));
  return page.nextCursor ?? "";
}

const CURSOR_FIELD_ERRORS = { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } };

describe("paged list route", () => {
  const app = listApp(env.BETTER_AUTH_SECRET);

  it("pages 60 rows gaplessly and without duplicates, 25 by default", async () => {
    const seen: string[] = [];
    const pageSizes: number[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const response = await getList(app, `/api/v1/items${query}`);
      expect(response.status).toBe(200);
      const page = (await response.json()) as Page<Item>;
      pageSizes.push(page.items.length);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);

    expect(pageSizes).toEqual([25, 25, 10]);
    expect(seen).toEqual(ITEMS.toSorted(compareDescending).map((item) => item.id));
  });

  it("honours an explicit limit up to 100", async () => {
    const response = await getList(app, "/api/v1/items?limit=100");
    const page = (await response.json()) as Page<Item>;

    expect(page.items).toHaveLength(60);
    expect(page.nextCursor).toBeNull();
  });

  it.each(["0", "101", "1000", "-1", "2.5", "abc", "", "010"])(
    "answers 422 for limit=%s",
    async (limit) => {
      const response = await getList(app, `/api/v1/items?limit=${encodeURIComponent(limit)}`);

      await expectApiError(response, 422, "VALIDATION_FAILED", {
        fieldErrors: { limit: ["Limit must be a whole number from 1 to 100."] },
      });
    },
  );

  it("answers 422 for a truncated cursor", async () => {
    const cursor = await firstCursor(app, "/api/v1/items?limit=5");

    const response = await getList(
      app,
      `/api/v1/items?limit=5&cursor=${encodeURIComponent(cursor.slice(0, -4))}`,
    );

    await expectApiError(response, 422, "VALIDATION_FAILED", CURSOR_FIELD_ERRORS);
  });

  it("answers 422 for a one-byte-altered cursor", async () => {
    const cursor = await firstCursor(app, "/api/v1/items?limit=5");
    const middle = Math.floor(cursor.indexOf(".") / 2);
    const altered =
      cursor.slice(0, middle) + differentChar(cursor.charAt(middle)) + cursor.slice(middle + 1);

    const response = await getList(
      app,
      `/api/v1/items?limit=5&cursor=${encodeURIComponent(altered)}`,
    );

    await expectApiError(response, 422, "VALIDATION_FAILED", CURSOR_FIELD_ERRORS);
  });

  it("answers 422 for another actor's cursor", async () => {
    const cursor = await firstCursor(app, "/api/v1/items?limit=5");

    const response = await getList(
      app,
      `/api/v1/items?limit=5&cursor=${encodeURIComponent(cursor)}`,
      "user-b",
    );

    await expectApiError(response, 422, "VALIDATION_FAILED", CURSOR_FIELD_ERRORS);
  });

  it("answers 422 for a cursor from another resource", async () => {
    const cursor = await firstCursor(app, "/api/v1/items?limit=5");

    const response = await getList(
      app,
      `/api/v1/other-items?limit=5&cursor=${encodeURIComponent(cursor)}`,
    );

    await expectApiError(response, 422, "VALIDATION_FAILED", CURSOR_FIELD_ERRORS);
  });

  it("answers 422 for a cursor from another filter", async () => {
    const cursor = await firstCursor(app, "/api/v1/items?limit=5&group=alpha");

    const response = await getList(
      app,
      `/api/v1/items?limit=5&group=beta&cursor=${encodeURIComponent(cursor)}`,
    );

    await expectApiError(response, 422, "VALIDATION_FAILED", CURSOR_FIELD_ERRORS);
  });

  it("answers 422 for an over-long cursor before decoding it", async () => {
    const response = await getList(app, `/api/v1/items?cursor=${"A".repeat(1025)}`);

    await expectApiError(response, 422, "VALIDATION_FAILED", CURSOR_FIELD_ERRORS);
  });

  it.each([
    ["missing", undefined],
    ["placeholder", "replace-with-local-random-secret-of-32-plus-characters"],
  ] as const)("fails closed with 503 when the secret is %s", async (_label, secret) => {
    const response = await getList(listApp(secret), "/api/v1/items");

    await expectApiError(response, 503, "TEMPORARILY_UNAVAILABLE");
  });
});
