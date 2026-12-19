# 10 — Cloudflare Platform Architecture

[Back to index](../PRD.md)

## Decision and boundaries

Cloudflare is the hosting/infrastructure boundary for DotTeam. This is an explicit product constraint, not a claim that resources are provisioned. Use GitHub for source/CI and local terminals for CLI/agent development. External identity/email/AI services are optional integrations only after an explicit decision; they are never an undocumented dependency or the source of core business state. The only currently accepted external integration under [DEC-002](../../DECISIONS.md) is the Wise Rates API for daily FX rate locking ([DEC-014](../../DECISIONS.md); Bearer token stored solely as a Cloudflare Worker secret, fetched rate, timestamp, provider/source identifier, and source→target currency pair persisted per entry so provider outages or changes never rewrite history). Default to one Worker with static assets/API, one D1 database and private R2 per environment. Do not introduce every Cloudflare service on day one.

| Capability | Default | Phase |
|---|---|---|
| UI + API | Workers static assets, React/Vite, Hono | Foundation |
| Relational source of truth | D1 SQLite, Drizzle D1 adapter | Foundation |
| File and attachment storage | Private R2 | First delivery slice |
| Authentication | Invite-only application identity, validate a supported Better Auth D1 path and selected plugins | Foundation |
| Internal perimeter | Access optional; never blanket protect client public route | After auth spike |
| Notifications/jobs | In-app inbox + D1 outbox; bounded Cron dispatcher, add Queues for asynchronous delivery/retry needs | Foundation / as needed |
| Transactional email | Cloudflare Email Service candidate; verify Sending Beta availability, sender and recipient policy | Auth/notification spike |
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

Illustrative hosts: `app.example.com` for authenticated workspace and API, `progress.example.com` for client landing pages, `mcp.example.com` for authenticated agents if a separate host is needed. Start with fewer deployments where boundaries allow. Enforce authorization on all routes including API, files, public snapshot and MCP; host separation does not replace authorization. Static app shell contains no private data. Route `/api/*` (including auth), `/mcp` and `/mcp/*`, `/.well-known/*` (OAuth protected-resource and authorization-server metadata), protected file routes and client publication routes through Worker code before asset fallback, including direct browser navigations. Otherwise SPA fallback can answer an OAuth discovery request with `index.html` and status 200. Static app responses need their own CSP and frame protections (Worker-first or a `_headers` file), because asset hits skip Worker middleware. Configure and test Worker-first routing rather than assuming SPA defaults execute middleware. Cloudflare documents selective `run_worker_first` routing in its [asset binding configuration](https://developers.cloudflare.com/workers/static-assets/binding/).

Public page responses need correct privacy/cache headers and neutral invalid-token behavior from the Worker. The same policy applies on alternate domains, previews and workers.dev URLs. Do not expose a public R2 bucket for internal files. Cache only immutable app assets; the service worker does not persist business/API/snapshot data in the initial PWA. Validate any future offline feature as a separate security decision.

Candidate bindings: DB (D1), FILES (R2), ASSETS (static); JOBS (Queues), EMAIL (Email Sending), REALTIME (Durable Object), CACHE (KV), AI (Workers AI) only when adopted. Names are proposed, not configured. Generate typed env from actual deployment configuration; pin compatibility date, supported deployment CLI and dependency versions. Wrangler remains the candidate CLI; validate current Cloudflare tooling with the chosen Vite/runtime versions. Secrets use Cloudflare secret mechanisms, not plaintext config. Separate dev/staging/production Worker, database, bucket, queue, token audiences and domains; previews use synthetic data and isolated bindings. Do not provision production resources from an untrusted preview workflow.

## Identity and communication dependencies

Better Auth is a library candidate hosted inside the Worker, not a required external auth SaaS. Its [Cloudflare guide](https://better-auth.com/docs/guides/cloudflare) documents Worker compatibility, client IP handling and the incompatibility of KV with its secondary-storage contract; its [D1 support announcement](https://better-auth.com/blog/1-5) documents a native D1 path. Choose one supported auth database/migration integration after the spike; the proposed default is the Drizzle adapter so `apps/web/drizzle/` remains the single migration source. Pin a version at or above the security floor maintained in the owned `better-auth-security` skill, create the auth instance per request from the Worker environment, measure password-hash CPU time against the Workers CPU limit of the chosen plan, and choose rate-limit storage explicitly (D1, a Workers rate-limiting binding or a Durable Object) because per-isolate memory does not hold across requests. Do not assume every plugin works with D1 or enable an interactive-transaction option without support. Keep membership, permission revocation and session validation authoritative; cookie caching must not preserve removed access. An external Redis service is not the default workaround.

Verify session secrets, secure cookies, trusted origins, CSRF, identity verification, recovery, invite-only activation, MFA/step-up requirements and Cloudflare request-header trust using the actual pinned versions. A selected login/recovery method is a release dependency, not an unimplemented placeholder. Access may add an internal perimeter; it neither replaces app RBAC nor imposes login on the client landing page. Validate CLI/MCP OAuth/audiences and alternate hosts as part of the same design.

The [Cloudflare Email Service documentation](https://developers.cloudflare.com/email-service/) reviewed on 2026-12-15 describes Email Sending Beta for outbound transactional messages and Email Routing for incoming processing/forwarding. Free-plan sending is limited to verified destination addresses; sending to other recipients requires Workers Paid. Confirm actual account availability, limits, sender-domain setup, SPF/DKIM/DMARC, bounce/suppression handling and costs before choosing it for invitations or recovery. Email Routing alone is not a general invitation-delivery contract.

In-app notifications are durable and available independently of email. An owner may distribute an authorized invitation through an approved channel while email is unavailable, but identity verification and recovery requirements remain mandatory. Do not silently substitute an external email provider. Outbox/delivery receipts distinguish queued, accepted, failed and confirmed states where available; no claim of exactly-once email or guaranteed inbox delivery. Incoming email-to-task, SMS, WhatsApp and browser push remain optional integrations, not foundation dependencies.

## D1 design and limits

D1 is the proposed initial relational store for this private team; suitability must be measured against the representative dataset in [12 Acceptance](12-acceptance-and-traceability.md). SQLite semantics differ from PostgreSQL. [Official limits](https://developers.cloudflare.com/d1/platform/limits/) reviewed on 2026-12-15 list 500 MB per database on Free, 10 GB on Paid, a 100-bound-parameter query limit and sequential processing per database; statement length and columns per table are capped as well, so check that page before designing wide tables or bulk statements. Do not promise unlimited writes, large imports in one statement or specific throughput without measurement. Files belong in R2, not database blobs. Index scoped list filters, due dates, foreign keys and event dedup keys. Bound query/page size and chunk migrations/imports safely. Use stable text IDs, scoped constraints, UTC instants plus explicit date-only fields, integer minor-unit amounts, normalized status, currency and version columns.

Use prepared queries and D1 `batch()` for related SQL writes. The [D1 API](https://developers.cloudflare.com/d1/worker-api/d1-database/) executes a batch in one SQLite transaction and rolls it back when a statement fails; it does not turn a successful zero-row conditional update into an error. Guard version, scope and state inside the mutation, and ensure every audit/outbox/receipt insertion depends on its actual success. Candidate pattern to prove in Batch 00a: the conditional `UPDATE` stamps a unique per-request `last_mutation_id`, and each dependent `INSERT … SELECT` requires a row carrying that id. Checking only `version = expected + 1` is unsafe because a concurrent writer can reach the same version, and SQLite `changes()` reflects only the most recent statement. Batch 00 must prove this under concurrent edits and revoked access. SQL transaction-control statements and PostgreSQL-style interactive transactions are not an implementation option here. For financial corrections, use approved append-only correction/reversal records and commit dependent financial entries together.

Client timeout or abort is not proof of a failed database write. Persist an operation receipt atomically and resolve retries by a scoped idempotency key and payload digest; return the actual committed result. Reusing a key with different input is an error. Do not increment progress, create another expense or publish another snapshot merely because the caller retried.

Commit the outbox with the mutation, then dispatch asynchronously. A bounded Cron dispatcher may suffice initially; Queues consumers still need deduplication, retries, terminal failure visibility and an outbox reconciliation job. [Queues documents at-least-once delivery](https://developers.cloudflare.com/queues/reference/delivery-guarantees/), so duplicate side effects are an application concern. Delayed work rechecks actor/resource/recipient access, and source versions prevent obsolete events overwriting current state. Queue delivery is not the source of truth.

Start with primary database reads. If adopting [read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/), use Sessions/bookmarks for sequential consistency and verify immediate read-after-write behavior. New authorization/revocation decisions require a primary read or a fresh `first-primary` session; an old bookmark is not proof of current permission. Do not cache revoked-token decisions in KV or reuse an unconstrained replica result to authorize files. Avoid premature sharding of core project/finance relationships. Measure storage, rows read/written, query latency, concurrency and usage; design Cloudflare-compatible archival/partitioning before capacity and record the integrity tradeoffs in an ADR.

## Security and resilience

R2 private objects default to authorized Worker reads. Worker-proxied uploads stream to R2 with a byte cap, a first-chunk signature check and a streamed hash instead of buffering the body, staying within Worker memory and request-size limits; larger files need multipart upload with an abort-incomplete lifecycle rule. A signed link, if adopted, must be narrowly scoped and short-lived; it can remain valid until expiry and cannot meet an immediate next-request revocation promise. Client published assets never inherit private access. Use the recoverable upload/attachment protocol and immutable revision pinning in [06 Architecture](06-architecture-data.md); D1 and R2 are not one atomic transaction. Store hashed share tokens in D1 and authorize every snapshot/asset request from current state, not KV. Removing a link cannot recall an already downloaded PDF or screenshot.

If using Access, isolate internal access policy from no-login client links and confirm API/CLI/MCP authentication works. Application RBAC remains mandatory. Remote MCP follows Cloudflare OAuth resource-server guidance rather than an unauthenticated sample. Do not share admin tokens between agents. Every environment needs an explicit fallback/error path when D1 or R2 is unavailable; a private endpoint must not return a stale cached response just to appear healthy.

## Recovery and releases

[D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) provides plan-dependent database history (7 days Free, 30 days Paid at review); it does not restore R2 objects, Worker code, secrets, queue state or external side effects. Record RPO/RTO, export cadence and retention in the acceptance/operational decision log. Per [DEC-017](../../DECISIONS.md), the accepted backup policy keeps a weekly encrypted export of D1 plus a checksum manifest of referenced immutable R2 object revisions in a separate private R2 backup bucket with separate access (12 weekly backups retained, coordinated backup RPO up to 7 days, target `RTO <= 4 hours`), alongside D1 Time Travel (7 days Free, 30 days on Workers Paid), rehearsed in `TASK-015`. Primary R2 MUST retain every referenced immutable object revision for at least the 12-week backup window so manifests resolve (manifest-only backups do not protect against primary bucket/account deletion; confirm whether separate R2 object copies are also required during `TASK-015`). Use immutable object revisions and align purge timing with the longest supported restore window. R2 [bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/) may protect a backup prefix from overwrite/delete for a defined period; assess deletion/retention implications before enabling them. Storage durability alone is not a tested backup strategy.

Required recovery rehearsal:

1. Record source/schema version, backup time, manifest/checksums and the actual recovery target. Exercise Time Travel on a disposable test database using that database's own history; separately test export/import into an isolated database rather than assuming arbitrary bookmarks can clone production.
2. Pause writes, dispatchers, consumers, outbound notifications and client publication while performing a real recovery. Preserve current delivery/credential evidence before replacing state.
3. Restore compatible DB/code and referenced R2 revisions; reconcile missing/orphan objects, scopes, totals, progress baselines and snapshot hashes.
4. Reconcile revoked members/credentials/share links and already-performed deliveries. If post-backup security history is uncertain, revoke restored sessions/agent credentials/share links and require deliberate reissue. Never replay old email/webhook/payment-like effects automatically because restored outbox rows look pending.
5. Reopen service only after scoped reads/writes, assets, revocation and financial invariants pass; measure recovery loss/time and retain evidence. Respect the approved incident/deployment authority.

Production deployment uses reviewed migrations and isolated staging evidence for the exact commit. Prefer expand/contract changes so the prior Worker can run during rollout. A Worker rollback does not undo D1 schema/data changes. Record the compatible code/schema pair, recovery path, owner and actual deployed version; do not run schema migrations implicitly on normal HTTP requests. Keep secrets out of public CI logs and untrusted pull-request jobs.

## Observability and operating budget

Monitor request latency/error rate, Worker CPU, D1 query latency/rows/storage, outbox age, queue backlog, retry/dead-letter counts, R2 missing-object/usage events, notification failures and abnormal authorization failures. Use request/mutation IDs for diagnosis, never raw tokens or full financial/private content. Health reports distinguish an unavailable optional AI/email adapter from unavailable core writes. Alerting and retention must be configured and tested, not assumed from dashboard availability.

Build the monthly cost estimate from measured requests/CPU, D1 rows and index writes/storage, R2 operations/storage, queues, email, PDF rendering, observability and optional AI/Access usage. Verify current account plan/prices before enabling each paid component; no free-tier or fixed-price guarantee. Per [DEC-012](../../DECISIONS.md), the target plan is Cloudflare Workers Paid (`USD 5/month` base plus pay-as-you-go usage beyond included quotas; confirm active status in the dashboard Billing page before Batch 00b) with no separate hard spend ceiling, so app-level quotas and owner-configured usage alerts are mandatory. Set app-level limits for uploads, bulk exports, PDF generation, automation frequency and AI spending with visible usage and owner-configured alerts. App quotas do not imply a Cloudflare-wide billing hard cap. Hitting an optional AI budget must preserve normal project/task/finance access and deterministic summaries. Any capacity extension must preserve the same Cloudflare boundary unless the user explicitly changes it.

## Batch 00 platform spike (release gate)

1. Inspect repo; pin toolchain, compatibility date and supported deployment CLI; configure local Worker/Vite and isolated D1/R2 bindings.
2. Verify React route fallback, direct navigation to API/files/client routes, host/preview isolation and PWA caching.
3. Verify selected auth adapter/plugins, invitations/verification/recovery, sessions, scope checks and next-request token revocation on actual Workers. Confirm email service availability or a complete verified alternative flow.
4. Migrate D1 schema; prove atomic rollback, zero-row side-effect suppression, scoped constraints, concurrent updates, timeout retry and money invariants.
5. Test R2 authorization, rejected/interrupted uploads, revision pinning and archive/delete; rehearse D1/R2 recovery and credential/event reconciliation.
6. Exercise MCP local/remote auth, audiences, tool scopes and API consistency with specific client versions. Test delayed jobs after membership removal.
7. Run relevant CI/build/security checks; deploy to staging through the authorized process; measure representative capacity/cost and record production release/rollback ownership.
8. Record actual evidence and ADR, resolve blocking identity/recovery dependencies and link [12 Acceptance](12-acceptance-and-traceability.md). No deployment or PASS claim follows from this document alone.

The foundation spike uses minimal synthetic records and contract probes: it proves transaction, permission, routing, identity and recovery mechanics. It does not require building later finance screens, complete workflow execution, every MCP client or the full client portal in Batch 00. Apply the same invariants to each real module when its delivery batch enables it; record unimplemented scenarios as deferred rather than passing them with mock data.

## Official references

- [React + Vite on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/)
- [Static assets](https://developers.cloudflare.com/workers/static-assets/)
- [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- [D1 Worker API](https://developers.cloudflare.com/d1/worker-api/)
- [D1 atomic batch and sessions](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [D1 read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/)
- [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
- [R2](https://developers.cloudflare.com/r2/)
- [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
- [Queues](https://developers.cloudflare.com/queues/)
- [Queue delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)
- [Cloudflare Email Service](https://developers.cloudflare.com/email-service/)
- [Better Auth Cloudflare guide](https://better-auth.com/docs/guides/cloudflare)
- [Durable Objects](https://developers.cloudflare.com/durable-objects/)
- [Remote MCP server](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/)
- [Workers Observability](https://developers.cloudflare.com/workers/observability/)

D1 limits/batch/replication/Time Travel, static asset routing, R2 bucket locks, queue delivery, Email Service and Better Auth Cloudflare/D1 guidance were checked against primary documentation on 2026-12-15. React/Vite and remote MCP approach were reviewed in the prior documentation pass; general product links remain implementation reading targets. These sources establish documented provider behavior, not a successful DotTeam deployment, chosen plan or library compatibility result. Recheck current plans, runtime and SDK versions during the spike.
