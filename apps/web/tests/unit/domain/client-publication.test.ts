import {
  AWAITING_UPDATE_LABEL,
  AWAITING_UPDATE_LABEL_ID,
  applyArchiveShareLinkDisposition,
  authorizeSnapshotPublication,
  canonicalJson,
  computePublicationFreshness,
  contentHash,
  contentHashInput,
  isShareLinkActive,
  sha256Hex,
  type ShareLink,
} from "@dotteam/shared";
import type { ClientSnapshot } from "@dotteam/shared/contracts/client-journey";
import { describe, expect, it } from "vitest";
import { fixtureActors } from "../../helpers/domain-fixture";

const { owner, director, cto, teamAMember } = fixtureActors;

describe("domain.client-publication 7-day WIB freshness (DEC-024)", () => {
  it("stays current through 7 WIB calendar days and shows Awaiting update after > 7", () => {
    expect(computePublicationFreshness("2026-12-12T03:00:00Z", "2026-12-19T03:00:00Z")).toEqual({
      state: "current",
      days_since_publication: 7,
      cadence_days: 7,
      label: null,
    });
    expect(computePublicationFreshness("2026-12-12T03:00:00Z", "2026-12-20T03:00:00Z")).toEqual({
      state: "awaiting_update",
      days_since_publication: 8,
      cadence_days: 7,
      label: AWAITING_UPDATE_LABEL,
    });
    expect(AWAITING_UPDATE_LABEL).toBe("Awaiting update");
    expect(AWAITING_UPDATE_LABEL_ID).toBe("Menunggu Pembaruan");
  });

  it("counts WIB calendar days, not UTC days or elapsed hours", () => {
    // Published 2026-12-12 01:00 WIB (UTC still 2026-12-11).
    const published = "2026-12-11T18:00:00Z";
    expect(computePublicationFreshness(published, "2026-12-19T16:59:59Z").state).toBe("current");
    expect(computePublicationFreshness(published, "2026-12-19T17:00:00Z").state).toBe("awaiting_update");
  });

  it("honors a configured per-project cadence and rejects invalid ones", () => {
    expect(computePublicationFreshness("2026-12-12T03:00:00Z", "2026-12-15T03:00:00Z", 2).state).toBe("awaiting_update");
    expect(() => computePublicationFreshness("2026-12-12T03:00:00Z", "2026-12-15T03:00:00Z", 0)).toThrow(RangeError);
  });
});

describe("strategic publish gate (DEC-020, DEC-024)", () => {
  it("Director/CTO publish standard projects; only owner publishes strategic ones; Staff never", () => {
    for (const actor of [director, cto, owner]) {
      expect(authorizeSnapshotPublication(actor, false)).toMatchObject({ ok: true });
    }
    for (const actor of [director, cto]) {
      expect(authorizeSnapshotPublication(actor, true)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    expect(authorizeSnapshotPublication(owner, true)).toMatchObject({ ok: true });
    expect(authorizeSnapshotPublication(teamAMember, false)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  });
});

describe("post-archive ShareLink disposition (DEC-024)", () => {
  const NOW = "2026-12-19T03:00:00Z";
  const links: ShareLink[] = [
    { id: "lnk_main", status: "active", expires_at: null, final_handover: false },
    { id: "lnk_backup", status: "active", expires_at: null, final_handover: false },
    { id: "lnk_old", status: "revoked", expires_at: null, final_handover: false },
    { id: "lnk_expired", status: "active", expires_at: "2026-12-01T00:00:00Z", final_handover: false },
  ];

  it("archive revokes every active link by default", () => {
    const result = applyArchiveShareLinkDisposition({ actor: director, requiresOwnerApproval: false, links, now: NOW });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.every((link) => !isShareLinkActive(link, NOW))).toBe(true);
    expect(result.value.filter((l) => l.status === "revoked")).toHaveLength(4);
  });

  it("retains one Final Handover link with a 30-day default expiry", () => {
    const result = applyArchiveShareLinkDisposition({
      actor: cto,
      requiresOwnerApproval: false,
      links,
      now: NOW,
      final_handover: { link_id: "lnk_main" },
    });
    if (!result.ok) throw new Error(result.error.message);
    const retained = result.value.find((l) => l.id === "lnk_main");
    expect(retained).toMatchObject({ status: "active", final_handover: true, expires_at: "2027-01-18T03:00:00Z" });
    expect(result.value.find((l) => l.id === "lnk_backup")?.status).toBe("revoked");
    expect(isShareLinkActive(retained!, "2027-01-18T02:59:59Z")).toBe(true);
    expect(isShareLinkActive(retained!, "2027-01-18T03:00:00Z")).toBe(false);
  });

  it("accepts up to 90 days and rejects > 90, zero, fractional or unbounded expiry", () => {
    const request = (expiry_days: number) =>
      applyArchiveShareLinkDisposition({ actor: owner, requiresOwnerApproval: true, links, now: NOW, final_handover: { link_id: "lnk_main", expiry_days } });
    expect(request(90)).toMatchObject({ ok: true });
    for (const days of [91, 0, 1.5, Number.POSITIVE_INFINITY, Number.NaN]) {
      expect(request(days)).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
  });

  it("retention honors requiresOwnerApproval and Staff cannot archive", () => {
    expect(
      applyArchiveShareLinkDisposition({ actor: director, requiresOwnerApproval: true, links, now: NOW, final_handover: { link_id: "lnk_main" } }),
    ).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(applyArchiveShareLinkDisposition({ actor: teamAMember, requiresOwnerApproval: false, links, now: NOW })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  it("cannot retain a revoked or expired link, so nothing is silently reactivated", () => {
    for (const link_id of ["lnk_old", "lnk_expired"]) {
      expect(
        applyArchiveShareLinkDisposition({ actor: owner, requiresOwnerApproval: false, links, now: NOW, final_handover: { link_id } }),
      ).toMatchObject({ ok: false });
    }
    // Revoked and expired links stay inactive whatever happens to the project later.
    expect(isShareLinkActive(links[2]!, NOW)).toBe(false);
    expect(isShareLinkActive(links[3]!, NOW)).toBe(false);
  });
});

// TASK-096 canonical JSON and publication content hash (`B04-L1-01`).
const SNAPSHOT: ClientSnapshot = {
  schemaVersion: 1,
  pubVersion: 2,
  publishedAt: "2026-12-21T03:00:00Z",
  headline: "Launch site",
  objective: "Ship the synthetic launch site",
  lifecycle: "active",
  schedule: { startDate: "2026-12-01", targetDate: "2027-01-31" },
  reportingPeriod: { start: "2026-12-14", end: "2026-12-20" },
  timeZone: "Asia/Jakarta",
  health: { state: "on_track", riskNote: null, computedAt: "2026-12-21T02:59:00Z" },
  progress: {
    reportingMode: "finite",
    basis: { baselineVersion: 1, milestoneCount: 3 },
    percent: 33,
    rounding: "floor_whole_percent",
    computedAt: "2026-12-21T02:59:00Z",
  },
  milestones: [{ title: "Design sign-off", status: "completed", targetDate: "2026-12-15" }],
  latestUpdate: { summary: "Design approved", details: "" },
  deliverables: [],
  nextAction: { owner: "none" },
  contact: null,
  releaseLog: [{ version: 1, publishedAt: "2026-12-14T03:00:00Z", headline: "Kickoff", summary: "Started" }],
};

describe("client-publication canonical JSON and contentHash (B04-L1-01)", () => {
  it("sorts keys at every depth, keeps array order and drops undefined members", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: true, y: null }], c: "x" }, u: undefined })).toBe(
      '{"a":{"c":"x","d":[3,{"y":null,"z":true}]},"b":1}',
    );
    expect(canonicalJson({ é: 1, z: 2, A: 3 })).toBe('{"A":3,"z":2,"é":1}');
    expect(canonicalJson(-0)).toBe("0");
  });

  it("refuses values JSON cannot represent faithfully", () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, new Date(0), new Map(), () => 1, [undefined], 10n]) {
      expect(() => canonicalJson(value)).toThrow(TypeError);
    }
    // eslint-disable-next-line no-sparse-arrays
    expect(() => canonicalJson([1, , 2])).toThrow(TypeError);
  });

  it("refuses a non-plain object inside a hashed snapshot instead of hashing it as {}", async () => {
    for (const value of [new Date(0), new Map([["a", 1]])]) {
      const tampered = { ...SNAPSHOT, nextAction: value } as unknown as ClientSnapshot;
      await expect(contentHash(tampered)).rejects.toThrow(TypeError);
    }
  });

  it("hashes UTF-8 bytes as lowercase SHA-256 hex", async () => {
    expect(await sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("ignores publishedAt, pubVersion and every computedAt", async () => {
    const hash = await contentHash(SNAPSHOT);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const republished: ClientSnapshot = {
      ...SNAPSHOT,
      pubVersion: 7,
      publishedAt: "2027-01-05T08:00:00Z",
      health: { state: "on_track", riskNote: null, computedAt: "2027-01-05T07:59:00Z" },
      progress: { ...SNAPSHOT.progress, computedAt: "2027-01-05T07:59:00Z" },
    };
    expect(await contentHash(republished)).toBe(hash);
    const input = contentHashInput(SNAPSHOT) as Record<string, unknown>;
    expect(Object.keys(input)).not.toContain("publishedAt");
    expect(Object.keys(input)).not.toContain("pubVersion");
    expect(canonicalJson(input)).not.toContain("computedAt");
    // A release-log entry keeps its own publishedAt.
    expect(canonicalJson(input)).toContain('"publishedAt":"2026-12-14T03:00:00Z"');
    expect(SNAPSHOT.publishedAt).toBe("2026-12-21T03:00:00Z");
  });

  it("changes when any client-visible value changes", async () => {
    const hash = await contentHash(SNAPSHOT);
    const variants: ClientSnapshot[] = [
      { ...SNAPSHOT, headline: "Launch site v2" },
      { ...SNAPSHOT, progress: { ...SNAPSHOT.progress, percent: 34 } as ClientSnapshot["progress"] },
      { ...SNAPSHOT, nextAction: { owner: "client", text: "Approve copy", dueDate: null } },
      {
        ...SNAPSHOT,
        releaseLog: [{ version: 1, publishedAt: "2026-12-14T03:00:01Z", headline: "Kickoff", summary: "Started" }],
      },
    ];
    for (const variant of variants) {
      expect(await contentHash(variant)).not.toBe(hash);
    }
  });
});
