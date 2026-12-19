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
