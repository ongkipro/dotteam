# Tasks — dotteam

Updated: 2026-12-19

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

**Batch 00a — local foundation spike.** Proves on the local Workers runtime the
mechanics every later batch depends on. Synthetic data only; zero Cloudflare
account login, zero remote bindings, and zero deploy. Per `DEC-030`, local
development flows directly from `Batch 00a` (`TASK-019`, `TASK-002`..`009`, and
`TASK-012` local `ADR-0001`) straight into local `Batches 01–08` on local Vite
+ local `workerd` D1/R2 without waiting for hosted staging, while `TASK-013`–
`015` move to the **Deferred Final Deployment Phase** after local development
completes. Mapping of `docs/spec/10` §Batch 00 steps:
1 → TASK-019, TASK-002; 2 → TASK-004 (PWA caching deferred to Batch 01);
3 → TASK-007, TASK-008; 4 → TASK-005, TASK-006 (money allocation concurrency
deferred to Batch 07); 5 → TASK-009 (hosted restore rehearsal → TASK-015 in
Final Deployment Phase); 6 → local stdio/localhost MCP in Batch 05 (remote
staging MCP → TASK-014 in Final Deployment Phase); 7 → TASK-002 locally,
TASK-013 and TASK-015 hosted in Final Deployment Phase; 8 → TASK-012 (local
`ADR-0001`).

**Batch 00a parallel wave plan (`DEC-031`).** Children edit code paths only;
`p1` writes `CODEMAP.md`, `ARCHITECTURE.md`, `DECISIONS.md` and spec rows during
each task's ledger run on `main`.

| Wave | Parallel tasks | Integration order on `main` | Single-writer notes |
|---|---|---|---|
| 0.0 | `TASK-019` | 019 | Pre-declares local `DB`/`FILES` bindings and an empty `packages/shared/src/index.ts` barrel |
| 0.1 | `TASK-004` ‖ `TASK-005` ‖ `TASK-003`, then `TASK-002` when a slot frees | 005 → 004 → 003 → 002 | `TASK-005` is the only lockfile writer; `TASK-004` the only `wrangler.jsonc` writer; helpers `db-*` vs `domain-*` |
| 0.2 | `TASK-006` ‖ `TASK-007` | 006 → 007 | `TASK-007` is the only lockfile and migration writer |
| 0.3 | `TASK-008` ‖ `TASK-009` | 008 → 009 | `TASK-009` regenerates its migration on the rebased `main` |
| 0.4 | `TASK-012` | 012 | Written by `p1`; accepted automatically per `DEC-031` (5) |

Each wave ends with `heavy-run --lock dotteam-env -- project-check --full .`,
`codemap --root . --check` and `delivery-ledger --repo . verify`, plus
`ci-local` on the latest local commit once `TASK-002` exists.

### TASK-019: Workspace monorepo and apps/web toolchain scaffold
- **Requirement:** AC-19 (constraints: DEC-003, DEC-010, DEC-011, DEC-029, DEC-030, DEC-031, DEC-032)
- **Risk Level:** R3 (`apps/web/wrangler.jsonc` floor)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `wrangler`, `ui-validation` (placeholder render only)
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.gitignore`, `apps/web/**`, `packages/shared/**`, `docs/evidence/**`, `AGENTS.md`, `README.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `DECISIONS.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`
- **Canonical Contract Owners:** `platform.toolchain`, `platform.worker-config`
- **Accepted Invariants:** Clean monorepo boundary per `DEC-010` running 100% locally on local `workerd` + Vite 8 with zero Cloudflare account login, zero remote bindings, and zero `wrangler deploy` (`DEC-030`): repository root adds only `package.json` (thin workspace script runner pinning Node LTS `engines` and `pnpm` `packageManager`, with `"test": "pnpm --dir apps/web exec vitest run"` so `--project unit|integration` forwards cleanly from root), `pnpm-workspace.yaml` (`apps/*`, `packages/*`), and `pnpm-lock.yaml` — zero Vite, Vitest, Wrangler, TypeScript, ESLint, Drizzle or HTML config files at repository root; `apps/web/` encapsulates `package.json`, `vite.config.ts`, `vitest.config.ts`, `eslint.config.js`, `tsconfig*.json`, `index.html`, `.dev.vars.example`, `wrangler.jsonc` (`compatibility_date` pinned, `nodejs_compat`, synthetic local `DB` D1 with `migrations_dir: "drizzle"` and `FILES` R2 bindings, no account ID or route), generated `worker-configuration.d.ts` (`--strict-vars=false`), `worker/index.ts` (default export only, `/api/health` + JSON `404` on unknown `/api/*` + `ASSETS` fallback), `src/app/` placeholder shell, and `tests/{unit,integration}`; Vitest defines projects `unit` (Node) and `integration` (`@cloudflare/vitest-plugin` `workerd` with config-defined test bindings so CI needs no `.dev.vars`); `packages/shared` exports unbuilt TypeScript source from an initially empty `packages/shared/src/index.ts` barrel (later tasks add modules beside it); the Worker uses Hono (`DEC-003`) and pins follow `DEC-011` exactly, with `volum-admin` used as a source-file reference only (`DEC-032`); preserves `DEC-029` guardrails (single headless primitive `base: "radix"` when UI primitives are installed, zero `@base-ui/react`, zero `@clerk/react`/demo-auth/dark-mode, zero `Sparkles` icons); candidate toolchain pins in `DEC-011` are re-verified and promoted to `Accepted` on `PASS`.
- **Depends On:** None
- **Regression Checks:** `project-check`, `api-health-test`, `codemap-check`
- **Runtime Evidence:** Local dev server renders the placeholder shell at 390 px and 1440 px without console errors; `/api/health` answers from the Worker; artifacts stored in `docs/evidence/task-019/`.
- **Visual Contract:** Placeholder shell only: white page, product name (`DotTeam`), no designed components; rejected if it implies finished screens or places web/Worker config files at the repository root.
- **Done when:** `pnpm install --frozen-lockfile` succeeds, `heavy-run --lock dotteam-env -- project-check --full .` prints `VERIFIED` (running typecheck, lint, `unit` + `workerd` `integration` tests including `/api/health`, and build), and `codemap --root . --check` exits 0.
- **Verification:** `heavy-run --lock dotteam-env -- project-check --full . && codemap --root . --check`
- **Reopen Conditions:** A later task cannot run its tests without changing the toolchain configuration, or any web/Worker config file spills into the repository root.
- **Rollback/Migration State:** Not applicable (new files only)
- **Non-Scope:** Auth, schema, designed UI, CI workflow, any deploy
- **Escalation Conditions:** The candidate plugin and runtime combination in `DEC-011` fails to build after one repair attempt; record the conflict and stop.

### TASK-002: CI baseline on GitHub Actions
- **Requirement:** AC-19 (constraints: `docs/spec/08` §Cloudflare-specific security gates and §Delivery discipline)
- **Risk Level:** R3 (`.github/workflows` floor)
- **Job:** implementation
- **Capability:** `github-actions`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `.github/workflows/**`, `CODEMAP.md`
- **Protected Paths:** `.github/workflows/**`
- **Canonical Contract Owners:** `delivery.ci`
- **Accepted Invariants:** Actions pinned by full commit SHA; `permissions: contents: read`; steps run the same `typecheck`, `lint`, `test`, `build` scripts as `package.json`; no secrets, Cloudflare tokens or deploy steps; pull requests from forks get no bindings.
- **Depends On:** TASK-019
- **Regression Checks:** `actionlint`
- **Done when:** In-run: `actionlint` passes and the workflow's script names match `package.json`. After the standing local commit (`DEC-031`): `ci-local` passes for that commit. No push is made; a hosted `gh run watch` check waits for an explicit owner push request.
- **Verification:** `actionlint .github/workflows/*.yml`
- **Reopen Conditions:** A hosted run fails on a commit where `project-check` passes locally.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Deployment workflow
- **Escalation Conditions:** Hosted Actions is unavailable; rely on `ci-local` and record it in `STATUS.md`.

### TASK-003: Synthetic fixture and deterministic domain rules
- **Requirement:** AC-05 (constraints: AC-03, AC-06, AC-07, AC-09, AC-10, AC-12, AC-13, DEC-021, DEC-022, DEC-023, DEC-024, DEC-025, DEC-026, DEC-028, DEC-029, DEC-032)
- **Risk Level:** R3 (money rules)
- **Job:** implementation
- **Capability:** `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/**`, `apps/web/src/lib/**`, `apps/web/tests/unit/**`, `apps/web/tests/helpers/domain-*`, `docs/spec/09-delivery-roadmap.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/money/**`, `packages/shared/money/**`
- **Canonical Contract Owners:** `domain.progress`, `domain.health`, `domain.task-status`, `domain.triage`, `domain.workflow`, `domain.client-publication`, `domain.money`, `domain.assets`
- **Accepted Invariants:** Pure functions only, with no new dependency (no `zod` in this task); `amount_idr` stores whole rupiah (`IDR` exponent `0`, IDR 5,000,000 stored as `5000000`) while `USD` keeps exponent `2`, and WIB logic uses native `Intl` with fixed `+07:00` arithmetic (`DEC-032`). Weighted progress gives `Finite` (`reporting_mode = 'finite'`) v1 = 50 %, v2 = 40 %, zero denominator = Unknown, while `Retainer` (`reporting_mode = 'retainer'`) hides artificial `0–100%` lifecycle progress bars and outputs `period_kpi_summary` (missing actuals labeled `Unknown`, never `0`; `DEC-024`); `domain.client-publication` computes deterministic `7`-day `Asia/Jakarta` WIB publication freshness (`awaiting_update` after `> 7` calendar days without auto-publish) and validates post-archive `ShareLink` default revocation vs bounded `Final Handover` expiry (`30` days default, `<= 90` days max, rejecting unbounded/`> 90`-day retention; `DEC-024`); `domain.health` computes deterministic `Asia/Jakarta` WIB base health (`On track`, `At risk`, `Off track` + factual reason) and enforces 7-day manual override expiry preserving computed base health (`DEC-022`); task transitions follow `docs/spec/02` and `DEC-022` with Blocked orthogonal to status, `>= 1` ready evidence item mandatory before `In progress → In review`, and Reviewer-only `Done` sign-off; `domain.triage` (`DEC-023`) enforces two-track `Captured → Triage` separating Track 1 `In-Scope` (creating or linking a `Task` without altering `baseline_version`, `Budget`, or published `PublicSnapshot`) from Track 2 `Out-of-Scope` `ScopeChange` requiring schedule impact, `IDR` cost/contract impact, mandatory non-empty audit reason, and `requiresOwnerApproval` strategic `owner` gate (`403 FORBIDDEN` on unilateral `Director`/`CTO` approval); `domain.workflow` (`DEC-023`, `DEC-028`) models a standalone domain-agnostic multi-division `FR-08` workflow engine 100% independent of `FR-09` Knowledge/SOP docs (optional `nullable doc_id`, built-in step instructions, flexible evidence), enforcing own `WorkflowVersion` `pinned_version` (publishing `v2` applies to new runs only; migrating active `v1` runs requires explicit audited `Director`/`CTO`/`owner` opt-in) and `nullable project_id` dual project-scoped or team/division/organization-scoped execution; `domain.money` enforces mandatory `amount_idr` in integer minor units as the primary ledger currency alongside optional `original_currency`/`original_amount`, strict `parseRupiah()` integer parsing (`/^(?:[0-9]+|[0-9]{1,3}(?:\.[0-9]{3})+)$/` + safe integer bounds, rejecting `'1.5'`, `'1e5'`, `'0x10'`, and strictly forbidding `z.coerce.number().int()` or JS `Number()` coercion that parses `'100.000'` as `100` per `DEC-029`), and deterministic Wise transaction-date FX / bank-settled `IDR` conversion rules (`DEC-021`), `Invoice` (`Draft → Issued → Void`) zero cash effect on issue, partial payment (*termin*) anti-over-allocation (`allocated_idr <= min(payment_unallocated_idr, invoice_remaining_idr)`), WIB `Overdue` (`due_date` in `Asia/Jakarta` with `remaining_idr > 0`), linked `Void` reversal requiring non-empty audit reason, strict separation of the 3 financial bases — `net_cash_idr` (`IDR 5,000,000` synthetic fixture net cash movement, never labeled `Profit` or total revenue), `Budget` utilization (`actual_paid_idr + committed_unpaid_idr` vs `total_budget_idr` flagging `overage` without mixing unpaid commitments into cash), and `gross_margin_est_idr` (`contract_value_idr - (direct_paid_idr + direct_committed_idr)` with company/division overhead scope) — plus financial role isolation guards (`Staff` `403 FORBIDDEN`, `Finance` operator grant, `requiresOwnerApproval` strategic budget gate, `owner`-exclusive `Recorded` correction approval; `DEC-025`); `domain.assets` (`DEC-026`) separates `physical_state` (`Active`/`Maintenance`/`Lost`/`Retired`) from `custody_state` (`Available`/`Assigned`), rejects overlapping physical assignments until explicit `Return + physical condition inspection + Acknowledge` restores `Available` (preserving history after `Retired`), enforces `used_seats <= seat_capacity`, `vault_pointer_only` (rejecting secret/password/API-key/token fields), and deterministic `H-30` / `H-7` `Asia/Jakarta` WIB renewal alert windows with zero auto-created `Recorded` cash entries, enforces `Staff` `403 FORBIDDEN` on unilateral asset assignment or procurement approval (`requiresOwnerApproval` strategic procurement gate), and guarantees idempotent single-asset creation/linking when an `Ordered` procurement transitions to `Received`; fixtures use synthetic names and no real email, token or bank data.
- **Depends On:** TASK-019
- **Regression Checks:** `unit-tests`
- **Done when:** Unit tests assert every number in `docs/spec/12` §Shared synthetic fixture and every transition rule in `docs/spec/02` §Execution and state.
- **Verification:** `pnpm test --project unit`
- **Reopen Conditions:** A spec change alters a fixture number or transition rule.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Persistence, UI
- **Escalation Conditions:** A rule is ambiguous; record it in `docs/spec/09` §Open decisions instead of guessing.

### TASK-004: Worker-first routing and response headers
- **Requirement:** AC-19 (constraints: AC-08, AC-CJ-01)
- **Risk Level:** R3 (`apps/web/wrangler.jsonc` floor)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/wrangler.jsonc`, `apps/web/worker/**`, `apps/web/public/**`, `apps/web/tests/integration/**`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`
- **Canonical Contract Owners:** `platform.routing`, `security.response-headers`
- **Accepted Invariants:** `/api/*`, `/mcp`, `/mcp/*`, `/.well-known/*`, `/files/*` and `/p/*` reach Worker code before static-asset or SPA fallback, including direct navigation; an unknown `/.well-known/*` path returns 404, never `index.html`; private and unlisted responses send `Cache-Control: private, no-store`; unlisted pages add `X-Robots-Tag: noindex, noarchive` and `Referrer-Policy: no-referrer`; static app responses carry CSP and frame protections; an unknown share token returns a neutral denial without project metadata.
- **Depends On:** TASK-019
- **Regression Checks:** `routing-tests`
- **Done when:** Integration tests issue direct GET requests for each route class (including `/.well-known/oauth-protected-resource`) and assert handler, status and headers; `ARCHITECTURE.md` lists the implemented boundary and its threat row.
- **Verification:** `pnpm test --project integration -- routing`
- **Reopen Conditions:** A new protected route class is added without a routing test.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Share-link storage, authentication, PWA service worker (Batch 01)
- **Escalation Conditions:** Selective Worker-first routing cannot be expressed with the pinned asset configuration.

### TASK-005: D1 spike schema, migrations and parameter chunking
- **Requirement:** AC-INT-03 (constraints: AC-19, DEC-003, DEC-029, DEC-030, DEC-032)
- **Risk Level:** R3 (`drizzle` floor)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), official Drizzle D1 docs
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/drizzle.config.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/package.json`, `apps/web/vitest.config.ts`, `package.json`, `pnpm-lock.yaml`, `apps/web/tests/integration/**`, `apps/web/tests/helpers/db-*`, `CODEMAP.md`
- **Protected Paths:** `apps/web/drizzle/**`
- **Canonical Contract Owners:** `data.schema`, `data.migrations`
- **Accepted Invariants:** Spike tables only (`spike_actor`, `spike_task` with `version` and `last_mutation_id`, `mutation_receipt`, `audit_event`, `outbox_event`); no `user`, `session`, `account` or `verification` table, which Better Auth's core schema owns in TASK-007 (membership, team and role are app-owned tables, with no Better Auth organization plugin per `DEC-032`); the local `DB` binding comes pre-declared from TASK-019, so this task does not edit `apps/web/wrangler.jsonc`; one Drizzle migration source in `apps/web/drizzle/`; a chunking helper keeps every statement within D1's 100 bound-parameter limit; all SQLite/D1 text timestamp columns and range predicates format UTC bounds uniformly via `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` (`'T'` + `'Z'`), never mixing space-delimited `datetime('now', ...)` (`DEC-029`).
- **Depends On:** TASK-019
- **Regression Checks:** `d1-schema-tests`
- **Done when:** Migrations apply to the local D1 database from scratch; a test inserts and reads 250 ids through the chunking helper.
- **Verification:** `pnpm test --project integration -- d1-schema`
- **Reopen Conditions:** TASK-007 requires a schema change incompatible with these tables.
- **Rollback/Migration State:** Local database only; drop and re-apply.
- **Non-Scope:** Domain schema, auth tables, finance tables
- **Escalation Conditions:** Drizzle cannot generate D1-compatible migrations for the spike tables.

### TASK-006: D1 guarded mutation, idempotency receipt and outbox
- **Requirement:** AC-INT-03 (constraints: AC-INT-04, AC-19, DEC-027, `docs/spec/06` §State and consistency)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `cloudflare` (D1), `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/**`, `apps/web/src/lib/**`, `packages/shared/**`, `apps/web/tests/integration/**`, `apps/web/tests/helpers/db-mutation-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/db/**`
- **Canonical Contract Owners:** `data.mutation-guard`, `integration.idempotency`
- **Accepted Invariants:** One `batch()` per mutation. The conditional `UPDATE` stamps a per-request `last_mutation_id` (`WHERE id = ? AND version = ? AND` actor still active); audit, receipt and outbox inserts are `INSERT … SELECT … WHERE EXISTS (row with that last_mutation_id)`, so a zero-row update (stale version, revoked actor, wrong scope) writes none of them, including when a concurrent writer already advanced `version`. The same idempotency key and payload digest returns the stored receipt within the accepted default **`24`-hour** replay window (ephemeral technical receipt rows auto-purge after `30 days` while committed domain records and `AuditEvent` history remain `permanent_append_only` per `DEC-027`); a different payload returns `IDEMPOTENCY_CONFLICT`.
- **Depends On:** TASK-005
- **Regression Checks:** `d1-mutation-tests`
- **Done when:** Integration tests cover success, stale version, concurrent writer, revoked actor, duplicate key, conflicting key and two simultaneous identical requests, each asserting row counts in all four tables.
- **Verification:** `pnpm test --project integration -- d1-mutation`
- **Reopen Conditions:** Any later mutation path writes audit or outbox rows outside this guard.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Money allocation concurrency (Batch 07)
- **Escalation Conditions:** The guard needs a trigger (`RAISE(ABORT)`) or another mechanism the owner must accept; stop and record the options.

### TASK-007: Better Auth wiring, bootstrap and next-request revocation
- **Requirement:** AC-02 (constraints: AC-01, AC-INT-02, DEC-004, DEC-027, DEC-029, DEC-030, DEC-032)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `better-auth-security`, then `application-security` review
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/drizzle.config.ts`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `apps/web/wrangler.jsonc`, `apps/web/worker-configuration.d.ts`, `apps/web/vitest.config.ts`, `apps/web/.dev.vars.example`, `packages/shared/**`, `apps/web/tests/integration/**`, `apps/web/tests/helpers/auth-*`, `ARCHITECTURE.md`, `DECISIONS.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`, `apps/web/wrangler.jsonc`
- **Canonical Contract Owners:** `identity.session`, `identity.membership`
- **Accepted Invariants:** `better-auth` pinned at or above the floor named in the `better-auth-security` skill, using the Drizzle adapter (SQLite) so `apps/web/drizzle/` stays the single migration source; Better Auth owns only its core tables (`user`, `session`, `account`, `verification`) while membership, team and role are app-owned D1 tables with no organization plugin (`DEC-032`); sign-in is email + password with public sign-up disabled (`DEC-032`); the auth instance is created per request from `env`; no public sign-up or organization creation route; a controlled bootstrap creates the first owner; suspending a member makes the very next request fail with an otherwise valid cookie; membership and next-request revocation are read from D1, never KV (zero KV grace period across Web/CLI/MCP, with expired/revoked session rows auto-purged after `30 days` per `DEC-027`); security-sensitive auth flows (`sign-in`, `password reset`, `invite accept`) traverse the Worker `/api/auth/*` HTTP handler (`auth.handler(request)`) with `BETTER_AUTH_URL` matching the serving origin so `onRequestRateLimit` and origin checks execute (never direct `auth.api.*` calls bypassing HTTP middleware), and D1 session/rate-limit timestamp comparisons format UTC bounds uniformly via `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` (`DEC-029`); secrets come from `apps/web/.dev.vars` locally and test bindings in CI; sign-in CPU time is measured on the local runtime, and rate-limit storage is a D1 table (`DEC-032`), both recorded in DEC-004; MFA/passkeys are `Deferred` to `Batch 09` (`DEC-032`).
- **Depends On:** TASK-004, TASK-005
- **Regression Checks:** `auth-tests`
- **Done when:** Integration tests prove bootstrap, sign-in, suspension followed by a denied request, and absence of any public activation route; DEC-004 records the version, adapter, measured CPU time and rate-limit storage.
- **Verification:** `pnpm test --project integration -- auth`
- **Reopen Conditions:** Revocation passes only because of a cache, or a public activation path appears.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Invitations (TASK-008), CLI and MCP OAuth (TASK-014), UI
- **Escalation Conditions:** Better Auth cannot meet next-request revocation on D1 in Workers; stop and draft ADR options.

### TASK-008: Invitation lifecycle and recovery path
- **Requirement:** AC-01 (constraints: AC-02, DEC-004, DEC-029, DEC-030, DEC-032, `docs/spec/08` §Authentication, invitation and offboarding contract)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `better-auth-security`, `cloudflare-email-service` (availability check only), then `application-security` review
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `packages/shared/**`, `apps/web/tests/integration/**`, `apps/web/tests/helpers/invite-*`, `DECISIONS.md`, `docs/spec/08-security-quality.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `identity.invitation`, `identity.recovery`
- **Accepted Invariants:** Invitations are random, single-use, stored hashed, expiring and revocable; acceptance cannot raise the role granted by the inviter; expired, revoked and reused tokens fail without revealing whether an account exists; invite-accept and recovery requests traverse the Worker `/api/auth/*` HTTP handler (`auth.handler(request)`) with `BETTER_AUTH_URL` matching the serving origin so rate-limit and origin middleware execute (never direct `auth.api.*` bypassing HTTP middleware per `DEC-029`); a manual invitation hand-off works locally without email or hosted Cloudflare Email provisioning (`DEC-030`); invitations expire after `7` days; recovery is an owner-issued, random, single-use, hashed recovery URL produced by the Better Auth reset flow and handed over manually (TTL `60` minutes), every issue and use is audited, and owner break-glass is the controlled local bootstrap command (audited), without weakening invite-only access (`DEC-032`).
- **Depends On:** TASK-007
- **Regression Checks:** `invite-tests`
- **Done when:** Integration tests cover accept, expired, revoked, reused and role-escalation attempts; DEC-004 records the recovery method and that Cloudflare Email Service availability was not checked (no Cloudflare login under `DEC-030`), so the manual hand-off is the local baseline and the availability check is deferred to `Batch 09`.
- **Verification:** `pnpm test --project integration -- invite`
- **Reopen Conditions:** Any path activates membership without a valid invitation.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Sending real email, UI
- **Escalation Conditions:** No recovery method satisfies `docs/spec/08` without an external provider; escalate to the owner.

### TASK-009: Private R2 upload lifecycle
- **Requirement:** AC-CJ-09 (constraints: AC-19, DEC-027, `docs/spec/06` §File lifecycle, `docs/spec/08` §Upload)
- **Risk Level:** R3 (`drizzle` floor)
- **Job:** implementation
- **Capability:** `cloudflare` (R2), `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/tests/integration/**`, `apps/web/tests/helpers/files-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/drizzle/**`
- **Canonical Contract Owners:** `files.upload`, `files.download`
- **Accepted Invariants:** Upload is reserved in D1, streamed (no full buffering) into an immutable private object revision with a byte cap enforced while streaming, a magic-byte check on the first chunk and a streamed SHA-256, and attached only after validation; rejected or interrupted uploads never become attachments (orphan/failed upload reservations carry metadata supporting the accepted **`24`-hour** scheduled cleanup TTL per `DEC-027`); downloads go through an authorizing Worker route that checks the caller and the allowed revision; replacing an attachment never changes a pinned revision; delete tombstones the reference before any `owner`-exclusive unreferenced manual purge (`DEC-027`); no public bucket; this task integrates after TASK-008 and regenerates its Drizzle migration on the rebased `main` (`DEC-031` rule A3).
- **Depends On:** TASK-004, TASK-007
- **Regression Checks:** `file-tests`
- **Done when:** Integration tests cover success, oversize, wrong signature, interrupted write, unauthorized download, revision pinning after replacement and tombstoned delete.
- **Verification:** `pnpm test --project integration -- files`
- **Reopen Conditions:** Any route serves an R2 object without a D1 authorization check.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Client publication of assets, `24`-hour orphan cleanup Cron scheduler (`DEC-027`)
- **Escalation Conditions:** Streaming validation needs a new dependency; justify it first.

### TASK-012: Record Batch 00a outcome as ADR-0001
- **Requirement:** AC-19 (constraints: DEC-003, DEC-004, DEC-029, DEC-030, DEC-031)
- **Risk Level:** R2
- **Job:** review
- **Capability:** `adr-record`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/adr/**`, `DECISIONS.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `docs/spec/06-architecture-data.md`, `docs/spec/10-cloudflare-platform.md`, `docs/spec/12-acceptance-and-traceability.md`, `docs/evidence/**`
- **Protected Paths:** None
- **Canonical Contract Owners:** `architecture.runtime-decision`
- **Accepted Invariants:** The ADR records the **local** `Batch 00a` `workerd` runtime spike outcome (`DEC-030`), citing executed local evidence and pinned versions from TASK-019 and TASK-002 to TASK-009 and directly unblocking local `Batches 01–08` without waiting for hosted Cloudflare deployment; hosted staging, remote MCP, and hosted restore rehearsal items remain labeled `Deferred` to the Final Post-Development Deployment Phase (`DEC-030`); `ARCHITECTURE.md` describes only what exists.
- **Depends On:** TASK-019, TASK-002, TASK-003, TASK-006, TASK-008, TASK-009
- **Regression Checks:** `md-links`
- **Done when:** `docs/adr/ADR-0001-cloudflare-runtime-stack.md` exists, one `ADR-0001` row in `DECISIONS.md` supersedes DEC-003 (and DEC-004 if covered), the spec pack matches the local ADR outcome (`DEC-030`), and it is accepted automatically per `DEC-031` (5) when it contradicts neither `DEC-002` nor `DEC-030`, so local `Batch 01` starts directly.
- **Verification:** `python3 -B scripts/check-md-links.py`
- **Reopen Conditions:** A later batch contradicts a recorded spike result.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Staging deployment
- **Escalation Conditions:** A spike result contradicts DEC-002.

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
- **Verification:** `pnpm test --project integration -- mcp`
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

Local `Batches 01–08` in `docs/spec/09` proceed directly on local Vite + local
`workerd` D1/R2 once local `ADR-0001` (`TASK-012`) is accepted and the owner
selects the next batch (`DEC-030`); `TASK-013`–`015` and `Batch 09` hosted
release gates execute in the Deferred Final Post-Development Deployment Phase.

## Done

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), and [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`, `TASK-022`, `TASK-023`, `TASK-024`, `TASK-025`, `TASK-026`, `TASK-027`, `TASK-028`, `TASK-029`, `TASK-030`).
