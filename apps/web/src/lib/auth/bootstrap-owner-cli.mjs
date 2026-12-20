// Local-only first-owner bootstrap and owner break-glass command (TASK-007,
// TASK-008, DEC-030, DEC-032).
//
//   DOTTEAM_BOOTSTRAP_OWNER_PASSWORD=... \
//     pnpm --dir apps/web run auth:bootstrap-owner -- --email <email> --name <name>
//
//   DOTTEAM_BOOTSTRAP_OWNER_PASSWORD=<new password> \
//     pnpm --dir apps/web run auth:bootstrap-owner -- --break-glass --email <owner email> --reason <why>
//
// Inject the password with `secrets-env run`; it is never a command-line
// argument. Writes to the local persisted D1 (`.wrangler/state/v3`) that
// `pnpm run dev` and `wrangler d1 ... --local` use; apply migrations first with
// `pnpm --dir apps/web exec wrangler d1 migrations apply DB --local`.
// Remote bindings are disabled. Bootstrap refuses when any owner already
// exists. Break-glass sets a new owner password, ends every owner session and
// writes an audited, reasoned `identity.owner_break_glass` event.
import console from "node:console";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { hashPassword } from "better-auth/crypto";
import { getPlatformProxy } from "wrangler";
import { bootstrapOwner, breakGlassOwner } from "./bootstrap-owner.ts";

const PASSWORD_ENV = "DOTTEAM_BOOTSTRAP_OWNER_PASSWORD";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    "break-glass": { type: "boolean", default: false },
    reason: { type: "string" },
  },
  strict: true,
});

const breakGlass = values["break-glass"];
const password = process.env[PASSWORD_ENV];
const missingArguments = breakGlass
  ? !values.email || !values.reason || !password
  : !values.email || !values.name || !password;
if (missingArguments) {
  console.error(
    `usage: ${PASSWORD_ENV}=<password> auth:bootstrap-owner --email <email> --name <name>\n` +
      `       ${PASSWORD_ENV}=<new password> auth:bootstrap-owner --break-glass --email <owner email> --reason <why>`,
  );
  process.exit(2);
}

const proxy = await getPlatformProxy({
  configPath: fileURLToPath(new URL("../../../wrangler.jsonc", import.meta.url)),
  // A non-empty list replaces the default `.dev.vars`/`.env` lookup (an empty
  // list still reads them); the file does not exist, so no local secret file
  // is read.
  envFiles: [fileURLToPath(new URL("../../../.wrangler/state/.env.absent", import.meta.url))],
  persist: true,
  remoteBindings: false,
});

try {
  if (breakGlass) {
    const result = await breakGlassOwner(
      proxy.env.DB,
      { email: values.email, password, reason: values.reason },
      { hashPassword },
    );
    if (!result.ok) {
      console.error("refused: no owner has that email");
      process.exitCode = 1;
    } else {
      console.log(
        `owner password reset: user ${result.userId}, ${result.sessionsEnded} session(s) ended, audit ${result.auditEventId}`,
      );
    }
  } else {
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
  }
} finally {
  await proxy.dispose();
}
