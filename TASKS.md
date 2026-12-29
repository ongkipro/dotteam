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

**Batch 06, part 3 (wave K.3).**

### TASK-140: Workflow runs API: starting, working and finishing
- **Requirement:** AC-10 (constraints: AC-01, AC-02, AC-INT-03, AC-INT-04, `DEC-023`, `DEC-028`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/workflow-runs.ts`, `apps/web/src/lib/workflows/run-*.ts`, `apps/web/tests/helpers/{workflow-run-fixture,isolation-routes-workflow-runs}.ts`, `apps/web/tests/integration/workflow-run-api*.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/worker/index.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `packages/shared/src/contracts/**`, `docs/openapi.json`, `apps/web/src/lib/workflows/template-*.ts`
- **Canonical Contract Owners:** `api.workflow-runs`, `domain.workflow-run-commands`
- **Accepted Invariants:** `KP-R1` to `KP-R6`, Registers C and D: create, detail, rename and owner, history, ticks, evidence and its withdrawal, and the step actions `complete` and `submit`. Rules come from `packages/shared/src/workflow`. **Start** is one create with all step rows, the first one active, one event, and one notice unless the first person is the one who starts. Every step has a person: the chosen one or the run owner. A write that starts a state, an attempt or an assignment sets `state_version` (`KP-R6`). **Every other command** is one composite, changed steps first and the run last, with one event; each raises the run's version, so its `expectedVersion` protects steps, proof and ticks. `submit` sends the review notice of `KP-R6`. A next step without an able person follows `KP-R4`. Due dates are WIB calendar days from activation. A file is the caller's own live upload; a URL follows `evidenceUrlSchema`. Run readers see pinned texts even when they cannot open the template; the linked document of a step is `{state: "restricted"}` when they cannot open it or `knowledge` is off.
- **Depends On:** TASK-139, TASK-198, TASK-201
- **Done when:** (1) A team run without project and document, an organization run and a cross-team project run pass file, link and tick steps to `completed` (`int:workflow-run-api`). (2) Publishing version 2 leaves a hash over all run, step, proof and tick rows unchanged; a new run uses version 2; starting version 1 is `409`; a team template of A does not start in team B; after archiving the template the run goes on and a new start is a field error (`int:workflow-run-api`). (3) 10 parallel completes give one completion, one active next step and one notice; the same key recovers a lost answer, also for a step person who has no right to the next step (`int:workflow-run-api`). (4) Missing proof, open ticks and withdrawn proof are refused without a write; with the rule `any` a complete checklist is enough; removing the file while the step is completed ends with the file kept or the step open (`int:workflow-run-api`). (5) Staff who are neither step person nor run owner get `403`; a removed step person `404`, and a later step of theirs goes to the run owner (`int:workflow-run-api`). (6) In a closed project every command and a start are `422 PROJECT_CLOSED` (`int:workflow-run-api`). (7) `complete` on a step with approval and `submit` on one without are `STEP_ACTION_NOT_ALLOWED`; a right `submit` gives `in_review` and its review items (`int:workflow-run-api`). (8) Ticks, proof and withdrawing are refused on a step that is pending, waiting or completed, and proof of another run is `404` (`int:workflow-run-api`). (9) Staff start a published organization template in their team and in a project they read, and get `403` for an organization run and for naming another run owner; a hidden and an absent person give the same field error (`int:workflow-run-api`). (10) A document the run reader cannot open shows neither ID nor title in the raw JSON (`int:workflow-run-api`). (11) A repeated tick list with a stale version is `409`, with the current one it writes nothing (`int:workflow-run-api`). (12) A draft that renames the workflow changes no answer of a run; a run of 30 steps with 30 different people and another run owner starts (`int:workflow-run-api`).
- **Verification:** `int:workflow-run-api`, `int:workflow-template-api`, `int:files-process`, `int:inbox-api`, `int:cross-team-isolation`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `workflow-run-api-tests`, `workflow-template-api-tests`, `files-process-tests`, `inbox-api-tests`, `cross-team-isolation-tests`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** Two steps are current at once, or a step has no person.
- **Rollback/Migration State:** Switch the module off, then revert the commit. Runs stay.
- **Non-Scope:** Approval, failing, pausing, migration, lists, screens, reminders.
- **Escalation Conditions:** As in `TASK-138`.

### TASK-207: Workflow runs API: approval, return, failure, pause and skip
- **Requirement:** AC-10 (constraints: AC-02, AC-INT-04, `DEC-023`, `DEC-028`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/workflow-runs.ts`, `apps/web/src/lib/workflows/run-*.ts`, `apps/web/tests/helpers/{workflow-run-fixture,isolation-routes-workflow-runs}.ts`, `apps/web/tests/integration/workflow-run-flow-api*.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/worker/index.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `packages/shared/src/contracts/**`, `docs/openapi.json`, `apps/web/src/lib/workflows/template-*.ts`
- **Canonical Contract Owners:** `domain.workflow-run-commands`
- **Accepted Invariants:** `KP-R1`, `KP-R2`, `KP-R6` (with `state_version`) and Register C: the step actions `approve`, `return`, `fail`, `retry` and `skip`, the run actions `pause`, `resume` and `cancel`, and a new person for a step. Who may decide is read again inside the write, so a role or team change between opening and clicking counts. Returning keeps attempt, proof and ticks. A retry starts attempt + 1 with empty proof; proof and ticks of older attempts stay readable in the detail and cannot be withdrawn. A new person is an active scope reader, is refused on a finished or set-aside step (`STEP_ACTION_NOT_ALLOWED`), and gets the notice only when the step is `active`. A canceled run is never completed. Which command a run accepts follows its status in Register C.
- **Depends On:** TASK-140
- **Done when:** (1) A Director who submitted gets `403` on approving, a second listed role succeeds, a CTO not listed gets `403`, and the `owner` succeeds on a step that lists only the submitting CTO (`int:workflow-run-flow-api`). (2) An approver demoted between read and write writes nothing (`int:workflow-run-flow-api`). (3) The leader who is the person of an approval step cannot skip it (`int:workflow-run-flow-api`). (4) Approve and return sent at once leave one decision and one event (`int:workflow-run-flow-api`). (5) Fail, retry, a pause of 3 WIB days, resume and cancel keep all earlier rows and move the due date by 3 days (`int:workflow-run-flow-api`). (6) In a paused, failed, completed and canceled run exactly the commands of Register C work; ticks, proof and withdrawing are refused in all four, and so is withdrawing proof of attempt 1 during attempt 2 (`int:workflow-run-flow-api`). (7) Review notices go to at most 10 listed leaders, never to the submitter, to the `owner` when nobody is left, and to nobody when the `owner` submitted (`int:workflow-run-flow-api`). (8) Canceling a run solves its open step items, failing a step solves the assigned one; a retry sends it again unless its person retried, and a new run owner of a failed run gets `workflow_run_failed` (`int:workflow-run-flow-api`). (9) The step person who is not run owner gets `403` on pause, cancel and a new person; a Staff run owner succeeds; a new run owner is accepted while the run is paused or failed (`int:workflow-run-flow-api`).
- **Verification:** `int:workflow-run-flow-api`, `int:workflow-run-api`, `int:inbox-api`, `int:cross-team-isolation`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `workflow-run-flow-api-tests`, `workflow-run-api-tests`, `inbox-api-tests`, `cross-team-isolation-tests`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A person approves their own work without being `owner`.
- **Rollback/Migration State:** Switch the module off, then revert the commit.
- **Non-Scope:** Migration, lists, screens, delegation of approval.
- **Escalation Conditions:** As in `TASK-138`.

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`), [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`) and [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md) (Batch 04 tranche B1: `TASK-100`–`TASK-105`), and [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) (`REPAIR-UI-GATE-CONCURRENCY`, Batch 05, Hybrid Messages part 1 up to `TASK-189`), and [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md) (Hybrid Messages up to `TASK-120` and its repairs), and [`docs/archive/TASKS-2026-12-29.md`](docs/archive/TASKS-2026-12-29.md) (`TASK-121`), [`docs/archive/TASKS-2026-12-30.md`](docs/archive/TASKS-2026-12-30.md) (tasks closed on that day).
