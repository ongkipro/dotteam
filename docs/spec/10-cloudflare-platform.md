# 10 — Cloudflare Platform Architecture

[Back to PRD](../PRD.md)

## Decision and boundaries

Cloudflare is the hosting/infrastructure boundary for DotTeam. This is an explicit product constraint, not a claim that resources are provisioned. Use GitHub for source/CI and local terminals for CLI/agent development; external identity/email/AI services may be integrations only when authorized, never a hidden dependency of core business state. Default to one Worker with static assets/API, one D1 database and private R2 per environment. Do not introduce every Cloudflare service on day one.

| Capability | Default | Phase |
|---|---|---|
| UI + API | Workers static assets, React/Vite, Hono | Foundation |
| Relational source of truth | D1 SQLite, Drizzle D1 adapter | Foundation |
| File and attachment storage | Private R2 | First delivery slice |
| Authentication | Invite-only application identity, verify Better Auth on Workers/D1 | Foundation |
| Internal perimeter | Access optional; never blanket protect client public route | After auth spike |
| Notifications/jobs | Queues + transactional outbox; Cron for due work | As needed |
| Realtime | Fetch invalidation first; Durable Objects WebSockets when justified | Expansion |
| Long-running workflow | Workflows only for durable execution use cases | Expansion |
| Cache | KV for non-sensitive derived hints only | Optional |
| PDF reports | Print CSS first; evaluate Cloudflare Browser Rendering for server PDFs | Expansion |
| MCP | Worker with authenticated Streamable HTTP, local stdio CLI bridge | Early read-only then write |
| AI | Workers AI/AI Gateway if chosen; deterministic metrics remain independent | Optional |
| Security and network | DNS, TLS, WAF, rate limiting, Turnstile where useful | Foundation |
| Observability | Workers logs/traces and usage dashboard; redacted events | Foundation |
| Deployment | Wrangler + Cloudflare Vite plugin + GitHub Actions | Foundation |

## Route and binding plan (proposed)

Illustrative hosts: app.<domain> for authenticated workspace and API, progress.<domain> for client landing pages, mcp.<domain> for authenticated agents if separate host needed. Start with fewer deployments where boundaries allow. Enforce authorization on all routes including API, files, public snapshot and MCP; host separation does not replace authorization. Static app shell contains no private data. SPA fallback never intercepts /api/*, /mcp, or protected file responses; public page must receive correct privacy/cache headers and invalid token status from Worker. Do not expose a public R2 bucket for internal files.

Candidate bindings: DB (D1), FILES (R2), ASSETS (static), JOBS (Queues), optional REALTIME (Durable Object), CACHE (KV), AI (Workers AI). Names are proposed, not configured. Generate typed env from actual Wrangler configuration; pin compatibility date and dependency versions. Secrets stored via Cloudflare secret mechanisms, not plaintext config. Separate dev/staging/production Worker, database, bucket, queue, token audiences and domains; previews use synthetic data and isolated bindings.

## D1 design and limits

D1 is a good initial fit for a small private team; SQLite semantics differ from PostgreSQL. Current official limits list 500 MB per database on Free, 10 GB on Paid, with sequential per-database query processing. Do not promise unlimited writes or capacity. Files belong in R2, not database blobs. Index scoped list filters, due dates, foreign keys and event dedup keys. Bound query size, page size and parameter count. Use stable text IDs, explicit constraints, UTC timestamps, integer minor-unit amounts, normalized status, currency and version columns.

Use prepared queries and atomic D1 batch for related SQL writes. Test rollback on failed statement, conditional optimistic writes and side-effect suppression when version/scope fails. For financial corrections, use append-only correction or reversal entries with approval; never split ledger/invariant-related writes across independent systems. No arbitrary long-running transaction API assumption. For outbox, commit durable event record with domain write, dispatch asynchronously, deduplicate consumers, preserve retry/dead-letter state. Queue delivery is not the source of truth. If using D1 read replication, verify session/bookmark consistency and primary reads for authorization, revocation and immediate write confirmation; never trust stale replicas for access decisions. Do not prematurely shard core project/finance relationships. Measure storage, rows read/written, query latency, concurrency and usage. Plan a Cloudflare-compatible archival or partition strategy before approaching capacity; any architecture change requires ADR and data integrity validation.

## Security and resilience

R2 private objects use authorized Worker reads or narrowly scoped, short-lived signed links with documented revocation limitations. Client published assets never inherit private access. Store hashed share tokens in D1; revoke on authoritative read, not KV. Cache immutable public build assets, never private API, unlisted snapshots or token-sensitive files. If using Access, isolate internal access policy from no-login client links and confirm API/CLI/MCP authentication works. Application RBAC still mandatory. Remote MCP follows Cloudflare OAuth resource-server guidance, not unauthenticated sample. Do not share admin tokens between agents.

D1 Time Travel is plan-dependent (official limits: 7 days Free, 30 days Paid at review); it does not restore R2 objects or all application services. Define RPO/RTO, periodic exports and protected retention; verify restore into isolated environment and reconcile attachment references, schema, events and snapshots. Monitor Worker errors, CPU, D1 latency/usage, queue backlog, failed jobs, R2 storage and authorization failures; omit secrets and raw business records from logs. Establish plan and cost budget after representative usage tests; no free-tier guarantee.

## Batch 00 platform spike (release gate)

1. Inspect repo, pin toolchain, configure local Worker/Vite and isolated D1/R2 bindings.
2. Verify React route fallback, API routing, private/public path isolation and preview.
3. Verify auth adapter, sessions, invite-only access, scope checks and token revocation on actual Worker runtime.
4. Migrate D1 schema with Drizzle, test atomic batch rollback, concurrent update conflicts and money invariants.
5. Test R2 authorization and asset lifecycle; stage backup/restore exercise.
6. Exercise MCP local and remote auth, tool scopes and API consistency; test specific client versions.
7. CI lint/type/build/tests and deploy to staging only when authorized; confirm production release/rollback procedure and costs.
8. Record actual evidence and ADR. No deployment or PASS claim from this document alone.

## Official references

- [React + Vite on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/)
- [Static assets](https://developers.cloudflare.com/workers/static-assets/)
- [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- [D1 Worker API](https://developers.cloudflare.com/d1/worker-api/)
- [R2](https://developers.cloudflare.com/r2/)
- [Queues](https://developers.cloudflare.com/queues/)
- [Durable Objects](https://developers.cloudflare.com/durable-objects/)
- [Remote MCP server](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/)
- [Workers Observability](https://developers.cloudflare.com/workers/observability/)

React/Vite, D1 limits and remote MCP approach reviewed 2026-12-15; other references are implementation reading targets. Verify current plans, runtime and SDK versions during spike.
