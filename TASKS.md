# Tasks — dotteam

Updated: 2026-12-20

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

**Batch 02 — daily execution.** Task detail (`UI-06`), priority, My Work (`UI-05`),
list and Kanban (`FR-04`), comments and mentions, blockers, project updates (`UI-04`
slice), daily check-ins and the in-app inbox (`docs/spec/09`), plus Batch 01 carries
([`docs/evidence/batch-01/summary.md`](docs/evidence/batch-01/summary.md) §Carried into Batch 02). Exit: one task runs create → assign → start → evidence → review →
`Done` → check-in and update with nothing retyped. Lane decisions `B02-L2-01`–`22`
and `B02-L1-01`–`07` are summarized in `docs/spec/09` (`B02-L2-01` refined after the
cold review: Staff capture only an unassigned P2 `backlog` task with title and
description). Local and synthetic only (`DEC-030`).

**Batch 02 wave plan (`DEC-031`).** Children edit code paths only. `TASK-055` is the
only `routeTree.gen.ts` writer (later tasks keep it byte-identical); `TASK-054` the
only migration writer; `TASK-057` pre-mounts `worker/tasks.ts`, `worker/blockers.ts`,
`worker/comments.ts`, `worker/updates.ts` and `worker/inbox.ts` so each API lane
edits only its own file. No Batch 02 task changes the lockfile. Screen tasks that
replace a placeholder get a `p1` `app-boot.spec.ts` `hasScreen` patch.

| Wave | Parallel tasks | Integration order | Single-writer notes |
|---|---|---|---|
| 2.0 | `TASK-054` ‖ `TASK-055` ‖ `TASK-056` | 054 → 056 → 055 | `0005`: 054; routes, registry, `tooltip.tsx`: 055; `create-auth.ts`, existing helpers: 056 |
| 2.1 | `TASK-057` ‖ `TASK-058` ‖ `TASK-059` | 057 → 058 → 059 | `worker/index.ts`, guard, permissions: 057; `worker/files.ts`: 058; `components/ui/`: 059 |
| 2.2 | `TASK-060` ‖ `TASK-061` ‖ `TASK-062` | 060 → 061 → 062 | `src/lib/api/cursor.ts`: 060 |
| 2.3 | `TASK-063` ‖ `TASK-064` ‖ `TASK-065` | 063 → 064 → 065 | one Worker module each (tranche B) |
| 2.4–2.7 | `TASK-066`–`074` | staged | tranche B |

Tranche B contracts (`TASK-063`–`074`, Waves 2.3–2.7) are staged in
[`docs/research/2026-12-20-batch-02-tranche-b.md`](docs/research/2026-12-20-batch-02-tranche-b.md)
and move verbatim below when tranche A is archived (`DEC-031` (6)).

Verification shorthand, expanded literally by `p1` into one `delivery-ledger
record --check <name> --command '<cmd>'` per token: `int:<f>` → check
`<f>-tests`, `heavy-run --lock dotteam-env -- pnpm test --project integration
<f>`; `unit:<f>` → `<f>-unit`, `pnpm test --project unit <f>`; `e2e:<f>` →
`<f>-e2e`, `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright
test <f>`; `gate:<f>` → `<f>-ui-gate`, `heavy-run --lock dotteam-env -- node
apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/<f>`; `project-check` →
`heavy-run --lock dotteam-env -- project-check --full .`; `codemap-check` →
`codemap --root . --check`; `typecheck` → `pnpm typecheck`; `lint` → `pnpm
lint`. The UI gate is `ui-audit check --surface admin --contract
design/admin-contract.json` (including geometry) on each snapshot at its own
width, 390/1366/1536 px (`DEC-031` (7)). Each wave ends with `project-check`,
`codemap-check`, `delivery-ledger --repo . verify` and `ci-local`; integration
and browser suites never run together (A7).

### TASK-054: Domain schema v2 for daily execution (migration `0005`)
- **Requirement:** AC-03 (constraints: AC-04, AC-14, AC-19, DEC-013, DEC-022, DEC-029, DEC-032 (6), `docs/spec/06`)
- **Risk Level:** R3 (`drizzle` and schema floor)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), official Drizzle D1 docs
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/drizzle/**`, `apps/web/src/db/execution-schema.ts`, `apps/web/src/db/schema.ts` (re-export only), `apps/web/tests/integration/d1-schema*`, `apps/web/tests/integration/execution-schema*`, `apps/web/tests/helpers/db-execution-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/drizzle/**`, `apps/web/src/db/execution-schema.ts`
- **Canonical Contract Owners:** `data.schema`, `data.migrations`
- **Accepted Invariants:** One generated migration `0005`; foreign keys throughout; `utcIsoTimestampCheck` on every `*_at`, `date(x) IS x` on calendar dates, `version` ≥ 1 (default 1) and indexed `last_mutation_id` on every guarded root (`task`, `task_checklist_item`, `task_evidence`, `blocker`, `comment`, `project_update`, `daily_checkin`; `buildGuardedCreateBatch` writes both on create, so append-only `comment` carries them too); no `org_id` or virtual table. Tables: `task` (project FK, `title` 1–200, `title_normalized`, `description` ≤ 10000 default `''`, six-value `status` default `backlog`, `priority` 0–3 default 2, nullable `assignee_user_id`/`reviewer_user_id` never equal, `created_by_user_id`, optional `start_date` ≤ `due_date`, `status_changed_at`; indexes on project+status, assignee+status, reviewer+status, `due_date`, `updated_at`); `task_checklist_item` (versioned; `label` 1–200, `required`, `position`, `completed_at`/`completed_by_user_id` set together); `task_evidence` (versioned; `kind` `file_revision` with indexed `file_revision_id` FK or `external_url` with `url` ≤ 2048, never both; `label` ≤ 200, `added_by_user_id`, `withdrawn_at`/`withdrawn_by_user_id` set together); insert-only `task_activity` (task and project FKs, `actor_user_id`, `kind` enum `created`, `updated`, `assigned`, `status_changed`, `checklist_changed`, `evidence_added`, `evidence_withdrawn`, `blocker_raised`, `blocker_updated`, `blocker_resolved`, nullable `from_status`/`to_status`/`reason` ≤ 1000; indexed by task, project and actor with `created_at`); `blocker` (versioned; task and project FKs, `raised_by_user_id`, `owner_user_id`, `impact` 1–1000, `next_action` 1–500, `follow_up_date`, `critical` ⇒ `required`, `status` `open`/`mitigating`/`resolved`, resolution reason, actor and time set iff `resolved`); append-only `comment` (project FK, exactly one of `task_id`/`project_update_id`, nullable `reply_to_comment_id`, `author_user_id`, `body` 1–5000) and `comment_mention` (PK comment+user); `project_update` (versioned; `status` `draft`/`posted`, `period_start` ≤ `period_end`, `summary` 1–4000, `active_work`/`next_steps` ≤ 4000, `posted_at` iff posted, `amended_at`), `project_update_revision` (unique update+number) and `project_update_task` (PK update+task); `daily_checkin` (versioned; unique `user_id`+`wib_date`, `note` ≤ 1000) and `daily_checkin_task` (PK checkin+task, `to_status`); `notification` (`recipient_user_id`, `kind` enum, `action_required`, project FK, nullable task, blocker, comment and update FKs, `actor_user_id`, nullable `source_version` (the source row version the event produced), `dedup_key` unique per recipient, nullable `read_at`; index recipient+`read_at`+`created_at`). `tests/helpers/db-execution-reset.ts` clears these child-first; `db-domain-reset` is untouched.
- **Depends On:** TASK-048
- **Regression Checks:** `d1-schema-tests`, `execution-schema-tests`, `d1-mutation-tests`, `project-api-tests`, `member-admin-tests`
- **Done when:** `0000`–`0005` apply from scratch and `0005` applies over a `0004` database holding Batch 01 rows unchanged; the schema suite rejects reviewer = assignee, critical without required, resolved without reason, a comment with two parents, `2026-02-30`, a second check-in for one WIB date, a duplicate dedup key and an evidence kind/field mismatch; the `d1-schema` run prints a `FOREIGN KEY constraint failed` line only from tests named as deliberate FK rejections (count before and after in the run detail).
- **Verification:** `int:d1-schema`, `int:execution-schema`, `int:d1-mutation`, `int:project-api`, `int:member-admin`
- **Reopen Conditions:** Another Batch 02 task needs a column, index or table change.
- **Rollback/Migration State:** Local only; delete `apps/web/.wrangler/state` and re-apply.
- **Non-Scope:** Guard allowlist (`TASK-057`), milestones, dependencies, handover (Batch 03), publication (Batch 04)
- **Escalation Conditions:** `drizzle-kit` cannot emit D1-safe SQL; resolve through Lane 1 with hand-written, tested SQL.

### TASK-055: Batch 02 routes, navigation entries, project tabs and UI polish carries
- **Requirement:** AC-17 (constraints: DEC-009, DEC-013, DEC-018, DEC-029, DEC-032 (4), `docs/spec/03`, `docs/spec/04` §Navigation)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/**`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/project-overview/**`, `apps/web/src/app/features/project-tabs/**`, `apps/web/src/app/lib/format.ts`, `apps/web/src/components/ui/tooltip.tsx`, `apps/web/src/components/data-state/**`, `apps/web/src/app/styles/index.css`, `apps/web/tests/unit/shell-*`, `apps/web/tests/unit/format-*`, `apps/web/tests/e2e/shell-*`, `apps/web/tests/e2e/project-overview-*`, `apps/web/tests/e2e/app-boot.spec.ts`, `docs/evidence/task-055/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.routes`, `ui.navigation`, `ui.project-tabs`, `ui.format`
- **Accepted Invariants:** New file routes `/app/updates`, `/app/tasks/$taskId`, `/app/projects/$projectId/tasks`, `/app/projects/$projectId/updates`; `/app/projects/$projectId` becomes a layout with Overview, Tasks and Updates tabs (`aria-current`, `B02-L2-21`) whose index keeps the `TASK-046` overview; a `404` from the project detail query, including a background refetch over cached data, renders the neutral not-found without tabs or the id. New pages show "Not available yet" until their task; `routeTree.gen.ts` is regenerated only here. The registry adds My Work, Inbox and Updates for every role on sidebar and rail; mobile keeps five tabs and More lists Updates; the header title follows the rendered page, so a not-found has no section title. `format.ts` exports one `en` calendar-date format (no day shift) and one WIB instant format using `Intl` only. Polish: neutral tooltip (no `primary` token), 2 px focus ring with 2 px offset, `scroll-padding-top` equal to the sticky header, `DataState` Retry ≥ 44×44 px below 768 px.
- **Depends On:** TASK-048
- **Regression Checks:** `shell-unit`, `format-unit`, `shell-e2e`, `project-overview-e2e`, `app-boot-e2e`, `shell-ui-gate`, `project-check`
- **Visual Contract:** Text tabs with an indigo underline only; neutral tooltip; focus ring never hidden under the header. Rejected if pill tabs, colored tab icons, an indigo tooltip, a Retry below 44 px at 390 px or a disabled module appears.
- **Done when:** Unit tests fix the registry per role and both formats (a date-only deadline keeps its calendar day); Playwright proves every new path mounts behind the session boundary, tab navigation with Back, the refetch-404 not-found, a visible focus ring below the header after Tab, 44 px Retry at 390 px and no "Settings" title above a Director's not-found; the UI gate passes on `/app/updates` and a project tab.
- **Verification:** `unit:shell`, `unit:format`, `e2e:shell`, `e2e:project-overview`, `e2e:app-boot`, `gate:shell`, `project-check`
- **Reopen Conditions:** A later Batch 02 task changes `routeTree.gen.ts`, or tabs render for a hidden project.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Screen content, inbox count (`TASK-070`), Batch 01 screen carries (`TASK-059`)
- **Escalation Conditions:** The layout conversion breaks `TASK-046` deep links; resolve through Lane 1 keeping every URL.

### TASK-056: Test and secret hygiene carries (FK log noise, shared `requireSecret`, helper typecheck, guard nits)
- **Requirement:** AC-19 (constraints: AC-INT-12, DEC-029, `docs/spec/08`)
- **Risk Level:** R4 (`diff-risk` secrets floor on `require-secret.ts`; auth floor on `create-auth.ts`)
- **Job:** implementation
- **Capability:** `testing-engineering`, `better-auth-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/auth/create-auth.ts`, `apps/web/src/lib/auth/require-secret.ts`, `apps/web/src/lib/api/cursor.ts`, `apps/web/eslint.config.js`, `apps/web/tests/unit/guard-*`, `apps/web/tests/integration/tsconfig.json`, `apps/web/tests/integration/api-envelope*`, `apps/web/tests/integration/auth-*`, `apps/web/tests/integration/d1-mutation*`, `apps/web/tests/integration/files-*`, `apps/web/tests/integration/guard-*`, `apps/web/tests/integration/health*`, `apps/web/tests/integration/invite-*`, `apps/web/tests/integration/member-admin-*`, `apps/web/tests/integration/members-directory-*`, `apps/web/tests/integration/perm-*`, `apps/web/tests/integration/project-api-*`, `apps/web/tests/integration/routing*`, `apps/web/tests/integration/seed-*`, `apps/web/tests/integration/teams-api-*`, `apps/web/tests/helpers/api-envelope.ts`, `apps/web/tests/helpers/*-fixture.ts`, `apps/web/tests/helpers/*-fixtures.ts`, `apps/web/tests/helpers/db-apply-migrations.ts`, `apps/web/tests/helpers/db-domain-reset.ts`, `apps/web/tests/helpers/seed-cli.ts`, `OBSERVABILITY.md` (`p1` edit), `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/auth/create-auth.ts`, `apps/web/src/lib/auth/require-secret.ts`
- **Canonical Contract Owners:** `security.secrets`, `quality.test-hygiene`, `quality.static-guards`
- **Accepted Invariants:** `requireSecret` moves unchanged (same missing, short and placeholder rules and error) into `src/lib/auth/require-secret.ts`, imported by `create-auth.ts` and `src/lib/api/cursor.ts`; cursors still fail closed with `503`. The integration `tsconfig.json` includes `../helpers/**/*.ts` and `pnpm typecheck` covers it; helpers type-check without new `any` or `@ts-expect-error`. Older suites stop emitting `FOREIGN KEY constraint failed` lines: fixtures insert parents first, teardown deletes children first; a line remains only in a test that asserts that rejection by name. `TASK-034` Low nits ([`docs/archive/BUILD-LOG-2026-12-20-batch-01.md`](docs/archive/BUILD-LOG-2026-12-20-batch-01.md)): `guard-column-checks` matches the `strftime` format case-sensitively; `guard-bindings` pairs binding names with their Wrangler section and covers non-`binding` hooks; the `.api.` selector also catches TS assertions, `(auth?.api)`, template keys and `.call`; the `getSession` exception gets `[object.computed=false]`; the timestamp guard reads cooked strings across lines; `lucide-react/dynamic` and dynamic `import()` of banned modules are banned. `p1` adds `X-Request-Id`/`requestId` to the `OBSERVABILITY.md` runbook.
- **Depends On:** TASK-048
- **Regression Checks:** `integration-all`, `guard-unit`, `api-envelope-tests`, `auth-tests`, `typecheck`, `lint`
- **Done when:** A deliberate type error in a `perm-*` helper fails `pnpm typecheck` (probe restored from a hashed backup); the full integration log shows FK lines only from named rejection tests (counts before and after in the run detail, the before count taken on `main` after `TASK-054` integrated); each nit has one failing snippet with exactly one guard message; envelope and auth suites pass on the shared `requireSecret`.
- **Verification:** `heavy-run --lock dotteam-env -- pnpm test --project integration` (`integration-all`), `unit:guard`, `int:api-envelope`, `int:auth`, `typecheck`, `lint`
- **Reopen Conditions:** Expected noise hides a real FK failure, or auth and cursor secret checks diverge.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** `d1-schema` suite (`TASK-054`), new guards, secret rotation
- **Escalation Conditions:** workerd logs deliberate rejections regardless; keep and name them, record the count (Lane 1).

### TASK-057: Guarded writes for daily execution: table specs, task conditions, activity and inbox children, Worker mounts
- **Requirement:** AC-INT-04 (constraints: AC-03, AC-14, AC-INT-03, DEC-020, DEC-022, DEC-027, `docs/spec/06` §State and consistency)
- **Risk Level:** R3 (data integrity and permissions)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/guarded-*`, `apps/web/src/lib/guarded-mutation.ts`, `apps/web/src/lib/permissions/**`, `apps/web/src/lib/execution/**`, `apps/web/worker/index.ts`, `apps/web/worker/tasks.ts`, `apps/web/worker/blockers.ts`, `apps/web/worker/comments.ts`, `apps/web/worker/updates.ts`, `apps/web/worker/inbox.ts`, `apps/web/tests/integration/d1-mutation*`, `apps/web/tests/integration/perm-*`, `apps/web/tests/integration/routing*`, `apps/web/tests/helpers/db-mutation-*`, `apps/web/tests/helpers/perm-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/db/guarded-*`, `apps/web/src/lib/permissions/**`, `apps/web/worker/index.ts`
- **Canonical Contract Owners:** `data.mutation-guard`, `identity.scope`, `domain.task-activity`, `domain.notifications`
- **Accepted Invariants:** Every `TASK-036` invariant holds. Allowlisted roots `task`, `task_checklist_item`, `task_evidence`, `blocker`, `comment`, `project_update`, `daily_checkin` (column specs match `0005`); children `task_activity`, `notification`, `comment_mention`, `project_update_revision`, `project_update_task`, `daily_checkin_task`, gated on the root stamp. New guard-rendered conditions, ANDed into SQL, re-checked after rejection and reported as `PRECONDITION_FAILED { condition }`: `actor_sees_project` (the `TASK-050` predicate in SQL), `eligible_task_member { userId }` (active member passing it), `project_accepts_task_writes` (`draft`/`active`/`on_hold`, `B02-L2-05`), `task_in_statuses`, `task_has_ready_evidence` (`isReadyEvidence` in SQL: non-withdrawn URL; non-withdrawn file whose `file_object.deleted_at IS NULL`; or ≥ 1 required checklist item, all complete), `task_criteria_satisfied` (no incomplete required item) and `task_no_open_required_blocker`; on checklist, evidence and blocker rows they resolve through the row's task. `loadVisibleTask(db, scope, taskId)` reads through the predicate (hidden = absent). `src/lib/execution/` builds activity children (the `TASK-054` `kind` enum) and notification children (writing `source_version`) (`B02-L2-17`: action kinds `task_assigned`, `review_requested`, `changes_requested`, `blocker_assigned`; informational `mentioned`, `task_accepted`, `task_reopened`), never for the actor, `dedup_key` `<kind>:<source id>:<source version or comment id>`, ids only (no title or snippet). `worker/index.ts` mounts the five empty module sub-apps behind the `/api/v1/*` gate.
- **Depends On:** TASK-054
- **Regression Checks:** `d1-mutation-tests`, `perm-tests`, `routing-tests`
- **Done when:** Tests prove each condition true and false in SQL, including races: an evidence withdrawal or a required blocker landing between pre-check and write makes the `task` update write nothing (no audit, receipt, activity or notification row); a team removal in between refuses `eligible_task_member`; `loadVisibleTask` returns the same null for hidden and absent tasks; the builder never targets the actor and a replay adds no second notification; unknown paths in each module answer the `TASK-035` 404 envelope.
- **Verification:** `int:d1-mutation`, `int:perm`, `int:routing`
- **Reopen Conditions:** A Batch 02 write bypasses the guard, or a gate is checked only outside SQL.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Endpoints, outbox dispatcher and queued rechecks (Batch 03), schema changes
- **Escalation Conditions:** A condition exceeds a D1 statement or parameter limit; resolve through Lane 1 by splitting it, never by dropping the SQL check.

### TASK-058: Project-scoped file downloads and evidence-aware file actions
- **Requirement:** AC-01 (constraints: AC-02, AC-INT-02, AC-CJ-09, DEC-020, `docs/spec/06` §File lifecycle, `docs/spec/08` §Upload)
- **Risk Level:** R3 (`/files/*` authorization)
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/files.ts`, `apps/web/src/db/file-store.ts`, `apps/web/src/lib/files/**`, `apps/web/tests/integration/files-*`, `apps/web/tests/helpers/files-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/files.ts`, `apps/web/src/db/file-store.ts`
- **Canonical Contract Owners:** `security.file-access`
- **Accepted Invariants:** Ends the Batch 01 workspace-wide read (`B02-L2-09`): `GET /files/:fileId[/revisions/:revisionId]` serves a live file (`file_object.deleted_at IS NULL`) only to its creator, the `owner`, or an active member who passes the `TASK-050` predicate for a project holding a `task_evidence` row on that file (withdrawn rows included); anyone else gets the same `404` as an unknown id, decided in one D1 read. Replace and tombstone keep the uploader-or-leader rule, and a Director/CTO must also be able to read the file (else `404`). Evidence pins revisions, so replacement never changes them. Headers, limits and `TASK-042` audit and idempotency are unchanged; downloads stay unaudited (`B02-L1-03`).
- **Depends On:** TASK-054
- **Regression Checks:** `files-tests`, `perm-tests`, `routing-tests`
- **Done when:** Tests prove creator, `owner` and a project member read an evidence file; an unrelated member and another team's member get `404`; an unattached file serves only creator and `owner`; withdrawn evidence stays readable to project members; a Director outside the project cannot tombstone (`404`); after removal from the project's team the next download is `404`.
- **Verification:** `int:files`, `int:perm`, `int:routing`
- **Reopen Conditions:** A file is served to someone who cannot see a project it is evidence in.
- **Rollback/Migration State:** Not applicable (no schema change)
- **Non-Scope:** Evidence endpoints (`TASK-063`), download audit, publication assets (Batch 04), malware scanning
- **Escalation Conditions:** The scoped read misses the local p95 (`<= 750 ms`); resolve through Lane 1 with an index in a serialized migration (A3).

### TASK-059: Batch 01 screen carries (dates, owner label, denied toolbar, recovery exit, offboarding dialogs)
- **Requirement:** AC-17 (constraints: AC-02, DEC-009, DEC-032 (2), `docs/spec/03`)
- **Risk Level:** R3 (touches the `TASK-047` one-time-URL feature)
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-directory/**`, `apps/web/src/app/features/project-overview/**`, `apps/web/src/app/features/workspace-overview/**`, `apps/web/src/app/features/member-admin/**`, `apps/web/src/app/features/team-admin/**`, `apps/web/src/app/features/auth-pages/**`, `apps/web/src/components/ui/**` (not `tooltip.tsx`), `apps/web/public/offline.css`, `apps/web/public/sw.js` (`PRECACHE_REVISION` only), `apps/web/tests/unit/format-usage*`, `apps/web/tests/unit/ui-primitives-*`, `apps/web/tests/e2e/project-directory-*`, `apps/web/tests/e2e/project-overview-*`, `apps/web/tests/e2e/workspace-overview-*`, `apps/web/tests/e2e/member-admin-*`, `apps/web/tests/e2e/team-admin-*`, `apps/web/tests/e2e/session-*`, `apps/web/tests/e2e/ui-primitives-*`, `docs/evidence/task-059/**`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/app/features/member-admin/**`, `apps/web/src/app/features/auth-pages/**`
- **Canonical Contract Owners:** `ui.member-admin`, `ui.project-directory`, `ui.auth-pages`, `ui.primitives`
- **Accepted Invariants:** Batch 01 screens format dates only through `TASK-055` `format.ts` (local formatter files go) and role labels only through `ROLE_LABELS` in `packages/shared`; the directory hides search, filters and New project in the permission-denied state; the invalid or expired recovery link offers "Back to sign in"; an `owned-projects` `403` in the offboarding dialogs shows the not-owner state; when the reload after a `409` finds nothing to change, submit stays disabled with a one-line reason. Finishing the `TASK-053` carry, no primitive under `src/components/ui/` reduces opacity (`input`, `textarea`, `checkbox`, `dropdown-menu` items, `label`, `tabs`, `sidebar` and the `select` chevron): disabled controls use `text-muted` on `muted` or the muted surface (`docs/spec/03` §Component states), geometry unchanged; the offline page Retry gets the `docs/spec/03` pressed state (`:active` on `muted`) with a new `PRECACHE_REVISION`; `alert.tsx` and the destructive `button` hover use the solid A1a danger tokens (no `/90` tints); the team-remove refusal drops its question title; overview count links get a resting affordance; the filtered-empty directory shows one `Reset filters`. The shared `member-admin-fixture.ts` `openMemberAction` pages with "Load more members" until the row renders (a full run fills more than the first page). Every `TASK-047` one-time-URL invariant and request shape is unchanged.
- **Depends On:** TASK-055
- **Regression Checks:** `format-usage-unit`, `ui-primitives-unit`, `ui-primitives-e2e`, `member-admin-e2e`, `project-directory-e2e`, `session-e2e`, `ui-gate-all`, `project-check`
- **Visual Contract:** One date style and one owner label on every Batch 01 screen. Rejected if an `en-GB`/`en` mix, a toolbar above a denied state or a dead end on an invalid recovery link remains.
- **Done when:** A unit test finds no `Intl.DateTimeFormat` under `src/app/features/`; a unit test finds no `opacity-` utility in `src/components/ui/` and `ui-primitives-states.spec.ts` proves a disabled input computes `opacity: 1` on the muted surface; Playwright proves each carry on its screen and the `TASK-047` no-persisted-URL checks still pass; every UI gate passes.
- **Verification:** `unit:format-usage`, `unit:ui-primitives`, `e2e:ui-primitives`, `e2e:member-admin`, `e2e:project-directory`, `e2e:session`, `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` (`ui-gate-all`), `project-check`
- **Reopen Conditions:** A Batch 01 screen renders a second date format or role label.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** API changes, edit-teams key reuse (safe `409`, accepted), new screens
- **Escalation Conditions:** A carry needs an API change; hand it to the owning Batch 02 API task (Lane 1).

### TASK-060: Task create, edit, assignment and read Web API
- **Requirement:** FR-04 (constraints: AC-03, AC-14, AC-INT-03, AC-INT-12, DEC-013, DEC-020, DEC-022, `docs/spec/07` §Shared service)
- **Risk Level:** R3 (permissions and idempotent writes)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/tasks/**`, `apps/web/worker/tasks.ts`, `apps/web/src/lib/api/cursor.ts` (additive tuple sort), `packages/shared/src/contracts/tasks.ts`, `apps/web/src/app/api/tasks.ts`, `apps/web/tests/integration/task-api-*`, `apps/web/tests/helpers/task-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/tasks/**`
- **Canonical Contract Owners:** `domain.tasks`, `api.tasks`
- **Accepted Invariants:** Writes need `Idempotency-Key`, use `TASK-057` guarded writes with `actor_sees_project` and `project_accepts_task_writes`, add a `task_activity` child, audit and outbox; updates send `expectedVersion`. `POST /api/v1/projects/:projectId/tasks` by any member who sees the project (`B02-L2-01`): `title`, `description`, `priority` (default P2), optional calendar `startDate` ≤ `dueDate`; leaders may set `assigneeUserId`/`reviewerUserId` (`eligible_task_member`, reviewer ≠ assignee, `B02-L2-03`); Staff create with `title` and `description` only (priority P2, no dates), and any other field from Staff is `403` (`B02-L2-02`); status `backlog`. `PATCH /api/v1/tasks/:taskId` per `B02-L2-02`, else `403`. `PUT /api/v1/tasks/:taskId/assignee` (leaders; status kept, unassign only in `backlog`, `B02-L2-04`) notifies `task_assigned`. Reads use the predicate (hidden = absent `404`): `GET /api/v1/projects/:projectId/tasks` (`status[]`, `assigneeUserId`, `priority`, `q` on `title_normalized`; priority, due date nulls last, `id`; signed cursor, `limit` 25/100), `GET /api/v1/tasks/:taskId` (fields, checklist, evidence with file metadata, blocker summaries, derived `blocked`, `needsReassignment` for an inactive assignee, role-permitted `allowedActions` from `TASK-003` rules), `GET /api/v1/tasks/:taskId/activity` and `GET /api/v1/projects/:projectId/people` (active members passing the predicate; names, never email). Allowlisted fields include `version`.
- **Depends On:** TASK-056, TASK-057
- **Regression Checks:** `task-api-tests`, `perm-tests`, `d1-mutation-tests`
- **Done when:** Tests cover create row counts (task, activity, audit, receipt, outbox, a notification when assigned), replay and `409 IDEMPOTENCY_CONFLICT`, each `403` (Staff assigning, Staff setting priority or dates on create, Staff changing priority, a non-assignee editing), each `422` (ineligible assignee, reviewer = assignee, unassign outside `backlog`, a `completed` project), `409 VERSION_CONFLICT`, a hidden-task `404` identical to an absent id, people excluding other teams, and gapless paging over 60 tasks with tied priorities.
- **Verification:** `int:task-api`, `int:perm`, `int:d1-mutation`
- **Reopen Conditions:** A task or person reaches a user outside the predicate.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Transitions, evidence, checklist (`TASK-063`), blockers, My Work (`TASK-065`), bulk edit, dependencies, subtasks, recurrence
- **Escalation Conditions:** The tuple sort breaks cursor binding; resolve through Lane 1 inside `cursor.ts` with a tie test.

### TASK-061: Blocker raise, mitigate and resolve Web API
- **Requirement:** FR-03 (constraints: AC-03, AC-05, AC-14, DEC-013, DEC-020, DEC-022, `docs/spec/02` §Project communication operating model)
- **Risk Level:** R3 (permissions; gates `Done`)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/blockers/**`, `apps/web/worker/blockers.ts`, `packages/shared/src/contracts/blockers.ts`, `apps/web/src/app/api/blockers.ts`, `apps/web/tests/integration/blocker-api-*`, `apps/web/tests/helpers/blocker-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/blockers/**`
- **Canonical Contract Owners:** `domain.blockers`, `api.blockers`
- **Accepted Invariants:** `POST /api/v1/tasks/:taskId/blockers` on a non-terminal task by the assignee, the designated reviewer or a leader who sees the project (else `403`, `B02-L2-10`): `ownerUserId` (`eligible_task_member`, default raiser), `impact`, `nextAction`, `followUpDate` (WIB calendar date not before today, `DEC-013`), `required`, `critical` (forces `required`, `TASK-003`). `PATCH /api/v1/blockers/:blockerId` edits those fields or moves `open` → `mitigating`; `POST /api/v1/blockers/:blockerId/resolve` needs `resolutionReason`; both by the blocker owner, the raiser or a leader; `resolved` is final. Each write: `Idempotency-Key`, `expectedVersion` on updates, guarded write with `actor_sees_project`, a `task_activity` child, audit, and `blocker_assigned` to an owner who is not the actor. `GET /api/v1/projects/:projectId/blockers?status=` uses the predicate.
- **Depends On:** TASK-057
- **Regression Checks:** `blocker-api-tests`, `perm-tests`, `d1-mutation-tests`
- **Done when:** Tests cover raise, mitigate and resolve row counts, critical forcing required, a past follow-up date `422`, a blocker on a `done` task `422`, Staff raising on another member's task `403`, resolve without reason `422`, a stale version `409`, the owner notification (none for self) and an Ops-only member getting `404` for a Delivery blocker.
- **Verification:** `int:blocker-api`, `int:perm`, `int:d1-mutation`
- **Reopen Conditions:** A resolved blocker reopens, or a hidden blocker is listed.
- **Rollback/Migration State:** Local only
- **Non-Scope:** The `Done` gate (`TASK-063`), health and handover escalation (Batch 03)
- **Escalation Conditions:** Follow-up date rules conflict with `DEC-013`; resolve through Lane 2.

### TASK-062: Task and update comments with mentions Web API
- **Requirement:** FR-03 (constraints: AC-04, AC-14, DEC-020, `docs/spec/02` §Project communication operating model, `docs/spec/06` §Notifications)
- **Risk Level:** R3 (mention recipients and scoped reads)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/comments/**`, `apps/web/worker/comments.ts`, `packages/shared/src/contracts/comments.ts`, `apps/web/src/app/api/comments.ts`, `apps/web/tests/integration/comment-api-*`, `apps/web/tests/helpers/comment-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/comments/**`
- **Canonical Contract Owners:** `domain.comments`, `api.comments`
- **Accepted Invariants:** `POST /api/v1/tasks/:taskId/comments` and `POST /api/v1/updates/:updateId/comments` (posted updates; another author's draft is `404`) by any member who sees the project: `body` 1–5000 plain text (never rendered as HTML or Markdown), optional `replyToCommentId` (a top-level comment on the same parent, else `422`), `mentionUserIds` ≤ 20 distinct, each `eligible_task_member` at write time, else `422` (`B02-L2-13`). Append-only: no edit or delete (`B02-L2-12`). One guarded create with `actor_sees_project`, `comment_mention` children, one `mentioned` notification per mentioned user except the author, audit and outbox. `GET` on both paths lists oldest first with nested replies, signed cursor, predicate re-applied per page.
- **Depends On:** TASK-057
- **Regression Checks:** `comment-api-tests`, `perm-tests`, `d1-mutation-tests`
- **Done when:** Tests cover row counts, replay, a mention outside the project `422` with no row, self-mention without notification, reply-to-reply and cross-parent reply `422`, another author's draft `404`, another team's Staff `404` on read and write, and paging over 60 comments.
- **Verification:** `int:comment-api`, `int:perm`, `int:d1-mutation`
- **Reopen Conditions:** A mention notifies someone outside the project, or a comment body renders as markup.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Assigned comments (Batch 03, `B02-L2-14`), edits, attachments, reactions, email/push
- **Escalation Conditions:** Mention display needs markup; resolve through Lane 2 without HTML.

**Deferred Final Deployment Phase (formerly Batch 00b — deferred until local
development across Batches 01–08 completes per `DEC-030`).** Executed only at
the very end of the roadmap after 100% local full-stack development (`Batch 00a`
+ `Batches 01–08`) is finished and verified locally. Needs owner approval to
provision Cloudflare staging/production resources and deploy, confirming active
Workers Paid status in the Cloudflare Billing page (`DEC-012`), and switching
the repository to `PRIVATE` per `DEC-006`.
Staging checks use a dedicated smoke script; `RELEASE.md`, `release-check` and
`production-gate` stay reserved for production.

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), and [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`).
