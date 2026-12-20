# Status — dotteam

Updated: 2026-12-20
Status: Active
State: READY
Review-Risk: R2
Independent-Review: PASS
Primary-Worker: p1-9router-claude-opus-5-5
Independent-Reviewer: pi-reviewer-73ea05e0
Independent-Review-Head: UNSET

## Now

Batch 02 (daily execution) is queued: Batch 01 is archived
([`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md),
[summary](docs/evidence/batch-01/summary.md)); tranche A `TASK-054`–`062` is in
`TASKS.md`, tranche B `TASK-063`–`071` is staged in
[`docs/research/2026-12-20-batch-02-tranche-b.md`](docs/research/2026-12-20-batch-02-tranche-b.md).
Next action: Wave 2.0 (`TASK-054` ‖ `TASK-055` ‖ `TASK-056`). Until the
Antigravity Gemini quota resets, R3 reviews use the `DEC-031` (4) tertiary
reviewer and say so in `review-boundary`.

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

- 2026-12-20 TASK-053 (`RUN-20261220T123930Z-aeeca662`, R2): `ui-primitives-e2e`,
  `e2e-all` 107/107 (after a paging fix in the new spec), `ui-gate-all` 192/192,
  `project-check`; probes 3/3 caught.
- 2026-12-20 TASK-043 reopen (`RUN-20261220T141922Z-1a38c0f6`, R3; review
  `antigravity/gemini-4-neon` `high`): `routing-tests`, `pwa-e2e`, `pwa-ui-gate`,
  `codemap-check`, `project-check`; probes 2/2 caught.
- 2026-12-20 TASK-048 (`RUN-20261220T143023Z-4b515702`, R2): Batch 01 gate on
  `7ae0c59`: `e2e-all` 107/107, `ui-gate-all` 192/192, `project-check`,
  `codemap-check`, `md-links`, `ci-local`, `ledger-verify`; visual verdict 3
  `ACCEPT` 52/52 (`cc/claude-fable-5-2` `high`, `DEC-031` (4) tertiary).
