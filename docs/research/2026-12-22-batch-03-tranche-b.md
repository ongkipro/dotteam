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

> **Tranche B1 (`TASK-083`–`TASK-090`, 22,841 B):** promote verbatim into `TASKS.md` after Wave 3.2 integrates and Tranche A is archived (`TASKS.md` about 36,543 B). Tranche B2 starts at `TASK-091` below.

### TASK-083: Task finish-to-start dependencies and reopen dependent-completion/milestone invalidation API
- **Requirement:** AC-03 (constraints: AC-05, AC-INT-03, AC-INT-04, DEC-020, DEC-022)
- **Risk Level:** R3 (atomic multi-record invalidation and task-flow authority)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/tasks/**`, `apps/web/worker/tasks.ts`, `packages/shared/src/contracts/tasks.ts`, `apps/web/src/app/api/tasks.ts`, `apps/web/tests/integration/task-dependency-*`, `apps/web/tests/integration/task-flow-*`, `apps/web/tests/integration/task-api-*`, `apps/web/tests/helpers/task-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/tasks/**`, `apps/web/worker/tasks.ts`
- **Canonical Contract Owners:** `domain.task-dependencies`, `domain.task-flow`, `api.tasks`
- **Accepted Invariants:** Dependencies (`B03-L2-06`): `GET /api/v1/projects/:projectId/dependencies`, `POST /api/v1/tasks/:taskId/dependencies`, `DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId` (leader-only, `Staff` `403`; same project; self, duplicate or cycle `422` via `wouldCreateDependencyCycle`; guarded). Task detail adds `predecessors`, `successors`, `milestone`, and `allowedActions.raiseBlocker` (`canRaiseBlocker` from `blocker-authority.ts` gated on a writable project and non-terminal task status `backlog|ready|in_progress|in_review`, matching `blocker-commands.ts`, so a task with no blockers still knows Raise). `Start` with an incomplete predecessor is `422 TRANSITION_REJECTED` (`DEPENDENCY_INCOMPLETE`) unless a leader sends `dependencyOverrideReason` (`dependency_override` activity); a `Staff` override is `403`. `Reopen` (`done → in_progress`, reason) collects transitive `done`/`in_review` successors with a bounded recursive CTE (`LIMIT 21`); over `20` is `422 VALIDATION_FAILED` before any write (`// lazy:` upgrade = chunked saga). One guarded composite (within `MAX_COMPOSITE_STEPS` and the composite-wide `MAX_CHILD_STATEMENTS`, both `50`) reopens the target, moves each successor to `in_progress` keeping evidence (`dependency_invalidated` activity + existing informational `task_reopened` to its assignee, never the actor) and moves each linked verified milestone `verified → active`; every step carries its read `expectedVersion`.
- **Depends On:** TASK-078, TASK-081
- **Regression Checks:** `task-dependency-tests`, `task-flow-tests`, `task-api-tests`, `milestone-api-tests`, `d1-mutation-tests`
- **Done when:** 2- and 3-node cycles are `422`; a cross-project link fails; the `Start` override needs a leader and reason; reopening `A` in `A → B (done) → C (in_review)` (`B` required on verified `M1`) atomically moves `B`/`C` to `in_progress` with evidence kept and `M1` to `active` with recomputed progress; `21` successors are `422` with no write; a concurrent successor edit gives `409` and no partial write; `raiseBlocker` matches blocker write authority.
- **Verification:** `int:task-dependency`, `int:task-flow`, `int:task-api`, `int:milestone-api`, `int:d1-mutation`
- **Reopen Conditions:** A cycle commits, a reopen leaves a dependent `done` task or verified milestone intact, or a `409` leaves partial writes.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Cross-project/lag dependencies, Gantt drag edits, blocker endpoints (`TASK-079`)
- **Escalation Conditions:** A step statement exceeds 100 bound parameters; lower the successor cap with a clear `422`, never split the composite (Lane 1).

### TASK-084: Authorized global search, Team Workspace workload, Calendar, Weekly summary and Missing check-ins API
- **Requirement:** AC-14 (constraints: AC-01, AC-15, AC-INT-02, AC-INT-12, DEC-013, DEC-020, DEC-032 (6))
- **Risk Level:** R3 (cross-team search, workload and check-in visibility isolation)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/search/**`, `apps/web/src/lib/coordination/**`, `apps/web/worker/search.ts`, `apps/web/worker/coordination.ts`, `packages/shared/src/contracts/search.ts`, `packages/shared/src/contracts/coordination.ts`, `apps/web/src/app/api/search.ts`, `apps/web/src/app/api/coordination.ts`, `apps/web/tests/integration/search-api-*`, `apps/web/tests/integration/coordination-api-*`, `apps/web/tests/helpers/search-*`, `apps/web/tests/helpers/coordination-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/search/**`, `apps/web/src/lib/coordination/**`
- **Canonical Contract Owners:** `domain.search`, `api.search`, `domain.team-workspace`, `domain.calendar`, `domain.weekly-summary`
- **Accepted Invariants:** Uses `project-visibility-sql.ts` (`B03-L1-02`) and `private, no-store`. Search (`B03-L1-05`, `B03-L2-12`): `GET /api/v1/search?q=&type=all|project|task|milestone|update|handover&projectId=&teamId=&includeClosed=false&cursor=&limit=25` applies `normalizeName(q)` (`2..120`) and `instr(<normalized column>, ?) > 0` inside `project_id`-led scope indexes (no `LIKE`, no FTS5, posted updates only), omits closed unless `includeClosed=true`, returns scoped items, counts and a signed actor/query cursor; hidden `projectId`/`teamId` yields zero items/counts. Team Workspace (`B03-L2-01`): `GET /api/v1/team-workspaces` (`owner` all, others own); `GET /api/v1/team-workspaces/:teamId` (`404` non-members except `owner`, members, team projects + health/progress, workload strictly over viewer-visible projects with `capacity: "unknown"` + non-performance basis, handovers, updates). Calendar (`B03-L2-13`): `GET /api/v1/calendar?from=&to=&projectId=&teamId=` (`<= 93` d) derives WIB items from tasks/milestones. Summaries (`B03-L2-11`): `GET /api/v1/weekly-summary?weekStart=` (Mon–Sun WIB + `computedAt`; not under `/updates/`, where `GET /updates/:updateId` would capture it); `GET /api/v1/checkins/missing?date=` (`Staff` `403`, scoped active members missing a workday check-in + non-performance disclaimer).
- **Depends On:** TASK-078, TASK-081, TASK-082
- **Regression Checks:** `search-api-tests`, `coordination-api-tests`, `perm-tests`, `api-envelope-tests`
- **Done when:** Ops Staff searching Delivery records gets zero hits/counts; `%`, `_` and a 120-character query match literally without a D1 pattern error; `includeClosed` works; a draft update never matches; cursor fails after team removal; `GET /api/v1/weekly-summary` and `/checkins/missing` reach `coordinationApi`; Team A gets `404` on Team B workspace; shared member workload excludes private projects; calendar matches WIB dates; Weekly summary/Missing check-ins enforce scope (`Staff` `403`).
- **Verification:** `int:search-api`, `int:coordination-api`, `int:perm`, `int:api-envelope`
- **Reopen Conditions:** Search, workload, calendar, or summaries leak hidden records.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Saved views, exports (Batches 05–07), UI (`TASK-088`, `TASK-090`, `TASK-093`)
- **Escalation Conditions:** Search misses local p95 in `TASK-094`; add per-entity indexed limits (Lane 1) before escalating an ADR (`DEC-032` (6)).

### TASK-085: Synthetic seed v3 for team coordination (milestones, baselines, health, handovers, dependencies, KPIs)
- **Requirement:** AC-05 (constraints: AC-01, AC-03, AC-04, AC-14, DEC-006, DEC-030)
- **Risk Level:** R3 (writes auth-bound domain records across personas)
- **Job:** implementation
- **Capability:** `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/dev-seed/**`, `apps/web/tests/e2e/prepare-state.mjs`, `apps/web/tests/e2e/helpers/seed-*`, `apps/web/tests/integration/seed-*`, `apps/web/tests/unit/seed-*`, `apps/web/tests/helpers/seed-*`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/dev-seed/**`
- **Canonical Contract Owners:** `dev.synthetic-seed`
- **Accepted Invariants:** Extends `seed-synthetic.ts` solely through Batch 01–03 services (`cli` transport, synthetic `example.test` personas), keeping one `draft` project for Batch 01/02 specs and seeding: active shared Delivery+Design project with `v1` `20/30/50` (`50%`) and a second revised to `v2` `+25` (`40%`, reason); strategic `requiresOwnerApproval = true` project; `on_hold` project; `retainer` project with KPIs (one `null`/`Unknown`); projects in `On track`, `At risk`, `Off track` + one 7-day audited override (`Manual override by CTO (computed: At risk)`); dependencies (`done → done` linked to verified milestone + incomplete predecessor); `offered`, `changes_requested`, `acknowledged`, and `> 24` WIB working-hour handovers; assigned comments (`open`, `acknowledged`, `resolved`); missing workday check-in. Idempotent; refuses non-synthetic DBs.
- **Depends On:** TASK-080, TASK-081, TASK-082, TASK-083, TASK-084
- **Regression Checks:** `seed-tests`, `seed-unit`, `milestone-api-tests`, `search-api-tests`
- **Done when:** Seeding twice gives equal counts across `0000`–`0006`; Ops Staff sees zero Delivery/Design records across APIs; `prepare-state.mjs` seeds cleanly.
- **Verification:** `int:seed`, `unit:seed`, `int:milestone-api`, `int:search-api`
- **Reopen Conditions:** A UI task needs a state the seed cannot produce through services.
- **Rollback/Migration State:** Local only; delete persist dir.
- **Non-Scope:** Real data, volume benchmark (`TASK-094`), screens
- **Escalation Conditions:** Project activation breaks an older `draft` e2e; keep one dedicated `draft` project (Lane 1).

### TASK-086: Coordination UI kit (health badge, progress/retainer display, handover card, milestone row, assigned comment bar)
- **Requirement:** AC-17 (constraints: AC-04, AC-05, AC-15, DEC-009, DEC-022, DEC-024, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `shadcn-ui`, `admin-dashboard`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/coordination/**`, `apps/web/src/components/execution/comment-thread.tsx`, `apps/web/tests/unit/coordination-kit-*`, `apps/web/tests/unit/execution-kit-comment-thread*`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.coordination-kit`
- **Accepted Invariants:** Pure white A1a components using `src/app/api/`, `format.ts`, `packages/shared`: `ProjectHealthBadge` (text + dot + reason + `Manual override by <Role> (computed: <Base>)` + WIB expiry), `ProjectProgressDisplay` (finite weighted bar + `vN`, retainer KPI table with `"Unknown"` never `0` and no `%` bar, `"Unknown"` on zero denominator), `HandoverStatusBadge`, `CustodyBadge`, `MilestoneRow`, `AssignedCommentBar` (`B03-L1-07`, `allowedActions`-driven), `WorkloadDisclaimer` (`Capacity: Unknown`, non-performance copy). Kit `CommentThread` gains an optional `renderThreadFooter(thread)` slot under each top-level comment (absent = today's output), so `TASK-091` and `TASK-093` attach the bar without editing the thread. Functional `lucide-react` icons only; zero `Sparkles`, `opacity-`, `<header>`.
- **Depends On:** TASK-077, TASK-081, TASK-082
- **Regression Checks:** `coordination-kit-unit`, `execution-kit-comment-thread-unit`, `typecheck`, `lint`, `project-check`
- **Visual Contract:** White A1a cards/rows, text+dot badges, visible computed base health under overrides, zero `%` bar on retainers. Rejected if color-only status, `Sparkles`, hidden base health, or `0%` for unknown denominator appears.
- **Done when:** Unit tests verify override attribution, finite/retainer/unknown progress, custody wording, `AssignedCommentBar` gating, the footer slot rendering only on top-level comments, zero banned icons; `typecheck`, `lint`, `project-check` pass.
- **Verification:** `unit:coordination-kit`, `unit:execution-kit-comment-thread`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A Batch 03 screen re-implements kit primitives locally.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Routed screens (`TASK-088`–`093`), charts outside Overview/Reports
- **Escalation Conditions:** Timeline needs a charting dep; use native CSS grid/SVG bars (Lane 1).

### TASK-087: Cross-team isolation, negative RBAC and async-revocation security verification suite
- **Requirement:** AC-01 (constraints: AC-02, AC-03, AC-04, AC-05, AC-14, AC-INT-02, AC-INT-12, DEC-020, DEC-022)
- **Risk Level:** R3 (cross-team authorization and revocation verification)
- **Job:** verification
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/integration/cross-team-isolation-*`, `apps/web/tests/helpers/isolation-*`, `CODEMAP.md`
- **Protected Paths:** `apps/web/tests/integration/cross-team-isolation-*`
- **Canonical Contract Owners:** `security.cross-team-verification`
- **Accepted Invariants:** Standalone negative-security suite covering all Batch 01–03 endpoints and `worker.scheduled()` across `owner`, Delivery Director, Design CTO, Delivery/Design Staff, Ops Staff: shared Delivery+Design project works for both teams while Ops Staff gets `404` on detail routes and zero hits/counts/snippets in search, calendar, weekly summary, inbox; Delivery cannot discover Design's private projects, `/api/v1/team-workspaces/:designId` (`404`), or dual-team private workload; `Director`/`CTO` gets `403` on strategic `requiresOwnerApproval` baseline revision, other-team handover acknowledge, removing a team they are not in from a shared project, `/api/v1/jobs*`; `Staff` gets `403` on all leader actions; a member who is neither assignee, assigner nor leader gets `403` on assigned-comment transitions; suspension/team removal denies next-request reads, cursor replays, downloads, and causes `worker.scheduled()` to record `skipped_unauthorized` with zero effect.
- **Depends On:** TASK-080, TASK-081, TASK-082, TASK-083, TASK-084
- **Regression Checks:** `cross-team-isolation-tests`, `perm-tests`, `jobs-tests`
- **Done when:** Every isolation, negative-RBAC, cursor-revocation, and async-job-revocation test passes in `workerd` with zero skips and zero stray FK logs.
- **Verification:** `int:cross-team-isolation`, `int:perm`, `int:jobs`
- **Reopen Conditions:** Any security defect reopens the owning API task rather than weakening a test.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Editing production code, browser E2E (`TASK-095`)
- **Escalation Conditions:** Leakage or `403`/`404` mismatch found; report exact endpoint and persona to `p1` (Lane 1 repair).

### TASK-088: UI-07 Team Workspace and Calendar views (`/app/teams`, `/app/teams/$teamId`, `/app/calendar`)
- **Requirement:** UI-07 (constraints: AC-01, AC-15, AC-17, DEC-009, DEC-013, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.teams.index.tsx`, `apps/web/src/app/routes/app.teams.$teamId.tsx`, `apps/web/src/app/routes/app.calendar.tsx`, `apps/web/src/app/features/team-workspace/**`, `apps/web/src/app/features/calendar/**`, `apps/web/tests/e2e/team-workspace-*`, `apps/web/tests/e2e/calendar-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-088/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.team-workspace`, `ui.calendar`
- **Accepted Invariants:** `/app/teams` lists visible workspaces linking to `/app/teams/$teamId` (`B03-L2-01`). `/app/teams/$teamId` renders switcher, members, projects (`ProjectHealthBadge`, `ProjectProgressDisplay`), per-member workload over visible projects + `WorkloadDisclaimer` (`Capacity: Unknown`, non-performance), handovers, updates; unauthorized `teamId` renders neutral not-found. `/app/calendar` renders read-only WIB month/week agenda derived from task `due_date` and milestone `target_date` (`B03-L2-13`) with team/project filters and deep links; zero `<header>` in content; PNGs behind env vars.
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `team-workspace-e2e`, `calendar-e2e`, `team-workspace-ui-gate`, `calendar-ui-gate`, `project-check`
- **Visual Contract:** White Team Workspace and Calendar at 390/1366/1536 px with switcher, workload table + `Capacity: Unknown`, health/progress, WIB agenda; states: populated, empty, loading, error, unauthorized not-found. Rejected if counts imply hours/performance, hidden team leaks, or 390 px overflows.
- **Done when:** Playwright proves `owner`/Director/Ops Staff scoping (Ops Staff not-found on Delivery team), `Capacity: Unknown`, calendar WIB parity, and passing UI gates at 390/1366/1536 px.
- **Verification:** `e2e:team-workspace`, `e2e:calendar`, `gate:team-workspace`, `gate:calendar`, `project-check`
- **Reopen Conditions:** Workload implies hours/utilization, or a non-member views another team.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Team CRUD (`/app/settings/teams`), editable capacity/time tracking
- **Escalation Conditions:** Month grid clips at 390 px; render chronological WIB agenda below 768 px (Lane 2).

### TASK-089: UI-08 Workflow & Timeline (`/app/projects/$projectId/timeline` — milestones, baselines, dependencies)
- **Requirement:** UI-08 (constraints: AC-03, AC-05, AC-15, AC-17, DEC-009, DEC-013, DEC-020, DEC-022, DEC-024, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.timeline.tsx`, `apps/web/src/app/features/project-timeline/**`, `apps/web/tests/e2e/project-timeline-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-089/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-timeline`
- **Accepted Invariants:** `Timeline` tab renders `ProjectProgressDisplay`, synchronized read-only stage map + milestone list (vertical at 390 px, horizontal bars at 1366/1536 px; shared selector; no drag-only actions), immutable baseline history (`v1`/`v2+` reasons), leader baseline revision dialog (`requiresOwnerApproval` enforced), leader Verify milestone (`422` inline) + task-link editor, dependency list + leader add/remove (`422` cycle inline), and retainer KPI table + dialog (no `%` bar, `"Unknown"` for null). `Idempotency-Key` per dialog; `409` reloads; hidden project inherits `ProjectLayout` not-found.
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `project-timeline-e2e`, `project-timeline-ui-gate`, `project-check`
- **Visual Contract:** White `UI-08` timeline with synced stage map and milestone list, baseline history, dependencies, retainer KPI table without `%` bar; states: finite `v1`/`v2`, retainer `Unknown`, Staff read-only, `requiresOwnerApproval`, refused verify/cycle, empty, loading, error. Rejected if map/list disagree, Staff sees Verify/Revise, retainer shows `%`, or `<header>` sits in content.
- **Done when:** Playwright proves `20/30/50` (`50%`) → `v2` (`40%`) with `v1` readable, `requiresOwnerApproval`, verify pass/refusal, cycle rejection, retainer `Unknown` KPI, and passing UI gates at 390/1366/1536 px.
- **Verification:** `e2e:project-timeline`, `gate:project-timeline`, `project-check`
- **Reopen Conditions:** Map disagrees with list, or retainer renders a `%` bar.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Drag-and-drop Gantt, Batch 06 `FR-08` workflow checklists
- **Escalation Conditions:** Bars overflow 1366 px; clamp tracks inside overflow-safe container (Lane 2).

### TASK-090: Project Handovers (`/app/projects/$projectId/handovers`) and Authorized Global Search (`/app/search`)
- **Requirement:** AC-04 (constraints: AC-01, AC-14, AC-17, DEC-009, DEC-020, DEC-022, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.handovers.tsx`, `apps/web/src/app/routes/app.search.tsx`, `apps/web/src/app/features/project-handovers/**`, `apps/web/src/app/features/search/**`, `apps/web/tests/e2e/project-handovers-*`, `apps/web/tests/e2e/search-screen-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-090/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-handovers`, `ui.search`
- **Accepted Invariants:** Handovers: list + detail drawer with `HandoverStatusBadge`, `CustodyBadge` (sender through `Offered`/`Changes Requested`, receiver after `Acknowledged`), escalation badge, deliverables/criteria/pending items/linked tasks/`handover_event` log, draft dialog, `allowedActions`-driven Offer, Request changes (reason required), Acknowledge, Close, Cancel (`Idempotency-Key`, `409` reload). Search: query (`>= 2` chars), entity tabs (`All`, `Projects`, `Tasks`, `Milestones`, `Updates`, `Handovers`) + scoped counts, team/project filter, `Include closed` switch (default off, `B03-L2-12`), cursor pagination, deep links; zero `<header>` in content; PNGs behind env vars.
- **Depends On:** TASK-085, TASK-086
- **Regression Checks:** `project-handovers-e2e`, `search-screen-e2e`, `project-handovers-ui-gate`, `search-screen-ui-gate`, `project-check`
- **Visual Contract:** White Handovers list/drawer with custody badge/history and Search with scoped counts and `Include closed`; states: draft/offered/changes-requested/acknowledged/escalated, Staff without Acknowledge, Search initial/results/empty/closed-included/loading/error. Rejected if custody shows receiver before `Acknowledge`, Staff sees Acknowledge, or Search leaks hidden items/counts.
- **Done when:** Playwright proves create → offer → request changes → re-offer → acknowledge with accurate custody badges, Staff lacking Acknowledge, Ops Staff zero Search hits/counts for Delivery titles, `Include closed`, and passing UI gates at 390/1366/1536 px.
- **Verification:** `e2e:project-handovers`, `e2e:search-screen`, `gate:project-handovers`, `gate:search-screen`, `project-check`
- **Reopen Conditions:** Custody misleads before `Acknowledge`, or Search exposes hidden hits/counts.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Command palette, saved views (Batch 06), client handover links (Batch 04)
- **Escalation Conditions:** Drawer exceeds 8 sections; group metadata into one definition list (Lane 2).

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
