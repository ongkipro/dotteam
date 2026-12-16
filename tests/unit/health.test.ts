import { describe, expect, it } from "vitest";
import {
  API_HEALTH_PATH,
  PRODUCT_NAME,
  createHealthPayload,
} from "@dotteam/shared";

describe("@dotteam/shared contracts", () => {
  it("exports product name and health path constants", () => {
    expect(PRODUCT_NAME).toBe("DotTeam");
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
