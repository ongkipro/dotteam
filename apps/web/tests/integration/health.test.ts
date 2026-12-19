import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { API_HEALTH_PATH, createHealthPayload } from "../../worker/health";

describe("Worker health endpoint and local bindings", () => {
  it("answers GET /api/health with JSON and private, no-store header", async () => {
    const response = await exports.default.fetch(
      `http://example.com${API_HEALTH_PATH}`,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(createHealthPayload());
  });

  it("returns 404 JSON for unknown /api/* routes", async () => {
    const response = await exports.default.fetch("http://example.com/api/x");

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, error: "NOT_FOUND" });
  });

  it("returns 404 JSON for the bare /api path", async () => {
    const response = await exports.default.fetch("http://example.com/api");

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, error: "NOT_FOUND" });
  });

  it("exposes local D1, R2, and config-defined test bindings without .dev.vars", async () => {
    expect(env.APP_ENV).toBe("test");
    expect(env.DB).toBeDefined();
    expect(env.FILES).toBeDefined();

    const row = await env.DB.prepare("SELECT 1 AS value").first<{
      value: number;
    }>();
    expect(row?.value).toBe(1);

    await env.FILES.put("probe/health.txt", "ok");
    const object = await env.FILES.get("probe/health.txt");
    expect(await object?.text()).toBe("ok");
  });
});
