import {
  MEMBER_OWNED_PROJECTS_MAX,
  changeMemberRoleRequestSchema,
  reinstateMemberRequestSchema,
  removeMemberRequestSchema,
  suspendMemberRequestSchema,
} from "@dotteam/shared/contracts/member-admin";
import { describe, expect, it } from "vitest";

// TASK-051 member administration request contract.

const transfer = (projectId: string) => ({ projectId, ownerUserId: "user-heir", expectedVersion: 1 });

describe("member administration requests", () => {
  it("trims a suspension reason and refuses a blank or overlong one", () => {
    expect(suspendMemberRequestSchema.parse({ reason: "  Lost laptop ", expectedVersion: 2 })).toEqual({
      reason: "Lost laptop",
      expectedVersion: 2,
    });
    expect(suspendMemberRequestSchema.safeParse({ reason: "  ", expectedVersion: 1 }).success).toBe(false);
    expect(suspendMemberRequestSchema.safeParse({ reason: "x".repeat(501), expectedVersion: 1 }).success).toBe(false);
  });

  it("never assigns the owner role and defaults transfers to none", () => {
    expect(changeMemberRoleRequestSchema.safeParse({ role: "owner", expectedVersion: 1 }).success).toBe(false);
    expect(changeMemberRoleRequestSchema.parse({ role: "cto", expectedVersion: 1 })).toEqual({
      role: "cto",
      expectedVersion: 1,
      transfers: [],
    });
  });

  it("refuses a repeated project and more transfers than one command carries", () => {
    expect(
      removeMemberRequestSchema.safeParse({
        reason: "Left",
        expectedVersion: 1,
        transfers: [transfer("p-1"), transfer("p-1")],
      }).success,
    ).toBe(false);
    expect(
      removeMemberRequestSchema.safeParse({
        reason: "Left",
        expectedVersion: 1,
        transfers: Array.from({ length: MEMBER_OWNED_PROJECTS_MAX + 1 }, (_, index) => transfer(`p-${index}`)),
      }).success,
    ).toBe(false);
  });

  it("refuses unknown fields and a non-integer version", () => {
    expect(reinstateMemberRequestSchema.safeParse({ expectedVersion: 1, status: "active" }).success).toBe(false);
    expect(reinstateMemberRequestSchema.safeParse({ expectedVersion: 1.5 }).success).toBe(false);
  });
});
