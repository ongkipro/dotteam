import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError, apiRequest } from "../../src/app/api/client";
import { sendFailure } from "../../src/app/features/messages/message-draft";

const REQUEST_ID = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";

function jsonResponse(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function stubFetch(response: Response | Error) {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    if (response instanceof Error) {
      throw response;
    }
    return response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  const error: unknown = await promise.then(
    () => {
      throw new Error("expected the request to fail");
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiRequest error mapping", () => {
  it("maps the error envelope to a typed ApiError", async () => {
    stubFetch(
      jsonResponse(
        {
          ok: false,
          error: "VALIDATION_FAILED",
          message: "The request is invalid.",
          requestId: REQUEST_ID,
          fieldErrors: { cursor: ["Cursor is invalid or does not match this list."] },
        },
        422,
        { "X-Request-Id": REQUEST_ID },
      ),
    );

    const error = await caught(apiRequest("/api/v1/items"));

    expect(error.status).toBe(422);
    expect(error.code).toBe("VALIDATION_FAILED");
    expect(error.message).toBe("The request is invalid.");
    expect(error.requestId).toBe(REQUEST_ID);
    expect(error.fieldErrors).toEqual({
      cursor: ["Cursor is invalid or does not match this list."],
    });
    expect(error.reason).toBeNull();
  });

  it("keeps the envelope reason", async () => {
    stubFetch(
      jsonResponse(
        {
          ok: false,
          error: "FORBIDDEN",
          message: "You do not have access to this action.",
          requestId: REQUEST_ID,
          reason: "ORIGIN_MISMATCH",
        },
        403,
      ),
    );

    const error = await caught(apiRequest("/api/v1/files/f1", { method: "DELETE" }));

    expect(error).toMatchObject({ status: 403, code: "FORBIDDEN", reason: "ORIGIN_MISMATCH" });
    expect(error.fieldErrors).toEqual({});
  });

  it("derives the code from the status for a non-envelope body and hides the body", async () => {
    stubFetch(
      jsonResponse({ code: "INVALID_EMAIL_OR_PASSWORD", message: "raw upstream text" }, 401, {
        "X-Request-Id": REQUEST_ID,
      }),
    );

    const error = await caught(apiRequest("/api/auth/sign-in/email", { method: "POST", json: {} }));

    expect(error).toMatchObject({ status: 401, code: "AUTH_REQUIRED", requestId: REQUEST_ID });
    expect(error.message).not.toContain("raw upstream text");
  });

  it("treats an envelope with an unknown key as a non-envelope body", async () => {
    stubFetch(
      jsonResponse(
        {
          ok: false,
          error: "NOT_FOUND",
          message: "The requested resource was not found.",
          requestId: REQUEST_ID,
          sql: "SELECT 1",
        },
        404,
      ),
    );

    const error = await caught(apiRequest("/api/v1/items/x"));

    expect(error).toMatchObject({ status: 404, code: "NOT_FOUND", requestId: null });
  });

  it("carries the seconds of Retry-After, and null for a missing or other value", async () => {
    const limited = { ok: false, error: "RATE_LIMITED", message: "Too many requests.", requestId: REQUEST_ID };
    for (const [headers, seconds] of [
      [{ "Retry-After": "42" }, 42],
      [{}, null],
      [{ "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" }, null],
    ] as const) {
      stubFetch(jsonResponse(limited, 429, headers));
      expect(await caught(apiRequest("/api/v1/items"))).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: seconds });
    }
    stubFetch(jsonResponse("busy", 429, { "Retry-After": "7" }));
    const busy = await caught(apiRequest("/api/v1/items"));
    expect(busy).toMatchObject({ status: 429, code: "RATE_LIMITED", retryAfterSeconds: 7 });
    expect(sendFailure(busy, 1_000)).toEqual({ kind: "wait", until: 8_000 });
  });

  it("maps an unknown status and an unreadable body to TEMPORARILY_UNAVAILABLE", async () => {
    stubFetch(new Response("<html>bad gateway</html>", { status: 502 }));

    const error = await caught(apiRequest("/api/v1/items"));

    expect(error).toMatchObject({ status: 502, code: "TEMPORARILY_UNAVAILABLE", requestId: null });
  });

  it("maps a network failure to status 0 TEMPORARILY_UNAVAILABLE", async () => {
    stubFetch(new TypeError("Failed to fetch"));

    const error = await caught(apiRequest("/api/v1/items"));

    expect(error).toMatchObject({ status: 0, code: "TEMPORARILY_UNAVAILABLE", requestId: null });
  });

  it("rethrows an abort instead of mapping it", async () => {
    const controller = new AbortController();
    controller.abort();
    const abort = new DOMException("aborted", "AbortError");
    stubFetch(abort);

    await expect(apiRequest("/api/v1/items", { signal: controller.signal })).rejects.toBe(abort);
  });
});

describe("apiRequest success and request shape", () => {
  it("sends a same-origin JSON request and validates the body with the schema", async () => {
    const fetchMock = stubFetch(jsonResponse({ ok: true, id: "p1" }, 201));
    const schema = z.object({ ok: z.literal(true), id: z.string() });

    const result = await apiRequest("/api/v1/projects", {
      method: "POST",
      json: { name: "Synthetic" },
      headers: { "Idempotency-Key": "key-1" },
      schema,
    });

    expect(result).toEqual({ ok: true, id: "p1" });
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(input).toBe("/api/v1/projects");
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("same-origin");
    expect(init?.body).toBe(JSON.stringify({ name: "Synthetic" }));
    const headers = new Headers(init?.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Accept")).toBe("application/json");
    expect(headers.get("Idempotency-Key")).toBe("key-1");
  });

  it("turns a success body outside the schema into an ApiError", async () => {
    stubFetch(jsonResponse({ ok: true, id: 7 }, 200, { "X-Request-Id": REQUEST_ID }));

    const error = await caught(
      apiRequest("/api/v1/projects/p1", { schema: z.object({ id: z.string() }) }),
    );

    expect(error).toMatchObject({ status: 200, code: "TEMPORARILY_UNAVAILABLE", requestId: REQUEST_ID });
  });

  it.each([
    "https://evil.example/api/v1/me",
    "//evil.example/api/v1/me",
    "api/v1/me",
    "/\\evil.example",
    "/\t/evil.example/x",
    "/\n/evil.example/x",
    "/\r/evil.example/x",
    "/api/v1/me\u0000",
    "/api/v1/me\u007f",
  ])(
    "refuses the non-same-origin path %j before fetching",
    async (path) => {
      const fetchMock = stubFetch(jsonResponse({ ok: true }, 200));

      await expect(apiRequest(path)).rejects.toBeInstanceOf(TypeError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
