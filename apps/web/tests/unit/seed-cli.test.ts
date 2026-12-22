import { afterAll, describe, expect, it } from "vitest";
import { seedCoordinationPlan } from "../../src/lib/dev-seed/seed-coordination-dataset";
import { SEED_PERSONAS, SEED_SUSPENDED_PERSONA_KEY } from "../../src/lib/dev-seed/seed-dataset";
import {
  SEED_CLI,
  SEED_CLI_TEST_PASSWORD,
  createMigratedPersistDir,
  d1Counts,
  d1Execute,
  removePersistDir,
  runNode,
  runSeedCli,
  seedCliSummary,
} from "../helpers/seed-cli";

// TASK-041/TASK-066/TASK-085 `seed-synthetic-cli.mjs` against temporary `--persist-to`
// directories: idempotent exit 0 twice with equal counts; non-zero and
// nothing written without the password variable, with a foreign member, or
// with an Ops Director suspended by an older seed (`NEEDS_FRESH_STATE`).

const CLI_TIMEOUT_MS = 180_000;

function seedCoordinationBaselineCount(): number {
  return seedCoordinationPlan("2027-01-15").projects.reduce((sum, plan) => sum + plan.baselines.length, 0);
}
const persistDirs: string[] = [];

async function newPersistDir(): Promise<string> {
  const persistTo = await createMigratedPersistDir();
  persistDirs.push(persistTo);
  return persistTo;
}

afterAll(async () => {
  await Promise.all(persistDirs.map(removePersistDir));
});

describe("seed-synthetic-cli.mjs", () => {
  it(
    "exits 0 twice with equal counts and creates nothing the second time",
    async () => {
      const persistTo = await newPersistDir();
      const first = await runSeedCli(persistTo, SEED_CLI_TEST_PASSWORD);
      expect(first.status, first.stderr).toBe(0);
      const second = await runSeedCli(persistTo, SEED_CLI_TEST_PASSWORD);
      expect(second.status, second.stderr).toBe(0);

      const firstSummary = seedCliSummary(first);
      const secondSummary = seedCliSummary(second);
      expect(firstSummary.counts.member).toBe(SEED_PERSONAS.length + 1);
      expect(firstSummary.counts.project).toBeGreaterThanOrEqual(30);
      // TASK-066 daily-execution data through the Batch 02 services.
      expect(firstSummary.counts.task).toBeGreaterThanOrEqual(120);
      expect(firstSummary.counts.daily_checkin).toBe(1);
      expect(firstSummary.counts.project_update).toBe(2);
      // Node cannot stream an upload to R2 (no `FixedLengthStream`): URL evidence only.
      expect(firstSummary.counts.file_object).toBe(0);
      expect(firstSummary.counts.task_evidence).toBeGreaterThan(0);
      // TASK-085 coordination data through the Batch 03 services, also from Node.
      expect(firstSummary.counts.project_baseline).toBe(seedCoordinationBaselineCount());
      expect(firstSummary.counts.handover).toBeGreaterThanOrEqual(4);
      expect(firstSummary.counts.comment_assignment).toBe(3);
      expect(firstSummary.counts.task_dependency).toBe(2);
      expect(Object.values(secondSummary.created).every((count) => count === 0)).toBe(true);
      expect(secondSummary.counts).toEqual(firstSummary.counts);
      expect(await d1Counts(persistTo)).toEqual(firstSummary.counts);
    },
    CLI_TIMEOUT_MS,
  );

  it(
    "exits non-zero without writing when DOTTEAM_SEED_PASSWORD is missing",
    async () => {
      const persistTo = await newPersistDir();
      const before = await d1Counts(persistTo);
      const result = await runSeedCli(persistTo);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("DOTTEAM_SEED_PASSWORD");
      expect(await d1Counts(persistTo)).toEqual(before);
      expect(before.user).toBe(0);
    },
    CLI_TIMEOUT_MS,
  );

  it(
    "never takes the password from an argument",
    async () => {
      const persistTo = await newPersistDir();
      for (const args of [
        ["--persist-to", persistTo, "--password", SEED_CLI_TEST_PASSWORD],
        ["--persist-to", persistTo, `--password=${SEED_CLI_TEST_PASSWORD}`],
        ["--persist-to", persistTo, SEED_CLI_TEST_PASSWORD],
      ]) {
        const result = await runNode([SEED_CLI, ...args]);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("invalid arguments");
        expect(result.stdout + result.stderr).not.toContain(SEED_CLI_TEST_PASSWORD);
      }
      expect((await d1Counts(persistTo)).user).toBe(0);
    },
    CLI_TIMEOUT_MS,
  );

  it(
    "exits non-zero without writing when a foreign member exists",
    async () => {
      const persistTo = await newPersistDir();
      await d1Execute(
        persistTo,
        "INSERT INTO user (id, name, email, email_verified) VALUES ('cli-foreign', 'Foreign Person', 'foreign@example.test', 0); " +
          "INSERT INTO member (id, user_id, role, status) VALUES ('member-cli-foreign', 'cli-foreign', 'staff', 'active');",
      );
      const before = await d1Counts(persistTo);
      const result = await runSeedCli(persistTo, SEED_CLI_TEST_PASSWORD);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("UNEXPECTED_MEMBERS");
      expect(await d1Counts(persistTo)).toEqual(before);
      expect(before).toMatchObject({ user: 1, member: 1, project: 0, team: 0 });
    },
    CLI_TIMEOUT_MS,
  );

  it(
    "exits non-zero without writing when the Ops Director was suspended before this seed (NEEDS_FRESH_STATE)",
    async () => {
      const persistTo = await newPersistDir();
      const directorOps = SEED_PERSONAS.find((persona) => persona.key === SEED_SUSPENDED_PERSONA_KEY);
      await d1Execute(
        persistTo,
        `INSERT INTO user (id, name, email, email_verified) VALUES ('cli-director-ops', 'Older Seed', '${directorOps?.email ?? ""}', 0); ` +
          `INSERT INTO member (id, user_id, role, status) VALUES ('member-cli-director-ops', 'cli-director-ops', '${directorOps?.role ?? ""}', 'suspended');`,
      );
      const before = await d1Counts(persistTo);
      const result = await runSeedCli(persistTo, SEED_CLI_TEST_PASSWORD);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("NEEDS_FRESH_STATE");
      expect(result.stderr).toContain("delete it");
      expect(result.stdout).not.toContain('"counts"');
      expect(await d1Counts(persistTo)).toEqual(before);
      expect(before).toMatchObject({ user: 1, member: 1, project: 0, team: 0, task: 0 });
    },
    CLI_TIMEOUT_MS,
  );
});
