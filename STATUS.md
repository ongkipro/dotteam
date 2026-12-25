# Status — dotteam

Updated: 2026-12-25
Status: Active
State: READY
Review-Risk: R2
Independent-Review: UNSET
Primary-Worker: pi-worker-ad62e0e4
Independent-Reviewer: UNSET
Independent-Review-Head: UNSET

## Now

Batch 03 (team coordination) closed locally: `TASK-095` gate `PASS` on
`0bfb444` (attempt 3; evidence
[`docs/evidence/batch-03/summary.md`](docs/evidence/batch-03/summary.md)).
Exit scenario `coordination-loop` 10/10, Playwright 220/220, UI gate 611
snapshots with 0 FAIL, `ci-local` `PASS`; cross-family visual verdict 290/290
after `REPAIR-B03-VISUAL` and `REPAIR-B03-TIMELINE-DIALOG` fixed the 23 PNGs
rejected in attempts 1 and 2. Batch 02 closed in `27348c4`. Batch 03 contracts
archived; Batch 04 (Client Project Journey, `TASK-096`–`109`, Waves 4.0–4.5)
in progress: Tranches A and B1 archived, Tranche B2 (`TASK-106`–`109`) in `TASKS.md`.
Waves 4.0 and 4.1 (`TASK-096`–`099`) are done; the Wave 4.1 gate passed on `cad26d0`
(Playwright 265/265, `ci-local` `PASS`). Wave 4.2 (`TASK-100`–`102`) is
done; its gate passed on `2c1bd4d` (Playwright 266/266 on `4866753`, before a
test-only fix; `ci-local` `PASS`). Wave 4.3 (`TASK-103`–`105`) is
done; its gate passed on `071e6a9` (Playwright 311/311, `ci-local` `PASS`).
Wave 4.4 (`TASK-106`–`108`), `REPAIR-B04-SNAPSHOT` (`927d37d`) and the
`TASK-109` `client-journey-loop` exit scenario (`326/326` Playwright `PASS`,
25 PNGs) are committed and pushed to `origin/main` per explicit owner request
(2026-12-25); remaining `TASK-109` full `ui-gate.mjs` (`814` snapshots) and
cross-family visual verdict run next to close Batch 04.
Delivery continues nonstop through Batch 08
(`DEC-031` (8)). R3/R4 reviews: `antigravity/gemini-4-neon` →
`gemini-4-hydrogen` → `9router-fantastico/cc/claude-fable-5-2` (tertiary). No
OpenAI/ChatGPT models; push only on explicit owner request.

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
   observability (first turn off or redact Cloudflare invocation logs for `/p/*`:
   they record the URL, which holds the client's link token), Cloudflare Email Service check, MFA/passkeys, human usability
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

- 2026-12-20 TASK-054 (`RUN-20261220T163626Z-ff33a2ca`, R3; first run closed `FAIL` on a premature commit): migration `0005`
  with the 13 daily-execution tables; execution-schema 87/87; R3 review
  `cc/claude-fable-5-2` `high` `APPROVE` (5 Low, 6 Info carried).
- 2026-12-20 TASK-056 (`RUN-20261220T163936Z-60b2dbd5`, R4): shared
  `requireSecret`, helper typecheck, TASK-034 guard nits; FK lines 1 → 1 (none
  to remove); R4 review `cc/claude-fable-5-2` `high` `APPROVE`, both Lows fixed.
- 2026-12-20 TASK-055 (`RUN-20261220T165308Z-0a93c365`, R2): Batch 02 routes,
  project tabs, nav entries, `format.ts`, focus/tooltip/Retry polish; scope
  expanded to the `project-directory-ui` peek/Back race (wait before Back).
