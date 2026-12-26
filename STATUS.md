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
`27348c4`. Batch 04 contracts are archived, `docs/hybrid-messages` (`b7d18d2`)
is merged into `main`, all six V3 preflight review polish items are applied,
`DEC-033` technical entry is `Accepted` (staged after `TASK-133` and before
Batch 06), and Batch 05 contracts (`TASK-122`–`133`) are authored. Waiting for
explicit owner trigger before starting development (`TASK-122`).
Delivery continues nonstop through Batch 05 (`TASK-133`) once started; pause
after `TASK-133` for the separate Hybrid Messages authorization (`DEC-033`) unless
explicitly included in the Batch 05 start command, and do not skip ahead to
Batch 06 while Hybrid Messages awaits that decision (`DEC-031` (8)).
R3/R4 reviews: `antigravity/gemini-4-neon` → `gemini-4-hydrogen` →
`9router-fantastico/cc/claude-fable-5-2` (tertiary). No OpenAI/ChatGPT models;
push only on explicit owner request.

## Next

Handoff for any device: `git pull` only after the owner pushes; otherwise
continue on this workstation with `resume-brief`.

1. Await the owner's explicit development start command, then execute Batch 05
   in [`TASKS.md`](TASKS.md) (`TASK-122`–`127` Tranche A closing Wave 1 thin
   CLI/MCP at `TASK-127`, then staged Tranche B `TASK-128`–`133` in
   [`docs/research/2026-12-26-batch-05-tranche-b.md`](docs/research/2026-12-26-batch-05-tranche-b.md)).
2. After `TASK-133` closes `PASS` and Batch 05 archives, promote accepted
   [`DEC-033`](DECISIONS.md) / [`DEC-034`](DECISIONS.md) Hybrid Messages
   (`TASK-110`–`121` in
   [`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md),
   with `TASK-117` DMs `DEFERRED` unless separately authorized with oversight,
   disclosure, and retention evidence) into `TASKS.md`; start `TASK-110` only on
   explicit owner authorization (separate go-ahead after `TASK-133` unless
   explicitly covered by the Batch 05 start command), before Batch 06, then
   continue Batches 06–08.
3. Deferred to the Final Post-Development Deployment Phase (`DEC-030`):
   `TASK-013`–`015`, `Batch 09` production gates, `DEC-006` `PRIVATE` switch,
   `DEC-012` Billing confirmation, `--location apac` D1/R2, hosted
   observability (first turn off or redact Cloudflare invocation logs for `/p/*`:
   they record the URL, which holds the client's link token), Cloudflare Email Service check, MFA/passkeys, human usability
   sessions, live Workers AI and Wise re-verification, final logo.

## Blockers

- Development start for Batch 05 (`TASK-122`–`133`) awaits explicit owner go-ahead
  (pre-development contracts reviewed APPROVE 4/4; ready for development).
- Hybrid Messages (`TASK-110`–`121`, `DEC-033`/`DEC-034` Accepted) wait strictly on
  `TASK-133` closure (`PASS`) and explicit owner authorization (separate go-ahead
  unless included in the Batch 05 start command). DMs (`TASK-117`), FTS5, and
  Durable Objects/WebSockets stay `DEFERRED` / off by default; enabling any
  requires a separate decision and evidence.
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

- 2026-12-26 `TASK-109` (`RUN-20261226T114240Z-ec83bb35`, R2 gate on `a57d933`):
  Batch 04 closed locally `PASS` (`client-journey-loop` 10/10, Playwright 327/327,
  UI gate 814 snapshots / 0 FAIL, `integration-all` `PASS`, `project-check` 4/4,
  `ci-local` `PASS`, cross-family visual verdict `196/196 ACCEPT`); evidence in
  [`docs/evidence/batch-04/summary.md`](docs/evidence/batch-04/summary.md).
- 2026-12-26 V3 preflight review (`owner-preflight-review.txt`, Claude Sonnet 5.6):
  `APPROVE` (preceded the six polish edits applied to `docs/spec/03`, `08`, and
  `12`, which are checked by the Batch 05 / `DEC-033` review). [V3 handoff](docs/spec/03-design-system.md#v3-visual-handoff)
  remains a static design reference, not browser evidence.
- 2026-12-26 Batch 05 & `DEC-033` pre-development cold review (`ai-ask review gemini`,
  Claude Sonnet): 4/4 `APPROVE` across targeted delta passes (`p3-review-1a`,
  `p3-review-2b`, `p4-review-1b`, `p5-review-2a`); all blockers resolved before commit.
