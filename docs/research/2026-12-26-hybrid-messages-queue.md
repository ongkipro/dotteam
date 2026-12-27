# Hybrid Messages Queue — DEC-033 Technical Acceptance and Staged Contracts (`TASK-110`–`121`, `TASK-188`–`194`)

Recorded on 2026-12-26 under the owner's validated-research mandate and
[`DEC-031`](../../DECISIONS.md) (10) two-lane rules, closing Entry Evidence #4
(`DEC-033` technical acceptance and scheduling insertion point) in
[`docs/spec/09-delivery-roadmap.md`](../spec/09-delivery-roadmap.md#hybrid-readiness).
These contracts (`TASK-110`–`121` and `TASK-188`–`194`, amended on
2026-12-27) move verbatim into [`TASKS.md`](../../TASKS.md)
**only after Batch 05 (`TASK-122`–`133`) closes `PASS` and archives**, so
`TASKS.md` stays under 50,000 bytes and Wave 1 thin CLI/MCP integration lands
first. They move in two parts, waves H.1–H.2 and then H.3–H.6. Starting
`TASK-110` requires `TASK-133` closure (`PASS`); the owner start command of
2026-12-27 covers the rest. No application code, migration, or runtime proof
exists for these contracts yet.

## DEC-033 Technical Acceptance Decisions (2026-12-26)

| ID | Lane | Decision | Verified basis / rationale |
|---|---|---|---|
| `HM-L1-01` | Lane 1 | **Scope & disabled defaults:** additive `FR-03` extension covering Team channels and one Project discussion per project on existing guarded D1 mutations (`apps/web/src/lib/guarded-mutation.ts`), `project-visibility-sql.ts`, `audit_event`, `mutation_receipt`, `outbox_event`, and `notification`. Direct messages stay **OFF by default** (`TASK-117` is **`DEFERRED` / skipped** unless a separate owner decision plus oversight, participant-disclosure, and retention evidence authorizes enabling them). **No FTS5 virtual tables** (forbidden in Batches 01–08 per `DEC-032` (6) because standard D1 export excludes virtual tables; `TASK-119` benchmarks bounded `instr()` search on indexed scope + normalized column only, and FTS5 requires a separate ADR). **No Durable Objects or WebSockets** by default (bounded HTTP refresh `<= 30 s` foreground per `DEC-032` (6)). Zero CLI, MCP, AI, or public client-journey (`/p/*`) access. | Reuses the proven `Batch 00a`–`04` D1 guard/visibility stack without breaking `DEC-017` D1 backups, `DEC-032` (6), or public client isolation (`AC-08`). |
| `HM-L1-02` | Lane 1 | **Retention, offboarding & restore alignment:** message bodies, rooms, and task-source links follow `DEC-027` **`permanent_append_only`** retention (zero automated 30-day body purge); manual hard purge UI/API is explicitly **`Non-Scope`** of `TASK-110`–`121` (deferred to the Batch 08/admin purge workflow, where "unreferenced" means zero replies referencing root, zero `message_task_source` links, and zero `message_save` rows). Technical `mutation_receipt` replay stays `24 h` with `30 d` ephemeral purge; `audit_event` records IDs and outcomes only (zero message bodies, drafts, or search text). Offboarding/suspension revokes next-request access (`ADR-0001`), stops future notifications (recipients are checked when the message is written and again on every Inbox read; `apps/web/src/lib/jobs/outbox-dispatch.ts` re-checks the sender only), preserves original `sender_user_id` authorship, and keeps personal saves private and non-destructive. Offboarding and post-restore reconciliation (traffic paused until revoked members stay denied) are verified in `TASK-112` and `TASK-113`, NOT deferred solely to `TASK-119`. | Aligns Messages with `DEC-027` tiered retention and `docs/spec/08` §Message access and disclosure; no separate purge regime or silent deletion of shared history. |
| `HM-L1-03` | Lane 1 | **Paired, race-free `audienceRevision` semantics:** `sourceMessageId` and `audienceRevision` on `POST /api/v1/projects/:projectId/tasks` are strictly **both-or-neither** (`422 VALIDATION_FAILED` if only one is sent). `GET /api/v1/projects/:projectId/task-audience?sourceMessageId=...` builds the canonical string `v1|<projectId>|<ownerUserId>|<lifecycle>|<archivedAt|"">|<sourceRoomId>|<sortedProjectViewerIds.join(",")>|<sortedSourceMemberIds.join(",")>` and returns its SHA-256 hex digest (without exposing hidden member IDs). **At `POST /api/v1/projects/:projectId/tasks`:** (1) run `404` authorization/existence checks on project and source message (`HM-R2`; the actor must be a member of the source room); (2) check already-committed idempotent replay (with current authorization) **before** audience comparison so lost-response retries return their receipt instead of false `409`; (3) read **ONE** live snapshot (`project`, `source`, sorted active `viewerIds`, sorted `sourceMemberIds`: the room members of `HM-R1`) and recompute its SHA-256 hex digest; (4) return `409 VERSION_CONFLICT` with zero writes if the recomputed digest differs from the client-submitted `audienceRevision`; (5) bind **that exact same snapshot** into the guarded D1 `INSERT` batch, where SQL checks exact `json_each(?)` set equality for both live arrays plus `owner_user_id`/`lifecycle`/`archived_at` — so even a **same-count member swap** between GET and POST OR between snapshot and commit aborts atomically with zero task or reference writes! | Satisfies `DEC-034` ("Reconfirm after any audience revision, even with the same member count") and eliminates both omitted-confirmation and precheck-to-commit race gaps. |
| `HM-L1-04` | Lane 1 | **Workload envelope, bounds & atomic dedicated rate limits:** bound to `docs/spec/12` validation envelope (1 org, 10 teams, 50 users, 100 projects / 25 active, 20 concurrent active sessions, 50,000 synthetic messages). Message body `1`–`4,000` Unicode code points after trim; history page default `30`, max `50`; max `20` unique eligible mentions (`422` above). Dedicated **`conversation_rate_limit`** table (created in `TASK-111`, **separate from `auth_rate_limit`** so keys and cleanup never collide), keyed by `(bucket_kind, actor_id, scope_id, window_start)` using `DEC-029` `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` fixed windows: **`30` messages/min per actor per room** and **`10` new team rooms/hour per leader**, checked by a guard condition that stops the batch and incremented by an upsert in the same guarded batch (40 parallel sends allow exactly 30 and return `429 RATE_LIMITED` on 10; idempotent replays do NOT consume quota). Budgets: read p95 `<= 750 ms`, mutation p95 `<= 1,500 ms`, foreground freshness `<= 30 s`, zero non-indexed full scans on `conversation`/`message` hot queries (`EXPLAIN QUERY PLAN`). | Reuses `docs/spec/12` budgets and `DEC-029` `strftime` windowing without colliding with auth rate limits or allowing concurrent burst bypasses. |
| `HM-L1-05` | Lane 1 | **Feature discovery & server-side default-off gating:** `GET /api/v1/conversations/capabilities` returns server-derived booleans (`rooms`, `dms`, `saves`, `taskLinking`, `messageSearch`), defaulting `false` when unset. **Every conversation, save, linking, DM, and message-search endpoint enforces its flag server-side** (returning neutral `404` when disabled — never relying on `/capabilities` alone; `/capabilities` itself always answers `200` to a session). One string variable `HYBRID_MESSAGES` in `vars` of `apps/web/wrangler.jsonc`, empty by default, lists the enabled features. Synthetic E2E profiles select flags strictly at process startup (`apps/web/tests/e2e/helpers/conversation-profile.ts`); zero per-request override headers or live flag mutation endpoints. | Prevents accidental exposure on direct requests and honors `docs/spec/07` §Messages API proposal. |
| `HM-L2-01` | Lane 2 | **Room grants & retained-history disclosure:** team-channel membership comes strictly from `team_membership`; project-room access comes strictly from `activeMemberSeesProjectSql(projectId)` (no parallel grant list). `owner` creates/renames/archives any team channel; `Director`/`CTO` creates/renames/archives channels strictly inside teams they belong to (creating for another team is `403`, `404` when the `owner` names an unknown team; a room ID of another team is `404`, `HM-R2`); `Staff` gets `403 FORBIDDEN` on room admin and participates (read/post/reply/save) in active team rooms they belong to. `owner`/`Director`/`CTO` seeing an open (`draft`/`active`/`on_hold`) project initializes its single project discussion; any active member seeing the project participates; `completed`/`canceled`/`archived` project rooms are read-only (`422`). Both team-channel creation confirmation AND the persistent channel header display the retained-history disclosure (`DEC-034`: future authorized team members can read retained history; removed members lose access on the next request). Workspace `owner` oversight emits an `audit_event` on oversight room reads, once per owner, room and UTC clock hour; the read is refused if that write fails (`DEC-036`). An owner who is not in the team cannot post in its channel (`403`), and sees its messages through the recorded history read only, not in previews, unread counts, search, saves, task sources or Inbox (no silent auto-subscription; zero DM access while DMs remain off). | Dotflow: aligns Messages authority cleanly with `DEC-015`/`DEC-020`/`DEC-034` with zero ambiguous grant model. |
| `HM-L2-02` | Lane 2 | **Scheduling insertion point & start gate:** execute immediately **after Batch 05 closes `PASS` (`TASK-133`) and BEFORE Batch 06**, preserving accepted batch numbering (`Batch 05` → `Hybrid Messages FR-03 Extension` → `Batch 06` → `Batch 07` → `Batch 08` → `Batch 09`), never reusing `wave 4.5`. `TASK-110` pins `Depends On: TASK-109, TASK-133`; the owner start command of 2026-12-27 is its start authorization. | Preserves Wave 1 thin CLI/MCP priority (`DEC-018`) and avoids colliding with Batch 06 scope (`DEC-023`/`DEC-028`). |

## Escalations

None pending beyond the `TASK-133` start gate noted above. DMs (`TASK-117`), FTS5,
Durable Objects/WebSockets, and durable favorites remain explicitly disabled
unless a later measured ADR/decision approves them.

## Amendments 2026-12-27

The contracts were checked against the code at `cc96d36` and against the
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/). Code and tests
were read, not run. An independent cold review on
the same day led to the last rows and to the shared rules. All other text is unchanged.

| Place | Field | Change | Reason |
|---|---|---|---|
| TASK-110 to 121 | Regression Checks | every task except `TASK-117` names its required checks | `ledger-start.py` binds only this field, and no contract had it. |
| TASK-113, 114, 116, 118 to 121 | Verification | `gate:` checks added | The Visual Contract asks for a geometry verdict and no check produced one. |
| Header, HM-L2-02, TASK-110 | Start gate | separate owner go-ahead removed | The owner start command of 2026-12-27 covers it (`TASKS.md`). |
| Header | Promotion | the contracts move in two parts | Together they would exceed the 50,000-byte limit of `TASKS.md`. |
| HM-L1-02, TASK-113 | Recipient check | checked at the write and on each Inbox read, not at dispatch | `outbox-dispatch.ts` re-checks the initiating actor and writes no notification. |
| HM-L1-04 | Rate limit | guard condition plus upsert | A conditional upsert that changes no row does not stop the D1 batch. |
| HM-L1-05, TASK-112 | Flags | one variable `HYBRID_MESSAGES` in `wrangler.jsonc`, which `TASK-112` may now edit | Wrangler drops a process variable that is neither in `vars` nor in `secrets.required`. |
| HM-L2-01, TASK-112 | Oversight | one audit row per owner, room and hour, and no read without it | The client refreshes every 30 s; accepted on 2026-12-27 (`DEC-036`). |
| HM-L2-01, TASK-112 to 115, 119 | Oversight | previews, unread, Inbox, saves, task sources and search cover member rooms only | Otherwise the owner could read messages on a path that writes no audit row. |
| HM-L2-01, TASK-114, 188, 189 | Posting | an owner outside the team gets `403` | Team-channel membership comes from `team_membership` only (`DEC-036`). |
| TASK-110 | Accepted Invariants | spec 07 line 88 follows `HM-L1-03`; source fields and message search get their own schemas | Spec 07 names an actor that the canonical string lacks; `createTaskRequestSchema` is published to agents through MCP. |
| TASK-110 | Allowed Paths, Verification | `docs/openapi.json` and `openapi-check` | The generator loads every shared contract. |
| TASK-111 | Scope | guard changes move to `TASK-188` | A migration, a table rebuild and the guard extension are too much for one worker and one review. |
| TASK-111 | Allowed Paths, Verification | pinned lists added: schema tests, seed counts, reset helpers, Inbox kinds and labels | They fail typecheck or tests as soon as a table or a notification kind is added. |
| TASK-111 | Accepted Invariants | migration number `0009` and its rules | The journal ends at `0008`. |
| TASK-111 | Accepted Invariants | composite foreign key instead of a same-room `CHECK` | A SQLite `CHECK` cannot read another row. |
| TASK-111 | Accepted Invariants | `body_normalized` has no index of its own | `instr()` cannot use one; the room scope index leads. |
| TASK-111 | Accepted Invariants | guard columns, notification `CHECK`s, no new job name | Guarded roots need them; `job_run.job_name` has a `CHECK`. |
| TASK-111 | Done when | cap, concurrent open and restore proof move to `TASK-188`, `TASK-194` and `TASK-112` | They need the guard and the service. |
| TASK-188 | New | all guard conditions, the set-based child, outbox authority and retention of rate windows | None of the 44 conditions covers rooms; 50 child statements do not hold 20 mentions plus followers; a new root breaks typecheck until every list has it. |
| TASK-191 | Accepted Invariants | message events appear in Activity only through the type filter | They would hide other events; accepted on 2026-12-27 (`DEC-037`). |
| TASK-188 | Accepted Invariants | read progress, follow, mute and saves are not guarded | The guard writes audit rows that the owner can read, and saves are private. |
| TASK-112 | Title, Requirement, scope | sending moves to `TASK-189`; the requirement becomes AC-21 | AC-22 is about sending; AC-21 is about opening rooms. |
| TASK-112 | Allowed Paths, Verification | config, isolation, OpenAPI and Activity lists, and a browser proof that the flags arrive | Each new route and action must join these lists. |
| TASK-194 | Accepted Invariants | a lost race on opening a room returns the existing room | The guard reports the unique violation as a validation error. |
| TASK-189 | New | send, replies, mentions and the message rate limit | Split of `TASK-112`. |
| TASK-113 | Allowed Paths, Protected Paths | `outbox-dispatch.ts` removed; OpenAPI, isolation list, Inbox tests and fixture added; schema and guard protected | Outbox work is in `TASK-188`; two routes are new. |
| TASK-113 | Accepted Invariants | left join on `project`; progress and follow without audit; tokens never see message kinds | Team rooms have no project; the Inbox routes are open to personal tokens. |
| TASK-113 | Depends On | `TASK-189` | New split. |
| TASK-114 | Title, scope | thread, project tab, Record decision and Inbox return move to `TASK-190` | Too large for one worker. |
| TASK-114 | Allowed Paths | shell tests, More route, fixture and off-profile spec added; Updates, project tabs and Inbox removed | Two shell tests pin the entries; the removed folders belong to `TASK-190`. |
| TASK-114 | Accepted Invariants | the entry is filtered by capability and hidden on error; oversight view has no composer | The registry filters by role only; the server refuses the post. |
| TASK-190 | New | threads, project discussion entry and Inbox return path | Split of `TASK-114`. |
| TASK-115 | Depends On | `TASK-113` instead of `TASK-114` | It needs no screen, so it can run beside the UI tasks. |
| TASK-115 | Accepted Invariants | web session only; old requests keep their digest; task detail unchanged | The create route is shared with tokens, dry run and MCP. |
| TASK-115 | Allowed Paths, Protected Paths | OpenAPI, isolation, Activity and create tests added; guard and MCP protected | The contract changes a shared route. |
| TASK-115 | Escalation Conditions | JSON size escalation removed | Each array is one bound value; D1 allows 2 MB per value. |
| TASK-116 | Allowed Paths, Depends On | existing create dialog, Saved route and route tree added; depends on `TASK-190` and `TASK-115` | The form is `new-task-dialog.tsx`; Saved is a new route. |
| TASK-119 | Accepted Invariants | separate statements and schema for messages; tokens get `403` | D1 allows 5 `SELECT` terms per compound query and search uses 5; `GET /search` is open to tokens. |
| TASK-119, 120 | Allowed Paths | existing search and shell tests, OpenAPI and search route added | These surfaces change. |
| TASK-121 | Depends On | `TASK-117` removed | A deferred task never finishes; the DM condition stays in Accepted Invariants. |
| TASK-121 | Verification | `ci-local` removed; full browser suite, all gates and the off profile added | `ci-local` belongs to the end of a wave. |
| TASK-117 | Accepted Invariants | stays `DEFERRED`; must be rewritten before use | No owner decision enables DMs, and the contract predates the shared rules. |
| Shared rules | New | who, order of checks, content rule, notifications, client and off profile in one place (`DEC-039`) | The contracts gave different answers for the same request, and a different order can reveal hidden rooms. |
| HM-L2-01, TASK-112 | Room of another team | `404` by room ID, `403` only when creating for a team | `403` for a room ID would confirm that a hidden room exists. |
| HM-L1-03, TASK-110, 188 | Audience lists | defined for both room types, active people only, at most 250 IDs | One list was undefined for project discussions. |
| TASK-111 | Accepted Invariants | subscription version and foreign key, indexes, `expires_at`, one rule for the project of a notification | Later tasks may not change the schema. |
| TASK-112 | Accepted Invariants, Done when | thread reads, room answer with members, oversight read in one batch, exact restore sequence | No contract owned the first two, and a separate audit write left a race. |
| TASK-113 | Accepted Invariants, Done when | room member rule, `rooms` flag, progress and follow limited to the same room | Reader access would have alerted an owner outside the team. |
| TASK-115 | Accepted Invariants, Done when | receipt rule, save routes, neutral source answer, task chips, dry run | The old replay sentence contradicted the order, and saves had no proof. |
| TASK-191 | New | Activity part of `TASK-188`, now before it | One worker had seven areas. |
| TASK-192 | New | search screen of `TASK-119` | API, measurement and screen were one task. |
| TASK-193 | New | rename, archive and mention input | No contract owned these screens, and `TASK-114` is full. |
| TASK-116, 118, 120, 190 | Verification | off profile added | Hidden controls had no check. |
| TASK-194 | New | room commands of `TASK-112`, after its reads | Reads with recorded oversight and room commands are two reviews. |
| `HM-R2` | Opening a room | an existing room returns `200` and uses no quota; `404` for the `owner` on an unknown team | Closed project, full window and lost race contradicted each other. |
| `HM-R3` | Access probe | each history or thread read is one batch with a probe; oversight checks the active `owner` in every statement | An empty room and lost access looked the same, and an older audit row could serve a suspended `owner`. |
| TASK-110, 111, 113 | Thread progress | own route; version counts only follow and mute | No route wrote thread progress, and the first follow had no version. |
| TASK-188 | Accepted Invariants | conditions for creating a room; end of the rate window | Room creation had no condition, and cleanup could delete an active window. |
| TASK-110, 121 | Documents | written by the orchestrator | `DEC-031` A1 forbids workers to edit them. |

## Shared Rules (`DEC-039`)

Contracts cite these rules instead of repeating them. Where a contract, a
`HM-L*` row or a spec states a different order of checks, these rules win.

**`HM-R1` Who.** A *room member* is an active user who, for a team channel, has
a `team_membership` row of that team (the `owner` too) or, for a project
discussion, sees the project now (`activeMemberSeesProjectSql`). A *room reader*
is a room member, or the `owner` under oversight. A *room administrator* is the
`owner`, or a `Director` or `CTO` who is a room member. A `dm` room has no
member, reader or administrator while `TASK-117` is deferred.

**`HM-R2` Room access order.** Every read and write of a room answers with the
first step that fails:

1. No session `401`; personal token, CLI or MCP `403`. Task creation stays open to tokens and refuses either source field with `422`, whatever the flag.
2. Feature flag off `404`. Only `GET /conversations/capabilities` answers `200` with `false` values.
3. Request shape `422`: unknown field, length, more than 20 different mentions (duplicate IDs are removed first), half of the source pair. It uses the request alone.
4. The room is absent, or the actor is no room reader: the same `404`.
5. The actor may not do this: `403`. Taking part needs a room member, administration a room administrator.
6. A stored receipt for the `Idempotency-Key`: the same payload returns it, another payload is `409 IDEMPOTENCY_CONFLICT`.
7. Stale `expectedVersion` `409`, then a closed or archived room `422` (only for send, reply, rename and archive; reads, progress, follow, mute and saves stay open), a reply target that is no root of this room `404`, an ineligible mention `422`, the rate limit `429`, and a changed audience `409` last.

Two cases have no room in the request. *Opening a room:* a team channel checks
the authority over the given team: `403` for another team and an unknown one,
but `404` when the `owner` names an unknown team. For a project discussion a
hidden project is `404`, then no authority `403`. After step 6 an existing room
of that team and name, or of that project, is returned with `200` and uses no
quota; it is read-only when it is archived or its project is closed. Only then
does a new discussion on a closed project answer `422` and a full window `429`.
All of this runs through the guard, never in a lookup before step 6. When the
guard refuses because of the unique index, a closed project or the rate limit,
the service reads again under `HM-R1` and returns `200` if the room exists for
this actor, otherwise that error. *Naming a message* (adding a save,
follow or mute, thread progress, task source): if the message is absent or the
actor is no room member, the same `404`, for the `owner` under oversight too.
Removing a save always gives the same empty success. The service checks steps 4
and 5 before the guard; the guard handles step 6 and checks steps 4, 5 and 7
again inside the write.

**`HM-R3` Content in one statement.** Each statement that returns message text,
an excerpt, a count of messages or a task source has the room member rule
inside it, as a join or subquery on current rows. It never uses rooms loaded
earlier and never binds one parameter per room. A history or
thread read is one D1 `batch()`: an access probe (the room exists and is no
`dm`, the actor may read it, a thread root is a root of this room), then the
`SELECT`. A failed probe gives the answer of `HM-R2`; `200` with an empty list
means the probe passed and there is no message. The one exception to the member
rule is this read by the `owner` under oversight: the batch starts with the
conditional audit insert, and the insert, the probe and the `SELECT` each check
that the actor is an active `owner` now, the room exists and is no `dm` and, for
a thread read, that the root is a root of this room; the `SELECT`
also requires the `conversation.oversight_read` row of this owner, room and
hour. A failed batch is `503`.

**`HM-R4` Notifications.** Recipients are room members at commit, never the
sender. One message gives a person at most one row: a mention wins over a reply.
Mute stops reply alerts, not mentions (`docs/spec/02`). The author follows the
root of a post or reply unless a follow or mute already exists; a row that
holds only progress counts as no choice and becomes a follow. Every message
kind has `project_id` `NULL`, `conversation_id` and `message_id` set.

**`HM-R5` Client.** A flag that is `false` means no request for that feature, no
entry and no error. A `403` or `404` stops the refresh and clears the content.
Under oversight the client offers no post, reply, follow, save or task action,
shows no preview or unread count, and never opens or prefetches the room by
itself, because each read is recorded.

**`HM-R6` Off profile.** `e2e:messages-off` is recorded with the command
`heavy-run --lock dotteam-env -- env DOTTEAM_E2E_MESSAGES=off pnpm --dir apps/web exec playwright test messages-off`.

## Execution Waves

| Wave | Tasks | Order and reason |
|---|---|---|
| H.1 | `TASK-110` → `TASK-111` → `TASK-191` → `TASK-188` | In series: contract, migration `0009`, Activity types, guard. Single writers of the schema, the migration folder and `guarded-*.ts`. |
| H.2 | `TASK-112` → `TASK-194` → `TASK-189` → `TASK-113` | In series: all write `worker/conversations.ts`, `src/lib/conversations/**`, the shared contract, OpenAPI and the isolation list. |
| H.3 | `TASK-114` → `TASK-190` → `TASK-193`, beside `TASK-115` | Two lanes. The first writes the client and browser tests only and uses the shared contracts of `TASK-113` unchanged; the second writes contracts, services, Worker and OpenAPI only. |
| H.4 | `TASK-116` | Alone: needs both lanes and writes the route tree and `features/messages`. |
| H.5 | `TASK-119` → `TASK-192`, beside `TASK-118` | Search API, then its screen; the attention screens share no file with them. Only `TASK-119` writes OpenAPI. |
| H.6 | `TASK-120` → `TASK-121` | In series: shell, search and messages, then the exit proof. |

`TASK-117` is in no wave. Workers do not edit `docs/spec/**`, `CODEMAP.md`,
`ARCHITECTURE.md` or `OBSERVABILITY.md` (`DEC-031` A1): where a contract lists
one, the orchestrator writes it at integration. No task adds a dependency, so the lockfile has no
writer. Heavy suites never overlap.

## Paths That Do Not Exist Yet

At `985e10c` these Allowed Paths match no file. Each is created by the first task
named here; every other Allowed Path exists. Each `docs/evidence/task-NNN/**`
folder is also new.

| Path | Created by |
|---|---|
| `packages/shared/src/contracts/conversations.ts` | `TASK-110` |
| `apps/web/tests/unit/conversation-contract*.test.ts` | `TASK-110` |
| `apps/web/tests/integration/conversation-storage*.test.ts` | `TASK-111` |
| `apps/web/src/app/features/activity-log/**` | `TASK-131` (Batch 05) |
| `apps/web/tests/e2e/activity-log-screen*.spec.ts` | `TASK-131` (Batch 05) |
| `apps/web/tests/e2e/helpers/conversation-profile.ts` | `TASK-112` |
| `apps/web/tests/e2e/conversation-profile*.spec.ts` | `TASK-112` |
| `apps/web/worker/conversations.ts` | `TASK-112` |
| `apps/web/src/lib/conversations/**` | `TASK-112` |
| `apps/web/tests/integration/conversation-api*.test.ts` | `TASK-112` |
| `apps/web/tests/integration/conversation-rooms*.test.ts` | `TASK-194` |
| `apps/web/tests/integration/conversation-send*.test.ts` | `TASK-189` |
| `apps/web/tests/integration/conversation-inbox*.test.ts` | `TASK-113` |
| `apps/web/src/app/features/messages/**` | `TASK-114` |
| `apps/web/src/app/api/conversations.ts` | `TASK-114` |
| `apps/web/src/app/routes/app.messages*.tsx` | `TASK-114` |
| `apps/web/tests/e2e/messages-shell*.spec.ts` | `TASK-114` |
| `apps/web/tests/e2e/messages-off*.spec.ts` | `TASK-114` |
| `apps/web/tests/e2e/messages-fixture.ts` | `TASK-114` |
| `apps/web/tests/e2e/messages-thread*.spec.ts` | `TASK-190` |
| `apps/web/tests/e2e/messages-off-project*.spec.ts` | `TASK-190` |
| `apps/web/tests/e2e/messages-admin*.spec.ts` | `TASK-193` |
| `apps/web/tests/integration/message-task-bridge*.test.ts` | `TASK-115` |
| `apps/web/tests/e2e/message-task-bridge*.spec.ts` | `TASK-116` |
| `apps/web/tests/e2e/messages-off-task*.spec.ts` | `TASK-116` |
| `apps/web/tests/integration/conversation-dm*.test.ts` | `TASK-117` |
| `apps/web/tests/e2e/messages-dm*.spec.ts` | `TASK-117` |
| `apps/web/tests/e2e/workspace-attention*.spec.ts` | `TASK-118` |
| `apps/web/tests/e2e/messages-off-attention*.spec.ts` | `TASK-118` |
| `apps/web/tests/integration/message-retention*.test.ts` | `TASK-119` |
| `apps/web/tests/integration/message-search*.test.ts` | `TASK-119` |
| `apps/web/tests/e2e/message-search*.spec.ts` | `TASK-192` |
| `apps/web/tests/e2e/messages-off-search*.spec.ts` | `TASK-192` |
| `apps/web/tests/e2e/workspace-shortcuts*.spec.ts` | `TASK-120` |
| `apps/web/tests/e2e/messages-off-shortcuts*.spec.ts` | `TASK-120` |
| `apps/web/tests/e2e/hybrid-continuity*.spec.ts` | `TASK-121` |

## Staged Task Contracts (`TASK-110`–`121`, `TASK-188`–`194`)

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
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/messages/**`, `apps/web/src/app/features/project-tabs/**`, `apps/web/src/app/features/project-updates/**`, `apps/web/src/app/features/inbox/**`, `apps/web/src/app/api/conversations.ts`, `apps/web/src/app/routes/app.messages*.tsx`, `apps/web/src/app/routes/app.projects.$projectId*.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/e2e/messages-thread*.spec.ts`, `apps/web/tests/e2e/messages-fixture.ts`, `docs/evidence/task-190/**`, `apps/web/src/app/api/inbox.ts`, `apps/web/tests/e2e/messages-off-project*.spec.ts`
- **Canonical Contract Owners:** `ui.message-thread`
- **Accepted Invariants:** Thread on the same route with `?thread=` and `at=`; label the reply destination; Follow or Mute is separate from Save. The project tab opens the same Messages route with a return target that is one of the known internal routes, never a free URL; Start discussion only for a room administrator on an open project. Follows `HM-R5`: under oversight the notice replaces the reply composer and Follow or Mute is hidden; a closed or archived room allows no reply. Record decision opens the blank Updates form without a quote. Tab and action are hidden when `rooms` is off.
- **Depends On:** TASK-114
- **Visual Contract:** 390/1366/1536 px, keyboard and touch; no overflow, lost focus or stale private content. Save rendered states and geometry verdict.
- **Done when:** Open from project and Inbox, reply once, return to the selected row; Cancel on Record decision creates no update; an unavailable anchor never opens other content; denial clears the thread; an external, `//host` or unknown return target falls back to the room list; an oversight thread has no composer and no Follow; a closed project offers no Start discussion; a thread in a closed or archived room has no reply composer; Record decision opens a form without message text; with the off profile the tab and the action are absent.
- **Verification:** e2e:messages-thread, gate:messages-thread, e2e:project-updates-screen, e2e:project-overview-screen, e2e:inbox-screen, typecheck, lint, e2e:messages-off (off profile, `HM-R6`)
- **Regression Checks:** `messages-thread-e2e`, `messages-thread-ui-gate`, `project-updates-screen-e2e`, `project-overview-screen-e2e`, `inbox-screen-e2e`, `typecheck`, `lint`, `messages-off-e2e`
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
- **Accepted Invariants:** **`DEFERRED` / NOT BUILT unless a separate owner decision authorizes enabling DMs.** Uses the ordered DM pair uniqueness in `TASK-111` `conversation` table. When enabled, requires: participant-facing owner-oversight disclosure in DM creation confirmation AND persistently in DM header, `audit_event` written on every `owner` oversight read, zero extra participants, and verified retention rules. No inferred grants. If an owner decision enables DMs, this contract is rewritten first, as an R3 backend task and an R2 screen task with `Regression Checks`, OpenAPI, the isolation list, routes and a geometry gate; `HM-R1` to `HM-R6` then get a DM member rule, and the refusal of a read without its audit row and of posts by non-participants applies to DMs too.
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
