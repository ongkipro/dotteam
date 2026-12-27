import { emptyClientJourneyDraft } from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../../../../packages/cli/src/commands";
import { MCP_TOOLS } from "../../src/lib/mcp/server";
import {
  READS,
  TRANSPORT_OF,
  WRITES,
  connectCallers,
  effectOf,
  expectRefusedAlike,
  fingerprintButTokenUse,
  lanesOf,
  nameOf,
  onLanes,
  stopHost,
  writeNamed,
  type Caller,
  type Command,
  type Effect,
  type Json,
  type Lane,
  type Persona,
} from "../helpers/cli-parity";
import { COORD_MILESTONES, COORD_PROJECTS, COORD_TASKS, COORD_UPDATES, COORD_USERS } from "../helpers/coordination-fixture";
import { resetClientJourneyTables } from "../helpers/db-client-journey-reset";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import {
  ISOLATION_IDS,
  isolationApi,
  resetIsolationRows,
  setupIsolationFixture,
  type IsolationFixture,
} from "../helpers/isolation-fixture";

// TASK-127 (AC-INT-01, AC-INT-04, AC-INT-08, AC-INT-09): the same member sends
// the same command through the web API, the `dotteam` binary, `dotteam mcp
// serve --stdio` and the official MCP client, and gets the same record,
// version, audit row and refusal. The CLI and both clients are real processes
// or real HTTP (cli-host.ts).

let fixture: IsolationFixture;
let callers: Record<Persona, Caller>;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
  callers = await connectCallers(fixture, ["owner", "deliveryDirector", "deliveryStaff", "dualStaff", "opsStaff"]);
}, 60_000);

beforeEach(async () => {
  await resetClientJourneyTables();
  await resetIsolationRows(fixture);
});

afterAll(() => stopHost(callers));

describe("the table", () => {
  const TABLE = [...READS, ...WRITES];

  it("has every CLI command and every MCP tool, each with its own route", () => {
    const commands = COMMANDS.flatMap(({ name, route }) => (route === undefined ? [] : [`${name}: ${route}`]));
    expect(COMMANDS.filter(({ route }) => route === undefined).map(({ name }) => name)).toEqual(["mcp serve"]);
    expect(TABLE.flatMap(({ cli, route }) => (cli === undefined ? [] : [`${cli}: ${route}`])).sort()).toEqual(commands.sort());
    const tools = new Set(TABLE.flatMap(({ tool, route }) => (tool === undefined ? [] : [`${tool}: ${route}`])));
    expect([...tools].sort()).toEqual(MCP_TOOLS.map(({ name, route }) => `${name}: ${route}`).sort());
  });

  it("has no way to accept evidence, which is a person's decision", () => {
    const routes = [...COMMANDS, ...MCP_TOOLS].map(({ route }) => route ?? "");
    expect(routes.filter((route) => route.includes("accept"))).toEqual([]);
  });

  it("leaves a transport out only where that transport has nothing for the route", () => {
    for (const { cli, tool, route } of TABLE) {
      if (cli === undefined) expect(COMMANDS.map((command) => command.route), route).not.toContain(route);
      if (tool === undefined) expect(MCP_TOOLS.map((entry) => entry.route), route).not.toContain(route);
      expect(lanesOf({ cli, tool, route, as: "owner" }).length, route).toBeGreaterThan(1);
    }
  });
});

/** The clock moves between two reads, so `computedAt` need only be the present time in the one format. */
const timeless = (body: unknown): unknown =>
  JSON.parse(
    JSON.stringify(body, (name, value: unknown) => {
      if (name !== "computedAt") return value;
      expect(value).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      expect(Math.abs(Date.parse(String(value)) - Date.now())).toBeLessThan(30_000);
      return "now";
    }),
  );

/** What `preview_client_update` renders: a draft that could be published. */
async function saveClientDraft(): Promise<void> {
  const draft = {
    ...emptyClientJourneyDraft(),
    headline: "Parity headline",
    objective: "A faster public site.",
    riskNote: "One supplier is late.",
    latestUpdate: { summary: "Design is approved.", details: "" },
    nextAction: { owner: "client", text: "Send the photos.", dueDate: "2099-01-15" },
    contact: { name: "Synthetic Contact", channel: "hello@dotteam.test" },
    milestones: [{ milestoneId: COORD_MILESTONES.shared, publicTitle: "Launch", visible: true }],
  };
  const path = `/api/v1/projects/${COORD_PROJECTS.shared}/client/draft`;
  const saved = await isolationApi(fixture.owner, "PUT", path, { expectedVersion: null, draft });
  expect(saved.status, await saved.clone().text()).toBeLessThan(300);
}

describe("reads", () => {
  it.each(READS.map((command) => [nameOf(command), command] as const))("%s gives one answer", async (_, command) => {
    if (command.tool === "preview_client_update") await saveClientDraft();
    const answers = await onLanes(lanesOf(command), (lane) => callers[command.as].send(lane, command, ""));
    // Both ways to a tool give the same marks of untrusted text, too.
    expect(timeless(answers.stdio?.marked ?? null)).toEqual(timeless(answers.mcp?.marked ?? null));
    const bodies = Object.entries(answers).map(([lane, { ok, body }]) => {
      expect(ok, `${lane} ${JSON.stringify(body)}`).toBe(true);
      return [lane, timeless(body) as Json] as const;
    });
    const web = { ...bodies[0]?.[1] };
    const tokens: unknown[] = [];
    for (const [lane, body] of bodies.slice(1)) {
      if (command.cli === "whoami") {
        // Only a token has scopes and an expiry to show.
        tokens.push(body.pat);
        delete body.pat;
      }
      if (command.cli === "today" && lane === "cli") {
        const groups = (web.groups as { group: string }[]).filter(({ group }) => ["review", "overdue", "today"].includes(group));
        expect(body).toEqual({ ...web, groups });
      } else {
        expect(body, lane).toEqual(web);
      }
    }
    if (command.cli === "whoami") {
      expect(tokens).toHaveLength(3);
      expect(tokens[0]).toMatchObject({ scopes: expect.any(Array), expiresAt: expect.any(String) });
      expect(new Set(tokens.map((token) => JSON.stringify(token))).size).toBe(1);
    }
  });
});

describe("writes", () => {
  it.each(WRITES.map((command) => [nameOf(command), command] as const))(
    "%s stores the same rows and returns the same record",
    async (_, command) => {
      const effects: [Lane, Effect][] = [];
      const marks: unknown[] = [];
      for (const lane of lanesOf(command)) {
        const { answer, effect, transports } = await effectOf(fixture, () =>
          callers[command.as].send(lane, command, "parity-key"),
        );
        expect(answer.ok, `${lane} ${JSON.stringify(answer)}`).toBe(true);
        // Never an empty comparison: the record, its audit row and its receipt are there.
        expect(transports.length, lane).toBeGreaterThan(0);
        expect(new Set(transports), lane).toEqual(new Set([TRANSPORT_OF[lane]]));
        expect(effect.written.mutation_receipt?.rows, lane).toHaveLength(1);
        const receipt = effect.written.mutation_receipt?.rows[0];
        expect(effect.body.mutationId, lane).toBe(receipt?.mutation_id);
        if ("version" in effect.body) expect(effect.body.version, lane).toBe(receipt?.resource_version);
        const { marked, ...rest } = effect;
        effects.push([lane, rest]);
        if (TRANSPORT_OF[lane] === "mcp") marks.push(marked);
      }
      const web = effects[0]?.[1];
      expect(effects.length).toBeGreaterThan(2);
      for (const [lane, effect] of effects.slice(1)) expect(effect, lane).toEqual(web);
      expect(marks).toEqual([expect.any(Object), marks[0]]);
    },
  );
});

interface Refusal {
  label: string;
  command: Command;
  as?: Persona;
  params?: Record<string, string>;
  /** Replaces fields of the command's input. */
  input?: Json;
  given?: string;
  status: 401 | 403 | 404 | 409 | 422;
  code: string;
  /** What MCP adds to a stale write: the version the member would load now. */
  currentVersion?: number;
  /** The CLI refuses this before it sends anything, under the name of this option. */
  option?: string;
}

const read = (name: string): Command => {
  const found = READS.find((command) => nameOf(command) === name);
  if (found === undefined) throw new Error(`no read ${name}`);
  return found;
};
const bump = (table: string, id: string) => `UPDATE ${table} SET version = 4 WHERE id = '${id}'`;
const CONFLICT = { status: 409, code: "VERSION_CONFLICT" } as const;
/** After `bump`. */
const STALE = { ...CONFLICT, currentVersion: 4 } as const;
const HIDDEN = { status: 404, code: "NOT_FOUND" } as const;
const INVALID = { status: 422, code: "VALIDATION_FAILED" } as const;
const secretTask = { taskId: COORD_TASKS.designPrivate };
const secretProject = { projectId: COORD_PROJECTS.designPrivate };

const REFUSALS: readonly Refusal[] = [
  { label: "a hidden project", command: read("project show"), as: "opsStaff", ...HIDDEN },
  { label: "an absent project", command: read("project show"), params: { projectId: "iso-absent-project" }, ...HIDDEN },
  { label: "a hidden task", command: read("task show"), as: "opsStaff", ...HIDDEN },
  { label: "tasks of a hidden project", command: read("task list"), as: "opsStaff", ...HIDDEN },
  { label: "a page size out of range", command: read("task list"), input: { limit: 101 }, ...INVALID, option: "limit" },
  { label: "a cursor of no list", command: read("project list"), input: { cursor: "none" }, ...INVALID },
  { label: "a list for leaders", command: read("get_missing_checkins"), as: "dualStaff", status: 403, code: "FORBIDDEN" },

  { label: "a blank title", command: writeNamed("task create"), input: { title: " " }, ...INVALID, option: "title" },
  { label: "a leader's field from Staff", command: writeNamed("task create"), as: "deliveryStaff", status: 403, code: "FORBIDDEN" },
  { label: "a hidden project", command: writeNamed("task create"), params: secretProject, ...HIDDEN },
  { label: "an assignee outside the project", command: writeNamed("task create"), input: { assigneeUserId: COORD_USERS.opsStaff }, ...INVALID },
  { label: "no changed field", command: writeNamed("update_task"), input: { title: undefined, dueDate: undefined }, ...INVALID },
  { label: "a stale version", command: writeNamed("update_task"), given: bump("task", COORD_TASKS.shared), ...STALE },
  { label: "a hidden task", command: writeNamed("update_task"), params: secretTask, ...HIDDEN },
  { label: "a stale version", command: writeNamed("assign_task"), given: bump("task", COORD_TASKS.shared), ...STALE },
  { label: "Staff", command: writeNamed("assign_task"), as: "dualStaff", status: 403, code: "FORBIDDEN" },
  { label: "a stale version", command: writeNamed("task start"), given: bump("task", COORD_TASKS.delivery), ...STALE },
  { label: "a task that is started", command: writeNamed("task start"), params: { taskId: COORD_TASKS.shared }, status: 422, code: "TRANSITION_REJECTED" },
  { label: "a hidden task", command: writeNamed("task start"), as: "opsStaff", ...HIDDEN },
  { label: "a version not reached yet", command: writeNamed("task submit"), input: { expectedVersion: 9 }, ...CONFLICT, currentVersion: 1 },
  { label: "a member who is not the assignee", command: writeNamed("task submit"), as: "deliveryStaff", status: 403, code: "FORBIDDEN" },
  {
    label: "no evidence",
    command: writeNamed("task submit"),
    given: `DELETE FROM task_evidence WHERE task_id = '${COORD_TASKS.shared}'`,
    status: 422,
    code: "TRANSITION_REJECTED",
  },
  { label: "an owner outside the project", command: writeNamed("raise_blocker"), input: { ownerUserId: COORD_USERS.opsStaff }, ...INVALID },
  { label: "a stale version", command: writeNamed("update_blocker"), given: bump("blocker", ISOLATION_IDS.sharedBlocker), ...STALE },
  { label: "an empty comment", command: writeNamed("comment_on_task"), input: { body: " " }, ...INVALID },
  { label: "a link that is not http", command: writeNamed("add_task_evidence"), input: { url: "ftp://example.test/proof" }, ...INVALID },
  { label: "a period that ends before it starts", command: writeNamed("update create"), input: { periodEnd: "2026-11-01" }, ...INVALID, option: "period-end" },
  { label: "a task of another project", command: writeNamed("update create"), input: { completedTaskIds: [COORD_TASKS.delivery] }, ...INVALID },
  { label: "a hidden project", command: writeNamed("update create"), as: "opsStaff", ...HIDDEN },
  { label: "a private project of another team", command: writeNamed("update create"), as: "deliveryDirector", params: secretProject, ...HIDDEN },
  { label: "a stale version", command: writeNamed("edit_project_update"), given: bump("project_update", COORD_UPDATES.deliveryDraft), ...STALE },
  { label: "a stale version", command: writeNamed("post_project_update"), given: bump("project_update", COORD_UPDATES.deliveryDraft), ...STALE },
  { label: "a version without a check-in", command: writeNamed("checkin"), input: { expectedVersion: 3 }, ...CONFLICT },
  { label: "a note that is too long", command: writeNamed("checkin"), input: { note: "n".repeat(20_000) }, ...INVALID, option: "note" },
  { label: "a hidden update", command: writeNamed("comment_on_update"), params: { updateId: COORD_UPDATES.designPosted }, as: "deliveryDirector", ...HIDDEN },
];

/** What the CLI prints when it refuses an option itself, with the messages of REST. */
function optionRefusal({ cli }: Command, option: string, body: Json): string {
  const messages = Object.values(body.fieldErrors as Record<string, string[]>).flat();
  expect(messages.length).toBeGreaterThan(0);
  const lines = messages.map((message) => `--${option}: ${message}`).join("\n");
  return `dotteam: ${lines}\nRun "dotteam ${cli} --help" for the options.\n`;
}

describe("refusals", () => {
  it("have a name of their own", () => {
    const names = REFUSALS.map(({ command, label }) => `${nameOf(command)} with ${label}`);
    expect(names).toEqual([...new Set(names)]);
  });

  it("cover every write", () => {
    const refused = new Set(REFUSALS.map(({ command }) => nameOf(command)));
    expect(WRITES.map(nameOf).filter((name) => !refused.has(name))).toEqual([]);
  });

  it.each(REFUSALS.map((refusal) => [nameOf(refusal.command), refusal.label, refusal] as const))(
    "%s with %s is refused alike and writes nothing",
    async (_name, _label, refusal) => {
      const { command: base, status, code, option } = refusal;
      const command: Command = {
        ...base,
        params: { ...base.params, ...refusal.params },
        // An `undefined` field is left out.
        input: JSON.parse(JSON.stringify({ ...base.input, ...refusal.input })) as Json,
      };
      if (refusal.given !== undefined) await env.DB.prepare(refusal.given).run();
      const caller = callers[refusal.as ?? base.as];
      const before = await fingerprintButTokenUse();
      const answers = await onLanes(lanesOf(command), (lane) => caller.send(lane, command, `refused-${lane}`));
      expect(await fingerprintButTokenUse()).toEqual(before);
      expectRefusedAlike(answers, {
        status,
        body: { error: code },
        currentVersion: refusal.currentVersion,
        ...(option === undefined ? {} : { stderr: (body) => optionRefusal(command, option, body) }),
      });
    },
  );
});
