# Batch 03 tranche B task contracts (staged)

Staged by `p1` on 2026-12-22 under `DEC-031` (6): these contracts (`TASK-083`–`095`,
Waves 3.3–3.8) move verbatim into [`TASKS.md`](../../TASKS.md) in two steps — Tranche B1
(`TASK-083`–`090`) after Tranche A (`TASK-076`–`082`) is archived, Tranche B2
(`TASK-091`–`095`) after Tranche B1 is archived — so `TASKS.md` stays under 50,000 bytes.
They were drafted with Tranche A, cold-reviewed by an independent cross-family reviewer
(`antigravity/gemini-4-neon`, `high`: `REQUEST_CHANGES` with 20 findings, all resolved;
delta recheck `APPROVE_WITH_EDITS`, edits applied by `p1`) and are not executable until
they reach `TASKS.md`. The Batch 03 lane decisions, carries and spec 12 mapping below are
the full record summarized in `docs/spec/09`.

## Decisions (`DEC-031` (10))

| ID | Lane | Decision | One-line rationale |
|---|---|---|---|
| `B03-L1-01` | Lane 1 | Exclude Batch 04 `UI-09` shell and thin read-only CLI/MCP from Batch 03 (`UI-09` → Batch 04; CLI/MCP → Batch 05). | `DEC-032` (9) pins PAT, MCP SDK `2026-07-28`, and OpenAPI 3.1 at Batch 05, and `docs/spec/12` defers CLI/MCP to Batch 05. |
| `B03-L1-02` | Lane 1 | Consolidate all SQL copies of the `TASK-050` visibility predicate (`project-visibility.ts`, `guarded-root-conditions.ts`, `file-read-scope.ts`, `inbox-read-state.ts`) into `apps/web/src/lib/permissions/project-visibility-sql.ts` before search or coordination queries. | Eliminates security drift across four+ SQL copies while keeping single-statement D1 authorization parity (`TASK-050` carry). |
| `B03-L1-03` | Lane 1 | Migration `0006` creates coordination tables in `coordination-schema.ts`, adds columns on `project` (`update_cadence_days` default `7`, `on_hold_review_date` with an inline `CHECK(date("on_hold_review_date") IS "on_hold_review_date")`) and `project_update` (`summary_normalized`, not indexed) through hand-written `ALTER TABLE ... ADD COLUMN`, and rebuilds only the unreferenced leaf tables `notification` (`handover_id`, 5 new kinds, nullable `actor_user_id` only for `handover_escalated`, index `(recipient_user_id, created_at, id)`) and `task_activity` (4 dependency kinds). The same task keeps `typecheck` green: the shared inbox and task-activity contracts, `inbox-read.ts` (left join on a null actor) and the two exhaustive UI label maps learn the new kinds. | Zero parent-table rebuilds on D1; every `0000`–`0005` row is kept; the kind-parity assertion in `inbox-read.ts` and exhaustive `Record` label maps fail `typecheck` unless the contracts move with the schema. |
| `B03-L1-04` | Lane 1 | Run the local outbox dispatcher and maintenance jobs via Worker `scheduled(controller, env, ctx)` (exported in `worker/index.ts`, body in `worker/scheduled.ts`; no `triggers.crons` edit to `wrangler.jsonc`) plus `owner`-only `GET /api/v1/jobs` and `POST /api/v1/jobs/:jobName/run` (batch `<= 50`, max `5` attempts, idempotent `outbox_dispatch_receipt`). | 100% local (`DEC-030`, zero Cron/Queues provisioning); callable via `createScheduledController()` in `workerd` and deterministically triggerable in E2E. |
| `B03-L1-05` | Lane 1 | Global search (`GET /api/v1/search`) matches `instr(<normalized column>, ?) > 0` on `project.name_normalized`, `task.title_normalized`, `milestone.name_normalized`, `handover.title_normalized` and posted `project_update.summary_normalized` (drafts stay private), with a `normalizeName()`d `2..120` character query, a signed scope-bound cursor and the single visibility predicate; scope indexes lead with `project_id` (`task (project_id, status)`, `project_update (project_id, status, posted_at)`, `milestone (project_id, status, target_date)`, `handover (project_id, status, offered_at)`), never a B-tree on a text column — no FTS5, no `LIKE`. | Same pattern as `project-read.ts` and `task-read.ts`: no wildcard escaping and no D1 50-byte `LIKE`/`GLOB` pattern limit; substring search cannot use a text index (`task-api-search-budget.test.ts`); follows `DEC-032` (6) and `DEC-017`; ADR only if local p95 exceeds `750 ms`. |
| `B03-L1-06` | Lane 1 | `TASK-078` pre-mounts five empty Batch 03 Worker sub-apps behind `/api/v1`: `projectPlanApi` (`worker/project-plan.ts`: every new `/projects/:projectId/...` lifecycle, teams, baselines, milestones, period-KPI and health route of `TASK-081`), `handoversApi`, `searchApi`, `coordinationApi` and `jobsApi`; wires `scheduled()` to `worker/scheduled.ts`; owns `packages/shared/src/index.ts`. New collection paths never sit one segment below an existing `/:id` route (weekly summary is `GET /api/v1/weekly-summary`, not `/updates/weekly-summary`, which `updatesApi`'s `GET /updates/:updateId` would capture). | Keeps Wave 3.2/3.3 API tasks disjoint (`A5`/`A6`) with no `worker/index.ts` edit after `TASK-078`; routing is independent of mount order. |
| `B03-L1-07` | Lane 1 | Place `AssignedCommentBar` in `apps/web/src/components/coordination/` and give the kit `CommentThread` (`components/execution/comment-thread.tsx`) an optional `renderThreadFooter(thread)` slot, both in `TASK-086`. | Keeps Wave 3.6 UI tasks (`TASK-091` task-detail and `TASK-093` updates/inbox) disjoint (`A6`): each passes the bar through the slot without editing the shared thread. |
| `B03-L1-08` | Lane 1 | Switch `update-suggestions.ts` `task_activity` tie-break to SQLite `rowid` matching `checkin-read.ts` and `task-read.ts`. | Closes the mandatory `REPAIR-ACTIVITY-ORDER` carry consistently without schema churn. |
| `B03-L1-09` | Lane 1 | Measure the `docs/spec/12` synthetic validation envelope locally (`TASK-094`) with `apps/web/scripts/benchmark-envelope.mjs` against an isolated local D1 persist dir and record p95 timings + `EXPLAIN QUERY PLAN` in `docs/evidence/batch-03/validation-envelope.md`. | Satisfies `DEC-032` (8) locally without slowing regular `pnpm test` runs. |
| `B03-L1-10` | Lane 1 | Add a static ESLint rule (`TASK-079`) that flags two literal `.select({ ... })` properties reading the same column name (for example `t1.id` and `t2.id`) inside an inline `db.batch([ ... ])` unless one is aliased through ``sql`...`.as("...")``; spread or imported column maps are out of reach and stay covered by integration tests. `personSchema` (`contracts/updates.ts`) rejects empty trimmed names. | Closes the `TASK-064`/`TASK-065` Info carries for the literal pattern that caused them, without claiming more than an AST rule can see. |
| `B03-L2-01` | Lane 2 | Team Workspace (`UI-07`, `/api/v1/team-workspaces` and `/:teamId`): `owner` sees all teams; others see only their own teams (`404` on other `teamId`, leaving `GET /api/v1/teams` unchanged). Member workload aggregates strictly over viewer-visible projects, stating `"Capacity: Unknown"` and non-hours/non-performance basis. | Dotflow: blocks private-project leakage via dual-team member counts (`AC-01`) and enforces `UI-07`/`AC-15` workload honesty. |
| `B03-L2-02` | Lane 2 | Project team sharing (`PUT /api/v1/projects/:projectId/teams`, full next list): `owner` adds or removes any team; a `Director`/`CTO` may add or remove only teams they belong to (every team in the symmetric difference of current and next lists is theirs, else `403`), so teams they do not belong to stay untouched; refused `422` on `completed`/`canceled` projects, an empty list, or a next list that leaves a non-`owner` accountable owner outside every participating team. | Dotflow: matches `DEC-020` (leaders share only with their own teams) without letting one team's leader drop another team; enforced in SQL by `actor_in_teams` over the delta and the new `project_owner_in_teams`. |
| `B03-L2-03` | Lane 2 | Project lifecycle (`POST /api/v1/projects/:projectId/lifecycle`) via `transitionProjectLifecycle`: leader-only (`Staff` `403`); `Start` and `Resume` need an owner, a non-empty brief and `needs_owner = 0` (`422` while an offboarded owner awaits replacement, `DEC-022` (5)); `On hold` needs a reason and a non-past WIB review date; finite `Completed` derives `deliverables_accepted` from `>= 1` baseline milestone with every active milestone verified; retainer `Completed` needs an explicit leader `deliverablesAccepted: true` with a reason (no milestone gate); `Canceled` needs a reason. | Dotflow: activates real lifecycles honestly without fabricating deliverable acceptance or restarting an ownerless project. |
| `B03-L2-04` | Lane 2 | Immutable baselines: leaders create `v1` (`>= 1` positive-weight milestone); revisions `v2+` use `createBaselineRevision` with mandatory reason preserving all prior baseline rows. When `requiresOwnerApproval = true`, `v2+` revisions are `owner`-only (`Director`/`CTO` `403`). | Dotflow: enforces `DEC-020` strategic gate and `AC-05` historical immutability. |
| `B03-L2-05` | Lane 2 | Milestone verification (`active → verified`): leader-only (`Staff` `403`); refused `422` if any linked required non-canceled task is not `done` or has an open required blocker. Binary `verified_fraction` (`1`/`0`); `retainer` projects store period KPIs (`null` → `"Unknown"`) and hide `0–100%` bars. | Dotflow: keeps progress deterministic (`computeWeightedMilestonePct`, `DEC-024`, `AC-05`). |
| `B03-L2-06` | Lane 2 | Finish-to-start dependencies & reopen invalidation: leaders manage same-project cycle-free links (`422` on cycle, reusing `wouldCreateDependencyCycle`); `Start` with an incomplete predecessor returns `422 TRANSITION_REJECTED` (`DEPENDENCY_INCOMPLETE`) unless a leader sends `dependencyOverrideReason` (a `Staff` override is `403`). Reopening (`done → in_progress`) is one guarded composite that moves at most `20` transitive `done`/`in_review` successors to `in_progress` (evidence kept, `dependency_invalidated` activity, existing informational `task_reopened` to each successor's assignee except the actor) and moves each linked verified milestone `verified → active`; more than `20` successors is refused `422` before any write (`// lazy:` upgrade = chunked saga). | Dotflow: satisfies `AC-03` atomically within the guard's `MAX_COMPOSITE_STEPS = 50` and composite-wide `MAX_CHILD_STATEMENTS = 50`: `1 + 20` task steps plus `<= 21` milestone steps (one milestone per task) is `<= 42` steps and `<= 42` children. |
| `B03-L2-07` | Lane 2 | Deterministic WIB health (`GET .../health`): live `computeProjectHealth` (`DEC-022` thresholds) wrapped in `src/lib/health/` so a `draft` project with no milestones and no blockers is `Unknown` (the pure function returns `on_track` on empty input) and `completed`/`canceled` projects show no live health. `POST .../health/override` is leader-only (`Staff` `403`), needs a non-empty audited reason, expires after `7` days, is refused `422` on `completed`/`canceled` projects, and the UI always shows computed base health alongside override attribution. | Dotflow: enforces `DEC-022` (1)–(2) with an honest `Unknown` basis and zero silent staleness. |
| `B03-L2-08` | Lane 2 | Handover custody (`DEC-022`): any project member creates `draft` naming participating sender/receiver teams, deliverables, acceptance criteria, and pending items; custody stays with sender through `draft`, `offered`, and `changes_requested` (`CHECK` enforced). Only receiving-team `Director`/`CTO` in scope or `owner` may `Acknowledge` (transferring custody) or `Request changes` (reason required, sender keeps custody). `Offer` (from `draft` or `changes_requested`): sending-team `Director`/`CTO` or `owner`. `Close` (after `acknowledged`): receiving-team `Director`/`CTO` or `owner`. `Cancel` (before `acknowledged`): the creator while `draft`, or sending-team `Director`/`CTO` or `owner`. Every other caller who sees the project gets `403`; a hidden project or handover is `404`. | Dotflow: prevents unilateral custody dumping across teams (`DEC-020`, `DEC-022`, `AC-04`) and keeps each transition with the team that holds custody. |
| `B03-L2-09` | Lane 2 | Handover `24` working-hour WIB escalation: Mon–Fri `09:00–17:00 WIB` (`8` h/day, skipping weekends; `// lazy:` public-holiday upgrade later). Unacknowledged `offered` handovers `> 24` working hours trigger one `handover_escalated` leadership Inbox alert (receiving-team `Director`/`CTO` + `owner`) and stamp `escalated_at`. | Dotflow: deterministic, timezone-exact (`DEC-013`, `DEC-032` (4)), idempotent, zero external calendar dependency. |
| `B03-L2-10` | Lane 2 | Assigned comments (`B02-L2-14`): any member who sees the project assigns a top-level comment on a task or posted update to an eligible project member (`open → acknowledged → resolved ↔ open`; reopen needs a reason). `Acknowledge`: the assignee or a leader. `Resolve` and `Reopen`: the assignee, the assigner or a leader. Other members get `403`; a hidden project or comment is `404`; a reply, a comment on a draft update, or a `completed`/`canceled` project is `422`. Resolving never deletes the comment or changes task status; drives one `comment_assigned` action-required Inbox item. | Dotflow: closes the deferred `docs/spec/02` assigned-comment lifecycle on append-only threads with explicit transition authority. |
| `B03-L2-11` | Lane 2 | Weekly summary & Missing check-ins (`B02-L2-20`): Weekly summary aggregates Mon–Sun WIB visible records with `computedAt` and basis; Missing check-ins (`owner` all active non-owners, `Director`/`CTO` own teams, `Staff` `403`) lists non-submitted workday check-ins labeled `"Coordination check only — not an employee performance metric"`. | Dotflow: provides management visibility while enforcing `AC-15` anti-surveillance honesty. |
| `B03-L2-12` | Lane 2 | Global search excludes `completed`/`canceled` projects and `canceled` tasks/handovers by default with an explicit `Include closed` toggle (`includeClosed=true`); hidden `projectId`/`teamId` filters return zero items and zero counts. | Dotflow: matches `docs/spec/02` §Search and `AC-01`/`AC-14` non-enumerating isolation. |
| `B03-L2-13` | Lane 2 | Calendar (`/app/calendar`) is a read-only WIB month/week agenda derived directly from visible tasks' `due_date` and active/verified milestones' `target_date` (zero duplicate calendar table). | Dotflow: matches `docs/spec/02` single-source date derivation. |
| `B03-L2-14` | Lane 2 | Project tabs expand to five text tabs (`Overview`, `Tasks`, `Updates`, `Timeline`, `Handovers`); sidebar and mobile More add `Teams`, `Calendar`, and `Search` (plus header Search link; mobile keeps 5 fixed tabs); `/app/updates` gets `Project updates` and `Weekly summary` tabs. | Dotflow: keeps every page uncluttered (`<= 8` sections) and aligns with `docs/spec/04` without exposing disabled modules (`DEC-018`). |

### Escalations

None. Every Batch 03 rule fits within `docs/PRD.md`, `docs/spec/01`–`12`, and accepted `DEC-001`–`DEC-032`. If `TASK-094` finds scoped search exceeding the `750 ms` local p95 after indexing, `p1` escalates an ADR per `DEC-032` (6) rather than adopting FTS5 silently.

## Carries (Batch 01 & Batch 02 → Batch 03)

| Carry source | Item | Disposition | Owning task / rationale |
|---|---|---|---|
| Batch 01 (`TASK-050`) | Consolidate 3 SQL copies of project visibility predicate before adding a 4th | **Closed (mandatory)** | `TASK-078` (Wave 3.1, before search/coordination APIs) |
| Batch 01 (`ADR-0001`, `DEC-027`) | `24 h` orphan/failed R2 upload reservation cleanup job | **Closed** | `TASK-080` |
| Batch 01 (`AC-02`, `TASKS.md`) | Queued-work authorization rechecks after removal/suspension | **Closed** | `TASK-080`, `TASK-087` |
| Batch 02 (`TASK-073`) | Add `allowedActions` to blocker API & drop client `blockerRights` (`task-detail-model.ts`) | **Closed (mandatory)** | `TASK-079` (blocker `allowedActions`), `TASK-083` (task `allowedActions.raiseBlocker`, so a task with zero blockers still knows Raise), `TASK-091` (UI drop) |
| Batch 02 (`TASK-073`) | Advisory `section-count` (`> 8`) on wide task-detail sheet | **Closed** | `TASK-091` |
| Batch 02 (`TASK-073`) | `useAllProjectBlockers` follows every page (`// lazy:` ceiling) | **Kept deferred** | Revisit only if `TASK-094` or Batch 08 reports flag multi-page blocker volume |
| Batch 02 (`REPAIR-ACTIVITY-ORDER`) | `update-suggestions.ts` `rowid` tie-break parity | **Closed (mandatory)** | `TASK-079` |
| Batch 02 (`REPAIR-ACTIVITY-ORDER`) | Explicit activity sequence column; inbox/draft/invitation same-second `id` order | **Kept deferred** | SQLite integer `rowid` and `id` paging produce no wrong result |
| Batch 02 (`Visual verdict Lows`) | `Priority: Any` filter wrap (1366 px), My Work due-chip year wrap, lowercase `owner` in sidebar footer, tight `Action needed` tab padding (390 px) | **Closed (mandatory)** | `TASK-077` (`whitespace-nowrap` in kit `due-date.tsx`, which `TaskRow`/`TaskCard` render without a class hook; an `account-menu.tsx` display capitalization, `ROLE_LABELS` unchanged) |
| Batch 02 (`Visual verdict Lows`) | `task-detail/sheet` capture framing & top-of-page capture scroll | **Closed** | `TASK-091`, `TASK-095` |
| Batch 02 (`TASK-070`) | Rail `aria-describedby` duplicate & test; stale `markAll` banner; wide unread Action PNG + poll test | **Closed** | `TASK-077` |
| Batch 02 (`TASK-071`) | Check-in `refused()` re-renders form before refetch settles | **Closed** | `TASK-077` |
| Batch 02 (`TASK-068`/`069`) | Unit tests for `update-composer-logic.ts` and `task-detail-model.ts` | **Closed** | `TASK-077`, `TASK-091` |
| Batch 02 (`TASK-068`/`069`) | Shell-wide advisory warnings (`transition-all`, primary buttons, 200% zoom, 390 px warnings, 20 px checkbox) | **Kept deferred** | `transition-all` lives only in the shared primitives `components/ui/button.tsx` and `components/ui/sidebar.tsx` (every screen); it and the non-failing advisory WCAG/zoom items stay tracked for the Batch 09 hardening pass |
| Batch 02 (`TASK-064`/`065`) | `personSchema` empty name (`packages/shared/src/contracts/updates.ts` L242); `db.batch()` aliasing lint; optional `notification` index | **Closed** | `TASK-076` (index), `TASK-079` (schema + lint) |
| Batch 02 (`REPAIR-PROTO-FIELD-ERRORS`, `OBSERVABILITY.md`) | Assert `ok` in the proto field-error cases of the six `f3827a9` integration files; runbook misses the `worker/files.ts` L127 line `"file object size differs from its revision <requestId> <revisionId>"` (`OBSERVABILITY.md` L58 lists only the "has no object" line) | **Closed** | `TASK-079` (`p1` edit on `OBSERVABILITY.md`) |
| Batch 02 (`TASK-072`, `TASK-059`) | Board headings single muted dot; `TASK-059` scanner & hover Lows | **Kept deferred** | Intentional calm chrome (`DEC-009`) / Low-only notes without visual defects |
| Batch 01 (`TASKS.md`) | `TASK-052` `Synthetic Team` e2e rows; `TASK-032` `tw-animate-css` & `dist/.dev.vars`; `TASK-043` `viewport-fit=cover` | **Kept deferred** | E2E resets state; `dist/.dev.vars` is untracked preview; `viewport-fit=cover` waits for Batch 09 hardware PWA validation |

## Spec 12 deferral mapping (`docs/spec/12-acceptance-and-traceability.md`)

| Spec 12 ID | Deferred Batch 03 slice | Closing Batch 03 task(s) | Remaining deferred slice |
|---|---|---|---|
| `AC-01` (B00a L95, B01 L116, B02 L142) | Cross-team collaboration/isolation and discovery denial through search | `TASK-078`, `TASK-081`, `TASK-084`, `TASK-087`, `TASK-090`, `TASK-095` | Baseline exports → Batches 05–07 |
| `AC-02` (B00a L98, B02 L144) | Queued-work revocation rechecks via first D1 outbox dispatcher consumer | `TASK-076`, `TASK-080`, `TASK-087`, `TASK-095` | CLI/MCP → Batch 05; custody → Batch 07 |
| `AC-03` (B02 L146) | Reopen with dependent completion invalidation; milestone progress | `TASK-076`, `TASK-081`, `TASK-083`, `TASK-089`, `TASK-091`, `TASK-095` | None (local scope closed) |
| `AC-04` (B02 L148) | Handover (`Offered`, `Changes Requested`, `Acknowledge`, 24 working-hour escalation) + assigned comments + weekly summary/missing check-ins | `TASK-076`, `TASK-078`, `TASK-080`, `TASK-082`, `TASK-084`, `TASK-090`, `TASK-093`, `TASK-095` | None (local scope closed) |
| `AC-05` (B00a L100) | Persisted milestones and health, immutable baselines, audited 7-day override through API, UI display | `TASK-076`, `TASK-081`, `TASK-085`, `TASK-086`, `TASK-089`, `TASK-092`, `TASK-095` | None (local scope closed) |
| `AC-14` (B01 L119, B02 L150) | Authorized global search (scoped rows, counts, snippets, signed cursors) | `TASK-078`, `TASK-084`, `TASK-087`, `TASK-090`, `TASK-095` | Saved views → Batch 06; exports → Batches 05–07 |
| `AC-15` (B01/B02) | Progress/health honesty (finite vs retainer, unknown denominator, override attribution, workload capacity unknown, weekly/missing check-ins basis) | `TASK-081`, `TASK-084`, `TASK-086`, `TASK-088`, `TASK-089`, `TASK-092`, `TASK-093`, `TASK-095` | Finance → Batch 07; Reports/AI-off → Batch 08 |
| `AC-17` (B01 L123) | Batch 03 screens (`UI-07`, `UI-08`, Handovers, Search, Calendar, `UI-01`/`02`/`03`/`04`/`06`/Inbox upgrades) + cross-family visual verdict | `TASK-077`, `TASK-086`, `TASK-088`–`TASK-093`, `TASK-095` | `UI-09`–`UI-10` → Batches 04–08; human usability → Batch 09 |
| `AC-19` (ADR-0001, DEC-032 (8)) | `24 h` orphan R2 upload cleanup + `30 d` ephemeral cleanup + local validation-envelope benchmark | `TASK-080`, `TASK-094`, `TASK-095` | Hosted p95 / staging restore → Batch 09 |
| `AC-INT-02` (B01 L128) | Jobs / outbox transport immediate revocation | `TASK-080`, `TASK-087`, `TASK-095` | CLI/MCP → Batch 05; exports → Batches 05–07 |
| `AC-INT-12` (B01 L133) | Asynchronous authorization removal checked before job effect | `TASK-080`, `TASK-087`, `TASK-095` | Baseline exports → Batches 05–07 |

## Tranche B1 (Waves 3.3–3.5)

> **Tranche B1 (`TASK-083`–`TASK-090`)** was promoted verbatim into [`TASKS.md`](../../TASKS.md) on 2026-12-22 after Wave 3.2 (Tranche A archived in [`docs/archive/TASKS-2026-12-22-b.md`](../archive/TASKS-2026-12-22-b.md)).

## Tranche B2 (Waves 3.6–3.8)

> **Tranche B2 (`TASK-091`–`TASK-095`, 13,827 B):** promote verbatim into `TASKS.md` after Wave 3.5 integrates and Tranche B1 is archived (`TASKS.md` about 27,659 B).

### TASK-091: UI-06 Task Detail upgrade (API blocker `allowedActions`, dependencies, milestone link, assigned comments, sheet polish)
- **Requirement:** UI-06 (constraints: AC-03, AC-04, AC-17, DEC-022, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/task-detail/**`, `apps/web/tests/unit/task-detail-model-*`, `apps/web/tests/e2e/task-detail-*`, `apps/web/tests/e2e/task-collab-*`, `docs/evidence/task-091/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.task-detail`
- **Accepted Invariants:** Deletes `blockerRights` from `task-detail-model.ts`: Raise follows `task.allowedActions.raiseBlocker` (`TASK-083`), mitigate/resolve/edit follow `blocker.allowedActions` (`TASK-079`). Adds Dependencies section (predecessors/successors, leader add/remove + cycle error, leader Start override dialog, Reopen notice for successor/milestone invalidation), Milestone chip, and `AssignedCommentBar` through `CommentThread`'s `renderThreadFooter` slot (`B03-L1-07`). Consolidates wide `TaskDetailSheet` to `<= 8` sections (`TASK-073`) and frames `task-detail/sheet` capture over the Tasks list. Adds `task-detail-model.ts` unit tests (`TASK-068`).
- **Depends On:** TASK-079, TASK-083, TASK-085, TASK-086
- **Regression Checks:** `task-detail-model-unit`, `task-detail-e2e`, `task-collab-e2e`, `task-detail-ui-gate`, `task-collab-ui-gate`, `project-check`
- **Visual Contract:** White `UI-06` page and sheet (`<= 8` sections) with dependencies, milestone chip, assigned comments, server-driven blocker actions; `task-detail/sheet` framed over Tasks list. Rejected if `blockerRights` remains, sheet exceeds 8 sections, or Staff sees dependency add/override.
- **Done when:** Unit tests pass and grep confirms `blockerRights` deleted; Playwright proves API blocker controls, dependency cycle/override, reopen notice, assigned comment leaving task unchanged, and passing UI gates at 390/1366/1536 px with zero `section-count` warning.
- **Verification:** `unit:task-detail-model`, `e2e:task-detail`, `e2e:task-collab`, `gate:task-detail`, `gate:task-collab`, `project-check`
- **Reopen Conditions:** Client re-implements blocker authorization, or sheet exceeds 8 sections.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Blocker API (`TASK-079`), dependency API (`TASK-083`), bulk edits
- **Escalation Conditions:** Dependencies add narrow scroll friction; group rows inside task metadata (Lane 2).

### TASK-092: UI-01 Overview, UI-02 Directory and UI-03 Project Overview upgrades (portfolio health, progress, lifecycle, teams)
- **Requirement:** UI-03 (constraints: UI-01, UI-02, AC-01, AC-05, AC-15, AC-17, DEC-020, DEC-022, DEC-024, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/workspace-overview/**`, `apps/web/src/app/features/project-directory/**`, `apps/web/src/app/features/project-overview/**`, `apps/web/tests/e2e/workspace-overview-*`, `apps/web/tests/e2e/project-directory-*`, `apps/web/tests/e2e/project-overview-*`, `docs/evidence/task-092/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.workspace-overview`, `ui.project-directory`, `ui.project-overview`
- **Accepted Invariants:** Upgrades Batch 01 screens via `components/coordination/`: `UI-01` adds Portfolio health distribution (`On track`, `At risk`, `Off track`, `Unknown`, WIB `computedAt`, Directory drill-down) and Pending handovers keeping counts consistent (`AC-15`); `UI-02` restores Health (`ProjectHealthBadge`) and Next milestone columns + Health filter; `UI-03` adds live `ProjectHealthBadge` + leader 7-day override dialog (mandatory reason, base health always shown, hidden for `Staff`), `ProjectProgressDisplay`, leader Lifecycle dialogs (`Start`, `On hold` + reason/WIB date, `Resume`, `Complete`, `Cancel`), and leader Participating Teams dialog (`PUT .../teams`; a `Director`/`CTO` can toggle only their own teams, inline `422` if stranding the owner).
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `workspace-overview-e2e`, `project-directory-e2e`, `project-overview-e2e`, `workspace-overview-ui-gate`, `project-directory-ui-gate`, `project-overview-ui-gate`, `project-check`
- **Visual Contract:** White `UI-01`/`02`/`03` showing deterministic health, override attribution (`Manual override by <Role> (computed: <Base>)`), weighted progress/retainer KPIs, and next milestone without cell overlap at 390/1366/1536 px. Rejected if override hides base health, Staff sees leader controls, retainer shows `%`, or Overview disagrees with Directory.
- **Done when:** Playwright proves `UI-01` counts match filtered `UI-02`, `UI-02` renders Health/Next milestone cleanly, `UI-03` executes 7-day override (denied Staff), activates a draft project, shares with a second team, renders retainer KPIs; all three UI gates pass.
- **Verification:** `e2e:workspace-overview`, `e2e:project-directory`, `e2e:project-overview`, `gate:workspace-overview`, `gate:project-directory`, `gate:project-overview`, `project-check`
- **Reopen Conditions:** Overview diverges from Directory, or override hides base health.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Client share controls (Batch 04), finance KPIs (Batch 07)
- **Escalation Conditions:** Health/Next milestone crowd `UI-02` at 1366 px; compact date + truncated name (Lane 2).

### TASK-093: UI-04 Updates roll-up upgrade (Weekly summary, Missing check-ins, assigned comments) and Inbox Batch 03 items
- **Requirement:** UI-04 (constraints: AC-04, AC-14, AC-15, AC-17, DEC-009, DEC-013, DEC-022, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-updates/**`, `apps/web/src/app/features/inbox/**`, `apps/web/tests/e2e/project-updates-*`, `apps/web/tests/e2e/inbox-*`, `docs/evidence/task-093/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-updates`, `ui.inbox`
- **Accepted Invariants:** `/app/updates` adds `Project updates` and `Weekly summary` tabs (`B03-L2-14`): Weekly summary shows WIB week picker, aggregated tasks/updates/blockers/handovers/milestones/stale projects + `computedAt`/basis (never invented `0`), plus leader-only Missing check-ins (workday picker, scoped members, `"Coordination check only — not an employee performance metric"`; hidden for `Staff`, `B03-L2-11`). `/app/projects/$projectId/updates` passes `AssignedCommentBar` through `CommentThread`'s `renderThreadFooter` slot and links to Handovers. `/app/inbox` renders the 5 new Batch 03 kinds with live titles, escalation badge, derived `resolved`, and deep links.
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `project-updates-e2e`, `inbox-e2e`, `project-updates-ui-gate`, `inbox-ui-gate`, `project-check`
- **Visual Contract:** White `UI-04` roll-up with Weekly summary + leader-only Missing check-ins, update assigned-comment bar, and Inbox handover/escalation/assigned-comment items at 390/1366/1536 px. Rejected if Staff sees Missing check-ins, copy implies performance scoring, or Inbox links fail.
- **Done when:** Playwright proves Weekly summary scoping, Missing check-ins visibility vs Staff omission, update assigned-comment lifecycle, Inbox deep links/`resolved`, and passing UI gates at 390/1366/1536 px.
- **Verification:** `e2e:project-updates`, `e2e:inbox`, `gate:project-updates`, `gate:inbox`, `project-check`
- **Reopen Conditions:** Weekly summary leaks hidden projects, or Missing check-ins shows for Staff.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** PDF/CSV export (Batch 08), email digests
- **Escalation Conditions:** Weekly summary exceeds 8 sections; group stats into one band (Lane 2).

### TASK-094: Local synthetic-volume validation envelope benchmark (`DEC-032` (8))
- **Requirement:** AC-19 (constraints: AC-01, AC-14, AC-INT-02, DEC-030, DEC-032 (6), DEC-032 (8))
- **Risk Level:** R2
- **Job:** verification
- **Capability:** `cloudflare` (D1), `testing-engineering`, `web-perf`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/scripts/benchmark-envelope.mjs`, `apps/web/tests/integration/envelope-smoke*`, `docs/evidence/batch-03/validation-envelope.md`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Canonical Contract Owners:** `quality.validation-envelope`
- **Accepted Invariants:** Runs locally against an isolated `workerd` + D1 persist dir (`B03-L1-09`) populated to the `docs/spec/12` envelope (`1` org, `10` teams, `50` users, `100` projects / `25` active, `10,000` tasks, `50,000` comments/updates, `5,000` file metadata rows) with `20` concurrent session loops. Records in `validation-envelope.md`: API p95 read (`<= 750 ms`), API p95 mutation (`<= 1,500 ms`), Playwright First Useful View (`<= 3 s`), `worker.scheduled()` run (`<= 60 s`), immediate revocation under load, and `EXPLAIN QUERY PLAN` for hot queries. `envelope-smoke` tests generator and query plans on a scaled slice in CI.
- **Depends On:** TASK-088, TASK-089, TASK-090, TASK-091, TASK-092, TASK-093
- **Regression Checks:** `envelope-smoke-tests`, `envelope-benchmark`, `project-check`, `codemap-check`
- **Done when:** Full-volume local benchmark finishes, `validation-envelope.md` logs command, counts, p50/p95 timings, revocation check, and query plans, local targets pass (or misses escalate), and `envelope-smoke` passes.
- **Verification:** `int:envelope-smoke`, `heavy-run --lock dotteam-env -- node apps/web/scripts/benchmark-envelope.mjs --output docs/evidence/batch-03/validation-envelope.md` (`envelope-benchmark`), `project-check`, `codemap-check`
- **Reopen Conditions:** A later edit introduces an unindexed scan or breaches local p95 targets.
- **Rollback/Migration State:** Local only; temporary persist dir cleaned.
- **Non-Scope:** Hosted p95 (Batch 09), client concurrency (Batch 04), FTS5 without ADR
- **Escalation Conditions:** Search/health p95 > `750 ms` after indexing; escalate an ADR to `p1` (`DEC-032` (6)).

### TASK-095: Batch 03 gate and evidence
- **Requirement:** AC-17 (constraints: AC-01, AC-02, AC-03, AC-04, AC-05, AC-14, AC-15, AC-16, AC-19, AC-INT-02, AC-INT-03, AC-INT-04, AC-INT-12, DEC-031 (5)–(7), DEC-032 (8))
- **Risk Level:** R2
- **Job:** review
- **Capability:** `ui-validation`, `admin-dashboard`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/e2e/coordination-loop-*`, `docs/evidence/**`, `docs/spec/09-delivery-roadmap.md`, `docs/spec/12-acceptance-and-traceability.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `OBSERVABILITY.md`, `CODEMAP.md`
- **Canonical Contract Owners:** `delivery.batch-gate`
- **Accepted Invariants:** Runs on final Batch 03 commit. `coordination-loop` E2E proves the exit scenario: cross-team activation, baseline `v1` `20/30/50` (`50%`) → `v2` (`40%`, `v1` immutable) + `requiresOwnerApproval` `403`/pass; reopen of required `Done` predecessor invalidating dependent `Done` successor and verified milestone; WIB health + 7-day override showing base health (`Staff` `403`); Delivery → Design handover (`Offered` → `Changes Requested` sender custody → `> 24` WIB working-hour escalation → `Acknowledge` custody transfer); assigned comment lifecycle leaving task unchanged; Weekly summary & Missing check-ins; Ops Staff `404` and zero search hits/counts; mid-flight revocation yielding `skipped_unauthorized` in `worker.scheduled()`; `24 h` orphan upload cleanup preserving attached files. Every Batch 03 screen passes UI gates (`owner`, Director, Staff at 390/1366/1536 px) + cross-family visual verdict on fresh PNGs. Updates `docs/spec/09` and `docs/spec/12`.
- **Depends On:** TASK-076, TASK-077, TASK-078, TASK-079, TASK-080, TASK-081, TASK-082, TASK-083, TASK-084, TASK-085, TASK-086, TASK-087, TASK-088, TASK-089, TASK-090, TASK-091, TASK-092, TASK-093, TASK-094
- **Regression Checks:** `coordination-loop-e2e`, `integration-all`, `project-check`, `codemap-check`, `ci-local`, `e2e-all`, `ui-gate-all`, `md-links`, `ledger-verify`
- **Done when:** Every check exits 0 on final commit, cross-family verdict accepts every screen, `docs/evidence/batch-03/summary.md` logs all tasks/commits/runs/benchmark/verdict/snapshots, `docs/spec/09` carries Batch 03 rules, and `docs/spec/12` closes every Batch 03 deferral row.
- **Verification:** `e2e:coordination-loop`, `heavy-run --lock dotteam-env -- pnpm test --project integration` (`integration-all`), `project-check`, `codemap-check`, `ci-local` (run directly, not inside `heavy-run`), `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` (`e2e-all`), `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` (`ui-gate-all`), `python3 -B scripts/check-md-links.py` (`md-links`), `delivery-ledger --repo . verify` (`ledger-verify`)
- **Reopen Conditions:** A later batch finds a Batch 03 coordination, isolation, progress, or dispatcher rule failing on the recorded commit.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Batch 04 Client Journey (`UI-09`), Batch 05 CLI/MCP, Batch 09 hosted checks and human usability
- **Escalation Conditions:** Visual verdict rejects a screen; queue a fix task like `TASK-075` and re-run `TASK-095` rather than weakening the gate.
