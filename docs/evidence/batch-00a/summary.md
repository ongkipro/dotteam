# Batch 00a evidence summary — local runtime spike

Date: 2026-12-20 (WIB) · Scope: `TASK-019`, `TASK-002`–`TASK-009` · Local only ([`DEC-030`](../../../DECISIONS.md)) ·
Decision: [`ADR-0001`](../../adr/ADR-0001-cloudflare-runtime-stack.md)

Sources: `.delivery/runs/*.jsonl` (read only), `BUILD-LOG.md` 2026-12-19 entries, and `git log`. Every run declared risk `R3`, implementer `cc/claude-opus-5-5` (`9router-fantastico`), and was
reviewed by `antigravity/gemini-4-neon` (`high`).

## Tasks

| Task | Requirement | Commit | Ledger run | Recorded checks (all `PASS`) | R3 review | Run result |
|---|---|---|---|---|---|---|
| `TASK-019` workspace and toolchain | `AC-19` | `0787f70` | `RUN-20261219T164426Z-98769253` | `project-check`, `api-health-test`, `codemap-check` | `REQUEST_CHANGES` → fixed → `APPROVE` | `PASS` |
| `TASK-005` D1 schema and chunking | `AC-INT-03` | `c81ccfd` | `RUN-20261219T171703Z-b7a1be76` | `d1-schema-tests`, `project-check`, `codemap-check` | `APPROVE` (3 low nits deferred) | `PASS` |
| `TASK-004` Worker-first routing | `AC-19` | `6ac48c2` | `RUN-20261219T172243Z-dc80be9b` | `routing-tests`, `project-check`, `codemap-check` | `APPROVE` (2 low nits deferred) | `PASS` |
| `TASK-003` domain rules and fixture | `AC-05` | `7a4fc36` | `RUN-20261219T172724Z-0afb4d10` | `unit-tests`, `project-check`, `codemap-check` | `REQUEST_CHANGES` (4 medium) → fixed → `APPROVE` | `PASS` |
| `TASK-002` CI workflow | `AC-19` | `8f0ec12` | `RUN-20261219T174104Z-efaf209f` | `actionlint`, `codemap-check`; post-commit `ci-local` PASS (act `0.2.99`) | `APPROVE` | `PASS` |
| `TASK-006` guarded D1 mutation | `AC-INT-03` | `331a299` | `RUN-20261219T174407Z-c75e5890` | `d1-mutation-tests`, `project-check`, `codemap-check` | `APPROVE` (5 low deferred to Batch 01) | `PASS` |
| `TASK-007` Better Auth on D1 | `AC-02` | `bf7589b` | `RUN-20261219T175141Z-43a7573f` | `auth-tests`, `project-check`, `codemap-check` | `REQUEST_CHANGES` → fixed → `APPROVE` | `FAIL` (procedural: commit landed before `finish`) |
| `TASK-007` verification-only run | `AC-02` | `bf7589b` | `RUN-20261219T181941Z-52a5346a` | `auth-tests`, `project-check`, `codemap-check` re-executed on `bf7589b` | `APPROVE` (same review) | `PASS` |
| `TASK-008` invitations and recovery | `AC-01` | `8e48294` | `RUN-20261219T183943Z-6de9d907` | `invite-tests`, `project-check`, `codemap-check` | `REQUEST_CHANGES` (2 medium) → fixed → `APPROVE` | `PASS` |
| `TASK-009` private R2 uploads | `AC-CJ-09` | `65a2194` | `RUN-20261219T190113Z-0409a019` | `file-tests`, `project-check`, `codemap-check` | `REQUEST_CHANGES` (2 medium) → fixed → `APPROVE` | `PASS` |

Commit `6eca3e7` closed the `TASK-007` ledger runs and updated `STATUS.md`; it changed no code.

## Check commands

| Check | Command |
|---|---|
| `project-check` | `heavy-run --lock dotteam-env -- project-check --full .` (typecheck, lint, `unit` + `integration` tests, build) |
| `api-health-test` | `heavy-run --lock dotteam-env -- pnpm test --project integration` |
| `d1-schema-tests` | `heavy-run --lock dotteam-env -- pnpm test --project integration d1-schema` |
| `routing-tests` | `heavy-run --lock dotteam-env -- pnpm test --project integration routing` |
| `unit-tests` | `heavy-run --lock dotteam-env -- pnpm test --project unit` |
| `d1-mutation-tests` | `heavy-run --lock dotteam-env -- pnpm test --project integration d1-mutation` |
| `auth-tests` | `heavy-run --lock dotteam-env -- pnpm test --project integration auth` |
| `invite-tests` | `heavy-run --lock dotteam-env -- pnpm test --project integration invite` |
| `file-tests` | `heavy-run --lock dotteam-env -- pnpm test --project integration files` |
| `actionlint` | `actionlint .github/workflows/ci.yml` |
| `codemap-check` | `codemap --root . --check` |

Test counts recorded at the time: `TASK-019` `unit` 2 + `integration` 4; `TASK-004` 41 routing tests; `TASK-006` 44
`d1-mutation` integration tests. The `TASK-003` ledger finish note records "133 unit tests". Re-running
`heavy-run --lock dotteam-env -- pnpm test --project unit` on 2026-12-20 at `65a2194` gives 129 tests in 12 files
(2 in `tests/unit/health.test.ts`, 127 in `tests/unit/domain/`). No commit after `7a4fc36` changed `apps/web/tests/unit`
or `packages/shared`, so 129 is the `TASK-003` unit count; the source of the 133 figure is not recorded.

## Re-run for `ADR-0001`

On 2026-12-20 (WIB), in worktree `task-012` at commit `65a2194`:

| Command | Result |
|---|---|
| `heavy-run --lock dotteam-env -- pnpm install --frozen-lockfile` | Lockfile up to date; 295 packages |
| `heavy-run --lock dotteam-env -- pnpm test` | 25 test files, 416 tests passed (32.90 s) |

The run prints `workerd` "fixed-length pipe ended prematurely" and "Network connection lost" messages, which the
rejected and interrupted upload tests (`files-upload.test.ts`) provoke on purpose. It also prints a
`Missing required secrets: BETTER_AUTH_SECRET, BETTER_AUTH_URL` warning, because `wrangler.jsonc` declares them in
`secrets.required` and no `.dev.vars` exists; `vitest.config.ts` supplies synthetic test-only values as bindings. No
test failed.

## Not covered (deferred by `DEC-030`)

Hosted staging and smoke script (`TASK-013`), remote MCP (`TASK-014`), hosted D1 + R2 restore rehearsal and cost
estimate (`TASK-015`), `--location apac`, hosted `observability`, hosted CPU re-measurement, Cloudflare Email Service
availability, Workers Paid Billing confirmation and the `PUBLIC` → `PRIVATE` switch run in the Final Post-Development
Deployment Phase.
