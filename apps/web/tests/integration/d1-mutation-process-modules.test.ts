import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { GuardedResourceTable } from "../../src/db/guarded-columns";
import { buildGuardedCreateBatch, buildGuardedMutationBatch, executeGuardedMutationBatch, type GuardedCreateBatchInput, type GuardedMutationBatchInput } from "../../src/db/guarded-mutation-batch";
import { prepareGuardedMutation } from "../../src/lib/guarded-mutation";
import {
  AT, STEP_1, STEP_2, addRow, create, failed, harmless, idOf, newRow, readRow, ready, refused, seedProcessGuardFixture, setColumns, snapshot, stepOf, update, updateCommand,
} from "../helpers/db-mutation-process-fixture";

// TASK-136: what the guard fills in by itself on the new roots, what it takes
// from the caller only as the person who acts, and the checks that the batch
// makes again for a caller that skips the command layer.

beforeEach(seedProcessGuardFixture);

describe("values the guard sets", () => {
  it("names who switched a module", async () => {
    expect(await update("owner", "workspace_module", "knowledge", { enabled: 1 })).toMatchObject({ ok: true });
    expect(await readRow("workspace_module", "knowledge")).toMatchObject({ enabled: 1, updated_by_user_id: "owner", version: 2 });
    const before = await snapshot();
    expect(await update("owner", "workspace_module", "knowledge", { enabled: 0, updated_by_user_id: "staffA" }, { version: 2 })).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await create("owner", "workspace_module", { enabled: 1 })).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await snapshot()).toEqual(before);
  });

  it("makes the creator the first owner of a document at revision 1", async () => {
    const id = idOf(await create("staffA", "document", newRow("document", "projectA")));
    expect(await readRow("document", id)).toMatchObject({ owner_user_id: "staffA", created_by_user_id: "staffA", current_revision: 1, published_version: null });
    const before = await snapshot();
    for (const extra of [{ owner_user_id: "both" }, { current_revision: 2 }, { created_by_user_id: "both" }]) {
      expect(await create("staffA", "document", { ...newRow("document", "projectA"), ...extra })).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    }
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    ["workflow", "created_by_user_id", newRow("workflow", "teamA")],
    ["workflow_run", "started_by_user_id", newRow("workflow_run", "projectA", { workflow_id: "organization_published", pinned_version: 1, owner_user_id: "both" })],
    ["client", "created_by_user_id", newRow("client", null)],
    ["intake_item", "captured_by_user_id", newRow("intake_item", null)],
    ["scope_change", "proposed_by_user_id", newRow("scope_change", "projectA", { intake_item_id: "triage" })],
    ["saved_view", "user_id", newRow("saved_view", null)],
  ] as const)("names who made a %s", async (table, column, values) => {
    const before = await snapshot();
    expect(await create("directorA", table, { ...values, [column]: "staffA" })).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await snapshot()).toEqual(before);
    expect(await readRow(table, idOf(await create("directorA", table, values)))).toMatchObject({ [column]: "directorA" });
  });
});

describe("a scope and an author", () => {
  it.each([
    ["document", "projectA_draft", ["scope_type", "project_id", "team_id", "created_by_user_id"]],
    ["workflow", "teamA_draft", ["scope_type", "team_id", "created_by_user_id"]],
    ["workflow_run", "projectA", ["scope_type", "project_id", "team_id", "workflow_id", "started_by_user_id"]],
    ["workflow_run_step", STEP_1, ["run_id", "version_step_id", "step_key"]],
    ["client", "acme", ["created_by_user_id"]],
    ["client_contact", "contact", ["client_id"]],
    ["intake_item", "triage", ["captured_by_user_id"]],
    ["saved_view", "view", ["user_id", "surface"]],
  ] as [GuardedResourceTable, string, string[]][])("of a %s never change", async (table, id, columns) => {
    const before = await snapshot();
    for (const column of columns) {
      expect(await update("staffA", table, id, { ...harmless(table, "staffA"), [column]: "owner" })).toMatchObject({
        ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: `changes.${column}` }],
      });
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe("the batch without the command layer", () => {
  const identity = {
    mutationId: crypto.randomUUID(), actorId: "directorA", transport: "web", idempotencyKey: "direct", operation: "process.direct", payloadDigest: "0".repeat(64), auditPayloadJson: "{}", outboxPayloadJson: "{}",
  } as const;
  const accept = (resourceId: string, companion: object) =>
    buildGuardedCreateBatch(env.DB, {
      ...identity, resourceTable: "task", resourceId, values: { project_id: "projectA", title: "T", title_normalized: "t" }, companion: { auditPayloadJson: "{}", outboxPayloadJson: "{}", ...companion },
    } as GuardedCreateBatchInput<"task">);
  const NEW = crypto.randomUUID();

  it("refuses a companion that names another new row, or a condition of another table", () => {
    const step = (task_id: string, rootConditions?: object[]) => ({ ...stepOf("intake_item", "triage", { task_id }), rootConditions });
    expect(() => accept(NEW, step(NEW))).not.toThrow();
    expect(() => accept(NEW, step("task-a"))).toThrow(/task_id/);
    expect(() => accept(NEW, step(NEW, [{ kind: "run_accepts_work" }]))).toThrow(/companion.rootConditions/);
  });

  it("ends a refused create as a failed condition, not as a broken reference of its companion", async () => {
    const plan = (rootConditions: object[]) =>
      buildGuardedCreateBatch(env.DB, {
        ...identity, resourceTable: "task", resourceId: NEW, values: { project_id: "projectA", title: "T", title_normalized: "t" }, rootConditions,
        companion: { ...stepOf("intake_item", "triage", { task_id: NEW }), auditPayloadJson: "{}", outboxPayloadJson: "{}" },
      } as unknown as GuardedCreateBatchInput<"task">);
    await setColumns("project", "projectA", { lifecycle: "canceled" });
    await refused(() => executeGuardedMutationBatch(env.DB, plan([{ kind: "project_accepts_task_writes" }])), { applied: false, reason: "guard_rejected" });
  });

  it("refuses the state version of another write", () => {
    const plan = (state_version: number) => () =>
      buildGuardedMutationBatch(env.DB, { ...identity, resourceTable: "intake_item", resourceId: "triage", expectedVersion: 1, changes: { state_version } } as GuardedMutationBatchInput);
    expect(plan(2)).not.toThrow();
    expect(plan(1)).toThrow(/state_version/);
  });
});

describe("a refused step that breaks a stored rule", () => {
  // The second step is current when it is checked. Before the write the run goes back to the first one, so that
  // making the second one current would also break the unique index of the run.
  const start = { status: "active", due_on: "2027-01-04" };
  const rootConditions = [{ kind: "run_accepts_work" }] as const;
  const secondIsCurrent = async () => {
    await setColumns("workflow_run_step", STEP_1, { status: "completed", finished_at: AT, finished_by_user_id: "staffA" });
    await setColumns("workflow_run_step", STEP_2, { status: "active", activated_at: AT });
  };
  const firstIsCurrent = async () => {
    await setColumns("workflow_run_step", STEP_2, { status: "pending", activated_at: null });
    await setColumns("workflow_run_step", STEP_1, { status: "active", finished_at: null, finished_by_user_id: null });
  };

  it("is answered by its condition: a second current step in a run", async () => {
    await secondIsCurrent();
    const commit = ready(await prepareGuardedMutation(env.DB, updateCommand("directorA", "workflow_run_step", STEP_2, start, { rootConditions })));
    await firstIsCurrent();
    await refused(commit, failed("run_accepts_work"));
  });

  it("does not reach the stored rule, because the condition stands in the write", async () => {
    const send = (conditions: typeof rootConditions | []) =>
      executeGuardedMutationBatch(env.DB, buildGuardedMutationBatch(env.DB, {
        mutationId: crypto.randomUUID(), actorId: "directorA", transport: "web", idempotencyKey: "direct", operation: "process.direct", payloadDigest: "0".repeat(64),
        auditPayloadJson: "{}", outboxPayloadJson: "{}", resourceTable: "workflow_run_step", resourceId: STEP_2, expectedVersion: 1, changes: start, rootConditions: conditions,
      } as GuardedMutationBatchInput));
    await refused(() => send(rootConditions), { applied: false, reason: "guard_rejected" });
    // Without the condition only the index stops the same write.
    await refused(() => send([]), expect.objectContaining({ applied: false, reason: "constraint_violated" }));
  });

  it("is a field error where no condition explains it", async () => {
    await refused(() => update("directorA", "workflow_run_step", STEP_2, { status: "active" }), expect.objectContaining({ ok: false, code: "VALIDATION_FAILED" }));
    await addRow("client", { id: "beta", name: "Beta", name_normalized: "beta" });
    await refused(() => update("directorA", "client", "beta", { name_normalized: "acme" }), {
      ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "changes.name_normalized", message: expect.any(String) as string }],
    });
  });
});
