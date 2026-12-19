# Status — dotteam

Updated: 2026-12-19
Status: Active
State: READY
Review-Risk: R2
Independent-Review: PASS
Primary-Worker: agy-task-020-worker
Independent-Reviewer: opus-5-5-r2-doc-reviewer
Independent-Review-Head: UNSET

## Now

`TASK-020` (`RUN-20261219T042717Z-f8c23862`, R2) finished `PASS` and landed on
`main` with independent Claude Opus 5.5 (`high`) cold review approval (Pass 3
`VERDICT: APPROVE`): formalized owner pre-implementation decisions
`DEC-012`–`DEC-017` in `DECISIONS.md` (Cloudflare Workers Paid + usage alerts,
single org timezone `Asia/Jakarta` WIB, multi-currency `IDR`/`USD` + Wise Rates
API daily FX lock, org role hierarchy with `owner` / `Paduka` full audited
access, direct-post `Recorded` finance ledger entries with `owner`-approved
append-only corrections, and weekly encrypted D1+R2 backup manifest with 12-week
retention and `RTO <= 4h`) and aligned `docs/spec/` (`02`, `08`, `09`, `10`,
`12`). Pure pre-development baseline from `TASK-018` (`8a732af`) remains intact
(`DEC-010`/`DEC-011`). Three out-of-scope stale lines (`docs/spec/04:31,193` and
`docs/spec/06:154`) are logged in `BUILD-LOG.md` for doc cleanup.

## Next

Handoff for any device: `git pull`, then `resume-brief`; each task runs in its
own worktree under `~/Projects/.worktrees/dotteam/<task>` from committed `main`.

1. `TASK-011` (R3): A1b static HTML prototypes for `UI-01`/`UI-02` with
   `ui-audit check` and 320–1440 px screenshots in `docs/evidence/`.
2. `TASK-019` (R3): clean `apps/web/` + `packages/shared/` monorepo scaffold
   per `DEC-010`, re-verifying `DEC-011` candidate pins; then `TASK-002`..`009`
   and `TASK-012` (`ADR-0001`).
3. Deferred, not yet tasks: final logo (owner), stale-line sync for
   `docs/spec/04:31,193` and `docs/spec/06:154`, OpenAPI contract for
   `docs/spec/07` after `ADR-0001` (`openapi-spec`), Batch 01–09 task contracts
   after `ADR-0001` is accepted.

## Blockers

- None for Batch 00a, which uses synthetic spike tables and local bindings only.
- DEC-005 (Accepted 2026-12-17): permanent separation from `dottask` (no
  migration or cross-system data coupling); Batch 01+ domain schema unblocked.
- DEC-006 (Accepted 2026-12-17): stay `PUBLIC` during synthetic Batch 00a;
  switch `ongkipro/dotteam` to `PRIVATE` before Batch 00b (`TASK-013`) hosted
  configuration or non-synthetic data.
- TASK-013 to TASK-015 need owner approval for Cloudflare staging resources,
  the account plan and deployment.

## Standing rules

- Public repository: synthetic data only; no secrets, account IDs or domains.
- No deploy, resource provisioning, visibility change, commit or push without an
  explicit owner request.
- R3 tasks (auth, permissions, D1 atomicity, money, share links, migrations,
  `wrangler`, CI) need a separate independent reviewer agent; a different model
  family is preferred, not required.

<!-- Keep Now/Next/Blockers within the first 80 lines and this file under 12 KB; history goes to BUILD-LOG.md or docs/archive/. -->

## Delivery state machine

Allowed forward path:

`PLANNED -> READY -> IMPLEMENTING -> VERIFYING -> REVIEWING -> INTEGRATING -> PRODUCTION_READY -> AWAITING_DEPLOY_APPROVAL -> DEPLOYED -> SMOKE_TESTING -> VERIFIED`

Use `BLOCKED` only as an interruption state. Record the blocker and exact state to resume. Do not skip verification/review/integration states. `production-gate` proves the transition from `INTEGRATING` to `PRODUCTION_READY`; it never deploys.

`RELEASE.md` owns release-specific truth: release ID, base, declared risk, rollback reference/command, backup proof, and readiness status. `Review-Risk` is the highest semantic risk found during review. `production-gate` computes effective release risk as max(`RELEASE.md` Declared-Risk, deterministic `diff-risk`, `Review-Risk`). R3/R4 require `Independent-Review: PASS`, a reviewer distinct from `Primary-Worker`, and `Independent-Review-Head` bound to the reviewed release content. Only review-attestation files may change after that commit.

`OBSERVABILITY.md` owns post-deploy verification probes. After deployment, transition to `SMOKE_TESTING` and run `release-check`. Every configured observability probe must pass before transition to `VERIFIED`.

## Verification evidence

- 2026-12-15 `project-init --repo . --stack existing-repository`: contract files
  and `.delivery/` created; `project-check --full` UNVERIFIED (no project
  configuration). Ledger run recorded under `.delivery/runs/`.
- 2026-12-15 development-kit audit plus independent review
  (`google-ai-ultra/gemini-4-neon`, xhigh): findings applied, see the
  2026-12-15 entry in `BUILD-LOG.md`; `python3 scripts/check-md-links.py`
  reports 0 broken links.
- 2026-12-16 TASK-010 (`RUN-20261216T164259Z-4c067562`, R3, `codex-r3-reviewer`
  `openai/gpt-6.3-astra` `high` `VERDICT: APPROVE`): `contrast-check.py` PASS
  (33 tokens, 84 contrast pairs, 10 module accents, 9 AST tables);
  `contrast-check.py --self-test` PASS (34/34 negative cases rejected);
  `scripts/check-md-links.py` 0 broken links; `ai-policy-lint --task-contracts`
  exit 0; `delivery-ledger --repo . verify` VERIFIED. AC-17 remains `Proposed`
  (rendered browser proof pending TASK-011); `ARCHITECTURE.md` and
  `OBSERVABILITY.md` confirmed unchanged.
- 2026-12-17 TASK-001 (`RUN-20261216T180808Z-b0afd5fa`, R3, `opus-5-5-r3-reviewer`
  `9router-fantastico/cc/claude-opus-5-5` `high` `VERDICT: APPROVE`):
  `pnpm install --frozen-lockfile` exit 0; `project-check --full .` VERIFIED
  (4/4: `typecheck`, `lint`, `test` across `unit` and `integration`, `build`);
  `/api/health` 200 JSON + `390x844`/`1440x900` placeholder browser proof in
  `docs/evidence/task-001/verification.md`; `DEC-008` Accepted.
- 2026-12-17 TASK-016 (`RUN-20261216T184537Z-5d15e357`, R2, `opus-5-5-doc-reviewer`
  `9router-fantastico/cc/claude-opus-5-5` `high` `VERDICT: APPROVE`):
  `codemap --root . --check` PASS (25 tracked members, 22/22 eligible files);
  `scripts/check-md-links.py` 0 broken links; `project-check --full .` VERIFIED
  (4/4); `ARCHITECTURE.md` synced to TASK-001 as-built scaffold and 9 Mermaid
  UML/flow diagrams verified across `docs/spec/02`, `04`, `05`, `06`.
- 2026-12-17 TASK-017 (`RUN-20261216T200322Z-b1986382`, R3, `agy-research-r3-reviewer`
  `google/gemini-4-execution` `high` `VERDICT: APPROVE`): removed all 13 empty
  `.gitkeep` placeholders and 12 empty skeleton folders while preserving the
  committed `TASK-001` scaffold; `codemap --root . --check` PASS (25 tracked
  members, 22/22 eligible files); `scripts/check-md-links.py` (365 relative
  links, 0 broken) + `python3 -O ... --self-test` PASS (10 negative cases);
  `ai-memory-check .` OK (48 files, 365 links); `contrast-check.py` + `--self-test`
  PASS (33/84/10, 34/34); `ai-policy-lint --task-contracts` exit 0;
  `git diff --check` on `*.md` exit 0; `security-check .` exit 0;
  `delivery-ledger --repo . verify` VERIFIED. Prior interrupted run
  `RUN-20261216T195447Z-51eeb9a0` closed `BLOCKED` when `project-check` was
  halted per owner pure-docs instruction.
- 2026-12-17 TASK-018 (`RUN-20261216T204146Z-bd8330e9`, R3,
  `agy-research-r3-arch-reviewer` `google/gemini-4-execution` `high`
  `VERDICT: APPROVE`): removed all 25 premature root-level `TASK-001`
  scaffold/evidence files and remaining empty directories; superseded
  `DEC-007`/`DEC-008` with `DEC-010` (`Accepted`, `apps/web/` + `packages/*`
  monorepo) and `DEC-011` (`Proposed`, pure pre-dev + candidate toolchain pins);
  queued `TASK-019` and reconciled all contracts and specs; `codemap --root . --check`
  PASS (4 tracked members, 2/2 eligible files); `scripts/check-md-links.py`
  (349 relative links, 0 broken) + `python3 -B -O ... --self-test` PASS;
  `ai-memory-check .` OK (47 files, 349 links); `contrast-check.py` + `--self-test`
  PASS (33/84/10, 34/34); `ai-policy-lint --task-contracts` exit 0;
  `git diff --check` on `*.md` exit 0; `security-check .` exit 0;
  `delivery-ledger --repo . verify` VERIFIED. Prior runs
  `RUN-20261216T203244Z-443d1a76` and `RUN-20261216T203649Z-d7ca8b7c` closed
  `BLOCKED` to expand accepted dirty boundaries cleanly for
  `design/refs/README.md` and `docs/spec/{07,10,12}`.
- 2026-12-19 TASK-020 (`RUN-20261219T042717Z-f8c23862`, R2,
  `opus-5-5-r2-doc-reviewer` `9router-fantastico/cc/claude-opus-5-5` `high`
  Pass 3 `VERDICT: APPROVE`): formalized `DEC-012`–`DEC-017` and aligned
  `docs/spec/{02,08,09,10,12}`; `md-links` and `task-contracts` PASS,
  `codemap --root . --check` PASS, `ai-memory-check .` OK, `contrast-check.py --self-test`
  PASS, `security-check .` clean, `delivery-ledger --repo . verify` VERIFIED.
