# Batch 02 evidence summary — daily execution

Date: 2026-12-22 (WIB) · Scope: `TASK-054`–`TASK-075`, `REPAIR-PROTO-FIELD-ERRORS` and `REPAIR-ACTIVITY-ORDER` · Gate:
`TASK-074` · Local only ([`DEC-030`](../../../DECISIONS.md)) · Final Batch 02 code commit: `8b57bd7` (`TASK-074` adds
only the `daily-loop` spec and documentation on top)

Sources: `.delivery/runs/*.jsonl` (read only), `BUILD-LOG.md` and
[`BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md`](../../archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md),
`git log`, the gate pre-pass logs and the cross-family visual verdict below. Implementers were Claude Opus 5.5 (`high`)
worker children and `p1` (same model) for repairs and integration. Independent reviews ran on
`antigravity/gemini-4-neon`, `antigravity/gemini-4-hydrogen` or, while the Antigravity Gemini pool was at quota, the
`DEC-031` (4) tertiary `9router-fantastico/cc/claude-fable-5-2` (all `high`, each in a fresh context). No ChatGPT/OpenAI
model was used.

## Tasks

| Task | Requirement | Commit | Ledger run | Risk | Review | Result |
|---|---|---|---|---|---|---|
| `TASK-054` domain schema v2, migration `0005` | `AC-03` | `0cfb0f4` | `RUN-20261220T163626Z-ff33a2ca` (first run `RUN-20261220T161511Z-fabb97dd` closed `FAIL`: premature commit `03a176b`, reverted in `ef0061d`) | R3 | Fable `APPROVE` | `PASS` |
| `TASK-056` test and secret hygiene carries | `AC-19` | `1a7e2b4` | `RUN-20261220T163936Z-60b2dbd5` | R4 | Fable `APPROVE` (2 Lows fixed in run) | `PASS` |
| `TASK-055` Batch 02 routes, project tabs, polish | `AC-17` | `de5e5a6` | `RUN-20261220T165308Z-0a93c365` | R2 | not required (R2) | `PASS` |
| `TASK-057` guarded writes for daily execution | `AC-INT-04` | `fd831db` | `RUN-20261220T185534Z-97609a2b` | R3 | Fable `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-058` project-scoped file downloads | `AC-01` | `5f8b771` | `RUN-20261220T191806Z-ddd22d0b` | R3 | Fable `APPROVE` (2 Lows fixed, delta `APPROVE`) | `PASS` |
| `TASK-059` Batch 01 screen carries | `AC-17` | `51ab7a6`, `a8af115`, `43d2447` | `RUN-20261220T193222Z-37afdf42`; repairs `RUN-20261220T222506Z-c227e077` (toast race), `RUN-20261220T230514Z-dc45cf0b` (test only) | R3, R2, R1 | Fable `APPROVE` (first run) | `PASS` |
| `TASK-060` task create, edit, assignment, read API | `FR-04` | `176d443` | `RUN-20261221T005344Z-3e8c5dee` | R3 | Hydrogen `APPROVE` | `PASS` |
| `TASK-061` blocker raise, mitigate, resolve API | `FR-03` | `6e57004` | `RUN-20261221T010445Z-63121624` | R3 | Hydrogen `REQUEST_CHANGES` → Fable `APPROVE` | `PASS` |
| `TASK-062` task and update comments with mentions API | `FR-03` | `23e2926` | `RUN-20261221T011535Z-db6d04de` | R3 | Fable `APPROVE` (L1 fixed, delta `APPROVE`) | `PASS` |
| `REPAIR-PROTO-FIELD-ERRORS` prototype-free field-error maps | `FR-03` | `f3827a9` | `RUN-20261221T013045Z-0558a386` | R3 | Fable `APPROVE` | `PASS` |
| `TASK-063` task transitions, evidence, checklist API | `AC-03` | `019f1d0` | `RUN-20261221T024236Z-ff3c96e1` closed `FAIL` in `72b11f0`: committed while `finish` was refused for three stale checks (re-run `PASS` on `019f1d0`; procedure, not code) | R3 | Fable `APPROVE` (round 2) | `FAIL` (procedure); shipped tree verified |
| `TASK-064` project updates and daily check-in API | `AC-04` | `6d5cd30` | `RUN-20261221T031744Z-a652f075` | R3 | Hydrogen `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-065` inbox and My Work read API | `AC-14` | `048470f` | `RUN-20261221T033602Z-a38c7fa5` | R3 | Neon `APPROVE` | `PASS` |
| `TASK-067` daily-execution UI kit | `AC-17` | `dd5ab7a` | `RUN-20261221T043608Z-4ae0cc09` | R2 | not required (R2) | `PASS` |
| `TASK-066` synthetic seed v2 | `AC-03` | `f3591ba` | `RUN-20261221T045405Z-ddd7e038` | R3 | Neon `APPROVE` (M1 fixed, delta `APPROVE`) | `PASS` |
| `TASK-070` inbox screen and unread count | `AC-14` | `04a9a53` | `RUN-20261221T174224Z-0610e8b6` | R2 (effective R3: session test) | Neon `APPROVE` | `PASS` |
| `TASK-068` UI-06 task detail page and sheet | `UI-06` | `1c726a9` | `RUN-20261221T184842Z-7c0e1e18` | R2 | not required (R2) | `PASS` |
| `TASK-069` UI-04 project updates, roll-up, UI-01 daily sections | `UI-04` | `5176815` | `RUN-20261221T190806Z-81a1f06f` | R2 | not required (R2) | `PASS` |
| `TASK-071` UI-05 My Work and daily check-in | `UI-05` | `ecf0ac1` | `RUN-20261221T235350Z-d02f0136` | R2 (effective R3: session test) | Neon `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-072` project tasks list, board, create task | `FR-04` | `bf4b431` | `RUN-20261222T011251Z-17031723` | R2 | not required (R2) | `PASS` |
| `TASK-073` UI-06 blockers panel and comment thread | `UI-06` | `794c103` | `RUN-20261222T014822Z-f33316ea` | R2 | not required (R2) | `PASS` |
| `REPAIR-ACTIVITY-ORDER` same-second task activity order | `AC-04` | `5c928c9` | `RUN-20261222T032630Z-b29ca6d8` | R3 | Neon `APPROVE` (2 Lows fixed, delta `APPROVE`) | `PASS` |
| `TASK-075` Batch 02 visual-gate fixes (toast clearance, inbox status, check-in prompt, task table cells) | `AC-17` | `8b57bd7` | `RUN-20261222T053254Z-50b215ce` | R2 | not required (R2); probes 5/5 | `PASS` |
| `TASK-074` Batch 02 gate (this document) | `AC-17` | this commit | `RUN-20261222T064531Z-34be063d` (attempt 1 `RUN-20261222T043145Z-57cc5f88` on `5c928c9` closed `FAIL` with no check recorded: the visual verdict rejected 11 screens → `TASK-075`) | R2 | not required (R2); visual verdict below | `PASS` |

`REPAIR-ACTIVITY-ORDER` was found by the `TASK-074` exit scenario: two status changes of one task in the same second
left the check-in auto list on a random "last status" (whole-second `created_at`, random UUID ids). It was fixed in the
product (SQLite `rowid` tie-break) instead of adding a wait to the gate spec, per the `TASK-074` Escalation Conditions.

Governance commits without code: `7aba9ec` (Batch 02 contracts), `cb01c05`, `fcde357`, `d18b864` (tranche A archived,
tranche B promoted), `4a9770e`, `3e63e3c`, `7acdf62`, `bb2ccb5` (`BUILD-LOG.md` archive), `13c1be8` and `5b8396d`,
`2bd3a7a`, `b5cb6f0` (attempt 1 recorded, `TASK-075` queued, tranche B archived). Wave end gates (checks per `BUILD-LOG.md`) passed after Waves 2.0 (`de5e5a6`), 2.1 (`43d2447`), 2.2 (`f3827a9`), 2.3 (`048470f`), 2.4
(`f3591ba`), 2.5 (`5176815`) and 2.6 (`794c103`).

## Exit scenario (`daily-loop`)

[`daily-loop-exit.spec.ts`](../../../apps/web/tests/e2e/daily-loop-exit.spec.ts) runs the `TASK-074` exit scenario in one
serial Playwright run on the seeded "Client Portal Refresh" project, through the real UI (the API only reads state and
probes `404`, each probe first checked as `200` for the Delivery Director):

| Step | Observable outcome |
|---|---|
| 1 | Delivery Director creates a task on the Tasks tab, assigns Delivery Staff with the Director as reviewer, moves it to Ready |
| 2 | Staff starts it from My Work, uploads a file as evidence and submits for review; Staff is never offered Accept |
| 3 | Director requests changes with a reason (shown in activity, evidence kept); Staff resubmits; Director accepts → Done |
| 4 | Staff's daily check-in lists the task as `done` without typing: a read-only link with the status, the note is the only field |
| 5 | Staff writes an update whose completed task comes pre-checked from suggestions and posts it; the entry links the task |
| 6 | An `@` mention gives exactly one inbox item to the mentioned Director (none to the author), shown in the Director's Inbox |
| 7 | An unrelated Ops Staff gets `404` on the task, its file, its comments and the update, and has no inbox item |

Five consecutive unmutated runs passed 7/7 on `5c928c9` and two more on `8b57bd7`. Mutation probes in the worker worktree, each restored from a
hash-checked backup, were all caught: the check-in auto list omitting `done` changes (step 4), mention notifications
skipped (step 6), and file download no longer limited to people who see the project (step 7).

## Gate checks on the final commit

Every check below ran on `8b57bd7` with this task's spec and documentation on top; the ledger run records the same
commands.

| Check | Command | Result |
|---|---|---|
| `daily-loop-e2e` | `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test daily-loop` | 7 passed |
| `integration-all` | `heavy-run --lock dotteam-env -- pnpm test --project integration` | exit 0 |
| `project-check` | `heavy-run --lock dotteam-env -- project-check --full .` | VERIFIED (4/4: typecheck, lint, `unit` + `integration` Vitest, build) |
| `codemap-check` | `codemap --root . --check` | 539 of 539 eligible files mapped |
| `ci-local` | `TMPDIR=$HOME/.cache/ci-local-tmp ci-local` (clean clone of `8b57bd7`, not inside `heavy-run`) | PASS |
| `e2e-all` | `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` | 164 passed |
| `ui-gate-all` | `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` | 658 snapshots, 658 PASS, 0 FAIL (advisory WARN only) |
| `md-links` | `python3 -B scripts/check-md-links.py` | 0 broken |
| `ledger-verify` | `delivery-ledger --repo . verify` | VERIFIED |

## Screens and UI-gate snapshots

The e2e run writes the snapshots to `design/compare/ui-gate/<group>/` (ignored); `ui-gate-all` audits all of them at
their own width as seeded `owner`, Delivery/Ops Director and Delivery/Ops Staff. The PNGs in [`screens/`](screens/)
were rendered from the Batch 02 snapshots of the final commit at 390 and 1366 px for the visual verdict (94 PNGs).

| Screen | Snapshot group | Roles covered | Widths | Snapshots | PNGs |
|---|---|---|---|---|---|
| Exit scenario (task created, in review, accepted, check-in, update posted, inbox mention, Ops not-found) | `daily-loop` | Director, Staff, Ops Staff | 390, 1366, 1536 | 21 | 14 |
| Inbox (Updates/Action tabs, unread, all read, resolved, loading, error) | `inbox` | owner, Director, Staff | 390, 1366, 1536 | 15 | 12 |
| UI-05 My Work and daily check-in (Staff, Director, nothing assigned, caught up, loading, failed, submitted, amended, drawer) | `my-work` | Director, Staff | 390, 1366, 1536 | 21 | 17 |
| Project Tasks list, Kanban board, moved, new task, empty, filtered empty, refused submit | `project-tasks` | Director, Staff | 390, 1366, 1536 | 14 | 10 |
| UI-04 project updates, composer, conflict, comment mention, `/app/updates` roll-up per role | `project-updates` | owner, Director, Staff, Ops Staff | 390, 1366, 1536 | 33 | 22 |
| UI-06 blockers, no blockers, accept refused | `task-collab` | Director, Staff | 390, 1366, 1536 | 9 | 6 |
| UI-06 task detail page and sheet, needs reassignment | `task-detail` | Director, Staff | 390, 1366, 1536 | 7 | 5 |
| Shell: project Tasks tab, Updates, My Work routes | `shell` | owner, Staff | 390, 768, 1366, 1536 | 22 | 8 |

Batch 01 groups (`session`, `workspace-overview`, `project-directory`, `project-overview`, `team-admin`,
`member-admin`, `pwa`, `ui-gate-root`) stay in `ui-gate-all` on the same commit; their PNGs are in
[`../batch-01/screens/`](../batch-01/screens/).

## Cross-family visual verdict (`DEC-031` (7))

Each attempt rendered fresh PNGs of its own final commit (none reused) and split them between two
`antigravity/gemini-4-neon` (`high`) reviewer subagents in fresh contexts, each told to open every PNG of its set:

| Attempt | Commit | Set | Result |
|---|---|---|---|
| 1 | `5c928c9` | `daily-loop`, `inbox`, `my-work`, `shell` (51) | REJECT 11/51: `daily-loop/tasks-created-390`, `task-in-review-390`, `task-accepted-390` (toasts over the tab bar); `inbox/loading-390`, `-1366`, `error-390`, `-1366` (`All read` above a skeleton or load error); `my-work/caught-up-truncated-390`, `-1366`, `load-failed-1366` (check-in prompt beside a stored check-in, an e2e route leak); `shell/project-tasks-tab-owner-1366` (title clipped mid-glyph, Due overlapping Updated) → `TASK-075` |
| 1 | `5c928c9` | `project-tasks`, `project-updates`, `task-collab`, `task-detail` (43) | ACCEPT 43/43 |
| 2 | `8b57bd7` | `daily-loop`, `inbox`, `my-work`, `shell` (51) | **ACCEPT** 51/51; each of the four attempt 1 defects confirmed gone on its screens |
| 2 | `8b57bd7` | `project-tasks`, `project-updates`, `task-collab`, `task-detail` (43) | **ACCEPT** 43/43; the table fix confirmed on `project-tasks/list-1366` |

Implementers were Claude models; both verdicts ran on the Gemini family, so the verdict is cross-family. Full
records stay outside the repository in the `p1` scratch directory (`visual-1a.md`, `-1b.md`, `-2a.md`, `-2b.md`).

Attempt 2 Low/Info notes (carried, none rejects a screen): the `Priority: Any` filter wraps to a second row at
1366 px with space left on the first; desktop My Work due chips break the year onto a second line; tight
horizontal padding on the active `Action needed` tab at 390 px; the sidebar footer shows the role `owner` in
lowercase; Kanban cards repeat the column's status; the Needs reassignment assignee line starts its wrapped second
line with a middle dot; the expanded check-in task list pushes the note and error below the fold; some captures
sit at the top of the page above their target state, and the `task-detail/sheet` capture layers the sheet over
the same task's page. Attempt 1 also noted tight `Due`/`Updated` column spacing and a `New task` dialog without
the top-right close button.

## Carried into Batch 03

- `TASK-073`: add `allowedActions` to the blocker API and drop the client mirror `blockerRights`
  (`task-detail-model.ts`); `useAllProjectBlockers` follows every page (`// lazy:` ceiling); advisory `section-count`
  (more than 8 sections) on the wide task-detail sheet.
- `TASK-072`: board column headings share one muted dot (cards carry their own status dots).
- Visual verdict Lows above (filter wrap, due-chip year wrap, `owner` label case, tab padding, capture framing).
- `TASK-070`: rail `aria-describedby` duplicate and rail test; a wide PNG of an unread Action item and a background
  poll test; a stale `markAll` error banner.
- `TASK-068`/`TASK-069`: the task-detail model and `update-composer-logic.ts` are covered by e2e only; shell-wide
  advisory UI-gate warnings (`zoom-reflow` sidebar labels at 200 %, 390 px overflow warnings, several primary buttons,
  `transition-all`, 20 px checkbox).
- `TASK-071`: the check-in `refused()` path re-renders the form before the refetch settles.
- `REPAIR-ACTIVITY-ORDER`: the `rowid` tie-break (`// lazy:` upgrade = an explicit sequence column);
  `update-suggestions.ts` keeps (`created_at`, `id`) (done-only rows, no wrong result); inbox, draft-update and
  invitation lists order same-second rows by `id` (stable paging, display order only).
- Earlier carries: consolidate the three SQL copies of the `TASK-050` visibility predicate before adding a fourth;
  `TASK-064`/`TASK-065` Info items (`personSchema` empty name, `db.batch()` column-name aliasing lint, optional
  notifications index); `TASK-059` scanner and hover Lows; `REPAIR-PROTO-FIELD-ERRORS` cases do not assert `ok`;
  `OBSERVABILITY.md` `files.ts` log line.
- Deferred by plan: handover (`AC-04`), search (`AC-14`), the first D1 outbox dispatcher consumer and queued-work
  rechecks (`AC-02`, `AC-INT-02`) → Batch 03; CLI/MCP → Batch 05; human usability sessions and hosted checks → Batch 09.
