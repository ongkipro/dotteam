import { API_BODY_MAX_BYTES } from "@dotteam/shared/contracts/common";
import { MESSAGE_TEXT_MAX_CODE_POINTS, sendMessageRequestSchema } from "@dotteam/shared/contracts/conversations";
import { GITHUB_WEBHOOK_BODY_MAX_BYTES } from "@dotteam/shared/contracts/github-evidence";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import openapiText from "../../../../docs/openapi.json?raw";
import { MAX_UPLOAD_BYTES } from "../../src/lib/files/upload-stream";
import worker from "../../worker/index";
import { MCP_BASE_PATH } from "../../worker/mcp";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { syntheticPng } from "../helpers/files-fixtures";
import { callWorker, everyRow, mcpMessage, OPERATION_ROUTES } from "../helpers/integrations-security-fixture";
import { ABSENT_TARGETS, resetIsolationRows, setupIsolationFixture, type IsolationFixture } from "../helpers/isolation-fixture";
import { ISOLATION_ROUTES, isolationRouteKey } from "../helpers/isolation-routes";
import { insertPat } from "../helpers/pat-fixture";

// REPAIR-BODY-LIMIT (`worker.request-limits`; AC-19): one size limit for every
// JSON body under `/api/v1`, counted in arriving bytes, refused with 413 after
// the member gate and before any parsing, lookup or write.

const encoder = new TextEncoder();
const CHUNK = 64 * 1024;

let fixture: IsolationFixture;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
}, 60_000);

beforeEach(async () => {
  await resetIntegrationTables();
  await resetIsolationRows(fixture);
});

afterAll(resetIntegrationTables);

// --- Requests ---------------------------------------------------------------

/** `text` as a stream of chunks, so the request has no `Content-Length` of its own. */
function streamed(text: string, chunkSize = CHUNK): ReadableStream<Uint8Array> {
  const bytes = encoder.encode(text);
  let offset = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (offset >= bytes.byteLength) return controller.close();
        controller.enqueue(bytes.slice(offset, offset + chunkSize));
        offset += chunkSize;
      },
    },
    { highWaterMark: 0 },
  );
}

/** A body without an end, and how often it was read. */
function endless() {
  const state = { pulls: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        state.pulls += 1;
        if (state.pulls > 1_000) controller.close();
        else controller.enqueue(new Uint8Array(CHUNK));
      },
    },
    { highWaterMark: 0 },
  );
  return { state, body };
}

/** The JSON of `value`, padded with spaces to `size` bytes. */
function padded(value: unknown, size: number): string {
  const text = JSON.stringify(value);
  return `${text}${" ".repeat(size - encoder.encode(text).byteLength)}`;
}

async function send(
  method: string,
  path: string,
  credential: Record<string, string>,
  body: BodyInit,
  headers: Record<string, string> = {},
): Promise<Response> {
  const request = new Request(`${AUTH_ORIGIN}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "Idempotency-Key": `limit-${crypto.randomUUID()}`, ...credential, ...headers },
    body,
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const session = () => ({ Cookie: fixture.owner.cookie, Origin: AUTH_ORIGIN });

/** A token of the owner that was just used, so its throttled `last_used_at` does not change again. */
async function usedToken(): Promise<Record<string, string>> {
  const { id, token } = await insertPat({ userId: fixture.owner.userId, transportScope: "cli" });
  const credential = { Authorization: `Bearer ${token}` };
  expect((await callWorker("/api/v1/me", { headers: credential })).status).toBe(200);
  const row = await env.DB.prepare("SELECT last_used_at FROM personal_access_token WHERE id = ?").bind(id).first();
  expect(row?.last_used_at).not.toBeNull();
  return credential;
}

/** How a client may state the length: not at all, truly, or as less than it sends. */
const LENGTHS: readonly [label: string, headers: (size: number) => Record<string, string>][] = [
  ["no Content-Length", () => ({})],
  ["a true Content-Length", (size) => ({ "Content-Length": String(size) })],
  ["a Content-Length that is too small", () => ({ "Content-Length": "10" })],
];

// --- Limit ------------------------------------------------------------------

describe("the limit of an /api/v1 body", () => {
  const callers = [
    ["a session route", session, () => "/api/v1/teams", () => ({ name: `Limit team ${crypto.randomUUID()}` })],
    ["a token route", usedToken, () => `/api/v1/projects/${fixture.shared.projectId}/tasks`, () => ({ title: "Limit task" })],
  ] as const;
  const cases = callers.flatMap(([caller, credential, path, valid]) =>
    LENGTHS.map(([length, headers]) => ({ caller, length, credential, path, valid, headers })),
  );

  it.each(cases)("refuses one byte more on $caller with $length, and writes nothing", async ({ credential, path, valid, headers }) => {
    const caller = await credential();
    const size = API_BODY_MAX_BYTES + 1;
    const before = await everyRow();
    const response = await send("POST", path(), caller, streamed(padded(valid(), size)), headers(size));
    await expectApiError(response, 413, "PAYLOAD_TOO_LARGE");
    expect(await everyRow()).toEqual(before);
  });

  it.each(cases)("lets exactly the limit reach validation and the command on $caller with $length", async ({ credential, path, valid, headers }) => {
    const caller = await credential();
    const size = API_BODY_MAX_BYTES;
    const invalid = await send("POST", path(), caller, streamed(padded({ ...valid(), unknownField: "x" }, size)), headers(size));
    expect([invalid.status, await invalid.json()]).toEqual([422, expect.objectContaining({ error: "VALIDATION_FAILED" })]);
    const accepted = await send("POST", path(), caller, streamed(padded(valid(), size)), headers(size));
    expect(accepted.status, await accepted.text()).toBe(201);
  });

  it("does not read a body that declares too much", async () => {
    const { state, body } = endless();
    const response = await send("POST", "/api/v1/teams", session(), body, { "Content-Length": String(API_BODY_MAX_BYTES + 1) });
    await expectApiError(response, 413, "PAYLOAD_TOO_LARGE");
    expect(state.pulls).toBe(0);
  });

  it("stops reading an endless body at the limit", async () => {
    const { state, body } = endless();
    await expectApiError(await send("POST", "/api/v1/teams", session(), body), 413, "PAYLOAD_TOO_LARGE");
    expect(state.pulls).toBe(API_BODY_MAX_BYTES / CHUNK + 1);
  });

  it("gives the handler the bytes as they were sent, also characters split between chunks", async () => {
    const title = "Ünïcode 😀 日本語";
    const path = `/api/v1/projects/${fixture.shared.projectId}/tasks`;
    const response = await send("POST", path, session(), streamed(JSON.stringify({ title }), 1));
    expect(await response.json()).toMatchObject({ ok: true, task: { title } });
  });

  it("answers an interrupted body with 503 and writes nothing", async () => {
    const before = await everyRow();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("synthetic interruption"));
      },
    });
    await expectApiError(await send("POST", "/api/v1/teams", session(), body), 503, "TEMPORARILY_UNAVAILABLE");
    expect(await everyRow()).toEqual(before);
  });
});

describe("what comes before the limit", () => {
  it.each([
    ["no credential", () => Promise.resolve({ Origin: AUTH_ORIGIN }), 401, "AUTH_REQUIRED", {}],
    ["an unknown token", () => Promise.resolve({ Authorization: `Bearer dtp_${"A".repeat(43)}` }), 401, "AUTH_REQUIRED", {}],
    ["a foreign Origin", () => Promise.resolve({ ...session(), Origin: "https://evil.example.test" }), 403, "FORBIDDEN", { reason: "ORIGIN_MISMATCH" }],
    [
      "a token without the scope",
      async () => ({ Authorization: `Bearer ${(await insertPat({ userId: fixture.owner.userId, scopes: ["projects:read"] })).token}` }),
      403,
      "FORBIDDEN",
      {},
    ],
  ] as const)("the gate answers %s itself and reads none of the body", async (_, credential, status, code, details) => {
    const { state, body } = endless();
    const path = `/api/v1/projects/${fixture.shared.projectId}/tasks`;
    await expectApiError(await send("POST", path, await credential(), body), status, code, details);
    expect(state.pulls).toBe(0);
  });
});

describe("what the limit does not tell or change", () => {
  const patchTask = (taskId: string, body: string) =>
    send("PATCH", `/api/v1/tasks/${taskId}`, { Cookie: fixture.deliveryStaff.cookie, Origin: AUTH_ORIGIN }, streamed(body));
  const comparable = async (response: Response) => {
    const body = { ...(await response.json<object>()), requestId: null };
    const headers = [...response.headers].filter(([name]) => name !== "x-request-id" && name !== "set-cookie");
    return { status: response.status, headers, body };
  };

  it("answers a visible, a hidden and an absent record alike when the body is too large", async () => {
    const tooLarge = "x".repeat(API_BODY_MAX_BYTES + 1);
    const visible = await comparable(await patchTask(fixture.shared.taskId, tooLarge));
    expect(visible.status).toBe(413);
    expect(await comparable(await patchTask(fixture.design.taskId, tooLarge))).toEqual(visible);
    expect(await comparable(await patchTask(ABSENT_TARGETS.taskId, tooLarge))).toEqual(visible);
    // Below the limit the neutral 404 is what it was.
    const small = JSON.stringify({ title: "Limit", expectedVersion: 1 });
    const hidden = await comparable(await patchTask(fixture.design.taskId, small));
    expect(hidden.status).toBe(404);
    expect(await comparable(await patchTask(ABSENT_TARGETS.taskId, small))).toEqual(hidden);
  });

  it("leaves a command without a body and an unknown path as they are", async () => {
    const readAll = await callWorker("/api/v1/inbox/read-all", { method: "POST", headers: session() });
    expect(readAll.status, await readAll.clone().text()).toBe(200);
    await expectApiError(await send("POST", "/api/v1/unknown", session(), "{}"), 404, "NOT_FOUND");
  });

  it("limits a write that matches no route too, so a new kind of route cannot start outside", async () => {
    await expectApiError(await send("POST", "/api/v1/unknown", session(), endless().body), 413, "PAYLOAD_TOO_LARGE");
  });

  it("never reads the body of a GET", async () => {
    const { state, body } = endless();
    // The constructor refuses a body on a GET; a client can still send one.
    const request = new Request(`${AUTH_ORIGIN}/api/v1/teams`, { headers: session() });
    Object.defineProperty(request, "body", { value: body });
    const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], env, createExecutionContext());
    expect(response.status, await response.text()).toBe(200);
    expect(state.pulls).toBe(0);
  });
});

// --- Routes -----------------------------------------------------------------

/** Writes outside the shared limit, each with what caps it instead. Adding one here is a security decision. */
const OTHER_CAPS = {
  "POST /api/v1/files": "upload",
  "POST /api/v1/files/:fileId/revisions": "upload",
  "POST /api/webhooks/github/:mappingId": "webhook",
  // Every method; the protocol library refuses all but POST.
  "ALL /mcp": "mcp",
} as const;

describe("every route that can read a body", () => {
  const catalogue = new Map(ISOLATION_ROUTES.map((entry) => [isolationRouteKey(entry), entry]));
  const writes = OPERATION_ROUTES.filter((route) => !route.startsWith("GET "));
  const limited = writes.filter((route) => !(route in OTHER_CAPS));

  it("is under the shared limit or has a named cap of its own", () => {
    expect(limited.length).toBeGreaterThan(50);
    expect(limited.filter((route) => !route.includes(" /api/v1/"))).toEqual([]);
    expect(Object.keys(OTHER_CAPS).filter((route) => !writes.includes(route))).toEqual([]);
  });

  it.each(limited)("%s refuses a body over the limit", async (route) => {
    const entry = catalogue.get(route);
    if (entry === undefined) throw new Error(`${route} is not catalogued`);
    const response = await send(entry.method, entry.path(fixture.shared), session(), "x".repeat(API_BODY_MAX_BYTES + 1));
    await expectApiError(response, 413, "PAYLOAD_TOO_LARGE");
  });

  it("keeps the own cap of uploads, above the shared limit", async () => {
    const png = syntheticPng();
    const file = new Uint8Array(API_BODY_MAX_BYTES + 1);
    file.set(png);
    for (const path of ["/api/v1/files", `/api/v1/files/${fixture.shared.fileId}/revisions`]) {
      const accepted = await send("POST", `${path}?filename=limit.png`, session(), file, { "Content-Length": String(file.byteLength) });
      expect(accepted.status, await accepted.text()).toBe(201);
      const tooLarge = await send("POST", `${path}?filename=limit.png`, session(), endless().body, {
        "Content-Length": String(MAX_UPLOAD_BYTES + 1),
      });
      await expectApiError(tooLarge, 422, "VALIDATION_FAILED", { reason: "SIZE_LIMIT_EXCEEDED" });
    }
  });

  it("limits the delete of an existing file, which without a body still works", async () => {
    const png = syntheticPng();
    const upload = await send("POST", "/api/v1/files?filename=limit.png", session(), png, { "Content-Length": String(png.byteLength) });
    const { file } = await upload.json<{ file: { id: string } }>();
    const path = `/api/v1/files/${file.id}`;
    const before = await everyRow();
    const tooLarge = await send("DELETE", path, session(), "x".repeat(API_BODY_MAX_BYTES + 1));
    await expectApiError(tooLarge, 413, "PAYLOAD_TOO_LARGE");
    expect(await everyRow()).toEqual(before);
    const deleted = await callWorker(path, { method: "DELETE", headers: { ...session(), "Idempotency-Key": crypto.randomUUID() } });
    expect([deleted.status, await deleted.json()]).toEqual([200, { ok: true }]);
  });

  it("keeps the own cap of the webhook and of /mcp, below the shared limit", async () => {
    const overOwnCap = "x".repeat(GITHUB_WEBHOOK_BODY_MAX_BYTES + 1);
    const webhook = await send("POST", `/api/webhooks/github/${crypto.randomUUID()}`, {}, overOwnCap);
    await expectApiError(webhook, 413, "PAYLOAD_TOO_LARGE");
    const { token } = await insertPat({ userId: fixture.owner.userId, transportScope: "mcp" });
    const mcp = await send("POST", MCP_BASE_PATH, { Authorization: `Bearer ${token}` }, overOwnCap, mcpMessage("tools/list").headers);
    expect([mcp.status, await mcp.json()]).toEqual([413, expect.objectContaining({ jsonrpc: "2.0" })]);
  });
});

// --- Contracts --------------------------------------------------------------

/** `text` with every UTF-16 unit as `\uXXXX`, the longest JSON a client can write it in. */
const escaped = (text: string) =>
  `"${Array.from({ length: text.length }, (_, index) => `\\u${text.charCodeAt(index).toString(16).padStart(4, "0")}`).join("")}"`;

interface JsonSchema {
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  maxItems?: number;
  maxLength?: number;
}

/** Longest text of the fields that only a pattern bounds. */
const PATTERN_FIELDS: Readonly<Record<string, number>> = {
  "recordExternalApprovalRequestSchema.assetId": 64,
  "createTaskFromMessageRequestSchema.audienceRevision": 64,
  "createGithubMappingRequestSchema.repoFullName": 140,
};
const NUMBER_BYTES = 25;

const CALENDAR_DATE = "2026-12-27";

/**
 * JSON Schema of what a client sends. A refinement does not show in it, so the
 * two kinds the contracts use are asked of the schema itself: a text that takes
 * a calendar date and nothing longer, and a list that refuses a repeated choice.
 */
function inputSchema(schema: z.ZodType): JsonSchema {
  return z.toJSONSchema(schema, {
    io: "input",
    override: ({ zodSchema, jsonSchema }) => {
      const node = jsonSchema as JsonSchema;
      const takes = (value: unknown) => z.safeParse(zodSchema, value).success;
      const types = [node.type].flat();
      if (types.includes("string") && node.maxLength === undefined && node.enum === undefined) {
        const longer = ["x", "0", " ", CALENDAR_DATE].map((more) => CALENDAR_DATE + more);
        const long = ["x", "0", "-"].map((character) => character.repeat(1_000));
        if (takes(CALENDAR_DATE) && ![...longer, ...long].some(takes)) node.maxLength = CALENDAR_DATE.length;
      }
      const choices = node.items?.enum;
      if (types.includes("array") && node.maxItems === undefined && choices !== undefined) {
        const repeats = choices.flatMap((choice) => [[choice, choice], [...choices, choice]]);
        if (takes(choices) && !repeats.some(takes)) node.maxItems = choices.length;
      }
    },
  }) as JsonSchema;
}

/**
 * Upper bound in bytes of the JSON of `schema` as a client sends it, with every
 * character escaped. Zod counts text in code points, and one outside the BMP
 * takes two escapes. Spaces between tokens, and the spaces around a text that
 * a contract trims before it counts, have no bound and are left out. Whatever
 * has no bound, or is not understood here, throws.
 */
function maxBytes(schema: JsonSchema, defs: Record<string, JsonSchema>, at: string): number {
  const size = (part: JsonSchema, name = at) => maxBytes(part, defs, name);
  if (schema.allOf !== undefined) throw new Error(`${at} is a combination that is not measured`);
  if (schema.$ref !== undefined) return size(defs[schema.$ref.split("/").at(-1)!]!);
  const literals = schema.enum ?? ("const" in schema ? [schema.const] : undefined);
  if (literals !== undefined) return Math.max(...literals.map((value) => escaped(String(value)).length));
  const either = schema.anyOf ?? schema.oneOf;
  if (either !== undefined) return Math.max(...either.map((part) => size(part)));
  if (schema.type === undefined) throw new Error(`${at} takes any value`);
  const sizeOfType = (type: string): number => {
    switch (type) {
      case "object":
        if (schema.additionalProperties !== false) throw new Error(`${at} takes unknown fields`);
        return Object.entries(schema.properties ?? {}).reduce(
          (sum, [name, part]) => sum + escaped(name).length + size(part, `${at}.${name}`) + 2,
          2,
        );
      case "array":
        if (schema.maxItems === undefined || schema.items === undefined) throw new Error(`${at} is a list without a limit`);
        return 2 + schema.maxItems * (size(schema.items, `${at}[]`) + 1);
      case "string": {
        const length = schema.maxLength ?? PATTERN_FIELDS[at];
        if (length === undefined) throw new Error(`${at} is a text without a limit`);
        return 2 + 12 * length;
      }
      case "integer":
      case "number":
        return NUMBER_BYTES;
      case "boolean":
        return 5;
      case "null":
        return 4;
      default:
        throw new Error(`${at} has the unknown type ${type}`);
    }
  };
  return Math.max(...[schema.type].flat().map(sizeOfType));
}

const bytesOf = (schema: z.ZodType, name: string): number => {
  const json = inputSchema(schema);
  return maxBytes(json, json.$defs ?? {}, name);
};

describe("the largest valid body", () => {
  const modules = import.meta.glob<Record<string, unknown>>("../../../../packages/shared/src/contracts/*.ts", { eager: true });
  const measure = () => Object.values(modules)
    .flatMap((module) => Object.entries(module))
    .filter((entry): entry is [string, z.ZodType] => entry[0].endsWith("RequestSchema"))
    .map(([name, schema]) => ({ name, bytes: bytesOf(schema, name) }))
    .sort((a, b) => b.bytes - a.bytes);

  it("is measured for the body of every documented command", () => {
    const { paths } = JSON.parse(openapiText) as {
      paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema?: { $ref?: string } }> } }>>;
    };
    const documented = Object.entries(paths)
      .filter(([path]) => path.startsWith("/api/v1/"))
      .flatMap(([, item]) => Object.values(item))
      .flatMap(({ requestBody }) => requestBody?.content["application/json"]?.schema?.$ref?.split("/").at(-1) ?? []);
    const measured = new Set(measure().map(({ name }) => name.toLowerCase()));
    expect(documented.length).toBeGreaterThan(50);
    expect(documented.filter((name) => !measured.has(`${name}Schema`.toLowerCase()))).toEqual([]);
  });

  it("is far below the limit in every contract, even with every character escaped", () => {
    const requests = measure();
    expect(requests.slice(0, 3)).toEqual([
      { name: "workflowUpdateRequestSchema", bytes: 4_083_349 },
      { name: "sendMessageRequestSchema", bytes: 1_588_700 },
      { name: "createBaselineRequestSchema", bytes: 1_248_295 },
    ]);
    // A quarter of the largest body stays free.
    expect(requests[0]!.bytes * 1.25).toBeLessThan(API_BODY_MAX_BYTES);
  });

  it.each<[string, z.ZodType, RegExp]>([
    ["any value", z.strictObject({ a: z.any() }), /takes any value/],
    ["an unknown value", z.strictObject({ a: z.unknown() }), /takes any value/],
    ["a combination", z.string().max(1).and(z.string()), /combination/],
    ["an object that drops unknown fields", z.object({ a: z.string().max(1) }), /unknown fields/],
    ["an object that keeps unknown fields", z.looseObject({ a: z.string().max(1) }), /unknown fields/],
    ["a record", z.record(z.string().max(1), z.string().max(1)), /unknown fields/],
    ["a list", z.array(z.string().max(1)), /list without a limit/],
    ["a list of choices", z.array(z.enum(["a", "b"])), /list without a limit/],
    ["a list that drops repeated choices", z.array(z.enum(["a", "b"])).transform((all) => [...new Set(all)]), /list without a limit/],
    ["a text", z.strictObject({ dueDate: z.string() }), /text without a limit/],
    ["a text that starts with a date", z.string().regex(/^\d{4}-\d{2}-\d{2}/), /text without a limit/],
  ])("is not guessed for %s", (_label, schema, message) => {
    expect(() => bytesOf(schema, "synthetic")).toThrow(message);
  });

  it("is known for null, a nullable field and a list that refuses repeated choices", () => {
    expect(bytesOf(z.null(), "synthetic")).toBe(4);
    expect(bytesOf(z.string().max(10).nullable(), "synthetic")).toBe(122);
    const distinct = z.array(z.enum(["a", "b"])).refine((all) => new Set(all).size === all.length);
    expect(bytesOf(distinct, "synthetic")).toBe(2 + 2 * (8 + 1));
  });

  it("is a real message: the longest text and 1,000 mentions, all escaped", () => {
    const ids = Array.from({ length: 1_000 }, (_, index) => `${String.fromCodePoint(0x1f600 + (index % 20))}${"😀".repeat(127)}`);
    const text = "😀".repeat(MESSAGE_TEXT_MAX_CODE_POINTS);
    const body = `{${escaped("text")}:${escaped(text)},${escaped("rootId")}:${escaped(ids[0]!)},${escaped("mentionUserIds")}:[${ids.map(escaped).join()}]}`;
    expect(sendMessageRequestSchema.parse(JSON.parse(body)).mentionUserIds).toHaveLength(20);
    // The computed bound is reached, so it is not an estimate.
    const { bytes } = measure().find(({ name }) => name === "sendMessageRequestSchema")!;
    const unused = bytes - body.length;
    expect(unused).toBeGreaterThanOrEqual(0);
    expect(unused).toBeLessThan(10);
  });
});
