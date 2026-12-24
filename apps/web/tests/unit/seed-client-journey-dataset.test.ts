import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_PUBLICATION_CADENCE_DAYS,
  clientDraftDeliverableSchema,
  createShareLinkRequestSchema,
} from "@dotteam/shared/contracts/client-journey";
import { describe, expect, it } from "vitest";
import {
  SEED_CLIENT_ARCHIVED_PROJECT,
  SEED_CLIENT_FINITE_PLAN,
  SEED_CLIENT_JOURNEY_PLANS,
  SEED_STALE_PUBLISHED_DAYS_AGO,
  seedFiniteFirstBaselinePlan,
} from "../../src/lib/dev-seed/seed-client-journey-dataset";
import { seedCoordinationPlan } from "../../src/lib/dev-seed/seed-coordination-dataset";
import { SEED_PERSONAS, SEED_PROJECTS } from "../../src/lib/dev-seed/seed-dataset";
import { WEB_ROOT } from "../helpers/seed-cli";

// TASK-107 client-journey seed plans and a scan of their source: synthetic
// text only, no stored token or hash, and no write that bypasses the services.

const TODAY = "2027-01-15";
const SEED_DIR = join(WEB_ROOT, "src", "lib", "dev-seed");

async function seedSources(): Promise<{ name: string; text: string }[]> {
  const files = (await readdir(SEED_DIR)).map((name) => join(SEED_DIR, name));
  for (const layer of ["unit", "integration", "helpers"]) {
    const dir = join(WEB_ROOT, "tests", layer);
    files.push(...(await readdir(dir)).filter((name) => name.startsWith("seed-")).map((name) => join(dir, name)));
  }
  return Promise.all(files.map(async (path) => ({ name: path.slice(WEB_ROOT.length), text: await readFile(path, "utf8") })));
}

describe("client-journey seed plans", () => {
  it("covers each required state once", () => {
    const plans = SEED_CLIENT_JOURNEY_PLANS;
    expect(new Set(plans.map((plan) => plan.projectKey)).size).toBe(plans.length);
    expect(plans.filter((plan) => plan.versions.length === 2)).toEqual([SEED_CLIENT_FINITE_PLAN]);
    expect(plans.filter((plan) => plan.withdrawn !== null)).toHaveLength(1);
    expect(plans.filter((plan) => plan.publishedDaysAgo > DEFAULT_PUBLICATION_CADENCE_DAYS)).toHaveLength(1);
    expect(SEED_STALE_PUBLISHED_DAYS_AGO).toBe(8);
    const drafts = plans.filter((plan) => plan.unpublishedDraft !== null);
    expect(drafts).toHaveLength(1);
    // The unpublished draft belongs to the owner-approval project and has nothing to share.
    expect(drafts[0]).toMatchObject({ versions: [], linkLabel: null });
    expect(SEED_PROJECTS.find((project) => project.key === drafts[0]?.projectKey)?.requiresOwnerApproval).toBe(true);
    for (const plan of plans) {
      expect(plan.linkLabel !== null, plan.projectKey).toBe(plan.versions.length > 0);
    }
  });

  it("keeps the archived project out of SEED_PROJECTS, on the Delivery team only and without milestones", () => {
    expect(SEED_PROJECTS.some((project) => project.key === SEED_CLIENT_ARCHIVED_PROJECT.key)).toBe(false);
    expect(SEED_PROJECTS.some((project) => project.name === SEED_CLIENT_ARCHIVED_PROJECT.name)).toBe(false);
    expect(SEED_CLIENT_ARCHIVED_PROJECT.teams).toEqual(["delivery"]);
    expect(SEED_CLIENT_ARCHIVED_PROJECT.reportingMode).toBe("retainer");
  });

  it("runs only the finite project's first baseline before its first publication", () => {
    const full = seedCoordinationPlan(TODAY);
    const first = seedFiniteFirstBaselinePlan(full);
    expect(first.projects.map((project) => project.projectKey)).toEqual([SEED_CLIENT_FINITE_PLAN.projectKey]);
    const [planned] = first.projects;
    const milestones = planned?.baselines.flatMap((baseline) => baseline.addMilestones) ?? [];
    expect(planned?.baselines).toHaveLength(1);
    expect(milestones.filter((row) => row.verify).reduce((sum, row) => sum + row.weight, 0)).toBe(50);
    expect(milestones.flatMap((row) => row.taskKeys)).toEqual([]);
    expect([first.tasks, first.dependencies, first.handovers, first.commentAssignments]).toEqual([[], [], [], []]);
    expect(full.projects.find((project) => project.projectKey === SEED_CLIENT_FINITE_PLAN.projectKey)?.baselines).toHaveLength(2);
  });

  it("names planned milestones, valid links and labels, and only synthetic text", () => {
    const coordination = new Map(seedCoordinationPlan(TODAY).projects.map((project) => [project.projectKey, project]));
    const personaNames = SEED_PERSONAS.map((persona) => persona.name);
    for (const plan of SEED_CLIENT_JOURNEY_PLANS) {
      const names = (coordination.get(plan.projectKey)?.baselines ?? []).flatMap((baseline) =>
        baseline.addMilestones.map((row) => row.name),
      );
      const drafts = [...plan.versions.map((version) => version.draft), ...(plan.unpublishedDraft === null ? [] : [plan.unpublishedDraft])];
      for (const draft of drafts) {
        for (const row of draft.milestones) {
          expect(names, plan.projectKey).toContain(row.name);
          expect(row.publicTitle !== "", row.name).toBe(row.visible);
        }
        for (const link of draft.links) {
          expect(clientDraftDeliverableSchema.safeParse({ kind: "link", ...link }).success, link.title).toBe(true);
        }
      }
      if (plan.linkLabel !== null) {
        expect(createShareLinkRequestSchema.safeParse({ label: plan.linkLabel }).success, plan.linkLabel).toBe(true);
      }
      const text = JSON.stringify(plan);
      const hosts = [...text.matchAll(/https:\/\/([^/"]+)/g)].map((match) => match[1]);
      expect(hosts.every((host) => host?.endsWith(".example.test")), plan.projectKey).toBe(true);
      // Client-facing text never names a workspace member.
      expect(personaNames.some((name) => text.includes(name)), plan.projectKey).toBe(false);
    }
  });
});

describe("client-journey seed source", () => {
  it("holds no 43-character token literal, share path or 64-character hash", async () => {
    const sources = await seedSources();
    expect(sources.map((source) => source.name)).toEqual(
      expect.arrayContaining(["src/lib/dev-seed/seed-client-journey.ts", "src/lib/dev-seed/seed-client-journey-dataset.ts"]),
    );
    for (const { name, text } of sources) {
      const literals = [...text.matchAll(/(["'`/])([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g)];
      expect(literals.length, name).toBe(0);
      expect(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i.test(text), name).toBe(false);
    }
  });

  it("writes only through the services and logs nothing", async () => {
    for (const { name, text } of await seedSources()) {
      if (!name.startsWith("src/lib/dev-seed/seed-client-journey")) {
        continue;
      }
      const code = text.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, "");
      expect(/\.(insert|update|delete)\(|\b(INSERT|UPDATE|DELETE)\b|\.prepare\(|\.batch\(|\bconsole\b/.test(code), name).toBe(false);
    }
  });
});
