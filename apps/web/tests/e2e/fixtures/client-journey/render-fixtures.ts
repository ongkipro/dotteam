import type { ClientSnapshot } from "@dotteam/shared/contracts/client-journey";

// Synthetic `UI-09` renderer fixtures (TASK-098 Visual Contract): one
// `clientSnapshotSchema` DTO per state, each with the render clock and the
// project cadence it is shown with. Synthetic data only (public repository).
// Shared by tests/unit/client-journey-render.test.ts and the
// client-journey-render-* Playwright specs.

/** Render clock of every fixture: 24 Dec 2026, 09:00 WIB. */
export const FIXTURE_NOW = Date.parse("2026-12-24T02:00:00Z");

/** Synthetic share-link token shape (43 base64url characters) for the fixture asset paths. */
export const FIXTURE_TOKEN = "SyntheticFixtureToken000000000000000000000A";

/** The `assetUrl` the fixtures render with: the `/p/<token>/assets/<id>` media path shape. */
export function fixtureAssetUrl(assetId: string): string {
  return `/p/${FIXTURE_TOKEN}/assets/${assetId}`;
}

/** Synthetic deliverable images served for the fixture asset ids (`tests/e2e/fixtures/client-journey/*.svg`). */
export const FIXTURE_IMAGE_FILES: Readonly<Record<string, string>> = {
  homepageDesignAsset01: "deliverable-homepage.svg",
  checkoutFlowAsset0002: "deliverable-checkout.svg",
};

export interface ClientJourneyRenderFixture {
  /** Snapshot name segment (`public-<name>-<width>.html`). */
  readonly name: string;
  readonly description: string;
  readonly snapshot: ClientSnapshot;
  readonly now: number;
  readonly cadenceDays: number;
}

const finiteBase: ClientSnapshot = {
  schemaVersion: 1,
  pubVersion: 3,
  publishedAt: "2026-12-23T07:05:00Z",
  headline: "Storefront relaunch for Northwind Tea",
  objective:
    "Launch a faster storefront with a simpler checkout before the January campaign.",
  lifecycle: "active",
  schedule: { startDate: "2026-10-01", targetDate: "2027-01-31" },
  reportingPeriod: { start: "2026-12-01", end: "2026-12-31" },
  timeZone: "Asia/Jakarta",
  health: { state: "on_track", riskNote: null, computedAt: "2026-12-23T07:00:00Z" },
  progress: {
    reportingMode: "finite",
    basis: { baselineVersion: 2, milestoneCount: 6 },
    percent: 50,
    rounding: "floor_whole_percent",
    computedAt: "2026-12-23T07:00:00Z",
  },
  milestones: [
    { title: "Discovery and content plan", status: "completed", targetDate: "2026-10-20" },
    { title: "Visual design", status: "completed", targetDate: "2026-11-15" },
    { title: "Storefront build", status: "active", targetDate: "2027-01-10" },
    { title: "Launch and handover", status: "upcoming", targetDate: "2027-01-31" },
  ],
  latestUpdate: {
    summary:
      "The new product pages are built and reviewed. Checkout work started this week.",
    details:
      "Completed: product listing, product detail and search pages.\n\nIn progress: the two-step checkout and the order confirmation email.",
  },
  deliverables: [
    { kind: "image", assetId: "homepageDesignAsset01", title: "Homepage design", altText: "Homepage with the winter tea collection above the fold", available: true },
    { kind: "image", assetId: "checkoutFlowAsset0002", title: "Checkout flow", altText: "Two-step checkout with address and payment steps", available: true },
    { kind: "pdf", assetId: "contentPlanDocument03", title: "Content plan", available: true },
    { kind: "link", assetId: "stagingPreviewLink004", title: "Staging preview", url: "https://staging.example.com/northwind", available: true },
  ],
  nextAction: { owner: "client", text: "Confirm the final product photos for the tea gift sets.", dueDate: "2027-01-05" },
  contact: { name: "Rina Project Lead", channel: "WhatsApp group: Northwind relaunch" },
  releaseLog: [
    { version: 2, publishedAt: "2026-12-16T03:00:00Z", headline: "Design approved", summary: "Visual design approved; build started." },
    { version: 1, publishedAt: "2026-12-09T03:00:00Z", headline: "Project kickoff", summary: "Discovery complete and content plan shared." },
  ],
};

const finite50: ClientJourneyRenderFixture = {
  name: "finite-50",
  description: "finite 50 % with basis line, gallery, client next action",
  snapshot: finiteBase,
  now: FIXTURE_NOW,
  cadenceDays: 7,
};

const finiteNoBaseline: ClientJourneyRenderFixture = {
  name: "finite-no-baseline",
  description: "finite without a baseline: stages, no percentage",
  snapshot: {
    ...finiteBase,
    pubVersion: 1,
    progress: {
      reportingMode: "finite",
      basis: null,
      percent: null,
      rounding: "floor_whole_percent",
      computedAt: "2026-12-23T07:00:00Z",
    },
    milestones: [
      { title: "Discovery and content plan", status: "active", targetDate: "2026-12-30" },
      { title: "Visual design", status: "upcoming", targetDate: null },
    ],
    deliverables: [],
    releaseLog: [],
  },
  now: FIXTURE_NOW,
  cadenceDays: 7,
};

const retainerUnknown: ClientJourneyRenderFixture = {
  name: "retainer-unknown",
  description: "retainer KPI table with an Unknown actual, no bar",
  snapshot: {
    ...finiteBase,
    headline: "December search and social retainer",
    objective: "Grow qualified enquiries from search and social each month.",
    schedule: { startDate: "2026-06-01", targetDate: null },
    progress: {
      reportingMode: "retainer",
      kpis: [
        { name: "Organic sessions", periodStart: "2026-12-01", periodEnd: "2026-12-31", target: 12000, actual: 9450, unit: "sessions", measurementSource: "Analytics export, 22 Dec" },
        { name: "Qualified enquiries", periodStart: "2026-12-01", periodEnd: "2026-12-31", target: 40, actual: "Unknown", unit: "enquiries", measurementSource: "CRM report pending" },
        { name: "Articles published", periodStart: "2026-12-01", periodEnd: "2026-12-31", target: 6, actual: 4, unit: "articles", measurementSource: "" },
      ],
      computedAt: "2026-12-23T07:00:00Z",
    },
    milestones: [],
    deliverables: [
      { kind: "link", assetId: "decemberReportLink005", title: "December content calendar", url: "https://docs.example.com/calendar/december", available: true },
    ],
  },
  now: FIXTURE_NOW,
  cadenceDays: 7,
};

const awaitingUpdate: ClientJourneyRenderFixture = {
  name: "awaiting-update",
  description: "published 8 WIB days before the render clock with a 7-day cadence",
  snapshot: { ...finiteBase, pubVersion: 2, publishedAt: "2026-12-16T03:00:00Z", releaseLog: [finiteBase.releaseLog[1]!] },
  now: FIXTURE_NOW,
  cadenceDays: 7,
};

const atRisk: ClientJourneyRenderFixture = {
  name: "at-risk",
  description: "At risk health with the required risk note and a blocked stage",
  snapshot: {
    ...finiteBase,
    health: {
      state: "at_risk",
      riskNote: "Payment gateway approval is late; launch may move by one week if it is not granted by 5 January.",
      computedAt: "2026-12-23T07:00:00Z",
    },
    milestones: [
      { title: "Discovery and content plan", status: "completed", targetDate: "2026-10-20" },
      { title: "Payment gateway setup", status: "blocked", targetDate: "2026-12-20" },
      { title: "Storefront build", status: "active", targetDate: "2027-01-10" },
    ],
  },
  now: FIXTURE_NOW,
  cadenceDays: 7,
};

const unavailableDeliverable: ClientJourneyRenderFixture = {
  name: "unavailable-deliverable",
  description: "withdrawn image and pdf and an unavailable link render the unavailable card",
  snapshot: {
    ...finiteBase,
    deliverables: [
      { kind: "image", assetId: "homepageDesignAsset01", title: "Homepage design", altText: "Homepage with the winter tea collection above the fold", available: false },
      { kind: "image", assetId: "checkoutFlowAsset0002", title: "Checkout flow", altText: "Two-step checkout with address and payment steps", available: true },
      { kind: "pdf", assetId: "contentPlanDocument03", title: "Content plan", available: false },
      { kind: "link", assetId: "stagingPreviewLink004", title: "Staging preview", url: "https://staging.example.com/northwind", available: false },
    ],
  },
  now: FIXTURE_NOW,
  cadenceDays: 7,
};

const noActionNeeded: ClientJourneyRenderFixture = {
  name: "no-action",
  description: "next action none: No action needed; completed project without live health",
  snapshot: {
    ...finiteBase,
    lifecycle: "completed",
    health: null,
    progress: {
      reportingMode: "finite",
      basis: { baselineVersion: 2, milestoneCount: 6 },
      percent: 100,
      rounding: "floor_whole_percent",
      computedAt: "2026-12-23T07:00:00Z",
    },
    milestones: finiteBase.milestones.map((milestone) => ({ ...milestone, status: "completed" as const })),
    nextAction: { owner: "none" },
    contact: null,
  },
  now: FIXTURE_NOW,
  cadenceDays: 7,
};

const LONG_WORD = "Supercalifragilisticexpialidocious-handover-checklist-reference";

function repeatTo(text: string, length: number): string {
  let value = text;
  while (value.length < length) value = `${value} ${text}`;
  return value.slice(0, length).trimEnd();
}

const longContent: ClientJourneyRenderFixture = {
  name: "long-content",
  description: "maximum-length text, an unbroken long word and 12 milestones",
  snapshot: {
    ...finiteBase,
    headline: repeatTo("Storefront relaunch and loyalty programme", 120),
    objective: repeatTo(`Launch a faster storefront with a simpler checkout ${LONG_WORD} before the campaign.`, 600),
    health: {
      state: "off_track",
      riskNote: repeatTo("Supplier data feed is late and blocks the catalogue import for the launch.", 400),
      computedAt: "2026-12-23T07:00:00Z",
    },
    milestones: Array.from({ length: 12 }, (_, index) => ({
      title: repeatTo(`Milestone ${index + 1} ${LONG_WORD}`, 120),
      status: (["completed", "active", "upcoming", "blocked"] as const)[index % 4]!,
      targetDate: index % 3 === 0 ? null : "2027-02-28",
    })),
    latestUpdate: {
      summary: repeatTo(`Weekly summary ${LONG_WORD} with the outputs completed this week.`, 1200),
      details: repeatTo("Supporting detail paragraph for the update.\n\nSecond paragraph of supporting detail.", 4000),
    },
    nextAction: { owner: "agency", text: repeatTo(`Agency prepares the ${LONG_WORD} for review.`, 300), dueDate: null },
    contact: { name: repeatTo("Rina Project Lead", 120), channel: repeatTo(`Email ${LONG_WORD}`, 160) },
    deliverables: [
      { kind: "link", assetId: "stagingPreviewLink004", title: repeatTo("Staging preview of the long storefront", 120), url: `https://staging.example.com/${LONG_WORD}/${LONG_WORD}?view=${LONG_WORD}`, available: true },
      { kind: "pdf", assetId: "contentPlanDocument03", title: repeatTo("Content plan with every product page", 120), available: true },
    ],
  },
  now: FIXTURE_NOW,
  cadenceDays: 7,
};

/** Every state of the TASK-098 Visual Contract (print emulation renders `finite-50`). */
export const CLIENT_JOURNEY_RENDER_FIXTURES: readonly ClientJourneyRenderFixture[] = [
  finite50,
  finiteNoBaseline,
  retainerUnknown,
  awaitingUpdate,
  atRisk,
  unavailableDeliverable,
  noActionNeeded,
  longContent,
];

export function renderFixture(name: string): ClientJourneyRenderFixture {
  const fixture = CLIENT_JOURNEY_RENDER_FIXTURES.find((candidate) => candidate.name === name);
  if (!fixture) throw new Error(`unknown client journey render fixture: ${name}`);
  return fixture;
}
