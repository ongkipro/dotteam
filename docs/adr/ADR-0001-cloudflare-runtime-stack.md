# ADR-0001: Cloudflare-native runtime stack proven by the local Batch 00a spike

- **Status:** Accepted
- **Date:** 2026-12-20
- **Author:** `worker` child (`cc/claude-opus-5-5`) for the `p1` orchestrator (`TASK-012`)
- **Deciders:** Owner, through the standing acceptance in [`DEC-031`](../../DECISIONS.md) (5); `p1`
- **Supersedes:** `DEC-003` and `DEC-004` (both `Proposed` in [`DECISIONS.md`](../../DECISIONS.md); this repository had no earlier ADR)
- **Consulted / Informed:** R3 reviewer `antigravity/gemini-4-neon` (`high`) reviewed every `Batch 00a` implementation task; owner informed through `STATUS.md`

## 1. Context

`DEC-003` proposed the runtime stack and `DEC-004` proposed the identity design. Both stayed `Proposed` until a
`Batch 00a` spike proved them on the Cloudflare runtime. Under [`DEC-030`](../../DECISIONS.md) that spike runs only
on the local `workerd` runtime (Vite + `@cloudflare/vite-plugin`, Vitest + `@cloudflare/vitest-plugin`, local SQLite
D1 and the local R2 simulator), with zero Cloudflare login, remote bindings or `wrangler deploy`. Local `Batches 01–08`
build on this stack, so it must be decided now; hosted proof waits for the Final Post-Development Deployment Phase.

- **Constrained today:** all hosted components run on Cloudflare with no external database or VPS
  ([`DEC-002`](../../DECISIONS.md)); D1 offers no interactive transactions, a 100-bound-parameter limit per query and
  sequential processing per database; D1 and R2 do not commit together; the repository is public, so only synthetic
  identifiers are allowed ([`DEC-006`](../../DECISIONS.md)).
- **Decision drivers:**
  1. `DEC-002`: Cloudflare-only hosting, no external database.
  2. One business engine and one authorization check for Web, CLI and MCP ([`DEC-001`](../../DECISIONS.md),
     `docs/PRD.md`).
  3. Next-request revocation from authoritative D1 state, with no KV cache ([`DEC-027`](../../DECISIONS.md) (3)).
  4. Atomic guarded mutations with audit, receipt and outbox rows that exist only when the state change happened.
  5. Uniform `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` text timestamps and the `/api/auth/*` handler rule
     ([`DEC-029`](../../DECISIONS.md)).
  6. 100 % local development and tests that run in `workerd`, not only in Node ([`DEC-030`](../../DECISIONS.md)).
  7. Private file evidence that never leaks through public objects or caches.
  8. Small-team workload envelope: the `docs/spec/12` validation target is 20 active internal sessions plus 10
     simultaneous client-page readers (test assumptions, not the real team size). This envelope is why sequential
     writes per D1 database are accepted; it is measured locally with synthetic volume at the end of `Batch 03` and
     `Batch 08` ([`DEC-032`](../../DECISIONS.md) (8)) and hosted in `Batch 09`.
  9. Plan and CPU ceiling: the Workers Paid plan is the accepted hosting plan, with application-level quotas instead of
     a hard spend cap ([`DEC-012`](../../DECISIONS.md)), so per-request CPU above the Workers Free 10 ms limit is
     acceptable.
  10. Invite-only, email-free access: public sign-up disabled, owner-issued invitations and recovery URLs handed over
      manually, and a local audited break-glass command, with no email provider required
      ([`DEC-004`](../../DECISIONS.md), [`DEC-032`](../../DECISIONS.md) (2)).
  11. Client UI reference alignment: the accepted client stack is file-based TanStack Router, TanStack Query and
      Tailwind v4 on Vite, ported from `volum-admin` patterns ([`DEC-029`](../../DECISIONS.md) (1),
      [`DEC-032`](../../DECISIONS.md) (5)).
- **Non-goals:** hosted staging, production, region placement and telemetry; remote MCP; email delivery; MFA and
  passkeys; Durable Objects, Queues and KV; the Batch 01 client UI library set (decided in
  [`DEC-032`](../../DECISIONS.md) (5)); business domain tables beyond the spike.

## 2. Considered Options

- **Option A — Cloudflare-native single Worker:** React + TypeScript + Vite client built with
  `@cloudflare/vite-plugin`; one Hono Worker that serves static assets and runs private routes first; D1 through
  Drizzle with one migration source; Better Auth inside the Worker on D1; private R2 behind Worker routes.
  Good, because every component is a Cloudflare product (driver 1), the same Worker code runs in local `workerd` tests
  (driver 6), and D1 batches give atomic multi-statement writes (driver 4). Bad, because D1 limits (no interactive
  transactions, 100 bound parameters, sequential writes per database) shape every mutation, and D1 and R2 need an
  application-level consistency protocol.
- **Option B — Workers + external PostgreSQL through Hyperdrive:** the `~/dotfiles` default data stack (PostgreSQL +
  Drizzle), reached from the Worker through Hyperdrive. Good, because PostgreSQL offers interactive transactions, row
  locks and richer SQL. Bad, because the database is hosted outside Cloudflare, which `DEC-002` excludes; it adds a
  second provider, network hop and credential set. Not prototyped.
- **Option C — Next.js on Workers through OpenNext:** the `~/dotfiles` default for an integrated admin application.
  Good, because routing, server rendering and API routes come in one framework; server rendering could help the public
  no-login Client Project Journey (`UI-09`, `/p/*`) meet the `docs/spec/12` First Useful View target (summary usable
  within 3 seconds on a midrange phone and recorded mobile network). Bad, because the internal workspace is an
  authenticated single-page app, the adapter adds a translation layer between Next.js and the Workers runtime, and the
  accepted client stack is TanStack Router on Vite (driver 11). `docs/spec/06` allows Next.js only by ADR when
  requirements justify it. Not prototyped; no OpenNext bundle size or runtime measurement exists.

Identity is part of this decision because it supersedes `DEC-004`. Inside option A, three identity designs were
considered:

- **Identity A1 — Better Auth on D1 (chosen):** Better Auth inside the Worker, its Drizzle adapter on D1, app-owned
  membership, invitation and rate-limit tables. Good, because the library supplies the security mechanics the spike
  exercised: session cookies and their refresh, origin and CSRF checks, an identical response for an unknown email and
  a wrong password, and a reset flow with hashed verification storage that ends sessions on reset (`TASK-007`,
  `TASK-008`); and because [`DEC-032`](../../DECISIONS.md) (2) already accepts it. Bad, because it needed workarounds
  to meet `DEC-029` and next-request revocation: a custom text-date column type, custom D1 rate-limit storage and a
  `hooks.before` membership gate. Prototyped.
- **Identity A2 — minimal custom D1 session module:** an app-owned `session` table, Web Crypto random tokens and
  signed cookies, and scrypt through `node:crypto` under `nodejs_compat` (Web Crypto itself offers PBKDF2, not scrypt).
  Good, because DotTeam would control every table and timestamp format without adapter workarounds. Bad, because
  DotTeam would own and review the security mechanics listed under A1, and the scrypt CPU cost depends on the hash
  parameters, not the library, so it would still exceed the Workers Free limit unless the hash were weakened. It also
  contradicts the accepted `DEC-032` (2). Not prototyped.
- **Identity A3 — Cloudflare Access only:** Cloudflare Access in front of the internal routes as the only login.
  Good, because DotTeam would store no passwords. Bad, because `docs/spec/08` §Authentication states that an optional
  Access policy does not replace the D1 membership and revocation check, so the app-level check is needed anyway; the
  no-login `/p/*` journey and the CLI/MCP personal access tokens ([`DEC-032`](../../DECISIONS.md) (9)) need
  credentials Access does not issue; and Access is a hosted account setting that cannot run in local `workerd` without
  a Cloudflare login, so it could not be proven under `DEC-030`. Not prototyped.

## 3. Decision

We chose option "A — Cloudflare-native single Worker", because it is the only stack option that satisfies driver 1,
and identity "A1 — Better Auth on D1", because it is the only identity option the spike prototyped and the one
`DEC-032` (2) accepts. The local spike proved drivers 2–7 and 10 on `workerd`; drivers 9 and 11 are met by accepted
decisions; driver 8 is not yet measured (see §4).

- We rejected option "B — Workers + external PostgreSQL through Hyperdrive", because it hosts the system of record
  outside Cloudflare, contradicting `DEC-002`.
- We rejected option "C — Next.js on Workers through OpenNext", because it would add an adapter layer and diverge
  from the accepted Vite + TanStack Router client stack (driver 11). The only requirement that could favour server
  rendering is the `UI-09` First Useful View target. `Batch 00a` proves only that `/p/*` runs Worker-first and returns
  Worker-generated HTML (the neutral `404`, `TASK-004`); it does not prove that the Client Journey meets the 3-second
  target. That measurement is Deferred to `Batch 04`, when `UI-09` is built (hosted mobile-network measurement in
  `Batch 09`). If it misses the target, Hono can return server-generated HTML on the Worker-first `/p/*` route without
  Next.js; that path is not prototyped.
- We rejected identity "A2 — minimal custom D1 session module", because it moves session, CSRF, enumeration and reset
  mechanics into DotTeam-owned code without lowering the scrypt CPU cost, and contradicts the accepted `DEC-032` (2).
- We rejected identity "A3 — Cloudflare Access only", because it cannot replace the D1 membership and revocation
  check (`docs/spec/08`), does not serve the no-login `/p/*` readers or issue CLI/MCP tokens, and cannot be proven
  locally under `DEC-030`.

What the decision fixes, as built and tested in `Batch 00a`:

1. **Client:** React `19.3.1` + Vite `8.4.4` with `@vitejs/plugin-react@5.2.0` and `@cloudflare/vite-plugin@1.72.2`
   in `wrangler.jsonc` mode (`TASK-019`).
2. **Worker and routing:** Hono `5.0.3`, one Worker, default export only; `run_worker_first` lists `/api`, `/mcp`,
   `/.well-known`, `/files` and `/p`, each bare and with `/*`; Worker-first responses send
   `Cache-Control: private, no-store`, a deny-all CSP, `nosniff` and `X-Frame-Options: DENY`; `/p/*` returns one
   neutral `404` denial; all other paths fall through to the `ASSETS` SPA fallback (`TASK-004`).
3. **Data:** D1 with `drizzle-orm@0.45.4` and `drizzle-kit@0.31.11`; `apps/web/drizzle/` is the single migration
   source (`0000`–`0003`); every text timestamp column carries a round-trip `CHECK`, and every timestamp column with a
   default defaults to `strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`, while event and expiry columns such as `expires_at`,
   `accepted_at`, `revoked_at` and `deleted_at` have no default (`TASK-005`, `TASK-007`–`TASK-009`);
   `batchInChunks` keeps each statement within D1's 100 bound parameters and runs all chunks in one atomic `batch()`
   (`TASK-005`); a guarded mutation is one `batch()` whose conditional `UPDATE` stamps a per-request
   `last_mutation_id` that gates the audit, receipt and outbox `INSERT … SELECT` rows, with a unique
   `(actor_id, idempotency_key)` and a 24-hour replay window (`TASK-006`).
4. **Identity:** `better-auth@1.7.30` (exact pin) with its Drizzle adapter (provider `sqlite`), created per request
   from the Worker environment and mounted only at `/api/auth/*`; public sign-up disabled; owner bootstrap through a
   local audited CLI; app-owned `member` table re-read from D1 on every `/api/v1/*` and `/files/*` request and, through
   a `hooks.before` gate, on every session-authenticated `/api/auth/*` endpoint, with the cookie cache off
   (next-request revocation, no KV); D1 table `auth_rate_limit` through `rateLimit.customStorage` (`TASK-007`);
   app-owned single-use invitations (SHA-256-hashed 256-bit tokens, 7-day expiry, owner not invitable) and
   owner-issued hashed reset tokens (60 minutes, single-use) handed over manually (`TASK-008`). Password hashing
   uses scrypt (`N=16384`, `r=16`): 87–104 ms per hash in local `workerd`, above the Workers Free 10 ms CPU limit, so
   the Workers Paid plan ([`DEC-012`](../../DECISIONS.md)) is required.
5. **Files:** private R2 behind the Worker; uploads reserve in D1 first, stream through byte-count, magic-byte and
   `crypto.DigestStream` SHA-256 checks into `FixedLengthStream`, put only when the key is empty, then attach in one
   guarded D1 batch; downloads re-check D1 per request and send `Content-Disposition: attachment` with
   `private, no-store` (`TASK-009`).
6. **Toolchain:** `pnpm@12.21.0`, Node `>=24` (`v24.22.3` used), TypeScript `6.0.3`, `wrangler@4.173.1`,
   `vitest@5.1.2` with `@cloudflare/vitest-plugin@1.11.3`, ESLint `10.17.0` with `typescript-eslint@8.76.0`, exact pins
   per [`DEC-011`](../../DECISIONS.md); `compatibility_date` `2026-12-01` with `nodejs_compat`; read-only CI workflow
   `.github/workflows/ci.yml` (`TASK-002`).

**Check against `DEC-002` and `DEC-030` (required for acceptance under `DEC-031` (5)):** every component above is a
Cloudflare product or a library running inside the Worker, and no external database, VPS or auth service is added, so
the decision does not contradict `DEC-002`. Every result cited here comes from the local `workerd` runtime; no hosted
resource was created, no Cloudflare login happened and nothing was deployed, so it does not contradict `DEC-030`. Every
`Batch 00a` implementation task (`TASK-019`, `TASK-002`–`TASK-009`) finished `PASS` (see §6), so `DEC-031` (5) accepts
this ADR, and local `Batch 01` may start.

**Affected components:** `apps/web/` (Worker, client, `src/db`, `src/lib`, `drizzle/`, tests, `wrangler.jsonc`),
`packages/shared/` (pure domain rules, `TASK-003`), `.github/workflows/ci.yml`, and every later batch that adds routes,
tables or files.

## 4. Consequences

- **Positive:**
  - One deployable Worker owns routing, API, identity and file access, so Web, CLI and MCP can share one
    authorization path.
  - Integration tests run the real Worker code in `workerd` against local D1 and R2 without `.dev.vars`; the full
    suite passes locally (416 tests, §5).
  - Revocation reads authoritative D1 state on every protected request, with no cache to invalidate.
  - Guarded batches write audit, receipt and outbox rows only when the state change happened, including under
    concurrent and retried requests.
- **Negative:**
  - D1 shapes every write: no interactive transactions, one `batch()` per mutation, 100 bound parameters per
    statement (Drizzle binds literal defaults as parameters), sequential writes per database, and `GLOB`/`LIKE`
    patterns over 50 bytes are rejected, so timestamp format checks use a `strftime` round trip.
  - D1 and R2 are not atomic together; the upload reservation, attach and `DEC-027` 24-hour cleanup protocol is
    mandatory for every file feature. `Batch 00a` built only the reservation side: failed and interrupted reservations
    keep their status, reason and key (`TASK-009`), but no cleanup job or Cron trigger exists. The 24-hour orphan
    cleanup job is Deferred to `Batch 03`, with the first bounded Cron dispatcher and D1 outbox consumer
    (`docs/spec/12` `AC-02`). Likewise, `purgeExpiredAuthRows` (30-day session cleanup) exists and is tested, but no
    schedule calls it yet.
  - The small-team envelope (driver 8) that justifies sequential D1 writes is not yet measured.
  - scrypt sign-in costs about 100 ms CPU per hash, which rules out the Workers Free plan.
  - Better Auth's own date conversion keeps milliseconds and its database rate-limit storage keeps integer
    milliseconds; DotTeam keeps a custom text-date column type and custom D1 rate-limit storage to meet `DEC-029`.
  - The spike tables (`spike_actor`, `spike_task`) and the bridging `spike_actor` row written by bootstrap and invite
    accept stay until the Batch 01 anchor replaces them with domain tables.
  - Hosted behaviour (CPU, latency, D1 and R2 semantics on the edge) is not yet measured.
- **Neutral:**
  - The lockfile resolves two `workerd` builds: `1.20261208.1` for `wrangler` and `@cloudflare/vitest-plugin` (through
    `miniflare@5.20261208.1`) and `1.20261201.1` for `@cloudflare/vite-plugin` (through `miniflare@5.20261201.0-beta`).
  - The local R2 simulator stored an object once a `FixedLengthStream` reached its declared length even if the body
    later failed; the upload stream holds back the newest chunk until every check passes. Hosted R2 behaviour is
    unverified.
  - Deferred to the Final Post-Development Deployment Phase (`DEC-030`): hosted staging and the staging smoke script
    (`TASK-013`); remote MCP verification (`TASK-014`); hosted D1 + R2 restore rehearsal and monthly cost estimate
    (`TASK-015`); `--location apac` for D1 and R2; hosted `observability` logs and traces; hosted CPU re-measurement of
    sign-in; Cloudflare Email Service availability; Workers Paid Billing confirmation (`DEC-012`); the `PUBLIC` →
    `PRIVATE` switch (`DEC-006`). MFA and passkeys for `owner` and finance roles are deferred to `Batch 09`
    (`DEC-032` (2)).

## 5. Confirmation

- `heavy-run --lock dotteam-env -- project-check --full .` (typecheck, lint, `unit` + `integration` tests, build)
  passed in every code-changing `Batch 00a` ledger run (`TASK-019`, `TASK-003`–`TASK-009`; §6). The `TASK-002` run
  recorded `actionlint` and `codemap-check` instead.
- `heavy-run --lock dotteam-env -- pnpm test` re-run for this ADR on 2026-12-20 (WIB) against commit `65a2194`:
  25 test files, 416 tests passed.
- Area suites stay the regression guard: `pnpm test --project integration routing`, `d1-schema`, `d1-mutation`,
  `auth`, `invite`, `files`, and `pnpm test --project unit`.
- Ongoing guardrails that exist today:
  - `DEC-029` timestamps: `d1-schema.test.ts` rejects space-delimited `datetime()`, millisecond, offset and
    calendar-invalid values through the round-trip `CHECK` (on `spike_actor`), and asserts the exact table list, so a
    new migration fails the suite until the test is updated.
  - `DEC-029` `/api/auth/*`: `auth-rate-limit.test.ts` and `auth-session.test.ts` drive sign-in through the Worker
    `/api/auth/*` handler, including the D1 rate limit and origin checks.
  - Routing: `routing.test.ts` parses `run_worker_first` from `wrangler.jsonc` and fails when a private path stops
    running Worker-first or an asset path stops using the static layer.
  - `DEC-002`: `apps/web/wrangler.jsonc` declares only the `ASSETS`, `DB` (D1) and `FILES` (R2) bindings, but no test
    enforces that list.
- Missing guardrail, follow-up for the `Batch 01` anchor: a lint or static check that fails on `datetime(` in
  `apps/web/drizzle/*.sql` and app SQL, on a text timestamp column without the round-trip `CHECK`, on a direct
  `auth.api.*` call for sign-in, password reset or invitation accept (`DEC-029`), on an external database client or a
  non-Cloudflare binding (`DEC-002`), and on a KV binding used for sessions or revocation (driver 3). Until it exists,
  these rules rely on the tests above and R3 review.
- `ci-local` passed for the CI workflow at commit `8f0ec12` (act `0.2.99`). It ran after the `TASK-002` commit, so the
  evidence is a `BUILD-LOG.md` note (2026-12-19 `TASK-006` entry), not a `delivery-ledger` check.
- Revisit this ADR when a later batch contradicts a recorded spike result (`TASK-012` reopen condition) or when a
  hosted measurement in the Final Post-Development Deployment Phase differs from a local one. A changed decision is a
  new ADR that supersedes this one.

## 6. More Information

Executed local evidence (ledger runs in `.delivery/runs/`; per-task summary in
[`docs/evidence/batch-00a/summary.md`](../evidence/batch-00a/summary.md)):

| Task | Proves | Commit | Ledger run | Result |
|---|---|---|---|---|
| `TASK-019` | Workspace, Vite + Worker toolchain, `/api/health` | `0787f70` | `RUN-20261219T164426Z-98769253` | `PASS` |
| `TASK-005` | D1 schema, single migration source, `DEC-029` timestamps, 100-parameter chunking | `c81ccfd` | `RUN-20261219T171703Z-b7a1be76` | `PASS` |
| `TASK-004` | Worker-first routing and response headers | `6ac48c2` | `RUN-20261219T172243Z-dc80be9b` | `PASS` |
| `TASK-003` | Pure domain rules and synthetic fixture | `7a4fc36` | `RUN-20261219T172724Z-0afb4d10` | `PASS` |
| `TASK-002` | Read-only CI workflow; post-commit `ci-local` PASS (`BUILD-LOG.md`) | `8f0ec12` | `RUN-20261219T174104Z-efaf209f` | `PASS` |
| `TASK-006` | Guarded D1 mutation, idempotency, audit and outbox | `331a299` | `RUN-20261219T174407Z-c75e5890` | `PASS` |
| `TASK-007` | Better Auth on D1, owner bootstrap, next-request revocation, D1 rate limit, scrypt CPU | `bf7589b` | `RUN-20261219T175141Z-43a7573f` (`FAIL`, procedural) then `RUN-20261219T181941Z-52a5346a` | `PASS` |
| `TASK-008` | Invitations and owner-issued recovery | `8e48294` | `RUN-20261219T183943Z-6de9d907` | `PASS` |
| `TASK-009` | Private R2 upload lifecycle | `65a2194` | `RUN-20261219T190113Z-0409a019` | `PASS` |

Related records: `DEC-004` register row (auth measurements), `BUILD-LOG.md` (2026-12-19 entries),
[`ARCHITECTURE.md`](../../ARCHITECTURE.md), [`docs/spec/06`](../spec/06-architecture-data.md),
[`docs/spec/10`](../spec/10-cloudflare-platform.md) §Batch 00 platform spike, and
[`docs/spec/12`](../spec/12-acceptance-and-traceability.md) §Batch 00a scenario status.
