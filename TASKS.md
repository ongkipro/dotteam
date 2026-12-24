# Tasks — dotteam

Updated: 2026-12-22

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

**Batch 04 — Client Project Journey.** `UI-09` public journey page (`/p/:token`, no
login) and `UI-10` publication editor, exact preview, publish, history, share links,
revoke/rotate, cadence and project archive with Final Handover, on a shared versioned
client draft and immutable allowlisted publications (`DEC-024` (4) Wave 1), plus Batch 03
carries ([`docs/evidence/batch-03/summary.md`](docs/evidence/batch-03/summary.md)). Exit:
the `TASK-109` `client-journey-loop`. Scope, lane decisions `B04-L1-*` and `B04-L2-01`–`13`,
carries and the spec 12 mapping are summarized in `docs/spec/09` and listed in full in the
staged [`docs/research/2026-12-23-batch-04-tranche-b.md`](docs/research/2026-12-23-batch-04-tranche-b.md).
Local and synthetic only (`DEC-030`).

**Batch 04 wave plan (`DEC-031`).** Children edit code paths only (A1–A8); `ARCHITECTURE.md`, `OBSERVABILITY.md` and
`CODEMAP.md` entries in Allowed Paths are `p1` edits applied before checks are recorded.
`TASK-096` is the only migration writer and runs alone; no Batch 04 task changes the
lockfile (`hono/html` ships with the pinned `hono`). `TASK-097` pre-mounts
`worker/client-journey.ts`, `worker/client-sharing.ts` and `worker/public-journey.ts`,
ships `share-link-token.ts` for both Wave 4.2 link tasks and splits the isolation
catalogue into per-module files; `TASK-099` is the only
`routeTree.gen.ts` writer. Screen tasks that replace a placeholder get a `p1`
`app-boot.spec.ts` `hasScreen` patch.

| Wave | Parallel tasks | Integration order | Single-writer notes |
|---|---|---|---|
| 4.0 | `TASK-096` | 096 | `0007`, schema, `contracts/client-journey.ts`, `contracts/projects.ts` (list item + detail `archivedAt`, `archived` filter), `project-read.ts` columns and allowed actions, `clientJourneyRights()` in `project-authority.ts` |
| 4.1 | `TASK-097` ‖ `TASK-098` ‖ `TASK-099` | 097 → 098 → 099 | `worker/index.ts`, `security-headers.ts`, `share-link-denial.ts`, `share-link-token.ts`, guard, permissions, dispatcher, isolation helpers: 097; `src/lib/client-journey/render/**`, `ui-gate.mjs`: 098; routes, tabs, `components/ui/dialog.tsx`, `components/coordination/**`: 099 |
| 4.2 | `TASK-100` ‖ `TASK-101` ‖ `TASK-102` | 100 → 101 → 102 | one Worker module + `src/lib/client-journey/` prefix + test-helper prefix each; published-file tombstone guard (`file-store.ts`, `file-upload.ts`, `worker/files.ts`): 100; `project-read.ts` list filter and `worker/projects.ts`: 101; `share-link-denial.ts`: 102 |
| 4.3 | `TASK-103` ‖ `TASK-104` ‖ `TASK-105` | 105 → 103 → 104 | one route file + feature folder + `src/app/api/` module each (`api/projects.ts` and `project-directory/**`: 104); `render/**` fixes: 105 |
| 4.4 | `TASK-106` ‖ `TASK-107` ‖ `TASK-108` | 106 → 107 → 108 | `client-leakage-*` tests: 106; `dev-seed/seed-client-journey*` + `seed-synthetic*` + `seed-counts.ts`, `seed-synthetic.test.ts`, `seed-fixture.ts`, `seed-cli.ts`, `seed-cli.test.ts`: 107; benchmark script: 108; heavy suites through `heavy-run --lock dotteam-env` |
| 4.5 | `TASK-109` | 109 | written by `p1` |

**Tranche split.** Tranche A (`TASK-096`–`099`, Waves 4.0–4.1) goes into `TASKS.md`
after `p1` archives Batch 03. Tranche B is staged as
`docs/research/2026-12-23-batch-04-tranche-b.md` and moves in two steps, like Batch 03:
B1 (`TASK-100`–`105`, Waves 4.2–4.3) when Tranche A is archived, B2 (`TASK-106`–`109`,
Waves 4.4–4.5) when B1 is archived.

Batch 03 is done and archived in [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) and [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md). Batch 04 Tranche A (`TASK-096`–`099`, Waves 4.0–4.1) is listed below; Tranche B (`TASK-100`–`109`) is staged in [`docs/research/2026-12-23-batch-04-tranche-b.md`](docs/research/2026-12-23-batch-04-tranche-b.md).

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

### TASK-096: Domain schema v4 for client journey, publications, share links and archive (migration `0007`) and shared contracts
- **Requirement:** AC-CJ-04 (constraints: AC-07, AC-09, AC-CJ-03, AC-CJ-09, AC-19, DEC-024, DEC-027, DEC-029)
- **Risk Level:** R3 (`drizzle`, schema and permission-matrix floor)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), official Drizzle D1 docs, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/drizzle/**`, `apps/web/src/db/client-journey-schema.ts`, `apps/web/src/db/domain-schema.ts`, `apps/web/src/db/coordination-schema.ts`, `apps/web/src/db/schema.ts`, `packages/shared/src/contracts/client-journey.ts`, `packages/shared/src/contracts/projects.ts`, `packages/shared/src/client-publication/**`, `packages/shared/src/index.ts`, `apps/web/src/lib/projects/project-read.ts`, `apps/web/src/lib/permissions/project-authority.ts`, `apps/web/tests/unit/domain/client-publication.test.ts`, `apps/web/tests/unit/client-journey-contract*`, `apps/web/tests/integration/d1-schema*`, `apps/web/tests/integration/coordination-schema*`, `apps/web/tests/integration/client-journey-schema*`, `apps/web/tests/integration/project-api-read.test.ts`, `apps/web/tests/integration/project-api-contract.test.ts`, `apps/web/tests/integration/perm-project-authority.test.ts`, `apps/web/tests/helpers/db-client-journey-*`, `apps/web/tests/integration/project-api-create.test.ts`, `apps/web/tests/integration/project-api-lifecycle-teams.test.ts` (assertion-only DTO parity), `apps/web/scripts/benchmark-envelope-generator.ts` (lifecycle rows meet the `0007` CHECK), `apps/web/src/lib/dev-seed/seed-counts.ts`, `apps/web/tests/integration/seed-coordination.test.ts` (`0007` tables in `SEED_COUNTED_TABLES`), `ARCHITECTURE.md` (`p1` edit), `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/drizzle/**`, `apps/web/src/db/client-journey-schema.ts`, `apps/web/src/db/domain-schema.ts`, `apps/web/src/db/coordination-schema.ts`, `apps/web/src/lib/permissions/project-authority.ts`
- **Canonical Contract Owners:** `data.schema`, `data.migrations`, `api.client-journey-contract`
- **Accepted Invariants:** One migration `0007` per `B04-L1-02`; FKs; `utcIsoTimestampCheck` on `*_at`, `date(x) IS x` on `*_date`, inline on hand-written `ADD COLUMN`; roots: PK `id`, `version >= 1`, indexed `last_mutation_id`. CHECKs: unique `client_journey.project_id`; `draft_json <= 32,768`, `payload_json <= 65,536`; unique `(project_id, pub_version)`, 64-hex `content_hash`; asset `kind image|pdf|link` with `file_revision_id` iff not `link`; one withdrawal per target, reason `1..400`; approval channel enum; unique `token_hash`; `revoked` iff revoke stamp; `final_handover = 1` iff `pinned_publication_id`, and needs `expires_at`; index `share_link (project_id, status)`; archive stamp both or neither; `current_publication_id` FK `DEFERRABLE INITIALLY DEFERRED` (`B04-L1-15`); lifecycle-event leaf rebuild with `(to_lifecycle = 'completed') = (deliverables_accepted = 1)` under `PRAGMA defer_foreign_keys = on`, copying every row with its `rowid` and recreating its indexes (`0006` pattern; a stored `completed` row with `0` aborts the migration). `contracts/client-journey.ts`: `clientJourneyDraftSchema` (`B04-L2-02`), strict `clientSnapshotSchema` (`schemaVersion: 1`, public asset ids only), request/response schemas, 422 reasons (`project_archived`, `project_not_archived`, `project_not_closed`, `no_current_publication`, `risk_explanation_required`, `asset_unavailable`, `share_link_limit`, `publication_withdrawn`, `file_published`) and 409 `sources_changed`; canonical-JSON helper and `contentHash()` (excluding `publishedAt`, `pubVersion`, `computedAt`, `B04-L1-01`) in `client-publication`. `contracts/projects.ts`: `archivedAt` (nullable) on `projectListItemShape` (so list rows and detail carry it), `allowedActions.clientJourney` (`view`, `editDraft`, `publish`, `manageLinks`, `archive`, `unarchive`), `archived` (`include`) in `projectListFiltersQuerySchema`, `projectDirectorySearchSchema` and `projectListQueryString`. `project-authority.ts` adds `clientJourneyRights()` (`B04-L2-01`), the one source that `project-read.ts` (list columns + detail actions) and `TASK-097`/`100`/`101` use.
- **Depends On:** TASK-095
- **Regression Checks:** `d1-schema-tests`, `coordination-schema-tests`, `client-journey-schema-tests`, `client-publication-unit`, `client-journey-contract-unit`, `project-api-tests`, `perm-tests`, `envelope-smoke-tests`, `seed-coordination-tests`, `project-check`
- **Done when:** `0000`–`0007` apply fresh and over a populated `0006`; tests reject each CHECK above; one `workerd` `d1.batch()` with FKs enforced updates `client_journey.current_publication_id` and then inserts that `client_publication` and commits, while a pointer to an absent id rolls the batch back; `sqlite_master.sql` keeps `DEFERRABLE INITIALLY DEFERRED`; `clientSnapshotSchema` rejects unknown keys; `contentHash` ignores `publishedAt`, `pubVersion` and `computedAt`; list items and detail carry `archivedAt`; Staff detail has every `clientJourney` action `false`; a Director on a strategic project has `publish: false`.
- **Verification:** `int:d1-schema`, `int:coordination-schema`, `int:client-journey-schema`, `unit:client-publication`, `unit:client-journey-contract`, `int:project-api`, `int:perm`, `int:envelope-smoke`, `int:seed-coordination`, `project-check`
- **Reopen Conditions:** A later Batch 04 task needs an unscheduled schema change or a new public DTO field.
- **Rollback/Migration State:** Local only; delete `apps/web/.wrangler/state` and re-apply.
- **Non-Scope:** Guard allowlists (`TASK-097`), endpoints, renderer, UI
- **Escalation Conditions:** `drizzle-kit` wants to rebuild `project`; ship hand-written tested SQL (Lane 1).

### TASK-097: Guarded writes v4, client-journey authority, Worker mounts, `/p/*` plumbing and isolation catalogue split
- **Requirement:** AC-INT-04 (constraints: AC-07, AC-09, AC-CJ-01, AC-CJ-05, AC-INT-02, AC-INT-03, DEC-020, DEC-024)
- **Risk Level:** R3 (guarded mutations, permissions, share-link routing)
- **Job:** implementation
- **Capability:** `cloudflare` (D1), `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/db/guarded-*`, `apps/web/src/lib/guarded-mutation.ts`, `apps/web/src/lib/permissions/**`, `apps/web/src/lib/jobs/outbox-dispatch.ts`, `apps/web/worker/index.ts`, `apps/web/worker/client-journey.ts`, `apps/web/worker/client-sharing.ts`, `apps/web/worker/public-journey.ts`, `apps/web/worker/security-headers.ts`, `apps/web/worker/share-link-denial.ts`, `apps/web/src/lib/client-journey/share-link-token.ts`, `apps/web/tests/unit/share-link-token.test.ts`, `apps/web/tests/integration/d1-mutation*`, `apps/web/tests/integration/perm-*`, `apps/web/tests/integration/jobs-outbox-dispatch.test.ts`, `apps/web/tests/integration/routing*`, `apps/web/tests/integration/cross-team-isolation-routes.test.ts`, `apps/web/tests/helpers/isolation-fixture.ts`, `apps/web/tests/helpers/isolation-routes*`, `apps/web/tests/helpers/db-mutation-client-*`, `apps/web/tests/integration/api-envelope.test.ts` (one `/p/*` `X-Request-Id` case), `OBSERVABILITY.md` (`p1` edit), `ARCHITECTURE.md` (`p1` edit), `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/src/db/guarded-*`, `apps/web/src/lib/permissions/**`, `apps/web/worker/index.ts`, `apps/web/worker/security-headers.ts`, `apps/web/src/lib/client-journey/share-link-token.ts`
- **Canonical Contract Owners:** `data.mutation-guard`, `identity.scope`, `security.unlisted-routes`, `security.share-link-token`
- **Accepted Invariants:** Guard for `0007`: root `client_journey` (create `project_id`, `draft_json` on first save, with the same leader and `project_not_archived` conditions as update; update `draft_json`, `current_publication_id`, `last_published_at`; insert-only children: publication, assets `<= 12`, both withdrawals, external approval); root `share_link` (create; update `status`, revoke stamp, `expires_at`, `final_handover`, `pinned_publication_id`); `project` update `archived_at`, `archived_by_user_id`, `publication_cadence_days` (`1..30`). The publish pointer relies on the deferred FK (`B04-L1-15`): no guard statement-order change. `project_owner_approval_satisfied` moves from `ROOT_ROW_CONDITION_KINDS` to `SUBJECT_CONDITION_KINDS` through `projectAnchor` (`project`, `client_journey`, `share_link`; `client_journey` and `share_link` join the project-row tables), with unchanged `project` behaviour. New SQL conditions, each tested true and false: leader who sees the project (both roots), `project_not_archived`, `project_archived`, `project_closed`, `client_sources_unchanged` (`B04-L1-06`: project, baseline, milestone, KPI, task, blocker, update), `client_assets_publishable` (`B04-L1-06`, never `file-read-scope.ts`), `publication_of_journey` (not withdrawn), `publication_is_current` (`B04-L1-10`), `project_active_share_links_listed` (`B04-L1-10`), `share_link_count_below` (`20`). Uses `clientJourneyRights()` from `TASK-096`. `share-link-token.ts` per `B04-L1-03` (generate, SHA-256 hex, `^[A-Za-z0-9_-]{43}$` check). Empty sub-apps `clientJourneyApi`, `clientSharingApi` at `/api/v1` and `publicJourneyApp` at `/p` ahead of the neutral fallback. `security-headers.ts` splits the CSP out of the unlisted base set and `/p/*` runs `assignRequestId` plus a middleware that keeps a handler-set CSP (`B04-L1-08`), and adds the `PUBLIC_JOURNEY_CSP` builder and `PUBLIC_ASSET_HEADERS`; `/p/*` errors → neutral `503` from `share-link-denial.ts`, logging a fixed label and the request id only. `outbox-dispatch.ts` resolves `client_journey`/`share_link` projects (`B04-L1-14`). Module routes move into `isolation-routes-<module>.ts` (empty arrays for the 2 new modules); the test asserts union = registered, no duplicates, instead of a literal total; `parseIndexRoutes` allowlists the `/p` `publicJourneyApp` mount (public routes are covered by `public-journey-*` and `client-leakage-*`) and `MODULE_SUB_APPS` lists `clientJourneyApi` and `clientSharingApi`; `removeIsolationMembership` is removed.
- **Depends On:** TASK-096
- **Regression Checks:** `d1-mutation-tests`, `perm-tests`, `jobs-outbox-dispatch-tests`, `routing-tests`, `cross-team-isolation-routes-tests`, `api-envelope-tests`, `share-link-token-unit`, `project-check`
- **Done when:** A guarded `client_journey` update setting `current_publication_id` with a child `client_publication` insert commits atomically, and a child CHECK failure leaves the pointer and every row unchanged; a Director publish step on a strategic project fails `project_owner_approval_satisfied`; a link inserted between read and archive fails `project_active_share_links_listed`, and a publish between read and archive fails `publication_is_current`; a `client_journey` event for a revoked actor is `skipped_unauthorized`; `/p`, `/p/x`, `/p/<43-char>` and `POST /p/<43-char>` return the byte-identical neutral 404 body and status with the unlisted headers (the per-request `X-Request-Id` value aside); the `/p/*` header middleware on a stub handler keeps a handler-set CSP and adds the fallback CSP otherwise; an injected `/p/*` error returns neutral `503` and logs no token or path; token unit tests cover length, alphabet and hash.
- **Verification:** `int:d1-mutation`, `int:perm`, `int:jobs-outbox-dispatch`, `int:routing`, `int:cross-team-isolation-routes`, `int:api-envelope`, `unit:share-link-token`, `project-check`
- **Reopen Conditions:** A Batch 04 write bypasses the guard, or a `/p/*` response differs between unknown and revoked tokens.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Endpoints (`TASK-100`–`102`), renderer, UI, rate limiting (`B04-L1-09`)
- **Escalation Conditions:** A condition exceeds 100 bound parameters; split it, never drop the SQL check (Lane 1).

### TASK-098: UI-09 Client Journey document renderer, print CSS and public UI gate surface
- **Requirement:** UI-09 (constraints: AC-07, AC-08, AC-CJ-06, AC-CJ-08, AC-CJ-10, AC-17, DEC-009, DEC-013, DEC-024, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `design-taste`, `ui-validation`, `application-security`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/client-journey/render/**`, `apps/web/tests/unit/client-journey-render*`, `apps/web/tests/unit/client-journey-styles*`, `apps/web/tests/e2e/client-journey-render-*`, `apps/web/tests/e2e/fixtures/client-journey/**`, `apps/web/tests/e2e/ui-gate.mjs`, `apps/web/tests/e2e/helpers/ui-gate-snapshot.ts` (accept an inline `<style>`), `docs/evidence/task-098/**`, `CODEMAP.md` (`p1` edit)
- **Canonical Contract Owners:** `ui.client-journey-render`, `delivery.ui-gate`
- **Accepted Invariants:** `renderClientJourneyDocument(dto, { mode: "public" | "preview", assetUrl, now, cadenceDays })` returns a full HTML document from a `clientSnapshotSchema`-parsed DTO only, every value escaped through `hono/html`, no URL other than `assetUrl()` results and validated `https:` deliverable links (`rel="noopener noreferrer"`, "Opens an external site"); exports the CSS and print-script strings and their SHA-256 CSP sources (`B04-L1-04`, `B04-L1-12`). Sections and order per `B04-L2-11` (freshness badge inside the status hero, at most 8 `<section>`s between `<header>` and `<footer>`, `16px` body at every width); finite percent with basis line and "Progress covers all N agreed milestones" or "Progress basis not set yet"; retainer KPI table with `Unknown`, no bar; health label + risk note; freshness via `computePublicationFreshness`; dates WIB, date-only targets unshifted; withdrawn/unavailable deliverable card; "No action needed"; preview mode adds the draft banner, omits the print script and renders pdf and `https:` deliverables as non-navigating cards without `href` (`B04-L1-05`). No `<header>` constraint here (public surface). `ui-gate.mjs` runs `public-*` snapshots with `--surface public` and no `--contract`, A1a canvas check unchanged (`B04-L1-11`).
- **Depends On:** TASK-096
- **Regression Checks:** `client-journey-render-unit`, `client-journey-styles-unit`, `client-journey-render-e2e`, `client-journey-render-ui-gate`, `ui-gate-root-e2e`, `project-check`
- **Visual Contract:** White editorial release-log document (`#FFFFFF`, `#4F46E5` accent, system fonts, hero 32–40 px) at 360/390/1366/1536 px for fixture states: finite 50 %, finite no baseline, retainer with `Unknown`, `Awaiting update`, at-risk with note, unavailable deliverable, no action needed, long content, print emulation. Rejected if the summary falls below heavy media on a 390×844 first viewport, a retainer shows any 0–100 % bar, any page-level horizontal scroll, contrast fails, or internal chrome/links appear.
- **Done when:** Unit tests: escaping of `<script>`/quote payloads, no internal-id or sentinel field rendered, every CSS hex equals `theme.css`, CSP hashes match the emitted strings; Playwright opens each fixture on a routed origin (`page.route` fulfils the rendered document and `/brand/*` from `apps/web/public/brand/`, since a relative URL has no origin under `page.setContent`) so the wordmark loads with `naturalWidth > 0`, saves `saveUiGateSnapshot` (`public-*`), and a preview-mode fixture has no `href` on pdf or link cards; and `gate:client-journey-render` passes at all four widths; `ui-gate-root` still passes for admin snapshots.
- **Verification:** `unit:client-journey-render`, `unit:client-journey-styles`, `e2e:client-journey-render`, `gate:client-journey-render`, `e2e:ui-gate-root`, `project-check`
- **Reopen Conditions:** A rendered value is unescaped, or the renderer reads anything but the DTO.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** `/p/*` routes (`TASK-102`), preview endpoint (`TASK-100`), server PDF, client brand overrides
- **Escalation Conditions:** `ui-audit --surface public` fails a `fail`-tier rule or warns (`hero-height`, `section-count`, `body-size`) on the editorial layout; adjust the layout, never add an `allow:` for a `fail`-tier rule (Lane 2).

### TASK-099: Client tab routes, dialog close-target kit fix and coordination component dedupes
- **Requirement:** AC-17 (constraints: UI-10, AC-14, DEC-009, DEC-018, DEC-029, `docs/spec/03`, `docs/spec/04`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.client.tsx`, `apps/web/src/app/routes/app.projects.$projectId.client.index.tsx`, `apps/web/src/app/routes/app.projects.$projectId.client.sharing.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/src/app/features/project-tabs/project-layout.tsx`, `apps/web/src/app/features/client-layout/**`, `apps/web/src/components/ui/dialog.tsx`, `apps/web/src/components/coordination/**`, `apps/web/src/app/features/task-detail/task-comments-section.tsx`, `apps/web/src/app/features/project-updates/update-comment-assignment.tsx`, `apps/web/src/app/features/project-handovers/handover-escalation-badge.tsx`, `apps/web/src/app/features/project-handovers/project-handovers-page.tsx`, `apps/web/src/app/features/project-handovers/handover-detail-sheet.tsx`, `apps/web/src/app/features/team-workspace/team-workspace-sections.tsx`, `apps/web/src/app/features/inbox/inbox-page.tsx`, `apps/web/src/app/features/workspace-overview/overview-handovers.tsx`, `apps/web/src/app/features/project-timeline/timeline-dialog.tsx`, `apps/web/tests/unit/coordination-kit-*`, `apps/web/tests/unit/ui-primitives-*`, `apps/web/tests/e2e/shell-navigation.spec.ts`, `apps/web/tests/e2e/project-overview-screen.spec.ts`, `apps/web/tests/e2e/ui-primitives-states.spec.ts`, `apps/web/tests/e2e/client-layout-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch), `docs/evidence/task-099/**`, `CODEMAP.md` (`p1` edit)
- **Canonical Contract Owners:** `ui.project-tabs`, `ui.client-layout`, `ui.primitives`, `ui.coordination-kit`
- **Accepted Invariants:** Tabs: `Overview`, `Tasks`, `Updates`, `Timeline`, `Handovers`, `Client`; `Client` only when `allowedActions.clientJourney.view` (`B04-L2-12`). `client.tsx` is the layout: sub-nav `Publication`, `Sharing`; neutral not-found for Staff. `client.index.tsx`/`client.sharing.tsx` are placeholders that `TASK-103`/`TASK-104` replace. `useCurrentTabInView()` matches the path segment right after `$projectId` (not the last segment), so `/client/sharing` keeps `Client` scrolled into view on phones. Dialog close button: 32 px target (44 px below 640 px), visible focus, label `Close`; re-enabled in `timeline-dialog.tsx` and the shared `AssignCommentDialog`. `AssignCommentDialog` and `HandoverEscalationBadge` move to `components/coordination/`; all call sites import them; no behaviour change. Zero `<header>` in content.
- **Depends On:** TASK-096
- **Regression Checks:** `coordination-kit-unit`, `ui-primitives-unit`, `shell-navigation-e2e`, `project-overview-screen-e2e`, `ui-primitives-states-e2e`, `client-layout-e2e`, `task-collab-screen-e2e`, `project-updates-screen-e2e`, `project-timeline-screen-e2e`, `project-handovers-screen-e2e`, `team-workspace-screen-e2e`, `inbox-screen-e2e`, `workspace-overview-screen-e2e`, `client-layout-ui-gate`, `ui-primitives-ui-gate`, `project-check`
- **Visual Contract:** Six text tabs at 390/1366/1536 px with horizontal scroll on phones, `Client` sub-nav with two links, dialogs showing the enlarged close button; states: leader sees `Client`, Staff does not, Staff direct URL neutral not-found. Rejected if a tab wraps or clips, the close target measures below 24 px, or a Batch 03 dialog changes layout beyond the close button.
- **Done when:** Playwright proves tab visibility for `owner`, Director and Staff, the sub-nav, `Client` in view at 390 px on `/client/sharing`, and a keyboard-closable close button measuring `>= 32` px (`>= 44` at 390 px); comment-assignment and escalation-badge specs pass unchanged; UI gates pass.
- **Verification:** `unit:coordination-kit`, `unit:ui-primitives`, `e2e:shell-navigation`, `e2e:project-overview-screen`, `e2e:ui-primitives-states`, `e2e:client-layout`, `e2e:task-collab-screen`, `e2e:project-updates-screen`, `e2e:project-timeline-screen`, `e2e:project-handovers-screen`, `e2e:team-workspace-screen`, `e2e:inbox-screen`, `e2e:workspace-overview-screen`, `gate:client-layout`, `gate:ui-primitives`, `project-check`
- **Reopen Conditions:** A second copy of either deduped component reappears, or Staff sees the `Client` tab.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Editor and sharing screens (`TASK-103`, `TASK-104`), re-enabling the close button in the other eight dialogs
- **Escalation Conditions:** Six tabs overflow at 390 px without scroll affordance; keep the existing scroll-into-view tab strip and add an edge fade, never hide a tab (Lane 2).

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`) and [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`).
