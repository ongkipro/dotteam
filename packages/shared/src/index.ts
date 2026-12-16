export const PRODUCT_NAME = "DotTeam" as const;

export const API_HEALTH_PATH = "/api/health" as const;

export interface HealthResponse {
  ok: true;
  service: "dotteam";
  runtime: "cloudflare-workers";
}

export function createHealthPayload(): HealthResponse {
  return {
    ok: true,
    service: "dotteam",
    runtime: "cloudflare-workers",
  };
}
