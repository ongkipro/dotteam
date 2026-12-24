// Local-only synthetic workspace seed (TASK-041, DEC-006, DEC-030).
//
//   pnpm --dir apps/web exec wrangler d1 migrations apply DB --local --persist-to <dir>
//   secrets-env run -- env DOTTEAM_SEED_PASSWORD=... \
//     node apps/web/src/lib/dev-seed/seed-synthetic-cli.mjs --persist-to <dir>
//
// `<dir>` is a wrangler `--persist-to` directory (the D1 state lives in
// `<dir>/v3`); apply the migrations to it first. The password of every seed
// persona (and of the owner, when the directory has none) comes only from
// `DOTTEAM_SEED_PASSWORD`, never from an argument. Remote bindings are off and
// no `.dev.vars` or `.env` file is read. The seed refuses, writing nothing,
// when a member other than the owner and the seed personas exists; it is
// idempotent, so a second run writes nothing. Node cannot run the upload
// service's streaming R2 write (`FixedLengthStream`), so no `files` binding is
// passed, the daily-execution data carries URL evidence only (TASK-066) and the
// withdrawn client deliverable is a link (TASK-107). Prints one JSON line on
// stdout: the rows created, the table counts and `shareUrls`, the `/p/<token>`
// URLs of the client share links this run created. That line is the only place
// they are ever shown (a second run prints `[]`), so do not redirect it into a
// shared log. Delete the directory to reset.
import console from "node:console";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import { hashPassword } from "better-auth/crypto";
import { runnerImport } from "vite";
import { getPlatformProxy } from "wrangler";

const PASSWORD_ENV = "DOTTEAM_SEED_PASSWORD";
const USAGE = `usage: ${PASSWORD_ENV}=<password> node seed-synthetic-cli.mjs --persist-to <dir>`;

const webRoot = fileURLToPath(new URL("../../../", import.meta.url));

let values;
try {
  ({ values } = parseArgs({ options: { "persist-to": { type: "string" } }, strict: true }));
} catch (error) {
  // Never echo the rejected token: a password typed as an argument would
  // otherwise reach stderr through Node's "Unexpected argument '<value>'".
  const code = error instanceof Error && "code" in error ? String(error.code) : "ERR_PARSE_ARGS";
  console.error(`refused: invalid arguments (${code}); only --persist-to is accepted\n${USAGE}`);
  process.exit(2);
}

const persistArgument = values["persist-to"];
const password = process.env[PASSWORD_ENV];
if (!persistArgument || !password) {
  console.error(`refused: --persist-to and ${PASSWORD_ENV} are required\n${USAGE}`);
  process.exit(2);
}
const persistTo = resolve(persistArgument);
if (!existsSync(persistTo)) {
  console.error(
    `refused: ${persistTo} does not exist; apply the migrations first with ` +
      "`wrangler d1 migrations apply DB --local --persist-to <dir>`",
  );
  process.exit(2);
}

// The seed and the services it calls are TypeScript with extensionless
// imports; Vite's module runner loads them (and the `@dotteam/shared` source)
// for Node. The proxy's `DB` is a local D1, so the services run unchanged.
const { module: seed } = await runnerImport(join(webRoot, "src/lib/dev-seed/seed-synthetic.ts"), {
  root: webRoot,
  logLevel: "error",
  environments: { inline: { resolve: { noExternal: ["@dotteam/shared"] } } },
});

const proxy = await getPlatformProxy({
  configPath: join(webRoot, "wrangler.jsonc"),
  // Same layout as `wrangler d1 ... --local --persist-to <dir>` (`<dir>/v3`).
  persist: { path: join(persistTo, "v3") },
  remoteBindings: false,
  // A non-empty list replaces the default `.dev.vars`/`.env` lookup; the file
  // does not exist, so no local secret file is read.
  envFiles: [join(persistTo, ".env.absent")],
});

try {
  const result = await seed.seedSyntheticWorkspace(proxy.env.DB, { password }, { hashPassword });
  if (!result.ok) {
    const detail =
      result.reason === "UNEXPECTED_MEMBERS"
        ? `${result.unexpectedCount} user(s) other than the owner and the seed personas exist`
        : result.reason === "PASSWORD_INVALID"
          ? `${PASSWORD_ENV} must be 12-128 characters`
          : result.reason === "NEEDS_FRESH_STATE"
            ? "the directory holds an older seed; delete it, apply the migrations and seed again"
            : "the owner is not active";
    console.error(`refused (${result.reason}): ${detail}; nothing was written`);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ created: result.created, counts: result.counts, shareUrls: result.shareUrls }));
  }
} catch (error) {
  console.error(`seed failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await proxy.dispose();
}
