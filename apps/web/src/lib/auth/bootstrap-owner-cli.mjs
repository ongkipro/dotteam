// Local-only first-owner bootstrap command (TASK-007, DEC-030, DEC-032).
//
//   DOTTEAM_BOOTSTRAP_OWNER_PASSWORD=... \
//     pnpm --dir apps/web run auth:bootstrap-owner -- --email <email> --name <name>
//
// Inject the password with `secrets-env run`; it is never a command-line
// argument. Writes to the local persisted D1 (`.wrangler/state/v3`) that
// `pnpm run dev` and `wrangler d1 ... --local` use; apply migrations first with
// `pnpm --dir apps/web exec wrangler d1 migrations apply DB --local`.
// Remote bindings are disabled. Refuses when any owner already exists.
import console from "node:console";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { hashPassword } from "better-auth/crypto";
import { getPlatformProxy } from "wrangler";
import { bootstrapOwner } from "./bootstrap-owner.ts";

const PASSWORD_ENV = "DOTTEAM_BOOTSTRAP_OWNER_PASSWORD";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
  },
  strict: true,
});

const password = process.env[PASSWORD_ENV];
if (!values.email || !values.name || !password) {
  console.error(
    `usage: ${PASSWORD_ENV}=<password> auth:bootstrap-owner --email <email> --name <name>`,
  );
  process.exit(2);
}

const proxy = await getPlatformProxy({
  configPath: fileURLToPath(new URL("../../../wrangler.jsonc", import.meta.url)),
  envFiles: [],
  persist: true,
  remoteBindings: false,
});

try {
  const result = await bootstrapOwner(
    proxy.env.DB,
    { email: values.email, name: values.name, password },
    { hashPassword },
  );
  if (!result.ok) {
    console.error("refused: an owner already exists");
    process.exitCode = 1;
  } else {
    console.log(`owner created: user ${result.userId}, member ${result.memberId}`);
  }
} finally {
  await proxy.dispose();
}
