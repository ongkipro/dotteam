import {
  CLIENT_DRAFT_JSON_MAX_LENGTH,
  CLIENT_JOURNEY_CONFLICT_REASONS,
  CLIENT_JOURNEY_REJECTION_REASONS,
  CLIENT_SNAPSHOT_SCHEMA_VERSION,
  archiveProjectRequestSchema,
  clientJourneyDraftSchema,
  clientLinkUrlSchema,
  clientSnapshotSchema,
  createShareLinkRequestSchema,
  createShareLinkResponseSchema,
  emptyClientJourneyDraft,
  publicationCadenceRequestSchema,
  recordExternalApprovalRequestSchema,
  saveClientDraftRequestSchema,
  shareLinkListResponseSchema,
  withdrawClientPublicationRequestSchema,
  type ClientSnapshot,
} from "@dotteam/shared/contracts/client-journey";
import {
  PROJECT_ARCHIVED_FILTERS,
  projectAllowedActionsSchema,
  projectDirectorySearchSchema,
  projectListFiltersQuerySchema,
  projectListItemSchema,
  projectListQueryString,
} from "@dotteam/shared/contracts/projects";
import { describe, expect, it } from "vitest";

// TASK-096 Client Project Journey shared contract (`api.client-journey-contract`).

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
  health: { state: "at_risk", riskNote: "Copy review is a week late", computedAt: "2026-12-21T02:59:00Z" },
  progress: {
    reportingMode: "finite",
    basis: { baselineVersion: 1, milestoneCount: 3 },
    percent: 33,
    rounding: "floor_whole_percent",
    computedAt: "2026-12-21T02:59:00Z",
  },
  milestones: [{ title: "Design sign-off", status: "completed", targetDate: "2026-12-15" }],
  latestUpdate: { summary: "Design approved", details: "" },
  deliverables: [
    { kind: "image", assetId: "AbCdEfGhIjKlMnOp", title: "Cover", altText: "Cover artwork", available: true },
    { kind: "link", assetId: "QrStUvWxYz012345", title: "Staging", url: "https://staging.example.test/", available: true },
  ],
  nextAction: { owner: "client", text: "Approve the copy", dueDate: "2026-12-24" },
  contact: { name: "Synthetic Director", channel: "WhatsApp" },
  releaseLog: [{ version: 1, publishedAt: "2026-12-14T03:00:00Z", headline: "Kickoff", summary: "Started" }],
};

const DRAFT = {
  headline: " Launch site ",
  objective: "",
  latestUpdate: { summary: "Design approved", details: "" },
  nextAction: { owner: "agency", text: "Send the copy", dueDate: null },
  contact: { name: "", channel: "" },
  riskNote: "",
  milestones: [{ milestoneId: "milestone-1", publicTitle: "Design", visible: true }],
  deliverables: [{ kind: "file", fileRevisionId: "revision-1", title: "Cover", altText: "Cover artwork" }],
  reportingPeriod: null,
};

describe("clientSnapshotSchema (B04-L1-01, B04-L2-03)", () => {
  it("accepts the allowlisted snapshot unchanged", () => {
    expect(CLIENT_SNAPSHOT_SCHEMA_VERSION).toBe(1);
    expect(clientSnapshotSchema.parse(SNAPSHOT)).toEqual(SNAPSHOT);
  });

  it("rejects unknown keys at every level", () => {
    const withExtra = [
      { ...SNAPSHOT, projectId: "project-1" },
      { ...SNAPSHOT, health: { ...SNAPSHOT.health, overrideReason: "internal" } },
      { ...SNAPSHOT, progress: { ...SNAPSHOT.progress, taskCount: 9 } },
      { ...SNAPSHOT, milestones: [{ ...SNAPSHOT.milestones[0], milestoneId: "milestone-1" }] },
      { ...SNAPSHOT, deliverables: [{ ...SNAPSHOT.deliverables[0], fileRevisionId: "revision-1" }] },
      { ...SNAPSHOT, deliverables: [{ ...SNAPSHOT.deliverables[0], fileName: "cover.png" }] },
      { ...SNAPSHOT, contact: { name: "Director", channel: "WhatsApp", email: "director@dotteam.test" } },
      { ...SNAPSHOT, releaseLog: [{ ...SNAPSHOT.releaseLog[0], publicationId: "publication-1" }] },
    ];
    for (const candidate of withExtra) {
      expect(clientSnapshotSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("refuses another schema version, an internal asset id or an http link", () => {
    expect(clientSnapshotSchema.safeParse({ ...SNAPSHOT, schemaVersion: 2 }).success).toBe(false);
    expect(
      clientSnapshotSchema.safeParse({ ...SNAPSHOT, deliverables: [{ ...SNAPSHOT.deliverables[0], assetId: "asset/1" }] }).success,
    ).toBe(false);
    expect(
      clientSnapshotSchema.safeParse({
        ...SNAPSHOT,
        deliverables: [{ ...SNAPSHOT.deliverables[1], url: "http://staging.example.test/" }],
      }).success,
    ).toBe(false);
    expect(
      clientSnapshotSchema.safeParse({
        ...SNAPSHOT,
        deliverables: [SNAPSHOT.deliverables[0], { ...SNAPSHOT.deliverables[1], assetId: "AbCdEfGhIjKlMnOp" }],
      }).success,
    ).toBe(false);
  });

  it("needs a risk note for At risk and Off track, and a basis with every percentage", () => {
    expect(
      clientSnapshotSchema.safeParse({ ...SNAPSHOT, health: { ...SNAPSHOT.health, riskNote: null } }).success,
    ).toBe(false);
    expect(
      clientSnapshotSchema.safeParse({ ...SNAPSHOT, progress: { ...SNAPSHOT.progress, basis: null } }).success,
    ).toBe(false);
    expect(
      clientSnapshotSchema.safeParse({ ...SNAPSHOT, progress: { ...SNAPSHOT.progress, basis: null, percent: null } }).success,
    ).toBe(true);
    expect(
      clientSnapshotSchema.safeParse({ ...SNAPSHOT, progress: { ...SNAPSHOT.progress, percent: 100.5 } }).success,
    ).toBe(false);
  });

  it("gives retainer progress KPI rows with Unknown actuals and no percentage", () => {
    const retainer = {
      ...SNAPSHOT,
      progress: {
        reportingMode: "retainer",
        kpis: [
          {
            name: "Qualified leads",
            periodStart: "2026-12-01",
            periodEnd: "2026-12-31",
            target: 40,
            actual: "Unknown",
            unit: "leads",
            measurementSource: "CRM export",
          },
        ],
        computedAt: "2026-12-21T02:59:00Z",
      },
    };
    expect(clientSnapshotSchema.safeParse(retainer).success).toBe(true);
    expect(
      clientSnapshotSchema.safeParse({ ...retainer, progress: { ...retainer.progress, percent: 50 } }).success,
    ).toBe(false);
  });

  it("lists earlier versions only in the release log", () => {
    expect(
      clientSnapshotSchema.safeParse({ ...SNAPSHOT, releaseLog: [{ ...SNAPSHOT.releaseLog[0], version: 2 }] }).success,
    ).toBe(false);
  });
});

describe("clientJourneyDraftSchema (B04-L2-02)", () => {
  it("trims text and accepts an incomplete draft", () => {
    const parsed = clientJourneyDraftSchema.parse(DRAFT);
    expect(parsed.headline).toBe("Launch site");
    expect(clientJourneyDraftSchema.parse(emptyClientJourneyDraft())).toEqual(emptyClientJourneyDraft());
    expect(emptyClientJourneyDraft()).not.toBe(emptyClientJourneyDraft());
  });

  it("refuses unknown keys, repeated milestones, more than 12 deliverables and an oversized draft", () => {
    expect(clientJourneyDraftSchema.safeParse({ ...DRAFT, html: "<b>x</b>" }).success).toBe(false);
    expect(
      clientJourneyDraftSchema.safeParse({ ...DRAFT, milestones: [DRAFT.milestones[0], DRAFT.milestones[0]] }).success,
    ).toBe(false);
    expect(
      clientJourneyDraftSchema.safeParse({ ...DRAFT, deliverables: Array.from({ length: 13 }, () => DRAFT.deliverables[0]) })
        .success,
    ).toBe(false);
    const filler = "x".repeat(4_000);
    const oversized = {
      ...DRAFT,
      latestUpdate: { summary: "x".repeat(1_200), details: filler },
      milestones: Array.from({ length: 24 }, (_, index) => ({
        milestoneId: `milestone-${index}-${"m".repeat(100)}`,
        publicTitle: "t".repeat(120),
        visible: true,
      })),
      deliverables: Array.from({ length: 12 }, () => ({
        kind: "link" as const,
        url: `https://example.test/${"p".repeat(2_000)}`,
        title: "t".repeat(120),
      })),
    };
    expect(JSON.stringify(oversized).length).toBeGreaterThan(CLIENT_DRAFT_JSON_MAX_LENGTH);
    expect(clientJourneyDraftSchema.safeParse(oversized).success).toBe(false);
  });

  it("allows only https links without credentials", () => {
    expect(clientLinkUrlSchema.safeParse("https://example.test/a?b#c").success).toBe(true);
    for (const url of ["http://example.test/", "javascript:alert(1)", "https://user@example.test/", "https://exa mple.test/", "//example.test/", "https://:80", "https://[bad", "https://example.test:999999", "https://example.test/\u0000x", "https://example.test/a\u007fb"]) {
      expect(clientLinkUrlSchema.safeParse(url).success).toBe(false);
    }
  });

  it("needs expectedVersion null only on the first save", () => {
    expect(saveClientDraftRequestSchema.safeParse({ draft: DRAFT, expectedVersion: null }).success).toBe(true);
    expect(saveClientDraftRequestSchema.safeParse({ draft: DRAFT, expectedVersion: 3 }).success).toBe(true);
    expect(saveClientDraftRequestSchema.safeParse({ draft: DRAFT }).success).toBe(false);
  });
});

describe("client journey and sharing requests", () => {
  it("bounds withdrawal reasons, approvals, share links, archive retention and cadence", () => {
    expect(withdrawClientPublicationRequestSchema.safeParse({ expectedVersion: 1, reason: " " }).success).toBe(false);
    expect(withdrawClientPublicationRequestSchema.safeParse({ expectedVersion: 1, reason: "x".repeat(401) }).success).toBe(false);
    const approval = {
      expectedVersion: 2,
      approverName: "Synthetic Client",
      channel: "whatsapp",
      evidenceReference: "Chat 2026-12-22 10:04",
      approvedOn: "2026-12-22",
    };
    expect(recordExternalApprovalRequestSchema.safeParse(approval).success).toBe(true);
    expect(recordExternalApprovalRequestSchema.safeParse({ ...approval, channel: "sms" }).success).toBe(false);
    expect(recordExternalApprovalRequestSchema.safeParse({ ...approval, approvedOn: "2026-02-30" }).success).toBe(false);
    expect(createShareLinkRequestSchema.safeParse({ label: "Client team" }).success).toBe(true);
    expect(createShareLinkRequestSchema.safeParse({ label: "Client team", expiryDays: 366 }).success).toBe(false);
    expect(createShareLinkRequestSchema.safeParse({ label: "x".repeat(81) }).success).toBe(false);
    expect(archiveProjectRequestSchema.parse({ expectedVersion: 4, finalHandover: { linkId: "link-1" } })).toEqual({
      expectedVersion: 4,
      finalHandover: { linkId: "link-1", expiryDays: 30 },
    });
    expect(
      archiveProjectRequestSchema.safeParse({ expectedVersion: 4, finalHandover: { linkId: "link-1", expiryDays: 91 } }).success,
    ).toBe(false);
    expect(publicationCadenceRequestSchema.safeParse({ cadenceDays: 31, expectedVersion: 1 }).success).toBe(false);
    expect(publicationCadenceRequestSchema.safeParse({ cadenceDays: 7, expectedVersion: 1 }).success).toBe(true);
  });

  it("returns a token only in the create response", () => {
    const link = {
      id: "link-1",
      label: "Client team",
      status: "active",
      createdAt: "2026-12-21T03:00:00Z",
      createdBy: { id: "user-director", name: "Synthetic Director" },
      expiresAt: null,
      finalHandover: false,
      pinnedPubVersion: null,
      revokedAt: null,
      version: 1,
    };
    const token = "A".repeat(43);
    expect(
      createShareLinkResponseSchema.safeParse({ ok: true, link, token, path: `/p/${token}`, mutationId: "mutation-1" }).success,
    ).toBe(true);
    expect(
      shareLinkListResponseSchema.safeParse({ ok: true, items: [{ ...link, token }], activeCount: 1 }).success,
    ).toBe(false);
    expect(
      shareLinkListResponseSchema.safeParse({ ok: true, items: [{ ...link, tokenHash: "a".repeat(64) }], activeCount: 1 }).success,
    ).toBe(false);
  });

  it("keeps the stable rejection and conflict reasons", () => {
    expect(Object.values(CLIENT_JOURNEY_REJECTION_REASONS).sort()).toEqual([
      "asset_unavailable",
      "file_published",
      "no_current_publication",
      "project_archived",
      "project_not_archived",
      "project_not_closed",
      "publication_withdrawn",
      "risk_explanation_required",
      "share_link_already_created",
      "share_link_limit",
    ]);
    expect(CLIENT_JOURNEY_CONFLICT_REASONS).toEqual({ sourcesChanged: "sources_changed" });
  });
});

describe("contracts/projects TASK-096 additions", () => {
  it("adds the archived include filter to the list query, directory search and query string", () => {
    expect(PROJECT_ARCHIVED_FILTERS).toEqual(["include"]);
    expect(projectListFiltersQuerySchema.parse({ archived: "include" })).toMatchObject({ archived: "include" });
    expect(projectListFiltersQuerySchema.safeParse({ archived: "only" }).success).toBe(false);
    expect(projectDirectorySearchSchema.parse({ archived: "only" }).archived).toBeUndefined();
    expect(projectDirectorySearchSchema.parse({ archived: "include" }).archived).toBe("include");
    expect(projectListQueryString({ archived: "include" })).toContain("archived=include");
    expect(projectListQueryString({})).not.toContain("archived");
  });

  it("carries archivedAt on list items and clientJourney flags in allowed actions", () => {
    expect(projectListItemSchema.shape.archivedAt.safeParse(null).success).toBe(true);
    expect(projectListItemSchema.shape.archivedAt.safeParse("2026-12-21T03:00:00Z").success).toBe(true);
    expect(projectListItemSchema.shape.archivedAt.safeParse("2026-12-21 03:00:00").success).toBe(false);
    expect(Object.keys(projectAllowedActionsSchema.shape.clientJourney.shape).sort()).toEqual([
      "archive",
      "editDraft",
      "manageLinks",
      "publish",
      "unarchive",
      "view",
    ]);
  });
});
