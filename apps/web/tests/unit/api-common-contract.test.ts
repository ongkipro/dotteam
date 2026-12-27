import {
  API_ERROR_CODES,
  API_ERROR_STATUS,
  PAGE_LIMIT_DEFAULT,
  apiErrorBodySchema,
  normalizeName,
  pageQuerySchema,
  pageSchema,
} from "@dotteam/shared/contracts/common";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const ENVELOPE = {
  ok: false,
  error: "NOT_FOUND",
  message: "The requested resource was not found.",
  requestId: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
} as const;

describe("API error codes", () => {
  it("send each docs/spec/07 code with its status", () => {
    expect(API_ERROR_STATUS).toEqual({
      AUTH_REQUIRED: 401,
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      VERSION_CONFLICT: 409,
      IDEMPOTENCY_CONFLICT: 409,
      PAYLOAD_TOO_LARGE: 413,
      VALIDATION_FAILED: 422,
      TRANSITION_REJECTED: 422,
      RATE_LIMITED: 429,
      TEMPORARILY_UNAVAILABLE: 503,
    });
    expect(Object.keys(API_ERROR_STATUS)).toEqual([...API_ERROR_CODES]);
  });
});

describe("apiErrorBodySchema", () => {
  it("accepts the envelope with optional fieldErrors and reason", () => {
    expect(apiErrorBodySchema.parse(ENVELOPE)).toEqual(ENVELOPE);
    const full = { ...ENVELOPE, fieldErrors: { name: ["Required."] }, reason: "ORIGIN_MISMATCH" };
    expect(apiErrorBodySchema.parse(full)).toEqual(full);
  });

  it.each([
    ["an extra key", { ...ENVELOPE, detail: "SELECT * FROM member" }],
    ["an unknown code", { ...ENVELOPE, error: "INTERNAL" }],
    ["a missing request ID", { ...ENVELOPE, requestId: undefined }],
    ["an empty field error list", { ...ENVELOPE, fieldErrors: { name: [] } }],
    ["an empty field name", { ...ENVELOPE, fieldErrors: { "": ["Required."] } }],
    ["an empty field error message", { ...ENVELOPE, fieldErrors: { name: [""] } }],
    ["ok: true", { ...ENVELOPE, ok: true }],
  ])("rejects %s", (_label, body) => {
    expect(apiErrorBodySchema.safeParse(body).success).toBe(false);
  });
});

describe("pageQuerySchema", () => {
  it("defaults the limit to 25 and leaves the cursor absent", () => {
    expect(pageQuerySchema.parse({})).toEqual({ limit: PAGE_LIMIT_DEFAULT });
  });

  it.each([
    ["1", 1],
    ["25", 25],
    ["100", 100],
  ])("accepts limit=%s", (limit, expected) => {
    expect(pageQuerySchema.parse({ limit }).limit).toBe(expected);
  });

  it.each(["0", "101", "999", "1000", "-5", "1.5", "1e2", " 5", "05", "abc", ""])(
    "rejects limit=%j with one limit field error",
    (limit) => {
      const result = pageQuerySchema.safeParse({ limit });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(z.flattenError(result.error).fieldErrors).toEqual({
          limit: ["Limit must be a whole number from 1 to 100."],
        });
      }
    },
  );

  it("rejects an empty or over-long cursor", () => {
    expect(pageQuerySchema.safeParse({ cursor: "" }).success).toBe(false);
    expect(pageQuerySchema.safeParse({ cursor: "a".repeat(1025) }).success).toBe(false);
    expect(pageQuerySchema.parse({ cursor: "a".repeat(1024) }).cursor).toHaveLength(1024);
  });
});

describe("pageSchema", () => {
  it("parses a page of items with a nullable nextCursor", () => {
    const schema = pageSchema(z.object({ id: z.string() }));

    expect(schema.parse({ ok: true, items: [{ id: "a" }], nextCursor: null })).toEqual({
      ok: true,
      items: [{ id: "a" }],
      nextCursor: null,
    });
    expect(schema.safeParse({ ok: true, items: [{ id: 1 }], nextCursor: null }).success).toBe(
      false,
    );
  });

  it.each([
    ["a total", { total: 10 }],
    ["a count", { count: 1 }],
  ])("rejects a page carrying %s", (_label, extra) => {
    const schema = pageSchema(z.object({ id: z.string() }));

    expect(
      schema.safeParse({ ok: true, items: [{ id: "a" }], nextCursor: null, ...extra }).success,
    ).toBe(false);
  });
});

describe("normalizeName", () => {
  it.each([
    ["  Alpha   Team  ", "alpha team"],
    ["Alpha\tTeam\nOne", "alpha team one"],
    ["ＡＬＰＨＡ　Ｔｅａｍ", "alpha team"],
    ["Ⅻ Studio", "xii studio"],
    ["café", "café"],
    ["Cafe\u0301", "café"],
    ["PROJECT", "project"],
    ["", ""],
  ])("normalizes %j to %j", (input, expected) => {
    expect(normalizeName(input)).toBe(expected);
  });

  it("is idempotent", () => {
    const once = normalizeName("  Ｍｉｘｅｄ\u00a0Case   Name ");
    expect(normalizeName(once)).toBe(once);
  });
});
