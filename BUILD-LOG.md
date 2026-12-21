# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

Older entries: [`docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`](docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md), [`docs/archive/BUILD-LOG-2026-12-19-predev.md`](docs/archive/BUILD-LOG-2026-12-19-predev.md) , [`docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md`](docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md) and [`docs/archive/BUILD-LOG-2026-12-20-batch-01.md`](docs/archive/BUILD-LOG-2026-12-20-batch-01.md).

## 2026-12-20 — TASK-053 Batch 01 visual-gate fixes

- Worker child (ACP `antigravity/claude-opus-5-5` `high`, worktree `task-053`;
  its session hit the provider limit after its own `ui-gate-all` 192/192 PASS);
  integrated by `p1` through `RUN-20261220T123930Z-aeeca662` (R2).
- `button.tsx`: disabled buttons are `text-muted` on `muted` with no opacity
  reduction (`cursor-not-allowed`, `pointer-events-none` kept; `link` stays
  transparent); `outline` uses the `control-boundary` border. `select.tsx`: the
  value truncates with an ellipsis before the chevron; disabled trigger and items
  use the muted tokens. Redundant local overrides removed in
  `offboarding-fields.tsx` and `directory-toolbar.tsx`.
- `ui-primitives-states.spec.ts` measures computed styles on real screens
  (assign conflict, workspace refreshing, outline Refresh, long new-owner label
  at 390 and 1366 px). `p1` probes 3/3 caught (opacity back, outline border
  removed, select truncate removed), restored by hash.
- First `e2e-all` record FAILED (two tests): the new member-admin test could not
  find its member because the full run fills more than the directory's first
  page (shared `openMemberAction` reads page 1 only); fixed with a paging helper
  inside the spec. `project-directory-ui` peek/Back failed once and then passed
  4/4 repeats and inside the next full run (107/107): recorded as a flake to
  watch, not fixed.
- Carried to Batch 02 (`TASK-059`): `disabled:opacity-50` still in `input`,
  `textarea`, `checkbox`, `dropdown-menu` items, `label`, `tabs`, `sidebar` and
  the `select` chevron; shared `member-admin-fixture.ts` `openMemberAction` should
  page like the spec helper.

## 2026-12-20 — TASK-048 second attempt rejected (offline Retry boundary)

- `TASK-048` (`RUN-20261220T134510Z-24c332e2`) on `09bd3c6`: pre-pass `e2e-all`
  107/107 and `ui-gate-all` 192/192; 52 PNGs re-rendered on the commit. The
  independent visual verdict (`antigravity/gemini-4-neon` `high`, pinned subagent)
  accepted the three `TASK-053` fixes but REJECTED `pwa/offline-390` and
  `pwa/offline-1536`: `public/offline.css` gives the Retry outline control the
  `#E2E8F0` hairline instead of the `#7C8CA3` control boundary (`docs/spec/03`:
  decorative dividers are not control boundaries). The static page is outside the
  React `Button`, so `TASK-053` could not reach it.
- Per the contract escalation the run closed `FAIL` with no check recorded, the
  draft gate documents were set aside again (now against `09bd3c6`), and
  `TASK-043` is reopened (new run, same contract) for the boundary fix, the
  `PRECACHE_REVISION` bump its spec enforces and an assertion on the computed
  border. `TASK-048` re-runs on the next final commit.

## 2026-12-20 — TASK-043 reopened: offline Retry control boundary

- `p1` run `RUN-20261220T141922Z-1a38c0f6` (R3, same contract): `public/offline.css`
  Retry border `#E2E8F0` → `#7C8CA3`; `public/sw.js` `PRECACHE_REVISION`
  `37f60fd8e8fe5035` (demanded by the revision test, so installed clients re-precache);
  the offline navigation test asserts the computed border on all four sides at 390,
  1366 and 1536 px; offline PNGs re-captured. Probes 2/2 caught (`p1`), reviewer
  probe 1 caught, all restored by hash.
- Review `antigravity/gemini-4-neon` `high` `APPROVE`; Info carried: no explicit
  `:active` style on `.offline-retry` (`docs/spec/03` pressed = muted), border
  style/width not asserted separately.

## 2026-12-20 — TASK-048 Batch 01 gate PASS (third attempt)

- `RUN-20261220T143023Z-4b515702` (R2) on `7ae0c59`: pre-pass and recorded
  `e2e-all` 107/107, `ui-gate-all` 192/192, `project-check --full`, `codemap`
  365/365, md-links, unwrapped `ci-local`, ledger verify. 52 PNGs re-rendered.
- Visual verdict 3: the Antigravity Gemini pool answered "Individual quota
  reached" (Neon, then Hydrogen; reset in about 12 h), so the `DEC-031` (4)
  tertiary reviewer `9router-fantastico/cc/claude-fable-5-2` (`high`, fresh
  context) judged all 52 screenshots: `ACCEPT`, all eight groups. Recorded in the
  summary as weaker on cross-family independence than attempts 1–2. Its Low notes
  (danger `/90` tints in `alert.tsx` and destructive hover, team-remove refusal
  title, count-link affordance, duplicate `Reset filters`) join `TASK-059`.
- Batch 01 delivered `TASK-032`–`TASK-053` plus the `TASK-043` reopen; evidence in
  `docs/evidence/batch-01/summary.md`; spec 12 "Batch 01 scenario status".
- Until the Gemini quota resets, Batch 02 R3 reviews use the same tertiary
  fallback, recorded per run in `review-boundary`.

## 2026-12-20 — Batch 02 contracts queued

- Batch 01 contracts archived to `docs/archive/TASKS-2026-12-20-c.md`; Batch 01
  build-log entries up to the Wave 1.7 gate moved to
  `docs/archive/BUILD-LOG-2026-12-20-batch-01.md` (`DEC-031` (6)).
- Batch 02 tranche A (`TASK-054`–`062`, Waves 2.0–2.2) in `TASKS.md`; tranche B
  (`TASK-063`–`071`) staged in `docs/research/2026-12-20-batch-02-tranche-b.md`.
  Lane decisions `B02-L2-01`–`22` and `B02-L1-01`–`07` summarized in
  `docs/spec/09` (Batch 02 daily-execution rules); spec 12 AC-02 notes that
  in-app inbox rows are written synchronously in Batch 02.

## 2026-12-20 — TASK-054 domain schema v2, migration `0005` (Batch 02 Wave 2.0)

- Worker child (Claude Opus 5.5 `high`, worktree `task-054`); integrated by `p1`
  through `RUN-20261220T163626Z-ff33a2ca` (R3). The first run
  `RUN-20261220T161511Z-fabb97dd` closed `FAIL`: `p1` committed (`03a176b`) before
  `finish`, whose stale-check refusal was hidden by piping the wrap-up into `tail`;
  HEAD moved, so the code was reverted (`ef0061d`) and re-applied byte-identically
  (diff sha256 `e0943b85471a05b3`) under the new run with the same review. The
  wrap-up script now stops on a refused `finish`.
- `0005_domain_schema_v2.sql` is generated by `drizzle-kit` (no hand edits) and
  create-only: `task`, `task_checklist_item`, `task_evidence`, `task_activity`,
  `blocker`, `comment`, `comment_mention`, `project_update`,
  `project_update_revision`, `project_update_task`, `daily_checkin`,
  `daily_checkin_task`, `notification` in `src/db/execution-schema.ts`.
  Beyond the contract it adds: notification kind ⇔ `action_required`
  (`B02-L2-17`), recipient ≠ actor, reply ≠ self, `follow_up_date` NOT NULL.
- Checks: `0000`–`0005` from scratch and `0005` over a `0004` database with
  Batch 01 rows unchanged; `execution-schema` 87/87 (named rejections);
  `FOREIGN KEY constraint failed` in the `d1-schema` run 1 before / 1 after,
  only the deliberate `0004` rollback test. `guard-column-checks` is the
  structural net for 22 of 24 `*_at` CHECKs (reviewer probe B), now recorded.
- Review `9router-fantastico/cc/claude-fable-5-2` `high` (`DEC-031` (4)
  tertiary; Gemini pool at quota) `APPROVE`. Carried Lows: `project_update_revision`
  period/summary bounds untested (its `period_*` columns are outside the guard
  scan); per-case constraint names in the blocker resolution tests;
  `blocker_critical_check`, empty `next_action`/`url` and NOT NULL untested;
  child `project_id` equality needs builder tests in `TASK-057`/`060`–`064`.
  Info: notification CHECKs will need a table rebuild for Batch 03 system
  reminders; `task_activity` has no sub-second order (`TASK-065`);
  `task.title_normalized` index decision in `TASK-060`; duplicated
  `inList`/`calendarDateCheck` helpers.

## 2026-12-20 — TASK-056 test and secret hygiene carries (Batch 02 Wave 2.0)

- Worker child (Claude Opus 5.5 `high`, worktree `task-056`); integrated by `p1`
  through `RUN-20261220T163936Z-60b2dbd5` (R4).
- `requireSecret` moved unchanged into `src/lib/auth/require-secret.ts`; both
  `create-auth.ts` and `src/lib/api/cursor.ts` use it (cursor still `503`); a
  parity test pins equal accept/refuse answers. `tests/integration/tsconfig.json`
  includes `../helpers/**/*.ts` (Node-only `seed-cli.ts` stays under
  `tsconfig.node.json`). TASK-034 guard nits fixed, each with one failing snippet.
- FK log noise: nothing to remove. Full integration 1 line before (TASK-054 tree,
  code identical to `0cfb0f4`, 995 tests) and 1 after (1000 tests), only the
  deliberate `0004` rollback test. The ~33 Batch 01 "noise" lines are
  upload-abort `uncaught exception` lines, out of scope.
- `OBSERVABILITY.md` gets its first runbook entry, `api-request-id`.
- Review `cc/claude-fable-5-2` `high` (`DEC-031` (4) tertiary, no shell; `p1`
  ran its B1–B5 probes, all caught) `APPROVE`. Its two Lows were fixed after the
  verdict with its own smallest fix and the checks re-recorded: parity-test
  titles printed the (synthetic) secret value; the runbook named the cursor line
  instead of `auth gate failed closed` / `unhandled worker error` as the
  bad-secret symptom. Info carried: `guard-bindings` ignores the legacy `site`
  section and depends on key order; `satisfies`/`<T>`/`.apply`/`.bind` lack own
  snippets; `files.ts` "size differs" log line not listed in the runbook.

## 2026-12-20 — TASK-055 Batch 02 routes, project tabs and polish (Wave 2.0)

- Worker child (Claude Opus 5.5 `high`, worktree `task-055`); integrated by `p1`
  through `RUN-20261220T165308Z-0a93c365` (R2). Sole Batch 02 `routeTree.gen.ts`
  writer: `/app/updates`, `/app/tasks/$taskId`, `/app/projects/$projectId/tasks`
  and `/updates` show "Not available yet"; `/app/projects/$projectId` is a layout
  (`features/project-tabs/project-layout.tsx`) with text tabs and the neutral
  not-found for any `404`, also on a background refetch. Nav adds My Work, Inbox,
  Updates; a not-found hides the header title. `src/app/lib/format.ts`;
  neutral tooltip; unlayered `:focus-visible` ring with `scroll-padding-top`;
  44 px Retry below 768 px. Fixed: the Projects back link was `aria-current` on
  every project page. Worker probes 8/8.
- Scope expansion: `project-directory-ui.spec.ts` waits for
  `data-project-state=ready` before `goBack()` (the known peek/Back race; the new
  lazy layout chunk widened it). `--repeat-each 3`: peek/Back 3/3; the create
  test fails on repeats only because the fixture is not reset between them.
- Carried to `TASK-059`: `project-format.ts`, `overview-format.ts` and
  `member-admin-queries.ts:239` still use their own date formats; the fixed
  mobile tab bar can cover a focused element near the bottom; unused
  `src/app/not-available-yet.tsx`; tooltip `animate-in` classes are inert without
  `tw-animate-css` (no new dependency in Batch 02).

## 2026-12-20 — Wave 2.0 end gate (Batch 02)

- On `de5e5a6` (`TASK-054`, `TASK-056`, `TASK-055`): `project-check --full`
  VERIFIED 4/4, `codemap` 380/380, ledger VERIFIED, unwrapped `ci-local` PASS,
  full Playwright 112/112, full UI gate 200 snapshots, 0 FAIL.

## 2026-12-20 — TASK-057 guarded writes for daily execution (Batch 02 Wave 2.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-057`); integrated by `p1`
  through `RUN-20261220T185534Z-97609a2b` (R3). The guard allowlists the seven
  execution roots and six children (columns match `0005`; a child's task,
  project, version and actor come from the root row, never the request); seven
  root conditions (`actor_sees_project`, `eligible_task_member` ≤ 20,
  `project_accepts_task_writes`, `task_in_statuses`, `task_has_ready_evidence`,
  `task_criteria_satisfied`, `task_no_open_required_blocker`) are ANDed into
  the write's SQL and re-checked after a rejection; `loadVisibleTask`;
  `src/lib/execution/` activity and notification builders; five empty
  `/api/v1` sub-apps (`worker/{tasks,blockers,comments,updates,inbox}.ts`).
  Worker probes 7/7; full integration 1124/1124 on the reviewed tree.
- Review `cc/claude-fable-5-2` `high` (no shell; `p1` ran A1–A5, B1–B6 and the
  URL parity probe, all probes caught) `REQUEST_CHANGES`, then `APPROVE` on
  re-check. Fixed: Medium, `routing-execution-modules.test.ts` asserted every
  sub-app has no route, which TASK-060–064 could not edit (now an unrouted
  six-segment path per module); Low, the SQL URL rule accepted `user@host`,
  `user:pw@host`, NBSP and U+2028 that `isReadyEvidence` rejects (now
  `httpUrlSql` + full JavaScript `\s` set, 16-row parity table). A 25-character
  GLOB class failed in D1 ("LIKE or GLOB pattern too complex"): non-ASCII
  whitespace is one `instr` per code point.
- Carried to endpoint lanes (also in `ARCHITECTURE.md`): the execution
  conditions are opt-in per caller, so TASK-060–064 attach `actor_sees_project`
  and tie each `eligible_task_member` to the user written; a composite step on
  an execution table can carry no execution condition today, so a bulk-edit
  lane must add a composite kind first; `daily_checkin_task.task_id`,
  `comment.reply_to_comment_id` and `task_evidence.file_revision_id` are
  FK-only (TASK-062–064 scope them; TASK-063 only files the actor uploaded and
  rejects control characters in evidence URLs, since `GLOB` stops at NUL).
  Info: the parity table covers 4 of 19 non-ASCII whitespace code points;
  activity `from_status`/`to_status` are caller-stated; a duplicate check-in is a
  generic `row` error; audit/outbox payloads carry free text, decide ids-only
  before the Batch 03 dispatcher; `actor_sees_project` duplicates the TASK-050
  predicate (TASK-058 adds a file copy; one shared export is a follow-up).

## 2026-12-20 — TASK-058 project-scoped file downloads (Batch 02 Wave 2.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-058`); integrated by `p1`
  through `RUN-20261220T191806Z-ddd22d0b` (R3). `/files/*` serves a live file
  only to its creator, the `owner` or an active member who sees a project where
  it is task evidence (withdrawn included), decided in one D1 statement
  (`src/lib/files/file-read-scope.ts`); anyone else gets the unknown-id `404`
  with the same D1 work and no R2 read. Replace and tombstone keep
  uploader-or-leader, and a Director/CTO must also read the file, in the gate
  and in the SQL of reserve, attach and tombstone. Lane 2: any non-reader gets
  `404` instead of `403`; leaders no longer modify a Staff member's unattached
  upload (`owner` still can). Scope expansion (owner-approved Option A):
  `member-admin-remove.test.ts`. Index plan all `SEARCH`, local p95 ≈ 1 ms;
  worker probes 8/8; full integration 1168/1168 with `TASK-057`.
- Review `cc/claude-fable-5-2` `high` (no shell; `p1` ran its P1–P4 and the
  spent-key behaviour probe, all probes caught) `APPROVE` with two Lows, fixed
  after the verdict and re-checked `APPROVE`: a reused spent idempotency key
  told a hidden file (`404`) from an absent id (`409 PAYLOAD_MISMATCH`), now
  `404` before the receipt unless the caller's own receipt names the file (new
  test, probe caught); `ARCHITECTURE.md` row 75 gate order.
- Carried: the TASK-050 predicate now has three copies (`projectVisibility`,
  TASK-057 `projectVisibleToMember`, `file-read-scope.ts`); parity is tested
  only against `projectVisibility`, so one shared SQL export is due before
  another copy; `TASK-063` must restrict file evidence to files the actor
  uploaded, since evidence grants project read. Info: budget no-scan regex
  omits `file_object`/`project`; CTO leader path and the HTTP answer after the
  reserve/attach team-removal race are untested; p95 values are local timer
  resolution; spent-key replace on an unknown id untested; `file-upload.ts`
  header and `gateFileMutation` comments give the short gate order.

## 2026-12-20 — TASK-059 Batch 01 screen carries (Batch 02 Wave 2.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-059`); integrated by `p1`
  through `RUN-20261220T193222Z-37afdf42` (R3). Every feature date goes through
  `lib/format.ts` (`project-format.ts`/`overview-format.ts` replaced by
  `project-display.ts`/`overview-definitions.ts`); role names only via
  `ROLE_LABELS` (lowercase `owner` everywhere); the denied directory hides
  search, filters and New project; the filtered-empty state holds the one
  Reset filters; the invalid recovery link offers Back to sign in; offboarding
  dialogs show a not-owner state (owned-projects `403`, Close only) and keep
  submit disabled with a one-line reason after a `409` with no newer version;
  no primitive under `src/components/ui/` uses `opacity-`; solid danger
  hover/pressed; offline Retry states. Worker probes 9/9.
- `p1` added: `assign-owner-dialog.tsx` disabled owner rows are muted, not
  faded (unit scan for disabled-state opacity in the six feature dirs, probe
  caught).
- Review `cc/claude-fable-5-2` `high` (no shell; `p1` ran its measurement
  probe) `APPROVE`. Medium found and fixed during review: the full WIB instant
  was clipped in the 19% Updated column at 1024–1199 px with the sidebar
  expanded (1024 px: 158 px text in a 136 px cell, table scrolled 751/718);
  `UpdatedText` now wraps only between date and time (text unchanged), with a
  1024/1100 px e2e check (probe caught at overflow 34 px). The first version of
  that check counted `<time>` client rects (3 for two spans) and failed on the
  real code; line boxes are now counted from `Range` rects. Low 1 fixed after
  the verdict (re-check `APPROVE`): a second no-newer-version test drives
  Change role and Reinstate (probes on both dialogs caught). The new
  offboarding one-line check tolerates sub-pixel heights (failed once at
  20.00003 px). The ledger refused the first `PASS` because
  `docs/evidence/task-059/` was written after the checks (it is in the task's
  surface): write evidence before the final recorded run.
- Final tree: the 8 required checks `PASS`; full Playwright 116 passed,
  1 flake (`project-overview-screen.spec.ts:603`, toast not found after a
  successful assignment; `--repeat-each 3` 24/24, then 8/8);
  `ui-gate-project-overview` `PASS`, 206 gate snapshots; `project-check`
  VERIFIED. Earlier flake: `project-overview-screen.spec.ts:451` (refetch 404,
  24/24 on repeat). Evidence: `docs/evidence/task-059/` (42 screens, 11
  ui-primitives, `verification.md`).
- Carried (Lows/Info): `DISABLED_OPACITY` misses `peer-disabled:`,
  `group-disabled:`, `data-[disabled]:` and stacked variants;
  `format-usage.test.ts` misses destructured/indexed `Intl.DateTimeFormat`,
  `toDateString()` and role names in JSX text; the mobile filter sheet keeps
  its own Reset filters; `button.tsx` hovers still use `bg-primary/90` and
  `bg-secondary/80`; "No newer version found" also shows when the reload
  itself failed; `formatWibInstant` throws on an impossible instant; the
  one-line/two-line checks depend on test-machine fonts; two Batch 01/02 e2e
  flakes above (`:451`, `:603`).

## 2026-12-20 — Wave 2.1 end-gate repair (TASK-059 second run)

- The Wave 2.1 end gate on `51ab7a6` failed `project-overview-screen.spec.ts:603`
  twice in a row: the "Accountable owner assigned." toast never rendered. Root
  cause (pre-existing since `TASK-046`): `useOwnerCommand`'s own `onSuccess`
  awaits three invalidations; when the project refetch lands first,
  `needsOwner` turns false, the page closes the dialog and unmounts
  `AssignOwnerForm`, and TanStack Query 5 skips `mutate(…, { onSuccess })`
  callbacks of an observer without listeners (`mutationObserver.js:158`).
  Invariant: a command's success feedback must not depend on the submitting
  form staying mounted; use `mutateAsync` (the 10 other call sites already do).
- `p1` through `RUN-20261220T222506Z-c227e077` (R2, `diff-risk` R2):
  `assign-owner-dialog.tsx` now awaits `mutateAsync`; a new e2e holds the
  member-directory refetch until the dialog has closed, then requires the toast
  (`--repeat-each 5` 5/5; the committed pre-fix dialog fails it, restore
  hash-ok). `e2e-project-overview`, `ui-gate-project-overview`, `project-check`
  `PASS`.
- `ci-local` failed on the same gate with `Invalid cross-device link`: `/tmp` is
  tmpfs and its `git clone --local` hardlinks objects; the gate rerun sets
  `TMPDIR` on the home filesystem.
- Gate rerun on `a8af115`: `project-overview-screen.spec.ts:451` failed (third
  time overall; 3 tests after it did not run). A test race, not a product bug:
  the trace shows the focus event fired ~23 ms after the Overview remount
  refetch left, before the test's 404 route; TanStack Query joins a focus
  refetch to a fetch in flight, so no 404 request was ever sent (only
  `/api/v1/me` refetched). Second repair run
  `RUN-20261220T230514Z-dc45cf0b` (R1, test only): the test repeats the focus
  event until a refetch passes the route, then requires 404 (`--repeat-each 5`
  5/5; with the remount refetch held 800 ms the old test times out and the new
  one passes 3/3). `e2e-project-overview`, `ui-gate-project-overview` `PASS`.
  The `ci-local` retry still used `/tmp`: the `TMPDIR` edit and the gate start
  ran in one parallel batch, so the gate read the old script.

## 2026-12-21 — Wave 2.1 end gate (Batch 02)

- On `43d2447` (`TASK-057`, `TASK-058`, `TASK-059` and two `TASK-059` repair
  runs): `project-check --full` VERIFIED 4/4, `codemap` 400/400, ledger
  VERIFIED, `ci-local` PASS (`TMPDIR=$HOME/.cache/ci-local-tmp`: `/tmp` is
  tmpfs and `git clone --local` cannot hardlink across devices), full
  Playwright 118/118, full UI gate 412 PASS, 0 FAIL.

## 2026-12-21 — TASK-060 task create, edit, assignment and read Web API (Batch 02 Wave 2.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-060`); integrated by `p1`
  through `RUN-20261221T005344Z-3e8c5dee` (R3), byte-identical to the worktree.
  `worker/tasks.ts`: create, `PATCH`, assignee, project list (priority, due
  date nulls last, `id`; tuple cursor), detail (checklist, evidence, blocker
  summaries, `blocked`, `needsReassignment`, `allowedActions`), activity and
  people (names only). Every write carries `actor_sees_project`,
  `project_accepts_task_writes` and one `eligible_task_member` per assignee and
  reviewer written. `cursor.ts` gained additive tuple sort values (≤ 4 scalars,
  shape-checked); scalar cursors unchanged. Worker probes 12/13 (the survivor,
  the SQL-side unassign-in-`backlog` condition alone, is redundant behind the
  version pin per review).
- Lane 1: no `task.title_normalized` index; `q` is `instr` inside one project
  over `task_project_id_status_idx` (no table scan; local p95 6.0 ms over 2,000
  tasks, 750 ms budget). Closes the TASK-054 Info item.
- Review `antigravity/gemini-4-hydrogen` `high` `APPROVE` (no Critical/High/
  Medium). Carried Lows: no test that `q` treats `%`/`_` literally; no
  multi-page `people` cursor test. Info: a Staff creator's retry after a
  leader triages the task gets `403` instead of a replay (access is rechecked
  before replay, per `docs/spec/07`). Integration runs print workerd "Network
  connection lost" lines (known upload-abort noise, untraced).
- `p1` wrote the `CODEMAP.md` entries and the `ARCHITECTURE.md` Task API threat
  row (the worker supplied none). Checks on `main`: `task-api-tests`,
  `perm-tests`, `d1-mutation-tests`, `project-check` `PASS`.

## 2026-12-21 — TASK-061 blocker raise, mitigate and resolve Web API (Batch 02 Wave 2.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-061`, two rounds);
  integrated by `p1` through `RUN-20261221T010445Z-63121624` (R3),
  byte-identical to the worktree. `worker/blockers.ts`: raise on a task,
  `PATCH` (edit or `open` → `mitigating`), resolve with a reason, project list
  through the predicate. Raise carries `actor_sees_project`,
  `project_accepts_task_writes`, `task_in_statuses` and `eligible_task_member`
  for the owner written; `blocker_assigned` only to a non-actor owner; follow-up
  date is a WIB calendar date not before today (`DEC-013`).
- Review round 1 `antigravity/gemini-4-hydrogen` `high` `REQUEST_CHANGES`.
  High: the resolved-is-final check ran only when `expectedVersion` equalled
  the fresh read, so a crafted future version racing a concurrent resolve could
  edit or re-resolve a resolved blocker. Fixed: an `expectedVersion` ahead of
  the fresh read is `409` before any write, and a CHECK failure on a resolved
  row maps to `BLOCKER_RESOLVED`; prepare/commit race tests. Low 1 fixed: a
  committed raise or `PATCH` for "today" retried after WIB midnight replays its
  receipt. Test gaps closed (idempotency conflicts, page 2 after team loss,
  closed-task edits, canceled-task raise). Round 2 `cc/claude-fable-5-2` `high`
  (`DEC-031` (4) tertiary; Hydrogen hit its quota at 00:58Z) `APPROVE`.
  Worker probes 15/15 over both rounds.
- Accepted (in `ARCHITECTURE.md`): raise authority is checked on a fresh read,
  not in SQL (no guard kind); two concurrent identical first resolves across a
  1-second tick get `PAYLOAD_MISMATCH`; the future-version rule assumes primary
  reads (revisit if D1 read replication is enabled). Carried Low (both
  reviews, also `TASK-060`/`062` and Batch 01 services): an unknown body key
  named like an `Object.prototype` member makes the field-error accumulator
  throw, so the request gets `503` instead of `422` (no write, no leak); one
  shared repair run follows `TASK-062`. Rule slip: the worker ran
  `git reset -q` (index only) in round 1; disclosed, no file affected.
- Checks on `main` (with `TASK-060` routes present): `blocker-api-tests`,
  `perm-tests`, `d1-mutation-tests`, `project-check` `PASS`.

## 2026-12-21 — TASK-062 task and update comments with mentions Web API (Batch 02 Wave 2.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-062`, two rounds);
  integrated by `p1` through `RUN-20261221T011535Z-db6d04de` (R3),
  byte-identical to the worktree. `worker/comments.ts`: `GET`/`POST` on
  `/tasks/:taskId/comments` and `/updates/:updateId/comments`; append-only
  plain-text bodies stored verbatim; threads oldest first with nested replies;
  signed cursor bound to actor and parent; predicate on every page.
- Lane 1 scope extension (approved by `p1`, option A): two additive create-only
  guard kinds on `comment` in `guarded-root-conditions.ts`,
  `comment_parent_open` (task exists or update is `posted`; draft answers the
  unknown-id `404`) and `comment_reply_target` (top-level comment on the same
  parent, else `422`), ANDed into the root INSERT and re-checked after a
  rejection. Reason: `project_update.status` can return to `draft` in the DB,
  so a pre-check alone could be raced. Existing kinds, allowlists and SQL
  unchanged (all prior d1-mutation tests pass unchanged).
- Lane 2: any draft (own included) is `404`; bodies need one non-space
  character and refuse control characters other than tab/LF/CR and lone
  surrogates (`/\p{Cs}/u`; `isWellFormed` needs ES2024 `lib`); a repeated
  mention id is `422` and the message names nobody; a self-mention keeps its
  mention row without a notification.
- Review `cc/claude-fable-5-2` `high` (`DEC-031` (4) tertiary; Hydrogen hit
  its quota at 00:58Z before reviewing) `APPROVE`; the worker then fixed L1 (an
  unknown key named `constructor`/`__proto__` made the field-error accumulator
  throw, `503`; now a prototype-free map) and added the L2–L4/I2 tests (tie at
  a page break, non-ASCII verbatim round-trip, lone surrogate `422`, ineligible
  mention on a posted update); delta re-check `APPROVE`. Worker probes 17/18
  (the survivor removed a redundant second safeguard).
- Accepted (in `ARCHITECTURE.md`): replies per thread are not paged; the two
  guard kinds are opt-in per caller; same-second comments order by id;
  comments are accepted on completed or canceled projects; the posted-update
  rule lives in `comment-parent.ts` and the guard SQL. Carried: the stale
  comment at `execution-schema.ts:530`; pasted U+000B/U+000C soft breaks are
  refused, so the Batch 02 composer should normalise them.
- Checks on `main` (with `TASK-060`/`061` routes present): `comment-api-tests`,
  `perm-tests`, `d1-mutation-tests`, `routing-tests`, `project-check` `PASS`.

## 2026-12-21 — Repair: prototype-free field-error maps (Wave 2.2 carry)

- Carried from the `TASK-061`/`062` reviews. Worker child (Claude Opus 5.5
  `high`, worktree `repair-proto`); integrated by `p1` through
  `RUN-20261221T013045Z-0558a386` (R3), byte-identical to the worktree.
- Bug: an unknown JSON body key named after an `Object.prototype` member
  (`constructor`, `toString`, `hasOwnProperty`, or a raw `"__proto__"`) read
  an inherited value in the field-error accumulator, `.includes` threw, and the
  request answered `503 TEMPORARILY_UNAVAILABLE` instead of `422
  VALIDATION_FAILED`. Nothing was written and nothing leaked.
- Fix: the 8 accumulators in `project-create.ts`, `blocker-commands.ts`,
  `team-commands.ts`, `member-admin-request.ts` and `task-commands.ts` start
  from `Object.create(null)` and read own keys only (the `TASK-062` pattern);
  envelopes and messages unchanged. Task create, update and assign, team
  rename/add/remove and the member owner commands share these parsers.
  `zod` `flattenError` already uses an own-key check. The stale
  `replyToCommentId` JSDoc in `execution-schema.ts` now names the
  `comment_reply_target` guard (comment only, no migration).
- Tests: 12 cases (`constructor` and raw `__proto__`) on project create, task
  create, blocker raise and update, team create and member suspend, asserting
  `422`, the key by own keys and no write. Probes: the original bug is caught;
  two equivalent mutants survive (an unreachable guard-column mapper, and the
  redundant own-key read).
- Review `cc/claude-fable-5-2` `high` (`DEC-031` (4) tertiary; Hydrogen at
  quota) `APPROVE`. Carried, non-blocking: the 12 cases do not assert `ok` and
  `message` (L1); `GUARD_COLUMN_FIELDS[column]` still reads through a prototype
  but is unreachable from requests (I1); the browser envelope schema
  (`z.record`) drops a `__proto__` field error the app never sends (I2); the
  field-error helpers are duplicated in five files and six tests (I3).
- Checks on `main`: `field-error-api-tests` (plus `comment-api`),
  `d1-mutation-tests`, `project-check`, `codemap-check` `PASS`.

## 2026-12-21 — Wave 2.2 end gate (Batch 02)

- On `f3827a9` (`TASK-060`, `TASK-061`, `TASK-062` and the prototype-free
  field-error repair): `project-check --full` VERIFIED 4/4, `codemap` 433/433,
  ledger VERIFIED, `ci-local` PASS, full Playwright 118/118, full UI gate 412
  PASS, 0 FAIL. Batch 02 tranche A (`TASK-054`–`062`) is archived in
  `docs/archive/TASKS-2026-12-21.md`; tranche B (`TASK-063`–`074`) moved
  verbatim into `TASKS.md` (`DEC-031` (6)).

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
