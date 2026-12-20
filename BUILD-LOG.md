# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

Older entries: [`docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`](docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md) and [`docs/archive/BUILD-LOG-2026-12-19-predev.md`](docs/archive/BUILD-LOG-2026-12-19-predev.md).

## 2026-12-19 — TASK-019 Workspace monorepo and apps/web toolchain scaffold (Wave 0.0)

- A `worker` child (Claude Opus 5.5 `high`) rebuilt the verified `85b69c4`
  root scaffold inside `apps/web/` and `packages/shared/` in worktree
  `task-019`; `p1` integrated it on `main` through
  `RUN-20261219T164426Z-98769253`.
- Root keeps only `package.json` (forwarding runner, `pnpm@12.21.0`, Node
  `>=24`), `pnpm-workspace.yaml` (`apps/*`, `packages/*`, `allowBuilds` off for
  `esbuild`/`workerd`) and `pnpm-lock.yaml`. `DEC-011` pins re-verified
  unchanged and promoted to `Accepted`.
- Worker: Hono, default export only; `/api/health` 200 JSON `no-store`; JSON
  `404` for `/api` and unknown `/api/*`; `run_worker_first: ["/api", "/api/*"]`.
  `wrangler.jsonc` is local-only (synthetic `DB`/`FILES`, no account, routes or
  hosted observability per `DEC-030`).
- Lane 1 decision (`p1`): `tsconfig.worker.json` pre-includes `src/lib/` and
  `src/db/`, `tsconfig.app.json` pre-includes `src/components/`, and
  `tsconfig.node.json` pre-includes `drizzle.config.ts`, so `TASK-003`/`005`/
  `006` and Batch 01 need no toolchain edits (evidence: typecheck passes with
  absent include targets).
- R3 review `antigravity/gemini-4-neon` `high`: first pass `REQUEST_CHANGES`
  (stale CODEMAP/AGENTS layout text, bare `/api` SPA fallthrough, missing
  `drizzle.config.ts` include) → fixed → second pass `APPROVE`; three low
  nits applied.
- Evidence: `project-check --full .` VERIFIED (typecheck, lint, `unit` 2 +
  `integration` 4 tests, build); placeholder renders at 390 and 1440 px with
  zero console errors (`docs/evidence/task-019/`).
- Gotchas: `delivery-ledger review-boundary` must follow the latest
  `check-boundary` (a later `check-boundary` invalidates it); `pnpm run preview
  -- --port N` does not change Vite's port, so run `pnpm exec vite preview
  --port N` inside `apps/web`.

## 2026-12-19 — TASK-005 D1 spike schema, migrations and parameter chunking (Wave 0.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-005`) built; `p1`
  integrated through `RUN-20261219T171703Z-b7a1be76`.
- Added exact pins `drizzle-orm@0.45.4` and `drizzle-kit@0.31.11` (stable over
  the 1.0 release candidates; Lane 1). `apps/web/drizzle.config.ts` is
  generate-only (`db:generate`), no remote driver (`DEC-030`).
- `apps/web/src/db/schema.ts`: `spike_actor`, `spike_task` (`version`,
  `last_mutation_id`), `mutation_receipt` (unique `(actor_id,
  idempotency_key)` and `mutation_id`, `payload_digest`, `result_json`, pre-built
  for `TASK-006`), `audit_event`, `outbox_event`; no Better Auth tables.
  Single migration `apps/web/drizzle/0000_spike_schema.sql`.
- `DEC-029` timestamps: every default is `strftime('%Y-%m-%dT%H:%M:%SZ',
  'now')`, every timestamp column has `CHECK (col IS strftime(..., col))`.
  Gotcha: D1 rejects `GLOB`/`LIKE` patterns longer than 50 bytes ("LIKE or GLOB
  pattern too complex"), so a pattern check is not usable.
- `batchInChunks` runs all chunks in one atomic D1 `batch()` and checks each
  statement's real bound-parameter count (Drizzle binds literal defaults as
  parameters).
- Tests: `vitest.config.ts` reads migrations with `readD1Migrations` into
  `TEST_D1_MIGRATIONS`; setup helper applies them; `db-spike-reset` clears
  tables because the plugin does not isolate storage per test.
- `p1` aggregator edits in the same run: `CODEMAP.md`, `ARCHITECTURE.md` §Data,
  and `TASKS.md` Verification commands for `TASK-004`–`009`/`014` now drop the
  `--` before the Vitest filter (pnpm 12 forwards `--`, and Vitest ignores
  everything after it), outside the static `TASK-005` Allowed Paths but inside
  the run's declared `--allow`.
- R3 review `antigravity/gemini-4-neon` `high`: `APPROVE`. Deferred low nits:
  explicit 100/101 chunk and nullable `dispatched_at` assertions; a
  `resource_version >= 1` check (revisit in `TASK-006`).

## 2026-12-19 — TASK-004 Worker-first routing and response headers (Wave 0.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-004`); integrated by `p1`
  through `RUN-20261219T172243Z-dc80be9b`.
- `run_worker_first` lists `/api`, `/mcp`, `/.well-known`, `/files`, `/p`, each
  bare and with `/*` (bare paths otherwise get SPA `index.html` with 200).
- Worker-first responses: `Cache-Control: private, no-store`, deny-all CSP,
  `nosniff`, `X-Frame-Options: DENY`; `/p/*` adds `X-Robots-Tag: noindex,
  noarchive` and `Referrer-Policy: no-referrer` and returns one neutral `404`
  HTML denial for every token. `/api/health` now sends `private, no-store`.
- Lane 1: `/.well-known/oauth-protected-resource` returns JSON `404` (RFC 9728
  "no metadata") until `TASK-014`; static app uses `strict-origin-when-cross-
  origin` because `no-referrer` makes POSTs send `Origin: null` and would break
  Better Auth's origin check; static CSP comes from `public/_headers` (asset
  hits) plus the Worker `ASSETS` fallback; `style-src 'unsafe-inline'` stays
  until the inline `index.html` style goes in the Batch 01 anchor.
- Lane 2: share denial is a minimal HTML page ("This link is unavailable"),
  status `404` not `410` so it never reveals that a link once existed.
- Gotcha: `_headers` is not applied by `vite dev` (only build/preview).
- R3 review `antigravity/gemini-4-neon` `high`: `APPROVE` after live preview
  probes. Deferred low nits: literal header assertions in `routing.test.ts`,
  and a JSONC-tolerant parse of `wrangler.jsonc` in that test.

## 2026-12-19 — TASK-003 synthetic fixture and pure domain rules (Wave 0.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-003`); integrated by `p1`
  through `RUN-20261219T172724Z-0afb4d10`. Zero new dependencies.
- `packages/shared/src/` gains dependency-free modules: `result`, `roles`,
  `time` (WIB via `Intl` plus fixed `+07:00`), `progress`, `task-status`,
  `project-lifecycle`, `health`, `triage`, `workflow`, `client-publication`,
  `assets` and `money` (`parseRupiah()` per `DEC-029`, exponents `IDR` 0 /
  `USD` 2, BigInt Wise FX, invoices and *termin*, append-only ledger, three
  financial bases per `DEC-025`). Tests: `apps/web/tests/unit/domain/*`
  against `tests/helpers/domain-fixture.ts` (every spec 12 fixture number).
- Lane 2 edge-case defaults recorded as one `docs/spec/09` open-decisions row
  ("Domain rule edge cases (TASK-003)").
- R3 review 1 (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`: plural
  secret field names (`api_keys`) passed the vault-pointer check; Wise FX
  conversion accepted non-positive input and could round to 0 IDR, and the
  variance check used float maths; baseline revision accepted duplicate new
  milestone ids and threw instead of returning `VALIDATION_FAILED`; `isInstant`
  accepted rolled-over dates (`2026-02-30T…`). All fixed with regression tests,
  plus fail-closed invoice/allocation checks; re-review `APPROVE`, 0 findings.
- Open: `createInitialBaseline` does not reject duplicate milestone ids
  (revisit when Batch 01 persists baselines).

## 2026-12-19 — TASK-002 CI baseline workflow (Wave 0.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-002`); integrated by `p1`
  through `RUN-20261219T174104Z-efaf209f`.
- `.github/workflows/ci.yml`: `push` to `main` and `pull_request` only,
  `contents: read`, `persist-credentials: false`, SHA-pinned
  `actions/checkout` v7.0.1, `pnpm/action-setup` v6.1.1 (version from
  `packageManager`), `actions/setup-node` v7.2.0 (Node 24, pnpm cache); runs
  Markdown links, contrast, frozen install, typecheck, lint, test, build. No
  secrets, Cloudflare credentials or deploy.
- Gotcha: `ci-local` clones with `git clone --local` into `$TMPDIR`; `/tmp` is
  tmpfs on this host, so hardlinks fail ("Invalid cross-device link"). Run
  `TMPDIR=$HOME/.cache/tmp ci-local --rev <sha>`.
- Hosted run stays deferred until an owner push request (`DEC-030`).

## 2026-12-19 — TASK-006 guarded D1 mutation and idempotency (Wave 0.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-006`); integrated by `p1`
  through `RUN-20261219T174407Z-c75e5890`. No migration or dependency change.
- One `batch()` per mutation: conditional `UPDATE … WHERE id = ? AND version = ?
  AND EXISTS (active actor)` stamps a fresh `last_mutation_id`; audit, receipt
  and outbox are `INSERT … SELECT … WHERE last_mutation_id = ?`, so a zero-row
  update writes nothing; unique `(actor_id, idempotency_key)` rolls back the
  whole batch. Raw D1 prepared statements (exact SQL and per-statement row
  counts), not the Drizzle builder.
- Lane 1: an identical simultaneous request returns the winner's stored
  receipt (spec 06 retry semantics); a key older than 24 h returns
  `IDEMPOTENCY_CONFLICT`/`replay_window_expired` even with the same payload;
  services live in `apps/web/src/lib` until CLI/MCP need them.
- Mutation probes (file restored from a hashed backup): gating inserts on
  version instead of `last_mutation_id` fails 7 tests; dropping the active
  actor guard fails the revoked-after-pre-check test.
- R3 review `antigravity/gemini-4-neon` `high`: `APPROVE`. Deferred to the
  Batch 01 domain tables: per-column type/nullability validation
  (`title: null` surfaces a raw `NOT NULL` error), duplicate-key detection also
  via `error.cause` or a `NOT EXISTS` receipt predicate, a `mutationId` guard in
  `buildGuardedMutationBatch`, `replay_window_expired` when a purge races the
  re-read, and quoted allowlisted identifiers.
- `ci-local` PASS for the TASK-002 commit `8f0ec12` (act 0.2.99, 2026-12-20
  00:48 WIB). Run it directly, not inside `heavy-run --lock dotteam-env`:
  `ci-local` takes its own `ci-local-docker` lock and a nested call fails.

## 2026-12-19 — TASK-007 Better Auth, owner bootstrap and revocation (Wave 0.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-007`); integrated by `p1`
  through `RUN-20261219T175141Z-43a7573f`. Lockfile and migration writer.
- `better-auth@1.7.30` exact pin (`1.7.31` was under the 24 h minimum release
  age) with its Drizzle adapter; migration `0001_auth_identity.sql`; core
  tables store dates as `DEC-029` text through a custom column type (the
  adapter's own text conversion keeps milliseconds and breaks ordering).
- Lane 1: custom D1 rate-limit storage (Better Auth's database storage keeps
  integer ms); bootstrap writes rows directly with Better Auth's hasher in one
  guarded batch (refuses when any owner exists, concurrent-safe, audited) and
  inserts a bridging `spike_actor` row so the spike `audit_event` foreign key
  holds — `member` alone holds membership authority until the Batch 01 anchor;
  minimum password length 12; Better Auth skips origin checks under
  `NODE_ENV=test`, so origin and CSRF checks are forced on.
- Sign-in CPU: scrypt costs ~100 ms per hash locally, above the Workers Free
  10 ms limit — Workers Paid required (`DEC-004` evidence; re-measure in Batch 09).
- R3 review 1 (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`: a
  suspended member could still call `update-user`/`change-password` and a
  `/api/v1` lookup refreshed their session before the membership check;
  `/reset-password/:token` and unknown auth paths escaped rate limiting and
  grew rows without bound. Fixed with a deny-by-default membership gate before
  every session-authenticated `/api/auth/*` endpoint (`hooks.before`), bounded
  per-IP rate-limit buckets, origin enforcement on `/api/v1/*`, and secret
  placeholder rejection; re-review `APPROVE` after live probes of 24 endpoints.
- Open: sign-in/out not yet audited; session purge not scheduled; a
  suspended member keeps a stale cookie until sign-out (every gated endpoint
  denies it); offboarding session deletion and break-glass recovery go to
  `TASK-008`.
- Process note: commit `bf7589b` landed before `delivery-ledger finish` (an
  `ARCHITECTURE.md` edit after recording made the checks stale, `finish` was
  denied, and the rest of the wrap-up still ran). The ledger then refused PASS
  because HEAD moved, so `RUN-20261219T175141Z-43a7573f` closed `FAIL`
  (procedural) and verification run `RUN-20261219T181941Z-52a5346a` re-executed
  all checks on `bf7589b` and finished `PASS` with the same R3 approval. Wrap-up
  now runs `finish` alone and commits only after it succeeds.

## 2026-12-19 — TASK-008 invitation lifecycle and recovery path (Wave 0.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-008`); integrated by `p1`
  through `RUN-20261219T183943Z-6de9d907`. Migration writer (`0002`).
- Better Auth plugin `dotteam-identity` under `/api/auth/*` (origin check, D1
  rate limit and membership gate apply): owner-only invitation create/revoke,
  token-authenticated accept, owner-issued recovery. Invitation tokens are
  256-bit Web Crypto values stored as SHA-256 and handed over in the URL
  fragment; accept writes user, account, member, bridging `spike_actor` and
  audit in one guarded batch; every failure is one neutral `400`.
- Recovery: Better Auth reset tokens stored hashed (60 min, single-use),
  issued only by the owner and handed over manually; self-service
  `/request-password-reset` disabled; `GET /reset-password/:token` refused.
  Break-glass is `auth:bootstrap-owner --break-glass` (CLI only, audited).
- Lane 2: owner is not invitable (a leaked link must not create a second
  owner); reissue is explicit revoke then create; a suspended inviter voids
  pending invitations.
- R3 review 1 (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`: a
  suspended member could redeem an earlier recovery token; a stale suspended
  cookie blocked invitation accept. Fixed (target membership re-check before
  hashing, accept exempt from the session gate, reset-token GET 404, Origin
  parity on reset); re-review `APPROVE`.
- Open (Batch 01 offboarding): delete pending reset tokens and sessions on
  suspension; invitation purge (`DEC-027`); invitation list endpoint;
  `/invite` and `/reset-password` pages.

## 2026-12-19 — TASK-009 private R2 upload lifecycle (Wave 0.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-009`); integrated by `p1`
  through `RUN-20261219T190113Z-0409a019`. Its local `0002` migration was
  dropped and regenerated on `main` as `0003_files_lifecycle.sql` after
  TASK-008 (identical SQL); `schema.ts`, `d1-schema.test.ts` and the test
  `tsconfig.json` were merged by hand.
- Upload: exact `Content-Length` 1 B–25 MiB, D1 reservation before any R2
  byte, streamed validation (byte count, magic-byte allowlist PDF/PNG/JPEG/WebP
  with matching extension, `crypto.DigestStream` SHA-256) into
  `FixedLengthStream` and an R2 put only if the key is empty, then one guarded
  attach batch. Downloads re-check D1 per request and send
  `Content-Disposition: attachment`, `private, no-store`, `nosniff`.
- Lane 1: the shared `/api/v1/*` and `/files/*` gate refuses unsafe methods
  without a same-origin `Origin` (CSRF on top of `SameSite=Lax`); Batch 05
  CLI/MCP bearer tokens need their own path.
- Lane 2: images + PDF only (spec 08 rejects active formats by default);
  replace/delete by the uploader or `owner`/`director`/`cto`.
- Gotcha (local R2 simulator): a put whose `FixedLengthStream` reached the
  declared length still stored the object even when the body later failed, so
  the validation stream holds back the newest chunk until the body ends and
  passes every check.
- R3 review 1 (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`: a failed
  upload deleted an existing object at an occupied key; a missing R2 object
  answered 404 instead of 503. Fixed with BiDi/C1 filename rejection and
  other hardening; re-review `APPROVE`, 0 findings.
- Open: no `audit_event` rows or idempotency keys for file actions (Batch 01
  anchor); hosted R2 behaviour unverified until the deployment phase.

## 2026-12-19 — TASK-012 local ADR-0001 (Wave 0.4, Batch 00a outcome)

- Worker child (Claude Opus 5.5 `high`, worktree `task-012`); integrated by `p1`
  through `RUN-20261219T193320Z-93d0a852` (R2, docs only; `docs/spec/09`
  added through a recorded scope expansion).
- `docs/adr/ADR-0001-cloudflare-runtime-stack.md` records the local Batch 00a
  outcome, accepted automatically per `DEC-031` (5) (contradicts neither
  `DEC-002` nor `DEC-030`); supersedes `DEC-003` and `DEC-004`.
  `docs/evidence/batch-00a/summary.md` lists every task, commit, ledger run and
  verdict; spec 12 gained a "Batch 00a scenario status" section.
- Lane 1: queued-work rechecks after membership removal and the `DEC-027` 24 h
  orphan-upload cleanup go to Batch 03 (first D1 outbox/Cron dispatcher
  consumer, inbox notifications).
- Cold review 1 (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`:
  `project-check` claimed for every run (TASK-002 recorded `actionlint`),
  four unstated drivers, no auth alternative, Option C dismissed without
  UI-09 reasoning. Revised; second cold review `APPROVE`.
- Follow-ups for Batch 01/03 contracts: static guard against `datetime(`,
  unchecked timestamp columns, direct `auth.api.*` calls, external databases
  and KV sessions (Batch 01 anchor); scheduled orphan-upload and auth-row
  purge (Batch 03).

## 2026-12-20 — Batch 00a close and Batch 01 contracts

- Wave-end gate on `eeb531c`: `project-check --full` VERIFIED, `delivery-ledger
  verify` VERIFIED, `codemap --check` current, `ci-local --rev eeb531c` PASS.
  Batch 00a contracts moved verbatim to `docs/archive/TASKS-2026-12-20.md`.
- Batch 01 contracts drafted by a worker child (Claude Opus 5.5 `high`; the first
  run timed out after writing a complete draft). Cold review 1
  (`antigravity/gemini-4-neon` `high`) `REQUEST_CHANGES`, 23 findings: error
  envelope broke exact-body tests outside Allowed Paths, same-wave writers on
  `worker/**`, contracts and `routeTree.gen.ts`, seed needed lifecycle
  operations that do not exist, no service-worker registration, 52.6 KB over
  the `TASKS.md` cap. Revision v2 split oversized tasks (`TASK-049`–`052`).
  Review 2 `REQUEST_CHANGES`, 10 findings (child-only guarded updates, `version`
  in read contracts, manifest link in `index.html`, cursor resource binding,
  closed-project reassignment, Better Auth dialog bodies); `p1` applied them;
  delta check `APPROVE`.
- Queue: tranche A (Waves 1.0–1.3) in `TASKS.md` at 47,159 B; tranche B (Waves
  1.4–1.8) staged in `docs/research/2026-12-20-batch-01-tranche-b.md`. Lane 2
  summary in `docs/spec/09`; full Dotflow records and reviews in the ignored
  `design/compare/dotflow/decision-records/`.
- Lane 1 (sources in the decision record): theme file `theme.css` and test
  `theme-palette.test.ts` avoid the `diff-risk` `token` R3 pattern;
  `design/admin-contract.json` copies `volum-default.json`; signed-in UI gate
  runs on per-width HTML snapshots (fresh Chrome profiles carry no cookie);
  `@playwright/test` on system Chrome from the anchor; contracts per module in
  `packages/shared/src/contracts/` without a barrel; additive error envelope
  with the five exact-body suites updated in `TASK-035`; HMAC-SHA-256 cursors
  under an HKDF key from `BETTER_AUTH_SECRET` (resource-bound, fail closed);
  `instr()` search on `name_normalized`, no FTS5; hand-written service worker;
  no `recharts` in Batch 01; `createInitialBaseline` duplicate ids and auth-row
  purges move to Batch 03.

## 2026-12-20 — TASK-033 domain schema v1 (Batch 01 Wave 1.0)

- Worker child (Claude Opus 5.5 `high`, worktree `task-033`); integrated by `p1`
  through `RUN-20261219T212042Z-362280a7` (R3).
- Migration `0004_domain_schema_v1.sql` drops `spike_actor`/`spike_task`, moves
  `audit_event`/`mutation_receipt` actor foreign keys to `user.id` keeping rows,
  adds `member.version`/`last_mutation_id`, `file_object.last_mutation_id`, and
  creates `team`, `team_membership`, `project`, `project_team`. Guard actor is an
  active `member` row; allowlist `team`/`project`/`member`.
- Lane 1: drizzle-kit 0.31.11 output was not D1-safe (`PRAGMA foreign_keys`
  ignored inside D1's migration transaction, spike table dropped before its
  dependants were rebuilt, member copy of absent columns); hand-edited with a
  header comment, `PRAGMA defer_foreign_keys = on` held until COMMIT (switching
  it off forgets earlier violations, proven by probe). Upgrade test on a second
  test-only D1 proves row preservation and full rollback on an orphan actor.
- R3 review (`antigravity/gemini-4-neon` `high`) `APPROVE`; 1 Low deferred to
  `TASK-036` (pre-`0004` `spike_task` receipt parse), 3 Info doc wordings.

## 2026-12-20 — TASK-032 client toolchain, A1a theme, route skeleton (Wave 1.0)

- Worker child (Claude Opus 5.5 `high`, worktree `task-032`); integrated by `p1`
  through `RUN-20261219T212911Z-e1bfbf67` (declared R2; protected
  `pnpm-lock.yaml` raised the boundary to R3).
- Exact pins after the 24 h release-age check: TanStack Router 1.171.0 /
  router-plugin 1.170.1, Query 5.108.9, Table 8.21.3 (v8 per `DEC-029`),
  react-hook-form 7.93.0, @hookform/resolvers 7.0.22, zod 4.6.7, Tailwind 4.3.5,
  lucide-react 1.94.0, sonner 2.0.8, 13 `@radix-ui/react-*`, @playwright/test
  1.66.1.
- Lane 1: preview reads a build-time `dist/<worker>/.dev.vars` copy, so
  `prepare-state.mjs` deletes it and test secrets come from process env;
  `getPlatformProxy` needs a non-empty absent `envFiles` path (an empty list
  still loads `.dev.vars`); `{ queryClient }` router context so `TASK-037` can
  handle `401` without touching `main.tsx`; root font size 100 %.
- First `frozen-install` record was `UNVERIFIED` (Git-visible change during
  the first install on `main`); the re-run recorded `PASS` with every file
  identical to the worker tree.
- Visual verdict + code review (`antigravity/gemini-4-neon` `high`) `APPROVE`,
  5/5 screenshots PASS; 1 Low (`.dev.vars` copied into `dist` transiently).

## 2026-12-20 — TASK-036 guarded mutation hardening (Batch 01 Wave 1.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-036`); integrated by `p1`
  through `RUN-20261219T215855Z-eb1275fe` (R3).
- Adds `src/db/guarded-columns.ts` (typed allowlist, field-error validators),
  guarded create, gated child inserts/deletes (`project_team`,
  `team_membership`), an atomic composite whose receipt insert is a NOT NULL
  `CASE` sentinel (one stale step rolls back the whole `batch()`), `error.cause`
  classification, UUID mutation ids, quoted identifiers; unreadable legacy
  receipts return `IDEMPOTENCY_CONFLICT` (TASK-033 review Low).
- Lane 1: constraint errors become `VALIDATION_FAILED` only after the re-read
  rules out forbidden, receipt, not-found and version cases; at most 50 steps
  and 50 child statements (sentinel ≤ 64 bound parameters); create excludes
  `lifecycle`/`needs_owner`; owner-only SQL predicate chosen when the validated
  `requires_owner_approval` is 1.
- R3 review 1 `REQUEST_CHANGES`: caller-set `created_by_user_id` (High),
  `requires_owner_approval` without an SQL owner check (Medium), missing
  `Object.hasOwn` in child validation (Medium), 3 Low. Fix pass with 8 mutation
  probes; re-review `APPROVE`. A `d1-mutation` record was `UNVERIFIED` while the
  reviewer's probe edited the guard; re-run after the review recorded `PASS`.
- Carried notes:
  - TASK-033 review follow-ups: Low — `parseStoredMutationResult` throws on a pre-0004 `spike_task` receipt reused within 24 h (TASK-036); Info — ARCHITECTURE.md current-system data-layer bullet, "only unit tests import" shared, threats intro task list (next run with ARCHITECTURE.md in scope).
  - TASK-032 follow-ups: `tw-animate-css` not installed (TASK-049 reopens TASK-032 if primitives need it); `bootstrap-owner-cli.mjs` `envFiles: []` still loads `.dev.vars` (fix with the TASK-041 seed CLI); `security-headers.ts` comment about inline style is stale (TASK-043 CSP); `vite build` transiently copies a developer `.dev.vars` into `dist` before `prepare-state.mjs` deletes it (Low).
  - Wave 1.0 wave-end gate: project-check --full VERIFIED (working tree incl. TASK-032), codemap current, ci-local PASS on 3f9ebb9 and, re-run, on db5fb48 (first run read HEAD before the TASK-032 commit).
  - Wave 1.2 brief notes: TASK-039 should put accountable-owner eligibility (active member, leader in a participating team) inside the guarded create SQL, not only the TASK-050 pre-check (suspension race); TASK-051 needs `session`/`verification` deletes in the guarded child allowlist (TASK-036 allowlist covers only `project_team`/`team_membership`) — reopen guard paths or let p1 extend at that time; `tests/integration/tsconfig.json` lacks `../helpers/perm-*.ts` (type-checked via imports); `requireSecret` rules duplicated in `src/lib/api` (TASK-035) and `create-auth.ts`.

## 2026-12-20 — TASK-050 actor scope and project visibility (Batch 01 Wave 1.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-050`); integrated by `p1`
  through `RUN-20261219T221818Z-d89e76be` (R3).
- Adds `src/lib/permissions/`: `loadActorScope` (role, status and sorted team
  ids in one uncached D1 `batch()`; non-active member → no scope),
  `projectVisibility(scope)` (single SQL fragment for detail, list, count and
  picker; constant two bound parameters; hidden equals absent) and project
  authority helpers (Staff create refused, Director/CTO own teams only,
  owner-only `requiresOwnerApproval`, accountable-owner eligibility → 422).
- Evidence: 39 `perm` tests incl. the contract fixture matrix; local p95 1–3 ms
  at 1,000 projects with covering primary-key plans; reviewer mutation probe
  (drop `EXISTS`) failed 10 tests and restored by hash.
- R3 review `APPROVE` with one Low (ARCHITECTURE threat-table intro omitted
  `TASK-050`, fixed before finish; checks re-recorded) and two Info items carried
  to the Wave 1.2 brief notes.

## 2026-12-20 — TASK-035 API envelope, request ids and cursors (Batch 01 Wave 1.1)

- Worker child (Claude Opus 5.5 `high`, worktree `task-035`); integrated by `p1`
  through `RUN-20261219T222744Z-9f47e8e0` (R3, `worker/auth.ts` floor).
- Adds `worker/api-error.ts` (`apiError` envelope with fixed per-code messages,
  `assignRequestId` fresh UUID per request on `/api/*`, `/files/*`, `/mcp/*`,
  `/.well-known/*`, `logFailure`), `onError` → `503 TEMPORARILY_UNAVAILABLE`,
  `src/lib/api/{cursor,page-request}.ts` (HKDF-SHA-256 key from
  `BETTER_AUTH_SECRET`, HMAC-SHA-256 cursors bound to actor, resource and
  filter+sort hash; bad cursor → 422 before any row read; unusable secret → 503),
  `src/app/api/client.ts` (`apiRequest`) and `packages/shared/src/contracts/common.ts`.
  Better Auth bodies unchanged; the five existing suites assert the envelope via
  `expectApiError`.
- R3 review 1 `REQUEST_CHANGES`: `assertSameOriginPath` bypass via tab/CR/LF
  stripped by WHATWG URL parsing (Medium), uncapped direct `verifyCursor`, non-
  strict `pageSchema`/`fieldErrorsSchema` (Low), two 503 logs without request id.
  Fix pass with 8 mutation probes; re-review `APPROVE` (full BMP sweep, 0 origin
  bypasses). ARCHITECTURE client bullet corrected (stale since `TASK-032`).
- Follow-ups: `OBSERVABILITY.md` runbook should mention `X-Request-Id`/`requestId`
  log matching; one shared secret-rules helper for `create-auth.ts` and
  `cursor.ts`; later list tasks keep sort values short (cursor ≤ 1024 chars).

## 2026-12-20 — TASK-049 ported UI primitives, DataState and UI gate (Batch 01 Wave 1.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-049`); integrated by `p1`
  through `RUN-20261219T231648Z-4f0df014` (R2).
- 23 radix primitives and `use-mobile` from `volum-admin` `d3abf2b` (imports
  unchanged, `dark:` removed, A1a colour remaps, `sonner` pinned light), MIT
  notice in `apps/web/THIRD-PARTY-NOTICES.md`, `components.json` (`new-york` →
  base `radix`; explicit `base` key rejected by shadcn 4.23), `DataState`
  (loading, empty, error with manual retry, not-available), `<Toaster />` and a
  neutral `DataState` not-found in `__root.tsx` (Lane 2), `design/admin-contract.json`
  verbatim, `ui-gate.mjs` + `saveUiGateSnapshot` + `ui-gate-root.spec.ts`.
- Lane 1: the gate adds a light-canvas check (plain `ui-audit` passed a dark
  colour-scheme page); translucent dialog/sheet scrims below alpha 0.75 exempt.
- Review 1 `REQUEST_CHANGES`: CODEMAP appends lost by `p1`'s extraction script
  (double-backtick spans; `codemap --check` only checks coverage — verify appends
  with `codemap --find`), `aria-busy` on the live region, scrim false-fail, sidebar
  `hsl(var(...))` shadows, width/area edge cases. Fix pass with probes; re-review
  `APPROVE` (accepted residual: a deliberately mislabelled translucent overlay
  passes the light-canvas check).

## 2026-12-20 — TASK-039 project Web API with TASK-036 guard reopen (Batch 01 Wave 1.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-039`); integrated by `p1`
  through `RUN-20261219T234644Z-b5204911` (R3), allowed paths extended to the
  TASK-036 guard paths (Lane 1, `DEC-031` (10)).
- `src/lib/projects/{project-read,project-create}.ts`, `worker/projects.ts`,
  `contracts/projects.ts`, `src/app/api/projects.ts`: create (`draft`, guarded
  create with `project_team` children, `project.created` outbox), list (keyset
  `updated_at`/`id`, `q` via `instr(name_normalized, …)`, signed cursor), detail
  and summary, all under `projectVisibility`; hidden equals absent 404; field
  allowlist incl. `version`; local search p95 3–5 ms at 1,000 projects (no FTS5).
- Lane 2: rows carry owner and team display names (needed by `TASK-044`, already
  visible to members); summary counts every visible `needs_owner` project; UI-02
  invalid filters fall back to no filter.
- Guard reopen: `src/db/guarded-root-conditions.ts` (`actor_in_teams`,
  `eligible_project_owner`; guard-rendered, `json_each(?)` bound) ANDed into the
  root INSERT; `PRECONDITION_FAILED` after the actor and receipt checks. Closes
  the pre-check race (suspension or team removal between pre-check and write).
- R3 review 1 `REQUEST_CHANGES`: sparse `teamIds` passed `every()` and became
  `[null]`, making `actor_in_teams` true in SQL (Medium); the owner-eligibility
  pre-check broke same-key replay after the owner was suspended (Medium); stale
  Accept clause; owner bypass without `status = 'active'`. Fix pass (index loop
  + `Object.hasOwn`, null-safe SQL, eligibility checked only by the guard,
  caller-authority 403 checks kept before replay per spec 07); re-review `APPROVE`.
- Accepted: a creator demoted to Staff after the pre-check is not a root
  condition (no role-change path yet).
- Carried notes:
  - Wave 1.1 wave-end gate on 38f9e30: project-check --full VERIFIED (4/4), delivery-ledger verify READY, codemap current (164), md-links 0 broken, ai-policy-lint exit 0, ci-local PASS (first attempt wrongly wrapped in heavy-run → nested ci-local-docker lock error; re-run unwrapped).
  - TASK-049 follow-ups for later waves: `design/admin-contract.json` header-height allows only 64 px while spec 03 says 56 px (TASK-038 shell must resolve via Lane 1/2, not edit the contract silently); overlays have no enter/exit animation until `tw-animate-css` lands through a TASK-032 reopen; `DataState` loading/empty/error states are only typechecked until their first real screen (TASK-044 etc.) tests them; ui-gate adds a light-canvas check because `ui-audit` alone passes a dark color-scheme page.
  - TASK-039 Lane 1 (p1): pre-check race (owner eligibility, Director own teams) closed inside the TASK-039 run by reopening TASK-036 guard paths (allowlisted guard-rendered root conditions `eligible_project_owner`, `actor_in_teams`; typed `PRECONDITION_FAILED`).

## 2026-12-20 — TASK-034 static guards (Batch 01 Wave 1.2)

- Worker child (Claude Opus 5.5 `high`, worktree `task-034`); integrated by `p1`
  through `RUN-20261220T000919Z-bb4fef6a` (R2), last in Wave 1.2 so `pnpm lint`
  ran over the combined TASK-039/049/034 code (clean).
- `eslint.config.js` core-rule guards with `[guard:*]` tags; `guard-lint-rules`
  (44 failing snippets exactly one message each, 10 passing none),
  `guard-sql-files`, `guard-bindings` (`ts.parseConfigFileTextToJson`, fails
  closed), `guard-column-checks` (non-vacuous, synthetic failing table).
  Worker probes: 8 break-and-restore checks all failed as expected.
- Review `APPROVE`. Follow-ups (Low, fold into the next task touching these
  files): `guard-column-checks` matches the `strftime` format case-insensitively
  (`%M`/`%m`, `%S`/`%s` confusable); `guard-bindings` does not pair binding
  names with their Wrangler section and skips non-`binding` hooks; the `.api.`
  selector misses TS assertions, `(auth?.api)`, template keys and `.call`; the
  `getSession` exception lacks `[object.computed=false]`; timestamp guard uses
  `value.raw` and per-line SQL; add `lucide-react/dynamic` and dynamic `import()`
  of banned modules. Accepted: destructured `api`, string-joined timestamps.

## 2026-12-20 — Wave 1.2 end gate (Batch 01)

- On `24165c1`: `project-check --full` VERIFIED (4/4), `delivery-ledger verify`
  READY, `codemap` current (219), md-links 0 broken, `ai-policy-lint` exit 0,
  unwrapped `ci-local` PASS.
- Wave 1.3 launched as three parallel worker children in worktrees `task-040`,
  `task-042`, `task-037` from `24165c1`. Pre-approved Lane 1 scope for
  `TASK-037`: `apps/web/tests/e2e/app-boot.spec.ts` (auth pages become real,
  unauthenticated `/app/*` redirects) and a temporary Sign out bar in
  `routes/app.tsx` until `TASK-038`.

## 2026-12-20 — TASK-042 audited, idempotent file actions (Batch 01 Wave 1.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-042`); integrated by `p1`
  through `RUN-20261220T005159Z-ab41faeb` (R3). Integrated first in the wave
  because it shares no files with `TASK-040`.
- Uploads, replacements and tombstones require `Idempotency-Key` (422 before
  reservation); each success writes one `audit_event` (`file.attached`,
  `file.revision_added`, `file.tombstoned`; payload size, type, SHA-256 only)
  and one `mutation_receipt` in the same batch, gated on the new revision row or
  the `last_mutation_id` stamp and on no receipt for (actor, key). Replays only
  hash the body (no reservation, no R2 put); a losing concurrent duplicate
  deletes only its own conditional put. No schema change.
- Review 1 `REQUEST_CHANGES`: (High) replay rechecked only active membership,
  not the right to modify the file — `p1` overruled the worker's Lane 1 choice
  because spec 07 requires an access recheck and a lost response is exactly when
  the caller has not seen the revision id; (Medium) a receipt purged before the
  re-read answered 403 instead of 409 `REPLAY_WINDOW_EXPIRED`; (Low) replay
  hashed up to 25 MiB before a filename/target mismatch; missing replay
  lying-length test. Fix pass: `gateFileMutation` order inactive 403 → no
  modify right 403 (tombstoned included; hard-purged → manager only) → receipt
  replay/409 → missing/tombstoned 404 on pre-check, refused reservation and
  re-read. Worker probes 4/4 caught; reviewer probe (receipt before authority)
  caught 3/31. Re-review `APPROVE`.
- Accepted: a non-creator Staff member targeting someone else's tombstoned file
  gets 403 rather than 404 (workspace-wide files in Batch 01, random ids);
  downloads stay unaudited until Batch 02.
- Process note: an `ARCHITECTURE.md` edit after `record` made `files-tests`
  stale for `finish`; record checks after the last doc edit.

## 2026-12-20 — TASK-040 teams, member directory and invitation list API (Batch 01 Wave 1.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-040`); integrated by `p1`
  through `RUN-20261220T013831Z-db073143` (R3). A first run
  (`RUN-20261220T013757Z-4f21d857`) was closed `FAIL` before any check because it
  was started with the wrong primary requirement (`FR-01` instead of `AC-01`).
- Seven routes behind the `/api/v1/*` gate: team list (all active members;
  `memberCount` counts active members only), member directory (non-owners never
  select `email`/`status`/`version`, active filter in SQL), owner-only invitation
  list (named columns, never `token_hash`; pending past expiry reported
  `expired`), and four owner-only team commands, each one guarded mutation with
  audit, receipt and outbox. Duplicate names come from the unique index after the
  receipt check, so retries replay.
- Pre-authorized `TASK-036` guard reopen: allowlisted update root conditions
  `active_member`, `team_has_member`, `keeps_project_owners_in_teams` (L2-03)
  ANDed into the team `UPDATE`; team id from the guard; rejected on composite
  steps; `prepareGuarded` reports a failed condition early only at the expected
  version (else 404/409). The L2-03 race is closed both ways (with `TASK-039`
  `eligible_project_owner`). Worker probes 7/7 caught; reviewer probe
  (`memberCount` without the active filter) caught.
- Lane 2 (worker, Dotflow summary): `memberCount` active only (same number for
  every role, no suspended-member leak); derived `expired` invitation status
  (schema says expired is derived; spec 04 lists the state); L2-03 applies to
  suspended accountable owners too (reassign through `TASK-051` first).
- Review `APPROVE`. Carried to `TASK-051` (touches the guard and member
  lifecycle): `buildGuardedCompositeBatch` should itself reject a stray
  `rootConditions` on a step (defence in depth; the orchestration layer already
  does); add a test for L2-03 with a suspended non-owner accountable owner. Info
  for the Teams/Projects screens (`TASK-047`/`TASK-044`): team commands do not
  invalidate project queries, which embed team names.

## 2026-12-20 — TASK-037 auth pages and /app session boundary (Batch 01 Wave 1.3)

- Worker child (Claude Opus 5.5 `high`, worktree `task-037`); integrated by `p1`
  through `RUN-20261220T014952Z-97e536b4` (R3), with the pre-approved Lane 1
  scope (`tests/e2e/app-boot.spec.ts`, temporary sign-out bar in `routes/app.tsx`
  until `TASK-038`) plus `ARCHITECTURE.md` for threat rows.
- Sign-in, invite and reset-password pages call only `/api/auth/*` through
  `apiRequest`; one neutral message per page for every 4xx except 429; tokens
  from the URL fragment only, removed from the address bar. `/app` `beforeLoad`
  checks `/api/v1/me` (401 → `/sign-in?next=`, 403 → access-removed, no child
  renders); later query 401 clears the cache and full-page navigates; sign-out
  clears the cache after the server confirms.
- E2E caught a real open redirect: TanStack Router keeps raw search params, so
  dropping a bad `next` from `validateSearch` still let
  `?next=https://evil.example/app` through. Fixed in two layers (`next:
  undefined` plus a second `safeNextPath` check before navigating). The UI gate
  caught 44 px desktop buttons (contract allows 32/36/40) → `h-11 md:h-9`.
  Worker probes 7/7 caught; reviewer probe (`/app` prefix check weakened)
  caught on `/application`.
- E2E sends a random `198.18.0.0/15` `cf-connecting-ip` per test to avoid the
  shared 5/min local bucket; safe because Better Auth trusts only
  `cf-connecting-ip`, which the Cloudflare edge overwrites. Suspension and
  revocation in e2e use `wrangler d1 execute --local` until `TASK-051`.
- Lane 2 (worker adopted without the Dotflow evaluation; `p1` ran it afterwards,
  record in `design/compare/dotflow/decision-records/2026-12-20-task-037-auth-pages.md`;
  specs silent, all Pilihan B, none contradicts an Accepted decision): dead
  token → final invalid-link state; new password entered twice (recovery is
  owner-issued); sign-in says "Ask the workspace owner for a recovery link" (no
  self-serve flow, invite-only); sign-out pushes `/sign-in`; access-removed
  offers Sign out only; buttons 44 px mobile / 36 px desktop (DEC-029).
- Review `APPROVE`. Two Low `ARCHITECTURE.md` wording nits (move the "unusable
  `next` stays in the address bar" Accept to the open-redirect row; name
  `sign-in-page.tsx` there) fixed in the Tranche B roll commit.
