import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { GuardedRootCondition } from "../../src/db/guarded-root-conditions";
import {
  prepareGuardedComposite, prepareGuardedCreate, prepareGuardedMutation, runGuardedComposite, runGuardedMutation,
  type AnyGuardedUpdateCommandStep, type GuardedCompositeCommand, type GuardedMutationResult, type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import {
  AT, FILE, PAYLOAD_MISMATCH, RUN, STEP_1, STEP_2, TASK_A, acceptCommand, addRow, compositeCommand, failed, readRow, ready, refused, run,
  completeSteps, runEvent, seedProcessGuardFixture, setColumns, snapshot, stepOf, update, updateCommand,
} from "../helpers/db-mutation-process-fixture";

// TASK-136 (`KP-R2`): a refusal names the first step that fails, before the
// batch and after a lost race alike, and writes nothing; and a stored receipt
// stands between what a person may see and what they may do.

const role = (person: string, value: string) => setColumns("member", `member-${person}`, { role: value });
const leave = (person: string) => run("DELETE FROM team_membership WHERE user_id = ?", person);
const bump = (table: string, id: string) => run(`UPDATE ${table} SET version = version + 1 WHERE id = ?`, id);
const stale = (stepIndex?: number) => expect.objectContaining({ ok: false, code: "VERSION_CONFLICT", ...(stepIndex === undefined ? {} : { stepIndex }) }) as object;
const inStep = (stepIndex: number, condition: string) => ({ ...failed(condition), stepIndex });

interface Failure { name: string; answer: object; fail: () => Promise<unknown> }
const at = (answer: string | [number, string], fail: Failure["fail"]): Failure =>
  typeof answer === "string" ? { name: answer, answer: failed(answer), fail } : { name: answer[1], answer: inStep(...answer), fail };

/** The conditions back to front: an answer never follows the order of the caller. */
const reversed = <T extends { rootConditions?: readonly GuardedRootCondition[] }>(step: T): T => ({ ...step, rootConditions: [...(step.rootConditions ?? [])].reverse() });

const DOC = "organization_newerDraft";
const publish = (options: { key?: string; conditions?: readonly GuardedRootCondition[] } = {}) =>
  updateCommand("directorA", "document", DOC, { published_version: 1, published_revision: 2 }, {
    key: options.key,
    children: [{ kind: "insert", table: "document_publication", values: { version: 1, revision: 2, title: "T", title_normalized: "t", change_note: null, search_text: "t", excerpt: "T" } }],
    rootConditions: options.conditions ?? [
      { kind: "actor_reads_draft" }, { kind: "actor_leads_scope" }, { kind: "document_base_revision_matches", baseRevision: 2 },
      { kind: "not_archived" }, { kind: "document_publishable" }, { kind: "publish_note_present", hasNote: false },
    ],
  });
const complete = (): GuardedCompositeCommand => {
  const [first, second, third] = completeSteps("staffA") as [AnyGuardedUpdateCommandStep, AnyGuardedUpdateCommandStep, AnyGuardedUpdateCommandStep];
  const next = { ...third, rootConditions: [...(third.rootConditions ?? []), { kind: "scope_members_eligible", userIds: ["ctoA"] }] } as AnyGuardedUpdateCommandStep;
  return compositeCommand("staffA", [first, second, next].map(reversed));
};

const FLOWS: Record<string, { arrange?: () => Promise<unknown>; prepare: () => Promise<PreparedGuardedMutation>; steps: Failure[] }> = {
  "publishing a document": {
    arrange: () => setColumns("document", DOC, { published_version: null, published_revision: null }),
    prepare: () => prepareGuardedMutation(env.DB, reversed(publish())),
    steps: [
      at("actor_reads_draft", async () => { await role("directorA", "staff"); await setColumns("document", DOC, { owner_user_id: "author" }); }),
      at("actor_leads_scope", async () => { await role("directorA", "staff"); await setColumns("document", DOC, { owner_user_id: "directorA" }); }),
      { name: "a stale version", answer: stale(), fail: () => bump("document", DOC) },
      at("document_base_revision_matches", async () => {
        await run("INSERT INTO document_revision (document_id, revision, title, body_markdown, created_by_user_id) VALUES (?, 3, 'T', '', 'author')", DOC);
        await setColumns("document", DOC, { current_revision: 3 });
      }),
      at("not_archived", () => setColumns("document", DOC, { archived_at: AT, archived_by_user_id: "owner" })),
      at("document_publishable", () => run("UPDATE document_revision SET body_markdown = ' ' WHERE document_id = ?", DOC)),
      at("publish_note_present", () => setColumns("document", DOC, { published_version: 1, published_revision: 1 })),
    ],
  },
  "completing a step": {
    arrange: async () => {
      for (const item_key of ["read", "sign"]) await addRow("workflow_run_step_check", { run_step_id: STEP_1, item_key });
    },
    prepare: () => prepareGuardedComposite(env.DB, complete()),
    steps: [
      at([0, "actor_reads_scope"], () => leave("staffA")),
      at([0, "actor_works_on_run"], () => setColumns("workflow_run_step", STEP_1, { assignee_user_id: "both" })),
      { name: "a stale step", answer: stale(1), fail: () => bump("workflow_run_step", STEP_1) },
      at([0, "scope_open"], () => setColumns("project", "projectA", { lifecycle: "completed" })),
      at([0, "row_in_statuses"], () => setColumns("workflow_run", RUN, { status: "paused", paused_at: AT })),
      at([1, "step_evidence_present"], () => setColumns("workflow_version_step", "text-1", { evidence_rule: "file" })),
      at([1, "step_checklist_closed"], () => run("DELETE FROM workflow_run_step_check WHERE item_key = 'read'")),
      at([2, "scope_members_eligible"], () => setColumns("member", "member-ctoA", { status: "suspended" })),
    ],
  },
  "moving a request": {
    prepare: () =>
      prepareGuardedMutation(env.DB, reversed(updateCommand("directorA", "intake_item", "none_byAuthor", { project_id: "projectA" }, {
        rootConditions: [{ kind: "actor_reads_intake" }, { kind: "actor_edits_intake" }, { kind: "intake_editable" }, { kind: "intake_project_free" }, { kind: "target_project_led" }, { kind: "target_project_open" }],
      }))),
    steps: [
      at("actor_reads_intake", async () => { await role("directorA", "staff"); await setColumns("intake_item", "none_byAuthor", { captured_by_user_id: "author" }); }),
      at("actor_edits_intake", async () => { await role("directorA", "staff"); await setColumns("intake_item", "none_byAuthor", { captured_by_user_id: "directorA" }); }),
      { name: "a stale version", answer: stale(), fail: () => bump("intake_item", "none_byAuthor") },
      at("intake_editable", () => setColumns("intake_item", "none_byAuthor", { status: "rejected", decision_reason: "No", decided_at: AT, decided_by_user_id: "owner" })),
      at("target_project_led", () => leave("directorA")),
      at("target_project_open", () => setColumns("project", "projectA", { lifecycle: "completed" })),
    ],
  },
  "accepting a request": {
    prepare: () => {
      const command = acceptCommand("directorA");
      return prepareGuardedCreate(env.DB, { ...reversed(command), companion: reversed(command.companion as AnyGuardedUpdateCommandStep) });
    },
    steps: [
      at([1, "actor_reads_intake"], () => leave("directorA")),
      at([1, "actor_leads_intake"], () => role("directorA", "staff")),
      { name: "a stale request", answer: stale(1), fail: () => bump("intake_item", "triage") },
      at("project_accepts_task_writes", () => setColumns("project", "projectA", { lifecycle: "completed" })),
      at([1, "row_in_statuses"], () => setColumns("intake_item", "triage", { status: "captured" })),
      { name: "eligible_task_member", answer: { ...failed("eligible_task_member"), userId: "staffA" }, fail: () => setColumns("member", "member-staffA", { status: "suspended" }) },
    ],
  },
  "removing a contact": {
    prepare: () =>
      prepareGuardedMutation(env.DB, reversed(updateCommand("directorA", "client_contact", "contact", { status: "removed", name: "Removed contact", role_title: "", email: "", phone: "" }, {
        rootConditions: [{ kind: "actor_is_leader" }, { kind: "row_present" }],
      }))),
    steps: [
      at("actor_is_leader", () => role("directorA", "staff")),
      { name: "row_present", answer: { ok: false, code: "NOT_FOUND" }, fail: () => setColumns("client_contact", "contact", { status: "removed", name: "Removed contact" }) },
      { name: "a stale version", answer: stale(), fail: () => bump("client_contact", "contact") },
    ],
  },
  "switching a module": {
    prepare: () => prepareGuardedMutation(env.DB, updateCommand("owner", "workspace_module", "knowledge", { enabled: 1 }, { rootConditions: [{ kind: "actor_is_owner" }] })),
    steps: [
      at("actor_is_owner", () => role("owner", "director")),
      { name: "a stale version", answer: stale(), fail: () => bump("workspace_module", "knowledge") },
    ],
  },
};

beforeEach(seedProcessGuardFixture);

const pairs = Object.entries(FLOWS).flatMap(([flow, { arrange, prepare, steps }]) =>
  steps.flatMap((earlier, index) => steps.slice(index).map((later) => ({ name: `${flow}: ${earlier.name} with ${later.name}`, arrange, prepare, earlier, later }))),
);

describe("order of answers", () => {
  it.each(pairs)("$name", async ({ arrange, prepare, earlier, later }) => {
    await arrange?.();
    const commit = ready(await prepare());
    if (later !== earlier) await later.fail();
    await earlier.fail();
    const before = await snapshot();
    expect(await commit()).toEqual(earlier.answer);
    const again = await prepare();
    expect(again.status === "ready" ? await again.commit() : again.result).toEqual(earlier.answer);
    expect(await snapshot()).toEqual(before);
  });
});

const newPlan = () => run("INSERT INTO project_baseline (id, project_id, baseline_version, reason, created_by_user_id) VALUES ('plan-2', 'projectA', 2, 'Synthetic', 'directorA')");

describe("order of answers over several rows", () => {
  /** The answer is the same when the change comes after the check and when it was there before it. */
  const answers = async (steps: readonly object[], change: () => Promise<unknown>, answer: object) => {
    const command = compositeCommand("directorA", steps as never);
    const commit = ready(await prepareGuardedComposite(env.DB, command));
    await change();
    await refused(commit, answer);
    await refused(() => runGuardedComposite(env.DB, command), answer);
  };
  const ownRun = (...userIds: string[]) => ({ ...stepOf("workflow_run", RUN, { name: "Named" }), rootConditions: [{ kind: "scope_members_eligible", userIds }] });
  const suspend = (person: string) => setColumns("member", `member-${person}`, { status: "suspended" });

  it("goes by the kind before it goes by the row", async () => {
    const change = { ...stepOf("scope_change", "change", { status: "rejected", decided_at: AT, decided_by_user_id: "directorA" }), rootConditions: [{ kind: "scope_change_base_valid" }] };
    const request = { ...stepOf("intake_item", "out", { status: "rejected" }), rootConditions: [{ kind: "row_in_statuses", statuses: ["out_of_scope"] }] };
    await answers([change, request], async () => {
      await newPlan();
      await setColumns("intake_item", "out", { status: "triage" });
    }, inStep(1, "row_in_statuses"));
    await refused(() => runGuardedComposite(env.DB, compositeCommand("directorA", [change] as never)), inStep(0, "scope_change_base_valid"));
  });

  it("puts the taken name of an unarchived client among the states, before every reference", async () => {
    const unarchive = { ...stepOf("client", "old", { status: "active" }), rootConditions: [{ kind: "client_name_free" }] };
    await answers([ownRun("both"), unarchive], async () => {
      await setColumns("client", "acme", { name: "Old", name_normalized: "old" });
      await suspend("both");
    }, inStep(1, "client_name_free"));
  });

  it("puts the taken name of a renamed client among the references, after every state and in their order", async () => {
    const rename = { ...stepOf("client", "acme", { name: "Next", name_normalized: "next" }), rootConditions: [{ kind: "client_name_free" }] };
    const taken = () => addRow("client", { id: "next", name: "Next", name_normalized: "next", status: "active" });
    const change = { ...stepOf("scope_change", "change", { status: "rejected", decided_at: AT, decided_by_user_id: "directorA" }), rootConditions: [{ kind: "scope_change_base_valid" }] };
    // As a state it would come before the people of the run.
    await answers([rename, ownRun("both")], async () => {
      await taken();
      await suspend("both");
    }, inStep(1, "scope_members_eligible"));
    await newPlan();
    await refused(() => runGuardedComposite(env.DB, compositeCommand("directorA", [rename, change] as never)), inStep(1, "scope_change_base_valid"));
    await refused(() => runGuardedComposite(env.DB, compositeCommand("directorA", [rename] as never)), inStep(0, "client_name_free"));
  });
});

describe("a stored receipt", () => {
  const replayOf = (first: GuardedMutationResult) => {
    expect(first).toMatchObject({ ok: true, replayed: false });
    return { ...first, replayed: true };
  };

  it("returns a completion to its person, although the next step has another one", async () => {
    for (const item_key of ["read", "sign"]) await addRow("workflow_run_step_check", { run_step_id: STEP_1, item_key });
    const send = (key: string, name = "Synthetic run") => {
      const [first, ...rest] = completeSteps("staffA");
      return runGuardedComposite(env.DB, compositeCommand("staffA", [{ ...first, changes: { name, name_normalized: "synthetic run" } } as AnyGuardedUpdateCommandStep, ...rest], { key }));
    };
    const replay = replayOf(await send("done"));
    await refused(() => send("done"), replay);
    await refused(() => send("done", "Another"), PAYLOAD_MISMATCH);
    // The person of the finished step has no work on the run any more.
    await refused(() => send("other"), inStep(0, "actor_works_on_run"));
    await leave("staffA");
    await refused(() => send("done"), inStep(0, "actor_reads_scope"));
  });

  const linkRemoval = (child: object, present: GuardedRootCondition) => ({
    arrange: async () => {
      await addRow("document_task", { document_id: "projectA_draft", task_id: TASK_A });
      await addRow("document_attachment", { id: "attached", document_id: "projectA_draft", file_revision_id: FILE });
    },
    // The document says nothing about a link, so the write only raises its version.
    send: (actorId: string, key: string, extra = {}) =>
      update(actorId, "document", "projectA_draft", { review_due_on: null, ...extra }, {
        key, children: [child], rootConditions: [{ kind: "actor_reads_document" }, { kind: "actor_edits_document" }, present],
      }),
    actor: "staffA", other: { review_due_on: "2027-01-04" },
    lose: () => leave("staffA"), lost: failed("actor_reads_document"),
  });
  const removals: Record<string, { arrange?: () => Promise<unknown>; send: (actorId: string, key: string, extra?: object) => Promise<GuardedMutationResult>; actor: string; other: object; lose: () => Promise<unknown>; lost: object }> = {
    "a contact": {
      send: (actorId, key, extra = {}) =>
        update(actorId, "client_contact", "contact", { status: "removed", name: "Removed contact", ...extra }, { key, rootConditions: [{ kind: "actor_is_leader" }, { kind: "row_present" }] }),
      actor: "directorA", other: { phone: "" }, lose: () => role("directorA", "staff"), lost: failed("actor_is_leader"),
    },
    "a view": {
      send: (actorId, key, extra = {}) => update(actorId, "saved_view", "view", { status: "deleted", ...extra }, { key, rootConditions: [{ kind: "saved_view_owned" }, { kind: "row_present" }] }),
      // No view changes hands; this is what a receipt of its own person would answer if the owner came after it.
      actor: "staffA", other: { name: "Another" }, lose: () => setColumns("saved_view", "view", { user_id: "both" }), lost: failed("saved_view_owned"),
    },
    "a task link": linkRemoval({ kind: "delete", table: "document_task", where: { task_id: TASK_A } }, { kind: "document_task_present", taskId: TASK_A }),
    "an attachment": linkRemoval({ kind: "delete", table: "document_attachment", where: { id: "attached" } }, { kind: "document_attachment_present", attachmentId: "attached" }),
  };
  it.each(Object.entries(removals))("returns the removal of %s, which another key finds absent", async (_title, { arrange, send, actor, other, lose, lost }) => {
    await arrange?.();
    const replay = replayOf(await send(actor, "gone"));
    const before = await snapshot();
    expect(await send(actor, "gone")).toEqual(replay);
    expect(await send(actor, "gone", other)).toEqual(PAYLOAD_MISMATCH);
    expect(await send(actor, "again")).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await snapshot()).toEqual(before);
    await lose();
    await refused(() => send(actor, "gone"), lost);
  });

  it("does not show the view of another person to the owner, deleted or not", async () => {
    const remove = (actorId: string) => update(actorId, "saved_view", "view", { status: "deleted" }, { key: "gone", rootConditions: [{ kind: "saved_view_owned" }, { kind: "row_present" }] });
    await refused(() => remove("owner"), failed("saved_view_owned"));
    expect(await remove("staffA")).toMatchObject({ ok: true });
    await refused(() => remove("owner"), failed("saved_view_owned"));
  });

  it("returns a publication, after which there is nothing to publish", async () => {
    await setColumns("document", DOC, { published_version: null, published_revision: null });
    const replay = replayOf(await runGuardedMutation(env.DB, publish({ key: "publish" })));
    expect(await readRow("document", DOC)).toMatchObject({ published_version: 1, published_revision: 2, version: 2 });
    await refused(() => runGuardedMutation(env.DB, publish({ key: "publish" })), replay);
    const again = { ...publish(), expectedVersion: 2, changes: { published_version: 2, published_revision: 2 }, children: [] };
    const send = (...kinds: string[]) => () => runGuardedMutation(env.DB, { ...again, rootConditions: kinds.map((kind) => ({ kind })) } as never);
    await refused(send("actor_reads_draft", "actor_leads_scope", "document_publishable"), failed("document_publishable"));
    // Who may not publish is told so first, whatever there is to publish.
    await role("directorA", "staff");
    await setColumns("document", DOC, { owner_user_id: "directorA" });
    await refused(send("document_publishable", "actor_leads_scope", "actor_reads_draft"), failed("actor_leads_scope"));
  });
});

describe("requests", () => {
  const edit = (actorId: string, id: string, changes: object) =>
    update(actorId, "intake_item", id, changes, {
      rootConditions: [{ kind: "target_project_open" }, { kind: "target_project_led" }, { kind: "intake_editable" }, { kind: "actor_edits_intake" }, { kind: "actor_reads_intake" }]
        .filter((condition) => "project_id" in changes || !condition.kind.startsWith("target")) as GuardedRootCondition[],
    });

  it("are edited by who captured them, without a project or in one they see, but never moved by them", async () => {
    await addRow("intake_item", { id: "mine", project_id: "projectA", captured_by_user_id: "staffA" });
    const title = { title: "Changed", title_normalized: "changed" };
    expect(await edit("author", "none_byAuthor", title)).toMatchObject({ ok: true });
    expect(await edit("staffA", "mine", title)).toMatchObject({ ok: true });
    const before = await snapshot();
    for (const extra of [{ project_id: "projectA" }, { project_id: null }, { client_id: "acme" }, { client_id: null }]) {
      // Refused before the stale version is looked at.
      expect(await edit("staffA", "mine", { ...title, ...extra })).toEqual(failed("actor_edits_intake"));
    }
    expect(await snapshot()).toEqual(before);
  });

  it("are not moved to a closed project: a hidden one as a hidden one, a led one as closed", async () => {
    await setColumns("project", "projectB", { lifecycle: "completed" });
    const before = await snapshot();
    expect(await edit("directorA", "none_byAuthor", { project_id: "projectB" })).toEqual(failed("target_project_led"));
    expect(await edit("directorA", "none_byAuthor", { project_id: "closedA" })).toEqual(failed("target_project_open"));
    expect(await snapshot()).toEqual(before);
  });

  it("are not accepted without a project, but are rejected", async () => {
    await setColumns("intake_item", "none_byAuthor", { status: "triage" });
    const decided = { decided_at: AT, decided_by_user_id: "directorA", state_version: 2 };
    const rights = [{ kind: "actor_reads_intake" }, { kind: "actor_leads_intake" }, { kind: "row_in_statuses", statuses: ["captured", "triage"] }] as const;
    const before = await snapshot();
    expect((await prepareGuardedCreate(env.DB, acceptCommand("directorA", { id: "none_byAuthor" })))).toEqual({ status: "resolved", result: inStep(1, "intake_has_project") });
    expect(await snapshot()).toEqual(before);
    expect(await update("directorA", "intake_item", "none_byAuthor", { status: "rejected", decision_reason: "No", ...decided }, { rootConditions: [...rights, { kind: "intake_project_open" }] })).toMatchObject({ ok: true });
  });
});

describe("run rights", () => {
  const pause = (actorId: string) =>
    update(actorId, "workflow_run", RUN, { status: "paused", paused_at: AT, state_version: 2 }, {
      children: [runEvent("run_paused", { reason: "Waiting" })],
      rootConditions: [{ kind: "actor_reads_scope" }, { kind: "actor_manages_run" }, { kind: "row_in_statuses", statuses: ["active"] }],
    });

  it("let the run owner pause, who is Staff, and not the person of the step", async () => {
    await refused(() => pause("staffA"), failed("actor_manages_run"));
    expect(await pause("both")).toMatchObject({ ok: true });
  });

  // Only `director` and `cto` can be listed (a CHECK of the table), so the owner is never a listed role.
  it.each([
    ["a listed Director of the scope", '["director"]', "directorA"],
    ["the owner, when others are listed", '["director"]', "owner"],
    ["the owner, when nobody is listed", "[]", "owner"],
  ])("let %s approve", async (_title, roles, approver) => {
    await setColumns("workflow_version_step", "text-2", { approver_roles_json: roles });
    await setColumns("workflow_run_step", STEP_1, { status: "completed", finished_at: AT, finished_by_user_id: "staffA" });
    await setColumns("workflow_run_step", STEP_2, { status: "in_review", submitted_at: AT, submitted_by_user_id: "ctoA" });
    const approve = (actorId: string) =>
      update(actorId, "workflow_run_step", STEP_2, { status: "completed", approved_by_user_id: actorId, finished_at: AT, finished_by_user_id: actorId, state_version: 2 }, {
        rootConditions: [{ kind: "actor_reads_scope" }, { kind: "actor_decides_step" }, { kind: "row_in_statuses", statuses: ["in_review"] }],
      });
    // A Director who reads the project as its accountable owner, but is in none of its teams.
    await refused(() => approve("accountable"), failed("actor_decides_step"));
    await refused(() => approve("ctoA"), failed("actor_decides_step"));
    expect(await approve(approver)).toMatchObject({ ok: true });
  });
});
