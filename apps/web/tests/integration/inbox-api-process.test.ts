import {
  inboxListResponseSchema,
  inboxMarkAllReadResponseSchema,
  inboxMarkReadResponseSchema,
  inboxUnreadCountResponseSchema,
  type InboxItem,
} from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import {
  countUnreadInboxItems,
  inboxRowsQuery,
  listInboxItems,
  unreadInboxCountQuery,
} from "../../src/lib/inbox/inbox-read";
import { markAllInboxItemsRead, markInboxItemRead } from "../../src/lib/inbox/inbox-read-state";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { neutral404 } from "../helpers/conversation-fixture";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  removeTeamMembership,
  resetCoordinationRows,
  setMemberRole,
  setMemberStatus,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { run } from "../helpers/db-mutation-conversation-fixture";
import { NOTICE, composite, create, setColumns, stepOf } from "../helpers/db-mutation-process-fixture";
import { AT, VALID_ROWS, insertStatement, type Row, type StorageTable } from "../helpers/db-process-rows";
import { resetProcessTables } from "../helpers/db-process-reset";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-198 (AC-14, AC-01, AC-02, AC-18, `KP-R5`, `KP-R6`): Inbox items of
// workflow runs and requests. No API writes these notices yet, so the first
// parts insert rows, one readable item per kind, and change one column at a
// time; the last part writes whole rounds through the real guard, which sets
// `source_version`. Refusals compare every row of every table.
//
// The people of TASK-084. The Shared project belongs to Delivery and Design,
// and the Delivery Director is its accountable owner, so its triage owner.

const { shared: SHARED, delivery: DELIVERY, designPrivate: DESIGN_PRIVATE, ops: OPS } = COORD_PROJECTS;
const SOURCES = { messages: false, process: true };
const LATER: Row = { state_version: 2, version: 2 };

let fixture: CoordinationApiFixture;
type PersonName = keyof CoordinationApiFixture;
const idOf = (name: PersonName) => fixture[name].userId;

beforeAll(async () => {
  await resetProcessTables();
  fixture = await setupCoordinationApiFixture();
}, 60_000);

/** A valid row; the people of the shared row are not in this fixture, so the `owner` stands in for them. */
function add(table: StorageTable, row: Row): D1PreparedStatement {
  const valid = Object.entries(VALID_ROWS[table])
    .filter(([name]) => !["scope_type", "project_id", "team_id"].includes(name))
    .map(([name, value]) => [name, String(value).startsWith("user-") ? idOf("owner") : value]);
  return insertStatement(table, { ...Object.fromEntries(valid), ...row } as Row);
}

const inProject = (id: string): Row => ({ scope_type: "project", project_id: id, team_id: null });
const inTeam = (id: string): Row => ({ scope_type: "team", project_id: null, team_id: id });
const ORGANIZATION: Row = { scope_type: "organization", project_id: null, team_id: null };

/** A run named `id` with one step `<id>-step`, which a Director or CTO approves. */
const runRows = (id: string, scope: Row, runRow: Row, stepRow: Row) => [
  add("workflow_run", {
    id, workflow_id: "flow", pinned_version: 1, name: `Run ${id}`, name_normalized: `run ${id}`, owner_user_id: idOf("deliveryStaff"), ...scope, ...runRow,
  }),
  add("workflow_run_step", {
    id: `${id}-step`, run_id: id, version_step_id: "flow-text", step_key: "check", position: 1, status: "active", assignee_user_id: idOf("dualStaff"), ...stepRow,
  }),
];
const requestRow = (id: string, row: Row) =>
  add("intake_item", { id, title: `Title ${id}`, title_normalized: `title ${id}`, project_id: SHARED, captured_by_user_id: idOf("deliveryStaff"), ...row });
const changeRow = (id: string, requestId: string, row: Row = {}) =>
  add("scope_change", { id, intake_item_id: requestId, project_id: SHARED, base_baseline_version: null, proposed_by_user_id: idOf("designCto"), ...row });

const SUBMITTED = (): Row => ({ status: "in_review", submitted_at: AT, submitted_by_user_id: idOf("dualStaff") });
const FAILED: Row = { status: "failed" };
const DECIDED = (): Row => ({ decided_at: AT, decided_by_user_id: idOf("owner") });

/** What each kind points at, and who gets it. The ids are those of the rows of `seed()`. */
const KINDS = {
  workflow_step_assigned: { to: "dualStaff", run: "assigned", step: true },
  workflow_step_returned: { to: "dualStaff", run: "returned", step: true },
  workflow_step_review_requested: { to: "designCto", run: "review", step: true },
  workflow_run_failed: { to: "deliveryStaff", run: "failed", step: false },
  request_triage_requested: { to: "deliveryDirector", request: "triage" },
  scope_change_decision_requested: { to: "deliveryDirector", request: "proposal", change: "proposal-1" },
  request_decided: { to: "deliveryStaff", request: "rejected" },
  scope_change_decided: { to: "designCto", request: "changed", change: "changed-1" },
} as const satisfies Record<string, { to: PersonName; run?: string; step?: boolean; request?: string; change?: string }>;
type Kind = keyof typeof KINDS;
const ALL = Object.keys(KINDS) as Kind[];
const RUN_KINDS = ALL.filter((kind) => "run" in KINDS[kind]);
const REQUEST_KINDS = ALL.filter((kind) => "request" in KINDS[kind]);
const UPDATE_KINDS: readonly Kind[] = ["request_decided", "scope_change_decided"];
const ACTION_KINDS = ALL.filter((kind) => !UPDATE_KINDS.includes(kind));
const tabOf = (kind: Kind) => (UPDATE_KINDS.includes(kind) ? "updates" : "action");

/** One item with the id `id`; Ops Staff, who takes part in none of it, caused it. */
function alertRow(kind: Kind, id: string = kind, row: Row = {}): D1PreparedStatement {
  const source: { to: PersonName; run?: string; step?: boolean; request?: string; change?: string } = KINDS[kind];
  return add("notification", {
    id,
    kind,
    dedup_key: id,
    recipient_user_id: idOf(source.to),
    action_required: UPDATE_KINDS.includes(kind) ? 0 : 1,
    workflow_run_id: source.run ?? null,
    workflow_run_step_id: source.step === true ? `${source.run}-step` : null,
    intake_item_id: source.request ?? null,
    scope_change_id: source.change ?? null,
    actor_user_id: idOf("opsStaff"),
    ...row,
  });
}

beforeEach(async () => {
  await resetProcessTables();
  await resetCoordinationRows();
  await env.DB.batch([
    env.DB.prepare("UPDATE member SET role = 'owner', status = 'active' WHERE user_id = ?").bind(idOf("owner")),
    env.DB.prepare("UPDATE project SET owner_user_id = ?, requires_owner_approval = 0, archived_at = NULL, archived_by_user_id = NULL").bind(idOf("owner")),
    env.DB.prepare("UPDATE project SET owner_user_id = ? WHERE id IN (?, ?)").bind(idOf("deliveryDirector"), SHARED, DELIVERY),
    env.DB.prepare("UPDATE workspace_module SET enabled = 1"),
    add("workflow", { id: "flow", name: "Flow", name_normalized: "flow", latest_version: 1, published_draft_revision: 1, ...ORGANIZATION }),
    add("workflow_version", { workflow_id: "flow", version: 1, step_count: 1 }),
    add("workflow_version_step", {
      id: "flow-text", workflow_id: "flow", version: 1, position: 1, step_key: "check", title: "Check the result", approver_roles_json: '["director","cto"]',
    }),
    ...runRows("assigned", inProject(SHARED), {}, {}),
    ...runRows("returned", inProject(SHARED), {}, {}),
    ...runRows("review", inProject(SHARED), {}, SUBMITTED()),
    ...runRows("failed", inProject(SHARED), FAILED, FAILED),
    requestRow("triage", {}),
    requestRow("proposal", { status: "out_of_scope" }),
    requestRow("rejected", { status: "rejected", decision_reason: "Synthetic reason", ...DECIDED() }),
    requestRow("changed", { status: "out_of_scope" }),
    changeRow("proposal-1", "proposal"),
    changeRow("changed-1", "changed", { status: "rejected", decided_reason: "Synthetic reason", ...DECIDED() }),
    ...ALL.map((kind) => alertRow(kind)),
  ]);
});

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

async function call(member: CoordinationApiMember, path: string, method: "GET" | "POST" = "GET"): Promise<Response> {
  return callWorker(path, {
    method,
    headers: { Cookie: member.cookie, ...(method === "POST" && { Origin: AUTH_ORIGIN, "Content-Type": "application/json" }) },
    ...(method === "POST" && { body: {} }),
  });
}
async function text(response: Response): Promise<string> {
  const body = await response.text();
  expect(response.status, body.slice(0, 300)).toBe(200);
  return body;
}
const rawList = async (name: PersonName, tab: string, query = "") => text(await call(fixture[name], `/api/v1/inbox?tab=${tab}&limit=100${query}`));
const parse = (raw: string) => inboxListResponseSchema.parse(JSON.parse(raw));
const isProcess = (item: InboxItem) => "run" in item || "request" in item;
/** Items of runs and requests on both tabs. */
const items = async (name: PersonName) =>
  [...parse(await rawList(name, "action")).items, ...parse(await rawList(name, "updates")).items].filter(isProcess);
const itemOf = async (name: PersonName, id: string) => (await items(name)).find((item) => item.id === id);
const unread = async (name: PersonName) => {
  const { unreadCount, byTab } = inboxUnreadCountResponseSchema.parse(JSON.parse(await text(await call(fixture[name], "/api/v1/inbox/unread-count"))));
  expect(unreadCount).toBe(byTab.action + byTab.updates);
  return byTab;
};
const markRead = (name: PersonName, id: string) => call(fixture[name], `/api/v1/inbox/${id}/read`, "POST");
const readAll = async (name: PersonName) =>
  inboxMarkAllReadResponseSchema.parse(JSON.parse(await text(await call(fixture[name], "/api/v1/inbox/read-all", "POST")))).markedCount;
const readAt = async (id: string) => (await env.DB.prepare("SELECT read_at FROM notification WHERE id = ?").bind(id).first<string | null>("read_at")) ?? null;
const switchModule = (id: string, on: boolean) => run("UPDATE workspace_module SET enabled = ? WHERE id = ?", on ? 1 : 0, id);

/** Marking the item is the answer for an absent one, and no row of any table changes. */
async function expectAbsent(name: PersonName, id: string): Promise<void> {
  const before = await everyRow();
  const refused = await neutral404(await markRead(name, id));
  expect(await everyRow()).toEqual(before);
  expect(refused).toEqual(await neutral404(await markRead(name, "absent")));
}

/** The items of `name` with `ids` are nowhere: not listed, not counted, not markable, and left alone by read-all. */
async function expectGone(name: PersonName, ids: readonly string[], unreadBefore: { action: number; updates: number }): Promise<void> {
  const gone = (tab: "action" | "updates") => ids.filter((id) => tabOf(id as Kind) === tab).length;
  const listed = (await items(name)).map((item) => item.id);
  expect(listed.filter((id) => ids.includes(id))).toEqual([]);
  const left = { action: unreadBefore.action - gone("action"), updates: unreadBefore.updates - gone("updates") };
  expect(await unread(name)).toEqual(left);
  for (const id of ids) await expectAbsent(name, id);
  expect(await readAll(name)).toBe(left.action + left.updates);
  for (const id of ids) expect([id, await readAt(id)]).toEqual([id, null]);
}

// ---------------------------------------------------------------------------

describe("an item of a run or a request", () => {
  const nothing = { task: null, update: null, handover: null, blockerId: null, commentId: null };
  const project = { id: SHARED, name: "Orbit Shared Launch" };

  it.each(ALL)("lists and counts %s as unread, with its source and its place", async (kind) => {
    const source = KINDS[kind];
    const about =
      "run" in source
        ? { run: { id: source.run, name: `Run ${source.run}`, step: source.step ? { id: `${source.run}-step`, title: "Check the result" } : null } }
        : { request: { id: source.request, title: `Title ${source.request}` }, projectHidden: false };
    const tab = tabOf(kind);
    expect((await itemOf(source.to, kind))).toEqual({
      ...nothing,
      ...about,
      id: kind,
      kind,
      actionRequired: tab === "action",
      readAt: null,
      createdAt: expect.stringMatching(/Z$/) as string,
      actor: { id: idOf("opsStaff"), name: fixture.opsStaff.name },
      scope: { scopeType: "project", project },
      project,
      resolved: tab === "action" ? false : null,
    });
    expect(parse(await rawList(source.to, tab)).items.map((item) => item.id)).toContain(kind);
    expect(parse(await rawList(source.to, "updates", "&filter=messages")).items).toEqual([]);
    const before = await unread(source.to);
    const marked = inboxMarkReadResponseSchema.parse(JSON.parse(await text(await markRead(source.to, kind))));
    expect(await unread(source.to)).toEqual({ ...before, [tab]: before[tab] - 1 });
    // Read is not solved.
    expect(await itemOf(source.to, kind)).toMatchObject({ readAt: marked.readAt, resolved: tab === "action" ? false : null });
    expect(inboxMarkReadResponseSchema.parse(JSON.parse(await text(await markRead(source.to, kind))))).toEqual(marked);
  });

  it("reaches only its recipient, who alone may mark it", async () => {
    for (const kind of ALL) {
      for (const name of ["owner", "designStaff"] as const) {
        expect((await items(name)).map((item) => item.id)).toEqual([]);
        await expectAbsent(name, kind);
      }
    }
  });

  it("names the team or the whole company where there is no project", async () => {
    await env.DB.batch([
      ...runRows("team-run", inTeam(COORD_TEAMS.delivery), {}, {}),
      ...runRows("company-run", ORGANIZATION, {}, {}),
      requestRow("no-project", { project_id: null }),
      alertRow("workflow_step_assigned", "in-team", { workflow_run_id: "team-run", workflow_run_step_id: "team-run-step" }),
      alertRow("workflow_step_assigned", "in-company", { workflow_run_id: "company-run", workflow_run_step_id: "company-run-step" }),
      alertRow("request_triage_requested", "without-project", { intake_item_id: "no-project", recipient_user_id: idOf("owner") }),
    ]);
    const team = { scopeType: "team", team: { id: COORD_TEAMS.delivery, name: "Team delivery" } };
    expect(await itemOf("dualStaff", "in-team")).toMatchObject({ scope: team, project: null, resolved: false });
    expect(await itemOf("dualStaff", "in-company")).toMatchObject({ scope: { scopeType: "organization" }, project: null, resolved: false });
    expect(await itemOf("owner", "without-project")).toMatchObject({
      scope: { scopeType: "organization" }, project: null, projectHidden: false, resolved: false,
    });
  });

  it("reads present names, and marks everything the reader sees", async () => {
    await setColumns("workflow_run", "assigned", { name: "Renamed run" });
    await run("UPDATE project SET name = 'Renamed project' WHERE id = ?", SHARED);
    expect(await itemOf("dualStaff", "workflow_step_assigned")).toMatchObject({ run: { name: "Renamed run" }, project: { name: "Renamed project" } });
    await run("UPDATE project SET name = 'Orbit Shared Launch' WHERE id = ?", SHARED);
    const { action, updates } = await unread("deliveryDirector");
    expect(action).toBeGreaterThanOrEqual(2);
    expect(await readAll("deliveryDirector")).toBe(action + updates);
    expect(await unread("deliveryDirector")).toEqual({ action: 0, updates: 0 });
    expect(await readAt("request_triage_requested")).not.toBeNull();
    // Another person's items stay as they were.
    expect(await readAt("request_decided")).toBeNull();
  });
});

describe("who still sees it", () => {
  /** Nobody of the fixture but the `owner` sees the Shared project any more. */
  const closeShared = () =>
    env.DB.batch([
      env.DB.prepare("DELETE FROM project_team WHERE project_id = ?").bind(SHARED),
      env.DB.prepare("UPDATE project SET owner_user_id = ? WHERE id = ?").bind(idOf("owner"), SHARED),
    ]);

  it.each(ALL.filter((kind) => kind !== "request_decided"))("drops %s with the access to its source, and brings it back unread", async (kind) => {
    const { to } = KINDS[kind];
    const mine = ALL.filter((other) => KINDS[other].to === to && other !== "request_decided");
    // The reader sees nothing else of the Shared project, so only these leave the count.
    await run("DELETE FROM notification WHERE project_id = ?", SHARED);
    const before = await unread(to);
    await closeShared();
    await expectGone(to, mine, before);
    await run("INSERT INTO project_team (project_id, team_id) VALUES (?, ?), (?, ?)", SHARED, COORD_TEAMS.delivery, SHARED, COORD_TEAMS.design);
    expect(await itemOf(to, kind)).toMatchObject({ readAt: null });
  });

  it("follows the team of a run, also through an old cursor", async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM notification"),
      ...runRows("team-run", inTeam(COORD_TEAMS.delivery), {}, {}),
      ...["newest", "middle", "oldest"].map((id, index) =>
        alertRow("workflow_step_assigned", id, {
          workflow_run_id: index === 0 ? "assigned" : "team-run",
          workflow_run_step_id: index === 0 ? "assigned-step" : "team-run-step",
          created_at: `2026-12-27T0${9 - index}:00:00Z`,
        }),
      ),
    ]);
    const page = async (cursor = "") => parse(await text(await call(fixture.dualStaff, `/api/v1/inbox?tab=action&limit=1${cursor}`)));
    const first = await page();
    expect(first.items.map((item) => item.id)).toEqual(["newest"]);
    const cursor = `&cursor=${encodeURIComponent(first.nextCursor!)}`;
    expect((await page(cursor)).items.map((item) => item.id)).toEqual(["middle"]);
    expect(await unread("dualStaff")).toEqual({ action: 3, updates: 0 });

    await removeTeamMembership(COORD_TEAMS.delivery, idOf("dualStaff"));
    expect(await page(cursor)).toMatchObject({ items: [], nextCursor: null });
    expect(await unread("dualStaff")).toEqual({ action: 1, updates: 0 });
    for (const id of ["middle", "oldest"]) await expectAbsent("dualStaff", id);
    expect(await readAll("dualStaff")).toBe(1);
    expect([await readAt("newest"), await readAt("middle"), await readAt("oldest")]).toEqual([expect.any(String), null, null]);
  });

  it("decides in the statement itself, whatever the scope that was read before", async () => {
    const db = createDb(env.DB);
    await closeShared();
    const stale = { userId: idOf("deliveryDirector"), role: "owner" as const, teamIds: [COORD_TEAMS.delivery] };
    const listed = await listInboxItems(db, stale, "action", { after: null, fetchLimit: 50 }, SOURCES);
    expect(listed.filter(isProcess)).toEqual([]);
    expect(await markInboxItemRead(db, stale.userId, "request_triage_requested", SOURCES)).toBeNull();
    await run("DELETE FROM notification WHERE workflow_run_id IS NULL AND intake_item_id IS NULL");
    expect(await countUnreadInboxItems(db, stale, SOURCES)).toEqual({ unreadCount: 0, byTab: { action: 0, updates: 0 } });
    expect(await markAllInboxItemsRead(db, stale.userId, SOURCES)).toBe(0);
    // An inactive member sees none, not even of the whole company or of an own request.
    await run("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)", SHARED, COORD_TEAMS.delivery);
    const captured = { ...stale, userId: idOf("deliveryStaff") };
    expect((await listInboxItems(db, captured, "updates", { after: null, fetchLimit: 50 }, SOURCES)).map(({ id }) => id)).toEqual(["request_decided"]);
    await setMemberStatus(captured.userId, "suspended");
    expect(await listInboxItems(db, captured, "updates", { after: null, fetchLimit: 50 }, SOURCES)).toEqual([]);
    expect(await countUnreadInboxItems(db, captured, SOURCES)).toMatchObject({ unreadCount: 0 });
    expect(await markAllInboxItemsRead(db, captured.userId, SOURCES)).toBe(0);
  });

  it("tells who captured a request the answer without the project, and nothing else about it", async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM notification"),
      ...REQUEST_KINDS.map((kind) => alertRow(kind, kind, { recipient_user_id: idOf("opsStaff"), actor_user_id: idOf("owner") })),
      env.DB.prepare("UPDATE intake_item SET captured_by_user_id = ?").bind(idOf("opsStaff")),
    ]);
    const updates = await rawList("opsStaff", "updates");
    for (const secret of [SHARED, "Orbit Shared Launch", COORD_TEAMS.delivery, "Team delivery", COORD_TEAMS.design, "Team design"]) {
      expect(updates).not.toContain(secret);
    }
    expect(parse(updates).items).toEqual([
      {
        ...{ id: "request_decided", kind: "request_decided", actionRequired: false, readAt: null, createdAt: expect.any(String) as string },
        actor: { id: idOf("owner"), name: expect.any(String) as string },
        request: { id: "rejected", title: "Title rejected" },
        projectHidden: true,
        scope: null,
        project: null,
        ...{ task: null, update: null, handover: null, blockerId: null, commentId: null, resolved: null },
      },
    ]);
    expect(parse(await rawList("opsStaff", "action")).items).toEqual([]);
    expect(await unread("opsStaff")).toEqual({ action: 0, updates: 1 });
    for (const kind of REQUEST_KINDS.filter((other) => other !== "request_decided")) await expectAbsent("opsStaff", kind);
    expect(await readAll("opsStaff")).toBe(1);
    expect(await readAt("request_decided")).not.toBeNull();
  });
});

describe("a module that is off", () => {
  it.each([["workflows", RUN_KINDS, REQUEST_KINDS], ["requests", REQUEST_KINDS, RUN_KINDS]] as const)(
    "%s: its items do not exist, and come back unread",
    async (moduleId, hidden, kept) => {
      const people = [...new Set(ALL.map((kind) => KINDS[kind].to))];
      const before = new Map<PersonName, Awaited<ReturnType<typeof unread>>>();
      for (const name of people) before.set(name, await unread(name));
      await switchModule(moduleId, false);
      for (const name of people) {
        const own = (kinds: readonly Kind[]) => kinds.filter((kind) => KINDS[kind].to === name);
        expect((await items(name)).map((item) => item.id).sort()).toEqual([...own(kept)].sort());
        await expectGone(name, own(hidden), before.get(name)!);
      }
      await switchModule(moduleId, true);
      for (const kind of hidden) expect([kind, await itemOf(KINDS[kind].to, kind)]).toMatchObject([kind, { readAt: null }]);
      // Read-all did reach the items of the other module.
      for (const kind of kept) expect([kind, await readAt(kind)]).toEqual([kind, expect.any(String)]);
    },
  );
});

it("hides the items of a module that is off from the owner too", async () => {
  await env.DB.batch([
    alertRow("workflow_step_review_requested", "owner-review", { recipient_user_id: idOf("owner") }),
    alertRow("request_triage_requested", "owner-triage", { recipient_user_id: idOf("owner") }),
  ]);
  for (const [moduleId, id] of [["workflows", "owner-review"], ["requests", "owner-triage"]] as const) {
    await run("UPDATE notification SET read_at = NULL");
    const before = await unread("owner");
    await switchModule(moduleId, false);
    await expectGone("owner", [id], before);
    await switchModule(moduleId, true);
    expect(await itemOf("owner", id)).toMatchObject({ readAt: null });
  }
});

it("gives a personal token the answers it had without any such item", async () => {
  const people = [...new Set(ALL.map((kind) => KINDS[kind].to))];
  const tokens = await Promise.all(people.map(async (name) => (await insertPat({ userId: idOf(name) })).token));
  const answers = async () => {
    const all = [];
    for (const token of tokens) {
      for (const path of ["/api/v1/inbox?tab=action", "/api/v1/inbox?tab=updates", "/api/v1/inbox/unread-count"]) all.push(await text(await patApi(token, path)));
    }
    return all;
  };
  const withItems = await answers();
  await run("DELETE FROM notification WHERE workflow_run_id IS NOT NULL OR intake_item_id IS NOT NULL");
  expect(withItems).toEqual(await answers());
});

// ---------------------------------------------------------------------------

describe("solved", () => {
  const solved = async (kind: Kind, name: PersonName = KINDS[kind].to, id: string = kind) => {
    const item = await itemOf(name, id);
    expect(item, `${id} is listed for ${name}`).toBeDefined();
    return item!.resolved;
  };
  const step = (id: string, row: Row) => () => setColumns("workflow_run_step", `${id}-step`, row);
  const runOf = (id: string, row: Row) => () => setColumns("workflow_run", id, row);
  const request = (id: string, row: Row) => () => setColumns("intake_item", id, row);
  const projectIs = (row: Row) => () => setColumns("project", SHARED, row);
  const CLOSED: [string, () => Promise<unknown>][] = [
    ["a completed project", projectIs({ lifecycle: "completed" })],
    ["a canceled project", projectIs({ lifecycle: "canceled" })],
    ["an archived project that was not completed", async () => projectIs({ lifecycle: "active", archived_at: AT, archived_by_user_id: idOf("owner") })()],
    ["an archived project", async () => projectIs({ lifecycle: "completed", archived_at: AT, archived_by_user_id: idOf("owner") })()],
  ];
  const canceled = (id: string): [string, () => Promise<unknown>] => ["a canceled run", runOf(id, { status: "canceled", finished_at: AT })];
  const EVENTS: Partial<Record<Kind, [string, () => Promise<unknown>][]>> = {
    ...Object.fromEntries(
      (["workflow_step_assigned", "workflow_step_returned"] as const).map((kind) => {
        const id = KINDS[kind].run;
        return [
          kind,
          [
            ["a submitted step", () => step(id, SUBMITTED())()],
            ["a completed step", step(id, { status: "completed" })],
            ["a failed step", step(id, FAILED)],
            ["a skipped step", step(id, { status: "skipped", skip_reason: "Synthetic" })],
            ["a step set aside", step(id, { status: "superseded" })],
            ["another person", () => step(id, { assignee_user_id: idOf("designStaff") })()],
            ["a newer state", step(id, LATER)],
            canceled(id),
            ...CLOSED,
          ],
        ];
      }),
    ),
    workflow_step_review_requested: [
      ["an approved step", step("review", { status: "completed" })],
      ["a returned step", step("review", { status: "active" })],
      ["a step set aside", step("review", { status: "superseded" })],
      ["a newer state", step("review", LATER)],
      ["the own submission", () => step("review", { submitted_by_user_id: idOf("designCto") })()],
      ["a role that is not listed", () => run(`UPDATE workflow_version_step SET approver_roles_json = '["director"]'`)],
      ["another role", () => setMemberRole(idOf("designCto"), "staff")],
      ["a reader who no longer leads the project", async () => {
        await projectIs({ owner_user_id: idOf("designCto") })();
        await removeTeamMembership(COORD_TEAMS.design, idOf("designCto"));
      }],
      canceled("review"),
      ...CLOSED,
    ],
    workflow_run_failed: [
      ["a retry", runOf("failed", { status: "active" })],
      ["another run owner", () => runOf("failed", { owner_user_id: idOf("dualStaff") })()],
      ["a newer state", runOf("failed", LATER)],
      canceled("failed"),
      ...CLOSED,
    ],
    request_triage_requested: [
      ["an accepted request", () => request("triage", { status: "in_scope", task_id: "coord-task-shared", ...DECIDED() })()],
      ["a proposed scope change", request("triage", { status: "out_of_scope" })],
      ["a rejected request", () => request("triage", { status: "rejected", decision_reason: "Synthetic", ...DECIDED() })()],
      ["a newer state", request("triage", LATER)],
      ["another accountable owner", () => projectIs({ owner_user_id: idOf("owner") })()],
      ["an accountable owner who no longer leads the project", () => removeTeamMembership(COORD_TEAMS.delivery, idOf("deliveryDirector"))],
      ["an accountable owner of another role", () => setMemberRole(idOf("deliveryDirector"), "staff")],
      ["a removed project", request("triage", { project_id: null })],
      ...CLOSED,
    ],
    scope_change_decision_requested: [
      ["an approval", () => setColumns("scope_change", "proposal-1", { status: "approved", ...DECIDED() })],
      ["a rejection", () => setColumns("scope_change", "proposal-1", { status: "rejected", decided_reason: "Synthetic", ...DECIDED() })],
      ["a project that asks for the owner", projectIs({ requires_owner_approval: 1 })],
      ["a reader who no longer leads the project", () => removeTeamMembership(COORD_TEAMS.delivery, idOf("deliveryDirector"))],
      ["another role", () => setMemberRole(idOf("deliveryDirector"), "staff")],
      ...CLOSED,
    ],
  };
  const CASES = ACTION_KINDS.flatMap((kind) => EVENTS[kind]!.map(([event, change]) => [kind, event, change] as const));

  it.each(CASES)("%s by %s", async (kind, _event, change) => {
    expect(await solved(kind)).toBe(false);
    await change();
    expect(await solved(kind)).toBe(true);
  });

  it("covers every action kind", () => {
    expect(Object.keys(EVENTS).sort()).toEqual([...ACTION_KINDS].sort());
  });

  it.each(UPDATE_KINDS)("%s never is", async (kind) => {
    const { request: id } = KINDS[kind] as { request: string };
    for (const change of [
      request(id, { state_version: 3, version: 3 }),
      projectIs({ requires_owner_approval: 1 }),
      ...CLOSED.map(([, close]) => close),
    ]) {
      await change();
      expect(await solved(kind)).toBeNull();
    }
  });

  it("not by ticks, proof, a new due date, another name, a version alone or the start of triage", async () => {
    await env.DB.batch([
      ...["assigned", "returned", "review", "failed"].flatMap((id) => [
        add("workflow_run_step_check", { run_step_id: `${id}-step`, item_key: "read", checked_by_user_id: idOf("dualStaff") }),
        add("workflow_step_evidence", { id: `${id}-proof`, run_step_id: `${id}-step`, added_by_user_id: idOf("dualStaff") }),
      ]),
      env.DB.prepare("UPDATE workflow_run_step SET due_on = '2027-02-01', version = 4"),
      env.DB.prepare("UPDATE workflow_run SET name = 'Another name', version = 4"),
      env.DB.prepare("UPDATE intake_item SET title = 'Another title', version = 4"),
      env.DB.prepare("UPDATE intake_item SET status = 'triage' WHERE id = 'triage'"),
    ]);
    for (const kind of ACTION_KINDS) expect([kind, await solved(kind)]).toEqual([kind, false]);
    // A paused run waits for its person all the same.
    await setColumns("workflow_run", "assigned", { status: "paused", paused_at: AT });
    expect(await solved("workflow_step_assigned")).toBe(false);
  });

  it("judges an item without a stored state by the present one alone", async () => {
    await run("UPDATE notification SET source_version = NULL");
    for (const kind of ACTION_KINDS) expect([kind, await solved(kind)]).toEqual([kind, false]);
    await setColumns("workflow_run", "failed", { status: "active", state_version: 2, version: 2 });
    expect(await solved("workflow_run_failed")).toBe(true);
  });

  it("does not compare a scope change with the state of its request, which had other states before it", async () => {
    await setColumns("intake_item", "proposal", { state_version: 5, version: 5 });
    expect(await solved("scope_change_decision_requested")).toBe(false);
  });

  it("stays so for a scope change after a second one on the same request", async () => {
    await setColumns("scope_change", "proposal-1", { status: "rejected", decided_reason: "Synthetic", ...DECIDED() });
    await env.DB.batch([changeRow("proposal-2", "proposal"), alertRow("scope_change_decision_requested", "second", { scope_change_id: "proposal-2" })]);
    expect(await solved("scope_change_decision_requested")).toBe(true);
    expect(await solved("scope_change_decision_requested", "deliveryDirector", "second")).toBe(false);
  });

  it.each([
    ["team", () => inTeam(COORD_TEAMS.delivery), "deliveryDirector", '["cto"]'],
    ["organization", () => ORGANIZATION, "designCto", '["director"]'],
  ] as const)("a review in a run of the %s waits for a leader of it with a listed role", async (_scope, scopeOf, leader, otherRole) => {
    await env.DB.batch([
      ...runRows("wide", scopeOf(), {}, SUBMITTED()),
      alertRow("workflow_step_review_requested", "wide-review", {
        workflow_run_id: "wide", workflow_run_step_id: "wide-step", recipient_user_id: idOf(leader),
      }),
    ]);
    const isSolved = () => solved("workflow_step_review_requested", leader, "wide-review");
    expect(await isSolved()).toBe(false);
    await run("UPDATE workflow_version_step SET approver_roles_json = ?", otherRole);
    expect(await isSolved()).toBe(true);
    await run(`UPDATE workflow_version_step SET approver_roles_json = '["director","cto"]'`);
    expect(await isSolved()).toBe(false);
    await setMemberRole(idOf(leader), "staff");
    expect(await isSolved()).toBe(true);
  });

  it("a scope change waits for every leader of the project and the owner, whoever triages its requests", async () => {
    await alertRow("scope_change_decision_requested", "owner-decides", { recipient_user_id: idOf("owner") }).run();
    // The Delivery Director is the triage owner.
    expect(await solved("scope_change_decision_requested", "owner", "owner-decides")).toBe(false);
    await projectIs({ owner_user_id: idOf("designCto") })();
    expect(await solved("request_triage_requested")).toBe(true);
    expect(await solved("scope_change_decision_requested")).toBe(false);
    expect(await solved("scope_change_decision_requested", "owner", "owner-decides")).toBe(false);
  });

  it("leaves a decision with the owner: any submission, a project that asks for it, and requests nobody else triages", async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM notification"),
      ...ACTION_KINDS.map((kind) => alertRow(kind, kind, { recipient_user_id: idOf("owner") })),
      requestRow("no-project", { project_id: null }),
      alertRow("request_triage_requested", "without-project", { intake_item_id: "no-project", recipient_user_id: idOf("owner") }),
      alertRow("request_triage_requested", "leader", { intake_item_id: "no-project", recipient_user_id: idOf("designCto") }),
    ]);
    await setColumns("workflow_run_step", "review-step", { submitted_by_user_id: idOf("owner") });
    await run("UPDATE workflow_version_step SET approver_roles_json = '[]'");
    await setColumns("project", SHARED, { requires_owner_approval: 1 });
    expect(await solved("workflow_step_review_requested", "owner")).toBe(false);
    expect(await solved("scope_change_decision_requested", "owner")).toBe(false);
    expect(await solved("request_triage_requested", "owner", "without-project")).toBe(false);
    // A leader reads it, but is not its triage owner.
    expect(await solved("request_triage_requested", "designCto", "leader")).toBe(true);
    // The accountable owner leads the project, so the request is theirs, until they lose that.
    expect(await solved("request_triage_requested", "owner")).toBe(true);
    await setMemberStatus(idOf("deliveryDirector"), "suspended");
    expect(await solved("request_triage_requested", "owner")).toBe(false);
  });

  it("a moved request leaves the list of a former triage owner who cannot see its new project, and is solved for one who can", async () => {
    const before = await unread("deliveryDirector");
    await setColumns("intake_item", "triage", { project_id: DESIGN_PRIVATE, ...LATER });
    await expectGone("deliveryDirector", ["request_triage_requested"], before);
    await setColumns("intake_item", "triage", { project_id: DELIVERY });
    await setColumns("project", DELIVERY, { owner_user_id: idOf("owner") });
    expect(await solved("request_triage_requested")).toBe(true);
    await setColumns("intake_item", "triage", { project_id: OPS });
    expect(await itemOf("deliveryDirector", "request_triage_requested")).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Whole rounds, written by the guard
  // -------------------------------------------------------------------------

  describe("in rounds", () => {
    interface Move {
      /** Changes of the step; `state` says that the write begins a new state of it. */
      step?: Row;
      run?: Row;
      alerts?: readonly [Kind, PersonName][];
    }
    const versionOf = async (table: string, id: string) => (await env.DB.prepare(`SELECT version FROM ${table} WHERE id = ?`).bind(id).first<number>("version"))!;
    /** One command on the run `round`: the step first, the run last, with the notices as its children. */
    async function act(actor: PersonName, { step: stepChanges, run: runChanges = {}, alerts = [] }: Move): Promise<void> {
      const stepVersion = await versionOf("workflow_run_step", "round-step");
      const runVersion = await versionOf("workflow_run", "round");
      const result = await composite(idOf(actor), [
        ...(stepChanges === undefined
          ? []
          : [stepOf("workflow_run_step", "round-step", { ...stepChanges, state_version: stepVersion + 1 }, { version: stepVersion })]),
        stepOf("workflow_run", "round", { name: "Round", name_normalized: "round", ...runChanges, ...("status" in runChanges && { state_version: runVersion + 1 }) }, {
          version: runVersion,
          children: alerts.map(([kind, name]) => ({
            kind: "insert",
            table: "notification",
            values: { recipient_user_id: idOf(name), kind, workflow_run_step_id: kind === "workflow_run_failed" ? null : "round-step" },
          })),
        }),
      ]);
      expect(result).toMatchObject({ ok: true });
    }
    const submit = (actor: PersonName, ...to: PersonName[]) =>
      act(actor, {
        step: { status: "in_review", submitted_at: AT, submitted_by_user_id: idOf(actor) },
        alerts: to.map((name) => ["workflow_step_review_requested", name]),
      });
    const giveBack = (actor: PersonName, ...to: PersonName[]) =>
      act(actor, { step: { status: "active" }, alerts: to.map((name) => ["workflow_step_returned", name]) });
    const fail = (actor: PersonName, ...to: PersonName[]) =>
      act(actor, { step: { status: "failed" }, run: { status: "failed" }, alerts: to.map((name) => ["workflow_run_failed", name]) });
    const retry = (actor: PersonName, attempt: number, ...to: PersonName[]) =>
      act(actor, { step: { status: "active", attempt }, run: { status: "active" }, alerts: to.map((name) => ["workflow_step_assigned", name]) });
    /** Open items of everybody. */
    async function open(): Promise<Partial<Record<PersonName, string[]>>> {
      const all: Partial<Record<PersonName, string[]>> = {};
      for (const name of Object.keys(fixture) as PersonName[]) {
        const kinds = (await items(name)).filter((item) => item.resolved === false).map((item) => item.kind);
        if (kinds.length > 0) all[name] = kinds;
      }
      return all;
    }

    beforeEach(async () => {
      await env.DB.batch([env.DB.prepare("DELETE FROM notification"), ...runRows("round", inProject(SHARED), {}, {})]);
    });

    it("submit, return, fail and retry leave a person at most one open item of a step", async () => {
      await act("deliveryStaff", { step: { due_on: "2027-02-01" }, alerts: [["workflow_step_assigned", "dualStaff"]] });
      expect(await open()).toEqual({ dualStaff: ["workflow_step_assigned"] });
      await submit("dualStaff", "deliveryDirector", "designCto");
      expect(await open()).toEqual({ deliveryDirector: ["workflow_step_review_requested"], designCto: ["workflow_step_review_requested"] });
      await giveBack("designCto", "dualStaff");
      expect(await open()).toEqual({ dualStaff: ["workflow_step_returned"] });
      await fail("dualStaff", "deliveryStaff");
      expect(await open()).toEqual({ deliveryStaff: ["workflow_run_failed"] });
      await retry("deliveryStaff", 2, "dualStaff");
      expect(await open()).toEqual({ dualStaff: ["workflow_step_assigned"] });
      await submit("dualStaff", "deliveryDirector", "designCto");
      expect(await open()).toEqual({ deliveryDirector: ["workflow_step_review_requested"], designCto: ["workflow_step_review_requested"] });
      expect(await items("dualStaff")).toHaveLength(3);
    });

    it("a leader who submits the second attempt has no open review of the first", async () => {
      await submit("dualStaff", "deliveryDirector", "designCto");
      await giveBack("designCto", "dualStaff");
      await submit("deliveryDirector", "designCto");
      expect(await open()).toEqual({ designCto: ["workflow_step_review_requested"] });
    });

    it("the owner who submits the second attempt has no open review of the first, although they may decide it", async () => {
      await submit("dualStaff", "owner");
      expect(await open()).toEqual({ owner: ["workflow_step_review_requested"] });
      await giveBack("owner", "dualStaff");
      await submit("owner", "designCto");
      expect(await open()).toEqual({ designCto: ["workflow_step_review_requested"] });
    });

    it("compares a step item with its step, also when the run was written more often", async () => {
      for (let write = 0; write < 4; write += 1) await act("deliveryStaff", {});
      expect([await versionOf("workflow_run", "round"), await versionOf("workflow_run_step", "round-step")]).toEqual([5, 1]);
      await submit("dualStaff", "owner");
      expect(await open()).toEqual({ owner: ["workflow_step_review_requested"] });
      await giveBack("owner");
      await submit("owner");
      expect(await open()).toEqual({});
    });

    it("a step person who retries the own step has no open item of the first attempt", async () => {
      await act("deliveryStaff", { step: { due_on: "2027-02-01" }, alerts: [["workflow_step_assigned", "dualStaff"]] });
      await act("deliveryStaff", { run: { owner_user_id: idOf("dualStaff") } });
      expect(await open()).toEqual({ dualStaff: ["workflow_step_assigned"] });
      await fail("dualStaff");
      await retry("dualStaff", 2);
      expect(await open()).toEqual({});
    });

    it("a run owner who fails a step again has no open item of the first failure, nor has a former one after a second", async () => {
      await fail("dualStaff", "deliveryStaff");
      await retry("deliveryStaff", 2, "dualStaff");
      await fail("deliveryStaff");
      expect(await open()).toEqual({});
      await retry("deliveryStaff", 3, "dualStaff");
      await fail("dualStaff", "deliveryStaff");
      expect(await open()).toEqual({ deliveryStaff: ["workflow_run_failed"] });
      await act("owner", { run: { owner_user_id: idOf("designStaff") }, alerts: [["workflow_run_failed", "designStaff"]] });
      expect(await open()).toEqual({ designStaff: ["workflow_run_failed"] });
      await retry("designStaff", 4, "dualStaff");
      await fail("dualStaff", "designStaff");
      expect(await open()).toEqual({ designStaff: ["workflow_run_failed"] });
    });

    it("a triage owner who rejects the own scope change has no open item of the first triage", async () => {
      const captured = await create(idOf("deliveryStaff"), "intake_item", { kind: "request", title: "Round", title_normalized: "round", project_id: SHARED }, {
        children: [NOTICE("intake_item", "request_triage_requested", idOf("deliveryDirector"))],
      });
      if (!captured.ok) throw new Error(JSON.stringify(captured));
      const id = captured.result.resourceId;
      const director = idOf("deliveryDirector");
      expect(await open()).toEqual({ deliveryDirector: ["request_triage_requested"] });
      expect(await composite(director, [stepOf("intake_item", id, { status: "triage" })])).toMatchObject({ ok: true });
      expect(await open()).toEqual({ deliveryDirector: ["request_triage_requested"] });
      const proposed = await create(director, "scope_change", { intake_item_id: id, project_id: SHARED, schedule_impact_days: 1, cost_impact_idr: 0, reason: "Synthetic" }, {
        companion: stepOf("intake_item", id, { status: "out_of_scope" }, { version: 2 }),
      });
      if (!proposed.ok) throw new Error(JSON.stringify(proposed));
      expect(await open()).toEqual({});
      expect(
        await composite(director, [
          stepOf("scope_change", proposed.result.resourceId, { status: "rejected", decided_at: AT, decided_by_user_id: director, decided_reason: "Synthetic" }),
          stepOf("intake_item", id, { status: "triage", state_version: 4 }, { version: 3 }),
        ]),
      ).toMatchObject({ ok: true });
      expect(await open()).toEqual({});
      expect(await items("deliveryDirector")).toMatchObject([{ kind: "request_triage_requested", resolved: true }]);
    });
  });
});

it("reads and marks through the recipient index, scans no table, and binds few parameters", async () => {
  const db = createDb(env.DB);
  const scope = { userId: idOf("deliveryDirector"), role: "director" as const, teamIds: [COORD_TEAMS.delivery] };
  const both = { messages: true, process: true };
  for (const query of [
    inboxRowsQuery(db, scope, "action", { after: { sortValue: AT, id: "x" }, fetchLimit: 101 }, both),
    unreadInboxCountQuery(db, scope, both),
  ]) {
    const { sql, params } = query.toSQL();
    expect(params.length).toBeLessThan(40);
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>();
    const plan = results.map(({ detail }) => detail);
    expect(plan.some((detail) => /^SEARCH notification USING INDEX notification_recipient_user_id_\w+ \(recipient_user_id=\?/.test(detail))).toBe(true);
    // The approver roles of a step are a short JSON list, and `(subquery-n)` is one row found by its key.
    expect(plan.filter((detail) => /^SCAN (?!CONSTANT ROW|inbox_listed VIRTUAL TABLE|\(subquery-\d+\))/.test(detail))).toEqual([]);
  }
});
