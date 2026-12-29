import {
  WORKFLOW_RUN_EVENT_KINDS,
  WORKFLOW_RUN_REASON_EVENT_KINDS,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_RUN_STEP_STATUSES,
} from "@dotteam/shared/contracts/workflow-runs";
import { WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH, workflowStepsPublishSchema } from "@dotteam/shared/contracts/workflows";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import {
  workflow,
  workflowRun,
  workflowRunEvent,
  workflowRunStep,
  workflowRunStepCheck,
  workflowStepEvidence,
  workflowVersion,
  workflowVersionStep,
} from "../../src/db/schema";
import {
  ARCHIVED,
  AT,
  DIRECTOR,
  OWNER,
  STAFF,
  checksOfTimeColumns,
  dateCases,
  declaredChecks,
  declaredForeignKeys,
  expectCheckRefusal,
  expectForeignKeyRefusal,
  expectRefused,
  explain,
  flipCases,
  forEachTable,
  insertRow,
  limitCases,
  listForeignKeys,
  listKeys,
  listNullable,
  positiveIntegerCases,
  readRows,
  refusedBy,
  seedProcessRows,
  timestampCases,
  type CheckCase,
  type ForeignKeyCase,
  type Row,
  type TextLimit,
} from "../helpers/db-process-rows";

// TASK-135 templates and runs (0010_process_schema.sql, AC-19): every invalid
// row is refused by a named CHECK, a UNIQUE or a FOREIGN KEY constraint, below
// the guard (TASK-136) and the services. The probes are compared with what the
// migration declares, so a new constraint cannot stay untested.

const TABLES = [
  "workflow",
  "workflow_version",
  "workflow_version_step",
  "workflow_run",
  "workflow_run_step",
  "workflow_step_evidence",
  "workflow_run_step_check",
  "workflow_run_event",
] as const;
const TEAM_RUN: Row = { scope_type: "team", project_id: null, team_id: "team-1" };
const ORGANIZATION_RUN: Row = { scope_type: "organization", project_id: null };
const PUBLISHED: Row = { draft_revision: 3, latest_version: 2, published_draft_revision: 3 };
const WITHDRAWN: Row = { status: "withdrawn", withdrawn_at: AT, withdrawn_by_user_id: STAFF };
const FILE_PROOF: Row = { kind: "file_revision", url: null, file_revision_id: "file-revision-1" };

beforeEach(seedProcessRows);

describe("0010 workflow tables, keys and defaults", () => {
  it("declares every unique key and index on its columns, two of a run step only for some states", async () => {
    expect(await forEachTable(TABLES, listKeys)).toEqual({
      workflow: [
        "index last_mutation_id",
        "index scope_type,archived_at,name_normalized",
        "index team_id,archived_at,name_normalized",
        "pk unique id",
      ],
      workflow_version: ["pk unique workflow_id,version"],
      workflow_version_step: [
        "c unique id,step_key",
        "c unique workflow_id,version,position",
        "c unique workflow_id,version,step_key",
        "index doc_id",
        "pk unique id",
      ],
      workflow_run: [
        "index last_mutation_id",
        "index project_id,status,updated_at,id",
        "index scope_type,status,updated_at,id",
        "index status,updated_at,id",
        "index team_id,status,updated_at,id",
        "index workflow_id,pinned_version",
        "pk unique id",
      ],
      workflow_run_step: [
        "c unique run_id WHERE \"status\" IN ('active', 'in_review', 'failed')",
        "c unique run_id,id",
        "c unique run_id,step_key WHERE \"status\" <> 'superseded'",
        "index assignee_user_id,status",
        "index last_mutation_id",
        "pk unique id",
      ],
      workflow_step_evidence: [
        "index file_revision_id",
        "index last_mutation_id",
        "index run_step_id,attempt",
        "pk unique id",
      ],
      workflow_run_step_check: ["pk unique run_step_id,attempt,item_key"],
      workflow_run_event: ["index run_id,created_at,id", "pk unique id"],
    });
  });

  it("declares every foreign key, references inside one template or run as composite keys", async () => {
    expect(await forEachTable(TABLES, listForeignKeys)).toEqual({
      workflow: [
        "archived_by_user_id -> user.id",
        "created_by_user_id -> user.id",
        "project_id -> project.id",
        "team_id -> team.id",
      ],
      workflow_version: ["published_by_user_id -> user.id", "workflow_id -> workflow.id"],
      workflow_version_step: ["doc_id -> document.id", "workflow_id,version -> workflow_version.workflow_id,version"],
      workflow_run: [
        "owner_user_id -> user.id",
        "project_id -> project.id",
        "started_by_user_id -> user.id",
        "team_id -> team.id",
        "workflow_id,pinned_version -> workflow_version.workflow_id,version",
      ],
      workflow_run_step: [
        "approved_by_user_id -> user.id",
        "assignee_user_id -> user.id",
        "finished_by_user_id -> user.id",
        "run_id -> workflow_run.id",
        "submitted_by_user_id -> user.id",
        "version_step_id,step_key -> workflow_version_step.id,step_key",
      ],
      workflow_step_evidence: [
        "added_by_user_id -> user.id",
        "file_revision_id -> file_revision.id",
        "run_step_id -> workflow_run_step.id",
        "withdrawn_by_user_id -> user.id",
      ],
      workflow_run_step_check: ["checked_by_user_id -> user.id", "run_step_id -> workflow_run_step.id"],
      workflow_run_event: [
        "actor_user_id -> user.id",
        "run_id -> workflow_run.id",
        "run_id,run_step_id -> workflow_run_step.run_id,id",
      ],
    });
  });

  it("leaves only the optional columns nullable", async () => {
    expect(await forEachTable(TABLES, listNullable)).toEqual({
      workflow: [
        "project_id",
        "team_id",
        "published_draft_revision",
        "archived_at",
        "archived_by_user_id",
        "last_mutation_id",
      ],
      workflow_version: ["change_note"],
      workflow_version_step: ["due_in_days", "doc_id"],
      workflow_run: ["project_id", "team_id", "paused_at", "finished_at", "last_mutation_id"],
      workflow_run_step: [
        "activated_at",
        "due_on",
        "submitted_at",
        "submitted_by_user_id",
        "finished_at",
        "finished_by_user_id",
        "approved_by_user_id",
        "skip_reason",
        "last_mutation_id",
      ],
      workflow_step_evidence: ["file_revision_id", "url", "withdrawn_at", "withdrawn_by_user_id", "last_mutation_id"],
      workflow_run_step_check: [],
      workflow_run_event: ["run_step_id", "reason", "from_version", "to_version"],
    });
  });

  it("applies the defaults and reads every row back through Drizzle", async () => {
    const db = createDb(env.DB);
    const now = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const root = { version: 1, lastMutationId: null, createdAt: now, updatedAt: now };

    const template = {
      id: "workflow-p",
      scopeType: "organization" as const,
      name: "Launch",
      nameNormalized: "launch",
      createdByUserId: DIRECTOR,
    };
    expect(await db.insert(workflow).values(template).returning()).toEqual([
      {
        ...template,
        projectId: null,
        teamId: null,
        description: "",
        draftStepsJson: "[]",
        draftRevision: 1,
        publishedDraftRevision: null,
        latestVersion: 0,
        archivedAt: null,
        archivedByUserId: null,
        ...root,
      },
    ]);
    const version = {
      workflowId: "workflow-p",
      version: 1,
      name: "Launch",
      nameNormalized: "launch",
      stepCount: 1,
      publishedByUserId: DIRECTOR,
    };
    expect(await db.insert(workflowVersion).values(version).returning()).toEqual([
      { ...version, description: "", changeNote: null, publishedAt: now },
    ]);
    const step = {
      id: "version-step-p",
      workflowId: "workflow-p",
      version: 1,
      position: 1,
      stepKey: "go",
      title: "Go",
      instructions: "Go live",
      evidenceRule: "any" as const,
    };
    expect(await db.insert(workflowVersionStep).values(step).returning()).toEqual([
      { ...step, expectedOutput: "", checklistJson: "[]", approverRolesJson: "[]", dueInDays: null, docId: null },
    ]);
    const run = {
      id: "run-p",
      workflowId: "workflow-p",
      pinnedVersion: 1,
      scopeType: "team" as const,
      teamId: "team-1",
      name: "Launch one",
      nameNormalized: "launch one",
      ownerUserId: STAFF,
      startedByUserId: STAFF,
    };
    expect(await db.insert(workflowRun).values(run).returning()).toEqual([
      { ...run, stateVersion: 1, projectId: null, status: "active", pausedAt: null, finishedAt: null, ...root },
    ]);
    const runStep = {
      id: "run-step-p",
      runId: "run-p",
      versionStepId: "version-step-p",
      stepKey: "go",
      position: 1,
      assigneeUserId: STAFF,
    };
    expect(await db.insert(workflowRunStep).values(runStep).returning()).toEqual([
      {
        ...runStep,
        stateVersion: 1,
        status: "pending",
        attempt: 1,
        activatedAt: null,
        dueOn: null,
        submittedAt: null,
        submittedByUserId: null,
        finishedAt: null,
        finishedByUserId: null,
        approvedByUserId: null,
        skipReason: null,
        ...root,
      },
    ]);
    const proof = {
      id: "evidence-p",
      runStepId: "run-step-p",
      attempt: 1,
      kind: "external_url" as const,
      url: "https://example.test/p",
      addedByUserId: STAFF,
    };
    expect(await db.insert(workflowStepEvidence).values(proof).returning()).toEqual([
      {
        ...proof,
        fileRevisionId: null,
        label: "",
        status: "active",
        withdrawnAt: null,
        withdrawnByUserId: null,
        ...root,
      },
    ]);
    const tick = { runStepId: "run-step-p", attempt: 1, itemKey: "read", checkedByUserId: STAFF };
    expect(await db.insert(workflowRunStepCheck).values(tick).returning()).toEqual([{ ...tick, checkedAt: now }]);
    const event = { id: "event-p", runId: "run-p", kind: "run_started" as const, actorUserId: STAFF };
    expect(await db.insert(workflowRunEvent).values(event).returning()).toEqual([
      { ...event, runStepId: null, reason: null, fromVersion: null, toVersion: null, createdAt: now },
    ]);
  });
});

describe("0010 workflow unique keys and foreign keys", () => {
  it.each<[(typeof TABLES)[number], string, Row, Row, RegExp]>([
    [
      "workflow_version",
      "number of one template",
      { name: "Another name" },
      { version: 3 },
      /UNIQUE constraint failed: workflow_version\.workflow_id, workflow_version\.version/,
    ],
    [
      "workflow_version_step",
      "place in one version",
      { id: "version-step-again", step_key: "other" },
      { id: "version-step-other", step_key: "other", position: 4 },
      /UNIQUE constraint failed: workflow_version_step\.workflow_id, workflow_version_step\.version, workflow_version_step\.position/,
    ],
    [
      "workflow_version_step",
      "key in one version",
      { id: "version-step-again", position: 4 },
      { id: "version-step-other", position: 4, workflow_id: "workflow-2" },
      /UNIQUE constraint failed: workflow_version_step\.workflow_id, workflow_version_step\.version, workflow_version_step\.step_key/,
    ],
    [
      "workflow_run_step_check",
      "item of one attempt",
      { checked_by_user_id: OWNER },
      { attempt: 2 },
      /UNIQUE constraint failed: workflow_run_step_check\.run_step_id, workflow_run_step_check\.attempt, workflow_run_step_check\.item_key/,
    ],
  ])("stores one %s row per %s", async (table, _key, sameKey, otherKey, reason) => {
    await insertRow(table);
    await expectRefused(() => insertRow(table, sameKey), reason);
    await insertRow(table, otherKey);
  });

  it("keeps one current step per run", async () => {
    // `run-1` already has an active step.
    for (const status of ["active", "in_review", "failed"]) {
      await expectRefused(
        () => insertRow("workflow_run_step", { status }),
        /UNIQUE constraint failed: workflow_run_step\.run_id(?!,)/,
      );
    }
    await insertRow("workflow_run_step", { status: "pending" });
    await expectRefused(
      () => env.DB.prepare("UPDATE workflow_run_step SET status = 'active' WHERE id = 'run-step-new'").run(),
      /UNIQUE constraint failed: workflow_run_step\.run_id(?!,)/,
    );
    await env.DB.batch([
      env.DB.prepare("UPDATE workflow_run_step SET status = 'completed' WHERE id = 'run-step-1'"),
      env.DB.prepare("UPDATE workflow_run_step SET status = 'active' WHERE id = 'run-step-new'"),
    ]);
  });

  it("keeps one row per step key of a run, apart from superseded ones", async () => {
    await insertRow("workflow_run_step");
    const again: Row = { id: "run-step-again" };
    for (const status of WORKFLOW_RUN_STEP_STATUSES.filter((value) => value === "pending" || value === "completed")) {
      await expectRefused(
        () => insertRow("workflow_run_step", { ...again, status }),
        /UNIQUE constraint failed: workflow_run_step\.run_id, workflow_run_step\.step_key/,
      );
    }
    await insertRow("workflow_run_step", { ...again, status: "superseded" });
    await insertRow("workflow_run_step", { id: "run-step-third", status: "superseded" });
    await insertRow("workflow_run_step", { id: "run-step-elsewhere", run_id: "run-2" });
  });

  const FOREIGN_KEY_CASES: ForeignKeyCase[] = [
    ["workflow", "team_id", { team_id: "missing" }],
    ["workflow", "archived_by_user_id", { ...ARCHIVED, archived_by_user_id: "missing" }],
    ["workflow", "created_by_user_id", { created_by_user_id: "missing" }],
    ["workflow_version", "workflow_id", { workflow_id: "missing" }],
    ["workflow_version", "published_by_user_id", { published_by_user_id: "missing" }],
    ["workflow_version_step", "workflow_id,version", { version: 2 }],
    ["workflow_version_step", "doc_id", { doc_id: "missing" }],
    ["workflow_run", "workflow_id,pinned_version", { pinned_version: 2 }],
    ["workflow_run", "project_id", { project_id: "missing" }],
    ["workflow_run", "team_id", { ...TEAM_RUN, team_id: "missing" }],
    ["workflow_run", "owner_user_id", { owner_user_id: "missing" }],
    ["workflow_run", "started_by_user_id", { started_by_user_id: "missing" }],
    ["workflow_run_step", "run_id", { run_id: "missing" }],
    // The step exists with another key.
    ["workflow_run_step", "version_step_id,step_key", { step_key: "review" }],
    ["workflow_run_step", "assignee_user_id", { assignee_user_id: "missing" }],
    ["workflow_run_step", "submitted_by_user_id", { submitted_at: AT, submitted_by_user_id: "missing" }],
    ["workflow_run_step", "finished_by_user_id", { finished_at: AT, finished_by_user_id: "missing" }],
    ["workflow_run_step", "approved_by_user_id", { approved_by_user_id: "missing" }],
    ["workflow_step_evidence", "run_step_id", { run_step_id: "missing" }],
    ["workflow_step_evidence", "file_revision_id", { ...FILE_PROOF, file_revision_id: "missing" }],
    ["workflow_step_evidence", "withdrawn_by_user_id", { ...WITHDRAWN, withdrawn_by_user_id: "missing" }],
    ["workflow_step_evidence", "added_by_user_id", { added_by_user_id: "missing" }],
    ["workflow_run_step_check", "run_step_id", { run_step_id: "missing" }],
    ["workflow_run_step_check", "checked_by_user_id", { checked_by_user_id: "missing" }],
    ["workflow_run_event", "run_id", { run_id: "missing" }],
    // The step exists, but in another run.
    ["workflow_run_event", "run_id,run_step_id", { kind: "step_completed", run_step_id: "run-step-2" }],
    ["workflow_run_event", "actor_user_id", { actor_user_id: "missing" }],
  ];

  it.each(FOREIGN_KEY_CASES)("refuses a %s row whose %s names nothing", async (table, _columns, overrides) => {
    await expectForeignKeyRefusal(table, overrides);
  });

  it("probes every foreign key the migration declares, except the project a template never has", async () => {
    expect([...FOREIGN_KEY_CASES.map(([table, columns]) => `${table}.${columns}`), "workflow.project_id"].sort()).toEqual(
      await declaredForeignKeys(TABLES),
    );
  });
});

const LIMITS: TextLimit[] = [
  ["workflow", "name", 1, 120],
  ["workflow", "name_normalized", 1, 480],
  ["workflow", "description", 0, 2000],
  ["workflow_version", "name", 1, 120],
  ["workflow_version", "name_normalized", 1, 480],
  ["workflow_version", "description", 0, 2000],
  ["workflow_version", "change_note", 1, 500],
  ["workflow_version_step", "step_key", 1, 64],
  ["workflow_version_step", "title", 1, 120],
  ["workflow_version_step", "instructions", 1, 5000],
  ["workflow_version_step", "expected_output", 0, 500],
  ["workflow_run", "name", 1, 120],
  ["workflow_run", "name_normalized", 1, 480],
  ["workflow_run_step", "skip_reason", 1, 500, { status: "skipped" }],
  ["workflow_step_evidence", "label", 0, 200],
  ["workflow_run_step_check", "item_key", 1, 64],
  ["workflow_run_event", "reason", 1, 500, { kind: "run_paused" }],
];

/** `count` items, the one at `long` with a label of `length` characters. */
function checklist(count: number, long: number, length: number): string {
  return JSON.stringify(
    Array.from({ length: count }, (_, item) => ({ key: `item-${String(item)}`, label: item === long ? "x".repeat(length) : "Read" })),
  );
}

const STEP_EVENT_KINDS = WORKFLOW_RUN_EVENT_KINDS.filter((kind) => kind.startsWith("step_"));

/** The valid columns of a run and of a run step in each state. */
const RUN_STATES: Row[] = WORKFLOW_RUN_STATUSES.map((status) => ({
  status,
  paused_at: status === "paused" ? AT : null,
  finished_at: status === "completed" || status === "canceled" ? AT : null,
}));
const STEP_STATES: Row[] = WORKFLOW_RUN_STEP_STATUSES.map((status) => ({
  status,
  skip_reason: status === "skipped" ? "Not needed" : null,
}));

/** The valid columns of one event kind. */
function eventRow(kind: (typeof WORKFLOW_RUN_EVENT_KINDS)[number]): Row {
  return {
    kind,
    run_step_id: STEP_EVENT_KINDS.includes(kind) ? "run-step-1" : null,
    reason: (WORKFLOW_RUN_REASON_EVENT_KINDS as readonly string[]).includes(kind) ? "Because" : null,
    from_version: kind === "run_migrated" ? 1 : null,
    to_version: kind === "run_migrated" ? 2 : null,
  };
}

const CHECK_CASES: CheckCase[] = [
  ...limitCases(LIMITS),
  ...timestampCases("workflow", { archived_at: ARCHIVED, created_at: {}, updated_at: {} }),
  ...timestampCases("workflow_version", { published_at: {} }),
  ...timestampCases("workflow_run", {
    paused_at: { status: "paused" },
    finished_at: { status: "completed" },
    created_at: {},
    updated_at: {},
  }),
  ...timestampCases("workflow_run_step", {
    activated_at: {},
    submitted_at: { submitted_by_user_id: STAFF },
    finished_at: { finished_by_user_id: STAFF },
    created_at: {},
    updated_at: {},
  }),
  ...timestampCases("workflow_step_evidence", { withdrawn_at: WITHDRAWN, created_at: {}, updated_at: {} }),
  ...timestampCases("workflow_run_step_check", { checked_at: {} }),
  ...timestampCases("workflow_run_event", { created_at: {} }),
  ...dateCases("workflow_run_step", "due_on"),

  refusedBy("workflow", "scope_type", { scope_type: "project", project_id: "project-1", team_id: null }),
  refusedBy("workflow", "scope", { team_id: null }),
  refusedBy("workflow", "scope", { project_id: "project-1" }),
  refusedBy("workflow", "scope", { scope_type: "organization" }),
  refusedBy("workflow", "scope", { scope_type: "organization", team_id: null, project_id: "project-1" }),
  ...["", "[", "{}", "null", '"text"'].map((json) => refusedBy("workflow", "draft_steps_json", { draft_steps_json: json })),
  refusedBy("workflow", "draft_steps_json", { draft_steps_json: `["${"x".repeat(WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH - 3)}"]` }),
  ...positiveIntegerCases("workflow", "draft_revision"),
  ...[-1, 1.5, "many"].map((latest) => refusedBy("workflow", "latest_version", { latest_version: latest })),
  refusedBy("workflow", "published_draft_revision", { latest_version: 1 }),
  refusedBy("workflow", "published_draft_revision", { published_draft_revision: 1 }),
  refusedBy("workflow", "published_draft_revision", { ...PUBLISHED, published_draft_revision: 4 }),
  ...positiveIntegerCases("workflow", "published_draft_revision", "published_draft_revision", PUBLISHED),
  refusedBy("workflow", "archive", { archived_at: AT }),
  refusedBy("workflow", "archive", { archived_by_user_id: OWNER }),
  ...positiveIntegerCases("workflow", "version"),

  ...positiveIntegerCases("workflow_version", "version"),
  refusedBy("workflow_version", "change_note", { change_note: null }),
  // The first version may leave the note out, but a note it has keeps the limit.
  ...limitCases([["workflow_version", "change_note", 1, 500, { workflow_id: "workflow-2", version: 1 }]]),
  ...[0, 31, 1.5, "all"].map((count) => refusedBy("workflow_version", "step_count", { step_count: count })),

  ...[0, 31, 1.5, "last"].map((position) => refusedBy("workflow_version_step", "position", { position })),
  refusedBy("workflow_version_step", "evidence_rule", { evidence_rule: "photo" }),
  ...["", "[", "{}", checklist(21, 0, 1), checklist(20, 0, 201), checklist(20, 19, 201)].map((json) =>
    refusedBy("workflow_version_step", "checklist_json", { checklist_json: json }),
  ),
  ...["", "{}", '["owner"]', '["staff"]', '["director","director"]', '["director", "cto"]'].map((json) =>
    refusedBy("workflow_version_step", "approver_roles_json", { approver_roles_json: json }),
  ),
  ...[-1, 366, 0.5, "soon"].map((days) => refusedBy("workflow_version_step", "due_in_days", { due_in_days: days })),

  refusedBy("workflow_run", "state_version", { state_version: 2 }),
  ...positiveIntegerCases("workflow_run", "state_version"),
  refusedBy("workflow_run", "scope_type", { scope_type: "client" }),
  ...flipCases("workflow_run", "scope", [{}, TEAM_RUN, ORGANIZATION_RUN], { project_id: "project-1", team_id: "team-1" }),
  refusedBy("workflow_run", "status", { status: "waiting" }),
  ...flipCases("workflow_run", "paused", RUN_STATES, { paused_at: AT }),
  ...flipCases("workflow_run", "finished", RUN_STATES, { finished_at: AT }),
  // `state_version` <= `version` fails first for a number below 1, so the version is text or a fraction here.
  ...[1.5, "many"].map((version) => refusedBy("workflow_run", "version", { version })),

  refusedBy("workflow_run_step", "state_version", { state_version: 2 }),
  ...positiveIntegerCases("workflow_run_step", "state_version"),
  ...[0, 31, 1.5, "last"].map((position) => refusedBy("workflow_run_step", "position", { position })),
  refusedBy("workflow_run_step", "status", { status: "waiting" }),
  ...positiveIntegerCases("workflow_run_step", "attempt"),
  refusedBy("workflow_run_step", "submitted", { submitted_at: AT }),
  refusedBy("workflow_run_step", "submitted", { submitted_by_user_id: STAFF }),
  refusedBy("workflow_run_step", "finished", { finished_at: AT }),
  refusedBy("workflow_run_step", "finished", { finished_by_user_id: STAFF }),
  ...flipCases("workflow_run_step", "skip_reason", STEP_STATES, { skip_reason: "Not needed" }),
  ...[1.5, "many"].map((version) => refusedBy("workflow_run_step", "version", { version })),

  ...positiveIntegerCases("workflow_step_evidence", "attempt"),
  refusedBy("workflow_step_evidence", "kind", { kind: "photo" }),
  ...flipCases("workflow_step_evidence", "value", [{}, FILE_PROOF], {
    file_revision_id: "file-revision-1",
    url: "https://example.test/x",
  }),
  refusedBy("workflow_step_evidence", "value", { ...FILE_PROOF, kind: "external_url" }),
  ...[
    "",
    "javascript:alert(1)",
    "javascript://example.test/%0Aalert(1)",
    "data:text/html,x",
    "ftp://example.test/x",
    "//example.test/x",
    " https://example.test/x",
    "http://",
    "https://",
    `https://example.test/${"x".repeat(2028)}`,
  ].map((url) => refusedBy("workflow_step_evidence", "url", { url })),
  refusedBy("workflow_step_evidence", "status", { status: "deleted" }),
  refusedBy("workflow_step_evidence", "withdrawn", { status: "withdrawn" }),
  refusedBy("workflow_step_evidence", "withdrawn", { ...WITHDRAWN, status: "active" }),
  ...flipCases("workflow_step_evidence", "withdrawn", [{}, WITHDRAWN], {
    withdrawn_at: AT,
    withdrawn_by_user_id: STAFF,
  }),
  ...positiveIntegerCases("workflow_step_evidence", "version"),
  ...positiveIntegerCases("workflow_run_step_check", "attempt"),

  refusedBy("workflow_run_event", "kind", { kind: "run_deleted" }),
  ...WORKFLOW_RUN_EVENT_KINDS.flatMap((kind) => {
    const row = eventRow(kind);
    return [
      refusedBy("workflow_run_event", "step", { ...row, run_step_id: row.run_step_id === null ? "run-step-1" : null }),
      refusedBy("workflow_run_event", "reason", { ...row, reason: row.reason === null ? "Because" : null }),
      refusedBy("workflow_run_event", "versions", {
        ...row,
        from_version: row.from_version === null ? 1 : null,
        to_version: row.to_version === null ? 2 : null,
      }),
    ];
  }),
  ...flipCases("workflow_run_event", "versions", WORKFLOW_RUN_EVENT_KINDS.map(eventRow), { from_version: 1, to_version: 2 }),
  ...([
    { to_version: 1 },
    { from_version: 3 },
    { from_version: 0 },
    { from_version: 1.5 },
    { to_version: 2.5 },
    { to_version: "latest" },
  ] as Row[]).map((row) => refusedBy("workflow_run_event", "versions", { ...eventRow("run_migrated"), ...row })),
];

describe("0010 workflow checks", () => {
  it.each(CHECK_CASES)("refuses a %s row through %s: %s", async (...checkCase) => {
    await expectCheckRefusal(checkCase);
  });

  it("probes every CHECK the migration declares, one of them per instant and date column", async () => {
    const probed = [...new Set(CHECK_CASES.map(([, constraint]) => constraint))].sort();
    expect(probed).toEqual(await declaredChecks(TABLES));
    expect(probed).toEqual(expect.arrayContaining(await checksOfTimeColumns(TABLES)));
  });

  it.each(LIMITS)("accepts a %s row with a %s at its limit", async (table, column, _min, max, row) => {
    await insertRow(table, { ...row, [column]: "😀".repeat(max) });
    expect(await readRows(`SELECT COUNT(*) AS value FROM ${table} WHERE length(${column}) = ${String(max)}`)).toEqual([
      { value: 1 },
    ]);
  });

  it("accepts a draft of 30 full steps with every character escaped", async () => {
    // JSON writes a quotation mark as two characters.
    const steps = Array.from({ length: 30 }, (_, step) => ({
      stepKey: String(step).padStart(64, "s"),
      title: '"'.repeat(120),
      instructions: '"'.repeat(5000),
      expectedOutput: '"'.repeat(500),
      evidenceRule: "external_url",
      checklist: Array.from({ length: 20 }, (_, item) => ({
        key: String(item).padStart(64, "i"),
        label: '"'.repeat(200),
      })),
      approverRoles: ["director", "cto"],
      dueInDays: 365,
      linkedDocument: { documentId: crypto.randomUUID() },
    }));
    expect(workflowStepsPublishSchema.safeParse(steps).success).toBe(true);
    const draft = JSON.stringify(steps);
    expect(draft.length).toBeGreaterThan(600_000);
    await insertRow("workflow", { draft_steps_json: draft });
    expect(await readRows("SELECT draft_steps_json AS draft FROM workflow WHERE id = 'workflow-new'")).toEqual([{ draft }]);
    // The limit itself is accepted too.
    const longest = `["${"x".repeat(WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH - 4)}"]`;
    await insertRow("workflow", { id: "workflow-longest", draft_steps_json: longest });
  });

  it("accepts every scope, state and event kind and the boundary values", async () => {
    await insertRow("workflow", { ...PUBLISHED, ...ARCHIVED });
    await insertRow("workflow", { id: "workflow-changed", ...PUBLISHED, draft_revision: 9 });
    await insertRow("workflow", { id: "workflow-organization", scope_type: "organization", team_id: null });
    await insertRow("workflow_version", { step_count: 30 });
    await insertRow("workflow_version", { workflow_id: "workflow-new", version: 1, change_note: "x".repeat(500) });
    const roles = ["[]", '["director"]', '["cto"]', '["director","cto"]', '["cto","director"]'];
    for (const [index, approverRoles] of roles.entries()) {
      await insertRow("workflow_version_step", {
        id: `version-step-${String(index)}`,
        version: 2,
        position: index === 0 ? 30 : index,
        step_key: `key-${String(index)}`,
        approver_roles_json: approverRoles,
        checklist_json: checklist(20, 19, 200),
        due_in_days: index === 0 ? 0 : 365,
        doc_id: "doc-1",
      });
    }
    await insertRow("workflow_run", { ...TEAM_RUN, status: "paused", paused_at: AT, state_version: 2, version: 2 });
    await insertRow("workflow_run", { id: "run-organization", ...ORGANIZATION_RUN, status: "failed", state_version: 1, version: 3 });
    for (const status of ["completed", "canceled"]) {
      await insertRow("workflow_run", { id: `run-${status}`, status, finished_at: AT });
    }
    await insertRow("workflow_run_step", {
      status: "completed",
      attempt: 2,
      due_on: "2028-02-29",
      activated_at: AT,
      submitted_at: AT,
      submitted_by_user_id: STAFF,
      finished_at: AT,
      finished_by_user_id: DIRECTOR,
      approved_by_user_id: DIRECTOR,
    });
    await insertRow("workflow_step_evidence", FILE_PROOF);
    await insertRow("workflow_step_evidence", { id: "evidence-withdrawn", ...WITHDRAWN, url: "HTTP://example.test" });
    await insertRow("workflow_step_evidence", { id: "evidence-long", url: `https://example.test/${"x".repeat(2027)}` });
    for (const kind of WORKFLOW_RUN_EVENT_KINDS) {
      await insertRow("workflow_run_event", { ...eventRow(kind), id: `event-${kind}` });
    }
    expect(await readRows("SELECT kind FROM workflow_run_event ORDER BY rowid")).toEqual(
      WORKFLOW_RUN_EVENT_KINDS.map((kind) => ({ kind })),
    );
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
  });
});

describe("0010 workflow query plans", () => {
  it.each([
    [
      "templates of a team",
      "SELECT id FROM workflow WHERE team_id = 'x' AND archived_at IS NULL ORDER BY name_normalized",
      "workflow_team_id_archived_at_name_normalized_idx (team_id=? AND archived_at=?)",
    ],
    [
      "templates of the organization",
      "SELECT id FROM workflow WHERE scope_type = 'organization' AND archived_at IS NULL ORDER BY name_normalized",
      "workflow_scope_type_archived_at_name_normalized_idx (scope_type=? AND archived_at=?)",
    ],
    [
      "active runs of a project",
      "SELECT id FROM workflow_run WHERE project_id = 'x' AND status = 'active' ORDER BY updated_at DESC, id DESC",
      "workflow_run_project_id_status_updated_at_id_idx (project_id=? AND status=?)",
    ],
    [
      "active runs of a team",
      "SELECT id FROM workflow_run WHERE team_id = 'x' AND status = 'active' ORDER BY updated_at DESC, id DESC",
      "workflow_run_team_id_status_updated_at_id_idx (team_id=? AND status=?)",
    ],
    [
      "active runs of everyone",
      "SELECT id FROM workflow_run WHERE status = 'active' ORDER BY updated_at DESC, id DESC",
      "workflow_run_status_updated_at_id_idx (status=?)",
    ],
    [
      "active runs of the organization",
      "SELECT id FROM workflow_run WHERE scope_type = 'organization' AND status = 'active' ORDER BY updated_at DESC, id DESC",
      "workflow_run_scope_type_status_updated_at_id_idx (scope_type=? AND status=?)",
    ],
    [
      "runs of a version",
      "SELECT id FROM workflow_run WHERE workflow_id = 'x' AND pinned_version = 1",
      "workflow_run_workflow_id_pinned_version_idx (workflow_id=? AND pinned_version=?)",
    ],
    [
      "steps of a person",
      "SELECT id FROM workflow_run_step WHERE assignee_user_id = 'x' AND status = 'active'",
      "workflow_run_step_assignee_user_id_status_idx (assignee_user_id=? AND status=?)",
    ],
    [
      "proof of an attempt",
      "SELECT id FROM workflow_step_evidence WHERE run_step_id = 'x' AND attempt = 1",
      "workflow_step_evidence_run_step_id_attempt_idx (run_step_id=? AND attempt=?)",
    ],
    [
      "history of a run",
      "SELECT kind FROM workflow_run_event WHERE run_id = 'x' ORDER BY created_at DESC, id DESC",
      "workflow_run_event_run_id_created_at_id_idx (run_id=?)",
    ],
  ])("reads the %s through its index, without a scan or a sort", async (_label, sql, index) => {
    expect(await explain(sql)).toMatch(/^SEARCH [^|]+$/);
    expect(await explain(sql)).toContain(index);
  });
});
