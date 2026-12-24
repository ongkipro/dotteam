import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { SEED_COUNTS_SQL, type SeedTableCounts } from "../../src/lib/dev-seed/seed-counts";

// Node-side TASK-041 helpers: run `seed-synthetic-cli.mjs` and `wrangler d1`
// against a temporary `--persist-to` directory (local only, no remote
// bindings, nothing under apps/web/.wrangler).

export const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WRANGLER_BIN = join(WEB_ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
export const SEED_CLI = join(WEB_ROOT, "src", "lib", "dev-seed", "seed-synthetic-cli.mjs");

/** Synthetic test-only persona password for the CLI runs. */
export const SEED_CLI_TEST_PASSWORD = "synthetic-seed-cli-passphrase-1";

export interface ProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** The child env: this process's env without `DOTTEAM_SEED_PASSWORD`, plus `extra`. */
function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  if (!("DOTTEAM_SEED_PASSWORD" in extra)) {
    delete env.DOTTEAM_SEED_PASSWORD;
  }
  return env;
}

export function runNode(args: readonly string[], extraEnv: Record<string, string> = {}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: WEB_ROOT,
      env: childEnv(extraEnv),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

async function wrangler(args: readonly string[]): Promise<ProcessResult> {
  const result = await runNode([WRANGLER_BIN, ...args]);
  if (result.status !== 0) {
    throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result;
}

/** A new temporary persist directory with the apps/web/drizzle migrations applied. */
export async function createMigratedPersistDir(): Promise<string> {
  const persistTo = await mkdtemp(join(tmpdir(), "dotteam-seed-"));
  await wrangler(["d1", "migrations", "apply", "DB", "--local", "--persist-to", persistTo]);
  return persistTo;
}

export function removePersistDir(persistTo: string): Promise<void> {
  return rm(persistTo, { recursive: true, force: true });
}

export function d1Execute(persistTo: string, sql: string): Promise<ProcessResult> {
  return wrangler(["d1", "execute", "DB", "--local", "--persist-to", persistTo, "--json", "--command", sql]);
}

export async function d1Counts(persistTo: string): Promise<SeedTableCounts> {
  const { stdout } = await d1Execute(persistTo, SEED_COUNTS_SQL);
  const [statement] = JSON.parse(stdout) as { results: SeedTableCounts[] }[];
  const row = statement?.results[0];
  if (row === undefined) {
    throw new Error("wrangler d1 execute returned no count row");
  }
  return row;
}

export function runSeedCli(persistTo: string, password?: string): Promise<ProcessResult> {
  return runNode([SEED_CLI, "--persist-to", persistTo], password === undefined ? {} : { DOTTEAM_SEED_PASSWORD: password });
}

export interface SeedCliSummary {
  created: Record<string, number>;
  counts: SeedTableCounts;
  /** `/p/<token>` URLs of the links this run created; keep them out of assertion messages. */
  shareUrls: { project: string; path: string }[];
}

/** `text` for a failure message, with everything shaped like a share token (43 base64url characters) removed. */
export function withoutTokens(text: string): string {
  return text.replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, "<token>");
}

/** The JSON summary line the CLI prints on success. */
export function seedCliSummary(result: ProcessResult): SeedCliSummary {
  const line = result.stdout
    .split("\n")
    .map((text) => text.trim())
    .findLast((text) => text.startsWith("{"));
  if (line === undefined) {
    throw new Error(`seed CLI printed no summary: ${withoutTokens(result.stdout + result.stderr)}`);
  }
  return JSON.parse(line) as SeedCliSummary;
}
