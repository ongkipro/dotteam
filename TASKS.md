# Tasks — dotteam

Updated: 2026-12-21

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
| 2.4 | `TASK-066` ‖ `TASK-067` | 066 → 067 | `src/lib/dev-seed/**`, `prepare-state.mjs`: 066; `components/execution/**`: 067 |
| 2.5 | `TASK-068` ‖ `TASK-069` ‖ `TASK-070` | 068 → 069 → 070 | one route/feature folder each; `app-boot.spec.ts` `hasScreen` patches by `p1` |
| 2.6 | `TASK-071` ‖ `TASK-072` ‖ `TASK-073` | 071 → 072 → 073 | `features/task-detail/**`: 073 (after 068) |
| 2.7 | `TASK-074` | 074 | written by `p1` |

Tranche A (`TASK-054`–`062`) is archived in [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md). Tranche B (`TASK-063`–`074`, Waves 2.3–2.7) moved verbatim from the staged [`docs/research/2026-12-20-batch-02-tranche-b.md`](docs/research/2026-12-20-batch-02-tranche-b.md) (`DEC-031` (6)). Batch 01 carries explicitly kept deferred (not owned by any Batch 02 task):
`TASK-052` end-to-end runs leaving `Synthetic Team <id>` rows in the local e2e
state, the `TASK-032` `tw-animate-css` import and transient `.dev.vars` copy
under `dist/` (local preview only, never tracked), and the `TASK-043`
`viewport-fit=cover` meta. Queued-work rechecks after removal stay in Batch 03.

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

### TASK-063: Task transitions, evidence and checklist Web API (review gate)
- **Requirement:** AC-03 (constraints: AC-05, AC-INT-03, AC-INT-04, DEC-020, DEC-022, `docs/spec/02` §Execution and state, `docs/spec/09` domain-rule defaults)
- **Risk Level:** R3 (review authority and D1 atomicity)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/tasks/**`, `apps/web/worker/tasks.ts`, `packages/shared/src/contracts/tasks.ts`, `apps/web/src/app/api/tasks.ts`, `apps/web/tests/integration/task-flow-*`, `apps/web/tests/helpers/task-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/tasks/**`
- **Canonical Contract Owners:** `domain.task-flow`, `api.tasks`
- **Accepted Invariants:** `POST /api/v1/tasks/:taskId/transitions` `{ to, reason?, expectedVersion }` decides authority with `transitionTask` from `packages/shared` (`TASK-003` defaults; required checklist items enter it as one aggregate `{ kind: "checklist", required: hasRequired, completed: allRequiredComplete }` evidence item, never one item per row) and re-checks gates in SQL on the guarded `task` update: `task_in_statuses` for the source status always, `task_has_ready_evidence` on submit, `task_no_open_required_blocker` and `task_criteria_satisfied` on accept; a failed gate is `422 TRANSITION_REJECTED` with `reason` naming it, an authority refusal `403`; `request_changes` keeps assignee and evidence. Children: `task_activity` (`status_changed`, from, to, reason) and notifications — `review_requested` to the designated reviewer, else the accountable owner (`B02-L2-06`); `changes_requested`, `task_accepted`, `task_reopened` to the assignee; never the actor. Evidence by the assignee or a leader: `POST /api/v1/tasks/:taskId/evidence` (`external_url` http(s) ≤ 2048, or `file_revision` of a live file the actor created, else `422`) and `POST …/evidence/:evidenceId/withdraw` (adder or leader, task in `backlog`/`ready`/`in_progress`, history kept, `B02-L2-08`). Checklist `POST`/`PATCH`/`DELETE /api/v1/tasks/:taskId/checklist[/:itemId]` per `B02-L2-07`. Every write: `Idempotency-Key`, `expectedVersion`, `actor_sees_project`, `project_accepts_task_writes`, audit, outbox.
- **Depends On:** TASK-058, TASK-060, TASK-061
- **Regression Checks:** `task-flow-tests`, `task-api-tests`, `blocker-api-tests`, `files-tests`, `d1-mutation-tests`
- **Done when:** Tests walk triage → start → submit → request changes → submit → accept → reopen with expected rows; submit with no, only withdrawn, or only tombstoned-file evidence is `422 TRANSITION_REJECTED`; a Staff assignee accepting is `403`; accept with an open required blocker is `422` and with only a non-required one succeeds; a designated Staff reviewer may accept; two simultaneous accepts give one `done` and one `409`; a concurrent withdrawal makes submit write nothing; attaching another member's file is `422`; checklist edits in `in_review` are `422`; each notification reaches only its stated recipient.
- **Verification:** `int:task-flow`, `int:task-api`, `int:blocker-api`, `int:files`, `int:d1-mutation`
- **Reopen Conditions:** A task reaches `in_review` without ready evidence or `done` with an open required blocker.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Dependencies and dependent-completion invalidation (Batch 03), milestones, GitHub evidence (Batch 05), bulk transitions
- **Escalation Conditions:** `transitionTask` and an SQL gate disagree; the shared rule wins and SQL is fixed through Lane 1.

### TASK-064: Project updates and daily check-in Web API (no duplicate reporting)
- **Requirement:** AC-04 (constraints: AC-03, AC-14, AC-15, DEC-013, DEC-020, DEC-022 (5), `docs/spec/04` §Synchronization boundaries)
- **Risk Level:** R3 (scoped reads of personal records)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/updates/**`, `apps/web/src/lib/checkins/**`, `apps/web/worker/updates.ts`, `packages/shared/src/contracts/updates.ts`, `apps/web/src/app/api/updates.ts`, `apps/web/tests/integration/update-api-*`, `apps/web/tests/integration/checkin-api-*`, `apps/web/tests/unit/checkin-*`, `apps/web/tests/helpers/update-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/checkins/**`
- **Canonical Contract Owners:** `domain.updates`, `domain.checkins`, `api.updates`
- **Accepted Invariants:** Updates (`B02-L2-15`): a member who sees the project creates a draft (`POST /api/v1/projects/:projectId/updates`: WIB `periodStart` ≤ `periodEnd` ≤ 31 days apart, `summary`, `activeWork`, `nextSteps`, `completedTaskIds` of that project), edits it and posts it (`POST /api/v1/updates/:updateId/post`); drafts are visible only to their author; the author amends a posted update (`PATCH`, `expectedVersion`), each post and amendment appending a revision readable to the project. `GET …/updates/suggestions?periodStart&periodEnd` returns tasks with a `done` transition in the period (from `task_activity`) and the open blockers as live references. `GET /api/v1/projects/:projectId/updates` and `GET /api/v1/updates` list posted updates under the predicate. Check-ins (`B02-L2-16`): `GET /api/v1/checkins/today` returns the server WIB date, `promptOpen` (16:30 WIB Monday–Friday, none yet), the auto list (tasks whose status changed that WIB day with the user as actor or assignee) and any check-in; `PUT /api/v1/checkins/today` creates or, the same WIB day with `expectedVersion`, amends it (`note` ≤ 1000, task references stored); `GET /api/v1/checkins?userId=` serves author, `owner` and a Director/CTO sharing a team (else `404`), dropping references the reader cannot see. Writes are guarded and audited; no notification.
- **Depends On:** TASK-060, TASK-061
- **Regression Checks:** `update-api-tests`, `checkin-api-tests`, `checkin-unit`, `perm-tests`
- **Done when:** With `done` transitions seeded as `status_changed` activity through the `TASK-057` builder (the live `TASK-063` → `TASK-064` path is proved in `TASK-074`), tests prove a task accepted in the period appears in suggestions and in its assignee's auto list without manual entry; a hidden project's tasks never appear; drafts are `404` to others; an amendment keeps revision 1 and adds 2; a second check-in the same WIB day amends; an instant after 17:00 UTC falls on the next WIB date; another team's Director gets `404`; the unit test fixes `promptOpen` at 16:29, 16:30 and on Saturday.
- **Verification:** `int:update-api`, `int:checkin-api`, `unit:checkin`, `int:perm`
- **Reopen Conditions:** A member must retype work the records hold, or a check-in reveals a hidden task.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Weekly summary and missing check-ins (Batch 03, `B02-L2-20`), decisions, handover, reminders, attachments
- **Escalation Conditions:** Auto-population needs history `task_activity` lacks; resolve through Lane 1 inside the activity model, never by manual entry.

### TASK-065: Inbox and My Work read API
- **Requirement:** AC-14 (constraints: AC-03, AC-04, AC-15, AC-INT-12, DEC-013, `docs/spec/02` §Project communication operating model, `docs/spec/06` §Notifications)
- **Risk Level:** R3 (notification and count leakage)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/inbox/**`, `apps/web/src/lib/my-work/**`, `apps/web/worker/inbox.ts`, `packages/shared/src/contracts/inbox.ts`, `apps/web/src/app/api/inbox.ts`, `apps/web/tests/integration/inbox-api-*`, `apps/web/tests/integration/my-work-api-*`, `apps/web/tests/helpers/inbox-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/inbox/**`
- **Canonical Contract Owners:** `domain.inbox-read`, `domain.my-work`, `api.inbox`
- **Accepted Invariants:** `GET /api/v1/inbox?tab=action|updates` lists the caller's notifications newest first, joining sources at read time (`B02-L2-17`): an item whose project fails the predicate now is omitted, titles come from current rows, and action items carry a derived `resolved` (review request: task left `in_review`; assignment: no longer the caller's or the task is `done`/`canceled`; changes requested: the task `version` moved past the notification's `source_version` through a later `status_changed` to `in_review`, `done` or `canceled`; blocker: resolved or reassigned). `GET /api/v1/inbox/unread-count` counts the same visible set. `POST /api/v1/inbox/:notificationId/read` and `POST /api/v1/inbox/read-all` set `read_at` once through a conditional update on `recipient_user_id` = actor and an active member, idempotent, unaudited (`B02-L1-02`); another user's id is `404`. `GET /api/v1/me/work` returns the caller's non-terminal assigned tasks in visible projects plus the review queue (`B02-L2-06`), each grouped (`review`, `overdue`, `today`, `next_7_days`, `later`, `no_date`, `not_ready`) against today in WIB (`B02-L2-19`), at most 200 rows with `truncated`.
- **Depends On:** TASK-060, TASK-061, TASK-062
- **Regression Checks:** `inbox-api-tests`, `my-work-api-tests`, `perm-tests`
- **Done when:** Tests prove that after removal from a team the item and its count disappear on the next request; marking a hidden item read is `404`; equal events yield one row; `resolved` per kind; read ≠ resolved; groups at the 17:00 UTC WIB boundary; unread count equals visible unread items.
- **Verification:** `int:inbox-api`, `int:my-work-api`, `int:perm`
- **Reopen Conditions:** A title, snippet or count survives access loss.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Due reminders and escalations (Batch 03 dispatcher), mute/digest, email/push, saved views
- **Escalation Conditions:** The read-time join misses the local p95; resolve through Lane 1 with an index (A3), never a cached title.

### TASK-066: Synthetic seed v2 for daily execution
- **Requirement:** AC-03 (constraints: AC-04, AC-14, DEC-006, DEC-030)
- **Risk Level:** R3 (writes auth-bound records)
- **Job:** implementation
- **Capability:** `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/dev-seed/**`, `apps/web/tests/e2e/prepare-state.mjs`, `apps/web/tests/e2e/helpers/seed-*`, `apps/web/tests/integration/seed-*`, `apps/web/tests/unit/seed-*`, `apps/web/tests/helpers/seed-*`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/dev-seed/**`
- **Canonical Contract Owners:** `dev.synthetic-seed`
- **Accepted Invariants:** Extends `seed-synthetic.ts` only through the Batch 02 services, acting as each persona (transport `cli`); Batch 01 counts stay; seed order may change so a task is assigned to the Ops Director before suspension (Needs reassignment). Dataset (`example.test`): ≥ 120 tasks on ≥ 3 `draft` projects in every status and priority, overdue, due today, undated, canceled and reopened tasks, a 200-character title, a task `in_review` with a designated Staff reviewer, open required, open critical and resolved blockers, URL and file evidence (one withdrawn), comments with replies and mentions giving each persona unread inbox items, two posted updates (one amended) and one check-in. Idempotent (a persona with any check-in gets none); refuses foreign data as `TASK-041` does.
- **Depends On:** TASK-060, TASK-061, TASK-062, TASK-063, TASK-064, TASK-065
- **Regression Checks:** `seed-tests`, `seed-unit`, `task-api-tests`
- **Done when:** Seeding twice gives identical counts; through the APIs Ops Staff sees no Delivery task, comment, blocker, update or notification; the CLI against a temporary persist directory exits 0 twice with equal counts; `prepare-state.mjs` seeds after migrating.
- **Verification:** `int:seed`, `unit:seed`, `int:task-api`
- **Reopen Conditions:** A screen task needs a state the seed cannot produce through services.
- **Rollback/Migration State:** Local only; delete the persist directory.
- **Non-Scope:** Real data, screens, lifecycle changes
- **Escalation Conditions:** A file upload cannot run under `getPlatformProxy`; resolve through Lane 1 with URL evidence plus one R2 fixture written through the same service.

### TASK-067: Daily-execution UI kit (task labels, row and card, person picker, comment thread)
- **Requirement:** AC-17 (constraints: AC-04, AC-14, DEC-009, DEC-029, `docs/spec/03` §Kanban, §Drawer/dialog)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `shadcn-ui`, `admin-dashboard`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/execution/**`, `apps/web/tests/unit/execution-kit-*`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.execution-kit`, `ui.comment-thread`
- **Accepted Invariants:** Components use only `src/app/api/` hooks and `format.ts`: `TaskStatusLabel` (text + dot, `TASK_STATUS_LABELS`), `PriorityLabel` (fixed labels with a functional `lucide-react` icon, `B02-L2-18`), `BlockedLabel`, `DueDate` (WIB; overdue excludes `done`/`canceled`), `TaskRow` and `TaskCard` (title, status, priority, assignee or Unassigned/Needs reassignment, due date, Blocked), `PersonPicker` (keyboard combobox over `…/people`), `CommentThread` (oldest first, one reply level, text with mention chips) and `CommentComposer` (project people only, one idempotency key per draft, pending/failed/saved, text kept on failure). Pure helpers live in `components/execution/logic/`.
- **Depends On:** TASK-055, TASK-060, TASK-062
- **Regression Checks:** `execution-kit-unit`, `typecheck`, `lint`, `project-check`
- **Visual Contract:** White rows and cards, muted status dot, no colored backgrounds; consuming screens prove rendering. Rejected if a `Sparkles` icon, color-only status or HTML-rendered comment appears.
- **Done when:** Unit tests fix label text, priority order, overdue/today/undated at the WIB boundary, `<script>` staying text in a comment and composer key reuse on retry; the other checks pass.
- **Verification:** `unit:execution-kit`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A screen re-implements a kit component locally.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Screens, drag-and-drop, rich text
- **Escalation Conditions:** A component needs a new dependency; resolve through Lane 1 (B02-L1-04).

### TASK-068: UI-06 Task detail (fields, checklist, evidence, review actions, activity)
- **Requirement:** UI-06 (constraints: AC-03, AC-16, AC-17, DEC-022, DEC-029, `docs/spec/04` UI-06)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.tasks.$taskId.tsx`, `apps/web/src/app/features/task-detail/**`, `apps/web/tests/e2e/task-detail-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-068/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.task-detail`
- **Accepted Invariants:** One `TaskDetail` renders `/app/tasks/$taskId` and `TaskDetailSheet` (right `Sheet` ≥ 1024 px, full screen below 768 px, opened by `?task=<id>`, focus returns on close). Order: title, status, priority, Blocked → assignee, reviewer, dates → checklist → evidence → activity (blockers and comments from `TASK-073`). Actions only from `allowedActions`: Start, Submit for review (lists ready evidence; disabled with the reason when none), Request changes (optional reason), Accept, Reopen and Cancel (reason required), triage/assign and edit for leaders. Evidence: add URL, upload (`POST /api/v1/files` then link; a failed upload is never listed), withdraw with confirmation. One idempotency key per open dialog; `409` reloads and shows what changed; `422 TRANSITION_REJECTED` shows the gate inline; no optimistic success; hidden ids get the neutral not-found.
- **Depends On:** TASK-063, TASK-066, TASK-067
- **Regression Checks:** `task-detail-e2e`, `task-detail-ui-gate`, `project-check`
- **Visual Contract:** Status, priority and Blocked as separate labelled values; evidence rows show filename, size, type or URL host. States: loading, not found, needs reassignment, no evidence, gate refusal, conflict, upload failed, read-only `done`. Rejected if a progress bar, colored status fill, dead action or an Accept button for a Staff assignee appears.
- **Done when:** Playwright with seeded personas proves Staff start → URL evidence → submit, submit refused without evidence, a Director requesting changes then accepting, no Accept for the Staff assignee, reopen needing a reason, a failed upload leaving no evidence row, and drawer/full-page parity with focus return at 390, 1366 and 1536 px; the UI gate passes.
- **Verification:** `e2e:task-detail`, `gate:task-detail`, `project-check`
- **Reopen Conditions:** The screen offers an action the API refuses for that role or state.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Blockers and comments (`TASK-073`), dependencies, time tracking
- **Escalation Conditions:** The drawer and full page diverge; resolve through Lane 2 with one component.

### TASK-069: UI-04 Project updates, `/app/updates` roll-up and UI-01 daily sections
- **Requirement:** UI-04 (constraints: AC-04, AC-15, AC-17, DEC-018, DEC-022, `docs/spec/04` §Synchronization boundaries)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.updates.tsx`, `apps/web/src/app/routes/app.updates.tsx`, `apps/web/src/app/features/project-updates/**`, `apps/web/src/app/features/workspace-overview/**`, `apps/web/tests/e2e/project-updates-*`, `apps/web/tests/e2e/workspace-overview-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-069/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-updates`, `ui.workspace-overview`
- **Accepted Invariants:** Updates tab: open blockers (live references) above a feed of posted updates (period, author, summary, completed tasks linking to UI-06, active work, next steps, "Amended" with revisions, `CommentThread`); the composer drafts from suggestions (completed tasks pre-checked and removable, blockers referenced, never retyped), saves and posts. `/app/updates`: posted updates across visible projects and "My check-ins" from the same records. UI-01 adds "My next work" (top 5 of `/api/v1/me/work`) and "Latest updates" (5) (`B02-L2-22`); `TASK-045` counts and invariants stay.
- **Depends On:** TASK-059, TASK-064, TASK-065, TASK-066, TASK-067
- **Regression Checks:** `project-updates-e2e`, `workspace-overview-e2e`, `project-updates-ui-gate`, `workspace-overview-ui-gate`, `project-check`
- **Visual Contract:** Basecamp-style chronological feed on white. States: no updates, draft saved, posted, amended, conflict, empty suggestions. Rejected if a free-text completed-work field, chat bubbles, KPI tiles or a client-publish label appears.
- **Done when:** Playwright proves a Staff draft prefilled with the seeded accepted task, post, amend with history, a comment with a mention, the roll-up visible to a Director of that team and not to Ops Staff, and both UI-01 sections with Overview counts unchanged; the UI gate passes.
- **Verification:** `e2e:project-updates`, `e2e:workspace-overview`, `gate:project-updates`, `gate:workspace-overview`, `project-check`
- **Reopen Conditions:** A member types a completed-task list the records already hold.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Weekly summary, decisions, handover cards (Batch 03), check-in authoring (`TASK-071`)
- **Escalation Conditions:** The feed needs data the API lacks; omit it and resolve through Lane 2.

### TASK-070: Inbox screen and unread count
- **Requirement:** AC-14 (constraints: AC-04, AC-16, AC-17, DEC-032 (6), `docs/spec/02` §Project communication operating model)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.inbox.tsx`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/features/shell/**` (unread count only), `apps/web/tests/e2e/inbox-*`, `apps/web/tests/e2e/app-boot.spec.ts`, `docs/evidence/task-070/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.inbox`
- **Accepted Invariants:** `/app/inbox` tabs Action needed and Updates; rows show kind, current source title, project, actor, WIB time, unread and Resolved labels; opening marks read and deep-links (task → `/app/tasks/$taskId`, update → project Updates); Mark all read. The Inbox nav item and mobile tab show the unread count as text, hidden at 0, polled every 30 s in the foreground and on focus (`DEC-032` (6)). Because the shell now polls, `app-boot.spec.ts` replaces `networkidle` with an explicit ready assertion per route.
- **Depends On:** TASK-055, TASK-065, TASK-066
- **Regression Checks:** `inbox-e2e`, `app-boot-e2e`, `inbox-ui-gate`, `project-check`
- **Visual Contract:** Unread shown by weight and a labelled dot, never color alone. States: empty per tab, loading, error, all read, resolved. Rejected if a bell, red badge, toast stream or a count for hidden items appears.
- **Done when:** Playwright proves a mention appears once, opening it marks read without resolving the task review, removal from the team drops item and count on the next refetch (triggered by focus or `page.clock`, never a real 30 s wait), Mark all read, and `app-boot` passing 5 of 5 repeats; the UI gate passes.
- **Verification:** `e2e:inbox`, `e2e:app-boot`, `gate:inbox`, `project-check`
- **Reopen Conditions:** The count or a title survives access loss.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Preferences, push, email, reminders
- **Escalation Conditions:** Polling breaks a geometry or test budget; resolve through Lane 1 with focus-based refetch.

### TASK-071: UI-05 My Work with daily check-in
- **Requirement:** UI-05 (constraints: AC-03, AC-04, AC-16, AC-17, DEC-013, DEC-022 (5))
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.work.tsx`, `apps/web/src/app/features/my-work/**`, `apps/web/src/app/features/daily-checkin/**`, `apps/web/tests/e2e/my-work-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`, and the `/app/work` placeholder screenshot moves to a route still on the placeholder or is dropped when none remains), `docs/evidence/task-071/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.my-work`, `ui.daily-checkin`
- **Accepted Invariants:** API groups in order Needs my review, Overdue, Due today, Next 7 days, Later, No due date, Not ready; empty groups hidden; `TaskRow` ≥ 768 px, `TaskCard` below; quick actions Start (own Ready task) and Open; a row opens `TaskDetailSheet` via `?task=` keeping scroll; refetch after any task write. Check-in card: today's auto list as read-only links, optional note, Submit or Amend, emphasized when `promptOpen`, "Checked in at HH:mm WIB"; no free-text task list (`B02-L2-16`).
- **Depends On:** TASK-066, TASK-067, TASK-068
- **Regression Checks:** `my-work-e2e`, `my-work-ui-gate`, `project-check`
- **Visual Contract:** Dense white list; My Work accent only as a contextual indicator (`docs/spec/03`). States: loading, nothing assigned, all caught up, truncated, check-in submitted, amended, failed. Rejected if a leaderboard, activity count, invented metric or second task list inside the check-in appears.
- **Done when:** Playwright proves Staff groups from the seed, Start without leaving the page, drawer focus return, check-in submit then amend, a Director's review queue, and cards at 390 px; the UI gate passes.
- **Verification:** `e2e:my-work`, `gate:my-work`, `project-check`
- **Reopen Conditions:** My Work lists a task the API would hide or omits an assigned non-terminal task.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Saved views, bulk actions, calendar
- **Escalation Conditions:** The group order conflicts with `docs/spec/04`; resolve through Lane 2.

### TASK-072: Project tasks list, Kanban board and create task
- **Requirement:** FR-04 (constraints: AC-03, AC-17, DEC-020, `docs/spec/03` §Kanban)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.tasks.tsx`, `apps/web/src/app/features/project-tasks/**`, `apps/web/tests/e2e/project-tasks-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-072/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-tasks`
- **Accepted Invariants:** Validated URL search surviving refresh and Back: `view` (`list`/`board`), `status`, `assignee`, `priority`, `q`, `task`. List: `DataTable` (Title, Status, Priority, Assignee, Due, Updated) ≥ 768 px, cards below. Board ≥ 1024 px: Backlog, Ready, In progress, In review, Done (Canceled behind a toggle); moves call the transition command through "Move to" (keyboard, touch) and native drag on fine pointers; a gated target opens its evidence or reason dialog; disallowed targets are disabled with the reason (`B02-L2-11`); mobile shows the list with status actions. "New task" for anyone who sees the project, assignee and reviewer fields only for leaders, one idempotency key, inline `422`/`409`.
- **Depends On:** TASK-066, TASK-067, TASK-068
- **Regression Checks:** `project-tasks-e2e`, `project-tasks-ui-gate`, `project-check`
- **Visual Contract:** White cards, muted column headers with counts of loaded cards, status dot and priority icon. States: loading, empty project, filtered empty, gate refusal, conflict. Rejected if a drag-only move, colored column fills, sideways page scroll at 390 px or assignee fields for Staff appear.
- **Done when:** Playwright proves filters surviving refresh and Back, Staff creating a Backlog task without assignee fields, a Director creating an assigned task, Ready → In progress by menu and by drag, a drag to In review without evidence showing the refusal, and Ops Staff getting not-found on a Delivery project; the UI gate passes at three widths.
- **Verification:** `e2e:project-tasks`, `gate:project-tasks`, `project-check`
- **Reopen Conditions:** A move bypasses the transition command or shows a task the API hides.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Swimlanes, WIP limits, bulk moves, saved views
- **Escalation Conditions:** Native drag fails an accessibility check; keep the menu path and resolve through Lane 2.

### TASK-073: UI-06 blockers panel and comment thread on task detail
- **Requirement:** UI-06 (constraints: AC-03, AC-04, AC-14, AC-17, DEC-022)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/task-detail/**`, `apps/web/tests/e2e/task-collab-*`, `docs/evidence/task-073/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.task-detail`
- **Accepted Invariants:** Blockers between checklist and evidence: open and mitigating first (owner, impact, next action, follow-up date, required/critical labels, open age), resolved collapsed with reason; Raise (owner `PersonPicker`), Mark mitigating and Resolve (reason) only for allowed actors; Accept names the blocking blocker when refused. Comments after activity through `CommentThread`/`CommentComposer`; no edit or delete affordance.
- **Depends On:** TASK-066, TASK-067, TASK-068
- **Regression Checks:** `task-collab-e2e`, `task-detail-e2e`, `task-detail-ui-gate`, `project-check`
- **Visual Contract:** Blockers as quiet bordered rows with text labels; critical uses the danger text token, never a red fill. States: no blockers, open, mitigating, resolved, refusal. Rejected if a blocker hides task status or a comment edit control appears.
- **Done when:** Playwright proves a Staff required blocker showing Blocked and refusing a Director's Accept with the reason, resolution then acceptance, a mention creating one inbox item for the mentioned persona, and a reply; the UI gate passes.
- **Verification:** `e2e:task-collab`, `e2e:task-detail`, `gate:task-detail`, `project-check`
- **Reopen Conditions:** The panel offers an action the API refuses.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Assigned comments, handover (Batch 03)
- **Escalation Conditions:** Detail length hurts mobile reading; resolve through Lane 2 with collapsible sections.

### TASK-074: Batch 02 gate and evidence
- **Requirement:** AC-17 (constraints: AC-01, AC-02, AC-03, AC-04, AC-14, AC-15, AC-16, AC-19, AC-INT-02, AC-INT-03, AC-INT-04, AC-INT-12, DEC-031 (5)–(7))
- **Risk Level:** R2
- **Job:** review
- **Capability:** `ui-validation`, `admin-dashboard`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/e2e/daily-loop-*`, `docs/evidence/**`, `docs/spec/09-delivery-roadmap.md`, `docs/spec/12-acceptance-and-traceability.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `OBSERVABILITY.md`, `CODEMAP.md`
- **Canonical Contract Owners:** `delivery.batch-gate`
- **Accepted Invariants:** Evidence runs on the final Batch 02 commit. A `daily-loop` Playwright spec runs the exit scenario: a Director creates and assigns a task; Staff starts, adds evidence and submits; the Director requests changes; Staff resubmits; the Director accepts; Staff's check-in lists the task untyped; Staff posts an update whose completed task comes from suggestions; a mention gives one inbox item; an unrelated Ops Staff gets `404` on the task, its file, comment and update and no inbox item. Every Batch 02 screen and state passes the UI gate as `owner`, Director and Staff, plus a cross-family visual verdict. Spec 12 gains "Batch 02 scenario status" with only Verified (local), Blocked or Deferred rows.
- **Depends On:** TASK-054, TASK-055, TASK-056, TASK-057, TASK-058, TASK-059, TASK-060, TASK-061, TASK-062, TASK-063, TASK-064, TASK-065, TASK-066, TASK-067, TASK-068, TASK-069, TASK-070, TASK-071, TASK-072, TASK-073
- **Regression Checks:** `daily-loop-e2e`, `integration-all`, `project-check`, `codemap-check`, `ci-local`, `e2e-all`, `ui-gate-all`, `md-links`, `ledger-verify`
- **Done when:** On the final commit every check exits 0, the verdict accepts each screen, `docs/evidence/batch-02/summary.md` lists every task, commit, run, verdict and snapshot, and spec 12 records the `AC-01` (files), `AC-02` (needs reassignment), `AC-03`, `AC-04` (handover Deferred: Batch 03), `AC-14`, `AC-15`, `AC-16`, `AC-19` and `AC-INT-03`/`04` slices.
- **Verification:** `e2e:daily-loop`, `heavy-run --lock dotteam-env -- pnpm test --project integration` (`integration-all`), `project-check`, `codemap-check`, `ci-local` (run directly, not inside `heavy-run`), `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` (`e2e-all`), `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` (`ui-gate-all`), `python3 -B scripts/check-md-links.py` (`md-links`), `delivery-ledger --repo . verify` (`ledger-verify`)
- **Reopen Conditions:** A later batch finds a Batch 02 rule failing on the recorded commit.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Human usability sessions (Batch 09), hosted checks
- **Escalation Conditions:** The verdict rejects a screen; reopen that task instead of weakening the gate.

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), and [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`).
