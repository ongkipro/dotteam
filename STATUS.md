# Status — dotteam

Updated: 2026-12-15
Status: Active
State: PLANNED
Review-Risk: R0
Independent-Review: PENDING
Primary-Worker: UNSET
Independent-Reviewer: UNSET
Independent-Review-Head: UNSET

## Now

Specification pack (`docs/PRD.md` 1.2 + `docs/spec/01`–`12`) is reviewed and
the dotfiles development contract is initialized (`project-init`
existing-repository). The repository contains only the folder skeleton and
documentation: no package manifest, runnable code, tests, CI workflow or
Cloudflare resources. `project-check --full` reports UNVERIFIED because there is
no project configuration yet.

## Next

1. Owner reviews and accepts the Batch 00a queue in `TASKS.md` (TASK-001 to
   TASK-012).
2. Owner-approved commit of this development kit on `main`, so a worktree
   created from `main` contains it.
3. Set `State: READY`, then start TASK-001 in
   `~/Projects/.worktrees/dotteam/task-001` using the run protocol in `TASKS.md`.

## Blockers

- None for Batch 00a, which uses synthetic spike tables and local bindings only.
- DEC-005 (Open): boundary with `dottask` blocks the domain schema and any real
  records (Batch 01 onward), not the spike.
- DEC-006 (Open): repository visibility blocks hosted configuration (account
  IDs, real domains, remote bindings) and non-synthetic data, i.e. Batch 00b.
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
