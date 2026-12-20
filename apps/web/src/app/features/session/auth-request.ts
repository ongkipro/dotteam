import { apiRequest, ApiError } from "../../api/client";

// Browser calls to the Worker `/api/auth/*` handler (`auth.handler(request)`,
// DEC-029), through the TASK-035 same-origin client. The pages never read a
// Better Auth body: success bodies are discarded (sign-in returns a session
// token there) and failures collapse into outcomes the pages show neutrally.

export const AUTH_PATHS = {
  signIn: "/api/auth/sign-in/email",
  signOut: "/api/auth/sign-out",
  resetPassword: "/api/auth/reset-password",
  acceptInvitation: "/api/auth/invitation/accept",
} as const;

export type AuthPath = (typeof AUTH_PATHS)[keyof typeof AUTH_PATHS];

/**
 * - `rejected`: any other `4xx` (wrong credentials, inactive member, invalid
 *   or used token); one neutral message, never the reason.
 * - `rate-limited`: `429` from the Better Auth rate limiter.
 * - `unavailable`: network failure or `5xx`; nothing was decided.
 */
export type AuthOutcome = "ok" | "rejected" | "rate-limited" | "unavailable";

export function authOutcomeOf(error: unknown): Exclude<AuthOutcome, "ok"> {
  if (!(error instanceof ApiError)) {
    return "unavailable";
  }
  if (error.status === 429) {
    return "rate-limited";
  }
  if (error.status >= 400 && error.status < 500) {
    return "rejected";
  }
  return "unavailable";
}

/** POSTs a JSON body to a Better Auth route; the response body is not returned. */
export async function postAuth(path: AuthPath, body: Record<string, string>): Promise<AuthOutcome> {
  try {
    await apiRequest(path, { method: "POST", json: body });
    return "ok";
  } catch (error) {
    return authOutcomeOf(error);
  }
}
