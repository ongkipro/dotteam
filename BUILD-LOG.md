# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

Older entries: [`docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`](docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md).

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

## 2026-12-19 — TASK-031 Autonomous local execution protocol & Batch 00a–08 defaults (`DEC-031`, `DEC-032`)

- Owner answers A1–A5 (2026-12-19) to the `p1` whole-project development-kit
  audit, plus the 23:34 WIB owner addendum, recorded as `DEC-031` (standing
  local commit with zero push, up to 3 worktree workers with serialized
  `delivery-ledger` integration by `p1`, parallel rules A1–A8, non-ChatGPT
  reviewer chain Neon → Hydrogen → fresh Claude, standing acceptance including
  automatic local `ADR-0001`, rolling queue, automated UI gate, hard-gate-only
  stop conditions, and the two-lane rule: Lane 1 technical decisions from
  `~/dotfiles`, Lane 2 business-logic and UI/UX decisions from Dotflow) and
  `DEC-032` (technical defaults: `DEC-011` pins, Better Auth core tables plus
  app-owned membership, D1 rate-limit storage, 60-minute hashed recovery URL,
  7-day invitations, whole-rupiah `amount_idr` with `IDR` exponent `0`, file-based
  TanStack Router, no FTS5 in Batches 01–08, PAT for CLI/MCP, local AI and Wise
  FX stubs, temporary SVG wordmark). `DECISIONS.md` now opens with a one-line
  index of all 32 decisions.
- `TASKS.md`: standing acceptance, Batch 00a wave plan (0.0 → 0.4), prefix-split
  test helpers, `TASK-005` no longer edits `wrangler.jsonc`, `TASK-007`/`008`
  defaults locked, `TASK-009` migration regeneration, automatic `TASK-012`
  acceptance, `TASK-002` local-commit `ci-local` check.
- Spec reconciliation: `docs/spec/06` React Router → TanStack Router; whole-rupiah
  wording in `docs/spec/02`, `06`, `08`, `12`; recovery and MFA deferral in
  `docs/spec/08`; `docs/spec/09` open rows resolved and proposed next work
  rewritten; human usability sessions deferred to `Batch 09` in `docs/spec/12`.
- `TASK-BOOTSTRAP` retired in `docs/archive/TASKS-2026-12-19-b.md`;
  `resume-brief` now lists `TASK-019` as the only ready task.
- Workspace hygiene before the run: `task-011` worktree backed up (private
  archive outside the repository + `git stash`), its cited run
  `RUN-20261219T045400Z-40c69cef.jsonl` copied byte-for-byte into
  `.delivery/runs/`, `task-011` and `design-preflight` worktrees and local
  branches removed, ignored root `node_modules/`, `dist/`, `.wrangler/` and
  `.dev.vars` (unread) deleted.
- Rolling: `BUILD-LOG.md` entries 2026-12-15 → 2026-12-17 and older `STATUS.md`
  evidence bullets moved verbatim to
  `docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`.
- Evidence: `RUN-20261219T163154Z-1906ec7c` `PASS` (R2, boundary PASS);
  `md-links`, `policy-lint`, `codemap-check`, `contrast-check`, `memory-check`
  executed PASS; `delivery-ledger verify` VERIFIED.

## 2026-12-19 — TASK-019 Workspace monorepo and apps/web toolchain scaffold (Wave 0.0)

- A `worker` child (Claude Opus 5.5 `high`) rebuilt the verified `85b69c4`
  root scaffold inside `apps/web/` and `packages/shared/` in worktree
  `task-019`; `p1` integrated it on `main` through
  `RUN-20261219T164426Z-98769253`.
- Root keeps only `package.json` (forwarding runner, `pnpm@12.21.0`, Node
  `>=24`), `pnpm-workspace.yaml` (`apps/*`, `packages/*`, `allowBuilds` off for
  `esbuild`/`workerd`) and `pnpm-lock.yaml`. `DEC-011` pins re-verified
  unchanged and promoted to `Accepted`.
- Worker: Hono, default export only; `/api/health` 200 JSON `no-store`; JSON
  `404` for `/api` and unknown `/api/*`; `run_worker_first: ["/api", "/api/*"]`.
  `wrangler.jsonc` is local-only (synthetic `DB`/`FILES`, no account, routes or
  hosted observability per `DEC-030`).
- Lane 1 decision (`p1`): `tsconfig.worker.json` pre-includes `src/lib/` and
  `src/db/`, `tsconfig.app.json` pre-includes `src/components/`, and
  `tsconfig.node.json` pre-includes `drizzle.config.ts`, so `TASK-003`/`005`/
  `006` and Batch 01 need no toolchain edits (evidence: typecheck passes with
  absent include targets).
- R3 review `antigravity/gemini-4-neon` `high`: first pass `REQUEST_CHANGES`
  (stale CODEMAP/AGENTS layout text, bare `/api` SPA fallthrough, missing
  `drizzle.config.ts` include) → fixed → second pass `APPROVE`; three low
  nits applied.
- Evidence: `project-check --full .` VERIFIED (typecheck, lint, `unit` 2 +
  `integration` 4 tests, build); placeholder renders at 390 and 1440 px with
  zero console errors (`docs/evidence/task-019/`).
- Gotchas: `delivery-ledger review-boundary` must follow the latest
  `check-boundary` (a later `check-boundary` invalidates it); `pnpm run preview
  -- --port N` does not change Vite's port, so run `pnpm exec vite preview
  --port N` inside `apps/web`.

## 2026-12-19 — TASK-005 D1 spike schema, migrations and parameter chunking (Wave 0.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-005`) built; `p1`
  integrated through `RUN-20261219T171703Z-b7a1be76`.
- Added exact pins `drizzle-orm@0.45.4` and `drizzle-kit@0.31.11` (stable over
  the 1.0 release candidates; Lane 1). `apps/web/drizzle.config.ts` is
  generate-only (`db:generate`), no remote driver (`DEC-030`).
- `apps/web/src/db/schema.ts`: `spike_actor`, `spike_task` (`version`,
  `last_mutation_id`), `mutation_receipt` (unique `(actor_id,
  idempotency_key)` and `mutation_id`, `payload_digest`, `result_json`, pre-built
  for `TASK-006`), `audit_event`, `outbox_event`; no Better Auth tables.
  Single migration `apps/web/drizzle/0000_spike_schema.sql`.
- `DEC-029` timestamps: every default is `strftime('%Y-%m-%dT%H:%M:%SZ',
  'now')`, every timestamp column has `CHECK (col IS strftime(..., col))`.
  Gotcha: D1 rejects `GLOB`/`LIKE` patterns longer than 50 bytes ("LIKE or GLOB
  pattern too complex"), so a pattern check is not usable.
- `batchInChunks` runs all chunks in one atomic D1 `batch()` and checks each
  statement's real bound-parameter count (Drizzle binds literal defaults as
  parameters).
- Tests: `vitest.config.ts` reads migrations with `readD1Migrations` into
  `TEST_D1_MIGRATIONS`; setup helper applies them; `db-spike-reset` clears
  tables because the plugin does not isolate storage per test.
- `p1` aggregator edits in the same run: `CODEMAP.md`, `ARCHITECTURE.md` §Data,
  and `TASKS.md` Verification commands for `TASK-004`–`009`/`014` now drop the
  `--` before the Vitest filter (pnpm 12 forwards `--`, and Vitest ignores
  everything after it), outside the static `TASK-005` Allowed Paths but inside
  the run's declared `--allow`.
- R3 review `antigravity/gemini-4-neon` `high`: `APPROVE`. Deferred low nits:
  explicit 100/101 chunk and nullable `dispatched_at` assertions; a
  `resource_version >= 1` check (revisit in `TASK-006`).

## 2026-12-19 — TASK-004 Worker-first routing and response headers (Wave 0.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-004`); integrated by `p1`
  through `RUN-20261219T172243Z-dc80be9b`.
- `run_worker_first` lists `/api`, `/mcp`, `/.well-known`, `/files`, `/p`, each
  bare and with `/*` (bare paths otherwise get SPA `index.html` with 200).
- Worker-first responses: `Cache-Control: private, no-store`, deny-all CSP,
  `nosniff`, `X-Frame-Options: DENY`; `/p/*` adds `X-Robots-Tag: noindex,
  noarchive` and `Referrer-Policy: no-referrer` and returns one neutral `404`
  HTML denial for every token. `/api/health` now sends `private, no-store`.
- Lane 1: `/.well-known/oauth-protected-resource` returns JSON `404` (RFC 9728
  "no metadata") until `TASK-014`; static app uses `strict-origin-when-cross-
  origin` because `no-referrer` makes POSTs send `Origin: null` and would break
  Better Auth's origin check; static CSP comes from `public/_headers` (asset
  hits) plus the Worker `ASSETS` fallback; `style-src 'unsafe-inline'` stays
  until the inline `index.html` style goes in the Batch 01 anchor.
- Lane 2: share denial is a minimal HTML page ("This link is unavailable"),
  status `404` not `410` so it never reveals that a link once existed.
- Gotcha: `_headers` is not applied by `vite dev` (only build/preview).
- R3 review `antigravity/gemini-4-neon` `high`: `APPROVE` after live preview
  probes. Deferred low nits: literal header assertions in `routing.test.ts`,
  and a JSONC-tolerant parse of `wrangler.jsonc` in that test.

## 2026-12-19 — TASK-003 synthetic fixture and pure domain rules (Wave 0.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-003`); integrated by `p1`
  through `RUN-20261219T172724Z-0afb4d10`. Zero new dependencies.
- `packages/shared/src/` gains dependency-free modules: `result`, `roles`,
  `time` (WIB via `Intl` plus fixed `+07:00`), `progress`, `task-status`,
  `project-lifecycle`, `health`, `triage`, `workflow`, `client-publication`,
  `assets` and `money` (`parseRupiah()` per `DEC-029`, exponents `IDR` 0 /
  `USD` 2, BigInt Wise FX, invoices and *termin*, append-only ledger, three
  financial bases per `DEC-025`). Tests: `apps/web/tests/unit/domain/*`
  against `tests/helpers/domain-fixture.ts` (every spec 12 fixture number).
- Lane 2 edge-case defaults recorded as one `docs/spec/09` open-decisions row
  ("Domain rule edge cases (TASK-003)").
- R3 review 1 (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`: plural
  secret field names (`api_keys`) passed the vault-pointer check; Wise FX
  conversion accepted non-positive input and could round to 0 IDR, and the
  variance check used float maths; baseline revision accepted duplicate new
  milestone ids and threw instead of returning `VALIDATION_FAILED`; `isInstant`
  accepted rolled-over dates (`2026-02-30T…`). All fixed with regression tests,
  plus fail-closed invoice/allocation checks; re-review `APPROVE`, 0 findings.
- Open: `createInitialBaseline` does not reject duplicate milestone ids
  (revisit when Batch 01 persists baselines).

## 2026-12-19 — TASK-002 CI baseline workflow (Wave 0.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-002`); integrated by `p1`
  through `RUN-20261219T174104Z-efaf209f`.
- `.github/workflows/ci.yml`: `push` to `main` and `pull_request` only,
  `contents: read`, `persist-credentials: false`, SHA-pinned
  `actions/checkout` v7.0.1, `pnpm/action-setup` v6.1.1 (version from
  `packageManager`), `actions/setup-node` v7.2.0 (Node 24, pnpm cache); runs
  Markdown links, contrast, frozen install, typecheck, lint, test, build. No
  secrets, Cloudflare credentials or deploy.
- Gotcha: `ci-local` clones with `git clone --local` into `$TMPDIR`; `/tmp` is
  tmpfs on this host, so hardlinks fail ("Invalid cross-device link"). Run
  `TMPDIR=$HOME/.cache/tmp ci-local --rev <sha>`.
- Hosted run stays deferred until an owner push request (`DEC-030`).

## 2026-12-19 — TASK-006 guarded D1 mutation and idempotency (Wave 0.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-006`); integrated by `p1`
  through `RUN-20261219T174407Z-c75e5890`. No migration or dependency change.
- One `batch()` per mutation: conditional `UPDATE … WHERE id = ? AND version = ?
  AND EXISTS (active actor)` stamps a fresh `last_mutation_id`; audit, receipt
  and outbox are `INSERT … SELECT … WHERE last_mutation_id = ?`, so a zero-row
  update writes nothing; unique `(actor_id, idempotency_key)` rolls back the
  whole batch. Raw D1 prepared statements (exact SQL and per-statement row
  counts), not the Drizzle builder.
- Lane 1: an identical simultaneous request returns the winner's stored
  receipt (spec 06 retry semantics); a key older than 24 h returns
  `IDEMPOTENCY_CONFLICT`/`replay_window_expired` even with the same payload;
  services live in `apps/web/src/lib` until CLI/MCP need them.
- Mutation probes (file restored from a hashed backup): gating inserts on
  version instead of `last_mutation_id` fails 7 tests; dropping the active
  actor guard fails the revoked-after-pre-check test.
- R3 review `antigravity/gemini-4-neon` `high`: `APPROVE`. Deferred to the
  Batch 01 domain tables: per-column type/nullability validation
  (`title: null` surfaces a raw `NOT NULL` error), duplicate-key detection also
  via `error.cause` or a `NOT EXISTS` receipt predicate, a `mutationId` guard in
  `buildGuardedMutationBatch`, `replay_window_expired` when a purge races the
  re-read, and quoted allowlisted identifiers.
- `ci-local` PASS for the TASK-002 commit `8f0ec12` (act 0.2.99, 2026-12-20
  00:48 WIB). Run it directly, not inside `heavy-run --lock dotteam-env`:
  `ci-local` takes its own `ci-local-docker` lock and a nested call fails.

## 2026-12-19 — TASK-007 Better Auth, owner bootstrap and revocation (Wave 0.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-007`); integrated by `p1`
  through `RUN-20261219T175141Z-43a7573f`. Lockfile and migration writer.
- `better-auth@1.7.30` exact pin (`1.7.31` was under the 24 h minimum release
  age) with its Drizzle adapter; migration `0001_auth_identity.sql`; core
  tables store dates as `DEC-029` text through a custom column type (the
  adapter's own text conversion keeps milliseconds and breaks ordering).
- Lane 1: custom D1 rate-limit storage (Better Auth's database storage keeps
  integer ms); bootstrap writes rows directly with Better Auth's hasher in one
  guarded batch (refuses when any owner exists, concurrent-safe, audited) and
  inserts a bridging `spike_actor` row so the spike `audit_event` foreign key
  holds — `member` alone holds membership authority until the Batch 01 anchor;
  minimum password length 12; Better Auth skips origin checks under
  `NODE_ENV=test`, so origin and CSRF checks are forced on.
- Sign-in CPU: scrypt costs ~100 ms per hash locally, above the Workers Free
  10 ms limit — Workers Paid required (`DEC-004` evidence; re-measure in Batch 09).
- R3 review 1 (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`: a
  suspended member could still call `update-user`/`change-password` and a
  `/api/v1` lookup refreshed their session before the membership check;
  `/reset-password/:token` and unknown auth paths escaped rate limiting and
  grew rows without bound. Fixed with a deny-by-default membership gate before
  every session-authenticated `/api/auth/*` endpoint (`hooks.before`), bounded
  per-IP rate-limit buckets, origin enforcement on `/api/v1/*`, and secret
  placeholder rejection; re-review `APPROVE` after live probes of 24 endpoints.
- Open: sign-in/out not yet audited; session purge not scheduled; a
  suspended member keeps a stale cookie until sign-out (every gated endpoint
  denies it); offboarding session deletion and break-glass recovery go to
  `TASK-008`.
- Process note: commit `bf7589b` landed before `delivery-ledger finish` (an
  `ARCHITECTURE.md` edit after recording made the checks stale, `finish` was
  denied, and the rest of the wrap-up still ran). The ledger then refused PASS
  because HEAD moved, so `RUN-20261219T175141Z-43a7573f` closed `FAIL`
  (procedural) and verification run `RUN-20261219T181941Z-52a5346a` re-executed
  all checks on `bf7589b` and finished `PASS` with the same R3 approval. Wrap-up
  now runs `finish` alone and commits only after it succeeds.

## 2026-12-19 — TASK-008 invitation lifecycle and recovery path (Wave 0.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-008`); integrated by `p1`
  through `RUN-20261219T183943Z-6de9d907`. Migration writer (`0002`).
- Better Auth plugin `dotteam-identity` under `/api/auth/*` (origin check, D1
  rate limit and membership gate apply): owner-only invitation create/revoke,
  token-authenticated accept, owner-issued recovery. Invitation tokens are
  256-bit Web Crypto values stored as SHA-256 and handed over in the URL
  fragment; accept writes user, account, member, bridging `spike_actor` and
  audit in one guarded batch; every failure is one neutral `400`.
- Recovery: Better Auth reset tokens stored hashed (60 min, single-use),
  issued only by the owner and handed over manually; self-service
  `/request-password-reset` disabled; `GET /reset-password/:token` refused.
  Break-glass is `auth:bootstrap-owner --break-glass` (CLI only, audited).
- Lane 2: owner is not invitable (a leaked link must not create a second
  owner); reissue is explicit revoke then create; a suspended inviter voids
  pending invitations.
- R3 review 1 (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`: a
  suspended member could redeem an earlier recovery token; a stale suspended
  cookie blocked invitation accept. Fixed (target membership re-check before
  hashing, accept exempt from the session gate, reset-token GET 404, Origin
  parity on reset); re-review `APPROVE`.
- Open (Batch 01 offboarding): delete pending reset tokens and sessions on
  suspension; invitation purge (`DEC-027`); invitation list endpoint;
  `/invite` and `/reset-password` pages.
