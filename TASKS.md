# Tasks — dotteam

Updated: 2026-12-24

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

**Tranche split.** Tranche A was `TASK-096`–`099`, Waves 4.0–4.1
(done and archived in
[`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md)). Tranche B is staged as
`docs/research/2026-12-23-batch-04-tranche-b.md` and moves in two steps, like Batch 03:
B1 (`TASK-100`–`105`, Waves 4.2–4.3) is listed below, B2 (`TASK-106`–`109`,
Waves 4.4–4.5) moves when B1 is archived.

Batch 03 is done and archived in [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) and [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md). Batch 04 Tranche B1 (`TASK-100`–`105`, Waves 4.2–4.3) is listed below; Tranche B2 (`TASK-106`–`109`) is staged in [`docs/research/2026-12-23-batch-04-tranche-b.md`](docs/research/2026-12-23-batch-04-tranche-b.md).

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

### TASK-100: Client draft, preview, publish, withdrawal, history and external approval API
- **Requirement:** AC-07 (constraints: AC-CJ-03, AC-CJ-04, AC-CJ-06, AC-CJ-09, AC-INT-03, AC-INT-04, DEC-020, DEC-024)
- **Risk Level:** R3 (publication gate, owner approval, immutable snapshots)
- **Job:** implementation
- **Capability:** `full-stack-development`, `application-security`, `cloudflare` (D1)
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/client-journey.ts`, `apps/web/src/lib/client-journey/draft-*`, `apps/web/src/lib/client-journey/snapshot-*`, `apps/web/src/lib/client-journey/publication-*`, `apps/web/src/lib/client-journey/external-approval-*`, `apps/web/src/db/file-store.ts`, `apps/web/src/lib/files/file-upload.ts`, `apps/web/worker/files.ts`, `apps/web/tests/integration/client-publication-*`, `apps/web/tests/helpers/client-publication-*`, `apps/web/tests/helpers/isolation-routes-client-journey.ts`, `ARCHITECTURE.md` (`p1` edit), `OBSERVABILITY.md` (`p1` edit), `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/src/lib/client-journey/publication-*`, `apps/web/src/lib/client-journey/snapshot-*`, `apps/web/src/db/file-store.ts`
- **Canonical Contract Owners:** `domain.client-publication`, `api.client-journey`, `security.file-access` (published-file tombstone guard only)
- **Accepted Invariants:** Routes under `/api/v1/projects/:projectId/client`: `GET` (draft + version, current publication, freshness, history `<= 50`, `allowedActions`), `PUT /draft`, `GET /preview`, `GET /deliverable-candidates` (`<= 50`, `B04-L2-07`: non-withdrawn evidence revisions of this project, live files only), `POST /publications` (Idempotency-Key, `expectedVersion`, `expectedSourceSignature`, optional `changeNote`), `POST /publications/:publicationId/withdraw`, `POST /publications/:publicationId/assets/:assetId/withdraw`, `POST /publications/:publicationId/approvals`. `buildClientSnapshot()` is the only serializer for preview and publish (`B04-L1-05`), computing progress, health and dates server-side (`B04-L2-03`) and copying `<= 10` prior non-withdrawn release-log entries (`B04-L2-06`); preview HTML from `renderClientJourneyDocument(…, { mode: "preview" })`; `contentHash` per `B04-L1-01`. Services take the internal clock `now` (`B04-L1-16`). Publish is one guarded batch: root update + publication + assets + audit + outbox, conditions per `TASK-097`; replay returns the stored receipt; changed payload `IDEMPOTENCY_CONFLICT`; stale draft `409 VERSION_CONFLICT`; changed sources `409 sources_changed`; Director on strategic `403`; Staff `403`; hidden `404`; archived `422 project_archived`. Published-file guard (`B04-L2-13`): `tombstoneFile` adds a SQL condition that no revision of the file is a non-withdrawn asset of a current or non-revoked `Final Handover`-pinned publication, and `tombstoneFileReference`/`handleTombstoneFile` answer `422 TRANSITION_REJECTED` `file_published`; nothing else in the file routes changes. Every route is classified in `isolation-routes-client-journey.ts`. Each deliverable's `public_id` is derived, never random: base64url SHA-256 over `client_journey.id`, the kind and the file revision id or link URL, so preview and published hashes match and an unchanged deliverable keeps its id across versions; duplicate deliverables in one draft are a `422` (`TASK-096` review). The renderer's required `cadenceDays` comes from `project.publication_cadence_days`. An approval that names an asset is refused unless that asset belongs to the publication in the path (`422`; the guard scopes it by project only, `TASK-097` review). The guard's audit and outbox rows keep the full command values by design; no read route returns them.
- **Depends On:** TASK-097, TASK-098
- **Regression Checks:** `client-publication-tests`, `cross-team-isolation-routes-tests`, `d1-mutation-tests`, `files-tests`
- **Done when:** Integration tests prove: with one injected `now`, the preview `contentHash` equals the stored `content_hash` and preview-mode HTML of the stored payload equals the preview response; two concurrent publishes give one version; a milestone verify, KPI edit, baseline `v2`, raised blocker, linked task status change or posted project update between preview and publish gives `sources_changed` and no row; a withdrawn evidence row, an unattached later revision of the same file, a tombstoned file and an `owner`-uploaded file of project B each give `422 asset_unavailable` and are absent from `deliverable-candidates`; tombstoning a file in the current publication is `422 file_published` for its `Staff` uploader and a Director, and succeeds after the deliverable is withdrawn; `v1` 50 % then `v2` 40 % after baseline expansion with `v1` unchanged; retainer payload has `Unknown` and no percent; at-risk without note `422`; withdraw clears the pointer and a re-publish creates `v3`; approval on a withdrawn version `422`, future date `422`; every role/visibility case above. Also: publishing an unchanged deliverable twice keeps its public id, and an approval naming another version's asset of the same project writes no row.
- **Verification:** `int:client-publication`, `int:cross-team-isolation-routes`, `int:d1-mutation`, `int:files`
- **Reopen Conditions:** A publication row changes after insert, preview and publication diverge, or a non-owner publishes on a strategic project.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Share links, archive, cadence (`TASK-101`), `/p/*` (`TASK-102`), UI, notifications
- **Escalation Conditions:** The guarded batch exceeds D1's statement or parameter limit at 12 deliverables; lower the cap in the contract schema through `p1`, never split the publish into two batches (Lane 1).

### TASK-101: Share links, project archive with Final Handover, unarchive, cadence and archived directory filter API
- **Requirement:** AC-09 (constraints: AC-CJ-05, AC-CJ-09, AC-15, AC-INT-03, AC-INT-04, DEC-020, DEC-024, DEC-027)
- **Risk Level:** R3 (share-link tokens, revocation, archive disposition)
- **Job:** implementation
- **Capability:** `application-security`, `cloudflare` (D1), `full-stack-development`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/client-sharing.ts`, `apps/web/src/lib/client-journey/share-link-*`, `apps/web/src/lib/client-journey/project-archive-*`, `apps/web/src/lib/client-journey/cadence-*`, `apps/web/src/lib/projects/project-read.ts`, `apps/web/worker/projects.ts`, `apps/web/tests/integration/share-link-*`, `apps/web/tests/integration/project-archive-*`, `apps/web/tests/integration/project-api-read.test.ts`, `apps/web/tests/helpers/share-link-*`, `packages/shared/src/contracts/client-journey.ts` (one new `CLIENT_JOURNEY_REJECTION_REASONS` entry), `apps/web/tests/unit/client-journey-contract.test.ts`, `apps/web/tests/helpers/isolation-routes-client-sharing.ts`, `ARCHITECTURE.md` (`p1` edit), `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/src/lib/client-journey/share-link-*`, `apps/web/src/lib/client-journey/project-archive-*`
- **Canonical Contract Owners:** `domain.share-links`, `domain.project-archive`, `api.client-sharing`
- **Accepted Invariants:** Routes: `GET`/`POST /api/v1/projects/:projectId/share-links` (create returns the token and `/p/<token>` once, `B04-L1-03` via the `TASK-097` `share-link-token.ts`, `B04-L2-08`), `POST …/share-links/:linkId/revoke`, `POST …/share-links/revocations` (all active), `POST /api/v1/projects/:projectId/archive`, `POST …/unarchive`, `PUT …/publication-cadence`. Archive uses `applyArchiveShareLinkDisposition` semantics in one guarded composite (`B04-L1-10`): every active link revoked unless `finalHandover { linkId, expiryDays 1..90 = 30 }` retains one (needs a current publication, pins it with `publication_is_current`, owner gate on strategic); `422 project_not_closed` on open lifecycles; archived writes and a second archive `422 project_archived`; unarchive of a non-archived project `422 project_not_archived`, otherwise it clears the stamp and reactivates nothing. Services take the internal clock `now` (`B04-L1-16`). Directory list and `/projects/summary` exclude archived unless `archived=include`: `handleListProjects` and `handleProjectSummary` in `worker/projects.ts` parse `archived` the same way, the list binds it into the `readPageRequest` cursor filters, and one predicate serves list, counts and cursor (`AC-15`, `AC-INT-12`). Tokens never appear in audit, outbox, logs or list responses (list shows label, created, expiry, status, `finalHandover`). Every route is classified in `isolation-routes-client-sharing.ts`. On a strategic project that retains a link, `project_owner_approval_satisfied` sits on step 0 (the `project` row), because composite failures are reported in step order and a Director must get `403`, not a `422` from step 0. The guard's audit and outbox rows hold `token_hash`, never the token; no read route returns them. A create retried with the same Idempotency-Key succeeds if the first attempt wrote nothing; if it had committed, the token cannot be shown again, so the answer is `422 TRANSITION_REJECTED` `share_link_already_created`, no second link is made, and the existing link stays listed and revocable (Lane 2, `p1` 2026-12-24).
- **Depends On:** TASK-097
- **Regression Checks:** `client-journey-contract-unit`, `share-link-tests`, `project-archive-tests`, `project-api-tests`, `cross-team-isolation-routes-tests`, `d1-mutation-tests`
- **Done when:** Tests prove: token shown once and only its SHA-256 stored; 21st active link `422 share_link_limit`; revoke one leaves others active; revoke-all with a concurrently created link fails as a whole; archive default revokes all; retention gives `expires_at = now + 30 d`, `91` `422`, Director on strategic `403`, no publication `422`, a publish between read and archive fails the whole batch; unarchive leaves revoked links revoked, and unarchive of an active project is `422 project_not_archived`; a cursor minted without `archived=include` is rejected with it; archived project absent from default list and counts and present with `archived=include`; Staff `403`, hidden `404`, replay idempotent. A Director retaining a link on a strategic project that also fails a `422` condition still gets `403`.
- **Verification:** `unit:client-journey-contract`, `int:share-link`, `int:project-archive`, `int:project-api`, `int:cross-team-isolation-routes`, `int:d1-mutation`
- **Reopen Conditions:** A revoked or expired link becomes active again, or a token reaches any persisted row other than its hash.
- **Rollback/Migration State:** Local only
- **Non-Scope:** `/p/*` serving (`TASK-102`), PIN, per-link publication pinning outside `Final Handover`, UI
- **Escalation Conditions:** The composite cannot express the retained-link update and the revocations in one batch; keep one batch with per-link steps and cap links lower through `p1`, never revoke outside the batch (Lane 1).

### TASK-102: Public `/p/:token` journey and media routes with neutral denial
- **Requirement:** AC-CJ-01 (constraints: AC-08, AC-09, AC-16, AC-CJ-02, AC-CJ-05, AC-CJ-09, AC-CJ-10, DEC-024, DEC-030)
- **Risk Level:** R3 (unlisted share-link access, public media)
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `cloudflare` (D1, R2)
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/public-journey.ts`, `apps/web/worker/share-link-denial.ts`, `apps/web/src/lib/client-journey/public-*`, `apps/web/tests/integration/public-journey-*`, `apps/web/tests/integration/routing.test.ts`, `apps/web/tests/helpers/public-journey-*`, `apps/web/tests/e2e/pwa-service-worker.spec.ts`, `ARCHITECTURE.md` (`p1` edit), `OBSERVABILITY.md` (`p1` edit), `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/worker/public-journey.ts`, `apps/web/worker/share-link-denial.ts`, `apps/web/src/lib/client-journey/public-*`
- **Canonical Contract Owners:** `security.public-journey`, `api.public-journey`
- **Accepted Invariants:** `GET /p/:token` and `GET /p/:token/assets/:assetId` only; any other method, path or shape is the existing byte-identical neutral 404 (`B04-L2-05`). The token shape check and hash come from the `TASK-097` `share-link-token.ts`. Page read is one `db.batch()` of single statements: link by `token_hash` with active, unexpired, archive / `Final Handover` rule and served publication (pointer or `pinned_publication_id`) not withdrawn, plus the withdrawn versions and withdrawn asset ids of that project; stored payload re-parsed with `clientSnapshotSchema` (failure → neutral `503`, never partial); rendered with `renderClientJourneyDocument(…, { mode: "public", assetUrl, now, cadenceDays })` and the handler-set `PUBLIC_JOURNEY_CSP`, which the `TASK-097` `/p/*` middleware keeps; freshness from current `publication_cadence_days`. Media per `B04-L1-07`. Headers per `B04-L1-08`; no `Set-Cookie`, no session read, no token or path in logs. Tests insert rows through `public-journey-fixture.ts` (direct D1) so the task needs no `TASK-100`/`101` API.
- **Depends On:** TASK-097, TASK-098
- **Regression Checks:** `public-journey-tests`, `routing-tests`, `pwa-service-worker-e2e`
- **Visual Contract:** The served page is the `TASK-098` document byte-for-byte for the same DTO and `now`; the neutral denial page is unchanged. Rejected if any denial differs by state or the page loads a script or style not allowed by hash.
- **Done when:** Integration tests prove: active link renders; unknown, malformed, revoked, expired, unpublished, withdrawn current, archived non-handover and expired handover links give the identical 404 body, status and headers (the per-request `X-Request-Id` value aside); the rendered page and media carry their own CSP, not the fallback; a revoked link's next page and media requests fail; withdrawn superseded entries vanish from the log; withdrawn or tombstoned assets 404 and render the unavailable card; png `inline`, pdf `attachment`; client B's token never serves A's asset id; `Cache-Control: private, no-store` and `noindex` on every `/p/*` response; `sw.js` never caches `/p/`. A failure injected through the real Worker on a real `/p/*` route (not a stub app) gives the neutral `503`, none of the failed handler's headers, and a log line holding only the fixed label and the request id.
- **Verification:** `int:public-journey`, `int:routing`, `e2e:pwa-service-worker`
- **Reopen Conditions:** Any `/p/*` response reveals project, client or asset metadata for a non-renderable state.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Real-screen browser gate (`TASK-105`), rate limiting (`B04-L1-09`), hosted cache rules, PIN, server PDF
- **Escalation Conditions:** `hono/html` cannot meet the hash CSP (for example a runtime-injected style); move the style into the hashed stylesheet, never add `'unsafe-inline'` (Lane 1).

### TASK-103: UI-10 Publication editor, exact preview, publish confirmation and history (`/app/projects/$projectId/client`)
- **Requirement:** UI-10 (constraints: AC-07, AC-CJ-03, AC-CJ-04, AC-CJ-06, AC-17, AC-INT-04, DEC-020, DEC-024, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.client.index.tsx`, `apps/web/src/app/features/client-editor/**`, `apps/web/src/app/api/client-publications.ts`, `apps/web/tests/unit/client-editor-*`, `apps/web/tests/e2e/client-editor-*`, `apps/web/tests/e2e/task-collab-*`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-103/**`, `CODEMAP.md` (`p1` edit)
- **Canonical Contract Owners:** `ui.client-editor`
- **Accepted Invariants:** Replaces the `TASK-099` placeholder. Status strip (`Not published`, `Published vN · <WIB date>`, `Awaiting update`, `Archived`); split layout per `B04-L2-12`: editor sections (Summary, Latest update, Next action, Milestones, Deliverables from `deliverable-candidates` with required alt text, Contact, Risk note) saving with `expectedVersion` (inline `409` + reload, field errors inline), preview `<iframe sandbox="allow-same-origin" srcdoc>` refreshed after save (`B04-L1-05`: no `allow-scripts`, `allow-popups` or `allow-downloads`; pdf and link deliverables are non-navigating cards) with "Draft preview — not published"; publish dialog listing next version, health, progress basis, deliverable count and, on strategic projects, "Only the owner can publish" (button disabled when `allowedActions.clientJourney.publish` is false); `sources_changed` shows "Sources changed since preview — refresh preview" and keeps the draft; history (version, date, publisher, status, change note) with Withdraw, per-deliverable Withdraw and Record external approval dialogs (reason required; `Manually recorded external approval` label, recorder shown separately). Below 1024 px preview is a toggled panel. Records created through the API in E2E; zero `<header>` in content; PNGs behind `CLIENT_EDITOR_EVIDENCE_DIR`.
- **Depends On:** TASK-099, TASK-100
- **Regression Checks:** `client-editor-unit`, `client-editor-e2e`, `client-editor-ui-gate`, `project-check`, `task-collab-screen-e2e`
- **Visual Contract:** Internal white split editor at 390/1366/1536 px (admin contract): states not published, draft saved, preview, publish confirm, owner-gated Director, sources-changed conflict, version conflict, published with history, withdrawn, approval dialog, loading, error, archived read-only. Rejected if the preview differs from the published page, a Director sees an enabled publish on a strategic project, 390 px overflows, or a conflict discards typed text.
- **Done when:** Playwright as Director and `owner` proves save, the preview's `contentHash` equals the published version's hash, publish `v1`, conflict paths, owner gate, withdraw and approval recording; Staff direct URL neutral not-found; UI gate passes. The preview renders styled inside the real sandboxed `srcdoc` iframe with its session-gated images loaded and zero CSP violations. Carried test (`TASK-099` probe `e9`): in `task-collab-screen`, a failed Assign comment retried from the same dialog sends the same `Idempotency-Key`; a mutation that mints a new key per send makes it fail.
- **Verification:** `unit:client-editor`, `e2e:client-editor`, `gate:client-editor`, `project-check`, `e2e:task-collab-screen`
- **Reopen Conditions:** Preview and publication diverge, or a publish happens without the confirmation dialog.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Sharing, archive, cadence (`TASK-104`), AI drafting, rich text
- **Escalation Conditions:** The sandboxed `srcdoc` preview cannot load session-gated images; escalate a `worker/files.ts` header fix through `p1` (outside this task's paths), never enable `allow-scripts` (Lane 1).

### TASK-104: UI-10 Sharing: links, revoke and rotate, cadence, archive with Final Handover, archived badges and filter
- **Requirement:** UI-10 (constraints: AC-09, AC-15, AC-CJ-05, AC-CJ-09, AC-17, DEC-020, DEC-024, DEC-029)
- **Risk Level:** R3 (share-link token display and revocation UI)
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `application-security`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.projects.$projectId.client.sharing.tsx`, `apps/web/src/app/features/client-sharing/**`, `apps/web/src/app/api/client-sharing.ts`, `apps/web/src/app/api/projects.ts`, `apps/web/src/app/features/project-directory/directory-filters.ts`, `apps/web/src/app/features/project-directory/directory-toolbar.tsx`, `apps/web/src/app/features/project-directory/project-table.tsx`, `apps/web/src/app/features/project-directory/project-cards.tsx`, `apps/web/src/app/features/project-directory/project-peek.tsx`, `apps/web/src/app/features/project-overview/project-summary.tsx`, `apps/web/tests/unit/client-sharing-*`, `apps/web/tests/e2e/client-sharing-*`, `apps/web/tests/e2e/project-directory-ui.spec.ts`, `apps/web/tests/e2e/app-boot.spec.ts` (`p1` integration patch: `hasScreen`), `docs/evidence/task-104/**`, `CODEMAP.md` (`p1` edit)
- **Protected Paths:** `apps/web/src/app/features/client-sharing/**`
- **Canonical Contract Owners:** `ui.client-sharing`
- **Accepted Invariants:** Replaces the `TASK-099` placeholder. Links table (label, created, expiry, status, `Final Handover` badge with "Expires in N days"); Create link dialog shows the full `/p/<token>` URL once with Copy and "You will not see this link again", kept only in component state and cleared on close (never in query cache, storage, URL or logs); Revoke, Revoke all, Rotate (revoke, then create; if the create fails after the revoke, an inline notice says the old link is already revoked and offers Retry create with the same Idempotency-Key, `B04-L2-08`) with confirmation; warning when nothing is published; note that revocation cannot recall downloads, prints or screenshots (`AC-CJ-05`); cadence field `1..30` days; Archive dialog (closed projects only) with "Keep one Final Handover link" option, link picker and expiry `1..90` (default `30`), owner-gate notice; Unarchive confirmation stating links stay revoked. Directory rows, cards, peek sheet and overview show `Archived` from `archivedAt`; directory toolbar gets `Include archived` (URL search param), and `canonicalFilters()` in `api/projects.ts` forwards `archived` to the list query. Zero `<header>` in content; PNGs behind `CLIENT_SHARING_EVIDENCE_DIR`. When a create retry answers `share_link_already_created`, the dialog says the link was created but its address can no longer be shown, and offers to revoke it and create a new one.
- **Depends On:** TASK-099, TASK-101
- **Regression Checks:** `client-sharing-unit`, `client-sharing-e2e`, `project-directory-ui-e2e`, `client-sharing-ui-gate`, `project-directory-ui-gate`, `project-check`
- **Visual Contract:** Internal white sharing page at 390/1366/1536 px (admin contract): no links, active links, token-once dialog, revoked, expired, Final Handover countdown, archive dialog default and retained, Director owner-gated retention, archived read-only, directory with and without `Include archived`. Rejected if the token is visible after the dialog closes, a destructive action lacks confirmation, or 390 px overflows.
- **Done when:** Playwright proves create → copy → open the URL anonymously in a fresh context → revoke → same URL neutral 404; rotate, and a rotate whose create is forced to fail (route interception) shows the already-revoked notice and Retry create; archive default and with retention; unarchive; directory toggle; the token absent from `localStorage`, `sessionStorage`, the query cache dump and the URL after close; UI gates pass. A create whose response is lost, then retried, shows that message and leaves one link in the table.
- **Verification:** `unit:client-sharing`, `e2e:client-sharing`, `e2e:project-directory-ui`, `gate:client-sharing`, `gate:project-directory-ui`, `project-check`
- **Reopen Conditions:** A token survives the dialog, or archive UI implies a link stays active when it does not.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** PIN, QR codes, link analytics, editor (`TASK-103`)
- **Escalation Conditions:** Clipboard API unavailable in a context; show a selectable read-only field, never persist the token (Lane 2).

### TASK-105: UI-09 real-screen verification on the local Worker (`/p/:token`) and renderer fixes
- **Requirement:** UI-09 (constraints: AC-07, AC-08, AC-CJ-06, AC-CJ-08, AC-CJ-10, AC-17, DEC-009, DEC-024)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `design-taste`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/client-journey/render/**`, `apps/web/tests/unit/client-journey-render*`, `apps/web/tests/e2e/public-journey-*`, `apps/web/tests/e2e/client-journey-render-*`, `apps/web/tests/e2e/fixtures/client-journey/**`, `docs/evidence/task-105/**`, `CODEMAP.md` (`p1` edit)
- **Canonical Contract Owners:** `ui.client-journey-render`
- **Accepted Invariants:** E2E creates its records through the Batch 04 API (draft, publish, link) as Director and `owner`, then opens `/p/<token>` in a fresh, cookie-less browser context. Real screens at 360/390/1366/1536 px: finite `v1` 50 %, retainer with `Unknown`, withdrawn deliverable, Final Handover (`Awaiting update` stays with `TASK-098`/`TASK-102`: no route accepts a test clock); keyboard order, visible focus, `prefers-reduced-motion`, 200 % zoom without page-level horizontal scroll; print emulation PNG. Any renderer defect found on real data is fixed in `render/**` without changing the DTO. PNGs behind `PUBLIC_JOURNEY_EVIDENCE_DIR`; snapshots `public-*`. Known defect to fix: the wordmark SVG's inner padding puts the logo about 10 px right of the `h1` on screen and in print; align it in the render CSS and update the pinned style hash (`TASK-098`).
- **Depends On:** TASK-100, TASK-101, TASK-102
- **Regression Checks:** `public-journey-e2e`, `public-journey-ui-gate`, `client-journey-render-unit`, `client-journey-render-e2e`, `project-check`
- **Visual Contract:** Pure-white editorial release log on real data at 360/390/1366/1536 px and in print emulation; summary (freshness, status, progress) inside the 390×844 first viewport; zero console CSP violations; no `/app` links. Rejected if any internal chrome, sidebar, internal id or URL appears, an image lacks alt text, or print omits version, period or generation time.
- **Done when:** `e2e:public-journey` passes with zero CSP violations and zero requests outside `/p/<token>` and `/brand/*`; `gate:public-journey` passes at all four widths; print emulation shows version, reporting period, `Asia/Jakarta (WIB)` and generation time.
- **Verification:** `e2e:public-journey`, `gate:public-journey`, `unit:client-journey-render`, `e2e:client-journey-render`, `project-check`
- **Reopen Conditions:** Real data renders differently from the `TASK-098` fixtures in a way the gate misses.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Route logic (`TASK-102`), performance budget (`TASK-108`)
- **Escalation Conditions:** A real-data layout fix needs a new DTO field; route it through `p1` as a `TASK-096` reopen, never read D1 from the renderer (Lane 1).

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

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`) and [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`).
