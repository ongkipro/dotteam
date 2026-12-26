# Status — dotteam

Updated: 2026-12-26
Status: Active
State: READY
Review-Risk: R2
Independent-Review: UNSET
Primary-Worker: pi-worker-ad62e0e4
Independent-Reviewer: UNSET
Independent-Review-Head: UNSET

## Now

Batch 04 (Client Project Journey, `TASK-096`–`109`, `REPAIR-B04-SNAPSHOT`,
`REPAIR-B04-VISUAL`) closed locally: `TASK-109` gate `PASS` on `a57d933`
(`RUN-20261226T114240Z-ec83bb35`; evidence
[`docs/evidence/batch-04/summary.md`](docs/evidence/batch-04/summary.md)).
Exit scenario `client-journey-loop` 10/10, Playwright 327/327, UI gate 814
snapshots (29 groups, 0 FAIL), `integration-all` `PASS`, `project-check`
`VERIFIED` 4/4, `ci-local` `PASS` on `a57d933`; cross-family visual verdict
(`AGY gemini-4-neon-high`) **196/196 `ACCEPT`** (`150` unchanged `neon-01` +
`46/46` `neon-delta` after `REPAIR-B04-VISUAL`). `TASK-108` speed envelope
passed locally (`client-journey-envelope.md`). Batch 03 closed locally on
`0bfb444` (`TASK-095`, `docs/evidence/batch-03/summary.md`); Batch 02 closed in
`27348c4`. Batch 04 contracts are archived; next is Batch 05 (CLI/MCP integration).
Delivery continues nonstop through Batch 08 (`DEC-031` (8)). R3/R4 reviews:
`antigravity/gemini-4-neon` → `gemini-4-hydrogen` →
`9router-fantastico/cc/claude-fable-5-2` (tertiary). No OpenAI/ChatGPT models;
push only on explicit owner request.

## Next

Handoff for any device: `git pull` only after the owner pushes; otherwise
continue on this workstation with `resume-brief`.

1. `TASK-109` is closed (`PASS` on `a57d933`). Continue the existing Batch 05
   integration plan under `DEC-030`–`032`. Owner reviews the Batch 04 and 08
   summaries asynchronously. The earlier foundation sequence is historical.
   [Hybrid planning](docs/PRD.md#hybrid-workspace-blueprint) reserves
   TASK-110–121, not an active wave. READY refers to existing work only.
   [DEC-034](docs/PRD.md#approved-hybrid-direction) accepts the product and UX constraints only.
   DEC-033 is Proposed. Require the Wave 1 thin integration milestone and
   [entry decisions](docs/spec/09-delivery-roadmap.md#hybrid-readiness)
   before scheduling any hybrid implementation. No hosted work is implied.
2. Deferred to the Final Post-Development Deployment Phase (`DEC-030`):
   `TASK-013`–`015`, `Batch 09` production gates, `DEC-006` `PRIVATE` switch,
   `DEC-012` Billing confirmation, `--location apac` D1/R2, hosted
   observability (first turn off or redact Cloudflare invocation logs for `/p/*`:
   they record the URL, which holds the client's link token), Cloudflare Email Service check, MFA/passkeys, human usability
   sessions, live Workers AI and Wise re-verification, final logo, `git push`.

## Blockers

- Hybrid implementation is not authorized by `State: READY`. DEC-033 and
  the Wave 1 thin integration milestone apply separately to TASK-110–121
  (`TASK-109` closed `PASS` on `a57d933`).
- For the existing batch plan, in-scope decisions and repairable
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

- 2026-12-26: [V3 handoff](docs/spec/03-design-system.md#v3-visual-handoff) records static design references, not browser evidence. Prior planning reviews cover their original file hashes only. Independent review requested changes. Corrections await verification before integration.

- [Local baseline](BUILD-LOG.md#local-pre-development-baseline)
  at `e77a89a`: typecheck, lint, unit 678/678, integration 2,614/2,614 and
  build passed in the planning worktree. On 2026-12-26 isolated Chrome smoke passed 6/6; the previous full run was not repeated. No independent visual verdict claimed.

- 2026-12-20 TASK-054 (`RUN-20261220T163626Z-ff33a2ca`, R3; first run closed `FAIL` on a premature commit): migration `0005`
  with the 13 daily-execution tables; execution-schema 87/87; R3 review
  `cc/claude-fable-5-2` `high` `APPROVE` (5 Low, 6 Info carried).
