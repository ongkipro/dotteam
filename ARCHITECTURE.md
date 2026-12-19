# Architecture — dotteam

Updated: 2026-12-19
Expected stack: React + Vite UI, Hono on Cloudflare Workers, D1 + Drizzle, private R2 (DEC-003, Proposed; clean `apps/web` + `packages/*` monorepo boundary in DEC-010, Accepted; toolchain pins in DEC-011, Accepted after TASK-019; local foundation standards in DEC-029, Accepted; 100% local-first development through `Batches 01–08` with hosted deployment deferred to the final phase in DEC-030, Accepted)

This file records the system **as built**. The proposed design lives in
[`docs/spec/06-architecture-data.md`](docs/spec/06-architecture-data.md) and
[`docs/spec/10-cloudflare-platform.md`](docs/spec/10-cloudflare-platform.md).
When the code and those documents differ, this file describes the code and the
spec is reconciled or superseded through `DECISIONS.md`.

## Selected capabilities

| Capability | Decision | Proven operational |
|---|---|---|
| Hosting | Cloudflare only (DEC-002, Accepted) | No |
| Database | D1 + Drizzle (DEC-003, Proposed) | No |
| Authentication | Invite-only Better Auth on D1 (DEC-004, Proposed) | No |
| File storage | Private R2 (DEC-003, Proposed) | No |
| Deployment target | Cloudflare Workers via Wrangler (DEC-003, Proposed) | No (local `workerd` only, DEC-030) |
| Workspace toolchain | `apps/web` + `packages/shared` monorepo with exact pins (DEC-010, DEC-011, Accepted) | Local only: `project-check --full .` VERIFIED in TASK-019 |

## Current system

Local workspace scaffold (`TASK-019`, `DEC-010`/`DEC-011`), no product features:

- **Repository root**: governance contracts (`AGENTS.md`, `PRD.md`, `TASKS.md`, `STATUS.md`, `DECISIONS.md`, `RELEASE.md`, `OBSERVABILITY.md`, `BUILD-LOG.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `README.md`), `.delivery/` ledger evidence, and thin workspace manifests (`package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`) that forward scripts to `apps/web`.
- **`apps/web/` Worker**: `worker/index.ts` is a Hono app with a default export only. Worker-first route classes (`TASK-004`): `/api/*`, `/mcp/*`, `/.well-known/*` and `/files/*` send `Cache-Control: private, no-store`, a deny-all CSP, `nosniff` and `X-Frame-Options: DENY`; `GET /api/health` returns `200` JSON (`{"ok":true,"service":"dotteam","runtime":"cloudflare-workers"}`) and every other path in those classes returns `404` JSON `{"ok":false,"error":"NOT_FOUND"}`; `/p/*` returns a neutral share-link denial (`404` HTML, `noindex, noarchive`, `no-referrer`); every other path falls through to the `ASSETS` binding (SPA fallback) with the static-app security headers, which `public/_headers` also applies to direct asset hits. `wrangler.jsonc` lists each route class bare and with `/*` in `run_worker_first`, `nodejs_compat`, `compatibility_date` `2026-12-01`, and synthetic local `DB` (D1, all-zero ID, `migrations_dir: "drizzle"`) and `FILES` (R2) bindings with no account ID, routes or hosted observability (`DEC-030`). No route reads `DB` or `FILES` yet.
- **`apps/web/` client**: React 19 placeholder shell (`src/app/`), a white page showing `DotTeam`; no designed components, router or UI library yet (installed by the Batch 01 anchor per `DEC-032`).
- **Tests**: Vitest project `unit` (Node) and `integration` (`workerd` through `@cloudflare/vitest-plugin`, config-defined `APP_ENV: "test"`, no `.dev.vars`) cover the health route, the unknown-`/api/*` 404 and local `DB`/`FILES` access.
- **`apps/web/` data layer**: Drizzle ORM `0.45.4` / Drizzle Kit `0.31.11` spike schema and chunked batch helper (`TASK-005`); no route uses it yet.
- **`packages/shared/`**: `@dotteam/shared`, unbuilt TypeScript with an empty `src/index.ts` barrel.
- **Specifications and design baseline**: `docs/PRD.md`, `docs/spec/01`–`12`, `docs/research/`, `docs/archive/`, `design/refs/` (A1a references and `contrast-check.py`) and `scripts/check-md-links.py`.

No authentication, domain tables, R2 upload flow, CLI/MCP adapter, CI workflow or hosted Cloudflare deployment exists yet. `packages/cli/`, `.github/workflows/` and `docs/adr/` are created by their owning tasks (`DEC-010`).

## Boundaries

Planned trust boundaries, to be recorded here as each one is implemented:

1. Browser (internal workspace) → Worker API: authenticated session, D1 membership check per request.
2. CLI and MCP clients → Worker API: scoped credentials, same domain services.
3. Anonymous client link holder → publication service: allowlisted snapshot only.
4. Worker → D1 and R2: bindings per environment; no public bucket.
5. GitHub → webhook endpoint: signature-verified provider events.

## Threats and controls

Only the routing and response-header boundary exists (`TASK-004`); no component handles
authentication, data, uploads, webhooks or share links yet. The planned controls are specified in
[`docs/spec/08-security-quality.md`](docs/spec/08-security-quality.md); add a
row here in the same change that implements each boundary (first expected in
TASK-004, TASK-006, TASK-007 and TASK-009).

| Boundary or component | Threat (STRIDE category) | Response: mitigate / eliminate / transfer / accept | Enforced in, tested by |
|---|---|---|---|
| Worker-first routing (`TASK-004`) | Tampering/Information disclosure: `/api/*`, `/mcp`, `/.well-known/*`, `/files/*` or `/p/*` is answered by static assets or SPA `index.html` (an OAuth discovery request gets HTML with status 200), or a private response is cached | Mitigate: `run_worker_first` lists each class bare and with `/*`; JSON `404` for unknown API, MCP, `.well-known` (including `oauth-protected-resource` until `TASK-014`) and file routes; `Cache-Control: private, no-store`, `nosniff`, `X-Frame-Options: DENY` and a `default-src 'none'; frame-ancestors 'none'` CSP on every Worker-first response | `apps/web/wrangler.jsonc`, `apps/web/worker/index.ts`, `apps/web/worker/security-headers.ts`; `apps/web/tests/integration/routing.test.ts`, `health.test.ts` |
| Unlisted client publication `/p/*` (`TASK-004`) | Information disclosure/Spoofing: an unknown, revoked or expired token reveals project metadata or whether a link existed; the page is indexed, leaks a Referer, is cached or is framed | Mitigate: one fixed neutral `404` HTML body for every token (no token echo); `X-Robots-Tag: noindex, noarchive`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`, CSP `frame-ancestors 'none'`, `X-Frame-Options: DENY` | `apps/web/worker/share-link-denial.ts`, `apps/web/worker/index.ts`; `routing.test.ts` |
| Static app shell (`TASK-004`) | Tampering/Elevation: script injection or clickjacking of the SPA; asset hits skip Worker middleware | Mitigate: `public/_headers` sends CSP (`script-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `nosniff`, `strict-origin-when-cross-origin`; the Worker `ASSETS` fallback adds the same headers. Accept `style-src 'unsafe-inline'` until the inline `index.html` style is removed in the Batch 01 anchor | `apps/web/public/_headers`, `apps/web/worker/index.ts`; `routing.test.ts` (`_headers` parity, fallback headers) |
| D1 guarded mutation (`TASK-006`) | Tampering/Repudiation: lost update from concurrent writers, duplicate side effects from retried or simultaneous requests, audit/receipt/outbox rows without a state change, replay by a revoked actor | Mitigate: one D1 `batch()` per mutation; conditional `UPDATE … WHERE id = ? AND version = ? AND EXISTS (active actor)` stamps a per-request `last_mutation_id`; audit, receipt and outbox are `INSERT … SELECT … WHERE id = ? AND last_mutation_id = ?`; unique `(actor_id, idempotency_key)` aborts the whole batch; same key and SHA-256 canonical digest replays the stored receipt within 24 h after rechecking actor status, otherwise `IDEMPOTENCY_CONFLICT`; receipts purged after 30 days (`DEC-027`). Accept until Batch 01: actor-active is the only guard (no scope/membership tables yet) and duplicate-key detection matches D1's `UNIQUE constraint failed` message text | `apps/web/src/db/guarded-mutation-batch.ts`, `apps/web/src/lib/guarded-mutation.ts`; `apps/web/tests/integration/d1-mutation.test.ts` |
| Identity bootstrap and activation (`TASK-007`) | Spoofing/Elevation: a public sign-up, activation or organization route creates an account or an owner | Eliminate: `disableSignUp`, only the app-owned `dotteam-identity` plugin, no bootstrap HTTP route; the owner comes only from the local CLI or the test function, which refuses when any owner exists, is atomic and audited (a bridging `spike_actor` row keeps the spike `audit_event` foreign key until the Batch 01 anchor; `member` alone holds membership and revocation authority) | `src/lib/auth/create-auth.ts`, `bootstrap-owner.ts`; `auth-bootstrap.test.ts` |
| Session cookie `/api/auth/*` (`TASK-007`) | Information disclosure/Spoofing: session theft or cross-site sign-in | Mitigate: HttpOnly, Secure, SameSite=Lax `__Secure-` cookie when the base URL is https; origin and CSRF checks forced on; trusted origin is `BETTER_AUTH_URL` only; other hosts get 404 | `create-auth.ts`, `worker/auth.ts`; `auth-session.test.ts` |
| Sign-in responses (`TASK-007`) | Information disclosure: account enumeration | Mitigate: identical 401 `INVALID_EMAIL_OR_PASSWORD` for an unknown email and a wrong password (Better Auth hashes on the unknown-user path too). Accept that a suspended member who knows the correct password gets a distinct `FAILED_TO_CREATE_SESSION` | `auth-session.test.ts` |
| Credential endpoints (`TASK-007`) | Denial of service/Spoofing: brute force | Mitigate: D1 fixed-window limit, one atomic insert-or-update, keyed by `cf-connecting-ip` and a bounded path bucket (each mounted route keeps its own bucket; `/reset-password/<token>` becomes `/reset-password/:token`, limited to 3 per 60 s; unknown paths share one `__other__` bucket per IP); 429 with `X-Retry-After`; `X-Forwarded-For`, `X-Real-IP` and `True-Client-IP` are not trusted | `rate-limit-storage.ts`; `auth-rate-limit.test.ts` |
| Protected `/api/v1/*` and session-authenticated `/api/auth/*` (`TASK-007`) | Elevation: a suspended or removed member keeps access, mutates their account, or keeps their session alive with a valid cookie | Mitigate: before every Better Auth endpoint except sign-in, sign-out, reset-password (POST, token-authenticated, with its own target-membership check), invitation accept (token-authenticated, never reads or extends a session), ok and error (`GET /reset-password/:token` is refused with 404 before this gate; `/request-password-reset` is disabled), a check reads the signed session cookie and joins `session` to `member` in D1 (no KV, cookie cache off); an inactive or missing membership gets `403 MEMBERSHIP_INACTIVE` before Better Auth reads, refreshes or changes the session, so `expires_at` is never extended for an inactive member; `/api/v1/*` re-reads `member.status`, answers 401/403, serves only the `BETTER_AUTH_URL` origin (other hosts get 404), and fails closed with 503 when D1 is unavailable; inactive members cannot create sessions | `src/lib/auth/create-auth.ts`, `membership.ts`, `worker/auth.ts`; `auth-session.test.ts`, `invite-lifecycle.test.ts` |
| Invitations (`TASK-008`) | Elevation/Spoofing: role escalation through accept, non-owner inviting, invite hijack or replay | Mitigate: owner-only create/revoke with the membership re-read from D1; owner role blocked in code and by CHECK; 256-bit token stored as SHA-256 and carried in the URL fragment; single-use guarded batch; 7-day expiry; role taken from the stored row; one neutral `400 INVALID_INVITATION`; a suspended inviter voids pending invitations; origin check and 5/60 s limit on accept | `src/lib/auth/identity-plugin.ts`, `invitation.ts`; `invite-lifecycle.test.ts` |
| Recovery (`TASK-008`) | Spoofing/Information disclosure/Elevation: reset-link theft, enumeration, owner takeover, a suspended or removed member redeeming an earlier link | Mitigate: self-service request disabled (404 for every email); `GET /reset-password/:token` refused with 404 (no validity oracle, no token in a query string); owner-only issue, self-issue refused, inactive targets refused; hashed 60-min single-use token in the URL fragment; redemption re-reads the target `member.status` and answers a not-active target with Better Auth's neutral `400 INVALID_TOKEN` before hashing or any write (token not consumed, no audit row); Origin/Fetch-Metadata check (`formCsrfMiddleware`) on redemption with or without a cookie; sessions ended on reset; issue and use audited; reset limited to 3/60 s. Accept: the use audit is written after Better Auth commits the password change, and a suspension landing between the membership re-check and the password write is not caught | `create-auth.ts`, `identity-plugin.ts`, `recovery.ts`; `invite-recovery.test.ts` |
| Break-glass (`TASK-008`) | Elevation: lost owner access | Accept: local CLI only, reasoned and audited, ends owner sessions, no HTTP route; not time-bounded | `bootstrap-owner.ts`; `invite-recovery.test.ts` |
| Private upload `POST /api/v1/files[/:fileId/revisions]` (`TASK-009`) | Denial of service/Tampering: oversized, lying-length, wrong-type or active-content uploads; a partial or rejected object becomes an attachment; an object key is overwritten | Mitigate: exact `Content-Length` 1 B–25 MiB checked before reserving; D1 reservation before any R2 write; streaming counter rejects past the cap or declared length; first-12-byte allowlist (PDF/PNG/JPEG/WebP) plus matching filename extension; `crypto.DigestStream` SHA-256; `FixedLengthStream` → R2 put only if the key is empty; attach only in one guarded D1 batch re-checking active membership; the validation stream holds back the newest chunk until the body has ended and passed every check, so a rejected upload never completes the `FixedLengthStream` and its put cannot commit; an object is deleted only when this request's conditional put returned it, so an object at an occupied key is never deleted; failed or interrupted reservations keep status, reason and key for the `DEC-027` 24 h cleanup; filenames reject C0/C1 control, DEL, Unicode BiDi control characters and path separators. Accept: no malware scanning; no idempotency key yet | `src/lib/files/*`, `src/db/file-store.ts`, `src/db/files-schema.ts`; `files-upload.test.ts` |
| Private download `/files/*` (`TASK-009`) | Information disclosure/Elevation: unauthenticated, revoked or cross-file access; raw object-key access; inline rendering of uploaded content; serving a tombstoned file | Mitigate: session plus per-request D1 `member` gate (`BETTER_AUTH_URL` origin only); D1 lookup binds revision to a live attachment (foreign revision, unknown or tombstoned → 404); an attached revision whose R2 object is missing answers `503 TEMPORARILY_UNAVAILABLE` (no object key in the response); no raw-key parameter or public bucket; stored detected content type, `Content-Disposition: attachment` with ASCII + RFC 5987 filename, `private, no-store`, `nosniff`, deny-all CSP. Accept until Batch 01: workspace-wide read for active members (no project scope yet) | `worker/files.ts`, `worker/index.ts`; `files-access.test.ts` |
| Replace / tombstone (`TASK-009`) | Tampering/Repudiation: a member replaces or deletes someone else's evidence; replacement changes a pinned revision | Mitigate: uploader or `owner`/`director`/`cto` only, re-checked inside SQL; an inactive caller is refused before the file is looked up, so it cannot tell whether the file exists; replacement adds a new immutable revision with its own key (pinned revisions unchanged); delete sets `deleted_at`/`deleted_by_user_id` and keeps rows and objects for the owner-only purge. Accept until Batch 01: no `audit_event` row (spike actor bridge) | `src/db/file-store.ts`; `files-access.test.ts` |
| Cookie-authenticated writes `/api/v1/*`, `/files/*` (`TASK-009`) | Spoofing/Tampering: cross-site request forgery | Mitigate: on top of the `SameSite=Lax` session cookie, the shared `requireActiveMember` gate refuses every unsafe method (anything except GET, HEAD and OPTIONS) whose `Origin` is missing, `null` or not exactly the `BETTER_AUTH_URL` origin with `403 FORBIDDEN` (`ORIGIN_MISMATCH`) before the session is read or refreshed and before any D1 reservation or R2 write. Batch 05 CLI/MCP bearer tokens need a separate token path | `worker/auth.ts`; `files-access.test.ts` |

## Data

Spike schema (`TASK-005`) plus identity tables (`TASK-007`): `apps/web/src/db/schema.ts` defines `spike_actor`, `spike_task` (`version`, `last_mutation_id`), `mutation_receipt`, `audit_event` and `outbox_event`, generated into the single migration source `apps/web/drizzle/` (`0000_spike_schema.sql`). Every text timestamp defaults to `strftime('%Y-%m-%dT%H:%M:%SZ', 'now')` and carries a round-trip `CHECK (col IS strftime('%Y-%m-%dT%H:%M:%SZ', col))` (`DEC-029`; D1 rejects `GLOB`/`LIKE` patterns over 50 bytes, so a pattern check is not used). `batchInChunks` (`src/db/chunked-batch.ts`) splits multi-row writes so no statement exceeds D1's 100 bound parameters and runs all chunks in one atomic `batch()`. `TASK-007` adds `src/db/auth-schema.ts` and `0001_auth_identity.sql` (`user`, `session`, `account`, `verification`, app-owned `member` and `auth_rate_limit`) with the same `DEC-029` text timestamps and checks. `TASK-008` adds `invitation` (`0002`) and `TASK-009` adds `upload_reservation`, `file_object` and `file_revision` (`0003`) with private R2 objects under immutable per-revision keys. `TASK-006` adds the guarded-mutation batch (`src/db/guarded-mutation-batch.ts`) and orchestration (`src/lib/guarded-mutation.ts`); a concurrent identical request returns the winner's stored receipt. No hosted store exists; synthetic local `DB`/`FILES` bindings come from `apps/web/wrangler.jsonc`.
Planned invariants (scoped constraints, whole-rupiah `amount_idr` per `DEC-032`, versioned
mutations, append-only audit and publications) are in `docs/spec/06` §Logical
data model.

## Decisions

Accepted pre-development product, UI benchmark, security, retention,
business-logic, local `~/dotfiles` `25a9c2e` foundation (`DEC-029`), and 100%
local-first delivery sequencing (`DEC-030` — running `Batch 00a` through
`Batches 01–08` on local Vite + local `workerd` D1/R2 while deferring all
hosted Cloudflare provisioning, `--location apac`, hosted `observability`
logs+traces export, `TASK-013`–`015`, Billing confirmation, and `PRIVATE` switch
to the Final Post-Development Deployment Phase) decisions (`DEC-001`–`DEC-032`, including the `DEC-031` autonomous local execution protocol and `DEC-032` technical defaults)
are indexed in `DECISIONS.md` and reconciled across the PRD, spec pack, and
module references. ADRs will live in `docs/adr/`;
`ADR-0001` is reserved for the local `Batch 00a` runtime result (`TASK-012`),
and no ADR file exists yet.

## Verification

Governance and documentation checks: `codemap --root . --check`, `python3 -B scripts/check-md-links.py`, `python3 -B -O scripts/check-md-links.py --self-test`, `python3 -B design/refs/contrast-check.py --self-test`, `ai-memory-check .`, `ai-policy-lint --task-contracts TASKS.md docs/archive/*.md`, and `delivery-ledger --repo . verify`. Workspace gate since `TASK-019`: `heavy-run --lock dotteam-env -- project-check --full .` (typecheck, lint, `unit` + `integration` tests, build).
