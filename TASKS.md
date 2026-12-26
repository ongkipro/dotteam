# Tasks — dotteam

Updated: 2026-12-25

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
lint`. The UI gate is `ui-audit check --surface admin --contract
design/admin-contract.json` (including geometry) on each snapshot at its own
width, 390/1366/1536 px (`DEC-031` (7)). Each wave ends with `project-check`,
`codemap-check`, `delivery-ledger --repo . verify` and `ci-local`; integration
and browser suites never run together (A7).

**Hybrid preparation — reserved TASK-110–121, not active.** [DEC-033](DECISIONS.md)
is Proposed. [DEC-034](docs/PRD.md#approved-hybrid-direction) accepts six product and UX constraints, not the implementation contract. Do not start these tasks from global READY alone. Require TASK-109
closure, the Wave 1 thin integration milestone, accepted scope and a recorded
insertion point per [readiness](docs/spec/09-delivery-roadmap.md#hybrid-readiness).
This does not supersede Batch 05. Reserve the IDs even if ordinary batches start
first. TASK-117 is conditional and nonblocking; if enabled it must pass before
TASK-121. Optional transport, FTS5 rollout and durable personalization require
separate measured decisions. Each test selector below names a required future
fixture, not an existing pass. Use the verification shorthand above. No empty
suite counts. All R3 tasks require an independent review before integration.
Use the existing wave close checks and [development structure](docs/spec/09-delivery-roadmap.md#development-structure).

### TASK-110: Freeze conversation scope and compatibility
- **Requirement:** FR-03
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/spec/02-feature-specification.md`, `docs/spec/07-api-cli-mcp.md`, `docs/spec/08-security-quality.md`, `packages/shared/src/contracts/conversations.ts`, `apps/web/tests/unit/conversation-contract*.test.ts`, `docs/evidence/task-110/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `shared.conversations`
- **Accepted Invariants:** Signed-off history, retention, room permissions, audience revision, bounds and disabled behavior. Record fixture volume, concurrency and p95/freshness targets per spec 12; no implied DM access.
- **Depends On:** TASK-109
- **Blocked by:** DEC-033 acceptance, completed Wave 1 thin integration and recorded scheduling decision. Keep blocked until the actual integration task ID is added to Depends On.
- **Done when:** Schema fixtures reject unknown fields and prove legacy readers compatible.
- **Verification:** unit:conversation-contract, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-111: Add guarded room and message storage
- **Requirement:** AC-21
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/src/lib/conversations/**`, `apps/web/tests/integration/conversation-storage*.test.ts`, `docs/evidence/task-111/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `db.conversations`
- **Accepted Invariants:** Use current D1 grants, unique scope identity, monotone sequences, same-room roots and atomic receipts. No change to comment parents.
- **Depends On:** TASK-110
- **Done when:** Fresh and upgraded test D1 reject invalid roots and cross-scope access; two opens produce one room.
- **Verification:** int:conversation-storage, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Additive only; disable writers and retain committed data. Verify upgrade and rollback on synthetic DB.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-112: Expose scoped history and retry-safe send
- **Requirement:** AC-22
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/playwright.config.ts`, `apps/web/tests/e2e/helpers/conversation-profile.ts`, `apps/web/worker/conversations.ts`, `apps/web/worker/index.ts`, `apps/web/src/lib/conversations/**`, `apps/web/tests/integration/conversation-api*.test.ts`, `docs/evidence/task-112/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `api.conversations`
- **Accepted Invariants:** Guard writes at commit. Bound history, mentions and sender rates. Mount the shared API-base module and capability reader per spec 07. Provide default-off synthetic startup profiles. Emit no new Inbox kinds until TASK-113 readers ship.
- **Depends On:** TASK-111
- **Done when:** Parallel replay yields one effect, conflicting key fails, revoked sender gets no success receipt.
- **Verification:** int:conversation-api, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-113: Separate read progress and Inbox delivery
- **Requirement:** AC-23
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/inbox.ts`, `apps/web/src/lib/inbox/**`, `apps/web/src/lib/conversations/**`, `apps/web/worker/inbox.ts`, `apps/web/worker/conversations.ts`, `apps/web/src/app/api/inbox.ts`, `apps/web/src/app/features/inbox/**`, `apps/web/tests/integration/conversation-inbox*.test.ts`, `apps/web/tests/e2e/inbox-screen*.spec.ts`, `docs/evidence/task-113/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `api.inbox`
- **Accepted Invariants:** Ship compatible readers before new event kinds. Deduplicate mentions; mute is not revocation.
- **Depends On:** TASK-112
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Read-all leaves thread progress intact; one alert per event; stale device cannot rewind progress.
- **Verification:** int:conversation-inbox, e2e:inbox-screen, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-114: Connect shell, rooms and threads
- **Requirement:** UI-11
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-updates/**`, `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/messages/**`, `apps/web/src/app/features/project-tabs/**`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/routes/app.messages*.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/e2e/messages-shell*.spec.ts`, `docs/evidence/task-114/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** Use the capability reader. Project tab links to the same Messages route; Record decision opens the blank Updates form. Default off, five existing mobile tabs, independent draft per destination.
- **Depends On:** TASK-113
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Open from project and Inbox, reply once, return to the selected row. Retry preserves newer edits; denial clears previews.
- **Verification:** e2e:messages-shell, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-115: Link tasks and personal saves safely
- **Requirement:** AC-24
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/permissions/**`, `apps/web/src/lib/projects/**`, `packages/shared/src/contracts/tasks.ts`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/tasks/**`, `apps/web/src/lib/conversations/**`, `apps/web/worker/tasks.ts`, `apps/web/worker/conversations.ts`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/tests/integration/message-task-bridge*.test.ts`, `docs/evidence/task-115/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `domain.task-source`
- **Accepted Invariants:** Implement GET task-audience and compare the exact canonical grant set inside guarded creation; independent title, current source and destination checks. Saves are private references.
- **Depends On:** TASK-114
- **Done when:** Permission change stops commit. A replay returns one task. No title, count or preview leaks in either direction.
- **Verification:** int:message-task-bridge, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Additive only; disable writers and retain committed data. Verify upgrade and rollback on synthetic DB.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-116: Complete task, save and return surfaces
- **Requirement:** AC-25
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/**`, `apps/web/src/app/features/task-detail/**`, `apps/web/src/app/api/tasks.ts`, `apps/web/src/app/api/conversations.ts`, `apps/web/tests/e2e/message-task-bridge*.spec.ts`, `docs/evidence/task-116/**`
- **Canonical Contract Owners:** `ui.task-source`
- **Accepted Invariants:** Fetch task-audience on destination change and require fresh confirmation on conflict. No hidden quote, cross-device draft promise or double submission.
- **Depends On:** TASK-115
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Journey 04 and 12 pass including lost response, blocked submit, save removal and focus return.
- **Verification:** e2e:message-task-bridge, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-117: Verify DM disclosure before extending rooms
- **Requirement:** AC-21
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/team-workspace/**`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/conversations/**`, `apps/web/worker/conversations.ts`, `apps/web/src/app/features/messages/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/tests/integration/conversation-dm*.test.ts`, `apps/web/tests/e2e/messages-dm*.spec.ts`, `docs/evidence/task-117/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `domain.dm`
- **Accepted Invariants:** Conditional on documented audited owner oversight and retention. No extra participants or inferred grants.
- **Depends On:** TASK-116
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Pair is unique and unrelated members see nothing. If deferred, leave TASK-117 open; TASK-121 checks only the disabled path.
- **Verification:** int:conversation-dm, e2e:messages-dm, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-118: Align personal work and attention projections
- **Requirement:** AC-27
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/workspace-overview/**`, `apps/web/src/app/features/my-work/**`, `apps/web/src/app/features/team-workspace/**`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/api/inbox.ts`, `apps/web/tests/e2e/workspace-attention*.spec.ts`, `docs/evidence/task-118/**`
- **Canonical Contract Owners:** `ui.attention`
- **Accepted Invariants:** Use existing scoped readers. No fabricated capacity, hidden financial widgets or duplicate obligations.
- **Depends On:** TASK-116
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Journeys 02, 17 and 18 preserve scope and show partial failure separately from zero.
- **Verification:** e2e:workspace-attention, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-119: Measure and scope message discovery
- **Requirement:** AC-26
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/conversations/**`, `apps/web/tests/integration/message-retention*.test.ts`, `packages/shared/src/contracts/search.ts`, `apps/web/src/lib/search/**`, `apps/web/worker/search.ts`, `apps/web/src/app/features/search/**`, `apps/web/src/app/api/search.ts`, `apps/web/tests/integration/message-search*.test.ts`, `apps/web/tests/e2e/message-search*.spec.ts`, `docs/evidence/task-119/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `api.search`
- **Accepted Invariants:** Exclude DMs. Gate search on scoped retention, offboarding, restore and removal tests. Compare existing scoped search vs FTS5 locally; separately measure HTTP delivery against TASK-110. No live index or socket.
- **Depends On:** TASK-116
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Excluded users get no hits or counts. Record plan, p95, freshness, load and failures against agreed budgets.
- **Verification:** int:message-retention, int:message-search, e2e:message-search, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-120: Add personal shortcuts and contextual create
- **Requirement:** AC-28
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/search/**`, `apps/web/src/app/features/messages/**`, `apps/web/tests/e2e/workspace-shortcuts*.spec.ts`, `docs/evidence/task-120/**`
- **Canonical Contract Owners:** `ui.shortcuts`
- **Accepted Invariants:** Actor-scoped session recents and shortcuts only. No persisted preference store without a separately reviewed contract.
- **Depends On:** TASK-118, TASK-119
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Clear, revoke and switch identities without stale titles; command cancellation causes no write.
- **Verification:** e2e:workspace-shortcuts, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

### TASK-121: Prove hybrid continuity and fallback
- **Requirement:** AC-29
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/spec/12-acceptance-and-traceability.md`, `docs/spec/09-delivery-roadmap.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `apps/web/tests/e2e/hybrid-continuity*.spec.ts`, `docs/evidence/task-121/**`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/wrangler.jsonc`, `.github/**`
- **Canonical Contract Owners:** `delivery.hybrid`
- **Accepted Invariants:** Record optional scope explicitly. Require TASK-117 evidence if DMs are enabled; otherwise prove no DM entry or callable command and mark DM journeys deferred. No navigation replacement or hosted resources.
- **Depends On:** TASK-120, TASK-117 (mandatory when DM enabled)
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** All enabled journeys and rollback pass with local evidence and required visual verdict. List each of the 18 journeys once with its result, fixture, revision and artifact or deferral reason. Compare HTTP freshness and local p95 with TASK-110 targets and TASK-119 results; require independent approval.
- **Verification:** e2e:hybrid-continuity, project-check, codemap-check, ci-local, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration or scope change.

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`), [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`) and [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md) (Batch 04 tranche B1: `TASK-100`–`TASK-105`).
