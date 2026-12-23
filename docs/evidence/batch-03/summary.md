# Batch 03 evidence summary — team coordination

Date: 2026-12-23 (WIB) · Scope: `TASK-076`–`TASK-094`, `REPAIR-B03-LOWS`, `REPAIR-W36-DIALOG-BOX`,
`REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL` and `REPAIR-B03-TIMELINE-DIALOG` · Gate: `TASK-095` · Local only
([`DEC-030`](../../../DECISIONS.md)) · Final Batch 03 code commit: `0bfb444` (`TASK-095` adds only the
`coordination-loop` spec, its fixture and documentation on top)

Sources: `.delivery/runs/*.jsonl` (read only), `BUILD-LOG.md`, `git log`, the gate pre-pass logs and the cross-family
visual verdict below. Implementers were Claude Opus 5.5 (`high`) worker children and `p1` (same model) for repairs and
integration. Every independent review ran on `antigravity/gemini-4-neon` (`high`) in a fresh context; the Hydrogen and
Fable fallbacks of `DEC-031` (4) were not needed. No ChatGPT/OpenAI model was used.

## Tasks

| Task | Requirement | Commit | Ledger run | Risk | Review | Result |
|---|---|---|---|---|---|---|
| `TASK-076` domain schema v3, migration `0006` | `AC-05` | `a307cb6` | `RUN-20261222T103416Z-f2a85efd` | R3 | Neon `APPROVE` | `PASS` |
| `TASK-078` single visibility predicate and guard v3 | `AC-INT-04` | `c3e394d` | `RUN-20261222T121446Z-8b514858` | R3 | Neon `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-079` Batch 02 backend carries (blocker `allowedActions`, `rowid` parity, batch-select lint) | `FR-03` | `a3a268a` | `RUN-20261222T123615Z-c0b3ca8e` | R3 | Neon `APPROVE` | `PASS` |
| `TASK-077` Batch 03 routes, navigation, project tabs, Batch 02 UI carries | `AC-17` | `0e01510` | `RUN-20261222T124434Z-75e578db` | R2 | not required (R2) | `PASS` |
| `TASK-080` outbox dispatcher, handover escalation and cleanup jobs | `AC-INT-02` | `72e85b8` | `RUN-20261222T133221Z-915e103f` | R3 | Neon `APPROVE` | `PASS` |
| `TASK-081` milestones, baselines, progress, health and lifecycle | `AC-05` | `06c951e` | `RUN-20261222T135119Z-99e9efb9` | R3 | Neon `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-082` cross-team handovers and assigned comments | `AC-04` | `a5affe2` | `RUN-20261222T141049Z-3c3410be` | R3 | Neon `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `REPAIR-B03-LOWS` Wave 3.0–3.2 review Lows | `AC-01` | `06d025f` | `RUN-20261222T150424Z-33c8043e` | R2 | not required (R2) | `PASS` |
| `TASK-084` search, Team Workspace, Calendar and summaries | `AC-14` | `d577513` | `RUN-20261222T152521Z-c8247ad4` | R3 | Neon `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-083` task dependencies and atomic reopen invalidation | `AC-03` | `ea4d167` | `RUN-20261222T153945Z-902aa089` | R3 | Neon `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-086` coordination UI kit and comment-thread footer slot | `AC-17` | `10e5c65` | `RUN-20261222T163205Z-9241cb78` | R2 | not required (R2) | `PASS` |
| `TASK-085` synthetic seed v3 | `AC-05` | `17586a8` | `RUN-20261222T171221Z-c9de7323` | R3 | Neon `REQUEST_CHANGES` → `APPROVE` (delta twice) | `PASS` |
| `TASK-087` cross-team isolation, negative RBAC and revocation suite | `AC-01` | `e732f29` | `RUN-20261222T181454Z-07cbe5b9` (first run `RUN-20261222T170239Z-272deb6b` closed `BLOCKED` by the review, recorded in `137d3bb`) | R3 | Neon `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-090` project Handovers tab and authorized Search screen | `AC-04` | `e695e66` | `RUN-20261222T202303Z-b0b6d16f` | R2 | not required (R2) | `PASS` |
| `TASK-089` project Timeline screen | `UI-08` | `b26446e` | `RUN-20261222T211243Z-a784c6c5` | R2 | not required (R2) | `PASS` |
| `TASK-088` Team Workspace and WIB Calendar screens | `UI-07` | `7b4d471` | `RUN-20261222T214044Z-fde24a0c` | R2 | not required (R2) | `PASS` |
| `TASK-091` Task Detail dependencies, server-driven blockers, assigned comments | `UI-06` | `e7e571c` | `RUN-20261223T004714Z-0ba5090a` | R2 | not required (R2) | `PASS` |
| `TASK-092` Overview pending handovers, Directory plan columns, Project Overview dialogs | `UI-03` | `a1364de` | `RUN-20261223T022108Z-20f4cfbf` | R2 (effective R3) | Neon `REQUEST_CHANGES` ×2 → `APPROVE`, test-only delta `APPROVE` | `PASS` |
| `TASK-093` Updates Weekly summary, Missing check-ins, Inbox Batch 03 items | `UI-04` | `1105c5a` | `RUN-20261223T055038Z-388542b2` | R2 | voluntary Neon `APPROVE` (3 Lows fixed) | `PASS` |
| `REPAIR-W36-DIALOG-BOX` settle the 390 px dialog box assertions | `UI-03` | `1c9118b` | `RUN-20261223T073608Z-36c5043b` | R1 | not required | `PASS` |
| `TASK-094` local validation envelope benchmark | `AC-19` | `feb700e` | `RUN-20261223T085117Z-ae3aae46` | R2 | not required (R2) | `PASS` |
| `REPAIR-TASK-ASSIGNEE-OVERFLOW` cap the assignee label width | `UI-06` | `1e2745e` | `RUN-20261223T103956Z-55705c1c` | R1 (contract R2) | not required | `PASS` |
| `REPAIR-B03-VISUAL` teams dialog footer, Period KPIs list, calendar week card, due column | `AC-17` | `5eb5b53` | `RUN-20261223T140207Z-b9e7da0a` | R2 | not required (R2) | `PASS` |
| `REPAIR-B03-TIMELINE-DIALOG` Timeline dialogs pinned footer, gate snapshot tier wait | `AC-17` | `0bfb444` | `RUN-20261223T165705Z-757dfa11` | R2 (effective R3 by path name) | Neon `APPROVE_WITH_EDITS` (3 findings applied) | `PASS` |
| `TASK-095` Batch 03 gate (this document) | `AC-17` | this commit | `RUN-20261223T173748Z-e3da18f2` (attempts 1 `RUN-20261223T113702Z-61008e4d` and 2 `RUN-20261223T142255Z-4ef8f41c` closed `FAIL`) | R2 | not required (R2); visual verdict below | `PASS` |

`REPAIR-TASK-ASSIGNEE-OVERFLOW` was found by the `TASK-095` exit scenario: its fresh members have 25-character names,
and Task Detail at 390 px overflowed by 30–33 px because the assignee label had no width cap. It was fixed in the
product instead of shortening the names, per the `TASK-095` Escalation Conditions. The two later repairs came from the
visual verdict (see below); neither weakened a gate assertion or the verdict.

Governance commits without code: `7374eae` (Batch 03 contracts), `049e45e` and `17cada6` (gate attempts 1 and 2
rejected, repairs queued), `d394ba0` and `9745a09` (tranches archived and
promoted), `489c3dd` (`BUILD-LOG.md` archive), `8d91e81` (lane-decision refinements), `550690f` and `494a98c` (status);
test-only fixes `a570c98` and `1b615f1`. Wave end gates (checks per `BUILD-LOG.md`) passed after Waves 3.0, 3.1, 3.2,
3.5 and 3.6.

## Exit scenario (`coordination-loop`)

[`coordination-loop-exit.spec.ts`](../../../apps/web/tests/e2e/coordination-loop-exit.spec.ts) runs the `TASK-095` exit
scenario in one serial Playwright run on its own two-team project (`Loop Delivery` and `Loop Design`, fresh invited
Director, Staff and CTO), so no seeded persona sees it. The real UI drives each step where a Batch 03 screen exists; the
API is used for setup, for `200`-then-`404` probes and to read server state. The local e2e D1 seam in
[`coordination-loop-fixture.ts`](../../../apps/web/tests/e2e/coordination-loop-fixture.ts) only ages the scenario's own
handover offer (14 days) and upload reservations (30 h) and reads outbox receipts; jobs run through
`POST /api/v1/jobs/<job>/run` as `owner` until idle (the same job code as `scheduled()`).

| Step | Observable outcome |
|---|---|
| 1 | The Director starts the Draft two-team project from Project Overview; it reads `active` |
| 2 | Baseline `v1` 20/30/50 with two verified milestones shows `50%`; the Director's revision is refused (`403`, no Revise button); the `owner` revises to `v2` and the Timeline shows `40%` while `v1` still reads 50 % at 20/30/50 |
| 3 | Task Detail Reopen of a required `Done` predecessor names the dependent successor and the verified milestone; after reopen both are back in progress, the milestone is `active` and progress drops to `24%` on Timeline and Overview |
| 4 | WIB health on Project Overview; the Director's 7-day override shows the computed base health beside the attribution; Staff see it without a control and get `403` on the API |
| 5 | Delivery → Design handover: `Offered` → `Changes Requested` (custody stays with the sender) → re-offer → escalation after more than 24 WIB working hours (Inbox item by System with the badge) → `Acknowledge` moves custody to Design |
| 6 | A comment is assigned, acknowledged and resolved; the task's status, assignee and version are unchanged |
| 7 | The Weekly summary counts equal the leader's API answer and Missing check-ins appear for the leader only; Staff see their own counts and get `403` on Missing check-ins |
| 8 | An unrelated Ops Staff gets `404` on the project, task, handover, comments and update, zero search hits and counts, an unchanged project summary and no inbox item |
| 9 | A member removed from the project's team between the write and the dispatch: the queued event ends `skipped_unauthorized` and the member gets no inbox item; the Director's events dispatch normally |
| 10 | An orphan upload reservation older than 24 h is removed while an attached file still downloads with identical bytes |

The worker ran the scenario four times unmutated (10/10 each) with the assignee fix, and the gate pre-pass and the
recorded check ran it again on `main`. Mutation probes in the worker worktree, each restored from a hash-checked
backup, were all caught: reopen that does not move successors (step 3), dispatch for a revoked actor (step 9), cleanup
that deletes an attached file's object (step 10), and a search predicate that returns hidden projects (step 8). The
first full run also showed that a scenario on the seeded teams leaked one project into the seeded Director's directory
count (`project-directory-ui`), which is why the scenario owns its teams and members.

## Gate checks on the final commit

Every check below ran on `0bfb444` with this task's spec and documentation on top; the ledger run records the same
commands.

| Check | Command | Result |
|---|---|---|
| `coordination-loop-e2e` | `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test coordination-loop` | 10 passed |
| `integration-all` | `heavy-run --lock dotteam-env -- pnpm test --project integration` | exit 0 |
| `project-check` | `heavy-run --lock dotteam-env -- project-check --full .` | VERIFIED (typecheck, lint, `unit` + `integration` Vitest, build) |
| `codemap-check` | `codemap --root . --check` | exit 0 |
| `ci-local` | `TMPDIR=$HOME/.cache/ci-local-tmp ci-local` (clean clone of `0bfb444`, not inside `heavy-run`) | PASS |
| `e2e-all` | `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` | 220 passed |
| `ui-gate-all` | `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` | 611 snapshots, 0 FAIL (advisory WARN only) |
| `md-links` | `python3 -B scripts/check-md-links.py` | 0 broken |
| `ledger-verify` | `delivery-ledger --repo . verify` | VERIFIED |

## Screens and UI-gate snapshots

The e2e run writes the snapshots to `design/compare/ui-gate/<group>/` (ignored); `ui-gate-all` audits all 611 at their
own width with the `volum-default.json` geometry contract. For the visual verdict the Batch 03 groups were rendered
fresh from the final run's snapshots at 390 and 1366 px (290 PNGs). To keep the repository small, only the exit
scenario's 34 PNGs are committed in [`screens/coordination-loop/`](screens/coordination-loop/); every other Batch 03
screen already has committed PNGs at 390 and 1536 px in its task folder (`docs/evidence/task-088/` to `task-093/`), and
the full render set is reproducible from this commit.

| Screen | Snapshot group | Snapshots | PNGs reviewed |
|---|---|---|---|
| Exit scenario | `coordination-loop` | 51 | 34 |
| UI-08 project Timeline (milestones, baselines, revision, dependency cycle, roles, empty) | `project-timeline` | 42 | 28 |
| WIB Calendar | `calendar` | 15 | 10 |
| UI-03 Project Overview (lifecycle, teams, health and override dialogs, conflicts, Staff) | `project-overview` | 57 | 41 |
| UI-02 project Directory with plan columns and peek | `project-directory` | 33 | 23 |
| Task Detail blockers and comments | `task-collab` | 12 | 8 |
| UI-04 updates, roll-up, Weekly summary, Missing check-ins | `project-updates` | 61 | 42 |
| Inbox with Batch 03 items | `inbox` | 25 | 18 |
| Authorized Search | `search-screen` | 21 | 14 |
| UI-01 Overview with Pending handovers | `workspace-overview` | 39 | 27 |
| Project Handovers tab and drawer | `project-handovers` | 24 | 16 |
| UI-06 Task Detail (dependencies, reopen, milestone, assigned comments) | `task-detail` | 22 | 15 |
| UI-07 Team Workspace | `team-workspace` | 21 | 14 |

Batch 01 and 02 groups (`session`, `shell`, `pwa`, `ui-gate-root`, `team-admin`, `member-admin`, `my-work`,
`project-tasks`, `daily-loop`) stay in `ui-gate-all` on the same commit.

## Cross-family visual verdict

`DEC-031` (7): four `antigravity/gemini-4-neon` (`high`) reviewers in fresh contexts each opened every PNG of one set
and judged it against `docs/spec/03`, `docs/spec/04` and `DEC-029`. The brief named the earlier defects to re-check.

| Attempt | Code commit | Set A (`coordination-loop`, `project-timeline`, `calendar`) | Set B (`project-overview`, `project-directory`, `task-collab`) | Set C (`project-updates`, `inbox`, `search-screen`) | Set D (`workspace-overview`, `project-handovers`, `task-detail`, `team-workspace`) | Total |
|---|---|---|---|---|---|---|
| 1 | `1e2745e` | 70/72 | 69/72 | 74/74 | 58/72 | 271/290 `REJECT` |
| 2 | `5eb5b53` | 68/72 | 72/72 | 74/74 | 72/72 | 286/290 `REJECT` |
| 3 | `0bfb444` | 72/72 | 72/72 | 74/74 | 72/72 | **290/290 `ACCEPT`** |

- Attempt 1 rejected four defects (19 PNGs): the Participating teams dialog scrolled as one block, so with 14+ teams
  its footer and refusal sat off-screen; Period KPIs used the desktop table at 390 px; `Milestone · Verified` crossed
  the calendar week card; the `My next work` due label crossed its card at 1366 px. Fixed by `REPAIR-B03-VISUAL`.
- Attempt 2 confirmed all 19 gone and rejected the Timeline baseline create and revise dialogs (4 PNGs) for the same
  class as the teams dialog. Its pre-pass also found a snapshot race (a 1366 px `session` snapshot cloned before the
  shell left the phone tier). Both were fixed by `REPAIR-B03-TIMELINE-DIALOG`, which an independent review widened to
  the dependency dialogs and to focusing the first refused field.
- Attempt 3 confirmed all 23 earlier rejects gone and accepted every PNG. Its pre-pass: Playwright 220/220, UI gate
  611/611 with 0 FAIL.

Low and Info notes carried (none rejecting): first-viewport framing leaves some target states below the fold at
390 px (they are visible in the 1366 px capture or asserted by the spec); some captures show a toast from the previous
step; the header shows no section title on a non-leaking project-not-found page; Task Detail's
`Needs reassignment · <name>` wraps with a leading `·` at 1366 px; a static snapshot shows the mobile project tab
strip at `scrollLeft = 0` (the live page scrolls the active tab into view).

## Carried into Batch 04 and later

- Dedupe the feature-local assigned-comment dialogs (`TASK-091`, `TASK-093`) and the handover escalation badge
  (`TASK-088`, `TASK-090`) into `components/coordination/`.
- Kit-level fix for the shadcn dialog corner close button (16 px, under the 24 px target; hidden in the `TASK-089` and
  `TASK-091` feature dialogs).
- Drop the unused `removeIsolationMembership` from `tests/e2e/isolation-fixture.ts`; tighten
  `project_lifecycle_event_deliverables_accepted_check` (`TASK-081`) in the next migration.
- The four full scans pinned in `ENVELOPE_BASELINE_FULL_SCANS` (`search.*`, `team-workspace.detail`, `weekly-summary`,
  `checkins.today`) are within budget at envelope volume; re-measure at the Batch 08 envelope.
- `TaskAssigneeLabel` callers in the list, card and row still pass `max-w-full`, now the default (harmless duplicates).
- Task Detail `Needs reassignment · <name>` wraps with a leading `·` at 1366 px (verdict Low).
- `TaskRow` keeps the 10rem due column between `md` and `xl` (768–1279 px, outside the gate widths), so a
  `Due today · <date>` chip can still cross it there (`REPAIR-B03-VISUAL`); revisit with the Batch 04 kit work.
- Timeline dialogs keep per-field errors in the scrolling body (only form-level messages and write errors are pinned;
  `focusFirstInvalid` brings the first refused field into view). Some gate captures still show a toast from the
  previous step (capture timing, Low).
- Other feature dialogs (`create-handover-dialog`, `new-task-dialog`, `task-command-dialog`, member and team dialogs)
  still scroll as one block; the verdict accepted them at their current content, and the `TimelineDialog` /
  `OverviewDialog` `pinnedFooter` pattern is the fix if one grows.
- `TASK-091`: the reopen impact notice is computed in the browser (`// lazy:` upgrade = a reopen preview read in the
  API). `TASK-092`: Pending handovers stay client-composed (the `TASK-094` first useful view of 0.67 s is far under the
  3 s ceiling that would justify a summary API field).
- Deferred by plan: baseline exports (Batches 05–07), CLI/MCP (Batch 05), saved views (Batch 06), custody (Batch 07),
  hosted p95, restore and human usability (Batch 09).
