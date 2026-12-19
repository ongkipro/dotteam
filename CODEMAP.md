# Code Map — dotteam

The table of contents of this repository: where each part of the system,
contract, specification, runtime entry point, and test suite lives, and the rule
that holds there. Development records (`TASKS.md`, `STATUS.md`, `DECISIONS.md`,
`.delivery/`) keep their own files, indexed by `AGENTS.md`; this map links them,
never copies them.

- **Find before scanning:** `codemap --find <terms>` (from anywhere in the
  repository) ranks the entries below; open the named path instead of searching
  the tree.
- **Keep it current:** after a task, `codemap --changed <base>` lists the
  entries whose paths changed (re-read their notes) and changed paths no entry
  covers (add one). `codemap --check` fails on an unlinked member, a broken
  link, or an entry without a note. Run `codemap --root .` to refresh the
  inventory table below.
- **Entry shape:** a list item whose link points to a tracked path, then a colon
  and what it owns and the rule that holds there. Describe only what exists
  today.

<!-- codemap:coverage
*
apps/*
apps/web/*
packages/*
scripts/*
design/refs/*
!**/.*
!**/*.md
!**/*.lock
!**/pnpm-lock.yaml
!**/package-lock.json
!docs/evidence/**
!docs/archive/**
!docs/research/**
-->

<!-- codemap:inventory:start (rendered by codemap; do not edit) -->

| Coverage pattern | Members |
|---|---|
| `*` | 6 |
| `apps/*` | 1 |
| `apps/web/*` | 18 |
| `packages/*` | 1 |
| `scripts/*` | 1 |
| `design/refs/*` | 1 |

<!-- codemap:inventory:end -->

## Quick find

One line per question an engineer or agent asks most, pointing at its owner.

- [Product requirements and domain scope](docs/PRD.md): canonical PRD v1.2 (`FR-01`..`FR-16`); never create a second PRD (`DEC-001`).
- [Task statuses, blockers, milestones, and progress math](docs/spec/02-feature-specification.md): canonical 6 task statuses + orthogonal `Blocked` flag, mandatory `In review` evidence gate, deterministic WIB project health + 7-day override (`DEC-022`), weighted milestone formula, handovers, standalone multi-division pinned workflows (`nullable project_id`, optional `nullable doc_id`) & two-track triage (`DEC-023`, `DEC-028`), `IDR`-primary finance, *termin* anti-over-allocation, 3 separated financial bases & role isolation (`DEC-021`, `DEC-025`), and non-overlapping asset custody, `H-30`/`H-7` WIB renewals (zero auto-pay, `vault_pointer_only`), & idempotent procurement (`DEC-026`).
- [Color tokens, contrast matrix, and responsive shell rules](docs/spec/03-design-system.md): A1a 33-token palette, 84 solid-color contrast pairs, 10 module accents, shell guardrails (`DEC-009`), and selective `volum-admin` `base: "radix"` / `volum-default.json` geometry standards (`DEC-029`).
- [Verify color token contrast automatically](design/refs/contrast-check.py): AST validator checking all 33 tokens, 84 contrast pairs, and 34 negative self-test cases.
- [Screen contracts, navigation IA, and flow maps](docs/spec/04-screen-inventory.md): `UI-01`..`UI-10` composition, single internal sidebar IA, and synchronization flowcharts.
- [No-login Client Project Journey and snapshot rules](docs/spec/05-client-journey.md): pure-white `Attio Changelog` + `Dub Changelog` Editorial Milestone & Release Log (`DEC-024`), air-gapped allowlist DTO serialization, 7-day WIB `Awaiting update` freshness, `Retainer` KPI vs `Finite` weighted progress, Wave 1 read-only + `Print PDF` + manual external approval, immutable `PublicSnapshot` (`requiresOwnerApproval`), and independent `ShareLink` revocation with `30`-day default (`90`-day max) post-archive `Final Handover` expiry (`AC-CJ-01`..`10`).
- [Logical data model, D1 batch atomicity, and D1-R2 consistency](docs/spec/06-architecture-data.md): core ERD, `last_mutation_id` guarded D1 batches, 2-phase R2 uploads, and outbox/inbox consistency.
- [API, CLI, and MCP shared contract](docs/spec/07-api-cli-mcp.md): `/api/v1` parity, `expectedVersion` concurrency, `24`-hour caller idempotency window, side-effect-free CLI `--dry-run`, next-request D1 revocation, proposal-only AI/MCP + 100% deterministic fallback, signed `HMAC-SHA256` GitHub evidence-only webhooks, and MCP transports (`AC-INT-01`..`12`, `DEC-027`).
- [RBAC, invite-only auth, offboarding, and security gates](docs/spec/08-security-quality.md): next-request D1 revocation, `/api/auth/*` HTTP handler enforcement, `parseRupiah()` & SQLite ISO-8601 `strftime` (`DEC-029`), upload validation, privacy headers, threat controls, tiered `permanent_append_only` + `24h`/`30d`/`12w` post-retention purge schedule (`DEC-027`), and local-first vs deferred hosted gates (`DEC-030`).
- [Cloudflare Workers, D1, R2, and recovery boundaries](docs/spec/10-cloudflare-platform.md): local `workerd` D1/R2 development (`Batch 00a`–`08`) vs deferred Final Deployment Phase (`--location apac`, hosted `observability`, `TASK-013`–`015` per `DEC-030`), `run_worker_first` routing, Better Auth `/api/auth/*` + SQLite ISO-8601 `strftime` (`DEC-029`), isolated restore rehearsal, and the `Batch 00a` local outcome per spike step (`ADR-0001`).
- [Acceptance scenarios and synthetic fixture](docs/spec/12-acceptance-and-traceability.md): `AC-01`..`AC-20`, deterministic synthetic numbers (`50%` v1, `40%` v2, `IDR 5,000,000` net cash), and `Batch 00a` scenario status labels.
- [Executable task queue and run protocol](TASKS.md): sole open work queue (`TASK-*`) and `delivery-ledger` run commands.
- [Current workflow state and blockers](STATUS.md): single workflow-state authority (`READY` / `IMPLEMENTING` / `BLOCKED`) and active review metadata.
- [Architectural and product decisions](DECISIONS.md): single decision index (`DEC-001`..`DEC-032` plus `ADR-0001`; full ADRs under `docs/adr/`).

## System and development

- [AGENTS.md](AGENTS.md): repository-specific operating rules, skill routing, governance and workspace commands, present and planned `apps/web/` + `packages/*` monorepo layout (`DEC-010`), `DEC-029` local foundation guardrails, `DEC-030` local-first delivery policy, `DEC-031` autonomous execution and two-lane decision rules, test strategy, and definition of done.
- [ARCHITECTURE.md](ARCHITECTURE.md): as-built system description (local `Batch 00a` foundation per `ADR-0001`: Worker-first routing, Better Auth on D1, guarded D1 mutations, private R2 uploads, CI workflow, placeholder shell), decision summary, boundaries, and threat register; describes only what exists on disk today.
- [PRD.md](PRD.md): root index pointing to canonical `docs/PRD.md`; never duplicates requirements.
- [TASKS.md](TASKS.md): sole open execution queue for Batch 00 and beyond, with `DEC-031` standing acceptance and the Batch 00a parallel wave plan; finished contracts archive to `docs/archive/`.
- [STATUS.md](STATUS.md): authoritative workflow state, blockers, and verification evidence (kept under 12 KB).
- [DECISIONS.md](DECISIONS.md): canonical decision register (`DEC-001`..`DEC-032`) opening with a one-line index; `DEC-031` autonomous local execution protocol with the two-lane `~/dotfiles` + Dotflow decision rule, `DEC-032` Batch 00a–08 technical defaults; `ADR-0001` row superseding `DEC-003` and `DEC-004`.
- [RELEASE.md](RELEASE.md): release boundary, risk tier, and rollback contract reserved for hosted releases.
- [OBSERVABILITY.md](OBSERVABILITY.md): post-deploy HTTP probe contract and incident runbook.
- [BUILD-LOG.md](BUILD-LOG.md): durable chronological record of completed work and verification outcomes.
- [README.md](README.md): repository overview, local `Batch 00a` status, `DEC-001`..`DEC-032` baseline, quick links, and workspace + documentation quickstart.
- [docs/spec/01-product-benchmark.md](docs/spec/01-product-benchmark.md): approved 21-product benchmark matrix and synthesis rules.
- [docs/spec/09-delivery-roadmap.md](docs/spec/09-delivery-roadmap.md): local `Batch 00a`–`08` vs deferred Final Deployment Phase (`DEC-030`), first vertical slice, and open-decision ownership.
- [docs/spec/11-apple-design-review.md](docs/spec/11-apple-design-review.md): Apple HIG craft and accessibility review lens (non-native web adaptation).
- [docs/archive](docs/archive): immutable finished task contracts (`TASKS-YYYY-MM-DD.md`, with a `-b` suffix when one date needs a second file) moved out of `TASKS.md` without renumbering, plus retired ledger-only records such as `TASK-BOOTSTRAP`.
- [docs/research](docs/research): dated PRD, UI/UX flow audit, and review records.

- [docs/evidence](docs/evidence): executed runtime and screenshot evidence per task (`docs/evidence/task-NNN/`), first created by `TASK-019`, `task-032/` boot screenshots, plus per-batch summaries (`docs/evidence/batch-00a/summary.md`: tasks, commits, ledger runs, checks, reviewer verdicts).
- [docs/adr](docs/adr): full ADRs (`ADR-NNNN-<slug>.md`, `adr-record` format), each indexed by one `DECISIONS.md` row; `ADR-0001` records the Cloudflare runtime stack proven by the local `Batch 00a` spike. An accepted ADR changes only through a superseding ADR.

## Entry points

Workspace monorepo created in `TASK-019` (`DEC-010`, pins in `DEC-011`); repository root holds only the thin manifests.

- [package.json](package.json): thin root script runner (`pnpm@12.21.0`, Node `>=24`) forwarding `dev`, `build`, `preview`, `cf-typegen`, `lint` and `test` to `apps/web`; `typecheck` also covers `packages/shared`; no web/Worker config at the root.
- [pnpm-workspace.yaml](pnpm-workspace.yaml): workspace members `apps/*` and `packages/*`; `allowBuilds` keeps `esbuild` and `workerd` install scripts off.
- [apps](apps): deployable applications; only `apps/web` exists, and new apps need a `DECISIONS.md` entry (`DEC-010`).
- [apps/web](apps/web): React/Vite UI plus Hono Cloudflare Worker; every web/Worker config lives here.
- [apps/web/package.json](apps/web/package.json): `@dotteam/web` exact `DEC-011` pins and package scripts (`db:generate` runs `drizzle-kit generate`; `typecheck` runs four `tsc` projects, `test` runs Vitest projects `unit` and `integration`; `test:e2e` runs Playwright). Batch 01 client set exact-pinned by `TASK-032` (TanStack Router/Query, Table v8, React Hook Form + resolvers, Zod, Tailwind v4, `lucide-react`, `sonner`, cva/clsx/tailwind-merge, 13 `@radix-ui/react-*`, `@playwright/test`).
- [apps/web/wrangler.jsonc](apps/web/wrangler.jsonc): local-only Worker config (`compatibility_date` `2026-12-01`, `nodejs_compat`, synthetic `DB` D1 with `migrations_dir: "drizzle"`, `FILES` R2, `ASSETS` with `run_worker_first` for `/api`, `/mcp`, `/.well-known`, `/files` and `/p` (each bare and `/*`, `TASK-004`) and SPA fallback); no account ID, routes or hosted observability (`DEC-030`). Protected path; R3.
- [apps/web/drizzle.config.ts](apps/web/drizzle.config.ts): generate-only Drizzle Kit config (`dialect: "sqlite"`, schema `./src/db/schema.ts`, out `./drizzle`, `strict`); no remote driver or credentials (`DEC-030`). Run via `pnpm --dir apps/web run db:generate`. R3.
- [apps/web/drizzle](apps/web/drizzle): single D1 migration source (`migrations_dir: "drizzle"` in `wrangler.jsonc`); `0000_spike_schema.sql` creates the five `TASK-005` spike tables with `DEC-029` `strftime` defaults and round-trip `CHECK` constraints; `meta/` holds the Drizzle journal and snapshot. Protected path; regenerate; a hand edit is allowed only for D1 safety, explained in a header comment and proven by a migration test; R3. `0001_auth_identity.sql` adds the identity tables (`TASK-007`). `0002_invitation_lifecycle.sql` adds `invitation` (`TASK-008`). `0003_files_lifecycle.sql` adds the private upload tables (`TASK-009`). `0004_domain_schema_v1.sql` (`TASK-033`) drops `spike_actor`/`spike_task`, moves the audit and receipt actor foreign keys to `user`, adds `member.version`/`last_mutation_id` and `file_object.last_mutation_id`, and creates `team`, `team_membership`, `project`, `project_team` (D1-safe rebuild: `PRAGMA defer_foreign_keys = on`, never switched off).
- [apps/web/src/db](apps/web/src/db): Drizzle D1 layer: `schema.ts` (`mutation_receipt` with unique `(actor_id, idempotency_key)` and `mutation_id`, `audit_event`, `outbox_event`; `actor_id` → `user.id`), `domain-schema.ts` (`TASK-033`: `team` with unique `name_normalized`; `team_membership`; `project` with lifecycle, reporting-mode, cadence, 0/1-flag, calendar-date and start ≤ target checks; `project_team`; `PROJECT_LIFECYCLES`, `PROJECT_REPORTING_MODES`; re-exported from `schema.ts`), `client.ts` (`createDb(env.DB)`), `utc-timestamp.ts` (`DEC-029` default, range-bound and `CHECK` helpers), `bound-parameters.ts` (D1 100-bound-parameter chunk math) and `chunked-batch.ts` (`batchInChunks`: one atomic `batch()` with a per-statement parameter guard). `guarded-columns.ts` (`TASK-036`: `GUARDED_RESOURCE_TABLES` allowlist `team`/`project`/`member` with typed column specs (type, nullability, length, enum, calendar date), create and update columns, guard-bound `createdByColumn` (`project.created_by_user_id` = actor id, never caller-set) and `ownerOnlyCreateFlags` (`project.requires_owner_approval`), child tables `team_membership`/`project_team` with a fixed set of statement fields per kind, `quoteIdentifier`, field-error validators). `guarded-mutation-batch.ts` (`TASK-006`/`TASK-033`/`TASK-036`: root UPDATE or INSERT that stamps `last_mutation_id` and requires an active `member` row (an active `owner` when a create sets an owner-only flag to 1) and an unused key (`NOT EXISTS` receipt), and binds a create's creator column from the actor id; gated child inserts and deletes, audit, receipt and outbox; `buildGuardedMutationBatch`/`buildGuardedCreateBatch`/`buildGuardedCompositeBatch` (composite NOT NULL sentinel receipt, at most 50 steps and 50 child statements); `executeGuardedMutationBatch`; `classifyGuardedBatchError` via `error.cause`; `readGuardedMutationState` (actor status and role, `DEC-027` 24 h replay flag); `purgeExpiredMutationReceipts` 30-day purge); `utc-timestamp.ts` also exports raw `UTC_ISO_FORMAT_SQL_TEXT`/`UTC_ISO_NOW_SQL_TEXT` for hand-written D1 SQL. `auth-schema.ts` (`TASK-007`: Better Auth `user`/`session`/`account`/`verification` with `DEC-029` text dates; app-owned `member` role/status and `auth_rate_limit`), re-exported from `schema.ts`. `invitation-schema.ts` (`TASK-008`: `invitation` with hashed token, role CHECK without owner, lifecycle-state CHECK, `last_mutation_id`), re-exported from `schema.ts`. `files-schema.ts` (`TASK-009`: `upload_reservation` with unique `object_key`, `(status, created_at)` index for the `DEC-027` 24 h cleanup and failure-reason CHECK; `file_object` attachment reference with tombstone CHECK; immutable `file_revision` with unique `object_key`, unique `(file_object_id, revision_number)`, content-type allowlist, byte-size and lowercase-hex SHA-256 CHECKs), re-exported from `schema.ts`; `file-store.ts` (reserve, mark failed, guarded attach `batch()`, downloadable-revision lookup, tombstone; every write re-checks active membership in SQL).
- [apps/web/worker-configuration.d.ts](apps/web/worker-configuration.d.ts): generated `Env` types from `pnpm run cf-typegen` (`wrangler types --strict-vars=false`); regenerate, never hand-edit.
- [apps/web/worker](apps/web/worker): Worker entry `index.ts` (Hono, default export only): route-class middleware sets `private, no-store` plus a deny-all CSP, `nosniff` and `X-Frame-Options: DENY` on `/api/*`, `/mcp/*`, `/.well-known/*` and `/files/*`; `GET /api/health` returns 200 JSON; other paths in those classes (including `/.well-known/oauth-protected-resource` until `TASK-014`) return JSON `404`; `/p/*` returns one neutral share-link denial (`404` HTML, `noindex, noarchive`, `no-referrer`); everything else goes to `ASSETS` with the static-app security headers. `security-headers.ts` holds the header constants, `share-link-denial.ts` the fixed denial page, `health.ts` the health payload. `auth.ts` mounts `/api/auth/*` via `auth.handler` (`BETTER_AUTH_URL` origin only) and gates `/api/v1/*` with a per-request session plus D1 membership check (`GET /api/v1/me`). `files.ts` (`TASK-009`): `POST /api/v1/files`, `POST /api/v1/files/:fileId/revisions`, `DELETE /api/v1/files/:fileId`, and gated `GET /files/:fileId[/revisions/:revisionId]` streaming private R2 objects with `Content-Disposition: attachment`; the shared gate in `auth.ts` also requires a same-origin `Origin` on unsafe methods under `/api/v1/*` and `/files/*`.
- [apps/web/src](apps/web/src): React client: `src/app/routes/` TanStack file routes for every Batch 01 path (generated, committed `src/app/routeTree.gen.ts`), `main.tsx` (router + `QueryClientProvider`, context `{ queryClient }`), `query-client.ts`, `not-available-yet.tsx` (neutral placeholder with `data-route-id`), `lib/utils.ts` (`cn()`), `styles/index.css` + `styles/theme.css` (33 A1a tokens, shadcn aliases, system fonts, radius ≤ 10 px, Tailwind default palette cleared) (`TASK-032`). `src/lib/` holds application services: `guarded-mutation.ts` (`run`/`prepare` for `GuardedMutation`, `GuardedCreate` and `GuardedComposite`: field-error validation, receipt replay or `IDEMPOTENCY_CONFLICT`, spec 07 result codes, `stepIndex` on composite conflicts, `FORBIDDEN` for a non-owner setting an owner-only create flag, `constraintFieldErrors`; `TASK-036`) and `payload-digest.ts` (`canonicalJson`, `sha256PayloadDigest` via Web Crypto).
- [apps/web/src/lib/permissions](apps/web/src/lib/permissions): actor scope and project read predicate (`TASK-050`): `actor-scope.ts` (`loadActorScope`: per-request uncached D1 read of role, status and sorted team ids in one `batch()`; `null` for a missing or non-active member), `project-visibility.ts` (`projectVisibility(scope)`: the single SQL fragment for project detail, list, count and picker; `0 = 1` without scope, `1 = 1` for `owner`, otherwise accountable owner or a correlated `project_team` ⋈ `team_membership` subquery binding only the user id), `project-authority.ts` (`authorizeProjectCreation`, `authorizeTeamAttachment`, `authorizeRequiresOwnerApproval`, `checkAccountableOwnerEligibility`; `DomainResult` `FORBIDDEN` / `VALIDATION_FAILED`).
- [apps/web/src/lib/auth](apps/web/src/lib/auth): Better Auth identity layer (`TASK-007`): `create-auth.ts` (per-request `betterAuth` from `env`, email+password, sign-up disabled, D1 rate limit, active-member session hook), `membership.ts` (authoritative D1 membership read), `rate-limit-storage.ts` (atomic D1 upsert `consume`), `bootstrap-owner.ts` + `bootstrap-owner-cli.mjs` (local-only audited first-owner bootstrap, `pnpm --dir apps/web run auth:bootstrap-owner`), `session-purge.ts` (`DEC-027` 30-day expired-session purge). `create-auth.ts` also runs the membership check before every session-authenticated `/api/auth/*` endpoint; `rate-limit-storage.ts` maps keys to bounded per-IP buckets. `identity-plugin.ts` (`TASK-008`: Better Auth plugin `dotteam-identity` with `/invitation/create|revoke|accept` and `/recovery/issue`), `invitation.ts` (guarded D1 batches for create/revoke/accept, owner-only grant policy), `invitation-token.ts` (256-bit token, SHA-256 hash), `recovery.ts` (reset-token capture for the owner endpoint and recovery audit); `bootstrap-owner.ts` also holds `breakGlassOwner` (`--break-glass`).
- [apps/web/src/lib/files](apps/web/src/lib/files): private upload lifecycle (`TASK-009`): `file-signature.ts` (PDF/PNG/JPEG/WebP magic-byte allowlist and extension match), `upload-stream.ts` (validation `TransformStream` with byte count, 25 MiB cap, declared length, signature and `crypto.DigestStream` SHA-256 → `FixedLengthStream` → R2 put only if the key is empty; `MAX_UPLOAD_BYTES`), `file-upload.ts` (metadata checks → D1 reservation → stream → guarded attach; tombstone).
- [apps/web/index.html](apps/web/index.html): Vite HTML entry with `<title>DotTeam</title>`, `d.` monogram icon, no inline style (`TASK-032`).
- [apps/web/public](apps/web/public): static files copied into the asset build; `_headers` applies the static-app CSP, frame protection, `nosniff` and referrer policy to asset hits (`TASK-004`; kept identical to `STATIC_APP_SECURITY_HEADERS` by `routing.test.ts`; not applied by `vite dev`). `brand/` holds the temporary `dotteam.` wordmark and `d.` monogram SVGs (`DEC-032` (5), `TASK-032`).
- [apps/web/playwright.config.ts](apps/web/playwright.config.ts): Playwright on system Chrome (channel `chrome`), one worker; `webServer` runs `vite build`, `tests/e2e/prepare-state.mjs`, then `vite preview --mode e2e` on `http://localhost:4173` with test-only `BETTER_AUTH_SECRET`/`BETTER_AUTH_URL` from process env (`CLOUDFLARE_INCLUDE_PROCESS_ENV`), never `.dev.vars`; exports `E2E_ORIGIN` and the synthetic `E2E_OWNER` (`TASK-032`).
- [apps/web/vite.config.ts](apps/web/vite.config.ts): Vite with `@tanstack/router-plugin` (routes `src/app/routes`, auto code splitting), React, `@tailwindcss/vite` and `@cloudflare/vite-plugin` in `wrangler.jsonc` mode (`--mode e2e` persists to `.wrangler/e2e-state`); aliases `@/components/*`, `@/hooks/*` → `src/app/hooks/*`, `@/lib/utils` → `src/app/lib/utils.ts`.
- [apps/web/vitest.config.ts](apps/web/vitest.config.ts): Vitest projects `unit` (Node, `tests/unit`) and `integration` (`workerd` via `@cloudflare/vitest-plugin`, config-defined `APP_ENV: "test"`, no `.dev.vars`; reads `drizzle/` via `readD1Migrations` into the test-only `TEST_D1_MIGRATIONS` binding, applied by the `tests/helpers/db-apply-migrations.ts` setup file; also declares the test-only second D1 `TEST_MIGRATION_DB` for the `0003` → `0004` upgrade test).
- [apps/web/tests](apps/web/tests): `unit/` Node tests (health payload; `unit/domain/<module>.test.ts` per shared domain module against the spec 12 fixture in `helpers/domain-fixture.ts`) and `integration/` `workerd` tests (health route, unknown `/api/*` 404, local `DB`/`FILES` bindings; `helpers/db-*` (migration setup, domain-table reset `db-domain-reset.ts`, test `Env` typing) and `integration/routing.test.ts` (Worker-first route classes, headers, neutral share denial, `_headers` parity) and `integration/d1-schema.test.ts` (migrations from scratch, `DEC-029` checks, 250-id chunked insert/read), `integration/d1-schema-upgrade.test.ts` (`0004` keeps audit, receipt and member rows; an orphan actor rolls the migration back), `integration/d1-mutation*.test.ts` (guarded update, idempotency, purge, digest; `-hardening` column specs, UUID check, identifiers, `error.cause`, purge race, legacy receipt; `-create`; `-children`; `-composite`) and `helpers/db-mutation-fixture.ts` (actor, team, project and membership seeding, direct receipt insert, receipt backdating, ledger snapshots)); `helpers/auth-fixtures.ts` and `integration/auth-*.test.ts` (bootstrap, sign-in, origin/CSRF, revocation, rate limit, purge); `helpers/invite-fixtures.ts` and `integration/invite-*.test.ts` (invitation lifecycle, neutral failures, role escalation, concurrency, recovery, break-glass); `helpers/files-fixtures.ts` and `integration/files-{upload,access}.test.ts` (upload validation, interrupted writes, access, CSRF, revision pinning, tombstone); `helpers/perm-fixture.ts` and `integration/perm-*.test.ts` (`TASK-050` visibility matrix over list/detail/count/picker, hidden-equals-absent, constant bound parameters, uncached scope, authority helpers, local p95 probe and index-use plan check); `unit/theme-palette.test.ts` (theme.css versus the spec 03 Token table; no non-A1a hex in `src/app` and `public/brand`); `e2e/app-boot.spec.ts` (wordmark at 390/1366/1536, each route mounts, preview auth bindings) and `e2e/prepare-state.mjs` (fresh state, migrations, synthetic owner) (`TASK-032`).
- [apps/web/eslint.config.js](apps/web/eslint.config.js): ESLint flat config via `defineConfig` with `typescript-eslint`.
- [apps/web/tsconfig.json](apps/web/tsconfig.json): shared strict compiler base (`ES2023`, `Bundler` resolution, `noUncheckedIndexedAccess`) extended by the app, worker and node projects.
- [apps/web/tsconfig.app.json](apps/web/tsconfig.app.json): strict browser project for `src/app/` and `src/components/` with `@/components/*`, `@/hooks/*`, `@/lib/utils` paths.
- [apps/web/tsconfig.worker.json](apps/web/tsconfig.worker.json): strict Worker project for `worker/`, `src/lib/` and `src/db/` with generated `Env` types (pre-declared so `TASK-003`/`005`/`006` need no toolchain change).
- [apps/web/tsconfig.node.json](apps/web/tsconfig.node.json): Node project (plus DOM lib) for `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `tests/unit`, `tests/e2e` and the pre-declared `drizzle.config.ts` (`TASK-005`).
- [packages](packages): shared workspace packages; `packages/cli` lands in Batch 05, and `packages/mcp` needs a decision (`DEC-010`).
- [packages/shared](packages/shared): `@dotteam/shared`, unbuilt TypeScript exported from the `src/index.ts` barrel and `./contracts/*` (`src/contracts/<module>.ts`, no barrel; `zod` 4.6.7, `TASK-032`); single contract source for Web, CLI and MCP (`DEC-032`). Pure, dependency-free domain rules (`TASK-003`): `result/` (`DomainResult`, spec 07 codes), `roles/` (role codes `owner|director|cto|staff`, `finance_operator`, `requiresOwnerApproval` gate), `time/` (WIB via `Intl` + fixed `+07:00`, `DEC-029` UTC instants), `progress/`, `task-status/`, `project-lifecycle/`, `health/`, `triage/`, `workflow/`, `client-publication/`, `assets/`, and `money/` (protected, R3: `parseRupiah()`, currency exponents `IDR` 0 / `USD` 2, Wise FX, ledger/corrections, invoices/*termin*, three financial bases).

## Features and modules

- [design](design): visual reference library (candidate benchmark references plus recorded A1a owner approval) and contrast verification tooling.
- [design/refs/README.md](design/refs/README.md): index of candidate official benchmark references, A1a baseline, four consolidated Wave 1 internal UI benchmarks (`DEC-019`), Batch 04 Client Journey `Attio Changelog` + `Dub Changelog` benchmark (`DEC-024`), three Batch 06 Cluster E benchmarks including standalone multi-division `FR-08` workflow (`DEC-023`, `DEC-028`), Batch 07 Operational Finance `Mercury Accounting` + `Ramp Budget` 2-tab benchmark (`DEC-025`), Batch 07 Cluster D Assets/Subscriptions/Procurement `Attio`/`Twenty`+`shadcn` + `Snipe-IT` functional workflows (`DEC-026`), and Cluster F Integrations/AI/Audit `Vercel Activity Log` + `GitHub Status Checks` (`DEC-027`; all visual benchmark slots resolved).
- [design/refs/a1a-review.md](design/refs/a1a-review.md): recorded owner A1a approval (`#4F46E5` primary indigo, `en` UI with `id-ID` readiness, 3-tier shell).
- [design/refs/visual-quality.md](design/refs/visual-quality.md): anti-slop visual guardrails, `volum-default.json` + `admin-geometry.mjs` (`390/1366/1536`) / `base: "radix"` / zero-`Sparkles` rules (`DEC-029`), and layout density standards.
- [design/refs/modules](design/refs/modules): 16 SVG-free module reference notes (`01-overview.md`..`16-administration.md`) aligned with `DEC-001`..`DEC-028`.

## Data

D1 schema (`TASK-005` ledger, `TASK-033` domain v1: teams and projects) lives in [apps/web/src/db](apps/web/src/db) with its single migration source in [apps/web/drizzle](apps/web/drizzle); synthetic local `DB` (D1) and `FILES` (R2) bindings are declared in [apps/web/wrangler.jsonc](apps/web/wrangler.jsonc) (`TASK-019`).

## Configuration and build

- [scripts](scripts): repository helper scripts (no secrets or production credentials).
- [scripts/check-md-links.py](scripts/check-md-links.py): deterministic checker validating relative Markdown links, `#heading` anchors, code-fence exclusion, repo-root confinement, and invisible-character/conflict-marker hygiene.
- [.github/workflows/ci.yml](.github/workflows/ci.yml): `CI` workflow (`TASK-002`, `AC-19`) on `push` to `main` and `pull_request`; one `verify` job on `ubuntu-latest` (20 min timeout, `contents: read`, `persist-credentials: false`, PR-only cancel-in-progress) runs `check-md-links.py`, `contrast-check.py`, then `pnpm install --frozen-lockfile`, `typecheck`, `lint`, `test` (incl. `workerd` integration without `.dev.vars`) and `build`; actions pinned by full commit SHA, no secrets, Cloudflare credentials, `pull_request_target` or deploy. Protected path; R3.

Workspace manifests and the encapsulated web/Worker configs inside `apps/web/` are listed under [Entry points](#entry-points) (`TASK-019`, `DEC-010`, `DEC-011`).

## Tests

Documentation self-tests run via `python3 -B design/refs/contrast-check.py --self-test` and `python3 -B -O scripts/check-md-links.py --self-test`. Application Vitest suites live in [apps/web/tests](apps/web/tests) (`unit` on Node, `integration` on `workerd`) and run with `pnpm test`.
