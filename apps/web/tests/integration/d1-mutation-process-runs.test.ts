import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { GUARDED_RESOURCE_TABLES } from "../../src/db/guarded-columns";
import { MAX_COMPOSITE_STEPS } from "../../src/db/guarded-mutation-batch";
import { runGuardedComposite, runGuardedCreate, runGuardedMutation } from "../../src/lib/guarded-mutation";
import {
  AT, RUN, STEP_1, STEP_2, addRow, completeSteps, compositeCommand, count, createCommand, harmless, idOf, newRow, readRow, rowStatement, run, runEvent,
  seedProcessGuardFixture, setColumns, snapshot, stepOf, updateCommand, writtenRows,
} from "../helpers/db-mutation-process-fixture";

// TASK-136 clause 6 and the run part of Register B: a run starts, advances and
// moves in one batch each, and its two partial unique indexes hold after every
// statement of it.

const TEMPLATE = "long";
const numbers = Array.from({ length: 30 }, (_, index) => index + 1);

/** A template of 30 steps in two versions whose keys have nothing in common. */
const seedLongTemplate = () =>
  env.DB.batch([
    rowStatement("workflow", { id: TEMPLATE, scope_type: "organization", latest_version: 2, published_draft_revision: 1 }),
    ...[1, 2].map((version) => rowStatement("workflow_version", { workflow_id: TEMPLATE, version, step_count: 30 })),
    ...[1, 2].flatMap((version) =>
      numbers.map((n) => rowStatement("workflow_version_step", { id: `v${version}-${n}`, workflow_id: TEMPLATE, version, position: n, step_key: `v${version}-key-${n}` })),
    ),
  ]);

const newStep = (runNumber: string, version: number, n: number) =>
  ({
    kind: "insert", table: "workflow_run_step",
    values: { id: `${runNumber}-${version}-${n}`, version_step_id: `v${version}-${n}`, status: n === 1 ? "active" : "pending", assignee_user_id: "staffA", activated_at: n === 1 ? AT : null, due_on: null },
  }) as const;
const assignedAlert = (stepId: string, recipient = "staffA") =>
  ({ kind: "insert", table: "notification", values: { recipient_user_id: recipient, kind: "workflow_step_assigned", workflow_run_step_id: stepId } }) as const;

const startRun = (children: readonly object[]) =>
  runGuardedCreate(env.DB, createCommand("directorA", "workflow_run", newRow("workflow_run", "projectA", { workflow_id: TEMPLATE, pinned_version: 1, owner_user_id: "both" }), { children }));
const startChildren = [...numbers.map((n) => newStep("run", 1, n)), runEvent("run_started"), assignedAlert("run-1-1")];

const stepsOf = async (runId: string) =>
  (await env.DB.prepare("SELECT id, step_key, position, status, version FROM workflow_run_step WHERE run_id = ? ORDER BY id").bind(runId).all<Record<string, unknown>>()).results;

beforeEach(async () => {
  await seedProcessGuardFixture();
  await seedLongTemplate();
});

describe("a run of 30 steps", () => {
  it("starts in one batch, with keys and places of its version", async () => {
    const runId = idOf(await startRun(startChildren));
    const steps = await stepsOf(runId);
    expect(steps).toHaveLength(30);
    expect(steps.find((step) => step.id === "run-1-17")).toEqual({ id: "run-1-17", step_key: "v1-key-17", position: 17, status: "pending", version: 1 });
    expect(steps.filter((step) => step.status === "active").map((step) => step.id)).toEqual(["run-1-1"]);
    expect(await env.DB.prepare("SELECT workflow_run_id, source_version, project_id, dedup_key FROM notification").first()).toEqual({
      workflow_run_id: runId, source_version: 1, project_id: null, dedup_key: "workflow_step_assigned:run-1-1:1",
    });
  });

  it("moves 30 open steps to 30 new keys in one batch, and nothing when one of them is stale", async () => {
    const runId = idOf(await startRun(startChildren));
    const move = (staleStep?: number) =>
      runGuardedComposite(env.DB, compositeCommand("directorA", [
        stepOf("workflow_run", runId, { pinned_version: 2, state_version: 2 }, {
          rootConditions: [{ kind: "actor_reads_scope" }, { kind: "actor_moves_run" }, { kind: "workflow_version_is_latest" }, { kind: "row_in_statuses", statuses: ["active"] }],
          children: [...numbers.map((n) => newStep("run", 2, n)), runEvent("run_migrated", { reason: "New version", from_version: 1, to_version: 2 }), assignedAlert("run-2-1")],
        }),
        ...numbers.map((n) => stepOf("workflow_run_step", `run-1-${n}`, { status: "superseded" }, { version: n === staleStep ? 9 : 1 })),
      ]));
    const before = await snapshot();
    expect(await move(30)).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 1, stepIndex: 30 });
    expect(await snapshot()).toEqual(before);

    const result = await move();
    expect(idOf(result)).toBe(runId);
    const steps = await stepsOf(runId);
    expect(steps.filter((step) => step.status === "superseded")).toHaveLength(30);
    expect(steps.filter((step) => step.status === "pending")).toHaveLength(29);
    expect(steps.filter((step) => step.status === "active").map((step) => step.step_key)).toEqual(["v2-key-1"]);
    expect(await writtenRows((result as { result: { mutationId: string } }).result.mutationId)).toEqual({ audit: 31, outbox: 31, receipts: 1 });
    expect(await count("notification", "workflow_run_step_id = 'run-2-1'")).toBe(1);
  });

  it("takes 50 changed rows in one move, and refuses a 51st child or step before any write", async () => {
    const runId = idOf(await startRun(startChildren));
    const other = "projectB";
    await env.DB.batch(numbers.slice(0, 19).map((n) => rowStatement("workflow_run_step", { id: `more-${n}`, run_id: other, version_step_id: `v1-${n}`, step_key: `v1-key-${n}`, position: n })));
    const steps = (extra: number) => [
      stepOf("workflow_run", runId, { name: "Moved" }),
      ...numbers.map((n) => stepOf("workflow_run_step", `run-1-${n}`, { status: "superseded" })),
      ...Array.from({ length: 18 + extra }, (_, index) => stepOf("workflow_run_step", `more-${index + 1}`, { status: "superseded" })),
    ];
    const before = await snapshot();
    expect(steps(2)).toHaveLength(MAX_COMPOSITE_STEPS + 1);
    expect(await runGuardedComposite(env.DB, compositeCommand("owner", steps(2)))).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "steps" }] });
    const events = Array.from({ length: 51 }, () => runEvent("run_renamed"));
    expect(await startRun(events)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await runGuardedMutation(env.DB, updateCommand("owner", "workflow_run", runId, { name: "Moved" }, { children: events }))).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    // The children of two steps count together.
    const halves = (second: number) => {
      const [one, two] = [stepOf("workflow_run", runId, { name: "Moved" }, { children: events.slice(0, 25) }), stepOf("workflow_run", RUN, { name: "Moved" }, { children: events.slice(0, second) })];
      return runGuardedComposite(env.DB, compositeCommand("owner", [one, two]));
    };
    expect(await halves(26)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await snapshot()).toEqual(before);
    expect(await runGuardedComposite(env.DB, compositeCommand("owner", steps(1)))).toMatchObject({ ok: true });
  });

  it("takes 50 children, in one row or in two", async () => {
    const events = Array.from({ length: 50 }, () => runEvent("run_renamed"));
    const runId = idOf(await startRun(events));
    expect(await count("workflow_run_event", "run_id = ?", runId)).toBe(50);
    expect(await runGuardedMutation(env.DB, updateCommand("owner", "workflow_run", runId, { name: "Moved" }, { children: events }))).toMatchObject({ ok: true });
    const steps = [stepOf("workflow_run", runId, { name: "Again" }, { version: 2, children: events.slice(0, 25) }), stepOf("workflow_run", RUN, { name: "Again" }, { children: events.slice(0, 25) })];
    expect(await runGuardedComposite(env.DB, compositeCommand("owner", steps))).toMatchObject({ ok: true });
    expect(await count("workflow_run_event")).toBe(150);
  });

  it.each([
    ["of another version", { ...newStep("run", 2, 1) }],
    ["of another template", { ...newStep("run", 1, 1), values: { ...newStep("run", 1, 1).values, version_step_id: "text-1" } }],
    ["that does not exist", { ...newStep("run", 1, 1), values: { ...newStep("run", 1, 1).values, version_step_id: "absent" } }],
  ])("does not start with a step %s", async (_title, child) => {
    const before = await snapshot();
    expect(await startRun([child])).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await snapshot()).toEqual(before);
  });
});

describe("steps of a run", () => {
  it("complete a step and make the next one current, whose alert carries its version", async () => {
    // The rule `any`: a full checklist is enough, without a proof.
    await run("DELETE FROM workflow_step_evidence");
    for (const item_key of ["read", "sign"]) await addRow("workflow_run_step_check", { run_step_id: STEP_1, item_key });
    await setColumns("workflow_run_step", STEP_2, { version: 4 });
    const [first, second, third] = completeSteps("staffA");
    const next = { ...third, expectedVersion: 4, changes: { status: "active", state_version: 5, activated_at: AT } };
    // The caller lists the new current step before the old one: the order of its steps is its own.
    const result = await runGuardedComposite(env.DB, compositeCommand("staffA", [first, second, next] as never));
    expect(idOf(result)).toBe(RUN);
    expect(await stepsOf(RUN)).toEqual([
      { id: STEP_1, step_key: "key-1", position: 1, status: "completed", version: 2 },
      { id: STEP_2, step_key: "key-2", position: 2, status: "active", version: 5 },
    ]);
    expect(await env.DB.prepare("SELECT recipient_user_id, workflow_run_id, workflow_run_step_id, source_version, dedup_key FROM notification").first()).toEqual({
      recipient_user_id: "ctoA", workflow_run_id: RUN, workflow_run_step_id: STEP_2, source_version: 5, dedup_key: `workflow_step_assigned:${STEP_2}:5`,
    });
    expect(await env.DB.prepare("SELECT kind, run_id, run_step_id, actor_user_id FROM workflow_run_event").first()).toEqual({ kind: "step_completed", run_id: RUN, run_step_id: STEP_1, actor_user_id: "staffA" });
  });

  it("raise the alert of a failed run with the version of the run", async () => {
    const alert = { kind: "insert", table: "notification", values: { recipient_user_id: "both", kind: "workflow_run_failed", workflow_run_step_id: null } };
    const steps = [
      stepOf("workflow_run", RUN, { status: "failed", state_version: 2 }, { children: [runEvent("step_failed", { run_step_id: STEP_1, reason: "Broken" }), alert] }),
      stepOf("workflow_run_step", STEP_1, { status: "failed", state_version: 2 }),
    ];
    expect(await runGuardedComposite(env.DB, compositeCommand("staffA", steps))).toMatchObject({ ok: true });
    expect(await env.DB.prepare("SELECT source_version, dedup_key, action_required FROM notification").first()).toEqual({ source_version: 2, dedup_key: `workflow_run_failed:${RUN}:2`, action_required: 1 });
  });

  it.each([
    ["about a step of another run", { workflow_run_step_id: "foreign", recipient_user_id: "both" }, "references"],
    ["to the person who acts", { workflow_run_step_id: STEP_1, recipient_user_id: "staffA" }, "children[0].values.recipient_user_id"],
  ])("write no alert %s", async (_title, values, field) => {
    await addRow("workflow_run_step", { id: "foreign", run_id: "projectB", version_step_id: "text-1", step_key: "key-1", position: 1 });
    const before = await snapshot();
    const children = [{ kind: "insert", table: "notification", values: { kind: "workflow_step_assigned", ...values } }];
    expect(await runGuardedMutation(env.DB, updateCommand("staffA", "workflow_run", RUN, { name: "Named" }, { children }))).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field }] });
    expect(await snapshot()).toEqual(before);
    const allowed = [{ kind: "insert", table: "notification", values: { kind: "workflow_step_assigned", workflow_run_step_id: STEP_1, recipient_user_id: "both" } }];
    expect(await runGuardedMutation(env.DB, updateCommand("staffA", "workflow_run", RUN, { name: "Named" }, { children: allowed }))).toMatchObject({ ok: true });
  });

  it("name a step in the event that arrives in the same write", async () => {
    const step = { kind: "insert", table: "workflow_run_step", values: { id: "new-step", version_step_id: "text-1", status: "pending", assignee_user_id: "staffA", activated_at: null, due_on: null } };
    const steps = [
      stepOf("workflow_run", RUN, { name: "Named" }, { children: [step, runEvent("step_person_changed", { run_step_id: "new-step" })] }),
      stepOf("workflow_run_step", STEP_1, { status: "superseded", state_version: 2 }),
    ];
    expect(await runGuardedComposite(env.DB, compositeCommand("directorA", steps))).toMatchObject({ ok: true });
  });

  it("keep proof and ticks in the present attempt of the step", async () => {
    await setColumns("workflow_run_step", STEP_1, { attempt: 2 });
    for (const attempt of [1, 2]) await addRow("workflow_run_step_check", { run_step_id: STEP_1, item_key: "read", attempt });
    const children = [
      { kind: "insert", table: "workflow_step_evidence", values: { id: "proof-2", kind: "external_url", file_revision_id: null, url: "https://example.test/2", label: "" } },
      { kind: "insert", table: "workflow_run_step_check", values: { item_key: "sign" } },
      { kind: "delete", table: "workflow_run_step_check", where: { item_key: "read" } },
    ];
    expect(await runGuardedMutation(env.DB, updateCommand("staffA", "workflow_run_step", STEP_1, { due_on: null }, { children }))).toMatchObject({ ok: true });
    const { results } = await env.DB.prepare("SELECT item_key, attempt FROM workflow_run_step_check ORDER BY attempt").all();
    expect(results).toEqual([{ item_key: "read", attempt: 1 }, { item_key: "sign", attempt: 2 }]);
    expect(await readRow("workflow_step_evidence", "proof-2")).toMatchObject({ attempt: 2, added_by_user_id: "staffA", status: "active" });
  });

  const append: [string, "document" | "workflow" | "workflow_run" | "workflow_run_step" | "intake_item" | "scope_change", string, object][] = [
    ["a revision", "document", "document_revision", { revision: 1 }],
    ["a publication", "document", "document_publication", { version: 1 }],
    ["a version", "workflow", "workflow_version", { version: 1 }],
    ["a version step", "workflow", "workflow_version_step", { id: "text-1" }],
    ["a run step", "workflow_run", "workflow_run_step", { id: STEP_2 }],
    ["an event", "workflow_run", "workflow_run_event", { kind: "run_started" }],
    ["an alert", "workflow_run", "notification", { kind: "workflow_step_assigned" }],
    ["a proof", "workflow_run_step", "workflow_step_evidence", { id: "proof-1" }],
    ["an alert about a request", "intake_item", "notification", { kind: "request_decided" }],
    ["an alert about a scope change", "scope_change", "notification", { kind: "scope_change_decided" }],
  ];
  it("tries every child that is only added", () => {
    const listed = (["document", "workflow", "workflow_run", "workflow_run_step", "intake_item", "scope_change"] as const).flatMap((root) =>
      Object.keys(GUARDED_RESOURCE_TABLES[root].children).map((table) => `${root} > ${table}`));
    const removable = ["document > document_task", "document > document_attachment", "workflow_run_step > workflow_run_step_check"];
    expect(append.map(([, root, table]) => `${root} > ${table}`).sort()).toEqual(listed.filter((entry) => !removable.includes(entry)).sort());
  });
  it.each(append)("never delete %s", async (_title, root, table, where) => {
    const id = { document: "projectA_draft", workflow: "organization_published", workflow_run: RUN, workflow_run_step: STEP_1, intake_item: "triage", scope_change: "change" }[root];
    const before = await snapshot();
    expect(await runGuardedMutation(env.DB, updateCommand("owner", root, id, harmless(root, "owner"), { children: [{ kind: "delete", table, where }] }))).toMatchObject({
      ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "children[0].kind" }],
    });
    expect(await snapshot()).toEqual(before);
  });
});

describe("state_version", () => {
  it.each([["workflow_run", RUN], ["workflow_run_step", STEP_1], ["intake_item", "triage"]] as const)("of %s is only set to the version of the write", async (table, id) => {
    const before = await snapshot();
    for (const state_version of [1, 3]) {
      const refused = { ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "changes.state_version" }] };
      expect(await runGuardedMutation(env.DB, updateCommand("owner", table, id, { state_version }))).toMatchObject(refused);
    }
    expect(await snapshot()).toEqual(before);
    expect(await runGuardedMutation(env.DB, updateCommand("owner", table, id, { state_version: 2 }))).toMatchObject({ ok: true });
  });
});
