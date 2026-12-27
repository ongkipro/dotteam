import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// REPAIR-E2E-SHARDS: the rules that decide PASS or FAIL in
// `tests/e2e/run-shards.mjs`, and what separates one Playwright run from
// another. The sharded run itself is the `e2e-shards` check.

interface RunTest {
  id: string;
  file: string;
  title: string;
  runs: string[];
  groups: string[];
}

interface RunnerModule {
  assignSpecs(weights: Map<string, number>, count: number): string[][];
  testsOf(report: unknown): RunTest[];
  findProblems(listed: RunTest[], shards: { shard: number; end: string; tests: RunTest[] }[]): string[];
}

const SCRIPT_URL = new URL("../e2e/run-shards.mjs", import.meta.url).href;
const runner = (await import(SCRIPT_URL)) as RunnerModule;

const ran = (id: string, more: Partial<RunTest> = {}): RunTest => ({
  id,
  file: "a.spec.ts",
  title: `a.spec.ts › ${id}`,
  runs: ["passed"],
  groups: [],
  ...more,
});
const shard = (number: number, tests: RunTest[], end = "exit 0") => ({ shard: number, end, tests });
const listed = [ran("one", { runs: [] }), ran("two", { runs: [] })];

describe("findProblems", () => {
  it("is empty when every listed test ran once and passed", () => {
    expect(runner.findProblems(listed, [shard(1, [ran("one")]), shard(2, [ran("two")])])).toEqual([]);
  });

  it.each([
    ["a failed test", [ran("two", { runs: ["failed"] })], "failed: a.spec.ts › two"],
    ["a test over its time limit", [ran("two", { runs: ["timedOut"] })], "timedOut: a.spec.ts › two"],
    ["a skipped test", [ran("two", { runs: ["skipped"] })], "skipped: a.spec.ts › two"],
    ["a test no shard reported", [], "missing: a.spec.ts › two"],
    ["a test that was reported but never ran", [ran("two", { runs: [] })], "missing: a.spec.ts › two"],
    ["a test that ran in two shards", [ran("one"), ran("two")], "repeated: a.spec.ts › one"],
    ["a test that passed on a retry", [ran("two", { runs: ["failed", "passed"] })], "repeated: a.spec.ts › two"],
    ["a test outside the list", [ran("two"), ran("three")], "not listed: a.spec.ts › three"],
  ])("names %s", (_case, tests, problem) => {
    expect(runner.findProblems(listed, [shard(1, [ran("one")]), shard(2, tests)])).toEqual([problem]);
  });

  it("does not pass without a test", () => {
    expect(runner.findProblems([], [])).toEqual(["no test listed"]);
  });

  it("names a shard that did not end with exit 0, also when all its tests passed", () => {
    const shards = [shard(1, [ran("one")], "SIGKILL"), shard(2, [ran("two")], "exit 1")];
    expect(runner.findProblems(listed, shards)).toEqual(["shard 1 ended with SIGKILL", "shard 2 ended with exit 1"]);
  });

  it("names a snapshot group that two shards wrote, not one that a single shard wrote twice", () => {
    const groups = (...names: string[]) => ({ groups: names });
    const own = [shard(1, [ran("one", groups("inbox", "inbox")), ran("two", groups("inbox"))])];
    expect(runner.findProblems(listed, own)).toEqual([]);
    const shared = [shard(1, [ran("one", groups("inbox"))]), shard(2, [ran("two", groups("inbox"))])];
    expect(runner.findProblems(listed, shared)).toEqual([expect.stringMatching(/^snapshot group inbox written by shards 1 and 2/)]);
  });
});

describe("assignSpecs", () => {
  const weights = new Map([
    ["a.spec.ts", 5],
    ["member-admin-links.spec.ts", 4],
    ["member-admin-settings.spec.ts", 4],
    ["new.spec.ts", 1],
    ["session-auth-pages.spec.ts", 3],
    ["session-boundary.spec.ts", 1],
  ]);

  it.each([1, 2, 3, 8])("puts every spec file in exactly one of %i shards, none empty", (count) => {
    const shards = runner.assignSpecs(weights, count);
    expect(shards.flat().sort()).toEqual([...weights.keys()]);
    expect(shards.length).toBe(Math.min(count, 4));
    expect(shards.every((files) => files.length > 0)).toBe(true);
  });

  it("keeps the specs that write one snapshot group together and balances the rest", () => {
    expect(runner.assignSpecs(weights, 2)).toEqual([
      ["member-admin-links.spec.ts", "member-admin-settings.spec.ts", "new.spec.ts"],
      ["a.spec.ts", "session-auth-pages.spec.ts", "session-boundary.spec.ts"],
    ]);
  });
});

describe("testsOf", () => {
  it("reads nested tests with their full title, the status of each run and their snapshot groups", () => {
    const spec = (id: string, title: string, test: object) => ({ id, title, tests: [test] });
    const report = {
      suites: [
        {
          title: "a.spec.ts",
          specs: [spec("one", "first", { status: "flaky", results: [{ status: "failed" }, { status: "passed" }], annotations: [] })],
          suites: [
            {
              title: "group",
              specs: [
                spec("two", "second", {
                  status: "skipped",
                  results: [],
                  annotations: [{ type: "serial" }, { type: "ui-gate-group", description: "inbox" }],
                }),
              ],
            },
          ],
        },
      ],
    };
    expect(runner.testsOf(report)).toEqual([
      { id: "one", file: "a.spec.ts", title: "a.spec.ts › first", runs: ["failed", "passed"], groups: [] },
      { id: "two", file: "a.spec.ts", title: "a.spec.ts › group › second", runs: [], groups: ["inbox"] },
    ]);
  });
});

describe("command line", () => {
  // Started through a symlinked folder, where an entry point check that compares
  // plain paths would skip the run and still exit 0.
  const folder = mkdtempSync(join(tmpdir(), "run-shards-"));
  symlinkSync(fileURLToPath(new URL("../e2e", import.meta.url)), join(folder, "e2e"));
  afterAll(() => rmSync(folder, { recursive: true }));

  it.each(["0", "9", "--grep=inbox", "inbox-screen.spec.ts:12"])("refuses %s and exits 2", (argument) => {
    const { status, stderr } = spawnSync(process.execPath, [join(folder, "e2e", "run-shards.mjs"), argument], { encoding: "utf8" });
    expect(stderr).toMatch(/^usage: /m);
    expect(status).toBe(2);
  });
});

describe("one Playwright run", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function runOf(shard?: string) {
    vi.stubEnv("DOTTEAM_E2E_SHARD", shard);
    vi.resetModules();
    const { default: config } = await import("../../playwright.config");
    const { E2E_STATE_PATH } = await import("../e2e/helpers/e2e-instance");
    const server = config.webServer as { command: string; url: string; env: Record<string, string> };
    return { config, server, statePath: E2E_STATE_PATH };
  }

  it("without a shard builds and keeps port 4173, its state directory, one worker and no retry", async () => {
    const { config, server, statePath } = await runOf();
    expect(statePath).toBe(".wrangler/e2e-state");
    expect(server.env.BETTER_AUTH_URL).toBe("http://localhost:4173");
    expect(server.command).toBe(
      "pnpm exec vite build && node tests/e2e/prepare-state.mjs && pnpm exec vite preview --mode e2e --port 4173 --strictPort",
    );
    expect(config).toMatchObject({ workers: 1, retries: 0 });
  });

  it("gives every shard its own port, origin and state directory, and no build of its own", async () => {
    const seen = new Set<string>();
    for (const shard of ["1", "2", "3", "4", "5", "6", "7", "8"]) {
      const { config, server, statePath } = await runOf(shard);
      const origin = `http://localhost:418${shard}`;
      expect(config.use?.baseURL).toBe(origin);
      expect(server.url).toBe(`${origin}/api/health`);
      expect(server.env.BETTER_AUTH_URL).toBe(origin);
      expect(server.command).toContain(`--port 418${shard} --strictPort`);
      expect(server.command).not.toContain("vite build");
      expect(config).toMatchObject({ workers: 1, retries: 0 });
      seen.add(statePath);
    }
    expect(seen.size).toBe(8);
    expect(seen).not.toContain(".wrangler/e2e-state");
  });

  it.each(["9", "-1", "1.5", "one"])("refuses shard %s", async (shard) => {
    await expect(runOf(shard)).rejects.toThrow("DOTTEAM_E2E_SHARD must be a shard number from 1 to 8");
  });
});
