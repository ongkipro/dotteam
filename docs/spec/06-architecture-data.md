# 06 — Proposed Architecture and Data Model

[Back to index](../PRD.md)

## Architectural decision proposal

Use a modular monolith first; do not split independent services or rebuild the repository structure prematurely. One source of business truth, one authorization model and one contract for Web App, CLI and MCP. Adapter layer does not own business state. The accepted workspace monorepo boundary encapsulates web and Worker code inside `apps/web/` (`apps/web/src/app`, `apps/web/src/components/ui`, `apps/web/src/db`, `apps/web/src/lib`, `apps/web/worker`, `apps/web/drizzle`, `apps/web/public`, `apps/web/tests`, plus all Vite/Vitest/Wrangler/TypeScript/ESLint configs) alongside `packages/shared` and `packages/cli` (created on demand as their owning tasks land, keeping framework configs out of the repository root; [DEC-010](../../DECISIONS.md)).

```mermaid
flowchart TD
  W["Desktop and mobile Web App"] --> API["Authenticated API / application services"]
  C["CLI"] --> API
  M["MCP adapter"] --> API
  API --> AUTH["Identity and scoped permissions"]
  API --> DOMAIN["Domain services and validation"]
  DOMAIN --> DB[("Relational database")]
  DOMAIN --> EVENT["Transactional outbox"]
  EVENT --> JOB["Workers / notifications / summaries"]
  DOMAIN --> PUB["Approved client snapshot"]
  PUB --> PAGE["No-login client renderer"]
  DOMAIN --> FILE["Protected object storage"]
```

Public renderer accesses an allowlisted publication service, not arbitrary internal endpoints. Internal clients share state through API and database; no duplicate sync database. UI refresh via fetch/invalidation first, optional SSE or WebSocket later. Do not make real-time claims until implemented and tested.

## Cloudflare-native stack

[ADR-0001](../adr/ADR-0001-cloudflare-runtime-stack.md) accepts this stack from the local `Batch 00a` spike. Proven on local `workerd` ([DEC-030](../../DECISIONS.md)): the Vite build with the Cloudflare Vite plugin, Hono on one Worker with static assets, D1 + Drizzle, invite-only Better Auth on D1, private R2 uploads and the read-only CI workflow. The other rows stay candidates until their batch adopts them ([DEC-032](../../DECISIONS.md)); hosted behaviour is `Deferred` to the Final Post-Development Deployment Phase.

| Layer | Recommendation |
|---|---|
| Web | React + TypeScript + Vite; Cloudflare Vite plugin, file-based TanStack Router ([DEC-029](../../DECISIONS.md), [DEC-032](../../DECISIONS.md)), responsive PWA |
| API | Hono on Cloudflare Workers; static assets in same deployment initially |
| Public client page | Worker-controlled public snapshot routes; same UI tokens, independent landing layout |
| UI | shadcn/ui, Tailwind, Lucide; Apple-inspired review layer |
| DB | Cloudflare D1 (SQLite); Drizzle SQLite/D1 adapter |
| Auth | Invite-only Better Auth on D1 through its Drizzle adapter, mounted at `/api/auth/*` ([ADR-0001](../adr/ADR-0001-cloudflare-runtime-stack.md)); optional Access for internal host only |
| Validation/contracts | Shared TypeScript schemas, e.g. Zod; versioned API |
| Views | TanStack Table, Recharts, Tiptap candidates (Batch 06 standalone multi-division workflows use `Process Street`-style linear ordered checklists rather than `n8n` / React Flow node-wiring canvases per [DEC-023](../../DECISIONS.md) and [DEC-028](../../DECISIONS.md)) |
| Files | Private Cloudflare R2; Worker-mediated authorized access |
| Jobs | D1 outbox + Cloudflare Queues when needed; bounded Cron dispatcher initially; Workflows only when justified |
| Notifications | In-app inbox first; Cloudflare Email Service candidate for invitations and transactional messages, subject to account/plan verification |
| Realtime | Durable Objects + WebSocket optional after fetch/invalidation baseline |
| Cache | KV optional for non-authoritative data; never permissions or share-token revocation |
| AI | Workers AI and AI Gateway optional; provider-independent business logic |
| CLI | TypeScript package with shared SDK, running locally |
| MCP | Cloudflare Worker, Agents SDK / compatible MCP SDK, OAuth and Streamable HTTP; local stdio adapter |
| CI | GitHub Actions, Cloudflare deployment through pinned Wrangler/tooling |

All hosted application components MUST run on Cloudflare. No external database or VPS by default. React/Vite is the recommended starting point for an internal interactive application; Next.js alternatives only by ADR if requirements justify them. Do not scaffold blindly or overwrite existing layout conventions. See [10 Cloudflare platform](10-cloudflare-platform.md) for binding plan, D1 transaction constraints, environment isolation and validation. [ADR-0001](../adr/ADR-0001-cloudflare-runtime-stack.md) records the pinned versions and local configuration proven by the `Batch 00a` spike; hosted deployment configuration is recorded in the Final Post-Development Deployment Phase ([DEC-030](../../DECISIONS.md)).

## Logical data model

Illustrative core relational subset (the full entity table below is authoritative):

```mermaid
erDiagram
    ORGANIZATION ||--o{ MEMBERSHIP : "has"
    USER ||--o{ MEMBERSHIP : "holds"
    ORGANIZATION ||--o{ INVITATION : "issues"
    ORGANIZATION ||--o{ TEAM : "contains"
    TEAM ||--o{ TEAM_MEMBERSHIP : "includes"
    USER ||--o{ TEAM_MEMBERSHIP : "joins"
    ORGANIZATION ||--o{ PROJECT : "owns"
    USER |o--o{ PROJECT : "accountable_owner"
    PROJECT ||--o{ PROJECT_TEAM : "shared_with"
    TEAM ||--o{ PROJECT_TEAM : "participates"
    PROJECT ||--o{ MILESTONE : "tracks"
    PROJECT ||--o{ TASK : "contains"
    MILESTONE |o--o{ TASK : "groups"
    USER |o--o{ TASK : "accountable_assignee"
    TASK ||--o{ BLOCKER : "flagged_by"
    PROJECT ||--o{ HANDOVER : "coordinates"
    PROJECT ||--o{ FILE_REVISION : "attaches"
    PROJECT ||--o{ PUBLIC_SNAPSHOT : "publishes"
    PUBLIC_SNAPSHOT }o--o{ FILE_REVISION : "pins_immutable"
    PROJECT ||--o{ SHARE_LINK : "grants_read"
    ORGANIZATION ||--o{ MUTATION_RECEIPT : "deduplicates"
    ORGANIZATION ||--o{ AUDIT_EVENT : "records"
    ORGANIZATION ||--o{ OUTBOX_EVENT : "enqueues"

    PROJECT {
        text id PK
        text org_id FK
        text owner_id FK
        text lifecycle
        text health
        text health_override_expires_at
        int baseline_version
        int requires_owner_approval
        text last_mutation_id
        int version
    }
    MILESTONE {
        text id PK
        text project_id FK
        int baseline_version
        int weight
        text verification_state
    }
    TASK {
        text id PK
        text project_id FK
        text assignee_id FK
        text status
        text due_date
        text last_mutation_id
        int version
    }
    PUBLIC_SNAPSHOT {
        text id PK
        text project_id FK
        int pub_version
        text status
        text content_hash
    }
    SHARE_LINK {
        text id PK
        text project_id FK
        text token_hash UK
        text status
        text expires_at
    }
```

| Entity | Key relationships and attributes |
|---|---|
| Organization / BusinessUnit | Private org, optional multiple brands/units |
| User / Membership / Invitation | Verified identity; organization membership state; hashed, expiring, single-use invite; multiple team memberships |
| Session / Credential | Principal, organization, scope, audience, issued/expiry/revocation state; secret material excluded from ordinary records |
| Team / TeamMembership | Department, team role, user, scope |
| Role / Grant | Subject type user/team/agent; allowed action, resource scope, constraints |
| Client / Contact | Business records, approved external contact |
| Project / ProjectTeam | Org/unit, one accountable owner, optional client, participating teams, brief/dates, `reporting_mode` (`'finite'` \| `'retainer'`, default `'finite'`), `publication_cadence_days` (default `7` calendar days in `Asia/Jakarta` WIB for `awaiting_update` freshness per [DEC-024](../../DECISIONS.md)), optional per-project `requiresOwnerApproval` flag (`int requires_owner_approval` 0/1, configurable by `owner` / `Paduka` on strategic projects to require explicit `owner` approval on scope/baseline revisions and client snapshot publications per [DEC-020](../../DECISIONS.md) and [DEC-024](../../DECISIONS.md)), deterministic WIB computed base health + factual reason distinct from optional 7-day expiring audited override (`override_health`, `override_reason`, `override_actor_id`, `health_override_expires_at` per [DEC-022](../../DECISIONS.md)); lifecycle, health and progress are separate fields |
| Milestone | Project, criteria, positive weight, baseline version, planned/actual dates, verification actor/evidence/version |
| Task / TaskDependency | Project/owning team, parent, nullable assignee for Backlog/triage or explicit reassignment; one accountable assignee before execution, optional collaborators, priority, workflow status, blocker relation, criteria, estimate, dates, version |
| Checklist / Evidence | Task or milestone, verified state, source ref/hash |
| TaskTemplate / Occurrence | Template/schedule/timezone, stable unique occurrence key, generated task; retries never duplicate an occurrence |
| Update / Comment / Mention | Project/task context, author, visibility, period, thread, edits |
| Blocker / Decision / Handover | Related project/task, owner, status, reason, acknowledgment; `Handover` retains sending team/owner custody until receiver `Acknowledge` and tracks `offered_at` for `24h` WIB escalation ([DEC-022](../../DECISIONS.md)) |
| WorkflowDefinition / Version / Run / Step | Standalone multi-division `FR-08` linear/conditional step workflow engine **100% independent of `FR-09` `Document`s** ([DEC-023](../../DECISIONS.md), [DEC-028](../../DECISIONS.md); retiring `n8n`-style visual node-wiring canvas builders): owns built-in step instructions, flexible evidence rules (validated R2 `FileRevision` photo/PDF/file, external URL, or required checklist across Marketing/Ads, Content/SEO, Design/Branding, Ops/HR/Admin, Finance/Procurement, E-Commerce/Shopify, and Software Dev), division-scoped approvers (`Director`, `CTO`, `owner`), optional `nullable doc_id` reference link per step, and own `WorkflowVersion` `pinned_version` (publishing `v2` applies to new runs only; migrating active runs requires explicit audited `Director`/`CTO`/`owner` opt-in); `WorkflowRun` supports `nullable project_id` for both project-scoped runs and team/division/organization-scoped operational runs (`project_id = NULL`, scoped to `Team`, `BusinessUnit`, or `Organization`) |
| Document / FileRevision / Attachment | Scope, immutable revision/key, MIME, size/hash, validation state, visibility, authorized parent, source refs; orphan/failed upload reservations auto-purge after `24 hours`, while referenced attachments remain protected under `permanent_append_only` retention ([DEC-027](../../DECISIONS.md)) |
| Invoice / Expense / Payment / PaymentAllocation / Budget | Project/client optional (cross-company overhead and shared SaaS subscriptions such as Cloudflare, Figma, GitHub record at company/division scope unless explicitly allocated to a project); mandatory `amount_idr` as a whole-rupiah integer (`IDR` exponent `0`, [DEC-032](../../DECISIONS.md)) plus optional `original_currency`, `original_amount`, receipt/invoice transaction-date Wise FX metadata, bank-settled effective rate or `pending_fx_sync`; direct-post `Recorded` cash movements (`Expense/reimbursement`, `Receipt/payment`, `Refund`) with `owner`-only append-only correction linkage vs `Invoice` (`Draft → Issued → Void` with zero cash effect on issue, WIB `Overdue` when past `due_date` in `Asia/Jakarta` with `remaining_idr > 0`, and linked `Void` reversing record + mandatory non-empty audit reason) and `Budget` `Draft` lifecycles ([DEC-014](../../DECISIONS.md), [DEC-016](../../DECISIONS.md), [DEC-021](../../DECISIONS.md), [DEC-025](../../DECISIONS.md)); `PaymentAllocation` enforces anti-over-allocation (`allocated_idr <= min(payment_unallocated_idr, invoice_remaining_idr)`) advancing `Unpaid → Partial → Paid`; `Budget` separates `total_budget_idr`, `actual_paid_idr`, `committed_unpaid_idr`, and `overage` (`actual_paid_idr + committed_unpaid_idr > total_budget_idr`) without mixing unpaid commitments into `net_cash_idr`, while `gross_margin_est_idr` (`contract_value_idr - (direct_paid_idr + direct_committed_idr)`) remains explicitly separated; strategic project budgets honor `requires_owner_approval`, and execution `Staff` receives `403 FORBIDDEN` on all financial tables |
| Asset / Assignment / Maintenance / Renewal / Procurement | Unit, `physical_state` (`Active`/`Maintenance`/`Lost`/`Retired`) separate from `custody_state` (`Available`/`Assigned`), non-overlapping individual assignment requiring explicit `Return + physical condition inspection + Acknowledge` before reassignment and normal offboarding ([DEC-022](../../DECISIONS.md), [DEC-026](../../DECISIONS.md)), immutable history preserved after `Retired`; digital subscriptions/domains enforcing `used_seats <= seat_capacity`, `renewal_owner`, explicit `Renew`/`Cancel`, default `H-30` & `H-7` `Asia/Jakarta` WIB Inbox alerts with zero auto-created `Recorded` cash entries, and `vault_pointer_only` metadata (strictly zero passwords/API keys/tokens/recovery codes); `Procurement` (`Requested → Approved → Ordered → Received / Canceled`) honoring `requires_owner_approval` (`403` on unilateral `Director`/`CTO` strategic approval; `Staff` `403` on assignment/approval with own-custody read only) and idempotently creating/linking the resulting `Asset` exactly once on `Received` ([DEC-026](../../DECISIONS.md)) |
| Idea / Request / ScopeChange / Goal | Two-track `Captured → Triage` intake ([DEC-023](../../DECISIONS.md)): Track 1 `In-Scope` creates/links accountable `Task` without altering `baseline_version`; Track 2 `Out-of-Scope` `ScopeChange` records schedule impact, `IDR` cost/contract impact, mandatory non-empty audit reason, and `Director`/`CTO` approval or `owner`-only approval when `requiresOwnerApproval = true` ([DEC-020](../../DECISIONS.md)); goal period/target/actual/source |
| Notification / Preference / DeliveryAttempt | Recipient, authorized source, read state, channel, dedup key, delivery state and retry metadata |
| Agent / CredentialMetadata | Identity, scope, expiry, revoke; no raw secret |
| PublicSnapshot / ShareLink | Project, immutable publication/version/hash, source baseline/versions, allowed DTO (`weighted_milestone_pct` for `finite` vs `period_kpi_summary` hiding `0–100%` bar for `retainer`, plus `awaiting_update` freshness computed against `publication_cadence_days` default `7` WIB days without auto-publish per [DEC-024](../../DECISIONS.md)), latest-published pointer (enforcing `requires_owner_approval` publish gate per [DEC-020](../../DECISIONS.md) and [DEC-024](../../DECISIONS.md)); multiple independent token-hashed links with scope/expiry/revocation, defaulting to full revocation on project `Archive` unless an authorized leader explicitly retains a frozen `final_handover` link with mandatory bounded `expires_at` (`30` days default, `<= 90` days max, never unbounded) |
| ClientActionGrant / ActionReceipt | Optional extension: snapshot/version, action scope, verified actor, expiry, single-use state, idempotency receipt; distinct from read-only link |
| IntegrationConnection / ExternalMapping / ImportBatch | Scoped provider connection, external-to-internal record IDs, provenance; optional import mapping/preview, row outcome and rollback policy |
| MutationReceipt / IntegrationReceipt | Principal/scope, request or provider `delivery_id` event ID, payload digest, resource/version/result; `24`-hour default idempotency replay window and deduplication, with ephemeral technical receipts auto-purged after `30 days` while preserving committed domain rows and `AuditEvent` history ([DEC-027](../../DECISIONS.md)) |
| AuditEvent / OutboxEvent | Actor, transport (`Web`/`CLI`/`MCP`/`GitHub`), action, resource, request/mutation ID, version, time; redacted payload, dispatch status and consumer receipts; `AuditEvent` history retained permanently (`permanent_append_only`, zero automated cron deletion per [DEC-027](../../DECISIONS.md)) |

Mutable aggregates have stable opaque IDs, organization scope, created/updated timestamps, version and explicit archive semantics. Append-only audit/publication records retain their immutable creation/version identity rather than an editable history. Use foreign keys, scoped uniqueness and composite constraints or equivalent tested guards: an ID existing in the database is insufficient if its project, parent, team, client or organization does not match. Assignee/custodian must be active and eligible for the resource. Project/team sharing is explicit; joining one team does not grant another team's private records.

Task workflow categories are Backlog, Ready, In progress, In review, Done and Canceled. Blocked is an orthogonal flag derived from linked unresolved blockers, not another completion category; see [02 Features](02-feature-specification.md) for transition rules. Project lifecycle is Draft, Active, On hold, Completed or Canceled; archive is a separate retention state. A project can be active while at risk, or completed while still awaiting a financial settlement. Never infer lifecycle from health color, payment state or percentage.

Every financial entry stores mandatory `amount_idr` as a whole-rupiah integer (DotTeam currency exponent `0` for `IDR`, so IDR 5,000,000 is stored as `5000000`; `USD` keeps exponent `2` cents; [DEC-032](../../DECISIONS.md)) as the primary ledger and reporting currency, alongside optional `original_currency`, `original_amount`, Wise transaction-date FX reference metadata, and bank-settled effective rate or `pending_fx_sync` ([DEC-014](../../DECISIONS.md), [DEC-021](../../DECISIONS.md)); avoid floating-point totals or implicit cross-currency sums. Distinguish a date-only deadline from an instant: store due dates as calendar dates interpreted in the accepted single organization timezone `Asia/Jakarta` (WIB, `UTC+07:00`, no per-user timezone setting; [DEC-013](../../DECISIONS.md)), and store events as UTC instants displayed explicitly labeled `WIB`. Preserve timezone and period boundaries in recurrence/report definitions. Index scoped filters and deadlines; use cursor pagination and bounded queries.

## Identity, access and record lifecycle

- Provision the first owner through a controlled bootstrap; no public endpoint may create an organization or active membership. Invite acceptance requires a valid invitation and proof of the intended identity, not only possession of an email-shaped string. The auth provider, login factors, recovery mechanism and expiry durations were decided in `Batch 00a` ([ADR-0001](../adr/ADR-0001-cloudflare-runtime-stack.md), [DEC-032](../../DECISIONS.md)): Better Auth on D1 with email + password, an owner-issued single-use recovery URL valid for 60 minutes, and invitations that expire after 7 days. MFA and passkeys for `owner` and finance roles are `Deferred` to `Batch 09`.
- Membership states are invited, active, suspended and removed. Effective access requires active organization membership, an action grant, eligible resource scope and field permission. Positive grants can combine only inside their scope; explicit restrictions win. A team role is not an organization-wide role. The same check applies to list counts, linked-record pickers, search, export, notifications and agent reads.
- Suspending/removing a user or reducing grants MUST take effect on the next authorization decision after the change commits. Check authoritative state even when a signed session/token is otherwise valid. Revoke sessions, refresh credentials and delegated grants as applicable; queued jobs revalidate the initiating actor and recipient when executed. Already returned/downloaded content cannot be recalled.
- Transfer accountable project ownership, open approvals, tasks and asset custody during offboarding. Normal departure must not leave an active project without an eligible owner. Urgent security suspension still closes access immediately: place affected ownerless projects On hold with a needs-owner action until an authorized replacement is assigned; tasks/approvals show explicit reassignment needs. Never silently mark work done or rewrite historical authorship. Keep audit attribution after membership removal.
- Archive preserves authorized history and disables routine project-work mutation/automation. Related financial settlements, asset returns and retention corrections follow their own authorized lifecycles; archiving never silently settles, retires or blocks these obligations. Per [DEC-024](../../DECISIONS.md), project archive revokes all active client `ShareLink` grants by default (`default revoke`); an authorized leader (`Director`, `CTO`, or `owner`, honoring `requiresOwnerApproval` where enabled) may explicitly retain a frozen `Final Handover` snapshot with mandatory bounded expiry defaulting to **`30` days** (configurable up to **`90` days maximum**, never unbounded or eternal), and reopening a project MUST NOT silently reactivate revoked or expired tokens. Per [DEC-027](../../DECISIONS.md), core business records, `IDR` financial ledgers/invoices/budgets/receipts, `AuditEvent` history, physical asset custody history, and published `PublicSnapshot` history are retained permanently (`permanent_append_only`, zero automated cron deletion); manual permanent deletion (*hard purge*) of unreferenced/orphan records is exclusive to `owner` (`Paduka`) with a mandatory non-empty audit reason after automated reference checks confirm zero active financial, milestone, custody, or `PublicSnapshot` dependencies, while ephemeral technical artifacts auto-purge on schedule (`24 hours` for orphan/failed R2 upload reservations; `30 days` for expired/revoked sessions, expired single-use invitations, and technical idempotency/webhook delivery receipts; `12 weekly generations` rotation for encrypted weekly D1+R2 backups).

## File lifecycle and consistency across stores

D1 and R2 are separate systems; a D1 batch does not commit object storage writes. Use a recoverable application lifecycle: reserve a scoped upload in D1, write a private immutable object revision, validate its size/type/hash and authorization, then attach the ready revision in a guarded D1 mutation. A failed upload never appears as delivered evidence. Orphan or failed upload reservations auto-purge on a `24`-hour schedule ([DEC-027](../../DECISIONS.md)); attachment records whose objects are unavailable show an explicit unavailable state.

Publication pins immutable, approved file revisions. Replacing an internal attachment MUST NOT change a previously published deliverable. Download authorization checks both the caller/link and the allowed revision, never a raw object-key query parameter alone. Deletion tombstones references first and purges only after published references and recovery-retention requirements are resolved. Reconcile upload reservations, attachment manifests and R2 keys after failures or restores. See [08 Security](08-security-quality.md) for unsafe file types and [10 Cloudflare](10-cloudflare-platform.md) for recovery.

## State and consistency

```mermaid
sequenceDiagram
    participant Caller as Web / CLI / MCP
    participant Svc as Shared Domain Service
    participant D1 as Cloudflare D1 (Primary)
    participant R2 as Private Cloudflare R2
    participant Worker as Outbox Dispatcher
    participant Inbox as In-App Inbox

    rect rgb(248, 250, 252)
        Note over Caller,R2: 2-Phase File Attachment (D1 and R2 are separate stores)
        Caller->>Svc: Request upload reservation
        Svc->>D1: Reserve scoped FileRevision (status = uploading)
        Caller->>Svc: Stream upload bytes (bounded byte cap, first-chunk magic bytes, SHA-256)
        Svc->>R2: Stream to immutable private staging key
        alt Stream exceeds cap, signature invalid, or upload interrupted
            Svc->>D1: Mark FileRevision failed (orphan R2 staging key queued for cleanup)
            Svc-->>Caller: 422 VALIDATION_FAILED (never attached as evidence)
        else Validation passed
            Svc->>D1: Guarded D1 batch (status = ready and attach revision to authorized parent)
            Svc-->>Caller: 201 Ready FileRevision
        end
    end

    rect rgb(248, 250, 252)
        Note over Caller,Inbox: Guarded Multi-Transport Mutation (TASK-006 pattern)
        Caller->>Svc: Command (expectedVersion and idempotencyKey)
        Svc->>D1: Check active membership, grant, and existing MutationReceipt
        alt Stored MutationReceipt found for idempotencyKey
            Svc-->>Caller: Return stored authorized receipt (same digest) or 409 IDEMPOTENCY_CONFLICT
        else New mutation
            Svc->>D1: Atomic D1 batch (UPDATE SET version = expected + 1, last_mutation_id = req_id WHERE id = target AND version = expected AND EXISTS active membership/grant)
            Note right of D1: AuditEvent, MutationReceipt, OutboxEvent use INSERT SELECT WHERE EXISTS (last_mutation_id = req_id)
            alt 0 rows updated (stale version, concurrent writer, or revoked actor)
                D1-->>Svc: 0 rows mutated — 0 audit, receipt, or outbox rows created
                Svc-->>Caller: 409 VERSION_CONFLICT or 403 FORBIDDEN
            else 1 row updated
                D1-->>Svc: Committed version, receipt, and outbox row
                Svc-->>Caller: 200 OK (new version and operationId)
            end
        end
    end

    Note over Worker,Inbox: Asynchronous delivery decoupled from request commit
    Worker->>D1: Poll pending OutboxEvent and recheck recipient permission
    Worker->>Inbox: Deduplicated Notification (Read != Resolved)
```

- Service methods enforce validation, authorization, workflow transitions and invariant checks for all transports.
- Use the canonical expectedVersion command field for optimistic concurrency, as defined in [07 API/CLI/MCP](07-api-cli-mcp.md). On conflict return current authorized version and resolution guidance; never silently overwrite.
- Use D1 prepared statements and an atomic batch for domain mutation, success audit, idempotency receipt and outbox. Guard expected version, scope and state in SQL; the candidate guard stamps a per-request mutation id in the conditional update and makes each dependent insert require it ([10](10-cloudflare-platform.md) §D1 design). A conditional update affecting zero rows is not a SQL failure: gate every dependent write on the same successful mutation or enforce a tested database precondition that aborts the batch. Test that a conflict/revoked actor cannot create a success event, receipt or partial financial record. Do not assume a PostgreSQL-style interactive transaction API. Detailed platform behavior: [10 Cloudflare](10-cloudflare-platform.md).
- A timeout/canceled client request is an unknown outcome, not proof that the write failed. Retry with the same idempotency key; the receipt binds principal, organization, operation and payload digest, returning the previously committed authorized result or a conflicting-key error. Do not blindly retry money, publication or approval with a new key.
- Outbox delivery and queue consumption are retryable and deduplicated; record per-consumer delivery receipts and terminal failure state. Reconcile committed-but-not-dispatched events, acknowledge only after durable work, and reject stale/out-of-order effects using source versions. External delivery is not promised exactly once. Duplicate provider event IDs are scoped to their provider/integration.
- Summaries use deterministic rules and query-time or versioned cached results, include computedAt, source records and filters. AI drafts are separate, optional, labeled and reviewable. Metrics engine functions without AI provider.
- Progress baseline changes versioned, snapshot publication atomic. No raw live SQL from AI/CLI.
- Finance allocation/correction writes enforce same organization/currency and non-overallocation under concurrent requests; approval alone never creates cash movement. Individually tracked assets allow one active custody assignment, and recurrence occurrence keys are unique inside their template/schedule scope. These invariants require database constraints or tested atomic guards, not only UI validation.
- Backup strategy and restore drill before real business data; encrypt at rest/in transit as supported, secrets in environment/vault, not repository.
- Search indexes and notifications enforce same scopes as source. Revoke access and invalidate private caches, active sessions and links as required.

## Notifications, summaries and search

The in-app inbox is the initial durable notification channel. Create notifications for assignment, mention, review request, blocker/handover, due-date escalation and publication failure using explicit subscriptions/preferences; avoid notifying every member on every task edit. Group repeated events and support read/unread, mute and digest preferences. Marking a notification read does not complete its source task. Recheck permission on inbox display and immediately before external delivery; redact titles/finance details from lock-screen/email previews by default.

Email/push are delivery adapters, not the sole storage of an invitation or decision. Distinguish queued, provider-accepted, failed and confirmed delivery where supported; never display sent/delivered solely because a job was enqueued. Failed email does not erase an in-app update. No email/WhatsApp/Slack integration is provisioned by this specification; see the full-Cloudflare email gate in [10](10-cloudflare-platform.md).

Every summary identifies scope, period/timezone, filters, source version/watermark and computed timestamp; missing/stale/partial data is visible. Search begins with bounded authorized D1 queries; evaluate a supported index only when needed. Never leak forbidden record titles, snippets, facet counts or autocomplete hints. Derived caches/indexes are rebuildable, and source authorization is rechecked at read time. [Acceptance and traceability](12-acceptance-and-traceability.md) owns measurable cross-domain targets.

## Workspace state and reconciliation

**Proposed hybrid system.** Extend the existing React/Vite shell, shared schemas and Worker domain services. Keep D1 as the authoritative state for business records. R2 supplies private file bytes through authorized metadata. No duplicate project database, second user directory or chat-based progress calculation.

```text
Overview / Inbox / Projects / Messages / Search
        │   scoped read or explicit user command
        ▼
Worker session → active member → domain permission → shared validation
        ├─ read: authorized projection → bounded page → client view
        └─ write: guarded D1 batch → outcome, audit, receipt, required outbox
                                      │
                              current viewer refetch
                                      │
                            optional refresh hints
Public request → publication service → allowlisted snapshot and media only
```

### State ownership

| State | Authority and lifetime | Reconciliation |
|---|---|---|
| Task, assignment, evidence, decision, handover | Existing domain records and revisions | Same ID from all entry points. Reproject lists, task detail, Inbox, workload and Overview after commit. |
| Room, thread, receipt | D1 membership rules and ordered records | Delivery hints are optional. Dedupe by identity, not text or client timestamp. |
| Inbox read flag and task obligation | Personal notification and current domain state respectively | Marking read updates the badge. Re-evaluate resolution against the source independently. |
| Save and favorite | D1 stores personal message saves. Favorites are session-only in memory for TASK-120; durable favorites are deferred. One pointer per actor, kind and target. | Resolve titles at read time. Removing a pointer does not alter the source or another person's list. |
| Recent targets, palette, return context | In-memory session per actor | Store target IDs and navigation state only; clear on identity change. Validate before resolving. |
| Draft text | In memory per actor, surface and destination in the first slice | Never merge drafts between roots, attach them to a URL or claim cross-device recovery. |
| Presentation preferences | Start with existing defaults. Persist only explicitly supported, bounded user settings. | Reset affects presentation only. No permission, timezone or business-rule overrides. |
| Public content | Separate published revision and share lifecycle | Publishing invalidates public projections only through the existing publication boundary. Internal edits never update a live snapshot implicitly. |

### Command and recovery flow

1. Capture user intent, target, operation key, relevant version and safe origin. Restrict optimistic state to reversible presentation or clearly pending rows. Never display approval or completion before a committed response.
2. Recheck capability and resource scope in the service and guarded write. Enforce current audience at the moment of sharing. Use the existing domain event and receipt conventions. Do not introduce unbounded synchronous notification fan-out; bound eligible recipients or use the approved outbox with idempotent delivery.
3. Merge the committed result by ID and revision. Refresh affected collections and summaries, not the full app. A failed refresh after a successful write displays “Saved. Refresh to see the latest data.” It must not offer to repeat the write.
4. Lost response: reconcile the existing operation before another attempt. Changed payload: new decision after reconciliation. Conflict: show the latest authorized version and preserve permissible edits. Permission failure: invalidate protected content, including any open overlay.
5. On visibility change, reconnect or another-device activity, refetch scoped summaries and the active view. Cancel or ignore late results from a superseded actor, scope or query. Use existing pagination and measured request budgets. No per-row task, person or room fetch loops.

### Example: conversation to delivery

| Successful transition | Refresh together | Do not change |
|---|---|---|
| New reply with mention | Thread, eligible room summary, recipient Inbox | Task status, client snapshot |
| Create linked task | Authorized chip, project tasks, assignee work and attention | Source audience, review outcome |
| Assignee change | Old and new assignee views, workload, task timeline and notifications | Historical author or handover custody |
| Evidence accepted by reviewer | Task, review queue and any explicitly affected progress inputs | Client-facing revision until approved publication |
| Membership revoked | All affected lists, previews, favorites, counts, search and active subscriptions | Independently authorized records and required audit history |

**Degraded operation.** If optional transport fails, HTTP remains usable. If a summary fails, isolate its error rather than blocking an authorized project. If authorization storage is unavailable, fail closed. Log request IDs, safe outcome categories and latency, not message bodies, drafts, search text, invitation URLs or public tokens.

## Messages data and delivery

**Proposed · FR-03.** D1 owns durable state. Reuse existing member, team, project, task, notification, audit and mutation services. Additive model below; choose migration numbers at implementation. No change to comment parent constraints or publication tables.

| Logical record | Invariant and access path |
|---|---|
| Conversation | Exactly one scope: team + normalized channel name, project, or ordered pair of distinct people. Enforce uniqueness per scope in storage. Resolve current grants from the scope, never from a cached participant list. |
| Message | Immutable sender, conversation, server-assigned increasing room sequence, text, optional root. Unique (room, sequence); root must be a top-level message in the same room. Index (room, root, sequence). Use sequence, not timestamps, for paging and read progress. |
| Personal state | Unique (actor, room) for last seen top-level sequence; unique (actor, root) for follow/mute and last reply sequence. Advance monotonically through observed items only. Never use Inbox read time as either cursor. |
| Mention, save, task source | Deduplicate recipient/message and actor/message pairs. Keep task-source references separate from task payloads. Index both lookup directions. Batch visible chip lookups; filter before returning IDs, titles or counts. |

1. Validate shared command and current session. Within the guarded D1 mutation recheck active actor, scope, parent, write permission and referenced recipients. Allocate sequence and commit message, mentions, recipient notifications, receipt, audit and required outbox effects atomically. No side effects on guard failure. A lost response follows [07](07-api-cli-mcp.md#concurrency-retries-and-jobs).
2. On task creation guard the source and destination together and commit task and reference once. Never weaken existing task invariants. If an optional later assignment fails, retain the task ID and retry only that operation.
3. Start with bounded active-view refresh, invalidation on mutation, focus and reconnect. Fetch changes after the last synchronized sequence, merge by ID, page to the high-water mark, then refresh summaries. Sync progress is not read progress. Reject responses from a previous actor or scope generation. Proposed in [DEC-054](../../DECISIONS.md): the open visible room and its open thread refresh every 10 seconds if `TASK-264` measures read p95 at most 750 ms and write p95 at most 1,500 ms at 20 sessions, else every 25 seconds. Every other list refreshes every 25 to 30 seconds, and nothing refreshes in a hidden tab.
4. Measure freshness, polling cost and write latency under concurrent senders before adding a Durable Object. If justified, use an authenticated, expiring socket for generic refresh hints only; no text, identifiers, author, secret or unread counts in frames. Revalidate subscription grants, disconnect on revocation, and retain HTTP catch-up even if hints drop. No second message store.
5. Exclude DMs from message search, including counts and snippets, even if DM conversations are enabled. Adding DM search requires a separate permission and retention review. Start with bounded, authorized history. Add message text search only after the visibility and retention tests in [08](08-security-quality.md#message-access-and-disclosure). Benchmark the existing search path against FTS5 on synthetic histories before choosing an index. Filter before snippets, pagination, ranking and counts; a stale index entry cannot confer access.

**Proposed reads of [DEC-054](../../DECISIONS.md), without a migration.** Mentions of the reader for each room, a reply summary for each message, own threads, tasks of a conversation, and title and status of records of the app that the reader may read now come from the existing tables. Each uses the reader's current membership and the right to each record in the statement that selects it; no query per message or row. Under oversight a reply summary keeps its people and last reply time, because that read is recorded, and its unread number is `null`; all the others are absent.

## Existing repository alignment

`TASK-019` created the workspace with the [DEC-011](../../DECISIONS.md) pins, and `Batch 00a` (`TASK-002`–`TASK-009`) added Worker routing, the D1 schema and migrations, identity, private uploads and CI; [ARCHITECTURE.md](../../ARCHITECTURE.md) describes what exists. Planned directories are created on demand when their owning tasks land (no empty `.gitkeep` placeholders). Accepted workspace layout ([DEC-010](../../DECISIONS.md)): `apps/web/src/app` for React routes/shell (not a Next.js convention), `apps/web/worker/index.ts` for Worker entry and Hono routing, `apps/web/src/components/ui` for shared UI, `apps/web/src/db` for schema/migrations adapters, `apps/web/src/lib` for domain/application/integrations (subfolders after design approval), `apps/web/drizzle` for migrations metadata, `apps/web/tests/{unit,integration,helpers,e2e}`, `packages/shared` for contracts/SDK, `packages/cli` for terminal, and no additional `apps/*` service or `packages/mcp` without a new `DECISIONS.md` entry. Keep Vite, Vitest, Wrangler, TypeScript, ESLint and HTML configs inside `apps/web/`; repository root holds only `dotfiles` governance `.md` contracts, `docs/`, `design/`, `scripts/`, `.github/workflows/`, and thin workspace manifests (`package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`) created in `TASK-019`. `docs/evidence` (`TASK-019`) and `docs/adr` (`TASK-012`) exist; avoid committing generated secrets or client data.
