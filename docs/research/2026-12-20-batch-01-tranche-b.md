# Batch 01 tranche B — staged task contracts (Waves 1.4–1.8)

**Not executable.** `TASKS.md` is the sole work queue. These contracts passed the
same cold reviews as tranche A (`antigravity/gemini-4-neon` `high`: review 1
`REQUEST_CHANGES` with 23 findings, review 2 `REQUEST_CHANGES` with 10, delta
check `APPROVE` on 2026-12-20) and move verbatim into `TASKS.md` when Waves
1.0–1.3 are archived (`DEC-031` (6), 50 KB cap). The wave plan, verification
shorthand and tranche A live in [`TASKS.md`](../../TASKS.md). Lane 2 summary:
[`docs/spec/09`](../spec/09-delivery-roadmap.md) open-decisions table.

### TASK-051: Member role, suspension, removal and owner reassignment API
- **Requirement:** AC-02 (constraints: AC-01, AC-INT-02, AC-INT-04, DEC-004, DEC-020, DEC-027, `docs/spec/06`)
- **Risk Level:** R3 (session revocation and ownership)
- **Job:** implementation
- **Capability:** `better-auth-security`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/offboarding/**`, `apps/web/worker/member-admin.ts`, `apps/web/worker/index.ts`, `packages/shared/src/contracts/member-admin.ts`, `apps/web/src/app/api/member-admin.ts`, `apps/web/tests/integration/member-admin-*`, `apps/web/tests/helpers/member-admin-*`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/offboarding/**`, `apps/web/worker/index.ts`
- **Canonical Contract Owners:** `identity.offboarding`, `domain.project-ownership`
- **Accepted Invariants:** Commands address targets by user id (the `TASK-040` `id`) and resolve `member.id` internally; they are `owner`-only with `Idempotency-Key`, `expectedVersion` and one `TASK-036` composite with audit; suspend and remove need a non-empty reason; the `owner` membership is never changed here (break-glass stays CLI). Role change: only among `director`/`cto`/`staff`, never self; demoting an accountable owner of a non-closed project needs transfers. Suspend sets `suspended`, deletes the member's `session` rows and pending reset rows in `verification` (gated on the stamp, same batch), sets `needs_owner = 1` on owned non-closed projects and moves `active` ones to `on_hold`. Reinstate sets `active` and clears `needs_owner` where still owner; lifecycle stays. Remove is terminal, deletes sessions, reset rows and `team_membership` rows, and needs one eligible transfer per owned `draft`/`active`/`on_hold` project, else `422` and no change; closed projects keep their historical owner. `PUT /api/v1/projects/:projectId/owner` (`expectedVersion` of the project) assigns a `TASK-050`-eligible owner and clears `needs_owner`; `completed`/`canceled` projects are refused with `422`; removal uses the same service. Invitations are untouched (only `owner` invites).
- **Depends On:** TASK-036, TASK-039, TASK-040
- **Regression Checks:** `member-admin-tests`, `auth-tests`, `invite-tests`, `files-tests`, `perm-tests`
- **Done when:** Tests prove each command and refusal; that after suspension and after removal the next `/api/v1/*`, `/files/*` and session-authenticated `/api/auth/*` request fails with no `session` row left and an earlier reset link no longer redeems; the `active` → `on_hold` and draft-stays-draft branches (fixture lifecycles set in the test); that a removal missing one transfer changes no row; and that reassigning a `completed` project is `422`.
- **Verification:** `int:member-admin`, `int:auth`, `int:invite`, `int:files`, `int:perm`
- **Reopen Conditions:** A suspended or removed member keeps a session, reset link or project visibility, or removal leaves a non-closed project without an owner.
- **Rollback/Migration State:** Local only
- **Non-Scope:** Task and custody reassignment (no tables yet), queued-work rechecks (Batch 03), CLI/MCP revocation (Batch 05), lifecycle actions
- **Escalation Conditions:** Session deletion cannot share the guarded batch; resolve through Lane 1, committing the status change first.

### TASK-038: Responsive three-tier app shell and navigation registry
- **Requirement:** AC-17 (constraints: DEC-009, DEC-018, DEC-029, `docs/spec/03`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app.tsx`, `apps/web/src/app/routes/app/work.tsx`, `apps/web/src/app/routes/app/inbox.tsx`, `apps/web/src/app/routes/app/more.tsx`, `apps/web/src/app/features/shell/**`, `apps/web/src/components/layout/**`, `apps/web/tests/unit/shell-*`, `apps/web/tests/e2e/shell-*`, `docs/evidence/task-038/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.shell`, `ui.navigation`
- **Accepted Invariants:** `routes/app.tsx` keeps the `TASK-037` guard and wraps the outlet in the shell. A typed registry renders only enabled items the role may use: Overview and Projects for all, Settings for `owner`; disabled modules are omitted (`DEC-018`). Per the contract: ≥ 1024 px sidebar 256/48 px (collapse kept in `localStorage`), 64 px header, user menu with Sign out in the sidebar footer; 768–1023 px a 48 px icon rail with tooltip labels; < 768 px five labelled bottom tabs (Home, Work, Projects, Inbox, More), ≥ 44×44 px, safe-area inset. Work and Inbox show an honest "not available yet" state; More lists Settings (`owner`) and Sign out. Settings links to `/app/settings/members` and is active on `/app/settings/*`. Active items use an indicator and `aria-current`; skip link, landmarks, 2 px focus ring; unknown `/app/*` paths show a neutral not-found state.
- **Depends On:** TASK-037, TASK-049
- **Regression Checks:** `shell-unit`, `shell-e2e`, `shell-ui-gate`, `session-e2e`, `project-check`
- **Visual Contract:** White canvas, `#F8FAFC` sidebar, `#E2E8F0` hairlines, indigo only for active item and focus. States: expanded, collapsed, rail, tabs, not available yet, not found, owner versus Staff. Rejected if a disabled module, bell, command palette, dark sidebar, tinted hero, KPI strip or wrapping nav label appears.
- **Done when:** The registry unit test fails if Settings is offered to a non-owner; Playwright as `owner` and an invited Staff proves keyboard reach, collapse persistence, the 768 px rail, five tabs at 390 px, Settings only for `owner` and Sign out on desktop and mobile; the UI gate passes on `/app/work` and an unknown path.
- **Verification:** `unit:shell`, `e2e:shell`, `gate:shell`, `e2e:session`, `project-check`
- **Reopen Conditions:** The five mobile tabs change, or an item renders for a role that cannot use it.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Screen content, search, notifications, command palette, team switcher
- **Escalation Conditions:** Contract geometry conflicts with a `docs/spec/03` accessibility rule; resolve through Lane 2.

### TASK-043: PWA manifest, static asset cache and style CSP
- **Requirement:** AC-16 (constraints: AC-CJ-01, DEC-032 (7), `docs/spec/08`)
- **Risk Level:** R3 (private-cache and CSP boundary)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `application-security`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/public/**`, `apps/web/index.html`, `apps/web/src/app/main.tsx`, `apps/web/src/app/pwa/**`, `apps/web/worker/security-headers.ts`, `apps/web/tests/integration/routing*`, `apps/web/tests/e2e/pwa-*`, `docs/evidence/task-043/**`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/public/_headers`, `apps/web/worker/security-headers.ts`
- **Canonical Contract Owners:** `platform.pwa`, `security.response-headers`
- **Accepted Invariants:** `index.html` links `/manifest.webmanifest`, `theme-color` `#FFFFFF` and the icons. `/manifest.webmanifest`: `DotTeam`, `start_url` `/app`, standalone, white theme, PNG 192/512 and maskable icons rendered from the `d.` SVG with Playwright's Chrome. `src/app/pwa/register-service-worker.ts`, called from `main.tsx` in production builds only, registers a hand-written `public/sw.js`: install precaches only unhashed files (`/offline.html`, its CSS, wordmark, icons, manifest); content-hashed `/assets/*` are cached on first fetch (cache-first, 100 entries, oldest evicted); navigation is network-first with `/offline.html` as the honest fallback; `/api/*`, `/files/*`, `/p/*`, `/mcp*`, `/.well-known/*` and non-GET requests pass through untouched. Activation deletes other versions' caches; no offline writes, sync or push. `_headers` sends `no-cache` for `/sw.js`; private routes stay `private, no-store`. `style-src` drops `'unsafe-inline'` only if the built app shows no CSP violation, else keeps it with the measured cause; `_headers` equals `STATIC_APP_SECURITY_HEADERS`.
- **Depends On:** TASK-037
- **Regression Checks:** `routing-tests`, `pwa-e2e`, `pwa-ui-gate`, `project-check`
- **Visual Contract:** Offline fallback: white page, wordmark, "You're offline", one-line explanation, Retry. Rejected if it shows cached project data, a saved-looking state, a custom install banner or a dark splash.
- **Done when:** Routing tests assert manifest, `sw.js` and asset headers; Playwright on the preview build proves the manifest link and theme-color in the served HTML, registration, the offline fallback for a navigation, no Cache API entry for any `/api/` URL after a signed-in visit, and zero CSP violation reports with the chosen `style-src`; the UI gate passes on the offline page.
- **Verification:** `int:routing`, `e2e:pwa`, `gate:pwa`, `project-check`
- **Reopen Conditions:** A private response is stored by the service worker or Cache API.
- **Rollback/Migration State:** Not applicable; a later build can ship a self-unregistering `sw.js`.
- **Non-Scope:** Offline edits, push, background sync, install prompt UI, device validation (Batch 09)
- **Escalation Conditions:** Installability conflicts with `TASK-004` routing; resolve through Lane 1 with a routing test.

### TASK-041: Synthetic local workspace seed
- **Requirement:** AC-01 (constraints: AC-14, DEC-006, DEC-030)
- **Risk Level:** R3 (writes auth identities)
- **Job:** implementation
- **Capability:** `testing-engineering`, `better-auth-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/dev-seed/**`, `apps/web/tests/e2e/prepare-state.mjs`, `apps/web/tests/e2e/helpers/seed-*`, `apps/web/tests/integration/seed-*`, `apps/web/tests/unit/seed-*`, `apps/web/tests/helpers/seed-*`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/lib/dev-seed/**`
- **Canonical Contract Owners:** `dev.synthetic-seed`
- **Accepted Invariants:** `seed-synthetic.ts` writes only through existing services as the bootstrapped `owner` (transport `cli`): `TASK-008` invitation create and accept, `TASK-040` teams, `TASK-039` project create and `TASK-051` suspension. Batch 01 has no lifecycle actions, so every seeded project is `draft`; the needs-owner project comes from suspending its owning Director. `seed-synthetic-cli.mjs --persist-to <dir>` writes only to a local persisted D1 through `getPlatformProxy` (`remoteBindings: false`), reads `DOTTEAM_SEED_PASSWORD` from the environment (`secrets-env run`, never argv), refuses when a member other than the bootstrapped owner and the seed personas exists, and is idempotent. Dataset (`example.test` only): `owner`; Director in Delivery; CTO in Engineering; Staff in Delivery, Engineering and Ops; a suspended Ops Director; ≥ 30 projects including a two-team project, a 120-character name, an empty brief, a `retainer` project, a `requiresOwnerApproval` project and the needs-owner project. `prepare-state.mjs` seeds after migrating; `seed-*` helpers give Playwright the personas.
- **Depends On:** TASK-039, TASK-040, TASK-051
- **Regression Checks:** `seed-tests`, `seed-unit`, `project-api-tests`
- **Done when:** Seeding the test D1 twice gives identical counts; the visibility matrix holds through the `TASK-050` predicate (Ops Staff sees only Ops projects, Delivery Staff only Delivery, `owner` all); the CLI against a temporary persist directory exits 0 twice with equal counts, and exits non-zero without writing when a foreign member exists or the password variable is missing.
- **Verification:** `int:seed`, `heavy-run --lock dotteam-env -- pnpm test --project unit seed` (`seed-unit`), `int:project-api`
- **Reopen Conditions:** A screen task needs a state the seed cannot produce through Batch 01 operations.
- **Rollback/Migration State:** Local only; delete the persist directory to reset.
- **Non-Scope:** Real data, hosted seeding, screens, lifecycle changes
- **Escalation Conditions:** A service cannot run under `getPlatformProxy`; resolve through Lane 1 by calling the same service functions with the proxy's `DB`.

### TASK-046: UI-03 Project Overview (Batch 01 slice)
- **Requirement:** UI-03 (constraints: AC-05, AC-15, AC-17, DEC-020, DEC-022, DEC-024 (3))
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app/projects/$projectId.tsx`, `apps/web/src/app/features/project-overview/**`, `apps/web/tests/e2e/project-overview-*`, `docs/evidence/task-046/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-overview`
- **Accepted Invariants:** Reads the `TASK-039` detail hook; `404` renders the neutral not-found state without echoing the id. Header: name, lifecycle, accountable owner, teams, dates, reporting mode, and a "Requires owner approval" label when set. Health and progress show `Unknown` with a one-line basis, "No verified milestones yet" (`finite`) or "No period KPIs recorded yet" (`retainer`), never 0 % or a color. Sections: Brief (or empty state) and Details. A needs-owner notice shows to everyone; for `owner` it offers Assign owner (eligible leaders from the `TASK-040` directory, the `TASK-051` endpoint, one idempotency key per open dialog, `409`/`422` inline). No other edit or lifecycle action.
- **Depends On:** TASK-038, TASK-039, TASK-040, TASK-041, TASK-051
- **Regression Checks:** `project-overview-e2e`, `project-overview-ui-gate`, `project-check`
- **Visual Contract:** `/app/projects/:projectId`: identity, owner, lifecycle and health are separate labelled values, never one badge; long names wrap; mobile stacks header and details; the dialog is full-screen below 768 px. States: loading, not found, needs owner, empty brief, `Unknown` per reporting mode, assign error. Rejected if a progress bar, invented percentage, colored health without reason or a dead action appears.
- **Done when:** Playwright with seeded personas proves owner, member and unrelated (not-found) access, needs-owner and empty-brief states, both `Unknown` texts, and owner assignment clearing the notice while a Director sees no Assign action; the UI gate passes on the snapshots.
- **Verification:** `e2e:project-overview`, `gate:project-overview`, `project-check`
- **Reopen Conditions:** Health or progress renders a value without a verified basis.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Milestones, health and override (Batch 03), updates and tasks (Batch 02), publication (Batch 04), project edit, lifecycle actions
- **Escalation Conditions:** A UI-03 element needs data the API lacks; omit it and resolve through Lane 2.

### TASK-044: UI-02 Project Directory with create project
- **Requirement:** UI-02 (constraints: AC-01, AC-14, AC-17, DEC-019, DEC-029)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app/projects/index.tsx`, `apps/web/src/app/features/project-directory/**`, `apps/web/src/components/data-table/**`, `apps/web/tests/e2e/project-directory-*`, `docs/evidence/task-044/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.project-directory`, `ui.data-table`
- **Accepted Invariants:** Data comes only from `src/app/api/` hooks; the route validates search with the `TASK-039` UI-02 schema, so search and filters live in the URL and survive refresh and Back. A `DataTable` (TanStack Table over the ported `table`) shows Name, Lifecycle, Accountable owner, Teams, Target date, Updated; a row opens a right `Sheet` peek (owner, teams, dates, brief, Open project) keeping list context. Mobile uses cards and a filter sheet. "New project" exists only for leaders: a dialog (full-screen on mobile) with the shared schema, teams limited to the caller's for Director/CTO, owner choices from the `TASK-040` directory, one idempotency key per open form, inline `422`, `409` recovery, then navigation to `/app/projects/$projectId`; blank projects only. "Load more" pages by cursor.
- **Depends On:** TASK-038, TASK-039, TASK-040, TASK-041
- **Regression Checks:** `project-directory-e2e`, `project-directory-ui-gate`, `project-check`
- **Visual Contract:** `/app/projects`: title, search, filter chips, white table (40 px head, 14 px cells, tabular dates), lifecycle as text, long names wrapping in cards and truncated with tooltip in the table. States: loading, first-run empty, filtered empty with reset, error with retry, peek open, form errors. Rejected if a KPI strip, chart, unexplained health dot, sideways page scroll at 390 px or a Staff create button appears.
- **Done when:** Playwright with seeded `owner`, Director and Staff proves search, URL filters surviving refresh, Back from `/app/projects/<id>` restoring filters (no assertion on that page's body), peek focus return, create success and field errors, no create button for Staff and no Delivery rows for Ops Staff; the UI gate passes on the snapshots.
- **Verification:** `e2e:project-directory`, `gate:project-directory`, `project-check`
- **Reopen Conditions:** The directory shows a project the API would deny, or a filter is lost on Back.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Project edit, bulk actions, saved views, export, health columns (Batch 03)
- **Escalation Conditions:** The `DataTable` cannot meet the 390 px rule; resolve through Lane 2 with the card list.

### TASK-052: Teams settings screen
- **Requirement:** AC-01 (constraints: AC-17, DEC-020, `docs/spec/04`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app/settings/teams.tsx`, `apps/web/src/app/features/team-admin/**`, `apps/web/src/app/features/settings-nav/**`, `apps/web/tests/e2e/team-admin-*`, `docs/evidence/task-052/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.team-admin`, `ui.settings-nav`
- **Accepted Invariants:** `/app/settings/teams` is `owner`-only (others get the shell not-found state). `settings-nav` renders Members and Teams tabs for both settings pages. A table lists teams (name, member count); dialogs create, rename, add and remove members through `TASK-040` hooks, each with one idempotency key per open dialog and `expectedVersion`, showing `409` and `422` (including the owner-eligibility refusal) inline; removal asks for confirmation.
- **Depends On:** TASK-038, TASK-040, TASK-041
- **Regression Checks:** `team-admin-e2e`, `team-admin-ui-gate`, `project-check`
- **Visual Contract:** White tabbed table page; counts as text; dialogs full-screen below 768 px. States: loading, empty, error, duplicate name, conflict, hiding refusal. Rejected if a non-owner sees the page, a removal skips confirmation, or a colored team badge appears.
- **Done when:** Playwright as `owner` proves create, rename, add and remove with the owner-eligibility refusal shown, a stale-version conflict from a second context, and not-found for a Director; the UI gate passes on the snapshots.
- **Verification:** `e2e:team-admin`, `gate:team-admin`, `project-check`
- **Reopen Conditions:** The page offers an action the API refuses for that role or state.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Team pages `UI-07` and team roles (Batch 03), member administration (`TASK-047`)
- **Escalation Conditions:** The settings tabs conflict with shell navigation; resolve through Lane 2.

### TASK-047: Members and invitations settings screen
- **Requirement:** AC-02 (constraints: AC-01, AC-17, DEC-020, DEC-032 (2), `docs/spec/04`)
- **Risk Level:** R3 (one-time invitation and recovery URLs)
- **Job:** implementation
- **Capability:** `admin-product-ux`, `better-auth-security`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app/settings/members.tsx`, `apps/web/src/app/features/member-admin/**`, `apps/web/tests/e2e/member-admin-*`, `docs/evidence/task-047/**`, `CODEMAP.md`
- **Protected Paths:** `apps/web/src/app/features/member-admin/**`
- **Canonical Contract Owners:** `ui.member-admin`
- **Accepted Invariants:** `/app/settings/members` is `owner`-only (others get not-found) and uses the `settings-nav` tabs. A plain `ui/table` lists members (name, email, role, status, teams) and pending invitations. Actions: invite and revoke (`TASK-008` endpoints; the URL shown once with copy), issue a recovery link (`TASK-008`; shown once), change role, edit teams (`TASK-040`), suspend (confirmation listing affected projects, reason required), reinstate, and remove (per-project transfer to eligible leaders, reason required) through `TASK-051`. One-time URLs live only in dialog state, never in the query cache, storage, URL or logs, and are dropped on close. `/api/v1/*` dialogs keep one idempotency key, send `expectedVersion` and show `409`/`422` inline; invite, revoke and recovery dialogs call `/api/auth/*`, parse the Better Auth `{ code, message }` body and show `400`/`409`/`429` inline.
- **Depends On:** TASK-038, TASK-040, TASK-041, TASK-051, TASK-052
- **Regression Checks:** `member-admin-e2e`, `member-admin-ui-gate`, `session-e2e`, `project-check`
- **Visual Contract:** White tabbed table page; danger `#B91C1C` buttons only inside confirmations; status as text; dialogs full-screen below 768 px. States: loading, error, URL shown once, suspend and remove confirmations, transfer required, conflict. Rejected if a destructive action skips confirmation, a URL stays visible after its dialog closes, or a non-owner sees the page.
- **Done when:** Playwright as `owner` proves invite then accept in a second context, recovery link then reset, suspension (the member's next request fails in their context), reinstatement, transfer-then-remove and not-found for a Director; after a URL dialog closes, no copy of the URL exists in `localStorage`, `sessionStorage` or the query cache; the UI gate passes on the snapshots.
- **Verification:** `e2e:member-admin`, `gate:member-admin`, `e2e:session`, `project-check`
- **Reopen Conditions:** The screen offers an action the API refuses, or a one-time URL persists after its dialog closes.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Grant matrix editor, team pages `UI-07` (Batch 03), audit log viewer
- **Escalation Conditions:** The dialogs exceed one session; split recovery and invitations into a follow-up task.

### TASK-045: UI-01 Workspace Overview
- **Requirement:** UI-01 (constraints: AC-15, AC-17, DEC-018, `docs/spec/03`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `ui-validation`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/routes/app/index.tsx`, `apps/web/src/app/features/workspace-overview/**`, `apps/web/tests/e2e/workspace-overview-*`, `docs/evidence/task-045/**`, `CODEMAP.md`
- **Canonical Contract Owners:** `ui.workspace-overview`
- **Accepted Invariants:** Reads only the `TASK-039` summary and list hooks, so counts and lists share one definition and scope. Leaders: scope and "as of HH:mm WIB" header, Needs attention (needs-owner projects), four counts (Active, Draft, On hold, Needs owner) linking to UI-02 with the matching typed search, and five recently updated projects. Staff: their projects first, then the same counts. Updates, finance, workload and health widgets are omitted until their records exist (`DEC-018`); a count shows `0` only when the scoped count is zero.
- **Depends On:** TASK-038, TASK-039, TASK-041, TASK-044
- **Regression Checks:** `workspace-overview-e2e`, `workspace-overview-ui-gate`, `project-check`
- **Visual Contract:** `/app`: one heading, attention before counts, counts as plain labelled numbers with drill-down, recent projects as a compact list. States: loading, no projects, nothing needs attention, partial failure, stale after a failed refresh. Rejected if an invented metric, icon tile, sparkline, chart, gradient, dead widget or tinted banner appears.
- **Done when:** Playwright proves leader versus Staff layouts, each count equal to the rows UI-02 lists for the same filter, drill-downs landing on those filters, and Ops Staff counts excluding Delivery (the draft-only seed, `L2-14`, leaves Active and On hold at `0`); the UI gate passes on the snapshots.
- **Verification:** `e2e:workspace-overview`, `gate:workspace-overview`, `project-check`
- **Reopen Conditions:** An Overview count differs from UI-02 for the same filter.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Updates, check-ins, My Work (Batch 02), health and portfolio charts (Batch 03), finance (Batch 07)
- **Escalation Conditions:** A persona needs a metric without a source record; omit it and resolve through Lane 2.

### TASK-048: Batch 01 gate and evidence
- **Requirement:** AC-17 (constraints: AC-01, AC-02, AC-14, AC-15, AC-16, AC-19, AC-INT-02, AC-INT-03, AC-INT-04, AC-INT-12, DEC-031 (5)–(7))
- **Risk Level:** R2
- **Job:** review
- **Capability:** `ui-validation`, `admin-dashboard`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `docs/evidence/**`, `docs/spec/09-delivery-roadmap.md`, `docs/spec/12-acceptance-and-traceability.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `CODEMAP.md`
- **Canonical Contract Owners:** `delivery.batch-gate`
- **Accepted Invariants:** Evidence runs on the final Batch 01 commit, never reused. Every screen and state (sign-in, invite, reset, access removed, `/app`, `/app/work`, `/app/inbox`, `/app/more` at 390 px, unknown `/app/*`, `/app/projects`, a project overview, both settings pages, offline) passes the UI gate as seeded `owner`, Director and Staff where reachable, plus an independent cross-family visual verdict (`DEC-031` (7)). Spec 12 rows change only to Verified with evidence (local), Blocked with reason or Deferred with target batch.
- **Depends On:** TASK-032, TASK-033, TASK-034, TASK-035, TASK-036, TASK-037, TASK-038, TASK-039, TASK-040, TASK-041, TASK-042, TASK-043, TASK-044, TASK-045, TASK-046, TASK-047, TASK-049, TASK-050, TASK-051, TASK-052
- **Regression Checks:** `project-check`, `codemap-check`, `ci-local`, `e2e-all`, `ui-gate-all`, `md-links`, `ledger-verify`
- **Done when:** On the final commit every listed check exits 0, the visual verdict accepts each screen, `docs/evidence/batch-01/summary.md` lists every task, commit, run, screen verdict and snapshot, and spec 12 updates the `AC-01`, `AC-02`, `AC-14`, `AC-15`, `AC-16`, `AC-17`, `AC-19`, `AC-INT-02`, `AC-INT-03`, `AC-INT-04` and `AC-INT-12` slices Batch 01 touched.
- **Verification:** `project-check`, `codemap-check`, `ci-local` (run directly, not inside `heavy-run`), `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` (`e2e-all`), `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` (`ui-gate-all`), `python3 -B scripts/check-md-links.py` (`md-links`), `delivery-ledger --repo . verify` (`ledger-verify`)
- **Reopen Conditions:** A later batch finds a Batch 01 screen or scope rule failing on the recorded commit.
- **Rollback/Migration State:** Not applicable
- **Non-Scope:** Human usability sessions (Batch 09), hosted checks (Final Deployment Phase)
- **Escalation Conditions:** The visual verdict rejects a screen; reopen that task instead of weakening the gate.
