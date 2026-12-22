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
| 2.7 | `TASK-074`; after its first visual verdict `TASK-075`, then `TASK-074` again | 075 → 074 | written by `p1` |

Tranche A (`TASK-054`–`062`) is archived in [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md). Tranche B (`TASK-063`–`074`, Waves 2.3–2.7) moved verbatim from the staged [`docs/research/2026-12-20-batch-02-tranche-b.md`](docs/research/2026-12-20-batch-02-tranche-b.md) (`DEC-031` (6)); its finished `TASK-063`–`073` are archived in [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md). Batch 01 carries explicitly kept deferred (not owned by any Batch 02 task):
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

### TASK-075: Batch 02 visual-gate fixes (toast clearance, inbox status, check-in prompt, task table cells)
- **Requirement:** AC-17 (constraints: DEC-009, DEC-029, `docs/spec/03`, `docs/spec/04`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/ui/sonner.tsx`, `apps/web/src/app/styles/index.css`, `apps/web/src/app/features/inbox/inbox-page.tsx`, `apps/web/src/app/features/daily-checkin/checkin-card.tsx`, `apps/web/src/app/features/project-tasks/task-list-views.tsx`, `apps/web/tests/e2e/inbox-screen.spec.ts`, `apps/web/tests/e2e/my-work-screen.spec.ts`, `apps/web/tests/e2e/project-tasks-screen.spec.ts`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.primitives`, `ui.inbox`, `ui.my-work`, `ui.project-tasks`
- **Accepted Invariants:** Reopens `TASK-070`, `TASK-071`, `TASK-072` and the toaster after the first `TASK-074` visual verdict (attempt 1 on `5c928c9`, `RUN-20261222T043145Z-57cc5f88` closed `FAIL`) rejected 11 screens. While the mobile tab bar is shown, toasts sit above it (tab bar clearance plus the 16 px mobile offset) and never cover a tab; elsewhere the Sonner offsets stay. The Inbox unread status shows `All read` or `N unread` only once the current tab's list has loaded; while it loads or after it fails the status is empty. The check-in card shows the 16:30 WIB prompt only when today has no check-in, whatever `promptOpen` says; the My Work e2e removes its `promptOpen` override with the same handler it registered. In the project task table a long title wraps to at most two lines ending in an ellipsis inside its column, and the due date wraps inside its column, never overlapping the next cell. Geometry (`DEC-029`), tokens and every other screen stay unchanged.
- **Depends On:** TASK-070, TASK-071, TASK-072
- **Regression Checks:** `inbox-e2e`, `my-work-e2e`, `project-tasks-e2e`, `e2e-all`, `ui-gate-all`, `project-check`, `codemap-check`
- **Visual Contract:** At 390 px a saved toast leaves the five tab labels and icons visible; no `All read` above a loading skeleton or a load error; no prompt line or blue border above `Checked in at`; at 1366 px with the expanded sidebar, owner task rows show whole glyphs and separated Due and Updated cells. Rejected if any of the 11 screens keeps its defect.
- **Done when:** Playwright proves on the real screens that at 390 px a toast's box ends above the tab bar's top edge; that the Inbox status is empty while the list is held and after it fails, then reads the count once loaded; that a check-in with `promptOpen: true` served beside a stored check-in shows no prompt; and that in a long-title owner task row at 1366 px with the expanded sidebar the title and due cells do not overflow (`scrollWidth <= clientWidth`) and their boxes do not overlap the next cell; the whole Playwright suite and every UI gate pass.
- **Verification:** `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test <spec>` for `inbox-screen`, `my-work-screen`, `project-tasks-screen`, then the whole suite (`e2e-all`); `ui-gate-all`, `project-check`, `codemap-check` as in `TASK-074`
- **Reopen Conditions:** A later visual verdict finds a toast over navigation, a premature inbox status, a prompt beside a check-in or a clipped table cell.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** The verdict's Low/Info notes and the Batch 03 carries
- **Escalation Conditions:** A fix breaks a UI gate on a screen outside this list; fix it inside Allowed Paths or report it.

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
- **Depends On:** TASK-054, TASK-055, TASK-056, TASK-057, TASK-058, TASK-059, TASK-060, TASK-061, TASK-062, TASK-063, TASK-064, TASK-065, TASK-066, TASK-067, TASK-068, TASK-069, TASK-070, TASK-071, TASK-072, TASK-073, TASK-075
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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), and [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-073`).
