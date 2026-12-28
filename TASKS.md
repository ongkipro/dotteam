# Tasks — dotteam

Updated: 2026-12-28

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

**Hybrid Messages (`DEC-033`, `DEC-034`, `DEC-036`–`DEC-039`; in execution).** Decisions, shared rules (`HM-R*`), registers and all contracts stay in [`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md); part 1 (waves H.1 and H.2) closed `PASS` and is archived in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) and [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md); part 2 is below. `TASK-117` (DMs) stays `DEFERRED`.

**Hybrid Messages, part 2 of 2 (waves H.3 to H.6).**

### TASK-120: Add personal shortcuts and contextual create
- **Requirement:** AC-28
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/search/**`, `apps/web/src/app/features/messages/**`, `apps/web/tests/e2e/workspace-shortcuts*.spec.ts`, `docs/evidence/task-120/**`, `apps/web/tests/e2e/shell-navigation.spec.ts`, `apps/web/tests/unit/shell-nav-registry.test.ts`, `apps/web/tests/e2e/messages-off-shortcuts*.spec.ts`
- **Canonical Contract Owners:** `ui.shortcuts`
- **Accepted Invariants:** Actor-scoped session recents and shortcuts only. No persisted preference store without a separately reviewed contract. Follows `HM-R5`. Recents are checked against the rooms and projects the actor can open now before a title is shown, and are cleared on sign-out and on a change of person. Rooms read under oversight never enter recents. Contextual create offers only what the actor may create, and never a DM.
- **Depends On:** TASK-118, TASK-192
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Clear, revoke and switch identities without stale titles; command cancellation causes no write; after removal from a channel its name is gone from the palette without a click; Staff see no team-channel command; highlighting an oversight channel writes no audit row; an opened oversight channel does not enter recents; with the off profile no message command exists.
- **Verification:** e2e:workspace-shortcuts, gate:workspace-shortcuts, e2e:shell-navigation, unit:shell-nav-registry, e2e:search-screen, e2e:messages-shell, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `workspace-shortcuts-e2e`, `workspace-shortcuts-ui-gate`, `shell-navigation-e2e`, `shell-nav-registry-unit`, `search-screen-e2e`, `messages-shell-e2e`, `typecheck`, `lint`, `messages-off-e2e`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### REPAIR-MESSAGES-ZOOM: Messages fit a short window
- **Requirement:** AC-24 (constraints: AC-29, `DEC-029`, `HM-R5`)
- **Risk Level:** R2
- **Job:** repair
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/**`, `apps/web/tests/e2e/messages-zoom.spec.ts`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `packages/**`, `apps/web/src/app/features/shell/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** At 200 % zoom of 1366 x 768 (683 x 384) and on a 390 x 664 screen the message field, `Send` and the last message are free above the tab bar in a room and in a thread. The stream is at least 60 px high on arrival and 44 px with a two-line draft. The sentence about earlier messages stays whole. No room, thread or Saved page is longer than the window. Rules for short windows apply below 30rem of height only; other sizes keep their layout.
- **Depends On:** TASK-116
- **Regression Checks:** `messages-zoom-e2e`, `messages-shell-e2e`, `messages-thread-e2e`, `messages-admin-e2e`, `messages-shell-ui-gate`, `messages-thread-ui-gate`, `typecheck`, `lint`, `codemap-check`, `project-check`
- **Done when:** `messages-zoom.spec.ts` fails without the repair and passes with it; the suites and gates of Messages stay green.
- **Verification:** `e2e:messages-zoom`, `e2e:messages-shell`, `e2e:messages-thread`, `e2e:messages-admin`, `gate:messages-shell`, `gate:messages-thread`, `typecheck`, `lint`, `codemap-check`, `project-check`
- **Reopen Conditions:** Part of a room cannot be reached at a supported size.
- **Rollback/Migration State:** Revert the files; no data.
- **Non-Scope:** Shell, tab bar, a new page design.
- **Escalation Conditions:** The shell must change.

### REPAIR-MESSAGES-CONTINUITY: Repairs from the review across the Messages tasks
- **Requirement:** AC-29 (constraints: AC-23, AC-26, `DEC-036`, `HM-R5`)
- **Risk Level:** R2
- **Job:** repair
- **Capability:** `application-security`, `admin-product-ux`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/conversations.ts`, `docs/openapi.json`, `apps/web/src/lib/conversations/message-read.ts`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/features/messages/**`, `apps/web/src/app/features/inbox/inbox-page.tsx`, `apps/web/src/app/features/project-tabs/project-layout.tsx`, `apps/web/src/app/features/project-updates/project-updates-page.tsx`, `apps/web/src/app/features/task-detail/task-source.tsx`, `apps/web/tests/e2e/{messages-shell,messages-thread,message-task-bridge}.spec.ts`, `apps/web/tests/integration/conversation-inbox.test.ts`, `apps/web/tests/unit/{messages-thread,conversation-contract}.test.ts`, `CODEMAP.md`, `ARCHITECTURE.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/worker/auth.ts`, `apps/web/src/app/features/shell/**`
- **Canonical Contract Owners:** `ui.messages`, `domain.message-read`
- **Accepted Invariants:** (1) Room names, previews and message text held from an earlier visit to Messages show only after a read of this visit confirmed them; a room read under oversight is never read again by itself. (2) The history answer of a thread carries its own number of unread replies; the client opens the thread and marks it read by that number, and an unfollowed thread read to its end counts as read. (3) Every opening by a person asks the server again after a denial: Inbox item, Discussion tab, existing channel, the thread of a linked message. (4) The last answer about features holds when a refresh fails. (5) A refused room list or project discussion asks again which features are on. (6) `Create task` from a closed discussion starts without a project, and a message with an unknown delivery is shown once and not called unsent. No permission rule, write statement or migration changes.
- **Depends On:** TASK-120, REPAIR-MESSAGES-ZOOM
- **Regression Checks:** `messages-shell-e2e`, `messages-thread-e2e`, `message-task-bridge-e2e`, `messages-admin-e2e`, `workspace-attention-e2e`, `inbox-screen-e2e`, `conversation-inbox-tests`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `project-check`
- **Done when:** Each repair has a test that failed on the old code and passes now; every mutation probe fails a test.
- **Verification:** `e2e:messages-shell`, `e2e:messages-thread`, `e2e:message-task-bridge`, `e2e:messages-admin`, `e2e:workspace-attention`, `e2e:inbox-screen`, `int:conversation-inbox`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `project-check`
- **Reopen Conditions:** Text of a room shows before access was confirmed, or a thread keeps a wrong unread count.
- **Rollback/Migration State:** Revert the files; no data.
- **Non-Scope:** The Inbox list held from an earlier visit (names only), a Discard button for unsent text of an archived room, the recorded first read when an owner follows an outdated member row.
- **Escalation Conditions:** A repair needs a permission rule or a write statement.

### TASK-121: Prove hybrid continuity and fallback
- **Requirement:** AC-29
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/spec/12-acceptance-and-traceability.md`, `docs/spec/09-delivery-roadmap.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `OBSERVABILITY.md`, `apps/web/tests/e2e/hybrid-continuity*.spec.ts`, `docs/evidence/task-121/**`, `apps/web/tests/e2e/messages-off*.spec.ts`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/wrangler.jsonc`, `.github/**`
- **Canonical Contract Owners:** `delivery.hybrid`
- **Accepted Invariants:** The orchestrator writes the five documents at integration; the worker writes the browser tests and the evidence. Record optional scope explicitly. Require `TASK-117` evidence if DMs are enabled; otherwise prove no DM entry, no callable DM command (`404` on direct request), and mark DM journeys `DEFERRED`. No navigation replacement or hosted resources.
- **Depends On:** TASK-120, REPAIR-MESSAGES-CONTINUITY
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** All enabled journeys and rollback pass with local evidence and required visual verdict. The rollback proof turns the flags off over a fixture that already holds rooms, messages, saves, alerts and linked tasks: `GET /api/v1/conversations/capabilities` returns `200` with all flags `false`, every other conversation, save, linking, message search and DM request returns `404`, and task detail, search, overview, My work, team workspace and Inbox show no error and no message data. After the documents are written, `python3 -B scripts/check-md-links.py` passes. List each of the 18 journeys once with its result, fixture, revision, and artifact or deferral reason. Compare HTTP freshness and local p95 with `TASK-110` targets and `TASK-119` results; require independent approval.
- **Verification:** e2e:hybrid-continuity, gate:hybrid-continuity, e2e-shards, ui-gate-all, openapi-check, project-check, codemap-check, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `hybrid-continuity-e2e`, `hybrid-continuity-ui-gate`, `e2e-shards`, `ui-gate-all`, `openapi-check`, `project-check`, `codemap-check`, `typecheck`, `lint`, `messages-off-e2e`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`), [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`) and [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md) (Batch 04 tranche B1: `TASK-100`–`TASK-105`), and [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) (`REPAIR-UI-GATE-CONCURRENCY`, Batch 05, Hybrid Messages part 1 up to `TASK-189`), and [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md) (`TASK-113`–`TASK-115`).
