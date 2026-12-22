import {
  allowedHandoverActions,
  handoverCustodyTeamId,
  isHandoverEscalationDue,
  transitionHandover,
  type HandoverAction,
  type HandoverActor,
  type HandoverStatus,
  type HandoverSubject,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";

// TASK-078 `B03-L2-08`: custody stays with the sending team until
// `Acknowledge`; offer/cancel belong to sending leaders, acknowledge, request
// changes and close to receiving leaders; the owner leads every team.

const SENDING = "team-delivery";
const RECEIVING = "team-design";

function actor(id: string, role: HandoverActor["role"], teamIds: string[]): HandoverActor {
  return { id, role, capabilities: [], team_ids: teamIds };
}

const owner = actor("user-owner", "owner", []);
const sendingDirector = actor("user-send-dir", "director", [SENDING]);
const receivingCto = actor("user-recv-cto", "cto", [RECEIVING]);
const receivingStaff = actor("user-recv-staff", "staff", [RECEIVING]);
const sendingStaffCreator = actor("user-send-staff", "staff", [SENDING]);

function handover(status: HandoverStatus): HandoverSubject {
  return {
    status,
    sending_team_id: SENDING,
    receiving_team_id: RECEIVING,
    created_by_user_id: sendingStaffCreator.id,
  };
}

function step(status: HandoverStatus, action: HandoverAction, by: HandoverActor, reason?: string) {
  return transitionHandover({ handover: handover(status), action, actor: by, reason });
}

describe("transitionHandover", () => {
  it("walks draft → offered → changes_requested → offered → acknowledged → closed, moving custody only on acknowledge", () => {
    const walk: [HandoverStatus, HandoverAction, HandoverActor, string | undefined, HandoverStatus, string][] = [
      ["draft", "offer", sendingDirector, undefined, "offered", SENDING],
      ["offered", "request_changes", receivingCto, "Missing hand-off notes", "changes_requested", SENDING],
      ["changes_requested", "offer", sendingDirector, undefined, "offered", SENDING],
      ["offered", "acknowledge", receivingCto, undefined, "acknowledged", RECEIVING],
      ["acknowledged", "close", receivingCto, undefined, "closed", RECEIVING],
    ];
    for (const [from, action, by, reason, to, custody] of walk) {
      const result = step(from, action, by, reason);
      expect(result).toEqual({
        ok: true,
        value: { status: to, custody_team_id: custody, action, reason: reason ?? null },
      });
    }
  });

  it("refuses a sending leader acknowledging, receiving Staff acting and a receiving leader offering", () => {
    expect(step("offered", "acknowledge", sendingDirector).ok).toBe(false);
    expect(step("offered", "acknowledge", sendingDirector)).toMatchObject({ error: { code: "FORBIDDEN" } });
    for (const action of ["acknowledge", "request_changes"] as const) {
      expect(step("offered", action, receivingStaff, "reason")).toMatchObject({ error: { code: "FORBIDDEN" } });
    }
    expect(step("draft", "offer", receivingCto)).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(step("acknowledged", "close", sendingDirector)).toMatchObject({ error: { code: "FORBIDDEN" } });
  });

  it("lets the owner act for either team", () => {
    expect(step("draft", "offer", owner).ok).toBe(true);
    expect(step("offered", "acknowledge", owner).ok).toBe(true);
    expect(step("acknowledged", "close", owner).ok).toBe(true);
  });

  it("requires a reason to request changes", () => {
    expect(step("offered", "request_changes", receivingCto)).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
    expect(step("offered", "request_changes", receivingCto, "   ")).toMatchObject({
      error: { code: "VALIDATION_FAILED" },
    });
  });

  it("rejects an action from a status it cannot start from", () => {
    expect(step("acknowledged", "cancel", owner)).toMatchObject({ error: { code: "TRANSITION_REJECTED" } });
    expect(step("draft", "acknowledge", receivingCto)).toMatchObject({ error: { code: "TRANSITION_REJECTED" } });
    expect(step("closed", "offer", owner)).toMatchObject({ error: { code: "TRANSITION_REJECTED" } });
    expect(step("canceled", "offer", owner)).toMatchObject({ error: { code: "TRANSITION_REJECTED" } });
  });

  it("lets the creator cancel only a draft; a sending leader cancels before acknowledge", () => {
    expect(step("draft", "cancel", sendingStaffCreator)).toMatchObject({
      ok: true,
      value: { status: "canceled", custody_team_id: SENDING },
    });
    expect(step("offered", "cancel", sendingStaffCreator)).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(step("offered", "cancel", sendingDirector).ok).toBe(true);
    expect(step("changes_requested", "cancel", sendingDirector).ok).toBe(true);
    expect(step("offered", "cancel", receivingCto)).toMatchObject({ error: { code: "FORBIDDEN" } });
  });

  it("never lets a Director or CTO outside the team act for it", () => {
    const otherDirector = actor("user-other", "director", ["team-ops"]);
    for (const action of ["offer", "request_changes", "acknowledge", "close", "cancel"] as const) {
      const from: HandoverStatus = action === "close" ? "acknowledged" : action === "offer" ? "draft" : "offered";
      expect(step(from, action, otherDirector, "reason")).toMatchObject({ error: { code: "FORBIDDEN" } });
    }
  });
});

describe("handoverCustodyTeamId", () => {
  it("is the sending team until acknowledged", () => {
    const teams = { sending_team_id: SENDING, receiving_team_id: RECEIVING };
    expect(
      (["draft", "offered", "changes_requested", "canceled"] as const).map((status) =>
        handoverCustodyTeamId(status, teams),
      ),
    ).toEqual([SENDING, SENDING, SENDING, SENDING]);
    expect(handoverCustodyTeamId("acknowledged", teams)).toBe(RECEIVING);
    expect(handoverCustodyTeamId("closed", teams)).toBe(RECEIVING);
  });
});

describe("allowedHandoverActions", () => {
  it("matches transitionHandover per role and status", () => {
    expect(allowedHandoverActions(receivingCto, handover("offered"))).toEqual({
      offer: false,
      request_changes: true,
      acknowledge: true,
      close: false,
      cancel: false,
    });
    expect(allowedHandoverActions(sendingDirector, handover("offered"))).toEqual({
      offer: false,
      request_changes: false,
      acknowledge: false,
      close: false,
      cancel: true,
    });
    expect(allowedHandoverActions(sendingStaffCreator, handover("draft"))).toEqual({
      offer: false,
      request_changes: false,
      acknowledge: false,
      close: false,
      cancel: true,
    });
    expect(Object.values(allowedHandoverActions(owner, handover("closed")))).toEqual([false, false, false, false, false]);
  });
});

describe("isHandoverEscalationDue (24 working hours, `B03-L2-09`)", () => {
  // 2026-12-18 is a Friday; 16:00 WIB = 09:00Z.
  it("escalates Fri 16:00 → Wed 16:01 WIB but not at exactly 24 hours", () => {
    expect(isHandoverEscalationDue("2026-12-18T09:00:00Z", "2026-12-23T09:01:00Z")).toBe(true);
    expect(isHandoverEscalationDue("2026-12-18T09:00:00Z", "2026-12-23T09:00:00Z")).toBe(false);
  });
});
