import type { WorkflowRunDetail } from "@dotteam/shared/contracts/workflow-runs";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RUN_EVIDENCE_LIMIT_MESSAGE, RUN_FILE_NOT_LINKABLE_MESSAGE } from "../../src/lib/workflows/run-commands";
import { RUN_CHECK_UNKNOWN_MESSAGE } from "../../src/lib/workflows/run-step-commands";
import { expectApiError } from "../helpers/api-envelope";
import { writeTogether } from "../helpers/conversation-race";
import type { CoordinationApiFixture } from "../helpers/coordination-fixture";
import { readRows } from "../helpers/db-process-rows";
import { sendFileRequest } from "../helpers/files-fixtures";
import {
  DELIVERY,
  comparable,
  draftStep,
  publishedTemplate,
  refusedAfter,
  rowsWritten,
  runSql,
  setupWorkflowFixture,
  writesNothing,
} from "../helpers/workflow-fixture";
import {
  ONE_COMMAND,
  act,
  currentStep,
  done,
  eventsOf,
  ran,
  requestOf,
  resetRunRows,
  runOf,
  sendRequest,
  start,
  stepRowsOf,
  upload,
  type RunCommandName,
} from "../helpers/workflow-run-fixture";

// TASK-140 (AC-10, Register C): the ticks and the proof of the current step,
// and what they decide about finishing it.

const messages = [expect.any(String)] as string[];
let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(resetRunRows);

const ITEMS = [{ key: "a", label: "First" }, { key: "b", label: "Second" }, { key: "c", label: "Third" }];
const running = async (step: Parameters<typeof draftStep>[1] = {}): Promise<WorkflowRunDetail> =>
  start(people.deliveryStaff, await publishedTemplate(people.owner, DELIVERY, `Steps ${crypto.randomUUID()}`, [draftStep("one", step), draftStep("two")]), DELIVERY);
const send = (run: WorkflowRunDetail, name: RunCommandName, body: object = {}, member = people.deliveryStaff, DB?: D1Database) => {
  const request = requestOf(name, run);
  return sendRequest(member, { ...request, body: { ...request.body, ...body } }, { DB });
};
const refused = async (response: Response, reason: string) => expectApiError(response, 422, "TRANSITION_REJECTED", { reason });
const ticksOf = (run: WorkflowRunDetail) => currentStep(run).checks.map(({ itemKey, checkedBy }) => [itemKey, checkedBy.id]).sort();

describe("ticks", () => {
  it("are replaced as a whole, and one that stays keeps its person", async () => {
    let run = await running({ checklist: ITEMS });
    const { deliveryDirector, deliveryStaff } = people;
    let written = await rowsWritten(async () => {
      run = await act(deliveryStaff, run, "check", { checkedItemKeys: ["b", "a"] });
    });
    expect(written).toEqual({ ...ONE_COMMAND, workflow_run_step: 0, workflow_run_step_check: 2, audit_event: 2, outbox_event: 2 });
    written = await rowsWritten(async () => {
      run = await act(deliveryDirector, run, "check", { checkedItemKeys: ["c", "b"] });
    });
    expect(written).toMatchObject({ workflow_run_event: 1, workflow_run_step_check: 0 });
    expect(ticksOf(run)).toEqual([["b", deliveryStaff.userId], ["c", deliveryDirector.userId]]);
    run = await act(deliveryStaff, run, "check", { checkedItemKeys: [] });
    expect(ticksOf(run)).toEqual([]);
    expect(run.version).toBe(4);
    // Ticks begin no new state, so an open alert of the step stays open.
    expect((await stepRowsOf(run.id))[0]).toMatchObject({ version: 4, state_version: 1 });
  });

  it("write nothing when the list is the same, and only with the current version", async () => {
    let run = await running({ checklist: ITEMS });
    run = await act(people.deliveryStaff, run, "check", { checkedItemKeys: ["a", "b"] });
    await writesNothing(async () => {
      expect(await done(await send(run, "check", { checkedItemKeys: ["b", "a"] }))).toEqual({ ok: true, run, version: 2, mutationId: null });
      await expectApiError(await send(run, "check", { checkedItemKeys: ["a", "b"], expectedVersion: 1 }), 409, "VERSION_CONFLICT");
      await expectApiError(await send(run, "check", { checkedItemKeys: ["a", "b"] }, people.dualStaff), 403, "FORBIDDEN");
    });
  });

  it("refuse an unknown item and a repeated one", async () => {
    const run = await running({ checklist: ITEMS });
    await writesNothing(async () => {
      for (const checkedItemKeys of [["a", "z"], ["z"]]) {
        await expectApiError(await send(run, "check", { checkedItemKeys }), 422, "VALIDATION_FAILED", { fieldErrors: { checkedItemKeys: [RUN_CHECK_UNKNOWN_MESSAGE] } });
      }
      await expectApiError(await send(run, "check", { checkedItemKeys: ["a", "a"] }), 422, "VALIDATION_FAILED", { fieldErrors: { checkedItemKeys: messages } });
      // The version comes before the item.
      await expectApiError(await send(run, "check", { checkedItemKeys: ["z"], expectedVersion: 7 }), 409, "VERSION_CONFLICT");
    });
  });

  it("of two people at once leave the list of one", async () => {
    const run = await running({ checklist: ITEMS });
    const databases = writeTogether(2);
    const lists = [["a"], ["b", "c"]];
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all(databases.map(({ DB }, index) => send(run, "check", { checkedItemKeys: lists[index] }, people.deliveryStaff, DB)));
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = answers.findIndex(({ status }) => status === 200);
    expect(ticksOf(await runOf(people.owner, run.id)).map(([key]) => key)).toEqual(lists[winner]);
    expect(written).toMatchObject({ workflow_run_event: 1, mutation_receipt: 1, audit_event: 2 });
  });
});

describe("proof", () => {
  it("is a link or the sender's own live upload, hidden, absent and deleted files alike", async () => {
    let run = await running();
    const { deliveryDirector, deliveryStaff } = people;
    const [mine, theirs, deleted] = [await upload(deliveryStaff), await upload(deliveryDirector), await upload(deliveryStaff)];
    expect((await sendFileRequest("DELETE", `/api/v1/files/${deleted.fileId}`, deliveryStaff.cookie)).ok).toBe(true);
    const file = (fileRevisionId: string) => ({ kind: "file_revision", fileRevisionId, url: undefined });
    await writesNothing(async () => {
      const texts = new Set<string>();
      for (const id of [theirs.revisionId, deleted.revisionId, mine.fileId, "absent", "\u{1f600}".repeat(128)]) {
        const answer = await send(run, "addEvidence", file(id));
        texts.add(comparable(await expectApiError(answer, 422, "VALIDATION_FAILED", { fieldErrors: { fileRevisionId: [RUN_FILE_NOT_LINKABLE_MESSAGE] } })));
      }
      expect(texts.size).toBe(1);
      for (const url of ["ftp://example.test/x", "javascript:alert(1)", "no link"]) {
        await expectApiError(await send(run, "addEvidence", { url }), 422, "VALIDATION_FAILED", { fieldErrors: { url: messages } });
      }
      await expectApiError(await send(run, "addEvidence", { label: "x".repeat(201) }), 422, "VALIDATION_FAILED", { fieldErrors: { label: messages } });
      await expectApiError(await send(run, "addEvidence", { kind: "photo" }), 422, "VALIDATION_FAILED", { fieldErrors: { kind: messages } });
    });
    const written = await rowsWritten(async () => {
      run = await act(deliveryStaff, run, "addEvidence", file(mine.revisionId));
    });
    expect(written).toEqual({ ...ONE_COMMAND, workflow_run_step: 0, workflow_step_evidence: 1, audit_event: 2, outbox_event: 2 });
    run = await act(deliveryDirector, run, "addEvidence", { label: undefined });
    expect(currentStep(run).evidence).toMatchObject([
      { kind: "file_revision", label: "Private label", file: { fileId: mine.fileId, revisionId: mine.revisionId, revisionNumber: 1 } },
      { kind: "external_url", label: "", url: "https://example.test/private-proof", addedBy: { id: deliveryDirector.userId } },
    ]);
  });

  it("does not take a file that is deleted between check and write", async () => {
    const run = await running();
    const { fileId, revisionId } = await upload(people.deliveryStaff);
    const answer = await refusedAfter(
      () => sendFileRequest("DELETE", `/api/v1/files/${fileId}`, people.deliveryStaff.cookie),
      (DB) => send(run, "addEvidence", { kind: "file_revision", fileRevisionId: revisionId, url: undefined }, people.deliveryStaff, DB),
    );
    await expectApiError(answer, 422, "VALIDATION_FAILED", { fieldErrors: { fileRevisionId: [RUN_FILE_NOT_LINKABLE_MESSAGE] } });
  });

  it("is twenty at most, and a withdrawn one makes room", async () => {
    let run = await running();
    const step = currentStep(run);
    await env.DB.batch(
      Array.from({ length: 19 }, (_, index) =>
        env.DB
          .prepare("INSERT INTO workflow_step_evidence (id, run_step_id, attempt, kind, url, added_by_user_id) VALUES (?, ?, 1, 'external_url', 'https://example.test/x', ?)")
          .bind(`proof-${index}`, step.id, people.owner.userId),
      ),
    );
    run = await act(people.deliveryStaff, run, "addEvidence");
    await writesNothing(async () =>
      expectApiError(await send(run, "addEvidence"), 422, "VALIDATION_FAILED", { fieldErrors: { kind: [RUN_EVIDENCE_LIMIT_MESSAGE] } }),
    );
    run = await act(people.deliveryStaff, run, "withdrawEvidence");
    run = await act(people.deliveryStaff, run, "addEvidence");
    expect(currentStep(run).evidence).toHaveLength(21);
  });

  it("stays readable once withdrawn, and withdrawing it twice writes nothing more", async () => {
    let run = await act(people.deliveryStaff, await running(), "addEvidence");
    const proof = currentStep(run).evidence[0];
    const written = await rowsWritten(async () => {
      run = await act(people.deliveryDirector, run, "withdrawEvidence");
    });
    expect(written).toEqual({ ...ONE_COMMAND, workflow_step_evidence: 0, audit_event: 2, outbox_event: 2 });
    expect(currentStep(run).evidence).toEqual([{ ...proof, withdrawnAt: expect.any(String) as string }]);
    expect((await stepRowsOf(run.id))[0]).toMatchObject({ state_version: 1 });
    expect(await readRows("SELECT withdrawn_by_user_id AS who FROM workflow_step_evidence")).toEqual([{ who: people.deliveryDirector.userId }]);
    expect((await eventsOf(people.deliveryStaff, run.id)).items[0]).toMatchObject({ kind: "step_evidence_withdrawn", step: { id: currentStep(run).id } });
    run = await runOf(people.deliveryStaff, run.id);
    await writesNothing(async () => {
      expect(await done(await send(run, "withdrawEvidence"))).toEqual({ ok: true, run, version: 3, mutationId: null });
      await expectApiError(await send(run, "withdrawEvidence", { expectedVersion: 2 }), 409, "VERSION_CONFLICT");
    });
  });

  it("of an earlier attempt neither counts nor can be withdrawn", async () => {
    let run = await act(people.deliveryStaff, await running({ evidenceRule: "external_url", checklist: ITEMS }), "addEvidence");
    run = await act(people.deliveryStaff, run, "check");
    await runSql("UPDATE workflow_run_step SET attempt = 2 WHERE id = ?", currentStep(run).id);
    run = await runOf(people.deliveryStaff, run.id);
    expect(currentStep(run)).toMatchObject({ attempt: 2, evidence: [{ attempt: 1 }], checks: [{ attempt: 1 }, { attempt: 1 }, { attempt: 1 }] });
    expect(currentStep(run).allowedActions.complete.reason).toBe("STEP_PROOF_MISSING");
    await writesNothing(async () => {
      await refused(await send(run, "withdrawEvidence"), "STEP_NOT_CURRENT");
      await refused(await send(run, "complete"), "STEP_PROOF_MISSING");
    });
    run = await act(people.deliveryStaff, run, "check", { checkedItemKeys: ["a"] });
    expect(currentStep(run).checks).toHaveLength(4);
    run = await act(people.deliveryStaff, run, "check", { checkedItemKeys: [] });
    expect(currentStep(run).checks.map(({ attempt }) => attempt)).toEqual([1, 1, 1]);
  });
});

describe("finishing", () => {
  const LINK = {};
  const FILE = "file";
  // The rule, whether the step has a checklist, what is there, and the refusal or none.
  const CASES = [
    ["none", false, [], null],
    ["none", true, [], "STEP_CHECKLIST_OPEN"],
    ["none", true, ["ticks"], null],
    ["checklist", true, [LINK], "STEP_CHECKLIST_OPEN"],
    ["checklist", true, ["ticks"], null],
    ["external_url", false, [], "STEP_PROOF_MISSING"],
    ["external_url", false, [FILE], "STEP_PROOF_MISSING"],
    ["external_url", false, [LINK, "withdrawn"], "STEP_PROOF_MISSING"],
    ["external_url", true, [LINK], "STEP_CHECKLIST_OPEN"],
    ["external_url", true, ["ticks"], "STEP_PROOF_MISSING"],
    ["external_url", true, [LINK, "ticks"], null],
    ["file", false, [LINK], "STEP_PROOF_MISSING"],
    ["file", false, [FILE], null],
    ["any", false, [], "STEP_PROOF_MISSING"],
    ["any", false, [LINK], null],
    ["any", false, [FILE], null],
    ["any", true, [], "STEP_PROOF_MISSING"],
    ["any", true, ["some ticks"], "STEP_PROOF_MISSING"],
    ["any", true, ["ticks"], null],
    ["any", true, [LINK], "STEP_CHECKLIST_OPEN"],
  ] as const;
  it.each(CASES)("with the rule %s, a checklist: %s and %j answers %s", async (evidenceRule, listed, given, reason) => {
    for (const [action, approverRoles] of [["complete", []], ["submit", ["director"]]] as const) {
      let run = await running({ evidenceRule, checklist: listed ? ITEMS : [], approverRoles: [...approverRoles] });
      for (const thing of given) {
        if (thing === "ticks") run = await act(people.deliveryStaff, run, "check");
        else if (thing === "some ticks") run = await act(people.deliveryStaff, run, "check", { checkedItemKeys: ["a", "b"] });
        else if (thing === "withdrawn") run = await act(people.deliveryStaff, run, "withdrawEvidence");
        else if (thing === "file") run = await act(people.deliveryStaff, run, "addEvidence", { kind: "file_revision", fileRevisionId: (await upload(people.deliveryStaff)).revisionId, url: undefined });
        else run = await act(people.deliveryStaff, run, "addEvidence");
      }
      expect(currentStep(run).allowedActions[action]).toEqual({ allowed: reason === null, reason });
      if (reason === null) {
        expect((await ran(await send(run, action))).steps[0]?.status).toBe(action === "complete" ? "completed" : "in_review");
      } else {
        await writesNothing(async () => refused(await send(run, action), reason));
      }
    }
  });

  it.each([
    ["the proof is withdrawn", "UPDATE workflow_step_evidence SET status = 'withdrawn', withdrawn_at = created_at, withdrawn_by_user_id = added_by_user_id", "STEP_PROOF_MISSING"],
    ["a tick goes", "DELETE FROM workflow_run_step_check WHERE item_key = 'b'", "STEP_CHECKLIST_OPEN"],
  ])("writes nothing when %s between check and write", async (_, change, reason) => {
    for (const [action, approverRoles] of [["complete", []], ["submit", ["director"]]] as const) {
      let run = await act(people.deliveryStaff, await running({ evidenceRule: "external_url", checklist: ITEMS, approverRoles: [...approverRoles] }), "addEvidence");
      run = await act(people.deliveryStaff, run, "check");
      await refused(await refusedAfter(() => runSql(change), (DB) => send(run, action, {}, people.deliveryStaff, DB)), reason);
    }
  });

  it("and withdrawing its proof at once leaves one of both", async () => {
    const run = await act(people.deliveryStaff, await running({ evidenceRule: "external_url" }), "addEvidence");
    const databases = writeTogether(2);
    const answers = await Promise.all((["complete", "withdrawEvidence"] as const).map((name, index) => send(run, name, {}, people.deliveryStaff, databases[index]?.DB)));
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const [step] = (await runOf(people.owner, run.id)).steps;
    const completed = answers[0]?.status === 200;
    expect([step?.status, step?.evidence[0]?.withdrawnAt === null]).toEqual(completed ? ["completed", true] : ["active", false]);
    expect((await eventsOf(people.owner, run.id)).items).toHaveLength(3);
  });
});
