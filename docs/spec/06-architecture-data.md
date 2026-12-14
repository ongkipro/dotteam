# 06 — Proposed Architecture and Data Model

[Back to index](../PRD.md)

## Architectural decision proposal

Use a modular monolith first; do not split independent services or rebuild the repository structure prematurely. One source of business truth, one authorization model and one contract for Web App, CLI and MCP. Adapter layer does not own business state. The existing skeleton uses root src/app, src/db, src/lib, packages/cli and packages/shared; preserve those conventions unless an ADR justifies change.

```mermaid
flowchart TD
  W[Desktop and mobile Web App] --> API[Authenticated API / application services]
  C[CLI] --> API
  M[MCP adapter] --> API
  API --> AUTH[Identity and scoped permissions]
  API --> DOMAIN[Domain services and validation]
  DOMAIN --> DB[(Relational database)]
  DOMAIN --> EVENT[Transactional outbox]
  EVENT --> JOB[Workers / notifications / summaries]
  DOMAIN --> PUB[Approved client snapshot]
  PUB --> PAGE[No-login client renderer]
  DOMAIN --> FILE[Protected object storage]
```

Public renderer accesses an allowlisted publication service, not arbitrary internal endpoints. Internal clients share state through API and database; no duplicate sync database. UI refresh via fetch/invalidation first, optional SSE or WebSocket later. Do not make real-time claims until implemented and tested.

## Cloudflare-native stack (hosting direction confirmed; implementation not installed)

| Layer | Recommendation |
|---|---|
| Web | React + TypeScript + Vite; Cloudflare Vite plugin, React Router, responsive PWA |
| API | Hono on Cloudflare Workers; static assets in same deployment initially |
| Public client page | Worker-controlled public snapshot routes; same UI tokens, independent landing layout |
| UI | shadcn/ui, Tailwind, Lucide; Apple-inspired review layer |
| DB | Cloudflare D1 (SQLite); Drizzle SQLite/D1 adapter |
| Auth | Invite-only Better Auth candidate, verify Workers/D1 adapter and session behavior; optional Access for internal host only |
| Validation/contracts | Shared TypeScript schemas, e.g. Zod; versioned API |
| Views | TanStack Table, React Flow, Recharts, Tiptap candidates |
| Files | Private Cloudflare R2; Worker-mediated authorized access |
| Jobs | D1 outbox + Cloudflare Queues; Cron Triggers; Workflows only when justified |
| Realtime | Durable Objects + WebSocket optional after fetch/invalidation baseline |
| Cache | KV optional for non-authoritative data; never permissions or share-token revocation |
| AI | Workers AI and AI Gateway optional; provider-independent business logic |
| CLI | TypeScript package with shared SDK, running locally |
| MCP | Cloudflare Worker, Agents SDK / compatible MCP SDK, OAuth and Streamable HTTP; local stdio adapter |
| CI | GitHub Actions, Cloudflare deployment through pinned Wrangler/tooling |

All hosted application components MUST run on Cloudflare. No external database or VPS by default. React/Vite is the recommended starting point for an internal interactive application; Next.js alternatives only by ADR if requirements justify them. Do not scaffold blindly or overwrite the existing skeleton. See [10 Cloudflare platform](10-cloudflare-platform.md) for binding plan, D1 transaction constraints, environment isolation and validation. Record actual versions and deployment configuration after a compatibility spike.

## Logical data model

| Entity | Key relationships and attributes |
|---|---|
| Organization / BusinessUnit | Private org, optional multiple brands/units |
| User / Membership | User, org status, invitation, identity; multiple team memberships |
| Team / TeamMembership | Department, team role, user, scope |
| Role / Grant | Subject type user/team/agent; allowed action, resource scope, constraints |
| Client / Contact | Business records, approved external contact |
| Project / ProjectTeam | Org/unit, owner, client optional, teams, brief, dates, health, visibility |
| Milestone | Project, criteria, weight, baseline version, planned/actual dates, approved state |
| Task / TaskDependency | Project/team, parent, owner, priority, status, criteria, estimate, dates, version |
| Checklist / Evidence | Task or milestone, verified state, source ref/hash |
| Update / Comment / Mention | Project/task context, author, visibility, period, thread, edits |
| Blocker / Decision / Handover | Related project/task, owner, status, reason, acknowledgment |
| WorkflowDefinition / Version / Run / Step | Node/edge graph, pinned version, transition and approvals |
| Document / File / Attachment | Scope, version, object key, MIME, visibility, source refs |
| Invoice / Expense / Payment / Budget | Project/client optional, currency, amount minor units, status, dates, approval |
| Asset / Assignment / Maintenance / Renewal | Unit, custodian, lifecycle, audit, costs |
| Notification / Preference | Recipient, authorized source, read state, channel |
| Agent / CredentialMetadata | Identity, scope, expiry, revoke; no raw secret |
| PublicSnapshot / ShareLink | Project, publication version, allowed DTO, token hash, expiry and revocation |
| AuditEvent / OutboxEvent | Actor, action, resource, request ID, version, time; redacted payload |

All core records have stable opaque IDs, organization scope where appropriate, created/updated timestamps, version and archive semantics. Foreign keys and unique constraints prevent orphan or duplicate mappings. Money stored as minor units with ISO currency; timestamps in UTC, display by user/org timezone (Asia/Jakarta candidate). Index scoped filters and deadlines; use pagination and bounded queries. Define deletion vs archive policy; audit append-only with access controls and retention.

## State and consistency

- Service methods enforce validation, authorization, workflow transitions and invariant checks for all transports.
- Use optimistic concurrency (expectedVersion/ETag). On conflict return current authorized version and resolution guidance; never silently overwrite.
- Use D1 prepared statements and atomic batch operations for domain mutation, audit and outbox. Guard version/scope in SQL and ensure a zero-row conditional update cannot emit a success audit/event; test rollback and conflicts. Do not assume a PostgreSQL-style interactive transaction API. Worker at-least-once delivery with idempotent consumers and retry/dead-letter state. Deduplicate provider event IDs.
- Summaries use deterministic rules and query-time or versioned cached results, include computedAt, source records and filters. AI drafts are separate, optional, labeled and reviewable. Metrics engine functions without AI provider.
- Progress baseline changes versioned, snapshot publication atomic. No raw live SQL from AI/CLI.
- Backup strategy and restore drill before real business data; encrypt at rest/in transit as supported, secrets in environment/vault, not repository.
- Search indexes and notifications enforce same scopes as source. Revoke access and invalidate private caches, active sessions and links as required.

## Existing repository alignment

At baseline the inspected source tree contains placeholders, not a verified implementation. Proposed layout: src/app for React routes/shell (not a Next.js convention), worker/index.ts for Worker entry and Hono routing, src/components/ui for shared UI, src/db for schema/migrations adapters, src/lib for domain/application/integrations (subfolders after design approval), packages/shared for contracts/SDK, packages/cli for terminal, optional packages/mcp after transport decision, tests/unit|integration|e2e and drizzle metadata. Use docs/adr and docs/evidence; avoid committing generated secrets or client data. Do not migrate to apps/* without a reasoned ADR.
