# Status — dotteam

Updated: 2026-12-20
Status: Active
State: READY
Review-Risk: R2
Independent-Review: PASS
Primary-Worker: pi-worker-1cbf88b3
Independent-Reviewer: gemini-4-neon-r3-reviewer
Independent-Review-Head: UNSET

## Now

Batch 00a closed: wave-end gate `project-check --full` VERIFIED and `ci-local`
PASS on `eeb531c`; contracts archived in `docs/archive/TASKS-2026-12-20.md`.
Batch 01 contracts are queued in `TASKS.md` (tranche A, Waves 1.0–1.3:
`TASK-032`–`037`, `039`, `040`, `042`, `049`, `050`; tranche B staged in
`docs/research/2026-12-20-batch-01-tranche-b.md`). Next action: Wave 1.0
`TASK-033` ‖ `TASK-032` in worktrees, integrating 033 → 032.

## Next

Handoff for any device: `git pull` only after the owner pushes; otherwise
continue on this workstation with `resume-brief`.

1. Nonstop local execution (`DEC-030`, `DEC-031`, `DEC-032`): Wave 0.0
   `TASK-019` (R3) → Wave 0.1 `TASK-005`/`004`/`003`/`002` → Wave 0.2
   `TASK-006`/`007` → Wave 0.3 `TASK-008`/`009` → Wave 0.4 `TASK-012` (local
   `ADR-0001`, accepted automatically) → `Batches 01–08` (contract anchor →
   lanes S/U/T → serialized gate per batch). Owner reviews UI evidence
   asynchronously at the Batch 04 and Batch 08 summaries.
2. Deferred to the Final Post-Development Deployment Phase (`DEC-030`):
   `TASK-013`–`015`, `Batch 09` production gates, `DEC-006` `PRIVATE` switch,
   `DEC-012` Billing confirmation, `--location apac` D1/R2, hosted
   observability, Cloudflare Email Service check, MFA/passkeys, human usability
   sessions, live Workers AI and Wise re-verification, final logo, `git push`.

## Blockers

- None for local `Batch 00a` → `Batch 08`. In-scope decisions and repairable
  obstacles never block (`DEC-031` (10)): Lane 1 technical choices come from
  `~/dotfiles` best practice; Lane 2 business-logic and UI/UX choices come from
  a Dotflow 4-part evaluation; both are logged in `DECISIONS.md` or
  `BUILD-LOG.md`.
- Hard gates only (`DEC-031` (8)): local `Batch 08` finished `PASS`, real
  external secrets, system-wide `sudo`, destructive action outside this
  repository and its worktrees, a resolution overturning `DEC-002` or
  `DEC-030`, or all non-ChatGPT reviewer/implementer quotas exhausted after
  retry.

## Standing rules

- Public repository: synthetic data only; no secrets, account IDs or domains.
- Local commits per task `PASS` (+ R3 review `PASS`) are pre-approved
  (`DEC-031`); deploy, resource provisioning, visibility change and `git push`
  need an explicit owner request. Never `git commit --amend`.
- R3 tasks (auth, permissions, D1 atomicity, money, share links, migrations,
  `wrangler`, CI) need a separate fresh cross-family reviewer: `gemini-4-neon`
  → `gemini-4-hydrogen` → fresh Claude (`DEC-031` (4)); no ChatGPT/OpenAI.
- Two-lane autonomous decisions (`DEC-031` (10)): `~/dotfiles` for technical,
  Dotflow for business logic and UI/UX; never weaken security, validation,
  data integrity or accessibility.

<!-- Keep Now/Next/Blockers within the first 80 lines and this file under 12 KB; history goes to BUILD-LOG.md or docs/archive/. -->

## Delivery state machine

Allowed forward path:

`PLANNED -> READY -> IMPLEMENTING -> VERIFYING -> REVIEWING -> INTEGRATING -> PRODUCTION_READY -> AWAITING_DEPLOY_APPROVAL -> DEPLOYED -> SMOKE_TESTING -> VERIFIED`

Use `BLOCKED` only as an interruption state. Record the blocker and exact state to resume. Do not skip verification/review/integration states. `production-gate` proves the transition from `INTEGRATING` to `PRODUCTION_READY`; it never deploys.

`RELEASE.md` owns release-specific truth: release ID, base, declared risk, rollback reference/command, backup proof, and readiness status. `Review-Risk` is the highest semantic risk found during review. `production-gate` computes effective release risk as max(`RELEASE.md` Declared-Risk, deterministic `diff-risk`, `Review-Risk`). R3/R4 require `Independent-Review: PASS`, a reviewer distinct from `Primary-Worker`, and `Independent-Review-Head` bound to the reviewed release content. Only review-attestation files may change after that commit.

`OBSERVABILITY.md` owns post-deploy verification probes. After deployment, transition to `SMOKE_TESTING` and run `release-check`. Every configured observability probe must pass before transition to `VERIFIED`.

## Verification evidence

- 2026-12-19 TASK-009 (`RUN-20261219T190113Z-0409a019`, R3, `PASS`; reviewer
  `antigravity/gemini-4-neon` `high` `REQUEST_CHANGES` then `APPROVE` with
  live workerd probes): private R2 upload lifecycle, migration `0003`;
  `project-check --full .` VERIFIED.
- 2026-12-19 TASK-012 (`RUN-20261219T193320Z-93d0a852`, R2, `PASS`; ADR cold
  review `antigravity/gemini-4-neon` `high` `REQUEST_CHANGES` then `APPROVE`):
  `ADR-0001` Accepted, `DEC-003`/`DEC-004` Superseded; md-links VERIFIED.
- 2026-12-20 Batch 00a wave-end gate on `eeb531c`: `project-check --full`
  VERIFIED (4/4), `delivery-ledger verify` VERIFIED, `codemap --check` current,
  `ci-local` PASS. Batch 01 contracts: cold review `REQUEST_CHANGES` ×2, delta
  check `APPROVE` (`antigravity/gemini-4-neon` `high`); `ai-policy-lint` 0.
