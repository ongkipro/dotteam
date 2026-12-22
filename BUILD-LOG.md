# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

Older entries: [`docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`](docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md), [`docs/archive/BUILD-LOG-2026-12-19-predev.md`](docs/archive/BUILD-LOG-2026-12-19-predev.md) , [`docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md`](docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md), [`docs/archive/BUILD-LOG-2026-12-20-batch-01.md`](docs/archive/BUILD-LOG-2026-12-20-batch-01.md) and [`docs/archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md`](docs/archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md).

## 2026-12-21 — TASK-063 task transitions, evidence and checklist Web API (Batch 02 Wave 2.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-063`, two rounds);
  integrated by `p1` through `RUN-20261221T024236Z-ff3c96e1` (R3),
  byte-identical to the worktree. `POST /tasks/:taskId/transitions` decides
  authority with the shared `transitionTask` (required checklist items as one
  aggregate evidence item) and re-checks `task_in_statuses`,
  `task_has_ready_evidence` (submit), `task_criteria_satisfied` and
  `task_no_open_required_blocker` (accept) in SQL; activity `from` comes from
  the row; notifications go to the reviewer (else the accountable owner) or the
  assignee, never the actor. Evidence add/withdraw (http(s) URL ≤ 2048 without
  control characters, or a live revision of a file the actor created) and
  checklist create/update/delete only in `backlog`/`ready`/`in_progress`.
- Lane 1 scope extension (approved by `p1`, option A): one delete-only
  `task.children.task_checklist_item` entry in `guarded-columns.ts`, so a
  checklist delete is a versioned `task` write. The guard would allow a
  parent-only match, so the service always passes `where: { id }` (sibling,
  other-task, unstamped and stale tests; probe caught).
- Review `cc/claude-fable-5-2` `high` (`DEC-031` (4) tertiary; Gemini pool at
  quota) `APPROVE`; round 2 added the recommended race tests for evidence
  add/withdraw and checklist create/update (M1), `readTransitionGates`
  aggregate tests (M2), closed-project cases and a corrected race comment
  (L1). Probes 14/14 caught (reviewer's 12 plus the delete `where` and M1).
- Accepted (in `ARCHITECTURE.md`): evidence and checklist authority
  (assignee, adder, leader) is decided on the fresh read only, so a
  reassignment between the read and the write is not re-checked in SQL (no
  guard kind expresses "current assignee"); same-key first requests across a
  one-second tick get `PAYLOAD_MISMATCH`; evidence add, like withdraw, is
  refused outside `backlog`/`ready`/`in_progress` (Lane 2 reading of
  `B02-L2-08`: evidence under review is frozen); evidence add and checklist
  create carry no `expectedVersion`. Carried Info: `reasonSchema` accepts
  control characters and lone surrogates (stored as plain text);
  `review_requested` falls back to a suspended accountable owner
  (`needs_owner`) with no active recipient; a same-state `completed` toggle
  bumps the version and writes an activity. Rule slip: the worker wrote the
  `CODEMAP.md`/`ARCHITECTURE.md` text itself (in its Allowed Paths); `p1`
  corrected the delete wording.
- Checks on `main`: `task-flow-tests`, `task-api-tests`, `blocker-api-tests`,
  `files-tests`, `d1-mutation-tests`, `project-check`, `codemap-check` `PASS`
  (round 2 re-ran task-flow, task-api, project-check and codemap).
- Correction (ledger procedure): commit `019f1d0` landed while
  `delivery-ledger finish` was refused (`blocker-api-tests`, `files-tests`,
  `d1-mutation-tests` were stale after the round-2 test changes; a piped `tail`
  hid the refusal), so the `PASS` above for those three checks was not yet true
  at commit time. They were re-run `PASS` on `019f1d0`, but HEAD had moved past
  the run baseline, so the boundary cannot be re-verified and
  `RUN-20261221T024236Z-ff3c96e1` is closed `FAIL` (procedure, not code). The
  shipped tree has every required check `PASS` and the R3 review `APPROVE`.
  `p1` now runs `finish` and `commit` as separate unpiped steps and commits only
  after `FINISHED … result=PASS`.

## 2026-12-21 — TASK-064 project updates and daily check-in Web API (Batch 02 Wave 2.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-064`, three rounds;
  round 1 resumed after the 30-minute child timeout); integrated by `p1`
  through `RUN-20261221T031744Z-a652f075` (R3), byte-identical to the
  worktree. `worker/updates.ts`: project updates (draft private to its author,
  post → revision 1, amendments append revisions, second post `422
  UPDATE_ALREADY_POSTED`, a posted update never returns to `draft`),
  suggestions from `done` transitions in the WIB period plus open blockers,
  `GET /api/v1/updates`; daily check-ins (`GET`/`PUT /checkins/today`, server
  WIB date, 16:30 Mon–Fri prompt, auto list from today's status changes,
  same-day amend with `expectedVersion`, concurrent duplicate create `409
  CHECKIN_ALREADY_SUBMITTED`; readers: self, `owner`, Director/CTO sharing a
  team, else `404`; hidden references dropped on read). No notifications.
- Lane 1 scope extension (approved by `p1`): optional `requestPayload` on
  single guarded create and update commands in `guarded-mutation.ts`, as for
  composites (`TASK-051`). When set, the digest covers operation, resource
  type (and id for an update) and the caller request instead of the derived
  write, so a same-key retry replays after the auto list, visibility or
  `amended_at` changed; when absent, every existing digest is byte-identical
  (new `d1-mutation-request-payload.test.ts` recomputes the old formula).
- Review `antigravity/gemini-4-hydrogen` `high` `REQUEST_CHANGES` (M1: a
  check-in retry got `409 PAYLOAD_MISMATCH` because the digest covered the
  server-derived task references; L2 the same for amendment 1 retried after
  amendment 2; L4 CTO reader, single-bound period and 25-item cap tests; I5
  explicit aliases), then `APPROVE` on round 2; round 3 is the reviewer's own
  recommendation (resource type and id in the `requestPayload` digest) with a
  new other-row mismatch test and a caught probe. Probes 8 + 5 + 1, all caught.
- Worker decisions (Lane 2): second post `422` per the shared status map; a
  check-in amendment only adds task references; caps 24 completed tasks per
  update, 25 auto-list items with `truncated`, 100 suggestions, 50 revisions.
  Fixed during the task: Drizzle `db.batch()` maps D1 rows by column name, so
  two joined `name`/`id` columns collided (503); both queries now alias.
  Accepted (in `ARCHITECTURE.md`): `daily_checkin_task.task_id` is scoped
  before the write only, so a team removal between the read and the batch can
  store a reference the read side drops (L3); a draft edit retried after the
  update was posted and amended gets `PAYLOAD_MISMATCH`. Carried Info:
  `personSchema` allows an empty name; no lint guards `batch()` column-name
  collisions (`main` audited clean).
- Checks on `main` (final tree): `update-api-tests`, `checkin-api-tests`,
  `perm-tests`, `d1-mutation-tests`, `checkin-unit`, `project-check`,
  `codemap-check` `PASS`.

## 2026-12-21 — TASK-065 inbox and My Work read API (Batch 02 Wave 2.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-065`, two rounds;
  round 1 resumed after the 30-minute child timeout, probe sources verified
  byte-identical to their backups before the rerun); integrated by `p1`
  through `RUN-20261221T033602Z-a38c7fa5` (R3), byte-identical to the
  worktree. `worker/inbox.ts`: `GET /inbox?tab=action|updates`,
  `GET /inbox/unread-count`, `POST /inbox/:notificationId/read`,
  `POST /inbox/read-all`, `GET /me/work`. Rows store ids only; list and count
  join live rows under the recipient filter, `projectVisibility` and an
  open-source rule on every page; `resolved` is derived from current rows and
  the task's audited `resource_version` versus `source_version`.
- Lane 1: mark-read is one unaudited conditional `UPDATE` outside the guard
  (`B02-L1-02`), scoped in SQL to recipient, active member seeing the project,
  open source and `read_at IS NULL`; `resolved` reads `audit_event` (not
  `task_activity`, which has no version or sub-second order). Lane 2: review
  queue = designated reviewer, else accountable owner, never the caller's own
  task; every `backlog` task is `not_ready`; `next_7_days` = today+1..+7; all 7
  groups returned; update kinds `resolved: null`. EXPLAIN: no scan; local p95
  ≤ 24 ms at 6,000 notifications and 3,000 tasks; no index needed.
- Review `antigravity/gemini-4-neon` `high` `APPROVE` (no Critical/High/
  Medium); round 2 fixed L1 (`subqueryAlias` accepts only lowercase
  identifiers), L2 (read-all skips a draft-update mention, tested), L3 (test
  comment) and hardened a missing `source_version`. Probes 15 + 3 caught; the
  `COALESCE` variant survives as an equivalent mutant. The worker renamed
  `my-work-api.test.ts` to `my-work-api-groups.test.ts` so the
  `my-work-api-*` Verification glob runs it.
- Accepted (in `ARCHITECTURE.md`): mark-read unaudited; a third SQL copy of
  the `TASK-050` predicate; sequential My Work queries (Drizzle batch column
  names); `resolved` does not flip on reviewer-only or assignee-only edits and
  is state-based for reassignments. Carried Info: an optional
  `(recipient_user_id, action_required, created_at, id)` index would remove the
  list's temp B-tree sort.
- Checks on `main` (with `TASK-063`/`064`): `inbox-api-tests` (including
  `inbox-api-resolved` against the real `TASK-063` transitions),
  `my-work-api-tests`, `perm-tests`, `task-flow-tests`, `project-check`,
  `codemap-check` `PASS`.

## 2026-12-21 — Wave 2.3 end gate (Batch 02)

- On `048470f` (`TASK-063`, `TASK-064`, `TASK-065`): `project-check --full`
  VERIFIED 4/4, `codemap` 468/468, ledger VERIFIED, `ci-local` PASS, full
  Playwright 118/118, full UI gate 412 PASS, 0 FAIL. Waves 2.4–2.7 derived from
  the tranche B `Depends On` lines and written into the `TASKS.md` wave table:
  2.4 `066`/`067`, 2.5 `068`/`069`/`070`, 2.6 `071`/`072`/`073`, 2.7 `074`.

## 2026-12-21 — TASK-067 daily-execution UI kit (Batch 02 Wave 2.4)

- Worker child (Claude Opus 5.5 `high`, worktree `task-067`, one round);
  integrated by `p1` through `RUN-20261221T043608Z-4ae0cc09` (R2, boundary
  `PASS`), 18 new files byte-identical to the worktree, ahead of `TASK-066`
  (disjoint paths). `components/execution/`: `TaskStatusLabel` (text + muted
  dot), `PriorityLabel` (P0 Urgent–P3 Low with `CircleAlert`/`SignalHigh`/
  `SignalMedium`/`SignalLow`), `BlockedLabel`, `TaskAssigneeLabel`, `DueDate`
  (WIB, `done`/`canceled` never overdue or due today), `TaskRow`, `TaskCard`,
  `PersonPicker` (hand-built keyboard combobox over the project people
  endpoint, all pages), `CommentThread` (oldest first, one reply level, plain
  text with mention chips) and `CommentComposer` (one key per draft, reused on
  retry, new key after `IDEMPOTENCY_CONFLICT`, text kept on failure, U+000B/
  U+000C soft breaks normalised to `\n`). Pure logic in `logic/`; 42 unit
  tests; 13 probes caught; no dependency added.
- Decisions (Lane 2): mentions picked through `PersonPicker` chips (only chips
  send `mentionUserIds`, at most 20); Needs reassignment shows the former
  assignee's name; `done`/`canceled` show a plain due date. Lane 1: combobox
  built on the existing `Input` (no `cmdk`, `B02-L1-04` not needed).
- Carried to `TASK-068`/`TASK-073`: the kit is not browser-rendered yet, and
  the `PersonPicker` list is not portaled, so it may clip inside the task
  detail `Sheet`.
- Checks on `main`: `execution-kit-unit`, `typecheck`, `lint`,
  `project-check`, `codemap-check` `PASS`.

## 2026-12-21 — TASK-066 synthetic seed v2 for daily execution (Batch 02 Wave 2.4)

- Worker child (Claude Opus 5.5 `high`, worktree `task-066`, two rounds);
  integrated by `p1` through `RUN-20261221T045405Z-ddd7e038` (R3), 12 files
  byte-identical to the worktree. `seed-execution-dataset.ts` (date-relative
  plan) and `seed-execution.ts` write through the Batch 02 services only,
  acting as each persona over `cli` (the seed's own SQL is SELECT only): 122
  tasks (40 each on the Delivery and Engineering bulk projects, 41 on Ops with
  the Ops Director task written before the suspension, 1 Staff-reviewed task
  on the shared project) in every status and priority with overdue, due-today,
  undated, canceled and reopened tasks and a 200-character title; blockers
  (open required, open critical, resolved), URL evidence with one withdrawal,
  checklist items, comments with replies and mentions (unread inbox items for
  every persona), two posted updates (one amended) and one check-in. Dates
  come from the seeding day in WIB (`seed-clock.ts`, optional `now`).
- Lane 1: idempotency by receipt lookup on fixed date-free `seed.x.*` keys
  bound to the actor (not the guard's 24 h replay; a re-run after aging
  receipts writes nothing); Node cannot stream to R2 under `getPlatformProxy`
  (no `FixedLengthStream`/`DigestStream`), so the CLI and e2e state seed URL
  evidence only, while `workerd` integration writes one PDF through
  `uploadFileRevision` + `addTaskEvidence` (contract escalation clause);
  `NEEDS_FRESH_STATE` refusal kept and extended to an owner-less store with a
  suspended Ops Director. Lane 2: the check-in persona is Sami (Engineering
  Staff) so Delivery Staff can submit their own check-in in the daily-loop e2e.
- Review `antigravity/gemini-4-neon` `high` `APPROVE` with M1 (check-in rule
  untested across days), M2 (Ops Staff HTTP proof missing files, people,
  suggestions, check-ins, My Work, inbox count), L1 (owner-bound receipt
  pre-check), L2 (fixed seeding day, 17:00Z boundary), L3 (resume and CLI
  refusal tests), L4 (test-order coupling), L5 (CODEMAP wording); all fixed in
  round 2 (with a Delivery Director positive control), delta recheck `APPROVE`
  with no findings. Probes 7 + 9 caught; three random test orders pass.
- Carried: e2e screens needing a file evidence row upload one through the
  running Worker; a persist directory kept across days keeps its first day's
  dates; the fixed 2027 clock test asserts WIB dates only (SQLite `now`
  timestamps stay real-time).
- Checks on `main`: `seed-tests`, `seed-unit`, `task-api-tests`,
  `project-check`, `e2e-all` (Playwright with the new seed), `codemap-check`
  `PASS`.

## 2026-12-21 — Wave 2.4 end gate (Batch 02)

- On `f3591ba` (`TASK-067`, `TASK-066`): `project-check --full` VERIFIED 4/4,
  `codemap` 491/491, ledger VERIFIED, `ci-local` PASS, full Playwright 118/118
  with seed v2 in `prepare-state.mjs`, full UI gate 412 PASS, 0 FAIL. Wave 2.5
  (`TASK-068` ‖ `069` ‖ `070`) starts from this commit; `TASK-068` gets a Lane 1
  scope extension to portal the `PersonPicker` list in `components/execution/`
  if it clips inside the task detail `Sheet`.

## 2026-12-21 — TASK-070 inbox screen and unread count (Batch 02 Wave 2.5)

- Worker child (Claude Opus 5.5 `high`, worktree `task-070`, one round);
  integrated by `p1` first in Wave 2.5 (disjoint paths; the `TASK-068`/`069`
  workers were cut by an upstream `Request timed out` and finished by fresh
  workers) through `RUN-20261221T174224Z-0610e8b6`. `/app/inbox`: Action needed
  and Updates tabs (`?tab=updates`), rows with kind, current title, project,
  actor, WIB time, Unread (weight + labelled dot) and Resolved labels; opening
  marks read in the background and deep-links by id; Mark all read; loading,
  error, empty, all-read and resolved states. Shell: unread count as text
  beside the Inbox nav item and mobile tab, hidden at 0, `99+`, polled every
  30 s in the foreground and on focus (`DEC-032` (6)); no bell, badge or toast.
  `app-boot.spec.ts` replaces `networkidle` with per-route ready assertions.
- Decisions: Lane 1 count beside the link with `aria-describedby` (tooltip on
  the collapsed rail); tests trigger focus with `visibilitychange` and polling
  with `page.clock`; Lane 2 mark read without blocking navigation, update
  mentions deep-link to the project Updates tab.
- `p1` integration patches: `shell-navigation.spec.ts` and
  `session-boundary.spec.ts` no longer expect the `/app/inbox` placeholder;
  `inbox-screen.spec.ts` writes evidence PNGs only with `INBOX_EVIDENCE_DIR`
  set (the first check run came back `UNVERIFIED` because every run rewrote
  the tracked PNGs). The `session-boundary.spec.ts` path floors the change to
  R3: review `antigravity/gemini-4-neon` `high` `APPROVE` (the session test is
  not weakened). Carried Lows: app-boot ready checks for the project Tasks and
  Updates tabs and the `/app/projects` teams request (to `TASK-068`/`069`
  integration); duplicated rail description and no rail test, no wide
  action-unread PNG, no hidden-tab poll test, stale Mark all read error at 0
  (to `TASK-071`/`074`).
- Checks on `main`: `inbox-e2e`, `app-boot-e2e` (5 repeats), `inbox-ui-gate`,
  `shell-ui-gate`, `project-check`, `e2e-all`, `codemap-check` `PASS`.

## 2026-12-21 — TASK-068 UI-06 task detail (Batch 02 Wave 2.5)

- Worker child (Claude Opus 5.5 `high`, worktree `task-068`) cut by an
  upstream `Request timed out` before its report; a fresh finisher verified
  the work without code changes and reported. Integrated by `p1` through
  `RUN-20261221T184842Z-7c0e1e18` (R2, boundary `PASS`). `features/task-detail/`:
  one `TaskDetail` for `/app/tasks/$taskId` and `TaskDetailSheet` (`?task=<id>`,
  right `Sheet` from 768 px, full screen below, focus returns to the opener);
  status, priority and Blocked as separate labelled values; actions only from
  `allowedActions` (Submit disabled with the no-evidence reason); one
  `Idempotency-Key` per open dialog, `409` reloads and lists what changed,
  `422` gate refusals inline, no optimistic success; checklist; URL and file
  evidence (`POST /api/v1/files` then link; a failed upload is never listed;
  withdraw with confirmation); activity; neutral not-found; a marked slot for
  the `TASK-073` blockers and comments.
- Decisions: Lane 1 `PersonPicker` portal fix not needed (the picker sits in
  the assign and edit dialogs; an e2e checks the highlighted option is not
  clipped); task heading is a `div`, evidence links at least 24 px (UI gate
  rules). Lane 2: the sheet is proved on the task route itself through
  `?task=<id>` (`taskDetailSearchSchema` exported for the `TASK-072` lists).
- `p1` integration patches: `task-detail-screen.spec.ts` writes evidence PNGs
  only with `TASK_DETAIL_EVIDENCE_DIR`; the kit's comment author line is a
  `div`, not a `header` (the UI gate counts every `header` as the 64 px app
  header; it failed 3 `TASK-069` snapshots); `app-boot.spec.ts` marks the task
  route as a screen and waits for the project tab row on the Tasks and Updates
  tabs (`TASK-070` review L1). No mutation probes were run; the 409, 422 and
  upload paths are forced through a second persona in e2e.
- Carried: advisory UI gate warnings (`zoom-reflow` sidebar labels at 200 %
  text, 390 px overflow likely shell-wide, more than one primary button,
  `transition-all`, 20 px checklist checkbox at 390 px); the task detail model
  is covered only by e2e.
- Checks on `main`: `task-detail-e2e` (9), `task-detail-ui-gate` (7/7),
  `execution-kit-unit`, `app-boot-e2e` (5 repeats), `project-check`,
  `e2e-all`, `codemap-check` `PASS`.

## 2026-12-21 — TASK-069 UI-04 project updates, `/app/updates` and UI-01 daily sections (Batch 02 Wave 2.5)

- Worker child (Claude Opus 5.5 `high`, worktree `task-069`) cut by an
  upstream `Request timed out` before its report; a fresh finisher verified
  the work without code changes and reported. Integrated by `p1` through
  `RUN-20261221T190806Z-81a1f06f` (R2, boundary `PASS`). `features/project-updates/`:
  Updates tab with open blockers as live references above the chronological
  posted feed, own drafts, composer drafting from the API suggestions
  (completed tasks pre-checked and removable, blockers read-only, never a
  free-text completed-work field), save, post, amend with revision history,
  kit `CommentThread`; `/app/updates` roll-up of visible projects plus My
  check-ins. UI-01 gains My next work (top 5 of `/api/v1/me/work`) and Latest
  updates (5) with their own states; `TASK-045` counts unchanged.
- Decisions: Lane 2 UI-01 order (leaders: Needs attention → My next work →
  counts → Recently updated → Latest updates; Staff: My next work → Your
  projects → counts → Latest updates, `B02-L2-22`); Lane 1 Refresh also
  refetches My Work and the update feed; "Load latest version" reads through
  `apiRequest` with the shared schema.
- `p1` integration patches: `project-overview-screen.spec.ts`,
  `shell-navigation.spec.ts` and `app-boot.spec.ts` expect the Updates screens
  (`data-updates-state`, `data-rollup-state`); `/app/work` keeps its exact
  placeholder check until `TASK-071`. The first check run failed `app-boot`
  5/5: on an unknown project the layout's not-found unmounted the Updates page
  and TanStack Query aborted its feed reads. Lane 1 fix (`expand-scope`
  `apps/web/src/app/api/updates.ts`): `useProjectUpdates` takes an optional
  `enabled` flag and the page reads its feeds only once the project loaded
  (project read error shows the page error with a project retry);
  `app-boot.spec.ts` also waits for every in-flight `/api/` request after each
  route (covers the `TASK-070` review L1 teams request). The project-updates
  gate passes after the `TASK-068` kit fix (`header` → `div`).
- Carried: no unit test for `update-composer-logic.ts` (e2e only).
- Checks on `main`: `project-updates-e2e`, `workspace-overview-e2e`, both UI
  gates, `app-boot-e2e` (30/30), `project-check`, `e2e-all` (136/136),
  `codemap-check` `PASS`.

## 2026-12-21 — Wave 2.5 end gate (Batch 02)

- On `5176815` (`TASK-070`, `TASK-068`, `TASK-069`): `project-check --full`
  VERIFIED 4/4, `codemap` 517/517, ledger VERIFIED, `ci-local` PASS, full
  Playwright 136/136, full UI gate 528 PASS, 0 FAIL. Lessons applied to Wave
  2.6 briefs: e2e specs never write tracked evidence on an ordinary run, no
  `<header>` inside page content, `p1` alone edits shared specs and the kit,
  workers keep a progress file so a finisher can resume after an upstream
  timeout.

## 2026-12-22 — TASK-071 UI-05 My Work with daily check-in (Batch 02 Wave 2.6)

- Worker child (Claude Opus 5.5 `high`, worktree `task-071`) was stopped by the
  90-minute workflow timeout mid-checks (all three Wave 2.6 children); a fresh
  finisher resumed from its progress file. Integrated by `p1` through
  `RUN-20261221T235350Z-d02f0136` (effective R3: `session-boundary.spec.ts`).
  `features/my-work/`: the API's groups in order, empty groups hidden, kit
  `TaskRow`/`TaskCard`, Start (own Ready task, one Idempotency-Key per task
  version reused on retry) and Open, `TaskDetailSheet` via `?task=`, refetch
  after task writes. `features/daily-checkin/`: auto list as read-only links (5
  then Show all, Lane 2), optional note, Submit/Amend with `expectedVersion`,
  "Checked in at HH:mm WIB" receipt; no free-text task list.
- `p1` patches: `app-boot.spec.ts` (`/app/work` `hasScreen` + ready; the
  placeholder screenshot loop moved to the project Tasks tab until `TASK-072`),
  `session-boundary.spec.ts` (asserts the real My Work mounted and is absent on
  the access-removed view), `shell-navigation.spec.ts`. Lane 1 (`expand-scope`
  `project-updates/update-entry.tsx`): Amend focus returned on a fixed animation
  frame that could precede the re-rendered button (intermittent
  `project-updates-screen.spec.ts:316`); focus now waits for the render, the
  same pattern as the check-in receipt.
- Review (`antigravity/gemini-4-neon` `high`): round 1 `REQUEST_CHANGES`
  (Medium: a `FORBIDDEN` Start refusal after reassignment read as a network
  error and kept the key; Start focus never cleared). Fixed with
  `START_REFUSED_CODES` (+`FORBIDDEN`, `IDEMPOTENCY_CONFLICT`), a one-shot
  `onTitleFocused`, the check-in Cancel focus effect and
  `tests/unit/my-work-start.test.ts` (`expand-scope`; probe caught). Round 2
  `APPROVE`, no new defects.
- Carried: check-in `refused()` re-renders the form before the refetch settles
  (stale `expectedVersion` resubmit window, review Low 1);
  `project-updates-screen.spec.ts` is not safe under `--repeat-each` (a left
  draft), so its repeat proof runs separate invocations.
- Checks on `main`: `my-work-e2e`, `my-work-ui-gate`, `project-updates-e2e`
  (3 invocations), `project-check`, `e2e-all` (143/143), `codemap-check` `PASS`.

## 2026-12-22 — TASK-072 project tasks list, board and create (Batch 02 Wave 2.6)

- Worker child (Claude Opus 5.5 `high`, worktree `task-072`) stopped by the
  workflow timeout; a finisher completed the checks. Integrated by `p1` through
  `RUN-20261222T011251Z-17031723` (R2, boundary `PASS`). `features/project-tasks/`:
  validated URL search (`view`, `status`, `assignee`, `priority`, `q`, `task`)
  surviving refresh and Back; `DataTable` from 768 px and kit `TaskCard` below;
  board from 1024 px (Backlog → Done, Canceled behind a toggle, loaded counts);
  moves only through the transition command (Move to menu for keyboard and
  touch, native drag on fine pointers, gated targets open `TASK-068`'s
  `TaskTransitionDialog`, disallowed targets disabled with the reason); New task
  for anyone who sees the project, assignment fields only when the API grants
  them; one Idempotency-Key per form.
- `p1` patches: `app-boot.spec.ts` (Tasks tab `hasScreen` + ready; the
  placeholder screenshot loop dropped, no placeholder route remains),
  `project-overview-screen.spec.ts`, `shell-navigation.spec.ts`. `expand-scope`
  `features/shell/shell-pages.tsx`: `ShellNotAvailableYet` deleted (no callers).
- Carried: board column headings share one muted dot (cards carry their own
  status dot); shell-wide advisory gate warnings unchanged.
- Checks on `main`: `project-tasks-e2e`, `project-tasks-ui-gate`,
  `app-boot-e2e` (x3), `project-check`, `e2e-all` (151/151), `shell-ui-gate`,
  `project-overview-ui-gate`, `codemap-check` `PASS`.

## 2026-12-22 — TASK-073 UI-06 blockers and comments (Batch 02 Wave 2.6)

- Worker child (Claude Opus 5.5 `high`, worktree `task-073`) stopped by the
  workflow timeout after its checks; a finisher confirmed the full run (140/140
  started after the last source change) and wrote the evidence. Integrated by
  `p1` through `RUN-20261222T014822Z-f33316ea` (R2, boundary `PASS`).
  `features/task-detail/`: `TaskBlockersSection` between checklist and evidence
  (unresolved first with Required/Critical text labels, owner, impact, next
  action, follow-up date and open age; resolved collapsed with the reason;
  Raise, Mark mitigating and Resolve dialogs); the transition dialog reloads
  the task on `REQUIRED_BLOCKER_OPEN` and names the blocking blocker; kit
  `CommentThread` (append-only, mentions, replies) after activity.
- Lane 1 (supervisor decision): the blocker API has no `allowedActions`, so
  `blockerRights` in `task-detail-model.ts` mirrors `blocker-authority.ts` from
  API fields only (leader = `task.allowedActions.assign`, assignee/reviewer,
  owner/raiser, writable lifecycle); nothing is offered while the project is
  unknown; the server still decides and refusals render inline.
- Carried: add `allowedActions` to the blocker API and drop the client mirror;
  the task-detail sheet now has more than 8 content sections at 1366/1536 px
  (advisory `section-count`; Lane 2 collapsible sections if reading suffers);
  `useAllProjectBlockers` follows every page (`// lazy:` ceiling).
- Checks on `main`: `task-collab-e2e`, `task-detail-e2e`, `task-detail-ui-gate`,
  `task-collab-ui-gate`, `project-tasks-e2e` (shared dialog), `project-check`,
  `e2e-all` (155/155), `codemap-check` `PASS`.

## 2026-12-22 — Wave 2.6 end gate (Batch 02)

- On `794c103` (`TASK-071`, `TASK-072`, `TASK-073`): `project-check --full`
  VERIFIED 4/4, `codemap` 538/538, ledger VERIFIED, `ci-local` PASS, full
  Playwright 155/155, full UI gate 616 PASS, 0 FAIL. The first Wave 2.6 workflow
  hit its 90-minute limit with all three children mid-check; finishers resumed
  from the progress files (workflow limit for later waves: 3 h).

## 2026-12-22 — REPAIR-ACTIVITY-ORDER: same-second task activity order (Batch 02 Wave 2.7)

- Found by the `TASK-074` daily-loop scenario: `task_activity.created_at` has
  whole seconds and ids are random UUIDs, so the check-in auto list picked a
  random "last status" when a resubmit and an accept fell in one second (probe:
  8 accepted tasks listed as ready/in review/in progress/done at random); the
  task activity feed had the same tie order. Fixed through
  `RUN-20261222T032630Z-b29ca6d8` (R3) rather than adding a wait to the gate
  spec (`TASK-074` Escalation Conditions).
- `checkin-read.ts` and `task-read.ts` tie-break by SQLite `rowid` (insert-only
  table, so insertion order; `// lazy:` upgrade = an explicit sequence column);
  the activity cursor keeps (`created_at`, `id`), resolves the cursor row's
  `rowid` within the same task, and its signed sort tag is now
  `created_at:desc,rowid:desc`. Tests in `checkin-api.test.ts` and
  `task-api-read.test.ts` use ids that sort against insertion order; both fail
  on the old code.
- Review `antigravity/gemini-4-neon` `high`: `APPROVE` (Lows: sort tag, cursor
  lookup scope) and delta `APPROVE`; its `CODEMAP.md` nit was applied after the
  delta, which staled the required checks (re-run, then the approval re-recorded
  for the same reviewed code).
- Carried: `update-suggestions.ts` keeps (`created_at`, `id`) (done-only rows,
  no wrong result); inbox, draft-update and invitation lists order same-second
  rows by id (stable paging, display order only).
- Checks: `checkin-integration`, `task-read-integration`, `integration-all`,
  `project-check`, `e2e-all`, `codemap-check` `PASS`.

## 2026-12-22 — TASK-074 attempt 1 rejected by the visual verdict; TASK-075 queued

- Gate pre-pass on `5c928c9` (`RUN-20261222T043145Z-57cc5f88`, closed `FAIL`
  with no check recorded): `daily-loop` 5 consecutive runs 7/7, Playwright
  162/162, UI gate 658/658. 94 PNGs (Batch 02 groups at 390 and 1366 px) went to
  two `antigravity/gemini-4-neon` `high` reviewers: 43/43 accepted
  (`project-tasks`, `project-updates`, `task-collab`, `task-detail`), 11 of 51
  rejected in `daily-loop`, `inbox`, `my-work` and `shell`.
- Defects, confirmed in source: Sonner keeps its 16 px mobile offset under the
  56 px tab bar; `inbox-page.tsx` shows `All read` from the count query while
  the list loads or fails; the My Work e2e `unroute` passes a new function, so
  its `promptOpen: true` override leaks into later captures (the API never
  sends `promptOpen` with a check-in); `TableCell` `whitespace-nowrap` defeats
  the title `line-clamp-2` and lets the due date overlap the next cell.
- Not weakened (`TASK-074` escalation): `TASK-075` reopens `TASK-070`–`072` and
  the toaster; the documentation drafts of attempt 1 wait outside the tree.
  Finished `TASK-063`–`073` archived to `docs/archive/TASKS-2026-12-22.md`
  (`TASKS.md` budget).

## 2026-12-22 — TASK-075 Batch 02 visual-gate fixes (Wave 2.7)

- `RUN-20261222T053254Z-50b215ce` (R2, `p1`), after the first `TASK-074`
  visual verdict. `sonner.tsx` reads `--toaster-offset-bottom`, which
  `index.css` raises above the mobile tab bar while it is shown (`:has`), so a
  toast never covers a tab; `inbox-page.tsx` shows `All read`/`N unread` only
  once the tab's list has loaded; `checkin-card.tsx` opens the 16:30 prompt only
  without a check-in, and `my-work-screen.spec.ts` now removes its `promptOpen`
  override by the same predicate and handler (the leak behind the rejected
  captures); the task table title and due cells may wrap (`TableCell` is
  `whitespace-nowrap`), so a long title clamps to two lines with an ellipsis.
- New e2e checks: toast box above the tab bar with every tab centre hittable
  (390 px), Inbox status empty while the list is held or failed, no prompt
  beside a stored check-in, and no overflow or clipped element in the owner's
  long-title row (1366 px, expanded sidebar). Mutation probes 5/5 caught (the
  first title probe passed the box checks, so the test gained a clipped-element
  check), restored by hash.
- Checks: `inbox-e2e`, `my-work-e2e`, `project-tasks-e2e`, `project-check`,
  `e2e-all`, `ui-gate-all`, `codemap-check` `PASS`.

## 2026-12-22 — TASK-074 Batch 02 gate PASS (attempt 2)

- `RUN-20261222T064531Z-34be063d` on `8b57bd7` (R2): the worker's
  `daily-loop-exit.spec.ts` (7 serial steps; probes 3/3 caught) plus the
  Batch 02 evidence summary, spec 12 "Batch 02 scenario status" (Verified
  local or Deferred rows only), `ARCHITECTURE.md` current system and
  `CODEMAP.md`.
- Checks: `daily-loop-e2e`, `integration-all`, `project-check`,
  `codemap-check` (539/539), `ci-local`, `e2e-all` (164), `ui-gate-all`
  (658/658), `md-links`, `ledger-verify` `PASS`; boundary `PASS`.
- Visual verdict attempt 2 (two `antigravity/gemini-4-neon` `high` reviewers,
  94 fresh PNGs): ACCEPT 51/51 and 43/43, each attempt 1 defect confirmed gone.
  Lows carried into Batch 03 (listed in the summary).
- Lesson: e2e that reshapes an API response must remove the route with the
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
