import { describe, expect, it } from "vitest";
import { API_HEALTH_PATH, createHealthPayload } from "../../worker/health";

describe("worker health payload", () => {
  it("exposes the health path constant", () => {
    expect(API_HEALTH_PATH).toBe("/api/health");
  });

  it("creates a deterministic health payload", () => {
    expect(createHealthPayload()).toEqual({
      ok: true,
      service: "dotteam",
      runtime: "cloudflare-workers",
    });
  });
});
