import { describe, expect, it } from "vitest";
import {
  SEED_EMPTY_BRIEF_PROJECT_KEY,
  SEED_LONG_NAME_PROJECT_KEY,
  SEED_NEEDS_OWNER_PROJECT_KEY,
  SEED_OWNER,
  SEED_OWNER_APPROVAL_PROJECT_KEY,
  SEED_PERSONAS,
  SEED_PROJECTS,
  SEED_RETAINER_PROJECT_KEY,
  SEED_SUSPENDED_PERSONA_KEY,
  SEED_TEAMS,
  SEED_TWO_TEAM_PROJECT_KEY,
  type SeedProject,
} from "../../src/lib/dev-seed/seed-dataset";

// TASK-041 dataset contract (AC-01, DEC-006): synthetic `example.test`
// identities only and every shape the Batch 01 screens need.

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

function projectByKey(key: string): SeedProject {
  const found = SEED_PROJECTS.find((seedProject) => seedProject.key === key);
  if (found === undefined) {
    throw new Error(`missing seed project ${key}`);
  }
  return found;
}

function persona(key: string) {
  return SEED_PERSONAS.find((candidate) => candidate.key === key);
}

describe("seed dataset", () => {
  it("uses only synthetic example.test addresses", () => {
    for (const email of [SEED_OWNER.email, ...SEED_PERSONAS.map((candidate) => candidate.email)]) {
      expect(email).toMatch(/^[a-z0-9.]+@example\.test$/);
    }
    expect(new Set(SEED_PERSONAS.map((candidate) => candidate.email)).size).toBe(SEED_PERSONAS.length);
  });

  it("has a Delivery Director, an Engineering CTO, Staff in every team and a suspended Ops Director", () => {
    expect(SEED_TEAMS.map((seedTeam) => seedTeam.name)).toEqual(["Delivery", "Engineering", "Ops"]);
    const summary = SEED_PERSONAS.map(({ role, status, teams }) => `${role}:${status}:${teams.join("+")}`);
    expect(summary.toSorted()).toEqual(
      [
        "director:active:delivery",
        "cto:active:engineering",
        "staff:active:delivery",
        "staff:active:engineering",
        "staff:active:ops",
        "director:suspended:ops",
      ].toSorted(),
    );
    expect(persona(SEED_SUSPENDED_PERSONA_KEY)?.status).toBe("suspended");
    expect(SEED_PERSONAS.filter((candidate) => candidate.status === "suspended")).toHaveLength(1);
  });

  it("has at least 30 uniquely named projects with valid idempotency keys", () => {
    expect(SEED_PROJECTS.length).toBeGreaterThanOrEqual(30);
    expect(new Set(SEED_PROJECTS.map((seedProject) => seedProject.name)).size).toBe(SEED_PROJECTS.length);
    expect(new Set(SEED_PROJECTS.map((seedProject) => seedProject.key)).size).toBe(SEED_PROJECTS.length);
    for (const seedProject of SEED_PROJECTS) {
      expect(`seed.project.${seedProject.key}`).toMatch(IDEMPOTENCY_KEY_PATTERN);
      expect(seedProject.name.trim()).toBe(seedProject.name);
      expect(seedProject.name.length).toBeLessThanOrEqual(120);
    }
  });

  it("includes the required edge-case projects", () => {
    expect(projectByKey(SEED_TWO_TEAM_PROJECT_KEY).teams).toHaveLength(2);
    expect(projectByKey(SEED_LONG_NAME_PROJECT_KEY).name).toHaveLength(120);
    expect(projectByKey(SEED_EMPTY_BRIEF_PROJECT_KEY).brief).toBe("");
    expect(projectByKey(SEED_RETAINER_PROJECT_KEY).reportingMode).toBe("retainer");
    expect(projectByKey(SEED_OWNER_APPROVAL_PROJECT_KEY).requiresOwnerApproval).toBe(true);
  });

  it("makes the suspended Director accountable for exactly the needs-owner project", () => {
    const owned = SEED_PROJECTS.filter((seedProject) => seedProject.owner === SEED_SUSPENDED_PERSONA_KEY);
    expect(owned.map((seedProject) => seedProject.key)).toEqual([SEED_NEEDS_OWNER_PROJECT_KEY]);
  });

  it("gives every project an eligible accountable owner at creation (owner, or a leader in a participating team)", () => {
    for (const seedProject of SEED_PROJECTS) {
      if (seedProject.owner === "owner") {
        continue;
      }
      const accountable = persona(seedProject.owner);
      expect(accountable?.role, seedProject.key).not.toBe("staff");
      expect(
        seedProject.teams.some((teamKey) => accountable?.teams.includes(teamKey)),
        seedProject.key,
      ).toBe(true);
    }
  });
});
