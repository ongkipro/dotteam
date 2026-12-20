import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

// `delivery.static-guards` (TASK-034): core-rule guards over app and Worker
// source for DEC-002, DEC-029 and DEC-032 (5). Each message starts with a
// stable tag that tests/unit/guard-lint-rules.test.ts asserts.
const GUARDED_SOURCE = ["src/**", "worker/**"];
const BETTER_AUTH_SESSION_READER = "worker/auth.ts";

const restrictedImports = [
  "error",
  {
    patterns: [
      {
        regex: "^@base-ui/react(?:/.*)?$",
        caseSensitive: true,
        message:
          "[guard:base-ui] UI primitives use Radix only (components.json base \"radix\", DEC-029 (2), DEC-032 (5)).",
      },
      {
        regex: "^lucide-react(?:/.*)?$",
        caseSensitive: true,
        importNamePattern: "Sparkle|^(?:Lucide)?Stars(?:Icon)?$|^(?:Lucide)?Wand",
        message:
          "[guard:ai-icon] Sparkle, Stars and magic-wand icons are forbidden; use a functional icon (DEC-029 (3)).",
      },
      {
        regex: "^lucide-react/.*(?:sparkle|stars|wand)",
        caseSensitive: false,
        message:
          "[guard:ai-icon] Sparkle, Stars and magic-wand icons are forbidden; use a functional icon (DEC-029 (3)).",
      },
      {
        regex: "^(?:pg|postgres|mysql2)(?:/.*)?$|^@(?:libsql|neondatabase)/",
        caseSensitive: true,
        message:
          "[guard:external-db] Data lives in Cloudflare D1 through drizzle-orm/d1; no external database client (DEC-002).",
      },
    ],
  },
];

const TIMESTAMP_SQL = String.raw`/\bdatetime\s*\(|\bcurrent_timestamp\b/i`;
const TIMESTAMP_MESSAGE =
  "[guard:sql-timestamp] Format SQL timestamps with strftime('%Y-%m-%dT%H:%M:%SZ', ...), never datetime( or CURRENT_TIMESTAMP (DEC-029 (5)).";

// `<x>.api.<method>(…)`: a call whose callee object is the `api` member of
// another expression (Better Auth server API), dotted or `["api"]`.
const API_METHOD_CALL =
  "CallExpression > MemberExpression.callee:matches([object.property.name='api'][object.computed=false], [object.property.value='api'])";
const API_CALL_MESSAGE =
  "[guard:auth-api] Better Auth flows go through auth.handler(request) on /api/auth/*; the only direct server API call is auth.api.getSession in worker/auth.ts (DEC-029 (5)).";

function restrictedSyntax(apiCallSelector) {
  return [
    "error",
    { selector: `Literal[value=${TIMESTAMP_SQL}]`, message: TIMESTAMP_MESSAGE },
    { selector: `TemplateElement[value.raw=${TIMESTAMP_SQL}]`, message: TIMESTAMP_MESSAGE },
    { selector: apiCallSelector, message: API_CALL_MESSAGE },
  ];
}

export default defineConfig(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      ".wrangler/**",
      "worker-configuration.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: GUARDED_SOURCE,
    rules: {
      "no-restricted-imports": restrictedImports,
      "no-restricted-syntax": restrictedSyntax(API_METHOD_CALL),
    },
  },
  {
    // The protected-route gate reads the session server-side (DEC-029 (5)).
    files: [BETTER_AUTH_SESSION_READER],
    rules: {
      "no-restricted-syntax": restrictedSyntax(
        `${API_METHOD_CALL}:not([object.object.name='auth'][property.name='getSession'][computed=false])`,
      ),
    },
  },
);
