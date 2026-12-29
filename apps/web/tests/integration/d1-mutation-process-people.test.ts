import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { GuardedResourceTable } from "../../src/db/guarded-columns";
import {
  PROCESS_ACCESS_CONDITION_KINDS, PROCESS_CONDITION_TARGETS, PROCESS_RIGHT_CONDITION_KINDS, type ProcessConditionKind,
} from "../../src/db/guarded-process-conditions";
import type { GuardedRootCondition } from "../../src/db/guarded-root-conditions";
import { prepareGuardedCreate, prepareGuardedMutation } from "../../src/lib/guarded-mutation";
import {
  AT, FILE, RUN, STEP_1, STEP_2, TASK_A, addRow, createCommand, failed, harmless, newRow, seedProcessGuardFixture, setColumns, updateCommand,
} from "../helpers/db-mutation-process-fixture";
import type { Row } from "../helpers/db-process-rows";
import { PEOPLE, type Person, type ScopeName } from "../helpers/scope-fixture";

// TASK-136 (`KP-R1`): for each record exactly who passes a condition about the
// person who acts, out of everybody in the fixture. The lists are written down
// from the rules, so a simpler rule (only the owner, only who captured it, any
// leader, anything published) names at least one person too many or too few.

const EVERYONE: readonly Person[] = PEOPLE.filter((person) => person !== "suspended" && person !== "removed");
const LEADERS: readonly Person[] = ["owner", "directorA", "ctoA", "directorB", "ctoB", "accountable"];
const LEAD_A: readonly Person[] = ["owner", "directorA", "ctoA"];
const LEAD_B: readonly Person[] = ["owner", "directorB", "ctoB"];
const TEAM_A: readonly Person[] = [...LEAD_A, "staffA", "both"];
const TEAM_B: readonly Person[] = [...LEAD_B, "staffB", "both"];
/** Project A is also read by its accountable owner, who is in none of its teams. */
const READ_A: readonly Person[] = [...TEAM_A, "accountable"];
const EITHER_TEAM: readonly Person[] = [...TEAM_A, "directorB", "ctoB", "staffB"];
const LEAD_SHARED: readonly Person[] = [...LEAD_A, "directorB", "ctoB"];
const NOBODY: readonly Person[] = [];

type Write = { table: GuardedResourceTable; id: string; changes?: Row } | { table: GuardedResourceTable; values: Row };
interface Entry { kind: ProcessConditionKind; title: string; write: Write; who: readonly Person[]; fields?: object; arrange?: () => Promise<unknown> }
const entries: Entry[] = [];
const targetOf = (write: Write) => `${"values" in write ? "create" : "update"} ${write.table}`;
const only = (kind: ProcessConditionKind, title: string, who: readonly Person[], write: Write, arrange?: Entry["arrange"], fields?: object) =>
  entries.push({ kind, title, who, write, arrange, fields });
const on = (table: GuardedResourceTable, id: string, changes?: Row): Write => ({ table, id, changes });
const make = (table: GuardedResourceTable, scope: ScopeName | null, values: Row = {}): Write => ({ table, values: newRow(table, scope, values) });
const runOf = (scope: ScopeName, values: Row = {}) => make("workflow_run", scope, { workflow_id: "organization_published", pinned_version: 1, ...values });
const RUN_ROWS = [["workflow_run", RUN], ["workflow_run_step", STEP_1], ["workflow_step_evidence", "proof-1"]] as const;

// Step 4: who reads -------------------------------------------------------------

for (const [scope, who] of [["projectA", READ_A], ["projectB", TEAM_B], ["sharedAB", EITHER_TEAM], ["teamA", TEAM_A], ["teamB", TEAM_B], ["organization", EVERYONE]] as const) {
  only("actor_reads_scope", `a new document in ${scope}`, who, make("document", scope));
  only("actor_reads_scope", `a new run in ${scope}`, who, runOf(scope));
  only("actor_reads_scope", `the run of ${scope}`, who, on("workflow_run", scope));
  only("workflow_usable_in_scope", `an organization template in ${scope}`, who, runOf(scope));
}
only("actor_reads_scope", "a new template of team A", TEAM_A, make("workflow", "teamA"));
only("actor_reads_scope", "a new template of the organization", EVERYONE, make("workflow", "organization"));
only("actor_reads_scope", "a new request", EVERYONE, make("intake_item", null));
only("actor_reads_scope", "a new request in project A", READ_A, make("intake_item", null, { project_id: "projectA" }));
for (const [table, id] of [["workflow_run_step", STEP_1], ["workflow_step_evidence", "proof-1"], ["scope_change", "change"], ["project", "projectA"]] as const) {
  only("actor_reads_scope", `${table} of project A`, READ_A, on(table, id));
}

const DRAFT_READERS: readonly Person[] = [...LEADERS, "author"];
for (const [id, readers, draftReaders] of [
  ["projectA_draft", READ_A, READ_A],
  ["projectB_published", TEAM_B, TEAM_B],
  ["teamA_draft", TEAM_A, TEAM_A],
  ["teamB_published", TEAM_B, TEAM_B],
  ["organization_draft", DRAFT_READERS, DRAFT_READERS],
  ["organization_published", EVERYONE, DRAFT_READERS],
  ["organization_newerDraft", EVERYONE, DRAFT_READERS],
] as const) {
  only("actor_reads_document", id, readers, on("document", id));
  only("actor_reads_draft", id, draftReaders, on("document", id));
  only("actor_edits_document", id, draftReaders, on("document", id));
}
for (const [id, who] of [["teamA_draft", LEAD_A], ["teamA_published", TEAM_A], ["organization_draft", LEADERS], ["organization_published", EVERYONE]] as const) {
  only("actor_reads_workflow", id, who, on("workflow", id));
}
for (const [id, who] of [
  ["triage", [...READ_A, "author"]], ["projectB_byDirectorA", [...TEAM_B, "directorA"]], ["none_byAuthor", [...LEADERS, "author"]], ["none_bySuspended", LEADERS],
] as [string, Person[]][]) {
  only("actor_reads_intake", id, who, on("intake_item", id));
}
only("saved_view_owned", "a view of staffA", ["staffA"], on("saved_view", "view"));

const teamTemplate = () => addRow("workflow_version", { workflow_id: "teamA_published", version: 1, change_note: null });
for (const [scope, who] of [["projectA", TEAM_A], ["sharedAB", TEAM_A], ["teamA", TEAM_A], ["projectB", NOBODY], ["teamB", NOBODY], ["organization", NOBODY]] as const) {
  only("workflow_usable_in_scope", `a team A template in ${scope}`, who, runOf(scope, { workflow_id: "teamA_published" }), teamTemplate);
}

// Step 5: who may ----------------------------------------------------------------

for (const [scope, who] of [["projectA", LEAD_A], ["sharedAB", LEAD_SHARED], ["teamA", LEAD_A], ["teamB", LEAD_B], ["organization", LEADERS]] as const) {
  only("actor_leads_scope", `a new document in ${scope}`, who, make("document", scope));
  only("actor_leads_scope", `a new run in ${scope}`, who, runOf(scope));
  only("actor_leads_scope", `the run of ${scope}`, who, on("workflow_run", scope));
}
only("actor_leads_scope", "a new template of team A", LEAD_A, make("workflow", "teamA"));
only("actor_leads_scope", "a new template of the organization", LEADERS, make("workflow", "organization"));
only("actor_leads_scope", "a new scope change", LEAD_A, make("scope_change", "projectA", { intake_item_id: "triage" }));
for (const [table, id, who] of [
  ["document", "projectA_draft", LEAD_A], ["document", "teamB_published", LEAD_B], ["document", "organization_published", LEADERS],
  ["workflow", "teamA_published", LEAD_A], ["workflow", "organization_published", LEADERS],
  ["workflow_run_step", STEP_1, LEAD_A], ["scope_change", "change", LEAD_A], ["project", "projectA", LEAD_A], ["project", "projectB", LEAD_B],
] as const) {
  only("actor_leads_scope", `${table} ${id}`, who, on(table, id));
}
for (const [id, who] of [["triage", LEAD_A], ["projectB_byDirectorA", LEAD_B], ["none_byAuthor", LEADERS]] as const) {
  only("actor_leads_intake", id, who, on("intake_item", id));
}
for (const write of [
  make("client", null), make("client_contact", null, { client_id: "acme" }), make("intake_item", null, { client_id: "acme" }), on("client", "acme"), on("client_contact", "contact"),
]) {
  only("actor_is_leader", targetOf(write), LEADERS, write);
}

only("actor_edits_intake", "of project A, captured by somebody who does not see it", LEAD_A, on("intake_item", "triage"));
only("actor_edits_intake", "of project B, captured by a Director who does not see it", LEAD_B, on("intake_item", "projectB_byDirectorA"));
only("actor_edits_intake", "without a project", [...LEADERS, "author"], on("intake_item", "none_byAuthor"));
only("actor_edits_intake", "without a project, moved to one", LEADERS, on("intake_item", "none_byAuthor", { project_id: "projectA" }));
only("actor_edits_intake", "without a project, with a client", LEADERS, on("intake_item", "none_byAuthor", { client_id: "acme" }));
const mine = () => addRow("intake_item", { id: "mine", project_id: "projectA", captured_by_user_id: "staffA" });
only("actor_edits_intake", "of project A, captured by its reader", [...LEAD_A, "staffA"], on("intake_item", "mine"), mine);
only("actor_edits_intake", "of project A, captured by its reader, with its own project", LEAD_A, on("intake_item", "mine", { project_id: "projectA" }), mine);

for (const [table, id] of RUN_ROWS) {
  only("actor_works_on_run", `${table} of project A`, [...LEAD_A, "both", "staffA"], on(table, id));
  only("actor_manages_run", `${table} of project A`, [...LEAD_A, "both"], on(table, id));
}
// `author` owns these runs (`scope-fixture.ts`) and leads neither scope.
for (const [id, who] of [["sharedAB", [...LEAD_SHARED, "author"]], ["organization", [...LEADERS, "author"]]] as [string, Person[]][]) {
  only("actor_works_on_run", `the run of ${id}, without steps`, who, on("workflow_run", id));
  only("actor_manages_run", `the run of ${id}`, who, on("workflow_run", id));
}

/** The approvers of the second step, who submitted it and whose step it is. */
const approval = (roles: string, submitted: Person, assignee: Person = "ctoA") => async () => {
  await setColumns("workflow_version_step", "text-2", { approver_roles_json: roles });
  await setColumns("workflow_run_step", STEP_2, { submitted_at: AT, submitted_by_user_id: submitted, assignee_user_id: assignee });
};
const step2 = on("workflow_run_step", STEP_2);
for (const [roles, submitted, who] of [
  ['["director"]', "ctoA", ["owner", "directorA"]],
  ['["cto"]', "staffA", ["owner", "ctoA"]],
  ['["director","cto"]', "staffA", ["owner", "directorA", "ctoA"]],
  ['["director","cto"]', "directorA", ["owner", "ctoA"]],
  ['["director","cto"]', "owner", ["owner", "directorA", "ctoA"]],
  ["[]", "staffA", ["owner"]],
] as [string, Person, Person[]][]) {
  only("actor_decides_step", `${roles}, submitted by ${submitted}`, who, step2, approval(roles, submitted));
}
for (const [roles, assignee, who] of [
  ["[]", "ctoA", LEAD_A],
  ['["director"]', "ctoA", ["owner", "directorA"]],
  ['["director","cto"]', "directorA", ["owner", "ctoA"]],
  ['["director","cto"]', "owner", ["owner", "directorA", "ctoA"]],
] as [string, Person, readonly Person[]][]) {
  only("actor_skips_step", `${roles}, the step of ${assignee}`, who, step2, approval(roles, "staffA", assignee));
}
const teamBTemplate = (latest_version: number) => async () => {
  await addRow("workflow", { id: "teamB", scope_type: "team", team_id: "b", latest_version, published_draft_revision: latest_version === 0 ? null : 1 });
  await addRow("workflow_version", { workflow_id: "teamB", version: 1, change_note: null });
  await setColumns("workflow_run", "sharedAB", { workflow_id: "teamB" });
};
only("actor_moves_run", "a template of the organization", LEAD_A, on("workflow_run", RUN));
only("actor_moves_run", "a template of team B in a project of both teams", LEAD_B, on("workflow_run", "sharedAB"), teamBTemplate(1));

// Later steps that also look at the person ------------------------------------------

only("intake_editable", "in triage", LEAD_A, on("intake_item", "triage"));
only("document_task_present", "a link to a task of project A", READ_A, on("document", "projectA_draft"), () => addRow("document_task", { document_id: "projectA_draft", task_id: TASK_A }), { taskId: TASK_A });
only("target_project_led", "project A", LEAD_A, on("intake_item", "none_byAuthor", { project_id: "projectA" }));
only("task_linkable", "a task of project A", READ_A, on("document", "projectA_draft"), undefined, { taskId: TASK_A });
only("documents_linkable", "a document of project A", READ_A, on("workflow", "organization_published"), undefined, { documentIds: ["organization_published", "projectA_draft"] });
only("documents_linkable", "a draft of the organization", DRAFT_READERS, make("workflow", "organization"), undefined, { documentIds: ["organization_draft"] });
only("file_revision_linkable", "an upload of staffA", ["staffA"], on("document", "projectA_draft"), undefined, { fileRevisionId: FILE });

beforeEach(seedProcessGuardFixture);

describe("who passes a condition", () => {
  it("is written down for every access and right condition, on every table that takes it", () => {
    const missing = [...PROCESS_ACCESS_CONDITION_KINDS, ...PROCESS_RIGHT_CONDITION_KINDS].flatMap((kind) => {
      const { create = [], update = [] } = PROCESS_CONDITION_TARGETS[kind];
      const written = new Set(entries.filter((entry) => entry.kind === kind).map(({ write }) => targetOf(write)));
      return [...create.map((table) => `create ${table}`), ...update.map((table) => `update ${table}`)].filter((target) => !written.has(target)).map((target) => `${kind}: ${target}`);
    });
    expect(missing).toEqual([]);
  });

  it.each(entries.map((entry) => ({ ...entry, name: `${entry.kind}, ${entry.title}` })))("$name", async ({ kind, write, who, fields, arrange }) => {
    await arrange?.();
    const rootConditions = [{ kind, ...fields } as GuardedRootCondition];
    const passed: Person[] = [];
    // The check before the write renders the SQL of the write, so nothing has to be written to ask everybody.
    for (const person of PEOPLE) {
      const prepared =
        "values" in write
          ? await prepareGuardedCreate(env.DB, createCommand(person, write.table, write.values, { rootConditions }))
          : await prepareGuardedMutation(env.DB, updateCommand(person, write.table, write.id, write.changes ?? harmless(write.table, person), { rootConditions }));
      if (prepared.status === "ready") {
        passed.push(person);
      } else if (!EVERYONE.includes(person)) {
        expect(prepared.result).toEqual({ ok: false, code: "FORBIDDEN" });
      } else {
        expect(prepared.result).toEqual(kind === "document_task_present" ? { ok: false, code: "NOT_FOUND" } : failed(kind));
      }
    }
    expect(passed.sort()).toEqual([...who].sort());
  });
});
