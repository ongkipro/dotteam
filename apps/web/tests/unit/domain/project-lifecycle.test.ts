import { transitionProjectLifecycle, type ProjectLifecycle } from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import { fixtureActors } from "../../helpers/domain-fixture";

const { director, teamAMember } = fixtureActors;

describe("domain project lifecycle (spec 02 §Execution and state)", () => {
  it("Draft → Active requires an accountable owner and a confirmed brief", () => {
    expect(
      transitionProjectLifecycle({ from: "draft", to: "active", actor: director, owner_id: "usr_director", brief_confirmed: true }),
    ).toMatchObject({ ok: true, value: { lifecycle: "active", transition: "start" } });
    expect(transitionProjectLifecycle({ from: "draft", to: "active", actor: director, owner_id: null, brief_confirmed: true })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      transitionProjectLifecycle({ from: "draft", to: "active", actor: director, owner_id: "usr_director", brief_confirmed: false }),
    ).toMatchObject({ ok: false });
  });

  it("Active → On hold requires a reason and a next review date not in the past", () => {
    expect(
      transitionProjectLifecycle({
        from: "active",
        to: "on_hold",
        actor: director,
        reason: "Client paused",
        next_review_date: "2027-01-05",
        today: "2026-12-19",
      }),
    ).toMatchObject({ ok: true, value: { lifecycle: "on_hold", next_review_date: "2027-01-05", reason: "Client paused" } });
    expect(transitionProjectLifecycle({ from: "active", to: "on_hold", actor: director, next_review_date: "2027-01-05" })).toMatchObject({
      ok: false,
    });
    expect(transitionProjectLifecycle({ from: "active", to: "on_hold", actor: director, reason: "x" })).toMatchObject({ ok: false });
    expect(
      transitionProjectLifecycle({ from: "active", to: "on_hold", actor: director, reason: "x", next_review_date: "2026-12-01", today: "2026-12-19" }),
    ).toMatchObject({ ok: false });
  });

  it("On hold → Active resumes; Active → Completed requires accepted deliverables", () => {
    expect(transitionProjectLifecycle({ from: "on_hold", to: "active", actor: director })).toMatchObject({ ok: true });
    expect(transitionProjectLifecycle({ from: "active", to: "completed", actor: director, deliverables_accepted: true })).toMatchObject({
      ok: true,
    });
    expect(transitionProjectLifecycle({ from: "active", to: "completed", actor: director })).toMatchObject({ ok: false });
  });

  it("cancel from Draft, Active or On hold requires a reason", () => {
    for (const from of ["draft", "active", "on_hold"] as const) {
      expect(transitionProjectLifecycle({ from, to: "canceled", actor: director, reason: "Budget withdrawn" })).toMatchObject({ ok: true });
      expect(transitionProjectLifecycle({ from, to: "canceled", actor: director })).toMatchObject({ ok: false });
    }
  });

  it("rejects transitions outside the diagram and from terminal states", () => {
    const rejected: [ProjectLifecycle, ProjectLifecycle][] = [
      ["draft", "completed"],
      ["draft", "on_hold"],
      ["on_hold", "completed"],
      ["completed", "active"],
      ["canceled", "active"],
    ];
    for (const [from, to] of rejected) {
      expect(transitionProjectLifecycle({ from, to, actor: director, reason: "x" })).toMatchObject({
        ok: false,
        error: { code: "TRANSITION_REJECTED" },
      });
    }
  });

  it("Staff cannot change project lifecycle", () => {
    expect(transitionProjectLifecycle({ from: "on_hold", to: "active", actor: teamAMember })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });
});
