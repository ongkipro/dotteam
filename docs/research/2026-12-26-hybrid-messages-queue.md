# Hybrid Messages Queue — DEC-033 Technical Acceptance and Staged Contracts (`TASK-110`–`121`)

Recorded on 2026-12-26 under the owner's validated-research mandate and
[`DEC-031`](../../DECISIONS.md) (10) two-lane rules, closing Entry Evidence #4
(`DEC-033` technical acceptance and scheduling insertion point) in
[`docs/spec/09-delivery-roadmap.md`](../spec/09-delivery-roadmap.md#hybrid-readiness).
These contracts (`TASK-110`–`121`) move verbatim into [`TASKS.md`](../../TASKS.md)
**only after Batch 05 (`TASK-122`–`133`) closes `PASS` and archives**, so
`TASKS.md` stays under 50,000 bytes and Wave 1 thin CLI/MCP integration lands
first. Starting `TASK-110` requires both `TASK-133` closure (`PASS`) AND
explicit owner authorization (a separate go-ahead after `TASK-133`, unless
explicitly covered by the Batch 05 start command). No application code,
migration, or runtime proof exists for `TASK-110`–`121` yet.

## DEC-033 Technical Acceptance Decisions (2026-12-26)

| ID | Lane | Decision | Verified basis / rationale |
|---|---|---|---|
| `HM-L1-01` | Lane 1 | **Scope & disabled defaults:** additive `FR-03` extension covering Team channels and one Project discussion per project on existing guarded D1 mutations (`apps/web/src/lib/guarded-mutation.ts`), `project-visibility-sql.ts`, `audit_event`, `mutation_receipt`, `outbox_event`, and `notification`. Direct messages stay **OFF by default** (`TASK-117` is **`DEFERRED` / skipped** unless a separate owner decision plus oversight, participant-disclosure, and retention evidence authorizes enabling them). **No FTS5 virtual tables** (forbidden in Batches 01–08 per `DEC-032` (6) because standard D1 export excludes virtual tables; `TASK-119` benchmarks bounded `instr()` search on indexed scope + normalized column only, and FTS5 requires a separate ADR). **No Durable Objects or WebSockets** by default (bounded HTTP refresh `<= 30 s` foreground per `DEC-032` (6)). Zero CLI, MCP, AI, or public client-journey (`/p/*`) access. | Reuses the proven `Batch 00a`–`04` D1 guard/visibility stack without breaking `DEC-017` D1 backups, `DEC-032` (6), or public client isolation (`AC-08`). |
| `HM-L1-02` | Lane 1 | **Retention, offboarding & restore alignment:** message bodies, rooms, and task-source links follow `DEC-027` **`permanent_append_only`** retention (zero automated 30-day body purge); manual hard purge UI/API is explicitly **`Non-Scope`** of `TASK-110`–`121` (deferred to the Batch 08/admin purge workflow, where "unreferenced" means zero replies referencing root, zero `message_task_source` links, and zero `message_save` rows). Technical `mutation_receipt` replay stays `24 h` with `30 d` ephemeral purge; `audit_event` records IDs and outcomes only (zero message bodies, drafts, or search text). Offboarding/suspension revokes next-request access (`ADR-0001`), stops future notification delivery on D1 recheck (`apps/web/src/lib/jobs/outbox-dispatch.ts`), preserves original `sender_user_id` authorship, and keeps personal saves private and non-destructive. Offboarding and post-restore reconciliation (traffic paused until revoked members stay denied) are verified in `TASK-112` and `TASK-113`, NOT deferred solely to `TASK-119`. | Aligns Messages with `DEC-027` tiered retention and `docs/spec/08` §Message access and disclosure; no separate purge regime or silent deletion of shared history. |
| `HM-L1-03` | Lane 1 | **Paired, race-free `audienceRevision` semantics:** `sourceMessageId` and `audienceRevision` on `POST /api/v1/projects/:projectId/tasks` are strictly **both-or-neither** (`422 VALIDATION_FAILED` if only one is sent). `GET /api/v1/projects/:projectId/task-audience?sourceMessageId=...` builds the canonical string `v1|<projectId>|<ownerUserId>|<lifecycle>|<archivedAt|"">|<sourceRoomId>|<sortedProjectViewerIds.join(",")>|<sortedSourceMemberIds.join(",")>` and returns its SHA-256 hex digest (without exposing hidden member IDs). **At `POST /api/v1/projects/:projectId/tasks`:** (1) run `404` authorization/existence checks on project and source message; (2) check already-committed idempotent replay (with current authorization) **before** audience comparison so lost-response retries return their receipt instead of false `409`; (3) read **ONE** live snapshot (`project`, `source`, sorted active `viewerIds`, sorted `sourceMemberIds`) and recompute its SHA-256 hex digest; (4) return `409 VERSION_CONFLICT` with zero writes if the recomputed digest differs from the client-submitted `audienceRevision`; (5) bind **that exact same snapshot** into the guarded D1 `INSERT` batch, where SQL checks exact `json_each(?)` set equality for both live arrays plus `owner_user_id`/`lifecycle`/`archived_at` — so even a **same-count member swap** between GET and POST OR between snapshot and commit aborts atomically with zero task or reference writes! | Satisfies `DEC-034` ("Reconfirm after any audience revision, even with the same member count") and eliminates both omitted-confirmation and precheck-to-commit race gaps. |
| `HM-L1-04` | Lane 1 | **Workload envelope, bounds & atomic dedicated rate limits:** bound to `docs/spec/12` validation envelope (1 org, 10 teams, 50 users, 100 projects / 25 active, 20 concurrent active sessions, 50,000 synthetic messages). Message body `1`–`4,000` Unicode code points after trim; history page default `30`, max `50`; max `20` unique eligible mentions (`422` above). Dedicated **`conversation_rate_limit`** table (created in `TASK-111`, **separate from `auth_rate_limit`** so keys and cleanup never collide), keyed by `(bucket_kind, actor_id, scope_id, window_start)` using `DEC-029` `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` fixed windows: **`30` messages/min per actor per room** and **`10` new team rooms/hour per leader**, incremented atomically via conditional `INSERT … ON CONFLICT DO UPDATE … WHERE count < ?` inside the guarded batch (40 parallel sends allow exactly 30 and return `429 RATE_LIMITED` on 10; idempotent replays do NOT consume quota). Budgets: read p95 `<= 750 ms`, mutation p95 `<= 1,500 ms`, foreground freshness `<= 30 s`, zero non-indexed full scans on `conversation`/`message` hot queries (`EXPLAIN QUERY PLAN`). | Reuses `docs/spec/12` budgets and `DEC-029` `strftime` windowing without colliding with auth rate limits or allowing concurrent burst bypasses. |
| `HM-L1-05` | Lane 1 | **Feature discovery & server-side default-off gating:** `GET /api/v1/conversations/capabilities` returns server-derived booleans (`rooms`, `dms`, `saves`, `taskLinking`, `messageSearch`), defaulting `false` when unset. **Every conversation, save, linking, DM, and message-search endpoint enforces its flag server-side** (returning neutral `404` when disabled — never relying on `/capabilities` alone). Synthetic E2E profiles select flags strictly at process startup (`apps/web/tests/e2e/helpers/conversation-profile.ts`); zero per-request override headers or live flag mutation endpoints. | Prevents accidental exposure on direct requests and honors `docs/spec/07` §Messages API proposal. |
| `HM-L2-01` | Lane 2 | **Room grants & retained-history disclosure:** team-channel membership comes strictly from `team_membership`; project-room access comes strictly from `activeMemberSeesProjectSql(projectId)` (no parallel grant list). `owner` creates/renames/archives any team channel; `Director`/`CTO` creates/renames/archives channels strictly inside teams they belong to (`403` on other teams); `Staff` gets `403 FORBIDDEN` on room admin and participates (read/post/reply/save) in active team rooms they belong to. `owner`/`Director`/`CTO` seeing an open (`draft`/`active`/`on_hold`) project initializes its single project discussion; any active member seeing the project participates; `completed`/`canceled`/`archived` project rooms are read-only (`422`). Both team-channel creation confirmation AND the persistent channel header display the retained-history disclosure (`DEC-034`: future authorized team members can read retained history; removed members lose access on the next request). Workspace `owner` oversight emits an `audit_event` on oversight room reads (no silent auto-subscription; zero DM access while DMs remain off). | Dotflow: aligns Messages authority cleanly with `DEC-015`/`DEC-020`/`DEC-034` with zero ambiguous grant model. |
| `HM-L2-02` | Lane 2 | **Scheduling insertion point & start gate:** execute immediately **after Batch 05 closes `PASS` (`TASK-133`) and BEFORE Batch 06**, preserving accepted batch numbering (`Batch 05` → `Hybrid Messages FR-03 Extension` → `Batch 06` → `Batch 07` → `Batch 08` → `Batch 09`), never reusing `wave 4.5`. `TASK-110` pins `Depends On: TASK-109, TASK-133` AND requires explicit owner start authorization (separate go-ahead after `TASK-133` unless explicitly included in the Batch 05 start command). | Preserves Wave 1 thin CLI/MCP priority (`DEC-018`) and avoids colliding with Batch 06 scope (`DEC-023`/`DEC-028`). |

## Escalations

None pending beyond the two start gates noted above. DMs (`TASK-117`), FTS5,
Durable Objects/WebSockets, and durable favorites remain explicitly disabled
unless a later measured ADR/decision approves them.

## Staged Task Contracts (`TASK-110`–`121`)

All R3 tasks require an independent cross-family review before integration
(`DEC-031` (4)). Schema tables for `TASK-111`–`115` and `TASK-119` are
consolidated in `TASK-111` (single Drizzle migration writer per `DEC-031` A3).

### TASK-110: Freeze conversation scope and compatibility
- **Requirement:** FR-03
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/spec/02-feature-specification.md`, `docs/spec/07-api-cli-mcp.md`, `docs/spec/08-security-quality.md`, `packages/shared/src/contracts/conversations.ts`, `apps/web/tests/unit/conversation-contract*.test.ts`, `docs/evidence/task-110/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `shared.conversations`
- **Accepted Invariants:** Signed-off history, retention, room permissions, paired `audienceRevision` canonical format, atomic rate-limit bounds, server-side disabled-flag behavior, and `TASK-117` `DEFERRED` default per `DEC-033` (`HM-L1-01`–`05`, `HM-L2-01`–`02`). Record fixture volume, concurrency, and p95/freshness targets per spec 12; no implied DM access.
- **Depends On:** TASK-109, TASK-133
- **Blocked by:** `TASK-133` closure (`PASS`, Batch 05 gate and Wave 1 thin CLI/MCP integration) AND explicit owner authorization to start Hybrid Messages (separate go-ahead after `TASK-133` unless explicitly covered by the Batch 05 start command).
- **Done when:** Schema fixtures reject unknown fields, enforce both-or-neither `sourceMessageId` + `audienceRevision`, verify canonical serialization stability, and prove legacy readers compatible.
- **Verification:** unit:conversation-contract, typecheck, lint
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
- **Allowed Paths:** `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/src/lib/conversations/**`, `apps/web/tests/integration/conversation-storage*.test.ts`, `docs/evidence/task-111/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `db.conversations`
- **Accepted Invariants:** Sole Drizzle migration writer for Hybrid Messages (additive only, with the sole exception of the `notification` leaf rebuild below; zero rebuild of `comment` or parent tables; NO FTS5 virtual tables per `DEC-032` (6)): creates `conversation` (unique scope identity for team+normalized name, project, or ordered DM pair), `message` (unique `(conversation_id, sequence)`, same-room root CHECK, `body_normalized` indexed column scoped by `conversation_id`), `conversation_read_state` (unique `(actor_id, conversation_id)`), `thread_subscription` (unique `(actor_id, root_id)` follow/mute + last reply sequence), `message_mention` (unique `(message_id, user_id)`), `message_save` (unique `(actor_id, message_id)`), `message_task_source` (unique `(task_id, message_id)`), and dedicated **`conversation_rate_limit`** (separate from `auth_rate_limit`, keyed `(bucket_kind, actor_id, scope_id, window_start)` using `DEC-029` `strftime` bounds), plus a **leaf rebuild of `notification`** (same `0006` pattern, `PRAGMA defer_foreign_keys = on`, row/`rowid` copy) making `project_id` nullable for team-channel alerts and adding nullable `conversation_id`/`message_id` and message notification kinds so `TASK-113` needs no migration! Uses current D1 grants (`team_membership` / `activeMemberSeesProjectSql`).
- **Depends On:** TASK-110
- **Done when:** Fresh and upgraded test D1 enforce unique scopes, same-room roots, read/subscription/save/mention uniqueness, and `conversation_rate_limit` atomic cap; upgraded test D1 preserves existing `notification` row count and `rowid`s and passes `PRAGMA foreign_key_check`; zero FTS5 virtual tables exist; two concurrent opens produce one room; restore-reconciliation test confirms revoked members stay denied.
- **Verification:** int:conversation-storage, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression, FTS5 table added, or auth rate-limit table reused.
- **Rollback/Migration State:** Additive only; disable writers and retain committed data. Verify upgrade and rollback on synthetic DB.
- **Non-Scope:** Hosted changes, agent access, manual hard purge.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-112: Expose room admin, scoped history, atomic rate limits and retry-safe send
- **Requirement:** AC-22
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/playwright.config.ts`, `apps/web/tests/e2e/helpers/conversation-profile.ts`, `apps/web/worker/conversations.ts`, `apps/web/worker/index.ts`, `apps/web/src/lib/conversations/**`, `apps/web/tests/integration/conversation-api*.test.ts`, `docs/evidence/task-112/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `api.conversations`
- **Accepted Invariants:** Per `HM-L1-04`, `HM-L1-05`, `HM-L2-01`: guards writes at commit; enforces server-side flag checks (`404` when disabled, even on direct requests); owns room create/rename/archive API (`owner` any team, `Director`/`CTO` own teams only with `403` on other teams, `Staff` `403` on room admin, project rooms read-only `422` when `completed`/`canceled`/`archived`, explicit `owner` oversight read writes `audit_event`). Atomic conditional increment on `conversation_rate_limit`: `30` msgs/min per actor per room and `10` new team rooms/hour per leader (`429 RATE_LIMITED`; replays do NOT consume quota). Bounds history (`30`/`50`) and mentions (`20`). Mounts shared API-base module and capability reader per spec 07. Default-off synthetic startup profiles. Emits no new Inbox kinds until `TASK-113` readers ship.
- **Depends On:** TASK-111
- **Done when:** Parallel replay yields one effect; conflicting key fails; revoked sender gets no success receipt; 40 parallel sends allow exactly 30 and return `429` on 10 without blocking other members; 11th team room/hour returns `429`; Director archiving another team's channel returns `403`; archived project room returns `422`; offboarding mid-session denies next request; disabled flags return `404`.
- **Verification:** int:conversation-api, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression, or rate limit allows burst past cap.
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
- **Allowed Paths:** `packages/shared/src/contracts/inbox.ts`, `apps/web/src/lib/inbox/**`, `apps/web/src/lib/conversations/**`, `apps/web/src/lib/jobs/outbox-dispatch.ts`, `apps/web/worker/inbox.ts`, `apps/web/worker/conversations.ts`, `apps/web/src/app/api/inbox.ts`, `apps/web/src/app/features/inbox/**`, `apps/web/tests/integration/conversation-inbox*.test.ts`, `apps/web/tests/e2e/inbox-screen*.spec.ts`, `docs/evidence/task-113/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`
- **Canonical Contract Owners:** `api.inbox`
- **Accepted Invariants:** Uses `conversation_read_state` and `thread_subscription` tables from `TASK-111`; ships compatible readers before new event kinds; updates `outbox-dispatch.ts` to recheck conversation membership on dispatch (halting notifications for suspended/removed members); deduplicates mentions; mute is not revocation.
- **Depends On:** TASK-112
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Read-all leaves thread progress intact; one alert per event; stale device cannot rewind progress; revoked recipient receives no dispatched notification; offboarding/restore recheck passes.
- **Verification:** int:conversation-inbox, e2e:inbox-screen, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-114: Connect shell, rooms, threads and retained-history disclosures
- **Requirement:** UI-11
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/project-updates/**`, `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/messages/**`, `apps/web/src/app/features/project-tabs/**`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/routes/app.messages*.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/e2e/messages-shell*.spec.ts`, `docs/evidence/task-114/**`
- **Canonical Contract Owners:** `ui.messages`
- **Accepted Invariants:** Uses the capability reader. Never shows an unusable Create action. Displays the retained-history disclosure (`DEC-034`) in BOTH the team-channel creation confirmation AND persistently in every team-channel header. Project tab links to the same Messages route; Record decision opens the blank Updates form. Default off, five existing mobile tabs, independent draft per destination.
- **Depends On:** TASK-113
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content; persistent team-channel header disclosure visible on every team channel. Save rendered states and geometry verdict.
- **Done when:** Open from project and Inbox, reply once, return to the selected row; team-channel creation confirmation and persistent channel header both render retained-history disclosure; retry preserves newer edits; denial clears previews.
- **Verification:** e2e:messages-shell, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression, or header disclosure missing on any viewport.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-115: Link tasks and personal saves with SQL-enforced `audienceRevision`
- **Requirement:** AC-24
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `workers-best-practices`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/permissions/**`, `apps/web/src/lib/projects/**`, `packages/shared/src/contracts/tasks.ts`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/tasks/**`, `apps/web/src/lib/conversations/**`, `apps/web/worker/tasks.ts`, `apps/web/worker/conversations.ts`, `apps/web/tests/integration/message-task-bridge*.test.ts`, `docs/evidence/task-115/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `domain.task-source`
- **Accepted Invariants:** Per `HM-L1-03`: uses `message_save` and `message_task_source` tables from `TASK-111`. Enforces `taskLinking` flag server-side (`404` when disabled, including `POST /projects/:projectId/tasks` carrying `sourceMessageId`). `sourceMessageId` and `audienceRevision` are strictly both-or-neither (`422` otherwise). Implements `GET /api/v1/projects/:projectId/task-audience?sourceMessageId=...` returning SHA-256 hex digest over canonical serialization (zero hidden member list). At `POST`, order is strictly: (1) `404` hidden/absent checks, (2) authorized idempotent replay receipt check before comparison, (3) build ONE live snapshot and recompute SHA-256, (4) `409 VERSION_CONFLICT` if digest differs from submitted `audienceRevision`, (5) bind that exact snapshot into the guarded D1 `INSERT` batch `json_each(?)` exact-set equality SQL checks plus `owner_user_id`/`lifecycle`/`archived_at`. Independent title, current source, and destination checks; saves are private references.
- **Depends On:** TASK-114
- **Done when:** Disabled `taskLinking` returns `404` on direct requests (including `POST …/tasks` with `sourceMessageId`); sending `sourceMessageId` without `audienceRevision` (or vice versa) returns `422`; swapping one member (same count!) **between GET and POST** AND **between snapshot and commit** both fail `409 VERSION_CONFLICT` with zero task/reference rows; lost-response replay returns the committed receipt instead of `409`; hidden project/source returns `404`; zero title, count, or preview leaks in either direction.
- **Verification:** int:message-task-bridge, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression, or same-count swap commits.
- **Rollback/Migration State:** Disable writers and retain committed data.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant or scope change; if viewer set exceeds practical JSON parameter size, escalate for `audience_version` column migration (Lane 1).

### TASK-116: Complete task, save and return surfaces
- **Requirement:** AC-25
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/**`, `apps/web/src/app/features/task-detail/**`, `apps/web/src/app/api/tasks.ts`, `apps/web/src/app/api/conversations.ts`, `apps/web/tests/e2e/message-task-bridge*.spec.ts`, `docs/evidence/task-116/**`
- **Canonical Contract Owners:** `ui.task-source`
- **Accepted Invariants:** Fetch task-audience on destination change and require fresh confirmation on conflict. No hidden quote, cross-device draft promise or double submission.
- **Depends On:** TASK-115
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Journey 04 and 12 pass including lost response, blocked submit, save removal and focus return.
- **Verification:** e2e:message-task-bridge, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-117: Verify DM disclosure before extending rooms (`DEFERRED` by default)
- **Requirement:** AC-21
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/team-workspace/**`, `packages/shared/src/contracts/conversations.ts`, `apps/web/src/lib/conversations/**`, `apps/web/worker/conversations.ts`, `apps/web/src/app/features/messages/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/tests/integration/conversation-dm*.test.ts`, `apps/web/tests/e2e/messages-dm*.spec.ts`, `docs/evidence/task-117/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `domain.dm`
- **Accepted Invariants:** **`DEFERRED` / NOT BUILT unless a separate owner decision authorizes enabling DMs.** Uses the ordered DM pair uniqueness in `TASK-111` `conversation` table. When enabled, requires: participant-facing owner-oversight disclosure in DM creation confirmation AND persistently in DM header, `audit_event` written on every `owner` oversight read, zero extra participants, and verified retention rules. No inferred grants.
- **Depends On:** TASK-116
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content; DM creation confirmation and header disclosure visible when enabled. Save rendered states and geometry verdict.
- **Done when:** If authorized and enabled: pair is unique, unrelated members see nothing, participant disclosure renders in create + header, and every `owner` oversight read writes `audit_event`. If not authorized: leave `TASK-117` marked `DEFERRED`; `TASK-121` checks only the disabled `404`/absent path.
- **Verification:** int:conversation-dm, e2e:messages-dm, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression, or oversight read lacks audit row.
- **Rollback/Migration State:** Disable flag server-side; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, missing oversight/disclosure sign-off, or scope change.

### TASK-118: Align personal work and attention projections
- **Requirement:** AC-27
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/workspace-overview/**`, `apps/web/src/app/features/my-work/**`, `apps/web/src/app/features/team-workspace/**`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/api/inbox.ts`, `apps/web/tests/e2e/workspace-attention*.spec.ts`, `docs/evidence/task-118/**`
- **Canonical Contract Owners:** `ui.attention`
- **Accepted Invariants:** Use existing scoped readers. No fabricated capacity, hidden financial widgets or duplicate obligations.
- **Depends On:** TASK-116
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Journeys 02, 17 and 18 preserve scope and show partial failure separately from zero.
- **Verification:** e2e:workspace-attention, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.

### TASK-119: Measure and scope `instr()` message discovery (no FTS5)
- **Requirement:** AC-26
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`, `application-security`, `testing-engineering`, `workers-best-practices`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/conversations/**`, `apps/web/tests/integration/message-retention*.test.ts`, `packages/shared/src/contracts/search.ts`, `apps/web/src/lib/search/**`, `apps/web/worker/search.ts`, `apps/web/src/app/features/search/**`, `apps/web/src/app/api/search.ts`, `apps/web/tests/integration/message-search*.test.ts`, `apps/web/tests/e2e/message-search*.spec.ts`, `docs/evidence/task-119/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `api.search`
- **Accepted Invariants:** Exclude DMs. Uses indexed scope + `body_normalized` column created in `TASK-111` (bounded `instr()` search; **NO FTS5 virtual tables**, banned in Batches 01–08 per `DEC-032` (6) — FTS5 requires a separate ADR only if `instr()` fails `<= 750 ms` p95!). Gate search on scoped retention, offboarding, restore, and removal tests; separately measure HTTP delivery against `TASK-110` budgets. No live index or socket.
- **Depends On:** TASK-116
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Disabled `messageSearch` returns `404` on direct search requests; excluded users get no hits or counts; `EXPLAIN QUERY PLAN` confirms conversation-scope index lead; zero FTS5 virtual tables exist; record plan, p95, freshness, load, and failures against `TASK-110` budgets.
- **Verification:** int:message-retention, int:message-search, e2e:message-search, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression, or FTS5 table introduced without an ADR.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes, agent access, FTS5 experiments, manual hard purge.
- **Escalation Conditions:** `instr()` misses `<= 750 ms` p95 on the 50,000-message synthetic envelope; record evidence and propose an ADR (Lane 1).

### TASK-120: Add personal shortcuts and contextual create
- **Requirement:** AC-28
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/search/**`, `apps/web/src/app/features/messages/**`, `apps/web/tests/e2e/workspace-shortcuts*.spec.ts`, `docs/evidence/task-120/**`
- **Canonical Contract Owners:** `ui.shortcuts`
- **Accepted Invariants:** Actor-scoped session recents and shortcuts only. No persisted preference store without a separately reviewed contract.
- **Depends On:** TASK-118, TASK-119
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Clear, revoke and switch identities without stale titles; command cancellation causes no write.
- **Verification:** e2e:workspace-shortcuts, typecheck, lint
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
- **Allowed Paths:** `docs/spec/12-acceptance-and-traceability.md`, `docs/spec/09-delivery-roadmap.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `apps/web/tests/e2e/hybrid-continuity*.spec.ts`, `docs/evidence/task-121/**`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/wrangler.jsonc`, `.github/**`
- **Canonical Contract Owners:** `delivery.hybrid`
- **Accepted Invariants:** Record optional scope explicitly. Require `TASK-117` evidence if DMs are enabled; otherwise prove no DM entry, no callable DM command (`404` on direct request), and mark DM journeys `DEFERRED`. No navigation replacement or hosted resources.
- **Depends On:** TASK-120, TASK-117 (mandatory when DM enabled)
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** All enabled journeys and rollback pass with local evidence and required visual verdict. List each of the 18 journeys once with its result, fixture, revision, and artifact or deferral reason. Compare HTTP freshness and local p95 with `TASK-110` targets and `TASK-119` results; require independent approval.
- **Verification:** e2e:hybrid-continuity, project-check, codemap-check, ci-local, typecheck, lint
- **Reopen Conditions:** Fixture or grant regression.
- **Rollback/Migration State:** Disable; retain records.
- **Non-Scope:** Hosted changes or agent access.
- **Escalation Conditions:** Conflicting grant, destructive migration, or scope change.
