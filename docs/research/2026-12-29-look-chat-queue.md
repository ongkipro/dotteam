# Look and Chat Queue (`TASK-249` to `TASK-274`, `TASK-285` to `TASK-292`)

Prepared on 2026-12-29 for [`DEC-053` and `DEC-054`](../../DECISIONS.md) from the plans and the amendments in the ignored
`design/compare/orchestration/research-ms/`; where they differ, the amendments win and are worked into the contracts. Nothing here was built or run.
The contracts move into [`TASKS.md`](../../TASKS.md) in parts, unchanged. Scenarios: AC-46 to AC-48 and AC-30 to AC-45 in
[spec 12](../spec/12-acceptance-and-traceability.md#adaptive-messages-acceptance). Relative links work from `docs/research/`.

## Numbers

| Plan | Task |
|---|---|
| LOOK-1, part 1a: state map, status forms, group section | `TASK-292` |
| LOOK-1, parts 1b and 1c; LOOK-2 to LOOK-6 | `TASK-249`; `TASK-250` to `TASK-254` |
| LOOK-7, a and b | `TASK-255`, `TASK-291` |
| CHAT-01 | `TASK-256`: the decisions and spec text themselves; no contract here |
| CHAT-02 to CHAT-09 | `TASK-257` to `TASK-264` |
| CHAT-10, 11, 14, 15, 16, 17, part a | `TASK-265`, `266`, `269`, `270`, `271`, `272` |
| The same, part b | `TASK-285`, `286`, `287`, `288`, `289`, `290` |
| CHAT-12, 13, 18, 19 | `TASK-267`, `268`, `273`, `274` |
| CHAT-20 to CHAT-29 (wait for the owner) | `TASK-275` to `TASK-284`, reserved |

Task IDs have no letters, because `resume-brief` reads `TASK-265a` as `TASK-265`. Part 1a is a task of its own, because three
chat tasks need it and must not wait for the pilot and the owner's answer.

## Order

- **Look:** `TASK-292` → `249` → stop of the owner → `250`, `251` → `253` → `254`. `252` starts after `292`; only its health block waits for the
  answer on the fill. `253` waits for `252`. `255` at any time, `291` after `255` and `249`.
- **Chat:** `TASK-257` → `258` → `259` → `260` → `261` → `262` → `264`, then `265`/`285` → `266`/`286` → `267` → `268` → `269`/`287` → `270`/`288` →
  `271`/`289` → `273` → `274`. `263` goes between two others after `260` and `246`, and after `252` or before that one has started.
- **Waiting for the owner:** `TASK-272` and `290` (open point O14 of [`DEC-054`](../../DECISIONS.md)). No other task depends on them.
- If one condition is late, only the task that needs it waits. The exit gate `274` accepts `263` as deferred by name, and `272` and `290` as waiting.

## Shared Rules (`DEC-053`, `DEC-054`)

Contracts cite these rules instead of repeating them.

- `LC-R1` All tasks. Synthetic data only. Workers do not edit `docs/spec/**`, `CODEMAP.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `STATUS.md`, `BUILD-LOG.md` or `TASKS.md`. Every builder, `agy` included, opens the `writer` skill first and restates its order in its own words. Tests change to the new intent; none is deleted or loosened without a reason in the report. Lanes of `DEC-035`: a reviewer never belongs to the family that built the part; R3 needs the independent review of `DEC-031`. If one family builds both halves of a split package, a reviewer of another family covers both. `diff-risk` may raise a risk, never lower it. New shared test helpers and fixtures have one writer at a time.
- `LC-R2` Screens of `DEC-053`. No token changes. No sideways scroll at 390 px; text at 200 % without overlap; every control by mouse, keyboard and touch. Pictures at 390, 768, 1024, 1366, 1440 and 1536 px with a title of 200 characters and a name of 60. Geometry at 390, 1366 and 1536 px with unchanged limits. Words of states, rules of moves, roles and routes stay. Data rows have one hairline; the open row is muted with a 2 px brand bar. A state is never shown by color alone. Status, date and names wrap and are never cut. Initials on an open or hovered row have a canvas fill, so that the circle stays visible on muted.
- `LC-R3` Messages.
  - (a) With the off profile nothing is visible and no request is made. No direct message is offered, prepared or hinted at. One writer at a time in `features/messages/**` and in `contracts/conversations.ts`.
  - (b) Rights: the statement that reads or writes decides from current rows; hidden and absent give the same `404`; only the owner under oversight gets `403` on a route that names the room and needs membership. The screen reads `access`, `readOnlyReason` and `allowedActions`, never a role name. Oversight gets no count, preview, search, task or action, and nothing opens such a room by itself.
  - (c) States in each new place: loading (still skeleton, head and writing place stand), empty, failed part with Retry, stale, offline with nothing queued, unknown result with "Checking status" and the same key, expired session, access lost (private text goes at once, focus to the safe heading). The last three have a test.
  - (d) Width of the content decides, as in the table [Widths of Messages](#widths-of-messages). Limits inside a room count its pane without padding (24 px at each side, 16 on the phone). One side place, never a fourth column.
  - (e) Low height: below 480 px nothing is added above the stream; at 683x384 the stream keeps at least 96 px.
  - (f) Look: `LC-R2`; no line between rooms or messages, no frame at rest around rows, messages and sections (counted in the spec of the task), current room soft indigo with a 2 px bar, unread as weight 600 plus one mark, status always as a line. Targets 44 px on touch.
  - (g) Limits stay: 4,000 characters, 20 mentions, 30 messages in 60 s for each person and room. Read p95 at most 750 ms, write p95 at most 1,500 ms, freshness at most 30 s (open room and thread 10 s if `TASK-264` passes, else 25 s; other lists 25 to 30 s; nothing in a hidden tab), on the fixture of 50,000 messages.
- `LC-R4` New or changed answers of the API: strict schema in `packages/shared`, `openapi-check`, an entry in the isolation catalogue, a contract test, and access tests for member, outsider, lost member, owner under oversight, archived room, flag off and personal token (`403`). No message text, name or query in logs or audit. Responses are strict, so Worker and browser are delivered together; an open old tab shows its error state until it is reloaded.

Verification shorthand as in [`TASKS.md`](../../TASKS.md), plus: `contrast-check` = `python3 -B design/refs/contrast-check.py`; `benchmark-envelope` and `benchmark-message-search` = `heavy-run --lock dotteam-env -- node apps/web/scripts/<name>.mjs --output docs/evidence/<task>/<name>.md` (`.json` for the second).

### Widths of Messages

| Window | Nothing at the side | Side part open |
|---|---|---|
| 390 | list or room | covers the room; Back |
| 768 (rail) | list or room | covers the room; Back |
| 1024 (sidebar) | list 320 + room 448 | room 448 + side 320; switcher |
| 1366 (sidebar) | 320 + 790 | 726 + 384; switcher |
| 1366 (rail) | 320 + 998 | 320 + 614 + 384; list stays |
| 1440 (sidebar) | 320 + 864 | 320 + 480 + 384; list stays |
| 1536 (sidebar) | 320 + 960 | 320 + 576 + 384; list stays |

## Paths That Do Not Exist Yet

On 2026-12-29 these Allowed Paths match no file on `main`. The task named here is the first that lists them. `docs/evidence/task-NNN/**` folders are new too.

| Path | Created by |
|---|---|
| `apps/web/tests/unit/ui-shared-parts.test.ts`, `apps/web/tests/e2e/ui-shared-parts.spec.ts`, `apps/web/tests/e2e/fixtures/shared-parts-matrix/**`, `apps/web/tests/unit/ui-frame-guard.test.ts`, `apps/web/tests/e2e/side-panel.spec.ts`, `apps/web/tests/e2e/start-pages-layout.spec.ts` | an interface task still in its worktree (`TASK-243` to `TASK-245`) |
| `apps/web/src/components/list/group-section.tsx` | `TASK-292` |
| `apps/web/src/app/features/shell/messages-unread-count.tsx`, `apps/web/tests/unit/messages-count.test.ts`, `apps/web/tests/e2e/messages-count.spec.ts` | `TASK-257` |
| `apps/web/src/app/features/messages/room-filter.ts`, `apps/web/tests/unit/messages-room-filter.test.ts`, `apps/web/tests/e2e/messages-room-list.spec.ts` | `TASK-258` |
| `apps/web/src/app/features/messages/chat-layout.ts`, `apps/web/src/app/features/messages/room-switcher.tsx`, `apps/web/tests/unit/messages-chat-layout.test.ts`, `apps/web/tests/e2e/messages-switcher.spec.ts` | `TASK-259` |
| `apps/web/src/app/features/messages/composer-actions.tsx`, `apps/web/tests/e2e/messages-composer.spec.ts` | `TASK-260` |
| `apps/web/src/app/features/messages/message-links.ts`, `apps/web/tests/unit/messages-links.test.ts`, `apps/web/tests/e2e/messages-links.spec.ts` | `TASK-261` |
| `apps/web/tests/e2e/messages-keyboard.spec.ts` | `TASK-262` |
| `apps/web/src/app/features/messages/next-step.tsx`, `apps/web/tests/e2e/messages-decision.spec.ts` | `TASK-263` |
| `apps/web/tests/e2e/messages-refresh.spec.ts` | `TASK-264` |
| `apps/web/tests/integration/conversation-mentions.test.ts` | `TASK-265` |
| `apps/web/tests/integration/conversation-reply-summary.test.ts` | `TASK-266` |
| `apps/web/tests/integration/conversation-tasks.test.ts` | `TASK-267` |
| `apps/web/src/app/features/messages/details-pane.tsx`, `apps/web/tests/e2e/messages-details.spec.ts` | `TASK-268` |
| `apps/web/src/lib/conversations/thread-list.ts`, `apps/web/tests/integration/conversation-threads.test.ts` | `TASK-269` |
| `apps/web/src/app/features/messages/threads-page.tsx`, `apps/web/src/app/routes/app.messages.threads.tsx`, `apps/web/tests/e2e/messages-threads.spec.ts` | `TASK-287` |
| `apps/web/tests/integration/conversation-day.test.ts` | `TASK-270` |
| `packages/shared/src/contracts/references.ts`, `apps/web/src/lib/references/reference-read.ts`, `apps/web/worker/references.ts`, `apps/web/tests/helpers/isolation-routes-references.ts`, `apps/web/tests/integration/reference-read.test.ts` | `TASK-271` |
| `apps/web/src/app/features/messages/reference-line.tsx`, `apps/web/src/app/api/references.ts`, `apps/web/tests/e2e/messages-references.spec.ts` | `TASK-289` |
| `apps/web/tests/integration/conversation-reopen.test.ts` | `TASK-272` |
| `apps/web/tests/e2e/messages-everyone.spec.ts` | `TASK-273` |

## Staged Task Contracts

### TASK-292: State map, status forms and group section as shared parts (LOOK-1, part 1a)
- **Requirement:** FR-04 (constraints: UI-06, AC-46, `DEC-053`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/execution/logic/task-labels.ts`, `apps/web/src/components/execution/task-labels.tsx`, `apps/web/src/components/list/group-section.tsx`, `apps/web/src/components/ui/button.tsx`, `apps/web/tests/unit/execution-kit-labels.test.ts`, `apps/web/tests/unit/ui-shared-parts.test.ts`, `apps/web/tests/e2e/ui-shared-parts.spec.ts`, `apps/web/tests/e2e/fixtures/shared-parts-matrix/**`, `docs/evidence/task-292/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`, `apps/web/src/app/features/messages/**`
- **Canonical Contract Owners:** `ui.execution-kit`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. One map holds the word, icon, hue, both fills and group edge of the six task statuses; one constant chooses the fill. `TaskStatusLabel` keeps its name, hooks and words and becomes the line: icon 16 px and word 14/20, the icon in the color of its state. The 14 files that use it are not opened. The filled block (control 140 by 32 px, label 112 by 24 px, in rem, so that they grow with the text), the three priority bars that are always drawn, and the foldable group section come as shared parts; no screen draws a block or a group before `TASK-249`. A busy control keeps the focus and lets no pointer or key through, with the handlers of the shared button. The body of a folded group is not in the page, so nothing a person types may stand in it. This part goes to `main` alone, because `TASK-286`, `TASK-268` and `TASK-289` need it.
- **Depends On:** TASK-242
- **Blocked by:** The text of `DEC-053` and its two contrast pairs on `main`.
- **Visual Contract:** The status line at 390, 768, 1024, 1366, 1440 and 1536 px: icon and word on plain ground. In the parts fixture: both sizes of the block in both fills, busy and without a chevron, the bars of P0 to P3, a group open and folded, with forced colors and 200 % text. Rejected: a dot, a pill, a tinted box, a word in another color than text or text-secondary, except for exceptions.
- **Done when:** (1) Every status has its icon, hue and edge in the map, and its word is unchanged (`unit:execution-kit-labels`). (2) No grey dot stands for a task status on any screen. (3) Every screen that shows the label passes its present spec without a change: Team Workspace, updates, timeline, message bridge, daily loop, continuity, My Work and Overview; their pictures are looked at. (4) In a greyscale copy every status can be named. (5) At 200 % text no word is cut in either size of the block, and the word of the line stands on the baseline of the text beside it. (6) While busy, a click, Enter, Space or Arrow Down does nothing and the focus stays. (7) The group head folds by mouse and keyboard, keeps the focus, and is 44 px high on touch (5 to 7: `e2e:ui-shared-parts`).
- **Verification:** `unit:execution-kit-labels`, `unit:ui-shared-parts`, `e2e:ui-shared-parts`, `e2e:team-workspace-screen`, `e2e:project-updates-screen`, `e2e:project-timeline-screen`, `e2e:message-task-bridge`, `e2e:daily-loop-exit`, `e2e:hybrid-continuity`, `e2e:my-work-screen`, `e2e:workspace-overview-screen`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `execution-kit-labels-unit`, `ui-shared-parts-unit`, `ui-shared-parts-e2e`, `team-workspace-screen-e2e`, `project-updates-screen-e2e`, `project-timeline-screen-e2e`, `message-task-bridge-e2e`, `daily-loop-exit-e2e`, `hybrid-continuity-e2e`, `my-work-screen-e2e`, `workspace-overview-screen-e2e`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A state shows another color, icon or word than the map, or a named check fails again.
- **Rollback/Migration State:** Revert the commit; no data, API or migration changes.
- **Non-Scope:** Direct messages, dark theme, hosted services, a new dependency, a screen that uses the block or the group, health and other states
- **Escalation Conditions:** A new token, a raised limit of `design/admin-contract.json`, or a second statement that decides access.

### TASK-249: Pilot: task list and task panel (LOOK-1, parts 1b and 1c)
- **Requirement:** FR-04 (constraints: UI-06, AC-03, AC-46, AC-47, `DEC-052`, `DEC-053`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/execution/logic/task-labels.ts`, `apps/web/src/components/execution/task-labels.tsx`, `apps/web/src/components/list/group-section.tsx`, `apps/web/src/app/features/project-tasks/task-list-views.tsx`, `apps/web/src/app/features/project-tasks/move-to-menu.tsx`, `apps/web/src/app/features/project-tasks/project-tasks-page.tsx`, `apps/web/src/app/features/project-tasks/project-tasks-search.ts`, `apps/web/src/app/features/project-tasks/tasks-toolbar.tsx`, `apps/web/src/app/features/project-tasks/use-task-moves.tsx`, `apps/web/src/app/api/tasks.ts`, `apps/web/src/app/features/task-detail/task-detail.tsx`, `apps/web/src/app/features/task-detail/task-detail-sheet.tsx`, `apps/web/src/app/features/task-detail/task-detail-page.tsx`, `apps/web/src/app/features/task-detail/task-comments-section.tsx`, `apps/web/src/app/features/task-detail/task-activity-section.tsx`, `apps/web/src/app/routes/app.projects.$projectId.tasks.tsx`, `apps/web/src/app/routes/app.tasks.$taskId.tsx`, `apps/web/tests/unit/execution-kit-labels.test.ts`, `apps/web/tests/unit/ui-shared-parts.test.ts`, `apps/web/tests/unit/ui-frame-guard.test.ts`, `apps/web/tests/e2e/project-tasks-screen.spec.ts`, `apps/web/tests/e2e/task-detail-screen.spec.ts`, `apps/web/tests/e2e/repair-ui-screens.spec.ts`, `apps/web/tests/e2e/side-panel.spec.ts`, `apps/web/tests/e2e/ui-shared-parts.spec.ts`, `apps/web/tests/e2e/fixtures/shared-parts-matrix/**`, `docs/evidence/task-249/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`, `apps/web/src/app/features/messages/**`
- **Canonical Contract Owners:** `ui.project-tasks`, `ui.task-detail`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. Two sessions, each with its own report: list, then panel. The block has two sizes: control 140 by 32 px with chevron, label 112 by 24 px, both painted sizes; the touch target of the control is 44 px. The status block is the control for a move; `Canceled` and every row of a closed project show it without a chevron, and the closed project says why once above the list. The menu, dialogs, refusals, `data-move-menu` and `data-slot="task-status"` stay; the accessible name begins with the visible word. Groups: one request and one Load more per open group, order In review, In progress, Ready, Backlog, Done, Canceled; the last two load when opened; `group=none` gives the flat order. A mixed page is never cut into groups in the client. After a command all lists of the project reload, as today, because reopening also moves dependent tasks. `data-table.tsx` is not changed. The panel of `TASK-243` changes only inside. Priority icon: all bars are always drawn, the inactive ones in `border`, so that P3 Low is visible too; the word stays. The date column has 180 px of room for text: measure "Overdue · <longest month> 30, 2026" in Segoe UI and Noto Sans, and widen the column from Title if fewer than 4 px are left.
- **Depends On:** TASK-292, TASK-243
- **Blocked by:** Integration on `main` waits for the answer of the owner in (9) and for the matching sentence of `DEC-053`; until then the pilot stays in its worktree.
- **Visual Contract:** Task list and panel at 390, 768, 1024, 1366, 1440 and 1536 px, both fills. States: loading per group, empty, filtered empty, failed group with Try again, stale, offline, busy, refused, closed project, folded group, forced colors, 200 % text. Rejected: a grid or vertical line, a frame around a list, a colored priority, a status only by color, an action beside a title that covers it.
- **Done when:** (1) At 1366 px: five columns, Title at least 36 % of the table, all marks 140 px wide at one x, first task at 272 px or less without a filter; positions reported with one and with three filters and with a 60-character name. At every width Title keeps at least 30 % with a scrollbar and nothing is cut (`e2e:project-tasks-screen`). (2) Status, person and due date are readable on every row at all six widths; P0 and P1 show where the priority column is hidden. (3) A blurred copy still shows the groups and the overdue and blocked rows; in greyscale every status can be named. (4) A move works by mouse, keyboard and touch; a refused one shows the reason of the server. Focus goes to the block of the moved row if its group is open, else to the next row, the previous row or the group head. Reopening a task with a dependent task in review moves the dependent one to In progress without a manual refresh (`e2e:project-tasks-screen`). (5) At most 4 colored surfaces in the list and 5 with the panel; solid and soft both reported, each with and without a notice. (6) Panel: a title of 200 characters is whole and never lies over an action; Blocked and Needs reassignment both show when both apply; the Comments tab shows its number before it is opened; a typed comment survives two changes of tab; choosing a tab replaces the address, so one Back returns to the list; Escape closes (`e2e:task-detail-screen`). (7) At 390 px person and state share one line, and the date with Overdue or Today takes its own line when they do not fit; a row of 138 px is accepted. Four whole tasks in the first view are the aim, not a limit; the number reached is reported. Targets 44 px; never two bars at the bottom besides the phone tabs. (8) Requests, D1 rows read and time of the first view and of one move are written down before and after, inside the read budget of `docs/spec/12`; if not, `TASK-255` comes first. (9) **Stop:** pictures of the list, the panel and a project list with example data, solid and soft side by side, saying that the research recommends soft and the direction proposes solid; an independent visual verdict; then the owner answers on the fill, the tabs (P-A), Evidence before Blockers (P-B) and Reset filters from two filters on (P-E).
- **Verification:** `unit:execution-kit-labels`, `unit:ui-shared-parts`, `unit:theme-palette`, `e2e:project-tasks-screen`, `e2e:task-detail-screen`, `e2e:repair-ui-screens`, `e2e:side-panel`, `e2e:ui-shared-parts`, `e2e:daily-loop-exit`, `e2e:hybrid-continuity`, `e2e:my-work-screen`, `e2e:workspace-overview-screen`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `execution-kit-labels-unit`, `ui-shared-parts-unit`, `theme-palette-unit`, `project-tasks-screen-e2e`, `task-detail-screen-e2e`, `repair-ui-screens-e2e`, `side-panel-e2e`, `ui-shared-parts-e2e`, `daily-loop-exit-e2e`, `hybrid-continuity-e2e`, `my-work-screen-e2e`, `workspace-overview-screen-e2e`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A state shows another color, icon or word than the map, or a named check fails again.
- **Rollback/Migration State:** `Group: None` and the soft pairs are each one small change back. Revert the commit; no data changes.
- **Non-Scope:** Direct messages, dark theme, hosted services, a new dependency, board, My Work, Overview, project list, sorting, column choice, batch actions
- **Escalation Conditions:** A new token, a raised limit of `design/admin-contract.json`, or a second statement that decides access. The load of four requests leaves the read budget.

### TASK-250: Board with status heads (LOOK-2)
- **Requirement:** FR-04 (constraints: AC-46, `DEC-053`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-tasks/task-board.tsx`, `apps/web/src/app/features/project-tasks/project-tasks-page.tsx`, `apps/web/src/components/execution/task-card.tsx`, `apps/web/src/app/api/tasks.ts`, `apps/web/tests/e2e/project-tasks-screen.spec.ts`, `apps/web/tests/unit/ui-shared-parts.test.ts`, `docs/evidence/task-250/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`, `apps/web/src/app/features/messages/**`
- **Canonical Contract Owners:** `ui.project-tasks`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. The board stays from 1024 px of window up. A lane head is the block over the whole lane, 36 px high; Backlog, Ready and Canceled have a muted head. Lane body on surface without an edge. Cards carry no status. One request and one Load more per lane. In a closed project cards have no Move to and cannot be dragged. Names of people wrap at 164 px; "Move to" stands on the line of the date when there is room.
- **Depends On:** TASK-249
- **Visual Contract:** Board at 1024, 1366 and 1536 px: heads, cards, hover (underlined title), open card, drop target, empty lane "No tasks", closed project. Rejected: a shadow or status on a card, a lane frame.
- **Done when:** (1) Five lanes fit at 1366 px without scrolling. (2) "Overdue" with its date never crosses the edge of the card. (3) A long lane no longer hides another one. (4) Drag and Move to both work, across lanes with separate queries. (5) At most 3 colored surfaces (all `e2e:project-tasks-screen`). (6) Two whole cards at a height of 768 px are accepted.
- **Verification:** `e2e:project-tasks-screen`, `unit:ui-shared-parts`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `project-tasks-screen-e2e`, `ui-shared-parts-unit`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A state shows another color, icon or word than the map, or a named check fails again.
- **Rollback/Migration State:** Revert the commit; no data, API or migration changes.
- **Non-Scope:** Direct messages, dark theme, hosted services, a new dependency, a board on the phone, own lanes
- **Escalation Conditions:** A new token, a raised limit of `design/admin-contract.json`, or a second statement that decides access.

### TASK-251: Status marks on Overview and My Work (LOOK-3)
- **Requirement:** UI-01 (constraints: UI-05, AC-27, `DEC-053`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/execution/task-row.tsx`, `apps/web/src/components/coordination/project-health-badge.tsx`, `apps/web/src/app/features/workspace-overview/overview-daily-sections.tsx`, `apps/web/src/app/features/workspace-overview/overview-counts.tsx`, `apps/web/src/app/features/workspace-overview/overview-handovers.tsx`, `apps/web/src/app/features/my-work/my-work-page.tsx`, `apps/web/tests/e2e/workspace-overview-screen.spec.ts`, `apps/web/tests/e2e/my-work-screen.spec.ts`, `apps/web/tests/e2e/workspace-attention.spec.ts`, `apps/web/tests/e2e/start-pages-layout.spec.ts`, `apps/web/tests/e2e/ui-shared-parts.spec.ts`, `apps/web/tests/unit/coordination-kit-render.test.ts`, `apps/web/tests/unit/ui-shared-parts.test.ts`, `docs/evidence/task-251/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`, `apps/web/src/app/features/messages/**`
- **Canonical Contract Owners:** `ui.workspace-overview`, `ui.my-work`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. Order: task row, My Work groups, Overview, then health rows as links only if the owner accepts P-C. Groups and order of the server stay. Handovers and health are lines. Task rows are 62 px with a label block of 112 px over the priority. `conversation-links.tsx` is not touched; it belongs to `TASK-285`.
- **Depends On:** TASK-249, TASK-244
- **Blocked by:** The answer of the owner on the fill (`TASK-249` (9)) and on P-C. `TASK-252` while it works in `components/coordination`.
- **Visual Contract:** Overview and My Work for owner, Director and Staff at 390, 768, 1024, 1366, 1440 and 1536 px. Rejected: a health dot, number tiles on the phone, a count shown as exact when the answer is truncated.
- **Done when:** (1) Rows are 62 px at 1366 px with one-line titles, and both column sums (710 and 880 px) hold. (2) The first record is not lower than `TASK-244` left it (`e2e:start-pages-layout`). (3) At most 5 colored surfaces with the check-in open. (4) Health shows four icons instead of four dots (`e2e:workspace-overview-screen`).
- **Verification:** `e2e:workspace-overview-screen`, `e2e:my-work-screen`, `e2e:workspace-attention`, `e2e:start-pages-layout`, `e2e:ui-shared-parts`, `unit:coordination-kit-render`, `unit:ui-shared-parts`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `workspace-overview-screen-e2e`, `my-work-screen-e2e`, `workspace-attention-e2e`, `start-pages-layout-e2e`, `ui-shared-parts-e2e`, `coordination-kit-render-unit`, `ui-shared-parts-unit`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A state shows another color, icon or word than the map, or a named check fails again.
- **Rollback/Migration State:** Revert the commit; no data, API or migration changes.
- **Non-Scope:** Direct messages, dark theme, hosted services, a new dependency, new summaries or charts
- **Escalation Conditions:** A new token, a raised limit of `design/admin-contract.json`, or a second statement that decides access. "In progress" does not fit 112 px: widen the column, never cut the word.

### TASK-252: Status marks on projects and project tabs (LOOK-4)
- **Requirement:** UI-02 (constraints: UI-03, UI-04, UI-08, `DEC-053`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-directory/**`, `apps/web/src/app/features/project-overview/**`, `apps/web/src/app/features/project-handovers/**`, `apps/web/src/app/features/project-timeline/**`, `apps/web/src/app/features/project-updates/update-entry.tsx`, `apps/web/src/app/features/project-updates/update-display.tsx`, `apps/web/src/app/features/project-updates/update-comment-assignment.tsx`, `apps/web/src/components/coordination/**`, `apps/web/tests/e2e/project-directory-ui.spec.ts`, `apps/web/tests/e2e/project-overview-screen.spec.ts`, `apps/web/tests/e2e/project-handovers-screen.spec.ts`, `apps/web/tests/e2e/project-timeline-screen.spec.ts`, `apps/web/tests/e2e/project-updates-screen.spec.ts`, `apps/web/tests/e2e/integrations-screen.spec.ts`, `apps/web/tests/unit/coordination-kit-render.test.ts`, `apps/web/tests/unit/coordination-kit-logic.test.ts`, `apps/web/tests/unit/coordination-kit-source.test.ts`, `docs/evidence/task-252/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`, `apps/web/src/app/features/messages/**`
- **Canonical Contract Owners:** `ui.project-directory`, `ui.project-overview`, `ui.project-updates`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. First one map for the local tone lists (handover, milestone, stage, health, assigned comment, publication) with six meanings: good, moving, decide, warning, danger, neutral. Then the project list, then the tabs. Only the health block of the project list, its one filled column, needs the answer on the fill; without the answer health stays an icon with its word, the rest is delivered, and the report names the block as open. `apps/web/src/components/coordination/**` has one writer at a time with `TASK-251`. "Active" is neutral. `update-composer.tsx`, `update-composer-logic.ts` and `project-updates-page.tsx` are not touched; they belong to `TASK-263`, which runs after this task or before it has started.
- **Depends On:** TASK-292, TASK-246
- **Blocked by:** For the health block only: the answer of the owner on the fill (`TASK-249` (9)). `TASK-251` or `TASK-263` while it works in the same folder.
- **Visual Contract:** Project list, overview, updates, handovers and timeline at 390, 768, 1024, 1366, 1440 and 1536 px; each tone compared one by one. Rejected: groups or a table on the phone list, a second filled column, a card around an update.
- **Done when:** (1) No screen file names a status color itself: a search for `bg-` and `text-` with the five data colors outside `components/` is empty. (2) At risk and Off track show a reason at every width. (3) Every state keeps its word.
- **Verification:** `e2e:project-directory-ui`, `e2e:project-overview-screen`, `e2e:project-handovers-screen`, `e2e:project-timeline-screen`, `e2e:project-updates-screen`, `e2e:integrations-screen`, `unit:coordination-kit`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `project-directory-ui-e2e`, `project-overview-screen-e2e`, `project-handovers-screen-e2e`, `project-timeline-screen-e2e`, `project-updates-screen-e2e`, `integrations-screen-e2e`, `coordination-kit-unit`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A state shows another color, icon or word than the map, or a named check fails again.
- **Rollback/Migration State:** Revert the commit; no data, API or migration changes.
- **Non-Scope:** Direct messages, dark theme, hosted services, a new dependency, client page
- **Escalation Conditions:** A new token, a raised limit of `design/admin-contract.json`, or a second statement that decides access.

### TASK-253: Status lines in Inbox, Search, Calendar, Activity and Settings (LOOK-5)
- **Requirement:** AC-17 (constraints: AC-14, `DEC-053`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/inbox/**`, `apps/web/src/app/features/search/**`, `apps/web/src/app/features/calendar/**`, `apps/web/src/app/features/activity-log/**`, `apps/web/src/app/features/member-admin/**`, `apps/web/src/app/features/team-admin/**`, `apps/web/src/app/features/integrations/**`, `apps/web/tests/e2e/inbox-screen.spec.ts`, `apps/web/tests/e2e/search-screen.spec.ts`, `apps/web/tests/e2e/message-search.spec.ts`, `apps/web/tests/e2e/calendar-screen.spec.ts`, `apps/web/tests/e2e/activity-log-screen.spec.ts`, `apps/web/tests/e2e/member-admin-links.spec.ts`, `apps/web/tests/e2e/member-admin-offboarding.spec.ts`, `apps/web/tests/e2e/member-admin-settings.spec.ts`, `apps/web/tests/e2e/team-admin-settings.spec.ts`, `apps/web/tests/e2e/integrations-screen.spec.ts`, `apps/web/tests/unit/activity-log-labels.test.ts`, `apps/web/tests/unit/activity-log-logic.test.ts`, `apps/web/tests/unit/integrations-logic.test.ts`, `docs/evidence/task-253/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`, `apps/web/src/app/features/messages/**`
- **Canonical Contract Owners:** `ui.inbox`, `ui.search`, `ui.integrations`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. Every state in these lists is a line from the map of `TASK-252`. A calendar entry stays muted. A row marked read stays until the tab is left only if the owner accepts P-D. Order with the chat: `TASK-288` waits for this task in `features/search`, but may go first if this task has not started there; if the owner accepts O14, `TASK-290` and this task change `features/activity-log` one after the other.
- **Depends On:** TASK-252, TASK-244, TASK-246, TASK-247
- **Blocked by:** The answer of the owner on P-D, for that part only.
- **Visual Contract:** The seven surfaces at 390, 768, 1024, 1366, 1440 and 1536 px. Rejected: a filled block in a mixed list, one filled color per calendar entry, unread shown by color alone.
- **Done when:** (1) Every state in these lists comes from the map. (2) With P-D accepted, a row marked read does not move until the tab is left (`e2e:inbox-screen`).
- **Verification:** `e2e:inbox-screen`, `e2e:search-screen`, `e2e:message-search`, `e2e:calendar-screen`, `e2e:activity-log-screen`, `e2e:member-admin`, `e2e:team-admin-settings`, `e2e:integrations-screen`, `unit:activity-log`, `unit:integrations-logic`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `inbox-screen-e2e`, `search-screen-e2e`, `message-search-e2e`, `calendar-screen-e2e`, `activity-log-screen-e2e`, `member-admin-e2e`, `team-admin-settings-e2e`, `integrations-screen-e2e`, `activity-log-unit`, `integrations-logic-unit`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A state shows another color, icon or word than the map, or a named check fails again.
- **Rollback/Migration State:** Revert the commit; no data, API or migration changes.
- **Non-Scope:** Direct messages, dark theme, hosted services, a new dependency, new filters
- **Escalation Conditions:** A new token, a raised limit of `design/admin-contract.json`, or a second statement that decides access.

### TASK-254: Fewer shell lines and clean-up (LOOK-6)
- **Requirement:** AC-29 (constraints: AC-17, `DEC-052`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/shell/app-sidebar.tsx`, `apps/web/src/app/features/shell/shell-header.tsx`, `apps/web/src/components/coordination/**`, `apps/web/tests/e2e/shell-navigation.spec.ts`, `apps/web/tests/e2e/workspace-shortcuts.spec.ts`, `apps/web/tests/unit/coordination-kit-render.test.ts`, `apps/web/tests/unit/coordination-kit-source.test.ts`, `docs/evidence/task-254/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`, `apps/web/src/app/features/messages/**`
- **Canonical Contract Owners:** `ui.navigation`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. The lines under the wordmark and above the account go. The header line shows only while content scrolls beneath it. Dot code without a user is removed.
- **Depends On:** TASK-251, TASK-253, TASK-257, TASK-286, TASK-243, TASK-245
- **Blocked by:** `TASK-248` while it works in the shell.
- **Visual Contract:** Shell at 390, 768, 1024, 1366, 1440 and 1536 px, at rest and scrolled, expanded and as rail. Rejected: a second line at rest, a jump when the header line appears.
- **Done when:** (1) At rest only the vertical line remains. (2) The header stays 64 px. (3) Current entry and focus ring are visible in forced colors. (4) Screens of Batches 06 to 08 still in worktrees are rebuilt on the parts or listed.
- **Verification:** `e2e:shell-navigation`, `e2e:workspace-shortcuts`, `unit:coordination-kit`, `unit:shell-nav-registry`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `shell-navigation-e2e`, `workspace-shortcuts-e2e`, `coordination-kit-unit`, `shell-nav-registry-unit`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A state shows another color, icon or word than the map, or a named check fails again.
- **Rollback/Migration State:** Revert the commit; no data, API or migration changes.
- **Non-Scope:** Direct messages, dark theme, hosted services, a new dependency, new entries
- **Escalation Conditions:** A new token, a raised limit of `design/admin-contract.json`, or a second statement that decides access.

### TASK-255: Exact numbers of groups and comments, server (LOOK-7, part a)
- **Requirement:** FR-04 (constraints: AC-48, AC-01, AC-14)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/tasks.ts`, `packages/shared/src/contracts/comments.ts`, `apps/web/worker/tasks.ts`, `apps/web/worker/comments.ts`, `apps/web/src/lib/tasks/task-read.ts`, `apps/web/src/lib/comments/comment-read.ts`, `docs/openapi.json`, `scripts/generate-openapi.mjs`, `apps/web/tests/helpers/isolation-routes-tasks.ts`, `apps/web/tests/helpers/isolation-routes-comments.ts`, `apps/web/tests/helpers/isolation-routes.ts`, `apps/web/tests/integration/task-api-*.test.ts`, `apps/web/tests/integration/comment-api-*.test.ts`, `docs/evidence/task-255/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/src/app/**`
- **Canonical Contract Owners:** `packages/shared/src/contracts/tasks.ts`, `packages/shared/src/contracts/comments.ts`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. Totals per status in one answer, the number of comments of a task, and comments from the newest page. A count comes from the same statement of rights as the list. No migration is expected; this was not checked in the queries. Responses are strict schemas, so an open old tab refuses a new field until it is reloaded.
- **Depends On:** TASK-137
- **Blocked by:** A guard or migration task while it runs.
- **Done when:** (1) A count never includes a task or comment the reader may not see: member, outsider, person who left the team, closed project (`int:task-api`, `int:comment-api`). (2) Read p95 stays in the budget of `docs/spec/12`, before and after written down. (3) The new fields are in `docs/openapi.json` and the isolation catalogue.
- **Verification:** `int:task-api`, `int:comment-api`, `int:cross-team-isolation`, `openapi-check`, `project-check`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `task-api-tests`, `comment-api-tests`, `cross-team-isolation-tests`, `openapi-check`, `project-check`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A count tells a reader that something hidden exists.
- **Rollback/Migration State:** Revert the commit; the new response fields go with it.
- **Non-Scope:** Screens, sorting, a migration
- **Escalation Conditions:** A migration or a second statement that decides access is needed.

### TASK-291: Exact numbers of groups and comments, screens (LOOK-7, part b)
- **Requirement:** FR-04 (constraints: AC-46, AC-47, AC-48)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/api/tasks.ts`, `apps/web/src/app/api/comments.ts`, `apps/web/src/components/list/group-section.tsx`, `apps/web/src/app/features/task-detail/task-detail.tsx`, `apps/web/src/app/features/task-detail/task-comments-section.tsx`, `apps/web/tests/e2e/project-tasks-screen.spec.ts`, `apps/web/tests/e2e/task-detail-screen.spec.ts`, `docs/evidence/task-291/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`, `apps/web/src/app/features/messages/**`
- **Canonical Contract Owners:** `ui.project-tasks`, `ui.task-detail`
- **Accepted Invariants:** `LC-R1`, `LC-R2`. Shows the numbers of `TASK-255`; never counts in the browser what the server did not count.
- **Depends On:** TASK-255, TASK-249
- **Visual Contract:** Group heads and the comment number at 390, 768, 1024, 1366, 1440 and 1536 px: loading, known, unknown. Rejected: 0 for unknown, a head that jumps when the number arrives.
- **Done when:** (1) A group head shows its exact number before it is loaded to the end. (2) The number of comments is exact beyond the first page, and Comments opens at the newest. (3) An unknown number is absent, never 0.
- **Verification:** `e2e:project-tasks-screen`, `e2e:task-detail-screen`, `e2e:task-collab-screen`, `unit:ui-frame-guard`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `project-tasks-screen-e2e`, `task-detail-screen-e2e`, `task-collab-screen-e2e`, `ui-frame-guard-unit`, `contrast-check`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A state shows another color, icon or word than the map, or a named check fails again.
- **Rollback/Migration State:** Revert the commit; the server fields may stay.
- **Non-Scope:** Direct messages, dark theme, hosted services, a new dependency, counts in filters
- **Escalation Conditions:** A new token, a raised limit of `design/admin-contract.json`, or a second statement that decides access.

### TASK-257: Number at Messages (CHAT-02)
- **Requirement:** AC-31 (constraint: AC-35)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/shell/app-sidebar.tsx`, `apps/web/src/app/features/shell/mobile-tab-bar.tsx`, `apps/web/src/app/features/shell/shell-pages.tsx`, `apps/web/src/app/features/shell/inbox-unread-count.tsx`, `apps/web/src/app/features/shell/use-shell-features.ts`, `apps/web/src/app/features/shell/messages-unread-count.tsx`, `apps/web/src/app/routes/app.more.tsx`, `apps/web/src/app/api/conversations.ts`, `apps/web/tests/unit/messages-count.test.ts`, `apps/web/tests/e2e/shell-navigation.spec.ts`, `apps/web/tests/e2e/messages-count.spec.ts`, `docs/evidence/task-257/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.attention`, `ui.navigation`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Uses the list query that exists; no count route. Imports `hasNew` from `features/workspace-overview/conversation-links.tsx` and does not edit that file. Member rooms only; a room counts once; never added to the Inbox number. Some rooms unknown: the known number, spoken "at least".
- **Depends On:** TASK-256, TASK-243, TASK-245
- **Visual Contract:** Sidebar row, rail, More page and More tab at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch. The More tab shows the number of conversations as Inbox does, 8 px clear of the icon, spoken "N conversations with news"; not a dot beside three dots. The example data give Messages 2 (Studio and Harbor launch). Rejected: a colored badge, 0 for unknown, one total with the Inbox.
- **Done when:** (1) 0, 1, 99 and 100 rooms show nothing, 1, 99 and 99+ (`unit:messages-count`). (2) Five new messages in one room count 1; reading a room lowers only this number, reading an Inbox item only that one; a failed read shows no number and is spoken "Count unavailable"; an oversight room never counts (`e2e:messages-count`). (3) One list query per tab, shared by all its users; at most 3 list requests in 60 s with one page of rooms, none while the tab is hidden. (4) The new load on pages that did not read the list before is written down (requests, D1 rows read, list p95 with 100 rooms and 20 sessions).
- **Verification:** `unit:messages-count`, `e2e:messages-count`, `e2e:shell-navigation`, `e2e:hybrid-continuity`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-count-unit`, `messages-count-e2e`, `shell-navigation-e2e`, `hybrid-continuity-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** A count route, `TASK-248` in the shell at the same time
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope. List p95 over 750 ms: the number waits for a count route as its own task.

### TASK-258: Room list: find, draft mark, closed group (CHAT-03)
- **Requirement:** AC-32 (constraints: UI-11, AC-35)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/room-list.tsx`, `apps/web/src/app/features/messages/messages-page.tsx`, `apps/web/src/app/features/messages/draft-store.ts`, `apps/web/src/app/features/messages/room-filter.ts`, `apps/web/tests/unit/messages-room-filter.test.ts`, `apps/web/tests/e2e/messages-room-list.spec.ts`, `apps/web/tests/e2e/messages-shell.spec.ts`, `docs/evidence/task-258/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Filters only loaded names; server order; no change of order while pointer or focus is in the list. A link "Search messages for ..." leads on. "Draft" replaces the preview while unsent text is in memory.
- **Depends On:** TASK-257
- **Visual Contract:** Room list at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch, on the phone first the title, then the search field: rest, filter, no hit with Clear, draft, closed group. Rejected: a line between rooms, a frame around the list.
- **Done when:** (1) With 7 rooms there is no field, with 8 there is; name, team and project each find their room (`unit:messages-room-filter`). (2) "Draft" appears within 1 s after typing, also for a thread, and is gone after sending and after sign-out. (3) "Closed" shows its number and opens by keyboard. (4) A new message does not move the row under the pointer. (5) Names of 60 characters wrap in 320 px. (6) Enter on a single hit under oversight opens nothing and makes 0 requests; the row says "Not a member, reading is recorded" (all `e2e:messages-room-list`).
- **Verification:** `unit:messages-room-filter`, `e2e:messages-room-list`, `e2e:messages-shell`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-room-filter-unit`, `messages-room-list-e2e`, `messages-shell-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** A server filter, starred rooms
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-259: Next unread and room switcher (CHAT-04)
- **Requirement:** AC-30 (constraint: AC-32)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/room-pane.tsx`, `apps/web/src/app/features/messages/room-list.tsx`, `apps/web/src/app/features/messages/messages-page.tsx`, `apps/web/src/app/features/messages/room-admin.tsx`, `apps/web/src/app/features/messages/chat-layout.ts`, `apps/web/src/app/features/messages/room-switcher.tsx`, `apps/web/tests/unit/messages-chat-layout.test.ts`, `apps/web/tests/e2e/messages-switcher.spec.ts`, `docs/evidence/task-259/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. One list component, used twice; the switcher exists only where the list pane does not. Panes stay container queries; `chatLayout` holds only what JavaScript needs. Limits of `LC-R3` (d). Rooms under oversight are never next. Until `TASK-268` a person with Manage finds Next unread at 390 px as first entry of that menu. On the phone its icon is ArrowDownToLine with the accessible name "Next unread"; it appears only while another unread conversation exists.
- **Depends On:** TASK-258
- **Visual Contract:** Room header, switcher and side part at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch. Rejected: a cut history notice, a fourth column, a switcher beside the visible list.
- **Done when:** (1) A unit test holds every row of the width table in `LC-R3` (`unit:messages-chat-layout`). (2) From 1536 to 1366, 768 and 390 px and back the same room, thread and both drafts remain, and the focus does not move; if its part disappears, it goes to the name of the open room, or to the heading of the thread when it covers the room. (3) Nine unread rooms can be passed with the button alone, also when one is archived or lost on the way. (4) The switcher works by keyboard, and Escape returns the focus to the room name. (5) At 390 px the history notice is whole, the header of a channel is 128 px and the stream at least 543 px for staff and for a leader; with 10 or more people the wider People button makes 148 and 537 px until `TASK-268` (`e2e:messages-switcher`).
- **Verification:** `unit:messages-chat-layout`, `e2e:messages-switcher`, `e2e:messages-thread`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-chat-layout-unit`, `messages-switcher-e2e`, `messages-thread-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Details, starred rooms
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope. The notice does not fit in Segoe UI: Next unread goes into Details, the notice is never cut.

### TASK-260: Composer actions and recovery in place (CHAT-05)
- **Requirement:** AC-22 (constraints: UI-11, AC-25)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/message-composer.tsx`, `apps/web/src/app/features/messages/message-stream.tsx`, `apps/web/src/app/features/messages/message-draft.ts`, `apps/web/src/app/features/messages/room-pane.tsx`, `apps/web/src/app/features/messages/thread-pane.tsx`, `apps/web/src/app/features/messages/mention-list.tsx`, `apps/web/src/app/features/messages/composer-actions.tsx`, `apps/web/tests/unit/messages-draft.test.ts`, `apps/web/tests/e2e/messages-composer.spec.ts`, `apps/web/tests/e2e/messages-shell.spec.ts`, `apps/web/tests/e2e/messages-thread.spec.ts`, `docs/evidence/task-260/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Existing actions only: New task, Record decision, Search here, Details, Mention someone; each appears once its target exists. The same key is used again after an unknown result; nothing is sent later without the person. From 200 characters left the rest is shown; over the limit the text stays and Send says why.
- **Depends On:** TASK-259
- **Visual Contract:** Composer in room and thread at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch: rest, "/" list, failed, offline, read-only, near the limit. Rejected: a covered Send, a second frame in the field.
- **Done when:** (1) "/" opens the list only as the first character; "/etc/hosts" pasted is sent as text. (2) Enter during composition sends nothing (`unit:messages-draft`). (3) A failed message has Try again and Edit in its row, and a retry makes exactly one message. (4) Typing offline is kept and 0 requests leave. (5) The three read-only sentences are unchanged. (6) Actions without the right are absent (all `e2e:messages-composer`).
- **Verification:** `unit:messages-draft`, `e2e:messages-composer`, `e2e:messages-shell`, `e2e:messages-thread`, `e2e:offline-commands`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-draft-unit`, `messages-composer-e2e`, `messages-shell-e2e`, `messages-thread-e2e`, `offline-commands-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Files, formatting, sending later
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-261: Web addresses in messages (CHAT-06)
- **Requirement:** AC-39 (constraint: `DEC-054` (5))
- **Risk Level:** R3 (untrusted text)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/message-links.ts`, `apps/web/src/app/features/messages/message-stream.tsx`, `apps/web/tests/unit/messages-links.test.ts`, `apps/web/tests/e2e/messages-links.spec.ts`, `docs/evidence/task-261/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. An own small parser for messages; `comment-body` and task comments stay as they are. No HTML string; no request for an address. The full address is the text. Previews, Inbox and search excerpts show plain text.
- **Depends On:** TASK-260
- **Visual Contract:** A message with short and long addresses at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch; a long one breaks inside the text column. Rejected: a label that hides a target, a preview.
- **Done when:** (1) A table of at least 40 addresses passes: `javascript:`, `data:`, `user@host`, closing dot and bracket, right-to-left marks, a mention beside an address (`unit:messages-links`). (2) 4,000 characters of brackets parse in under 50 ms (`unit:messages-links`). (3) Each link has `noopener` and `noreferrer` and shows its full address; the browser makes 0 requests to other hosts (`e2e:messages-links`).
- **Verification:** `unit:messages-links`, `e2e:messages-links`, `unit:execution-kit-comment-body`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-links-unit`, `messages-links-e2e`, `execution-kit-comment-body-unit`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A hostile address becomes a link or causes a request.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Previews, formatting, task comments
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-262: Arrow keys through messages (CHAT-07)
- **Requirement:** AC-38 (constraint: AC-25)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/message-stream.tsx`, `apps/web/src/app/features/messages/message-history.ts`, `apps/web/src/app/features/messages/message-actions.tsx`, `apps/web/src/app/features/messages/thread-pane.tsx`, `apps/web/src/app/features/messages/message-composer.tsx`, `apps/web/tests/e2e/messages-keyboard.spec.ts`, `docs/evidence/task-262/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. No single letters; no trap for Tab; new messages never move the focus. Up and Down move by message, Home and End to the first loaded and the newest, Right opens the thread, Left or Escape goes back, Enter opens "...". Up in the empty field goes to the newest message.
- **Depends On:** TASK-261
- **Visual Contract:** Focused message in room and thread at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch. Rejected: a cut ring, a tint on the row under the pointer.
- **Done when:** (1) With 60 messages the stream needs one Tab stop. (2) Up, Down, Home, End, Right, Left, Enter and Escape act as above; Up in a field with text moves the text cursor. (3) The spoken name has person, time, text and number of replies. (4) The focus ring is whole at 683x384 (all `e2e:messages-keyboard`).
- **Verification:** `e2e:messages-keyboard`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-keyboard-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Single-letter shortcuts, editing with Up
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-263: Message, decision and task without losing the way (CHAT-08)
- **Requirement:** AC-33 (constraint: AC-24)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-updates/project-updates-page.tsx`, `apps/web/src/app/features/project-updates/update-composer.tsx`, `apps/web/src/app/features/project-updates/update-composer-logic.ts`, `apps/web/src/app/features/messages/messages-search.ts`, `apps/web/src/app/features/messages/message-stream.tsx`, `apps/web/src/app/features/messages/create-task-dialog.tsx`, `apps/web/src/app/features/messages/next-step.tsx`, `apps/web/src/app/routes/app.projects.$projectId.updates.tsx`, `apps/web/src/app/routes/app.messages.$conversationId.tsx`, `apps/web/tests/e2e/messages-decision.spec.ts`, `apps/web/tests/e2e/project-updates-screen.spec.ts`, `docs/evidence/task-263/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`, `ui.project-updates`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Nothing of the message is filled in; the address holds IDs only; no task is created by posting. The way back belongs to this visit of the page; no link from the decision to the message is stored (O9). The preview says "Only you see this here. It is not added to the update."
- **Depends On:** TASK-260, TASK-246
- **Blocked by:** `TASK-252` while it works in `features/project-updates`: this task runs after `TASK-252` or before that one has started. It needs the files, not the answer on the fill.
- **Visual Contract:** Update form with the message beside it (at most 384 px; folded above the form at 390 and 768 px) and the next-step line at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch. Rejected: a quote inside the form.
- **Done when:** (1) The whole way of AC-33 works by keyboard and by touch at 390 and 1366 px. (2) Both forms open empty. (3) Cancel at each step writes 0 rows. (4) When the room is lost the preview goes and the typed update stays. (5) After a reload of the room the next-step line is gone. (6) The text of the message is in no update, task, log or client page (all `e2e:messages-decision`).
- **Verification:** `e2e:messages-decision`, `e2e:project-updates-screen`, `e2e:message-task-bridge`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-decision-e2e`, `project-updates-screen-e2e`, `message-task-bridge-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** A stored link from the update to the message (O9)
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-264: Measure a refresh of 10 seconds for the open room (CHAT-09)
- **Requirement:** AC-26 (constraints: AC-23, `docs/spec/08` measurement envelope, `DEC-054` (7))
- **Risk Level:** R2
- **Job:** measurement, then a small change
- **Capability:** `testing-engineering`, `web-perf`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/api/conversations.ts`, `apps/web/scripts/benchmark-envelope*.mjs`, `apps/web/scripts/benchmark-envelope*.ts`, `apps/web/tests/e2e/messages-refresh.spec.ts`, `docs/evidence/task-264/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Only the visible open room and its thread; a hidden tab asks nothing. The interval is 25 s if a limit is missed. Every other list keeps its 25 to 30 s.
- **Depends On:** TASK-257
- **Done when:** (1) 20 sessions with one open room each, and again with an open thread each, run 10 minutes on the fixture of 50,000 messages; read p95 at most 750 ms and write p95 at most 1,500 ms (`benchmark-envelope`). (2) Requests a minute and D1 rows read are written down for 25 s and for 10 s. (3) A hidden tab makes 0 requests in 60 s (`e2e:messages-refresh`). (4) The result keeps or drops the change, and the report says which.
- **Verification:** `benchmark-envelope`, `e2e:messages-refresh`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `benchmark-envelope`, `messages-refresh-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Set the interval back to 25 s.
- **Non-Scope:** WebSockets, Durable Objects, any hosted run
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-265: Mentions in the room list, server (CHAT-10, part a)
- **Requirement:** AC-31 (constraint: AC-35)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/conversations.ts`, `apps/web/worker/conversations.ts`, `docs/openapi.json`, `scripts/generate-openapi.mjs`, `apps/web/tests/helpers/isolation-routes-conversations.ts`, `apps/web/tests/helpers/conversation-fixture.ts`, `apps/web/tests/unit/conversation-contract.test.ts`, `apps/web/tests/unit/messages-history.test.ts`, `apps/web/tests/integration/conversation-api.test.ts`, `apps/web/tests/integration/conversation-api-history.test.ts`, `apps/web/src/lib/conversations/room-read.ts`, `apps/web/tests/integration/conversation-mentions.test.ts`, `docs/evidence/task-265/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/app/**`
- **Canonical Contract Owners:** `packages/shared/src/contracts/conversations.ts`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. `LC-R4`. Counts from `message_mention`, not from the Inbox; in the same statement as `unread`; `null` together with it and under oversight. A mention is also counted in `messages`, or in `replies` of a followed thread. Archived rooms count until read. `unread` becomes messages, replies and mentions.
- **Depends On:** TASK-258
- **Done when:** (1) A mention above, below and in a followed, an unfollowed and a muted thread counts once and ends when that place is read. (2) Reading the Inbox item does not change it. (3) A mention of another person is never counted (all `int:conversation-mentions`). (4) The list keeps p95 at most 750 ms with 100 rooms; before and after are written down.
- **Verification:** `int:conversation-mentions`, `unit:conversation-contract`, `int:conversation-api`, `int:cross-team-isolation`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `e2e:messages-off`
- **Regression Checks:** `conversation-mentions-tests`, `conversation-contract-unit`, `conversation-api-tests`, `cross-team-isolation-tests`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `messages-off-e2e`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Screens, Inbox rows
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-285: Mentions in the room list, screens (CHAT-10, part b)
- **Requirement:** AC-31 (constraint: AC-35)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/room-list.tsx`, `apps/web/src/app/features/shell/messages-unread-count.tsx`, `apps/web/src/app/features/workspace-overview/conversation-links.tsx`, `apps/web/tests/unit/messages-count.test.ts`, `apps/web/tests/e2e/messages-count.spec.ts`, `apps/web/tests/e2e/workspace-attention.spec.ts`, `docs/evidence/task-285/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`, `ui.attention`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. The shared "has something new" function and its text learn mentions: "1 mention of you". "@ 1" stands before "3 new". `TASK-251` leaves `conversation-links.tsx` alone; this task may go first if `TASK-251` has not started that folder.
- **Depends On:** TASK-265, TASK-257, TASK-244
- **Blocked by:** `TASK-251`, and layout package 16 of `TASK-246`, while one of them works in `workspace-overview`.
- **Visual Contract:** Room row with "@" and "new", Overview and Team Workspace links at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch; at 390 px "@" stays when "new" has no space. Rejected: a mention shown by color alone.
- **Done when:** (1) A room with only a mention has the same answer and a text on Overview, Team Workspace and in the sidebar (`e2e:workspace-attention`). (2) The number follows the mention rule of `DEC-054` (3) (`unit:messages-count`, `e2e:messages-count`).
- **Verification:** `unit:messages-count`, `e2e:messages-count`, `e2e:workspace-attention`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-count-unit`, `messages-count-e2e`, `workspace-attention-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Changes to the Inbox
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-266: Reply summary of a message, server (CHAT-11, part a)
- **Requirement:** UI-11 (constraints: AC-22, AC-35)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/conversations.ts`, `apps/web/worker/conversations.ts`, `docs/openapi.json`, `scripts/generate-openapi.mjs`, `apps/web/tests/helpers/isolation-routes-conversations.ts`, `apps/web/tests/helpers/conversation-fixture.ts`, `apps/web/tests/unit/conversation-contract.test.ts`, `apps/web/tests/unit/messages-history.test.ts`, `apps/web/tests/integration/conversation-api.test.ts`, `apps/web/tests/integration/conversation-api-history.test.ts`, `apps/web/src/lib/conversations/message-read.ts`, `apps/web/tests/integration/conversation-reply-summary.test.ts`, `docs/evidence/task-266/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/app/**`
- **Canonical Contract Owners:** `packages/shared/src/contracts/conversations.ts`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. `LC-R4`. A message gains `replySummary`: last reply time, at most 3 people, unread number or `null` for a thread the reader does not follow; the whole summary is `null` without replies. Under oversight people and last reply time stay, because that read is recorded, and the unread number is `null`. `replyCount` stays. People are only those who wrote in that thread. No query per message.
- **Depends On:** TASK-261, TASK-265
- **Done when:** (1) 0, 1, 3 and 4 writers give 0, 1, 3 and 3 people. (2) The unread number equals what the thread shows as new. (3) A page of 50 messages needs the same number of statements as before (all `int:conversation-reply-summary`).
- **Verification:** `int:conversation-reply-summary`, `unit:conversation-contract`, `int:conversation-api`, `int:cross-team-isolation`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `e2e:messages-off`
- **Regression Checks:** `conversation-reply-summary-tests`, `conversation-contract-unit`, `conversation-api-tests`, `cross-team-isolation-tests`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `messages-off-e2e`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Screens
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-286: Message row with faces and reply line, screens (CHAT-11, part b)
- **Requirement:** UI-11 (constraints: AC-22, AC-25)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/message-stream.tsx`, `apps/web/src/app/features/messages/message-actions.tsx`, `apps/web/src/app/features/messages/thread-pane.tsx`, `apps/web/src/app/features/messages/linked-message.tsx`, `apps/web/src/components/ui/avatar.tsx`, `apps/web/tests/e2e/messages-shell.spec.ts`, `apps/web/tests/e2e/messages-thread.spec.ts`, `docs/evidence/task-286/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. No row tint and no frame; neutral initials. This task owns the task chip and shows its status as a line. Initials stand in an own 32 px column when the room is at least 560 px wide inside its padding, else 24 px in the name line. Text starts at the same place in every column of one view: with initials in the name line it starts under them, in room, thread and phone. The thread head shows the state the reader has: followed = Mute, not followed = Follow; "N new" only for a followed thread. On the phone the reply line and the task line are 24 px high with a target of 44 px that may reach into the space above and below.
- **Depends On:** TASK-266, TASK-292
- **Visual Contract:** Message row at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch, with and without a side part, hover, focus, open menu, many replies. Rejected: a color for each person, a tint on the row.
- **Done when:** (1) 0, 1, 3 and 4 writers show 0, 1, 3 and 3 faces; "2 new" equals the thread and is absent for a thread not followed (`e2e:messages-thread`). (2) Direct buttons exist only from 728 px inside width and never on touch. (3) Names of 60 characters do not touch the time or the buttons (`e2e:messages-shell`).
- **Verification:** `e2e:messages-shell`, `e2e:messages-thread`, `e2e:message-task-bridge`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-shell-e2e`, `messages-thread-e2e`, `message-task-bridge-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Reactions, pictures of people
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-267: Tasks of a conversation, read (CHAT-12)
- **Requirement:** AC-45 (constraints: AC-24, AC-25, AC-35)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/conversations.ts`, `apps/web/worker/conversations.ts`, `docs/openapi.json`, `scripts/generate-openapi.mjs`, `apps/web/tests/helpers/isolation-routes-conversations.ts`, `apps/web/tests/helpers/conversation-fixture.ts`, `apps/web/tests/unit/conversation-contract.test.ts`, `apps/web/tests/unit/messages-history.test.ts`, `apps/web/tests/integration/conversation-api.test.ts`, `apps/web/tests/integration/conversation-api-history.test.ts`, `apps/web/src/lib/conversations/task-source.ts`, `apps/web/tests/integration/conversation-tasks.test.ts`, `docs/evidence/task-267/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/app/**`
- **Canonical Contract Owners:** `packages/shared/src/contracts/conversations.ts`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. `LC-R4`. `GET /conversations/:id/tasks`, newest first, default 10, at most 50. Membership and the right to each task in one statement; a hidden task is left out silently and leaves no number.
- **Depends On:** TASK-266
- **Done when:** (1) A task in a project hidden from the reader is neither listed nor counted. (2) An unknown and a foreign room answer with the same `404` bytes except the request ID. (3) The owner under oversight gets `403`; a `limit` above 50 is `422`. (4) Paging over 55 tasks gives each once. (5) With `taskLinking` off the route is `404` (all `int:conversation-tasks`).
- **Verification:** `int:conversation-tasks`, `int:message-task-bridge`, `unit:conversation-contract`, `int:conversation-api`, `int:cross-team-isolation`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `e2e:messages-off`
- **Regression Checks:** `conversation-tasks-tests`, `message-task-bridge-tests`, `conversation-contract-unit`, `conversation-api-tests`, `cross-team-isolation-tests`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `messages-off-e2e`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Screens, a new task field
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-268: Details beside the room (CHAT-13)
- **Requirement:** AC-45 (constraint: AC-30)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/details-pane.tsx`, `apps/web/src/app/features/messages/room-pane.tsx`, `apps/web/src/app/features/messages/room-admin.tsx`, `apps/web/src/app/features/messages/messages-page.tsx`, `apps/web/src/app/features/messages/messages-search.ts`, `apps/web/src/app/features/messages/chat-layout.ts`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/routes/app.messages.$conversationId.tsx`, `apps/web/tests/e2e/messages-details.spec.ts`, `apps/web/tests/e2e/messages-admin.spec.ts`, `apps/web/tests/e2e/messages-shell.spec.ts`, `docs/evidence/task-268/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`, `ui.message-admin`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Order: About, Project now, Tasks from this conversation, People, Manage. The two places in `messages-shell.spec.ts` that look for the button `/people$/` change to the Details button, with the same demands on size and right edge. People and Manage move here and are not shown twice; the history notice stays in the header. Project facts come from existing routes only.
- **Depends On:** TASK-259, TASK-267, TASK-292
- **Visual Contract:** Details as pane and as page at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch: loading and failed per part, no task, oversight, retainer. Rejected: a card in the pane, a cut history notice, a second list of people.
- **Done when:** (1) Wherever a side part stands beside it, the room keeps at least 440 px (1024, 1366, 1440, 1536 px); at 390 and 768 px Details cover the room. (2) A thread replaces Details and closing it brings Details back; the address never holds both. (3) A failed project read leaves the other parts. (4) A retainer shows no percentage. (5) Under oversight only About, People and what is allowed remain. (6) A long project name wraps beside Close (all `e2e:messages-details`).
- **Verification:** `e2e:messages-details`, `e2e:messages-admin`, `e2e:messages-thread`, `e2e:messages-shell`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-details-e2e`, `messages-admin-e2e`, `messages-thread-e2e`, `messages-shell-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Files, decisions, own notes
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-269: Own threads, server (CHAT-14, part a)
- **Requirement:** AC-37 (constraint: AC-35)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/conversations.ts`, `apps/web/worker/conversations.ts`, `docs/openapi.json`, `scripts/generate-openapi.mjs`, `apps/web/tests/helpers/isolation-routes-conversations.ts`, `apps/web/tests/helpers/conversation-fixture.ts`, `apps/web/tests/unit/conversation-contract.test.ts`, `apps/web/tests/unit/messages-history.test.ts`, `apps/web/tests/integration/conversation-api.test.ts`, `apps/web/tests/integration/conversation-api-history.test.ts`, `apps/web/src/lib/conversations/thread-list.ts`, `apps/web/tests/integration/conversation-threads.test.ts`, `docs/evidence/task-269/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/app/**`
- **Canonical Contract Owners:** `packages/shared/src/contracts/conversations.ts`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. `LC-R4`. `GET /messages/threads`, `filter=new` or `all`, default 20, at most 50, excerpts of at most 200 characters. The fixed address stands before `/messages/:rootId`. Follow or mention and present membership are checked in the same statement. Reading the list writes nothing. The number of new replies is `null` for a thread the reader does not follow; an unread mention there is marked. A `limit` above 50 is `422`.
- **Depends On:** TASK-266
- **Done when:** (1) `new` holds the followed threads with new replies and the threads with an unread mention, in the rooms of the reader, and nothing else. (2) A muted thread is absent until somebody names the reader there. (3) A lost team removes its threads at the next read. (4) Opening the list changes 0 rows (all `int:conversation-threads`). (5) p95 at most 750 ms on the fixture.
- **Verification:** `int:conversation-threads`, `unit:conversation-contract`, `int:conversation-api`, `int:cross-team-isolation`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `e2e:messages-off`
- **Regression Checks:** `conversation-threads-tests`, `conversation-contract-unit`, `conversation-api-tests`, `cross-team-isolation-tests`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `messages-off-e2e`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Screens
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-287: Threads page (CHAT-14, part b)
- **Requirement:** AC-37 (constraint: AC-25)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/threads-page.tsx`, `apps/web/src/app/features/messages/room-list.tsx`, `apps/web/src/app/features/messages/messages-page.tsx`, `apps/web/src/app/features/messages/return-link.tsx`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/routes/app.messages.threads.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/e2e/messages-threads.spec.ts`, `docs/evidence/task-287/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`, `ui.routes`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Tabs New replies and All. A row opens the thread at the first new reply. Rows are data rows with one hairline. A followed thread shows its number of new replies, a thread with only a mention shows "@".
- **Depends On:** TASK-269, TASK-286
- **Visual Contract:** Threads page at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch: new, all, empty, failed, lost access. Rejected: a whole message in a row, a row that marks itself read.
- **Done when:** (1) The number at Threads equals the list. (2) Back returns to the same row, or to the next one if it left the filter. (3) Empty texts: "You are up to date." and "Threads you start or answer appear here." (all `e2e:messages-threads`).
- **Verification:** `e2e:messages-threads`, `e2e:messages-thread`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-threads-e2e`, `messages-thread-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** A bulk read action
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-270: Search in a conversation and by day, server (CHAT-15, part a)
- **Requirement:** AC-40 (constraint: AC-35)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/conversations.ts`, `apps/web/worker/conversations.ts`, `docs/openapi.json`, `scripts/generate-openapi.mjs`, `apps/web/tests/helpers/isolation-routes-conversations.ts`, `apps/web/tests/helpers/conversation-fixture.ts`, `apps/web/tests/unit/conversation-contract.test.ts`, `apps/web/tests/unit/messages-history.test.ts`, `apps/web/tests/integration/conversation-api.test.ts`, `apps/web/tests/integration/conversation-api-history.test.ts`, `packages/shared/src/contracts/search.ts`, `apps/web/src/lib/search/message-search.ts`, `apps/web/src/lib/conversations/message-read.ts`, `apps/web/worker/search.ts`, `apps/web/tests/helpers/isolation-routes-search.ts`, `apps/web/tests/integration/message-search*.test.ts`, `apps/web/tests/integration/conversation-day.test.ts`, `docs/evidence/task-270/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/app/**`
- **Canonical Contract Owners:** `packages/shared/src/contracts/conversations.ts`, `packages/shared/src/contracts/search.ts`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. `LC-R4`. Filters `conversationId`, `senderId`, `from`, `to`; `day` for the messages of a room. No full-text index; the filters are part of the cursor; days are WIB; an unknown or unreadable `senderId` gives an empty result; the text of a query is in no log.
- **Depends On:** TASK-267
- **Done when:** (1) Each filter alone and all together give the expected hits (`int:message-search`). (2) A message at 23:59 and one at 00:00 WIB fall on different days. (3) A cursor used with another filter is `422`. (4) An unreadable room is `404`, oversight `403`. (5) A day without messages opens the next message, a day after the last message the end of the room, and `day` with `before`, `after` or `around` is `422` (`int:conversation-day`). (6) p95 at most 750 ms for one room with 50,000 messages (`benchmark-message-search`).
- **Verification:** `int:message-search`, `int:conversation-day`, `benchmark-message-search`, `unit:conversation-contract`, `int:conversation-api`, `int:cross-team-isolation`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `e2e:messages-off`
- **Regression Checks:** `message-search-tests`, `conversation-day-tests`, `benchmark-message-search`, `conversation-contract-unit`, `conversation-api-tests`, `cross-team-isolation-tests`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `messages-off-e2e`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Screens, a search index, direct messages
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-288: Search in a conversation and jump to a day, screens (CHAT-15, part b)
- **Requirement:** AC-40 (constraint: AC-25)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/search/**`, `apps/web/src/app/routes/app.search.tsx`, `apps/web/src/app/features/messages/message-stream.tsx`, `apps/web/src/app/features/messages/message-history.ts`, `apps/web/src/app/features/messages/room-pane.tsx`, `apps/web/src/app/features/messages/details-pane.tsx`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/api/search.ts`, `apps/web/tests/e2e/message-search.spec.ts`, `docs/evidence/task-288/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.message-search`, `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. The room is a removable filter on the Search page, with Person, From and To. The day line is a button: First unread, Last week, Beginning or a date. Ctrl+F stays the one of the browser. This task may go before `TASK-253` if that one has not started `features/search`.
- **Depends On:** TASK-270, TASK-268, TASK-244
- **Blocked by:** `TASK-253` while it works in `features/search`.
- **Visual Contract:** Search with its filters (a sheet at 390 px, one line from 768 px) and the day menu at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch. Rejected: a hidden active filter.
- **Done when:** (1) Search from Details and from the "/" list opens the page with the room set, and Back returns to the room. (2) No hit says "No message with this text in <room>." and offers all conversations. (3) A day after the last message goes to the newest and says so (all `e2e:message-search`).
- **Verification:** `e2e:message-search`, `e2e:messages-off-search`, `e2e:search-screen`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `message-search-e2e`, `messages-off-search-e2e`, `search-screen-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Saved searches
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-271: Lines for records of the app, server (CHAT-16, part a)
- **Requirement:** AC-34 (constraint: AC-35)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/references.ts`, `apps/web/src/lib/references/reference-read.ts`, `apps/web/worker/references.ts`, `apps/web/worker/index.ts`, `docs/openapi.json`, `scripts/generate-openapi.mjs`, `apps/web/tests/helpers/isolation-routes-references.ts`, `apps/web/tests/helpers/isolation-routes.ts`, `apps/web/tests/integration/reference-read.test.ts`, `docs/evidence/task-271/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/app/**`
- **Canonical Contract Owners:** `packages/shared/src/contracts/references.ts`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. `LC-R4`. `POST /references/resolve` for tasks, projects and conversations: `conversationId` is required and needs membership (`403` under oversight, else `404`); at most 50 references; a conversation is answered only if the reader belongs to it; one D1 batch, the rights of the reader, no key and no audit row. The answer never says that something was left out. No stored limit per person, because a third kind would rebuild `conversation_rate_limit`.
- **Depends On:** TASK-261, TASK-268
- **Done when:** (1) A reader without the project gets the same answer for a hidden and for an invented ID. (2) 51 references, another kind or a missing `conversationId` are `422`. (3) A renamed task shows its new name at the next read (all `int:reference-read`).
- **Verification:** `int:reference-read`, `unit:conversation-contract`, `int:conversation-api`, `int:cross-team-isolation`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `e2e:messages-off`
- **Regression Checks:** `reference-read-tests`, `conversation-contract-unit`, `conversation-api-tests`, `cross-team-isolation-tests`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `messages-off-e2e`
- **Reopen Conditions:** The answer tells a hidden record from an absent one.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Screens, foreign addresses, records of Batch 06
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-289: Lines for records of the app, screens (CHAT-16, part b)
- **Requirement:** AC-34 (constraints: AC-35, AC-39)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/reference-line.tsx`, `apps/web/src/app/features/messages/message-links.ts`, `apps/web/src/app/features/messages/message-stream.tsx`, `apps/web/src/app/api/references.ts`, `apps/web/tests/e2e/messages-references.spec.ts`, `docs/evidence/task-289/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Same origin only. At most 3 lines for each message; status as a line. The place is reserved from the first drawing with the kind that the address names. A second batch only when a page holds more than 50.
- **Depends On:** TASK-271, TASK-292
- **Visual Contract:** Lines below a message at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch: reserved, filled, not visible; 44 px high at 390 and 768 px, 32 px from 1366 px. Rejected: a frame, a jump of the text, a hint that something is hidden.
- **Done when:** (1) A reader without the project sees the address and a line with only the kind, also for an invented ID. (2) The fourth address in a message has no line. (3) A renamed task shows its new name at the next refresh. (4) No text above or below a line moves (0 px) when title and status arrive or stay away. (5) With the Batch 06 modules off their addresses stay plain (all `e2e:messages-references`).
- **Verification:** `unit:messages-links`, `e2e:messages-references`, `e2e:messages-links`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-links-unit`, `messages-references-e2e`, `messages-links-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Previews of foreign addresses
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-272: Reopen an archived channel, server (CHAT-17, part a)
- **Requirement:** AC-41 (reserved for open point O14 of `DEC-054`)
- **Risk Level:** R3 (guarded write)
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/guarded-columns.ts`, `apps/web/src/db/guarded-root-conditions.ts`, `apps/web/src/db/guarded-conversation-conditions.ts`, `apps/web/src/lib/conversations/room-commands.ts`, `apps/web/src/lib/conversations/room-read.ts`, `packages/shared/src/contracts/conversations.ts`, `apps/web/worker/conversations.ts`, `docs/openapi.json`, `scripts/generate-openapi.mjs`, `apps/web/tests/helpers/isolation-routes-conversations.ts`, `apps/web/tests/helpers/conversation-fixture.ts`, `apps/web/tests/unit/conversation-contract.test.ts`, `apps/web/tests/unit/messages-history.test.ts`, `apps/web/tests/integration/conversation-api.test.ts`, `apps/web/tests/integration/conversation-api-history.test.ts`, `packages/shared/src/contracts/activity.ts`, `apps/web/tests/integration/conversation-rooms.test.ts`, `apps/web/tests/integration/conversation-reopen.test.ts`, `apps/web/tests/integration/d1-mutation-conversation*.test.ts`, `docs/evidence/task-272/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/app/**`
- **Canonical Contract Owners:** `packages/shared/src/contracts/conversations.ts`, `packages/shared/src/contracts/activity.ts`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. `LC-R4`. Order of answers as `DEC-039`, with `422` for a room that is not archived. `allowedActions` gains `reopen`. Both archive columns become empty in one write; audit `conversation.reopened` with IDs only; nobody is notified. No change in `drizzle`. Read the guard files again first: `TASK-136` changed them.
- **Depends On:** TASK-268
- **Blocked by:** **Waits for the owner:** O14 of `DEC-054`. After a yes `p1` first enters AC-41, the change to `DEC-039` (2) and the sentences of `docs/spec/02`, `06`, `07` and `08`; after a no this contract is dropped. Then: any other open guard task.
- **Done when:** (1) Leader `200`, Staff `403`, outsider `404`, old version `409`, a replay the same answer; a project discussion is refused with the answer that archive gives today; an open channel `422`. (2) Two leaders at once make one change and one audit row. (3) The next message gets the next number (all `int:conversation-reopen`).
- **Verification:** `int:conversation-reopen`, `int:conversation-rooms`, `int:d1-mutation`, `unit:conversation-contract`, `int:conversation-api`, `int:cross-team-isolation`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `e2e:messages-off`
- **Regression Checks:** `conversation-reopen-tests`, `conversation-rooms-tests`, `d1-mutation-tests`, `conversation-contract-unit`, `conversation-api-tests`, `cross-team-isolation-tests`, `openapi-check`, `typecheck`, `lint`, `codemap-check`, `messages-off-e2e`
- **Reopen Conditions:** A room is reopened by somebody who may not archive it, or twice.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Project discussions, screens
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope. The guard refuses an empty actor column.

### TASK-290: Reopen an archived channel, screens (CHAT-17, part b)
- **Requirement:** AC-41 (reserved for open point O14 of `DEC-054`; constraint: AC-25)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/room-admin.tsx`, `apps/web/src/app/features/messages/details-pane.tsx`, `apps/web/src/app/features/activity-log/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/tests/e2e/messages-admin.spec.ts`, `apps/web/tests/e2e/activity-log-screen.spec.ts`, `apps/web/tests/unit/activity-log-labels.test.ts`, `docs/evidence/task-290/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.message-admin`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. The screen reads `allowedActions.reopen`, never a role. One confirmation in Details. `TASK-253` changes `features/activity-log` too: one after the other.
- **Depends On:** TASK-272, TASK-244
- **Blocked by:** **Waits for the owner:** O14 of `DEC-054`, as `TASK-272`. Also `TASK-253` while it works in `features/activity-log`.
- **Visual Contract:** Archived channel with Details and the confirmation at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch. Rejected: the action for a project discussion or in the message list.
- **Done when:** (1) A leader reopens from Details and can write at once; Staff see no action. (2) The archive dialog no longer says "cannot be undone" (`e2e:messages-admin`). (3) Activity names the act (`unit:activity-log-labels`).
- **Verification:** `unit:activity-log-labels`, `e2e:messages-admin`, `e2e:activity-log-screen`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `activity-log-labels-unit`, `messages-admin-e2e`, `activity-log-screen-e2e`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** A notice to the members
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-273: Everyone here (CHAT-18)
- **Requirement:** AC-31 (constraints: AC-23, `DEC-054` (9))
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/mention-list.tsx`, `apps/web/src/app/features/messages/message-mentions.ts`, `apps/web/src/app/features/messages/message-composer.tsx`, `apps/web/src/app/features/messages/message-draft.ts`, `apps/web/src/app/features/messages/message-stream.tsx`, `apps/web/tests/unit/messages-mentions.test.ts`, `apps/web/tests/e2e/messages-everyone.spec.ts`, `docs/evidence/task-273/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Ordinary mention IDs that the browser showed; no new server rule: more than 20 mentioned people stay `422`, as today. Offered only to people who may post in an open room; not in threads. Counted are the other active members, never the writer or the owner under oversight.
- **Depends On:** TASK-285
- **Visual Contract:** Entry in the "@" list and the question "Notify 8 people?" at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch: a sheet at 390 and 768 px, a popover at Send above. Rejected: sending before the answer.
- **Done when:** (1) With 1, 5, 6, 20 and 21 others: entry, entry, question, question, no entry (`unit:messages-mentions`). (2) Each person gets one notice. (3) Typed "@everyone" names nobody. (4) A person who left in between gives the present mention error, and the text stays (all `e2e:messages-everyone`).
- **Verification:** `unit:messages-mentions`, `e2e:messages-everyone`, `int:conversation-inbox`, `e2e:messages-zoom`, `e2e:messages-off`, `typecheck`, `lint`, `codemap-check`
- **Regression Checks:** `messages-mentions-unit`, `messages-everyone-e2e`, `conversation-inbox-tests`, `messages-zoom-e2e`, `messages-off-e2e`, `typecheck`, `lint`, `codemap-check`
- **Reopen Conditions:** A named check fails again, a right is wider than the contract, or a speed limit is missed.
- **Rollback/Migration State:** Revert the commit, or switch `HYBRID_MESSAGES` off; no records change.
- **Non-Scope:** Groups of people, a rule for leaders only
- **Escalation Conditions:** A second statement that decides access, a rebuilt table, a missed speed limit, or a change of scope.

### TASK-274: Exit gate of stages 1 and 2 (CHAT-19)
- **Requirement:** AC-35 (constraints: AC-21 to AC-34, AC-37 to AC-40, AC-45)
- **Risk Level:** R2
- **Job:** verification
- **Capability:** `testing-engineering`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/e2e/hybrid-continuity*.spec.ts`, `docs/evidence/task-274/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** `LC-R1`, `LC-R3`. Nothing is repaired here; a fault opens its own task. Two parts are conditional and are not in Depends On. `TASK-263` (CHAT-08): finished, or named in the report as deferred together with AC-33 and the reason. `TASK-272` and `TASK-290` (CHAT-17, AC-41): checked only if the owner accepted O14 and they are finished; otherwise named as waiting for the owner. The gate does not wait for the fill of `TASK-249`.
- **Depends On:** TASK-257, TASK-258, TASK-259, TASK-260, TASK-261, TASK-262, TASK-264, TASK-285, TASK-286, TASK-287, TASK-288, TASK-289, TASK-273
- **Visual Contract:** All surfaces of Messages at 390, 768, 1024, 1366, 1440 and 1536 px and 683x384, by keyboard and touch, by keyboard and touch.
- **Done when:** (1) Every scenario has a status label and evidence, or is named as deferred under the two conditions above. (2) The full browser suite passes once (`e2e-shards`). (3) The speed limits are measured again. (4) The off profile makes 0 message requests (`e2e:messages-off`). (5) A frame count of 0 at rest is shown for list, room, thread, Details and Threads at the widths of `LC-R3`. (6) A trial with five people is asked of the owner and never claimed without it.
- **Verification:** `e2e:hybrid-continuity`, `e2e-shards`, `ui-gate-all`, `benchmark-envelope`, `benchmark-message-search`, `e2e:messages-off`, `project-check`, `codemap-check`
- **Regression Checks:** `hybrid-continuity-e2e`, `e2e-shards`, `ui-gate-all`, `benchmark-envelope`, `benchmark-message-search`, `messages-off-e2e`, `project-check`, `codemap-check`
- **Reopen Conditions:** A scenario fails on the integrated tree.
- **Rollback/Migration State:** Not applicable: tests and evidence only.
- **Non-Scope:** Repairs, new features, a trial with real content
- **Escalation Conditions:** A fault crosses two tasks, or a limit is missed on the integrated tree.
