import type { ShareLinkView } from "@dotteam/shared/contracts/client-journey";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import { projectQueryKeys } from "../../src/app/api/projects";
import {
  attemptFor,
  createdLinkCandidates,
  createFailure,
  expiryCountdown,
  formatLostLinkChoice,
  linkSlots,
  parseDays,
  remainingExpiryDays,
  retainableLinks,
  sharingRejectionMessage,
  tableOrder,
} from "../../src/app/features/client-sharing/sharing-logic";
import { appliedFilters, applyFilterPatch, hasActiveFilters } from "../../src/app/features/project-directory/directory-filters";

// Pure rules of the Client Sharing page (`ui.client-sharing`, TASK-104).

const NOW = Date.parse("2027-03-01T03:00:00Z");
const ME = "member-me";

function link(overrides: Partial<ShareLinkView> = {}): ShareLinkView {
  return {
    id: "link-1",
    label: "Client team",
    status: "active",
    createdAt: "2027-03-01T03:00:00Z",
    createdBy: { id: ME, name: "Synthetic Director" },
    expiresAt: null,
    finalHandover: false,
    pinnedPubVersion: null,
    revokedAt: null,
    version: 1,
    ...overrides,
  };
}

function apiError(init: Partial<ConstructorParameters<typeof ApiError>[0]>): ApiError {
  return new ApiError({ status: 422, code: "TRANSITION_REJECTED", message: "Refused.", requestId: null, ...init });
}

describe("client-sharing expiry", () => {
  it("counts WIB calendar days", () => {
    expect(expiryCountdown("2027-03-31T03:00:00Z", NOW)).toBe("Expires in 30 days");
    expect(expiryCountdown("2027-03-02T03:00:00Z", NOW)).toBe("Expires in 1 day");
    expect(expiryCountdown("2027-03-01T16:59:59Z", NOW)).toBe("Expires today");
    // 17:00Z is already the next day in WIB.
    expect(expiryCountdown("2027-03-01T17:00:00Z", NOW)).toBe("Expires in 1 day");
  });

  it("starts a rotated link with the days the old one had left", () => {
    expect(remainingExpiryDays(null, NOW)).toBeUndefined();
    expect(remainingExpiryDays("2027-03-11T02:00:00Z", NOW)).toBe(10);
    expect(remainingExpiryDays("2027-03-01T03:00:01Z", NOW)).toBe(1);
  });

  it("reads whole days only", () => {
    expect(parseDays(" ")).toBeUndefined();
    expect(parseDays(" 30 ")).toBe(30);
    for (const text of ["1.5", "-1", "1e2", "ten"]) expect(parseDays(text), text).toBeNaN();
  });
});

describe("client-sharing list", () => {
  const links = [
    link({ id: "revoked", status: "revoked" }),
    link({ id: "expired", status: "expired", expiresAt: "2027-02-01T00:00:00Z" }),
    link({ id: "active" }),
  ];

  it("puts revoked links last and keeps only usable ones for Final Handover", () => {
    expect(tableOrder(links).map(({ id }) => id)).toEqual(["expired", "active", "revoked"]);
    expect(retainableLinks(links).map(({ id }) => id)).toEqual(["active"]);
  });

  it("counts expired links against the limit", () => {
    expect(linkSlots({ items: links, activeCount: 2 })).toEqual({ inUse: 2, expired: 1, full: false });
    expect(linkSlots({ items: links, activeCount: 20 }).full).toBe(true);
    expect(sharingRejectionMessage("share_link_limit")).toContain("Expired links count until they are revoked");
  });
});

describe("client-sharing create attempt", () => {
  let keys = 0;
  const newKey = () => `key-${++keys}`;
  const input = { label: "Client team", expiryDays: 30 };

  it("keeps the key for the same input and takes a new one for a changed input", () => {
    const first = attemptFor(null, input, [link()], newKey);
    expect(attemptFor(first, { ...input }, [], newKey)).toBe(first);
    expect(attemptFor(first, { ...input, label: "Other" }, [], newKey).idempotencyKey).not.toBe(first.idempotencyKey);
    expect(attemptFor(first, { label: input.label }, [], newKey).idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it("treats every answer without a decision as unknown", () => {
    expect(createFailure(new DOMException("timed out", "TimeoutError"))).toEqual({ kind: "unknown" });
    // 408 and 499 come from a proxy, not from the API: the create may have run.
    for (const status of [0, 201, 408, 499, 500, 503]) {
      expect(createFailure(apiError({ status, code: "TEMPORARILY_UNAVAILABLE" })), String(status)).toEqual({ kind: "unknown" });
    }
  });

  it("tells a lost address, a spent key and a refusal apart", () => {
    expect(createFailure(apiError({ reason: "share_link_already_created" }))).toEqual({ kind: "already-created" });
    expect(createFailure(apiError({ status: 409, code: "IDEMPOTENCY_CONFLICT", reason: "PAYLOAD_MISMATCH" }))).toEqual({
      kind: "key-spent",
    });
    expect(createFailure(apiError({ reason: "share_link_limit" }))).toMatchObject({
      kind: "refused",
      message: expect.stringContaining("All 20 link slots are in use") as string,
    });
    expect(
      createFailure(apiError({ code: "VALIDATION_FAILED", fieldErrors: { label: ["Enter a label."] } })),
    ).toMatchObject({ kind: "refused", fields: { label: "Enter a label." } });
  });

  it("finds the lost link only by what the attempt fixed, and is certain only of a single match", () => {
    const attempt = attemptFor(null, input, [link({ id: "before", expiresAt: "2027-03-31T03:00:00Z" })], newKey);
    const made = link({ id: "made", expiresAt: "2027-03-31T03:00:00Z" });
    const others = [
      link({ id: "before", expiresAt: "2027-03-31T03:00:00Z" }),
      link({ id: "other-label", label: "Else", expiresAt: "2027-03-31T03:00:00Z" }),
      link({ id: "other-member", createdBy: { id: "x", name: "X" }, expiresAt: "2027-03-31T03:00:00Z" }),
      link({ id: "no-expiry" }),
    ];
    expect(createdLinkCandidates(attempt, [made, ...others], ME)).toEqual({ links: [made], certain: true });
    const twin = { ...made, id: "twin" };
    expect(createdLinkCandidates(attempt, [twin, made], ME)).toEqual({ links: [twin, made], certain: false });
    // One of two matches is revoked: the one left may still be someone's other link.
    expect(createdLinkCandidates(attempt, [{ ...twin, status: "revoked" }, made], ME)).toEqual({
      links: [made],
      certain: false,
    });
    expect(createdLinkCandidates(attempt, others, ME)).toEqual({ links: [], certain: false });
  });
});

describe("client-sharing lost link choice", () => {
  const CREATED = "created Mar 1, 2027, 10:00:00 WIB";

  it("names a single candidate by label and creation time to the second", () => {
    const only = link({ id: "link-0123456789" });
    expect(formatLostLinkChoice(only, [only])).toBe(`Client team, ${CREATED}`);
    expect(formatLostLinkChoice(only, [])).toBe(`Client team, ${CREATED}`);
  });

  it("tells twin links of the same second apart by the end of their ids", () => {
    const twins = [link({ id: "link-aaaa-111111" }), link({ id: "link-bbbb-222222" })];
    const texts = twins.map((twin) => formatLostLinkChoice(twin, twins));
    expect(texts).toEqual([`Client team (ID …111111), ${CREATED}`, `Client team (ID …222222), ${CREATED}`]);
    expect(new Set(texts).size).toBe(2);
  });

  it("shows the whole id when two candidates end alike, or when an id is no longer than the suffix", () => {
    const colliding = [link({ id: "link-aaaa-999999" }), link({ id: "link-bbbb-999999" }), link({ id: "link-cccc-333333" })];
    expect(colliding.map((twin) => formatLostLinkChoice(twin, colliding))).toEqual([
      `Client team (ID link-aaaa-999999), ${CREATED}`,
      `Client team (ID link-bbbb-999999), ${CREATED}`,
      `Client team (ID link-cccc-333333), ${CREATED}`,
    ]);
    const short = [link({ id: "abc123" }), link({ id: "link-dddd-444444" })];
    expect(short.map((twin) => formatLostLinkChoice(twin, short))).toEqual([
      `Client team (ID abc123), ${CREATED}`,
      `Client team (ID …444444), ${CREATED}`,
    ]);
  });
});

describe("client-sharing archived directory filter", () => {
  it("reaches the list and summary query keys", () => {
    expect(projectQueryKeys.list({ archived: "include" }).at(-1)).toEqual({ archived: "include" });
    expect(projectQueryKeys.summary("include")).not.toEqual(projectQueryKeys.summary());
  });

  it("stays in the URL filters, shows as a chip and is no narrowing filter", () => {
    const filters = applyFilterPatch({ lifecycle: "completed" }, { archived: "include" });
    expect(filters).toEqual({ lifecycle: "completed", archived: "include" });
    expect(applyFilterPatch(filters, { archived: undefined })).toEqual({ lifecycle: "completed" });
    expect(hasActiveFilters({ archived: "include" })).toBe(false);
    expect(appliedFilters({ archived: "include" }, []).map(({ key }) => key)).toEqual(["archived"]);
  });
});
