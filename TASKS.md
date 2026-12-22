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
| 3.3 | `TASK-083` ‖ `TASK-084` ‖ `REPAIR-B03-LOWS` | 083 → 084 → repair | `src/lib/tasks/**`: 083; lint rule, review-Low tests: repair |
| 3.4 | `TASK-085` ‖ `TASK-086` ‖ `TASK-087` | 085 → 086 → 087 | `dev-seed/**`: 085; `components/coordination/**`, `comment-thread.tsx`: 086 |
| 3.5 | `TASK-088` ‖ `TASK-089` ‖ `TASK-090` | 088 → 089 → 090 | one route/feature folder each |
| 3.6 | `TASK-091` ‖ `TASK-092` ‖ `TASK-093` | 091 → 092 → 093 | one feature folder group each |
| 3.7 | `TASK-094` | 094 | benchmark only |
| 3.8 | `TASK-095` | 095 | written by `p1` |

Tranche A (`TASK-076`–`082`, Waves 3.0–3.2) is done and archived in [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md). Tranche B1 (`TASK-083`–`090`, Waves 3.3–3.5) is listed below, with `REPAIR-B03-LOWS` (Wave 3.3, review Lows of Waves 3.0–3.2, disjoint paths). Tranche B2 (`TASK-091`–`095`, Waves 3.6–3.8) waits in the staged [`docs/research/2026-12-22-batch-03-tranche-b.md`](docs/research/2026-12-22-batch-03-tranche-b.md) with the kept-deferred carries and moves verbatim when Tranche B1 is archived (`DEC-031` (6)).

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

### TASK-083: Task finish-to-start dependencies and reopen dependent-completion/milestone invalidation API
- **Requirement:** AC-03 (constraints: AC-05, AC-INT-03, AC-INT-04, DEC-020, DEC-022)
- **Risk Level:** R3 (atomic multi-record invalidation and task-flow authority)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/tasks/**`, `apps/web/worker/tasks.ts`, `packages/shared/src/contracts/tasks.ts`, `apps/web/src/app/api/tasks.ts`, `apps/web/tests/integration/task-dependency-*`, `apps/web/tests/integration/task-flow-*`, `apps/web/tests/integration/task-api-*`, `apps/web/tests/helpers/task-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/tasks/**`, `apps/web/worker/tasks.ts`
- **Canonical Contract Owners:** `domain.task-dependencies`, `domain.task-flow`, `api.tasks`
- **Accepted Invariants:** Dependencies (`B03-L2-06`): `GET /api/v1/projects/:projectId/dependencies`, `POST /api/v1/tasks/:taskId/dependencies`, `DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId` (leader-only, `Staff` `403`; same project; self, duplicate or cycle `422` via `wouldCreateDependencyCycle`; guarded). Task detail adds `predecessors`, `successors`, `milestone`, and `allowedActions.raiseBlocker` (`canRaiseBlocker` from `blocker-authority.ts` gated on a writable project and non-terminal task status `backlog|ready|in_progress|in_review`, matching `blocker-commands.ts`, so a task with no blockers still knows Raise). `Start` with an incomplete predecessor is `422 TRANSITION_REJECTED` (`DEPENDENCY_INCOMPLETE`) unless a leader sends `dependencyOverrideReason` (`dependency_override` activity); a `Staff` override is `403`. `Reopen` (`done → in_progress`, reason) collects transitive `done`/`in_review` successors with a bounded recursive CTE (`LIMIT 21`); over `20` is `422 VALIDATION_FAILED` before any write (`// lazy:` upgrade = chunked saga). One guarded composite (within `MAX_COMPOSITE_STEPS` and the composite-wide `MAX_CHILD_STATEMENTS`, both `50`) reopens the target, moves each successor to `in_progress` keeping evidence (`dependency_invalidated` activity + existing informational `task_reopened` to its assignee, never the actor) and moves each linked verified milestone `verified → active`; every step carries its read `expectedVersion`.
- **Depends On:** TASK-078, TASK-081
- **Regression Checks:** `task-dependency-tests`, `task-flow-tests`, `task-api-tests`, `milestone-api-tests`, `d1-mutation-tests`
- **Done when:** 2- and 3-node cycles are `422`; a cross-project link fails; the `Start` override needs a leader and reason; reopening `A` in `A → B (done) → C (in_review)` (`B` required on verified `M1`) atomically moves `B`/`C` to `in_progress` with evidence kept and `M1` to `active` with recomputed progress; `21` successors are `422` with no write; a concurrent successor edit gives `409` and no partial write; `raiseBlocker` matches blocker write authority.
- **Verification:** `int:task-dependency`, `int:task-flow`, `int:task-api`, `int:milestone-api`, `int:d1-mutation`
- **Reopen Conditions:** A cycle commits, a reopen leaves a dependent `done` task or verified milestone intact, or a `409` leaves partial writes.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Cross-project/lag dependencies, Gantt drag edits, blocker endpoints (`TASK-079`)
- **Escalation Conditions:** A step statement exceeds 100 bound parameters; lower the successor cap with a clear `422`, never split the composite (Lane 1).

### TASK-084: Authorized global search, Team Workspace workload, Calendar, Weekly summary and Missing check-ins API
- **Requirement:** AC-14 (constraints: AC-01, AC-15, AC-INT-02, AC-INT-12, DEC-013, DEC-020, DEC-032 (6))
- **Risk Level:** R3 (cross-team search, workload and check-in visibility isolation)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/search/**`, `apps/web/src/lib/coordination/**`, `apps/web/worker/search.ts`, `apps/web/worker/coordination.ts`, `packages/shared/src/contracts/search.ts`, `packages/shared/src/contracts/coordination.ts`, `apps/web/src/app/api/search.ts`, `apps/web/src/app/api/coordination.ts`, `apps/web/tests/integration/search-api-*`, `apps/web/tests/integration/coordination-api-*`, `apps/web/tests/helpers/search-*`, `apps/web/tests/helpers/coordination-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/search/**`, `apps/web/src/lib/coordination/**`
- **Canonical Contract Owners:** `domain.search`, `api.search`, `domain.team-workspace`, `domain.calendar`, `domain.weekly-summary`
- **Accepted Invariants:** Uses `project-visibility-sql.ts` (`B03-L1-02`) and `private, no-store`. Search (`B03-L1-05`, `B03-L2-12`): `GET /api/v1/search?q=&type=all|project|task|milestone|update|handover&projectId=&teamId=&includeClosed=false&cursor=&limit=25` applies `normalizeName(q)` (`2..120`) and `instr(<normalized column>, ?) > 0` inside `project_id`-led scope indexes (no `LIKE`, no FTS5, posted updates only), omits closed unless `includeClosed=true`, returns scoped items, counts and a signed actor/query cursor; hidden `projectId`/`teamId` yields zero items/counts. Team Workspace (`B03-L2-01`): `GET /api/v1/team-workspaces` (`owner` all, others own); `GET /api/v1/team-workspaces/:teamId` (`404` non-members except `owner`, members, team projects + health/progress, workload strictly over viewer-visible projects with `capacity: "unknown"` + non-performance basis, handovers, updates). Calendar (`B03-L2-13`): `GET /api/v1/calendar?from=&to=&projectId=&teamId=` (`<= 93` d) derives WIB items from tasks/milestones. Summaries (`B03-L2-11`): `GET /api/v1/weekly-summary?weekStart=` (Mon–Sun WIB + `computedAt`; not under `/updates/`, where `GET /updates/:updateId` would capture it); `GET /api/v1/checkins/missing?date=` (`Staff` `403`, scoped active members missing a workday check-in + non-performance disclaimer).
- **Depends On:** TASK-078, TASK-081, TASK-082
- **Regression Checks:** `search-api-tests`, `coordination-api-tests`, `perm-tests`, `api-envelope-tests`
- **Done when:** Ops Staff searching Delivery records gets zero hits/counts; `%`, `_` and a 120-character query match literally without a D1 pattern error; `includeClosed` works; a draft update never matches; cursor fails after team removal; `GET /api/v1/weekly-summary` and `/checkins/missing` reach `coordinationApi`; Team A gets `404` on Team B workspace; shared member workload excludes private projects; calendar matches WIB dates; Weekly summary/Missing check-ins enforce scope (`Staff` `403`).
- **Verification:** `int:search-api`, `int:coordination-api`, `int:perm`, `int:api-envelope`
- **Reopen Conditions:** Search, workload, calendar, or summaries leak hidden records.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Saved views, exports (Batches 05–07), UI (`TASK-088`, `TASK-090`, `TASK-093`)
- **Escalation Conditions:** Search misses local p95 in `TASK-094`; add per-entity indexed limits (Lane 1) before escalating an ADR (`DEC-032` (6)).

### TASK-085: Synthetic seed v3 for team coordination (milestones, baselines, health, handovers, dependencies, KPIs)
- **Requirement:** AC-05 (constraints: AC-01, AC-03, AC-04, AC-14, DEC-006, DEC-030)
- **Risk Level:** R3 (writes auth-bound domain records across personas)
- **Job:** implementation
- **Capability:** `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/dev-seed/**`, `apps/web/tests/e2e/prepare-state.mjs`, `apps/web/tests/e2e/helpers/seed-*`, `apps/web/tests/integration/seed-*`, `apps/web/tests/unit/seed-*`, `apps/web/tests/helpers/seed-*`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/dev-seed/**`
- **Canonical Contract Owners:** `dev.synthetic-seed`
- **Accepted Invariants:** Extends `seed-synthetic.ts` solely through Batch 01–03 services (`cli` transport, synthetic `example.test` personas), keeping one `draft` project for Batch 01/02 specs and seeding: active shared Delivery+Design project with `v1` `20/30/50` (`50%`) and a second revised to `v2` `+25` (`40%`, reason); strategic `requiresOwnerApproval = true` project; `on_hold` project; `retainer` project with KPIs (one `null`/`Unknown`); projects in `On track`, `At risk`, `Off track` + one 7-day audited override (`Manual override by CTO (computed: At risk)`); dependencies (`done → done` linked to verified milestone + incomplete predecessor); `offered`, `changes_requested`, `acknowledged`, and `> 24` WIB working-hour handovers; assigned comments (`open`, `acknowledged`, `resolved`); missing workday check-in. Idempotent; refuses non-synthetic DBs.
- **Depends On:** TASK-080, TASK-081, TASK-082, TASK-083, TASK-084
- **Regression Checks:** `seed-tests`, `seed-unit`, `milestone-api-tests`, `search-api-tests`
- **Done when:** Seeding twice gives equal counts across `0000`–`0006`; Ops Staff sees zero Delivery/Design records across APIs; `prepare-state.mjs` seeds cleanly.
- **Verification:** `int:seed`, `unit:seed`, `int:milestone-api`, `int:search-api`
- **Reopen Conditions:** A UI task needs a state the seed cannot produce through services.
- **Rollback/Migration State:** Local only; delete persist dir.
- **Non-Scope:** Real data, volume benchmark (`TASK-094`), screens
- **Escalation Conditions:** Project activation breaks an older `draft` e2e; keep one dedicated `draft` project (Lane 1).

### TASK-086: Coordination UI kit (health badge, progress/retainer display, handover card, milestone row, assigned comment bar)
- **Requirement:** AC-17 (constraints: AC-04, AC-05, AC-15, DEC-009, DEC-022, DEC-024, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `shadcn-ui`, `admin-dashboard`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/coordination/**`, `apps/web/src/components/execution/comment-thread.tsx`, `apps/web/tests/unit/coordination-kit-*`, `apps/web/tests/unit/execution-kit-comment-thread*`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.coordination-kit`
- **Accepted Invariants:** Pure white A1a components using `src/app/api/`, `format.ts`, `packages/shared`: `ProjectHealthBadge` (text + dot + reason + `Manual override by <Role> (computed: <Base>)` + WIB expiry), `ProjectProgressDisplay` (finite weighted bar + `vN`, retainer KPI table with `"Unknown"` never `0` and no `%` bar, `"Unknown"` on zero denominator), `HandoverStatusBadge`, `CustodyBadge`, `MilestoneRow`, `AssignedCommentBar` (`B03-L1-07`, `allowedActions`-driven), `WorkloadDisclaimer` (`Capacity: Unknown`, non-performance copy). Kit `CommentThread` gains an optional `renderThreadFooter(thread)` slot under each top-level comment (absent = today's output), so `TASK-091` and `TASK-093` attach the bar without editing the thread. Functional `lucide-react` icons only; zero `Sparkles`, `opacity-`, `<header>`.
- **Depends On:** TASK-077, TASK-081, TASK-082
- **Regression Checks:** `coordination-kit-unit`, `execution-kit-comment-thread-unit`, `typecheck`, `lint`, `project-check`
- **Visual Contract:** White A1a cards/rows, text+dot badges, visible computed base health under overrides, zero `%` bar on retainers. Rejected if color-only status, `Sparkles`, hidden base health, or `0%` for unknown denominator appears.
- **Done when:** Unit tests verify override attribution, finite/retainer/unknown progress, custody wording, `AssignedCommentBar` gating, the footer slot rendering only on top-level comments, zero banned icons; `typecheck`, `lint`, `project-check` pass.
- **Verification:** `unit:coordination-kit`, `unit:execution-kit-comment-thread`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A Batch 03 screen re-implements kit primitives locally.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Routed screens (`TASK-088`–`093`), charts outside Overview/Reports
- **Escalation Conditions:** Timeline needs a charting dep; use native CSS grid/SVG bars (Lane 1).

### TASK-087: Cross-team isolation, negative RBAC and async-revocation security verification suite
- **Requirement:** AC-01 (constraints: AC-02, AC-03, AC-04, AC-05, AC-14, AC-INT-02, AC-INT-12, DEC-020, DEC-022)
- **Risk Level:** R3 (cross-team authorization and revocation verification)
- **Job:** verification
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/integration/cross-team-isolation-*`, `apps/web/tests/helpers/isolation-*`, `CODEMAP.md`
- **Protected Paths:** `apps/web/tests/integration/cross-team-isolation-*`
- **Canonical Contract Owners:** `security.cross-team-verification`
- **Accepted Invariants:** Standalone negative-security suite covering all Batch 01–03 endpoints and `worker.scheduled()` across `owner`, Delivery Director, Design CTO, Delivery/Design Staff, Ops Staff: shared Delivery+Design project works for both teams while Ops Staff gets `404` on detail routes and zero hits/counts/snippets in search, calendar, weekly summary, inbox; Delivery cannot discover Design's private projects, `/api/v1/team-workspaces/:designId` (`404`), or dual-team private workload; `Director`/`CTO` gets `403` on strategic `requiresOwnerApproval` baseline revision, other-team handover acknowledge, removing a team they are not in from a shared project, `/api/v1/jobs*`; `Staff` gets `403` on all leader actions; a member who is neither assignee, assigner nor leader gets `403` on assigned-comment transitions; suspension/team removal denies next-request reads, cursor replays, downloads, and causes `worker.scheduled()` to record `skipped_unauthorized` with zero effect.
- **Depends On:** TASK-080, TASK-081, TASK-082, TASK-083, TASK-084
- **Regression Checks:** `cross-team-isolation-tests`, `perm-tests`, `jobs-tests`
- **Done when:** Every isolation, negative-RBAC, cursor-revocation, and async-job-revocation test passes in `workerd` with zero skips and zero stray FK logs.
- **Verification:** `int:cross-team-isolation`, `int:perm`, `int:jobs`
- **Reopen Conditions:** Any security defect reopens the owning API task rather than weakening a test.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Editing production code, browser E2E (`TASK-095`)
- **Escalation Conditions:** Leakage or `403`/`404` mismatch found; report exact endpoint and persona to `p1` (Lane 1 repair).

### TASK-088: UI-07 Team Workspace and Calendar views (`/app/teams`, `/app/teams/$teamId`, `/app/calendar`)
- **Requirement:** UI-07 (constraints: AC-01, AC-15, AC-17, DEC-009, DEC-013, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.teams.index.tsx`, `apps/web/src/app/routes/app.teams.$teamId.tsx`, `apps/web/src/app/routes/app.calendar.tsx`, `apps/web/src/app/features/team-workspace/**`, `apps/web/src/app/features/calendar/**`, `apps/web/tests/e2e/team-workspace-*`, `apps/web/tests/e2e/calendar-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-088/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.team-workspace`, `ui.calendar`
- **Accepted Invariants:** `/app/teams` lists visible workspaces linking to `/app/teams/$teamId` (`B03-L2-01`). `/app/teams/$teamId` renders switcher, members, projects (`ProjectHealthBadge`, `ProjectProgressDisplay`), per-member workload over visible projects + `WorkloadDisclaimer` (`Capacity: Unknown`, non-performance), handovers, updates; unauthorized `teamId` renders neutral not-found. `/app/calendar` renders read-only WIB month/week agenda derived from task `due_date` and milestone `target_date` (`B03-L2-13`) with team/project filters and deep links; zero `<header>` in content; PNGs behind env vars.
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `team-workspace-e2e`, `calendar-e2e`, `team-workspace-ui-gate`, `calendar-ui-gate`, `project-check`
- **Visual Contract:** White Team Workspace and Calendar at 390/1366/1536 px with switcher, workload table + `Capacity: Unknown`, health/progress, WIB agenda; states: populated, empty, loading, error, unauthorized not-found. Rejected if counts imply hours/performance, hidden team leaks, or 390 px overflows.
- **Done when:** Playwright proves `owner`/Director/Ops Staff scoping (Ops Staff not-found on Delivery team), `Capacity: Unknown`, calendar WIB parity, and passing UI gates at 390/1366/1536 px.
- **Verification:** `e2e:team-workspace`, `e2e:calendar`, `gate:team-workspace`, `gate:calendar`, `project-check`
- **Reopen Conditions:** Workload implies hours/utilization, or a non-member views another team.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Team CRUD (`/app/settings/teams`), editable capacity/time tracking
- **Escalation Conditions:** Month grid clips at 390 px; render chronological WIB agenda below 768 px (Lane 2).

### TASK-089: UI-08 Workflow & Timeline (`/app/projects/$projectId/timeline` — milestones, baselines, dependencies)
- **Requirement:** UI-08 (constraints: AC-03, AC-05, AC-15, AC-17, DEC-009, DEC-013, DEC-020, DEC-022, DEC-024, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.timeline.tsx`, `apps/web/src/app/features/project-timeline/**`, `apps/web/tests/e2e/project-timeline-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-089/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-timeline`
- **Accepted Invariants:** `Timeline` tab renders `ProjectProgressDisplay`, synchronized read-only stage map + milestone list (vertical at 390 px, horizontal bars at 1366/1536 px; shared selector; no drag-only actions), immutable baseline history (`v1`/`v2+` reasons), leader baseline revision dialog (`requiresOwnerApproval` enforced), leader Verify milestone (`422` inline) + task-link editor, dependency list + leader add/remove (`422` cycle inline), and retainer KPI table + dialog (no `%` bar, `"Unknown"` for null). `Idempotency-Key` per dialog; `409` reloads; hidden project inherits `ProjectLayout` not-found.
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `project-timeline-e2e`, `project-timeline-ui-gate`, `project-check`
- **Visual Contract:** White `UI-08` timeline with synced stage map and milestone list, baseline history, dependencies, retainer KPI table without `%` bar; states: finite `v1`/`v2`, retainer `Unknown`, Staff read-only, `requiresOwnerApproval`, refused verify/cycle, empty, loading, error. Rejected if map/list disagree, Staff sees Verify/Revise, retainer shows `%`, or `<header>` sits in content.
- **Done when:** Playwright proves `20/30/50` (`50%`) → `v2` (`40%`) with `v1` readable, `requiresOwnerApproval`, verify pass/refusal, cycle rejection, retainer `Unknown` KPI, and passing UI gates at 390/1366/1536 px.
- **Verification:** `e2e:project-timeline`, `gate:project-timeline`, `project-check`
- **Reopen Conditions:** Map disagrees with list, or retainer renders a `%` bar.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Drag-and-drop Gantt, Batch 06 `FR-08` workflow checklists
- **Escalation Conditions:** Bars overflow 1366 px; clamp tracks inside overflow-safe container (Lane 2).

### TASK-090: Project Handovers (`/app/projects/$projectId/handovers`) and Authorized Global Search (`/app/search`)
- **Requirement:** AC-04 (constraints: AC-01, AC-14, AC-17, DEC-009, DEC-020, DEC-022, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.handovers.tsx`, `apps/web/src/app/routes/app.search.tsx`, `apps/web/src/app/features/project-handovers/**`, `apps/web/src/app/features/search/**`, `apps/web/tests/e2e/project-handovers-*`, `apps/web/tests/e2e/search-screen-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-090/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-handovers`, `ui.search`
- **Accepted Invariants:** Handovers: list + detail drawer with `HandoverStatusBadge`, `CustodyBadge` (sender through `Offered`/`Changes Requested`, receiver after `Acknowledged`), escalation badge, deliverables/criteria/pending items/linked tasks/`handover_event` log, draft dialog, `allowedActions`-driven Offer, Request changes (reason required), Acknowledge, Close, Cancel (`Idempotency-Key`, `409` reload). Search: query (`>= 2` chars), entity tabs (`All`, `Projects`, `Tasks`, `Milestones`, `Updates`, `Handovers`) + scoped counts, team/project filter, `Include closed` switch (default off, `B03-L2-12`), cursor pagination, deep links; zero `<header>` in content; PNGs behind env vars.
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `project-handovers-e2e`, `search-screen-e2e`, `project-handovers-ui-gate`, `search-screen-ui-gate`, `project-check`
- **Visual Contract:** White Handovers list/drawer with custody badge/history and Search with scoped counts and `Include closed`; states: draft/offered/changes-requested/acknowledged/escalated, Staff without Acknowledge, Search initial/results/empty/closed-included/loading/error. Rejected if custody shows receiver before `Acknowledge`, Staff sees Acknowledge, or Search leaks hidden items/counts.
- **Done when:** Playwright proves create → offer → request changes → re-offer → acknowledge with accurate custody badges, Staff lacking Acknowledge, Ops Staff zero Search hits/counts for Delivery titles, `Include closed`, and passing UI gates at 390/1366/1536 px.
- **Verification:** `e2e:project-handovers`, `e2e:search-screen`, `gate:project-handovers`, `gate:search-screen`, `project-check`
- **Reopen Conditions:** Custody misleads before `Acknowledge`, or Search exposes hidden hits/counts.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Command palette, saved views (Batch 06), client handover links (Batch 04)
- **Escalation Conditions:** Drawer exceeds 8 sections; group metadata into one definition list (Lane 2).

### REPAIR-B03-LOWS: Wave 3.0–3.2 review Lows (lint wrapper, exact refusals, schema CHECK negatives, jobs JSDoc)
- **Requirement:** AC-01 (constraints: AC-05, AC-INT-02, DEC-029)
- **Risk Level:** R2 (lint rule, tests and comments; no runtime behaviour change)
- **Job:** implementation
- **Capability:** `testing-engineering`
- **Execution Class:** standard
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/eslint.config.js`, `apps/web/tests/unit/guard-lint-rules.test.ts`, `apps/web/tests/integration/coordination-schema.test.ts`, `apps/web/tests/integration/blocker-api-allowed-actions.test.ts`, `apps/web/src/lib/jobs/job-run.ts`, `apps/web/worker/scheduled.ts`, `CODEMAP.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** None
- **Accepted Invariants:** `dotteam-guards/batch-select-alias` also unwraps TS wrappers (`as`, `satisfies`, non-null `!`, type assertions) around the `batch([...])` argument and treats zero-expression template property keys like string keys (`TASK-079` review Low); every disallowed `blocker-api-allowed-actions` cell asserts its exact `403` or `422` code, not `status !== 200` (`TASK-079` review Low); `coordination-schema` proves `project_baseline_milestone_weight_check`, `milestone_task_required_check` and `project_period_kpi_period_end_check` refuse invalid rows (`TASK-076` review Low); `job-run.ts` and `worker/scheduled.ts` JSDoc say only `handover_escalation` evaluates at `now`/`scheduledTime` while cleanup jobs use the D1 clock (`TASK-080` review Low). The `project_lifecycle_event_deliverables_accepted_check` biconditional stays deferred to the next migration (`TASK-081` enforces it in the service).
- **Depends On:** TASK-082
- **Regression Checks:** `guard-lint-rules-unit`, `coordination-schema-tests`, `blocker-api-allowed-actions-tests`
- **Done when:** Each new lint case, exact-code assertion and CHECK negative passes, and each fails under a hash-checked mutation probe of the rule or constraint it covers.
- **Verification:** `unit:guard-lint-rules`, `int:coordination-schema`, `int:blocker-api-allowed-actions`, `int:jobs`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A new assertion exposes a real authorization or schema defect (reopen the owning task).
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Migrations, production behaviour changes
- **Escalation Conditions:** A disallowed cell returns a code that contradicts `TASK-079`'s matrix.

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`),, [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`) and [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`).
