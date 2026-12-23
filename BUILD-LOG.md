# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

Older entries: [`docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`](docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md), [`docs/archive/BUILD-LOG-2026-12-19-predev.md`](docs/archive/BUILD-LOG-2026-12-19-predev.md) , [`docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md`](docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md), [`docs/archive/BUILD-LOG-2026-12-20-batch-01.md`](docs/archive/BUILD-LOG-2026-12-20-batch-01.md), [`docs/archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md`](docs/archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md) and [e route with the
  same predicate and handler objects; a fresh arrow function leaves the
  override active for later captures.

## 2026-12-22 — Batch 03 contracts queued (team coordination)

- `p1` briefed a planning worker (`9router-fantastico/cc/claude-opus-5-5`
  `high`) for 20 contracts `TASK-076`–`095` (Waves 3.0–3.8) from spec 09's
  Batch 03 row, the spec 12 rows deferred to Batch 03 and the Batch 02 carries.
- Cold review `antigravity/gemini-4-neon` `high`: `REQUEST_CHANGES`, 20
  findings (6 Critical) — inbox/activity kind parity breaking typecheck, D1's
  50-byte `LIKE` pattern limit (search now uses `instr()` over normalized
  columns), no `summary_normalized` writer, `/updates/:updateId` shadowing
  (weekly summary moved to `/api/v1/weekly-summary`), reopen invalidation
  over the 50-step composite limit (cap now 20 successors, ≤ 42 steps), and
  the `TASKS.md` size limit. All resolved; delta recheck
  `APPROVE_WITH_EDITS` (guard registrations, composite-step root conditions,
  two test paths, `raiseBlocker` gate) applied by `p1`.
- `TASKS.md` holds Tranche A (`TASK-076`–`082`, 40.8 KB total); B1 and B2 are
  staged in `docs/research/2026-12-22-batch-03-tranche-b.md` and promote one
  at a time after the previous tranche is archived. `TASK-074`/`075`
  archived in `docs/archive/TASKS-2026-12-22.md`. Lane decisions summarized
  in the spec 09 "Batch 03 coordination rules" row.

## 2026-12-22 — TASK-076 domain schema v3, migration `0006` (Batch 03 Wave 3.0)

- `RUN-20261222T103416Z-f2a85efd` (R3, `AC-05`) `PASS`: `0006_domain_schema_v3.sql`
  (generated, then hand-edited because `drizzle-kit` rebuilt `project`) adds 14
  coordination tables (`milestone`, `project_period_kpi`, `handover`,
  `comment_assignment` as guarded roots; baselines, lifecycle events, health
  overrides, dependencies, handover tasks/events, `job_run`,
  `outbox_dispatch_receipt`), rebuilds only the leaf tables `notification` and
  `task_activity` (rows and `rowid` kept under `defer_foreign_keys`) and adds
  `project`/`project_update` columns with inline CHECKs. Inbox and activity
  contracts gained the new kinds; a missing actor reads `System`.
- Checks: `d1-schema` 51, `coordination-schema` 97, `execution-schema` 88,
  `d1-mutation` 382, `inbox-api` 40, `project-api` 118, `inbox-e2e` 3,
  `guard-column-checks`, `guard-sql-files`, `project-check` `PASS`; probes 10/10.
- R3 review `antigravity/gemini-4-neon` `high`: `APPROVE`. Lows carried to the
  Batch 03 test lanes: negative tests for `project_baseline_milestone_weight_check`,
  `milestone_task_required_check`, `project_period_kpi_period_end_check`; the
  lifecycle-event CHECK lets `completed` record `deliverables_accepted = 0`
  (`TASK-081` enforces acceptance in the service; tighten at the next schema touch).

## 2026-12-22 — Wave 3.0 end gate (Batch 03)

- `ci-local` PASS on `a307cb6`; ledger `VERIFIED`; `project-check` and
  `codemap` passed inside the `TASK-076` run.

## 2026-12-22 — TASK-078 single visibility predicate and guard v3 (Batch 03 Wave 3.1)

- `RUN-20261222T121446Z-8b514858` (R3, `AC-INT-04`) `PASS`.
  `project-visibility-sql.ts` is the single SQL text of the `TASK-050`
  predicate for reads, guarded writes, file reads and inbox state
  (`perm-visibility-parity.test.ts` plus a static scan; sole documented
  exception: the inverted member picker `memberSeesProject`). Guard v3
  allowlists the `0006` roots and children, adds the coordination conditions
  (with the Lane 1 extra `handover_teams_participate`, so team participation
  is checked in the same D1 statement), `resourceTable` on composite steps,
  and ranks visibility failures before `NOT_FOUND`/`VERSION_CONFLICT`. Inbox
  resolves the new kinds live; updates store `summary_normalized`; five empty
  Batch 03 sub-apps and an inert `scheduled()` are mounted. Shared:
  `workingHoursBetween` (Mon–Fri 09:00–17:00 WIB) and handover custody rules.
- Checks: `working-hours`, `handover`, `d1-mutation`, `perm`, `files`,
  `inbox-api`, `update-normalized`, `routing`, typecheck, lint, codemap
  `PASS`; worker probes 5/5 and `p1` probes on `main` 4/4 caught.
- R3 review `antigravity/gemini-4-neon` `high`: `REQUEST_CHANGES` (Medium:
  `activeMemberSeesProjectSql` fragment validation, missing guard tests;
  Low: `milestone_tasks_done` true on an absent row, the 409 baseline-race
  wording), fixed in the same run; delta `APPROVE`.

## 2026-12-22 — TASK-079 Batch 02 backend carries (Batch 03 Wave 3.1)

- `RUN-20261222T123615Z-c0b3ca8e` (R3, `FR-03`) `PASS`: blocker responses carry
  server-computed `allowedActions` (`edit`, `mitigate`, `resolve` from role,
  owner/raiser, project lifecycle and status; each flag matched against the
  real write for 5 roles × 4 states); `update-suggestions.ts` breaks
  same-second activity ties by `rowid`; person names are non-blank; the inline
  ESLint rule `dotteam-guards/batch-select-alias` rejects two unaliased
  fields reading one column in a `db.batch()` select (flags nothing in the
  current code, including `TASK-078`); proto-key tests assert `ok === false`;
  `OBSERVABILITY.md` lists the `worker/files.ts` size-mismatch line.
- Checks: `blocker-api`, `update-api`, `member-admin`, `project-api`,
  `task-api`, `teams-api`, `guard` unit, typecheck, lint, codemap `PASS`;
  probes 12/12.
- R3 review `antigravity/gemini-4-neon` `high`: `APPROVE`. Lows carried to
  `TASK-087` (security suite): the lint rule does not unwrap a type wrapper
  around the `batch([...])` argument or a template-literal property key; the
  disallowed `allowedActions` cells assert `status !== 200` instead of the exact
  `403`/`422`.

## 2026-12-22 — TASK-077 Batch 03 routes, navigation, project tabs and Batch 02 UI carries (Wave 3.1)

- `RUN-20261222T124434Z-75e578db` (R2, `AC-17`) `PASS`: six placeholder routes
  (`/app/teams`, `/app/teams/$teamId`, `/app/calendar`, `/app/search`, project
  `timeline` and `handovers`) behind the session gate; Calendar, Teams and
  Search in the sidebar and More (5 mobile tabs kept), a header Search link;
  five text project tabs with a sideways-scrolling strip below 768 px and the
  refetch-404 not-found kept. Batch 02 visual carries closed: `Owner` label,
  one-row 1366 px filters, unwrapped My Work due chip, padded 390 px Inbox tab,
  single rail description, stale Mark all read error cleared, check-in
  `refused()` waits for the reload.
- Checks: `shell`/`update-composer` unit, `shell`/`inbox`/`my-work`/
  `project-tasks`/`app-boot` e2e, `shell` UI gate, `project-check`, codemap
  `PASS`; probes 11/11 (one test strengthened after a missed probe).

## 2026-12-22 — Wave 3.1 end gate

- `ci-local` `PASS` on `0e01510` (`TASK-078`, `TASK-079`, `TASK-077`);
  `delivery-ledger verify` `VERIFIED`, no active run.

## 2026-12-22 — TASK-080 outbox dispatcher and scheduled jobs (Wave 3.2)

- `RUN-20261222T133221Z-915e103f` (R3, `AC-INT-02`) `PASS`; independent review
  `antigravity/gemini-4-neon` high `APPROVE` (no Critical/High/Medium).
- Local `scheduled()` and an `owner`-only jobs API (`GET /api/v1/jobs`,
  `POST /api/v1/jobs/:jobName/run`), no hosted Cron (`DEC-030`, `B03-L1-04`).
  The outbox dispatcher re-checks the initiating actor from `audit_event`
  (never `payload_json`) inside the receipt INSERT; a revoked, suspended or
  off-team actor gets `skipped_unauthorized` and zero effect; the unique receipt
  and `pending` gates make overlapping runs idempotent; the 5th failed attempt
  marks the event `failed`. Orphan upload cleanup fences stale `uploading` rows,
  deletes R2 before D1 and never touches a revision-referenced key; retention
  cleanup follows `DEC-027`.
- Lane 2 `B03-L2-09a`: each Offer (first and every re-offer after Changes
  Requested) opens its own 24 WIB working-hour window and escalates at most
  once (`escalated_at IS NULL OR escalated_at <= offered_at`; `p1` chose `<=`
  for a same-second re-offer); `TASK-082` writes a fresh `offered_at` on every
  offer. Dotflow record in `design/compare/dotflow/decision-records/`.
- Checks: `jobs` (40), `files`, `perm`, `d1-mutation`, `routing` integration,
  typecheck, lint, codemap `PASS`; probes 14 killed, one single-filter
  survivor by design.
- Carried Lows: stale "empty until `TASK-080`" tail in the `CODEMAP.md` worker
  entry (tidied with `TASK-081`); `scheduledTime`/`now` JSDoc in `job-run.ts`
  and `worker/scheduled.ts` overstates use (only escalation uses `now`) →
  `TASK-087`. Optional: bounded `LIMIT` on the reused purge DELETEs and a
  `handover (status, offered_at)` index if `TASK-094` measures it slow.

## 2026-12-22 — TASK-081 milestones, baselines, progress, health and lifecycle (Wave 3.2)

- `RUN-20261222T135119Z-99e9efb9` (R3, `AC-05`) `PASS`; independent review
  `antigravity/gemini-4-neon` high `REQUEST_CHANGES` (1 Medium, 4 Low), all
  fixed, delta `APPROVE`.
- Project-plan API on `projectPlanApi`: lifecycle, team sharing, baselines,
  milestones (verify, task links), retainer period KPIs, health and its
  override; live `health`/`progress`/`nextMilestone` on project list, detail
  and summary (`health` filter, `healthCounts`). Baselines are insert-only
  (`<= 24` milestones, `v2+` needs a reason and SQL owner approval); finite
  completion pins every current-baseline milestone `verified` in one composite
  and every completion records `deliverables_accepted = 1` (closes the
  `TASK-076` Low); override actor, role and `+7 days` expiry come from SQL.
- Lane 1 (scope expansion): `eligible_project_owner_of_row` anchors on the
  written row's project (`projectAnchor`) and is allowed on `milestone` and
  `project_period_kpi`, so leader authority on milestone and KPI writes is
  re-checked inside the guarded write; on `project` rows the SQL is unchanged.
- Lane 2 `B03-L2-02a`: a leader may remove their own last participating team
  (`B03-L2-02`); the committed `PUT …/teams` answers `200` with
  `project: null`, and a replay or later read answers `404`.
- Review fixes: deterministic milestone order, expired override ignored on an
  empty draft, health filter skips closed projects (`// lazy:` scan ceiling),
  `ARCHITECTURE.md` composite-step wording; also closes the `TASK-080` stale
  `CODEMAP.md` worker tail. Carried Low: a second create-replay test compares
  `health.computedAt` (flake risk) → fixed in `TASK-082`.
- Checks: `milestone-api` (10), `health-api` (5), `project-api` (126), `perm`,
  `d1-mutation` (431), `member-admin` (55), typecheck, lint, codemap `PASS`;
  probes 7/7 killed. `OBSERVABILITY.md` unchanged (routes use the existing
  request-ID triage).

## 2026-12-22 — TASK-082 cross-team handovers and assigned comments (Wave 3.2)

- `RUN-20261222T141049Z-3c3410be` (R3, `AC-04`) `PASS`; independent review
  `antigravity/gemini-4-neon` high `REQUEST_CHANGES` (1 Medium, 4 Low), all
  fixed, delta `APPROVE`.
- Handover API (`B03-L2-08`): list/create per project, detail/edit, `offer`,
  `request-changes`, `acknowledge`, `close`, `cancel`; custody stays with the
  sending team until `acknowledge`; every offer and re-offer writes a fresh
  `offered_at` (`B03-L2-09a`, used by the `TASK-080` escalation job);
  notifications only to active members who still see the project, never the
  actor (≤ 40 recipients, ≤ 20 linked tasks). Assigned comments (`B03-L2-10`):
  `assign`, `acknowledge`, `resolve`, `reopen` write only `comment_assignment`
  and one `comment_assigned` inbox item; top-level threads carry `assignment`
  and `allowedActions`.
- Lane 1 (scope expansion): new guard conditions `handover_sender_eligible`
  (edit/offer/cancel: sending leader, or the creator in allowed statuses) and
  `comment_assignment_actor_eligible` (leader or assignee; the assigner only on
  resolve/reopen), ranked authority (`403`) before state (`422`), so sender and
  assignment authority are re-checked inside the guarded write. The guard file
  was merged three-way with `TASK-081`'s change (additive only).
- Review fixes: authority ranks before `comment_assignable`; lost visibility
  during an offer answers `404`; the creator cancel exception applies only to
  `draft`/`canceled`; only assign maps to `ALREADY_ASSIGNED`. Also fixed the
  `TASK-081` replay-test `health.computedAt` flake and the comment routing test
  (eight routes).
- Checks: `handover-api`, `comment-assignment`, `comment-api`, `inbox-api`,
  `perm`, `d1-mutation`, `project-api`, `jobs` integration, typecheck, lint,
  codemap `PASS`; probes 10/10 killed. `OBSERVABILITY.md` unchanged.

## 2026-12-22 — Wave 3.2 end gate; Tranche B1 promoted

- `ci-local` `PASS` on `489c3dd` (`TASK-080`, `TASK-081`, `TASK-082`);
  `delivery-ledger verify` `VERIFIED`, no active run. Batch 02 entries moved to
  `docs/archive/BUILD-LOG-2026-12-21-to-2026-12-22-batch-02b.md`.
- Tranche A (`TASK-076`–`082`) archived in `docs/archive/TASKS-2026-12-22-b.md`;
  Tranche B1 (`TASK-083`–`090`) promoted verbatim from the staged research
  file. Lane 1: the code/test review Lows of Waves 3.0–3.2 (`TASK-076`
  CHECK negatives, `TASK-079` lint wrapper and exact refusal codes, `TASK-080`
  JSDoc) become `REPAIR-B03-LOWS` (R2) in Wave 3.3 on disjoint paths, because
  `TASK-087` may not edit production code or lint rules; the lifecycle
  `deliverables_accepted` CHECK stays deferred to the next migration.

## 2026-12-22 — REPAIR-B03-LOWS Wave 3.0–3.2 review Lows (Wave 3.3)

- `RUN-20261222T150424Z-33c8043e` (R2, `AC-01`, `diff-risk` R2) `PASS`.
  `dotteam-guards/batch-select-alias` now looks through `as`/`satisfies`/`!`/
  `<T>` wrappers around the `batch([...])` argument and reads zero-expression
  template keys as string keys; every disallowed `blocker-api-allowed-actions`
  cell asserts its exact `403 FORBIDDEN` or `422 TRANSITION_REJECTED` reason
  (`BLOCKER_RESOLVED`, `PROJECT_CLOSED`), matching the `TASK-079` matrix;
  `coordination-schema` proves `project_baseline_milestone_weight_check`,
  `milestone_task_required_check` and `project_period_kpi_period_end_check`
  refuse invalid rows; jobs JSDoc says only handover escalation evaluates at
  `scheduledTime`. Closes the `TASK-076`, `TASK-079` and `TASK-080` review Lows
  (the lifecycle `deliverables_accepted` CHECK stays deferred).
- Checks: `guard-lint-rules` unit (81), `coordination-schema` (104),
  `blocker-api-allowed-actions` (32), `jobs` (40), typecheck, lint, codemap
  `PASS`; probes 7/7 killed (two would have passed the old `status !== 200`).

## 2026-12-22 — TASK-084 search, Team Workspace, Calendar and summaries (Wave 3.3)

- `RUN-20261222T152521Z-c8247ad4` (R3, `AC-14`) `PASS`; independent review
  `antigravity/gemini-4-neon` high `REQUEST_CHANGES` (2 Medium, 2 Low), all
  fixed, delta `APPROVE`.
- `GET /api/v1/search` (`instr()` over `normalizeName(q)`, never `LIKE`;
  posted updates only; closed hidden unless `includeClosed`; signed cursor bound
  to actor, query, role and teams), `team-workspaces` (`404` outside the
  reader's teams; workload only over visible projects, `capacity: "unknown"`),
  `calendar` (WIB, `<= 93` days, `500` cap with `truncated`), `weekly-summary`
  and `checkins/missing` (`Staff` `403`, non-performance disclaimer). Every
  row and count is scoped by `project-visibility-sql.ts` in SQL; scoped reads
  fail closed above D1's 100 bound parameters (runbook `scoped-reads`).
- Lane 2 (`B03-L2-12a`/`01a`, Dotflow record): `includeClosed=false` hides all
  records of closed projects plus canceled tasks/handovers; `teamId` filters
  and Team Workspace need real team membership for non-owners.
- Review fixes: stale freshness uses the latest of posted update, activation
  and creation (matches project health); the current week counts up to
  `computedAt` inclusive; the missing check-ins team list is one correlated
  subquery; doc wording.
- Checks: `search-api` (16), `coordination-api` (19), `perm`, `api-envelope`,
  `routing`, typecheck, lint, codemap `PASS`; probes 13/13 killed.

## 2026-12-22 — TASK-083 task dependencies and reopen invalidation (Wave 3.3)

- `RUN-20261222T153945Z-902aa089` (R3, `AC-03`) `PASS`; independent review
  `antigravity/gemini-4-neon` high `REQUEST_CHANGES` (1 High, 2 Low), all
  fixed, delta `APPROVE`. Scope expansion (Lane 1): additive guard conditions
  in `guarded-root-conditions.ts` (+163/−0, no reordering).
- Finish-to-start dependencies are leader-only, same-project and cycle-free
  (recursive reachability in JS and in SQL `task_dependency_acyclic`; a
  concurrent opposite link is `409`). `Start` with an incomplete predecessor
  needs a leader override reason (`task_predecessors_complete` in SQL;
  `dependency_override` activity; the reason is part of the idempotency digest).
- `Reopen` reads up to 20 transitive `done`/`in_review` successors (`> 20` is
  `422` before any write) and moves them, the target and every `verified`
  milestone linking one of them as required back in ONE guarded composite
  (`<= 42` steps); `task_reopen_successors_covered` and
  `task_reopen_milestones_covered` make a successor completed or a milestone
  verified after the read `409` with nothing written.
- Lane 2 `B03-L2-06a`: a `canceled` predecessor counts as complete; reopen
  resets a verified milestone only through a `required = 1` link (matches
  `milestone_tasks_done`).
- Checks: `task-dependency` (28), `task-flow` (121), `task-api` (77),
  `milestone-api` (10), `d1-mutation` (431), `blocker-api`, `perm`, typecheck,
  lint, codemap `PASS`; probes per guard condition and the digest fix killed.

## 2026-12-22 — TASK-086 coordination UI kit (Wave 3.4)

- `RUN-20261222T163205Z-9241cb78` (R2, `AC-17`) `PASS`.
- `src/components/coordination/`: `ProjectHealthBadge` (dot + words + reason;
  an override shows `Manual override by <Role> (computed: <Base>)` and its WIB
  expiry), `ProjectProgressDisplay` (finite weighted bar + `Baseline vN`;
  `Unknown` without a bar for no baseline or a zero denominator; retainer KPI
  table with `Unknown`, never `0`, and no `%` bar), `HandoverStatusBadge`,
  `CustodyBadge`, `MilestoneRow`, `AssignedCommentBar` (actions only from
  `allowedActions`), `WorkloadDisclaimer`. Kit `CommentThread` gains
  `renderThreadFooter(thread)` under top-level comments only; output without it
  is byte-identical.
- Carries: the assign/reopen dialogs are built by `TASK-091`/`093` (move into
  the kit if both need them); no handover escalation badge yet (`TASK-090`/`093`).
- Checks: `coordination-kit-unit`, `execution-kit-comment-thread-unit`,
  typecheck, lint, `project-check` `PASS`; 14 probes killed.

## 2026-12-22 — TASK-085 synthetic seed v3 (Wave 3.4)

- `RUN-20261222T171221Z-c9de7323` (R3, `AC-05`) `PASS`; independent review
  `antigravity/gemini-4-neon` high `REQUEST_CHANGES` (1 Medium doc, 2 Low),
  fixed, delta `APPROVE` twice (second for the e2e spec below).
- Seed adds the `Design` team (`ctoDesign`, `staffDesign`) and 7 coordination
  projects written only through the guarded Batch 01–03 commands: baselines
  `v1` 20/30/50 (`50%`) and a `v2` revision (`40%`), strategic
  `requiresOwnerApproval`, `on_hold`, retainer KPIs with `Unknown`, On track /
  At risk / Off track plus a 7-day CTO override, dependencies, handovers
  (offered, changes requested, acknowledged, one > 24 WIB working hours),
  assigned comments, a missing check-in. `Design Intake Backlog` is created
  last as the newest `draft`. A second run writes zero rows across all 44
  tables; Ops Staff sees no Delivery/Design record.
- e2e: owner Active/On hold expectations updated for seed v3; a pre-existing
  `TASK-077` miss (five project tabs) fixed in `project-overview-screen.spec.ts`.
  Lesson: wave end gates now include the full e2e suite (`project-check` does
  not run e2e). `prepare-state.mjs` takes ~90 s (was ~75 s) of the 180 s
  Playwright server budget.
- Checks: `seed` (37), `seed-unit` (34), `milestone-api`, `search-api`,
  typecheck, lint, codemap, `e2e-all` (168) `PASS`; 4 probes killed.

## 2026-12-22 — TASK-087 cross-team isolation and negative RBAC suite (Wave 3.4)

- First run `RUN-20261222T170239Z-272deb6b` closed `BLOCKED`: review
  `antigravity/gemini-4-neon` high `REQUEST_CHANGES` (3 High, 2 Medium, 1 Low
  coverage gaps; no production leak). Rework run
  `RUN-20261222T181454Z-07cbe5b9` (R3, `AC-01`) `PASS`, delta `APPROVE`.
- Tests only: a 94-route catalogue checked against `worker/index.ts` (`?raw`)
  and every sub-app, so an unclassified route fails; hidden ≡ absent on every
  id route (full error envelope); scoped collection reads with owner controls;
  Director/CTO/Staff `403` incl. `/api/auth` identity endpoints, leader task
  transitions and create fields; real owner suspend/remove → `401`; team
  removal hides reads, cursors, My Work and today's check-in on the next
  request; `worker.scheduled()` records `skipped_unauthorized`.
- Checks: `cross-team-isolation` (47, order-independent, 2 shuffled orders),
  `perm` (58), `jobs` (40) `PASS`; 11 probes (single-layer override probe
  survives on the SQL backstop). Non-blocking: unused
  `removeIsolationMembership` helper, drop on next touch.

## 2026-12-22 — TASK-090 project Handovers and Search screens (Wave 3.5)

- `RUN-20261222T202303Z-b0b6d16f` (R2, `AC-04`) `PASS`.
- `/app/projects/$projectId/handovers`: list and `?handover=` drawer with
  `HandoverStatusBadge`, `CustodyBadge` (sender until Acknowledge), a
  feature-local escalation badge while `offered`, actions only from
  `allowedActions`, required reason for Request changes, one Idempotency-Key
  per dialog and `409` reload. `/app/search`: six entity tabs with
  server-scoped counts, team/project filters, `Include closed` off by default,
  cursor paging, deep links; state in the URL.
- Shared specs: `shell-navigation.spec.ts` checks each Batch 03 route through a
  ready check once its screen lands (placeholder otherwise); `app-boot.spec.ts`
  marks Handovers and Search as screens.
- Checks: both e2e specs (9), both UI gates, `project-check`, full e2e `PASS`;
  5 probes killed; 30 evidence PNGs in `docs/evidence/task-090/`.

## 2026-12-22 — TASK-089 project Timeline screen (Wave 3.5)

- `RUN-20261222T211243Z-a784c6c5` (R2, `UI-08`) `PASS`.
- `/app/projects/$projectId/timeline`: progress, next milestone, accountable
  owner and WIB timestamp; stage map (vertical at 390 px, clamped horizontal
  bars from `lg`) and milestone list share one order and selection; read-only
  baseline history (`v1`, `v2`+), leader create/revise with required reason and
  the `requiresOwnerApproval` refusal; milestone verify with inline `422`
  unfinished required tasks; task linking; dependencies with inline cycle
  refusal; retainer KPI table with `Unknown` (never `0`) and no `%` bar; Staff
  read-only; one Idempotency-Key per dialog with `409` reload.
- Lane 1: timeline dialogs hide the kit's 16 px corner close (Cancel/Escape
  remain) and use 24 px checkboxes to meet the touch-target floor;
  `src/components/ui/**` unchanged.
- Checks: timeline e2e (8), UI gate (42 snapshots), `project-check`, full e2e
  `PASS`; 5 probes killed; 28 evidence PNGs in `docs/evidence/task-089/`.

## 2026-12-22 — TASK-088 Team Workspace and Calendar screens (Wave 3.5)

- `RUN-20261222T214044Z-fde24a0c` (R2, `UI-07`) `PASS`.
- `/app/teams` (the reader's visible teams with member and open-project
  counts) and `/app/teams/$teamId` (Projects, Open handovers with custody and
  escalation, Members and workload in API name order with `Capacity: Unknown`,
  Latest updates; a hidden or unknown team renders the neutral not-found
  without a header title). `/app/calendar`: read-only WIB month/week grid from
  768 px and a dated agenda below, team/project filters in the URL, task and
  milestone deep links; WIB today holds in a Los Angeles browser.
- Shared specs: `shell-navigation.spec.ts` Batch 03 entries take an optional
  header title (`expectBatch03Title`); `app-boot.spec.ts` marks Teams, the team
  not-found and Calendar as screens.
- First full e2e run failed: the escalated-handover mock stamped only the first
  row while `TASK-090`'s spec had escalated a seeded offer. The mock now pins
  the other rows unescalated (order-independent).
- Checks: both e2e specs (9), both UI gates, `project-check`, full e2e `PASS`;
  7 probes killed; 24 evidence PNGs in `docs/evidence/task-088/`.

## 2026-12-22 — Wave 3.5 end gate; Tranche B2 promoted

- `ci-local` `PASS` on `7b4d471` (`TASK-090`, `TASK-089`, `TASK-088`); full
  Playwright e2e `PASS` on the same tree (`TASK-088` run); `delivery-ledger
  verify` `VERIFIED`, `ai-policy-lint`, codemap and link checks pass.
- Tranche B1 (`TASK-083`–`090`, `REPAIR-B03-LOWS`) archived in
  `docs/archive/TASKS-2026-12-22-c.md`; Tranche B2 (`TASK-091`–`095`) promoted
  verbatim from the staged research file.
- Lane 1 for Wave 3.6: specs that write create their own projects through the
  API (seed state stays stable for the full suite), and every Wave 3.6 task
  records the full e2e suite. The handover escalation badge exists
  feature-locally in `TASK-088` and `TASK-090`; `TASK-093` imports `TASK-090`'s.

## 2026-12-23 — TASK-091 Task Detail upgrade (Wave 3.6)

- `RUN-20261223T004714Z-0ba5090a` (R2, `UI-06`) `PASS`; the first worker
  session hit the 30-minute subagent default and a finisher completed it.
- `blockerRights` deleted: Raise follows `task.allowedActions.raiseBlocker`,
  row actions follow `blocker.allowedActions`. Dependencies section
  (predecessors/successors, leader add/remove, inline cycle `422`, leader Start
  override reason; Staff read-only with the waiting reason), Reopen impact
  notice, Milestone chip, assigned comments through `renderThreadFooter` with
  feature-local dialogs. Page and sheet grouped into five blocks (sheet: 7
  sections, was 10), framed over the Tasks list.
- Lane 1: dialogs hide the kit's 16 px corner close and the checklist checkbox
  is 24 px below `md` (touch-target floor); the reopen notice is derived in the
  browser (`// lazy:` upgrade = a reopen preview read in the API; the server
  still decides).
- Checks: unit (23), task-detail and task-collab e2e (17), both UI gates (zero
  `section-count`), `project-check`, full e2e `PASS`; 9 probes killed; 22
  evidence PNGs in `docs/evidence/task-091/`.

## 2026-12-23 — TASK-092 Overview, Directory and Project Overview upgrades (Wave 3.6)

- `RUN-20261223T022108Z-20f4cfbf` (declared R2, effective R3, `UI-03`) `PASS`.
  Independent review `antigravity/gemini-4-neon` high: `REQUEST_CHANGES`
  (Medium: the teams dialog kept stale picks after a `409` reload and rendered
  locked teams from `selected`; Low: "Reloaded" shown when the reload failed),
  fixed; delta `REQUEST_CHANGES` (Low: TanStack `refetch()` resolves stale
  `data` on error), fixed; delta `APPROVE`; a post-approval test-only delta
  `APPROVE` (`pi-reviewer-6811dd2e`). One reviewer-prescribed test line landed
  after it (`loadAllMembers` before a Settings-link row assertion).
- `UI-01` Overview: Pending handovers composed in the browser from the
  authorized team-workspace reads (`useQueries`, own loading, error and Retry,
  `at least N` on truncation or partial failure, never blocking the counts;
  `// lazy:` upgrade = a portfolio handover field on the summary API if
  `TASK-094` measures First Useful View above 3 s). `UI-02` Directory columns
  per Lane 2 (Name, Lifecycle, Health, Accountable owner, Teams, Next
  milestone, Target date; `Updated` in the peek). `UI-03` Project Overview:
  lifecycle, participating teams and health override dialogs on one
  `useOverviewWrite` (one Idempotency-Key per dialog session, `409` reload
  rotates it, a failed refetch reports "not saved"), `stillAllowed` guards
  when the server withdraws an action.
- Latent full-suite flakes surfaced by the added fixtures, fixed test-only and
  scope-expanded: Members paging (`loadAllMembers`), `app-boot` API settle
  needs a 300 ms quiet window (complete-list readers chain cursor pages),
  `session-boundary` leaves the app (`about:blank`) before clearing cookies.
- Checks: three focused e2e suites, three UI gates, `project-check`, full e2e
  `PASS`; 41 evidence PNGs in `docs/evidence/task-092/`. `ARCHITECTURE.md` and
  `OBSERVABILITY.md` unchanged (client-only; no API, threat or probe change).

## 2026-12-23 — TASK-093 Updates roll-up and Inbox Batch 03 items (Wave 3.6)

- `RUN-20261223T055038Z-388542b2` (R2, `UI-04`) `PASS`; the worker session hit
  the workflow cap after its checks, and `p1` integrated it and wrote
  `CODEMAP.md`. Independent review (not required at R2, run because the Inbox
  read changed) `antigravity/gemini-4-neon` high `APPROVE` with three Lows,
  all taken: "Latest workday" disabled once no later workday exists (with an
  e2e step), an integration step proving a recipient who loses project access
  no longer sees the handover title, and `CODEMAP.md` wording.
- `/app/updates` has Project updates and Weekly summary tabs (`?tab=summary`;
  unknown values fall back). Weekly summary: WIB week picker, server counts
  with `computedAt`, never an invented `0`; leader-only Missing check-ins with
  a WIB workday picker and the coordination-check copy, absent for Staff (no
  request). Updates carry assigned comments through `renderThreadFooter`
  (feature-local dialogs) and link to Handovers. The Inbox renders the Batch 03
  handover, escalation and assigned-comment kinds with live titles, the
  escalation badge, derived `resolved` and deep links.
- Lane 1 (approved out-of-path): inbox items carry
  `handover: { id, title, escalatedAt } | null`, read from the existing
  handover join under the unchanged visibility `WHERE` (`null` for other kinds
  by the `0006` CHECK); `routes/app.updates.tsx` validates `tab`.
- `project-check` first failed on the `ROLE_LABELS` guard: comments wrote role
  names in backticks. Plain words fixed it; the guard is unchanged.
- Checks: both focused e2e suites, both UI gates, `inbox-api-tests` (44),
  `project-check`, full e2e `PASS` (re-run once for an unrelated `TASK-092`
  dialog-box timing flake, repaired separately); 5 probes killed; 62 evidence
  PNGs in `docs/evidence/task-093/`. `ARCHITECTURE.md` and `OBSERVABILITY.md`
  unchanged (no new endpoint, threat or probe; the projection reuses the
  authorized read).

## 2026-12-23 — REPAIR-W36-DIALOG-BOX (Wave 3.6)

- `RUN-20261223T073608Z-36c5043b` (R1, `UI-03`) `PASS`. The `TASK-093` full
  e2e run caught the `TASK-092` health override dialog at sub-pixel values
  (`-0.0047`, `844.00003`) when its box was read once right after
  `setViewportSize(390)`. Both full-screen dialog checks in
  `project-overview-screen.spec.ts` now poll until the box settles; the
  expected `[0, 0, 390, 844]` is unchanged. Checks: `project-overview-e2e`,
  `project-check` `PASS`.

## 2026-12-23 — Wave 3.6 end gate

- `ci-local` `PASS` on `1c9118b` (`TASK-091`, `TASK-092`, `TASK-093`,
  `REPAIR-W36-DIALOG-BOX`); full Playwright e2e 210/210, `project-check`,
  `delivery-ledger verify` `VERIFIED`, `ai-policy-lint`, codemap, link and
  contrast checks pass on the same clean tree.
- Lessons: every edit, comment-only included, makes the run's recorded checks
  stale, so take review Lows before recording; full-suite runs surfaced
  latent ordering and timing flakes once more fixture rows existed (Members
  paging, chained cursor pages in `app-boot`, a 390 px dialog box read once
  after a resize), each fixed test-only without weakening an assertion.

## 2026-12-23 — TASK-094 local validation envelope benchmark (Wave 3.7)

- `RUN-20261223T085117Z-ae3aae46` (R2, `AC-19`) `PASS`.
  `apps/web/scripts/benchmark-envelope.mjs` builds the app, migrates a
  temporary persist dir (deleted afterwards), writes the deterministic
  `docs/spec/12` envelope (seed `20261223`; 10,000 tasks, 45,000 comments and
  5,000 updates, 5,000 files; counts and `PRAGMA foreign_key_check` verified),
  and runs 20 real-session loops for 180 s through `wrangler dev --local`.
- Results (worker run committed as evidence / recorded run): API p95 read
  183 / 172 ms, mutation 172 / 166 ms, worst cold First Useful View 644 /
  667 ms, `scheduled()` 144 ms, suspension and team removal refused on the
  next request under load. Search and health p95 at most 221 ms, so
  `DEC-032` (6) holds without an ADR, and the `TASK-092` Pending handovers
  ceiling (3 s) is not reached.
- Lane 1: the benchmark exits non-zero on a budget miss, a new full scan or a
  leftover persist dir (it always exited 0); the recorded run writes its report
  outside the tree because a check may not change tracked files.
- Carries (inside budget at envelope volume; re-measure at the Batch 08
  envelope): full scans in `search.*` (scoped readers could seek by
  `project_id`), `team-workspace.detail` (`handover` sending/receiving team),
  `weekly-summary` (week range columns) and `checkins.today`
  (`task_activity.created_at`). They are pinned in
  `ENVELOPE_BASELINE_FULL_SCANS`; `envelope-smoke` fails on any new full scan
  and on a stale baseline entry. Probes (count corruption, dropped index) both
  failed the smoke test and were restored by hash.
- Checks: `envelope-smoke-tests` (5), `envelope-benchmark`, `project-check`,
  `codemap-check` `PASS`.

## 2026-12-23 — REPAIR-TASK-ASSIGNEE-OVERFLOW (Wave 3.8)

- `RUN-20261223T103956Z-55705c1c` `PASS` (declared R1, contract R2 for the
  `diff-risk` `src/` floor; ledger effective R1). Found by the `TASK-095`
  `coordination-loop` exit scenario, whose fresh personas have 25-character
  names: Task Detail at 390 px overflowed by 30–33 px because the `inline-flex`
  `task-assignee` label had no width cap and its `truncate` span never
  truncated. `TaskAssigneeLabel` now defaults to `max-w-full`; the list, card and
  row callers already passed it. Fixed in the product instead of shortening the
  scenario's names (`TASK-095` Escalation Conditions).
- Checks: `task-detail-screen-e2e`, `project-tasks-screen-e2e`,
  `my-work-screen-e2e`, `project-check` `PASS`.

## 2026-12-23 — TASK-095 attempt 1 rejected by the visual verdict; REPAIR-B03-VISUAL queued

- Gate pre-pass on `1e2745e` (`RUN-20261223T113702Z-61008e4d`, closed `FAIL`
  with no check recorded): `coordination-loop` 10/10 (four more unmutated runs
  and six caught mutation probes in the worker worktree), Playwright 220/220, UI
  gate 611/611. 290 fresh PNGs (13 Batch 03 groups at 390 and 1366 px) went to
  four `antigravity/gemini-4-neon` `high` reviewers (three relaunched once after
  a harness crash at start, before any review): 271 accepted; `coordination-loop`
  34/34, `project-updates`, `inbox`, `search-screen`, `project-handovers`,
  `task-detail`, `team-workspace`, `project-directory`, `task-collab` all
  accepted.
- Rejected 19, four defects confirmed in source: the Participating teams dialog
  scrolls as one block, so with 14+ teams its footer and refusal errors sit
  off-screen (3); Period KPIs render the desktop table at 390 px, clipping the
  period and hiding Target/Actual/Source (1); Calendar week cards let
  `Milestone · Verified` cross the card border at 1366 px (1); the task row's
  10rem due column is narrower than `Due today · <date>` with its icon, which
  crosses the Overview `My next work` card at 1366 px (14). The UI gate checks
  page overflow, not an element crossing its card.
- Not weakened (`TASK-095` escalation): `REPAIR-B03-VISUAL` fixes the four;
  the attempt 1 spec, fixture, documentation and PNGs wait outside the tree.

## 2026-12-23 — REPAIR-B03-VISUAL Batch 03 visual-gate fixes (Wave 3.8)

- `RUN-20261223T140207Z-b9e7da0a` (R2, worker `a02423ec`) `PASS`, after the
  `TASK-095` attempt 1 verdict. The Participating teams dialog scrolls its team
  list in a bounded body with the field and write errors and the
  `Cancel`/`Save teams` footer pinned below it (`OverviewDialog` opt-in
  `pinnedFooter`; the other dialogs unchanged); Period KPIs render as a stacked
  list below 768 px and the table from 768 px; calendar week cards wrap the kind
  and status inside the card with no line starting with a separator; the
  `TaskRow` due column is 12.5rem from `xl`.
- Each fix has an e2e assertion that fails when the fix is reverted
  (hash-checked probes: footer never in view, KPI list missing, 7 calendar
  parts outside the card, 5 due labels outside the row); the due-label check
  measures the painted label with a DOM `Range`, because the element box is
  clamped to its grid track. The teams-dialog test mocks 14 extra synthetic
  teams in the owner's team list (never saved). The worker re-rendered the 19
  rejected screens and found each defect gone.
- Carry: between `md` and `xl` (768–1279 px, outside the gate widths) the due
  column stays 10rem, so a `Due today · <date>` chip can still cross it;
  widening there squeezes the title and wrapping breaks the `TASK-077`
  unwrapped-chip rule. Revisit with the Batch 04 kit work.
- Checks: `project-overview-screen-e2e`, `project-timeline-screen-e2e`,
  `calendar-screen-e2e`, `workspace-overview-screen-e2e`, `my-work-screen-e2e`,
  `project-tasks-screen-e2e`, `project-check` `PASS`.

## 2026-12-23 — TASK-095 attempt 2 rejected four Timeline dialog screens; REPAIR-B03-TIMELINE-DIALOG queued

- Gate pre-pass on `5eb5b53` (`RUN-20261223T142255Z-4ef8f41c`, closed `FAIL`
  with no check recorded): Playwright 220/220; UI gate 1 FAIL,
  `session/app-signed-in-1366` target-size. Cause: `snapshotAtGateWidths`
  cloned the page before the `/app` shell swapped tier after the resize, so the
  1366 px snapshot carried the 390 px bottom tab bar (its fixed `Home` tab over
  a task title). A test-harness race, not a product defect; the fix (wait until
  the rendered tier matches the width) passed 28 specs and the `session` gate
  and moves into the repair.
- Visual verdict (four `antigravity/gemini-4-neon` `high` sets on fresh
  renders): 286/290. Every attempt 1 reject is confirmed gone (teams dialog,
  Period KPIs, calendar week card, 14 due labels); sets B, C and D accepted in
  full. Rejected 4: the Timeline baseline create and revise dialogs at 1366 and
  390 px scroll their whole content, so the footer, preview and refusal errors
  sit off-screen with no close control. Attempt 1 had accepted these; the
  stricter reading is consistent with the teams-dialog fix and is kept.
- `REPAIR-B03-TIMELINE-DIALOG` pins the footer in the shared `TimelineDialog`
  forms and carries the snapshot fix; attempt 3 follows.

## 2026-12-23 — REPAIR-B03-TIMELINE-DIALOG Timeline dialog pinned footer (Wave 3.8)

- `RUN-20261223T165705Z-757dfa11` (declared R2, effective R3, worker
  `58f1037e`) `PASS`. `TimelineDialog` no longer scrolls as a whole: the
  baseline create and revise forms, linked tasks, verify milestone, period KPI
  and the dependency add and remove forms scroll a bounded body, with the
  progress preview, form errors and footer pinned below it. Approved behaviour
  change: a local baseline refusal (`Add or exclude at least one milestone.`)
  clears once the milestones change; server refusals and `WriteErrorAlert`
  never clear on edit, and submit validation is unchanged. After a local
  refusal, `focusFirstInvalid` focuses the first refused field, which may sit
  below the body's fold. `snapshotAtGateWidths` waits until the `/app` shell
  tier matches the width before cloning (attempt 2 pre-pass race).
- `diff-risk` raised the floor to R3 by path name (`session-snapshots.ts`
  counts as authentication); the change touches no auth logic. Independent
  review `antigravity/gemini-4-neon` `high`: `APPROVE_WITH_EDITS`. `p1`
  applied all three findings: dependency forms were missed by the frame change
  and would lose their scroll on short viewports (Medium); focus the first
  refused field (Low); more coverage (Low).
- Revert probes fail as expected: the worker's three (23–49 errors each) and
  `p1`'s three (revise `Name` and KPI `KPI name` not focused; the dependency
  body never scrolls at 360 px height).
- Checks: `project-timeline-screen-e2e`, `session-boundary-e2e`,
  `session-auth-pages-e2e`, `task-detail-screen-e2e`,
  `ui-gate-project-timeline`, `ui-gate-session`, `project-check` `PASS`.

## 2026-12-23 — TASK-095 Batch 03 gate PASS (attempt 3)

- `RUN-20261223T173748Z-e3da18f2` (R2) `PASS` on `0bfb444`, after attempts 1
  and 2 closed `FAIL` on the visual verdict. `coordination-loop` exit scenario
  (10 steps on its own two-team project: activation, baseline `v1` 50 % →
  `v2` 40 % with owner approval, reopen invalidation, health override,
  handover escalation and acknowledgment, assigned comment, weekly summary,
  Ops Staff isolation, revoked-recipient dispatch, orphan cleanup) 10/10.
- Checks: `coordination-loop-e2e`, `integration-all`, `project-check`,
  `codemap-check`, `ci-local` (clean clone of `0bfb444`), `e2e-all` (220),
  `ui-gate-all` (611 snapshots, 0 FAIL), `md-links`, `ledger-verify` `PASS`.
- Cross-family visual verdict (four `antigravity/gemini-4-neon` `high` sets,
  290 fresh PNGs at 390 and 1366 px): 290/290 `ACCEPT`; every attempt 1 and 2
  reject confirmed gone. Low/Info notes and carries are in
  `docs/evidence/batch-03/summary.md`; 34 exit-scenario PNGs committed, the
  full render set stays reproducible outside git.
