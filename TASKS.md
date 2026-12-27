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

**Batch 05 — Integrations (Tranche A `TASK-122`–`127` in execution; owner start command given 2026-12-27; finished contracts in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md)).** Tranche B (`TASK-128`–`133`, Waves 5.4–5.5; `TASK-128` is promoted below because it depends only on `TASK-123`), decisions (`B05-L1-01`–`10`, `B05-L2-01`–`06`), carries, and spec 12 mapping are staged in [`docs/research/2026-12-26-batch-05-tranche-b.md`](docs/research/2026-12-26-batch-05-tranche-b.md) and move verbatim into `TASKS.md` after Tranche A archives.

**Hybrid Messages (`DEC-033` & `DEC-034` Accepted — reserved `TASK-110`–`121`, staged after Batch 05).** Full technical entry decisions (`HM-L1-01`–`05`, `HM-L2-01`–`02`) and contracts (`TASK-110`–`121`, with `TASK-110` pinning `Depends On: TASK-109, TASK-133` plus explicit owner start authorization) are staged in [`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md) and move verbatim into `TASKS.md` immediately after `TASK-133` closes `PASS` and Batch 05 archives (before Batch 06); the 2026-12-27 start command covers `TASK-110`, so no separate go-ahead is needed. `TASK-117` DMs remain `DEFERRED` unless separately authorized with oversight, disclosure, and retention evidence.

### REPAIR-UI-SCREENS: Repair the open UI audit findings on seven screens
- **Requirement:** AC-17 (constraints: `DEC-029`, `docs/spec/03`, `docs/spec/04`)
- **Risk Level:** R2
- **Job:** repair
- **Capability:** `admin-dashboard`, `admin-product-ux`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/{project-directory,search,calendar,project-timeline,my-work,daily-checkin,project-updates,member-admin,team-admin,project-overview,shell}/**`, `apps/web/src/components/ui/table.tsx`, `apps/web/src/components/data-table/**`, `apps/web/src/components/execution/**`, `apps/web/src/app/lib/format.ts`, `apps/web/tests/unit/**`, `apps/web/tests/e2e/**`, `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/src/app/api/**`, `packages/**`, `design/admin-contract.json`, `apps/web/src/app/features/task-detail/**`
- **Canonical Contract Owners:** `ui.data-table`
- **Accepted Invariants:** Project table headers never overlap from 768 px and truncated text stays readable by hover and focus; all six search types are visible at 390 px; busy calendar days are capped with a stated total and "Show N more"; at most one primary Verify, on the next milestone that is ready; the check-in card is collapsed until its prompt is due and never loses an unsaved note; a check-in lists at most 5 tasks before "Show all"; a role shown alone is capitalized; focus after closing the comment composer moves after React commits. API, permissions and validation do not change.
- **Depends On:** TASK-109
- **Regression Checks:** `e2e-shards`, `ui-gate-all`, `typecheck`, `lint`
- **Done when:** Each finding has an assertion that failed on the old code; the full browser suite passes; the UI gate has 0 `FAIL`.
- **Verification:** the sharded browser suite (`e2e-shards`), the UI gate over its snapshots (`ui-gate-all`), `typecheck`, `lint`
- **Reopen Conditions:** An entry is hidden without a stated count, or an unsaved check-in note is lost.
- **Rollback/Migration State:** Revert the files; no data.
- **Non-Scope:** Date format (F-15), duplicate page titles (F-10), task project name (F-05, `TASK-129`).
- **Escalation Conditions:** A finding is no longer true on the current code; report it and leave the screen.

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

### TASK-128: Per-mapping GitHub HMAC-SHA256 webhook and atomic evidence-only attach
- **Requirement:** AC-18 (constraints: AC-INT-10, `DEC-022`, `DEC-027`, `DEC-029`, `DEC-030`, `DEC-031`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/github-webhook.ts`, `apps/web/src/lib/integrations/github-webhook.ts`, `apps/web/tests/integration/github-webhook*.test.ts`, `docs/evidence/task-128/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/auth.ts`, `apps/web/worker/public-journey.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `integration.github-webhook`
- **Accepted Invariants:** Per `B05-L1-07`: mounted on pre-mounted `githubWebhookApp` (`POST /api/webhooks/github/:mappingId`); enforces `1 MiB` (`1,048,576` bytes) stream cap before buffering (`413`); fails closed `503` when `GITHUB_WEBHOOK_MASTER_SECRET` is unset; imports shared HKDF + constant-time HMAC helper from `apps/web/src/lib/integrations/github-signature.ts` (owned by `TASK-123`) deriving per-mapping secret from `GITHUB_WEBHOOK_MASTER_SECRET` + `mapping.id` and verifying raw bytes (missing/bad signature returns `401` with zero D1 write). Requires active `github_repo_mapping` whose `created_by_user_id` is still an active `member` (neutral `404` otherwise). Validates JSON shape matches `X-GitHub-Event`, requires `payload.repository.full_name.toLowerCase() === mapping.repo_full_name` (stored lowercased by `TASK-123` and `CHECK (repo_full_name = lower(repo_full_name))`), and honors `allowed_events_json`; signed `ping` returns `200 { ok: true, event: 'ping' }`; unsupported events return `200 { outcome: 'ignored' }`. Filters PR `author_association` in `('OWNER', 'MEMBER', 'COLLABORATOR')`, and enforces URL allowlist parsed via `new URL(rawUrl)`: require `protocol === 'https:'`, `hostname.toLowerCase() === 'github.com'`, empty `username`/`password`/`port`, lowercased first two non-empty path segments equal to `mapping.repo_full_name` (which is stored lowercased by `TASK-123` and `CHECK (repo_full_name = lower(repo_full_name))`), and a non-empty third path segment. Uses namespaced `external_id` (`pr:<num>`, `check:<id>`), `source_updated_at`, and `head_sha`. **PR correlation:** parse `pull_request.head.ref`, `pull_request.title`, and `pull_request.body` for exact `task.id` UUIDs. **`check_run` fork filter & correlation:** first inspect `check_run.pull_requests` and `check_run.check_suite?.pull_requests` — if ANY entry has `head.repo.id !== payload.repository.id`, ignore the delivery (`outcome = 'ignored'`, `attached_count = 0`). After the fork filter, collect candidate `task.id` values from two sources (unioned): (1) `head_sha` match ALWAYS runs (whether `headBranch` is null or non-null), matching existing trusted `pr:*` rows in `task_evidence_provenance` by `(mapping.repo_full_name, check_run.head_sha)`; (2) UUID text match runs ONLY when `headBranch !== null` (where `headBranch = check_run.check_suite?.head_branch ?? null`), parsing `headBranch`, `check_run.name`, and `check_run.output?.title` for exact `task.id` UUIDs (when `headBranch === null`, skip UUID text parsing completely so only step (1) applies). **Shared target-eligibility & cap rule (all PR, `check_run` UUID, and `check_run` `head_sha` paths):** deduplicate candidate `task.id` values, filter strictly to tasks inside `mapping.project_id` whose project status is NOT in `('completed', 'canceled', 'archived')` AND whose `task.status` is NOT in `('done', 'canceled')`, and cap at `5` tasks (deterministic `task.id` ascending; if zero eligible tasks remain, record `integration_receipt.outcome = 'ignored'`, `attached_count = 0`). Single atomic D1 `batch()` commits `integration_receipt`, ordering check scoped per `(task_id, provider, repo_full_name, external_id)` (`NOT EXISTS` an existing `task_evidence_provenance` row for the same `(task_id, provider, repo_full_name, external_id)` with `source_updated_at > incoming.source_updated_at`, OR with equal `source_updated_at` when incoming `source_state = 'pending'` and the existing row's `source_state <> 'pending'`), immutable `task_evidence` (`kind: 'external_url'`) + `task_evidence_provenance` (durable unique replay key, `accepted_at = NULL`, 12-state enum), and `audit_event` (`transport: 'github'`, actor = mapping owner reference, `source_actor` stored separately). Zero writes to `task.status`, `milestone`, or `client_journey`.
- **Depends On:** TASK-123
- **Regression Checks:** `github-webhook-tests`, `typecheck`, `lint`
- **Done when:** Valid signed PR and `check_run` (including a same-repo `check_run` with non-null `check_suite.head_branch` and NO UUID in branch/name/title attaching via `head_sha` against an existing `pr:*` provenance row) attach immutable candidate evidence (`accepted_at = NULL`) with `audit_event.transport = 'github'`; mixed-case repository URL (e.g. mapping stored as `'acme/dotteam'` receiving `https://github.com/Acme/Dotteam/pull/7`) passes URL allowlist and attaches cleanly; `>1 MiB` returns `413` pre-buffer; bad/missing signature returns `401`; same signed body replayed with a NEW `X-GitHub-Delivery` UUID (including after 30-day receipt purge) creates zero duplicate rows; repo A's derived secret fails on repo B's `mappingId`; fork PR from `NONE`, fork `check_run` (`pull_requests: []`, `check_suite.head_branch: null`, valid `task.id` UUID in `check_run.name`, no prior trusted `pr:*` provenance for `head_sha`) recording `outcome='ignored'` with zero attached evidence, phishing `details_url`, suspended mapping creator, disallowed event type, cross-project `task.id`, `completed`/`canceled`/`archived` projects and `done`/`canceled` tasks across both PR and `check_run` paths, and older `source_updated_at` for the same `(task_id, provider, repo_full_name, external_id)` each create zero evidence rows; PR #2 still attaches when PR #1 has a newer `source_updated_at`; injected batch failure rolls back receipt too; `task.status`, `milestone`, and `client_journey` remain untouched.
- **Verification:** `int:github-webhook`, `typecheck`, `lint`
- **Reopen Conditions:** Passing CI changes `task.status`, satisfies `In review` before human acceptance, duplicates rows under a new delivery UUID, or accepts a foreign repo URL.
- **Rollback/Migration State:** Unset `GITHUB_WEBHOOK_MASTER_SECRET` or revoke mapping; retain committed evidence and provenance rows.
- **Non-Scope:** Outgoing webhooks, private repo mirroring, GitHub App OAuth install flow, `UI-06` badge rendering (`TASK-129`).
- **Escalation Conditions:** Event payload requires fields outside the `1 MiB` cap; reject oversized deliveries instead of buffering unboundedly (Lane 1).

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
