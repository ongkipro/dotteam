import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// TASK-034 `delivery.static-guards`: the local Worker declares only the
// Cloudflare bindings ASSETS (static assets), DB (D1) and FILES (R2), each in
// its own Wrangler section, and no binding is remote (DEC-002, DEC-030).
// `vars` and `secrets` are string configuration, not resource bindings, and
// are not counted.
const CONFIG_URL = new URL("../../wrangler.jsonc", import.meta.url);

// TASK-056: a binding name is allowed only in its own section, so `DB` in
// `kv_namespaces` or `FILES` in `d1_databases` is a violation.
const ALLOWED_BINDINGS: readonly Binding[] = [
  { section: "assets", name: "ASSETS" },
  { section: "d1_databases", name: "DB" },
  { section: "r2_buckets", name: "FILES" },
];

// Wrangler names most bindings with a `binding` key; these lists name them
// with `name` (`durable_objects.bindings`, `unsafe.bindings`,
// `logfwdr.bindings`, `ratelimits`, `send_email`).
const NAME_KEYED_BINDING_LISTS = new Set(["bindings", "ratelimits", "send_email"]);
// Legacy sections keyed by binding name (`{ "NAME": "path" }`).
const NAME_KEYED_BINDING_MAPS = new Set(["wasm_modules", "text_blobs", "data_blobs"]);
// Sections that hook the Worker to a Cloudflare resource or event source
// without a `binding` or `name` key (wrangler config-schema.json): queue
// consumers, cron and event triggers, tail Workers, inbound sockets, inbound
// email addresses and containers. Any of them present is a violation.
const NON_BINDING_HOOKS = new Set([
  "queues.consumers",
  "triggers",
  "tail_consumers",
  "streaming_tail_consumers",
  "connect",
  "addresses",
  "containers",
]);
const STRING_CONFIG_KEYS = new Set(["vars", "define", "secrets"]);

interface Binding {
  /** Wrangler section path without `env.<name>.`/`previews.` scopes or array indexes. */
  section: string;
  name: string;
}

interface BindingScan {
  bindings: Binding[];
  hookPaths: string[];
  remotePaths: string[];
}

function parseJsonc(source: string): unknown {
  const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", source);
  if (error) {
    throw new Error(`wrangler.jsonc does not parse: ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`);
  }
  return config;
}

/** `env.probe.queues.consumers` -> `queues.consumers`; `previews.ai` -> `ai`. */
function sectionOf(keys: readonly string[]): string {
  let start = 0;
  for (;;) {
    if (keys[start] === "env" && keys.length > start + 1) {
      start += 2;
    } else if (keys[start] === "previews") {
      start += 1;
    } else {
      return keys.slice(start).join(".");
    }
  }
}

function scanBindings(config: unknown): BindingScan {
  const scan: BindingScan = { bindings: [], hookPaths: [], remotePaths: [] };
  const visit = (value: unknown, path: string, keys: readonly string[]): void => {
    if (Array.isArray(value)) {
      const listKey = keys[keys.length - 1] ?? "";
      value.forEach((item, index) => {
        if (NAME_KEYED_BINDING_LISTS.has(listKey) && isRecord(item) && typeof item.name === "string") {
          scan.bindings.push({ section: sectionOf(keys), name: item.name });
        }
        visit(item, `${path}[${index}]`, keys);
      });
      return;
    }
    if (!isRecord(value)) {
      return;
    }
    for (const [childKey, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${childKey}` : childKey;
      const childKeys = [...keys, childKey];
      const section = sectionOf(childKeys);
      if (NON_BINDING_HOOKS.has(section)) {
        scan.hookPaths.push(childPath);
        continue;
      }
      if (NAME_KEYED_BINDING_MAPS.has(section) && isRecord(child)) {
        for (const name of Object.keys(child)) {
          scan.bindings.push({ section, name });
        }
        continue;
      }
      if (childKey === "remote" && child === true) {
        scan.remotePaths.push(childPath);
      }
      if (childKey === "binding" && typeof child === "string") {
        scan.bindings.push({ section: sectionOf(keys), name: child });
      }
      if (!STRING_CONFIG_KEYS.has(childKey)) {
        visit(child, childPath, childKeys);
      }
    }
  };
  visit(config, "", []);
  return scan;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAllowedBinding(binding: Binding): boolean {
  return ALLOWED_BINDINGS.some(
    (allowed) => allowed.section === binding.section && allowed.name === binding.name,
  );
}

function bindingViolations(scan: BindingScan): string[] {
  return [
    ...scan.bindings
      .filter((binding) => !isAllowedBinding(binding))
      .map((binding) => `binding ${binding.section}:${binding.name}`),
    ...scan.hookPaths.map((path) => `hook ${path}`),
    ...scan.remotePaths.map((path) => `remote ${path}`),
  ];
}

function violationsOf(source: string): string[] {
  return bindingViolations(scanBindings(parseJsonc(source)));
}

const REPOSITORY_SHAPE = `{
  "assets": { "binding": "ASSETS" },
  "d1_databases": [{ "binding": "DB", "database_name": "probe-db", "database_id": "00000000-0000-0000-0000-000000000000" }],
  "r2_buckets": [{ "binding": "FILES", "bucket_name": "probe-files" }],
`;

describe("wrangler.jsonc binding allowlist (TASK-034)", () => {
  it("declares exactly ASSETS, DB and FILES with no remote binding", () => {
    const scan = scanBindings(parseJsonc(readFileSync(CONFIG_URL, "utf8")));
    expect(scan.bindings).toEqual(ALLOWED_BINDINGS);
    expect(bindingViolations(scan)).toEqual([]);
  });

  it.each([
    ["KV namespace", `"kv_namespaces": [{ "binding": "SESSIONS", "id": "probe" }]`, ["binding kv_namespaces:SESSIONS"]],
    ["Durable Object", `"durable_objects": { "bindings": [{ "name": "ROOM", "class_name": "Room" }] }`, ["binding durable_objects.bindings:ROOM"]],
    ["Queue producer", `"queues": { "producers": [{ "binding": "JOBS", "queue": "probe" }] }`, ["binding queues.producers:JOBS"]],
    ["Hyperdrive", `"hyperdrive": [{ "binding": "PG", "id": "probe" }]`, ["binding hyperdrive:PG"]],
    ["Workers AI", `"ai": { "binding": "AI" }`, ["binding ai:AI"]],
    ["rate limiter", `"ratelimits": [{ "name": "LIMITER", "namespace_id": "1001", "simple": { "limit": 1, "period": 60 } }]`, ["binding ratelimits:LIMITER"]],
    ["send_email", `"send_email": [{ "name": "MAILER" }]`, ["binding send_email:MAILER"]],
    ["service binding", `"services": [{ "binding": "OTHER", "service": "probe" }]`, ["binding services:OTHER"]],
    ["environment-scoped KV", `"env": { "probe": { "kv_namespaces": [{ "binding": "CACHE", "id": "probe" }] } }`, ["binding kv_namespaces:CACHE"]],
    ["remote D1", `"d1_databases": [{ "binding": "DB", "database_name": "probe-db", "database_id": "probe", "remote": true }]`, ["remote d1_databases[0].remote"]],
    ["remote R2 in an environment", `"env": { "probe": { "r2_buckets": [{ "binding": "FILES", "bucket_name": "probe", "remote": true }] } }`, ["remote env.probe.r2_buckets[0].remote"]],
    // TASK-056: allowed names outside their own section.
    ["KV namespace reusing the DB name", `"kv_namespaces": [{ "binding": "DB", "id": "probe" }]`, ["binding kv_namespaces:DB"]],
    ["environment-scoped D1 named FILES", `"env": { "probe": { "d1_databases": [{ "binding": "FILES", "database_name": "probe", "database_id": "probe" }] } }`, ["binding d1_databases:FILES"]],
    // TASK-056: hooks without a `binding` key.
    ["Queue consumer", `"queues": { "consumers": [{ "queue": "probe-jobs", "max_batch_size": 10 }] }`, ["hook queues.consumers"]],
    ["cron trigger", `"triggers": { "crons": ["0 1 * * *"] }`, ["hook triggers"]],
    ["tail consumer in an environment", `"env": { "probe": { "tail_consumers": [{ "service": "probe-tail" }] } }`, ["hook env.probe.tail_consumers"]],
    ["legacy wasm_modules binding", `"wasm_modules": { "PARSER": "./probe.wasm" }`, ["binding wasm_modules:PARSER"]],
  ])("fails a synthetic config with a %s", (_label, extra, expected) => {
    const source = `${REPOSITORY_SHAPE}  // synthetic violation\n  ${extra},\n}`;
    expect(violationsOf(source)).toEqual(expected);
  });

  it("passes a synthetic config with the allowed bindings, vars, secrets and remote: false", () => {
    const source = `${REPOSITORY_SHAPE}  /* comments and trailing commas parse */
  "vars": { "APP_ENV": "local", "binding": "NOT_A_BINDING" },
  "secrets": { "required": ["BETTER_AUTH_SECRET", "BETTER_AUTH_URL"] },
  "env": { "probe": { "d1_databases": [{ "binding": "DB", "database_name": "probe", "database_id": "probe", "remote": false }] } },
}`;
    expect(violationsOf(source)).toEqual([]);
  });

  it("refuses an unparsable config instead of passing it", () => {
    expect(() => violationsOf('{ "d1_databases": [ }')).toThrow(/does not parse/);
  });
});
