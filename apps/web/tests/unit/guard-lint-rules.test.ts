import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// TASK-034 `delivery.static-guards`: every guard in apps/web/eslint.config.js
// runs through ESLint#lintText against inline snippets; no fixture file lands
// under src/ or worker/.
const APP_DIR = fileURLToPath(new URL("../../", import.meta.url));

type GuardRule = "no-restricted-imports" | "no-restricted-syntax";

interface FailingSnippet {
  name: string;
  filePath: string;
  code: string;
  rule: GuardRule;
  tag: string;
}

interface PassingSnippet {
  name: string;
  filePath: string;
  code: string;
}

const APP_FILE = "src/app/guard-probe.tsx";
const LIB_FILE = "src/lib/guard-probe.ts";
const WORKER_FILE = "worker/guard-probe.ts";
const SESSION_READER_FILE = "worker/auth.ts";
const SCRIPT_FILE = "src/lib/auth/guard-probe.mjs";

const AUTH_DECLARATION =
  "declare const auth: { api: Record<string, (input: unknown) => Promise<unknown>>; handler: (request: Request) => Promise<Response> };\n";

const FAILING: FailingSnippet[] = [
  // DEC-029 (2), DEC-032 (5): Radix is the single headless primitive library.
  {
    name: "@base-ui/react root import",
    filePath: APP_FILE,
    code: 'import { Dialog } from "@base-ui/react";\nexport const ui = Dialog;\n',
    rule: "no-restricted-imports",
    tag: "[guard:base-ui]",
  },
  {
    name: "@base-ui/react deep import",
    filePath: APP_FILE,
    code: 'import { Popover } from "@base-ui/react/popover";\nexport const ui = Popover;\n',
    rule: "no-restricted-imports",
    tag: "[guard:base-ui]",
  },
  {
    name: "@base-ui/react re-export",
    filePath: APP_FILE,
    code: 'export { Menu } from "@base-ui/react/menu";\n',
    rule: "no-restricted-imports",
    tag: "[guard:base-ui]",
  },
  // DEC-029 (3): zero AI-slop icons.
  ...["Sparkles", "Sparkle", "Stars", "Wand", "Wand2", "WandSparkles"].map(
    (icon): FailingSnippet => ({
      name: `lucide-react named ${icon}`,
      filePath: APP_FILE,
      code: `import { ${icon} } from "lucide-react";\nexport const icon = ${icon};\n`,
      rule: "no-restricted-imports",
      tag: "[guard:ai-icon]",
    }),
  ),
  ...["SparklesIcon", "LucideSparkle", "StarsIcon", "LucideStars", "WandIcon", "LucideWand2"].map(
    (icon): FailingSnippet => ({
      name: `lucide-react export alias ${icon}`,
      filePath: APP_FILE,
      code: `import { ${icon} } from "lucide-react";\nexport const icon = ${icon};\n`,
      rule: "no-restricted-imports",
      tag: "[guard:ai-icon]",
    }),
  ),
  {
    name: "lucide-react renamed import (Sparkles as Glow)",
    filePath: APP_FILE,
    code: 'import { Sparkles as Glow } from "lucide-react";\nexport const icon = Glow;\n',
    rule: "no-restricted-imports",
    tag: "[guard:ai-icon]",
  },
  {
    name: "lucide-react namespace import (reaches Icons.Sparkles)",
    filePath: APP_FILE,
    code: 'import * as Icons from "lucide-react";\nexport const icons = Icons;\n',
    rule: "no-restricted-imports",
    tag: "[guard:ai-icon]",
  },
  {
    name: "lucide-react re-export of Stars",
    filePath: APP_FILE,
    code: 'export { Stars } from "lucide-react";\n',
    rule: "no-restricted-imports",
    tag: "[guard:ai-icon]",
  },
  {
    name: "lucide-react/icons named WandSparkles",
    filePath: APP_FILE,
    code: 'import { WandSparkles } from "lucide-react/icons";\nexport const icon = WandSparkles;\n',
    rule: "no-restricted-imports",
    tag: "[guard:ai-icon]",
  },
  {
    name: "lucide-react deep icon path sparkles",
    filePath: APP_FILE,
    code: 'import Glow from "lucide-react/dist/esm/icons/sparkles.mjs";\nexport const icon = Glow;\n',
    rule: "no-restricted-imports",
    tag: "[guard:ai-icon]",
  },
  {
    name: "lucide-react deep icon path wand",
    filePath: APP_FILE,
    code: 'import Magic from "lucide-react/icons/wand";\nexport const icon = Magic;\n',
    rule: "no-restricted-imports",
    tag: "[guard:ai-icon]",
  },
  // DEC-029 (5): ISO-8601 strftime timestamps only.
  {
    name: "string literal with datetime(",
    filePath: LIB_FILE,
    code: "export const expired = \"SELECT id FROM session WHERE expires_at < datetime('now')\";\n",
    rule: "no-restricted-syntax",
    tag: "[guard:sql-timestamp]",
  },
  {
    name: "string literal with uppercase DATETIME (",
    filePath: WORKER_FILE,
    code: "export const window = 'DATETIME (\\'now\\', \\'-1 day\\')';\n",
    rule: "no-restricted-syntax",
    tag: "[guard:sql-timestamp]",
  },
  {
    name: "string literal with CURRENT_TIMESTAMP",
    filePath: LIB_FILE,
    code: 'export const touch = "UPDATE project SET updated_at = CURRENT_TIMESTAMP";\n',
    rule: "no-restricted-syntax",
    tag: "[guard:sql-timestamp]",
  },
  {
    name: "template literal with datetime(",
    filePath: LIB_FILE,
    code: "const sql = String.raw;\nexport const cutoff = (days: number) => sql`datetime('now', '-${days} days')`;\n",
    rule: "no-restricted-syntax",
    tag: "[guard:sql-timestamp]",
  },
  {
    name: "template literal with current_timestamp",
    filePath: WORKER_FILE,
    code: "const table = \"team\";\nexport const touch = `UPDATE ${table} SET updated_at = current_timestamp`;\n",
    rule: "no-restricted-syntax",
    tag: "[guard:sql-timestamp]",
  },
  // DEC-029 (5): Better Auth flows through auth.handler on /api/auth/*.
  {
    name: "auth.api.signInEmail call",
    filePath: WORKER_FILE,
    code: `${AUTH_DECLARATION}export const signIn = () => auth.api.signInEmail({});\n`,
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "auth.api.resetPassword call in src/lib",
    filePath: LIB_FILE,
    code: `${AUTH_DECLARATION}export const reset = () => auth.api.resetPassword({});\n`,
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "nested ctx.auth.api.acceptInvitation call",
    filePath: WORKER_FILE,
    code: "declare const ctx: { auth: { api: Record<string, (input: unknown) => Promise<unknown>> } };\nexport const accept = () => ctx.auth.api.acceptInvitation({});\n",
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "computed auth.api[\"signInEmail\"] call",
    filePath: WORKER_FILE,
    code: `${AUTH_DECLARATION}export const signIn = () => auth.api["signInEmail"]({});\n`,
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "computed auth[\"api\"].signInEmail call",
    filePath: WORKER_FILE,
    code: `${AUTH_DECLARATION}export const signIn = () => auth["api"].signInEmail({});\n`,
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "optional auth.api?.signUpEmail call",
    filePath: WORKER_FILE,
    code: `${AUTH_DECLARATION}export const signUp = () => auth.api?.signUpEmail({});\n`,
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "auth.api.getSession outside worker/auth.ts",
    filePath: WORKER_FILE,
    code: `${AUTH_DECLARATION}export const read = () => auth.api.getSession({});\n`,
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "auth.api.signInEmail inside worker/auth.ts",
    filePath: SESSION_READER_FILE,
    code: `${AUTH_DECLARATION}export const signIn = () => auth.api.signInEmail({});\n`,
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "other receiver .api.getSession inside worker/auth.ts",
    filePath: SESSION_READER_FILE,
    code: "declare const client: { api: Record<string, (input: unknown) => Promise<unknown>> };\nexport const read = () => client.api.getSession({});\n",
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  {
    name: "auth.api.signInEmail in an .mjs script under src",
    filePath: SCRIPT_FILE,
    code: "export function signIn(auth) {\n  return auth.api.signInEmail({});\n}\n",
    rule: "no-restricted-syntax",
    tag: "[guard:auth-api]",
  },
  // DEC-002: data stays in Cloudflare D1.
  ...[
    'import pg from "pg";\nexport const driver = pg;\n',
    'import { Client } from "pg/lib/client";\nexport const driver = Client;\n',
    'import postgres from "postgres";\nexport const driver = postgres;\n',
    'import mysql from "mysql2/promise";\nexport const driver = mysql;\n',
    'import mysql from "mysql2";\nexport const driver = mysql;\n',
    'import { createClient } from "@libsql/client";\nexport const driver = createClient;\n',
    'import { neon } from "@neondatabase/serverless";\nexport const driver = neon;\n',
    'export * from "@libsql/client/web";\n',
  ].map(
    (code): FailingSnippet => ({
      name: `external database client: ${code.split("\n")[0]}`,
      filePath: WORKER_FILE,
      code,
      rule: "no-restricted-imports",
      tag: "[guard:external-db]",
    }),
  ),
];

const PASSING: PassingSnippet[] = [
  {
    name: "Radix primitive import",
    filePath: APP_FILE,
    code: 'import { Root } from "@radix-ui/react-dialog";\nexport const ui = Root;\n',
  },
  {
    name: "functional lucide-react icons (Star, Check, Wallet)",
    filePath: APP_FILE,
    code: 'import { Check, Star, StarIcon, Wallet } from "lucide-react";\nexport const icons = [Check, Star, StarIcon, Wallet];\n',
  },
  {
    name: "functional lucide-react deep icon path",
    filePath: APP_FILE,
    code: 'import Wallet from "lucide-react/icons/wallet";\nexport const icon = Wallet;\n',
  },
  {
    name: "strftime ISO-8601 timestamp SQL",
    filePath: LIB_FILE,
    code: "export const now = \"strftime('%Y-%m-%dT%H:%M:%SZ', 'now')\";\nexport const shifted = (days: number) => `strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-${days} days')`;\n",
  },
  {
    name: "identifier containing datetime and prose without a call",
    filePath: LIB_FILE,
    code: 'export const label = "formatDatetime(value) keeps the datetime column";\n',
  },
  {
    name: "auth.handler(request) and auth.api inspection",
    filePath: WORKER_FILE,
    code: `${AUTH_DECLARATION}export const handle = (request: Request) => auth.handler(request);\nexport const paths = Object.keys(auth.api);\n`,
  },
  {
    name: "auth.api.getSession inside worker/auth.ts",
    filePath: SESSION_READER_FILE,
    code: `${AUTH_DECLARATION}export const read = (headers: Headers) => auth.api\n  .getSession({ headers })\n  .catch(() => null);\n`,
  },
  {
    name: "client api module calls (api.projects.list, c.req.header)",
    filePath: APP_FILE,
    code: "declare const api: { projects: { list: () => Promise<unknown> } };\ndeclare const c: { req: { header: (name: string) => string | undefined } };\nexport const load = () => api.projects.list();\nexport const origin = () => c.req.header(\"Origin\");\n",
  },
  {
    name: "D1 Drizzle driver and look-alike package names",
    filePath: WORKER_FILE,
    code: 'import { drizzle } from "drizzle-orm/d1";\nimport format from "pg-format";\nimport { helper } from "./pg";\nexport const parts = [drizzle, format, helper];\n',
  },
  {
    name: "test files are outside the guarded source",
    filePath: "tests/unit/guard-probe.test.ts",
    code: "export const legacy = \"datetime('now')\";\n",
  },
];

let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: APP_DIR });
});

async function lint(filePath: string, code: string): Promise<ESLint.LintResult> {
  const [result] = await eslint.lintText(code, { filePath: join(APP_DIR, filePath) });
  if (!result) {
    throw new Error(`ESLint returned no result for ${filePath}`);
  }
  return result;
}

describe("eslint.config.js static guards (TASK-034)", () => {
  it.each(FAILING)("fails $name with exactly $rule $tag", async ({ filePath, code, rule, tag }) => {
    const { messages } = await lint(filePath, code);
    expect(messages).toHaveLength(1);
    const [message] = messages;
    expect(message?.ruleId).toBe(rule);
    expect(message?.severity).toBe(2);
    expect(message?.message).toContain(tag);
  });

  it.each(PASSING)("passes $name with no message", async ({ filePath, code }) => {
    const { messages } = await lint(filePath, code);
    expect(messages).toEqual([]);
  });

  it("applies the guards to src/** and worker/** files", async () => {
    for (const filePath of [APP_FILE, LIB_FILE, WORKER_FILE, SESSION_READER_FILE, SCRIPT_FILE]) {
      const config = (await eslint.calculateConfigForFile(join(APP_DIR, filePath))) as {
        rules: Record<string, unknown>;
      };
      expect(config.rules["no-restricted-imports"]).toBeDefined();
      expect(config.rules["no-restricted-syntax"]).toBeDefined();
    }
  });
});
