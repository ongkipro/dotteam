# Tasks — dotteam

Updated: 2026-12-27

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

**Batch 05 — Integrations closed `PASS` with `TASK-133` on 2026-12-27** ([summary](docs/evidence/batch-05/summary.md); contracts in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md)). `REPAIR-UI-LOWS` closed `PASS` after it. Two small repairs stay open and block nothing: `REPAIR-CHECKIN-ORDERS` and `REPAIR-BODY-LIMIT`.

**Hybrid Messages (`DEC-033`, `DEC-034`, `DEC-036`–`DEC-039`; in execution).** Decisions, shared rules (`HM-R*`), registers and all contracts stay in [`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md); part 1 (waves H.1 and H.2) is below, part 2 follows when it closes. `TASK-117` (DMs) stays `DEFERRED`.

### REPAIR-CHECKIN-ORDERS: Answer the last rare event orders of the check-in card
- **Requirement:** AC-17 (constraints: AC-16)
- **Risk Level:** R2
- **Job:** repair
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/daily-checkin/**`, `apps/web/tests/unit/checkin-model.test.ts`, `apps/web/tests/e2e/repair-ui-screens.spec.ts`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `packages/**`
- **Canonical Contract Owners:** `ui.daily-checkin-card`
- **Accepted Invariants:** (1) A refused save (`refused`, `reload-failed`) is still unanswered when a later refetch finds this window's own earlier save: the text stays and the card says that the earlier save went through and this note is not saved. (2) One rule for focus: when any load removes the focused control of the card, also Cancel, focus goes to the receipt, or to the Open/Hide button when there is no check-in. It replaces the special cases. Focus outside the card never moves.
- **Depends On:** REPAIR-UI-LOWS
- **Regression Checks:** `checkin-model-unit`, `repair-ui-screens-e2e`, `typecheck`, `lint`
- **Done when:** Reducer tests cover both forms after `429` and after a failed reload; browser tests cover a prompt that ends, a new day over the submitted view and a new day under Cancel, each failing on the old code.
- **Verification:** `unit:checkin-model`, `e2e:repair-ui-screens`, `typecheck`, `lint`
- **Reopen Conditions:** A check-in note is lost or overwritten without the user's Save.
- **Rollback/Migration State:** Revert the files; no data.
- **Non-Scope:** Any other screen.
- **Escalation Conditions:** The rule needs an API change.

### REPAIR-BODY-LIMIT: Bound the request body of every session command
- **Requirement:** AC-19
- **Risk Level:** R3
- **Job:** repair
- **Capability:** `application-security`, `workers-best-practices`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/tests/integration/body-limit*.test.ts`, `apps/web/tests/integration/files-*.test.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `packages/shared/src/contracts/common.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `worker.request-limits`
- **Accepted Invariants:** The session API reads command bodies in full today; only uploads, `/mcp` and the GitHub webhook have a cap. One shared limit covers every JSON body under `/api/v1`, and counts the bytes that arrive, never only `Content-Length`. Above it the answer is `413` in the normal error envelope, before any parsing or write. The limit is larger than the largest valid body of every present contract. The existing caps of uploads, `/mcp` and the webhook keep their values and answers.
- **Depends On:** TASK-110
- **Regression Checks:** `body-limit-tests`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Done when:** A body one byte above the limit is refused on a session route and on a token route, with and without a true `Content-Length`, and no row changes; one at the limit reaches validation; a test lists every body-reading route and fails for one outside the limit.
- **Verification:** `int:body-limit`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A new route reads a body without the limit.
- **Rollback/Migration State:** Remove the middleware; no data.
- **Non-Scope:** Better Auth routes, rate limits, hosted WAF rules.
- **Escalation Conditions:** A valid body of a present contract is above the limit.

**Hybrid Messages, part 1 of 2 (waves H.1 and H.2).**

### TASK-110: Freeze conversation scope and compatibility
- **Requirement:** FR-03
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/spec/02-feature-specification.md`, `docs/spec/07-api-cli-mcp.md`, `docs/spec/08-security-quality.md`, `packages/shared/src/contracts/conversations.ts`, `apps/web/tests/unit/conversation-contract*.test.ts`, `docs/evidence/task-110/**`, `docs/openapi.json`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `shared.conversations`
- **Accepted Invariants:** Signed-off history, retention, room permissions, paired `audienceRevision` canonical format, atomic rate-limit bounds, server-side disabled-flag behavior, and `TASK-117` `DEFERRED` default per `DEC-033` (`HM-L1-01`–`05`, `HM-L2-01`–`02`). Record fixture volume, concurrency, and p95/freshness targets per spec 12; no implied DM access. The contract also fixes: (a) `docs/spec/07` line 88 ("bound to actor, source and destination") changes to the canonical string of `HM-L1-03`, which has no actor; (b) `sortedProjectViewerIds` are the active users who see the destination project and `sortedSourceMemberIds` the room members of `HM-R1`, each at most 250 IDs (`422` above); (c) `sourceMessageId` and `audienceRevision` live in a separate web-only request schema, not in `createTaskRequestSchema`; (d) message search has its own item and response variant, and the existing kinds, `all` and `counts` stay unchanged; (e) the retained-history text and the flag names; (f) `docs/spec/02` and `docs/spec/08` state the oversight and posting rules of `DEC-036` and the order of `HM-R2`; (g) `body_normalized` is the existing `normalizeName()` of the trimmed text, the function that search already applies to its query. (h) duplicate mention IDs are removed before the limit of 20 is checked; (i) thread progress has its own route, `POST /messages/:rootId/read`, taking a message ID, never a sequence number; the subscription route takes the root message ID (no room ID), the choice and an `expectedVersion` of 0 or more (0 for the first follow or mute); the thread read returns the actor's choice and its version. The orchestrator writes the `docs/spec/**` changes from the worker's proposed text.
- **Depends On:** TASK-109, TASK-133
- **Blocked by:** `TASK-133` closure (`PASS`, Batch 05 gate and Wave 1 thin CLI/MCP integration). The owner start command of 2026-12-27 covers this task.
- **Done when:** Schema fixtures reject unknown fields, enforce both-or-neither `sourceMessageId` + `audienceRevision`, verify canonical serialization stability, and prove legacy readers compatible. 21 mention IDs with one duplicate pass, 21 different ones fail. `expectedVersion` 0 passes on the subscription schema; a progress request without a message ID fails.
- **Verification:** unit:conversation-contract, unit:integrations-contract, openapi-check, typecheck, lint
- **Regression Checks:** `conversation-contract-unit`, `integrations-contract-unit`, `openapi-check`, `typecheck`, `lint`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent/CLI/MCP access, manual hard-purge UI/API (deferred to Batch 08/admin).
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-111: Add guarded room, message, progress, rate-limit and discovery storage
- **Requirement:** AC-21
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/schema.ts`, `apps/web/src/db/*-schema.ts`, `apps/web/drizzle/**`, `packages/shared/src/contracts/inbox.ts`, `apps/web/src/lib/inbox/inbox-read.ts`, `apps/web/src/app/features/inbox/inbox-definitions.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/src/lib/dev-seed/seed-counts.ts`, `apps/web/tests/helpers/db-*-reset.ts`, `apps/web/tests/integration/conversation-storage*.test.ts`, `apps/web/tests/integration/d1-schema*.test.ts`, `apps/web/tests/integration/coordination-schema.test.ts`, `apps/web/tests/integration/execution-schema.test.ts`, `docs/evidence/task-111/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `db.conversations`
- **Accepted Invariants:** Sole Drizzle migration writer for Hybrid Messages: one generated migration `0009`, then edited by hand under the rules in the headers of `0006` and `0007` (additive only, with the sole exception of the `notification` leaf rebuild below; zero rebuild of `comment` or parent tables; NO FTS5 virtual tables per `DEC-032` (6)): creates `conversation` (unique scope identity for team+normalized name, project, or ordered DM pair), `message` (unique `(conversation_id, sequence)`, same-room root by a composite foreign key `(conversation_id, root_message_id)` to a unique `(conversation_id, id)`; `body_normalized` stored without an index of its own; index `(conversation_id, root_message_id, sequence)`), `conversation_read_state` (unique `(actor_id, conversation_id)`), `thread_subscription` (unique `(actor_id, root_id)` follow, mute or no choice + last reply sequence, `version` that counts changes of the choice and is 0 without one, composite foreign key `(conversation_id, root_id)` to `message`, index `(root_id, actor_id)`), `message_mention` (unique `(message_id, user_id)`), `message_save` (unique `(actor_id, message_id)`), `message_task_source` (unique `(task_id, message_id)`, index on `message_id`), and dedicated **`conversation_rate_limit`** (separate from `auth_rate_limit`, keyed `(bucket_kind, actor_id, scope_id, window_start)` using `DEC-029` `strftime` bounds, with an indexed `expires_at`), plus a **leaf rebuild of `notification`** (same `0006` pattern, `PRAGMA defer_foreign_keys = on`, row/`rowid` copy) making `project_id` nullable for message alerts and adding nullable `conversation_id`/`message_id` and message notification kinds so `TASK-113` needs no migration! Uses current D1 grants (`team_membership` / `activeMemberSeesProjectSql`). `conversation` and `message` carry `id`, `version`, `last_mutation_id`, `created_at` and `updated_at`. `CHECK`s tie `project_id`, `conversation_id` and `message_id` of `notification` to its kinds as in `HM-R4`: a message kind has no project and has both other IDs, every other kind the reverse. The new kinds join `INBOX_ITEM_KINDS` and its labels here; no writer uses them before `TASK-113`, and the `project` inner join hides rows without a project until then. No new job name: `job_run.job_name` has a `CHECK`.
- **Depends On:** TASK-110
- **Done when:** Fresh and upgraded test D1 enforce unique scopes, same-room roots, read/subscription/save/mention uniqueness, and one `conversation_rate_limit` row per key and window; upgraded test D1 preserves existing `notification` row count and `rowid`s and passes `PRAGMA foreign_key_check`; zero FTS5 virtual tables exist; a reply cannot point at a root in another room.
- **Verification:** int:conversation-storage, int:d1-schema, int:coordination-schema, int:execution-schema, int:inbox-api, unit:seed, int:seed, openapi-check, typecheck, lint, project-check
- **Regression Checks:** `conversation-storage-tests`, `d1-schema-tests`, `coordination-schema-tests`, `execution-schema-tests`, `inbox-api-tests`, `seed-unit`, `seed-tests`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** Fixture or grant regression, FTS5 table added, or auth rate-limit table reused.
- **Rollback/Migration State:** Additive only; disable writers and retain committed data. Verify upgrade and rollback on synthetic DB.
- **Non-Scope:** Hosted changes, agent access, manual hard purge.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-191: Add room and message events to Activity
- **Requirement:** AC-21
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/activity.ts`, `apps/web/src/lib/integrations/activity-read.ts`, `apps/web/tests/integration/activity-api.test.ts`, `docs/openapi.json`, `apps/web/src/app/features/activity-log/**`, `apps/web/tests/unit/integrations-contract*.test.ts`, `apps/web/tests/e2e/activity-log-screen*.spec.ts`, `docs/evidence/task-191/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`
- **Canonical Contract Owners:** `api.activity`
- **Accepted Invariants:** Adds the resource types `conversation` and `message` before `TASK-188` makes them guarded roots. Both are owner-only. `message` events appear only when the reader filters by that type, and the list without a type filter leaves them out (`DEC-037`). The Activity page of `TASK-131` gets the two labels and nothing else. A later task registers its own audit actions in `ACTIVITY_FIELDS`, never with message text.
- **Depends On:** TASK-111
- **Visual Contract:** The Activity page keeps its layout at 390/1366/1536 px; the only change is two entries in the resource type filter. Anything else is rejected.
- **Done when:** A message event is absent from the list without a type filter, present with `resourceType=message` for the owner; a room event is in the owner's list; both are absent for a Director and a CTO, without a filter and with `resourceType=conversation` or `resourceType=message`; the owner's type filter shows both labels at the three widths, and the UI gate passes over the Activity snapshot folder that `TASK-131` writes; the 50,000-event Activity budget test still passes.
- **Verification:** int:activity-api, unit:integrations-contract, e2e:activity-log-screen, gate:activity-log, openapi-check, typecheck, lint
- **Regression Checks:** `activity-api-tests`, `integrations-contract-unit`, `activity-log-screen-e2e`, `activity-log-ui-gate`, `openapi-check`, `typecheck`, `lint`
- **Reopen Conditions:** A `conversation` or `message` event is visible to a non-owner, or a `message` event appears without the filter.
- **Rollback/Migration State:** Remove the two types; audit rows stay.
- **Non-Scope:** Guard, routes of rooms and messages, migrations.
- **Escalation Conditions:** The Activity budget is exceeded.

### TASK-188: Extend the guarded mutation for rooms, messages and audience equality
- **Requirement:** AC-22
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/guarded-*.ts`, `apps/web/src/lib/guarded-mutation.ts`, `apps/web/src/lib/permissions/**`, `apps/web/src/lib/jobs/outbox-dispatch.ts`, `apps/web/src/lib/jobs/ephemeral-retention-cleanup.ts`, `apps/web/tests/unit/guard-*.test.ts`, `apps/web/tests/integration/d1-mutation*.test.ts`, `apps/web/tests/integration/guard-column-checks.test.ts`, `apps/web/tests/integration/jobs-outbox-dispatch.test.ts`, `apps/web/tests/integration/jobs-retention-cleanup.test.ts`, `apps/web/tests/helpers/db-mutation-*.ts`, `docs/evidence/task-188/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `db.guarded-mutation`
- **Accepted Invariants:** The only guard change of Hybrid Messages. (1) Roots `conversation` and `message`; `message` is append-only, leaves `body` and `body_normalized` out of audit and outbox (`unauditedColumns`), and takes `sequence` as `MAX + 1` inside the insert. (2) New root conditions, ranked and answered as in `HM-R2`: room reader; room member; room administrator; room writable; the reply target is a root of this room; every mentioned user is a room member, as one JSON array of at most 20 IDs; the rate window has room; the source message is in a room the actor is a member of; audience unchanged, with both ID lists as JSON of at most 250 IDs. No condition holds for a `dm` room. Creating a room has its own conditions, because no room exists yet: the team exists and the actor may administer its rooms; the project is visible, the actor has the authority, and the project is open; the rate window has room. Conditions of steps 4 and 5 outrank a stale version, as the present visibility kinds do; `expectedVersion` ranks after them and the receipt, before room writable. (3) `message_mention` as a child of `message`, and one fixed set-based child kind, not free SQL, for the rate-limit upsert, the notifications and the author's follow of `HM-R4`; it may write zero or more rows and applies the recipient rules in the same statement. The upsert writes `expires_at` as the end of the window in the `DEC-029` format: one minute after `window_start` for sends, one hour for team rooms. (4) `message_task_source` as a child of `task` creation. (5) `OUTBOX_AUTHORITY` re-checks the initiating actor: room administrator for `conversation`, room member for `message`. (6) `ephemeral_retention_cleanup` deletes rate windows by `expires_at`, at most `JOB_BATCH_LIMIT` per pass. Existing roots, conditions, digests and limits keep their behavior. `conversation_read_state`, `thread_subscription` and `message_save` never become roots.
- **Depends On:** TASK-191
- **Done when:** 40 parallel sends through the guard commit exactly 30, and a replay adds no count and still returns its receipt when the window is full; the failed condition, not the upsert, stops the batch; two concurrent project-room opens leave one row; for each pair of failing conditions the earlier step of `HM-R2` is reported; a mention of an `owner` outside the team fails; a follower who is also mentioned gets one row, the sender and a muted follower none, a muted person who is mentioned one; a reply keeps an existing mute; every condition refuses a `dm` room; each create condition fails with its answer in `HM-R2`, and the 11th new team room in an hour is refused; more than 250 viewer or source-member IDs fail with `422`; the cleanup deletes ended rate windows up to `JOB_BATCH_LIMIT` and keeps active ones; a progress-only row becomes a follow; a same-count member swap between snapshot and commit writes nothing; 20 mentions plus 49 followers commit in one batch within 50 children and 100 parameters per statement; no audit, outbox or receipt row contains the body; a suspended sender's event is `skipped_unauthorized`; every existing guard test passes with only its pinned lists extended.
- **Verification:** int:d1-mutation, int:guard-column-checks, unit:guard, unit:integrations-contract, int:activity-api, int:jobs-outbox-dispatch, int:jobs-retention-cleanup, openapi-check, typecheck, lint, project-check
- **Regression Checks:** `d1-mutation-tests`, `guard-column-checks-tests`, `guard-unit`, `integrations-contract-unit`, `activity-api-tests`, `jobs-outbox-dispatch-tests`, `jobs-retention-cleanup-tests`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A write bypasses a condition, or a burst passes the cap.
- **Rollback/Migration State:** Code only; roots stay unused while flags are off.
- **Non-Scope:** Routes, services, UI, Activity, migrations.
- **Escalation Conditions:** An existing guard test needs a changed expectation other than a pinned list.

### TASK-112: Expose scoped room reads, startup flags and recorded oversight
- **Requirement:** AC-21
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/wrangler.jsonc`, `apps/web/worker-configuration.d.ts`, `apps/web/vitest.config.ts`, `apps/web/playwright.config.ts`, `apps/web/tests/e2e/helpers/conversation-profile.ts`, `apps/web/tests/e2e/conversation-profile*.spec.ts`, `apps/web/worker/conversations.ts`, `apps/web/worker/index.ts`, `apps/web/src/lib/conversations/**`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/integrations/activity-read.ts`, `apps/web/tests/integration/activity-api.test.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/tests/helpers/isolation-routes*.ts`, `apps/web/tests/integration/cross-team-isolation-routes.test.ts`, `apps/web/tests/integration/conversation-api*.test.ts`, `docs/evidence/task-112/**`
- **Protected Paths:** `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`
- **Canonical Contract Owners:** `api.conversations`
- **Accepted Invariants:** Per `HM-L1-04`, `HM-L1-05`, `HM-L2-01`, in the order of `HM-R2`: enforces server-side flag checks (`404` when disabled, even on direct requests). Reads only; `TASK-194` adds the room commands. Bounds history (`30`/`50`). The same route with a root ID reads a thread, and roots carry their reply count. `GET /conversations/:id` returns the room, the actor's permitted actions and its room members, the only source for the mention picker. Mounts shared API-base module and capability reader per spec 07. Flags: one string variable `HYBRID_MESSAGES` in `vars` of `wrangler.jsonc`, a comma list of `rooms`, `saves`, `taskLinking`, `messageSearch`; empty in the file means all off; an unknown name is ignored; `dms` always reads `false`. `conversation-profile.ts` turns the four on for the browser suite; `DOTTEAM_E2E_MESSAGES=off` starts the same suite with all off and then `testMatch` selects only `messages-off*.spec.ts`, which the normal profile ignores, so no test is skipped. Integration tests run with the four on and prove the off path by calling the Worker with an empty value. History and thread reads follow `HM-R3`: under oversight they first write `conversation.oversight_read`, at most one row per owner, room and UTC clock hour (`DEC-036`). The room list shows an `owner` every channel, but no preview or unread count for a channel the owner is not a member of. Tests create rooms and messages directly in D1.
- **Depends On:** TASK-188
- **Done when:** Disabled flags return `404` while capabilities answer `200` with `false`; another team's room ID and an unknown one give the same `404`; a root ID of another room and a reply ID as root return `404`; a synthetic `dm` room is absent from the room list and gives participants and the `owner` `404` on room, history and thread reads, without an audit row; an oversight thread read with a root of another room leaves no audit row; an empty room and a root without replies return `200` with an empty list, while a member removed during the request gets `404`; offboarding mid-session denies next request. The room list shows no channel of another team to a non-member; for a channel under oversight the list and the room answer hold no preview and no unread count and write no audit row. Two oversight reads in one hour, history or thread, leave one audit row, and one in the next hour adds a second; a failed audit insert returns `503` without messages; a member's read writes no audit row; an `owner` suspended or demoted between the first check and the batch gets `404` and no message, both without an audit row in that hour (none is written) and with one from earlier in the hour. Restore proof: snapshot, revoke a member, restore the snapshot, re-apply the revocation before traffic opens, then history is denied. A personal token gets `403` on every conversation route, with the flag on or off. The Worker started by Playwright reports the four flags as on, which proves that the variable arrives.
- **Verification:** int:conversation-api, int:cross-team-isolation-routes, int:activity-api, unit:integrations-contract, unit:guard-bindings, e2e:conversation-profile, openapi-check, typecheck, lint, project-check
- **Regression Checks:** `conversation-api-tests`, `cross-team-isolation-routes-tests`, `activity-api-tests`, `integrations-contract-unit`, `guard-bindings-unit`, `conversation-profile-e2e`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** Fixture or grant regression, or a message is returned without a member or its audit row.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent access, DMs (`TASK-117`).
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-194: Open, rename and archive rooms
- **Requirement:** AC-21
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/conversations.ts`, `apps/web/src/lib/conversations/**`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/integrations/activity-read.ts`, `apps/web/tests/integration/activity-api.test.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/tests/helpers/isolation-routes*.ts`, `apps/web/tests/integration/conversation-rooms*.test.ts`, `docs/evidence/task-194/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`
- **Canonical Contract Owners:** `api.conversation-rooms`
- **Accepted Invariants:** Per `HM-L1-04`, `HM-L2-01`: `POST /conversations` opens a room as *Opening a room* in `HM-R2` says, and rename and archive follow the order of `HM-R2` with `expectedVersion` and `Idempotency-Key`. All write through the guard of `TASK-188`. `10` new team rooms/hour per leader (`429 RATE_LIMITED`; replays and existing rooms do NOT consume quota). A project discussion cannot be renamed or archived by itself (`422`).
- **Depends On:** TASK-112
- **Done when:** Two parallel opens return one room, also when the winner takes the last place of the window; opening an existing room with a new key at a full window returns `200` and uses no quota; the 11th new team room/hour returns `429`; a replay of the 10th open returns its receipt when the window is full; an archived channel and an existing discussion of a closed project open with `200` as read-only, and a new discussion on a closed project returns `422`; a Director gets `403` when creating for another team and for an unknown one, an `owner` `404` for an unknown one; a Director gets the same `404` for renaming another team's room and an unknown one; Staff archiving a channel of their team gets `403`; a stale `expectedVersion` returns `409`; renaming an archived channel or a project discussion returns `422`; a leader removed from the team before the commit writes nothing; flag off returns `404`; a personal token gets `403`.
- **Verification:** int:conversation-rooms, int:conversation-api, int:cross-team-isolation-routes, int:activity-api, unit:integrations-contract, openapi-check, typecheck, lint
- **Regression Checks:** `conversation-rooms-tests`, `conversation-api-tests`, `cross-team-isolation-routes-tests`, `activity-api-tests`, `integrations-contract-unit`, `openapi-check`, `typecheck`, `lint`
- **Reopen Conditions:** Fixture or grant regression, or rate limit allows burst past cap.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent access, DMs (`TASK-117`), sending.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-189: Send messages, replies and mentions with an atomic rate limit
- **Requirement:** AC-22
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/conversations.ts`, `apps/web/src/lib/conversations/**`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/integrations/activity-read.ts`, `apps/web/tests/integration/activity-api.test.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/tests/helpers/isolation-routes*.ts`, `apps/web/tests/integration/conversation-send*.test.ts`, `docs/evidence/task-189/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`
- **Canonical Contract Owners:** `api.messages`
- **Accepted Invariants:** `POST /conversations/:id/messages` per spec 07 and `HM-L1-04`: 1–4,000 Unicode code points after trim, one reply level, at most 20 unique eligible mentions (duplicate IDs are removed before the limit is checked), `Idempotency-Key`, `30` messages/min per actor per room. The receipt and the audit row hold ids only. The failed rate condition maps to `429 RATE_LIMITED`. Checks follow `HM-R2`. The send writes `body_normalized` with the function fixed in `TASK-110` and the `message_mention` rows. No Inbox row and no follow before `TASK-113`. An owner who is not a member of a team channel gets `403` on sending there (`DEC-036`).
- **Depends On:** TASK-194
- **Done when:** Parallel replay yields one effect, and a replay of the 30th send returns its receipt when the window is full; a replay after losing the room returns `404` without the receipt; blank text, 4,001 code points and 21 different mentions return `422`; the same person named twice gives one mention row; a reply to a reply and to a root of another room return `404`; the flag off returns `404`; mention rows and normalized text are stored; a changed payload with the same key fails; a sender revoked during the send gets no success receipt; 40 parallel sends allow exactly 30 and return `429` on 10 without blocking other members; an archived or closed room returns `422`; an owner outside the team gets `403`; an ineligible mention returns `422` without naming the person; offboarding mid-session denies the next request; a personal token gets `403`.
- **Verification:** int:conversation-send, int:conversation-api, int:cross-team-isolation-routes, int:activity-api, unit:integrations-contract, openapi-check, typecheck, lint
- **Regression Checks:** `conversation-send-tests`, `conversation-api-tests`, `cross-team-isolation-routes-tests`, `activity-api-tests`, `integrations-contract-unit`, `openapi-check`, `typecheck`, `lint`
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent access, DMs (`TASK-117`).
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-113: Separate read progress, Inbox delivery and outbox recheck
- **Requirement:** AC-23
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/inbox.ts`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/inbox/**`, `apps/web/src/lib/conversations/**`, `apps/web/worker/inbox.ts`, `apps/web/worker/conversations.ts`, `apps/web/src/app/api/inbox.ts`, `apps/web/src/app/features/inbox/**`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/tests/helpers/isolation-routes*.ts`, `apps/web/tests/integration/conversation-inbox*.test.ts`, `apps/web/tests/integration/inbox-api*.test.ts`, `apps/web/tests/e2e/inbox-screen*.spec.ts`, `apps/web/tests/e2e/inbox-fixture.ts`, `docs/evidence/task-113/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`
- **Canonical Contract Owners:** `api.inbox`
- **Accepted Invariants:** Uses `conversation_read_state` and `thread_subscription` tables from `TASK-111`; ships compatible readers before new event kinds; adds the notification and follow children of `TASK-188` to the send (`HM-R4`); list, count, mark-read and read-all include a message item only for a current room member and only while `rooms` is on, so an `owner` outside the team or a person removed later sees nothing; mute is not revocation. Message rows have no project, so the readers replace the inner join on `project` with a left join plus the room member rule of `HM-R1`. Room progress, thread progress and follow/mute are single conditional statements without audit or receipt, open to room members only, so an oversight read moves no progress. Room progress names a message of the same room, never a number, only moves forward, and leaves thread progress alone. Thread progress has its own route (`POST /messages/:rootId/read`): it names the root or a reply of that thread, only moves forward, and creates the row if none exists without turning follow on. The subscription route takes only the ID of the root message and an `expectedVersion`; the first follow or mute sends 0, and thread progress never changes the version. All is checked inside the statement. The thread read returns the actor's choice and its version. The room list gets its unread counts here. A personal token never reaches message kinds: list and unread count leave them out, and mark-read and read-all stay closed to tokens (`403`).
- **Depends On:** TASK-189
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Inbox read-all and room read both leave thread progress intact; progress to a message of another room and a subscription to a reply or to a root in a room the actor is not a member of return `404` and write nothing; thread progress moves forward only, refuses a reply of another thread with `404` and turns no follow on; the first follow and the first mute with version 0 succeed, also after thread progress, and a stale version returns `409`; in an archived room progress and mute still work; an `owner` outside the team, or removed from it, gets no alert, Inbox item or count, or room-list unread count, and cannot follow; with `rooms` off no message item or count is shown and marking one read returns `404`; a personal token sees no message item or count, and gets `403` on the three new routes, on marking one read and on read-all; one alert per event; stale device cannot rewind progress; a recipient revoked before the send gets no row, and one revoked after it sees no item and no count; after the restore sequence of `TASK-112`, send and Inbox stay denied.
- **Verification:** int:conversation-inbox, int:conversation-api, int:conversation-send, int:inbox-api, int:jobs-outbox-dispatch, int:cross-team-isolation, unit:integrations-contract, openapi-check, e2e:inbox-screen, gate:inbox, typecheck, lint
- **Regression Checks:** `conversation-inbox-tests`, `conversation-api-tests`, `conversation-send-tests`, `inbox-api-tests`, `jobs-outbox-dispatch-tests`, `cross-team-isolation-tests`, `integrations-contract-unit`, `openapi-check`, `inbox-screen-e2e`, `inbox-ui-gate`, `typecheck`, `lint`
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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`), [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`) and [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md) (Batch 04 tranche B1: `TASK-100`–`TASK-105`), and [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) (`REPAIR-UI-GATE-CONCURRENCY`).
