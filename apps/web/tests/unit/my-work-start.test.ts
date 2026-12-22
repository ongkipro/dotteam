import type { ApiErrorCode } from "@dotteam/shared/contracts/common";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import {
  START_CHANGED_MESSAGE,
  START_FAILED_MESSAGE,
  startFailureMessage,
} from "../../src/app/features/my-work/use-start-task";

// TASK-071 review: a server refusal of Start (the task or its assignment moved
// on) drops the spent key and refreshes My Work; only a missing or failed answer
// keeps the key for a retry of the same request.

function apiError(status: number, code: ApiErrorCode): ApiError {
  return new ApiError({ status, code, message: code, requestId: null });
}

describe("startFailureMessage", () => {
  it.each([
    [409, "VERSION_CONFLICT"],
    [422, "TRANSITION_REJECTED"],
    [404, "NOT_FOUND"],
    [403, "FORBIDDEN"],
    [409, "IDEMPOTENCY_CONFLICT"],
  ] as const)("treats %i %s as a refusal that refreshes My Work", (status, code) => {
    expect(startFailureMessage(apiError(status, code))).toBe(START_CHANGED_MESSAGE);
  });

  it("keeps the retry message for a server failure or a lost answer", () => {
    expect(startFailureMessage(apiError(503, "TEMPORARILY_UNAVAILABLE"))).toBe(START_FAILED_MESSAGE);
    expect(startFailureMessage(new TypeError("Failed to fetch"))).toBe(START_FAILED_MESSAGE);
  });
});
