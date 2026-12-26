# Tasks — dotteam

Updated: 2026-12-24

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

**Batch 04 — Client Project Journey.** `UI-09` public journey page (`/p/:token`, no
login) and `UI-10` publication editor, exact preview, publish, history, share links,
revoke/rotate, cadence and project archive with Final Handover, on a shared versioned
client draft and immutable allowlisted publications (`DEC-024` (4) Wave 1), plus Batch 03
carries ([`docs/evidence/batch-03/summary.md`](docs/evidence/batch-03/summary.md)). Exit:
the `TASK-109` `client-journey-loop`. Scope, lane decisions `B04-L1-*` and `B04-L2-01`–`13`,
carries and the spec 12 mapping are summarized in `docs/spec/09` and listed in full in
[`docs/research/2026-12-23-batch-04-tranche-b.md`](docs/research/2026-12-23-batch-04-tranche-b.md).
Local and synthetic only (`DEC-030`).

**Batch 04 wave plan (`DEC-031`).** Children edit code paths only (A1–A8); `ARCHITECTURE.md`, `OBSERVABILITY.md` and
`CODEMAP.md` entries in Allowed Paths are `p1` edits applied before checks are recorded.
`TASK-096` is the only migration writer and runs alone; no Batch 04 task changes the
lockfile (`hono/html` ships with the pinned `hono`). `TASK-097` pre-mounts
`worker/client-journey.ts`, `worker/client-sharing.ts` and `worker/public-journey.ts`,
ships `share-link-token.ts` for both Wave 4.2 link tasks and splits the isolation
catalogue into per-module files; `TASK-099` is the only
`routeTree.gen.ts` writer. Screen tasks that replace a placeholder get a `p1`
`app-boot.spec.ts` `hasScreen` patch.

| Wave | Parallel tasks | Integration order | Single-writer notes |
|---|---|---|---|
| 4.0 | `TASK-096` | 096 | `0007`, schema, `contracts/client-journey.ts`, `contracts/projects.ts` (list item + detail `archivedAt`, `archived` filter), `project-read.ts` columns and allowed actions, `clientJourneyRights()` in `project-authority.ts` |
| 4.1 | `TASK-097` ‖ `TASK-098` ‖ `TASK-099` | 097 → 098 → 099 | `worker/index.ts`, `security-headers.ts`, `share-link-denial.ts`, `share-link-token.ts`, guard, permissions, dispatcher, isolation helpers: 097; `src/lib/client-journey/render/**`, `ui-gate.mjs`: 098; routes, tabs, `components/ui/dialog.tsx`, `components/coordination/**`: 099 |
| 4.2 | `TASK-100` ‖ `TASK-101` ‖ `TASK-102` | 100 → 101 → 102 | one Worker module + `src/lib/client-journey/` prefix + test-helper prefix each; published-file tombstone guard (`file-store.ts`, `file-upload.ts`, `worker/files.ts`): 100; `project-read.ts` list filter and `worker/projects.ts`: 101; `share-link-denial.ts`: 102 |
| 4.3 | `TASK-103` ‖ `TASK-104` ‖ `TASK-105` | 105 → 103 → 104 | one route file + feature folder + `src/app/api/` module each (`api/projects.ts` and `project-directory/**`: 104); `render/**` fixes: 105 |
| 4.4 | `TASK-106` ‖ `TASK-107` ‖ `TASK-108` | 106 → 107 → 108 | `client-leakage-*` tests: 106; `dev-seed/seed-client-journey*` + `seed-synthetic*` + `seed-counts.ts`, `seed-synthetic.test.ts`, `seed-fixture.ts`, `seed-cli.ts`, `seed-cli.test.ts`: 107; benchmark script: 108; heavy suites through `heavy-run --lock dotteam-env` |
| 4.5 | `TASK-109` | 109 | written by `p1` |

**Tranche split.** Tranche A was `TASK-096`–`099`, Waves 4.0–4.1
(done and archived in
[`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md)). Tranche B1 was `TASK-100`–`105`,
Waves 4.2–4.3 (done and archived in
[`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md)). Tranche B2
(`TASK-106`–`109`, Waves 4.4–4.5) is listed below.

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

### TASK-106: Client leakage, cross-client isolation and lifecycle negative suite
- **Requirement:** AC-08 (constraints: AC-09, AC-CJ-01, AC-CJ-02, AC-CJ-04, AC-CJ-05, AC-CJ-09, AC-16, DEC-024, DEC-027)
- **Risk Level:** R2 (tests only)
- **Job:** testing
- **Capability:** `testing-engineering`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/integration/client-leakage-*`, `apps/web/tests/integration/client-lifecycle-*`, `apps/web/tests/helpers/client-leakage-*`, `apps/web/tests/helpers/isolation-fixture.ts` (the seven `0007` tables in `ISOLATION_EFFECT_TABLES`), `CODEMAP.md` (`p1` edit)
- **Canonical Contract Owners:** `test.client-leakage`
- **Accepted Invariants:** Written from the contract, through the public HTTP surface only. Fixture: two clients' projects A and B, each seeded with private sentinel strings in every non-allowlisted source (task titles/descriptions, comments, blocker reasons, health override reason, handover notes, update drafts, file names, internal ids, user emails, draft text after publish). For every renderable and denied state, the page bytes, media bytes, all response headers and the neutral pages contain no sentinel, internal id, `/app`, `/api` or `/files` URL. Matrix: A's token × B's asset ids and publication versions → 404; guessed project ids, publication ids and revision ids in `/p/*` → 404; superseded and withdrawn versions unreachable by any `/p/*` path; revocation and expiry fail on the next request (page and media); archive default, retention, handover expiry and unarchive; reopen never reactivates; every `/p/*` response `private, no-store`, `noindex, noarchive`, `no-referrer`, no `Set-Cookie`. A product defect becomes a repair task, never a weakened assertion.
- **Depends On:** TASK-100, TASK-101, TASK-102
- **Regression Checks:** `client-leakage-tests`, `client-lifecycle-tests`, `cross-team-isolation-tests`
- **Done when:** Both suites pass on `main` with the matrix above, and each sentinel assertion is proven able to fail by a recorded mutation probe (restore from a pre-probe byte backup with a hash check, `DEC-029`).
- **Verification:** `int:client-leakage`, `int:client-lifecycle`, `int:cross-team-isolation`
- **Reopen Conditions:** A later change adds a DTO field without a sentinel case.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Browser rendering (`TASK-105`), performance (`TASK-108`)
- **Escalation Conditions:** A sentinel leaks; stop and queue `REPAIR-B04-LEAK` against the owning task before the gate (Lane 1).

### TASK-107: Synthetic client-journey dev seed
- **Requirement:** FR-06 (constraints: AC-07, AC-09, DEC-024, `AGENTS.md` synthetic fixtures)
- **Risk Level:** R3 (creates share-link tokens)
- **Job:** implementation
- **Capability:** `full-stack-development`, `application-security`
- **Execution Class:** standard
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/dev-seed/seed-client-journey*`, `apps/web/src/lib/dev-seed/seed-synthetic.ts`, `apps/web/src/lib/dev-seed/seed-synthetic-cli.mjs`, `apps/web/src/lib/dev-seed/seed-counts.ts`, `apps/web/tests/unit/seed-client-journey-*`, `apps/web/tests/unit/seed-cli.test.ts`, `apps/web/tests/integration/seed-client-journey*`, `apps/web/tests/integration/seed-synthetic.test.ts`, `apps/web/tests/helpers/seed-fixture.ts`, `apps/web/tests/helpers/seed-cli.ts`, `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/src/lib/dev-seed/seed-client-journey*`
- **Canonical Contract Owners:** `dev.seed-client-journey`
- **Accepted Invariants:** Adds to the synthetic dataset through the Batch 04 services: a finite project with published `v1` (50 %) and `v2` (40 %), a retainer project with one `Unknown` KPI, a strategic project with an unpublished draft, a stale publication (published through the guarded service with the internal clock `now` set 8 WIB days back, `B04-L1-16`), an archived completed project with one Final Handover link (a dedicated client-journey seed project defined in `seed-client-journey*`, never appended to `SEED_PROJECTS`, on the Delivery team only, so `seed-dataset.test.ts`, `seed-coordination.test.ts` and `tests/e2e/helpers/seed-personas.ts` stay untouched), and one withdrawn deliverable (an `https:` link deliverable under the Node CLI, which passes no `FILES` binding; a file deliverable only when `deps.files` is present, as in `seed-execution.ts`). `seedSyntheticWorkspace` returns the new links' `/p/<token>` URLs in its result (empty on an idempotent re-run) and `seed-synthetic-cli.mjs` adds them to its one JSON stdout line; nothing else prints or logs them; no token, hash or fixed secret lives in source; synthetic names only. `seed-synthetic.test.ts` and `seed-fixture.ts` absorb the new `created` keys and the extra row in the raw `project` table assertions, `seed-cli.ts` types the new URLs field of `seedCliSummary`, the client-journey key prefix in the owner-only audit check, and the archived project's absence from the default list.
- **Depends On:** TASK-100, TASK-101
- **Regression Checks:** `seed-client-journey-unit`, `seed-cli-unit`, `seed-client-journey-tests`, `seed-synthetic-tests`, `seed-coordination-tests`
- **Done when:** Seeding twice is idempotent (no second publication or link, no URL printed the second time); the printed URLs render on the local Worker; the stale publication shows `Awaiting update`; a source scan finds no 43-character token literal.
- **Verification:** `unit:seed-client-journey`, `unit:seed-cli`, `int:seed-client-journey`, `int:seed-synthetic`, `int:seed-coordination`
- **Reopen Conditions:** A seed run writes a real-looking name or a reusable token.
- **Rollback/Migration State:** Local only; delete `apps/web/.wrangler/state` and re-seed.
- **Non-Scope:** E2E fixtures (each spec creates its own records)
- **Escalation Conditions:** Seeding through the services needs an actor the seed lacks; add a synthetic `owner` actor, never bypass the guard (Lane 1).

### TASK-108: Client journey validation envelope: 10 simultaneous readers and mobile-network profile
- **Requirement:** FR-06 (constraints: AC-CJ-08, AC-17, `docs/spec/12` validation envelope, DEC-030, DEC-032 (8))
- **Risk Level:** R2
- **Job:** validation
- **Capability:** `web-perf`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/scripts/benchmark-client-journey.mjs`, `apps/web/tests/e2e/client-journey-network-*`, `apps/web/tests/unit/benchmark-client-journey*`, `docs/evidence/batch-04/client-journey-envelope.md`, `docs/evidence/task-108/**`, `CODEMAP.md` (`p1` edit)
- **Canonical Contract Owners:** `delivery.client-journey-envelope`
- **Accepted Invariants:** Per `B04-L1-13`: 10 concurrent anonymous readers for a 5-minute steady run plus a 30-second burst, page + two media requests each, against `vite preview` on local `workerd` with the Batch 03 synthetic volume and its own records created through the API (no dependency on the `TASK-107` seed); failures and timeouts counted; cold and warm mobile-network runs at 390 px, p75 of 10; device, CPU factor, network profile, commit and local-host deviation recorded. Budgets: read p95 `<= 750 ms`, summary visible `<= 3 s` p75. `ENVELOPE_BASELINE_FULL_SCANS` untouched.
- **Depends On:** TASK-102, TASK-105
- **Regression Checks:** `benchmark-client-journey-unit`, `client-journey-network-e2e`, `client-journey-benchmark`, `project-check`
- **Done when:** The evidence file records both runs with every number, `EXPLAIN QUERY PLAN` for the page and media statements (index use on `token_hash` and publication lookups), and PASS or a queued repair for each budget.
- **Verification:** `unit:benchmark-client-journey`, `e2e:client-journey-network`, `heavy-run --lock dotteam-env -- node apps/web/scripts/benchmark-client-journey.mjs --output docs/evidence/batch-04/client-journey-envelope.md` (`client-journey-benchmark`), `project-check`
- **Reopen Conditions:** A later change adds a `/p/*` statement without index use.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Hosted p95 and real devices (Batch 09), internal-session envelope (Batch 08)
- **Escalation Conditions:** A budget fails locally; queue a repair with the measured plan, never relax the budget (Lane 1).

### REPAIR-B04-SNAPSHOT: Gate snapshots keep preview-frame images and checkbox state
- **Requirement:** AC-17 (constraints: DEC-029, DEC-031 (7), UI-10)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `ui-validation`, `testing-engineering`
- **Execution Class:** standard
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/e2e/helpers/ui-gate-snapshot.ts`, `apps/web/tests/e2e/ui-gate-root.spec.ts`, `CODEMAP.md` (`p1` edit)
- **Canonical Contract Owners:** None
- **Accepted Invariants:** The `TASK-109` attempt 1 verdict (`antigravity/gemini-4-neon`, 131/148 accepted) rejected 17 PNGs. Live screenshots of the same screens are correct; the saved snapshot differs from the page. (1) Same-origin images inside an `<iframe srcdoc>` are copied and rewritten like images of the outer page. (2) A checkbox or radio is saved with its live checked state. Text values are not copied, so a snapshot holds no more typed text than before. A test opens a saved snapshot from disk and fails without either fix. No product code changes.
- **Depends On:** TASK-108
- **Regression Checks:** `ui-gate-root-e2e`, `client-editor-screen-e2e`, `client-sharing-screen-e2e`, `project-check`
- **Done when:** The listed specs and `project-check` pass, and a fresh render of the 17 rejected screens shows both defects gone (confirmed by the `TASK-109` attempt 2 verdict).
- **Verification:** `e2e:ui-gate-root`, `e2e:client-editor-screen`, `e2e:client-sharing-screen`, `project-check`
- **Reopen Conditions:** The attempt 2 verdict rejects a screen for a snapshot that differs from the live page.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Advisory Lows of the verdict (phone tab strip position, `Draft`/`Preview` toggle emphasis, dialog close icon, archived preview label)
- **Escalation Conditions:** The fix needs a product code change.

### REPAIR-B04-VISUAL: Batch 04 visual defects, editor focus race and full-page capture framing
- **Requirement:** AC-17 (constraints: DEC-029, DEC-031 (7), UI-09, UI-10, B04-L1-05, B04-L2-08)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `ui-validation`, `testing-engineering`
- **Execution Class:** standard
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/lib/format.ts`, `apps/web/src/app/features/client-sharing/new-link-dialog.tsx`, `apps/web/src/app/features/client-sharing/sharing-dialog.tsx`, `apps/web/src/app/features/client-sharing/sharing-logic.ts`, `apps/web/src/lib/client-journey/render/client-journey-document.ts`, `apps/web/src/app/features/client-editor/client-publication-page.tsx`, `apps/web/tests/unit/format-display.test.ts`, `apps/web/tests/unit/client-sharing-logic.test.ts`, `apps/web/tests/unit/client-journey-render.test.ts`, `apps/web/tests/e2e/helpers/ui-gate-snapshot.ts`, `apps/web/tests/e2e/client-sharing-screen.spec.ts`, `apps/web/tests/e2e/client-editor-screen.spec.ts`, `apps/web/tests/e2e/client-journey-render-states.spec.ts`, `apps/web/tests/e2e/client-layout-tabs.spec.ts`, `apps/web/tests/e2e/client-journey-loop-exit.spec.ts`, `CODEMAP.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** None
- **Accepted Invariants:** Resolves the `neon-01` visual audit on `e77a89a` (`168 ACCEPT · 26 REJECT · 2 PENDING`) and the intermittent editor focus observation without weakening product chrome or public output: (1) Address-lost disambiguation & neutral disabled submit (`formatWibInstantWithSeconds` in `lib/format.ts`, `formatLostLinkChoice` in `sharing-logic.ts` adding seconds and opaque ID suffix when multiple candidates exist, `submitDisabled` on `SharingDialogFooter`, `new-link-dialog.tsx` disabling a non-destructive `Continue` button while `chosenId === ""` in ambiguous choice mode while keeping defense-in-depth form validation); (2) Preview-mode honesty in `client-journey-document.ts` (`data-cj-freshness="preview"` with `cj-badge--unknown` `"Not published yet"` / `"Preview of Version N"` and footer `Status: Not published yet` when `mode === "preview"`, zero edits to `client-journey-styles.ts` / CSP hash, public-mode HTML byte-for-byte unchanged); (3) Editor invalid-field focus via committed React effect (`focusInvalidSeq` in `client-publication-page.tsx` replacing `requestAnimationFrame`), verified under `delayRenders(page)`; (4) `captureEvidenceScreenshot` in `ui-gate-snapshot.ts` (called strictly after `saveUiGateSnapshot`) temporarily positioning `[data-slot="mobile-tab-bar"]` at bottom and expanding accessible `iframe[srcdoc]` height inside `try / finally`, plus toast wait and `window.scrollTo(0, 0)` in `client-sharing-screen.spec.ts` / `client-layout-tabs.spec.ts` — leaving `MobileTabBar` `fixed`, `PreviewPanel` iframe scroll height and `ShellHeader` `sticky` unchanged in product code.
- **Depends On:** REPAIR-B04-SNAPSHOT
- **Regression Checks:** `format-display-unit`, `format-usage-unit`, `client-sharing-logic-unit`, `client-journey-render-unit`, `client-journey-styles-unit`, `client-sharing-screen-e2e`, `client-editor-screen-e2e`, `client-journey-render-states-e2e`, `client-layout-tabs-e2e`, `client-journey-loop-e2e`, `project-check`, `codemap-check`
- **Done when:** All listed checks and `project-check` pass, mutation probes fail on revert, and fresh renders of all affected screens pass cross-family visual review in `TASK-109`.
- **Verification:** `unit:format-display`, `unit:format-usage`, `unit:client-sharing-logic`, `unit:client-journey-render`, `unit:client-journey-styles`, `e2e:client-sharing-screen`, `e2e:client-editor-screen`, `e2e:client-journey-render-states`, `e2e:client-layout-tabs`, `e2e:client-journey-loop`, `project-check`, `codemap-check`
- **Reopen Conditions:** The cross-family delta verdict rejects any repaired screen or a regression appears in public-mode output or editor focus under delayed renders.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Changes to `client-journey-styles.ts`, public-mode HTML markup, `MobileTabBar`, `PreviewPanel` or `ShellHeader` product layout; advisory Lows outside the rejected items.
- **Escalation Conditions:** A fix requires changing `client-journey-styles.ts` (CSP hash), public-mode output, or shared `components/ui` primitives.

### TASK-109: Batch 04 gate and evidence
- **Requirement:** AC-17 (constraints: AC-07, AC-08, AC-09, AC-16, AC-19, AC-CJ-01–AC-CJ-06, AC-CJ-08–AC-CJ-10, AC-INT-03, AC-INT-04, DEC-024, DEC-031 (5)–(7), DEC-032 (8))
- **Risk Level:** R2
- **Job:** review
- **Capability:** `ui-validation`, `design-taste`, `admin-dashboard`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/e2e/client-journey-loop-*`, `docs/evidence/**`, `docs/spec/09-delivery-roadmap.md`, `docs/spec/12-acceptance-and-traceability.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `OBSERVABILITY.md`, `CODEMAP.md`
- **Canonical Contract Owners:** `delivery.batch-gate`
- **Accepted Invariants:** Runs on the final Batch 04 commit. `client-journey-loop` E2E proves the exit scenario in section 1 with records created through the API. Every Batch 04 screen passes the UI gate (`UI-10` as `owner`, Director, Staff at 390/1366/1536 px; `UI-09` anonymous at 360/390/1366/1536 px and print) and an independent cross-family visual verdict on fresh PNGs. `docs/evidence/batch-04/summary.md` lists tasks, commits, ledger runs, reviewers, the envelope, the verdict and an "Owner review (asynchronous, `DEC-031` (7))" section naming the screens and PNGs the owner should open. Updates `docs/spec/09` (Batch 04 row below) and `docs/spec/12` (Batch 04 scenario status). Documentation edits land before checks are recorded.
- **Depends On:** TASK-096, TASK-097, TASK-098, TASK-099, TASK-100, TASK-101, TASK-102, TASK-103, TASK-104, TASK-105, TASK-106, TASK-107, TASK-108, REPAIR-B04-SNAPSHOT, REPAIR-B04-VISUAL
- **Regression Checks:** `client-journey-loop-e2e`, `integration-all`, `project-check`, `codemap-check`, `ci-local`, `e2e-all`, `ui-gate-all`, `md-links`, `ledger-verify`
- **Done when:** Every check exits 0 on the final commit, the cross-family verdict accepts every screen, the summary logs everything above, and `docs/spec/12` closes every Batch 04 row in section 8.
- **Verification:** `e2e:client-journey-loop`, `heavy-run --lock dotteam-env -- pnpm test --project integration` (`integration-all`), `project-check`, `codemap-check`, `ci-local` (run directly, not inside `heavy-run`), `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` (`e2e-all`), `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` (`ui-gate-all`), `python3 -B scripts/check-md-links.py` (`md-links`), `delivery-ledger --repo . verify` (`ledger-verify`)
- **Reopen Conditions:** A later batch finds a Batch 04 publication, link, archive or leakage rule failing on the recorded commit.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Batch 05 CLI/MCP, verified client actions, server PDF, Batch 09 hosted checks and human usability
- **Escalation Conditions:** The visual verdict rejects a screen; queue a fix task like `TASK-075` and re-run `TASK-109` rather than weakening the gate.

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
