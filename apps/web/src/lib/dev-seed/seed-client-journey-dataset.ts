import { seedCoordinationKey, type SeedCoordinationPlan, type SeedPeriodKpiPlan } from "./seed-coordination-dataset";
import {
  SEED_KPI_RETAINER_PROJECT_KEY,
  SEED_SHARED_LAUNCH_PROJECT_KEY,
  SEED_SHARED_REVISED_PROJECT_KEY,
  SEED_STRATEGIC_PROJECT_KEY,
  type SeedProject,
} from "./seed-dataset";
import { SEED_DELIVERY_TASK_PROJECT_KEY, SEED_EXECUTION_KEY_PREFIX, type SeedActor } from "./seed-execution-dataset";

// Synthetic Batch 04 client-journey dataset (TASK-107,
// `dev.seed-client-journey`, FR-06, AC-07, AC-09, DEC-006, DEC-024).
// `seed-client-journey.ts` writes it through the TASK-100 and TASK-101
// services as the leader each plan names. Public repository: invented names
// and `example.test` addresses only, and never a token, hash or share URL.
//
// Dates are relative to the WIB calendar date of the seed's clock and
// Idempotency-Keys never contain one. Only side-effect-free type and data
// imports, so Node loads this module without bindings.

/** Prefix of every Idempotency-Key the client-journey seed sends (inside the execution prefix). */
export const SEED_CLIENT_JOURNEY_KEY_PREFIX = `${SEED_EXECUTION_KEY_PREFIX}client.`;

/** Idempotency-Key of a client-journey write: `<prefix><projectKey>.<action>`. */
export function seedClientJourneyKey(projectKey: string, action: string): string {
  return `${SEED_CLIENT_JOURNEY_KEY_PREFIX}${projectKey}.${action}`;
}

/** One day past the default 7-day publication cadence, so the page shows `Awaiting update`. */
export const SEED_STALE_PUBLISHED_DAYS_AGO = 8;

export const SEED_CLIENT_WITHDRAWAL_REASON = "Synthetic seed: the client asked for a corrected copy.";
export const SEED_CLIENT_COMPLETION_REASON = "Synthetic seed: the support period ended and every visit was accepted.";

/**
 * The completed project the seed archives with one `Final Handover` link.
 * Kept out of `SEED_PROJECTS`: archived projects are absent from the default
 * project list, which the directory suites compare with that dataset. A
 * retainer, so it completes on its period KPI and adds no milestone to the
 * weekly summary, the calendar or search.
 */
export const SEED_CLIENT_ARCHIVED_PROJECT: SeedProject = Object.freeze({
  key: "client-kiosk-support",
  name: "Visitor Kiosk Support",
  brief: "Synthetic brief for Visitor Kiosk Support.",
  teams: ["delivery"],
  owner: "directorDelivery",
  reportingMode: "retainer",
  requiresOwnerApproval: false,
  startDate: null,
  targetDate: null,
} as const);

/** The archived project's one period KPI, met. */
export const SEED_CLIENT_ARCHIVED_KPI: SeedPeriodKpiPlan = Object.freeze({
  name: "Support visits completed",
  periodStartInDays: -45,
  periodEndInDays: -16,
  target: 12,
  actual: 12,
  unit: "visits",
  measurementSource: "Synthetic visit log",
});

export interface SeedClientDeliverable {
  title: string;
  url: string;
}

export interface SeedClientDraft {
  headline: string;
  objective: string;
  summary: string;
  details: string;
  /** `dueInDays` counts from the publication day. */
  nextAction: { owner: "none" } | { owner: "client" | "agency"; text: string; dueInDays: number };
  /** Published only while the computed health is `At risk` or `Off track`. */
  riskNote: string;
  /** Internal milestone names with their client-facing titles. */
  milestones: readonly { name: string; publicTitle: string; visible: boolean }[];
  links: readonly SeedClientDeliverable[];
}

export interface SeedClientJourneyPlan {
  /** `SEED_PROJECTS` key, or the {@link SEED_CLIENT_ARCHIVED_PROJECT} key. */
  projectKey: string;
  leader: SeedActor;
  /** Publications in order, each saved as the shared draft first. */
  versions: readonly { draft: SeedClientDraft; changeNote: string | null }[];
  /** WIB days before the seed's clock at which every version is previewed and published. */
  publishedDaysAgo: number;
  /** A draft that is saved and never published. */
  unpublishedDraft: SeedClientDraft | null;
  /**
   * The deliverable withdrawn from the last version. The file is the project's
   * seeded file evidence where the run has a bucket; `link` replaces it where
   * it has none (the Node CLI).
   */
  withdrawn: { title: string; link: string } | null;
  /** Label of the one share link, or `null` for no link. */
  linkLabel: string | null;
}

const RISK_NOTE = "One dependency is running late. We review it with you every week until it is resolved.";

function draft(headline: string, objective: string, summary: string, extra: Partial<SeedClientDraft> = {}): SeedClientDraft {
  return {
    headline,
    objective,
    summary,
    details: "",
    nextAction: { owner: "none" },
    riskNote: RISK_NOTE,
    milestones: [],
    links: [],
    ...extra,
  };
}

/** Finite project: `v1` is published at 50 %, before the baseline revision that takes `v2` to 40 %. */
export const SEED_CLIENT_FINITE_PLAN: SeedClientJourneyPlan = Object.freeze({
  projectKey: SEED_SHARED_REVISED_PROJECT_KEY,
  leader: "directorDelivery",
  versions: [
    {
      draft: draft(
        "New packaging is halfway to the shelf",
        "Replace the current packaging with one recyclable design.",
        "The concept and the technical drawings are approved.",
        {
          nextAction: { owner: "agency", text: "Send the print proofs for review.", dueInDays: 5 },
          milestones: [
            { name: "Packaging concept approved", publicTitle: "Design concept", visible: true },
            // Hidden: the percentage still covers every agreed milestone.
            { name: "Dielines approved", publicTitle: "", visible: false },
            { name: "Packaging printed", publicTitle: "First print run", visible: true },
          ],
        },
      ),
      changeNote: null,
    },
    {
      draft: draft(
        "A shelf test joins the packaging plan",
        "Replace the current packaging with one recyclable design.",
        "We added a shelf test to the agreed scope, so overall progress moves from 50% to 40%.",
        {
          details: "The design work already approved does not change.",
          nextAction: { owner: "client", text: "Confirm the store for the shelf test.", dueInDays: 1 },
          milestones: [
            { name: "Packaging concept approved", publicTitle: "Design concept", visible: true },
            { name: "Dielines approved", publicTitle: "", visible: false },
            { name: "Retail shelf test passed", publicTitle: "Shelf test in store", visible: true },
            { name: "Packaging printed", publicTitle: "First print run", visible: true },
          ],
          links: [{ title: "Packaging preview", url: "https://preview.example.test/packaging" }],
        },
      ),
      changeNote: "Synthetic seed: the shelf test was added to the agreed scope.",
    },
  ],
  publishedDaysAgo: 0,
  unpublishedDraft: null,
  withdrawn: null,
  linkLabel: "Packaging project contact",
} as const);

/** Every other plan, written after the coordination seed. */
export const SEED_CLIENT_JOURNEY_PLANS: readonly SeedClientJourneyPlan[] = Object.freeze([
  SEED_CLIENT_FINITE_PLAN,
  {
    // Retainer KPIs from the coordination seed: one approved actual, one `Unknown`.
    projectKey: SEED_KPI_RETAINER_PROJECT_KEY,
    leader: "ctoDesign",
    versions: [
      {
        draft: draft(
          "Design support this period",
          "Keep day-to-day design requests moving.",
          "Most requests of this period are closed. The turnaround figure follows once it is confirmed.",
        ),
        changeNote: null,
      },
    ],
    publishedDaysAgo: 0,
    unpublishedDraft: null,
    withdrawn: null,
    linkLabel: "Design support contact",
  },
  {
    // `requiresOwnerApproval`: the Director prepares the draft, only the owner may publish it.
    projectKey: SEED_STRATEGIC_PROJECT_KEY,
    leader: "directorDelivery",
    versions: [],
    publishedDaysAgo: 0,
    unpublishedDraft: draft(
      "Partnership plan ready for review",
      "Open the first partner store.",
      "The partnership terms are being drafted.",
      { milestones: [{ name: "Partnership terms agreed", publicTitle: "Terms agreed", visible: true }] },
    ),
    withdrawn: null,
    linkLabel: null,
  },
  {
    projectKey: SEED_SHARED_LAUNCH_PROJECT_KEY,
    leader: "directorDelivery",
    versions: [
      {
        draft: draft(
          "Launch assets are ready",
          "Launch the new brand on every channel.",
          "The concept and the photography are approved. The teaser video is in progress.",
          {
            nextAction: { owner: "agency", text: "Share the first cut of the teaser video.", dueInDays: 7 },
            milestones: [
              { name: "Launch concept approved", publicTitle: "Concept", visible: true },
              { name: "Launch assets ready", publicTitle: "Launch assets", visible: true },
              { name: "Launch live", publicTitle: "Launch day", visible: true },
            ],
          },
        ),
        changeNote: null,
      },
    ],
    publishedDaysAgo: SEED_STALE_PUBLISHED_DAYS_AGO,
    unpublishedDraft: null,
    withdrawn: null,
    linkLabel: "Launch contact",
  },
  {
    // The one project with seeded file evidence. It has no baseline, so its page has no progress basis.
    projectKey: SEED_DELIVERY_TASK_PROJECT_KEY,
    leader: "directorDelivery",
    versions: [
      {
        draft: draft(
          "Portal designs are ready to view",
          "Make the client portal easier to use.",
          "The first screens are ready. We are correcting the acceptance notes.",
          { links: [{ title: "Portal preview", url: "https://preview.example.test/portal" }] },
        ),
        changeNote: null,
      },
    ],
    publishedDaysAgo: 0,
    unpublishedDraft: null,
    withdrawn: { title: "Acceptance notes", link: "https://preview.example.test/portal-acceptance-notes" },
    linkLabel: "Portal contact",
  },
  {
    projectKey: SEED_CLIENT_ARCHIVED_PROJECT.key,
    leader: "directorDelivery",
    versions: [
      {
        draft: draft(
          "Kiosk support is complete",
          "Keep every visitor kiosk running.",
          "All support visits are done and accepted. This page is the final handover.",
          { links: [{ title: "Kiosk user guide", url: "https://preview.example.test/kiosk-guide" }] },
        ),
        changeNote: null,
      },
    ],
    publishedDaysAgo: 0,
    unpublishedDraft: null,
    withdrawn: null,
    linkLabel: "Final handover contact",
  },
]);

/**
 * The part of the coordination plan that must exist before the finite
 * project's `v1` publication: its start and first baseline. The full plan run
 * afterwards finds these receipts and goes on with the revision.
 */
export function seedFiniteFirstBaselinePlan(plan: SeedCoordinationPlan): SeedCoordinationPlan {
  return {
    projects: plan.projects
      .filter((project) => project.projectKey === SEED_CLIENT_FINITE_PLAN.projectKey)
      // Anything else planned for the project stays for the full run, after `v1`.
      .map((project) => ({
        ...project,
        baselines: project.baselines.slice(0, 1),
        periodKpis: [],
        healthOverride: null,
        pause: null,
      })),
    tasks: [],
    dependencies: [],
    handovers: [],
    commentAssignments: [],
  };
}

/** Receipt of the finite project's baseline revision (`v2`), written by the coordination seed. */
export const SEED_FINITE_REVISION_KEY = seedCoordinationKey(
  `project.${SEED_CLIENT_FINITE_PLAN.projectKey}`,
  "baseline.v2",
);
/** Receipt of the finite project's first publication, which must precede that revision. */
export const SEED_FINITE_FIRST_PUBLISH_KEY = seedClientJourneyKey(SEED_CLIENT_FINITE_PLAN.projectKey, "publish.v1");
