# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

Older entries: [`docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`](docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md) , [`docs/archive/BUILD-LOG-2026-12-19-predev.md`](docs/archive/BUILD-LOG-2026-12-19-predev.md) and [`docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md`](docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md).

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

## 2026-12-20 — Wave 1.3 end gate and tranche B roll (Batch 01)

- On `4c98b7a`: `project-check --full` VERIFIED (4/4), `delivery-ledger verify`
  READY, `codemap` current (256), md-links 0 broken, `ai-policy-lint` exit 0,
  unwrapped `ci-local` PASS.
- Tranche A contracts (Waves 1.0–1.3) archived verbatim to
  `docs/archive/TASKS-2026-12-20-b.md`; tranche B contracts (`TASK-051`, `038`,
  `043`, `041`, `046`, `044`, `052`, `047`, `045`, `048`) moved verbatim into
  `TASKS.md`; the staging file keeps only its review record. Batch 00a
  `BUILD-LOG.md` entries rotated to
  `docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md`.
- Protocol slip (no evidence lost): `TASK-040` bound `teams-tests` (one command
  covering `teams-api` and `members-directory`) instead of `teams-api-tests` and
  `members-directory-tests`; `TASK-037` bound `e2e-session`, `gate-session`,
  `auth-invite-tests` instead of `session-e2e`, `session-ui-gate`, `auth-tests`,
  `invite-tests`. The same commands ran and passed. From Wave 1.4 the check
  names are copied verbatim from each contract's Regression Checks.
- `TASK-037` review nits applied to `ARCHITECTURE.md` (open-redirect row names
  `sign-in-page.tsx` and carries the "unusable `next` stays in the address bar"
  Accept).
- Carried into Wave 1.4: `TASK-051` adds `session`/`verification` deletes to the
  guarded child allowlist, makes `buildGuardedCompositeBatch` reject a stray
  `rootConditions` step, and tests L2-03 with a suspended non-owner accountable
  owner; `TASK-038` resolves the 64 px `design/admin-contract.json` header vs
  56 px in `docs/spec/03` through Lane 1/2 and replaces the temporary sign-out
  bar; `TASK-044`/`047` invalidate project queries after team commands.

## 2026-12-20 — TASK-051 member administration and owner reassignment (Batch 01 Wave 1.4)

- Worker child (Claude Opus 5.5 `high`, worktree `task-051`); integrated by `p1`
  through `RUN-20261220T030213Z-1d645161` (R3); `tests/unit/member-admin-*`
  allowed beyond the contract paths (contract test only).
- Owner-only role change, suspend, reinstate, remove, `owned-projects` read and
  `PUT /api/v1/projects/:projectId/owner`. Suspend/remove delete the user's
  `session` and reset `verification` rows (remove also `team_membership`) in
  the batch that stamps the member; suspend flags owned open projects
  `needs_owner` and moves `active` → `on_hold`; remove and demotion to Staff need
  one eligible transfer per owned open project (422 `TRANSFER_REQUIRED`, nothing
  changes); the `owner` membership answers 404.
- `p1` rulings during the run: (Lane 1) composite steps carry allowlisted step
  conditions `owns_only_listed_projects` (member) and
  `eligible_project_owner_of_row` (project), validated in builder and
  orchestrator, never dropped, closing three pre-check races in SQL; the
  composite digest covers the caller request plus audit reason, and replay
  rechecks current owner authority first; reset rows deleted by
  `verification.value = user_id` (Better Auth stores `value: user.id`, identifier
  hashed) with a `// lazy:` ceiling. (Lane 2, Dotflow) owner-only
  `owned-projects` (open projects, capped at the 49-step composite with
  `truncated`); more owned open projects than one composite holds → 422
  `TOO_MANY_OWNED_PROJECTS`, never a partial removal.
- Review 1 `REQUEST_CHANGES` (production code sound): CODEMAP described the old
  composite rule; removal test lacked `/files/*` and session-authenticated
  `/api/auth/*` proof; no demoted-caller replay test. Fix pass added both tests
  (upload-backed file download, bystander control), put `auditReason` in the
  digest; `p1` fixed the docs. Probes: worker 12, reviewer 3, all caught.
  Re-review `APPROVE`.
- Accepted: reassigning to the current owner bumps the version only; the
  workerd test log carries ~33 pre-existing "FOREIGN KEY constraint failed"
  lines from older suites (exit 0) — clean up before `TASK-048`.

## 2026-12-20 — TASK-038 responsive app shell (Batch 01 Wave 1.4)

- Worker child (Claude Opus 5.5 `high`, worktree `task-038`); integrated by `p1`
  through `RUN-20261220T033132Z-2f4e59bf` (R3: the pre-approved extension edits
  `session-boundary.spec.ts`).
- Shell around every `/app` page: role allow-list navigation registry (Settings
  for `owner` only, unknown role nothing, disabled modules omitted), 256/48 px
  collapsible sidebar ≥ 1024 px, 48 px rail 768–1023 px, five ≥ 44 px bottom
  tabs < 768 px, 64 px header, skip link, account popover around the unchanged
  `SignOutButton`, neutral not-found behind the session boundary.
- `p1` rulings: (Lane 1) geometry follows `design/admin-contract.json`
  (`DEC-029`); `docs/spec/03` shell table reconciled in this change (old
  240/216 px sidebar, 64 px rail, 56 px header superseded). (Lane 2, Dotflow)
  More current on `/app/settings/*`, 32 px rail icons, plain-text header title.
- Review 1 `REQUEST_CHANGES`: the shell renders "signed in as" lowercase, so
  the case-sensitive private-text watcher in `session-boundary.spec.ts` was
  vacuously false. Fix pass watches the persona name case-insensitively with a
  positive control, adds collapsed-sidebar and 768 px rail account-menu tests;
  probe (delete `queryClient.clear()`) caught by worker and reviewer.
  Re-review `APPROVE`.
- Carried: indigo `bg-primary` tooltip in the `TASK-049` primitive, focus-ring
  offset and `scroll-padding-top` for the sticky header (next task touching
  `components/ui/` or `styles/index.css`); `docs/evidence/task-038/verification.md`
  still counts 7 shell tests (now 8) — refresh in the Batch 01 evidence pass.

## 2026-12-20 — TASK-043 PWA, service worker and style CSP (Batch 01 Wave 1.4)

- Worker child (Claude Opus 5.5 `high`, worktree `task-043`); integrated by `p1`
  through `RUN-20261220T042220Z-04646b73` (R3) on top of the `TASK-038` shell;
  the fix pass ran directly on `main` (shell selectors only exist there) with
  `p1` idle.
- Manifest and icons (rendered from the `d.` monogram), production-only
  registration of a hand-written `sw.js`: navigations network-first with only
  `/offline.html` as fallback, `/assets/*` cache-first (100 entries), private
  route classes and non-GET pass through, caches named by precache content hash
  plus build id; offline page with a script-free `href=""` Retry.
- `p1` rulings: (Lane 1) keep `style-src 'unsafe-inline'` with measured cause
  (sonner injects a `<style>`; account popover none; Radix modal from source
  only), zod jitless removes the pre-existing `script-src` eval violation, no
  `immutable` on `/assets/*` (SPA 200 fallback), `viewport-fit=cover` deferred to
  Batch 09 device validation (safe-area padding evaluates to 0 meanwhile).
  (Lane 2, Dotflow) Retry as a plain link rather than an extra script file.
- Review 1 `REQUEST_CHANGES`: redirected `/assets/*` answers could be stored;
  redirected precache copy kept `Content-Encoding`/`Content-Length`; the CSP
  overlay step was silently skipped after `TASK-038` (popover is
  `aria-haspopup="dialog"`). Fix pass added refusal rules with runtime
  interception tests and a positive control, header stripping with a test, an
  unconditional popover step, `/mcp` in the pass-through loop. Probes: worker
  9 + 6, reviewers 2, all caught except the documented f4 (Content-Encoding
  deletion caught only by the routing source check; no compressing local
  origin). Re-review `APPROVE`.
- Carried: re-measure CSP with the first Radix modal open (likely `TASK-044`/
  `046`/`047`).

## 2026-12-20 — Batch 01 Wave 1.4 end gate

- `TASK-051` (`21886af`), `TASK-038` (`b76f3d3`) and `TASK-043` (`6807436`)
  committed. Gate on `6807436`: `project-check --full` VERIFIED,
  `delivery-ledger verify` VERIFIED, `codemap` 295/295, md-links 0 broken,
  `ai-policy-lint` exit 0; `contrast-check.py` and unwrapped `ci-local` FAILED.
- Cause (`p1` slip in `TASK-038`): reconciling the `docs/spec/03` shell table
  merged Wide and Compact desktop into one row, dropping the compact 20–24 px
  gutter and overlay detail; `contrast-check.py` pins that table at five rows
  and is not part of `project-check`. Fixed by restoring both desktop rows with
  `DEC-029` geometry. Protocol: any task touching `docs/spec/03` records
  `contrast-check` as an extra ledger check.
- `TASK-041` Allowed/Protected Paths gain `src/lib/auth/bootstrap-owner-cli.mjs`
  for the carried `TASK-032` `envFiles` fix (Lane 1, `p1`).

## 2026-12-20 — TASK-041 synthetic local workspace seed (Batch 01 Wave 1.5)

- Worker child (Claude Opus 5.5 `high`, worktree `task-041`); integrated by `p1`
  through `RUN-20261220T052957Z-167970ae` (R3; run boundary also allowed
  `ARCHITECTURE.md` for the seed CLI threat row).
- `seed-synthetic.ts` refuses unexpected users before any write, then writes
  only through the `TASK-007`/`008`/`039`/`040`/`051` services as the owner over
  `cli` (lookup-before-create, deterministic idempotency keys): owner, six
  personas, Delivery/Engineering/Ops, 31 `draft` projects; the needs-owner
  project comes from suspending the Ops Director. `seed-synthetic-cli.mjs
  --persist-to` (env-only password, absent `envFiles`, `remoteBindings: false`);
  `prepare-state.mjs` seeds the e2e state. Carried `TASK-032` fix:
  `bootstrap-owner-cli.mjs` no longer reads `.dev.vars` (empirical test on a
  synthetic file).
- Lane 1 (worker): Vite `runnerImport` (experimental; `configFile: false`,
  `envDir: false`, verified by the reviewer) loads the TypeScript services in
  Node; synthetic e2e persona password constant follows `E2E_OWNER`.
- Review 1 `APPROVE` with 3 Low; `p1` fixed them in the run: a password typed
  as a positional argument was echoed by Node's parseArgs error (now fixed
  message + code, tested for three argv shapes), integration test for a foreign
  member on an empty store (probe: refusal after bootstrap → caught), one
  indentation. Probes: worker 6, reviewers 2, `p1` 1, all caught. Delta
  re-review `APPROVE`.
- Accepted: invitation acceptance keeps `web` transport and invitee actor (six
  audit rows); atomic per service call, resumes on re-run; the unit project
  gains ~40 s of CLI tests.
- 2026-12-20 Wave 1.6 prep (`p1`, R0): `TASK-046`/`044`/`052`/`047`/`045`
  route Allowed Paths corrected to the flat TanStack files already on disk
  (`routes/app.projects.index.tsx`, `app.projects.$projectId.tsx`,
  `app.settings.teams.tsx`, `app.settings.members.tsx`, `app.index.tsx`).

## 2026-12-20 — TASK-052 Teams settings screen (Batch 01 Wave 1.6)

- Worker child (Claude Opus 5.5 `high`, worktree `task-052`, parallel with
  `TASK-046`/`044`); integrated by `p1` through `RUN-20261220T065238Z-4aee211f`
  (R2, boundary `PASS`). The first run `RUN-20261220T065217Z-70e94483` was
  started with `UI-01` instead of the contract's `AC-01` and closed `FAIL`
  before any check (bookkeeping; `p1` now copies the requirement from the
  contract line).
- Owner-only `/app/settings/teams`: team table with a non-modal row actions
  menu, create/rename/add/remove dialogs (one `Idempotency-Key` per open
  dialog, `expectedVersion`, 409 reload showing what changed, owner-eligibility
  refusal inline, removal confirmed in the same dialog), project queries
  invalidated after every team command; non-owners get the neutral not-found
  with no team request. `features/settings-nav/` Members | Teams links for
  `TASK-047`.
- Lane 2 (worker, Dotflow): tabs as route links, row actions in a menu (three
  buttons do not fit at 390 px), confirmation inside the dialog (no stacked
  modals), conflict recovery in place.
- `p1` ruling for the wave: `app-boot.spec.ts` is patched only on `main` during
  each integration (parallel workers would conflict); it gains a `hasScreen`
  flag that keeps the `data-route-id` check. The `TASK-043` carry closes: with
  `'unsafe-inline'` removed, the modal dialog scroll lock and Radix Select each
  inject one inline `<style>` (measured); `ARCHITECTURE.md` updated.
- Carried: the e2e run leaves `Synthetic Team <id>` rows for later suites in
  the same run; the header still reads "Settings" above a Director's
  not-found (`TASK-038` path title).

## 2026-12-20 — TASK-044 project directory with create (Batch 01 Wave 1.6)

- Worker child (Claude Opus 5.5 `high`, worktree `task-044`); integrated by `p1`
  through `RUN-20261220T073900Z-f1ed56cc` (R2, boundary `PASS`).
- `/app/projects`: URL search and filters validated by
  `projectDirectorySearchSchema` (bounded, invalid values dropped), cursor
  Load more, table ≥ 768 px and wrapping cards below, peek panel with focus
  return, create dialog for owner/Director/CTO (one `Idempotency-Key` per open
  form, 400/403/409/422/503 recovery, project query invalidation), runtime
  loading/empty/filtered-empty/error/denied states; shared `ui.data-table`
  (TanStack Table v8). UI gate fixes by the worker: 24 px checkbox and row
  targets, two-cycle skeleton pulse.
- CSP re-measured with the create dialog and select open (react-remove-scroll
  and Radix Select inject inline `<style>`), matching `TASK-052`.
- First `e2e-full` record `FAIL`: the `TASK-038` DEC-018 check scanned the whole
  page and matched the seed project "Search Index Rebuild". `p1` expanded the
  run scope to `shell-navigation.spec.ts` and limited the check to the shell
  chrome (header, sidebar, tab bar) with a non-empty guard; probe (a "Search"
  button in the header) caught; worker probes 4, all caught.

## 2026-12-20 — TASK-046 project overview (Batch 01 Wave 1.6)

- Worker child (Claude Opus 5.5 `high`, worktree `task-046`); integrated by `p1`
  through `RUN-20261220T080346Z-554109ba`, raised to R3 because `p1` edited the
  `TASK-037` spec `session-boundary.spec.ts`.
- `/app/projects/$projectId`: loading skeleton without values, neutral 404 that
  never shows the id, error with Retry, header values, needs-owner notice for
  every viewer with Assign owner for the workspace `owner` only (Worker still
  decides), assign dialog with one key per open dialog, inline 422 and 409
  Reload, `Unknown` health and progress with a reason, WIB details.
- Lane 1 (worker): still skeleton (UI gate rejects endless pulse), manual focus
  return. Lane 2 (worker, Dotflow): notice under the title so Assign stays above
  the 390 px fold; Details shows only real Batch 01 fields.
- `p1` spec patches: `session-boundary.spec.ts` deep-link test asserts the
  not-found state, the neutral copy and no id; `app-boot.spec.ts` tolerates only
  Chrome's exact 404 console line in the route-mount test (stricter than the
  worker's proposal to drop every "Failed to load resource" line). Probes:
  worker 4, reviewer 1 (id echo), all caught. Review `APPROVE`.
- Carried: a background refetch answering 404 keeps the cached project visible
  until reload (check `NOT_FOUND` before the cached branch; next task touching
  the overview); shared `DataState` Retry is 36 px at 390 px (fix centrally with
  the UI polish carry).

## 2026-12-20 — TASK-045 workspace overview (Batch 01 Wave 1.7)

- Worker child (Claude Opus 5.5 `high`, worktree `task-045`); integrated by `p1`
  through `RUN-20261220T092745Z-305109ad`. Contract R2; effective R3 because
  `p1` edited the auth spec `session-auth-pages.spec.ts`.
- `/app`: leaders (owner, Director, CTO) see scope and "as of HH:mm WIB", Needs
  attention, four counts linking to UI-02 with the exact typed search, and five
  recent projects; Staff see their projects first, then the counts. Only the
  `TASK-039` summary and list hooks are read; a count shows `0` only from a
  loaded summary; failed refresh keeps the last counts with their time.
- Lane 2 (worker, Dotflow): one "No projects yet" first-run state instead of
  zeroed widgets; Staff omit Needs attention (only the owner can assign) but keep
  the Needs owner count; an explicit Refresh button makes the stale state
  reachable. Lane 1: expected counts come from each persona's list API because
  other suites create projects in the same run.
- `p1` spec patches: `app-boot.spec.ts` marks `/app` `hasScreen` and waits for
  `networkidle` after each app route so the next navigation does not cancel its
  queries (cancelled requests still count as errors; 5/5 repeat runs);
  `session-auth-pages.spec.ts` checks the Overview heading after sign-in.
- Review 1 `REQUEST_CHANGES`: High `app-boot` `net::ERR_ABORTED` on `/app`
  (reproduced by the reviewer), Low silent failed refresh in the first-run
  state, Low indentation; all fixed in-run (new first-run stale assertions,
  probe caught) and delta review `APPROVE`. Probes: worker 4, reviewer 1, `p1`
  1, all caught.
- Watch: `networkidle` in `app-boot` must become an explicit ready assertion
  once any app route keeps a persistent stream (realtime batches).

## 2026-12-20 — TASK-047 Members and invitations settings screen (Batch 01 Wave 1.7)

- Worker child in worktree `task-047`: the first worker hung in compaction and
  was stopped (p2 Lane 1); the continuation worker finished every check but hit
  a `9router-fantastico/cc/*` 429 on its final summary turn. p2 switched `p1`
  and Pi workers to `antigravity/claude-opus-5-5` `high` (reviewers stay
  `antigravity/gemini-4-neon` `high`; zero ChatGPT). `p1` verified the worktree
  diff and log directly (no redundant worker) and integrated through
  `RUN-20261220T110359Z-39744219` (R3).
- Owner-only `/app/settings/members` under `settings-nav`: member and invitation
  tables, invite/revoke/recovery through `/api/auth/*` with parsed Better Auth
  `{ code, message }`, one-time URLs only in dialog state (shown once with Copy,
  dropped on close, same-origin only), change role, edit teams, suspend (owned
  projects listed, reason required), reinstate, remove (per-project eligible
  owner, `TRANSFER_REQUIRED` reopen); one `Idempotency-Key` per open dialog,
  `expectedVersion`, inline 409/422; Director gets not-found with no requests.
  Worker probes 9 + 8, UI gate 27/27.
- `p1` patches: `app-boot.spec.ts` marks `/app/settings/members` `hasScreen`;
  `ARCHITECTURE.md` threat row for the screen.
- Review: run as a separate `pi -p --model antigravity/gemini-4-neon:high`
  process (agy subagents cannot pin that model); `APPROVE`, reviewer probe
  restored byte-identical. Carried (UX only): `owned-projects` 403 inside
  offboarding dialogs shows a generic error instead of not-owner; submit stays
  enabled when the reload after 409 finds nothing; edit-teams key reuse on
  add→remove→add returns a safe 409.

## 2026-12-20 — Wave 1.7 end gate; TASK-048 first attempt rejected by the visual verdict

- Wave 1.7 gate on `301c486`: `project-check --full` VERIFIED, ledger VERIFIED,
  `codemap` 364/364, md-links 0 broken, `ai-policy-lint` and `contrast-check`
  exit 0, unwrapped `ci-local` PASS.
- `TASK-048` (`RUN-20261220T113329Z-4b2c4526`): pre-pass on `301c486` gave
  `e2e-all` 104/104 and `ui-gate-all` 192/192; 52 PNGs rendered from the
  snapshots went to an independent `pi -p --model antigravity/gemini-4-neon:high`
  visual verdict, which REJECTED three screens: disabled buttons faded by
  `disabled:opacity-50` instead of `docs/spec/03` "text-muted on muted"
  (workspace overview refreshing, project overview assign conflict) and a select
  trigger clipping a long new-owner label mid-glyph without an ellipsis
  (member-admin transfer required). Per the contract escalation the gate was
  not weakened: the run closed `FAIL` with no check recorded, the draft evidence
  was set aside, and `TASK-053` (pre-accepted under `DEC-031` (5)) reopens the
  `TASK-049` primitives, adding the spec-mandated `control-boundary` border on
  secondary buttons. `TASK-048` re-runs on the new final commit.
- Carried Low suggestions from the verdict: hide directory toolbar on
  permission-denied, one `en` date format across screens, one owner role label,
  a "Back to sign in" exit on the invalid recovery link.

## 2026-12-20 — TASK-053 Batch 01 visual-gate fixes

- Worker child (ACP `antigravity/claude-opus-5-5` `high`, worktree `task-053`;
  its session hit the provider limit after its own `ui-gate-all` 192/192 PASS);
  integrated by `p1` through `RUN-20261220T123930Z-aeeca662` (R2).
- `button.tsx`: disabled buttons are `text-muted` on `muted` with no opacity
  reduction (`cursor-not-allowed`, `pointer-events-none` kept; `link` stays
  transparent); `outline` uses the `control-boundary` border. `select.tsx`: the
  value truncates with an ellipsis before the chevron; disabled trigger and items
  use the muted tokens. Redundant local overrides removed in
  `offboarding-fields.tsx` and `directory-toolbar.tsx`.
- `ui-primitives-states.spec.ts` measures computed styles on real screens
  (assign conflict, workspace refreshing, outline Refresh, long new-owner label
  at 390 and 1366 px). `p1` probes 3/3 caught (opacity back, outline border
  removed, select truncate removed), restored by hash.
- First `e2e-all` record FAILED (two tests): the new member-admin test could not
  find its member because the full run fills more than the directory's first
  page (shared `openMemberAction` reads page 1 only); fixed with a paging helper
  inside the spec. `project-directory-ui` peek/Back failed once and then passed
  4/4 repeats and inside the next full run (107/107): recorded as a flake to
  watch, not fixed.
- Carried to Batch 02 (`TASK-059`): `disabled:opacity-50` still in `input`,
  `textarea`, `checkbox`, `dropdown-menu` items, `label`, `tabs`, `sidebar` and
  the `select` chevron; shared `member-admin-fixture.ts` `openMemberAction` should
  page like the spec helper.

## 2026-12-20 — TASK-048 second attempt rejected (offline Retry boundary)

- `TASK-048` (`RUN-20261220T134510Z-24c332e2`) on `09bd3c6`: pre-pass `e2e-all`
  107/107 and `ui-gate-all` 192/192; 52 PNGs re-rendered on the commit. The
  independent visual verdict (`antigravity/gemini-4-neon` `high`, pinned subagent)
  accepted the three `TASK-053` fixes but REJECTED `pwa/offline-390` and
  `pwa/offline-1536`: `public/offline.css` gives the Retry outline control the
  `#E2E8F0` hairline instead of the `#7C8CA3` control boundary (`docs/spec/03`:
  decorative dividers are not control boundaries). The static page is outside the
  React `Button`, so `TASK-053` could not reach it.
- Per the contract escalation the run closed `FAIL` with no check recorded, the
  draft gate documents were set aside again (now against `09bd3c6`), and
  `TASK-043` is reopened (new run, same contract) for the boundary fix, the
  `PRECACHE_REVISION` bump its spec enforces and an assertion on the computed
  border. `TASK-048` re-runs on the next final commit.

## 2026-12-20 — TASK-043 reopened: offline Retry control boundary

- `p1` run `RUN-20261220T141922Z-1a38c0f6` (R3, same contract): `public/offline.css`
  Retry border `#E2E8F0` → `#7C8CA3`; `public/sw.js` `PRECACHE_REVISION`
  `37f60fd8e8fe5035` (demanded by the revision test, so installed clients re-precache);
  the offline navigation test asserts the computed border on all four sides at 390,
  1366 and 1536 px; offline PNGs re-captured. Probes 2/2 caught (`p1`), reviewer
  probe 1 caught, all restored by hash.
- Review `antigravity/gemini-4-neon` `high` `APPROVE`; Info carried: no explicit
  `:active` style on `.offline-retry` (`docs/spec/03` pressed = muted), border
  style/width not asserted separately.

## 2026-12-20 — TASK-048 Batch 01 gate PASS (third attempt)

- `RUN-20261220T143023Z-4b515702` (R2) on `7ae0c59`: pre-pass and recorded
  `e2e-all` 107/107, `ui-gate-all` 192/192, `project-check --full`, `codemap`
  365/365, md-links, unwrapped `ci-local`, ledger verify. 52 PNGs re-rendered.
- Visual verdict 3: the Antigravity Gemini pool answered "Individual quota
  reached" (Neon, then Hydrogen; reset in about 12 h), so the `DEC-031` (4)
  tertiary reviewer `9router-fantastico/cc/claude-fable-5-2` (`high`, fresh
  context) judged all 52 screenshots: `ACCEPT`, all eight groups. Recorded in the
  summary as weaker on cross-family independence than attempts 1–2. Its Low notes
  (danger `/90` tints in `alert.tsx` and destructive hover, team-remove refusal
  title, count-link affordance, duplicate `Reset filters`) join `TASK-059`.
- Batch 01 delivered `TASK-032`–`TASK-053` plus the `TASK-043` reopen; evidence in
  `docs/evidence/batch-01/summary.md`; spec 12 "Batch 01 scenario status".
- Until the Gemini quota resets, Batch 02 R3 reviews use the same tertiary
  fallback, recorded per run in `review-boundary`.
