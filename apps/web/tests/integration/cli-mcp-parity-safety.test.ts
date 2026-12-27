import { DRY_RUN_ROUTES, dryRunResponseSchema } from "@dotteam/shared/contracts/integrations";
import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../../../../packages/cli/src/commands";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import {
  LANES,
  READS,
  TRANSPORT_OF,
  WRITES,
  cliArguments,
  cliRefusal,
  closing,
  connectCaller,
  connectCallers,
  dotteam,
  effectOf,
  expectRefusedAlike,
  fingerprint,
  fingerprintButTokenUse,
  host,
  lanesOf,
  nameOf,
  onLanes,
  restRequest,
  stopHost,
  withoutRequestId,
  writeNamed,
  type Answer,
  type Answers,
  type Caller,
  type Command,
  type Failure,
  type Json,
  type Lane,
} from "../helpers/cli-parity";
import { COORD_PROJECTS, COORD_TASKS } from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import {
  isolationApi,
  resetIsolationRows,
  setupIsolationFixture,
  type IsolationFixture,
} from "../helpers/isolation-fixture";

// TASK-127 (AC-02, AC-INT-02, AC-INT-03, AC-INT-04, AC-INT-08): retries, races,
// dry runs and revocation across the web API, the `dotteam` binary, `dotteam
// mcp serve --stdio` and the official MCP client.

let fixture: IsolationFixture;
let callers: Record<"deliveryDirector" | "dualStaff", Caller>;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
  callers = await connectCallers(fixture, ["deliveryDirector", "dualStaff"]);
}, 60_000);

beforeEach(async () => {
  await resetIsolationRows(fixture);
});

afterAll(() => stopHost(callers));

const callerOf = ({ as }: Command): Caller => callers[as as keyof typeof callers];
const withInput = (command: Command, input: Json): Command => ({ ...command, input: { ...command.input, ...input } });

/** Every write, with a changed input for the same key. */
const CHANGED: Readonly<Record<string, Json>> = {
  "task create": { title: "Another title" },
  update_task: { title: "Another title" },
  assign_task: { assigneeUserId: null },
  "task start": { expectedVersion: 2 },
  "task submit": { expectedVersion: 2 },
  raise_blocker: { impact: "Another impact" },
  update_blocker: { expectedVersion: 2 },
  comment_on_task: { body: "Another comment" },
  add_task_evidence: { label: "Another label" },
  "update create": { summary: "Another summary" },
  edit_project_update: { summary: "Another summary" },
  post_project_update: { expectedVersion: 2 },
  checkin: { note: "Another note" },
  comment_on_update: { body: "Another comment" },
};

const MISMATCH = { status: 409, body: { error: "IDEMPOTENCY_CONFLICT", reason: "PAYLOAD_MISMATCH" } };
/** Its version is all that can change, and with the present one the state of the update is refused first. */
const ALREADY_POSTED = { status: 422, body: { error: "TRANSITION_REJECTED", reason: "UPDATE_ALREADY_POSTED" } };

function expectReplayed(answers: Answers, original: Answer): void {
  for (const [lane, { ok, body }] of Object.entries(answers)) expect({ ok, body }, lane).toEqual({ ok: true, body: original.body });
}

describe("a repeated idempotency key", () => {
  it("is tried with every write", () => {
    expect(Object.keys(CHANGED).sort()).toEqual(WRITES.map(nameOf).sort());
  });

  // A replay needs the same payload digest, so this also proves that all lanes digest a write alike.
  it.each(WRITES.flatMap((command) => lanesOf(command).map((lane) => [nameOf(command), lane, command] as const)))(
    "of %s first sent by %s replays on every transport and refuses another payload",
    async (name, first, command) => {
      const caller = callerOf(command);
      const lanes = lanesOf(command);
      const original = await caller.send(first, command, "one-key");
      expect(original.ok, JSON.stringify(original)).toBe(true);
      const stored = await fingerprintButTokenUse();

      expectReplayed(await onLanes(lanes, (lane) => caller.send(lane, command, "one-key")), original);
      const changed = withInput(command, CHANGED[name] ?? {});
      const refused = await onLanes(lanes, (lane) => caller.send(lane, changed, "one-key"));
      expectRefusedAlike(refused, name === "post_project_update" ? ALREADY_POSTED : MISMATCH);
      expect(await fingerprintButTokenUse()).toEqual(stored);
    },
  );

  it("replays until 24 hours have passed and is refused afterwards, on every transport", async () => {
    const command = writeNamed("task create");
    const caller = callerOf(command);
    const original = await caller.send("cli", command, "old-key");
    expect(original.ok).toBe(true);
    const age = (modifier: string) =>
      env.DB.prepare("UPDATE mutation_receipt SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)").bind(modifier).run();

    await age("-1439 minutes");
    expectReplayed(await onLanes(LANES, (lane) => caller.send(lane, command, "old-key")), original);

    await age("-1441 minutes");
    const stored = await fingerprintButTokenUse();
    const refused = await onLanes(LANES, (lane) => caller.send(lane, command, "old-key"));
    expectRefusedAlike(refused, { status: 409, body: { error: "IDEMPOTENCY_CONFLICT", reason: "REPLAY_WINDOW_EXPIRED" } });
    expect(await fingerprintButTokenUse()).toEqual(stored);
  });
});

describe("requests that arrive together", () => {
  /** Holds the four requests until all have come, those of the processes at the door of the Worker. */
  async function together(command: Command, keyOf: (lane: Lane) => string): Promise<Answers> {
    await host("gate", { size: LANES.length });
    return onLanes(LANES, async (lane) => {
      if (lane === "web") await host("arrive");
      return callerOf(command).send(lane, command, keyOf(lane));
    });
  }

  /** Races, and requires every table to hold what the winner alone would have written: no trace of the others. */
  async function race(command: Command, keyOf: (lane: Lane) => string): Promise<{ answers: Answers; winner: Lane; transports: unknown[] }> {
    let answers: Answers = {};
    let winner: Lane = "web";
    const raced = await effectOf(fixture, async () => {
      answers = await together(command, keyOf);
      winner = LANES.find((lane) => answers[lane]?.ok) ?? winner;
      return answers[winner] as Answer;
    });
    const alone = await effectOf(fixture, () => callerOf(command).send(winner, command, keyOf(winner)));
    expect(alone.answer.ok).toBe(true);
    expect(raced.effect.written).toEqual(alone.effect.written);
    expect(raced.effect.body).toEqual(alone.effect.body);
    expect(raced.transports).toHaveLength(alone.transports.length);
    return { answers, winner, transports: raced.transports };
  }

  it("commit once under one key and all get that one result", async () => {
    const { answers, winner } = await race(writeNamed("task create"), () => "race-key");
    expectReplayed(answers, answers[winner] as Answer);
  });

  it("let one of four win the same version and tell the others", async () => {
    const command = writeNamed("task submit");
    const { answers, winner, transports } = await race(command, (lane) => `race-${lane}`);
    expect(LANES.filter((lane) => answers[lane]?.ok)).toEqual([winner]);
    expect(new Set(transports)).toEqual(new Set([TRANSPORT_OF[winner]]));
    expect(answers[winner]?.body).toMatchObject({ version: 2, task: { id: COORD_TASKS.shared, status: "in_review" } });
    // The winner's own way of telling a conflict is seen when it sends the old version again.
    const before = await fingerprintButTokenUse();
    const again = await callerOf(command).send(winner, command, "race-again");
    expect(await fingerprintButTokenUse()).toEqual(before);
    expectRefusedAlike({ ...answers, [winner]: again }, { status: 409, body: { error: "VERSION_CONFLICT" }, currentVersion: 2 });
  });
});

/** A last use so old that any use would be recorded. */
const OLD_USE = "2000-01-01T00:00:00Z";
const setLastUse = (value: string | null) => env.DB.prepare("UPDATE personal_access_token SET last_used_at = ?").bind(value).run();

/** Runs `send` and requires the row count and content hash of every table to stay, the last use of a token included. */
async function withoutTrace<Result>(send: () => Promise<Result>): Promise<Result> {
  let result: Result | undefined;
  for (const lastUse of [null, OLD_USE]) {
    await setLastUse(lastUse);
    const before = await fingerprint();
    result = await send();
    expect(await fingerprint()).toEqual(before);
  }
  return result as Result;
}

async function webDryRun({ member }: Caller, command: Command): Promise<{ status: number; body: Json }> {
  const { path, init } = restRequest(command, "dry-key", { dryRun: 1 });
  const response = await exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    ...init,
    headers: { ...init.headers, Cookie: member.cookie, Origin: AUTH_ORIGIN },
  });
  return { status: response.status, body: await response.json<Json>() };
}

const cliDryRun = ({ token }: Caller, command: Command) =>
  dotteam(token, [...cliArguments(command), "--dry-run", "--json", "--idempotency-key", "dry-key"]);

/** Every write whose route has a dry run; the CLI offers it for all of its own. */
const DRY_RUNS = WRITES.filter(({ route }) => DRY_RUN_ROUTES.some((offered) => offered === route));

describe("a dry run", () => {
  it("is tried on every route that has one, and on every CLI write", () => {
    expect([...new Set(DRY_RUNS.map(({ route }) => route))].sort()).toEqual([...DRY_RUN_ROUTES].sort());
    const ofCli = COMMANDS.filter(({ route = "GET " }) => !route.startsWith("GET ")).map(({ name }) => name);
    expect(DRY_RUNS.flatMap(({ cli }) => cli ?? []).sort()).toEqual(ofCli.sort());
  });

  it("is checked by something that sees a use of the token", async () => {
    await setLastUse(OLD_USE);
    const { personal_access_token: before, ...rest } = await fingerprint();
    expect((await dotteam(callers.dualStaff.token, ["whoami"])).code).toBe(0);
    const { personal_access_token: after, ...unchanged } = await fingerprint();
    expect(after?.rows).toBe(before?.rows);
    expect(after?.sha256).not.toBe(before?.sha256);
    expect(unchanged).toEqual(rest);
  });

  it.each(DRY_RUNS.map((command) => [nameOf(command), command] as const))(
    "of %s names the write of the web API and leaves no trace",
    async (_, command) => {
      const caller = callerOf(command);
      const web = await withoutTrace(() => webDryRun(caller, command));
      expect(web.status).toBe(200);
      expect(dryRunResponseSchema.parse(web.body)).toEqual(web.body);
      if (command.cli !== undefined) {
        const cli = await withoutTrace(() => cliDryRun(caller, command));
        expect(cli).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(cli.stdout)).toEqual(web.body);
      }
      // The same key then commits, so the dry run left no receipt either.
      expect((await caller.send(command.cli === undefined ? "web" : "cli", command, "dry-key")).ok).toBe(true);
    },
  );

  it.each([
    ["a stale version", withInput(writeNamed("task start"), { expectedVersion: 9 }), 409, 4],
    ["a hidden project", { ...writeNamed("task create"), params: { projectId: COORD_PROJECTS.designPrivate } }, 404, 4],
    ["a task of another project", withInput(writeNamed("update create"), { completedTaskIds: [COORD_TASKS.delivery] }), 422, 2],
    ["a version without a check-in", withInput(writeNamed("checkin"), { expectedVersion: 3 }), 409, 4],
  ] as const)("refused for %s gives the real refusal and leaves no trace", async (_, command, status, exit) => {
    const caller = callerOf(command);
    const cli = await withoutTrace(() => cliDryRun(caller, command));
    const web = await withoutTrace(() => webDryRun(caller, command));
    const real = await caller.send("web", command, "dry-key");
    expect(web.status).toBe(status);
    expect(real.status).toBe(status);
    expect({ ...web.body, requestId: undefined }).toEqual({ ...real.body, requestId: undefined });
    expect(cli).toMatchObject({ code: exit, stdout: "" });
    expect(withoutRequestId(cli.stderr)).toBe(cliRefusal(real.body));
  });

  const MOVES = [
    ["task start", COORD_TASKS.delivery],
    ["task submit", COORD_TASKS.shared],
  ] as const;

  // Reading the version for the caller would record the use of the token.
  it.each(MOVES)("of %s without a version is refused and leaves no trace", async (name, taskId) => {
    const refused = await withoutTrace(() => dotteam(callers.dualStaff.token, [...name.split(" "), taskId, "--dry-run"]));
    expect(refused).toMatchObject({ code: 2, stdout: "" });
    expect(refused.stderr).toContain("--dry-run needs --expected-version");
  });

  it.each(WRITES.map((command) => [command.tool, command] as const))(
    "does not exist over MCP: %s refuses the flag instead of ignoring it",
    async (_, write) => {
      const command = withInput(write, { dryRun: true });
      const before = await fingerprintButTokenUse();
      for (const lane of ["stdio", "mcp"] as const) {
        expect(await callerOf(command).send(lane, command, "dry-key"), lane).toMatchObject({
          ok: false,
          body: { error: "VALIDATION_FAILED", fieldErrors: { dryRun: ["This field is not accepted."] } },
        });
      }
      expect(await fingerprintButTokenUse()).toEqual(before);
    },
  );
});

describe("access that ends", () => {
  const ENDINGS: [label: string, path: (caller: Caller) => string, extra: Json, sessionStays: boolean][] = [
    ["the token is revoked", ({ patId }) => `/api/v1/integrations/tokens/${patId}/revoke`, {}, true],
    ["the member is suspended", ({ member }) => `/api/v1/members/${member.userId}/suspend`, {}, false],
    ["the member is removed", ({ member }) => `/api/v1/members/${member.userId}/remove`, { transfers: [] }, false],
  ];
  const whoami = READS.find(({ cli }) => cli === "whoami") as Command;
  const checkin = writeNamed("checkin");

  it.each(ENDINGS)("when %s denies the very next request on every transport", async (_, path, extra, sessionStays) => {
    const caller = await connectCaller(fixture.dualStaff);
    const refused: unknown[] = [];

    const denied = async (command: Command, args: Json) => {
      const [cli, stdio, mcp, web] = await Promise.all([
        caller.send("cli", command, "after-end"),
        host<{ error?: Failure; result?: unknown }>("call", { id: caller.clients.stdio, name: command.tool, args }),
        host<{ error?: Failure; result?: unknown }>("call", { id: caller.clients.mcp, name: command.tool, args }),
        sessionStays ? null : caller.send("web", command, "after-end"),
      ]);
      expect(cli.finished).toMatchObject({ code: 3, stdout: "" });
      expect(cli.finished?.stderr).toContain("[AUTH_REQUIRED, request ");
      expect(stdio.result).toBeUndefined();
      expect(stdio.error).toMatchObject({ code: -32603, data: { error: "AUTH_REQUIRED", status: 401 } });
      expect(mcp.result).toBeUndefined();
      const { status, text } = mcp.error?.data as { status: number; text: string };
      expect(status).toBe(401);
      expect(JSON.parse(text)).toMatchObject({ ok: false, error: "AUTH_REQUIRED" });
      refused.push(expect.stringContaining("AUTH_REQUIRED"));
      if (web !== null) expect(web).toMatchObject({ ok: false, status: 401, body: { error: "AUTH_REQUIRED" } });
    };

    const use = async () => {
      // Everything works until then; both MCP connections stay open across the change.
      const working = await onLanes(LANES, (lane) => caller.send(lane, whoami, ""));
      for (const lane of LANES) expect(working[lane]?.ok, lane).toBe(true);

      const ended = await isolationApi(fixture.owner, "POST", path(caller), { reason: "Synthetic ending", expectedVersion: 1, ...extra });
      expect(ended.status, await ended.clone().text()).toBe(200);

      // The use above was a moment ago, so only an older one shows whether a refused call is recorded.
      await withoutTrace(() => denied(checkin, { ...checkin.input, idempotencyKey: "after-end" }));
      await withoutTrace(() => denied(whoami, {}));
      if (sessionStays) expect((await caller.send("web", whoami, "")).ok).toBe(true);
    };
    await closing(use, () => caller.close(refused));
  });
});

it("audits each transport under its own name", async () => {
  const command = writeNamed("task create");
  for (const lane of LANES) {
    const { body } = await callerOf(command).send(lane, command, `audit-${lane}`);
    const row = await env.DB.prepare("SELECT transport, actor_id FROM audit_event WHERE mutation_id = ?").bind(body.mutationId).first();
    expect(row, lane).toEqual({ transport: TRANSPORT_OF[lane], actor_id: fixture.deliveryDirector.userId });
  }
});
