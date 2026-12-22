import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

// `delivery.static-guards` (TASK-034): core-rule guards over app and Worker
// source for DEC-002, DEC-029 and DEC-032 (5), plus the local
// `dotteam-guards/batch-select-alias` rule (TASK-079). Each message starts
// with a stable tag that tests/unit/guard-lint-rules.test.ts asserts.
const GUARDED_SOURCE = ["src/**", "worker/**"];
const BETTER_AUTH_SESSION_READER = "worker/auth.ts";

const BASE_UI_MESSAGE =
  "[guard:base-ui] UI primitives use Radix only (components.json base \"radix\", DEC-029 (2), DEC-032 (5)).";
const AI_ICON_MESSAGE =
  "[guard:ai-icon] Sparkle, Stars and magic-wand icons are forbidden; use a functional icon (DEC-029 (3)).";
const EXTERNAL_DB_MESSAGE =
  "[guard:external-db] Data lives in Cloudflare D1 through drizzle-orm/d1; no external database client (DEC-002).";

const restrictedImports = [
  "error",
  {
    patterns: [
      {
        regex: "^@base-ui/react(?:/.*)?$",
        caseSensitive: true,
        message: BASE_UI_MESSAGE,
      },
      {
        regex: "^lucide-react(?:/.*)?$",
        caseSensitive: true,
        importNamePattern: "Sparkle|^(?:Lucide)?Stars(?:Icon)?$|^(?:Lucide)?Wand",
        message: AI_ICON_MESSAGE,
      },
      {
        regex: "^lucide-react/.*(?:sparkle|stars|wand)",
        caseSensitive: false,
        message: AI_ICON_MESSAGE,
      },
      {
        // DynamicIcon and dynamicIconImports load any icon by name string.
        regex: "^lucide-react/(?:.*/)?dynamic",
        caseSensitive: false,
        message: AI_ICON_MESSAGE,
      },
      {
        regex: "^(?:pg|postgres|mysql2)(?:/.*)?$|^@(?:libsql|neondatabase)/",
        caseSensitive: true,
        message: EXTERNAL_DB_MESSAGE,
      },
    ],
  },
];

// Dynamic `import()` of a module the static import guards ban: the lucide-react
// root and `icons` barrel (every icon reachable, like a namespace import), its
// dynamic loaders and AI-icon deep paths.
function dynamicImportOf(moduleRegex) {
  return `ImportExpression:matches([source.value=${moduleRegex}], [source.expressions.length=0][source.quasis.0.value.cooked=${moduleRegex}])`;
}
const DYNAMIC_IMPORTS = [
  { regex: String.raw`/^@base-ui\/react(?:\/.*)?$/`, message: BASE_UI_MESSAGE },
  {
    regex: String.raw`/^lucide-react(?:\/icons)?$|^lucide-react\/(?:.*\/)?dynamic|^lucide-react\/.*(?:sparkle|stars|wand)/i`,
    message: AI_ICON_MESSAGE,
  },
  {
    regex: String.raw`/^(?:pg|postgres|mysql2)(?:\/.*)?$|^@(?:libsql|neondatabase)\//`,
    message: EXTERNAL_DB_MESSAGE,
  },
];

const TIMESTAMP_SQL = String.raw`/\bdatetime\s*\(|\bcurrent_timestamp\b/i`;
const TIMESTAMP_MESSAGE =
  "[guard:sql-timestamp] Format SQL timestamps with strftime('%Y-%m-%dT%H:%M:%SZ', ...), never datetime( or CURRENT_TIMESTAMP (DEC-029 (5)).";

// `<x>.api.<method>(…)`: a call whose callee object is the `api` member of
// another expression (Better Auth server API), keyed `.api`, `["api"]` or
// `` [`api`] ``. The `api` member may sit under up to two wrappers (`as`,
// `satisfies`, `!`, `<T>` assertions, the parenthesized optional chain
// `(auth?.api)`), and the method may be invoked through `.call`, `.apply` or
// `.bind`.
const API_HOLDER_PATHS = ["object", "object.expression", "object.expression.expression"];
function apiMemberAt(path) {
  const member = `[${path}.type='MemberExpression']`;
  return [
    `${member}[${path}.property.name='api'][${path}.computed=false]`,
    `${member}[${path}.property.value='api']`,
    `${member}[${path}.property.type='TemplateLiteral'][${path}.property.expressions.length=0][${path}.property.quasis.0.value.cooked='api']`,
  ];
}
const API_CALLEE_FORMS = [
  ...API_HOLDER_PATHS.flatMap(apiMemberAt),
  ...API_HOLDER_PATHS.flatMap((path) => apiMemberAt(`object.${path}`)).map(
    (form) => `[property.name=/^(?:apply|bind|call)$/][computed=false]${form}`,
  ),
];
const API_METHOD_CALL = `CallExpression > MemberExpression.callee:matches(${API_CALLEE_FORMS.join(", ")})`;
// The one allowed direct call: literal `auth.api.getSession(...)`.
const GET_SESSION_CALL =
  "[object.type='MemberExpression'][object.object.type='Identifier'][object.object.name='auth'][object.property.name='api'][object.computed=false][property.name='getSession'][computed=false]";
const API_CALL_MESSAGE =
  "[guard:auth-api] Better Auth flows go through auth.handler(request) on /api/auth/*; the only direct server API call is auth.api.getSession in worker/auth.ts (DEC-029 (5)).";

// `[guard:batch-select-alias]` (B03-L1-10, TASK-079): D1 `batch()` returns
// rows keyed by SQL column name, so two fields of one query reading the same
// column name (`task.id`, `blocker.id`) collide and shift every later field.
// Flags the second of two literal `table.column` properties reading one
// column name inside the literal `select({ ... })` that starts a query chain
// written inline in `<x>.batch([ ... ])` (TS `as`, `satisfies`, `!` and
// `<T>` wrappers are looked through; zero-expression template keys such as
// ``task[`id`]`` count as string keys); nested field objects count, and a
// ``sql`...`.as("...")`` field is aliased, so it is skipped. Spread or
// imported column maps and queries passed by name are out of reach (covered
// by integration tests).
const BATCH_SELECT_ALIAS_MESSAGE =
  "[guard:batch-select-alias] Fields {{first}} and {{second}} read column \"{{column}}\" in one db.batch() query; D1 batch rows are keyed by column name, so alias one with sql`${...}`.as(\"...\") (B03-L1-10).";

const TS_WRAPPERS = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion"]);

function unwrapTypeWrappers(node) {
  let current = node;
  while (current && TS_WRAPPERS.has(current.type)) {
    current = current.expression;
  }
  return current;
}

function propertyName(node, computed) {
  if (!computed && node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? null;
  return null;
}

/** The literal field map of the `select({ ... })` that starts the query chain `node`, or `null`. */
function chainSelectFields(node) {
  let current = unwrapTypeWrappers(node);
  while (current?.type === "CallExpression" && current.callee.type === "MemberExpression") {
    const method = propertyName(current.callee.property, current.callee.computed);
    if (method === "select" || method === "selectDistinct") {
      const fields = current.arguments[0] && unwrapTypeWrappers(current.arguments[0]);
      return fields?.type === "ObjectExpression" ? fields : null;
    }
    current = unwrapTypeWrappers(current.callee.object);
  }
  return null;
}

/** Each literal `table.column` field (nested field objects included) as `{ key, column, node }`. */
function columnFields(fields, prefix, found) {
  for (const property of fields.properties) {
    if (property.type !== "Property") continue;
    const key = `${prefix}${propertyName(property.key, property.computed) ?? "?"}`;
    const value = unwrapTypeWrappers(property.value);
    if (value.type === "ObjectExpression") {
      columnFields(value, `${key}.`, found);
    } else if (value.type === "MemberExpression") {
      const column = propertyName(value.property, value.computed);
      if (column !== null) found.push({ key, column, node: property });
    }
  }
  return found;
}

const batchSelectAliasRule = {
  meta: {
    type: "problem",
    docs: { description: "Alias duplicate column names in a query inside db.batch() (B03-L1-10)." },
    schema: [],
    messages: { duplicateColumn: BATCH_SELECT_ALIAS_MESSAGE },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression") return;
        if (propertyName(node.callee.property, node.callee.computed) !== "batch") return;
        const queries = node.arguments[0] && unwrapTypeWrappers(node.arguments[0]);
        if (queries?.type !== "ArrayExpression") return;
        for (const query of queries.elements) {
          if (query === null || query.type === "SpreadElement") continue;
          const fields = chainSelectFields(query);
          if (fields === null) continue;
          const firstByColumn = new Map();
          for (const field of columnFields(fields, "", [])) {
            const first = firstByColumn.get(field.column);
            if (first === undefined) {
              firstByColumn.set(field.column, field);
              continue;
            }
            context.report({
              node: field.node,
              messageId: "duplicateColumn",
              data: { first: first.key, second: field.key, column: field.column },
            });
          }
        }
      },
    };
  },
};

const dotteamGuards = { rules: { "batch-select-alias": batchSelectAliasRule } };

function restrictedSyntax(apiCallSelector) {
  return [
    "error",
    { selector: `Literal[value=${TIMESTAMP_SQL}]`, message: TIMESTAMP_MESSAGE },
    {
      // Cooked text, so escapes such as `\n` or `\u0028` are read as SQL;
      // raw text only when cooking fails (invalid escape in a tagged template).
      selector: `TemplateElement:matches([value.cooked=${TIMESTAMP_SQL}], [value.raw=${TIMESTAMP_SQL}])`,
      message: TIMESTAMP_MESSAGE,
    },
    { selector: apiCallSelector, message: API_CALL_MESSAGE },
    ...DYNAMIC_IMPORTS.map(({ regex, message }) => ({ selector: dynamicImportOf(regex), message })),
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
    plugins: { "dotteam-guards": dotteamGuards },
    rules: {
      "no-restricted-imports": restrictedImports,
      "no-restricted-syntax": restrictedSyntax(API_METHOD_CALL),
      "dotteam-guards/batch-select-alias": "error",
    },
  },
  {
    // The protected-route gate reads the session server-side (DEC-029 (5)).
    files: [BETTER_AUTH_SESSION_READER],
    rules: {
      "no-restricted-syntax": restrictedSyntax(
        `${API_METHOD_CALL}:not(${GET_SESSION_CALL})`,
      ),
    },
  },
);
