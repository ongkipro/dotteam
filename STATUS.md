# Status — dotteam

Updated: 2026-12-28
Status: Active
State: READY
Review-Risk: R2
Independent-Review: UNSET
Primary-Worker: claude-p1
Independent-Reviewer: UNSET
Independent-Review-Head: UNSET

## Now

**Batch 05 (Integrations) closed `PASS`; Hybrid Messages is in execution.** The
owner's start command of 2026-12-27 covers Hybrid Messages (`TASK-110`–`121`
and the splits `TASK-188`–`194`, [`DEC-033`](DECISIONS.md),
[`DEC-034`](DECISIONS.md), `DEC-036`–`DEC-039`) and then Batches 06, 07 and 08
up to the local Batch 08 gate. `TASK-117` (DMs) stays `DEFERRED`. The owner asked
for one push of `main` on 2026-12-28; any further `git push`, hosted deploy or provisioning, real credentials and `sudo` are not authorized.

- Active waves: H.4 and H.5 in [`TASKS.md`](TASKS.md) (part 2). Part 1 is `PASS`:
  `TASK-110`–`TASK-113`, `TASK-188`, `TASK-189`, `TASK-191` and `TASK-194`. `TASK-114`
  (first screen), `TASK-190` (threads), `TASK-193` (room administration, mentions), `TASK-115`
  (task links, saves), `TASK-119` (search, integrated early), `TASK-116` (tasks from messages, saves),
  `TASK-192` (messages in Search), `TASK-118` (attention sections) and `TASK-120` (shortcuts) are `PASS`. All Messages flags stay off in `wrangler.jsonc`.
- **Work continues since 2026-12-28 13:50.** Local branches `work/task-NNN` hold unfinished work ahead of
  its batch (`TASK-139`–`TASK-143`, `TASK-152`, `TASK-200`, `TASK-203`, `TASK-207`, `TASK-208`, `TASK-220`,
  `TASK-221`); not pushed, not part of `main`. The workstation stopped at 11:58, 13:59
  and 18:05 under test load, cause not proven (memory suspected); heavy checks run one at a time on four cores.
- No open repair. Batch 06 contracts (`TASK-134`, `TASK-195`, `TASK-196`, `TASK-135`,
  `TASK-197`, `TASK-199`, `TASK-136`, `TASK-137`, `TASK-201`, `TASK-202`, `TASK-206`) and `TASK-150`, `TASK-151` of
  Batch 07 are built and reviewed ahead in worktrees; they
  integrate after the Hybrid gate (`TASK-121`).
- Orchestrator: `p1` is Claude Code (Opus 5.6). Lanes (`DEC-035`): Claude
  workers in linked worktrees build backend, security and tests; UI/UX tasks may
  go to the `agy` CLI in the owner's panel 2, one at a time in its own worktree.
- Reviews never share the implementer's family: Claude-written changes go to
  `antigravity/gemini-4-neon` `high` (`ai-ask review claude`), then
  `gemini-4-hydrogen`, then a separate fresh Claude reviewer (`DEC-031` (4));
  Gemini-written changes go to Claude Sonnet (`ai-ask review gemini`). No
  OpenAI/ChatGPT models.
- A true hard gate (`DEC-031` (8)) blocks only its own dependency branch: it is
  recorded under Blockers with options and a recommendation while the other
  tasks continue.
- Previous batches: Batch 05 closed with `TASK-133` `PASS`
  ([`docs/evidence/batch-05/summary.md`](docs/evidence/batch-05/summary.md)),
  Batch 04 with `TASK-109` `PASS` on `a57d933`
  ([`docs/evidence/batch-04/summary.md`](docs/evidence/batch-04/summary.md)).
  Batch 03 closed on `0bfb444`, Batch 02 in `27348c4`.

## Next

Handoff for any device: `git pull` only after the owner pushes; otherwise
continue on this workstation with `resume-brief`.

1. Finish `REPAIR-MESSAGES-CONTINUITY` (six defects found by a review across all Messages
   tasks; `REPAIR-MESSAGES-ZOOM` is `PASS`), then `TASK-121`. Finish Hybrid Messages: waves H.4 to H.6 of the
   [queue](docs/research/2026-12-26-hybrid-messages-queue.md), closing with `TASK-121`.
2. UI refinement ([`DEC-052`](DECISIONS.md), [queue](docs/research/2026-12-28-ui-refinement-queue.md)):
   `TASK-240` and `TASK-241` first, so the screens of the next batches start on the new parts.
3. Batch 06: 42 contracts in the [queue](docs/research/2026-12-27-batch-06-queue.md)
   (`DEC-040`–`DEC-043`); they move into `TASKS.md` in four parts after `TASK-121`.
   Batches 07 and 08 follow; their contracts are written and reviewed (drafts in
   the ignored `design/compare/orchestration/drafts/`).
4. Deferred to the Final Post-Development Deployment Phase (`DEC-030`):
   `TASK-013`–`015`, `Batch 09` production gates, `DEC-006` `PRIVATE` switch,
   `DEC-012` Billing confirmation, `--location apac` D1/R2, hosted
   observability (first turn off or redact Cloudflare invocation logs for `/p/*`:
   they record the URL, which holds the client's link token), Cloudflare Email Service check, MFA/passkeys, human usability
   sessions, live Workers AI and Wise re-verification, final logo.

## Blockers

- None for the active queue.
- DMs (`TASK-117`), FTS5 and Durable Objects/WebSockets stay `DEFERRED` / off by
  default; enabling any of them requires a separate decision and evidence.
- Owner action, blocks no task: local webhook use needs
  `GITHUB_WEBHOOK_MASTER_SECRET` (at least 32 characters) in `apps/web/.dev.vars`.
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
