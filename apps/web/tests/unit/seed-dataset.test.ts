import { describe, expect, it } from "vitest";
import {
  SEED_EMPTY_BRIEF_PROJECT_KEY,
  SEED_KPI_RETAINER_PROJECT_KEY,
  SEED_LATEST_DRAFT_PROJECT_KEY,
  SEED_LONG_NAME_PROJECT_KEY,
  SEED_NEEDS_OWNER_PROJECT_KEY,
  SEED_OWNER,
  SEED_OWNER_APPROVAL_PROJECT_KEY,
  SEED_PERSONAS,
  SEED_PROJECTS,
  SEED_OFF_TRACK_PROJECT_KEY,
  SEED_ON_HOLD_PROJECT_KEY,
  SEED_OVERRIDE_PROJECT_KEY,
  SEED_RETAINER_PROJECT_KEY,
  SEED_SHARED_LAUNCH_PROJECT_KEY,
  SEED_SHARED_REVISED_PROJECT_KEY,
  SEED_STRATEGIC_PROJECT_KEY,
  SEED_SUSPENDED_PERSONA_KEY,
  SEED_TEAMS,
  SEED_TWO_TEAM_PROJECT_KEY,
  type SeedProject,
} from "../../src/lib/dev-seed/seed-dataset";

// TASK-041 dataset contract (AC-01, DEC-006): synthetic `example.test`
// identities only and every shape the Batch 01 screens need; TASK-085 adds
// the Design team and the coordination projects without touching them.

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const COORDINATION_PROJECT_KEYS = [
  SEED_SHARED_LAUNCH_PROJECT_KEY,
  SEED_SHARED_REVISED_PROJECT_KEY,
  SEED_STRATEGIC_PROJECT_KEY,
  SEED_OFF_TRACK_PROJECT_KEY,
  SEED_OVERRIDE_PROJECT_KEY,
  SEED_ON_HOLD_PROJECT_KEY,
  SEED_KPI_RETAINER_PROJECT_KEY,
  SEED_LATEST_DRAFT_PROJECT_KEY,
];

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

  it("has a Delivery Director, Engineering and Design CTOs, Staff in every team and a suspended Ops Director", () => {
    expect(SEED_TEAMS.map((seedTeam) => seedTeam.name)).toEqual(["Delivery", "Engineering", "Ops", "Design"]);
    const summary = SEED_PERSONAS.map(({ role, status, teams }) => `${role}:${status}:${teams.join("+")}`);
    expect(summary.toSorted()).toEqual(
      [
        "director:active:delivery",
        "cto:active:engineering",
        "staff:active:delivery",
        "staff:active:engineering",
        "staff:active:ops",
        "director:suspended:ops",
        "cto:active:design",
        "staff:active:design",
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

  it("keeps every Batch 01 project and the Engineering and Ops projects off the Design team (TASK-085)", () => {
    const coordination = new Set(COORDINATION_PROJECT_KEYS);
    for (const seedProject of SEED_PROJECTS) {
      const isCoordination = coordination.has(seedProject.key);
      expect(seedProject.teams.includes("design"), seedProject.key).toBe(isCoordination);
      if (isCoordination) {
        expect(seedProject.teams.every((key) => key === "delivery" || key === "design"), seedProject.key).toBe(true);
      }
    }
    // The dedicated `draft` project is the last project the seed creates.
    expect(SEED_PROJECTS.at(-1)?.key).toBe(SEED_LATEST_DRAFT_PROJECT_KEY);
    expect(projectByKey(SEED_STRATEGIC_PROJECT_KEY).requiresOwnerApproval).toBe(true);
    expect(projectByKey(SEED_STRATEGIC_PROJECT_KEY).teams).toEqual(["delivery", "design"]);
    expect(projectByKey(SEED_KPI_RETAINER_PROJECT_KEY).reportingMode).toBe("retainer");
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
