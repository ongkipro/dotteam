# 06 — Proposed Architecture and Data Model

[Back to index](README.md)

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

## Stack options (proposed, not installed)

| Layer | Recommendation |
|---|---|
| Web | Next.js / TypeScript; responsive PWA |
| Public client page | Same app initially, separate public route and response boundary; Astro optional only if justified |
| UI | shadcn/ui, Tailwind, Lucide, Geist/Inter |
| DB | PostgreSQL with Drizzle; validate hosting/runtime/migrations before locking |
| Auth | Better Auth candidate; invitation/session/OAuth requirements drive decision |
| Validation/contracts | Shared TypeScript schemas, e.g. Zod; versioned API |
| Views | TanStack Table, React Flow for map, Recharts for charts, Tiptap for editor (evaluate licenses and accessibility) |
| Files | S3-compatible storage; protected paths and signed URLs |
| Jobs | Transactional outbox + worker; start simple, add queue provider only if needed |
| CLI | TypeScript package with shared SDK; distributable binary later if justified |
| MCP | Official TypeScript SDK, stdio and remote Streamable HTTP candidate |
| CI | GitHub Actions with repo-local checks; do not rely on unverified CI status |

Record runtime versions, deployment, database, authentication, storage and queue choices in ADRs. Do not invent infrastructure costs or provider capabilities. Use one codebase rather than duplicate mobile frontend logic. Public website is optional.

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
- Write change and audit/outbox in one transaction where supported. Worker at-least-once delivery with idempotent consumers and retry/dead-letter state. Deduplicate provider event IDs.
- Summaries use deterministic rules and query-time or versioned cached results, include computedAt, source records and filters. AI drafts are separate, optional, labeled and reviewable. Metrics engine functions without AI provider.
- Progress baseline changes versioned, snapshot publication atomic. No raw live SQL from AI/CLI.
- Backup strategy and restore drill before real business data; encrypt at rest/in transit as supported, secrets in environment/vault, not repository.
- Search indexes and notifications enforce same scopes as source. Revoke access and invalidate private caches, active sessions and links as required.

## Existing repository alignment

At baseline the inspected source tree contains placeholders, not a verified implementation. Proposed layout: src/app for routes, src/components/ui for shared UI, src/db for schema/migrations adapters, src/lib for domain/application/integrations (subfolders after design approval), packages/shared for contracts/SDK, packages/cli for terminal, optional packages/mcp after transport decision, tests/unit|integration|e2e and drizzle metadata. Use docs/adr and docs/evidence; avoid committing generated secrets or client data. Do not migrate to apps/* without a reasoned ADR.
