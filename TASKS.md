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
| 3.6 | `TASK-091` ‖ `TASK-092` ‖ `TASK-093` ‖ `REPAIR-W36-DIALOG-BOX` | 091 → 092 → 093 → repair | one feature folder group each; one spec: repair |
| 3.7 | `TASK-094` | 094 | benchmark only |
| 3.8 | `REPAIR-TASK-ASSIGNEE-OVERFLOW` → `TASK-095` (attempt 1 `FAIL`) → `REPAIR-B03-VISUAL` → `TASK-095` (attempt 2 `FAIL`) → `REPAIR-B03-TIMELINE-DIALOG` → `TASK-095` (attempt 3) | repair → 095 → repair → 095 → repair → 095 | one kit class: repair; four layout fixes: visual repair; one dialog frame + one test helper: timeline repair; written by `p1`: 095 |

Tranche A (`TASK-076`–`082`, Waves 3.0–3.2) and Tranche B1 (`TASK-083`–`090` with `REPAIR-B03-LOWS`, Waves 3.3–3.5) are done and archived in [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) and [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md). Tranche B2 (`TASK-091`–`095`, Waves 3.6–3.8) is listed below, promoted verbatim from the staged [`docs/research/2026-12-22-batch-03-tranche-b.md`](docs/research/2026-12-22-batch-03-tranche-b.md), which keeps the kept-deferred carries (`DEC-031` (6)).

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

### TASK-091: UI-06 Task Detail upgrade (API blocker `allowedActions`, dependencies, milestone link, assigned comments, sheet polish)
- **Requirement:** UI-06 (constraints: AC-03, AC-04, AC-17, DEC-022, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/task-detail/**`, `apps/web/tests/unit/task-detail-model-*`, `apps/web/tests/e2e/task-detail-*`, `apps/web/tests/e2e/task-collab-*`, `docs/evidence/task-091/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.task-detail`
- **Accepted Invariants:** Deletes `blockerRights` from `task-detail-model.ts`: Raise follows `task.allowedActions.raiseBlocker` (`TASK-083`), mitigate/resolve/edit follow `blocker.allowedActions` (`TASK-079`). Adds Dependencies section (predecessors/successors, leader add/remove + cycle error, leader Start override dialog, Reopen notice for successor/milestone invalidation), Milestone chip, and `AssignedCommentBar` through `CommentThread`'s `renderThreadFooter` slot (`B03-L1-07`). Consolidates wide `TaskDetailSheet` to `<= 8` sections (`TASK-073`) and frames `task-detail/sheet` capture over the Tasks list. Adds `task-detail-model.ts` unit tests (`TASK-068`).
- **Depends On:** TASK-079, TASK-083, TASK-085, TASK-086
- **Regression Checks:** `task-detail-model-unit`, `task-detail-e2e`, `task-collab-e2e`, `task-detail-ui-gate`, `task-collab-ui-gate`, `project-check`
- **Visual Contract:** White `UI-06` page and sheet (`<= 8` sections) with dependencies, milestone chip, assigned comments, server-driven blocker actions; `task-detail/sheet` framed over Tasks list. Rejected if `blockerRights` remains, sheet exceeds 8 sections, or Staff sees dependency add/override.
- **Done when:** Unit tests pass and grep confirms `blockerRights` deleted; Playwright proves API blocker controls, dependency cycle/override, reopen notice, assigned comment leaving task unchanged, and passing UI gates at 390/1366/1536 px with zero `section-count` warning.
- **Verification:** `unit:task-detail-model`, `e2e:task-detail`, `e2e:task-collab`, `gate:task-detail`, `gate:task-collab`, `project-check`
- **Reopen Conditions:** Client re-implements blocker authorization, or sheet exceeds 8 sections.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Blocker API (`TASK-079`), dependency API (`TASK-083`), bulk edits
- **Escalation Conditions:** Dependencies add narrow scroll friction; group rows inside task metadata (Lane 2).

### TASK-092: UI-01 Overview, UI-02 Directory and UI-03 Project Overview upgrades (portfolio health, progress, lifecycle, teams)
- **Requirement:** UI-03 (constraints: UI-01, UI-02, AC-01, AC-05, AC-15, AC-17, DEC-020, DEC-022, DEC-024, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/workspace-overview/**`, `apps/web/src/app/features/project-directory/**`, `apps/web/src/app/features/project-overview/**`, `apps/web/tests/e2e/workspace-overview-*`, `apps/web/tests/e2e/project-directory-*`, `apps/web/tests/e2e/project-overview-*`, `docs/evidence/task-092/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.workspace-overview`, `ui.project-directory`, `ui.project-overview`
- **Accepted Invariants:** Upgrades Batch 01 screens via `components/coordination/`: `UI-01` adds Portfolio health distribution (`On track`, `At risk`, `Off track`, `Unknown`, WIB `computedAt`, Directory drill-down) and Pending handovers keeping counts consistent (`AC-15`); `UI-02` restores Health (`ProjectHealthBadge`) and Next milestone columns + Health filter; `UI-03` adds live `ProjectHealthBadge` + leader 7-day override dialog (mandatory reason, base health always shown, hidden for `Staff`), `ProjectProgressDisplay`, leader Lifecycle dialogs (`Start`, `On hold` + reason/WIB date, `Resume`, `Complete`, `Cancel`), and leader Participating Teams dialog (`PUT .../teams`; a `Director`/`CTO` can toggle only their own teams, inline `422` if stranding the owner).
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `workspace-overview-e2e`, `project-directory-e2e`, `project-overview-e2e`, `workspace-overview-ui-gate`, `project-directory-ui-gate`, `project-overview-ui-gate`, `project-check`
- **Visual Contract:** White `UI-01`/`02`/`03` showing deterministic health, override attribution (`Manual override by <Role> (computed: <Base>)`), weighted progress/retainer KPIs, and next milestone without cell overlap at 390/1366/1536 px. Rejected if override hides base health, Staff sees leader controls, retainer shows `%`, or Overview disagrees with Directory.
- **Done when:** Playwright proves `UI-01` counts match filtered `UI-02`, `UI-02` renders Health/Next milestone cleanly, `UI-03` executes 7-day override (denied Staff), activates a draft project, shares with a second team, renders retainer KPIs; all three UI gates pass.
- **Verification:** `e2e:workspace-overview`, `e2e:project-directory`, `e2e:project-overview`, `gate:workspace-overview`, `gate:project-directory`, `gate:project-overview`, `project-check`
- **Reopen Conditions:** Overview diverges from Directory, or override hides base health.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Client share controls (Batch 04), finance KPIs (Batch 07)
- **Escalation Conditions:** Health/Next milestone crowd `UI-02` at 1366 px; compact date + truncated name (Lane 2).

### TASK-093: UI-04 Updates roll-up upgrade (Weekly summary, Missing check-ins, assigned comments) and Inbox Batch 03 items
- **Requirement:** UI-04 (constraints: AC-04, AC-14, AC-15, AC-17, DEC-009, DEC-013, DEC-022, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-updates/**`, `apps/web/src/app/features/inbox/**`, `apps/web/tests/e2e/project-updates-*`, `apps/web/tests/e2e/inbox-*`, `docs/evidence/task-093/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-updates`, `ui.inbox`
- **Accepted Invariants:** `/app/updates` adds `Project updates` and `Weekly summary` tabs (`B03-L2-14`): Weekly summary shows WIB week picker, aggregated tasks/updates/blockers/handovers/milestones/stale projects + `computedAt`/basis (never invented `0`), plus leader-only Missing check-ins (workday picker, scoped members, `"Coordination check only — not an employee performance metric"`; hidden for `Staff`, `B03-L2-11`). `/app/projects/$projectId/updates` passes `AssignedCommentBar` through `CommentThread`'s `renderThreadFooter` slot and links to Handovers. `/app/inbox` renders the 5 new Batch 03 kinds with live titles, escalation badge, derived `resolved`, and deep links.
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `project-updates-e2e`, `inbox-e2e`, `project-updates-ui-gate`, `inbox-ui-gate`, `project-check`
- **Visual Contract:** White `UI-04` roll-up with Weekly summary + leader-only Missing check-ins, update assigned-comment bar, and Inbox handover/escalation/assigned-comment items at 390/1366/1536 px. Rejected if Staff sees Missing check-ins, copy implies performance scoring, or Inbox links fail.
- **Done when:** Playwright proves Weekly summary scoping, Missing check-ins visibility vs Staff omission, update assigned-comment lifecycle, Inbox deep links/`resolved`, and passing UI gates at 390/1366/1536 px.
- **Verification:** `e2e:project-updates`, `e2e:inbox`, `gate:project-updates`, `gate:inbox`, `project-check`
- **Reopen Conditions:** Weekly summary leaks hidden projects, or Missing check-ins shows for Staff.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** PDF/CSV export (Batch 08), email digests
- **Escalation Conditions:** Weekly summary exceeds 8 sections; group stats into one band (Lane 2).

### REPAIR-W36-DIALOG-BOX: settle the 390 px dialog box assertions in the Project Overview spec
- **Requirement:** UI-03 (constraints: DEC-029)
- **Risk Level:** R1 (one e2e spec; no runtime behaviour change)
- **Job:** implementation
- **Capability:** `testing-engineering`
- **Execution Class:** standard
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/e2e/project-overview-screen.spec.ts`, `TASKS.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** None
- **Accepted Invariants:** The full-screen dialog checks at 390 px (`[0, 0, 390, 844]`) poll the bounding box until it settles instead of reading it once: a single read right after `setViewportSize` caught sub-pixel values (`-0.0047`, `844.00003`) in the `TASK-093` full e2e run. The expected box is unchanged.
- **Depends On:** TASK-092
- **Regression Checks:** `project-overview-e2e`
- **Done when:** Both assertions use `expect.poll` with the exact expected box, and `project-overview-e2e` and `project-check` pass.
- **Verification:** `e2e:project-overview`, `project-check`
- **Reopen Conditions:** The dialog box does not settle at the expected values (a real layout defect; reopen `TASK-092`).
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Dialog markup or styles
- **Escalation Conditions:** None

### TASK-094: Local synthetic-volume validation envelope benchmark (`DEC-032` (8))
- **Requirement:** AC-19 (constraints: AC-01, AC-14, AC-INT-02, DEC-030, DEC-032 (6), DEC-032 (8))
- **Risk Level:** R2
- **Job:** verification
- **Capability:** `cloudflare` (D1), `testing-engineering`, `web-perf`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/scripts/benchmark-envelope.mjs`, `apps/web/tests/integration/envelope-smoke*`, `docs/evidence/batch-03/validation-envelope.md`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Canonical Contract Owners:** `quality.validation-envelope`
- **Accepted Invariants:** Runs locally against an isolated `workerd` + D1 persist dir (`B03-L1-09`) populated to the `docs/spec/12` envelope (`1` org, `10` teams, `50` users, `100` projects / `25` active, `10,000` tasks, `50,000` comments/updates, `5,000` file metadata rows) with `20` concurrent session loops. Records in `validation-envelope.md`: API p95 read (`<= 750 ms`), API p95 mutation (`<= 1,500 ms`), Playwright First Useful View (`<= 3 s`), `worker.scheduled()` run (`<= 60 s`), immediate revocation under load, and `EXPLAIN QUERY PLAN` for hot queries. `envelope-smoke` tests generator and query plans on a scaled slice in CI.
- **Depends On:** TASK-088, TASK-089, TASK-090, TASK-091, TASK-092, TASK-093
- **Regression Checks:** `envelope-smoke-tests`, `envelope-benchmark`, `project-check`, `codemap-check`
- **Done when:** Full-volume local benchmark finishes, `validation-envelope.md` logs command, counts, p50/p95 timings, revocation check, and query plans, local targets pass (or misses escalate), and `envelope-smoke` passes.
- **Verification:** `int:envelope-smoke`, `heavy-run --lock dotteam-env -- node apps/web/scripts/benchmark-envelope.mjs --output docs/evidence/batch-03/validation-envelope.md` (`envelope-benchmark`), `project-check`, `codemap-check`
- **Reopen Conditions:** A later edit introduces an unindexed scan or breaches local p95 targets.
- **Rollback/Migration State:** Local only; temporary persist dir cleaned.
- **Non-Scope:** Hosted p95 (Batch 09), client concurrency (Batch 04), FTS5 without ADR
- **Escalation Conditions:** Search/health p95 > `750 ms` after indexing; escalate an ADR to `p1` (`DEC-032` (6)).

### REPAIR-TASK-ASSIGNEE-OVERFLOW: cap the assignee label at its container width
- **Requirement:** UI-06 (constraints: DEC-029, AC-17)
- **Risk Level:** R2 (`diff-risk` floor for `src/`; one CSS class in a shared label, no data or permission change)
- **Job:** implementation
- **Capability:** `ui-validation`
- **Execution Class:** standard
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/execution/task-labels.tsx`, `TASKS.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** None
- **Accepted Invariants:** Found by the `TASK-095` exit scenario: on Task Detail at 390 px a 25-character assignee name pushed the page 30–33 px past the viewport because the `inline-flex` `task-assignee` label had no width cap, so its inner `truncate` span never truncated. The label now carries `max-w-full` by default; the list, card and row callers already passed it, so only Task Detail changes. The name keeps its full text in `title`.
- **Depends On:** TASK-091
- **Regression Checks:** `task-detail-screen-e2e`, `project-tasks-screen-e2e`, `my-work-screen-e2e`
- **Done when:** Task Detail at 390 px has no horizontal overflow with a long assignee name (proved by the `TASK-095` `coordination-loop` spec), and the listed specs and `project-check` pass.
- **Verification:** `e2e:task-detail-screen`, `e2e:project-tasks-screen`, `e2e:my-work-screen`, `project-check`
- **Reopen Conditions:** A long assignee name overflows any task surface at 390 px.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Assignee data, the three callers that already pass `max-w-full`
- **Escalation Conditions:** None

### REPAIR-B03-TIMELINE-DIALOG: Timeline dialog pinned footer and gate snapshot tier wait
- **Requirement:** AC-17 (constraints: DEC-029, UI-08, `docs/spec/03` "Detail / composer")
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `ui-validation`, `shadcn-ui`
- **Execution Class:** standard
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-timeline/timeline-dialog.tsx`, `apps/web/src/app/features/project-timeline/baseline-dialog.tsx`, `apps/web/src/app/features/project-timeline/period-kpi-dialog.tsx`, `apps/web/src/app/features/project-timeline/milestone-dialogs.tsx`, `apps/web/tests/e2e/project-timeline-screen.spec.ts`, `apps/web/tests/e2e/helpers/session-snapshots.ts`, `TASKS.md`, `CODEMAP.md` (`p1` edit)
- **Protected Paths:** None
- **Canonical Contract Owners:** None
- **Accepted Invariants:** The `TASK-095` attempt 2 verdict (`antigravity/gemini-4-neon`, 286/290; every attempt 1 reject confirmed gone) rejected `project-timeline/create-baseline-dialog-{1366,390}` and `revise-dialog-{1366,390}`: `TimelineDialog` scrolls its whole content, so in the baseline create and revise forms `Cancel`, `Create baseline`/`Save revision`, the progress preview and refusal errors sit off-screen with no close control (the class `REPAIR-B03-VISUAL` fixed for the teams dialog). (1) Every `TimelineDialog` form keeps a bounded scrolling body with its write and field errors and its footer pinned and visible at 390 and 1366 px when its content is longer than the viewport (the `create-project-dialog.tsx` / `OverviewDialog` `pinnedFooter` pattern); short dialogs look unchanged. (2) `snapshotAtGateWidths` clones the page only after the `/app` shell tier matches the new width (attempt 2 pre-pass: `session/app-signed-in-1366` carried the 390 px tab bar and failed target-size). Each product fix has a test that fails without it (footer and visible errors inside the viewport, body scrolls). No behaviour, data or permission change.
- **Depends On:** REPAIR-B03-VISUAL
- **Regression Checks:** `project-timeline-screen-e2e`, `session-boundary-e2e`, `session-auth-pages-e2e`, `task-detail-screen-e2e`
- **Done when:** The listed specs and `project-check` pass, the UI gate passes on `project-timeline` and `session`, and a fresh render of the four rejected screens shows the footer in view (confirmed by the `TASK-095` attempt 3 verdict).
- **Verification:** `e2e:project-timeline-screen`, `e2e:session-boundary`, `e2e:session-auth-pages`, `e2e:task-detail-screen`, `project-check`
- **Reopen Conditions:** The attempt 3 verdict rejects a Timeline dialog screen again.
- **Rollback/Migration State:** Not applicable

### REPAIR-B03-VISUAL: Batch 03 visual-gate fixes (dialog footer, KPI table, calendar card, due column)
- **Requirement:** AC-17 (constraints: DEC-029, UI-01, UI-03, UI-08, `docs/spec/03` responsive rules)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `ui-validation`, `admin-dashboard`, `shadcn-ui`
- **Execution Class:** standard
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-overview/project-teams-dialog.tsx`, `apps/web/src/app/features/project-overview/overview-dialog.tsx`, `apps/web/src/components/coordination/project-progress-display.tsx`, `apps/web/src/app/features/calendar/calendar-item.tsx`, `apps/web/src/components/execution/task-row.tsx`, `apps/web/src/components/execution/due-date.tsx`, `apps/web/src/app/features/workspace-overview/overview-daily-sections.tsx`, `apps/web/tests/e2e/project-overview-screen.spec.ts`, `apps/web/tests/e2e/project-timeline-screen.spec.ts`, `apps/web/tests/e2e/calendar-screen.spec.ts`, `apps/web/tests/e2e/workspace-overview-screen.spec.ts`, `apps/web/tests/unit/coordination-kit*`, `TASKS.md`, `CODEMAP.md` (`p1` edit)
- **Protected Paths:** None
- **Canonical Contract Owners:** None
- **Accepted Invariants:** The `TASK-095` attempt 1 visual verdict (`antigravity/gemini-4-neon`, 271/290 accepted) rejected 19 PNGs for four defects, each confirmed in source. (1) Participating teams dialog: the team list scrolls inside a bounded body and the footer (`Cancel`, `Save teams`) stays pinned and visible at 390 and 1366 px with 14+ teams; the field error and the write error stay visible next to the footer when a save is refused (the `create-project-dialog.tsx` pattern). (2) Period KPIs below 768 px render as a stacked list (KPI, period, target, actual with `Unknown` muted, source) with no clipped text, and the desktop table is unchanged from 768 px. (3) Calendar week cards wrap or truncate the `Milestone · Verified` line inside the card at 1366 px. (4) A task row's due label (`Due today · <date>` with its icon) stays inside its column and the card at 1366 and 1536 px on Overview `My next work`, My Work and project Tasks. Each fix has a test that fails without it (element box inside its container, footer in the viewport). No behaviour, data or permission change.
- **Depends On:** REPAIR-TASK-ASSIGNEE-OVERFLOW
- **Regression Checks:** `project-overview-screen-e2e`, `project-timeline-screen-e2e`, `calendar-screen-e2e`, `workspace-overview-screen-e2e`, `my-work-screen-e2e`, `project-tasks-screen-e2e`
- **Done when:** The listed specs and `project-check` pass, and a fresh render of the 19 rejected screens shows each defect gone (confirmed by the `TASK-095` attempt 2 verdict).
- **Verification:** `e2e:project-overview-screen`, `e2e:project-timeline-screen`, `e2e:calendar-screen`, `e2e:workspace-overview-screen`, `e2e:my-work-screen`, `e2e:project-tasks-screen`, `project-check`
- **Reopen Conditions:** The attempt 2 verdict rejects any of the four screens again.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Advisory Lows of the verdict (tab-strip scroll cue, `owner` role case in the assign dialog, below-the-fold captures)
- **Escalation Conditions:** A fix needs a shared `components/ui` primitive change; `p1` decides and extends Allowed Paths.

### TASK-095: Batch 03 gate and evidence
- **Requirement:** AC-17 (constraints: AC-01, AC-02, AC-03, AC-04, AC-05, AC-14, AC-15, AC-16, AC-19, AC-INT-02, AC-INT-03, AC-INT-04, AC-INT-12, DEC-031 (5)–(7), DEC-032 (8))
- **Risk Level:** R2
- **Job:** review
- **Capability:** `ui-validation`, `admin-dashboard`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/e2e/coordination-loop-*`, `docs/evidence/**`, `docs/spec/09-delivery-roadmap.md`, `docs/spec/12-acceptance-and-traceability.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `OBSERVABILITY.md`, `CODEMAP.md`
- **Canonical Contract Owners:** `delivery.batch-gate`
- **Accepted Invariants:** Runs on final Batch 03 commit. `coordination-loop` E2E proves the exit scenario: cross-team activation, baseline `v1` `20/30/50` (`50%`) → `v2` (`40%`, `v1` immutable) + `requiresOwnerApproval` `403`/pass; reopen of required `Done` predecessor invalidating dependent `Done` successor and verified milestone; WIB health + 7-day override showing base health (`Staff` `403`); Delivery → Design handover (`Offered` → `Changes Requested` sender custody → `> 24` WIB working-hour escalation → `Acknowledge` custody transfer); assigned comment lifecycle leaving task unchanged; Weekly summary & Missing check-ins; Ops Staff `404` and zero search hits/counts; mid-flight revocation yielding `skipped_unauthorized` in `worker.scheduled()`; `24 h` orphan upload cleanup preserving attached files. Every Batch 03 screen passes UI gates (`owner`, Director, Staff at 390/1366/1536 px) + cross-family visual verdict on fresh PNGs. Updates `docs/spec/09` and `docs/spec/12`.
- **Depends On:** TASK-076, TASK-077, TASK-078, TASK-079, TASK-080, TASK-081, TASK-082, TASK-083, TASK-084, TASK-085, TASK-086, TASK-087, TASK-088, TASK-089, TASK-090, TASK-091, TASK-092, TASK-093, TASK-094
- **Regression Checks:** `coordination-loop-e2e`, `integration-all`, `project-check`, `codemap-check`, `ci-local`, `e2e-all`, `ui-gate-all`, `md-links`, `ledger-verify`
- **Done when:** Every check exits 0 on final commit, cross-family verdict accepts every screen, `docs/evidence/batch-03/summary.md` logs all tasks/commits/runs/benchmark/verdict/snapshots, `docs/spec/09` carries Batch 03 rules, and `docs/spec/12` closes every Batch 03 deferral row.
- **Verification:** `e2e:coordination-loop`, `heavy-run --lock dotteam-env -- pnpm test --project integration` (`integration-all`), `project-check`, `codemap-check`, `ci-local` (run directly, not inside `heavy-run`), `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` (`e2e-all`), `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` (`ui-gate-all`), `python3 -B scripts/check-md-links.py` (`md-links`), `delivery-ledger --repo . verify` (`ledger-verify`)
- **Reopen Conditions:** A later batch finds a Batch 03 coordination, isolation, progress, or dispatcher rule failing on the recorded commit.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Batch 04 Client Journey (`UI-09`), Batch 05 CLI/MCP, Batch 09 hosted checks and human usability
- **Escalation Conditions:** Visual verdict rejects a screen; queue a fix task like `TASK-075` and re-run `TASK-095` rather than weakening the gate.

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`) and [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`).
