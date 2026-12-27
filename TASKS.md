# Tasks — dotteam

Updated: 2026-12-28

Keep this file under 50 KB with open work only, listed in execution order.
Finished contracts move to `docs/archive/TASKS-<date>.md` (see
`~/.config/ai/policies/planning-artifacts.md` → Hot files). Never renumber or
reuse a task ID once a task has started.

Every task has exactly one primary requirement from `docs/PRD.md` or
`docs/spec/05`, `07`, `12` (`FR-*`, `UI-*`, `AC-*`, `AC-CJ-*`, `AC-INT-*`;
DEC-001); other IDs are constraints. Declared risk is never below the
`diff-risk` floor of the task's paths (`wrangler`, `drizzle`, `.github/workflows`,
auth and money paths are R3). R3 tasks need a separate independent reviewer
agent before integration. Per `DEC-031`, contracts that `p1` authors inside
`docs/PRD.md`, `docs/spec/01`–`12` and accepted `DEC-*` are pre-accepted; a task
enters execution when its dependencies passed and `STATUS.md` shows
`State: READY`.

Run protocol (one task per worktree under `~/Projects/.worktrees/dotteam/`):

```bash
delivery-ledger --repo . start --task TASK-NNN --requirement <ID> --risk <R> \
  --job <job> --capability <skill> --worker <agent-id> \
  --model <model> --provider <provider> --reasoning-effort <effort> \
  --allow '<glob>' [--allow '<glob>' ...] [--protect '<glob>'] \
  [--require-check <name> ...]
delivery-ledger --repo . record --check <name> --command '<cmd>'   # required checks: status comes from the exit code
delivery-ledger --repo . check-boundary                           # exit 2 = REVIEW_REQUIRED (every R3 task)
delivery-ledger --repo . review-boundary --reviewer <id> --reviewer-model <m> \
  --reviewer-provider <p> --reviewer-reasoning <e>                 # separate reviewer agent, after its PASS
delivery-ledger --repo . finish --result PASS|FAIL|BLOCKED --detail "<summary>"
```

Bind every name in a task's **Regression Checks** with `--require-check`.
Parallel work follows `DEC-031`: up to 3 `worker` subagents implement tasks in
their own worktrees and return code-only patches; `p1` runs the ledger protocol
above on `main` one task at a time in dependency order and commits locally
after each `PASS` (zero `git push`).

Use `record --status` only for observations that are not bound with
`--require-check`.

`STATUS.md` and `BUILD-LOG.md` are updated before `start` or after `finish`,
not inside a bounded run, unless a task lists them in `Allowed Paths`.

## In progress

No task is in progress.

## Pending

**Batch 04 — Client Project Journey (closed locally, `TASK-109` `PASS` on `a57d933`).** Tranche A (`TASK-096`–`099`) is archived in [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md), Tranche B1 (`TASK-100`–`105`) in [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md), and Tranche B2 (`TASK-106`–`109`, `REPAIR-B04-SNAPSHOT`, `REPAIR-B04-VISUAL`) in [`docs/archive/TASKS-2026-12-26.md`](docs/archive/TASKS-2026-12-26.md). Evidence: [`docs/evidence/batch-04/summary.md`](docs/evidence/batch-04/summary.md).

Batch 03 is done and archived in [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) and [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md).

Verification shorthand, expanded literally by `p1` into one `delivery-ledger
record --check <name> --command '<cmd>'` per token: `int:<f>` → check
`<f>-tests`, `heavy-run --lock dotteam-env -- pnpm test --project integration
<f>`; `unit:<f>` → `<f>-unit`, `pnpm test --project unit <f>`; `e2e:<f>` →
`<f>-e2e`, `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright
test <f>`; `gate:<f>` → `<f>-ui-gate`, `heavy-run --lock dotteam-env -- node
apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/<f>`; `project-check` →
`heavy-run --lock dotteam-env -- project-check --full .`; `codemap-check` →
`codemap --root . --check`; `typecheck` → `pnpm typecheck`; `lint` → `pnpm
lint`; `cli:<f>` → `<f>-cli-tests`, `pnpm --dir packages/cli test <f>`. The UI gate is `ui-audit check --surface admin --contract
design/admin-contract.json` (including geometry) on each snapshot at its own
width, 390/1366/1536 px (`DEC-031` (7)). Each wave ends with `project-check`,
`codemap-check`, `delivery-ledger --repo . verify` and `ci-local`; integration
and browser suites never run together (A7).

**Batch 05 — Integrations closed `PASS` with `TASK-133` on 2026-12-27** ([summary](docs/evidence/batch-05/summary.md); contracts in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md)). The repairs `REPAIR-UI-LOWS`, `REPAIR-CHECKIN-ORDERS` and `REPAIR-BODY-LIMIT` closed `PASS` after it.

**Hybrid Messages (`DEC-033`, `DEC-034`, `DEC-036`–`DEC-039`; in execution).** Decisions, shared rules (`HM-R*`), registers and all contracts stay in [`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md); part 1 (waves H.1 and H.2) closed `PASS` and is archived in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) and [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md); part 2 is below. `TASK-117` (DMs) stays `DEFERRED`.

**Hybrid Messages, part 2 of 2 (waves H.3 to H.6).**

### TASK-114: Connect shell, rooms and retained-history disclosures
- **Requirement:** UI-11
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/messages/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/routes/app.messages*.tsx`, `apps/web/src/app/routes/app.more.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/unit/shell-nav-registry.test.ts`, `apps/web/tests/e2e/shell-navigation.spec.ts`, `apps/web/tests/e2e/messages-shell*.spec.ts`, `apps/web/tests/e2e/messages-off*.spec.ts`, `apps/web/tests/e2e/messages-fixture.ts`, `docs/evidence/task-114/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** Uses the capability reader. Never shows an unusable Create action. Displays the retained-history disclosure (`DEC-034`) in BOTH the team-channel creation confirmation AND persistently in every team-channel header. Default off, five existing mobile tabs, independent draft per destination. `nav-registry.ts` stays a static list; the Messages entry follows Inbox and is filtered by the capability reader, hidden while loading and on error. Follows `HM-R5`. In a channel read under oversight the composer is replaced by one line that says only team members can post and that the read is recorded. A closed or archived room shows its reason instead of the composer. A `429` keeps the draft and says when to try again. Rename, archive and mention input belong to `TASK-193`. The route itself also shows its unavailable state when the flag is off.
- **Depends On:** TASK-113
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content; persistent team-channel header disclosure visible on every team channel. Save rendered states and geometry verdict.
- **Done when:** Open a room from the list, send once, return to the selected row; with the off profile no Messages entry exists on desktop or mobile; team-channel creation confirmation and persistent channel header both render retained-history disclosure; retry preserves newer edits; denial clears previews and stops the refresh; `/app/messages` opened directly with the off profile shows the unavailable state; Staff see no Create action; opening Messages as an `owner` outside every team writes no oversight row, and an opened channel shows the notice instead of the composer; two rooms keep two drafts; a `429` keeps the draft.
- **Verification:** e2e:messages-shell, gate:messages-shell, e2e:shell-navigation, gate:shell, unit:shell-nav-registry, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `messages-shell-e2e`, `messages-shell-ui-gate`, `shell-navigation-e2e`, `shell-ui-gate`, `shell-nav-registry-unit`, `typecheck`, `lint`, `messages-off-e2e`
- **Reopen Conditions:** Fixture or grant regression, or header disclosure missing on any viewport.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-190: Connect threads, the project discussion entry and the Inbox return path
- **Requirement:** UI-11
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/**`, `apps/web/src/app/features/project-tabs/**`, `apps/web/src/app/features/project-updates/**`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/routes/app.messages*.tsx`, `apps/web/src/app/routes/app.projects.$projectId*.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/e2e/messages-thread*.spec.ts`, `apps/web/tests/e2e/messages-fixture.ts`, `docs/evidence/task-190/**`, `apps/web/src/app/api/inbox.ts`, `apps/web/tests/e2e/messages-off-project*.spec.ts`, `apps/web/worker/inbox.ts`, `apps/web/src/lib/inbox/inbox-read.ts`, `packages/shared/src/contracts/inbox.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/tests/integration/{conversation-inbox,inbox-api-list,openapi-parity}.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/worker/auth.ts`, `apps/web/worker/public-journey.ts`
- **Canonical Contract Owners:** `ui.message-thread`
- **Accepted Invariants:** Thread on the same route with `?thread=` and `at=`; label the reply destination; Follow or Mute is separate from Save. The project tab opens the same Messages route with a return target that is one of the known internal routes, never a free URL; Start discussion only for a room administrator on an open project. Follows `HM-R5`: under oversight the notice replaces the reply composer and Follow or Mute is hidden; a closed or archived room allows no reply. Record decision opens the blank Updates form without a quote. Tab and action are hidden when `rooms` is off. Added at promotion (`docs/spec/04`, gaps found in `TASK-113` and `TASK-114`): the Updates tab of the Inbox gets a Messages filter, applied by the server inside the list query and offered only while `rooms` is on; the Inbox names its unread count per tab; a row that disappears after Mark read (`404`) hands focus to the next row or the list; the room list gets an Unread filter with Clear filters when nothing matches; a message row offers Copy link to its anchor.
- **Depends On:** TASK-114
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Open from project and Inbox, reply once, return to the selected row; Cancel on Record decision creates no update; an unavailable anchor never opens other content; denial clears the thread; an external, `//host` or unknown return target falls back to the room list; an oversight thread has no composer and no Follow; a closed project offers no Start discussion; a thread in a closed or archived room has no reply composer; Record decision opens a form without message text; with the off profile the tab, the action and the filter are absent; the Messages filter pages correctly past the first page and shows only items the person may read now; returning from a message restores tab, filter and row; a copied link opens its anchor.
- **Verification:** int:conversation-inbox, int:inbox-api-list, openapi-check, gate:inbox, e2e:messages-thread, gate:messages-thread, e2e:project-updates-screen, e2e:project-overview-screen, e2e:inbox-screen, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `conversation-inbox-tests`, `inbox-api-list-tests`, `openapi-check`, `inbox-ui-gate`, `messages-thread-e2e`, `messages-thread-ui-gate`, `project-updates-screen-e2e`, `project-overview-screen-e2e`, `inbox-screen-e2e`, `typecheck`, `lint`, `messages-off-e2e`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent access, DMs (`TASK-117`).
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-193: Add room administration and mention input
- **Requirement:** UI-11
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/tests/e2e/messages-admin*.spec.ts`, `apps/web/tests/e2e/messages-fixture.ts`, `docs/evidence/task-193/**`
- **Canonical Contract Owners:** `ui.message-admin`
- **Accepted Invariants:** Rename and archive appear only when the room answer of `TASK-112` permits them, send the loaded version and ask for a reload on `409`. The mention picker offers only the room members of that answer, at most 20 per message, in the main composer and in threads.
- **Depends On:** TASK-190
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** An `owner` and a Director of the team rename and archive a channel; Staff see neither action; an archived channel becomes read-only without a reload of the page; a person outside the room is never offered; the 21st mention is refused with a message and the text stays; keyboard selection returns focus to the text; project discussions show no Rename and no Archive action; a `409` on rename or archive asks for a reload; selecting a mention sends it in both the main composer and a thread reply.
- **Verification:** e2e:messages-admin, gate:messages-admin, e2e:messages-shell, e2e:messages-thread, typecheck, lint
- **Regression Checks:** `messages-admin-e2e`, `messages-admin-ui-gate`, `messages-shell-e2e`, `messages-thread-e2e`, `typecheck`, `lint`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent access, DMs (`TASK-117`).
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-115: Link tasks and personal saves with SQL-enforced `audienceRevision`
- **Requirement:** AC-24
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/permissions/**`, `apps/web/src/lib/projects/**`, `packages/shared/src/contracts/tasks.ts`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/tasks/**`, `apps/web/src/lib/conversations/**`, `apps/web/worker/tasks.ts`, `apps/web/worker/conversations.ts`, `apps/web/tests/integration/message-task-bridge*.test.ts`, `docs/evidence/task-115/**`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/tests/helpers/isolation-routes*.ts`, `apps/web/src/lib/integrations/activity-read.ts`, `apps/web/tests/integration/task-api-create.test.ts`, `apps/web/tests/integration/dry-run.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/lib/mcp/**`
- **Canonical Contract Owners:** `domain.task-source`
- **Accepted Invariants:** Per `HM-L1-03`: uses `message_save` and `message_task_source` tables from `TASK-111`. Enforces `taskLinking` flag server-side (`404` when disabled, including `POST /projects/:projectId/tasks` carrying either source field from a session). `sourceMessageId` and `audienceRevision` are strictly both-or-neither (`422` otherwise). Implements `GET /api/v1/projects/:projectId/task-audience?sourceMessageId=...` returning SHA-256 hex digest over canonical serialization (zero hidden member list). At `POST`, order is strictly: (1) `404` hidden/absent checks (`HM-R2`), (2) authorized idempotent replay receipt check before comparison, (3) build ONE live snapshot and recompute SHA-256, (4) `409 VERSION_CONFLICT` if digest differs from submitted `audienceRevision`, (5) bind that exact snapshot into the guarded D1 `INSERT` batch `json_each(?)` exact-set equality SQL checks plus `owner_user_id`/`lifecycle`/`archived_at`. Independent title, current source, and destination checks; saves are private references. Source fields are accepted from the web session only: a token, CLI or MCP request that carries either source field gets `422`, whatever the flag, and `create_task` in MCP keeps its schema. A request without a source keeps today's payload digest, so stored receipts still match. The receipt is found by `Idempotency-Key`; its payload digest includes both source fields, so the same key with another title or `audienceRevision` is `409 IDEMPOTENCY_CONFLICT`. Saves are one conditional statement without audit or outbox. Saving a message and using it as a source need membership of its room; oversight is not enough (`404`). All save routes enforce the `saves` flag; the saved list is paged and follows `HM-R3`; removing a save returns the same empty success whether or not a save, message or room membership existed. Save, audience and source-link routes refuse tokens (`403`). `GET /tasks/:taskId` does not change; the source link is a separate web-only read for room members, with one identical empty answer for a task without a source and for a source the actor cannot reach. History and thread reads return task chips only when `taskLinking` is on and only for tasks the actor sees, and none under oversight (scoped per `HM-R3`). `task.created` in Activity names no source, and audit holds its ID only. A dry run with source fields makes the same checks and writes nothing.
- **Depends On:** TASK-113
- **Done when:** Disabled `taskLinking` returns `404` on direct requests (including `POST …/tasks` with either source field); sending `sourceMessageId` without `audienceRevision` (or vice versa) returns `422`; swapping one member (same count!) **between GET and POST** AND **between snapshot and commit** both fail `409 VERSION_CONFLICT` with zero task/reference rows; lost-response replay returns the committed receipt instead of `409`; the same key with another `audienceRevision` returns `409 IDEMPOTENCY_CONFLICT`; suspending a source member changes the revision; hidden project/source returns `404`; `saves` off returns `404`; an `owner` under oversight can neither save nor use the message; after removal from the room the saved list, its count and the source link show nothing; a task without a source and one with a hidden source answer byte for byte the same; tokens get `403` on the new routes and `422` on `POST …/tasks` with either source field, also when `taskLinking` is off; removing a save gives the same answer for a saved, an unsaved and an absent message and after leaving the room; history and thread reads show task chips for visible tasks only, none for hidden projects, none under oversight, and none when `taskLinking` is off; saves write no audit or outbox row; `task.created` in Activity omits the source while audit holds only its ID; a dry run with source fields enforces the same `404`/`409`/`422` checks and writes nothing; zero title, count, or preview leaks in either direction.
- **Verification:** int:message-task-bridge, int:conversation-api, int:task-api, int:dry-run, int:mcp-endpoint, int:cross-team-isolation-routes, int:activity-api, unit:integrations-contract, openapi-check, typecheck, lint
- **Regression Checks:** `message-task-bridge-tests`, `conversation-api-tests`, `task-api-tests`, `dry-run-tests`, `mcp-endpoint-tests`, `cross-team-isolation-routes-tests`, `activity-api-tests`, `integrations-contract-unit`, `openapi-check`, `typecheck`, `lint`
- **Reopen Conditions:** Fixture or grant regression, or same-count swap commits.
- **Rollback/Migration State:** Disable writers and retain committed data.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant or scope change.

### TASK-116: Complete task, save and return surfaces
- **Requirement:** AC-25
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/**`, `apps/web/src/app/features/task-detail/**`, `apps/web/src/app/api/tasks.ts`, `apps/web/src/app/api/conversations.ts`, `apps/web/tests/e2e/message-task-bridge*.spec.ts`, `docs/evidence/task-116/**`, `apps/web/src/app/features/project-tasks/new-task-dialog.tsx`, `apps/web/src/app/routes/app.messages*.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/e2e/messages-fixture.ts`, `apps/web/tests/e2e/messages-off-task*.spec.ts`
- **Canonical Contract Owners:** `ui.task-source`
- **Accepted Invariants:** Fetch task-audience on destination change and require fresh confirmation on conflict. Follows `HM-R5`: Save needs `saves`, Create task, Open source and linked task chips need `taskLinking`, and none appears under oversight. Task detail shows nothing when the source read is empty. No hidden quote, cross-device draft promise or double submission.
- **Depends On:** TASK-193, TASK-115
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Journey 04 and 12 pass including lost response, blocked submit, save removal and focus return. Switching the destination loads a new audience and needs a new confirmation; a `409 VERSION_CONFLICT` keeps the text, shows the new audience and creates one task after confirmation; linked task chips show only when `taskLinking` is on and not under oversight; an oversight channel shows no Save or Create task action; Task detail renders no source block when the source read is empty; with the off profile none of the controls exists and task detail makes no source request.
- **Verification:** e2e:message-task-bridge, gate:message-task-bridge, e2e:project-tasks-screen, e2e:task-detail-screen, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `message-task-bridge-e2e`, `message-task-bridge-ui-gate`, `project-tasks-screen-e2e`, `task-detail-screen-e2e`, `typecheck`, `lint`, `messages-off-e2e`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-118: Align personal work and attention projections
- **Requirement:** AC-27
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/workspace-overview/**`, `apps/web/src/app/features/my-work/**`, `apps/web/src/app/features/team-workspace/**`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/api/inbox.ts`, `apps/web/tests/e2e/workspace-attention*.spec.ts`, `docs/evidence/task-118/**`, `apps/web/tests/e2e/messages-off-attention*.spec.ts`
- **Canonical Contract Owners:** `ui.attention`
- **Accepted Invariants:** Use existing scoped readers. Message and saved-item sections follow `HM-R5` and need `rooms` or `saves`. No fabricated capacity, hidden financial widgets or duplicate obligations.
- **Depends On:** TASK-116
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Journeys 02, 17 and 18 preserve scope and show partial failure separately from zero. With the off profile the four screens make no message or save request and show no failure; an `owner` sees no preview or unread count of a channel they are not a member of.
- **Verification:** e2e:workspace-attention, gate:workspace-attention, e2e:workspace-overview-screen, e2e:my-work-screen, e2e:team-workspace-screen, e2e:inbox-screen, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `workspace-attention-e2e`, `workspace-attention-ui-gate`, `workspace-overview-screen-e2e`, `my-work-screen-e2e`, `team-workspace-screen-e2e`, `inbox-screen-e2e`, `typecheck`, `lint`, `messages-off-e2e`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-119: Measure and scope `instr()` message discovery (no FTS5)
- **Requirement:** AC-26
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/conversations/**`, `apps/web/tests/integration/message-retention*.test.ts`, `packages/shared/src/contracts/search.ts`, `apps/web/src/lib/search/**`, `apps/web/worker/search.ts`, `apps/web/tests/integration/message-search*.test.ts`, `docs/evidence/task-119/**`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/tests/integration/search-api*.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `api.search`
- **Accepted Invariants:** Exclude DMs. `type=message` runs its own item and count statements in one D1 `batch()`, never a sixth `UNION ALL` arm; `all`, the five kinds and their `counts` stay unchanged (message search has its own request and response schema, so `SEARCH_TYPES` and the present screen do not change). The query length and page bounds of the present search apply. Scope follows `HM-R3`. Message hits come only from rooms the actor belongs to; owner oversight adds none. A personal token with `type=message` gets `403`. Uses the indexed room scope + the unindexed `body_normalized` column created in `TASK-111` (bounded `instr()` search; **NO FTS5 virtual tables**, banned in Batches 01–08 per `DEC-032` (6) — FTS5 requires a separate ADR only if `instr()` fails `<= 750 ms` p95!). Gate search on scoped retention, offboarding, restore, and removal tests; separately measure HTTP delivery against `TASK-110` budgets. No live index or socket. The screen is `TASK-192`.
- **Depends On:** TASK-116
- **Done when:** Disabled `messageSearch` returns `404` on direct search requests; excluded users get no hits or counts: an `owner` for a channel they are not a member of, a removed and a suspended person; an actor with more than 100 rooms gets correct hits; a personal token with `type=message` gets `403`; synthetic DM rows never match; archived rooms stay searchable for members, and revoked people stay denied after a restore; `type=all` returns no message and its statement is unchanged; `EXPLAIN QUERY PLAN` confirms conversation-scope index lead; zero FTS5 virtual tables exist; record plan, p95, freshness, load, and failures against `TASK-110` budgets.
- **Verification:** int:message-retention, int:message-search, int:search-api, int:cross-team-isolation-discovery, unit:integrations-contract, openapi-check, typecheck, lint
- **Regression Checks:** `message-retention-tests`, `message-search-tests`, `search-api-tests`, `cross-team-isolation-discovery-tests`, `integrations-contract-unit`, `openapi-check`, `typecheck`, `lint`
- **Reopen Conditions:** Fixture or grant regression, or FTS5 table introduced without an ADR.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent access, FTS5 experiments, manual hard purge.
- **Escalation Conditions:** `instr()` misses `<= 750 ms` p95 on the 50,000-message synthetic envelope; record evidence and propose an ADR (Lane 1).

### TASK-192: Show message results in search
- **Requirement:** AC-26
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/search/**`, `apps/web/src/app/api/search.ts`, `apps/web/tests/e2e/message-search*.spec.ts`, `apps/web/src/app/routes/app.search.tsx`, `apps/web/tests/e2e/search-screen.spec.ts`, `apps/web/tests/e2e/messages-off-search*.spec.ts`, `docs/evidence/task-192/**`
- **Canonical Contract Owners:** `ui.message-search`
- **Accepted Invariants:** Messages is a result type of its own, shown only when `messageSearch` is on (`HM-R5`). Its results and count load with a separate request; a failure of that request shows an error on Messages only, never `0`, and the present types keep working. Late answers are ignored. A result opens the matching anchor, and Back restores query, selection and scroll.
- **Depends On:** TASK-119
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** A result opens its message and Back restores the search; a failed Messages request shows an error on Messages (never `0`) and leaves the other types usable; a hit is gone after access is lost; with the off profile there is no Messages type and no request for it.
- **Verification:** e2e:message-search, gate:message-search, e2e:search-screen, e2e:messages-off (off profile, `HM-R6`), typecheck, lint
- **Regression Checks:** `message-search-e2e`, `message-search-ui-gate`, `search-screen-e2e`, `messages-off-e2e`, `typecheck`, `lint`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent access, search API.
- **Escalation Conditions:** Conflicting grant or scope change.

### TASK-120: Add personal shortcuts and contextual create
- **Requirement:** AC-28
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/search/**`, `apps/web/src/app/features/messages/**`, `apps/web/tests/e2e/workspace-shortcuts*.spec.ts`, `docs/evidence/task-120/**`, `apps/web/tests/e2e/shell-navigation.spec.ts`, `apps/web/tests/unit/shell-nav-registry.test.ts`, `apps/web/tests/e2e/messages-off-shortcuts*.spec.ts`
- **Canonical Contract Owners:** `ui.shortcuts`
- **Accepted Invariants:** Actor-scoped session recents and shortcuts only. No persisted preference store without a separately reviewed contract. Follows `HM-R5`. Recents are checked against the rooms and projects the actor can open now before a title is shown, and are cleared on sign-out and on a change of person. Rooms read under oversight never enter recents. Contextual create offers only what the actor may create, and never a DM.
- **Depends On:** TASK-118, TASK-192
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Clear, revoke and switch identities without stale titles; command cancellation causes no write; after removal from a channel its name is gone from the palette without a click; Staff see no team-channel command; highlighting an oversight channel writes no audit row; an opened oversight channel does not enter recents; with the off profile no message command exists.
- **Verification:** e2e:workspace-shortcuts, gate:workspace-shortcuts, e2e:shell-navigation, unit:shell-nav-registry, e2e:search-screen, e2e:messages-shell, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `workspace-shortcuts-e2e`, `workspace-shortcuts-ui-gate`, `shell-navigation-e2e`, `shell-nav-registry-unit`, `search-screen-e2e`, `messages-shell-e2e`, `typecheck`, `lint`, `messages-off-e2e`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-121: Prove hybrid continuity and fallback
- **Requirement:** AC-29
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/spec/12-acceptance-and-traceability.md`, `docs/spec/09-delivery-roadmap.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `OBSERVABILITY.md`, `apps/web/tests/e2e/hybrid-continuity*.spec.ts`, `docs/evidence/task-121/**`, `apps/web/tests/e2e/messages-off*.spec.ts`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/wrangler.jsonc`, `.github/**`
- **Canonical Contract Owners:** `delivery.hybrid`
- **Accepted Invariants:** The orchestrator writes the five documents at integration; the worker writes the browser tests and the evidence. Record optional scope explicitly. Require `TASK-117` evidence if DMs are enabled; otherwise prove no DM entry, no callable DM command (`404` on direct request), and mark DM journeys `DEFERRED`. No navigation replacement or hosted resources.
- **Depends On:** TASK-120
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** All enabled journeys and rollback pass with local evidence and required visual verdict. The rollback proof turns the flags off over a fixture that already holds rooms, messages, saves, alerts and linked tasks: `GET /api/v1/conversations/capabilities` returns `200` with all flags `false`, every other conversation, save, linking, message search and DM request returns `404`, and task detail, search, overview, My work, team workspace and Inbox show no error and no message data. After the documents are written, `python3 -B scripts/check-md-links.py` passes. List each of the 18 journeys once with its result, fixture, revision, and artifact or deferral reason. Compare HTTP freshness and local p95 with `TASK-110` targets and `TASK-119` results; require independent approval.
- **Verification:** e2e:hybrid-continuity, gate:hybrid-continuity, e2e-shards, ui-gate-all, openapi-check, project-check, codemap-check, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `hybrid-continuity-e2e`, `hybrid-continuity-ui-gate`, `e2e-shards`, `ui-gate-all`, `openapi-check`, `project-check`, `codemap-check`, `typecheck`, `lint`, `messages-off-e2e`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

**Deferred hosted work (unchanged).**

### TASK-013: Staging environment, deploy workflow and smoke script
- **Requirement:** AC-19 (constraints: AC-20, DEC-006, DEC-012, DEC-030, `docs/spec/10` §Route and binding plan)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `wrangler`, `github-actions`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`, `scripts/**`, `OBSERVABILITY.md`, `docs/evidence/**`, `STATUS.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`
- **Canonical Contract Owners:** `platform.environments`, `delivery.deploy`
- **Blocked by:** Completion of 100% local full-stack development across `Batches 01–08` (`DEC-030`), owner deploy approval, Cloudflare Billing page confirmation for Workers Paid (`DEC-012`), repository switch to PRIVATE (`DEC-006`)
- **Accepted Invariants:** Staging has its own Worker, D1, R2 and secrets; synthetic data only; preview and `workers.dev` hosts enforce the same routing and authorization; when hosted resources are created in this Final Deployment Phase, D1 and R2 provision in Asia-Pacific via `--location apac` (`locationHint: "apac-se"` if Durable Objects are adopted) and hosted `wrangler.jsonc` enables `observability.enabled: true` and `observability.traces.enabled: true` (`DEC-030`).
- **Depends On:** TASK-012
- **Regression Checks:** `staging-smoke`
- **Done when:** The staging smoke script exits 0 against staging for health, routing headers and a denied unauthenticated request.
- **Verification:** `scripts/staging-smoke.sh`
- **Reopen Conditions:** A staging binding or secret is shared with another environment.
- **Rollback/Migration State:** Staging only; teardown steps recorded in `docs/evidence/`.
- **Non-Scope:** Production
- **Escalation Conditions:** Plan limits or cost exceed the owner-approved budget.

### TASK-014: Remote MCP authorization (read-only)
- **Requirement:** AC-INT-09 (constraints: AC-INT-02, AC-18, DEC-004, DEC-010, DEC-027, DEC-030, `docs/spec/07` §MCP tools and transports)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `better-auth-security`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `packages/shared/**`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `apps/web/tests/integration/**`, `docs/evidence/**`, `DECISIONS.md`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `integration.mcp`, `identity.oauth`
- **Blocked by:** TASK-013 (deferred to Final Deployment Phase per `DEC-030`; local `stdio`/localhost MCP grant & D1 revocation tests run locally during `Batch 05`)
- **Accepted Invariants:** The MCP endpoint and its OAuth metadata run inside the single Worker; grants and immediate next-request revocation are D1-backed with zero KV grace period across Web/CLI/MCP and proposal-only MCP guardrails (`403 FORBIDDEN` on high-risk actions per `DEC-027`); adopting a KV-backed OAuth provider or a second Worker requires a new `DECISIONS.md` entry first; negotiated protocol versions are recorded per tested client.
- **Depends On:** TASK-013
- **Regression Checks:** `mcp-auth-tests`
- **Done when:** Integration tests cover discovery, audience mismatch, revoked grant and scope denial; one pinned MCP client completes authenticated read-only calls against staging, recorded in `docs/evidence/`.
- **Verification:** `pnpm test --project integration mcp`
- **Reopen Conditions:** A tool call succeeds after grant revocation.
- **Rollback/Migration State:** Staging only
- **Non-Scope:** Write tools, local stdio bridge (Batch 05)
- **Escalation Conditions:** No supported client works with the single-Worker design.

### TASK-015: D1 + R2 restore rehearsal and cost estimate
- **Requirement:** AC-20 (constraints: `DEC-017`, `DEC-021`, `DEC-027`, `DEC-030`, `docs/spec/10` §Recovery and releases, §Observability and operating budget)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `cloudflare`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `scripts/**`, `docs/evidence/**`, `OBSERVABILITY.md`, `docs/spec/12-acceptance-and-traceability.md`, `CODEMAP.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** `operations.recovery`, `operations.cost`
- **Blocked by:** TASK-013 (deferred to Final Deployment Phase per `DEC-030`)
- **Accepted Invariants:** Restore targets an isolated database and bucket using the weekly encrypted D1 export, SHA-256 checksum manifest, and physical immutable copies of referenced active R2 objects (`DEC-017`, `DEC-021`, `DEC-027`); jobs and notifications stay paused; revoked credentials and share links stay revoked after restore; no external effect is replayed.
- **Depends On:** TASK-013
- **Regression Checks:** `restore-rehearsal`
- **Done when:** A timed restore of the encrypted D1 export, SHA-256 checksum manifest, and physical immutable R2 object copies is recorded against the accepted weekly backup policy (`12` weekly backups, `RPO <= 7 days`, `RTO <= 4 hours` per `DEC-017`, `DEC-021`, and `DEC-027`), and measured staging usage produces a monthly cost estimate the owner reviews.
- **Verification:** `scripts/restore-rehearsal.sh` against staging, evidence in `docs/evidence/`
- **Reopen Conditions:** Restore reactivates a revoked credential or link.
- **Rollback/Migration State:** Isolated copies only
- **Non-Scope:** Production backups
- **Escalation Conditions:** Recovery objectives cannot be met on the chosen plan.

Local Batches 02–08 in `docs/spec/09` get their contracts when the previous
batch reaches its last wave; `TASK-013`–`015` and `Batch 09` hosted release
gates execute in the Deferred Final Post-Development Deployment Phase
(`DEC-030`).

## Done

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`), [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`) and [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md) (Batch 04 tranche B1: `TASK-100`–`TASK-105`), and [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) (`REPAIR-UI-GATE-CONCURRENCY`, Batch 05, Hybrid Messages part 1 up to `TASK-189`), and [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md) (`TASK-113`).
