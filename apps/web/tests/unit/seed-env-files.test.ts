import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { afterAll, describe, expect, it } from "vitest";
import { SEED_CLI, WEB_ROOT } from "../helpers/seed-cli";

// TASK-041 (fix carried from TASK-032): `getPlatformProxy({ envFiles: [] })`
// still reads `.dev.vars`; only a non-empty list of absent files keeps the
// local CLIs from loading a secret file. Proven on a synthetic temporary
// `.dev.vars`; the real apps/web/.dev.vars is never read.

const LOCAL_PROXY_SCRIPTS = [
  join(WEB_ROOT, "src", "lib", "auth", "bootstrap-owner-cli.mjs"),
  SEED_CLI,
  join(WEB_ROOT, "tests", "e2e", "prepare-state.mjs"),
];

const probeDirs: string[] = [];

afterAll(async () => {
  await Promise.all(probeDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function probeValue(envFiles: string[] | undefined): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), "dotteam-env-files-"));
  probeDirs.push(dir);
  await writeFile(join(dir, "wrangler.jsonc"), JSON.stringify({ name: "env-files-probe", compatibility_date: "2026-12-01" }));
  await writeFile(join(dir, ".dev.vars"), "SEED_ENV_PROBE=synthetic-dev-vars-value\n");
  const proxy = await getPlatformProxy<Record<string, unknown>>({
    configPath: join(dir, "wrangler.jsonc"),
    persist: false,
    remoteBindings: false,
    ...(envFiles === undefined ? {} : { envFiles: envFiles.map((file) => join(dir, file)) }),
  });
  try {
    return proxy.env.SEED_ENV_PROBE;
  } finally {
    await proxy.dispose();
  }
}

describe("getPlatformProxy envFiles", () => {
  it(
    "reads .dev.vars for an empty list but not for a non-empty list of absent files",
    async () => {
      expect(await probeValue([])).toBe("synthetic-dev-vars-value");
      expect(await probeValue([".env.absent"])).toBeUndefined();
    },
    60_000,
  );

  it.each(LOCAL_PROXY_SCRIPTS)("%s passes a non-empty envFiles list of an absent file", async (script) => {
    const source = await readFile(script, "utf8");
    expect(source).toContain("getPlatformProxy({");
    expect(source).not.toMatch(/envFiles:\s*\[\s*\]/);
    expect(source).toMatch(/envFiles:\s*\[[^\]\s]/);
    expect(source).toContain(".env.absent");
  });

  it("points bootstrap-owner-cli.mjs at a file that does not exist", () => {
    expect(existsSync(join(WEB_ROOT, ".wrangler", "state", ".env.absent"))).toBe(false);
  });
});
