/// <reference types="vite/client" />
import {
  ACTIVITY_OWNER_RESOURCE_TYPES,
  ACTIVITY_PROJECT_RESOURCE_TYPES,
  ACTIVITY_RESOURCE_TYPES,
  activityChangeSchema,
  activityListResponseSchema,
  type ActivityItem,
  type ActivityResourceType,
} from "@dotteam/shared/contracts/activity";
import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import { GITHUB_EVIDENCE_ATTACHED_ACTION, githubEvidenceAuditPayloadSchema } from "@dotteam/shared/contracts/github-evidence";
import { PAT_SCOPES } from "@dotteam/shared/contracts/integrations";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../../src/db/client";
import { GUARDED_RESOURCE_TABLES } from "../../src/db/guarded-columns";
import { ACTIVITY_FIELDS, activityChanges, listActivity } from "../../src/lib/integrations/activity-read";
import { eventProjectSql } from "../../src/lib/jobs/outbox-dispatch";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_HANDOVERS,
  COORD_MILESTONES,
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_UPDATES,
  COORD_USERS,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { resetConversationTables } from "../helpers/db-conversation-reset";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import {
  ISOLATION_IDS,
  isolationApi,
  resetIsolationRows,
  setupIsolationFixture,
  type IsolationFixture,
} from "../helpers/isolation-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-124 activity audit log (`B05-L2-01`, `B05-L2-03`, AC-INT-12). Delivery
// Director sees Shared, Delivery and Archive; Design CTO sees Shared and
// Design Private; Staff see no activity log.

const ACTIVITY = "/api/v1/activity";
const LINKS = "DELETE FROM share_link";
const JOURNEYS = "DELETE FROM client_journey";

let fixture: IsolationFixture;

beforeAll(async () => {
  await resetConversationTables();
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
}, 60_000);

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare(LINKS), env.DB.prepare(JOURNEYS)]);
  await resetConversationTables();
  await resetIntegrationTables();
  await resetIsolationRows(fixture);
});

interface EventSeed {
  id: string;
  type: string;
  resourceId: string;
  action?: string;
  actorId?: string;
  transport?: string;
  at?: string;
  payload?: unknown;
}

function eventInsert(seed: EventSeed): D1PreparedStatement {
  const { action = `${seed.type}.probed`, actorId = fixture.owner.userId, transport = "web", at = "2026-12-10T03:00:00Z" } = seed;
  return env.DB.prepare(
    `INSERT INTO audit_event (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json, occurred_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 'mutation-' || ?1, ?7, ?8)`,
  ).bind(seed.id, actorId, transport, action, seed.type, seed.resourceId, JSON.stringify(seed.payload ?? {}), at);
}

async function seedEvents(seeds: readonly EventSeed[]): Promise<void> {
  await env.DB.batch(seeds.map(eventInsert));
}

async function read(member: CoordinationApiMember, query = "") {
  const response = await isolationApi(member, "GET", `${ACTIVITY}${query}`);
  const text = await response.text();
  expect(response.status, text.slice(0, 300)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return { ...activityListResponseSchema.parse(JSON.parse(text)), text };
}

const ids = (items: readonly ActivityItem[]) => items.map(({ id }) => id);

/** One record of every project type, in the Shared and in the Design Private project. */
async function seedProjectRecords(): Promise<Record<"shared" | "design", Record<string, string>>> {
  const owner = fixture.owner.userId;
  const statements = (["shared", "design"] as const).flatMap((key) => {
    const projectId = key === "shared" ? COORD_PROJECTS.shared : COORD_PROJECTS.designPrivate;
    return [
      env.DB.prepare("INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES (?, ?, '{}', ?)").bind(`journey-${key}`, projectId, owner),
      env.DB.prepare(
        "INSERT INTO share_link (id, project_id, token_hash, label, expires_at, created_by_user_id) VALUES (?, ?, ?, ?, '2099-01-01T00:00:00Z', ?)",
      ).bind(`link-${key}`, projectId, (key === "shared" ? "a" : "b").repeat(64), `Link ${key}`, owner),
      env.DB.prepare(
        `INSERT INTO github_repo_mapping (id, project_id, repo_full_name, allowed_events_json, created_by_user_id) VALUES (?, ?, ?, '["push"]', ?)`,
      ).bind(`mapping-${key}`, projectId, `synthetic-org/${key}`, owner),
    ];
  });
  await env.DB.batch(statements);
  return {
    shared: {
      project: COORD_PROJECTS.shared,
      milestone: COORD_MILESTONES.shared,
      project_period_kpi: ISOLATION_IDS.sharedKpi,
      task: COORD_TASKS.shared,
      task_checklist_item: ISOLATION_IDS.sharedChecklistItem,
      task_evidence: ISOLATION_IDS.sharedEvidence,
      blocker: ISOLATION_IDS.sharedBlocker,
      comment: ISOLATION_IDS.sharedComment,
      comment_assignment: ISOLATION_IDS.sharedAssignment,
      project_update: COORD_UPDATES.sharedPosted,
      handover: COORD_HANDOVERS.shared,
      client_journey: "journey-shared",
      share_link: "link-shared",
      github_repo_mapping: "mapping-shared",
    },
    design: {
      project: COORD_PROJECTS.designPrivate,
      milestone: COORD_MILESTONES.designPrivate,
      project_period_kpi: ISOLATION_IDS.designKpi,
      task: COORD_TASKS.designPrivate,
      task_checklist_item: ISOLATION_IDS.designChecklistItem,
      task_evidence: ISOLATION_IDS.designEvidence,
      blocker: ISOLATION_IDS.designBlocker,
      comment: ISOLATION_IDS.designComment,
      comment_assignment: ISOLATION_IDS.designAssignment,
      project_update: COORD_UPDATES.designPosted,
      handover: ISOLATION_IDS.designHandover,
      client_journey: "journey-design",
      share_link: "link-design",
      github_repo_mapping: "mapping-design",
    },
  };
}

/** A team channel and the discussion of the Shared project, one message in each. */
async function seedRooms(): Promise<void> {
  const owner = fixture.owner.userId;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO conversation (id, kind, team_id, name, name_normalized, created_by_user_id) VALUES ('room-team', 'team', ?, 'Launch channel', 'launch channel', ?)",
    ).bind(COORD_TEAMS.delivery, owner),
    env.DB.prepare(
      "INSERT INTO conversation (id, kind, project_id, created_by_user_id) VALUES ('room-project', 'project', ?, ?)",
    ).bind(COORD_PROJECTS.shared, owner),
    ...["team", "project"].map((room) =>
      env.DB.prepare(
        `INSERT INTO message (id, conversation_id, sequence, sender_user_id, body, body_normalized)
         VALUES (?, ?, 1, ?, 'Orbit message text', 'orbit message text')`,
      ).bind(`message-${room}`, `room-${room}`, owner),
    ),
  ]);
}

describe("who sees which events", () => {
  it("classifies every audited table with the contract's lists and one project map", () => {
    for (const table of Object.keys(GUARDED_RESOURCE_TABLES)) {
      expect(ACTIVITY_RESOURCE_TYPES).toContain(table);
    }
    for (const type of ACTIVITY_PROJECT_RESOURCE_TYPES) {
      expect(eventProjectSql(type), type).not.toBeNull();
    }
    for (const type of ACTIVITY_OWNER_RESOURCE_TYPES) {
      expect(eventProjectSql(type), type).toBeNull();
    }
  });

  it("shows leaders the events of their projects only and the owner everything", async () => {
    const records = await seedProjectRecords();
    await seedRooms();
    const pat = await insertPat({ userId: COORD_USERS.dualStaff });
    const member = await env.DB.prepare("SELECT id FROM member WHERE user_id = ?").bind(COORD_USERS.deliveryDirector).first<string>("id");
    await env.DB.prepare(
      `INSERT INTO invitation (id, token_hash, email, role, invited_by_user_id, expires_at, last_mutation_id)
       VALUES ('iso-invitation', ?, 'invitee@example.test', 'staff', ?, '2099-01-01T00:00:00Z', 'iso-invitation-mutation')`,
    )
      .bind("c".repeat(64), fixture.owner.userId)
      .run();
    const ownerRecords: Record<(typeof ACTIVITY_OWNER_RESOURCE_TYPES)[number], string> = {
      member: member ?? "",
      team: COORD_TEAMS.delivery,
      invitation: "iso-invitation",
      user: COORD_USERS.deliveryDirector,
      personal_access_token: pat.id,
      daily_checkin: ISOLATION_IDS.dualCheckin,
      file_object: fixture.files.shared.fileId,
      conversation: "room-team",
      message: "message-team",
    };
    const projectEvents = (key: "shared" | "design") =>
      ACTIVITY_PROJECT_RESOURCE_TYPES.map((type) => ({ id: `${key}:${type}`, type, resourceId: records[key][type] ?? "" }));
    const ownerEvents = ACTIVITY_OWNER_RESOURCE_TYPES.map((type) => ({ id: `org:${type}`, type, resourceId: ownerRecords[type] }));
    await seedEvents([...projectEvents("shared"), ...projectEvents("design"), ...ownerEvents]);
    // A record that is gone has no project, and an unknown type has no reader.
    await seedEvents([
      { id: "gone", type: "task_checklist_item", resourceId: "deleted-item" },
      { id: "unknown", type: "future_table", resourceId: COORD_PROJECTS.shared },
    ]);

    const shared = projectEvents("shared").map(({ id }) => id);
    const design = projectEvents("design").map(({ id }) => id);
    // Without a type filter the list leaves out the message event (DEC-037).
    const org = ownerEvents.map(({ id }) => id).filter((id) => id !== "org:message");
    const director = await read(fixture.deliveryDirector, "?limit=100");
    expect(ids(director.items).sort()).toEqual([...shared].sort());
    expect(ids((await read(fixture.designCto, "?limit=100")).items).sort()).toEqual([...shared, ...design].sort());
    const all = await read(fixture.owner, "?limit=100");
    expect(ids(all.items).sort()).toEqual([...shared, ...design, ...org, "gone"].sort());
    expect(all.text).not.toContain("invitee@example.test");

    for (const text of ["Orbit Design Secret", "Orbit secret task", "synthetic-org/design", COORD_PROJECTS.designPrivate]) {
      expect(director.text).not.toContain(text);
    }
    // A leader's filter for an owner-only type finds nothing rather than an error.
    expect((await read(fixture.deliveryDirector, "?resourceType=personal_access_token")).items).toEqual([]);

    const messages = await read(fixture.owner, "?resourceType=message");
    expect(ids(messages.items)).toEqual(["org:message"]);
    const byId = new Map([...all.items, ...messages.items].map((item) => [item.id, item]));
    const refs = (type: ActivityResourceType) => {
      const item = byId.get(`shared:${type}`) ?? byId.get(`org:${type}`);
      return { label: item?.resource.label, project: item?.project?.id ?? null, task: item?.task?.id ?? null };
    };
    const project = COORD_PROJECTS.shared;
    const task = COORD_TASKS.shared;
    expect(Object.fromEntries(ACTIVITY_RESOURCE_TYPES.map((type) => [type, refs(type)]))).toEqual({
      project: { label: "Orbit Shared Launch", project, task: null },
      milestone: { label: expect.any(String), project, task: null },
      project_period_kpi: { label: "Isolation KPI", project, task: null },
      task: { label: "Orbit shared task", project, task },
      task_checklist_item: { label: "Isolation step", project, task },
      task_evidence: { label: null, project, task },
      blocker: { label: null, project, task },
      comment: { label: null, project, task },
      comment_assignment: { label: null, project, task },
      project_update: { label: null, project, task: null },
      handover: { label: expect.any(String), project, task: null },
      client_journey: { label: null, project, task: null },
      share_link: { label: "Link shared", project, task: null },
      github_repo_mapping: { label: "synthetic-org/shared", project, task: null },
      member: { label: `Synthetic ${COORD_USERS.deliveryDirector}`, project: null, task: null },
      team: { label: expect.any(String), project: null, task: null },
      invitation: { label: null, project: null, task: null },
      user: { label: `Synthetic ${COORD_USERS.deliveryDirector}`, project: null, task: null },
      personal_access_token: { label: "Synthetic token", project: null, task: null },
      daily_checkin: { label: null, project: null, task: null },
      file_object: { label: null, project: null, task: null },
      conversation: { label: "Launch channel", project: null, task: null },
      message: { label: null, project: null, task: null },
    });
    expect(byId.get("gone")).toMatchObject({ resource: { label: null }, project: null, task: null });
  });

  it("keeps room and message events with the owner, and messages behind their filter (DEC-037)", async () => {
    await seedRooms();
    // The rooms and messages are of a team and a project the leaders do belong to.
    await seedEvents([
      { id: "task", type: "task", resourceId: COORD_TASKS.shared, at: "2026-12-10T03:00:00Z" },
      { id: "room-1", type: "conversation", resourceId: "room-team", at: "2026-12-10T03:01:00Z" },
      { id: "room-2", type: "conversation", resourceId: "room-project", at: "2026-12-10T03:02:00Z" },
      { id: "message-1", type: "message", resourceId: "message-team", at: "2026-12-10T03:03:00Z", payload: { values: { body: "Orbit message text" } } },
      { id: "message-2", type: "message", resourceId: "message-project", at: "2026-12-10T03:04:00Z", transport: "cli" },
    ]);
    for (const [query, expected] of [
      ["", ["room-2", "room-1", "task"]],
      ["?transport=web", ["room-2", "room-1", "task"]],
      ["?transport=cli", []],
      ["?from=2026-12-10&to=2026-12-10", ["room-2", "room-1", "task"]],
      ["?resourceType=conversation", ["room-2", "room-1"]],
      ["?resourceType=message", ["message-2", "message-1"]],
      ["?resourceType=message&transport=cli", ["message-2"]],
    ] as const) {
      const { items, text } = await read(fixture.owner, query);
      expect(ids(items), query).toEqual(expected);
      expect(text, query).not.toContain("Orbit message text");
    }
    const rooms = await read(fixture.owner, "?resourceType=conversation");
    expect(rooms.items.map(({ resource, project }) => [resource.label, project])).toEqual([[null, null], ["Launch channel", null]]);
    for (const leader of [fixture.deliveryDirector, fixture.designCto]) {
      const list = await read(leader);
      expect(ids(list.items)).toEqual(["task"]);
      for (const query of ["?resourceType=conversation", "?resourceType=message"]) {
        const { items, nextCursor } = await read(leader, query);
        expect({ items, nextCursor }, query).toEqual({ items: [], nextCursor: null });
      }
    }
  });

  it("keeps a project transfer made by a suspension or removal with the owner", async () => {
    const payload = { changes: { owner_user_id: COORD_USERS.dualStaff } };
    await seedEvents([
      { id: "suspended", type: "project", resourceId: COORD_PROJECTS.shared, action: "member.suspended", payload },
      { id: "removed", type: "project", resourceId: COORD_PROJECTS.shared, action: "member.removed", payload },
      { id: "reassigned", type: "project", resourceId: COORD_PROJECTS.shared, action: "project.owner_reassigned" },
    ]);
    expect(ids((await read(fixture.deliveryDirector)).items)).toEqual(["reassigned"]);
    const { items } = await read(fixture.owner);
    expect(ids(items)).toEqual(["suspended", "removed", "reassigned"]);
    for (const item of items.slice(0, 2)) {
      expect(item.changes).toEqual([{ field: "owner", value: `Synthetic ${COORD_USERS.dualStaff}` }]);
    }
  });

  it("follows the project as it is now", async () => {
    await seedEvents([{ id: "event", type: "task", resourceId: COORD_TASKS.delivery }]);
    expect(ids((await read(fixture.deliveryDirector)).items)).toEqual(["event"]);
    expect(ids((await read(fixture.designCto)).items)).toEqual([]);
    await env.DB.prepare("UPDATE project_team SET team_id = ? WHERE project_id = ?").bind(COORD_TEAMS.design, COORD_PROJECTS.delivery).run();
    expect(ids((await read(fixture.deliveryDirector)).items)).toEqual([]);
    expect(ids((await read(fixture.designCto)).items)).toEqual(["event"]);
  });

  it("is 403 for Staff, before a parameter is read, and for every token", async () => {
    for (const member of [fixture.deliveryStaff, fixture.dualStaff]) {
      await expectApiError(await isolationApi(member, "GET", ACTIVITY), 403, "FORBIDDEN");
      await expectApiError(await isolationApi(member, "GET", `${ACTIVITY}?transport=nope&limit=0`), 403, "FORBIDDEN");
    }
    const pat = await insertPat({ userId: fixture.owner.userId, scopes: PAT_SCOPES });
    await expectApiError(await patApi(pat.token, ACTIVITY), 403, "FORBIDDEN");
  });
});

/** Payload keys no activity row may show, each planted with its own marker. */
const HIDDEN_KEYS = [
  "token", "token_hash", "token_prefix", "webhookSecret", "secret", "password", "sha256", "content_hash", "email",
  "body", "brief", "description", "impact", "next_action", "resolution_reason", "reopen_reason", "revoke_reason", "reason",
  "url", "file_revision_id", "note", "summary", "summary_normalized", "active_work", "next_steps", "deliverables",
  "acceptance_criteria", "pending_items", "criteria", "measurement_source", "draft_json", "payload_json", "source_versions_json",
  "approver_name", "evidence_reference", "change_note", "name_normalized", "title_normalized", "userId", "memberId", "invitationId",
];

/** Quoted dotted names in the source that are columns, error paths or seed keys, not audit actions. */
const NOT_ACTIONS = [
  "baseline.v2",
  "changes.name_normalized",
  "contact.name",
  "file_object.id",
  "github.com",
  "invitation.invited_by_user_id",
  "publish.v1",
  "upload_reservation.file_object_id",
  "values.name_normalized",
  "values.project_id",
  "values.reply_to_comment_id",
  "values.repo_full_name",
];

describe("what a row shows", () => {
  it("knows every audit action the code writes", () => {
    const sources = import.meta.glob<string>(
      [
        "../../src/lib/**/*.ts",
        "../../src/db/**/*.ts",
        "../../worker/**/*.ts",
        "../../../../packages/shared/src/**/*.ts",
        "!../../src/lib/integrations/activity-read.ts",
      ],
      { query: "?raw", import: "default", eager: true },
    );
    // Every quoted dotted name outside a comment, whatever its prefix or quotes; a number is a version.
    const code = Object.values(sources).map((source) => source.replace(/^\s*(?:\/\/|\/?\*).*$/gm, ""));
    const dotted = code.flatMap((source) =>
      [...source.matchAll(/(["'`])([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\1/g)].map((match) => match[2] ?? ""),
    );
    const actions = [...new Set(dotted)].filter((name) => !NOT_ACTIONS.includes(name));
    expect(Object.keys(ACTIVITY_FIELDS).sort()).toEqual(actions.sort());
    // An action assembled from parts would escape the scan above.
    for (const source of code) {
      expect(source).not.toMatch(/(?:operation|action)\w*\s*[:=]\s*`[^`]*\$\{/i);
    }
  });

  it("shows the GitHub source of attached evidence to the readers of its task's project", async () => {
    const payload = githubEvidenceAuditPayloadSchema.parse({
      repoFullName: "synthetic-org/portal",
      externalId: "pr:7",
      event: "pull_request",
      sourceActor: "synthetic-dev",
      sourceState: "merged",
      sourceUpdatedAt: "2026-12-10T02:00:00Z",
    });
    await seedEvents(
      ([["shared", ISOLATION_IDS.sharedEvidence], ["design", ISOLATION_IDS.designEvidence]] as const).map(([id, resourceId]) => ({
        id,
        type: "task_evidence",
        resourceId,
        action: GITHUB_EVIDENCE_ATTACHED_ACTION,
        transport: "github",
        payload: { ...payload, url: "https://github.com/hidden" },
      })),
    );
    const { items, text } = await read(fixture.deliveryDirector);
    expect(ids(items)).toEqual(["shared"]);
    expect(items[0]).toMatchObject({
      transport: "github",
      project: { id: COORD_PROJECTS.shared },
      task: { id: COORD_TASKS.shared },
      changes: [
        { field: "repository", value: "synthetic-org/portal" },
        { field: "externalId", value: "pr:7" },
        { field: "event", value: "pull_request" },
        { field: "sourceActor", value: "synthetic-dev" },
        { field: "state", value: "merged" },
      ],
    });
    expect(text).not.toContain("hidden");
  });

  it("looks up names only when a payload mentions an id", async () => {
    const scope = await loadActorScope(createDb(env.DB), fixture.owner.userId);
    if (scope === null) throw new Error("the owner has no scope");
    const batches = vi.spyOn(env.DB, "batch");
    const readsOf = async () => {
      batches.mockClear();
      await listActivity(env.DB, scope, { query: {}, after: null, fetchLimit: 10 });
      return batches.mock.calls.length;
    };
    try {
      expect(await readsOf()).toBe(1);
      await seedEvents([{ id: "bare", type: "comment", resourceId: ISOLATION_IDS.sharedComment, action: "comment.created" }]);
      expect(await readsOf()).toBe(1);
      await seedEvents([
        { id: "named", type: "task", resourceId: COORD_TASKS.shared, action: "task.assigned", payload: { changes: { assignee_user_id: COORD_USERS.dualStaff } } },
      ]);
      expect(await readsOf()).toBe(2);
    } finally {
      batches.mockRestore();
    }
  });

  it("never shows a secret, hash, email, body or reason planted in any action's payload", async () => {
    const planted = Object.fromEntries(HIDDEN_KEYS.map((key) => [key, `PLANTED-${key}`]));
    const tables = ["project_team", "project_lifecycle_event", "project_health_override", "project_baseline_milestone", "milestone_task",
      "task_activity", "team_membership", "client_external_approval", "comment_mention"];
    const children = tables.flatMap((table) => [
      { kind: "insert", table, values: planted },
      { kind: "delete", table, where: planted },
    ]);
    const actions = [...Object.keys(ACTIVITY_FIELDS), "evidence.future_action"];
    await seedEvents(
      actions.map((action, index) => ({
        id: `plant-${String(index).padStart(3, "0")}`,
        type: "project",
        resourceId: COORD_PROJECTS.shared,
        action,
        payload: { ...planted, values: planted, changes: planted, children },
      })),
    );
    const { items, text } = await read(fixture.owner, "?limit=100");
    expect(items).toHaveLength(actions.length);
    expect(text).not.toContain("PLANTED");
    expect(text).not.toMatch(/"(?:payload|payloadJson|payload_json|values|children)"/);
    expect(items.find(({ action }) => action === "evidence.future_action")?.changes).toEqual([]);
  });

  it("leaves out a long text, a wrong type and an unknown person", () => {
    const names = new Map([["u1", "Synthetic One"]]);
    expect(activityChanges("task.created", { values: { title: "x".repeat(501), assignee_user_id: "u2", reviewer_user_id: "u1", priority: { deep: 1 } } }, names)).toEqual([
      { field: "reviewer", value: "Synthetic One" },
    ]);
    expect(activityChanges("blocker.raised", { values: { required: 1, critical: "yes" } }, names)).toEqual([{ field: "required", value: true }]);
    expect(activityChanges("toString", { values: {} }, names)).toEqual([]);
    expect(activityChanges("task.created", "not an object", names)).toEqual([]);
    expect(activityChanges("task.updated", { changes: { due_date: null, assignee_user_id: null } }, names)).toEqual([
      { field: "assignee", value: null },
      { field: "dueDate", value: null },
    ]);
  });

  it("names fields the contract accepts", () => {
    for (const fields of Object.values(ACTIVITY_FIELDS)) {
      for (const field of Object.keys(fields)) {
        expect(activityChangeSchema.safeParse({ field, value: null }).success, field).toBe(true);
      }
    }
  });

  it("shows the allowed fields of real writes and drops the rest", async () => {
    const { owner, dualStaff } = fixture;
    const post = async (member: CoordinationApiMember, path: string, body: unknown, method: "POST" | "PUT" | "PATCH" = "POST") => {
      const response = await isolationApi(member, method, `/api/v1${path}`, body);
      expect(response.ok, `${path}: ${response.status}`).toBe(true);
      return response.json<Record<string, unknown>>();
    };
    const task = `/tasks/${COORD_TASKS.shared}`;
    await post(owner, `/projects/${COORD_PROJECTS.shared}/tasks`, { title: "Real task", description: "Hidden description", priority: 1, dueDate: "2099-01-02", assigneeUserId: dualStaff.userId });
    await post(dualStaff, `${task}/transitions`, { to: "in_review", expectedVersion: 1 });
    await post(dualStaff, `${task}/blockers`, { impact: "Hidden impact", nextAction: "Hidden action", followUpDate: "2099-06-20", critical: true });
    await post(dualStaff, `${task}/comments`, { body: "Hidden comment body" });
    const link = await post(owner, `/projects/${COORD_PROJECTS.shared}/share-links`, { label: "Real link", expiryDays: 7 });
    const pat = await post(owner, "/integrations/tokens", { userId: dualStaff.userId, label: "Real token", scopes: ["tasks:read", "projects:read"], transportScope: "cli" });
    const mapping = await post(owner, "/integrations/github-mappings", { projectId: COORD_PROJECTS.shared, repoFullName: "synthetic-org/real" });
    const mappingId = (mapping.mapping as { id: string }).id;
    await post(owner, `/integrations/github-mappings/${mappingId}/reveal-secret`, {});
    await post(owner, "/projects", { name: "Real project", brief: "Hidden brief", teamIds: [COORD_TEAMS.delivery], ownerUserId: COORD_USERS.deliveryDirector, reportingMode: "retainer" });
    await post(owner, `/teams/${COORD_TEAMS.ops}/members`, { userId: dualStaff.userId, expectedVersion: 1 });
    const { conversation } = await post(owner, "/conversations", { kind: "team", teamId: COORD_TEAMS.ops, name: "Real channel" });
    const room = `/conversations/${(conversation as { id: string }).id}`;
    await post(owner, room, { name: "Renamed channel", expectedVersion: 1 }, "PATCH");
    await post(dualStaff, `${room}/messages`, { text: "Hidden message text" });
    await post(owner, `${room}/archive`, { expectedVersion: 2 });

    const { items, text } = await read(owner, "?limit=100");
    const changesOf = (action: string) =>
      Object.fromEntries((items.find((item) => item.action === action)?.changes ?? []).map(({ field, value }) => [field, value]));
    expect(changesOf("task.created")).toEqual({
      title: "Real task", priority: 1, assignee: dualStaff.name, dueDate: "2099-01-02",
    });
    expect(changesOf("task.transitioned")).toEqual({ fromStatus: "in_progress", status: "in_review" });
    expect(changesOf("blocker.raised")).toMatchObject({ critical: true, required: true, followUpDate: "2099-06-20" });
    expect(changesOf("comment.created")).toEqual({});
    expect(changesOf("share_link.created")).toEqual({ label: "Real link", expiresAt: expect.stringMatching(/Z$/) });
    expect(changesOf("personal_access_token.created")).toEqual({
      label: "Real token",
      person: dualStaff.name,
      transport: "cli",
      scopes: ["projects:read", "tasks:read"],
      expiresAt: expect.stringMatching(/Z$/),
    });
    expect(changesOf("github_repo_mapping.created")).toEqual({ repository: "synthetic-org/real", events: ["pull_request", "check_run"] });
    expect(changesOf("project.created")).toMatchObject({ name: "Real project", teams: [expect.any(String)], owner: `Synthetic ${COORD_USERS.deliveryDirector}` });
    expect(changesOf("team.member_added")).toEqual({ addedMembers: [dualStaff.name] });
    // One row per message shows only behind its filter, and never its text (DEC-037).
    expect(items.filter(({ action }) => action === "message.sent")).toEqual([]);
    const messages = await read(owner, "?resourceType=message");
    expect(messages.items).toMatchObject([{ action: "message.sent", actor: { id: dualStaff.userId }, changes: [] }]);
    expect(messages.text).not.toContain("Hidden");
    expect(changesOf("conversation.created")).toEqual({ name: "Real channel", kind: "team" });
    expect(changesOf("conversation.renamed")).toEqual({ name: "Renamed channel" });
    expect(changesOf("conversation.archived")).toEqual({ archivedAt: expect.stringMatching(/Z$/) });
    expect(ids(items.filter(({ action }) => action === "github_mapping.secret_revealed"))).toHaveLength(1);

    const { results } = await env.DB.prepare(
      "SELECT token_hash AS secret FROM share_link UNION ALL SELECT token_hash FROM personal_access_token UNION ALL SELECT token_prefix FROM personal_access_token",
    ).all<{ secret: string }>();
    expect(results).toHaveLength(3);
    for (const hidden of [...results.map(({ secret }) => secret), pat.token, mapping.webhookSecret, link.token, "Hidden"]) {
      expect(hidden).toEqual(expect.any(String));
      expect(text).not.toContain(hidden);
    }
    expect(text).not.toContain("@dotteam.test");
  });
});

describe("paging and filters", () => {
  const seedPages = () =>
    seedEvents([
      { id: "e1", type: "task", resourceId: COORD_TASKS.shared, at: "2026-12-09T16:59:59Z", transport: "cli" },
      { id: "e2", type: "task", resourceId: COORD_TASKS.shared, at: "2026-12-09T17:00:00Z", transport: "mcp" },
      { id: "e3", type: "project", resourceId: COORD_PROJECTS.shared, at: "2026-12-10T16:59:59Z" },
      { id: "e4", type: "task", resourceId: COORD_TASKS.designPrivate, at: "2026-12-10T16:59:59Z" },
      { id: "e5", type: "task", resourceId: COORD_TASKS.shared, at: "2026-12-10T16:59:59Z", transport: "github" },
      { id: "e6", type: "task", resourceId: COORD_TASKS.shared, at: "2026-12-10T17:00:00Z" },
    ]);

  it("orders by instant, then id, and a hidden event never takes a place on a page", async () => {
    await seedPages();
    expect(ids((await read(fixture.owner)).items)).toEqual(["e6", "e5", "e4", "e3", "e2", "e1"]);
    const seen: string[][] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof read>> = await read(
        fixture.deliveryDirector,
        `?limit=2${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      seen.push(ids(page.items));
      cursor = page.nextCursor;
    } while (cursor !== null && seen.length < 9);
    expect(seen).toEqual([["e6", "e5"], ["e3", "e2"], ["e1"]]);
  });

  it("fills the owner's pages without the messages between other events (DEC-037)", async () => {
    await seedPages();
    // Messages before, between and after the other events: dropped after the read, they would leave short pages.
    await seedEvents(
      ["10T18:00:00", "10T17:30:00", "10T16:59:59", "10T10:00:00", "09T17:00:00", "09T16:00:00"].map((at, index) => ({
        id: `z${index}`,
        type: "message",
        resourceId: `message-${index}`,
        at: `2026-12-${at}Z`,
      })),
    );
    const pagesOf = async (query: string) => {
      const pages: string[][] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof read>> = await read(
          fixture.owner,
          `?limit=2${query}${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
        );
        pages.push(ids(page.items));
        cursor = page.nextCursor;
      } while (cursor !== null && pages.length < 9);
      return pages;
    };
    expect(await pagesOf("")).toEqual([["e6", "e5"], ["e4", "e3"], ["e2", "e1"]]);
    expect(await pagesOf("&resourceType=message")).toEqual([["z0", "z1"], ["z2", "z3"], ["z4", "z5"]]);
  });

  it("filters by transport, type and inclusive WIB dates", async () => {
    await seedPages();
    const found = async (query: string) => ids((await read(fixture.owner, query)).items);
    expect(await found("?transport=github")).toEqual(["e5"]);
    expect(await found("?resourceType=project")).toEqual(["e3"]);
    // 10 December in WIB is 2026-12-09T17:00:00Z up to 2026-12-10T16:59:59Z.
    expect(await found("?from=2026-12-10&to=2026-12-10")).toEqual(["e5", "e4", "e3", "e2"]);
    expect(await found("?from=2026-12-11")).toEqual(["e6"]);
    expect(await found("?to=2026-12-09")).toEqual(["e1"]);
    expect(await found("?transport=mcp&resourceType=task&from=2026-12-10")).toEqual(["e2"]);
  });

  it.each([
    ["transport=ftp", "transport"],
    ["resourceType=session", "resourceType"],
    ["from=2026-02-30", "from"],
    ["from=2026-12-11&to=2026-12-10", "to"],
    ["limit=0", "limit"],
  ])("refuses ?%s", async (query, field) => {
    const response = await isolationApi(fixture.owner, "GET", `${ACTIVITY}?${query}`);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "VALIDATION_FAILED", fieldErrors: { [field]: [expect.any(String)] } });
  });

  it("binds a cursor to the reader, their role and the filters", async () => {
    await seedPages();
    const { nextCursor } = await read(fixture.deliveryDirector, "?limit=1&transport=web");
    const cursor = encodeURIComponent(nextCursor ?? "");
    const reuse = (member: CoordinationApiMember, query: string) =>
      isolationApi(member, "GET", `${ACTIVITY}?limit=1&cursor=${cursor}${query}`);
    const rejected = async (response: Response) =>
      expectApiError(response, 422, "VALIDATION_FAILED", { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } });

    expect((await reuse(fixture.deliveryDirector, "&transport=web")).status).toBe(200);
    await rejected(await reuse(fixture.designCto, "&transport=web"));
    await rejected(await reuse(fixture.owner, "&transport=web"));
    for (const query of ["", "&transport=cli", "&transport=web&resourceType=task", "&transport=web&from=2026-12-01", "&transport=web&to=2026-12-30"]) {
      await rejected(await reuse(fixture.deliveryDirector, query));
    }
    await env.DB.prepare("UPDATE member SET role = 'cto' WHERE user_id = ?").bind(COORD_USERS.deliveryDirector).run();
    await rejected(await reuse(fixture.deliveryDirector, "&transport=web"));
  });
});
