# Tasks — dotteam

Updated: 2026-12-17

Keep this file under 50 KB with open work only, listed in execution order.
Finished contracts move to `docs/archive/TASKS-<date>.md` (see
`~/.config/ai/policies/planning-artifacts.md` → Hot files). Never renumber or
reuse a task ID once a task has started.

Every task has exactly one primary requirement from `docs/PRD.md` or
`docs/spec/05`, `07`, `12` (`FR-*`, `UI-*`, `AC-*`, `AC-CJ-*`, `AC-INT-*`;
DEC-001); other IDs are constraints. Declared risk is never below the
`diff-risk` floor of the task's paths (`wrangler`, `drizzle`, `.github/workflows`,
auth and money paths are R3). R3 tasks need a separate independent reviewer
agent before integration. A task enters execution only after the owner accepts
this queue and `STATUS.md` moves to `State: READY`.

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

Use `record --status` only for observations that are not bound with
`--require-check`.

`STATUS.md` and `BUILD-LOG.md` are updated before `start` or after `finish`,
not inside a bounded run, unless a task lists them in `Allowed Paths`.

## In progress

No task is in progress.

## Pending

**Pre-implementation owner gate.** Records the business decisions in
`docs/spec/09` §Open decisions that agents must not invent. Runs only with the
owner present; it does not block Batch 00a, which uses synthetic spike tables.

### TASK-020: Owner decision record for pre-implementation open decisions
- **Requirement:** AC-01 (constraints: AC-02, AC-12, AC-15, AC-20, `docs/spec/09` §Open decisions before implementation)
- **Risk Level:** R2 (more than three documentation files)
- **Job:** documentation
- **Capability:** `adr-record` (decision rows), `admin-product-ux` (role and approval matrix)
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `DECISIONS.md`, `docs/spec/02-feature-specification.md`, `docs/spec/08-security-quality.md`, `docs/spec/09-delivery-roadmap.md`, `docs/spec/10-cloudflare-platform.md`, `docs/spec/12-acceptance-and-traceability.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** `product.decisions`
- **Accepted Invariants:** Every value comes from an explicit owner answer, never from an agent default; decisions in scope are the role/grant and approval-separation matrix, working timezone and date-only semantics, finance currency/approval limits/reporting basis, retention/export/RPO/RTO, and Cloudflare plan with monthly budget ceiling; each answer becomes a new `DEC-012`+ row dated with "Owner decision" evidence; resolved rows in `docs/spec/09` link their DEC ID; unanswered items stay Open with owner and decision point; no paid resource is provisioned.
- **Depends On:** None
- **Regression Checks:** `md-links`, `task-contracts`
- **Done when:** Each answered decision has a `DECISIONS.md` row, `docs/spec/09` reflects resolved and still-open items, and both checks pass.
- **Verification:** `python3 -B scripts/check-md-links.py && ai-policy-lint --task-contracts TASKS.md docs/archive/*.md`
- **Reopen Conditions:** The owner changes an answer, or a Batch 00a spike result contradicts a recorded decision.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Implementing roles, finance or retention; provisioning Cloudflare resources; `ADR-0001` (`TASK-012`)
- **Escalation Conditions:** The owner is unavailable (leave items Open and note it in `STATUS.md`), or an answer conflicts with an accepted DEC.
- **Owner Input (2026-12-17, to formalize in this task):** Cloudflare: Workers Paid at USD 5/month base with pay-as-you-go usage beyond included quotas (owner statement; the local Wrangler OAuth token has no billing scope, so confirm in the dashboard Billing page); owner set no separate spend ceiling, and Cloudflare has no hard billing cap, so record app-level usage alerts per `docs/spec/10` §Observability and operating budget. Timezone: all members use `Asia/Jakarta` (WIB); no per-user zone. Currency: multi-currency over ISO 4217 with IDR and USD primary; each entry locks the latest daily FX rate of its recorded date (an entry recorded today keeps today's rate, tomorrow's entries use tomorrow's rate); FX provider: Wise Rates API (`GET https://api.wise.com/rates` with `source`, `target`, and `time`/`from`/`to`/`group=day` for historic daily rates; Bearer token from a Wise account stored only as a Cloudflare Worker secret), chosen by the owner over Google, which has no official public FX API (Google Finance API shut down in 2012; `GOOGLEFINANCE()` is Sheets-only); record it as an explicit external-integration DEC under DEC-002, store the fetched rate and its timestamp per entry so a later provider outage never rewrites history, and re-verify the endpoint against docs.wise.com when implementing. Roles: one private internal company team (organization name and domain withheld while the repository is PUBLIC, DEC-006); roles follow job titles (director, CTO, staff) plus divisions; the owner role ("Paduka") has full access. Finance approval (owner accepted the agent recommendation): applies to every finance entry regardless of who records it; a new entry is posted directly as Recorded with no approval step; editing never overwrites it but creates an append-only correction request that applies only after approval by the Paduka role, keeping the original and the audit trail; payment status stays separate from the correction flow; update `docs/spec/02` and the AC-12 wording (Draft/approve/payment/correction) to this flow. Backup: weekly export of D1 plus a manifest of referenced R2 object revisions into a separate private R2 backup bucket on Cloudflare, alongside D1 Time Travel (30 days on Paid per `docs/spec/10`); recommended defaults to confirm: keep 12 weekly backups and RTO 4 hours, with the restore rehearsal in `TASK-015`.

**Batch 00a — local foundation spike.** Proves on the local Workers runtime the
mechanics every later batch depends on. Synthetic data only; no Cloudflare
account resources and no deploy. Mapping of `docs/spec/10` §Batch 00 steps:
1 → TASK-019, TASK-002; 2 → TASK-004 (PWA caching deferred to Batch 01);
3 → TASK-007, TASK-008; 4 → TASK-005, TASK-006 (money allocation concurrency
deferred to Batch 07); 5 → TASK-009 (restore rehearsal → TASK-015);
6 → TASK-014 (local stdio MCP and delayed-job reauthorization deferred to Batch
05); 7 → TASK-002 locally, TASK-013 and TASK-015 hosted; 8 → TASK-012.

### TASK-019: Workspace monorepo and apps/web toolchain scaffold
- **Requirement:** AC-19 (constraints: DEC-003, DEC-010, DEC-011)
- **Risk Level:** R3 (`apps/web/wrangler.jsonc` floor)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `wrangler`, `ui-validation` (placeholder render only)
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.gitignore`, `apps/web/**`, `packages/shared/**`, `docs/evidence/**`, `AGENTS.md`, `README.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `DECISIONS.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`
- **Canonical Contract Owners:** `platform.toolchain`, `platform.worker-config`
- **Accepted Invariants:** Clean monorepo boundary per `DEC-010`: repository root adds only `package.json` (thin workspace script runner pinning Node LTS `engines` and `pnpm` `packageManager`, with `"test": "pnpm --dir apps/web exec vitest run"` so `--project unit|integration` forwards cleanly from root), `pnpm-workspace.yaml` (`apps/*`, `packages/*`), and `pnpm-lock.yaml` — zero Vite, Vitest, Wrangler, TypeScript, ESLint, Drizzle or HTML config files at repository root; `apps/web/` encapsulates `package.json`, `vite.config.ts`, `vitest.config.ts`, `eslint.config.js`, `tsconfig*.json`, `index.html`, `.dev.vars.example`, `wrangler.jsonc` (`compatibility_date` pinned, `nodejs_compat`, synthetic local `DB` D1 with `migrations_dir: "drizzle"` and `FILES` R2 bindings, no account ID or route), generated `worker-configuration.d.ts` (`--strict-vars=false`), `worker/index.ts` (default export only, `/api/health` + JSON `404` on unknown `/api/*` + `ASSETS` fallback), `src/app/` placeholder shell, and `tests/{unit,integration}`; Vitest defines projects `unit` (Node) and `integration` (`@cloudflare/vitest-plugin` `workerd` with config-defined test bindings so CI needs no `.dev.vars`); `packages/shared` exports unbuilt TypeScript source; candidate toolchain pins in `DEC-011` are re-verified and promoted to `Accepted` on `PASS`.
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
- **Done when:** In-run: `actionlint` passes and the workflow's script names match `package.json`. After the owner-approved commit: `ci-local` passes for that commit, or after an owner-approved push `gh run watch --exit-status` exits 0.
- **Verification:** `actionlint .github/workflows/*.yml`
- **Reopen Conditions:** A hosted run fails on a commit where `project-check` passes locally.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Deployment workflow
- **Escalation Conditions:** Hosted Actions is unavailable; rely on `ci-local` and record it in `STATUS.md`.

### TASK-003: Synthetic fixture and deterministic domain rules
- **Requirement:** AC-05 (constraints: AC-03, AC-06, AC-12)
- **Risk Level:** R3 (money rules)
- **Job:** implementation
- **Capability:** `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/**`, `apps/web/src/lib/**`, `apps/web/tests/unit/**`, `apps/web/tests/helpers/**`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/money/**`, `packages/shared/money/**`
- **Canonical Contract Owners:** `domain.progress`, `domain.task-status`, `domain.money`
- **Accepted Invariants:** Pure functions only. Weighted progress gives v1 = 50 %, v2 = 40 %, zero denominator = Unknown; task transitions follow `docs/spec/02` with Blocked orthogonal to status; money is integer minor units with explicit currency and the fixture net cash movement is IDR 5,000,000, never labelled profit; fixtures use synthetic names and no real email, token or bank data.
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
- **Requirement:** AC-INT-03 (constraints: AC-19, DEC-003)
- **Risk Level:** R3 (`drizzle` floor)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), official Drizzle D1 docs
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/drizzle.config.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/wrangler.jsonc`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `apps/web/tests/integration/**`, `apps/web/tests/helpers/**`, `CODEMAP.md`
- **Protected Paths:** `apps/web/drizzle/**`, `apps/web/wrangler.jsonc`
- **Canonical Contract Owners:** `data.schema`, `data.migrations`
- **Accepted Invariants:** Spike tables only (`spike_actor`, `spike_task` with `version` and `last_mutation_id`, `mutation_receipt`, `audit_event`, `outbox_event`); no `user`, `session`, `account` or `organization` table, which Better Auth's schema owns in TASK-007; one Drizzle migration source in `apps/web/drizzle/`; a chunking helper keeps every statement within D1's 100 bound-parameter limit.
- **Depends On:** TASK-019
- **Regression Checks:** `d1-schema-tests`
- **Done when:** Migrations apply to the local D1 database from scratch; a test inserts and reads 250 ids through the chunking helper.
- **Verification:** `pnpm test --project integration -- d1-schema`
- **Reopen Conditions:** TASK-007 requires a schema change incompatible with these tables.
- **Rollback/Migration State:** Local database only; drop and re-apply.
- **Non-Scope:** Domain schema, auth tables, finance tables
- **Escalation Conditions:** Drizzle cannot generate D1-compatible migrations for the spike tables.

### TASK-006: D1 guarded mutation, idempotency receipt and outbox
- **Requirement:** AC-INT-03 (constraints: AC-INT-04, AC-19, `docs/spec/06` §State and consistency)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `cloudflare` (D1), `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/**`, `apps/web/src/lib/**`, `packages/shared/**`, `apps/web/tests/integration/**`, `apps/web/tests/helpers/**`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/db/**`
- **Canonical Contract Owners:** `data.mutation-guard`, `integration.idempotency`
- **Accepted Invariants:** One `batch()` per mutation. The conditional `UPDATE` stamps a per-request `last_mutation_id` (`WHERE id = ? AND version = ? AND` actor still active); audit, receipt and outbox inserts are `INSERT … SELECT … WHERE EXISTS (row with that last_mutation_id)`, so a zero-row update (stale version, revoked actor, wrong scope) writes none of them, including when a concurrent writer already advanced `version`. The same idempotency key and payload digest returns the stored receipt; a different payload returns `IDEMPOTENCY_CONFLICT`.
- **Depends On:** TASK-005
- **Regression Checks:** `d1-mutation-tests`
- **Done when:** Integration tests cover success, stale version, concurrent writer, revoked actor, duplicate key, conflicting key and two simultaneous identical requests, each asserting row counts in all four tables.
- **Verification:** `pnpm test --project integration -- d1-mutation`
- **Reopen Conditions:** Any later mutation path writes audit or outbox rows outside this guard.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Money allocation concurrency (Batch 07)
- **Escalation Conditions:** The guard needs a trigger (`RAISE(ABORT)`) or another mechanism the owner must accept; stop and record the options.

### TASK-007: Better Auth wiring, bootstrap and next-request revocation
- **Requirement:** AC-02 (constraints: AC-01, AC-INT-02, DEC-004)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `better-auth-security`, then `application-security` review
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/drizzle.config.ts`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `apps/web/wrangler.jsonc`, `apps/web/worker-configuration.d.ts`, `apps/web/vitest.config.ts`, `apps/web/.dev.vars.example`, `packages/shared/**`, `apps/web/tests/integration/**`, `ARCHITECTURE.md`, `DECISIONS.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`, `apps/web/wrangler.jsonc`
- **Canonical Contract Owners:** `identity.session`, `identity.membership`
- **Accepted Invariants:** `better-auth` pinned at or above the floor named in the `better-auth-security` skill, using the Drizzle adapter (SQLite) so `apps/web/drizzle/` stays the single migration source; the auth instance is created per request from `env`; no public sign-up or organization creation route; a controlled bootstrap creates the first owner; suspending a member makes the very next request fail with an otherwise valid cookie; membership and revocation are read from D1, never KV; secrets come from `apps/web/.dev.vars` locally and test bindings in CI; sign-in CPU time is measured on the local runtime and rate-limit storage is chosen (D1 table, Workers rate-limiting binding or Durable Object) and recorded in DEC-004.
- **Depends On:** TASK-004, TASK-005
- **Regression Checks:** `auth-tests`
- **Done when:** Integration tests prove bootstrap, sign-in, suspension followed by a denied request, and absence of any public activation route; DEC-004 records the version, adapter, measured CPU time and rate-limit storage.
- **Verification:** `pnpm test --project integration -- auth`
- **Reopen Conditions:** Revocation passes only because of a cache, or a public activation path appears.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Invitations (TASK-008), CLI and MCP OAuth (TASK-014), UI
- **Escalation Conditions:** Better Auth cannot meet next-request revocation on D1 in Workers; stop and draft ADR options.

### TASK-008: Invitation lifecycle and recovery path
- **Requirement:** AC-01 (constraints: AC-02, DEC-004, `docs/spec/08` §Authentication, invitation and offboarding contract)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `better-auth-security`, `cloudflare-email-service` (availability check only), then `application-security` review
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `packages/shared/**`, `apps/web/tests/integration/**`, `DECISIONS.md`, `docs/spec/08-security-quality.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `identity.invitation`, `identity.recovery`
- **Accepted Invariants:** Invitations are random, single-use, stored hashed, expiring and revocable; acceptance cannot raise the role granted by the inviter; expired, revoked and reused tokens fail without revealing whether an account exists; a manual invitation hand-off works without email; the recovery method is chosen and documented without weakening invite-only access.
- **Depends On:** TASK-007
- **Regression Checks:** `invite-tests`
- **Done when:** Integration tests cover accept, expired, revoked, reused and role-escalation attempts; DEC-004 records the recovery method and whether Cloudflare Email Service is available on the account (or that the manual path is the launch baseline).
- **Verification:** `pnpm test --project integration -- invite`
- **Reopen Conditions:** Any path activates membership without a valid invitation.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Sending real email, UI
- **Escalation Conditions:** No recovery method satisfies `docs/spec/08` without an external provider; escalate to the owner.

### TASK-009: Private R2 upload lifecycle
- **Requirement:** AC-CJ-09 (constraints: AC-19, `docs/spec/06` §File lifecycle, `docs/spec/08` §Upload)
- **Risk Level:** R3 (`drizzle` floor)
- **Job:** implementation
- **Capability:** `cloudflare` (R2), `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/tests/integration/**`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/drizzle/**`
- **Canonical Contract Owners:** `files.upload`, `files.download`
- **Accepted Invariants:** Upload is reserved in D1, streamed (no full buffering) into an immutable private object revision with a byte cap enforced while streaming, a magic-byte check on the first chunk and a streamed SHA-256, and attached only after validation; rejected or interrupted uploads never become attachments; downloads go through an authorizing Worker route that checks the caller and the allowed revision; replacing an attachment never changes a pinned revision; delete tombstones the reference before any purge; no public bucket.
- **Depends On:** TASK-004, TASK-007
- **Regression Checks:** `file-tests`
- **Done when:** Integration tests cover success, oversize, wrong signature, interrupted write, unauthorized download, revision pinning after replacement and tombstoned delete.
- **Verification:** `pnpm test --project integration -- files`
- **Reopen Conditions:** Any route serves an R2 object without a D1 authorization check.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Client publication of assets, orphan cleanup scheduler
- **Escalation Conditions:** Streaming validation needs a new dependency; justify it first.

### TASK-011: Design A1b — UI-01 and UI-02 review prototypes
- **Requirement:** UI-01 (constraints: UI-02, AC-17, `docs/spec/04`)
- **Risk Level:** R3 (more than ten files with multi-width evidence)
- **Job:** implementation
- **Capability:** `admin-dashboard`, `design-taste` critique, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `design/refs/a1/**`, `docs/evidence/**`, `docs/spec/04-screen-inventory.md`, `CODEMAP.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** `design.screens.overview`, `design.screens.project-directory`
- **Accepted Invariants:** Static HTML prototypes use only TASK-010 tokens and synthetic long-content, empty, unknown, stale, partial-failure and no-access fixtures; owner and member overviews answer different questions; no layout overflow at any tested width.
- **Depends On:** TASK-010
- **Regression Checks:** `ui-audit`
- **Runtime Evidence:** `ui-audit check` results plus screenshots at 320, 390, 768, 1024 and 1440 px captured with the `ui-validation` browser workflow and stored in `docs/evidence/` (`ui-audit check` itself writes no screenshots).
- **Visual Contract:** Surface: internal workspace overview and project directory; users: owner (risks, decisions) and member (next task, blockers); direction: white-first, Linear/Attio density, controlled module accents from TASK-010; desktop sidebar plus mobile five-tab shell; states: loading, empty, no matches, unknown, stale, partial failure, no access; rejected: equal-card bento grids, dark theme, decorative charts without a decision, metrics without basis or timestamp.
- **Done when:** `ui-audit check` passes on every prototype at the listed widths and the owner accepts or returns findings recorded in `docs/evidence/`.
- **Verification:** `for f in design/refs/a1/*.html; do ui-audit check "$f" --surface admin --viewports 320,390,768,1024,1440 || exit 1; done`
- **Reopen Conditions:** Owner rejects the direction, or a token changes.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** React components, UI-03 onward, client landing page
- **Escalation Conditions:** Owner feedback changes product scope rather than presentation.

### TASK-012: Record Batch 00a outcome as ADR-0001
- **Requirement:** AC-19 (constraints: DEC-003, DEC-004)
- **Risk Level:** R2
- **Job:** review
- **Capability:** `adr-record`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/adr/**`, `DECISIONS.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `docs/spec/06-architecture-data.md`, `docs/spec/10-cloudflare-platform.md`, `docs/spec/12-acceptance-and-traceability.md`, `docs/evidence/**`
- **Protected Paths:** None
- **Canonical Contract Owners:** `architecture.runtime-decision`
- **Accepted Invariants:** The ADR cites executed evidence and pinned versions from TASK-019 and TASK-002 to TASK-009; unproven items stay Proposed or are listed as Deferred with their batch; `ARCHITECTURE.md` describes only what exists.
- **Depends On:** TASK-019, TASK-002, TASK-003, TASK-006, TASK-008, TASK-009
- **Regression Checks:** `md-links`
- **Done when:** `docs/adr/ADR-0001-cloudflare-runtime-stack.md` exists, one `ADR-0001` row in `DECISIONS.md` supersedes DEC-003 (and DEC-004 if covered), the spec pack matches the ADR and the owner accepts it.
- **Verification:** `python3 -B scripts/check-md-links.py`
- **Reopen Conditions:** A later batch contradicts a recorded spike result.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Staging deployment
- **Escalation Conditions:** A spike result contradicts DEC-002.

**Batch 00b — hosted verification (blocked).** Needs owner approval to provision
Cloudflare staging resources and deploy, the account plan decision and switching
the repository to PRIVATE per DEC-006.
Staging checks use a dedicated smoke script; `RELEASE.md`, `release-check` and
`production-gate` stay reserved for production.

### TASK-013: Staging environment, deploy workflow and smoke script
- **Requirement:** AC-19 (constraints: AC-20, `docs/spec/10` §Route and binding plan)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `wrangler`, `github-actions`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`, `scripts/**`, `OBSERVABILITY.md`, `docs/evidence/**`, `STATUS.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`
- **Canonical Contract Owners:** `platform.environments`, `delivery.deploy`
- **Blocked by:** Owner deploy approval, Cloudflare account plan, repository switch to PRIVATE (DEC-006)
- **Accepted Invariants:** Staging has its own Worker, D1, R2 and secrets; synthetic data only; preview and `workers.dev` hosts enforce the same routing and authorization.
- **Depends On:** TASK-012
- **Regression Checks:** `staging-smoke`
- **Done when:** The staging smoke script exits 0 against staging for health, routing headers and a denied unauthenticated request.
- **Verification:** `scripts/staging-smoke.sh`
- **Reopen Conditions:** A staging binding or secret is shared with another environment.
- **Rollback/Migration State:** Staging only; teardown steps recorded in `docs/evidence/`.
- **Non-Scope:** Production
- **Escalation Conditions:** Plan limits or cost exceed the owner-approved budget.

### TASK-014: Remote MCP authorization (read-only)
- **Requirement:** AC-INT-09 (constraints: AC-INT-02, DEC-004, DEC-010, `docs/spec/07` §MCP tools and transports)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `better-auth-security`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `packages/shared/**`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `apps/web/tests/integration/**`, `docs/evidence/**`, `DECISIONS.md`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `integration.mcp`, `identity.oauth`
- **Blocked by:** TASK-013
- **Accepted Invariants:** The MCP endpoint and its OAuth metadata run inside the single Worker; grants and revocation are D1-backed; adopting a KV-backed OAuth provider or a second Worker requires a new `DECISIONS.md` entry first; negotiated protocol versions are recorded per tested client.
- **Depends On:** TASK-013
- **Regression Checks:** `mcp-auth-tests`
- **Done when:** Integration tests cover discovery, audience mismatch, revoked grant and scope denial; one pinned MCP client completes authenticated read-only calls against staging, recorded in `docs/evidence/`.
- **Verification:** `pnpm test --project integration -- mcp`
- **Reopen Conditions:** A tool call succeeds after grant revocation.
- **Rollback/Migration State:** Staging only
- **Non-Scope:** Write tools, local stdio bridge (Batch 05)
- **Escalation Conditions:** No supported client works with the single-Worker design.

### TASK-015: D1 + R2 restore rehearsal and cost estimate
- **Requirement:** AC-20 (constraints: `docs/spec/10` §Recovery and releases, §Observability and operating budget)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `cloudflare`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `scripts/**`, `docs/evidence/**`, `OBSERVABILITY.md`, `docs/spec/12-acceptance-and-traceability.md`, `CODEMAP.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** `operations.recovery`, `operations.cost`
- **Blocked by:** TASK-013
- **Accepted Invariants:** Restore targets an isolated database and bucket; jobs and notifications stay paused; revoked credentials and share links stay revoked after restore; no external effect is replayed.
- **Depends On:** TASK-013
- **Regression Checks:** `restore-rehearsal`
- **Done when:** A timed restore with checksum manifest is recorded against the proposed RPO/RTO, and measured staging usage produces a monthly cost estimate the owner reviews.
- **Verification:** `scripts/restore-rehearsal.sh` against staging, evidence in `docs/evidence/`
- **Reopen Conditions:** Restore reactivates a revoked credential or link.
- **Rollback/Migration State:** Isolated copies only
- **Non-Scope:** Production backups
- **Escalation Conditions:** Recovery objectives cannot be met on the chosen plan.

Batches 01–09 in `docs/spec/09` become tasks only after ADR-0001 is accepted
and the owner selects the next batch.

## Done

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`) and [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`).
