import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// TASK-034 `delivery.static-guards`: the local Worker declares only the
// Cloudflare bindings ASSETS (static assets), DB (D1) and FILES (R2), and no
// binding is remote (DEC-002, DEC-030). `vars` and `secrets` are string
// configuration, not resource bindings, and are not counted.
const CONFIG_URL = new URL("../../wrangler.jsonc", import.meta.url);
const ALLOWED_BINDINGS = ["ASSETS", "DB", "FILES"];

// Wrangler names most bindings with a `binding` key; these lists name them
// with `name` (`durable_objects.bindings`, `unsafe.bindings`,
// `logfwdr.bindings`, `ratelimits`, `send_email`).
const NAME_KEYED_BINDING_LISTS = new Set(["bindings", "ratelimits", "send_email"]);
const STRING_CONFIG_KEYS = new Set(["vars", "define", "secrets"]);

interface BindingScan {
  bindings: string[];
  remotePaths: string[];
}

function parseJsonc(source: string): unknown {
  const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", source);
  if (error) {
    throw new Error(`wrangler.jsonc does not parse: ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`);
  }
  return config;
}

function scanBindings(config: unknown): BindingScan {
  const scan: BindingScan = { bindings: [], remotePaths: [] };
  const visit = (value: unknown, path: string, key: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (NAME_KEYED_BINDING_LISTS.has(key) && isRecord(item) && typeof item.name === "string") {
          scan.bindings.push(item.name);
        }
        visit(item, `${path}[${index}]`, key);
      });
      return;
    }
    if (!isRecord(value)) {
      return;
    }
    for (const [childKey, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${childKey}` : childKey;
      if (childKey === "remote" && child === true) {
        scan.remotePaths.push(childPath);
      }
      if (childKey === "binding" && typeof child === "string") {
        scan.bindings.push(child);
      }
      if (!STRING_CONFIG_KEYS.has(childKey)) {
        visit(child, childPath, childKey);
      }
    }
  };
  visit(config, "", "");
  return scan;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bindingViolations(scan: BindingScan): string[] {
  return [
    ...scan.bindings
      .filter((binding) => !ALLOWED_BINDINGS.includes(binding))
      .map((binding) => `binding ${binding}`),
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
    expect([...scan.bindings].sort()).toEqual(ALLOWED_BINDINGS);
    expect(bindingViolations(scan)).toEqual([]);
  });

  it.each([
    ["KV namespace", `"kv_namespaces": [{ "binding": "SESSIONS", "id": "probe" }]`, ["binding SESSIONS"]],
    ["Durable Object", `"durable_objects": { "bindings": [{ "name": "ROOM", "class_name": "Room" }] }`, ["binding ROOM"]],
    ["Queue producer", `"queues": { "producers": [{ "binding": "JOBS", "queue": "probe" }] }`, ["binding JOBS"]],
    ["Hyperdrive", `"hyperdrive": [{ "binding": "PG", "id": "probe" }]`, ["binding PG"]],
    ["Workers AI", `"ai": { "binding": "AI" }`, ["binding AI"]],
    ["rate limiter", `"ratelimits": [{ "name": "LIMITER", "namespace_id": "1001", "simple": { "limit": 1, "period": 60 } }]`, ["binding LIMITER"]],
    ["send_email", `"send_email": [{ "name": "MAILER" }]`, ["binding MAILER"]],
    ["service binding", `"services": [{ "binding": "OTHER", "service": "probe" }]`, ["binding OTHER"]],
    ["environment-scoped KV", `"env": { "probe": { "kv_namespaces": [{ "binding": "CACHE", "id": "probe" }] } }`, ["binding CACHE"]],
    ["remote D1", `"d1_databases": [{ "binding": "DB", "database_name": "probe-db", "database_id": "probe", "remote": true }]`, ["remote d1_databases[0].remote"]],
    ["remote R2 in an environment", `"env": { "probe": { "r2_buckets": [{ "binding": "FILES", "bucket_name": "probe", "remote": true }] } }`, ["remote env.probe.r2_buckets[0].remote"]],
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
