# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

## 2026-12-15 — Development contract initialized

- Ran `project-init --repo . --stack existing-repository`: added the root
  contract files and initialized `.delivery/`. `project-check --full` returned
  UNVERIFIED (exit 2) because no project configuration exists; the ledger run
  records this honestly.
- Root `PRD.md` is an index to the canonical `docs/PRD.md` (DEC-001); the
  existing `FR`/`UI`/`AC` requirement IDs are kept.
- Stack, auth and database choices are recorded as Proposed decisions
  (DEC-003, DEC-004), not as operational capabilities; `project-init` itself
  recorded `none` because the existing-repository profile does not select them.
- Skeleton aligned with `docs/spec/06`: added `worker/`; removed placeholder
  `.gitkeep` files from folders that now hold content; `docs/adr/` is created
  with the first ADR. `.gitignore` drops Next.js, Astro and Vercel entries.
- Independent review of the whole kit by `google-ai-ultra/gemini-4-neon`
  (xhigh), verdict NOT READY with 26 findings. Each tool-related claim was
  checked against the dotfiles source before acting (`production-gate` needs an
  exact `## Pending` heading; `ai-policy-lint` requires Canonical Contract
  Owners and Reopen Conditions; `diff-risk` puts `wrangler`, `drizzle`, CI and
  money paths at R3; `delivery-ledger start` needs resolved model, provider and
  reasoning for R1+; `project-check` prints `VERIFIED`; `resume-brief` only
  parses `REQ-*`; reviewer eligibility allows the same model family).
- Applied: task queue rewritten as TASK-001 to TASK-015 with complete contract
  fields, risk at or above the `diff-risk` floor, auth schema owned by Better
  Auth (spike tables in TASK-005), oversized tasks split, Batch 00 step mapping,
  Batch 00b split into staging, remote MCP and restore tasks; DEC-005/DEC-006
  gates narrowed to what they actually block; ADR supersession rule; D1
  mutation-id guard, Worker-first `/.well-known/*` and `/mcp/*`, streamed R2
  uploads, Better Auth instantiation/CPU/rate-limit notes and the MCP OAuth KV
  conflict recorded in `docs/spec/06`, `07`, `10`; UI gate unified in
  `docs/spec/04`; added `scripts/check-md-links.py`.
- Not applied: removing the remaining empty skeleton folders (owner asked for
  the full structure); `FR-16` as CI requirement (CI is not in its scope, AC-19
  kept); re-verifying the MCP 2026-07-28 revision claim, which stays a Batch 00b
  check in TASK-014.
- Second Neon xhigh pass: READY WITH FIXES; 20 of 26 resolved, rejected items
  accepted, 5 new findings (run protocol needs `record --command` and
  `review-boundary`; `ui-audit check` takes one file with `--surface admin`;
  TASK-010/011 risk raised to the `diff-risk` file-count floor; stale task IDs
  in `ARCHITECTURE.md`/`OBSERVABILITY.md`; five `Allowed Paths` gaps). All five
  verified against the dotfiles CLIs and applied.
- Checks after the fixes: `python3 scripts/check-md-links.py` 153 links, 0
  broken; `ai-policy-lint --task-contracts TASKS.md` exit 0;
  `delivery-ledger --repo . verify` VERIFIED; `project-check --full .`
  UNVERIFIED (no code yet, expected).

## 2026-12-16 — TASK-010 A1a design foundation (SVG-free)

- Executed `TASK-010` (`RUN-20261216T164259Z-4c067562`, R3 due to 23-file
  `diff-risk` floor) in worktree `~/Projects/.worktrees/dotteam/task-010` from
  `main` (`4aa794a`), reconciling the owner-approved A1a artifacts from
  `origin/design/preflight` (`dc017a0`) strictly inside `TASK-010` `Allowed
  Paths` (`DECISIONS.md`, `docs/spec/03-design-system.md`, `design/refs/**`).
- Recorded `DEC-009` A1a refinement (`#4F46E5` primary indigo, `en` UI with
  `id-ID` localization readiness, responsive shell per `docs/spec/03`) against
  the 33-color A1a baseline (`dc017a0`, expanding the earlier 27-color draft on
  `4aa794a`), and added explicit anti-overtheming and semantic-color guardrails
  (stable brand wordmark, no full-width tinted module banners, summary-only KPI
  strips, neutral/signed right-aligned outflows, explicit risk reasons).
- Deliberately omitted all wireframe SVG schematics
  (`design/refs/candidates/**/*.svg`) and removed `layout-composition.svg` and
  all `.svg` embeds per owner decision and `development-kit` §3; real visual
  proof starts with browser `ui-audit teardown`, static HTML prototypes,
  `ui-audit check --surface admin`, and Playwright captures in `TASK-011`.
- Kept `docs/spec/04-screen-inventory.md` untouched in `TASK-010`; the Mermaid
  publication/link-lifecycle refinements staged on `origin/design/preflight`
  (`dc017a0`) remain queued for `TASK-011`, which owns `04-screen-inventory.md`
  in `Allowed Paths`.
- Hardened `design/refs/contrast-check.py` through independent R3 review rounds
  with `openai/gpt-6.3-astra` (`high`, `codex-r3-reviewer`), closing indented/
  unpiped/detached/glued/short-separator table rows, heading-bounded A1a +
  full-document table/hex/CSS-color/HTML/AST checks (`markdown_it` 9-table
  parity), exact 33-token / 84-pair / 10-module / 8-component validation,
  module-note allowlisting, and 34 in-memory negative regression cases in
  `--self-test` (`VERDICT: APPROVE`).
- Archived `TASK-010` contract to `docs/archive/TASKS-2026-12-16.md` and removed
  `docs/archive/.gitkeep`. Confirmed `AC-17` stays `Proposed` (static contrast
  verified; rendered browser proof pending `TASK-011`) and `ARCHITECTURE.md`
  threats / `OBSERVABILITY.md` runbook entries remain unchanged.

## 2026-12-17 — TASK-001 toolchain scaffold & TASK-016 CODEMAP/UML refinement

- Accepted `DEC-005` (permanent separation from `dottask`; no data migration or
  cross-system coupling) and `DEC-006` (`PUBLIC` during synthetic Batch 00a,
  switch to `PRIVATE` before Batch 00b / `TASK-013`) on `main` (`78690d5`) after
  merging `TASK-010` (`a81a45f`).
- Executed `TASK-001` (`RUN-20261216T180808Z-b0afd5fa`, R3) in worktree
  `~/Projects/.worktrees/dotteam/task-001`:
  - Pinned `pnpm@12.21.0`, Node `>=24.0.0` (`v24.22.3`), TypeScript `6.0.3`
    (`<6.1.0` required by `typescript-eslint@8.76.0`), Vite `8.4.4`,
    `@vitejs/plugin-react@5.2.0`, `@cloudflare/vite-plugin@1.72.2` (`wrangler.jsonc`
    mode; 2.x dropped Wrangler config files), Wrangler `4.173.1`
    (`compatibility_date: "2026-12-01"`, `nodejs_compat`, synthetic local `DB`
    and `FILES` bindings only), ESLint `10.17.0` flat config (`defineConfig`),
    and Vitest `5.1.2` + `@cloudflare/vitest-plugin@1.11.3` (upstream rename of
    deprecated `@cloudflare/vitest-pool-workers`) with `unit` (Node) and
    `integration` (`workerd`, config-defined `APP_ENV: "test"`, no `.dev.vars`).
  - Gotchas resolved during build & independent Claude Opus 5.5 (`high`) R3
    review: pinned mature Cloudflare patch versions (`4.173.1` / `1.11.3`) so
    `pnpm-workspace.yaml` needs zero `minimumReleaseAgeExclude` bypasses; added
    `--strict-vars=false` to `cf-typegen` so `Env.APP_ENV` types as `string`
    rather than literal `"local"`; removed named `app` export from
    `worker/index.ts`; migrated `eslint.config.js` to `eslint/config`
    `defineConfig`.
  - Recorded `project-check: VERIFIED (4/4 checks passed)`, `/api/health` 200
    JSON, and `390x844`/`1440x900` white placeholder shell renders in
    `docs/evidence/task-001/verification.md`; accepted `DEC-008`.
- Executed `TASK-016` (`RUN-20261216T184537Z-5d15e357`, R2) with independent
  Claude Opus 5.5 (`high`) review (`VERDICT: APPROVE`):
  - Added root `CODEMAP.md` (`codemap --root . --check` PASS: 25 tracked
    members, 22/22 eligible files) and wired `CODEMAP.md` into `AGENTS.md`.
  - Synced `ARCHITECTURE.md` truthfully to `TASK-001` as-built local scaffold
    while keeping `ADR-0001` reserved for `TASK-012` (no premature ADR).
  - Enriched `docs/spec/02` (2 `stateDiagram-v2` blocks), `docs/spec/04` (3
    refined synchronization flowcharts fixing `Task Done != Milestone Verified`
    and `Publish Snapshot != ShareLink`, plus Updates/Teams/Settings route
    seam notes), `docs/spec/05` (air-gapped publication `sequenceDiagram`), and
    `docs/spec/06` (core relational `erDiagram` + 2-phase D1/R2 upload and
    guarded `last_mutation_id` D1 `batch()` `sequenceDiagram`).
- Archived `TASK-001` and `TASK-016` to `docs/archive/TASKS-2026-12-17.md`;
  confirmed `AC-19` remains `Proposed` overall until remaining Batch 00a/00b
  spike tasks complete, and `ARCHITECTURE.md` threats / `OBSERVABILITY.md`
  runbook entries remain unchanged.

## 2026-12-17 — TASK-017 folder cleanup and Markdown hygiene refinement

- Executed `TASK-017` (`RUN-20261216T200322Z-b1986382`, R3; prior interrupted
  run `RUN-20261216T195447Z-51eeb9a0` closed `BLOCKED` when `project-check` was
  halted per owner instruction to focus strictly on Markdown documentation and
  folder structure while preserving the committed `TASK-001` scaffold on `main`).
- Removed all 13 empty `.gitkeep` placeholder files and their 12 empty skeleton
  directories (`.delivery/{metrics,releases,skill-usage}`, `.github/workflows`,
  `drizzle/meta`, `packages/cli`, `public`, `src/{components/ui,db,lib}`,
  `tests/{e2e,helpers}`, plus stale `.delivery/runs/.gitkeep`) so only active
  directories containing real files remain on disk; updated `AGENTS.md`,
  `ARCHITECTURE.md`, `CODEMAP.md`, and `docs/spec/06-architecture-data.md` to
  specify on-demand directory creation as owning tasks land.
- Added `CODEMAP.md` to `README.md` Quick Links, mapped `docs/{archive,evidence,research}`
  in `CODEMAP.md`, reconciled pre-`DEC-006`/`DEC-008`/`DEC-009` and `spec/04`
  handoff wording across `AGENTS.md`, `TASKS.md`, `design/refs/{README,a1a-review}.md`,
  `docs/PRD.md`, and `docs/spec/{02,06,09}`, standardized `[Back to index](../PRD.md)`
  breadcrumbs across `docs/spec/01`–`12`, updated `TASKS.md` `## Done` with a
  plain-prose archive pointer, and normalized double-blank EOF lines across 10
  Markdown specs.
- Hardened `scripts/check-md-links.py` through independent R3 review
  (`agy-research-r3-reviewer`, `VERDICT: APPROVE` on re-review after fixing 8
  findings): CommonMark backtick fence and multi-backtick inline-code parsing,
  `#heading` anchor validation (rejecting empty `#`), repository-root
  confinement against leading-`/` and `..` escapes, conflict-state tracking that
  allows Setext `=======` headings, invisible/bidi control-character scanning,
  and `-O`-safe `--self-test` with 10 negative regression cases.
- Archived `TASK-017` to `docs/archive/TASKS-2026-12-17.md`; confirmed `AC-19`
  stays `Proposed` overall and `ARCHITECTURE.md` threats / `OBSERVABILITY.md`
  runbook entries remain unchanged.

## 2026-12-17 — TASK-018 pre-development purification & DEC-010 monorepo layout

- Executed `TASK-018` (`RUN-20261216T204146Z-bd8330e9`, R3; prior runs
  `RUN-20261216T203244Z-443d1a76` and `RUN-20261216T203649Z-d7ca8b7c` closed
  `BLOCKED` to include pre-existing dirty paths `design/refs/README.md` and
  `docs/spec/{07,10,12}` inside the ledger boundary without bypass).
- Removed all 25 premature root-level `TASK-001` code, bundler, Worker, test,
  and evidence files (`.dev.vars.example`, `eslint.config.js`, `index.html`,
  `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig*.json`,
  `vite.config.ts`, `vitest.config.ts`, `worker-configuration.d.ts`,
  `wrangler.jsonc`, `worker/index.ts`, `src/app/*`, `packages/shared/**`,
  `tests/{unit,integration}/*`, `docs/evidence/task-001/*`) and removed every
  empty directory (including empty `.github/workflows` and `.github`) so the
  repository root returns 100% to a pure pre-development `development-kit`
  layout (`11` root `.md` contracts + `design/`, `docs/`, `scripts/`).
- Recorded `DEC-010` (`Accepted`, superseding `DEC-007`) adopting a clean
  `apps/web/` + `packages/shared/` + `packages/cli/` workspace monorepo where
  all web/Worker configs live inside `apps/web/` rather than repository root,
  and `DEC-011` (`Proposed`, superseding `DEC-008`) preserving the proven
  `RUN-20261216T180808Z-b0afd5fa` toolchain pins as candidates for `TASK-019`.
- Queued `TASK-019` (`Depends On: None`) at the head of Batch 00a in `TASKS.md`,
  re-targeted `TASK-002`..`TASK-015` paths and dependencies to `apps/web/...`
  (adding `CODEMAP.md` in `Allowed Paths`), and reconciled `AGENTS.md`,
  `ARCHITECTURE.md`, `CODEMAP.md`, `README.md`, `OBSERVABILITY.md`,
  `design/refs/README.md`, `docs/PRD.md`, and `docs/spec/{06,07,09,10,12}`.
- Independent R3 review (`agy-research-r3-arch-reviewer`, `VERDICT: APPROVE`
  after fixing 4 findings across `docs/spec/{07,10,12}` and `AGENTS.md:82`);
  archived `TASK-018` and noted `TASK-001` supersession in
  `docs/archive/TASKS-2026-12-17.md`; confirmed `AC-19` remains `Proposed`
  overall and `ARCHITECTURE.md` threats / `OBSERVABILITY.md` runbook entries
  remain unchanged.

## 2026-12-19 — TASK-020 Owner pre-implementation decisions (`DEC-012`–`DEC-017`)

- Executed `TASK-020` (`RUN-20261219T042717Z-f8c23862`, R2) in worktree
  `~/Projects/.worktrees/dotteam/task-020` from `main` (`8a732af`) with
  independent Claude Opus 5.5 (`high`) cold review (`VERDICT: APPROVE` on Pass
  3; N1–N3 polish applied before finishing and checks re-recorded):
  - `DEC-012` (`Accepted`): Cloudflare Workers Paid (`USD 5/month` base + PAYG,
    no separate hard spend ceiling, mandatory app-level quotas and usage alerts;
    confirm active plan on Billing page before Batch 00b).
  - `DEC-013` (`Accepted`): single organization-wide timezone `Asia/Jakarta`
    (WIB, `UTC+07:00`), no per-user timezone setting; UTC storage, explicit `WIB`
    display label.
  - `DEC-014` (`Accepted`): ISO 4217 multi-currency (`IDR`/`USD` primary) with
    recorded-date FX lock via Wise Rates API (`GET https://api.wise.com/v1/rates`
    with `source`, `target`, `time`/`from`/`to`/`group=day`; Bearer token in
    Worker secret only; owner input cited `/rates`, recorded as `/v1/rates`,
    re-verify at `docs.wise.com` in Batch 07); persists rate, timestamp,
    provider/source identifier and source→target pair per entry.
  - `DEC-015` (`Accepted`): single private internal company workspace (org
    name/domain withheld while `PUBLIC` under `DEC-006`); job-title roles
    (`Director`, `CTO`, `Staff`) + divisions mapped onto `docs/spec/08`
    permission templates; `owner` (`Paduka`) holds full audited access.
  - `DEC-016` (`Accepted`): direct-post `Recorded` ledger entries
    (`Expense/reimbursement`, `Receipt/payment`, `Refund`) with no pre-post
    approval; edits create append-only correction requests approved only by
    `owner` (`Paduka`); payment status remains separate; `Invoice`/`Budget`
    carve-out flagged as agent interpretation `Open` before Batch 07.
  - `DEC-017` (`Accepted`): weekly encrypted D1 export + checksum manifest of
    referenced immutable R2 revisions in a separate private R2 backup bucket
    (12 weekly backups retained, `RTO <= 4h`, primary R2 keeps referenced
    revisions >= 12 weeks; manifest-only limitation and 7-day coordinated backup
    RPO trade-off vs prior 24h proposal flagged for confirmation in `TASK-015`),
    alongside D1 Time Travel (7 days Free, 30 days on Workers Paid).
- **Out-of-scope stale lines deferred (boundary-correct; `DEC-013`/`DEC-016` govern):**
  - Sweep command 1: `rg -n -i 'Draft → submitted|draft → submit|changes requested|self-approv|approval limit|threshold|timezone|time zone|Asia/Jakarta|RPO|RTO|24 hours|8 hours|exchange-rate' docs/spec/01-*.md docs/spec/03-*.md docs/spec/04-*.md docs/spec/05-*.md docs/spec/06-*.md docs/spec/07-*.md docs/spec/11-*.md docs/PRD.md`
  - Sweep command 2: `rg -n -i 'RPO|24 hours|per-user|candidate default|submitted|draft → submit|self-approv' docs/spec/04-screen-inventory.md docs/spec/06-architecture-data.md docs/spec/07-api-cli-mcp.md`
  - `docs/spec/04-screen-inventory.md:31` (`profile/timezone setup`) → superseded by `DEC-013` (fixed org timezone).
  - `docs/spec/04-screen-inventory.md:193` (`draft → submit → authorized approval` and `self-approval denied`) → superseded by `DEC-016` (direct-post `Recorded`, `owner`-approved append-only corrections).
  - `docs/spec/06-architecture-data.md:154` (`Asia/Jakarta proposed default`) → superseded by `DEC-013` (accepted org timezone).
  - Note for `TASK-015`: while primary R2 stays intact, D1 Time Travel (30 days on Workers Paid) gives much tighter D1-only RPO; the 7-day coordinated RPO is worst-case backup-bucket restore.
- Archived `TASK-020` to `docs/archive/TASKS-2026-12-19.md` and updated `CODEMAP.md` `DEC-001`..`DEC-017` pointer.

## 2026-12-19 — TASK-021 pre-development spec synchronization & TASK-011 retirement

- Retired standalone static HTML prototype task `TASK-011` without merging:
  closed unmerged worktree run `RUN-20261219T045400Z-40c69cef` in
  `~/Projects/.worktrees/dotteam/task-011` as `BLOCKED` (leaving the worktree
  untouched on disk) and archived `TASK-011` in `docs/archive/TASKS-2026-12-19.md`
  as `SKIPPED / RETIRED` per owner decision (`DEC-018`).
- Executed `TASK-021` (`RUN-20261219T092618Z-6d3be0cb`, R2, `PASS`) applying the
  `writer` preservation and technical-doc standards against the authoritative
  handoff (`design/compare/dotflow/task-021-p2-handoff.md`, superseding
  `dotflow-audit-summary.json`):
  - **`DEC-018` (`Accepted`):** Wave 1 (`Batch 00a` → `Batches 01–04` + thin
    read-only CLI/MCP slice) focuses on internal project coordination and
    no-login Client Project Journey, keeping Finance/Assets/Knowledge/Workflow
    Builder/AI disabled behind the module registry (omitted from Wave 1 nav and
    `UI-01`; daily `IDR` petty cash stays in `dottask` per `DEC-005`), and
    retires standalone static HTML prototypes (`TASK-011`) in favor of direct
    React/Vite rendered verification (`TASK-019`, `Batch 01`).
  - **`DEC-019` (`Accepted`):** Consolidated internal workspace UI (`UI-01`..`UI-08`)
    onto four primary job-focused benchmarks (`shadcn/ui` + `Attio`/`Twenty`,
    `Linear` white-canvas structure, `Basecamp`, `Apple HIG`), keeping other
    21-matrix products as secondary feature-scope references only, and marked
    Client Journey (#5, `SharedStatus` rejected) plus Operational Finance (#6,
    `Stripe` rejected) visual directions explicitly `Open / Deferred`.
  - **`DEC-020` (`Accepted`):** Closed `DEC-015` open role action matrix:
    `Director` and `CTO` hold full project/division operational authority
    (including milestone verification, audited baseline revision, and client
    snapshot publish/revoke) with optional per-project `requiresOwnerApproval`;
    `Staff` is strictly execution-only (`403 FORBIDDEN` on verification/publish/
    admin/finance correction approval); `owner` (`Paduka`) holds sole exclusive
    org-wide user/invitation/role administration and finance correction approval.
  - **`DEC-021` (`Accepted`):** Closed `DEC-014`/`DEC-016`/`DEC-017` open gaps:
    `IDR`-primary mandatory ledger (`amount_idr`) on every entry + original
    foreign currency/amount + receipt/invoice transaction-date Wise FX auto-fill/
    audit benchmark + optional actual bank-settled `IDR` override with variance
    warning + non-blocking `pending_fx_sync` outage fallback; `Invoice`/`Budget`
    `Draft` carve-out outside direct-post `Recorded` cash entries; `owner`
    self-correction applies immediately with mandatory non-empty audit reason
    and non-owner corrections stay pending during `owner` unavailability; weekly
    encrypted backups include physical immutable copies of referenced active R2
    objects alongside D1 export and SHA-256 manifest with accepted coordinated
    `RPO <= 7 days` and `RTO <= 4 hours`.
- Reconciled all stale lines across `.gitignore` (added `.agents/`), `DECISIONS.md`,
  `docs/PRD.md`, `docs/spec/{01,02,03,04,06,07,08,09,10,11,12}`,
  `design/refs/{README,a1a-review,visual-quality}.md`,
  `design/refs/modules/{06-client-journey,11-finance,13-reports}.md`,
  `AGENTS.md`, `CODEMAP.md`, `TASKS.md`, and `docs/archive/TASKS-2026-12-19.md`.
- Verified `check-md-links.py` (+ `--self-test`), `contrast-check.py` (+ `--self-test`),
  `codemap --root . --check`, `ai-memory-check .`, `ai-policy-lint --task-contracts`,
  `git diff --check`, `security-check .`, and `delivery-ledger --repo . verify`
  all exited `0`; `ARCHITECTURE.md` threats and `OBSERVABILITY.md` runbook
  confirmed unchanged; working tree left unstaged without commit/push per owner
  instruction.

## 2026-12-19 — TASK-022 cold diff audit polish (`DEC-018`–`DEC-021` residual gaps)

- Executed `TASK-022` (`RUN-20261219T094127Z-3fb70d9b`, R2, `PASS`, using
  `--accept-dirty` on uncommitted `TASK-021` overlaps) applying the `writer`
  preservation rules to close 7 cold-audit residual documentation gaps:
  1. `docs/spec/06-architecture-data.md`: added `int requires_owner_approval` to
     the `PROJECT` Mermaid `erDiagram` and optional `requiresOwnerApproval` flag
     (`DEC-020`) to the `Project / ProjectTeam` entity row.
  2. `TASKS.md`: added `DEC-021` constraint and `amount_idr`-primary + Wise FX /
     settled-`IDR` conversion invariant to `TASK-003` (`domain.money`), preserving
     the `IDR 5,000,000` synthetic net cash fixture, and updated `## Done` archive
     index to include `TASK-022`.
  3. `design/refs/modules/15-ai-automation.md`: replaced stale `expense approval`
     with `milestone verification, or owner-only finance correction approval`
     (`DEC-016`, `DEC-020`).
  4. `design/refs/modules/01-overview.md`: clarified `partial finance failure` as
     Batch 07+ only (Finance omitted from `UI-01` in Wave 1 per `DEC-018`).
  5. `design/refs/README.md`: added `DEC-019` secondary feature-scope clarifiers
     on `UI-01`, `UI-06`, `UI-07`, `UI-08`, and `Assets / procurement` rows, and
     updated line 77 + review-matrix header from `A1`/`A4` prototypes to rendered
     React/Vite `Batches 01–04` verification (`DEC-018`).
  6. `design/refs/modules/10-clients.md`: added `DEC-019` exclusion notes on
     `ManyRequests` (login portal) and `Statusbrew` (live-data report widgets).
  7. `design/refs/modules/12-assets.md`: clarified `ERPNext asset movement` as a
     secondary feature-scope custody reference (`DEC-019`) with `shadcn/ui` +
     `Attio` table/drawer chrome.
- Archived `TASK-022` in `docs/archive/TASKS-2026-12-19.md`; all 9 deterministic
  checks (`check-md-links.py`, `--self-test`, `contrast-check.py`, `--self-test`,
  `codemap --root . --check`, `ai-memory-check .`, `ai-policy-lint --task-contracts`,
  `git diff --check`, `security-check .`, and `delivery-ledger --repo . verify`)
  exited `0`; working tree left unstaged without commit/push.

## 2026-12-19 — TASK-023 Cluster B & Cluster E decisions (`DEC-022`, `DEC-023`)

- Executed `TASK-023` (`RUN-20261219T101629Z-f8bacf3f`, R2, `PASS`, using
  `--accept-dirty` on 15 uncommitted `TASK-021`/`TASK-022` overlaps) applying
  the `writer` preservation rules against `design/compare/dotflow/task-023-p2-handoff.md`:
  - **`DEC-022` (`Accepted`):** deterministic `Asia/Jakarta` WIB project health
    thresholds (`On track`, `At risk`, `Off track` + one-line factual reason),
    7-day expiring audited `Director`/`CTO`/`owner` override showing computed
    base health (`Staff` `403 FORBIDDEN`), mandatory `>= 1` ready evidence item
    before `In progress → In review` + Reviewer `Done` sign-off (`Request Changes`
    returns to same assignee preserving prior evidence), `Handover` sender
    custody until receiver `Acknowledge` + `24h` WIB escalation reminder, and
    once-daily WIB auto-populated check-in + offboarding transfer rules.
  - **`DEC-023` (`Accepted`):** Batch 06 Cluster E UI benchmarks (`Twenty`/
    `Attio` + `shadcn/ui` Client Directory & Request Triage drawer, `Notion Docs/
    Wikis` reading-focused SOP excluding free-form DB builders, `Process Street`
    numbered linear ordered step checklist retiring `n8n` visual node-wiring
    canvas builders for operational workflows), `pinned_version` on active runs
    (`v2` edits affect new runs only; active-run upgrade requires explicit audited
    `Director`/`CTO`/`owner` opt-in), and two-track `Captured → Triage`
    (`In-Scope` → `Task` without baseline change vs `Out-of-Scope` `ScopeChange`
    recording schedule + `IDR` impact honoring `requiresOwnerApproval`).
- Reconciled all 18 files (`DECISIONS.md`, `docs/PRD.md`,
  `docs/spec/{01,02,04,06,08,09,12}`, `design/refs/{README,visual-quality}.md`,
  `design/refs/modules/{08-workflow,09-knowledge,10-clients,14-business}.md`,
  `CODEMAP.md`, `TASKS.md` including `TASK-003` `domain.health` + evidence
  invariants, and `docs/archive/TASKS-2026-12-19.md`), while preserving Client #5
  (`SharedStatus` rejected) and Finance #6 (`Stripe` rejected) as `Open / Deferred`
  (`DEC-019`).
- Verified all 9 deterministic checks (`check-md-links.py`, `--self-test`,
  `contrast-check.py`, `--self-test`, `codemap --root . --check`,
  `ai-memory-check .`, `ai-policy-lint --task-contracts`, `git diff --check`,
  `security-check .`, and `delivery-ledger --repo . verify`) exited `0`;
  working tree left unstaged without commit/push.

## 2026-12-19 — TASK-024 Client Project Journey visual direction & publication rules (`DEC-024`)

- Executed `TASK-024` (`RUN-20261219T105007Z-942ab4ff`, R2, `PASS`, using
  `--accept-dirty` on 17 uncommitted `TASK-021`..`TASK-023` overlaps;
  `docs/spec/05-client-journey.md` clean) applying the `writer` preservation
  rules against `design/compare/dotflow/task-024-p2-handoff.md`:
  - **`DEC-024` (`Accepted`):** resolved `#5` No-Login Client Project Journey
    (`UI-09`, `FR-06`, Batch 04, closing the `#5 Open / Deferred` slot in
    `DEC-019`) onto a pure-white **Editorial Milestone & Release Log** combining
    `Attio Changelog` (`https://attio.com/changelog`) and `Dub Changelog`
    (`https://dub.co/changelog`) on `#FFFFFF` + `#4F46E5` A1a tokens (`DEC-009`,
    zero internal admin chrome; permanently replacing rejected `SharedStatus`,
    while only `#6` Operational Finance Ledger with `Stripe` rejected remains
    `Open / Deferred` before Batch 07); codified `7`-day `Asia/Jakarta` WIB
    `Awaiting update` (`Menunggu Pembaruan`) freshness threshold with zero
    auto-publish, `Retainer` (`reporting_mode = 'retainer'`) `period_kpi_summary`
    hiding artificial `0–100%` lifecycle bars (missing actuals `Unknown`) vs
    `Finite` (`reporting_mode = 'finite'`) `weighted_milestone_pct`, Wave 1
    strictly `Read-Only Unlisted Link` + browser `Print PDF` + `manually recorded
    external approval` honoring `requiresOwnerApproval` (`DEC-020`), and
    post-archive default `ShareLink` revocation unless an authorized leader
    explicitly retains a frozen `Final Handover` snapshot with mandatory bounded
    expiry (`30` days default, `90` days max, never unbounded).
- Reconciled all 18 allowed files (`DECISIONS.md`, `docs/PRD.md`,
  `docs/spec/{01,02,03,04,05,06,08,09,11,12}`, `design/refs/{README,visual-quality}.md`,
  `design/refs/modules/06-client-journey.md`, `TASKS.md` including `TASK-003`
  `domain.client-publication` and retainer invariants,
  `docs/archive/TASKS-2026-12-19.md`, and `CODEMAP.md`), purging every stale `#5`
  `Open / Deferred` statement and preserving `docs/spec/03-design-system.md`
  `contrast-check.py` compliance.
- Updated `STATUS.md` (kept `< 12 KB` with `Now`/`Next`/`Blockers` within first
  80 lines) and verified all 9 deterministic checks (`check-md-links.py`,
  `--self-test`, `contrast-check.py`, `--self-test`, `codemap --root . --check`,
  `ai-memory-check .`, `ai-policy-lint --task-contracts`, `git diff --check`,
  `delivery-ledger --repo . verify`) plus `security-check .` exited `0`;
  working tree left unstaged without commit/push.

## 2026-12-19 — TASK-025 Operational Finance visual benchmarks & domain rules (`DEC-025`)

- Executed `TASK-025` (`RUN-20261219T111420Z-8facaee1`, R2, `PASS`, using
  `--accept-dirty` on all 18 uncommitted `TASK-021`..`TASK-024` paths) applying
  the `writer` preservation rules against `design/compare/dotflow/task-025-p2-handoff.md`:
  - **`DEC-025` (`Accepted`):** resolved the final `#6` Operational Finance
    (`FR-11`, Batch 07, closing the last `Open / Deferred` visual benchmark slot
    in `DEC-019`) onto a 2-tab pure-white composition on `#FFFFFF` + `#4F46E5`
    (`DEC-009`), permanently replacing rejected `Stripe` (while keeping Finance
    disabled behind the capability/module registry in Wave 1 per `DEC-018` and
    `dottask` permanently separate per `DEC-005`): Tab 1 **`Mercury Accounting`**
    (`Cash Ledger` spreadsheet with mandatory right-aligned `Nominal IDR`
    primary column, foreign-currency Wise/settled FX badge, and `Receipt` column
    paired with DotTeam's `Attio`/`Twenty` + `shadcn/ui` Side Peek Drawer) and
    Tab 2 **`Ramp Budget`** (`2026 Budget` layout separating `Total Budget`,
    `Spent / Actuals`, and `Committed`, `% Spent`, monthly `Jan`–`Dec` bars, and
    expandable Division/Project/Category `Remaining` vs orange `Overage` rows;
    explicitly excluding corporate credit card issuing, card auto-freeze, live
    bank auto-sync feeds, and SMS card bots).
  - Codified partial payment (*termin*) anti-over-allocation (`allocated_idr <=
    min(payment_unallocated_idr, invoice_remaining_idr)`), zero cash effect on
    `Invoice` issue, WIB `Overdue`, linked `Void` reversing record with
    mandatory non-empty audit reason, strict separation of 3 financial bases
    (`Net Cash Movement` `net_cash_idr` vs `Budget Utilization` `Actual Paid +
    Committed Unpaid` / `Overage` vs `Estimated Project Gross Margin` `Contract
    - Direct Paid & Committed` with company/division overhead scope), and
    financial role isolation (`Staff` `403 FORBIDDEN` & `UI-09` `0%` internal
    costs, `Finance` operator grant, scoped `Director`/`CTO` read & standard
    budget approval vs `owner` strategic `requiresOwnerApproval` budget &
    `Recorded` ledger correction approval).
- Reconciled all 18 allowed files (`DECISIONS.md`, `docs/PRD.md`,
  `docs/spec/{01,02,03,04,06,08,09,11,12}`, `design/refs/{README,visual-quality}.md`,
  `design/refs/modules/{11-finance,13-reports}.md`, `TASKS.md` including
  `TASK-003` `domain.money` pure invariants, `docs/archive/TASKS-2026-12-19.md`,
  and `CODEMAP.md`), purging every remaining active `Open / Deferred` visual
  direction claim and preserving `docs/spec/03-design-system.md`
  `contrast-check.py` compliance.
- Condensed older verbose `TASK-017`/`TASK-018`/`TASK-021` verification bullets
  in `STATUS.md` (preserving every run ID, reviewer, verdict, and decision ID)
  so `STATUS.md` remains comfortably `< 11 KB` with `Now`/`Next`/`Blockers`
  within the first 80 lines, and verified all 9 deterministic checks plus
  `security-check .` exited `0`; working tree left unstaged without commit/push.

## 2026-12-19 — TASK-026 Physical Assets, Digital Subscriptions WIB renewals & idempotent procurement (`DEC-026`)

- Executed `TASK-026` (`RUN-20261219T112731Z-1a70a92c`, R2, `PASS`, using
  `--accept-dirty` on all 15 uncommitted `TASK-021`..`TASK-025` paths) applying
  the `writer` preservation rules against `design/compare/dotflow/task-026-p2-handoff.md`:
  - **`DEC-026` (`Accepted`):** formalized Cluster D (`FR-12`, Batch 07 —
    disabled behind the capability/module registry during Wave 1 per `DEC-018`)
    reusing DotTeam's pure-white `Attio`/`Twenty` + `shadcn/ui` tabbed tables
    (`Physical Assets`, `Digital Subscriptions / Domains`, `Procurement`) and
    right-hand Side Peek Drawer on `#FFFFFF` + `#4F46E5`, selectively adopting
    `Snipe-IT` functional `Checkout / Check-in (Return)` custody and `Upcoming
    Renewals` workflows while rejecting `Snipe-IT` legacy Bootstrap/AdminLTE
    chrome, statutory depreciation accounting, and bulk warehouse stock ERP.
  - Codified non-overlapping physical custody (`physical_state` separate from
    `custody_state`, requiring explicit `Return + physical condition inspection
    + Acknowledge` before reassignment and normal offboarding per `DEC-022`,
    preserving history after `Retired`), digital subscriptions/domains
    (`used_seats <= seat_capacity`, default `H-30` & `H-7` `Asia/Jakarta` WIB
    Inbox renewal alerts with zero auto-created `Recorded` cash entries, strict
    `vault_pointer_only` zero passwords/API keys/tokens/recovery codes), and
    idempotent procurement (`Requested → Approved → Ordered → Received /
    Canceled` honoring `requiresOwnerApproval` and `Staff` `403 FORBIDDEN` on
    unilateral assignment/approval with own-custody read only, creating/linking
    the resulting `Asset` exactly once on `Received`).
- Reconciled all 15 allowed files (`DECISIONS.md`, `docs/PRD.md`,
  `docs/spec/{01,02,04,06,08,09,12}`, `design/refs/{README,visual-quality}.md`,
  `design/refs/modules/12-assets.md`, `TASKS.md` including `TASK-003`
  `domain.assets` pure invariants, `docs/archive/TASKS-2026-12-19.md`, and
  `CODEMAP.md`).
- Updated `STATUS.md` (kept `< 11 KB` / `< 12 KB` with `Now`/`Next`/`Blockers`
  within first 80 lines) and verified all 9 deterministic checks plus
  `security-check .` exited `0`; working tree left unstaged without commit/push.

## 2026-12-19 — TASK-027 Cluster F (6/6) AI/CLI/MCP/GitHub guardrails & tiered post-retention purge schedule (`DEC-027`)

- Executed final pre-development Dotflow reconciliation `TASK-027`
  (`RUN-20261219T113535Z-2337e3d0`, R2, `PASS`, using `--accept-dirty` on 16
  uncommitted `TASK-021`..`TASK-026` paths while
  `design/refs/modules/07-integrations.md` and `16-administration.md` were clean)
  applying `writer` preservation rules against
  `design/compare/dotflow/task-027-p2-handoff.md`:
  - **`DEC-027` (`Accepted`, closing the final open post-retention purge gap in
    `DEC-017` and `DEC-021`):** adopted pure-white `Attio`/`Twenty` + `shadcn/ui`
    tables & Side Peek Drawer paired with `Vercel Activity Log` chronological
    `Web`/`CLI`/`MCP`/`GitHub` event rows and `GitHub Status Checks` evidence
    badges (explicitly rejecting floating AI chat-bot widgets and unverified
    "green connected" badges); enforced proposal-only (`draft_proposed`) AI/MCP
    agents (`403 FORBIDDEN` on task `Done`, milestone verification, baseline
    approval, client publish/revoke, finance corrections, role changes, and
    purges; retrieved content treated strictly as untrusted data; 100%
    deterministic core fallback when AI is off); locked single-engine Web/CLI/MCP
    parity with default `24`-hour idempotency replay window, side-effect-free CLI
    `--dry-run`, and immediate next-request D1 revocation across all transports
    (zero KV grace period); locked `HMAC-SHA256` raw-body verified and
    `delivery_id`-deduplicated GitHub PR/CI webhooks strictly as candidate
    `Evidence` (never auto-`Done`, auto-milestone, or auto-publish to `UI-09`);
    and established the tiered retention/purge schedule (`permanent_append_only`
    for core business/finance/`AuditEvent`/custody/`PublicSnapshot` records with
    `owner`-exclusive audited manual unreferenced hard purge vs scheduled cleanup
    at `24h` orphan/failed R2 uploads, `30d` expired/revoked sessions/invitations/
    technical receipts, and `12` weekly encrypted D1+R2 backup generations).
- Reconciled all 18 allowed files (`DECISIONS.md`, `docs/PRD.md`,
  `docs/spec/{01,04,06,07,08,09,10,12}`, `design/refs/{README,visual-quality}.md`,
  `design/refs/modules/{07-integrations,15-ai-automation,16-administration}.md`,
  `TASKS.md` updating `TASK-006` `24h` idempotency window & `TASK-009` `24h`
  orphan R2 cleanup TTL, `docs/archive/TASKS-2026-12-19.md`, and `CODEMAP.md`),
  closing all 6/6 Dotflow pre-development clusters (`DEC-018`–`DEC-027`).
- Updated `STATUS.md` (kept `< 11.2 KB` / `< 12 KB` with `Now`/`Next`/`Blockers`
  within first 80 lines) and verified all 9 deterministic checks plus
  `security-check .` exited `0`; working tree left unstaged without commit/push.

## 2026-12-19 — TASK-028 Standalone multi-division Workflow independence & dual run scope (`DEC-028`)

- Executed `TASK-028` (`RUN-20261219T115130Z-739cc967`, R2, `PASS`, using
  `--accept-dirty` on all 10 uncommitted `TASK-021`..`TASK-027` paths) applying
  the `writer` preservation rules against `design/compare/dotflow/task-028-p2-handoff.md`:
  - **`DEC-028` (`Accepted`, refining `DEC-023` with a brief parenthetical
    cross-reference inside `DEC-023`):** recorded three explicit `FR-08`
    `Workflow` architecture guarantees — (1) **100% standalone independence from
    `FR-09` Knowledge/SOP documents** (`WorkflowDefinition / Version / Run / Step`
    owns built-in step instructions, flexible evidence rules, approval gates, and
    its own `WorkflowVersion` `pinned_version`; linking an `FR-09` `Document` via
    `nullable doc_id` is strictly optional, and `FR-09` docs likewise stand
    independently); (2) **domain-agnostic across all non-dev and dev divisions**
    (Marketing/Ads, Content/SEO, Design/Branding, Operations/HR/Admin,
    Finance/Procurement routines, E-Commerce/Shopify, and Software Development)
    with flexible evidence types (validated R2 file/photo/PDF, external URL, or
    checklist — never restricted to GitHub PRs) and division-scoped approvers
    (`Director`, `CTO`, `owner`); and (3) **dual execution scope (`nullable
    project_id`)** supporting both project-scoped runs (`project_id` set) and
    team/division/organization-scoped operational runs (`project_id = NULL`,
    scoped to `Team`, `BusinessUnit`, or `Organization`).
- Reconciled all 10 allowed files (`DECISIONS.md`,
  `docs/spec/{02,04,06,09,12}`, `design/refs/modules/{08-workflow,09-knowledge}.md`,
  `docs/archive/TASKS-2026-12-19.md`, and `CODEMAP.md`) without touching
  `TASKS.md` or any file outside the 10-path boundary.
- Updated `STATUS.md` (condensed `TASK-010`/`TASK-016` lines while preserving
  run IDs/verdicts so `STATUS.md` stays `<= 11.4 KB` / `< 12 KB` with
  `Now`/`Next`/`Blockers` within first 80 lines) and verified all 9
  deterministic checks plus `security-check .` and `delivery-ledger --repo .
  verify` exited `0`; working tree left unstaged without commit/push.

## 2026-12-19 — TASK-029 Dotfiles sync & final pre-development cross-doc alignment (`DEC-018`–`DEC-028`)

- **Phase 1 (`~/dotfiles` pull & local configuration verification):**
  - Confirmed clean `~/dotfiles` on `main` (`d89b169`), ran `dotsync pull`
    (fast-forward `d89b169` → `25a9c2e`: `skills(seo,ai-traffic,pipeline):
    December 2026 SEO/AEO/GEO refresh`, 16 SEO/traffic skill files only — zero
    changes to `ai-policy-lint`, `codemap`, `delivery-ledger`, or `dotteam`
    pre-dev governance rules) and reconciled `dot*`, `ai-memory-link`,
    `skill-update`, `ai-mcp-sync`, and AI CLI hooks.
  - Verified `ai-memory-link --check`, `ai-hooks-install --check` (all 4
    canonical hooks wired, including Antigravity `git-guard`), `ai-policy-lint`
    (68 skills, 0 failures, 0 warnings), `dotsync doctor`, and `ai-doctor`
    (`OK dengan 4 catatan`; all 4 advisories are untouched out-of-scope items:
    `jasawebsite` git identity, 2 `ai-learn` inbox candidates, `codex`
    provider, and optional `devin` CLI).
- **Phase 2 (`TASK-029`, `RUN-20261219T122023Z-ca34be3e`, R2, `PASS`):**
  - Closed all residual `DEC-018`–`DEC-028` cross-doc alignment gaps across 16
    tracked files (10 dirty via `--accept-dirty`, 6 clean via `--allow` only):
    - `TASKS.md`: added `AC-10`, `DEC-023`, `DEC-028`, `domain.triage`, and
      `domain.workflow` pure invariants to `TASK-003`; added `DEC-027`
      next-request D1 revocation / proposal-only / retention constraints to
      `TASK-007`, `TASK-014`, and `TASK-015`; updated `## Done` archive index
      to include `TASK-028` and `TASK-029`.
    - `docs/PRD.md`, `docs/spec/01-product-benchmark.md`,
      `docs/spec/03-design-system.md` (strictly free of raw hex literals or
      color functions in prose), `docs/spec/09-delivery-roadmap.md`,
      `docs/spec/11-apple-design-review.md`, `design/refs/README.md`, and
      `design/refs/visual-quality.md`: aligned `DEC-026`–`DEC-028` citations
      and standalone multi-division `FR-08` workflow independence.
    - `design/refs/modules/{02-projects,03-communication,04-work,05-teams}.md`:
      added 2026-12-19 owner alignment notes distinguishing primary Wave 1
      drivers (`DEC-019`) from secondary feature-scope references alongside
      `DEC-015`/`DEC-018`/`DEC-020`/`DEC-022`/`DEC-024`/`DEC-026` rules.
    - `README.md`, `ARCHITECTURE.md`, `CODEMAP.md`, and
      `docs/archive/TASKS-2026-12-19.md`: updated baseline timestamps and
      `DEC-001`–`DEC-028` references while preserving the pure pre-development
      status (zero application code on disk).
- Updated `STATUS.md` (`< 11.4 KB` / `< 12 KB`, `Now`/`Next`/`Blockers` within
  first 80 lines) and verified the full deterministic pre-development check
  suite, `security-check .`, `ai-policy-lint`, `delivery-ledger --repo . verify`,
  `diff-risk`, and `resume-brief`; working tree left unstaged without starting
  `TASK-019` or running `git commit`/`git push`.

## 2026-12-19 — TASK-030 Local foundation standards & 100% local-first delivery sequencing (`DEC-029`, `DEC-030`)

- Executed `TASK-030` (`RUN-20261219T125414Z-b370d814`, R2, `PASS`, using
  `--accept-dirty` on all 14 uncommitted `TASK-021`..`TASK-029` paths) applying
  the `writer` preservation rules against `design/compare/dotflow/task-030-p2-handoff.md`:
  - **`DEC-029` (`Accepted`, aligned with `~/dotfiles` `25a9c2e`):** locked six
    local development foundation guardrails ahead of `TASK-019`: (1) selective
    `volum-admin` (`~/Projects/volum-admin`) UI starter & `volum-default.json`
    size/anti-slop geometry adoption (`design/admin-contract.json` measured
    locally via `admin-geometry.mjs` at `390, 1366, 1536` px, `THIRD-PARTY-NOTICES.md`
    attribution; strictly excluding `@clerk/react`, `src/stores/auth-store.ts`,
    `_authenticated` demo guards, demo routes/fixtures, and dark theme/default
    palette while preserving server-side `Better Auth` on local D1, A1a light
    palette, 5-tab mobile PWA, and pure-white editorial `UI-09`); (2) single
    headless primitive library `base: "radix"` in `apps/web/components.json`
    (forbidding mixing `@radix-ui/react-*` and `@base-ui/react`); (3) functional
    `lucide-react` icons only (zero `Sparkles` / `Stars` / `lucide-sparkles` /
    magic-wand glyphs anywhere, including `FR-15` AI draft queues); (4) strict
    `parseRupiah()` integer parser (`/^(?:[0-9]+|[0-9]{1,3}(?:\.[0-9]{3})+)$/`
    + safe integer bounds, forbidding `z.coerce.number().int()` and JS
    `Number()` coercion); (5) security-sensitive `Better Auth` flows (`sign-in`,
    `password reset`, `invite accept`) traversing the Worker `/api/auth/*` HTTP
    handler (`auth.handler(request)`) with matching `BETTER_AUTH_URL` (never
    direct `auth.api.*` bypassing rate-limit/origin middleware) plus uniform
    SQLite/D1 UTC ISO-8601 `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` timestamps
    (never space-delimited `datetime('now', ...)`); and (6) backup-copy worktree
    mutation probes (`cp` + hash check), forbidding `git checkout -- <file>`.
  - **`DEC-030` (`Accepted`):** locked **100% local-first full-stack
    development** flowing directly from `Batch 00a` (`TASK-019`, `TASK-002`..`009`,
    `TASK-012` local `ADR-0001`) straight through local `Batches 01–08` on local
    Vite + local `workerd` D1/R2 (zero Cloudflare account login, zero remote
    bindings, zero `wrangler deploy`), consolidating ALL hosted Cloudflare
    provisioning, Workers Paid Billing confirmation (`DEC-012`), `PUBLIC →
    PRIVATE` repository switch (`DEC-006`), `--location apac` D1/R2 creation
    (`locationHint: "apac-se"` for optional DO), hosted `observability.enabled`
    + `observability.traces.enabled`, `TASK-013`–`015` staging/remote-MCP/restore
    rehearsal, and `Batch 09` production release gates into the **Deferred Final
    Post-Development Deployment Phase**.
- Reconciled all 14 allowed files (`DECISIONS.md` including parenthetical
  `DEC-030` cross-references in `DEC-006` and `DEC-012`, `AGENTS.md`, `TASKS.md`,
  `docs/PRD.md`, `docs/spec/{03,08,09,10,12}`, `design/refs/visual-quality.md`,
  `README.md`, `ARCHITECTURE.md`, `CODEMAP.md`, and
  `docs/archive/TASKS-2026-12-19.md`), keeping `docs/spec/03-design-system.md`
  100% `contrast-check.py` compliant.
- Updated `STATUS.md` (`<= 11.3 KB` / `< 12 KB`, `Now`/`Next`/`Blockers` within
  first 80 lines) and verified the full deterministic pre-development suite,
  `ai-policy-lint`, `security-check .`, `delivery-ledger --repo . verify`,
  `diff-risk`, and `resume-brief`; working tree left unstaged without starting
  `TASK-019` or running `git commit`/`git push`.
