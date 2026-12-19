# Tasks — dotteam

Updated: 2026-12-20

Keep this file under 50 KB with open work only, listed in execution order.
Finished contracts move to `docs/archive/TASKS-<date>.md` (see
`~/.config/ai/policies/planning-artifacts.md` → Hot files). Never renumber or
reuse a task ID once a task has started.

Every task has exactly one primary requirement from `docs/PRD.md` or
`docs/spec/05`, `07`, `12` (`FR-*`, `UI-*`, `AC-*`, `AC-CJ-*`, `AC-INT-*`;
DEC-001); other IDs are constraints. Declared risk is never below the
`diff-risk` floor of the task's paths (`wrangler`, `drizzle`, `.github/workflows`,
auth and money paths are R3). R3 tasks need a separate independent reviewer
agent before integration. Per `DEC-031`, contracts that `p1` authors inside
`docs/PRD.md`, `docs/spec/01`–`12` and accepted `DEC-*` are pre-accepted; a task
enters execution when its dependencies passed and `STATUS.md` shows
`State: READY`.

Run protocol (one task per worktree under `~/Projects/.worktrees/dotteam/`):

```bash
delivery-ledger --repo . start --task TASK-NNN --requirement <ID> --risk <R> \
  --job <job> --capability <skill> --worker <agent-id> \
  --model <model> --provider <provider> --reasoning-effort <effort> \
  --allow '<glob>' [--allow '<glob>' ...] [--protect '<glob>'] \
  [--require-check <name> ...]
delivery-ledger --repo . record --check <name> --command '<cmd>'   # required checks: status comes from the exit code
delivery-ledger --repo . check-boundary                           # exit 2 = REVIEW_REQUIRED (every R3 task)
delivery-ledger --repo . review-boundary --reviewer <id> --reviewer-model <m> \
  --reviewer-provider <p> --reviewer-reasoning <e>                 # separate reviewer agent, after its PASS
delivery-ledger --repo . finish --result PASS|FAIL|BLOCKED --detail "<summary>"
```

Bind every name in a task's **Regression Checks** with `--require-check`.
Parallel work follows `DEC-031`: up to 3 `worker` subagents implement tasks in
their own worktrees and return code-only patches; `p1` runs the ledger protocol
above on `main` one task at a time in dependency order and commits locally
after each `PASS` (zero `git push`).

Use `record --status` only for observations that are not bound with
`--require-check`.

`STATUS.md` and `BUILD-LOG.md` are updated before `start` or after `finish`,
not inside a bounded run, unless a task lists them in `Allowed Paths`.

## In progress

No task is in progress.

## Pending

**Batch 01 — core workspace.** `UI-01`, `UI-02`, the `UI-03` slice, the 3-tier
shell and scoped project create/read (`docs/spec/09`), the prerequisite
sign-in, invite and settings screens, and the items Batch 00a deferred here
(`docs/spec/10`, `docs/spec/12`, `BUILD-LOG.md`). Local and synthetic only
(`DEC-030`).

**Batch 01 parallel wave plan (`DEC-031`).** Children edit code paths only; `p1`
writes `CODEMAP.md`, `ARCHITECTURE.md`, `DECISIONS.md` and spec rows during each
integration run. No two tasks of one wave write the same file: `TASK-032` is the
only lockfile, manifest, `vite.config.ts` and `routeTree.gen.ts` writer (every
Batch 01 route file exists from it, so later tasks keep `routeTree.gen.ts`
byte-identical); `TASK-033` the only migration writer; one `worker/index.ts`
writer per wave; shared contracts are per-module files under
`packages/shared/src/contracts/` (subpath export, no barrel).

| Wave | Parallel tasks | Integration order on `main` | Single-writer notes |
|---|---|---|---|
| 1.0 | `TASK-032` ‖ `TASK-033` | 033 → 032 | lockfile, manifests, routes: 032; migration `0004`: 033 |
| 1.1 | `TASK-036` ‖ `TASK-050` ‖ `TASK-035` | 036 → 050 → 035 | `worker/index.ts`, `worker/auth.ts`, `worker/files.ts`: 035 |
| 1.2 | `TASK-039` ‖ `TASK-049` ‖ `TASK-034` | 039 → 049 → 034 | `worker/index.ts`: 039; `eslint.config.js`: 034 |
| 1.3 | `TASK-040` ‖ `TASK-042` ‖ `TASK-037` | 040 → 042 → 037 | `worker/index.ts`: 040; `worker/files.ts`: 042 |
| 1.4 | `TASK-051` ‖ `TASK-038` ‖ `TASK-043` | 051 → 038 → 043 | `worker/index.ts`: 051; `main.tsx`, `public/**`: 043; nav registry: 038 |
| 1.5 | `TASK-041` | 041 | `tests/e2e/prepare-state.mjs`: 041 |
| 1.6 | `TASK-046` ‖ `TASK-044` ‖ `TASK-052` | 046 → 044 → 052 | one route file each |
| 1.7 | `TASK-047` ‖ `TASK-045` | 047 → 045 | one route file each |
| 1.8 | `TASK-048` | 048 | written by `p1` |

Verification shorthand, expanded literally by `p1` into one `delivery-ledger
record --check <name> --command '<cmd>'` per token: `int:<f>` → check
`<f>-tests`, `heavy-run --lock dotteam-env -- pnpm test --project integration
<f>`; `unit:<f>` → `<f>-unit`, `pnpm test --project unit <f>`; `e2e:<f>` →
`<f>-e2e`, `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright
test <f>`; `gate:<f>` → `<f>-ui-gate`, `heavy-run --lock dotteam-env -- node
apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/<f>`; `project-check` →
`heavy-run --lock dotteam-env -- project-check --full .`; `codemap-check` →
`codemap --root . --check`; `typecheck` → `pnpm typecheck`; `lint` → `pnpm
lint`. The UI gate is `ui-audit check --surface admin --contract
design/admin-contract.json` (including geometry) on each snapshot at its own
width, 390/1366/1536 px (`DEC-031` (7)). Each wave ends with `project-check`,
`codemap-check`, `delivery-ledger --repo . verify` and `ci-local`; integration
and browser suites never run together (A7).
Contracts of Waves 1.4–1.8 are reviewed and staged, not executable, in
[`docs/research/2026-12-20-batch-01-tranche-b.md`](docs/research/2026-12-20-batch-01-tranche-b.md);
they enter `TASKS.md` verbatim when Waves 1.0–1.3 are archived, keeping it
under 50 KB (`DEC-031` (6)).

### TASK-033: Domain schema v1 replacing the spike tables
- **Requirement:** AC-01 (constraints: AC-19, AC-INT-04, DEC-015, DEC-020, DEC-029, `docs/spec/06`)
- **Risk Level:** R3 (`drizzle` and `schema` path floor)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), official Drizzle D1 docs
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/lib/guarded-mutation.ts`, `apps/web/src/lib/auth/bootstrap-owner.ts`, `apps/web/src/lib/auth/invitation.ts`, `apps/web/vitest.config.ts`, `apps/web/tests/integration/**`, `apps/web/tests/helpers/db-*`, `apps/web/tests/helpers/auth-*`, `apps/web/tests/helpers/invite-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/drizzle/**`, `apps/web/src/db/**`
- **Canonical Contract Owners:** `data.schema`, `data.migrations`
- **Accepted Invariants:** One generated migration `0004` (D1-safe rebuild with `PRAGMA defer_foreign_keys`) drops `spike_actor`/`spike_task` and points `audit_event.actor_id` and `mutation_receipt.actor_id` at `user.id`, keeping rows (spike actor ids equal user ids). `member` gains `version` (≥ 1, default 1) and `last_mutation_id`; `file_object` gains an indexed `last_mutation_id`. New: `team` (`id`, `name`, unique `name_normalized`, `version`, indexed `last_mutation_id`, `created_at`, `updated_at`); `team_membership` (PK `team_id`+`user_id`, index `user_id`); `project` (`id`, `name`, indexed `name_normalized`, `brief` NOT NULL default `''`, NOT NULL `owner_user_id` and `created_by_user_id`, `needs_owner` 0/1 default 0, five-value `lifecycle` default `draft`, `reporting_mode` `finite`/`retainer` default `finite`, `publication_cadence_days` ≥ 1 default 7, `requires_owner_approval` 0/1 default 0, nullable `start_date`/`target_date` with `date(x) IS x` and start ≤ target when both are set, `version`, indexed `last_mutation_id`, `created_at`, indexed `updated_at`); `project_team` (PK `project_id`+`team_id`, index `team_id`). `*_at` columns use `utcIsoTimestampCheck`; no `org_id`, team role or virtual table. The guard's actor check becomes an active `member` with `user_id = actorId`; its allowlist swaps `spike_task` for `team` (`name`, `name_normalized`), `project` (`owner_user_id`, `needs_owner`, `lifecycle`) and `member` (`role`, `status`), and the `d1-mutation` suite moves to `team`. Bootstrap and invite accept stop writing `spike_actor`.
- **Depends On:** TASK-012
- **Regression Checks:** `d1-schema-tests`, `d1-mutation-tests`, `auth-tests`, `invite-tests`, `files-tests`, `routing-tests`
- **Done when:** `0000`–`0004` apply from scratch; on a second test-only D1 binding (declared in `vitest.config.ts`) a test applies `0000`–`0003`, bootstraps an owner with audit and receipt rows, applies `0004` and finds every row with its actor id; the schema suite rejects `2026-02-30`, target before start, a duplicate normalized team name, a NULL project owner and an audit actor that is not a user, and finds no `spike_` table; every listed suite passes.
- **Verification:** `int:d1-schema`, `int:d1-mutation`, `int:auth`, `int:invite`, `int:files`, `int:routing`
- **Reopen Conditions:** Another Batch 01 task needs a column or table change.
- **Rollback/Migration State:** Local only; delete `apps/web/.wrangler/state` and re-apply.
- **Non-Scope:** Milestones, baselines, health (Batch 03), tasks (Batch 02), archive and share links (Batch 04), team roles, readable project keys
- **Escalation Conditions:** `drizzle-kit` cannot emit a D1-safe rebuild; resolve through Lane 1 with hand-written, tested SQL.

### TASK-032: Client toolchain, A1a theme and route skeleton
- **Requirement:** AC-17 (constraints: DEC-009, DEC-011, DEC-029, DEC-032 (5), `docs/spec/03`)
- **Risk Level:** R2 (dependency manifest floor)
- **Job:** implementation
- **Capability:** `shadcn-ui`, `admin-dashboard`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/package.json`, `packages/shared/package.json`, `pnpm-lock.yaml`, `apps/web/vite.config.ts`, `apps/web/tsconfig.app.json`, `apps/web/tsconfig.node.json`, `apps/web/index.html`, `apps/web/playwright.config.ts`, `apps/web/src/app/**`, `apps/web/public/brand/**`, `apps/web/tests/e2e/app-boot.spec.ts`, `apps/web/tests/e2e/prepare-state.mjs`, `apps/web/tests/unit/theme-palette.test.ts`, `docs/evidence/task-032/**`, `CODEMAP.md`
- **Protected Paths:** `pnpm-lock.yaml`
- **Canonical Contract Owners:** `ui.client-stack`, `ui.design-system`, `ui.routes`
- **Accepted Invariants:** Installs the whole Batch 01 client set once, exact-pinned after a ≥ 24 h release-age check: `@tanstack/react-router` + `@tanstack/router-plugin`, `@tanstack/react-query`, `@tanstack/react-table`, `react-hook-form` + `@hookform/resolvers`, `zod` (also in `packages/shared`), `tailwindcss` + `@tailwindcss/vite`, `lucide-react`, `sonner`, `class-variance-authority`, `clsx`, `tailwind-merge`, `@radix-ui/react-*` `slot`, `label`, `select`, `checkbox`, `dialog`, `alert-dialog`, `dropdown-menu`, `popover`, `tooltip`, `tabs`, `separator`, `scroll-area`, `avatar` (the `TASK-049` primitives) and `@playwright/test` (system Chrome); never `recharts`, `zustand`, `@base-ui/react`, `@clerk/react` or `next-themes`. `packages/shared` exports `./contracts/*`. `tsconfig.app.json` and Vite map `@/components/*` → `src/components/*`, `@/lib/utils` → `src/app/lib/utils.ts` (`cn()`) and `@/hooks/*` → `src/app/hooks/*`; `src/lib/` stays Worker-only. `src/app/styles/theme.css` maps the 33 A1a tokens (light, system fonts, 16 px root, radius ≤ 10 px). File routes declare every Batch 01 path: `/`, `/sign-in`, `/invite`, `/reset-password`, `/app` layout, `/app/`, `/app/work`, `/app/inbox`, `/app/more`, `/app/projects/`, `/app/projects/$projectId`, `/app/settings/members`, `/app/settings/teams`; `/` shows the `dotteam.` wordmark, the others a neutral "Not available yet" line until their task; `routeTree.gen.ts` is committed here and later tasks leave it byte-identical. `index.html` has no inline style. Playwright builds and runs `vite preview` on `http://localhost:4173` with test-only `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` from process env (`CLOUDFLARE_INCLUDE_PROCESS_ENV`, never `.dev.vars`) and state in `.wrangler/e2e-state`, which `prepare-state.mjs` deletes, migrates and gives one synthetic `example.test` owner before each run.
- **Depends On:** TASK-012
- **Regression Checks:** `frozen-install`, `typecheck`, `lint`, `theme-palette-unit`, `app-boot-e2e`, `contrast-check`, `project-check`, `codemap-check`
- **Visual Contract:** `/`: white canvas, centered `dotteam.` wordmark, `<title>DotTeam</title>`; placeholders: one neutral line on white. Rejected if a dark class, gradient, `Sparkles`-family icon, non-A1a hex or the default shadcn neutral palette renders.
- **Done when:** `pnpm install --frozen-lockfile` succeeds; the `theme-palette` test (no `token` in a filename keeps the R2 floor) fails on a missing, changed or extra hex versus the `docs/spec/03` Token table and passes on `theme.css`; Playwright proves `/` shows the wordmark without console errors and every declared path mounts its own route; the other checks pass.
- **Verification:** `pnpm install --frozen-lockfile` (`frozen-install`), `typecheck`, `lint`, `unit:theme-palette`, `e2e:app-boot`, `python3 design/refs/contrast-check.py` (`contrast-check`), `project-check`, `codemap-check`
- **Reopen Conditions:** A later Batch 01 task needs a new dependency, route path or alias.
- **Rollback/Migration State:** Not applicable (dependencies and new files only)
- **Non-Scope:** Ported primitives and UI gate (`TASK-049`), auth pages, shell, PWA, lint guards, CSP
- **Escalation Conditions:** A `DEC-032` (5) package has no release compatible with the `DEC-011` pins, or process-env bindings do not reach the preview Worker; resolve through Lane 1.

### TASK-036: Guarded mutation hardening, guarded create and atomic composite
- **Requirement:** AC-INT-04 (constraints: AC-INT-03, AC-19, DEC-027, `docs/spec/06`)
- **Risk Level:** R3 (data integrity)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/guarded-*`, `apps/web/src/lib/guarded-*`, `apps/web/tests/integration/d1-mutation*`, `apps/web/tests/helpers/db-mutation-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/db/guarded-*`
- **Canonical Contract Owners:** `data.mutation-guard`, `integration.idempotency`
- **Accepted Invariants:** Every `TASK-006` invariant holds. Adds typed per-column specs (type, nullability, max length, enum) checked before SQL (`VALIDATION_FAILED` with field errors, never a raw SQLite error); a UUID-shaped `mutationId` check; duplicate-key detection through `error.cause` plus a `NOT EXISTS` receipt predicate; `replay_window_expired` when a purge races the re-read; quoted identifiers. Guarded create inserts the root row at version 1 with `last_mutation_id` only when the actor is an active member, then child rows, audit, receipt and outbox gated on that stamp, in one `batch()`. Guarded updates and composites accept gated child statements (insert/delete) conditioned on the root `last_mutation_id` stamp; empty `changes` is allowed when at least one child statement is present (the root still bumps `version`, `last_mutation_id`, `updated_at`). Composite runs several guarded updates under one mutation id in one `batch()`. D1 runs a `batch()` as one SQLite transaction and a failing statement rolls back all of it, so the composite's receipt insert is the sentinel: its NOT NULL `result_json` is `CASE WHEN <rows stamped with this mutation id> = <step count> THEN ? END`; one stale step fails that constraint, nothing commits, and the guard maps that error to `guard_rejected` before re-reading state. No triggers or `RAISE`.
- **Depends On:** TASK-033
- **Regression Checks:** `d1-mutation-tests`
- **Done when:** Tests cover each addition, including a child-only update that bumps the root version and a stale child-only update that writes nothing; two simultaneous identical creates leave one root row and one receipt; a composite whose second step is stale leaves the first row at its old version with no new audit, receipt or outbox row; replacing the sentinel with a gated `INSERT … SELECT` makes that test fail (probe restored from a hashed backup).
- **Verification:** `int:d1-mutation`
- **Reopen Conditions:** A domain write bypasses the guard or surfaces a raw SQLite error.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Domain endpoints, money allocation concurrency (Batch 07), triggers, schema changes
- **Escalation Conditions:** A composite exceeds a D1 statement or bound-parameter limit; resolve through Lane 1 with a bounded step count.

### TASK-050: Actor scope and project visibility predicate
- **Requirement:** AC-INT-02 (constraints: AC-01, AC-14, AC-INT-12, DEC-020, `docs/spec/06`)
- **Risk Level:** R3 (permissions floor)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/permissions/**`, `apps/web/tests/integration/perm-*`, `apps/web/tests/helpers/perm-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/permissions/**`
- **Canonical Contract Owners:** `identity.scope`
- **Accepted Invariants:** `loadActorScope(db, userId)` reads role, status and team ids from D1 on every request, uncached; a non-active member has no scope. `owner` sees every project; others see a project they own accountably or that a team of theirs participates in. One `projectVisibility(scope)` SQL fragment (a subquery on `team_membership`, constant bound parameters) serves detail, list, counts and pickers, so hidden and absent projects look the same. Authority helpers: create is `owner`/`director`/`cto`; Director/CTO attach only their own teams; only `owner` sets `requiresOwnerApproval`; an eligible accountable owner is `owner` or an active `director`/`cto` in a participating team.
- **Depends On:** TASK-033
- **Regression Checks:** `perm-tests`
- **Done when:** On a fixture (team X: A, Director D, Staff S, suspended E; team Y: B; C in team Z; P on X+Y and Q on X, owned by `owner`; R on Y owned by D) tests prove `owner`, A, B, D and S see P; `owner`, A, D and S see Q but B does not; D sees R through ownership; C and E get zero rows and zero counts; each helper refuses Staff creation, a foreign team, a non-owner `requiresOwnerApproval` and an ineligible owner.
- **Verification:** `int:perm`
- **Reopen Conditions:** A read path filters projects without the shared predicate.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Endpoints, error envelope, field and agent grants (Batch 05), team roles, direct project members
- **Escalation Conditions:** The predicate misses the local p95 budget (`<= 750 ms`); resolve through Lane 1 with an index change in a regenerated migration (A3).

### TASK-035: API error envelope, request IDs, signed cursors and API client
- **Requirement:** AC-INT-12 (constraints: AC-INT-02, AC-19, `docs/spec/07` §Shared service)
- **Risk Level:** R3 (`worker/auth.ts` floor)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/index.ts`, `apps/web/worker/auth.ts`, `apps/web/worker/files.ts`, `apps/web/worker/api-error.ts`, `apps/web/src/lib/api/**`, `packages/shared/src/contracts/common.ts`, `apps/web/src/app/api/client.ts`, `apps/web/tests/integration/api-envelope*`, `apps/web/tests/integration/auth-session.test.ts`, `apps/web/tests/integration/files-access.test.ts`, `apps/web/tests/integration/files-upload.test.ts`, `apps/web/tests/integration/health.test.ts`, `apps/web/tests/integration/routing.test.ts`, `apps/web/tests/helpers/api-*`, `apps/web/tests/unit/api-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/auth.ts`, `apps/web/worker/index.ts`
- **Canonical Contract Owners:** `api.envelope`, `api.pagination`, `ui.api-client`
- **Accepted Invariants:** Every Worker-generated JSON error under `/api/*`, `/files/*`, `/mcp/*` and `/.well-known/*` comes from one `apiError()` as `{ ok: false, error: <CODE>, message, requestId, fieldErrors?, reason? }` with `docs/spec/07` codes and safe `en` messages (no SQL, secret or hidden-object detail); existing `reason` values stay; Better Auth bodies under `/api/auth/*` are unchanged. Each response on those prefixes carries `X-Request-Id` (fresh UUID) equal to `requestId`; an unexpected handler error is `503 TEMPORARILY_UNAVAILABLE`. The five listed suites swap exact `{ ok: false, error }` assertions for an `expectApiError` helper asserting the exact key set. Lists take `limit` (25 default, 100 max) and a base64url `payload.signature` cursor signed with HMAC-SHA-256 under a key HKDF-SHA-256-derived from `BETTER_AUTH_SECRET` (empty salt, info `dotteam-cursor-v1`) and checked with `crypto.subtle.verify` over the raw payload, binding actor id, the list resource name, a hash of filters and sort, and the last sort value and `id`; a malformed, altered, other-actor, other-resource or other-query cursor is `422 VALIDATION_FAILED` (`fieldErrors.cursor`); a missing or placeholder secret (the `create-auth.ts` `requireSecret` rules) fails closed with `503`. `GET /api/v1/me` keeps `{ ok, user, membership: { role, status } }`. `contracts/common.ts` holds the error and page schemas and `normalizeName()` (NFKC, trim, single spaces, lowercase). `src/app/api/client.ts` is the single same-origin fetch wrapper; it parses the envelope and throws a typed `ApiError` (status, code, requestId, fieldErrors).
- **Depends On:** TASK-032, TASK-033
- **Regression Checks:** `api-envelope-tests`, `auth-tests`, `files-tests`, `routing-tests`, `health-tests`, `api-unit`
- **Done when:** Tests prove the envelope and a matching `X-Request-Id` on `401`, `403`, `404`, `422` and a D1-failure `503`, no SQL text in any `message`, an unchanged Better Auth error body, and `422` for a truncated, a one-byte-altered, an other-actor, an other-resource and an other-filter cursor; the client unit test maps an envelope to `ApiError`; every listed suite passes.
- **Verification:** `int:api-envelope`, `int:auth`, `int:files`, `int:routing`, `int:health`, `unit:api`
- **Reopen Conditions:** An error body carries SQL or hidden-object detail, or an altered cursor returns rows.
- **Rollback/Migration State:** Not applicable (no schema change)
- **Non-Scope:** Domain endpoints, permission predicate (`TASK-050`), CLI/MCP error mapping (Batch 05)
- **Escalation Conditions:** HKDF or HMAC is unavailable in `workerd`; resolve through Lane 1 with WebCrypto equivalents.

### TASK-039: Project create, read, list and summary Web API
- **Requirement:** AC-INT-03 (constraints: AC-01, AC-14, AC-15, AC-INT-12, DEC-020, DEC-032 (6), (9))
- **Risk Level:** R3 (permissions and idempotent writes)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/projects/**`, `apps/web/worker/projects.ts`, `apps/web/worker/index.ts`, `packages/shared/src/contracts/projects.ts`, `apps/web/src/app/api/projects.ts`, `apps/web/tests/integration/project-api-*`, `apps/web/tests/helpers/project-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/projects/**`, `apps/web/worker/index.ts`
- **Canonical Contract Owners:** `domain.projects`, `api.projects`
- **Accepted Invariants:** Routes mount behind the `/api/v1/*` gate, `/api/v1/projects/summary` before `/api/v1/projects/:projectId`. `POST /api/v1/projects` needs `Idempotency-Key` (missing → `422`) and the Zod schema in `contracts/projects.ts`: `name` 1–120 after trim, `brief` ≤ 4000 (default `''`), `teamIds` 1–10 distinct existing teams, `ownerUserId` eligible per `TASK-050`, optional calendar `startDate` ≤ `targetDate`, `reportingMode` (default `finite`), `requiresOwnerApproval` (default false, `owner` only); cadence keeps the column default. It creates a `draft` project and its teams through the `TASK-036` guarded create (audit and outbox `project.created`) and returns the project, `version` and `mutationId`; same key and payload replays, a changed payload is `409 IDEMPOTENCY_CONFLICT`. List (`q`, `lifecycle`, `teamId`, `needsOwner`, `cursor`, `limit`; `updated_at` desc then `id`), detail and summary (lifecycle and needs-owner counts, `computedAt`, `Asia/Jakarta`) apply the `TASK-050` predicate; `q` is `instr(name_normalized, normalizeName(q))`; responses use a field allowlist that includes `version` on list and detail rows. `contracts/projects.ts` also fixes the UI-02 URL search schema; `src/app/api/projects.ts` holds typed TanStack Query hooks over the `TASK-035` client.
- **Depends On:** TASK-035, TASK-036, TASK-050
- **Regression Checks:** `project-api-tests`, `perm-tests`, `d1-mutation-tests`
- **Done when:** Tests cover create row counts (1 project, N `project_team`, 1 audit, 1 receipt, 1 outbox), replay, `409` conflict, two simultaneous creates → one project, a missing key, each `403` (Staff, foreign team, non-owner approval flag), `422` field errors, a hidden-project `404` identical to an absent id, list and summary excluding hidden projects, and gapless, duplicate-free paging over 60 projects.
- **Verification:** `int:project-api`, `int:perm`, `int:d1-mutation`
- **Reopen Conditions:** A project read or count reaches a user outside the predicate.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Project edit, lifecycle actions, owner reassignment (`TASK-051`), archive, milestones/health, CLI/MCP (Batch 05), screens
- **Escalation Conditions:** Search misses the local p95 budget (`<= 750 ms`); resolve through Lane 1 without FTS5.

### TASK-049: Ported UI primitives, DataState and UI-gate harness
- **Requirement:** AC-17 (constraints: DEC-029, DEC-031 (7), DEC-032 (5))
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/components.json`, `apps/web/src/components/ui/**`, `apps/web/src/components/data-state/**`, `apps/web/src/app/hooks/**`, `apps/web/src/app/routes/__root.tsx`, `apps/web/THIRD-PARTY-NOTICES.md`, `design/admin-contract.json`, `apps/web/tests/e2e/ui-gate.mjs`, `apps/web/tests/e2e/ui-gate-root.spec.ts`, `apps/web/tests/e2e/helpers/ui-gate-*`, `apps/web/tests/e2e/fixtures/ui-gate-*`, `docs/evidence/task-049/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.primitives`, `ui.gate`
- **Accepted Invariants:** `components.json` is `new-york`, base `radix`, with the `TASK-032` aliases. From `~/Projects/volum-admin/src/components/ui/` it copies alert, alert-dialog, avatar, badge, button, checkbox, dialog, dropdown-menu, form, input, label, popover, scroll-area, select, separator, sheet, sidebar, skeleton, sonner, table, tabs, textarea, tooltip and the `use-mobile` hook; `@radix-ui/react-*` imports stay as ported, `sonner.tsx` drops the theme provider, no dark variants; `THIRD-PARTY-NOTICES.md` keeps the upstream MIT notice. `<Toaster>` mounts in `__root.tsx`. `DataState` renders loading, empty, error-with-retry and not-available states. `design/admin-contract.json` copies `volum-default.json` verbatim. `saveUiGateSnapshot(page, group, name)` writes `design/compare/ui-gate/<group>/<name>-<width>.html` with scripts removed and the built CSS copied beside it; `ui-gate.mjs <dir>` gates every snapshot under `<dir>` at its width and exits non-zero on any FAIL.
- **Depends On:** TASK-032
- **Regression Checks:** `shadcn-base-radix`, `ui-gate-root-e2e`, `ui-gate-root-ui-gate`, `typecheck`, `lint`, `project-check`
- **Visual Contract:** `/` at 390/1366/1536 px: white canvas, wordmark, no layout shift from the toaster. Rejected if a dark variant, gradient, icon tile, radius above 10 px or text below 12 px passes the gate.
- **Done when:** `shadcn info --json` reports `config.base` `radix`; no `dark:`, `next-themes` or `@base-ui` string exists under `src/components/ui`; the `ui-gate-root` spec asserts `ui-gate.mjs` exits 1 on the gradient fixture and saves `/` snapshots that then pass the gate.
- **Verification:** `(cd apps/web && shadcn info --json) | jq -e '.config.base == "radix"' && ! rg -n 'dark:|next-themes|@base-ui' apps/web/src/components/ui` (`shadcn-base-radix`), `e2e:ui-gate-root`, `gate:ui-gate-root`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A later screen needs a primitive outside the list, or the gate passes a contract breach.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Screens, shell, `DataTable` (`TASK-044`), dependency changes
- **Escalation Conditions:** A ported primitive needs a package `TASK-032` did not install; resolve through Lane 1 in a `TASK-032` reopen.

### TASK-034: Static guards for timestamps, auth bypass, UI primitives and bindings
- **Requirement:** AC-19 (constraints: AC-17, DEC-002, DEC-029, DEC-032 (5), ADR-0001 §5 follow-up)
- **Risk Level:** R2 (`diff-risk` floor of its paths)
- **Job:** implementation
- **Capability:** `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/eslint.config.js`, `apps/web/tests/unit/guard-*`, `apps/web/tests/integration/guard-*`, `CODEMAP.md`
- **Canonical Contract Owners:** `delivery.static-guards`
- **Accepted Invariants:** Core ESLint rules over `src/**` and `worker/**` fail on: `@base-ui/react`; `lucide-react` `Sparkles`, `Sparkle`, `Stars`, `Wand*` (named, aliased, deep path); string or template literals containing `datetime(` or `CURRENT_TIMESTAMP`; any `<x>.api.<method>(…)` call except `auth.api.getSession` in `worker/auth.ts` (sign-in, reset and invite accept go through `auth.handler`); `pg`, `postgres`, `mysql2`, `@libsql/*`, `@neondatabase/*` imports. Unit tests run each rule through `ESLint#lintText` with inline passing and failing snippets (no fixture file in `src/`), scan `apps/web/drizzle/*.sql` for `datetime(` and `CURRENT_TIMESTAMP`, and fail when `wrangler.jsonc` declares a binding beyond `ASSETS`, `DB`, `FILES` or sets `remote: true`. An integration test fails when a migrated `*_at` column lacks the `DEC-029` CHECK or a `*_date` column the calendar CHECK. Files are `guard-lint-rules`, `guard-sql-files`, `guard-bindings` and `guard-column-checks`: no `wrangler`, `drizzle`, `auth` or `token` in a filename.
- **Depends On:** TASK-032, TASK-033
- **Regression Checks:** `guard-unit`, `guard-tests`, `lint`
- **Done when:** Each failing snippet reports exactly its rule and each passing snippet none; the SQL scan, binding check and column check each fail on a synthetic violating input and pass on the repository; `pnpm lint` passes.
- **Verification:** `unit:guard`, `int:guard`, `lint`
- **Reopen Conditions:** A banned pattern lands without a failing guard.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Formatting rules, new ESLint plugins, CI workflow
- **Escalation Conditions:** A rule cannot be expressed with core selectors; resolve through Lane 1 with a unit-test scan.

### TASK-040: Teams, member directory and invitation list API
- **Requirement:** AC-01 (constraints: AC-02, AC-14, AC-INT-02, DEC-020, DEC-027, `docs/spec/06`)
- **Risk Level:** R3 (identity data)
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/teams/**`, `apps/web/src/lib/members/**`, `apps/web/worker/teams.ts`, `apps/web/worker/members.ts`, `apps/web/worker/index.ts`, `packages/shared/src/contracts/teams.ts`, `packages/shared/src/contracts/members.ts`, `apps/web/src/app/api/teams.ts`, `apps/web/src/app/api/members.ts`, `apps/web/tests/integration/teams-api-*`, `apps/web/tests/integration/members-directory-*`, `apps/web/tests/helpers/team-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/members/**`, `apps/web/worker/index.ts`
- **Canonical Contract Owners:** `identity.teams`, `identity.directory`
- **Accepted Invariants:** Active members read `GET /api/v1/teams` (`id`, `name`, `memberCount`, `isMember`; `owner` also gets `version`) and `GET /api/v1/members` (`id` = user id, `name`, `role`, `teamIds`; `owner` also gets `email`, `status`, `version` and non-active members), cursor-paged per `TASK-035`. `GET /api/v1/invitations` is `owner`-only (`id`, `email`, `role`, `status`, `expiresAt`, `createdAt`; never token or hash). Team commands are `owner`-only with `Idempotency-Key` and `expectedVersion`: create (duplicate `normalizeName(name)` → `422`), rename, add an active member, remove a member; each is one `TASK-036` guarded mutation on the `team` row with gated `team_membership` writes and audit (`team.created`, `team.renamed`, `team.member_added`, `team.member_removed`). A removal is `422` (naming the projects) when it would leave a non-closed project's non-`owner` accountable owner outside every participating team of that project (`L2-03`).
- **Depends On:** TASK-035, TASK-036, TASK-050
- **Regression Checks:** `teams-api-tests`, `members-directory-tests`, `perm-tests`
- **Done when:** Tests prove each command and refusal (non-owner `403`, duplicate name, stale version `409`, inactive member, owner-eligibility refusal), replay, that a Staff caller gets no `email` or `status`, that no invitation response contains `token_hash` or a token, and paging over 60 members.
- **Verification:** `int:teams-api`, `int:members-directory`, `int:perm`
- **Reopen Conditions:** A non-owner reads an email or invitation, or a team edit hides a project from its owner.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Role, suspension, removal, owner reassignment (`TASK-051`), team roles and `UI-07` (Batch 03), invitation create/revoke (`TASK-008` endpoints)
- **Escalation Conditions:** A team command cannot stay one guarded batch; resolve through Lane 1 with the `TASK-036` composite.

### TASK-042: Audited, idempotent file actions
- **Requirement:** AC-INT-03 (constraints: AC-19, AC-CJ-09, DEC-027, `docs/spec/06`)
- **Risk Level:** R3 (private-file writes)
- **Job:** implementation
- **Capability:** `cloudflare` (R2, D1), `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/files/**`, `apps/web/src/db/file-store.ts`, `apps/web/worker/files.ts`, `apps/web/tests/integration/files-*`, `apps/web/tests/helpers/files-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/files.ts`, `apps/web/src/db/file-store.ts`
- **Canonical Contract Owners:** `files.audit`, `files.idempotency`
- **Accepted Invariants:** Every `TASK-009` invariant holds. Upload, revision replace and tombstone require `Idempotency-Key` (missing → `422`). Each success writes one `audit_event` (`file.attached`, `file.revision_added`, `file.tombstoned`; size, type, SHA-256, never bytes or object key) and one `mutation_receipt` in its batch, gated on the new revision row or the `file_object.last_mutation_id` stamp; rejected or interrupted uploads write neither. If a receipt exists for the actor and key, the body is only digested (no reservation, no R2 write): same digest and size return the stored result, else `409 IDEMPOTENCY_CONFLICT`. A concurrent duplicate that loses the receipt unique index deletes only its own conditional put, then replays or conflicts the same way. Downloads stay unaudited and workspace-wide until Batch 02.
- **Depends On:** TASK-033, TASK-035, TASK-036
- **Regression Checks:** `files-tests`
- **Done when:** Tests assert audit, receipt, revision and R2 object counts for success, oversize, wrong signature, interrupted write, retried upload, two simultaneous identical uploads, retried delete, conflicting key and missing key.
- **Verification:** `int:files`
- **Reopen Conditions:** A file state change commits without its audit row, or a retry stores a second object.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Linking files to projects and project-scoped reads (Batch 02), orphan cleanup (Batch 03), download audit
- **Escalation Conditions:** Replay needs a schema change; resolve through Lane 1 with one migration regenerated on the rebased `main` (A3).

### TASK-037: Sign-in, invitation and recovery pages with the session boundary
- **Requirement:** AC-01 (constraints: AC-02, AC-16, AC-17, DEC-029, `docs/spec/08`)
- **Risk Level:** R3 (auth)
- **Job:** implementation
- **Capability:** `better-auth-security`, `admin-product-ux`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/sign-in.tsx`, `apps/web/src/app/routes/invite.tsx`, `apps/web/src/app/routes/reset-password.tsx`, `apps/web/src/app/routes/app.tsx`, `apps/web/src/app/query-client.ts`, `apps/web/src/app/features/session/**`, `apps/web/src/app/features/auth-pages/**`, `apps/web/tests/e2e/session-*`, `apps/web/tests/e2e/helpers/session-*`, `docs/evidence/task-037/**`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/app/features/session/**`
- **Canonical Contract Owners:** `ui.session`, `ui.auth-pages`
- **Accepted Invariants:** Pages call only the Worker `/api/auth/*` handler; tokens come from the URL fragment as issued, are cleared from the address bar after reading, and never reach a query string, storage or log. Wrong credentials, `FAILED_TO_CREATE_SESSION` (suspended member) and bad tokens each show one neutral message; `429` shows retry guidance; no sign-up link. `/app` `beforeLoad` loads `/api/v1/me` through the `TASK-035` client: `401` → `/sign-in?next=` (same-origin `/app` paths only), `403` → a neutral access-removed screen; the query client sends any later `401` to the same boundary. Sign-out ends the session, then clears the query cache. `session-*` helpers sign in a persona and create an invited member through the owner's API for later suites.
- **Depends On:** TASK-033, TASK-035, TASK-049
- **Regression Checks:** `session-e2e`, `session-ui-gate`, `auth-tests`, `invite-tests`, `project-check`
- **Visual Contract:** `/sign-in`, `/invite`, `/reset-password`: white page, wordmark, one card ≤ 400 px, labelled fields, one indigo button. States: idle, submitting, neutral error, rate limited, success, access removed. Rejected if sign-up, social login, a dark panel, illustration or gradient appears, or copy reveals whether an account exists.
- **Done when:** Playwright proves sign-in; wrong password and suspended member showing the same message; invite accept and invalid invite; reset with an owner-issued link; the `next` round trip with an external `next` ignored; sign-out leaving no cached `/api/v1/me` data; no token in `location.search`, `localStorage` or `sessionStorage`; the UI gate passes on each page and state.
- **Verification:** `e2e:session`, `gate:session`, `int:auth`, `int:invite`, `project-check`
- **Reopen Conditions:** A token reaches a query string, storage or log, or a signed-out browser shows cached private data.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Public sign-up, MFA/passkeys (Batch 09), email delivery, sign-in audit, profile settings, shell chrome
- **Escalation Conditions:** The Better Auth client cannot reach the plugin endpoints unchanged; resolve through Lane 1 with plain `fetch`.

**Deferred Final Deployment Phase (formerly Batch 00b — deferred until local
development across Batches 01–08 completes per `DEC-030`).** Executed only at
the very end of the roadmap after 100% local full-stack development (`Batch 00a`
+ `Batches 01–08`) is finished and verified locally. Needs owner approval to
provision Cloudflare staging/production resources and deploy, confirming active
Workers Paid status in the Cloudflare Billing page (`DEC-012`), and switching
the repository to `PRIVATE` per `DEC-006`.
Staging checks use a dedicated smoke script; `RELEASE.md`, `release-check` and
`production-gate` stay reserved for production.

### TASK-013: Staging environment, deploy workflow and smoke script
- **Requirement:** AC-19 (constraints: AC-20, DEC-006, DEC-012, DEC-030, `docs/spec/10` §Route and binding plan)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `wrangler`, `github-actions`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`, `scripts/**`, `OBSERVABILITY.md`, `docs/evidence/**`, `STATUS.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`
- **Canonical Contract Owners:** `platform.environments`, `delivery.deploy`
- **Blocked by:** Completion of 100% local full-stack development across `Batches 01–08` (`DEC-030`), owner deploy approval, Cloudflare Billing page confirmation for Workers Paid (`DEC-012`), repository switch to PRIVATE (`DEC-006`)
- **Accepted Invariants:** Staging has its own Worker, D1, R2 and secrets; synthetic data only; preview and `workers.dev` hosts enforce the same routing and authorization; when hosted resources are created in this Final Deployment Phase, D1 and R2 provision in Asia-Pacific via `--location apac` (`locationHint: "apac-se"` if Durable Objects are adopted) and hosted `wrangler.jsonc` enables `observability.enabled: true` and `observability.traces.enabled: true` (`DEC-030`).
- **Depends On:** TASK-012
- **Regression Checks:** `staging-smoke`
- **Done when:** The staging smoke script exits 0 against staging for health, routing headers and a denied unauthenticated request.
- **Verification:** `scripts/staging-smoke.sh`
- **Reopen Conditions:** A staging binding or secret is shared with another environment.
- **Rollback/Migration State:** Staging only; teardown steps recorded in `docs/evidence/`.
- **Non-Scope:** Production
- **Escalation Conditions:** Plan limits or cost exceed the owner-approved budget.

### TASK-014: Remote MCP authorization (read-only)
- **Requirement:** AC-INT-09 (constraints: AC-INT-02, AC-18, DEC-004, DEC-010, DEC-027, DEC-030, `docs/spec/07` §MCP tools and transports)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `better-auth-security`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `packages/shared/**`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `apps/web/tests/integration/**`, `docs/evidence/**`, `DECISIONS.md`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `integration.mcp`, `identity.oauth`
- **Blocked by:** TASK-013 (deferred to Final Deployment Phase per `DEC-030`; local `stdio`/localhost MCP grant & D1 revocation tests run locally during `Batch 05`)
- **Accepted Invariants:** The MCP endpoint and its OAuth metadata run inside the single Worker; grants and immediate next-request revocation are D1-backed with zero KV grace period across Web/CLI/MCP and proposal-only MCP guardrails (`403 FORBIDDEN` on high-risk actions per `DEC-027`); adopting a KV-backed OAuth provider or a second Worker requires a new `DECISIONS.md` entry first; negotiated protocol versions are recorded per tested client.
- **Depends On:** TASK-013
- **Regression Checks:** `mcp-auth-tests`
- **Done when:** Integration tests cover discovery, audience mismatch, revoked grant and scope denial; one pinned MCP client completes authenticated read-only calls against staging, recorded in `docs/evidence/`.
- **Verification:** `pnpm test --project integration mcp`
- **Reopen Conditions:** A tool call succeeds after grant revocation.
- **Rollback/Migration State:** Staging only
- **Non-Scope:** Write tools, local stdio bridge (Batch 05)
- **Escalation Conditions:** No supported client works with the single-Worker design.

### TASK-015: D1 + R2 restore rehearsal and cost estimate
- **Requirement:** AC-20 (constraints: `DEC-017`, `DEC-021`, `DEC-027`, `DEC-030`, `docs/spec/10` §Recovery and releases, §Observability and operating budget)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `cloudflare`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `scripts/**`, `docs/evidence/**`, `OBSERVABILITY.md`, `docs/spec/12-acceptance-and-traceability.md`, `CODEMAP.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** `operations.recovery`, `operations.cost`
- **Blocked by:** TASK-013 (deferred to Final Deployment Phase per `DEC-030`)
- **Accepted Invariants:** Restore targets an isolated database and bucket using the weekly encrypted D1 export, SHA-256 checksum manifest, and physical immutable copies of referenced active R2 objects (`DEC-017`, `DEC-021`, `DEC-027`); jobs and notifications stay paused; revoked credentials and share links stay revoked after restore; no external effect is replayed.
- **Depends On:** TASK-013
- **Regression Checks:** `restore-rehearsal`
- **Done when:** A timed restore of the encrypted D1 export, SHA-256 checksum manifest, and physical immutable R2 object copies is recorded against the accepted weekly backup policy (`12` weekly backups, `RPO <= 7 days`, `RTO <= 4 hours` per `DEC-017`, `DEC-021`, and `DEC-027`), and measured staging usage produces a monthly cost estimate the owner reviews.
- **Verification:** `scripts/restore-rehearsal.sh` against staging, evidence in `docs/evidence/`
- **Reopen Conditions:** Restore reactivates a revoked credential or link.
- **Rollback/Migration State:** Isolated copies only
- **Non-Scope:** Production backups
- **Escalation Conditions:** Recovery objectives cannot be met on the chosen plan.

Local Batches 02–08 in `docs/spec/09` get their contracts when the previous
batch reaches its last wave; `TASK-013`–`015` and `Batch 09` hosted release
gates execute in the Deferred Final Post-Development Deployment Phase
(`DEC-030`).

## Done

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), and [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`).
