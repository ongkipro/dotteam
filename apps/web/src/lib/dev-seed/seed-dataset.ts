// Synthetic local workspace dataset (TASK-041, `dev.synthetic-seed`, AC-01,
// DEC-006). Public repository: `example.test` addresses and invented names
// only. `seed-synthetic.ts` writes it through the Batch 01 services; the
// Playwright `seed-*` helpers expose the personas.
//
// This module has no imports, so Node can load it directly through type
// stripping (tests/e2e/prepare-state.mjs) as well as through Vite and Vitest.

export type SeedTeamKey = "delivery" | "engineering" | "ops";

export type SeedPersonaKey =
  | "directorDelivery"
  | "ctoEngineering"
  | "staffDelivery"
  | "staffEngineering"
  | "staffOps"
  | "directorOps";

/** `owner` is the bootstrapped workspace owner; the others are seed personas. */
export type SeedAccountableOwner = SeedPersonaKey | "owner";

export interface SeedTeam {
  key: SeedTeamKey;
  name: string;
}

export interface SeedPersona {
  key: SeedPersonaKey;
  email: string;
  name: string;
  role: "director" | "cto" | "staff";
  /** Final membership status; `suspended` is reached through the TASK-051 suspension. */
  status: "active" | "suspended";
  teams: readonly SeedTeamKey[];
}

export interface SeedProject {
  /** Stable slug used in the create Idempotency-Key. */
  key: string;
  name: string;
  brief: string;
  teams: readonly SeedTeamKey[];
  owner: SeedAccountableOwner;
  reportingMode: "finite" | "retainer";
  requiresOwnerApproval: boolean;
  startDate: string | null;
  targetDate: string | null;
}

/** Owner the seed bootstraps when the database has none (the CLI on a fresh persist directory). */
export const SEED_OWNER = Object.freeze({
  email: "owner@example.test",
  name: "Seed Owner",
});

export const SEED_TEAMS: readonly SeedTeam[] = Object.freeze([
  { key: "delivery", name: "Delivery" },
  { key: "engineering", name: "Engineering" },
  { key: "ops", name: "Ops" },
]);

export const SEED_PERSONAS: readonly SeedPersona[] = Object.freeze([
  {
    key: "directorDelivery",
    email: "seed.director.delivery@example.test",
    name: "Dara Delivery Director",
    role: "director",
    status: "active",
    teams: ["delivery"],
  },
  {
    key: "ctoEngineering",
    email: "seed.cto.engineering@example.test",
    name: "Cato Engineering CTO",
    role: "cto",
    status: "active",
    teams: ["engineering"],
  },
  {
    key: "staffDelivery",
    email: "seed.staff.delivery@example.test",
    name: "Sasha Delivery Staff",
    role: "staff",
    status: "active",
    teams: ["delivery"],
  },
  {
    key: "staffEngineering",
    email: "seed.staff.engineering@example.test",
    name: "Sami Engineering Staff",
    role: "staff",
    status: "active",
    teams: ["engineering"],
  },
  {
    key: "staffOps",
    email: "seed.staff.ops@example.test",
    name: "Sol Ops Staff",
    role: "staff",
    status: "active",
    teams: ["ops"],
  },
  {
    key: "directorOps",
    email: "seed.director.ops@example.test",
    name: "Odin Ops Director",
    role: "director",
    status: "suspended",
    teams: ["ops"],
  },
]);

/** Persona whose suspension flags {@link SEED_NEEDS_OWNER_PROJECT_KEY} `needs_owner`. */
export const SEED_SUSPENDED_PERSONA_KEY: SeedPersonaKey = "directorOps";
export const SEED_SUSPENSION_REASON =
  "Synthetic seed: the Ops Director is suspended so one project needs an owner.";

/** Exactly 120 characters, the project name limit. */
export const SEED_LONG_PROJECT_NAME =
  "Regional Fulfilment Network Modernisation Programme for Synthetic Warehouses, Depots and Last-Mile Hub (Phase One Pilot)";

export const SEED_TWO_TEAM_PROJECT_KEY = "delivery-engineering-platform";
export const SEED_LONG_NAME_PROJECT_KEY = "delivery-long-name";
export const SEED_EMPTY_BRIEF_PROJECT_KEY = "delivery-empty-brief";
export const SEED_RETAINER_PROJECT_KEY = "delivery-retainer";
export const SEED_OWNER_APPROVAL_PROJECT_KEY = "engineering-owner-approval";
export const SEED_NEEDS_OWNER_PROJECT_KEY = "ops-needs-owner";

function project(
  key: string,
  name: string,
  teams: readonly SeedTeamKey[],
  owner: SeedAccountableOwner,
  extra: Partial<Pick<SeedProject, "brief" | "reportingMode" | "requiresOwnerApproval" | "startDate" | "targetDate">> = {},
): SeedProject {
  return {
    key,
    name,
    brief: extra.brief ?? `Synthetic brief for ${name}.`,
    teams,
    owner,
    reportingMode: extra.reportingMode ?? "finite",
    requiresOwnerApproval: extra.requiresOwnerApproval ?? false,
    startDate: extra.startDate ?? null,
    targetDate: extra.targetDate ?? null,
  };
}

const DELIVERY_NAMES = [
  "Client Portal Refresh",
  "Brand Guidelines Rollout",
  "Spring Campaign Microsite",
  "Partner Onboarding Kit",
  "Quarterly Report Design",
  "Event Signage Package",
  "Product Catalogue Update",
  "Newsletter Template Suite",
  "Retail Window Concepts",
] as const;

const ENGINEERING_NAMES = [
  "Payment Gateway Upgrade",
  "Search Index Rebuild",
  "Mobile App Accessibility Pass",
  "API Rate Limit Review",
  "Data Export Service",
  "Observability Dashboards",
  "Legacy Queue Retirement",
  "Load Test Harness",
] as const;

const OPS_NAMES = [
  "Office Network Refresh",
  "Laptop Fleet Renewal",
  "Vendor Contract Audit",
  "Facilities Booking Tool",
  "Backup Restore Drill",
  "Access Badge Migration",
  "Travel Policy Update",
  "Supplier Invoice Cleanup",
] as const;

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** ≥ 30 `draft` projects (Batch 01 has no lifecycle actions). */
export const SEED_PROJECTS: readonly SeedProject[] = Object.freeze([
  ...DELIVERY_NAMES.map((name) => project(`delivery-${slug(name)}`, name, ["delivery"], "directorDelivery")),
  project(SEED_LONG_NAME_PROJECT_KEY, SEED_LONG_PROJECT_NAME, ["delivery"], "directorDelivery"),
  project(SEED_EMPTY_BRIEF_PROJECT_KEY, "Untitled Discovery Sprint", ["delivery"], "directorDelivery", {
    brief: "",
  }),
  project(SEED_RETAINER_PROJECT_KEY, "Monthly Content Retainer", ["delivery"], "directorDelivery", {
    reportingMode: "retainer",
    startDate: "2027-01-04",
  }),
  project(SEED_TWO_TEAM_PROJECT_KEY, "Shared Delivery Platform", ["delivery", "engineering"], "directorDelivery", {
    startDate: "2027-01-11",
    targetDate: "2027-04-30",
  }),
  ...ENGINEERING_NAMES.map((name) => project(`engineering-${slug(name)}`, name, ["engineering"], "ctoEngineering")),
  project(SEED_OWNER_APPROVAL_PROJECT_KEY, "Core Platform Rewrite", ["engineering"], "ctoEngineering", {
    requiresOwnerApproval: true,
    targetDate: "2027-09-30",
  }),
  ...OPS_NAMES.map((name) => project(`ops-${slug(name)}`, name, ["ops"], "owner")),
  project(SEED_NEEDS_OWNER_PROJECT_KEY, "Warehouse Safety Review", ["ops"], "directorOps"),
]);
