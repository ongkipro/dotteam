import {
  acknowledgeAssetReturn,
  approveProcurement,
  assignAsset,
  assignSubscriptionSeats,
  cancelProcurement,
  changePhysicalState,
  computeRenewalAlerts,
  orderProcurement,
  receiveProcurement,
  recordAssetReturn,
  validateVaultPointerOnly,
  type PhysicalAsset,
  type Procurement,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import { fixtureActors, fixtureAsset } from "../../helpers/domain-fixture";

const { owner, director, cto, teamAMember, teamBMember } = fixtureActors;

const available: PhysicalAsset = {
  id: fixtureAsset.id,
  physical_state: "active",
  custody_state: "available",
  custodian_id: null,
  pending_return: null,
  history: [],
};

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("domain.assets non-overlapping custody (DEC-026, spec 12 asset fixture)", () => {
  it("one active custodian, acknowledged return, then reassignment", () => {
    const assigned = unwrap(assignAsset(director, available, fixtureAsset.first_custodian_id, "2026-12-01T02:00:00Z"));
    expect(assigned).toMatchObject({ custody_state: "assigned", custodian_id: fixtureAsset.first_custodian_id });

    // Overlapping assignment is rejected.
    expect(assignAsset(director, assigned, fixtureAsset.next_custodian_id, "2026-12-02T02:00:00Z")).toMatchObject({
      ok: false,
      error: { code: "TRANSITION_REJECTED" },
    });

    // Return without inspection is rejected; with inspection custody stays Assigned until Acknowledge.
    expect(recordAssetReturn(teamAMember, assigned, { condition: " ", at: "2026-12-10T02:00:00Z" })).toMatchObject({ ok: false });
    const returned = unwrap(recordAssetReturn(teamAMember, assigned, { condition: "Good; minor scratch on lid", at: "2026-12-10T02:00:00Z" }));
    expect(returned.custody_state).toBe("assigned");
    expect(assignAsset(director, returned, fixtureAsset.next_custodian_id, "2026-12-10T03:00:00Z")).toMatchObject({ ok: false });

    const acknowledged = unwrap(acknowledgeAssetReturn(cto, returned, "2026-12-10T04:00:00Z"));
    expect(acknowledged).toMatchObject({ custody_state: "available", custodian_id: null, pending_return: null });

    const reassigned = unwrap(assignAsset(director, acknowledged, fixtureAsset.next_custodian_id, "2026-12-11T02:00:00Z"));
    expect(reassigned.custodian_id).toBe(fixtureAsset.next_custodian_id);
    expect(reassigned.history.map((e) => e.kind)).toEqual(["assigned", "returned", "return_acknowledged", "assigned"]);
  });

  it("Staff cannot assign; custodians cannot acknowledge their own return; others cannot return it", () => {
    expect(assignAsset(teamAMember, available, teamAMember.id, "2026-12-01T02:00:00Z")).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    const assigned = unwrap(assignAsset(owner, available, director.id, "2026-12-01T02:00:00Z"));
    expect(recordAssetReturn(teamBMember, assigned, { condition: "ok", at: "2026-12-02T02:00:00Z" })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    const returned = unwrap(recordAssetReturn(director, assigned, { condition: "ok", at: "2026-12-02T02:00:00Z" }));
    expect(acknowledgeAssetReturn(director, returned, "2026-12-02T03:00:00Z")).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(acknowledgeAssetReturn(teamBMember, returned, "2026-12-02T03:00:00Z")).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(acknowledgeAssetReturn(owner, returned, "2026-12-02T03:00:00Z")).toMatchObject({ ok: true });
  });

  it("keeps physical_state separate from custody_state and preserves history after Retired", () => {
    const assigned = unwrap(assignAsset(director, available, teamAMember.id, "2026-12-01T02:00:00Z"));
    expect(changePhysicalState(director, assigned, "retired", "2026-12-02T02:00:00Z")).toMatchObject({ ok: false });
    const inMaintenance = unwrap(changePhysicalState(director, assigned, "maintenance", "2026-12-02T02:00:00Z"));
    expect(inMaintenance).toMatchObject({ physical_state: "maintenance", custody_state: "assigned" });
    const returned = unwrap(recordAssetReturn(teamAMember, inMaintenance, { condition: "Battery swollen", at: "2026-12-03T02:00:00Z" }));
    const back = unwrap(acknowledgeAssetReturn(director, returned, "2026-12-03T03:00:00Z"));
    expect(assignAsset(director, back, teamBMember.id, "2026-12-03T04:00:00Z")).toMatchObject({ ok: false });
    const retired = unwrap(changePhysicalState(owner, back, "retired", "2026-12-04T02:00:00Z"));
    expect(retired.history).toHaveLength(5);
    expect(retired.history[2]).toMatchObject({ kind: "returned", condition: "Battery swollen" });
    expect(changePhysicalState(owner, retired, "active", "2026-12-05T02:00:00Z")).toMatchObject({ ok: false });
  });
});

describe("digital subscriptions (DEC-026)", () => {
  it("enforces used_seats <= seat_capacity", () => {
    expect(assignSubscriptionSeats({ used_seats: 4, seat_capacity: 5 })).toMatchObject({ ok: true, value: { used_seats: 5 } });
    expect(assignSubscriptionSeats({ used_seats: 5, seat_capacity: 5 })).toMatchObject({ ok: false, error: { code: "TRANSITION_REJECTED" } });
    expect(assignSubscriptionSeats({ used_seats: 3, seat_capacity: 5 }, 3)).toMatchObject({ ok: false });
    expect(assignSubscriptionSeats({ used_seats: 3, seat_capacity: 5 }, 0)).toMatchObject({ ok: false });
  });

  it("vault_pointer_only rejects passwords, API keys, tokens and recovery codes", () => {
    const clean = {
      name: "Synthetic Design Suite",
      account_owner: "usr_cto",
      account_email_ref: "ops mailbox (synthetic)",
      vault_ref: "vault://synthetic/design-suite",
      footprint: "global",
    };
    expect(validateVaultPointerOnly(clean)).toMatchObject({ ok: true });
    for (const field of ["password", "adminPassword", "api_key", "apiKey", "access_token", "recovery_codes", "client_secret", "private_key", "otp"]) {
      expect(validateVaultPointerOnly({ ...clean, [field]: "x" })).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    expect(validateVaultPointerOnly({ ...clean, metadata: { login: { passphrase: "x" } } })).toMatchObject({ ok: false });
  });

  it("vault_pointer_only also rejects plural secret field names (review R3 finding 1)", () => {
    const clean = { name: "Synthetic Hosting", vault_ref: "vault://synthetic/hosting" };
    for (const field of [
      "api_keys",
      "apiKeys",
      "apikeys",
      "private_keys",
      "privateKeys",
      "access_keys",
      "accessKeys",
      "secret_keys",
      "secretKeys",
      "recovery_codes",
      "recoveryCodes",
      "passwords",
      "tokens",
    ]) {
      expect(validateVaultPointerOnly({ ...clean, [field]: ["x"] })).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    expect(validateVaultPointerOnly({ ...clean, nested: [{ apiKeys: ["x"] }] })).toMatchObject({ ok: false });
    // Non-secret plurals and lone `keys`/`codes` stay allowed.
    for (const field of ["keys", "codes", "region_codes"]) {
      expect(validateVaultPointerOnly({ ...clean, [field]: 1 })).toMatchObject({ ok: true });
    }
  });

  it("emits H-30 and H-7 WIB Inbox alerts only, never ledger entries, regardless of auto_renew", () => {
    const sub = { id: "sub_1", renewal_date: "2027-01-31", auto_renew: true };
    expect(computeRenewalAlerts(sub, "2026-12-31")).toEqual([]);
    const h30 = computeRenewalAlerts(sub, "2027-01-01");
    expect(h30).toEqual([
      {
        kind: "inbox_renewal_alert",
        code: "H-30",
        subscription_id: "sub_1",
        renewal_date: "2027-01-31",
        trigger_date: "2027-01-01",
        dedup_key: "sub_1:2027-01-31:H-30",
      },
    ]);
    expect(computeRenewalAlerts(sub, "2027-01-24").map((a) => a.code)).toEqual(["H-30", "H-7"]);
    expect(computeRenewalAlerts({ ...sub, auto_renew: false }, "2027-01-24")).toEqual(computeRenewalAlerts(sub, "2027-01-24"));
    expect(computeRenewalAlerts(sub, "2027-02-01")).toEqual([]);
    expect(computeRenewalAlerts(sub, "2027-01-24").every((a) => a.kind === "inbox_renewal_alert")).toBe(true);
  });
});

describe("procurement Requested → Approved → Ordered → Received / Canceled (DEC-026)", () => {
  const requested = (requiresOwnerApproval: boolean): Procurement => ({ id: "proc_1", status: "requested", requiresOwnerApproval, asset_id: null });

  it("Staff cannot approve; strategic requests are owner-only", () => {
    expect(approveProcurement(teamAMember, requested(false))).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(approveProcurement(director, requested(false))).toMatchObject({ ok: true, value: { status: "approved" } });
    for (const actor of [director, cto]) {
      expect(approveProcurement(actor, requested(true))).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    expect(approveProcurement(owner, requested(true))).toMatchObject({ ok: true });
  });

  it("Received creates or links exactly one asset; retries return the same asset", () => {
    const approved = unwrap(approveProcurement(director, requested(false)));
    expect(receiveProcurement(director, approved, { new_asset_id: "ast_new" })).toMatchObject({ ok: false });
    const ordered = unwrap(orderProcurement(director, approved));
    const received = unwrap(receiveProcurement(director, ordered, { new_asset_id: "ast_new" }));
    expect(received).toMatchObject({ asset_id: "ast_new", asset_created: true, procurement: { status: "received", asset_id: "ast_new" } });
    const retry = unwrap(receiveProcurement(director, received.procurement, { new_asset_id: "ast_duplicate" }));
    expect(retry).toMatchObject({ asset_id: "ast_new", asset_created: false });
    const linked = unwrap(receiveProcurement(director, ordered, { link_asset_id: "ast_existing" }));
    expect(linked).toMatchObject({ asset_id: "ast_existing", asset_created: false });
  });

  it("cancel needs a reason and is impossible after Received", () => {
    const approved = unwrap(approveProcurement(director, requested(false)));
    expect(cancelProcurement(director, approved, "")).toMatchObject({ ok: false });
    expect(cancelProcurement(director, approved, "Supplier out of stock")).toMatchObject({ ok: true, value: { status: "canceled" } });
    const received = unwrap(receiveProcurement(director, unwrap(orderProcurement(director, approved)), { new_asset_id: "a" }));
    expect(cancelProcurement(director, received.procurement, "late")).toMatchObject({ ok: false });
    expect(cancelProcurement(teamAMember, approved, "x")).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  });
});
