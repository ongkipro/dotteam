# Tasks — dotteam

Updated: 2026-12-29

Keep this file under 50 KB with open work only, listed in execution order.
Finished contracts move to `docs/archive/TASKS-<date>.md` (see
`~/.config/ai/policies/planning-artifacts.md` → Hot files). Never renumber or
reuse a task ID once a task has started.

Every task has exactly one primary requirement from `docs/PRD.md` or
`docs/spec/05`, `07`, `12` (`FR-*`, `UI-*`, `AC-*`, `AC-CJ-*`, `AC-INT-*`;
DEC-001); other IDs are constraints. Declared risk is never below the
`diff-risk` floor of the task's paths (`wrangler`, `drizzle`, `.github/workflows`,
auth and money paths are R3). R3 tasks need a separate independent reviewer
agent before integration. Per `DEC-031`, contracts that `p1` authors inside
`docs/PRD.md`, `docs/spec/01`–`12` and accepted `DEC-*` are pre-accepted; a task
enters execution when its dependencies passed and `STATUS.md` shows
`State: READY`.

Run protocol (one task per worktree under `~/Projects/.worktrees/dotteam/`):

```bash
delivery-ledger --repo . start --task TASK-NNN --requirement <ID> --risk <R> \
  --job <job> --capability <skill> --worker <agent-id> \
  --model <model> --provider <provider> --reasoning-effort <effort> \
  --allow '<glob>' [--allow '<glob>' ...] [--protect '<glob>'] \
  [--require-check <name> ...]
delivery-ledger --repo . record --check <name> --command '<cmd>'   # required checks: status comes from the exit code
delivery-ledger --repo . check-boundary                           # exit 2 = REVIEW_REQUIRED (every R3 task)
delivery-ledger --repo . review-boundary --reviewer <id> --reviewer-model <m> \
  --reviewer-provider <p> --reviewer-reasoning <e>                 # separate reviewer agent, after its PASS
delivery-ledger --repo . finish --result PASS|FAIL|BLOCKED --detail "<summary>"
```

Bind every name in a task's **Regression Checks** with `--require-check`.
Parallel work follows `DEC-031`: up to 3 `worker` subagents implement tasks in
their own worktrees and return code-only patches; `p1` runs the ledger protocol
above on `main` one task at a time in dependency order and commits locally
after each `PASS` (zero `git push`).

Use `record --status` only for observations that are not bound with
`--require-check`.

`STATUS.md` and `BUILD-LOG.md` are updated before `start` or after `finish`,
not inside a bounded run, unless a task lists them in `Allowed Paths`.

## In progress

No task is in progress.

## Pending

**Batch 04 — Client Project Journey (closed locally, `TASK-109` `PASS` on `a57d933`).** Tranche A (`TASK-096`–`099`) is archived in [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md), Tranche B1 (`TASK-100`–`105`) in [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md), and Tranche B2 (`TASK-106`–`109`, `REPAIR-B04-SNAPSHOT`, `REPAIR-B04-VISUAL`) in [`docs/archive/TASKS-2026-12-26.md`](docs/archive/TASKS-2026-12-26.md). Evidence: [`docs/evidence/batch-04/summary.md`](docs/evidence/batch-04/summary.md).

Batch 03 is done and archived in [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) and [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md).

Verification shorthand, expanded literally by `p1` into one `delivery-ledger
record --check <name> --command '<cmd>'` per token: `int:<f>` → check
`<f>-tests`, `heavy-run --lock dotteam-env -- pnpm test --project integration
<f>`; `unit:<f>` → `<f>-unit`, `pnpm test --project unit <f>`; `e2e:<f>` →
`<f>-e2e`, `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright
test <f>`; `gate:<f>` → `<f>-ui-gate`, `heavy-run --lock dotteam-env -- node
apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/<f>`; `project-check` →
`heavy-run --lock dotteam-env -- project-check --full .`; `codemap-check` →
`codemap --root . --check`; `typecheck` → `pnpm typecheck`; `lint` → `pnpm
lint`; `cli:<f>` → `<f>-cli-tests`, `pnpm --dir packages/cli test <f>`. The UI gate is `ui-audit check --surface admin --contract
design/admin-contract.json` (including geometry) on each snapshot at its own
width, 390/1366/1536 px (`DEC-031` (7)). Each wave ends with `project-check`,
`codemap-check`, `delivery-ledger --repo . verify` and `ci-local`; integration
and browser suites never run together (A7).

**Batch 05 — Integrations closed `PASS` with `TASK-133` on 2026-12-27** ([summary](docs/evidence/batch-05/summary.md); contracts in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md)). The repairs `REPAIR-UI-LOWS`, `REPAIR-CHECKIN-ORDERS` and `REPAIR-BODY-LIMIT` closed `PASS` after it.

**Hybrid Messages (`DEC-033`, `DEC-034`, `DEC-036`–`DEC-039`) closed `PASS` with `TASK-121` on 2026-12-29** ([summary](docs/evidence/task-121/summary.md)). Decisions, shared rules (`HM-R*`) and registers stay in [`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md); the contracts are archived in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md), [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md) and [`docs/archive/TASKS-2026-12-29.md`](docs/archive/TASKS-2026-12-29.md). `TASK-117` (DMs) stays `DEFERRED`.

**Batch 06 — Knowledge and Process (`DEC-023`, `DEC-028`, `DEC-040`–`DEC-043`; in execution).** Decisions, shared rules (`KP-R*`), registers and all 42 contracts stay in [`docs/research/2026-12-27-batch-06-queue.md`](docs/research/2026-12-27-batch-06-queue.md). `p1` integrates one task at a time in dependency order.

**Batch 06, part 1 (wave K.1).**

### TASK-134: Domain rules for workflows and requests
- **Requirement:** AC-10 (constraints: AC-06, `DEC-020`, `DEC-023`, `DEC-028`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `full-stack-development`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/workflow/index.ts`, `packages/shared/src/triage/index.ts`, `apps/web/tests/helpers/domain-fixture.ts`, `apps/web/tests/unit/domain/workflow.test.ts`, `apps/web/tests/unit/domain/triage.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/**`, `apps/web/drizzle/**`, `packages/shared/src/contracts/**`
- **Canonical Contract Owners:** `domain.workflow`, `domain.triage`
- **Accepted Invariants:** Pure functions, no storage. Existing exports keep names and meaning. **Workflow:** run status `paused`; step fields `expected_output`, `checklist`, `due_in_days`; `workflowStepProofState` (`ready`, `missing_proof`, `open_checklist`: every tick is always required, and for the rule `any` a complete, non-empty checklist counts as proof); `canDecideWorkflowStep`, `canSkipWorkflowStep` and `canManageWorkflowRun` as in `KP-R1`; `complete` and `submit` as in Register C; `nextWorkflowStep` (first `pending` step by position); `resumeDueDate` (WIB calendar days). `planWorkflowMigration` takes a version newer than the pinned one, ignores rows that are already `superseded` and matches the others by key: every finished step keeps its status, text and proof, and takes the new position when the new version has its key; every open step becomes `superseded`; a new row, for each key without a finished step, starts at attempt 1 with the person of the old row of that key, otherwise the run owner; the fallback of `KP-R4` when a person cannot act, the run owner included; it returns the step that becomes current and refuses when nothing is left to do or more than 49 existing step rows would change, new rows not counted (Register C); a finished step whose position stays the same does not change. Only an `active` run is moved. **Triage:** state `rejected` and `rejectIntake` with a reason, from `captured` or `triage`; `rejectScopeChange` takes a reason and returns the request to `triage`; `base_baseline_version` may be `null` only for a retainer, where approval returns no baseline.
- **Depends On:** TASK-121, TASK-133
- **Done when:** (1) Migration is tested for a new first step, a removed finished and a removed skipped step (both keep status and reason), a key that comes back, 30 open steps to 30 new keys (accepted), 30 open steps while 29 finished ones of an older version come back at other positions (`MIGRATION_TOO_LARGE`), the same with 19 (49 changed rows, accepted), a run that is not `active` (refused), a changed order, a step waiting for approval, a second migration of the same run and "nothing left", each with the resulting position, attempt and person of every row (`unit:workflow`). (2) Deciding and skipping are tested for `owner`, Director, CTO and Staff as listed, not listed and submitting person, with a step that lists only `CTO` and was submitted by the only CTO, and for an approval step held by its own leader (`unit:workflow`). (3) Pausing for 3 WIB days across midnight UTC moves the due date by 3 days (`unit:workflow`). (4) Every allowed and refused change of a request and a scope change is tested for all four roles on a standard, a strategic and a retainer project; a stale base is refused (`unit:triage`). (5) The cases that existed before pass unchanged. (6) When neither the next person nor the run owner can act, the step becomes current, keeps its person and is marked (`unit:workflow`). (7) After a migration `nextWorkflowStep` returns the `pending` row, not a `superseded` one with a lower position (`unit:workflow`).
- **Verification:** `unit:workflow`, `unit:triage`, `typecheck`, `lint`
- **Regression Checks:** `workflow-unit`, `triage-unit`, `typecheck`, `lint`
- **Reopen Conditions:** A service or screen writes a second copy of one of these rules.
- **Rollback/Migration State:** No migration. Revert the commit; nothing uses the additions yet.
- **Non-Scope:** Contracts, tables, routes, branches, recurring runs.
- **Escalation Conditions:** An existing case must change its meaning: stop and report.

### TASK-195: Shared contracts for scopes, modules, documents and workflows
- **Requirement:** AC-INT-04 (constraints: AC-10, AC-14, `DEC-023`, `DEC-028`, `DEC-029`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `full-stack-development`, `openapi-spec`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/{resource-scope,modules,documents,workflows,workflow-runs}.ts`, `apps/web/tests/unit/process-contract*.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/**`, `apps/web/drizzle/**`, `packages/shared/src/contracts/integrations.ts`
- **Canonical Contract Owners:** `shared.resource-scope`, `shared.knowledge-contracts`, `shared.workflow-contracts`
- **Accepted Invariants:** One strict Zod request and response schema for each route of `modules.ts`, `resource-scopes.ts`, `documents.ts`, `workflows.ts` and `workflow-runs.ts` in Register D, with the limits of Register A as exported constants and the reasons of Register C as constants of their file, like `PLAN_REJECTION_REASONS`. Wire names are camelCase. `resourceScopeSchema` is a union on `scopeType` that cannot carry a foreign ID; `POST /workflows` and `GET /workflows` use a narrower one with team and organization only. A step of a draft carries `linkedDocument` as `{documentId}`, `null` or `"keep"`. A draft template may be incomplete; `workflowStepPublishSchema` is the strict form. Approver roles are `Director` and `CTO` only; the `owner` may always approve and is not listed. Every export starts with its own noun (`document`, `workflow`, `workflowRun`, `moduleRegistry`, `resourceScope`), because `scripts/generate-openapi.mjs` refuses two different values under one name. Files run in plain Node (no `enum`, no parameter properties). A shape with a default or a transform that is used in both directions gets two names. A linked document that the reader cannot open is `{state: "restricted"}` without ID or title. Proof links reuse `evidenceUrlSchema`.
- **Depends On:** TASK-134
- **Done when:** (1) For every request schema a valid sample passes and these fail: an unknown key, one character over each limit, a project scope with a team ID, an organization scope with any ID, a project scope on a workflow template, 31 steps, a repeated step key, a `checklist` rule without items in the strict form, a restore without a note, a `javascript:` and a `data:` proof link (`unit:process-contract`). (2) Answers for draft readers and other readers are two shapes, the second without `version` and without a time of the working row; a published-only answer with a draft field or a revision number fails (`unit:process-contract`). (3) The generator loads all files and the document stays unchanged (`openapi-check`).
- **Verification:** `unit:process-contract`, `unit:integrations-contract`, `openapi-check`, `typecheck`, `lint`
- **Regression Checks:** `process-contract-unit`, `integrations-contract-unit`, `openapi-check`, `typecheck`, `lint`
- **Reopen Conditions:** A lane needs a field, limit or reason that is not here: it reports the exact change to `p1`.
- **Rollback/Migration State:** Revert the commit; nothing uses the files yet.
- **Non-Scope:** OpenAPI rows (`TASK-137`), Inbox, search and Activity contracts, screens.
- **Escalation Conditions:** Two exports need the same name: rename the new one.

### TASK-196: Shared contracts for clients, requests, saved views and export
- **Requirement:** AC-INT-04 (constraints: AC-06, AC-14, `DEC-023`, `DEC-025`, `DEC-029`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `full-stack-development`, `openapi-spec`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/{clients,requests,saved-views,exports}.ts`, `apps/web/tests/unit/records-contract*.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/**`, `apps/web/drizzle/**`, `packages/shared/src/contracts/integrations.ts`
- **Canonical Contract Owners:** `shared.client-contracts`, `shared.request-contracts`, `shared.list-surfaces`
- **Accepted Invariants:** One strict schema per route of `clients.ts`, `requests.ts`, `saved-views.ts` and `exports.ts` in Register D; limits, reasons and naming rules as in `TASK-195` with the nouns `clientRecord`, `clientContact`, `intakeItem`, `scopeChange`, `savedView`, `export` (`clientJourney` is taken). `costImpactIdr` is a signed JSON integer without coercion (negative for a lower cost); the web form reads the digits with `parseRupiah()` and takes the sign from a choice (`TASK-215`). In answers it is `number` with `costVisible: true`, or `null` with `costVisible: false`. `addMilestones` and `excludeMilestoneIds` reuse the item schemas of `createBaselineRequestSchema`, with at most 20 added milestones; the reason has at most 500 characters (`MAX_AUDIT_REASON_LENGTH`). A request answer has three shapes: leader; Staff, without a client and with scope changes of the `costVisible: false` variant only; and `projectHidden: true` without project, task, client, scope change and `planImpact`. The client of the leader shape is optional, because it is left out while `clients` is off. A removal answers `{id, status}`. The client of a project has a name-only shape for Staff. `LIST_SURFACES` (`projects`, `requests`, `workflow_runs`) has one filter schema per surface, built from the filters of the list without cursor and without defaults. Saved views use all three; the export accepts `projects` only.
- **Depends On:** TASK-195
- **Done when:** (1) For every request schema a valid sample passes and these fail: an unknown key, one character over each limit, `costImpactIdr` of `1.5`, `"1000"`, `1e21` and 2^53, 21 added milestones, one milestone ID twice, an empty reason (`unit:records-contract`). (2) An amount together with `costVisible: false` fails (`unit:records-contract`). (3) A filter of another surface, a cursor or an unknown filter fails in a saved view; `requests` and a `limit` fail in an export (`unit:records-contract`). (4) The document stays unchanged (`openapi-check`). (5) The hidden shape with any of its five missing parts, the Staff shape of a request with a client, with `costVisible: true` or with a number as cost, and the name-only shape with an ID, status or contract field each fail (`unit:records-contract`).
- **Verification:** `unit:records-contract`, `unit:integrations-contract`, `openapi-check`, `typecheck`, `lint`
- **Regression Checks:** `records-contract-unit`, `integrations-contract-unit`, `openapi-check`, `typecheck`, `lint`
- **Reopen Conditions:** A lane needs a field, limit or reason that is not here.
- **Rollback/Migration State:** Revert the commit; nothing uses the files yet.
- **Non-Scope:** OpenAPI rows, contract value, invoices, import.
- **Escalation Conditions:** `createBaselineRequestSchema` changed before promotion: follow the new item shape.

### TASK-135: Migration `0010`: tables for documents, workflows, clients and requests
- **Requirement:** AC-19 (constraints: AC-06, AC-10, `DEC-027`, `DEC-029`, `DEC-032` (6))
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `cloudflare` (D1), `testing-engineering`, official Drizzle D1 documentation
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/drizzle/**`, `apps/web/src/db/{knowledge-schema,workflow-schema,business-records-schema,schema,domain-schema,execution-schema,coordination-schema}.ts`, `packages/shared/src/contracts/inbox.ts`, `apps/web/src/lib/inbox/inbox-read.ts`, `apps/web/src/app/features/inbox/inbox-definitions.ts`, `apps/web/src/lib/dev-seed/seed-counts.ts`, `docs/openapi.json`, `apps/web/tests/helpers/db-process-reset.ts`, `apps/web/tests/integration/process-schema*.test.ts`, `apps/web/tests/integration/{d1-schema,d1-schema-upgrade,execution-schema,coordination-schema,integrations-schema-upgrade,seed-coordination}.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/guarded-columns.ts`, `apps/web/src/db/guarded-root-conditions.ts`
- **Canonical Contract Owners:** `data.schema`, `data.migrations`
- **Accepted Invariants:** The only migration of the batch: Register A, in one generated file edited by hand under the rules in the headers of `0006` and `0007`. It starts with `PRAGMA defer_foreign_keys = on`, creates 19 tables, adds `project.client_id` with `ALTER TABLE ... ADD COLUMN` and an inline reference, and rebuilds one leaf, `notification`, by copying `rowid` and every row, kind, check and index that `0009` left. No parent table is rebuilt; no virtual table, no `datetime(` and no `CURRENT_TIMESTAMP`. Four `workspace_module` rows (`knowledge`, `workflows`, `clients`, `requests`) are inserted with `enabled = 0`; later batches add rows, not tables. The 8 new kinds join the contract and their labels here, because the kind lists of schema and contract are compared at compile time; no writer uses them before `TASK-136`. New tables join `SEED_COUNTED_TABLES` (its one-row query stays below 100 columns) and `db-process-reset.ts` deletes them children first, except that it puts `workspace_module` back to its four rows as the migration leaves them.
- **Depends On:** TASK-195, TASK-196
- **Done when:** (1) All migrations apply to an empty database and to a filled `0009`; `PRAGMA foreign_key_check` returns no row; `notification` has the same IDs, `rowid` order and content before and after (`int:process-schema`, `int:d1-schema`). (2) Every `CHECK` and `UNIQUE` of Register A has one refused insert, among them: a team run with a project ID, two current steps in one run, `in_scope` without a task, `out_of_scope` without a project, a second open scope change, a removed contact with an e-mail address, `published_revision` above `current_revision`, version 2 without a note, a fractional rupiah amount, a `state_version` above `version`, a `javascript:` proof link, one character over each length limit; a negative amount and a draft of 30 full steps with every character escaped are accepted (`int:process-schema`). (3) Each new kind is refused without its source, with another one and with a `project_id` (`int:process-schema`). (4) The reset helper empties a database that has a row in every new table and leaves the four module rows, switched off, at version 1 (`int:process-schema`).
- **Verification:** `int:process-schema`, `int:d1-schema`, `int:execution-schema`, `int:coordination-schema`, `int:integrations-schema`, `int:seed-coordination`, `int:inbox-api`, `unit:guard-sql-files`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `process-schema-tests`, `d1-schema-tests`, `execution-schema-tests`, `coordination-schema-tests`, `integrations-schema-tests`, `seed-coordination-tests`, `inbox-api-tests`, `guard-sql-files-unit`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A later task needs a column or index that is missing.
- **Rollback/Migration State:** Forward only on local synthetic D1. Resetting `apps/web/.wrangler/state` needs owner approval.
- **Non-Scope:** Predicates, guard entries, Inbox reading, routes, seed rows.
- **Escalation Conditions:** A table references `notification` after `0009`: do not rebuild it; put the new sources into a companion table (Lane 1). `drizzle-kit` wants to rebuild `project`: write the `ADD COLUMN` by hand.

### TASK-197: Access predicates for scopes, documents, runs and requests
- **Requirement:** AC-14 (constraints: AC-01, AC-02, `DEC-020`, `DEC-028`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/permissions/{scope-visibility-sql,intake-visibility-sql}.ts`, `apps/web/tests/helpers/scope-fixture.ts`, `apps/web/tests/integration/perm-scope-visibility*.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/src/lib/permissions/project-visibility-sql.ts`
- **Canonical Contract Owners:** `security.scope-visibility`, `security.intake-visibility`
- **Accepted Invariants:** `KP-R1` once, as SQL text and as Drizzle fragment, built like `project-visibility-sql.ts` and on `projectVisibleToUserSql`. Each predicate takes the user as an SQL expression, so it works with one bound ID and with a column of an outer row (file rule, outbox recheck). `scopeReadableSql`, `scopeLedSql`, `documentReadableSql` (scope readable; for the organization scope published, or the reader leads the scope or owns the document), `documentDraftReadableSql` (project and team: scope readable; organization: the reader leads the scope or owns the document), `workflowReadableSql` (scope readable and published, or scope led), `workflowUsableInScopeSql` (`KP-R1`, start of a run: published, not archived; an organization template in every scope, a team template in its team and the projects of it; that a run of the organization needs a leader is the right of step 5, `scopeLedSql`), `intakeReadableSql`, `intakeLedSql`. An inactive member matches none of them. No other file of this batch writes a role or team condition of its own.
- **Depends On:** TASK-135
- **Done when:** (1) SQL text and Drizzle form return the same rows for `owner`, Director and CTO inside and outside, Staff inside and outside, document owner, capturer, suspended and removed member, over all three scopes (`int:perm-scope-visibility`). (2) A capturer without the project reads the request; after suspension nothing (`int:perm-scope-visibility`). (3) A Director of another team neither reads nor leads a team record, not even a published template, and leads an organization record; Staff do not match the draft rule of a published organization document with a newer draft (`int:perm-scope-visibility`). (4) Each predicate binds the user at most once, besides the scope a start names, and is used once with a column as the user (`int:perm-scope-visibility`). (5) The query plan of a list by scope starts from an index of Register A (`int:perm-scope-visibility`). (6) A member of teams A and B may use a template of A in A and in a project of A, not in B or a project without A, and nowhere once it is archived or while it is unpublished; Staff may use a published organization template in their team and in a project they read (`int:perm-scope-visibility`).
- **Verification:** `int:perm-scope-visibility`, `int:perm-visibility-parity`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `perm-scope-visibility-tests`, `perm-visibility-parity-tests`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** Two predicates disagree for one person, or a lane needs a second copy.
- **Rollback/Migration State:** Code only; nothing uses it yet.
- **Non-Scope:** Guard conditions, routes, screens.
- **Escalation Conditions:** A predicate needs a new index: report it before `TASK-136` starts, so migration `0010` can still be corrected.

### TASK-199: Activity types and fields for the new records
- **Requirement:** AC-19 (constraints: AC-14, `DEC-025`, `DEC-027`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/activity.ts`, `apps/web/src/lib/integrations/activity-read.ts`, `apps/web/src/app/features/activity-log/**`, `docs/openapi.json`, `apps/web/tests/unit/integrations-contract*.test.ts`, `apps/web/tests/integration/activity-api.test.ts`, `apps/web/tests/e2e/activity-log-screen*.spec.ts`, `apps/web/tests/unit/activity-log-labels.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`
- **Canonical Contract Owners:** `api.activity-types`
- **Accepted Invariants:** Before the guard, because its tests need every root to have a type. Project types: `document`, `workflow_run`, `workflow_run_step`, `workflow_step_evidence`, `intake_item`, `scope_change`; an event without a project is for the `owner` only. A request can change its project, so its events, their label, their project name and the project filter follow the live `intake_item.project_id`, not the one in the audit row: `projectVisibleToUserSql`, or the `owner` only when it is empty. Owner types: `workspace_module`, `workflow`, `client`, `client_contact`, `export`. `saved_view` gets no type: a view is personal, so its audit rows are kept and never listed, and the test that wants a type for every root names this one exception. `ACTIVITY_FIELDS` gets one allowlist per action: states, versions, dates and counts, never a name, text or amount (`KP-R5`). The label of a record is read from the live row and left out while its module is off; a contact has the name of its client, an export the name of its surface. An action without an entry shows no fields. The Activity page gets the labels and nothing else.
- **Depends On:** TASK-135
- **Done when:** (1) A Director sees `document` and `scope_change` events of a visible project, none of a hidden project, of a team or of the organization; the `owner` sees all except saved views; Staff and every token get `403`. After a request moves to a hidden project or to none, that Director finds none of its events, older ones included, also with the old project as filter (`int:activity-api`). (2) An audit row planted with a body, an e-mail address, a request text and an amount shows none of them (`int:activity-api`). (3) A test over all contract types finds a label for each, the 11 new ones included (`unit:activity-log-labels`); the present page still works at 390 and 1366 px (`e2e:activity-log-screen`). (4) Every new type shows its live label and at least one listed field, a removed contact the name of its client, and a document no name while `knowledge` is off (`int:activity-api`).
- **Verification:** `unit:activity-log-labels`, `int:activity-api`, `int:activity-api-budget`, `unit:integrations-contract`, `e2e:activity-log-screen`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `activity-log-labels-unit`, `activity-api-tests`, `activity-api-budget-tests`, `integrations-contract-unit`, `activity-log-screen-e2e`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** An action of a later lane is missing: that lane reports it to `p1`.
- **Rollback/Migration State:** Code only.
- **Non-Scope:** Guard roots, audit rows, filters.
- **Escalation Conditions:** `TASK-131` placed labels elsewhere: follow its files.

### TASK-136: The only guard change: new roots, one companion update, texts kept out of audit
- **Requirement:** AC-INT-04 (constraints: AC-06, AC-10, AC-19, AC-INT-03, `DEC-020`, `DEC-027`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/{guarded-columns,guarded-root-conditions,guarded-process-conditions,guarded-mutation-batch}.ts`, `apps/web/src/lib/guarded-mutation.ts`, `apps/web/src/lib/jobs/outbox-dispatch.ts`, `apps/web/tests/helpers/db-mutation-process-fixture.ts`, `apps/web/tests/unit/guard-*.test.ts`, `apps/web/tests/integration/d1-mutation*.test.ts`, `apps/web/tests/integration/{guard-column-checks,jobs-outbox-dispatch}.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/lib/permissions/**`
- **Canonical Contract Owners:** `data.mutation-guard`, `api.outbox-authority`
- **Accepted Invariants:** Register B, in one contract so no lane edits the guard. (1) **Conditions** live in `guarded-process-conditions.ts`, render the predicates of `TASK-197` and rank as in `KP-R2`: step 4 before the stored receipt, the right of step 5 after it, then `409`, state, and references with limits, in the three rows of Register B. (2) **Texts:** `unauditedColumns` today strips create values of the root only; `updateStepPayloads()` and children write raw values. It now covers updates and children, with the columns of Register B, the amount included. The outbox payload of the new roots holds names of columns and child tables only. The request digest still covers the real value; a command whose values the server works out (unarchive, start, step actions, move) uses the present form of the digest over the request, so a retry replays. A validation error never repeats it. (3) **Companion:** a create may carry one update step with its own children; order: create, its children, companion, then the receipt that counts both rows. The companion also requires the created row of this mutation, so a refused create ends as a failed condition, not as a foreign-key error. Both rows get one audit and one outbox row. The decision on a scope change uses the present composite (shapes 2 and 3 of Register B). (4) **Limits** stay: 50 steps and, counted apart from them, 50 children (`MAX_COMPOSITE_STEPS`, `MAX_CHILD_STATEMENTS`), 100 parameters, reason 500 characters. A removed contact, a deleted view and a link that is gone pass step 4 through their parent or owner, then meet the receipt, then are absent. A move of 30 open steps to 30 new keys is 31 steps and 32 children; the largest one of Register C is 50 steps. (5) **Order:** in a composite the old steps change before new rows are inserted, so the two partial unique indexes of `workflow_run_step` hold after every statement. Existing roots, conditions, digests, receipts and error codes keep their behavior.
- **Depends On:** TASK-197, TASK-199
- **Done when:** (1) A create with a companion writes both rows, two audit and two outbox rows and one receipt, or nothing: stale companion, failed condition on either side, broken child (`int:d1-mutation`). (2) 20 parallel creates with a companion on one request leave one task; the same key replays; the key with another request is refused (`int:d1-mutation`). (3) Each condition of Register B has one passing and one failing case, and for two failing conditions the earlier step of `KP-R2` is reported (`int:d1-mutation`). (4) Two moves of documents in opposite directions at once never leave a cycle; moving a subtree of height 3 below depth 2 is refused, below depth 1 it works (`int:d1-mutation`). (5) A planted text in every unaudited column, written by create, update and child, is absent from audit, outbox, receipt and logs, and so is a planted amount; the outbox row of a `client_id` or `project_id` change holds no ID but the record's own (`int:d1-mutation`); a text column that is no ID, enum or date and is missing from the list fails (`unit:guard`). (6) A run of 30 steps starts in one batch, its next step becomes current, and 30 open steps move to 30 new keys in one batch; 51 children are refused before any write (`int:d1-mutation`). (7) A member who lost the scope, and a leader demoted to Staff after saving the draft of a published organization document they are not the document owner of, or of a template, or proposing a scope change, end `skipped_unauthorized` (`int:jobs-outbox-dispatch`). (8) Every older guard test passes with only its pinned lists extended (`int:d1-mutation`, `unit:guard`). (9) Two parallel writes at one below each limit of `below_limit` leave exactly the limit (`int:d1-mutation`). (10) The run owner who is Staff may pause, the step person may not; a listed Director outside the scope may not decide; the `owner` may, listed or not (`int:d1-mutation`). (11) With the same key a step person who is not the person of the next step replays a completion, and a removal of a contact, a view, a link and an attachment replays `{id, status}`; another payload is `409`, another key `404`, and after losing access the step, the link and the attachment are `404`, the contact is `403` (its actor is no longer a leader), and the view of another person is `404` (`int:d1-mutation`). (12) Unarchiving `Acme` while another client is renamed to `Acme`, in both orders (`CLIENT_NAME_TAKEN` or the field error on `name`), and unarchiving a record that is not archived, end with the answer of Registers B and C, not with a constraint error (`int:d1-mutation`). (13) A scope change is created with the request as companion: one audit row each; the scope change row cannot change cost, days, reason or lists later (`int:d1-mutation`). (14) Rejecting a scope change with its request, and approving it with request, project, baseline and milestones and without a project part, write everything with one receipt, or nothing when one row is stale (`int:d1-mutation`). (15) Who captured a request edits its title without a project and in a project they see; with `projectId` or `clientId` in the request they are refused at step 5. Moving a request to a hidden closed project fails on `target_project_led`, to a led closed one on `PROJECT_CLOSED`; accepting without a project fails on `intake_has_project`, rejecting does not (`int:d1-mutation`). (16) Publishing twice, or a blank revision, is `NOTHING_TO_PUBLISH`, without the right it is refused at step 5 first, and the same key replays. Proof of attempt 1 cannot be withdrawn during attempt 2. A step with the rule `any` completes on its full checklist without a proof row (`int:d1-mutation`).
- **Verification:** `int:d1-mutation`, `int:guard-column-checks`, `unit:guard`, `int:jobs-outbox-dispatch`, `int:activity-api`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `d1-mutation-tests`, `guard-column-checks-tests`, `guard-unit`, `jobs-outbox-dispatch-tests`, `activity-api-tests`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A lane needs a condition, child or companion that is missing, or writes one of these tables past the guard.
- **Rollback/Migration State:** No migration. Revert the commit; the tables stay unused.
- **Non-Scope:** Services, routes, a create of two new roots, changes to receipts.
- **Escalation Conditions:** `TASK-188` left a shape that already creates one row and updates another: use it and drop the companion (Lane 1). More than about 1,500 changed lines: `p1` integrates mechanics (2, 3) and register (1) as two patches of this one run.

### TASK-137: Mounts, module switch, OpenAPI rows and isolation catalogue
- **Requirement:** AC-01 (constraints: AC-14, AC-18, AC-INT-02, `DEC-018`, `DEC-032` (11))
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `openapi-spec`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/{index,module-gate,modules,resource-scopes,documents,workflows,workflow-runs,clients,requests,saved-views,exports}.ts`, `apps/web/src/lib/modules/**`, `apps/web/src/lib/dev-seed/seed-synthetic.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/tests/helpers/isolation-*.ts`, `apps/web/tests/integration/{routing-process-modules*,module-registry*,cross-team-isolation-*,seed-synthetic}.test.ts`, `apps/web/tests/unit/integrations-contract-{routes,openapi}.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `packages/shared/src/contracts/**`
- **Canonical Contract Owners:** `api.module-registry`, `api.openapi`, `test.isolation-catalogue`
- **Accepted Invariants:** Nine sub-apps at `/api/v1` with the 64 routes of Register D. `withModule(id, handler)` wraps each handler of a module and marks it with that ID; no sub-app calls `use()`, because all share one base path and a wildcard would run for every module. A handler that is not written yet answers the neutral `404`. `GET /modules` and both `/settings/modules` routes work here; the switch is one audited guarded update and changes no record. The local seed turns the four modules on with that command as the `owner`; a second seed run writes nothing. All 64 rows go into `ROUTES` with the helpers of the generator; `POST /exports` joins the pinned list of writes without a key. **Isolation:** one new `isolation-routes-<module>.ts` per sub-app, which its lane edits later; the fixture gets one row of every new record per side (Shared, Design); two new kinds: `restricted-detail` (hidden equals absent, not yet `200` for insiders; each lane turns its own entries into the final kind) and `org-directory` (everybody below the reader gets one `403` for every ID). `/settings/modules` starts as `org-directory`, the client routes as `restricted-detail` until `TASK-141`.
- **Depends On:** TASK-136
- **Done when:** (1) Each of the 64 routes answers `401` without a session, `403` to a token with all scopes, `422` to a session or token with a dry-run flag (`int:routing-process-modules`). With four test handlers that answer `200`, switching one module off gives the neutral `404` for it, to the `owner` too, and `200` for the other three (`int:module-registry`). The mark of every registered route equals its module in Register D (`int:routing-process-modules`). (2) Registered routes, catalogue and document are equal in both directions (`int:cross-team-isolation`, `unit:integrations-contract`, `openapi-check`). (3) Ops Staff, Delivery Staff and the Delivery Director get the same answer for hidden and absent IDs, and no row changes (`int:cross-team-isolation`). (4) Only the `owner` switches, everybody else gets the same `403` for a known and an unknown ID; the next request of every member follows; off and on again leaves every record unchanged; the audit row names module and state. `GET /settings/modules` gives the `owner` state and version of each; an unknown ID is `404` for the `owner`; a stale version is `409`, a used key replays or is `409` with another body, and switching to the present state writes nothing (`int:module-registry`). (5) Two seed runs give equal counts (`int:seed-synthetic`).
- **Verification:** `int:routing-process-modules`, `int:module-registry`, `int:cross-team-isolation`, `int:seed-synthetic`, `unit:integrations-contract`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `routing-process-modules-tests`, `module-registry-tests`, `cross-team-isolation-tests`, `seed-synthetic-tests`, `integrations-contract-unit`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A route is served that the catalogue does not list, or a lane must edit `worker/index.ts`.
- **Rollback/Migration State:** Remove the mounts; the tables stay unused.
- **Non-Scope:** Behavior behind unfinished routes, the settings page for modules (Batch 07), navigation.
- **Escalation Conditions:** `TASK-132` moved the parity test: use its file.

**Deferred hosted work (unchanged).**

### TASK-013: Staging environment, deploy workflow and smoke script
- **Requirement:** AC-19 (constraints: AC-20, DEC-006, DEC-012, DEC-030, `docs/spec/10` §Route and binding plan)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `wrangler`, `github-actions`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`, `scripts/**`, `OBSERVABILITY.md`, `docs/evidence/**`, `STATUS.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`
- **Canonical Contract Owners:** `platform.environments`, `delivery.deploy`
- **Blocked by:** Completion of 100% local full-stack development across `Batches 01–08` (`DEC-030`), owner deploy approval, Cloudflare Billing page confirmation for Workers Paid (`DEC-012`), repository switch to PRIVATE (`DEC-006`)
- **Accepted Invariants:** Staging has its own Worker, D1, R2 and secrets; synthetic data only; preview and `workers.dev` hosts enforce the same routing and authorization; when hosted resources are created in this Final Deployment Phase, D1 and R2 provision in Asia-Pacific via `--location apac` (`locationHint: "apac-se"` if Durable Objects are adopted) and hosted `wrangler.jsonc` enables `observability.enabled: true` and `observability.traces.enabled: true` (`DEC-030`).
- **Depends On:** TASK-012
- **Regression Checks:** `staging-smoke`
- **Done when:** The staging smoke script exits 0 against staging for health, routing headers and a denied unauthenticated request.
- **Verification:** `scripts/staging-smoke.sh`
- **Reopen Conditions:** A staging binding or secret is shared with another environment.
- **Rollback/Migration State:** Staging only; teardown steps recorded in `docs/evidence/`.
- **Non-Scope:** Production
- **Escalation Conditions:** Plan limits or cost exceed the owner-approved budget.

### TASK-014: Remote MCP authorization (read-only)
- **Requirement:** AC-INT-09 (constraints: AC-INT-02, AC-18, DEC-004, DEC-010, DEC-027, DEC-030, `docs/spec/07` §MCP tools and transports)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `better-auth-security`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `packages/shared/**`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `apps/web/tests/integration/**`, `docs/evidence/**`, `DECISIONS.md`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `integration.mcp`, `identity.oauth`
- **Blocked by:** TASK-013 (deferred to Final Deployment Phase per `DEC-030`; local `stdio`/localhost MCP grant & D1 revocation tests run locally during `Batch 05`)
- **Accepted Invariants:** The MCP endpoint and its OAuth metadata run inside the single Worker; grants and immediate next-request revocation are D1-backed with zero KV grace period across Web/CLI/MCP and proposal-only MCP guardrails (`403 FORBIDDEN` on high-risk actions per `DEC-027`); adopting a KV-backed OAuth provider or a second Worker requires a new `DECISIONS.md` entry first; negotiated protocol versions are recorded per tested client.
- **Depends On:** TASK-013
- **Regression Checks:** `mcp-auth-tests`
- **Done when:** Integration tests cover discovery, audience mismatch, revoked grant and scope denial; one pinned MCP client completes authenticated read-only calls against staging, recorded in `docs/evidence/`.
- **Verification:** `pnpm test --project integration mcp`
- **Reopen Conditions:** A tool call succeeds after grant revocation.
- **Rollback/Migration State:** Staging only
- **Non-Scope:** Write tools, local stdio bridge (Batch 05)
- **Escalation Conditions:** No supported client works with the single-Worker design.

### TASK-015: D1 + R2 restore rehearsal and cost estimate
- **Requirement:** AC-20 (constraints: `DEC-017`, `DEC-021`, `DEC-027`, `DEC-030`, `docs/spec/10` §Recovery and releases, §Observability and operating budget)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `cloudflare`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `scripts/**`, `docs/evidence/**`, `OBSERVABILITY.md`, `docs/spec/12-acceptance-and-traceability.md`, `CODEMAP.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** `operations.recovery`, `operations.cost`
- **Blocked by:** TASK-013 (deferred to Final Deployment Phase per `DEC-030`)
- **Accepted Invariants:** Restore targets an isolated database and bucket using the weekly encrypted D1 export, SHA-256 checksum manifest, and physical immutable copies of referenced active R2 objects (`DEC-017`, `DEC-021`, `DEC-027`); jobs and notifications stay paused; revoked credentials and share links stay revoked after restore; no external effect is replayed.
- **Depends On:** TASK-013
- **Regression Checks:** `restore-rehearsal`
- **Done when:** A timed restore of the encrypted D1 export, SHA-256 checksum manifest, and physical immutable R2 object copies is recorded against the accepted weekly backup policy (`12` weekly backups, `RPO <= 7 days`, `RTO <= 4 hours` per `DEC-017`, `DEC-021`, and `DEC-027`), and measured staging usage produces a monthly cost estimate the owner reviews.
- **Verification:** `scripts/restore-rehearsal.sh` against staging, evidence in `docs/evidence/`
- **Reopen Conditions:** Restore reactivates a revoked credential or link.
- **Rollback/Migration State:** Isolated copies only
- **Non-Scope:** Production backups
- **Escalation Conditions:** Recovery objectives cannot be met on the chosen plan.

Local Batches 02–08 in `docs/spec/09` get their contracts when the previous
batch reaches its last wave; `TASK-013`–`015` and `Batch 09` hosted release
gates execute in the Deferred Final Post-Development Deployment Phase
(`DEC-030`).

## Done

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`), [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`) and [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md) (Batch 04 tranche B1: `TASK-100`–`TASK-105`), and [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) (`REPAIR-UI-GATE-CONCURRENCY`, Batch 05, Hybrid Messages part 1 up to `TASK-189`), and [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md) (Hybrid Messages up to `TASK-120` and its repairs), and [`docs/archive/TASKS-2026-12-29.md`](docs/archive/TASKS-2026-12-29.md) (`TASK-121`).
