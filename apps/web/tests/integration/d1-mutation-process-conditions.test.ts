import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { GuardedResourceTable } from "../../src/db/guarded-columns";
import {
  buildGuardedCreateBatch,
  buildGuardedMutationBatch,
  executeGuardedMutationBatch,
  type GuardedCreateBatchInput,
  type GuardedMutationBatchInput,
} from "../../src/db/guarded-mutation-batch";
import { PROCESS_ABSENT_CONDITION_KINDS, PROCESS_CONDITION_KINDS, PROCESS_CONDITION_TARGETS, type ProcessConditionKind } from "../../src/db/guarded-process-conditions";
import type { GuardedRootCondition } from "../../src/db/guarded-root-conditions";
import { runGuardedCreate, runGuardedMutation } from "../../src/lib/guarded-mutation";
import {
  AT,
  CHECKLIST,
  FILE,
  RUN,
  STEP_1,
  STEP_2,
  TASK_A,
  TASK_B,
  addRow,
  createCommand,
  failed,
  fileStatements,
  harmless,
  newRow,
  run,
  seedProcessGuardFixture,
  setColumns,
  snapshot,
  taskStatement,
  updateCommand,
} from "../helpers/db-mutation-process-fixture";
import type { Row } from "../helpers/db-process-rows";
import type { Person, ScopeName } from "../helpers/scope-fixture";

// TASK-136: every condition of Register B, alone on a write that is otherwise
// valid. A passing case commits. A failing one is refused by the command and
// also by the write itself, sent without the pre-check, and changes no row of
// any table; so the condition stands in the SQL of the write and not only in
// the answer.

type Arrange = () => Promise<unknown>;
type Write = { table: GuardedResourceTable; id: string; changes?: Row } | { table: GuardedResourceTable; values: Row };
interface Case {
  kind: ProcessConditionKind;
  title: string;
  holds: boolean;
  actor: Person;
  write: Write;
  fields?: object;
  arrange?: Arrange;
}
type Rest = [title: string, actor: Person, write: Write, fields?: object | null, arrange?: Arrange];

const cases: Case[] = [];
const add = (holds: boolean) => (kind: ProcessConditionKind, ...[title, actor, write, fields, arrange]: Rest) =>
  cases.push({ kind, title, holds, actor, write, fields: fields ?? undefined, arrange });
const yes = add(true);
const no = add(false);
const on = (table: GuardedResourceTable, id: string, changes?: Row): Write => ({ table, id, changes });
const make = (table: GuardedResourceTable, scope: ScopeName | null, values: Row = {}): Write => ({ table, values: newRow(table, scope, values) });
const all = (...steps: Arrange[]): Arrange => async () => {
  for (const step of steps) await step();
};
const setting = (table: string, id: string, values: Row): Arrange => () => setColumns(table, id, values);
const adding = (...args: Parameters<typeof addRow>): Arrange => () => addRow(...args);

const runOf = (scope: ScopeName, values: Row = {}) =>
  make("workflow_run", scope, { workflow_id: "organization_published", pinned_version: 1, ...values });
const change = (values: Row = {}) => make("scope_change", "projectA", { intake_item_id: "triage", ...values });
const doc = (id: string, changes?: Row) => on("document", id, changes);
const request = (id: string, changes?: Row) => on("intake_item", id, changes);

// Step 4 ---------------------------------------------------------------------

yes("actor_reads_scope", "a document in a project they see", "staffA", make("document", "projectA"));
no("actor_reads_scope", "a document in a hidden project", "author", make("document", "projectA"));
yes("actor_reads_scope", "a document of their team", "staffA", make("document", "teamA"));
no("actor_reads_scope", "a document of another team", "staffA", make("document", "teamB"));
yes("actor_reads_scope", "a run for everybody", "author", runOf("organization"));
no("actor_reads_scope", "a run in a hidden project", "staffB", runOf("projectA"));
no("actor_reads_scope", "a scope for a suspended person", "suspended", runOf("projectA"));
yes("actor_reads_scope", "a request without a project", "author", make("intake_item", null));
no("actor_reads_scope", "a request in a hidden project", "staffA", make("intake_item", null, { project_id: "projectB" }));
for (const [table, id] of [["workflow_run", RUN], ["workflow_run_step", STEP_1], ["workflow_step_evidence", "proof-1"], ["project", "projectA"], ["scope_change", "change"]] as const) {
  yes("actor_reads_scope", `${table} of a visible project`, "both", on(table, id));
  no("actor_reads_scope", `${table} of a hidden project`, "staffB", on(table, id));
}
yes("actor_reads_scope", "a template of their team", "staffA", make("workflow", "teamA"));
no("actor_reads_scope", "a template of another team", "staffA", make("workflow", "teamB"));
yes("actor_reads_document", "a published one of the organization", "staffB", doc("organization_published"));
no("actor_reads_document", "a draft of the organization", "staffB", doc("organization_draft"));
yes("actor_reads_document", "a draft of the organization, a leader", "directorB", doc("organization_draft"));
no("actor_reads_document", "a published one of another team", "staffB", doc("projectA_draft"), null, setting("document", "projectA_draft", { published_version: 1, published_revision: 1 }));
yes("actor_reads_draft", "the document owner", "author", doc("organization_published"));
no("actor_reads_draft", "a reader of the published text", "staffB", doc("organization_published"));
yes("actor_reads_draft", "a leader of the organization", "directorB", doc("organization_published"));
yes("actor_reads_draft", "a reader of its project", "staffA", doc("projectA_draft"));
yes("actor_reads_workflow", "a published template", "author", on("workflow", "organization_published"));
no("actor_reads_workflow", "a draft, without leading its team", "staffA", on("workflow", "teamA_draft"));
yes("actor_reads_workflow", "a draft, a leader of its team", "directorA", on("workflow", "teamA_draft"));
no("actor_reads_workflow", "a published template of another team", "staffB", on("workflow", "teamA_published"));
yes("actor_reads_intake", "who captured it", "author", request("triage"));
no("actor_reads_intake", "a stranger", "staffB", request("triage"));
yes("actor_reads_intake", "a reader of its project", "staffA", request("triage"));
yes("actor_reads_intake", "a leader, without a project", "directorB", request("none_byAuthor"));
yes("saved_view_owned", "their own", "staffA", on("saved_view", "view"));
no("saved_view_owned", "of another person, also for the owner", "owner", on("saved_view", "view"));

const teamVersion = adding("workflow_version", { workflow_id: "teamA_published", version: 1, change_note: null });
yes("workflow_usable_in_scope", "an organization template in a project", "staffA", runOf("projectA"));
yes("workflow_usable_in_scope", "a team template in a project of the team", "staffA", runOf("projectA", { workflow_id: "teamA_published" }), null, teamVersion);
yes("workflow_usable_in_scope", "a team template in its team", "staffA", runOf("teamA", { workflow_id: "teamA_published" }), null, teamVersion);
no("workflow_usable_in_scope", "a team template in another project", "owner", runOf("projectB", { workflow_id: "teamA_published" }), null, teamVersion);
no("workflow_usable_in_scope", "a hidden scope", "staffA", runOf("projectB"));
no("workflow_usable_in_scope", "a team template they do not read, in a project they see", "staffB", runOf("sharedAB", { workflow_id: "teamA_published" }), null, teamVersion);
no("workflow_usable_in_scope", "a team template for the organization", "owner", runOf("organization", { workflow_id: "teamA_published" }), null, teamVersion);
no("workflow_usable_in_scope", "a team template in another team", "owner", runOf("teamB", { workflow_id: "teamA_published" }), null, teamVersion);
no("workflow_usable_in_scope", "an unpublished template", "owner", runOf("projectA", { workflow_id: "organization_draft" }));
no("workflow_usable_in_scope", "an archived template", "owner", runOf("projectA", { workflow_id: "organization_archived" }), null,
  adding("workflow_version", { workflow_id: "organization_archived", version: 1, change_note: null }));
no("workflow_usable_in_scope", "an absent template", "owner", runOf("projectA", { workflow_id: "absent" }));

// Step 5 ---------------------------------------------------------------------

yes("actor_leads_scope", "a new document of the organization", "directorB", make("document", "organization"));
no("actor_leads_scope", "a new document of the organization, Staff", "author", make("document", "organization"));
yes("actor_leads_scope", "a new template of their team", "ctoA", make("workflow", "teamA"));
no("actor_leads_scope", "a new template of another team", "directorB", make("workflow", "teamA"));
yes("actor_leads_scope", "a new run", "directorA", runOf("projectA"));
no("actor_leads_scope", "a new run, an accountable owner outside the teams", "accountable", runOf("projectA"));
yes("actor_leads_scope", "a new scope change", "directorA", change());
for (const [table, id] of [["document", "projectA_draft"], ["workflow", "teamA_published"], ["workflow_run", RUN], ["workflow_run_step", STEP_1], ["scope_change", "change"], ["project", "projectA"]] as const) {
  yes("actor_leads_scope", table, "directorA", on(table, id));
  no("actor_leads_scope", `${table}, an accountable owner outside the teams`, "accountable", on(table, id));
}
no("actor_leads_scope", "a new scope change, an accountable owner outside the teams", "accountable", change());
yes("actor_leads_intake", "without a project any leader", "directorB", request("none_byAuthor"));
no("actor_leads_intake", "who captured it", "author", request("none_byAuthor"));
no("actor_leads_intake", "a leader of another project", "directorB", request("triage"));
yes("actor_leads_intake", "a leader of its project", "directorA", request("triage"));
yes("actor_is_leader", "a new client", "directorB", make("client", null));
no("actor_is_leader", "a new client, Staff", "author", make("client", null));
yes("actor_is_leader", "a new request that names a client", "directorB", make("intake_item", null, { client_id: "acme" }));
no("actor_is_leader", "a new request that names a client, Staff", "author", make("intake_item", null, { client_id: "acme" }));
yes("actor_is_leader", "a new contact", "ctoB", make("client_contact", null, { client_id: "acme" }));
no("actor_is_leader", "a new contact, Staff", "staffA", make("client_contact", null, { client_id: "acme" }));
yes("actor_is_leader", "a client, the owner", "owner", on("client", "acme"));
no("actor_is_leader", "a client, a suspended Director", "suspended", on("client", "acme"));
no("actor_is_leader", "a client, Staff", "staffA", on("client", "acme"));
yes("actor_is_leader", "a contact", "directorB", on("client_contact", "contact"));
no("actor_is_leader", "a contact, Staff", "staffA", on("client_contact", "contact"));
yes("actor_edits_document", "a scope reader", "staffA", doc("projectA_draft"));
yes("actor_edits_document", "the document owner", "author", doc("organization_published"));
no("actor_edits_document", "a reader of the published text", "staffB", doc("organization_published"));
yes("actor_edits_document", "a leader of the organization", "directorB", doc("organization_published"));
no("actor_edits_document", "of a hidden project", "staffB", doc("projectA_draft"));

const captured = (row: Row = {}) => adding("intake_item", { id: "mine", captured_by_user_id: "staffA", ...row });
yes("actor_edits_intake", "a leader of its project", "directorA", request("triage"));
yes("actor_edits_intake", "a leader who sends a project", "directorB", request("none_byAuthor", { project_id: "projectB" }));
yes("actor_edits_intake", "who captured it, without a project", "author", request("none_byAuthor"));
yes("actor_edits_intake", "who captured it, in a project they see", "staffA", request("mine"), null, captured({ project_id: "projectA" }));
no("actor_edits_intake", "who captured it, in a hidden project", "author", request("projectA_byAuthor"));
no("actor_edits_intake", "a reader who did not capture it", "staffA", request("triage"));
no("actor_edits_intake", "a leader of another project", "directorB", request("triage"));
no("actor_edits_intake", "who captured it, with a project", "staffA", request("mine", { project_id: "projectA" }), null, captured());
no("actor_edits_intake", "who captured it, with an unchanged project", "staffA", request("mine", { project_id: "projectA" }), null, captured({ project_id: "projectA" }));
no("actor_edits_intake", "who captured it, with an empty client", "staffA", request("mine", { client_id: null }), null, captured());

yes("actor_works_on_run", "the person of the current step", "staffA", on("workflow_run", RUN));
yes("actor_works_on_run", "the person of a step in review", "staffA", on("workflow_run_step", STEP_1), null, setting("workflow_run_step", STEP_1, { status: "in_review" }));
yes("actor_works_on_run", "on a proof", "staffA", on("workflow_step_evidence", "proof-1"));
yes("actor_works_on_run", "the run owner", "both", on("workflow_run_step", STEP_1));
yes("actor_works_on_run", "a scope leader", "directorA", on("workflow_run_step", STEP_1));
no("actor_works_on_run", "the person of a pending step", "staffB", on("workflow_run_step", STEP_1), null, setting("workflow_run_step", STEP_2, { assignee_user_id: "staffB" }));
no("actor_works_on_run", "the person of a completed step", "staffA", on("workflow_run", RUN), null,
  setting("workflow_run_step", STEP_1, { status: "completed", finished_at: AT, finished_by_user_id: "staffA" }));
no("actor_works_on_run", "a person of another run", "staffA", on("workflow_run", "sharedAB"));
no("actor_works_on_run", "on a proof, an accountable owner outside the teams", "accountable", on("workflow_step_evidence", "proof-1"));
yes("actor_manages_run", "the run owner, Staff", "both", on("workflow_run", RUN));
yes("actor_manages_run", "a scope leader", "ctoA", on("workflow_run_step", STEP_1));
yes("actor_manages_run", "on a proof", "both", on("workflow_step_evidence", "proof-1"));
no("actor_manages_run", "the person of the current step", "staffA", on("workflow_run", RUN));
no("actor_manages_run", "a leader of another scope", "directorB", on("workflow_run", RUN));
no("actor_manages_run", "on their own step", "staffA", on("workflow_run_step", STEP_1));
no("actor_manages_run", "on their own proof", "staffA", on("workflow_step_evidence", "proof-1"));

const step2 = on("workflow_run_step", STEP_2);
const submittedBy = (userId: string) => setting("workflow_run_step", STEP_2, { submitted_at: AT, submitted_by_user_id: userId });
yes("actor_decides_step", "a listed leader of the scope", "directorA", step2, null, submittedBy("ctoA"));
yes("actor_decides_step", "the owner, who is not listed", "owner", step2, null, submittedBy("ctoA"));
yes("actor_decides_step", "the owner on their own work", "owner", step2, null, submittedBy("owner"));
yes("actor_decides_step", "the owner, when nobody is listed", "owner", on("workflow_run_step", STEP_1));
no("actor_decides_step", "a leader who is not listed", "ctoA", step2, null, submittedBy("staffA"));
no("actor_decides_step", "a listed role outside the scope", "directorB", step2, null, submittedBy("ctoA"));
no("actor_decides_step", "who submitted it", "directorA", step2, null, submittedBy("directorA"));
no("actor_decides_step", "a listed leader who is suspended", "suspended", step2, null, submittedBy("ctoA"));

const assigned = (userId: string) => setting("workflow_run_step", STEP_2, { assignee_user_id: userId });
yes("actor_skips_step", "a leader, on a step without approval", "ctoA", on("workflow_run_step", STEP_1));
no("actor_skips_step", "the run owner, on a step without approval", "both", on("workflow_run_step", STEP_1));
yes("actor_skips_step", "a listed leader", "directorA", step2);
no("actor_skips_step", "a leader who is not listed", "ctoA", step2, null, assigned("staffA"));
no("actor_skips_step", "a listed leader on their own step", "directorA", step2, null, assigned("directorA"));
no("actor_skips_step", "a listed role outside the scope", "directorB", step2);
yes("actor_skips_step", "the owner on their own step", "owner", step2, null, assigned("owner"));

const teamBRun = all(
  adding("workflow", { id: "teamB_published", scope_type: "team", team_id: "b", latest_version: 1, published_draft_revision: 1 }),
  adding("workflow_version", { workflow_id: "teamB_published", version: 1, change_note: null }),
  setting("workflow_run", "sharedAB", { workflow_id: "teamB_published" }),
);
yes("actor_moves_run", "a leader who reads the template", "directorB", on("workflow_run", "sharedAB"), null, teamBRun);
no("actor_moves_run", "a leader who does not read the template", "directorA", on("workflow_run", "sharedAB"), null, teamBRun);
no("actor_moves_run", "the run owner", "both", on("workflow_run", RUN));

// After the receipt: a row that is gone ----------------------------------------

const removed = { status: "removed", role_title: "", email: "", phone: "", name: "Removed contact" };
yes("row_present", "a contact", "directorA", on("client_contact", "contact"));
no("row_present", "a removed contact", "directorA", on("client_contact", "contact"), null, setting("client_contact", "contact", removed));
yes("row_present", "the client of a new contact", "directorA", make("client_contact", null, { client_id: "acme" }));
no("row_present", "an absent client of a new contact", "directorA", make("client_contact", null, { client_id: "absent" }));
no("row_present", "a deleted view", "staffA", on("saved_view", "view"), null, setting("saved_view", "view", { status: "deleted" }));
yes("row_present", "a view", "staffA", on("saved_view", "view"));
const linked = (id: string) => adding("document_task", { document_id: "projectA_draft", task_id: id });
yes("document_task_present", "a stored link", "staffA", doc("projectA_draft"), { taskId: TASK_A }, linked(TASK_A));
no("document_task_present", "no link", "staffA", doc("projectA_draft"), { taskId: TASK_A });
no("document_task_present", "a link of another document", "staffA", doc("teamA_draft"), { taskId: TASK_A }, linked(TASK_A));
no("document_task_present", "a link to a hidden task", "staffA", doc("projectA_draft"), { taskId: TASK_B }, linked(TASK_B));
const attached = adding("document_attachment", { id: "attached", document_id: "projectA_draft", file_revision_id: FILE });
yes("document_attachment_present", "a stored file", "staffA", doc("projectA_draft"), { attachmentId: "attached" }, attached);
no("document_attachment_present", "a file of another document", "staffA", doc("teamA_draft"), { attachmentId: "attached" }, attached);
no("document_attachment_present", "no such file", "staffA", doc("projectA_draft"), { attachmentId: "absent" }, attached);

// Step 7: conflict -------------------------------------------------------------

yes("document_base_revision_matches", "the newest", "author", doc("organization_newerDraft"), { baseRevision: 2 });
no("document_base_revision_matches", "an older one", "author", doc("organization_newerDraft"), { baseRevision: 1 });
const newerTemplate = setting("workflow", "organization_published", { latest_version: 2 });
yes("workflow_version_is_latest", "a new run", "staffA", runOf("projectA"));
no("workflow_version_is_latest", "a new run of an older version", "staffA", runOf("projectA"), null, newerTemplate);
yes("workflow_version_is_latest", "a move", "directorA", on("workflow_run", RUN, { pinned_version: 1 }));
no("workflow_version_is_latest", "a move to an older version", "directorA", on("workflow_run", RUN, { pinned_version: 1 }), null, newerTemplate);

// Step 7: state ----------------------------------------------------------------

yes("scope_open", "a new document in an open project", "staffA", make("document", "projectA"));
no("scope_open", "a new document in a closed project", "owner", make("document", "closedA"));
yes("scope_open", "a team", "staffA", doc("teamA_draft"));
yes("scope_open", "the organization", "author", doc("organization_draft"));
no("scope_open", "a new run in a closed project", "owner", runOf("closedA"));
yes("scope_open", "a new run in an open project", "owner", runOf("projectA"));
yes("scope_open", "a run in an open project", "both", on("workflow_run", RUN));
for (const [lifecycle, row] of [["completed", { lifecycle: "completed" }], ["canceled", { lifecycle: "canceled" }], ["archived", { archived_at: AT, archived_by_user_id: "owner" }]] as const) {
  no("scope_open", `a run in a project that is ${lifecycle}`, "both", on("workflow_run", RUN), null, setting("project", "projectA", row));
}
for (const [table, id] of [["workflow_run_step", STEP_1], ["workflow_step_evidence", "proof-1"], ["scope_change", "change"], ["project", "projectA"], ["document", "projectA_draft"]] as const) {
  yes("scope_open", `${table} of an open project`, "directorA", on(table, id));
  no("scope_open", `${table} of a closed project`, "directorA", on(table, id), null, setting("project", "projectA", { lifecycle: "completed" }));
}
no("scope_open", "a new scope change in a closed project", "directorA", change(), null, setting("project", "projectA", { lifecycle: "canceled" }));
yes("scope_open", "a new scope change in an open project", "directorA", change());
yes("intake_has_project", "with a project", "directorA", request("triage"));
no("intake_has_project", "without a project", "directorA", request("none_byAuthor"));
yes("intake_project_open", "a new request without a project", "author", make("intake_item", null));
yes("intake_project_open", "a new request in an open project", "staffA", make("intake_item", null, { project_id: "projectA" }));
no("intake_project_open", "a new request in a closed project", "staffA", make("intake_item", null, { project_id: "closedA" }));
yes("intake_project_open", "a request without a project", "author", request("none_byAuthor"));
yes("intake_project_open", "a request in an open project", "directorA", request("triage"));
no("intake_project_open", "a request in a closed project", "owner", request("closedA_byAuthor"));
for (const [table, id, has, other] of [
  ["workflow_run", RUN, "active", "paused"],
  ["workflow_run_step", STEP_1, "active", "pending"],
  ["workflow_step_evidence", "proof-1", "active", "withdrawn"],
  ["intake_item", "triage", "triage", "captured"],
  ["scope_change", "change", "proposed", "approved"],
  ["client", "acme", "active", "archived"],
] as const) {
  yes("row_in_statuses", `${table}, one of two`, "directorA", on(table, id), { statuses: [other, has] });
  no("row_in_statuses", `${table}, another one`, "directorA", on(table, id), { statuses: [other] });
}
yes("intake_editable", "captured", "author", request("none_byAuthor"));
yes("intake_editable", "in triage, for its leader", "directorA", request("triage"));
no("intake_editable", "in triage, for who captured it", "author", request("triage"));
no("intake_editable", "decided", "directorA", request("out"));
yes("intake_project_free", "without a scope change", "directorA", request("triage"));
no("intake_project_free", "with a rejected scope change", "directorA", request("out"), null,
  setting("scope_change", "change", { status: "rejected", decided_at: AT, decided_by_user_id: "owner", decided_reason: "No" }));
const paused = setting("workflow_run", RUN, { status: "paused", paused_at: AT });
for (const [table, id] of [["workflow_run", RUN], ["workflow_run_step", STEP_1], ["workflow_step_evidence", "proof-1"]] as const) {
  yes("run_accepts_work", table, "staffA", on(table, id));
  no("run_accepts_work", `${table} of a paused run`, "staffA", on(table, id), null, paused);
  no("run_accepts_work", `${table} with the step in review`, "staffA", on(table, id), null, setting("workflow_run_step", STEP_1, { status: "in_review" }));
}
no("run_accepts_work", "a pending step", "directorA", step2);
no("run_accepts_work", "a proof of an earlier attempt", "staffA", on("workflow_step_evidence", "proof-1"), null, setting("workflow_run_step", STEP_1, { attempt: 2 }));
for (const [table, open, archived] of [["document", "organization_published", "organization_archived"], ["workflow", "organization_published", "organization_archived"], ["client", "acme", "old"]] as const) {
  yes("not_archived", table, "owner", on(table, open));
  no("not_archived", `${table}, archived`, "owner", on(table, archived));
  yes("is_archived", table, "owner", on(table, archived));
  no("is_archived", `${table}, open`, "owner", on(table, open));
}
yes("not_archived", "the client of a contact", "directorA", on("client_contact", "contact"));
no("not_archived", "the archived client of a contact", "directorA", on("client_contact", "contact-old"));
yes("not_archived", "the client of a new contact", "directorA", make("client_contact", null, { client_id: "acme" }));
no("not_archived", "the archived client of a new contact", "directorA", make("client_contact", null, { client_id: "old" }));
yes("document_publishable", "a first revision", "author", doc("organization_draft"));
yes("document_publishable", "a newer revision", "author", doc("organization_newerDraft"));
no("document_publishable", "the published revision", "author", doc("organization_published"));
no("document_publishable", "a revision of white space, as JavaScript trims it", "author", doc("organization_newerDraft"), null, () =>
  run("UPDATE document_revision SET body_markdown = ? WHERE document_id = 'organization_newerDraft' AND revision = 2",
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"));
yes("document_publishable", "a blank older revision", "author", doc("organization_newerDraft"), null, () =>
  run("UPDATE document_revision SET body_markdown = '' WHERE document_id = 'organization_newerDraft' AND revision = 1"));
yes("workflow_publishable", "a first draft", "directorA", on("workflow", "teamA_draft"));
yes("workflow_publishable", "a newer draft", "owner", on("workflow", "organization_published"), null, setting("workflow", "organization_published", { draft_revision: 2 }));
no("workflow_publishable", "the published draft", "owner", on("workflow", "organization_published"));

/** `count` open documents in team A, which starts with one open and one archived document. */
const teamDocuments = (wanted: number): Arrange => () =>
  run(
    `INSERT INTO document (id, scope_type, team_id, title, title_normalized, owner_user_id, current_revision, created_by_user_id)
     WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     SELECT 'many-' || i, 'team', 'a', 'Many', 'many', 'author', 1, 'author' FROM n`, wanted);
yes("below_document_limit", "the 500th", "staffA", make("document", "teamA"), null, teamDocuments(499));
no("below_document_limit", "the 501st", "staffA", make("document", "teamA"), null, teamDocuments(500));
yes("below_document_limit", "a full other scope", "staffA", make("document", "projectA"), null, teamDocuments(500));
yes("below_document_limit", "unarchiving the 500th", "directorA", doc("teamA_archived"), null, teamDocuments(499));
no("below_document_limit", "unarchiving the 501st", "directorA", doc("teamA_archived"), null, teamDocuments(500));
yes("below_document_limit", "a document that already counts", "staffA", doc("teamA_draft"), null, teamDocuments(500));
const child = (row: Row = {}) => adding("document", { id: "child", scope_type: "team", team_id: "a", parent_document_id: "teamA_draft", ...row });
const archivedPair = { archived_at: AT, archived_by_user_id: "owner" };
yes("no_open_child_documents", "without a child", "directorA", doc("teamA_draft"));
yes("no_open_child_documents", "with an archived child", "directorA", doc("teamA_draft"), null, child(archivedPair));
no("no_open_child_documents", "with an open child", "directorA", doc("teamA_draft"), null, child());

const step1 = on("workflow_run_step", STEP_1);
const rule = (evidence_rule: string, checklist_json = CHECKLIST) => setting("workflow_version_step", "text-1", { evidence_rule, checklist_json });
const noProof: Arrange = () => run("DELETE FROM workflow_step_evidence");
const tick = (...keys: string[]): Arrange => all(...keys.map((item_key) => adding("workflow_run_step_check", { run_step_id: STEP_1, item_key })));
const fileProof = adding("workflow_step_evidence", { id: "proof-file", run_step_id: STEP_1, kind: "file_revision", url: null, file_revision_id: FILE });
yes("step_evidence_present", "rule none", "staffA", step1, null, all(rule("none"), noProof));
yes("step_evidence_present", "rule any, a proof", "staffA", step1);
no("step_evidence_present", "rule any, nothing", "staffA", step1, null, noProof);
no("step_evidence_present", "rule any, one of two ticks", "staffA", step1, null, all(noProof, tick("read")));
yes("step_evidence_present", "rule any, a full checklist without a proof", "staffA", step1, null, all(noProof, tick("read", "sign")));
no("step_evidence_present", "rule any, an empty checklist", "staffA", step1, null, all(rule("any", "[]"), noProof));
yes("step_evidence_present", "rule file, a file", "staffA", step1, null, all(rule("file"), fileProof));
no("step_evidence_present", "rule file, a link", "staffA", step1, null, rule("file"));
yes("step_evidence_present", "rule external_url, a link", "staffA", step1, null, rule("external_url"));
no("step_evidence_present", "rule external_url, a file", "staffA", step1, null, all(rule("external_url"), noProof, fileProof));
yes("step_evidence_present", "rule checklist, a list", "staffA", step1, null, all(rule("checklist"), noProof));
no("step_evidence_present", "rule checklist, no list", "staffA", step1, null, rule("checklist", "[]"));
no("step_evidence_present", "a withdrawn proof", "staffA", step1, null, setting("workflow_step_evidence", "proof-1", { status: "withdrawn", withdrawn_at: AT, withdrawn_by_user_id: "staffA" }));
no("step_evidence_present", "a proof of an earlier attempt", "staffA", step1, null, setting("workflow_run_step", STEP_1, { attempt: 2 }));
yes("step_checklist_closed", "every tick", "staffA", step1, null, tick("read", "sign"));
yes("step_checklist_closed", "no list", "staffA", step1, null, rule("any", "[]"));
no("step_checklist_closed", "one of two ticks", "staffA", step1, null, tick("sign"));
no("step_checklist_closed", "ticks of an earlier attempt", "staffA", step1, null, all(tick("read", "sign"), setting("workflow_run_step", STEP_1, { attempt: 2 })));

const retainer = setting("project", "projectA", { reporting_mode: "retainer" });
const secondPlan: Arrange = () => run("INSERT INTO project_baseline (id, project_id, baseline_version, reason, created_by_user_id) VALUES ('plan-2', 'projectA', 2, 'Synthetic', 'directorA')");
const planElsewhere: Arrange = () => run("INSERT INTO project_baseline (id, project_id, baseline_version, reason, created_by_user_id) VALUES ('plan-elsewhere', 'projectB', 7, 'Synthetic', 'owner')");
yes("scope_change_base_valid", "the present plan", "directorA", change({ base_baseline_version: 1 }));
no("scope_change_base_valid", "an older plan", "directorA", change({ base_baseline_version: 1 }), null, secondPlan);
yes("scope_change_base_valid", "the present plan, with a newer one in another project", "directorA", change({ base_baseline_version: 1 }), null, planElsewhere);
no("scope_change_base_valid", "no plan named", "directorA", change({ base_baseline_version: null }));
no("scope_change_base_valid", "a finite project without a plan", "directorA", change({ base_baseline_version: null }), null, all(() => run("DELETE FROM scope_change"), () => run("DELETE FROM project_baseline")));
yes("scope_change_base_valid", "a retainer without a plan", "directorA", change({ base_baseline_version: null }), null, retainer);
no("scope_change_base_valid", "a retainer with a plan", "directorA", change({ base_baseline_version: 1 }), null, retainer);
yes("scope_change_base_valid", "a stored one on the present plan", "directorA", on("scope_change", "change"));
no("scope_change_base_valid", "a stored one on an older plan", "directorA", on("scope_change", "change"), null, secondPlan);
yes("scope_change_base_valid", "a stored one, with a newer plan in another project", "directorA", on("scope_change", "change"), null, planElsewhere);

// Step 7: references and limits ------------------------------------------------

yes("scope_members_eligible", "readers of the scope", "directorA", runOf("projectA"), { userIds: ["staffA", "accountable", "owner"] });
no("scope_members_eligible", "one who does not read it", "directorA", runOf("projectA"), { userIds: ["staffA", "author"] });
no("scope_members_eligible", "a suspended person", "directorA", on("workflow_run", RUN), { userIds: ["suspended"] });
yes("scope_members_eligible", "another owner of a run", "directorA", on("workflow_run", RUN), { userIds: ["accountable"] });
no("scope_members_eligible", "an active person who does not see the run", "directorA", on("workflow_run", RUN), { userIds: ["staffB"] });
yes("scope_members_eligible", "a person of a step", "directorA", step1, { userIds: ["both"] });
no("scope_members_eligible", "an unknown person of a step", "directorA", step1, { userIds: ["absent"] });
no("scope_members_eligible", "an active person who does not see the step", "directorA", step1, { userIds: ["staffB"] });
yes("scope_members_eligible", "a document owner of the organization", "directorA", doc("organization_draft"), { userIds: ["staffB"] });
no("scope_members_eligible", "a document owner outside the team", "directorA", doc("teamA_draft"), { userIds: ["staffB"] });

/** A chain of team A documents below `teamA_draft`: `level-2` to `level-<depth>`. */
const chain = (depth: number, prefix = "level", top: string | null = "teamA_draft"): Arrange => async () => {
  for (let level = 2; level <= depth; level += 1) {
    await addRow("document", { id: `${prefix}-${level}`, scope_type: "team", team_id: "a", parent_document_id: level === 2 ? top : `${prefix}-${level - 1}` });
  }
};
const under = (parent: string | null, scope: ScopeName = "teamA") => make("document", scope, { parent_document_id: parent });
yes("document_place_valid", "the top level", "staffA", under(null));
yes("document_place_valid", "level 4", "staffA", under("level-3"), null, chain(3));
no("document_place_valid", "level 5", "staffA", under("level-4"), null, chain(4));
no("document_place_valid", "a parent of another scope", "staffA", under("projectA_draft"));
no("document_place_valid", "a parent of another team", "owner", under("teamB_published"));
no("document_place_valid", "a parent of another project", "owner", under("projectB_published", "projectA"));
no("document_place_valid", "an archived parent", "staffA", under("teamA_archived"));
no("document_place_valid", "an absent parent", "staffA", under("absent"));
const tree = all(chain(4), chain(4, "tree", null));
yes("document_place_valid", "a tree of height 3 below level 1", "directorA", doc("tree-2", { parent_document_id: "teamA_draft" }), null, tree);
no("document_place_valid", "a tree of height 3 below level 2", "directorA", doc("tree-2", { parent_document_id: "level-2" }), null, tree);
yes("document_place_valid", "a tree whose last level is archived below level 2", "directorA", doc("tree-2", { parent_document_id: "level-2" }), null, all(tree, setting("document", "tree-4", archivedPair)));
no("document_place_valid", "itself", "directorA", doc("teamA_draft", { parent_document_id: "teamA_draft" }));
no("document_place_valid", "its own child", "directorA", doc("teamA_draft", { parent_document_id: "level-2" }), null, chain(2));
no("document_place_valid", "its own grandchild", "directorA", doc("teamA_draft", { parent_document_id: "level-3" }), null, chain(3));
yes("document_place_valid", "the stored place", "directorA", doc("level-2"), null, chain(2));
no("document_place_valid", "a stored place whose parent was archived", "directorA", doc("level-2"), null, all(chain(2), setting("document", "teamA_draft", archivedPair)));
yes("document_place_valid", "the top level, out of an archived parent", "directorA", doc("level-2", { parent_document_id: null }), null, all(chain(2), setting("document", "teamA_draft", archivedPair)));

yes("target_project_led", "their project", "directorA", request("none_byAuthor", { project_id: "projectA" }));
yes("target_project_led", "no project", "directorA", request("triage", { project_id: null }));
no("target_project_led", "a hidden project", "directorA", request("none_byAuthor", { project_id: "projectB" }));
no("target_project_led", "a project they read but do not lead", "accountable", request("none_byAuthor", { project_id: "projectA" }));
no("target_project_led", "an absent project", "owner", request("none_byAuthor", { project_id: "absent" }));
yes("target_project_open", "an open project", "directorA", request("none_byAuthor", { project_id: "projectA" }));
yes("target_project_open", "no project", "directorA", request("triage", { project_id: null }));
no("target_project_open", "a closed project", "directorA", request("none_byAuthor", { project_id: "closedA" }));
for (const table of ["document", "workflow"] as const) {
  yes("publish_note_present", `${table}, version 1 without a note`, "owner", on(table, "organization_draft"), { hasNote: false });
  yes("publish_note_present", `${table}, version 2 with a note`, "owner", on(table, "organization_published"), { hasNote: true });
  no("publish_note_present", `${table}, version 2 without a note`, "owner", on(table, "organization_published"), { hasNote: false });
}
yes("client_name_free", "a new name", "directorA", make("client", null));
yes("client_name_free", "the name of an archived client", "directorA", make("client", null, { name: "Old", name_normalized: "old" }));
no("client_name_free", "a used name", "directorA", make("client", null, { name: "Acme", name_normalized: "acme" }));
yes("client_name_free", "its own name", "directorA", on("client", "acme", { name: "ACME", name_normalized: "acme" }));
no("client_name_free", "a rename to a used name", "directorA", on("client", "beta", { name: "Acme", name_normalized: "acme" }), null, adding("client", { id: "beta" }));
yes("client_name_free", "unarchiving", "directorA", on("client", "old", { status: "active" }));
no("client_name_free", "unarchiving a name that is used now", "directorA", on("client", "old", { status: "active" }), null, setting("client", "acme", { name_normalized: "old" }));
yes("documents_linkable", "documents they read", "staffA", on("workflow", "teamA_draft"), { documentIds: ["organization_published", "projectA_draft"] });
no("documents_linkable", "one they do not read", "staffA", on("workflow", "teamA_draft"), { documentIds: ["organization_published", "organization_draft"] });
no("documents_linkable", "an absent one, in a new template", "directorA", make("workflow", "teamA"), { documentIds: ["absent"] });
yes("documents_linkable", "documents they read, in a new template", "staffA", make("workflow", "teamA"), { documentIds: ["organization_published", "projectA_draft"] });
yes("task_linkable", "a visible task", "staffA", doc("projectA_draft"), { taskId: TASK_A });
no("task_linkable", "a hidden task", "staffA", doc("projectA_draft"), { taskId: TASK_B });
const accept = (task_id: string) => request("triage", { status: "in_scope", task_id, decided_at: AT, decided_by_user_id: "owner" });
yes("task_linkable", "a request, an assigned task", "owner", accept(TASK_A), { taskId: TASK_A });
no("task_linkable", "a request, an unassigned task", "owner", accept(TASK_A), { taskId: TASK_A }, setting("task", TASK_A, { assignee_user_id: null }));
no("task_linkable", "a request, a canceled task", "owner", accept(TASK_A), { taskId: TASK_A }, setting("task", TASK_A, { status: "canceled" }));
no("task_linkable", "a request, a task of another project", "owner", accept(TASK_B), { taskId: TASK_B });
yes("file_revision_linkable", "their own upload", "staffA", doc("projectA_draft"), { fileRevisionId: FILE });
no("file_revision_linkable", "the upload of another person", "directorA", doc("projectA_draft"), { fileRevisionId: FILE });
no("file_revision_linkable", "a deleted file", "staffA", step1, { fileRevisionId: FILE }, setting("file_object", `of-${FILE}`, { deleted_at: AT, deleted_by_user_id: "staffA" }));
yes("file_revision_linkable", "their own upload, on a step", "staffA", step1, { fileRevisionId: FILE });
no("file_revision_linkable", "the upload of another person, on a step", "directorA", step1, { fileRevisionId: FILE });
yes("client_linkable", "an active client", "directorA", request("none_byAuthor", { client_id: "acme" }));
yes("client_linkable", "no client", "directorA", on("project", "projectA", { client_id: null }));
no("client_linkable", "an archived client", "directorA", on("project", "projectA", { client_id: "old" }));
no("client_linkable", "an absent client, in a new request", "directorA", make("intake_item", null, { client_id: "absent" }));
yes("client_linkable", "an active client, in a new request", "directorA", make("intake_item", null, { client_id: "acme" }));
yes("client_linkable", "an active client of a project", "directorA", on("project", "projectA", { client_id: "acme" }));
no("client_linkable", "an archived client of a request", "directorA", request("none_byAuthor", { client_id: "old" }));

const numbers = (n: number) => Array.from({ length: n }, (_, index) => index + 1);
const many = (n: number, statements: (index: number) => D1PreparedStatement[]): Arrange => () => env.DB.batch(numbers(n).flatMap(statements));
const LISTS: Record<string, { write: Write; actor: Person; max: number; fill: (n: number) => Arrange; besides?: Arrange }> = {
  document_tasks: {
    write: doc("projectA_draft"), actor: "staffA", max: 50,
    fill: (n) => many(n, (i) => [
      taskStatement(`linked-${i}`, "projectA"),
      env.DB.prepare("INSERT INTO document_task (document_id, task_id, added_by_user_id) VALUES ('projectA_draft', ?, 'staffA')").bind(`linked-${i}`),
    ]),
    besides: adding("document_task", { document_id: "teamA_draft", task_id: TASK_A }),
  },
  document_attachments: {
    write: doc("projectA_draft"), actor: "staffA", max: 20,
    fill: (n) => many(n, (i) => [
      ...fileStatements(`upload-${i}`, "staffA"),
      env.DB.prepare("INSERT INTO document_attachment (id, document_id, file_revision_id, added_by_user_id) VALUES (?1, 'projectA_draft', ?1, 'staffA')").bind(`upload-${i}`),
    ]),
    besides: adding("document_attachment", { document_id: "teamA_draft", file_revision_id: FILE }),
  },
  step_evidence: {
    // One active proof is already there, and a withdrawn one and one of attempt 2 do not count.
    write: step1, actor: "staffA", max: 20,
    fill: (n) => many(n - 1, (i) => [
      env.DB.prepare("INSERT INTO workflow_step_evidence (id, run_step_id, attempt, kind, url, added_by_user_id) VALUES (?, ?, 1, 'external_url', 'https://example.test/', 'staffA')").bind(`more-${i}`, STEP_1),
    ]),
    besides: all(
      adding("workflow_step_evidence", { id: "gone", run_step_id: STEP_1, status: "withdrawn", withdrawn_at: AT, withdrawn_by_user_id: "staffA" }),
      adding("workflow_step_evidence", { id: "later", run_step_id: STEP_1, attempt: 2 }),
    ),
  },
  client_contacts: {
    write: make("client_contact", null, { client_id: "acme" }), actor: "directorA", max: 50,
    fill: (n) => many(n - 1, (i) => [env.DB.prepare("INSERT INTO client_contact (id, client_id, name) VALUES (?, 'acme', 'Synthetic')").bind(`more-${i}`)]),
    besides: adding("client_contact", { id: "gone", client_id: "acme", status: "removed", name: "Removed contact" }),
  },
  saved_views: {
    write: make("saved_view", null, { name: "Next", name_normalized: "next" }), actor: "staffA", max: 20,
    fill: (n) => many(n - 1, (i) => [
      env.DB.prepare("INSERT INTO saved_view (id, user_id, surface, name, name_normalized, filters_json) VALUES (?1, 'staffA', 'projects', ?1, ?1, '{}')").bind(`more-${i}`),
    ]),
    besides: all(
      adding("saved_view", { id: "gone", user_id: "staffA", name_normalized: "gone", status: "deleted" }),
      adding("saved_view", { id: "other-list", user_id: "staffA", surface: "requests" }),
      adding("saved_view", { id: "other-person", user_id: "staffB" }),
    ),
  },
};
for (const [list, { write, actor, max, fill, besides }] of Object.entries(LISTS)) {
  yes("below_limit", `${list}, one below`, actor, write, { list }, all(fill(max - 1), besides ?? (async () => undefined)));
  no("below_limit", `${list}, full`, actor, write, { list }, fill(max));
}

const ABSENT: readonly string[] = PROCESS_ABSENT_CONDITION_KINDS;

beforeEach(seedProcessGuardFixture);

describe("conditions of Register B", () => {
  it("has a passing and a failing case for every kind, on every table that takes it", () => {
    // A failing case of an inactive person only shows the check of the person, so it does not count.
    const shown = new Set(cases.filter((entry) => entry.holds || entry.actor !== "suspended").map(({ kind, holds, write }) => `${kind} ${"values" in write ? "create" : "update"} ${write.table} ${holds ? "holds" : "fails"}`));
    const untested = PROCESS_CONDITION_KINDS.flatMap((kind) => {
      const { create = [], update = [] } = PROCESS_CONDITION_TARGETS[kind];
      return [...create.map((table) => `create ${table}`), ...update.map((table) => `update ${table}`)]
        .flatMap((target) => [`${kind} ${target} holds`, `${kind} ${target} fails`])
        .filter((wanted) => !shown.has(wanted));
    });
    expect(untested).toEqual([]);
  });

  it.each(cases.map((entry) => ({ ...entry, name: `${entry.kind} ${entry.holds ? "holds" : "fails"}: ${entry.title}` })))("$name", async ({ kind, holds, actor, write, fields, arrange }) => {
    await arrange?.();
    const rootConditions = [{ kind, ...fields } as GuardedRootCondition];
    const creates = "values" in write;
    const run = () =>
      creates
        ? runGuardedCreate(env.DB, createCommand(actor, write.table, write.values, { rootConditions }))
        : runGuardedMutation(env.DB, updateCommand(actor, write.table, write.id, write.changes ?? harmless(write.table, actor), { rootConditions }));
    if (holds) {
      expect(await run()).toMatchObject({ ok: true, replayed: false });
      return;
    }
    const before = await snapshot();
    // An inactive actor is refused before every condition, so the write below is what shows the condition.
    const refusal = ABSENT.includes(kind) ? { ok: false, code: "NOT_FOUND" } : failed(kind);
    expect(await run()).toEqual(actor === "suspended" ? { ok: false, code: "FORBIDDEN" } : refusal);
    const identity = {
      mutationId: crypto.randomUUID(), actorId: actor, transport: "web", idempotencyKey: "direct", operation: "process.direct", payloadDigest: "0".repeat(64),
      auditPayloadJson: "{}", outboxPayloadJson: "{}", rootConditions, resourceTable: write.table,
    };
    const plan = creates
      ? buildGuardedCreateBatch(env.DB, { ...identity, resourceId: crypto.randomUUID(), values: write.values } as GuardedCreateBatchInput<GuardedResourceTable>)
      : buildGuardedMutationBatch(env.DB, { ...identity, resourceId: write.id, expectedVersion: 1, changes: write.changes ?? harmless(write.table, actor) } as GuardedMutationBatchInput);
    expect(await executeGuardedMutationBatch(env.DB, plan)).toEqual({ applied: false, reason: "guard_rejected" });
    expect(await snapshot()).toEqual(before);
  });
});
