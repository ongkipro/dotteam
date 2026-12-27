# Tasks — dotteam

Updated: 2026-12-27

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

**Batch 04 — Client Project Journey (closed locally, `TASK-109` `PASS` on `a57d933`).** Tranche A (`TASK-096`–`099`) is archived in [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md), Tranche B1 (`TASK-100`–`105`) in [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md), and Tranche B2 (`TASK-106`–`109`, `REPAIR-B04-SNAPSHOT`, `REPAIR-B04-VISUAL`) in [`docs/archive/TASKS-2026-12-26.md`](docs/archive/TASKS-2026-12-26.md). Evidence: [`docs/evidence/batch-04/summary.md`](docs/evidence/batch-04/summary.md).

Batch 03 is done and archived in [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) and [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md).

Verification shorthand, expanded literally by `p1` into one `delivery-ledger
record --check <name> --command '<cmd>'` per token: `int:<f>` → check
`<f>-tests`, `heavy-run --lock dotteam-env -- pnpm test --project integration
<f>`; `unit:<f>` → `<f>-unit`, `pnpm test --project unit <f>`; `e2e:<f>` →
`<f>-e2e`, `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright
test <f>`; `gate:<f>` → `<f>-ui-gate`, `heavy-run --lock dotteam-env -- node
apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/<f>`; `project-check` →
`heavy-run --lock dotteam-env -- project-check --full .`; `codemap-check` →
`codemap --root . --check`; `typecheck` → `pnpm typecheck`; `lint` → `pnpm
lint`; `cli:<f>` → `<f>-cli-tests`, `pnpm --dir packages/cli test <f>`. The UI gate is `ui-audit check --surface admin --contract
design/admin-contract.json` (including geometry) on each snapshot at its own
width, 390/1366/1536 px (`DEC-031` (7)). Each wave ends with `project-check`,
`codemap-check`, `delivery-ledger --repo . verify` and `ci-local`; integration
and browser suites never run together (A7).

**Batch 05 — Integrations (Tranche A `TASK-122`–`127` in execution; owner start command given 2026-12-27).** Tranche B (`TASK-128`–`133`, Waves 5.4–5.5), decisions (`B05-L1-01`–`10`, `B05-L2-01`–`06`), carries, and spec 12 mapping are staged in [`docs/research/2026-12-26-batch-05-tranche-b.md`](docs/research/2026-12-26-batch-05-tranche-b.md) and move verbatim into `TASKS.md` after Tranche A archives.

**Hybrid Messages (`DEC-033` & `DEC-034` Accepted — reserved `TASK-110`–`121`, staged after Batch 05).** Full technical entry decisions (`HM-L1-01`–`05`, `HM-L2-01`–`02`) and contracts (`TASK-110`–`121`, with `TASK-110` pinning `Depends On: TASK-109, TASK-133` plus explicit owner start authorization) are staged in [`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md) and move verbatim into `TASKS.md` immediately after `TASK-133` closes `PASS` and Batch 05 archives (before Batch 06); the 2026-12-27 start command covers `TASK-110`, so no separate go-ahead is needed. `TASK-117` DMs remain `DEFERRED` unless separately authorized with oversight, disclosure, and retention evidence.

### REPAIR-E2E-SHARDS: Run the Playwright suite in isolated parallel shards
- **Requirement:** AC-17 (constraints: `DEC-029`, `DEC-031` (7))
- **Risk Level:** R2
- **Job:** repair
- **Capability:** `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/playwright.config.ts`, `apps/web/vite.config.ts`, `apps/web/tests/e2e/**`, `apps/web/scripts/benchmark-client-journey.mjs`, `AGENTS.md`, `CODEMAP.md` (updated by orchestrator at integration)
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/**`
- **Canonical Contract Owners:** `delivery.e2e-runner`
- **Accepted Invariants:** One runner builds once, then starts N Playwright processes side by side; each has its own port, `BETTER_AUTH_URL`, local D1/R2 state directory and result directory, freshly prepared and seeded as today. Every test runs exactly once: the runner compares the executed tests with `playwright test --list` and fails on any missing, repeated, skipped or failed test. `retries: 0`, one worker per process, the assertions, thresholds and synthetic fixtures do not change. A plain `playwright test <spec>` keeps working on port 4173 with the same defaults. Two shards never write the same UI gate snapshot group.
- **Depends On:** TASK-109
- **Regression Checks:** `e2e-shards`, `ui-gate-root-e2e`, `typecheck`, `lint`
- **Done when:** The sharded run passes every listed test at least twice in a row, writes the same 814 snapshot names as the one-process run, and takes under 5 minutes; a planted failing test, a planted skipped test and a crashed shard each make the runner exit non-zero.
- **Verification:** `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/run-shards.mjs` (`e2e-shards`), `e2e:ui-gate-root`, `typecheck`, `lint`
- **Reopen Conditions:** A test passes only in one of the two modes, a shard reads another shard's state, or a test is lost from the count.
- **Rollback/Migration State:** Revert the files; no data.
- **Non-Scope:** Test content, integration tests, CI, the UI gate.
- **Escalation Conditions:** A spec depends on state left by another spec; give it its own fixture without weakening it (Lane 1).

### REPAIR-UI-DIALOG-CONTROLS: One pinned-footer dialog frame, mobile control sizes and state tokens
- **Requirement:** AC-17 (constraints: `DEC-029`, `docs/spec/03` control sizes and component states)
- **Risk Level:** R2
- **Job:** repair
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/ui/{button,checkbox,input,select,sheet,tabs,dialog,responsive-dialog}.tsx`, `apps/web/src/components/coordination/assign-comment-dialog.tsx`, `apps/web/src/app/features/**/*.tsx` (dialog frames, their bodies and callers only), `apps/web/tests/e2e/**`, `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/app/api/**`, `packages/**`, `design/admin-contract.json`, `apps/web/tests/e2e/ui-gate.mjs`
- **Canonical Contract Owners:** `ui.responsive-dialog`
- **Accepted Invariants:** One shared frame in `responsive-dialog.tsx` replaces the copied frame classes: full screen below 768 px, centered from `md`; the body alone scrolls, title, errors and footer stay visible. Titles, copy, form fields, write calls, idempotency keys, focus return and Escape behave as before. Below 768 px Select, Input, Tabs, Checkbox and the Sheet close button have a target of at least 44 px and 16 px field text; from `md` the 36 px geometry is unchanged. Primary hover and pressed use the opaque brand tokens, secondary and outline pressed use muted; the active tab differs by more than a shadow.
- **Depends On:** TASK-109
- **Regression Checks:** `dialog-footer-e2e`, `ui-suite`, `ui-gate-all`, `typecheck`, `lint`
- **Done when:** With 16 owned projects the Suspend dialog shows its title, `Cancel` and `Suspend` at 390×844 and 390×600 without scrolling, and every dialog on the shared frame passes the same check; the existing browser suite passes with no weakened assertion; the UI gate has 0 `FAIL` at 390, 768, 1366 and 1536 px.
- **Verification:** `e2e:dialog-footer`, the whole Playwright suite (`ui-suite`), the UI gate over its snapshots (`ui-gate-all`), `typecheck`, `lint`
- **Reopen Conditions:** A footer leaves the viewport, or desktop geometry changes.
- **Rollback/Migration State:** Revert the files; no data.
- **Non-Scope:** Copy, layout of the screens behind the dialogs, new features.
- **Escalation Conditions:** A dialog cannot use the shared frame without changing its behavior; leave it and report (Lane 2).

### TASK-122: Shared integration contracts, OpenAPI 3.1.2 generator and migration `0008`
- **Requirement:** AC-11 (constraints: AC-18, AC-INT-01, AC-INT-02, `DEC-027`, `DEC-029`, `DEC-031`, `DEC-032` (9))
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `openapi-spec`, `workers-best-practices`, `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/integrations.ts`, `packages/shared/src/contracts/activity.ts`, `packages/shared/src/contracts/github-evidence.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/src/db/integrations-schema.ts`, `apps/web/src/db/schema.ts`, `apps/web/drizzle/**`, `apps/web/tests/unit/integrations-contract*.test.ts`, `apps/web/tests/integration/integrations-schema*.test.ts`, `docs/evidence/task-122/**`, `CODEMAP.md` (updated by orchestrator at integration)
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/auth.ts`, `apps/web/worker/public-journey.ts`
- **Canonical Contract Owners:** `shared.integrations`, `db.integrations`, `api.openapi`
- **Accepted Invariants:** Per `B05-L1-02`, `B05-L1-03`, `B05-L1-05`, `B05-L1-10`: sole migration `0008` writer (additive only, zero parent table rebuilds per `B03-L1-03`; note `audit_event.transport` CHECK in `apps/web/src/db/schema.ts:83` already allows `'web', 'cli', 'mcp', 'github'`, and `task_evidence.version` already exists in `apps/web/src/db/execution-schema.ts:283` so migration `0008` only adds `task_evidence_provenance` with nullable `accepted_at` / `accepted_by_user_id`). Creates: `personal_access_token` (unique `token_hash`, `token_prefix`, `user_id`, `created_by_user_id`, `transport_scope` `'cli'|'mcp'|'both'`, `scopes_json`, `status` `'active'|'revoked'`, mandatory `expires_at` default `30` days / `1`–`90` days max, nullable `last_used_at`, revoke stamp, `version`, `last_mutation_id`), `github_repo_mapping` (lowercased `repo_full_name` with `CHECK (repo_full_name = lower(repo_full_name))`, partial unique active index, `allowed_events_json`, `created_by_user_id`, revoke stamp, `version`, `last_mutation_id`), `integration_receipt` (unique `(provider, delivery_id)`, `attached_count`, outcome enum `'attached'|'duplicate'|'out_of_order'|'unmapped'|'ignored'`), and `task_evidence_provenance` (unique `task_evidence_id` FK `task_evidence`, `task_id` FK `task`, `provider`, `repo_full_name`, namespaced `external_id` `'pr:<num>'|'check:<id>'`, `head_sha` nullable, `event_type`, `source_actor`, `source_state` `'open'|'closed'|'merged'|'passed'|'failed'|'pending'|'cancelled'|'skipped'|'neutral'|'timed_out'|'action_required'|'stale'`, `source_updated_at`, `delivery_id`, nullable `accepted_at` / `accepted_by_user_id`, plus durable unique index `(task_id, provider, repo_full_name, external_id, source_state, source_updated_at)` surviving 30-day receipt purge). Exact PAT scope allowlist (`PAT_SCOPES`, deny-by-default exact `METHOD /path` pairs — ZERO wildcards!): `GET /api/v1/me` is allowed for any valid active PAT with `transport_scope` in `('cli', 'both')` (returning caller identity, role, scopes, and expiry only); `projects:read` (`GET /api/v1/projects`, `GET /api/v1/projects/summary`, `GET /api/v1/projects/:projectId`, `GET /api/v1/projects/:projectId/milestones`, `GET /api/v1/projects/:projectId/baselines`, `GET /api/v1/projects/:projectId/health`, `GET /api/v1/projects/:projectId/handovers`, `GET /api/v1/handovers/:handoverId`, `GET /api/v1/projects/:projectId/dependencies`, `GET /api/v1/team-workspaces`, `GET /api/v1/team-workspaces/:teamId`, `GET /api/v1/calendar`), `tasks:read` (`GET /api/v1/projects/:projectId/tasks`, `GET /api/v1/tasks/:taskId`, `GET /api/v1/tasks/:taskId/activity`, `GET /api/v1/tasks/:taskId/comments`, `GET /api/v1/projects/:projectId/blockers`, `GET /api/v1/projects/:projectId/people`, `GET /api/v1/me/work`, `GET /api/v1/search`), `updates:read` (`GET /api/v1/updates`, `GET /api/v1/updates/:updateId`, `GET /api/v1/updates/:updateId/comments`, `GET /api/v1/projects/:projectId/updates`, `GET /api/v1/projects/:projectId/updates/suggestions`, `GET /api/v1/checkins/today`, `GET /api/v1/checkins`, `GET /api/v1/inbox`, `GET /api/v1/inbox/unread-count`), `reports:read` (`GET /api/v1/weekly-summary`, `GET /api/v1/checkins/missing`), `client:preview` (`GET /api/v1/projects/:projectId/client`, `GET /api/v1/projects/:projectId/client/preview`), `tasks:write` (`POST /api/v1/projects/:projectId/tasks`, `PATCH /api/v1/tasks/:taskId`, `PUT /api/v1/tasks/:taskId/assignee`, `POST /api/v1/tasks/:taskId/transitions` excluding `done` and `canceled`, `POST /api/v1/tasks/:taskId/blockers`, `PATCH /api/v1/blockers/:blockerId`, `POST /api/v1/tasks/:taskId/comments`, `POST /api/v1/tasks/:taskId/evidence` never accept), and `updates:write` (`POST /api/v1/projects/:projectId/updates`, `PATCH /api/v1/updates/:updateId`, `POST /api/v1/updates/:updateId/post`, `PUT /api/v1/checkins/today`, `POST /api/v1/updates/:updateId/comments`). Strictly excludes `admin:*`, `members:*`, `teams:*`, `milestones:verify`, `baselines:approve`, `client:publish`, `client:revoke`, `finance:*`, `evidence:accept`, and `tasks:approve`. All timestamps use `DEC-029` `strftime` UTC ISO text checks. `scripts/generate-openapi.mjs` outputs deterministic `docs/openapi.json` (`"openapi": "3.1.2"`) using Zod `4.6.7` native `z.toJSONSchema()` with zero new npm dependencies, registering all Batch 05 integration routes including `POST /api/v1/integrations/github-mappings` (returning `{ mapping, webhookUrl, webhookSecret }` on `201`) and `POST /api/v1/integrations/github-mappings/:id/reveal-secret`; OpenAPI declares `security: []` on `/api/health` and `/p/*`, `bearerAuth` (`mcp`/`both`) on `/mcp`, and `githubHmacSignature` header scheme (`security: []` for bearer/cookie) on `/api/webhooks/github/:mappingId`.
- **Depends On:** TASK-109
- **Regression Checks:** `integrations-contract-unit`, `integrations-schema-tests`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Done when:** Migration `0008` applies cleanly to fresh and upgraded test D1 with every CHECK/UNIQUE/FK (including durable replay uniqueness) verified; Zod contracts accept only the 7 exact `PAT_SCOPES` and reject unknown fields, unbounded expiry, and disallowed scopes; `node scripts/generate-openapi.mjs --check` exits 0 deterministically.
- **Verification:** `unit:integrations-contract`, `int:integrations-schema`, `node scripts/generate-openapi.mjs --check` (`openapi-check`), `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** Existing `task_evidence` or parent table is rebuilt, a disallowed scope passes schema validation, or OpenAPI output drifts across runs.
- **Rollback/Migration State:** Additive only on local synthetic D1; deleting `apps/web/.wrangler/state` to reset local dev DB requires explicit owner approval.
- **Non-Scope:** Guard wiring, PAT auth middleware, MCP SDK install (`TASK-125`), UI screens.
- **Escalation Conditions:** Drizzle snapshot disagrees with partial unique index; hand-edit with header comment and pin via `sqlite_master` test (Lane 1).

### TASK-123: Guard v5, deny-by-default REST PAT auth, atomic revoke cascade and pre-mounted sub-apps
- **Requirement:** AC-02 (constraints: AC-11, AC-INT-02, `DEC-022`, `DEC-027`, `DEC-029`, `DEC-031`, `DEC-032` (9))
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `better-auth-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/guarded-columns.ts`, `apps/web/src/db/guarded-root-conditions.ts`, `apps/web/src/lib/auth/pat-token.ts`, `apps/web/src/lib/auth/pat-auth.ts`, `apps/web/src/lib/integrations/pat-commands.ts`, `apps/web/src/lib/integrations/github-mapping-commands.ts`, `apps/web/src/lib/integrations/github-signature.ts`, `apps/web/src/lib/offboarding/member-commands.ts`, `apps/web/src/lib/jobs/outbox-dispatch.ts`, `apps/web/src/lib/jobs/ephemeral-retention-cleanup.ts`, `apps/web/worker/auth.ts`, `apps/web/worker/index.ts`, `apps/web/worker/integrations.ts`, `apps/web/worker/activity.ts`, `apps/web/worker/github-webhook.ts`, `apps/web/worker/mcp.ts`, `apps/web/tests/helpers/isolation-routes-*.ts`, `apps/web/tests/unit/pat-token*.test.ts`, `apps/web/tests/unit/github-signature*.test.ts`, `apps/web/tests/integration/pat-auth*.test.ts`, `apps/web/tests/integration/pat-commands*.test.ts`, `apps/web/tests/integration/d1-mutation*.test.ts`, `apps/web/tests/integration/member-admin*.test.ts`, `apps/web/tests/integration/jobs-*.test.ts`, `apps/web/tests/integration/cross-team-isolation-routes*.test.ts`, `docs/evidence/task-123/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `identity.pat`, `data.mutation-guard-v5`
- **Accepted Invariants:** Per `B05-L1-04`, `B05-L1-05`, `B05-L1-10`, `B05-L1-07`: `dtp_<43-char base64url>` tokens hashed with SHA-256 (malformed prefix/length fails `401 AUTH_REQUIRED` with zero D1 read; valid shape runs single primary D1 join requiring active unexpired `personal_access_token` AND active `member`). Bearer header NEVER falls back to cookie session; query-string tokens (`?token=`, `?access_token=`, `?pat=`) rejected `401` even alongside a valid cookie; non-browser Bearer without `Origin` allowed, mismatched `Origin` rejected `403 ORIGIN_MISMATCH`. **Global strict dry-run gate (`TASK-123` middleware on `/api/v1/*`, before handlers AND before `last_used_at` update):** if `?dryRun` or `X-Dotteam-Dry-Run` is present on ANY request, reject with `422 VALIDATION_FAILED` unless the value is exact `"1"` AND the `METHOD /path` matches one of the 6 allowlisted dry-run mutations (`POST /api/v1/projects/:projectId/tasks`, `PATCH /api/v1/tasks/:taskId`, `POST /api/v1/tasks/:taskId/transitions`, `POST /api/v1/projects/:projectId/updates`, `PUT /api/v1/checkins/today`, `POST /api/v1/tasks/:taskId/blockers`); valid dry-run requests set `c.set("dryRun", true)` and skip updating `personal_access_token.last_used_at`. **Deny-by-default REST scope enforcement:** middleware on `/api/v1/*` checks `principal.authKind === 'pat'` against the exact `METHOD /path` route-to-scope map (zero wildcards!) from `TASK-122`; `GET /api/v1/me` is allowed for any valid active PAT with `'cli'|'both'`. Any undeclared route, mismatched `transport_scope` (REST requires `'cli'|'both'` and audits `transport = 'cli'`; `/mcp` requires `'mcp'|'both'` and audits `transport = 'mcp'` — never trusting a client transport header), or high-risk operation (PAT/member/team/role admin, milestone verify, baseline approve, health override, client publish/revoke, archive, `jobs` run, file tombstone, hard purge, evidence accept, task transition to `done`/`canceled`) returns `403 FORBIDDEN`. PAT issuance guards target `member.status = 'active'` inside the same D1 batch. Owns shared `apps/web/src/lib/integrations/github-signature.ts` (HKDF-SHA-256 per-mapping secret derivation from `GITHUB_WEBHOOK_MASTER_SECRET` + `mapping.id`, failing closed `503` when unset, plus constant-time Web Crypto `HMAC-SHA256` verification; imported read-only by `TASK-124` and `TASK-128`); `github-mapping-commands.ts` normalizes `repo_full_name` with `.trim().toLowerCase()` before validation and insert. Member **suspend AND remove** (`member-commands.ts`) revoke ALL active PATs with ONE set-based statement (`UPDATE "personal_access_token" SET "status" = 'revoked', ... WHERE "user_id" = ? AND "status" = 'active' AND EXISTS (SELECT 1 FROM "member" WHERE "id" = ? AND "last_mutation_id" = ?)`) — PAT count never blocks offboarding! Update `READY_EVIDENCE_PREDICATE` (`apps/web/src/db/guarded-root-conditions.ts:1044`) to exclude any `task_evidence` row whose `task_evidence_provenance.accepted_at IS NULL` so unaccepted GitHub candidate evidence cannot satisfy the `In review` gate (`DEC-022`). Guard v5 allowlists `personal_access_token` and `github_repo_mapping` roots; `outbox-dispatch.ts` classifies `personal_access_token` (`owner`) and `github_repo_mapping` (`project`). `ephemeral-retention-cleanup.ts` deletes `integration_receipt` older than `30 days` without touching `task_evidence_provenance` or `audit_event`. Pre-mounts empty `integrationsApi`, `activityApi`, `githubWebhookApp`, and `mcpApp` once in `worker/index.ts` (note `apps/web/wrangler.jsonc` `run_worker_first` already includes `"/mcp"` and `"/mcp/*"`).
- **Depends On:** TASK-122
- **Regression Checks:** `pat-token-unit`, `github-signature-unit`, `pat-auth-tests`, `pat-commands-tests`, `d1-mutation-tests`, `member-admin-tests`, `jobs-outbox-dispatch-tests`, `cross-team-isolation-routes-tests`, `typecheck`, `lint`
- **Done when:** Unit/integration tests verify: malformed token does zero D1 queries (query-spy = 0); `?token=dtp_...` returns `401` with and without a valid cookie; invalid Bearer never falls back to cookie; foreign `Origin` returns `403`; `projects:read`-only PAT calling `GET /api/v1/projects/:id/client/preview` or `GET /api/v1/projects/:id/tasks` returns `403`; `GET /api/v1/me` succeeds for any valid `'cli'|'both'` PAT; `?dryRun=true` and `POST /api/v1/projects/:id/client/publish?dryRun=1` (cookie or PAT) return `422` with zero writes and unchanged `last_used_at`; undeclared REST route, `mcp`-only PAT on REST, and `tasks:write` PAT transitioning to `done` all return `403`; `pat-commands` / `github-mapping-commands` reject inactive target users and duplicate active repos neutrally (`409` without hidden project details); `github-signature` unit tests prove deterministic per-mapping HKDF derivation, cross-mapping secret mismatch, constant-time HMAC verification, and fail-closed behavior when master secret is unset; member suspend AND soft-remove revoke 60+ active PATs atomically in one batch (asserting `personal_access_token.status = 'revoked'` rows in D1); unaccepted `task_evidence_provenance` (`accepted_at IS NULL`) blocks `In progress → In review` (`422`); 31d `integration_receipt` purges cleanly; all four empty sub-apps mount behind Worker-first routing.
- **Verification:** `unit:pat-token`, `unit:github-signature`, `int:pat-auth`, `int:pat-commands`, `int:d1-mutation`, `int:member-admin`, `int:jobs-outbox-dispatch`, `int:cross-team-isolation-routes`, `typecheck`, `lint`
- **Reopen Conditions:** Any route accepts a query-string token, skips PAT scope checks, falls back from invalid Bearer to cookie, fails to suspend with >50 PATs, or lets unaccepted webhook evidence satisfy `In review`.
- **Rollback/Migration State:** Revoke all PAT rows; disable Bearer branch in `worker/auth.ts`.
- **Non-Scope:** Tool handlers (`TASK-125`), webhook parsing (`TASK-128`), CLI (`TASK-126`), UI (`TASK-130`–`131`).
- **Escalation Conditions:** `member` composite batch statement count exceeds D1 limits; keep the single set-based PAT `UPDATE` statement (Lane 1).

### TASK-124: Integrations API, Activity Audit Log API and strict side-effect-free `--dry-run`
- **Requirement:** AC-11 (constraints: AC-INT-01, AC-INT-03, AC-INT-08, AC-INT-12, `DEC-027`, `DEC-029`, `DEC-031`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `workers-best-practices`, `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/integrations.ts`, `apps/web/worker/activity.ts`, `apps/web/worker/tasks.ts`, `apps/web/worker/blockers.ts`, `apps/web/worker/updates.ts`, `apps/web/src/lib/integrations/dry-run.ts`, `apps/web/src/lib/integrations/activity-read.ts`, `apps/web/src/lib/integrations/github-mapping-read.ts`, `apps/web/src/lib/integrations/pat-commands.ts`, `apps/web/src/lib/integrations/github-mapping-commands.ts`, `apps/web/tests/integration/integrations-api*.test.ts`, `apps/web/tests/integration/activity-api*.test.ts`, `apps/web/tests/integration/dry-run*.test.ts`, `docs/evidence/task-124/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/auth.ts`, `apps/web/worker/index.ts`, `apps/web/worker/public-journey.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `api.integrations`, `api.activity`, `api.dry-run`
- **Accepted Invariants:** Per `B05-L1-06`, `B05-L2-01`, `B05-L2-03`: `integrationsApi` exposes `owner`-only PAT list/create/revoke (returning plaintext `dtp_...` once on `201`, never in list/audit) and `owner` + scoped `Director`/`CTO` GitHub repo mapping list/create/revoke (`Staff` `403`, hidden project `404`, active-repo collision returns neutral `409 VERSION_CONFLICT` without revealing another project's ID/name). `POST /api/v1/integrations/github-mappings` and `POST /api/v1/integrations/github-mappings/:id/reveal-secret` share the **exact same role + project scoping as create/revoke** (`owner` + scoped `Director`/`CTO`; `Staff` returns `403 FORBIDDEN`; hidden or absent mapping returns `404 NOT_FOUND` **before** checking revoked state; ALL PAT actors return `403 FORBIDDEN` via the deny-by-default PAT middleware). On a visible mapping whose `status === 'revoked'`, `POST /api/v1/integrations/github-mappings/:id/reveal-secret` returns `422 VALIDATION_FAILED` with zero secret returned and zero reveal audit row. Creating a GitHub mapping returns `{ mapping, webhookUrl, webhookSecret }` once on `201`: `POST /api/v1/integrations/github-mappings` checks `GITHUB_WEBHOOK_MASTER_SECRET` **before any D1 write** (if unset, returns `503` with zero `github_repo_mapping` or `audit_event` rows written), and both create and `reveal-secret` call the shared `TASK-123` HKDF helper (`apps/web/src/lib/integrations/github-signature.ts`, read-only import), return `503` when `GITHUB_WEBHOOK_MASTER_SECRET` is unset, send `Cache-Control: private, no-store`, never store/log the secret, and never include `webhookSecret` in list responses; `reveal-secret` writes exactly one `audit_event` (`github_mapping.secret_revealed`, zero secret value) and implements the OpenAPI contract registered in `TASK-122`. `activityApi` exposes cursor-paginated `audit_event` rows scoped strictly to visible records (`owner` org-wide; `Director`/`CTO` visible projects only — org-level non-project events such as `personal_access_token`, `member`, and `team` are `owner`-only; `Staff` `403`), applying **server-side per-action field allowlists** (never passing raw `payload_json` through, zero secrets/tokens/hashes/raw bodies), filters (`transport`, `resourceType`, WIB date range), and signed cursors bound to actor/role/filters. **Strict dry-run guard:** `?dryRun=1` or `X-Dotteam-Dry-Run: 1` runs full auth, scope ceiling, validation, transition rules, and `expectedVersion` checks on the 6 supported mutations (`POST /projects/:id/tasks`, `PATCH /tasks/:id`, `POST /tasks/:id/transitions`, `POST /projects/:id/updates`, `PUT /checkins/today` in `worker/updates.ts`, `POST /tasks/:id/blockers`) with **strictly ZERO D1 writes** (including NOT updating `personal_access_token.last_used_at`, `audit_event`, `outbox_event`, `mutation_receipt`, `notification`, or domain rows). Sending `?dryRun` / `X-Dotteam-Dry-Run` with ANY value other than `"1"` (e.g. `true`, `0`) OR on ANY unsupported mutating route (enforced globally by the `TASK-123` `/api/v1/*` middleware before handlers and before `last_used_at`) returns **`422 VALIDATION_FAILED`** with zero writes!
- **Depends On:** TASK-123
- **Regression Checks:** `integrations-api-tests`, `activity-api-tests`, `dry-run-tests`, `openapi-check`, `typecheck`, `lint`
- **Done when:** Integration tests prove `owner`-only PAT issuance, Director/CTO scoping, neutral `409` on hidden repo mapping collision, Staff `403`, `owner` and scoped `Director`/`CTO` mapping create returning `{ mapping, webhookUrl, webhookSecret }` with `Cache-Control: private, no-store`, `webhookSecret` absent from mapping list responses and audit rows, mapping create when `GITHUB_WEBHOOK_MASTER_SECRET` is unset returning `503` with zero `github_repo_mapping` or `audit_event` rows written, `POST /api/v1/integrations/github-mappings/:id/reveal-secret` returning `Staff` `403`, hidden/absent mapping `404`, PAT `403`, visible revoked mapping `422` (no secret, no audit row), unset `GITHUB_WEBHOOK_MASTER_SECRET` `503`, and for active visible mappings returning `{ webhookSecret }` with `private, no-store` and exactly one `github_mapping.secret_revealed` audit row containing zero secret bytes, server-side allowlisted JSON responses on `GET /api/v1/activity` (zero secret/hash keys in raw JSON, org-level events hidden from Director/CTO), cursor scope binding, zero-row D1 side effects (and unchanged `last_used_at`) across every supported dry-run route, `422` refusal on `?dryRun=true` or `?dryRun=1` sent to unsupported mutations (e.g. mapping create), and `node scripts/generate-openapi.mjs --check` passing.
- **Verification:** `int:integrations-api`, `int:activity-api`, `int:dry-run`, `node scripts/generate-openapi.mjs --check` (`openapi-check`), `typecheck`, `lint`
- **Reopen Conditions:** A dry-run writes any row or updates `last_used_at`, an unknown dry-run parameter commits a write, or Activity JSON leaks a hash/secret/org-only event.
- **Rollback/Migration State:** Return `404` from handlers; keep stored rows intact.
- **Non-Scope:** `/mcp` (`TASK-125`), GitHub webhook POST (`TASK-128`), `packages/cli` (`TASK-126`), UI (`TASK-130`–`131`).
- **Escalation Conditions:** Dry-run validator diverges from real mutation guard; share pure precondition helpers instead of duplicating logic (Lane 1).

### TASK-125: Stateless Worker `/mcp` endpoint (`@modelcontextprotocol/server@2.6.0`, MCP `2026-07-28`)
- **Requirement:** AC-11 (constraints: AC-18, AC-INT-02, AC-INT-06, AC-INT-07, AC-INT-09, `DEC-027`, `DEC-031`, `DEC-032` (9))
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `workers-best-practices`, `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/package.json`, `pnpm-lock.yaml`, `apps/web/tsconfig.worker.json`, `apps/web/worker/mcp.ts`, `apps/web/src/lib/mcp/**`, `apps/web/tests/integration/mcp-endpoint*.test.ts`, `docs/evidence/task-125/**`, `CODEMAP.md` (updated by orchestrator at integration)
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/auth.ts`, `apps/web/worker/index.ts`, `apps/web/worker/public-journey.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `integration.mcp-local`
- **Accepted Invariants:** Per `B05-L1-01`, `B05-L1-08`, `B05-L1-10`: sole lockfile writer in Wave 5.2; exact-pin `@modelcontextprotocol/server@2.6.0` and `@modelcontextprotocol/core@2.6.0` (devDep `@modelcontextprotocol/client@2.6.0`); do NOT install `@modelcontextprotocol/sdk` v1 or `@modelcontextprotocol/hono` (`hono@^4` peer conflicts with `hono@5.0.3`). Mount **`createMcpHandler(factory, { legacy: "reject" })`** (verified in `@modelcontextprotocol/server@2.6.0/dist/index.mjs:1138` to serve the exact `2026-07-28` revision without falling back to 2025-era serving; no sessions, no standalone GET SSE stream, no Durable Objects) on pre-mounted `mcpApp`. Require Bearer PAT with `transport_scope` in `('mcp', 'both')` (audit `transport = 'mcp'`; reject `cli`-only PAT with `403`). Filter `tools/list` AND enforce `tools/call` against live D1 membership + `PAT_SCOPES` ceiling (`projects:read`, `tasks:read`, `updates:read`, `reports:read`, `tasks:write`, `updates:write`). Wrap returned text fields in structured data marking `untrustedContent: true` and provenance metadata. High-risk operations (`Done`/`canceled` transition, milestone verify, baseline approve, health override, client publish/revoke, archive, PAT/role/member admin, hard purge) are excluded from `tools/list` and refused if invoked. Errors return MCP `isError: true` with domain code + `requestId`.
- **Depends On:** TASK-123
- **Regression Checks:** `mcp-endpoint-tests`, `typecheck`, `lint`, `project-check`
- **Done when:** `@modelcontextprotocol/client@2.6.0` asserts negotiated protocol revision is exactly `2026-07-28` against local `workerd` `/mcp`, confirms legacy 2025-era requests are rejected, lists only scope-permitted tools, reads/creates/updates with `expectedVersion` and `idempotencyKey`, maps domain errors to `isError: true`, refuses `cli`-only/revoked PATs and high-risk actions, and passes `pnpm build` with zero Express/Node-only bundle errors.
- **Verification:** `int:mcp-endpoint`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** Negotiated protocol is not `2026-07-28`, bundle pulls Node-only `express`/`@hono/node-server`, or a revoked/scoped-out PAT executes any tool call.
- **Rollback/Migration State:** Disable `/mcp` route handler (`404`); no schema change.
- **Non-Scope:** Remote OAuth/PKCE/`/.well-known/oauth-protected-resource` (`TASK-014`, Batch 09), Finance/Assets/Knowledge/Workflow/Messages tools.
- **Escalation Conditions:** `workerd` compatibility issue with `@modelcontextprotocol/server@2.6.0` `./_shims`; report and verify with official v2 docs (Lane 1).

### TASK-126: `packages/cli` (`@dotteam/cli`, `dotteam` binary and `mcp serve --stdio` proxy)
- **Requirement:** AC-INT-08 (constraints: AC-INT-01, AC-INT-09, `DEC-010`, `DEC-027`, `DEC-031`, `DEC-032` (9))
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `testing-engineering`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/cli/**`, `pnpm-lock.yaml`, `package.json`, `docs/evidence/task-126/**`, `CODEMAP.md` (updated by orchestrator at integration)
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `integration.cli`
- **Accepted Invariants:** Per `B05-L1-01`, `B05-L1-09`, `B05-L1-10`: serialized lockfile writer after `TASK-125`; uses native Node `>= 24` `util.parseArgs`, `fetch`, `@dotteam/shared`, and `@modelcontextprotocol/server@2.6.0` (`./stdio` `serveStdio`). Reads `DOTTEAM_TOKEN` and `DOTTEAM_API_URL` strictly from env (never CLI args, never echoed in parse-error stderr); **requires `https:` on `DOTTEAM_API_URL` except loopback (`localhost`, `127.0.0.1`, `[::1]`)** so PATs never traverse plaintext HTTP. **`dotteam mcp serve --stdio` is strictly a thin authenticated JSON-RPC proxy to `${DOTTEAM_API_URL}/mcp`** (single tool registry on Worker `/mcp` — zero duplicated tool registry or REST translation inside CLI, preserving identical scope filter, `untrustedContent: true`, high-risk exclusions, and `2026-07-28` revision). Stdout carries machine-readable JSON/Markdown/table only (or JSON-RPC only for `mcp serve --stdio`); logs/errors go to stderr. Stable exit codes: `0` ok, `1` transient/network/5xx, `2` usage/validation, `3` auth/forbidden, `4` not found/conflict. Zero interactive prompts/hangs. REST commands: `whoami`, `today`, `inbox`, `priorities`, `blockers`, `project list|show`, `task list|show|create|start|submit`, `update create`, `checkin`, `summary --weekly`, with `--dry-run` forwarding to `?dryRun=1` and `--format json|markdown|table`.
- **Depends On:** TASK-124, TASK-125
- **Regression Checks:** `dotteam-cli-tests`, `typecheck`, `lint`, `project-check`
- **Done when:** CLI tests (`packages/cli/tests/dotteam-cli.test.ts`) verify exit codes `0`–`4`, refusal of non-loopback `http://` `DOTTEAM_API_URL`, noninteractive missing-token refusal (no hang, no secret echo), `--dry-run` forwarding, JSON stdout purity, and `mcp serve --stdio` proxying cleanly to `/mcp` with `2026-07-28` negotiation and zero stdout contamination.
- **Verification:** `cli:dotteam`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** Any diagnostic prints to stdout during `--json` or `mcp serve --stdio`, a token appears in stderr/args, non-loopback HTTP is accepted, or CLI defines a second tool registry.
- **Rollback/Migration State:** Remove `packages/cli` entry from root scripts; no DB change.
- **Non-Scope:** OS keychain helper (uses env via `secrets-env run` per `DEC-032` (9)), browser PKCE login (`TASK-014`).
- **Escalation Conditions:** Root `typecheck` needs a `packages/cli` project reference; add cleanly to root `typecheck` script without touching `apps/web/tsconfig*.json` (Lane 1).

### TASK-127: Wave 1 thin CLI/MCP parity, revocation and `2026-07-28` client matrix
- **Requirement:** AC-INT-01 (constraints: AC-02, AC-11, AC-INT-02, AC-INT-03, AC-INT-04, AC-INT-08, AC-INT-09, `DEC-018`, `DEC-031`, `DEC-032` (9))
- **Risk Level:** R2
- **Job:** validation
- **Capability:** `testing-engineering`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/integration/cli-mcp-parity*.test.ts`, `docs/evidence/batch-05/mcp-client-matrix.md`, `docs/evidence/task-127/**`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/wrangler.jsonc`, `.github/**`
- **Canonical Contract Owners:** `delivery.wave-1-integration`
- **Accepted Invariants:** Exercises real Web HTTP, real `dotteam` CLI, real `mcp serve --stdio` proxy, and `@modelcontextprotocol/client@2.6.0` against local `workerd`: identical resource version and validation across transports; `--dry-run` leaves all D1 table counts and `last_used_at` identical; `24h` idempotency replay & `IDEMPOTENCY_CONFLICT`; stale `expectedVersion` conflict (`409`); immediate next-request denial after PAT revoke AND member suspend; `stdio` stdout JSON-RPC purity; asserts negotiated protocol revision `2026-07-28` and records exact tested client/SDK/protocol versions and results in `docs/evidence/batch-05/mcp-client-matrix.md`. Closes the Wave 1 thin CLI/MCP milestone (`DEC-018`).
- **Depends On:** TASK-126
- **Regression Checks:** `cli-mcp-parity-tests`, `typecheck`, `lint`
- **Done when:** All cross-transport parity, dry-run, idempotency, conflict, revocation, `2026-07-28` negotiation, and stdio-purity assertions pass locally and `mcp-client-matrix.md` records actual tested versions and outcomes (marking unexercised external clients `Not tested`).
- **Verification:** `int:cli-mcp-parity`, `typecheck`, `lint`
- **Reopen Conditions:** Web, CLI, and MCP return divergent versions/errors for the same command, or negotiated MCP revision is not `2026-07-28`.
- **Rollback/Migration State:** Not applicable (validation task).
- **Non-Scope:** Remote OAuth staging clients (`TASK-014`), GitHub webhook (`TASK-128`), UI pages (`TASK-130`–`131`).
- **Escalation Conditions:** A parity mismatch surfaces a bug in `TASK-124`–`126`; queue targeted repair task before `TASK-133` (Lane 1).

**Deferred hosted work (unchanged).**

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`), [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`) and [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md) (Batch 04 tranche B1: `TASK-100`–`TASK-105`), and [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) (`REPAIR-UI-GATE-CONCURRENCY`).
