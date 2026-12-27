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

**Batch 05 — Integrations (in execution; owner start command given 2026-12-27; finished contracts in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md)).** Open: `TASK-126`, `127`, `129`–`133` and `REPAIR-UI-SCREENS`. Decisions (`B05-L1-01`–`10`, `B05-L2-01`–`06`), carries and spec 12 mapping stay in [`docs/research/2026-12-26-batch-05-tranche-b.md`](docs/research/2026-12-26-batch-05-tranche-b.md).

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

### TASK-129: Task detail GitHub evidence provenance projection, human accept and UI-06 badges
- **Requirement:** AC-18 (constraints: AC-17, `DEC-022`, `DEC-027`, `DEC-029`, `DEC-031`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `admin-product-ux`, `shadcn-ui`, `ui-validation`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/tasks.ts`, `scripts/generate-openapi.mjs`, `docs/openapi.json`, `apps/web/src/lib/tasks/**`, `apps/web/worker/tasks.ts`, `apps/web/src/app/api/tasks.ts`, `apps/web/src/app/features/task-detail/**`, `apps/web/tests/integration/task-provenance*.test.ts`, `apps/web/tests/e2e/task-github-badge*.spec.ts`, `docs/evidence/task-129/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/auth.ts`, `apps/web/worker/public-journey.ts`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `ui.task-github-evidence`, `domain.evidence-accept`
- **Accepted Invariants:** Per `B05-L2-04`, `B05-L1-07`: additive optional `provenance` field on task-detail evidence DTO keeps legacy readers compatible; registers the accept route in `scripts/generate-openapi.mjs` and regenerates `docs/openapi.json`. `task_evidence.version` already exists in `apps/web/src/db/execution-schema.ts:283` and migration `0008` (`TASK-122`) provides `accepted_at` and `accepted_by_user_id` on `task_evidence_provenance` (so `TASK-129` needs no migration). Human-only **`POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept`** runs as a guarded D1 mutation requiring `Idempotency-Key` + `expectedVersion` (on `task_evidence`), verifies `evidence.task_id === taskId` and caller visibility over the task's project (`404` on hidden/cross-task/absent), rejects withdrawn evidence (`422`), forbids ALL PAT actors and non-reviewer `Staff` (`403`; `owner`/`Director`/`CTO`/designated task reviewer only), enforces **first-write-wins** (`accepted_at IS NULL`; repeat by another key returns `409 VERSION_CONFLICT` without overwriting `accepted_by_user_id`, while same-key retry replays receipt), and emits `audit_event` (`task_evidence.accepted`). Badges cover ALL 12 states (`open`, `closed`, `merged`, `passed`, `failed`, `pending`, `cancelled`, `skipped`, `neutral`, `timed_out`, `action_required`, `stale`) with Lucide outline icons + text, repo name, `source_actor`, allowlisted `https://github.com/<repo>/...` link, WIB timestamp (`app/lib/format.ts`), and explicit label `"Candidate evidence — human review required"` (or `"Accepted evidence"` once accepted). Zero `Sparkles` icons; zero client-journey (`/p/*`) exposure.
- **Depends On:** TASK-124, TASK-128
- **Visual Contract:** 390/1366/1536 px on `UI-06` task detail (page + sheet) showing all 12 GitHub evidence badge states (`open`, `closed`, `merged`, `passed`, `failed`, `pending`, `cancelled`, `skipped`, `neutral`, `timed_out`, `action_required`, `stale`) alongside manual evidence plus the `"Accept as evidence"` control; no color-only status, no horizontal overflow, keyboard-reachable focus, zero `Sparkles`, passing `admin-geometry.mjs` and `ui-audit check --surface admin`.
- **Regression Checks:** `task-provenance-tests`, `task-github-badge-e2e`, `openapi-check`, `typecheck`, `lint`
- **Done when:** Integration tests prove additive provenance projection respects visibility, unaccepted candidate evidence stays blocked from `In review`, human accept unlocks it with `audit_event`, non-reviewer `Staff`, hidden project, cross-task `evidenceId`, withdrawn evidence, second accept overwrite attempt (`409`), and PAT actors (`403`) all fail cleanly while same-key replay succeeds, and `node scripts/generate-openapi.mjs --check` passes; E2E captures narrow+wide screenshots with passing geometry.
- **Verification:** `int:task-provenance`, `e2e:task-github-badge`, `node scripts/generate-openapi.mjs --check` (`openapi-check`), `typecheck`, `lint`
- **Reopen Conditions:** Badge implies CI marked the task `Done`, PAT can accept evidence, `docs/openapi.json` drifts, or dates format outside `app/lib/format.ts`.
- **Rollback/Migration State:** Omit `provenance` badge rendering; keep stored evidence intact.
- **Non-Scope:** Changing Reviewer `Done` transition rules (`DEC-022`), `UI-09` public page.
- **Escalation Conditions:** Badge breaks `task-detail` table/sheet width at 390 px (Lane 2).

### TASK-130: Settings navigation extension and Integrations page (PAT + GitHub mappings)
- **Requirement:** AC-17 (constraints: AC-02, AC-11, `DEC-027`, `DEC-029`, `DEC-031`, `DEC-032` (9))
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/settings-nav/**`, `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/integrations/**`, `apps/web/src/app/api/integrations.ts`, `apps/web/src/app/routes/app.settings.integrations.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/unit/shell-nav-registry.test.ts`, `apps/web/tests/e2e/shell-navigation.spec.ts`, `apps/web/tests/e2e/integrations-screen*.spec.ts`, `docs/evidence/task-130/**`
- **Canonical Contract Owners:** `ui.settings-nav`, `ui.integrations`
- **Accepted Invariants:** Per `B05-L2-01`, `B05-L2-02`, `B05-L2-05`: `SettingsNav` adds the `Integrations` tab only (`TASK-131` adds `Activity`). `owner` sees PAT + GitHub sections; `Director`/`CTO` see scoped GitHub mappings only (zero PAT UI or fetch); `Staff` gets neutral `ShellNotFound` with zero API calls. PAT create shows `dtp_...` once in dialog state with Copy (never localStorage/sessionStorage/URL), **resets mutation state and clears token memory immediately on dialog close**, requires explicit transport selection (never pre-selected `'both'`), defaults expiry to `30` days (`1`–`90`), and revokes with reason. GitHub mapping table calls `TASK-124` (`POST /api/v1/integrations/github-mappings` returning `{ mapping, webhookUrl, webhookSecret }` once on creation, and `POST /api/v1/integrations/github-mappings/:id/reveal-secret` for the explicit audited `"Reveal secret"` dialog with `no-store`, resetting mutation cache and clearing secret memory on close), shows honest last verified delivery outcome/WIB timestamp or `"No verified deliveries yet"` (never fake green `"Connected"` badge), and handles neutral `409` cleanly. Pure-white A1a `#FFFFFF` + `#4F46E5`, `base: "radix"`, zero `Sparkles`.
- **Depends On:** TASK-124
- **Visual Contract:** 390/1366/1536 px for `owner` (PAT list, one-time create dialog, revoke confirm, GitHub mappings with webhook URL + one-time/reveal secret dialog), `Director` (scoped mappings only, no PAT section), `Staff` (neutral not-found), empty/loading/error/conflict states; `admin-geometry.mjs` + `ui-audit check --surface admin` clean, keyboard focus return after dialog/drawer close, zero overflow.
- **Regression Checks:** `integrations-screen-e2e`, `typecheck`, `lint`
- **Done when:** E2E covers issue/copy/close (verifying mutation cache and DOM hold no token after close), revoke, GitHub mapping create/reveal-secret cache clear, Director scoping, Staff denial, empty/error states, and saves narrow+wide UI-gate snapshots.
- **Verification:** `e2e:integrations-screen`, `typecheck`, `lint`
- **Reopen Conditions:** Token leaks into storage/URL/query cache/DOM after close, or Director sees PAT controls.
- **Rollback/Migration State:** Remove route/nav entry; keep API and D1 rows.
- **Non-Scope:** `Activity` screen (`TASK-131`), remote OAuth consent UI (`TASK-014`).
- **Escalation Conditions:** `Director`/`CTO` shell visibility conflicts with existing `shell-nav` test assertions (Lane 2: update role allow-list strictly for `/app/settings/integrations` while keeping `Members`/`Teams` `owner`-only).

### TASK-131: Activity Audit Log page (`Vercel Activity Log` style)
- **Requirement:** AC-17 (constraints: AC-11, AC-INT-01, AC-INT-12, `DEC-027`, `DEC-029`, `DEC-031`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/features/settings-nav/**`, `apps/web/src/app/features/activity-log/**`, `apps/web/src/app/api/activity.ts`, `apps/web/src/app/routes/app.settings.activity.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/e2e/activity-log-screen*.spec.ts`, `docs/evidence/task-131/**`
- **Canonical Contract Owners:** `ui.activity-log`
- **Accepted Invariants:** Per `B05-L2-03`: adds `Activity` link to `SettingsNav` (`owner`, `Director`, `CTO`; `Staff` neutral `ShellNotFound`); chronological rows with actor, transport badge (`Web`/`CLI`/`MCP`/`GitHub` text + Lucide icon), action, safe resource label, version, WIB time (`app/lib/format.ts`), request/mutation ID; filters (transport, resource type, WIB date range) + cursor Load more; Side Peek Drawer showing server-redacted `payload_json` diff (zero tokens, hashes, secrets, or hidden/org-only rows for Director/CTO).
- **Depends On:** TASK-124, TASK-130
- **Visual Contract:** 390/1366/1536 px showing multi-transport (`Web`, `CLI`, `MCP`, `GitHub`) rows, filtered empty, drawer open with redacted diff, loading/error states, and `Staff` neutral not-found; keyboard focus return, zero horizontal overflow, zero `Sparkles`, `admin-geometry.mjs` + `ui-audit check --surface admin` clean.
- **Regression Checks:** `activity-log-screen-e2e`, `typecheck`, `lint`
- **Done when:** E2E verifies filtering, cursor pagination, redacted drawer content, scoped Director view (no org-level PAT/member rows) vs full owner view, and saves narrow+wide UI-gate snapshots.
- **Verification:** `e2e:activity-log-screen`, `typecheck`, `lint`
- **Reopen Conditions:** Drawer displays secret/token/hash field or Director sees unrelated team or org-only audit rows.
- **Rollback/Migration State:** Remove route/nav entry; keep `audit_event` rows untouched (`permanent_append_only`).
- **Non-Scope:** Export jobs (`Batch 08`), retention hard-purge UI (`Batch 08`/admin).
- **Escalation Conditions:** Large redacted payload breaks drawer layout on 390 px (wrap/scroll inside `<pre>` container, Lane 2).

### TASK-132: Integrations security, negative RBAC, OpenAPI parity and `/p/*` leakage suite
- **Requirement:** AC-INT-02 (constraints: AC-02, AC-08, AC-18, AC-INT-06, AC-INT-10, AC-INT-12, `DEC-027`, `DEC-029`, `DEC-031`)
- **Risk Level:** R3
- **Job:** verification
- **Capability:** `application-security`, `testing-engineering`, `openapi-spec`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/integration/integrations-security*.test.ts`, `apps/web/tests/integration/openapi-parity*.test.ts`, `apps/web/tests/integration/client-leakage-github*.test.ts`, `docs/evidence/task-132/**`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/wrangler.jsonc`, `.github/**`
- **Canonical Contract Owners:** `security.integrations-suite`
- **Accepted Invariants:** Covers every negative case across ALL transports: Bearer header never falls back to cookie; query-string token rejected `401`; foreign `Origin` rejected `403`; REST/CLI/MCP PAT deny-by-default scope enforcement (`transport_scope` isolation, undeclared routes `403`, high-risk/approval/`Done`/evidence-accept `403`); immediate next-request revocation on PAT revoke AND member suspend/remove (including >50 PATs); strict `?dryRun` rejection (`422` on unknown values or unsupported routes, zero writes including `last_used_at`); prompt-injection payload in task/update description cannot trigger privileged MCP tool or leak unrelated project; GitHub webhook `>1 MiB` `413`, bad signature `401`, body replay with new delivery UUID, repo A secret against repo B, fork PR `NONE`, phishing URL, suspended creator, disallowed event, cross-project `task.id`, out-of-order, and unaccepted candidate evidence blocked from `In review`; `ephemeral_retention_cleanup` purges 31d `integration_receipt` while keeping `task_evidence_provenance` and `audit_event`; Activity API JSON contains only allowlisted fields and excludes org-only events from Director/CTO; `docs/openapi.json` matches every Worker route and `security` declaration; GitHub repo/PR/evidence sentinels absent from `/p/*` HTML, headers, and media.
- **Depends On:** TASK-126, TASK-128, TASK-129, TASK-131
- **Regression Checks:** `integrations-security-tests`, `openapi-parity-tests`, `client-leakage-github-tests`, `typecheck`, `lint`
- **Done when:** Every negative security, revocation, dry-run, leakage, retention, and OpenAPI parity assertion passes on local `workerd` with zero weakened assertions or skipped cases.
- **Verification:** `int:integrations-security`, `int:openapi-parity`, `int:client-leakage-github`, `typecheck`, `lint`
- **Reopen Conditions:** Any transport allows revoked/out-of-scope access, dry-run writes a row, or OpenAPI diverges from Worker routes.
- **Rollback/Migration State:** Not applicable (test-only task; fixes queue as repair tasks).
- **Non-Scope:** Hosted WAF / rate-limit tests (`TASK-013`, Batch 09), remote OAuth (`TASK-014`).
- **Escalation Conditions:** A security test uncovers a defect in a protected file; queue a targeted repair task before `TASK-133` (Lane 1).

### TASK-133: Batch 05 exit scenario (`integrations-loop`), gate and visual verdict
- **Requirement:** AC-11 (constraints: AC-02, AC-17, AC-18, AC-INT-01–10, AC-INT-12, `DEC-027`, `DEC-031` (7), `DEC-033`)
- **Risk Level:** R3
- **Job:** gate
- **Capability:** `testing-engineering`, `ui-validation`, `admin-dashboard`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/tests/e2e/integrations-loop-exit*.spec.ts`, `docs/evidence/batch-05/**`, `docs/spec/12-acceptance-and-traceability.md`, `STATUS.md`, `BUILD-LOG.md`, `CODEMAP.md` (updated by orchestrator at integration)
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `apps/web/wrangler.jsonc`, `.github/**`
- **Canonical Contract Owners:** `delivery.batch-05-gate`
- **Accepted Invariants:** Runs the full `integrations-loop` exit scenario end-to-end against local `workerd`, refreshes UI-gate snapshots and runs `admin-geometry.mjs` + `ui-audit check --surface admin` + independent cross-family visual verdict (`DEC-031` (7)) across `Integrations`, `Activity`, and `UI-06` GitHub evidence badge screens; records `docs/evidence/batch-05/summary.md`, `## Batch 05 scenario status` in `docs/spec/12`, full `e2e-all`, `integration-all`, `project-check`, `ci-local`, `codemap-check`, `md-links`, and `ledger-verify` on one frozen surface digest. Closing `TASK-133` `PASS` satisfies the Wave 1 dependency for Hybrid Messages (`TASK-110`–`121`).
- **Depends On:** TASK-127, TASK-132
- **Visual Contract:** Exit-scenario PNGs at `390/1366/1536 px` for `Integrations` (owner PAT + GitHub mapping, Director scoped, Staff not-found), `Activity` (multi-transport rows + redacted drawer), and `UI-06` (GitHub evidence badge + human Accept control); independent cross-family visual verdict `ACCEPT` on every screen.
- **Regression Checks:** `integrations-loop-exit-e2e`, `e2e-all`, `ui-gate-all`, `integration-all`, `project-check`, `ci-local`, `codemap-check`, `md-links`, `ledger-verify`
- **Done when:** All required checks pass on one frozen digest, `integrations-loop` passes end-to-end including `2026-07-28` MCP negotiation, human acceptance gate on webhook evidence, and immediate PAT/member revocation across CLI and MCP, visual verdict is `ACCEPT`, and `summary.md` records all runs, commits, and carries.
- **Verification:** `e2e:integrations-loop-exit`, `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test`, `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate`, `heavy-run --lock dotteam-env -- pnpm test --project integration`, `project-check`, `ci-local`, `codemap-check`, `python3 -B scripts/check-md-links.py`, `delivery-ledger --repo . verify`
- **Reopen Conditions:** Any regression, visual `REJECT`, or stale check digest.
- **Rollback/Migration State:** Not applicable (gate task).
- **Non-Scope:** Hosted deploy (`TASK-013`–`015`, `Batch 09`), Hybrid Messages implementation (`TASK-110`–`121`).
- **Escalation Conditions:** Visual or test defect discovered; queue `REPAIR-B05-*` and re-run gate on fixed commit (Lane 1/2).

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
