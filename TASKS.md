# Tasks — dotteam

Updated: 2026-12-22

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

**Batch 03 — team coordination.** Team Workspace (`UI-07`), timeline and milestones
(`UI-08`), baselines and deterministic progress, WIB health with 7-day overrides,
project lifecycle and team sharing, task dependencies with reopen invalidation,
handovers with 24 working-hour escalation, assigned comments, weekly summary and
missing check-ins, authorized search, calendar, the first D1 outbox dispatcher and
scheduled cleanup jobs, plus Batch 02 carries
([`docs/evidence/batch-02/summary.md`](docs/evidence/batch-02/summary.md)). Exit: the
`TASK-095` coordination loop. Lane decisions `B03-L1-01`–`10` and `B03-L2-01`–`14`
are summarized in `docs/spec/09` and listed in full in the staged
[`docs/research/2026-12-22-batch-03-tranche-b.md`](docs/research/2026-12-22-batch-03-tranche-b.md). Local and synthetic only (`DEC-030`).

**Batch 03 wave plan (`DEC-031`).** Children edit code paths only. `TASK-076` is the
only migration writer and runs alone; `TASK-077` the only `routeTree.gen.ts` writer;
`TASK-078` pre-mounts `worker/project-plan.ts`, `handovers.ts`, `search.ts`,
`coordination.ts` and `jobs.ts`. No Batch 03 task changes the lockfile. Screen
tasks that replace a placeholder get a `p1` `app-boot.spec.ts` `hasScreen` patch.

| Wave | Parallel tasks | Integration order | Single-writer notes |
|---|---|---|---|
| 3.0 | `TASK-076` | 076 | `0006`, schema, inbox/activity contract parity |
| 3.1 | `TASK-077` ‖ `TASK-078` ‖ `TASK-079` | 078 → 079 → 077 | routes, registry, `due-date.tsx`: 077; `worker/index.ts`, guard, permissions: 078; blockers, lint: 079 |
| 3.2 | `TASK-080` ‖ `TASK-081` ‖ `TASK-082` | 080 → 081 → 082 | one Worker module each |
| 3.3 | `TASK-083` ‖ `TASK-084` | 083 → 084 | `src/lib/tasks/**`: 083 |
| 3.4 | `TASK-085` ‖ `TASK-086` ‖ `TASK-087` | 085 → 086 → 087 | `dev-seed/**`: 085; `components/coordination/**`, `comment-thread.tsx`: 086 |
| 3.5 | `TASK-088` ‖ `TASK-089` ‖ `TASK-090` | 088 → 089 → 090 | one route/feature folder each |
| 3.6 | `TASK-091` ‖ `TASK-092` ‖ `TASK-093` | 091 → 092 → 093 | one feature folder group each |
| 3.7 | `TASK-094` | 094 | benchmark only |
| 3.8 | `TASK-095` | 095 | written by `p1` |

Tranche A (`TASK-076`–`082`, Waves 3.0–3.2) is listed below. Tranche B1 (`TASK-083`–`090`, Waves 3.3–3.5) and Tranche B2 (`TASK-091`–`095`, Waves 3.6–3.8) wait in the staged [`docs/research/2026-12-22-batch-03-tranche-b.md`](docs/research/2026-12-22-batch-03-tranche-b.md) with the kept-deferred carries and move verbatim when the previous tranche is archived (`DEC-031` (6)).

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

### TASK-076: Domain schema v3 for coordination, milestones, handovers, dependencies and jobs (migration `0006`)
- **Requirement:** AC-05 (constraints: AC-02, AC-03, AC-04, AC-14, DEC-022, DEC-029, DEC-032 (6))
- **Risk Level:** R3 (`drizzle` and schema floor)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), official Drizzle D1 docs
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/drizzle/**`, `apps/web/src/db/coordination-schema.ts`, `apps/web/src/db/domain-schema.ts`, `apps/web/src/db/execution-schema.ts`, `apps/web/src/db/schema.ts`, `packages/shared/src/contracts/inbox.ts`, `packages/shared/src/contracts/tasks.ts`, `apps/web/src/lib/inbox/inbox-read.ts`, `apps/web/src/app/features/inbox/inbox-definitions.ts`, `apps/web/src/app/features/inbox/inbox-page.tsx`, `apps/web/src/app/features/task-detail/task-activity-section.tsx`, `apps/web/tests/integration/d1-schema*`, `apps/web/tests/integration/execution-schema.test.ts`, `apps/web/tests/integration/inbox-api-list.test.ts`, `apps/web/tests/integration/coordination-schema*`, `apps/web/tests/helpers/db-coordination-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/drizzle/**`, `apps/web/src/db/coordination-schema.ts`, `apps/web/src/db/domain-schema.ts`, `apps/web/src/db/execution-schema.ts`
- **Canonical Contract Owners:** `data.schema`, `data.migrations`
- **Accepted Invariants:** One migration `0006` (`B03-L1-03`); FKs; `utcIsoTimestampCheck` on `*_at`, `date(x) IS x` on `*_date`, inline on each hand-written `ADD COLUMN`; roots have PK `id`, `version >= 1`, indexed `last_mutation_id`; no virtual tables. Parent `ADD COLUMN` only: `project.update_cadence_days` (default `7`), `project.on_hold_review_date`, `project_update.summary_normalized` (unindexed, backfilled `lower(trim(summary))`; `// lazy:` non-ASCII rows match after their next edit). Leaf rebuilds: `notification` (`handover_id`; action kinds `handover_offered`, `handover_changes_requested`, `handover_escalated`, `comment_assigned`; informational `handover_acknowledged`; null `actor_user_id` only for `handover_escalated`; index `(recipient_user_id, created_at, id)`) and `task_activity` (`dependency_added`, `_removed`, `_override`, `_invalidated`). New (`coordination-schema.ts`): `project_lifecycle_event`; `project_baseline` (unique `(project_id, baseline_version)`, reason iff `> 1`); root `milestone` (`name_normalized`, `weight >= 1`, dates ordered, `active|verified|excluded`, index `(project_id, status, target_date)`); `project_baseline_milestone`; `milestone_task` (unversioned child: PK `task_id`, indexed `milestone_id`, `required`); root `project_period_kpi` (nullable actual); `project_health_override`; `task_dependency` (no self, unique active pair); root `handover` (`title_normalized`, 6 statuses, CHECK keeping sender custody in `draft|offered|changes_requested`, `offered_at`/`acknowledged_at`/`escalated_at`, index `(project_id, status, offered_at)`); `handover_task`; `handover_event` (null actor only for `escalated`); root `comment_assignment` (unique `comment_id`); `job_run`; `outbox_dispatch_receipt` (unique `(outbox_event_id, consumer_name)`). Compile parity: shared inbox kinds + nullable `actor`, task-activity kinds, actor left join in `inbox-read.ts`, label maps (`System` for no actor). `db-coordination-reset.ts` deletes `notification` before `handover`.
- **Depends On:** TASK-074
- **Regression Checks:** `d1-schema-tests`, `coordination-schema-tests`, `execution-schema-tests`, `guard-column-checks-tests`, `guard-sql-files-unit`, `d1-mutation-tests`, `inbox-api-tests`, `project-api-tests`, `inbox-e2e`, `project-check`
- **Visual Contract:** Label text only: Batch 02 Inbox and task-activity rows render as before; new kinds show plain labels and `System` for a missing actor. Rejected if a Batch 02 layout changes.
- **Done when:** `0000`–`0006` apply fresh and over a populated `0005`; tests reject `v2` without reason, `weight <= 0`, reversed dates, a self or duplicate dependency, receiver custody while `offered`, a null actor outside escalation, a task in two milestones and a bad `on_hold_review_date`; no stray FK logs; `e2e:inbox` and `project-check` pass.
- **Verification:** `int:d1-schema`, `int:coordination-schema`, `int:execution-schema`, `int:guard-column-checks`, `unit:guard-sql-files`, `int:d1-mutation`, `int:inbox-api`, `int:project-api`, `e2e:inbox`, `project-check`
- **Reopen Conditions:** A later Batch 03 task requires an unscheduled schema change.
- **Rollback/Migration State:** Local only; delete `apps/web/.wrangler/state` and re-apply.
- **Non-Scope:** Guard allowlists (`TASK-078`), APIs, inbox and activity UI beyond labels, FTS5
- **Escalation Conditions:** `drizzle-kit` rebuilds `project`/`project_update`; ship hand-written tested SQL (Lane 1).

### TASK-077: Batch 03 routes, navigation entries, project tabs and Batch 02 UI polish carries
- **Requirement:** AC-17 (constraints: AC-14, DEC-009, DEC-018, DEC-029, `docs/spec/03`, `docs/spec/04`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/**`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/project-tabs/**`, `apps/web/src/app/features/project-tasks/**`, `apps/web/src/app/features/my-work/**`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/features/daily-checkin/**`, `apps/web/src/app/features/project-updates/update-composer-logic.ts`, `apps/web/src/components/execution/due-date.tsx`, `apps/web/tests/unit/shell-*`, `apps/web/tests/unit/update-composer-*`, `apps/web/tests/e2e/shell-*`, `apps/web/tests/e2e/inbox-*`, `apps/web/tests/e2e/my-work-*`, `apps/web/tests/e2e/project-tasks-*`, `apps/web/tests/e2e/app-boot.spec.ts`, `docs/evidence/task-077/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.routes`, `ui.navigation`, `ui.project-tabs`
- **Accepted Invariants:** Placeholder routes `/app/teams`, `/app/teams/$teamId`, `/app/search`, `/app/calendar`, `/app/projects/$projectId/timeline`, `/app/projects/$projectId/handovers`; sole `routeTree.gen.ts` writer (`A5`). `ProjectLayout`: 5 text tabs (`B03-L2-14`), neutral not-found on (refetch) `404`. `nav-registry.ts`: `Teams`, `Calendar`, `Search` (sidebar, mobile More, header link; 5 mobile tabs; `DEC-018`). Carries: `Owner` via an `account-menu.tsx` display helper (`ROLE_LABELS` unchanged); one-row `Priority: Any` at 1366 px; `whitespace-nowrap` on the dated chip (`due-date.tsx`); padded 390 px `Action needed` tab; rail `aria-describedby` + test; stale `markAll` error cleared; wide unread PNG + poll test; check-in `refused()` awaits refetch; `update-composer-logic.ts` unit tests.
- **Depends On:** TASK-076
- **Regression Checks:** `shell-unit`, `update-composer-unit`, `shell-e2e`, `inbox-e2e`, `my-work-e2e`, `project-tasks-e2e`, `app-boot-e2e`, `shell-ui-gate`, `project-check`
- **Visual Contract:** White shell, 5 text tabs (2 px indigo underline), `Owner` label, one-row 1366 px filters, unwrapped due chips, padded 390 px Inbox tab. Rejected if disabled modules appear, tabs show on hidden projects, `<header>` sits in content, or a carried Low remains.
- **Done when:** Unit tests pass; Playwright proves the new routes behind the session gate, 5 tabs + refetch-404 not-found, Inbox rail/poll/error clear, the check-in wait and each visual carry at 390/1366/1536 px; UI gate and `project-check` pass.
- **Verification:** `unit:shell`, `unit:update-composer`, `e2e:shell`, `e2e:inbox`, `e2e:my-work`, `e2e:project-tasks`, `e2e:app-boot`, `gate:shell`, `project-check`
- **Reopen Conditions:** A later Batch 03 task edits `routeTree.gen.ts`, or tabs show on hidden projects.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Screen bodies (`TASK-088`–`093`), `task-detail-model.ts`, `components/ui/` `transition-all` (Batch 09)
- **Escalation Conditions:** Five tabs overflow at 390 px; scroll inside the tab strip keeping 44 px targets (Lane 2).

### TASK-078: Single SQL visibility predicate, guarded writes v3, coordination domain rules and Worker mounts
- **Requirement:** AC-INT-04 (constraints: AC-01, AC-04, AC-05, AC-INT-03, DEC-020, DEC-022)
- **Risk Level:** R3 (visibility predicate, guarded mutations, Worker mounts)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/permissions/**`, `apps/web/src/lib/files/file-read-scope.ts`, `apps/web/src/lib/inbox/inbox-read-state.ts`, `apps/web/src/lib/inbox/inbox-read.ts`, `apps/web/src/lib/updates/update-commands.ts`, `apps/web/src/db/guarded-*`, `apps/web/src/lib/guarded-mutation.ts`, `apps/web/src/lib/execution/**`, `apps/web/worker/index.ts`, `apps/web/worker/project-plan.ts`, `apps/web/worker/handovers.ts`, `apps/web/worker/search.ts`, `apps/web/worker/coordination.ts`, `apps/web/worker/jobs.ts`, `apps/web/worker/scheduled.ts`, `packages/shared/src/index.ts`, `packages/shared/src/time/**`, `packages/shared/src/handover/**`, `apps/web/tests/unit/working-hours-*`, `apps/web/tests/unit/handover-*`, `apps/web/tests/integration/d1-mutation*`, `apps/web/tests/integration/perm-*`, `apps/web/tests/integration/files-*`, `apps/web/tests/integration/inbox-api-*`, `apps/web/tests/integration/update-normalized-*`, `apps/web/tests/integration/routing*`, `apps/web/tests/helpers/db-mutation-*`, `apps/web/tests/helpers/perm-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/permissions/**`, `apps/web/src/db/guarded-*`, `apps/web/src/lib/files/file-read-scope.ts`, `apps/web/src/lib/inbox/inbox-read-state.ts`, `apps/web/worker/index.ts`
- **Canonical Contract Owners:** `identity.scope`, `data.mutation-guard`, `domain.notifications`, `domain.handover-rules`
- **Accepted Invariants:** Every SQL copy of the `TASK-050` predicate moves into `src/lib/permissions/project-visibility-sql.ts` (`B03-L1-02`) with parity tests over reads, writes, files and inbox. Pure `packages/shared` rules: WIB working hours (`workingHoursBetween`, Mon–Fri `09:00–17:00`) and handover custody transitions; cycles reuse `wouldCreateDependencyCycle`. Guard for `0006`: roots `milestone`, `project_period_kpi`, `handover` (children `handover_task`, `handover_event`, `notification` via `handover_id`), `comment_assignment` (its `notification` child binds `comment_id` through `rootKeyColumn`); `project` updates `update_cadence_days`, `on_hold_review_date` and children `project_team` insert/delete, `project_lifecycle_event`, `project_health_override`, `project_baseline`, `project_baseline_milestone` and new `milestone` inserts; `milestone_task` insert/delete under `milestone` (`<= 25` each); `task_dependency` insert/delete under `task`; `project_update.summary_normalized`, written as `normalizeName(summary)` by `update-commands.ts` on create and edit. Conditions: extend `projectAnchor` and `actor_sees_project` to `project`, `milestone`, `project_period_kpi`, `handover`, `comment_assignment`; extend `GuardedStepRootCondition` with `resourceTable` (`guarded-mutation-batch.ts`, `guarded-mutation.ts`) so `composite` steps support `actor_sees_project`, `project_accepts_task_writes`, `task_in_statuses` and `milestone_in_statuses`; add `actor_in_teams` on `project` update (team delta), `project_owner_in_teams`, `project_owner_approval_satisfied`, `milestone_tasks_done`, `milestone_in_statuses`, `handover_in_statuses`, `handover_receiver_eligible`, `actor_sees_handover`, `comment_assignable` (top-level comment on a task or posted update, writable project). `notifications.ts` and `inbox-read.ts` derive live `resolved` for the 5 new kinds. Pre-mounts `projectPlanApi`, `handoversApi`, `searchApi`, `coordinationApi`, `jobsApi` (`B03-L1-06`); exports `scheduled()` to `worker/scheduled.ts`.
- **Depends On:** TASK-076
- **Regression Checks:** `working-hours-unit`, `handover-unit`, `d1-mutation-tests`, `perm-tests`, `files-tests`, `inbox-api-tests`, `update-normalized-tests`, `routing-tests`
- **Done when:** No project-visibility subquery outside `project-visibility-sql.ts`, except the inverted member-picker `memberSeesProject` in `task-read.ts`, documented as the sole exception in the module header; parity tests match; Fri 16:00 → Wed 16:01 WIB exceeds `24` working hours; a Director removing another team's link fails `actor_in_teams`, dropping the owner's team fails `project_owner_in_teams`; the other new conditions hold true and false in SQL; create and edit store `normalizeName(summary)`; unknown sub-app paths are `404`.
- **Verification:** `unit:working-hours`, `unit:handover`, `int:d1-mutation`, `int:perm`, `int:files`, `int:inbox-api`, `int:update-normalized`, `int:routing`
- **Reopen Conditions:** Duplicate visibility SQL reappears, or a Batch 03 write bypasses the guard.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Endpoints (`TASK-080`–`084`), schema, `wrangler.jsonc` Cron (`DEC-030`)
- **Escalation Conditions:** A condition exceeds 100 bound parameters; split it, never drop the SQL check (Lane 1).

### TASK-079: Batch 02 backend carries (blocker `allowedActions`, `update-suggestions` `rowid`, hygiene and lint)
- **Requirement:** FR-03 (constraints: AC-03, AC-19, DEC-029, `docs/evidence/batch-02/summary.md`)
- **Risk Level:** R3 (blocker authority surface and static lint guards)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/blockers/**`, `apps/web/worker/blockers.ts`, `packages/shared/src/contracts/blockers.ts`, `packages/shared/src/contracts/updates.ts`, `apps/web/src/app/api/blockers.ts`, `apps/web/src/lib/updates/update-suggestions.ts`, `apps/web/eslint.config.js`, `apps/web/tests/unit/guard-*`, `apps/web/tests/integration/blocker-api-*`, `apps/web/tests/integration/update-api-*`, `apps/web/tests/integration/member-admin-suspend.test.ts`, `apps/web/tests/integration/project-api-create.test.ts`, `apps/web/tests/integration/task-api-create.test.ts`, `apps/web/tests/integration/teams-api-commands.test.ts`, `OBSERVABILITY.md` (`p1` edit), `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/blockers/**`, `apps/web/worker/blockers.ts`, `apps/web/eslint.config.js`
- **Canonical Contract Owners:** `domain.blockers`, `api.blockers`, `quality.static-guards`
- **Accepted Invariants:** Blocker responses carry server-computed `allowedActions: { edit, mitigate, resolve }` from `blocker-authority.ts` (`TASK-073`). `update-suggestions.ts` breaks `task_activity` ties by `rowid` (`B03-L1-08`). `personSchema` (`contracts/updates.ts`) rejects empty trimmed names. The lint rule (`B03-L1-10`) flags two literal `.select({ ... })` properties reading one column name inside an inline `db.batch([ ... ])` unless aliased via ``sql`...`.as(...)``; spread or imported maps are out of scope. Proto cases in the six `f3827a9` files assert `ok === false`. `p1` adds the `worker/files.ts` line `"file object size differs from its revision <requestId> <revisionId>"` to `OBSERVABILITY.md`.
- **Depends On:** TASK-076
- **Regression Checks:** `blocker-api-tests`, `update-api-tests`, `member-admin-tests`, `project-api-tests`, `task-api-tests`, `teams-api-tests`, `guard-unit`, `typecheck`, `lint`
- **Done when:** `allowedActions` matches write authority per role and state; same-second `done` rows pick the latest `rowid`; an empty name fails; `guard-lint-rules` flags an unaliased duplicate and passes an aliased one; proto cases assert `ok`; `lint`/`typecheck` pass.
- **Verification:** `int:blocker-api`, `int:update-api`, `int:member-admin`, `int:project-api`, `int:task-api`, `int:teams-api`, `unit:guard`, `typecheck`, `lint`
- **Reopen Conditions:** Blocker `allowedActions` disagrees with server authority.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Task `raiseBlocker` (`TASK-083`), dropping `blockerRights` (`TASK-091`), sequence column (deferred)
- **Escalation Conditions:** The lint rule flags existing code falsely; narrow the selector to inline `select({ ... })` in `db.batch([ ... ])` (Lane 1).

### TASK-080: D1 outbox dispatcher, queued-work authorization rechecks and scheduled maintenance jobs
- **Requirement:** AC-INT-02 (constraints: AC-02, AC-INT-12, DEC-022, DEC-027, `ADR-0001`)
- **Risk Level:** R3 (async authorization revocation rechecks and R2/D1 cleanup)
- **Job:** implementation
- **Capability:** `cloudflare` (D1, R2), `application-security`, `workers-best-practices`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/jobs/**`, `apps/web/worker/jobs.ts`, `apps/web/worker/scheduled.ts`, `packages/shared/src/contracts/jobs.ts`, `apps/web/src/app/api/jobs.ts`, `apps/web/tests/integration/jobs-*`, `apps/web/tests/helpers/jobs-*`, `ARCHITECTURE.md`, `OBSERVABILITY.md` (`p1` edit), `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/jobs/**`, `apps/web/worker/scheduled.ts`
- **Canonical Contract Owners:** `domain.jobs`, `api.jobs`
- **Accepted Invariants:** `worker/scheduled.ts` runs 4 bounded (`<= 50` rows), idempotent jobs, each writing `job_run` (`B03-L1-04`). (1) `outbox_dispatch`: `pending` events with `attempt_count < 5`; ignores `payload_json`: actor from `audit_event` by `mutation_id`, project by live join on `resource_type`/`resource_id`; project roots re-check active `member` + `project-visibility-sql.ts`, `team`/`member`/`daily_checkin` re-check active `member` (`owner` for `team`/`member`). Authorized: receipt `dispatched` for the in-app consumer `in_app` (its only Batch 03 effect; `// lazy:` Batch 05–08 consumers reuse this recheck); else `skipped_unauthorized` with zero effect; both mark the event `dispatched` in the same batch (`AC-02`, `AC-INT-12`). (2) `handover_escalation`: per handover one `db.batch()` whose `UPDATE handover SET escalated_at, last_mutation_id WHERE id = ? AND status = 'offered' AND escalated_at IS NULL` gates the `handover_event` and `handover_escalated` inserts on that stamp (no duplicates across overlapping runs); recipients (receiving-team `Director`/`CTO`, `owner`) re-checked in SQL; no `audit_event` (actor `NOT NULL`). (3) `orphan_upload_cleanup`: staging keys and `uploading|failed` reservations older than `24 h`, never a `file_revision` key. (4) `ephemeral_retention_cleanup` (`DEC-027`): reuses `purgeExpiredAuthRows` and `purgeExpiredMutationReceipts`; deletes only `pending` invitations expired over `30 d`. `owner`-only `GET /api/v1/jobs`, `POST /api/v1/jobs/:jobName/run` (else `403`).
- **Depends On:** TASK-078
- **Regression Checks:** `jobs-tests`, `files-tests`, `perm-tests`, `d1-mutation-tests`
- **Done when:** `worker.scheduled(createScheduledController(), env, ctx)` tests prove: revocation before dispatch gives `skipped_unauthorized` and no effect; repeats add nothing; `23.5` working hours do not escalate, `24.1` across a weekend escalate once with two overlapping runs; a `25 h` failed key goes, an attached revision stays; `31 d` sessions, receipts and pending invitations go, `audit_event` and accepted invitations stay; non-owner `/api/v1/jobs*` is `403`.
- **Verification:** `int:jobs`, `int:files`, `int:perm`, `int:d1-mutation`
- **Reopen Conditions:** A queued job acts for a revoked actor, deletes an attached R2 file, or deletes `audit_event`.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Queues/hosted Cron (`DEC-030`), email/push, manual hard purge (Batch 07)
- **Escalation Conditions:** R2 delete fails mid-batch; delete the R2 key before the D1 reservation so retries stay idempotent (Lane 1).

### TASK-081: Milestones, baselines, deterministic progress, WIB health, 7-day override and project lifecycle/teams API
- **Requirement:** AC-05 (constraints: AC-01, AC-15, DEC-020, DEC-022, DEC-024)
- **Risk Level:** R3 (`requiresOwnerApproval`, baseline audit, health override, project teams)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/milestones/**`, `apps/web/src/lib/health/**`, `apps/web/src/lib/projects/**`, `apps/web/worker/project-plan.ts`, `apps/web/worker/projects.ts`, `packages/shared/src/contracts/milestones.ts`, `packages/shared/src/contracts/projects.ts`, `apps/web/src/app/api/milestones.ts`, `apps/web/src/app/api/projects.ts`, `apps/web/tests/integration/milestone-api-*`, `apps/web/tests/integration/health-api-*`, `apps/web/tests/integration/project-api-*`, `apps/web/tests/helpers/milestone-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/milestones/**`, `apps/web/src/lib/health/**`, `apps/web/src/lib/projects/**`
- **Canonical Contract Owners:** `domain.milestones`, `domain.health`, `domain.projects`, `api.milestones`, `api.projects`
- **Accepted Invariants:** New routes sit on the pre-mounted `projectPlanApi`; `worker/projects.ts` keeps list, detail and summary. Guarded writes (`Idempotency-Key`, `expectedVersion`, `actor_sees_project`, audit, outbox); reads via `project-visibility-sql.ts` (hidden = `404`). `POST .../lifecycle` (`B03-L2-03`): `Start`/`Resume` `422` while `needs_owner = 1`; finite `Complete` derives `deliverables_accepted` from verified milestones, retainer `Complete` needs `deliverablesAccepted: true` + reason. `PUT .../teams` (`B03-L2-02`): `actor_in_teams` on the delta + `project_owner_in_teams`; `422` on a closed project or empty list. `GET/POST .../baselines` (`createBaselineRevision`, reason, `project_owner_approval_satisfied`, `B03-L2-04`); `GET .../milestones` (`buildProjectProgressReport`, next milestone); `POST .../milestones/:id/verify` (leader, `milestone_tasks_done`, `B03-L2-05`); `PUT .../milestones/:id/tasks` (`<= 25` adds and removes; `422` if a task is in another milestone); `POST`/`PATCH .../period-kpis` (`null` → `"Unknown"`). `GET .../health` wraps `computeProjectHealth` (`Unknown` for an empty `draft`, none when closed) + override + history; `POST .../health/override` (leader, reason, `7` days, `422` when closed, `B03-L2-07`). List, detail and summary add live health, progress/KPIs, next milestone, portfolio counts, `computedAt`.
- **Depends On:** TASK-078
- **Regression Checks:** `milestone-api-tests`, `health-api-tests`, `project-api-tests`, `perm-tests`, `d1-mutation-tests`
- **Done when:** Tests prove `20/30/50` (`50%`) → `v2` `+25` (`40%`, `v1` immutable); `requiresOwnerApproval` `403` for `Director`/`CTO`, pass for `owner`; `Staff` `403` on leader writes; a Delivery Director dropping Design is `403`; verify `422` on an incomplete required task; `Resume` with `needs_owner = 1` is `422`; retainer completes only with `deliverablesAccepted` and shows `"Unknown"`, no `%`; health reaches all 3 states and `Unknown`; override keeps base health, expires, is `422` when closed; hidden project `404`.
- **Verification:** `int:milestone-api`, `int:health-api`, `int:project-api`, `int:perm`, `int:d1-mutation`
- **Reopen Conditions:** Historical baselines mutate, `Staff` verifies or overrides, or a retainer outputs `0–100%`.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Scope-change intake (Batch 06), client snapshots (Batch 04), reopen invalidation (`TASK-083`)
- **Escalation Conditions:** Directory health summary misses local p95; batch it into one aggregation query (Lane 1).

### TASK-082: Cross-team handover lifecycle and assigned comments Web API
- **Requirement:** AC-04 (constraints: AC-01, AC-14, DEC-020, DEC-022)
- **Risk Level:** R3 (cross-team custody authority and scoped notifications)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/handovers/**`, `apps/web/src/lib/comments/comment-assignment.ts`, `apps/web/src/lib/comments/comment-read.ts`, `apps/web/worker/handovers.ts`, `apps/web/worker/comments.ts`, `packages/shared/src/contracts/handovers.ts`, `packages/shared/src/contracts/comments.ts`, `apps/web/src/app/api/handovers.ts`, `apps/web/src/app/api/comments.ts`, `apps/web/tests/integration/handover-api-*`, `apps/web/tests/integration/comment-assignment-*`, `apps/web/tests/helpers/handover-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/handovers/**`, `apps/web/src/lib/comments/comment-assignment.ts`
- **Canonical Contract Owners:** `domain.handovers`, `api.handovers`, `domain.comment-assignments`
- **Accepted Invariants:** Handovers (`B03-L2-08`): `GET/POST /api/v1/projects/:projectId/handovers`, `GET/PATCH /api/v1/handovers/:handoverId`, `POST .../offer`, `/request-changes`, `/acknowledge`, `/close`, `/cancel`. Both teams participate and linked tasks belong to the project (`422` else); sender custody in `draft`, `offered`, `changes_requested` (service + CHECK). Authority (leader = `Director`/`CTO` of that team, or `owner`): create by any member who sees the project; `offer` by a sending leader; `acknowledge` (custody moves), `request-changes` (reason) and `close` (after `acknowledged`) by a receiving leader; `cancel` before `acknowledged` by the creator of a `draft` or a sending leader; others `403`. Transitions log `handover_event`, audit, outbox, notifications (`handover_offered`, `handover_changes_requested`, `handover_acknowledged`) and return `allowedActions`. Assigned comments (`B03-L2-10`): `POST /api/v1/comments/:commentId/assign` (`comment_assignable`), `/assignment/acknowledge` (assignee or leader), `/resolve`, `/reopen` (assignee, assigner or leader; reopen reason); others `403`; replies, draft-update comments and closed projects `422`; the comment and task never change; one `comment_assigned` item. `GET .../comments` adds assignment state + `allowedActions`. Hidden = `404`.
- **Depends On:** TASK-078
- **Regression Checks:** `handover-api-tests`, `comment-assignment-tests`, `comment-api-tests`, `inbox-api-tests`, `perm-tests`
- **Done when:** Tests walk `draft → offered → changes_requested → offered → acknowledged → closed` and `cancel`, custody moving only on `acknowledge`; a sending leader acknowledging, receiving `Staff` acting and a receiving leader offering are `403`; a non-participating team is `422`; hidden project `404`; an assigned comment walks each role rule with thread and task unchanged while Inbox `resolved` toggles; assigning a reply is `422`; replays and `409` hold.
- **Verification:** `int:handover-api`, `int:comment-assignment`, `int:comment-api`, `int:inbox-api`, `int:perm`
- **Reopen Conditions:** Custody shifts before `Acknowledge`, or resolving an assigned comment mutates task status.
- **Rollback/Migration State:** Local only
- **Non-Scope:** `24 h` escalation (`TASK-080`), handover UI (`TASK-090`), client handover (Batch 04)
- **Escalation Conditions:** Notification targets include the actor; deduplicate and exclude `actor.id` (Lane 1).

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), and [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`).
