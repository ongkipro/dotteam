import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { API_ERROR_CODES, API_ERROR_STATUS } from "@dotteam/shared/contracts/common";
import { DRY_RUN_HEADER, DRY_RUN_QUERY_PARAM, DRY_RUN_ROUTES, PAT_SCOPES, patRouteAccess } from "@dotteam/shared/contracts/integrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// TASK-122: structure, security and drift of `docs/openapi.json` (`api.openapi`,
// `B05-L1-02`). `integrations-contract-routes` compares its routes with the Worker.

type Schema = Record<string, unknown>;
type Parameter = { $ref?: string; name: string; in: string; required?: boolean; schema: Schema };
type Response = { $ref?: string; description: string; content?: Record<string, { schema: Schema }> };
type Operation = {
  operationId: string;
  summary: string;
  tags: string[];
  security: Record<string, string[]>[];
  parameters?: Parameter[];
  requestBody?: { required: boolean; content: Record<string, { schema: Schema }> };
  responses: Record<string, Response>;
  "x-dotteam-pat-scope"?: string;
  "x-dotteam-pat-transports"?: string[];
};
type Document = {
  openapi: string;
  tags: { name: string }[];
  paths: Record<string, Record<string, Operation>>;
  components: {
    securitySchemes: Record<string, object>;
    parameters: Record<string, Parameter>;
    responses: Record<string, Response>;
    schemas: Record<string, Schema>;
  };
};

const DOCUMENT_PATH = fileURLToPath(new URL("../../../../docs/openapi.json", import.meta.url));
const SCRIPT_PATH = fileURLToPath(new URL("../../../../scripts/generate-openapi.mjs", import.meta.url));
const text = readFileSync(DOCUMENT_PATH, "utf8");
const document: Document = JSON.parse(text);

function resolve(ref: string): unknown {
  return ref
    .replace(/^#\//, "")
    .split("/")
    .reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], document);
}
const dereference = <T extends { $ref?: string }>(value: T): T => (value.$ref ? (resolve(value.$ref) as T) : value);

/** Every operation under the Worker's `METHOD /path/:param` name. */
const operations = Object.entries(document.paths).flatMap(([path, item]) =>
  Object.entries(item).map(([method, operation]) => ({
    route: `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ":$1")}`,
    path,
    operation,
    parameters: (operation.parameters ?? []).map(dereference),
  })),
);
const routesWhere = (matches: (entry: (typeof operations)[number]) => boolean) =>
  operations.filter(matches).map(({ route }) => route);
const operationOf = (route: string) => operations.find((entry) => entry.route === route)!.operation;
const successSchema = (route: string, status: number) =>
  operationOf(route).responses[status]?.content?.["application/json"]?.schema;

describe("document structure", () => {
  it("is OpenAPI 3.1.2 with a unique operation id, a declared tag and a summary for every operation", () => {
    expect(document.openapi).toBe("3.1.2");
    expect(operations.length).toBeGreaterThan(100);
    const ids = operations.map(({ operation }) => operation.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const tags = document.tags.map(({ name }) => name);
    for (const { operation } of operations) {
      expect(operation.operationId).toMatch(/^[a-z][A-Za-z]+$/);
      expect(operation.summary).toMatch(/^[A-Z].+\.$/);
      expect(operation.tags).toHaveLength(1);
      expect(tags).toContain(operation.tags[0]);
    }
  });

  it("resolves every reference and uses every component schema", () => {
    const references = new Set([...text.matchAll(/"\$ref": "([^"]+)"/g)].map(([, ref]) => ref!));
    expect(references.size).toBeGreaterThan(100);
    expect([...references].filter((ref) => !ref.startsWith("#/components/") || resolve(ref) === undefined)).toEqual([]);
    const unused = Object.keys(document.components.schemas).filter((name) => !references.has(`#/components/schemas/${name}`));
    expect(unused).toEqual([]);
  });

  it("declares every path parameter once and as required, and nothing twice", () => {
    for (const { route, path, parameters } of operations) {
      const inPath = parameters.filter((parameter) => parameter.in === "path");
      expect([route, inPath.map(({ name }) => name)]).toEqual([route, [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name)]);
      expect(inPath.every((parameter) => parameter.required)).toBe(true);
      const keys = parameters.map((parameter) => `${parameter.in} ${parameter.name.toLowerCase()}`);
      expect([route, new Set(keys).size]).toEqual([route, keys.length]);
    }
  });

  it("has a success response with a body for every operation and never a request body on a GET", () => {
    for (const { route, operation } of operations) {
      const success = Object.entries(operation.responses).filter(([status]) => status === "200" || status === "201");
      expect([route, success.length > 0]).toEqual([route, true]);
      expect([route, success.every(([, response]) => response.content !== undefined)]).toEqual([route, true]);
      if (route.startsWith("GET ")) expect([route, operation.requestBody]).toEqual([route, undefined]);
    }
  });
});

describe("security", () => {
  it("is empty on the public routes, and only there", () => {
    expect(routesWhere(({ operation }) => operation.security.length === 0)).toEqual([
      "GET /api/health",
      "GET /p/:token",
      "GET /p/:token/assets/:assetId",
    ]);
  });

  it("is the signature on the GitHub webhook and a token on /mcp", () => {
    expect(operationOf("POST /api/webhooks/github/:mappingId").security).toEqual([{ githubHmacSignature: [] }]);
    expect(operationOf("POST /mcp").security).toEqual([{ bearerAuth: [] }]);
    expect(operationOf("POST /mcp")["x-dotteam-pat-transports"]).toEqual(["mcp", "both"]);
    expect(document.components.securitySchemes).toMatchObject({
      sessionCookie: { type: "apiKey", in: "cookie", name: "__Secure-better-auth.session_token" },
      bearerAuth: { type: "http", scheme: "bearer" },
      githubHmacSignature: { type: "apiKey", in: "header", name: "X-Hub-Signature-256" },
    });
  });

  it("is the session everywhere else, or a token on exactly the routes of the scope map", () => {
    const others = operations.filter(
      ({ route, operation }) =>
        operation.security.length > 0 && !["POST /api/webhooks/github/:mappingId", "POST /mcp"].includes(route),
    );
    for (const { route, operation } of others) {
      const scope = patRouteAccess(route);
      expect([route, operation.security]).toEqual([
        route,
        scope === null ? [{ sessionCookie: [] }] : [{ sessionCookie: [] }, { bearerAuth: [] }],
      ]);
      expect([route, operation["x-dotteam-pat-scope"]]).toEqual([route, scope ?? undefined]);
      expect([route, operation["x-dotteam-pat-transports"]]).toEqual([route, scope === null ? undefined : ["cli", "both"]]);
    }
    // 46 routes with a scope, plus `GET /api/v1/me`.
    expect(others.filter(({ operation }) => operation.security.length === 2)).toHaveLength(47);
    expect(document.components.schemas.PatScope).toEqual({ type: "string", enum: [...PAT_SCOPES] });
  });
});

describe("requests", () => {
  it("need an Idempotency-Key for every write except these twelve", () => {
    const writes = operations.filter(({ route }) => !route.startsWith("GET "));
    const withoutKey = writes.filter(({ parameters }) => !parameters.some(({ name }) => name === "Idempotency-Key"));
    expect(withoutKey.map(({ route }) => route).sort()).toEqual([
      "DELETE /api/v1/messages/:messageId/save",
      "POST /api/v1/conversations/:conversationId/read",
      "POST /api/v1/exports",
      "POST /api/v1/inbox/:notificationId/read",
      "POST /api/v1/inbox/read-all",
      "POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret",
      "POST /api/v1/jobs/:jobName/run",
      "POST /api/v1/messages/:rootId/read",
      "POST /api/v1/messages/:rootId/subscription",
      "POST /api/webhooks/github/:mappingId",
      "POST /mcp",
      "PUT /api/v1/messages/:messageId/save",
    ]);
    expect(document.components.parameters.IdempotencyKey).toMatchObject({
      in: "header",
      required: true,
      schema: { pattern: "^[A-Za-z0-9._:-]{1,128}$" },
    });
  });

  it("offer a dry run on exactly the six routes, answered with 200", () => {
    const flags = [`query ${DRY_RUN_QUERY_PARAM}`, `header ${DRY_RUN_HEADER}`];
    const offered = routesWhere(({ parameters }) => {
      const names = parameters.map((parameter) => `${parameter.in} ${parameter.name}`);
      return flags.some((flag) => names.includes(flag));
    });
    expect(offered.sort()).toEqual([...DRY_RUN_ROUTES].sort());
    for (const route of DRY_RUN_ROUTES) {
      const names = operations
        .find((entry) => entry.route === route)!
        .parameters.map((parameter) => `${parameter.in} ${parameter.name}`);
      expect([route, names]).toEqual([route, expect.arrayContaining(flags)]);
    }
    const dryRun = { $ref: "#/components/schemas/DryRunResponse" };
    for (const route of DRY_RUN_ROUTES) {
      expect(JSON.stringify(successSchema(route, 200))).toContain(JSON.stringify(dryRun));
    }
    expect(successSchema("POST /api/v1/projects/:projectId/tasks", 200)).toEqual(dryRun);
    // The one route that has a 200 of its own as well.
    expect(successSchema("PUT /api/v1/checkins/today", 200)).toEqual({
      anyOf: [{ $ref: "#/components/schemas/CheckinCommandResponse" }, dryRun],
    });
  });

  it("list what a client sends: a field with a default is optional", () => {
    const { schemas } = document.components;
    expect(schemas.CreatePersonalAccessTokenRequest).toMatchObject({
      required: ["userId", "label", "scopes", "transportScope"],
      properties: { expiresInDays: { type: "integer", minimum: 1, maximum: 90, default: 30 } },
      additionalProperties: false,
    });
    expect(operationOf("POST /api/v1/integrations/tokens").requestBody).toMatchObject({ required: true });
    // Its body may be empty.
    expect(operationOf("POST /api/v1/inbox/read-all").requestBody).toMatchObject({ required: false });
  });

  it("read query fields from their contract", () => {
    const names = (route: string) => operations.find((entry) => entry.route === route)!.parameters.map(({ name }) => name);
    expect(names("GET /api/v1/activity")).toEqual(["transport", "resourceType", "from", "to", "cursor", "limit"]);
    expect(names("GET /api/v1/projects/summary")).toEqual(["archived"]);
    expect(names("GET /api/v1/integrations/tokens")).toEqual(["cursor", "limit"]);
    const memberId = operations
      .find((entry) => entry.route === "GET /api/v1/checkins")!
      .parameters.find(({ name }) => name === "userId");
    expect(memberId?.required).toBe(true);
  });
});

describe("responses", () => {
  it("send every error as the shared envelope with the codes of its status", () => {
    const envelope = { $ref: "#/components/schemas/ApiErrorBody" };
    for (const { route, path, operation } of operations) {
      const errors = Object.entries(operation.responses).filter(([status]) => Number(status) >= 400);
      // The client pages answer HTML, and `/mcp` a JSON-RPC 400 and 413.
      if (path.startsWith("/p/")) {
        expect(errors.map(([status, response]) => [status, Object.keys(response.content ?? {})])).toEqual([
          ["404", ["text/html"]],
          ["503", ["text/html"]],
        ]);
        continue;
      }
      for (const [status, response] of errors) {
        if (route === "POST /mcp" && ["400", "413"].includes(status)) {
          expect([status, response.content]).toEqual([status, operation.responses["200"]?.content]);
          continue;
        }
        const codes = API_ERROR_CODES.filter((code) => API_ERROR_STATUS[code] === Number(status));
        expect([route, status, dereference(response).content]).toEqual([
          route,
          status,
          { "application/json": { schema: { allOf: [envelope, { properties: { error: { enum: codes } } }] } } },
        ]);
      }
    }
    expect(document.components.schemas.ApiErrorBody).toMatchObject({
      required: ["ok", "error", "message", "requestId"],
      additionalProperties: false,
    });
  });

  it("answer 401, 403, 404 and 503 behind the member gate, 409 only for a command and a follow or mute", () => {
    for (const { route, operation, parameters } of operations.filter((entry) => "sessionCookie" in (entry.operation.security[0] ?? {}))) {
      const statuses = Object.keys(operation.responses);
      expect([route, statuses]).toEqual([route, expect.arrayContaining(["401", "403", "404", "503"])]);
      const isCommand = parameters.some(({ name }) => name === "Idempotency-Key");
      expect([route, statuses.includes("409")]).toEqual([route, isCommand || route === "POST /api/v1/messages/:rootId/subscription"]);
    }
  });

  it("use 413 on every JSON body, the webhook, the MCP endpoint and the one command without a body only", () => {
    const jsonBodies = routesWhere(({ operation }) => "application/json" in (operation.requestBody?.content ?? {}));
    expect(jsonBodies).toEqual(expect.arrayContaining(["POST /api/webhooks/github/:mappingId", "POST /mcp", "POST /api/v1/projects"]));
    expect(routesWhere(({ operation }) => "413" in operation.responses).sort()).toEqual([...jsonBodies, "DELETE /api/v1/files/:fileId"].sort());
    expect(operationOf("DELETE /api/v1/files/:fileId").requestBody).toBeUndefined();
    expect(Object.keys(operationOf("POST /mcp").responses)).toEqual(["200", "202", "400", "401", "403", "404", "413", "422", "503"]);
    expect(Object.keys(operationOf("POST /api/webhooks/github/:mappingId").responses)).toEqual(["200", "401", "404", "413", "422", "503"]);
  });

  it("carry a token or secret at any depth only in the operation that creates or reveals it", () => {
    /** Every property name of a schema, through references, lists, nested objects and combinations. */
    const propertyNames = (node: unknown, seen = new Set<string>()): string[] => {
      if (typeof node !== "object" || node === null) return [];
      const { $ref, properties } = node as { $ref?: unknown; properties?: object };
      const names = typeof properties === "object" ? Object.keys(properties) : [];
      if (typeof $ref === "string" && !seen.has($ref)) {
        seen.add($ref);
        names.push(...propertyNames(resolve($ref), seen));
      }
      return [...names, ...Object.values(node).flatMap((child) => propertyNames(child, seen))];
    };
    // The display prefix, and the token's record without its plaintext.
    const harmless = ["tokenPrefix", "personalAccessToken"];
    const carriers = operations.flatMap(({ route, operation }) => {
      const found = propertyNames(operation.responses).filter((name) => /token|secret/i.test(name) && !harmless.includes(name));
      return found.length > 0 ? [[route, ...new Set(found)]] : [];
    });
    expect(carriers.sort()).toEqual([
      ["POST /api/v1/integrations/github-mappings", "webhookSecret"],
      ["POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret", "webhookSecret"],
      ["POST /api/v1/integrations/tokens", "token"],
      ["POST /api/v1/projects/:projectId/share-links", "token"],
    ]);
  });

  it("show a token or secret only where it is created or revealed", () => {
    const { schemas } = document.components;
    const owners = (property: string) =>
      Object.keys(schemas).filter((name) => property in ((schemas[name]!.properties as object | undefined) ?? {}));
    expect(owners("webhookSecret")).toEqual(["CreateGithubMappingResponse", "RevealGithubMappingSecretResponse"]);
    expect(owners("token")).toEqual(["CreatePersonalAccessTokenResponse", "CreateShareLinkResponse"]);
    expect(text).not.toMatch(/token_?hash/i);
    expect(successSchema("POST /api/v1/integrations/github-mappings", 201)).toEqual({
      $ref: "#/components/schemas/CreateGithubMappingResponse",
    });
    expect(schemas.CreateGithubMappingResponse!.required).toEqual(["ok", "mapping", "webhookUrl", "webhookSecret", "mutationId"]);
    expect(successSchema("POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret", 200)).toEqual({
      $ref: "#/components/schemas/RevealGithubMappingSecretResponse",
    });
  });
});

// Each run starts a Node process, which can be slow while other suites run.
describe("scripts/generate-openapi.mjs", { timeout: 30_000 }, () => {
  const run = promisify(execFile);
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "dotteam-openapi-"));
  });
  afterAll(() => rmSync(folder, { recursive: true }));

  it("--check passes for the committed document", async () => {
    const { stdout } = await run(process.execPath, [SCRIPT_PATH, "--check"]);
    expect(stdout).toBe(`${DOCUMENT_PATH} is up to date\n`);
  });

  it("writes the same bytes from another folder, clock and locale", async () => {
    const file = join(folder, "again.json");
    await run(process.execPath, [SCRIPT_PATH, file], { cwd: folder, env: { TZ: "Pacific/Kiritimati", LC_ALL: "tr_TR.UTF-8" } });
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(text.endsWith("}\n")).toBe(true);
  });

  it("--check exits 1 for a stale or missing document and does not write it", async () => {
    const stale = join(folder, "stale.json");
    writeFileSync(stale, text.replace("3.1.2", "3.1.1"));
    await expect(run(process.execPath, [SCRIPT_PATH, "--check", stale])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("is out of date"),
    });
    expect(readFileSync(stale, "utf8")).toContain('"openapi": "3.1.1"');

    const missing = join(folder, "missing.json");
    await expect(run(process.execPath, [SCRIPT_PATH, "--check", missing])).rejects.toMatchObject({ code: 1 });
    expect(() => readFileSync(missing)).toThrow("ENOENT");
  });
});
