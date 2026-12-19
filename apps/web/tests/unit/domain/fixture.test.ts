import { describe, expect, it } from "vitest";
import * as fixture from "../../helpers/domain-fixture";

describe("shared synthetic fixture (spec 12)", () => {
  it("includes the required synthetic principals and projects", () => {
    const { fixtureActors, fixtureProjects, fixtureClients, fixtureAgent } = fixture;
    expect(fixtureActors.owner.role).toBe("owner");
    expect(fixtureActors.teamAMember.role).toBe("staff");
    expect(fixtureActors.teamBMember.role).toBe("staff");
    expect(fixtureActors.unrelatedUser.role).toBe("staff");
    // Finance capability is separate from role/membership.
    expect(fixtureActors.financeOperator).toMatchObject({ role: "staff", capabilities: ["finance_operator"] });
    expect(fixtureClients).toHaveLength(2);
    expect(fixtureAgent.scopes).toHaveLength(1);
    expect(fixtureProjects.sharedAB.team_ids).toEqual(["team_a", "team_b"]);
    expect(fixtureProjects.privateB.team_ids).toEqual(["team_b"]);
    expect(fixtureProjects.sharedAB.reporting_mode).toBe("finite");
    expect(fixtureProjects.privateB.reporting_mode).toBe("retainer");
  });

  it("pins every spec 12 fixture number", () => {
    expect(fixture.fixtureBaselineV1Milestones.map((m) => m.weight)).toEqual([20, 30, 50]);
    expect(fixture.fixtureBaselineV1Milestones.map((m) => m.verified_fraction)).toEqual([1, 1, 0]);
    expect(fixture.fixtureV2AddedMilestone.weight).toBe(25);
    expect(fixture.fixtureFinance).toEqual({
      contract_value_idr: 20_000_000,
      receipts_idr: 8_000_000,
      payments_idr: 3_000_000,
      net_cash_idr: 5_000_000,
    });
  });

  it("contains no email addresses, tokens, keys or bank details", () => {
    const serialized = JSON.stringify(fixture);
    expect(serialized).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
    expect(serialized).not.toMatch(/token|secret|password|api[_-]?key|iban|account_number/i);
  });
});
