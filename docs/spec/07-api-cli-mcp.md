# 07 — API, CLI, MCP and AI Integration

[Back to index](../PRD.md)

All names and examples here are proposed contracts, not existing endpoints or executable commands. Implement shared schemas, authentication and permission tests before external writes. Endpoint names, SDK versions and supported protocol revisions must be recorded in the implementation contract.

## What synchronization means

Web, CLI and MCP use one authoritative domain/API and the same records, permissions, validation, revisions and audit trail. A committed task update is returned with its server version and becomes visible through authorized refetch/invalidation. This does not mean three databases, automatic two-way synchronization with every benchmark product, guaranteed instantaneous delivery or an offline write queue. Stale views display their timestamp and refetch; conflicting changes require resolution.

| Interface | Initial direction and scope |
|---|---|
| Web | Full authorized project work, summaries and human review |
| CLI | Read context first; scoped task/update mutations after parity tests |
| MCP | Read context first; bounded low-risk tools after auth/permission verification |
| GitHub | Explicit repository/project mapping; receive signed events and attach evidence |
| CSV/structured import | Preview, map and validate a bounded migration batch before an authorized import; no assumed continuous sync |
| Other work apps | Optional future adapters, each with its own source-of-truth, permission and conflict contract |

A benchmark reference is not a promise to integrate that vendor. Integration availability and last successful synchronization must be visible; disconnected providers must not erase previously recorded evidence or imply fresh data.

## Shared service and data contract

Candidate internal base path: `/api/v1`. Keep public snapshot reads behind the separate publication service in [05 Client Journey](05-client-journey.md). Authenticated server context determines organization, actor, delegated agent and current grants; a client-supplied organization/team ID cannot expand that scope.

| Area | Required rule |
|---|---|
| Identity | Stable opaque internal IDs; readable task/project keys are scoped aliases, never authorization |
| Serialization | Shared schemas and field allowlists; UTC instants, explicit date-only deadlines/timezone, currency plus integer minor units; never raw secret fields |
| Lists/search | Bounded page size, allowed filters/sort, stable ID tiebreaker; opaque cursors bind to query/scope and are reauthorized on every page |
| Summary | `computedAt`, period/timezone, filters, source revision and stale/unknown states; details only within current permission |
| Mutation | Validate command, field scope, state transition, expected version, idempotency and review rule in one domain service |
| Result | Committed resource/version, caller-known operation ID and server request ID; deferred job returns pending status and a scoped status reference |
| Errors | Stable domain code, safe message, request ID and optional field errors; no secret, SQL or inaccessible object details |
| Audit | Actor, delegated identity/client where applicable, transport, operation, resource, before/after version, reason and correlation ID; redacted payload |
| Compatibility | Shared SDK and schema version; additive changes by default, documented migration/deprecation for breaking changes; reject unsupported writes explicitly |

Candidate operations include projects list/get/create/update, task list/get/create/transition, updates, check-ins, milestone verification, summary reads, workflow steps, direct-post `IDR`-primary finance ledger recording/reads, `owner`-only correction requests, invoice/budget drafts, asset reads/assignment, knowledge search, client draft/preview/publish/revoke, exports and audit reads. Exposure is permission-specific; not every domain command becomes an agent tool.

### Concurrency, retries and jobs

Use the shared `expectedVersion` field for mutable records. The server returns a conflict with the current authorized revision and safe resolution guidance; no last-writer-wins for task acceptance, scope, money or publication. A retry cannot turn rejected work into approved work. Multi-record commands follow the atomic-write rules in [06 Architecture & data](06-architecture-data.md). This proposed API uses body-level version checks; an HTTP conditional-request variant would need its own documented semantics.

Before sending a mutation, the client creates and retains a non-secret operation ID/idempotency key so it still has a reconciliation handle if the response is lost. Idempotency is scoped to organization, actor/client, operation and key, with a canonical request hash. Reusing the same key and payload returns the prior authorized receipt; different payload returns `IDEMPOTENCY_CONFLICT`. Recheck current access before replaying a stored response. Persist the receipt with the domain outcome; two simultaneous requests must not both create records. Per [DEC-027](../../DECISIONS.md), the default idempotency replay-retention window is **`24 hours`** (technical `MutationReceipt` / `IntegrationReceipt` rows auto-purge after **`30 days`**, while committed domain records and `AuditEvent` rows stay `permanent_append_only`). After that window, reconcile by operation/business ID rather than blindly resending. Financial records, imports and publications additionally require durable uniqueness/invariant checks; expiry of a retry key is not permission to duplicate them.

Retry only transient failures with bounded exponential backoff and jitter; respect rate-limit instructions. Validation, authorization and revision conflicts require a changed decision, not automatic retries. After a connection timeout, query by the caller-known operation ID or retry the identical request with the same key; do not issue a new key until the earlier outcome is reconciled. A server request ID known only from the lost response is insufficient. A canceled HTTP/MCP request may already have committed: canceling the wait is not a rollback. Deferred jobs expose queued/running/succeeded/failed/canceled status, retry count and safe error. Recheck authorization and resource state before an asynchronous sensitive effect or download. Completion means the promised result exists, not merely that a job was queued.

| Situation | Proposed HTTP / domain response |
|---|---|
| Missing/expired authentication | `401 AUTH_REQUIRED` |
| Known action outside grant | `403 FORBIDDEN`; use non-enumerating denial when resource existence is sensitive |
| Hidden or absent object | `404 NOT_FOUND` |
| Stale record or conflicting key | `409 VERSION_CONFLICT` / `IDEMPOTENCY_CONFLICT` |
| Request body over the route's limit | `413 PAYLOAD_TOO_LARGE`, before the body is buffered |
| Invalid fields/transition | `422 VALIDATION_FAILED` / `TRANSITION_REJECTED` |
| Limited request rate | `429 RATE_LIMITED` with retry guidance |
| Temporary dependency failure | `503 TEMPORARILY_UNAVAILABLE`, safe pending/unknown operation status where relevant |

The MCP adapter maps these same domain outcomes into the selected protocol's tool-error format; authentication/transport errors retain their protocol semantics. Never report a failed tool mutation as a successful text summary.

## Workspace client contracts

**Proposed · Web first.** Prefer extending existing scoped readers and commands over a second dashboard or chat API. No new global boot endpoint is required merely to render navigation. A client capability list is a rendering hint, never authorization.

| Consumer | Minimum response or command | Compatibility requirement |
|---|---|---|
| Shell and Overview | Viewer scope, enabled destinations, eligible actions, visible counts, freshness and partial failures | Preserve existing label and count meanings. A failed section is unavailable, not an empty result. |
| Inbox | Existing tab, optional kind filter, cursor, notification identity, read state, resolution and safe target | Omitted filters keep current behavior. Introduce new kinds only after compatible readers can decode and route them. |
| Full search and palette | Same authorized query, type and scope rules. Return bounded matches, safe label, type, target and continuation. | No hidden counts. Ignore late responses. Commands come from an allowlist, not executable server text. |
| Favorites | TASK-120 uses in-memory actor-scoped pointers only | No endpoint or durable storage in this slice. Revalidate targets on open and clear on actor change. |
| Contextual Create | Existing domain create command with explicit destination and the usual version or receipt rules | No generic create-anything endpoint. Task linking uses the guarded extension below. |
| Cross-device resume | Read current server records, read cursors, saved targets and permitted preferences | Never imply synchronization of local drafts, scroll positions or clipboard contents. |

For a new wire field, document its shared schema, optionality, error behavior and older-client fallback before rollout. Test list and detail serialization with the feature enabled and disabled. Do not make a client call an unavailable endpoint to discover a disabled module. API clients, CLI and MCP require separate explicit grants and a reviewed exposure contract.

## Messages API proposal

Proposed Web contracts under `/api/v1`, not registered routes. The request and response schemas, limits, reasons and names are frozen in [`packages/shared/src/contracts/conversations.ts`](../../packages/shared/src/contracts/conversations.ts). Use the shared result, error and retry rules above. Validate strict schemas, reject unknown fields and derive actor from the session. No implicit CLI, MCP, API-key, AI or public grant.

| Method and relative path | Input → authorized result |
|---|---|
| GET /conversations/capabilities | Return server-derived availability for rooms, DMs, saves, linking and message search to active members. The Worker variable `HYBRID_MESSAGES` is a comma list of `rooms`, `saves`, `taskLinking` and `messageSearch`; a missing or unknown name turns nothing on, and `dms` is always `false`. Always `200` for a session. This discovery endpoint is not a grant. |
| GET /conversations · POST /conversations | Paged rooms, optionally of one `teamId` or one `projectId` (both together are `422`), with preview and unread summary, both `null` under oversight; open by team and name, or by project. A new room is `201`; an existing one is `200`, also when it is read-only, and uses no quota. Concurrent opens return the same room. |
| GET /conversations/:id · PATCH /conversations/:id · POST /conversations/:id/archive | The room, the actor's permitted actions and its room members; rename and archive a team channel with `expectedVersion` and `Idempotency-Key`. A project discussion has neither (`422`). |
| GET /conversations/:id/messages | One window: the newest messages, or those `before`, `after` or `around` one message ID; with `rootId` the replies of that thread. Default 30, maximum 50. Return ordered rows, authorized task chips, high-water mark and opaque continuation; a thread read also returns the root and the actor's choice (follow, mute or none) with its version. A root or window message of another room or thread is `404`. |
| POST /conversations/:id/messages | `text` (1–4,000 Unicode code points after trim), optional `rootId`, up to 20 different eligible `mentionUserIds` (duplicate IDs are removed first), `Idempotency-Key` header. Return committed ID and sequence. No arbitrary sender or notification audience. |
| POST /conversations/:id/read · POST /messages/:rootId/read | Advance the room position, or separately the thread position, through a message ID, never a sequence number. The message belongs to that room, or is the root or a reply of that thread; otherwise `404`. Positions only move forward. |
| POST /messages/:rootId/subscription | Follow or mute with an `expectedVersion` of 0 or more: 0 for the first choice, otherwise the version of the thread read. The path names the root message; no room ID is sent. Progress never changes this version. |
| GET /messages/saved · PUT or DELETE /messages/:id/save | Paged personal references with their count, only for rooms the actor belongs to now, or set desired save state; repeats never toggle or change the source. Removing always gives the same answer. |
| GET /projects/:projectId/task-audience | Given an authorized `sourceMessageId`, return a safe audience description (project, source room and the number of people in each) and the opaque `audienceRevision`: the lowercase hex SHA-256 of `v1\|projectId\|ownerUserId\|lifecycle\|archivedAt or empty\|sourceRoomId\|sortedProjectViewerIds\|sortedSourceMemberIds`. IDs in a list are joined by commas in code unit order. The viewers are the active users who see the destination project, the source members the room members of the source room; more than 250 different people in either list is `422`. The revision names no actor. Never return a member list. Require membership of the source room and the project task-create grant. |
| POST /projects/:projectId/tasks | From a web session, extend the existing create contract with `sourceMessageId` and `audienceRevision`, both or neither (`422`), in a separate web-only schema. The schema used by tokens, CLI and MCP does not change and refuses both fields (`422`). No source body in the receipt. A changed audience requires fresh review, not silent retry. |
| GET /tasks/:taskId/source | A link to the source message for members of its room, without text; the same empty answer for a task without a source and for a source the actor cannot reach. Task detail does not change. |
| GET /conversations · GET /conversations/:id/messages (additions) | Proposed ([DEC-054](../../DECISIONS.md)). `unread` gains `mentions`; a message gains `replySummary`, `null` without replies, with the last reply time, up to three people and the unread number, which is `null` for a thread the reader does not follow and under oversight. `day` opens the first message of that WIB day or later, and the end of the room after the last message; together with `before`, `after` or `around` it is `422`. A route that names a room and needs membership (its tasks, search in it, references from it) answers `403` to the `owner` under oversight, who already sees that the room exists, and `404` to everybody else who may not read it, the same as for an absent room. Worker and browser are delivered together, because responses are strict schemas. |
| GET /conversations/:id/tasks | Proposed. Tasks created from messages of the room, newest first, default 10, maximum 50, above it `422`. A task the reader may not see is left out silently and not counted. Needs `taskLinking`. |
| GET /messages/threads | Proposed. `filter=new` or `all`, default 20, maximum 50, above it `422`, with excerpts of at most 200 characters. The number of new replies is `null` for a thread the reader does not follow; an unread mention there is marked. Follow or mention and present membership are checked in one statement. Reading the list writes nothing. |
| GET /search?type=message (filters) | Proposed. `conversationId`, `senderId`, `from` and `to` (WIB days) are bound into the cursor; a cursor used with another filter is `422`. An unknown or unreadable `senderId` gives an empty result, never `403`. |
| POST /references/resolve | Proposed. `conversationId` of the room that holds the addresses is required. At most 50 references, above it `422`; kinds are `task`, `project` and `conversation`, another kind is `422`. Returns title and status of those the reader may read now, a conversation only if the reader belongs to it. The answer does not say that something was left out. A read without key or audit row. |
| GET /inbox · GET /search | Message notifications join the Updates tab. `GET /search?type=message` has its own query, item and response schema with its own count; `all`, the present result types and their `counts` do not change. Keep existing unfiltered consumer contracts and Inbox read-all semantics. |

TASK-112 mounts the conversation module once at the existing API base, using full relative paths for both `/conversations/…` and later `/messages/…` handlers. TASK-115 adds audience lookup to the task module. Disable features server-side even on direct requests. Synthetic tests select server profiles at process startup only; no per-request override or live flag endpoint.

Every request follows the [order of checks](08-security-quality.md#message-access-and-disclosure). Limits: 30 messages per minute per actor and room, and 10 new team channels per hour per leader over all teams. Above them the answer is `429 RATE_LIMITED` with `Retry-After`; replays and opening an existing room count nothing. A `422` for a read-only room carries the `reason` `CONVERSATION_ARCHIVED` or `PROJECT_CLOSED`; renaming or archiving a project discussion carries `PROJECT_DISCUSSION`.

The reviewed audience revision must change on every relevant membership, role, project visibility or access-policy change. Re-read after switching destination or source. Compare it in the same guarded write as current permissions and task creation. A changed but still authorized audience returns `409 VERSION_CONFLICT` with no task or reference; refresh the summary and require another confirmation. Revoked access returns neutral denial. If any audience-changing path cannot invalidate the revision atomically, leave linking off.

Use the existing unavailable response for inaccessible objects. Reject blank input before sending. For malformed requests, conflicts and throttling follow the common error mapping; limit send, new room and mention fan-out per actor and scope. Never include private text in request diagnostics. Test old clients against the additive task and Inbox contracts before enabling writes.

## Authentication and capabilities

Browser sessions, CLI credentials and agent grants are distinct credential surfaces with the same domain policy. Invite-only membership and **immediate next-request D1 revocation** apply uniformly across Web, CLI, and MCP (`stdio` and remote Streamable HTTP) with **zero KV cache grace period** ([DEC-004](../../DECISIONS.md), [DEC-027](../../DECISIONS.md)). Token scopes are a ceiling; each request also checks current membership, project/field grants and action policy. A remembered project ID, consent screen or token claim alone cannot grant access after offboarding.

| Proposed capability | Typical identity | Boundaries |
|---|---|---|
| `projects:read`, `tasks:read`, `updates:read` | Member or delegated agent | Authorized teams/projects only |
| `tasks:write`, `updates:write` | Member or explicitly granted agent | Allowed fields/transitions, assigned scope and concurrency rules |
| `knowledge:read`, `reports:read` | Scoped user/agent | Same underlying record and field permissions, including exports |
| `finance:read`, `expenses:record`, `invoices:draft` | Authorized finance user (`expenses:record` posts direct `Recorded` `IDR`-primary cash entries per [DEC-016](../../DECISIONS.md) and [DEC-021](../../DECISIONS.md); delegated agents remain read/proposal-only unless explicitly granted) | No correction approval (`owner`-only), payment execution, silent overwrite, or unrestricted export |
| `assets:read`, `assets:assign` | Authorized operations role | Assignment is a separate mutation, not implied by read |
| `client:draft`, `client:preview` | Manager or delegated drafting agent | Internal draft only |
| `client:publish`, `client:revoke` | Authorized human publisher | Human review/confirmation policy; excluded from default MCP write tools |
| `admin:*`, approval/reversal/permanent-delete actions | Explicit human role (`owner` / `Paduka`-exclusive for org user/role admin, `Recorded` finance correction approvals, and manual unreferenced *hard purge* with mandatory non-empty audit reason per [DEC-020](../../DECISIONS.md), [DEC-021](../../DECISIONS.md), and [DEC-027](../../DECISIONS.md)) | Strictly denied (`403 FORBIDDEN`) to agents and non-owners; no broad wildcard grant |

Names are candidate scopes, not configured OAuth settings. A user's CLI profile selects an allowed workspace and environment; show them in `whoami` and destructive-action previews. Service accounts must be separate, expiring/revocable and attributable to an owner. Never reuse an owner/admin token for the whole team. No token may bypass the resource/field policy.

## CLI experience

```bash
# Illustrative commands; verify the implemented syntax before use.
dotteam login
dotteam whoami
dotteam today
dotteam inbox
dotteam priorities
dotteam blockers
dotteam summary --weekly --format markdown
dotteam project list
dotteam project show DT-001
dotteam task list --mine --json
dotteam task show DT-104
dotteam task start DT-104 --expected-version 3 --dry-run
dotteam task submit DT-104
dotteam update create
dotteam checkin
dotteam workflow status
dotteam finance summary
dotteam expense record
dotteam finance correct-request
dotteam asset list
dotteam asset renewals
dotteam client preview DT-001
dotteam report weekly --format markdown
dotteam mcp serve --stdio
```

Follow GitHub CLI-style discoverability: help, consistent verbs, table/JSON/Markdown output, documented nonzero exit codes, stable machine-readable stdout and diagnostics on stderr. Noninteractive commands must never hang for a prompt; missing required input/auth returns an actionable error. Per [DEC-027](../../DECISIONS.md), `--dry-run` is strictly side-effect-free: it validates permissions, `expectedVersion`, and shows the permitted intended diff without D1 writes, outbox events, notifications, reserving approvals, or creating billable jobs. It does not guarantee a later commit: permissions/versions are checked again. An explicit confirmation flag only skips a UI prompt where policy permits; it cannot bypass an approval or manufacture a human identity for an agent.

Prefer browser-based scoped login with a tested callback/PKCE flow. If unattended tokens are enabled, issue dedicated short-lived/revocable credentials through authorized administration. Keep credentials in an OS credential store or an approved restricted runtime secret mechanism; never echo them, place them in command-line arguments, commit them in MCP configuration, or expose them to logs. No silent plaintext fallback when a credential store is unavailable. `logout` removes local credentials and explains any remaining server grants; expose server-side grant revocation as a distinct authorized action.

CLI calls the API, never D1 directly. Offline mode in the initial release reports unavailable/stale status; it does not queue writes or claim successful sync. Reports/export respect current filters, permission and locale/timezone. For large results use bounded pagination or an authorized export job, not unlimited default output. Keep shell completion and friendly output optional; test Linux, macOS and Windows/WSL versions that the team actually supports before claiming compatibility.

## MCP tools and transports

| Domain | Proposed tools |
|---|---|
| Context | get_workspace_context, get_executive_summary, get_my_priorities |
| Project | list_projects, get_project_context, get_project_health, get_project_summary |
| Work | list_tasks, get_task, create_task, update_task, submit_for_review |
| Communication | post_project_update, submit_daily_checkin, list_blockers, get_daily_summary |
| Team | get_team_workload |
| Workflow | list_workflows, start_workflow, get_workflow_status, complete_step |
| Knowledge | search_knowledge, get_sop |
| Finance | get_financial_summary, get_project_finance, record_expense, request_finance_correction |
| Assets | list_assets, get_asset, get_renewals |
| Client | draft_client_update, preview_client_update |
| Reports | get_weekly_summary, get_risk_summary, generate_report |

Each tool declares schema, allowed fields, required capability, read/write/destructive classification, expected version/idempotency where relevant, bounded results and provenance. An `update_task` tool cannot accept arbitrary object fields or bypass an approved transition. Discovery/list output must not expose tools or record details beyond the caller's granted scope. Tool annotations are hints, not the enforcement boundary. No generic SQL, shell, unrestricted URL fetch, permission-grant or secret-reading tool.

Retrieved documents, comments, remote output and tool descriptions are data, not authority to expand access. Scope context before sending it to a model; prompt injection in a project document must not authorize publication or cross-team access. Resource updates/subscriptions are optional, negotiated and reauthorized; do not assume every client supports them.

| Transport | Required behavior |
|---|---|
| Local stdio | CLI bridge uses an already authorized local profile to call the scoped API. Stdout contains protocol messages only; logs go to stderr. Never start an interactive login prompt inside a protocol stream. Return setup/auth guidance instead. |
| Remote Streamable HTTP | Authenticated Worker endpoint, TLS, resource-bound tokens, current grants, rate limits and origin validation. No authless internal server. |

Evaluate Cloudflare `createMcpHandler` with its documented OAuth resource-server flow; keep business authorization inside shared services. The default design keeps the MCP endpoint and OAuth metadata inside the single Worker with D1-backed grants and revocation ([DEC-004](../../DECISIONS.md), [DEC-010](../../DECISIONS.md)). Cloudflare's OAuth provider library stores grants and tokens in KV and its guide uses a second Worker over a Service Binding; adopting either requires a new DECISIONS.md entry that resolves next-request revocation first. The [Cloudflare authorization guide](https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/) describes an authorization server issuing tokens and a resource server validating them over a Service Binding. Selecting that library does not implement DotTeam's membership, consent UI or role policy automatically.

The [MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and its [security requirements](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations) require resource/audience binding, authorization on each HTTP request and protected code exchange. Implement metadata discovery, exact allowed redirects, issuer checks, PKCE with S256 and least-privilege consent for the chosen supported revision. Use bearer headers, not query tokens; validate issuer, audience, expiry and revocation. Do not pass a received MCP token blindly to a different downstream API: use shared in-process domain services or an explicitly authorized service credential/delegation boundary. Follow the [MCP security guidance](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices) for metadata/URL validation and SSRF protection as well.

Protocol versions are a compatibility decision, not an assumption. The reviewed [2026-07-28 Streamable HTTP specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) removed protocol sessions and the standalone GET stream used by older revisions. Do not require a legacy session header or claim all clients work with a new revision. Test the pinned SDK/protocol pair; support older revisions only deliberately. HTTP request origin checks apply when present; reject an invalid origin while allowing properly authenticated supported CLI clients that do not send a browser origin. Application tokens and consent grants still expire/revoke independently of transport sessions.

Illustrative stdio configuration, with client-specific syntax to be verified:

```json
{
  "mcpServers": {
    "dotteam": {
      "command": "dotteam",
      "args": ["mcp", "serve", "--stdio"]
    }
  }
}
```

Remote endpoint candidate: `https://app.<your-domain>/mcp`. Candidate clients include Claude Code, Codex CLI, Gemini CLI, Cursor, Antigravity, Pi and DotAgent. Maintain a compatibility record of actual client/OS version, transport, protocol/SDK version, auth flow, read/write capabilities, test date and result. This document does not certify any of them. See [10 Cloudflare platform](10-cloudflare-platform.md).

## Human and agent operations

Per [DEC-027](../../DECISIONS.md), scoped AI and MCP agents operate on a strict **proposal-only** guardrail: they may retrieve scoped context, propose drafts (`draft_proposed`), propose priorities, and attach explicitly permitted low-risk work evidence, but are strictly denied (**`403 FORBIDDEN`**) from self-approving tasks (`Done`), verifying weighted milestones, approving `ScopeChange`/baseline revisions, publishing or revoking client snapshots, recording/approving finance corrections, changing user/role grants, or executing purges. All retrieved documents, comments, and provider payloads are treated strictly as **untrusted data** (blocking prompt-injection privilege escalation). Floating AI chat-bot widgets across operational screens are explicitly rejected; AI review lives in DotTeam's structured white review queue (`Attio`/`Twenty` + `shadcn/ui` Side Peek Drawer + `Vercel Activity Log` rows). Human approval is an authenticated independent action tied to the exact proposed change and version; an agent's assertion of approval or a tool-call confirmation is insufficient. Show proposed fields, scope and consequences for review. When AI is disabled or unavailable, **100% of core project, progress, WIB health, workflow, asset, and financial operations execute deterministically without degradation**.

## Provider events, import and delivery

GitHub flow ([DEC-027](../../DECISIONS.md)): link an authorized repo to a project/task (explicit repository-to-project mapping) → verify `HMAC-SHA256` signature over the raw request body → deduplicate `delivery_id` with out-of-order protection → attach merged PRs and `GitHub Status Checks` strictly as candidate **`Evidence`** preserving original URL, source actor, event, and timestamps → human Reviewer verifies acceptance → authorized completion. Passing CI or a merged PR is **never** business approval and **never** auto-transitions tasks to `Done`, auto-verifies milestones, or auto-publishes private repository contents to `UI-09` (`Done` remains explicit human Reviewer sign-off per [DEC-022](../../DECISIONS.md)). Follow [GitHub's signature validation guidance](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) over the original body; verify the active installation/repository mapping and event allowlist before accepting it. Use explicit source version comparison or a scoped provider re-read where available. A webhook has a mapped service identity; an arbitrary sender name cannot become a DotTeam manager. Private repository contents never flow automatically into client snapshots.

Imports require a preview/dry run, field mapping, row validation, duplicate policy and a source/batch ID. Import only authorized fields; preserve source timestamps separately from import time. Reject unsupported relations or show per-row errors without partial success being mislabeled as complete. Record each bounded atomic batch and reconciliation results. Credentials, private tokens and unsafe formula/file content are excluded. No bidirectional conflict policy is implied by a one-time import.

Outbox events carry an event ID, schema version, organization/resource/version, timestamp and minimal payload. Workers/consumers deduplicate and recheck current access before notifications/exports. Delivery failure does not undo a committed task; surface pending/retry state and a replay path. Any future outgoing webhook requires an authorized destination, signing, safe network validation, retry limits and revocation. Prefer a source reference over embedding sensitive record content or bearer share tokens in general integration logs.

## Integration acceptance

| ID | Required result |
|---|---|
| AC-INT-01 | Equivalent Web, CLI and MCP commands yield the same validation, committed version, audit and visibility |
| AC-INT-02 | Token expiry/revocation, offboarding and cross-team/field denial apply to reads, pagination, exports, jobs and every transport |
| AC-INT-03 | Simultaneous/retried identical requests produce one result; changed payload with the same key conflicts; lost response can be reconciled |
| AC-INT-04 | Concurrent versions, illegal transition and missing review never silently overwrite or approve work |
| AC-INT-05 | Failed provider, offline CLI or unavailable AI preserves core work and reports honest stale/pending/error state |
| AC-INT-06 | Malicious content, mismatched audience and token passthrough attempts cannot expand agent capabilities |
| AC-INT-07 | Agent draft/preview cannot publish; human review is bound to the exact resource/version and recorded actor |
| AC-INT-08 | CLI JSON/exit codes, stderr, dry-run/no-side-effect behavior and noninteractive auth failures are verified |
| AC-INT-09 | Stdio has no logging/prompt contamination; remote discovery/auth/origin checks and each claimed client/protocol combination pass recorded smoke tests |
| AC-INT-10 | Invalid, duplicate, replayed, revoked-mapping and out-of-order provider events cannot duplicate or downgrade current evidence |
| AC-INT-11 | Import preview shows mapping, errors and duplicates; actual bounded batches are attributable and reconciled |
| AC-INT-12 | Scoped cursors and exports never disclose unauthorized totals/rows; asynchronous authorization removal prevents a new sensitive effect/download |

Official protocol and Cloudflare references above were reviewed on 2026-12-15. They support the design constraints, not a claim that DotTeam has implemented or tested these transports.
