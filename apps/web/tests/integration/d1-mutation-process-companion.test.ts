import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { prepareGuardedCreate, runGuardedComposite, runGuardedCreate, type AnyGuardedUpdateCommandStep, type GuardedCreateCommand } from "../../src/lib/guarded-mutation";
import type { GuardedResourceTable } from "../../src/db/guarded-columns";
import {
  AT, NOTICE, PAYLOAD_MISMATCH, acceptCommand, addRow, compositeCommand, count, create, failed, idOf, newRow, proposeCommand, readRow, ready, refused, run,
  seedProcessGuardFixture, setColumns, snapshot, stepOf, update, writtenRows,
} from "../helpers/db-mutation-process-fixture";

// TASK-136 (Register B, three write shapes): a new record with the one other
// record it changes, and the decision on a scope change. Both sides are
// written with one receipt, or nothing is.

type Command = GuardedCreateCommand<GuardedResourceTable>;
const accept = (...args: Parameters<typeof acceptCommand>) => runGuardedCreate(env.DB, acceptCommand(...args));
const propose = (...args: Parameters<typeof proposeCommand>) => runGuardedCreate(env.DB, proposeCommand(...args));

beforeEach(seedProcessGuardFixture);

describe("a create with a companion", () => {
  it("writes both rows, their children, one audit and one outbox row each, and one receipt", async () => {
    const command = acceptCommand("directorA");
    const result = await runGuardedCreate(env.DB, { ...command, children: [{ kind: "insert", table: "task_activity", values: { kind: "created", from_status: null, to_status: null, reason: null } }] } as unknown as Command);
    const taskId = idOf(result);
    expect(result).toMatchObject({
      ok: true, replayed: false,
      result: {
        resourceType: "task", resourceId: taskId, version: 1,
        steps: [{ resourceType: "task", resourceId: taskId, version: 1 }, { resourceType: "intake_item", resourceId: "triage", version: 2 }],
      },
    });
    const { mutationId } = (result as { result: { mutationId: string } }).result;
    expect(await readRow("intake_item", "triage")).toMatchObject({ status: "in_scope", task_id: taskId, version: 2, state_version: 2, last_mutation_id: mutationId });
    expect(await readRow("task", taskId)).toMatchObject({ project_id: "projectA", last_mutation_id: mutationId });
    expect(await writtenRows(mutationId)).toEqual({ audit: 2, outbox: 2, receipts: 1 });
    expect(await count("task_activity", "task_id = ?", taskId)).toBe(1);
    const { results } = await env.DB.prepare("SELECT resource_type, resource_id, resource_version FROM audit_event WHERE mutation_id = ? ORDER BY resource_type").bind(mutationId).all();
    expect(results).toEqual([
      { resource_type: "intake_item", resource_id: "triage", resource_version: 2 },
      { resource_type: "task", resource_id: taskId, resource_version: 1 },
    ]);
    // The notice belongs to the request as this write left it.
    const notice = await env.DB.prepare("SELECT kind, recipient_user_id, intake_item_id, source_version, project_id, actor_user_id FROM notification").all();
    expect(notice.results).toEqual([{ kind: "request_decided", recipient_user_id: "author", intake_item_id: "triage", source_version: 2, project_id: null, actor_user_id: "directorA" }]);
  });

  const refusals: Record<string, { command: () => Command; answer: object; arrange?: () => Promise<unknown> }> = {
    "a stale companion": { command: () => acceptCommand("directorA", { version: 7 }), answer: { ok: false, code: "VERSION_CONFLICT", currentVersion: 1, stepIndex: 1 } },
    "an absent companion": { command: () => acceptCommand("owner", { id: "absent" }), answer: { ...failed("actor_reads_intake"), stepIndex: 1 } },
    "a failed condition of the companion": {
      command: () => acceptCommand("directorA"),
      arrange: () => setColumns("intake_item", "triage", { status: "captured" }),
      answer: { ...failed("row_in_statuses"), stepIndex: 1 },
    },
    "a failed condition of the created row": {
      command: () => acceptCommand("directorA"),
      arrange: () => setColumns("member", "member-staffA", { status: "suspended" }),
      answer: { ...failed("eligible_task_member"), userId: "staffA" },
    },
    "a broken child of the created row": {
      command: () => ({ ...acceptCommand("directorA"), children: [{ kind: "insert", table: "task_dependency", values: { id: "link", predecessor_task_id: "absent" } }] }) as unknown as Command,
      answer: expect.objectContaining({ ok: false, code: "VALIDATION_FAILED" }) as object,
    },
    "a broken child of the companion": {
      command: () => {
        const command = acceptCommand("directorA");
        return { ...command, companion: { ...command.companion, children: [NOTICE("intake_item", "request_decided", "nobody")] } } as Command;
      },
      answer: expect.objectContaining({ ok: false, code: "VALIDATION_FAILED" }) as object,
    },
  };
  it.each(Object.entries(refusals))("writes nothing for %s", async (_title, { command, answer, arrange }) => {
    await arrange?.();
    const before = await snapshot();
    expect(await runGuardedCreate(env.DB, command())).toEqual(answer);
    expect(await snapshot()).toEqual(before);
  });

  // The same refusals when the change comes between the check and the batch.
  const lost: [string, () => Promise<unknown>, object][] = [
    ["the companion became stale", () => run("UPDATE intake_item SET version = 2 WHERE id = 'triage'"), { ok: false, code: "VERSION_CONFLICT", currentVersion: 2, stepIndex: 1 }],
    ["the companion left triage", () => setColumns("intake_item", "triage", { status: "captured" }), { ...failed("row_in_statuses"), stepIndex: 1 }],
    ["the task person was suspended", () => setColumns("member", "member-staffA", { status: "suspended" }), { ...failed("eligible_task_member"), userId: "staffA" }],
    ["the project closed", () => setColumns("project", "projectA", { lifecycle: "completed" }), failed("project_accepts_task_writes")],
    ["the companion was deleted", () => run("DELETE FROM intake_item WHERE id = 'triage'"), { ...failed("actor_reads_intake"), stepIndex: 1 }],
  ];
  it.each(lost)("writes nothing when, right before the batch, %s", async (_title, change, answer) => {
    const commit = ready(await prepareGuardedCreate(env.DB, acceptCommand("directorA")));
    await change();
    const before = await snapshot();
    expect(await commit()).toEqual(answer);
    expect(await snapshot()).toEqual(before);
  });

  it("answers a refused create as its condition, not as a broken reference of the companion", async () => {
    // Without conditions on the companion only the created row can stop it.
    const command = acceptCommand("directorA");
    const bare = { ...command, companion: { ...command.companion, rootConditions: undefined } } as Command;
    const commit = ready(await prepareGuardedCreate(env.DB, bare));
    await setColumns("project", "projectA", { lifecycle: "canceled" });
    const before = await snapshot();
    expect(await commit()).toEqual(failed("project_accepts_task_writes"));
    expect(await snapshot()).toEqual(before);
  });

  it("leaves one task after 20 parallel accepts of one request", async () => {
    const commits = await Promise.all(Array.from({ length: 20 }, () => prepareGuardedCreate(env.DB, acceptCommand("directorA"))));
    const tasks = await count("task");
    const results = await Promise.all(commits.map((prepared) => ready(prepared)()));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual(Array(19).fill({ ok: false, code: "VERSION_CONFLICT", currentVersion: 2, stepIndex: 1 }));
    expect(await count("task")).toBe(tasks + 1);
    expect([await count("audit_event"), await count("outbox_event"), await count("mutation_receipt"), await count("notification")]).toEqual([2, 2, 1, 1]);
  });

  it("replays with the same key, in parallel too, and refuses the key with another request", async () => {
    const [first, second] = await Promise.all([accept("directorA", { key: "one" }), accept("directorA", { key: "one" })]);
    expect([first, second].map((result) => (result as { replayed?: boolean }).replayed).sort()).toEqual([false, true]);
    expect(idOf(first)).toBe(idOf(second));
    await addRow("intake_item", { id: "other", project_id: "projectA", status: "triage", captured_by_user_id: "author" });
    const before = await snapshot();
    expect(await accept("directorA", { key: "one", id: "other" })).toEqual(PAYLOAD_MISMATCH);
    expect(await accept("directorA", { key: "one", task: { title: "Another" } })).toEqual(PAYLOAD_MISMATCH);
    expect(await accept("directorA", { key: "one", request: { decided_at: "2026-12-27T04:00:00Z" } })).toEqual(PAYLOAD_MISMATCH);
    expect(await snapshot()).toEqual(before);
  });

  it("uses the digest over the request, when there is one, for a create whose values the server works out", async () => {
    const payload = { version: 1, requestPayload: { taskTitle: "Accepted" }, key: "asked" };
    const first = await accept("directorA", payload);
    expect(await accept("directorA", { ...payload, request: { decided_at: "2026-12-27T04:00:00Z" } })).toEqual({ ...first, replayed: true });
    await refused(() => accept("directorA", { ...payload, requestPayload: { taskTitle: "Another" } }), PAYLOAD_MISMATCH);
  });

  const invalid: Record<string, [command: () => Command, field: string]> = {
    "another table": [() => ({ ...acceptCommand("directorA"), companion: stepOf("client", "acme", { notes: "" }) }), "companion.resourceTable"],
    "a table without companions": [() => ({ ...(proposeCommand("directorA") as Command), ...{ resourceTable: "client", values: newRow("client", null), children: undefined, rootConditions: undefined } }) as Command, "companion.resourceTable"],
    "a task id from the caller": [() => acceptCommand("directorA", { request: { task_id: "task-a" } }), "companion.changes.task_id"],
    "another request than the scope change names": [() => proposeCommand("directorA", { values: { intake_item_id: "out" } }), "companion.resourceId"],
    "a companion that is no object": [() => ({ ...acceptCommand("directorA"), companion: null }) as unknown as Command, "companion"],
    "an unknown column": [() => acceptCommand("directorA", { request: { captured_by_user_id: "owner" } }), "companion.changes.captured_by_user_id"],
    "a decision in another name": [() => acceptCommand("directorA", { request: { decided_by_user_id: "owner" } }), "companion.changes.decided_by_user_id"],
    "a state version of another write": [() => acceptCommand("directorA", { request: { state_version: 3 } }), "companion.changes.state_version"],
    "a condition of another table": [() => {
      const command = acceptCommand("directorA");
      return { ...command, companion: { ...command.companion, rootConditions: [{ kind: "run_accepts_work" }] } } as Command;
    }, "companion.rootConditions[0].kind"],
  };
  it.each(Object.entries(invalid))("refuses %s before any write", async (_title, [command, field]) => {
    const before = await snapshot();
    const result = await runGuardedCreate(env.DB, command());
    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect((result as { fieldErrors: { field: string }[] }).fieldErrors.map((error) => error.field)).toContain(field);
    expect(await snapshot()).toEqual(before);
  });

  it("counts the children of both rows against the one limit", async () => {
    const items = (n: number) => Array.from({ length: n }, () => ({ kind: "insert", table: "task_activity", values: { kind: "updated", from_status: null, to_status: null, reason: null } }));
    const before = await snapshot();
    const refused = await runGuardedCreate(env.DB, { ...acceptCommand("directorA"), children: items(50) } as unknown as Command);
    expect(refused).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "companion.children" }] });
    expect(await snapshot()).toEqual(before);
    // One child of the request and 49 of the task still fit.
    expect(await runGuardedCreate(env.DB, { ...acceptCommand("directorA"), children: items(49) } as unknown as Command)).toMatchObject({ ok: true });
  });
});

describe("a scope change", () => {
  it("is proposed together with its request, one audit row each", async () => {
    const result = await propose("directorA");
    const id = idOf(result);
    expect(await readRow("scope_change", id)).toMatchObject({ status: "proposed", cost_impact_idr: 2_500_000, schedule_impact_days: 5, proposed_by_user_id: "directorA" });
    expect(await readRow("intake_item", "triage")).toMatchObject({ status: "out_of_scope", version: 2, task_id: null });
    expect(await writtenRows((result as { result: { mutationId: string } }).result.mutationId)).toEqual({ audit: 2, outbox: 2, receipts: 1 });
    expect((await env.DB.prepare("SELECT kind, scope_change_id, intake_item_id FROM notification").all()).results).toEqual([
      { kind: "scope_change_decision_requested", scope_change_id: id, intake_item_id: "triage" },
    ]);
  });

  it.each([
    { cost_impact_idr: 1 }, { schedule_impact_days: 1 }, { reason: "Other" }, { add_milestones_json: "[]" }, { exclude_milestone_ids_json: "[]" },
    { base_baseline_version: 2 }, { project_id: "projectB" }, { intake_item_id: "triage" }, { proposed_by_user_id: "owner" },
  ])("never changes later: %o", async (changes) => {
    const decided = { status: "rejected", decided_at: AT, decided_by_user_id: "directorA", decided_reason: "No" };
    const before = await snapshot();
    const [column] = Object.keys(changes);
    expect(await update("directorA", "scope_change", "change", { ...decided, ...changes })).toMatchObject({
      ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: `changes.${column}` }],
    });
    expect(await snapshot()).toEqual(before);
  });

  const conditions = [{ kind: "actor_reads_scope" }, { kind: "actor_leads_scope" }, { kind: "project_owner_approval_satisfied" }, { kind: "row_in_statuses", statuses: ["proposed"] }] as const;
  const decision = (status: string, more: object, valid: readonly object[] = []) =>
    stepOf("scope_change", "change", { status, decided_at: AT, decided_by_user_id: "directorA", ...more }, {
      rootConditions: [...conditions, ...valid] as never,
      children: [NOTICE("scope_change", "scope_change_decided", "owner")],
    });
  const requestStep = (changes: object, version = 1) =>
    stepOf("intake_item", "out", changes, { version, rootConditions: [{ kind: "row_in_statuses", statuses: ["out_of_scope"] }], children: [NOTICE("intake_item", "request_decided", "staffA")] });
  const reject = (requestVersion = 1): AnyGuardedUpdateCommandStep[] => [
    decision("rejected", { decided_reason: "Too large" }),
    { ...requestStep({ status: "triage", state_version: requestVersion + 1 }, requestVersion), children: [NOTICE("intake_item", "request_triage_requested", "accountable")] } as AnyGuardedUpdateCommandStep,
  ];
  const plan = (version = 1) =>
    stepOf("project", "projectA", { needs_owner: 0 }, {
      version,
      children: [
        { kind: "insert", table: "milestone", values: { id: "milestone-new", name: "New", name_normalized: "new", criteria: "", weight: 20, start_date: null, target_date: "2027-03-01" } },
        { kind: "insert", table: "project_baseline", values: { id: "plan-2", reason: "The client asks for one more page" } },
        ...[["milestone-1", 80], ["milestone-new", 20]].map(([milestone_id, weight]) => ({ kind: "insert", table: "project_baseline_milestone", values: { project_baseline_id: "plan-2", milestone_id, weight } })),
      ],
    });
  const approve = (projectVersion = 1): AnyGuardedUpdateCommandStep[] => [
    decision("approved", { approved_baseline_version: 2 }, [{ kind: "scope_change_base_valid" }]),
    requestStep({ kind: "request" }),
    plan(projectVersion),
    stepOf("milestone", "milestone-2", { status: "excluded" }, { rootConditions: [{ kind: "milestone_in_statuses", statuses: ["active"] }] }),
  ];

  it("is rejected with its request in one receipt", async () => {
    const result = await runGuardedComposite(env.DB, compositeCommand("directorA", reject()));
    expect(await readRow("scope_change", "change")).toMatchObject({ status: "rejected", decided_reason: "Too large" });
    expect(await readRow("intake_item", "out")).toMatchObject({ status: "triage", version: 2, state_version: 2 });
    expect(idOf(result)).toBe("change");
    expect(await writtenRows((result as { result: { mutationId: string } }).result.mutationId)).toEqual({ audit: 2, outbox: 2, receipts: 1 });
    expect(await count("notification")).toBe(2);
  });

  it("is approved with its request, the next plan and its milestones in one receipt", async () => {
    const result = await runGuardedComposite(env.DB, compositeCommand("directorA", approve()));
    expect(idOf(result)).toBe("change");
    expect(await readRow("scope_change", "change")).toMatchObject({ status: "approved", approved_baseline_version: 2 });
    expect(await readRow("intake_item", "out")).toMatchObject({ status: "out_of_scope", version: 2, state_version: 1 });
    expect(await readRow("project_baseline", "plan-2")).toMatchObject({ baseline_version: 2, reason: "The client asks for one more page" });
    expect(await readRow("milestone", "milestone-2")).toMatchObject({ status: "excluded" });
    expect(await readRow("milestone", "milestone-new")).toMatchObject({ project_id: "projectA" });
    expect(await writtenRows((result as { result: { mutationId: string } }).result.mutationId)).toEqual({ audit: 4, outbox: 4, receipts: 1 });
  });

  it("is approved without a project part in a retainer", async () => {
    await setColumns("project", "projectA", { reporting_mode: "retainer" });
    await setColumns("scope_change", "change", { base_baseline_version: null });
    const steps = [decision("approved", {}, [{ kind: "scope_change_base_valid" }]), requestStep({ kind: "request" })];
    const result = await runGuardedComposite(env.DB, compositeCommand("directorA", steps));
    expect(idOf(result)).toBe("change");
    expect(await writtenRows((result as { result: { mutationId: string } }).result.mutationId)).toEqual({ audit: 2, outbox: 2, receipts: 1 });
    expect(await count("project_baseline")).toBe(1);
  });

  it.each([
    ["reject, the request is stale", reject(4), { ok: false, code: "VERSION_CONFLICT", currentVersion: 1, stepIndex: 1 }],
    ["approve, the project is stale", approve(4), { ok: false, code: "VERSION_CONFLICT", currentVersion: 1, stepIndex: 2 }],
  ] as const)("writes nothing: %s", async (_title, steps, answer) => {
    const before = await snapshot();
    expect(await runGuardedComposite(env.DB, compositeCommand("directorA", steps))).toEqual(answer);
    expect(await snapshot()).toEqual(before);
  });

  it("leaves the decision to the owner where the project asks for it, and refuses an older plan", async () => {
    await setColumns("project", "projectA", { requires_owner_approval: 1 });
    await refused(() => runGuardedComposite(env.DB, compositeCommand("directorA", reject())), { ...failed("project_owner_approval_satisfied"), stepIndex: 0 });
    await setColumns("project", "projectA", { requires_owner_approval: 0 });
    await run("INSERT INTO project_baseline (id, project_id, baseline_version, reason, created_by_user_id) VALUES ('later', 'projectA', 2, 'Synthetic', 'owner')");
    const before = await snapshot();
    expect(await runGuardedComposite(env.DB, compositeCommand("directorA", approve()))).toEqual({ ...failed("scope_change_base_valid"), stepIndex: 0 });
    expect(await snapshot()).toEqual(before);
    // Rejecting stays possible on an older plan.
    expect(await runGuardedComposite(env.DB, compositeCommand("directorA", reject()))).toMatchObject({ ok: true });
  });

  it("keeps the reason of a decision out of the audit reason, which every audit row would hold", async () => {
    const before = await snapshot();
    expect(await runGuardedComposite(env.DB, { ...compositeCommand("directorA", reject()), auditReason: "Too large" })).toEqual({
      ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field: "auditReason", message: "is not allowed for these records" }],
    });
    expect(await snapshot()).toEqual(before);
  });

  it("takes a create without a companion as before", async () => {
    expect(await create("staffA", "document", newRow("document", "projectA"))).toMatchObject({ ok: true, result: { resourceType: "document", version: 1 } });
  });
});
