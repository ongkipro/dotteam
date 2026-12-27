# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

Older entries: [`docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`](docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md), [`docs/archive/BUILD-LOG-2026-12-19-predev.md`](docs/archive/BUILD-LOG-2026-12-19-predev.md), [`docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md`](docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md), [`docs/archive/BUILD-LOG-2026-12-20-batch-01.md`](docs/archive/BUILD-LOG-2026-12-20-batch-01.md), [`docs/archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md`](docs/archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md), [`docs/archive/BUILD-LOG-2026-12-21-to-2026-12-22-batch-02b.md`](docs/archive/BUILD-LOG-2026-12-21-to-2026-12-22-batch-02b.md) and [`docs/archive/BUILD-LOG-2026-12-22-to-2026-12-23-batch-03.md`](docs/archive/BUILD-LOG-2026-12-22-to-2026-12-23-batch-03.md).

## 2026-12-23 — Batch 03 archived; Batch 04 contracts queued (Client Project Journey)

- Batch 03 closed with `TASK-095` (`a9ac61c`); its tranche B2 contracts moved to
  `docs/archive/TASKS-2026-12-23.md` and its build-log entries to
  `docs/archive/BUILD-LOG-2026-12-22-to-2026-12-23-batch-03.md`. This header also
  regains the Batch 02b archive link, lost in an earlier archive pass (the stray
  gotcha fragment it left here is intact in that archive).
- Batch 04 (`TASK-096`–`109`, Waves 4.0–4.5, migration `0007`, no lockfile change)
  was drafted by a read-only planning worker, cold-reviewed by
  `antigravity/gemini-4-neon` `high` (`REQUEST_CHANGES`, 17 findings, all
  resolved; delta recheck `APPROVE_WITH_EDITS`, N1–N3 applied by `p1`). Tranche A
  (`TASK-096`–`099`) is in `TASKS.md`; Tranches B1 and B2 are staged in
  `docs/research/2026-12-23-batch-04-tranche-b.md` with scope, lane decisions,
  carries and the spec 12 mapping; spec 09 gains the "Batch 04 client journey
  rules" register row.

## 2026-12-23 — TASK-096 domain schema v4, migration `0007` (Batch 04 Wave 4.0)

- Worker child (Claude Opus 5.5 `high`, worktree `task-096`); integrated by `p1`
  through `RUN-20261223T213910Z-8640a782` (R3), 11/11 checks `PASS`
  (`project-check` full, `d1-schema`, `coordination-schema`,
  `client-journey-schema`, `project-api`, `perm`, `envelope-smoke`,
  `seed-coordination`, two unit suites, `codemap`).
- `0007_domain_schema_v4.sql` is generated then hand-edited (header comment):
  seven client-journey tables, `client_journey.current_publication_id`
  `DEFERRABLE INITIALLY DEFERRED` (`B04-L1-15`, proven by one `workerd`
  `d1.batch()` that moves the pointer before inserting the publication and by a
  `sqlite_master` guard; the Drizzle snapshot keeps a plain FK, so any
  regeneration must restore the clause by hand), the `project` archive stamp by
  `ADD COLUMN`, and a leaf rebuild of `project_lifecycle_event` so `completed`
  requires `deliverables_accepted = 1`.
- Gotcha: the envelope benchmark generator wrote `completed` lifecycle rows
  with `deliverables_accepted = 0`; it now writes `1`, and the contract was
  widened before the run (`1974a42`) for that file, two exact-DTO assertions and
  `SEED_COUNTED_TABLES`.
- 18 `p1` mutation probes (every critical CHECK/UNIQUE, the deferrable FK,
  snapshot strictness, the three hash exclusions, Staff and Director rights)
  all made a test fail.
- Review `antigravity/gemini-4-neon` `high`: `APPROVE_WITH_EDITS`. Applied by
  `p1`: link URLs must also parse with the WHATWG `URL` parser and contain no
  control characters; the hash strip leaves non-plain objects for
  `canonicalJson()` to refuse; each with a test that fails on revert. Carry to
  `TASK-100`: deliverable public asset ids must be derived deterministically
  per journey so preview and publish hashes match.

## 2026-12-24 — TASK-097 client-journey guard, share-link tokens, `/p/*` plumbing (Batch 04 Wave 4.1)

- Worker children (Claude, worktree `task-097`, finished by a second child after
  a workstation power cut); integrated by `p1` through
  `RUN-20261224T044842Z-7ad0fa74` (R3), 9/9 checks `PASS`.
- Guard v4: roots `client_journey` and `share_link`, the `project` archive stamp,
  ten new SQL conditions, and a seven-source signature that turns any source
  change after a preview into a `409`. 256-bit tokens, only the SHA-256 stored.
- `/p/*`: byte-identical neutral `404`, neutral `503` that logs a fixed label and
  the request id only, a fresh `X-Request-Id`, and a handler-set CSP kept.
- Gotcha: Hono 5.0.3 merges old headers into a newly assigned `c.res`, so the
  error branch clears `c.res` first; one probe survived until tests set headers
  on the response object before throwing. All 45 probes now make a test fail.
- Review `antigravity/gemini-4-neon` `high`: `APPROVE_WITH_EDITS`. Fixed by `p1`
  after the review: a `link` deliverable that names a file revision now aborts
  instead of storing NULL (test fails on revert). Carry to `TASK-100`: check that
  an external approval's asset belongs to the named publication version.
- Carries: `TASK-101` puts `project_owner_approval_satisfied` on step 0 when a
  strategic project keeps a link on archive; `TASK-102` drives the `503` through
  a real `/p/*` route, which today runs against a stub app.

## 2026-12-24 — TASK-098 client journey renderer, print CSS, public UI gate (Batch 04 Wave 4.1)

- Worker children (Claude, worktree `task-098`); integrated by `p1` through
  `RUN-20261224T050801Z-6ba7ccbc` (R2), 7/7 checks `PASS`; 32 public snapshots
  with 0 FAIL, 24 mutation probes red and restored.
- `renderClientJourneyDocument(dto, { mode, assetUrl, now, cadenceDays })` re-parses
  the DTO strictly, requires `cadenceDays` 1–30 and root-relative `assetUrl()`
  results, and exports the CSP hash sources of its inline style and print script.
- Fixed before integration: print CSS hid the "Draft preview — not published"
  banner, so a printed draft looked published.
- Accepted gate warnings: `first-viewport-words` (the contract puts status, risk
  and progress first) and `h1-length` (long-content fixture only).
- Carries: wordmark sits about 10 px right of the `h1` (`TASK-105`); preview not
  yet tested inside the sandboxed `srcdoc` iframe (`TASK-103`).

## 2026-12-24 — TASK-099 Client tab, dialog close target, coordination dedupes (Batch 04 Wave 4.1)

- Worker children (Claude, worktree `task-099`); integrated by `p1` through
  `RUN-20261224T052311Z-ca645daa` (R2), 18/18 checks `PASS`.
- Sixth project tab `Client` (leaders only) with `Publication` and `Sharing`
  placeholders; Staff get the neutral not-found. Dialog corner close is 44 px
  below 640 px and 32 px above. One `AssignCommentDialog` and one
  `HandoverEscalationBadge`; Team Workspace now shows the shared alarm-clock icon.
- Found by `p1` in the 390 px evidence, missed by every check: narrowing the
  window left the current tab scrolled out of view. The strip now reveals it on
  each width change; the new test fails without the fix.
- Gotcha: `git add -N .` followed by `git diff` drops deleted files from a patch.
  Cut integration patches with `git add -A` and `git diff --cached --binary`.
- Carry to `TASK-103`: no test proves that retrying Assign comment reuses its
  `Idempotency-Key` (gap older than this task).

## 2026-12-24 — TASK-102 public `/p/:token` page and media (Batch 04 Wave 4.2)

- Worker child (Claude, worktree `task-102`); integrated by `p1` through
  `RUN-20261224T071731Z-c9d5efae` (R3), 5/5 checks `PASS`; 35 worker probes and 2
  `p1` revert probes, each failing a test.
- One `served` SQL rule decides page and media on every request. Whatever is not
  served falls through to the single neutral `404`; malformed tokens cost no D1 read.
- Lane 1: the clock is one bound Worker value, not SQL `now`; the download name comes
  from the published title, never the stored file name; a missing or wrong-size R2
  object is the neutral `404` plus one fixed log label.
- Review `antigravity/gemini-4-neon` `high`: `APPROVE_WITH_EDITS`, three low findings
  fixed (media honours `available: false`, a broken title fails before the R2 read, a
  stale architecture sentence); delta review `APPROVE`.
- Deployment carry: Cloudflare invocation logs record the full URL, so a `/p/*` link
  token would reach them. Turn them off or redact before hosted observability.

## 2026-12-24 — TASK-101 share links, archive with `Final Handover`, cadence (Batch 04 Wave 4.2)

- Worker child (Claude, worktree `task-101`); integrated by `p1` through
  `RUN-20261224T074037Z-fe80bded` (R3), 8/8 checks `PASS`; 44 mutation probes, each
  failing a test (three first-run survivors got tests).
- The token exists only in the first create answer. A retried create that already
  committed answers `422 share_link_already_created` and makes no second link.
- Archive and revoke-all are one composite over the exact list of active links, so a
  link created or a version published in between fails the whole write (`409`).
- Accepted: revoke-all without an active link still writes one project step and bumps
  `project.version`; its receipt stops a retry from revoking a later link.
- Lane 2: re-revoking a revoked link keeps the first stamp and reason; an unusable
  handover link is one `422` that does not say why. The link list is not paged.
- Review `antigravity/gemini-4-neon` `high`: `APPROVE_WITH_EDITS` (one stale `CODEMAP.md`
  clause, fixed); delta review `APPROVE`.
- Carry to `TASK-104`: disable Revoke all when `activeCount` is 0; `activeCount` includes
  expired links.

## 2026-12-24 — TASK-100 client draft, preview, publish, withdrawal, approvals (Batch 04 Wave 4.2)

- Worker child (Claude, worktree `task-100`); integrated by `p1` through
  `RUN-20261224T080854Z-18df8ce2` (R3), 6/6 checks `PASS`; 61 mutation probes, each
  failing a test (many ran before the last small edits).
- Preview and publish share one serializer, and all inputs and the source signature
  come from one `db.batch()`.
- Found by `p1` before integration: time alone (expired health override, passed
  cadence, WIB midnight) could publish content nobody previewed. `sourceSignature`
  now ends with the previewed `contentHash`; a mismatch is `409 sources_changed`.
- A file a client link can still serve cannot be deleted (`422 file_published`); the
  delete statement itself decides.
- Lane 2: milestone stages come from verified state, open required or critical
  blockers, and started tasks (or the start date when a milestone has no tasks).
- Accepted: if a deliverable is withdrawn at the moment a deletion is refused, the
  caller gets `IDEMPOTENCY_CONFLICT`; nothing is deleted and a retry works.
- Review `antigravity/gemini-4-neon` `high`: `APPROVE_WITH_EDITS` (two loose assertions
  tightened, the race above left as is); delta review `APPROVE`.
- Carry to `TASK-106`: add the seven client-journey tables to `ISOLATION_EFFECT_TABLES`.

## 2026-12-24 — Batch 04 Wave 4.2 gate

- `4866753`: Playwright 266/266 and `ci-local` `PASS`; `project-check` failed one of
  3,174 tests. Two replay tests in `project-archive-api.test.ts` compared the live
  health `computedAt`, which differs when the requests fall in different seconds.
- `2c1bd4d` (test only) ignores that one field. With a forced 1.1 s gap the old tests
  fail and the fixed ones pass. `project-check` 4/4 and `ci-local` `PASS` on it;
  Playwright was not rerun because no product code changed.

## 2026-12-24 — TASK-104 client sharing screens (Batch 04 Wave 4.3)

- Worker child (Claude, worktree `task-104`); integrated by `p1` through
  `RUN-20261224T131448Z-a8a97f72` (R3), all required checks `PASS`.
- The one-time address lives only in dialog state: the create call bypasses the TanStack
  mutation cache, and closing or leaving drops it.
- Review `antigravity/gemini-4-neon` `high`: `APPROVE_WITH_EDITS`, five findings, all fixed
  by `p1`: a double submit in one tick could create two links; a proxy `408` read as
  "nothing created"; a failed revoke during lost-address recovery hid which link it would
  revoke; a `409` reload did not wait for the current version; an uncertain match forced
  a revoke. Delta review `APPROVE`.
- Probes: 8 by the worker, 5 by `p1` on the browser-tested fixes; each made a test fail.
- Lane 2: the directory shows a project total; Lifecycle is 100 px wide so "Completed"
  fits at 1024 px; an uncertain lost link offers "Revoke none of them".
- Accepted: links with the same label created in the same minute look alike in that choice.

## 2026-12-24 — TASK-103 publication editor (Batch 04 Wave 4.3)

- Worker child (Claude, worktree `task-103`); integrated by `p1` through
  `RUN-20261224T151106Z-962f7896` (R2), all required checks `PASS`.
- Draft editor, exact preview in a sandboxed frame, publish dialog, history with
  withdrawals and external approvals. A `409` never discards typed text.
- `p1` integration: the editor and Sharing share one cache entry for `GET …/client`, so
  Sharing never shows "Nothing is published" right after a publish; a browser test
  covers it and fails with separate entries.
- Closes the `TASK-103` carry from Batch 04: Assign comment retries reuse their key.
- Probes: 27 by the worker, 1 by `p1`; each made a test fail.
- Lane 1: Playwright tracing causes the "Blocked script execution" console line in the
  preview; the sandbox value and a script-free document are asserted directly.
- Lane 2: "Load latest draft" merges and lists the overlaps; a Director reviews a
  strategic publication that only the owner can publish; a chosen file gets no
  default title, because file names are internal.

## 2026-12-24 — TASK-105 public page browser check (Batch 04 Wave 4.3)

- Worker child (Claude, worktree `task-105`); it reached its three-hour limit before the
  report, with code, probes and evidence complete. `p1` reviewed the renderer diff, wrote
  the `CODEMAP.md` text and integrated through `RUN-20261224T161535Z-01d09b72` (R2), all
  required checks `PASS`.
- Real records through the API, opened without a session at 360, 390, 1366 and 1536 px,
  plus print, 200 % zoom and text, keyboard order, a revoked link and a PDF download.
- Renderer fixes, DTO unchanged: the logo aligns with the headline; up to 30rem the KPI
  table stacks target and actual; figures and `Unknown` never break inside; a withdrawn
  card no longer stretches; no extra gap after the last milestone; no reference to
  milestones when none are shared.
- Probes: 13; one survived its first target and is caught by the 200 % text test.
- Accepted: the gate's advisory first-viewport word count is for marketing pages.

## 2026-12-25 — Batch 04 Wave 4.3 gate

- `071e6a9`: Playwright 311/311, `project-check` 4/4 and `ci-local` `PASS`, on the third
  attempt. Attempt 1 (`83b6d07`) and attempt 2 (`a98a5fc`) each failed one browser test.
- Product bug, found while retesting attempt 1: after an update was posted, focus could be
  lost, because it moved on the next frame, before "Write update" was rendered. Fixed in
  `a98a5fc`. `tests/e2e/helpers/late-renders.ts` slows renders, so the old code fails every
  time. Four similar callers passed under the same delay and stay unchanged.
- Test assumptions: the new suites add projects, members and teams, so lists grew past
  their first page of 25. The project, member and team tests no longer depend on that.
- `71c8b33`: checkboxes have square corners (they looked like radio buttons), and the
  unused client placeholder page is gone.

## 2026-12-25 — TASK-106 client leakage and lifecycle suite (Batch 04 Wave 4.4)

- Worker child (Claude, worktree `task-106`); integrated by `p1` through
  `RUN-20261224T201137Z-95ee67ab` (R2), all required checks `PASS`. No leak and no
  product defect found.
- 41 tests on projects created through the API, with one named private text per internal
  source. `/p/*` pages, media, headers, the neutral 404 and the 503 are scanned in plain,
  URL-, HTML- and JSON-escaped form; each page must also show exactly its public texts.
- Covers another client's ids, superseded and withdrawn versions, stored ids and hashes used
  as tokens, revocation, expiry, archive, Final Handover and unarchive.
- Probes: 40, each made a test fail. Six first failed for a wrong reason (the mutation
  itself caused a 503) and were fixed and rerun.
- `ISOLATION_EFFECT_TABLES` now counts the seven `0007` tables. `isolationVersionSum()` stays
  as it was: its fixture has no client rows, and `share-link-api` and
  `client-publication-access` already compare stored client state around refused requests.

## 2026-12-25 — TASK-107 synthetic client journeys in the local seed (Batch 04 Wave 4.4)

- Worker child (Claude, worktree `task-107`; it stopped on a usage limit after its checks, before
  its report); integrated by `p1` through `RUN-20261224T221202Z-b7a42888` (R3), all checks `PASS`.
- The seed now publishes five client pages: a finite project with a second version after a scope
  revision, a stale one (`Awaiting update`), a retainer with an `Unknown` KPI, one with a withdrawn
  file, and an archived retainer with its Final Handover link. A strategic project keeps an
  unpublished draft for the owner.
- The CLI prints the five links once, on its JSON line. A second run prints none and writes nothing.
  Real local Worker: 5/5 links answer `200`, an unknown token `404`.
- Local state seeded before this task answers `NEEDS_FRESH_STATE`: delete that state and seed again.
- Review: `antigravity/gemini-4-neon` `high`, `APPROVE_WITH_EDITS`, 2 Low; delta review
  `APPROVE_WITH_EDITS`, 1 Low. All applied: a failed test can no longer print a share link
  (`withHiddenShareUrls`, `withoutTokens`; checked by breaking the seed: 5 links printed before, 0 after),
  and the first-version plan leaves out KPIs, override and pause explicitly.
- `prepare-state.mjs` drops the seed's stdout, so the links stay out of browser test logs.
- Probes: 18/18 made a test fail.

## 2026-12-25 — TASK-108 client journey speed envelope (Batch 04 Wave 4.4)

- Worker child (Claude, worktree `task-108`); integrated by `p1` through
  `RUN-20261224T231501Z-9aeff93d` (R2), all checks `PASS`. No repair needed.
- Local result with 10 readers and the Batch 03 volume: steady p95 80 ms, burst p95 150 ms (limit
  750 ms), 0 of 22,164 reads failed, summary on the throttled phone profile 304 ms cold and 269 ms
  warm (p75, limit 3,000 ms), all 4 public statements use an index. Numbers:
  [`client-journey-envelope.md`](docs/evidence/batch-04/client-journey-envelope.md).
- Gotcha: the benchmark rewrites its tracked evidence file, so `delivery-ledger` records that run as
  `UNVERIFIED`. The recorded `PASS` is a second full run on the same tree with `--output` in the ignored
  `design/compare/` (p95 89 ms steady, 125 ms burst, 0 failed).
- Probes: 18/18 made a check fail.
- Not measured: hosted latency and real devices (Batch 09), readers next to 20 internal sessions
  (Batch 08), image load on the phone profile.

## 2026-12-25 — TASK-109 attempt 1 rejected by the visual verdict; REPAIR-B04-SNAPSHOT queued

- `RUN-20261224T235404Z-1b2f3ce6` closed `FAIL` on `991247c`. Before the verdict Playwright passed 325/325 and the
  UI gate 814 snapshots with 0 FAIL.
- Two fresh `antigravity/gemini-4-neon` `high` reviewers accepted 131 of 148 PNGs. All client page (`UI-09`) screens passed.
- The 17 rejected PNGs have two causes, both in the test helper `ui-gate-snapshot.ts`, not in the product: a broken logo
  inside the saved preview frame (13) and a ticked checkbox saved as empty (4). Live screenshots show both correctly.
- `REPAIR-B04-SNAPSHOT` fixes the helper; `TASK-109` then runs again.
- Low notes carried: on a phone the active `Draft`/`Preview` button looks weaker than the inactive one, sharing dialogs
  have no `×`, and an archived project still labels its preview as a draft.
- Not a defect: the reviewers saw the phone tab strip at `Overview` with `Client` out of view. A saved snapshot loses
  scroll positions; live screenshots show `Client` in view.

## 2026-12-25 — REPAIR-B04-SNAPSHOT: saved snapshots match the live page

- `RUN-20261225T015233Z-fcc1893d` (R2, `p1`), commit `927d37d`, all checks `PASS`. No product code changed.
- Images inside a `srcdoc` frame are copied and rewritten; checkboxes and radios keep their live state. Typed text is
  still not copied, because it may hold a share address.
- Probes: 2/2 made the new `ui-gate-root` test fail. 12 of the 17 rejected screens were rendered again and show both
  defects gone; the other 5 come from the `TASK-109` spec.

## 2026-12-25 — TASK-109 exit scenario landed and pushed after host reboot

- `RUN-20261225T022226Z-ebc685e5` (`TASK-109`, attempt 2) closed `BLOCKED` after `326/326` Playwright tests passed and a
  host reboot at `10:37 WIB` interrupted `ui-gate.mjs` at `341/814` snapshots.
- Per explicit owner request, `apps/web/tests/e2e/client-journey-loop-exit.spec.ts`,
  `apps/web/tests/e2e/client-journey-loop-fixture.ts` and the 25 PNG screenshots in
  `docs/evidence/batch-04/screens/client-journey-loop/` were verified (`client-journey-loop`, `project-check --full .`,
  governance/link checks) and pushed to `origin/main` along with all prior local commits. `TASK-109` remains open in
  `TASKS.md` for the full `814`-snapshot `ui-gate.mjs` run, cross-family visual verdict, `docs/evidence/batch-04/summary.md`
  and `docs/spec/12` closure.

## 2026-12-26 — TASK-109 visual audit (neon-01) rejected; REPAIR-B04-VISUAL queued

- Full independent visual audit (`AGY gemini-4-neon-high`, `25` batches, `196/196` PNGs in the private `e77a89a` gallery)
  returned `168 ACCEPT · 26 REJECT · 2 PENDING → CHANGES REQUIRED`.
- Audit against source separated: (1) two real product/UX defects (`new-link-dialog.tsx` duplicate minute-precision radio
  labels and active red destructive submit CTA while nothing is selected; `client-journey-document.ts` emitting live
  `Current` / `Published` metadata in preview mode); (2) one intermittent editor invalid-field focus race
  (`client-editor-screen.spec.ts:196` / `client-publication-page.tsx:172` using `requestAnimationFrame`); and (3) three
  full-page screenshot framing artifacts (`MobileTabBar` `position: fixed` and Sonner toast painted mid-page at `390 px`,
  inner `iframe[srcdoc]` scroll height clipped in editor Preview captures, and missing `window.scrollTo(0, 0)` in
  `client-sharing-screen.spec.ts`).
- `REPAIR-B04-VISUAL` queues the fixes without weakening app chrome, changing `client-journey-styles.ts` (CSP hash), or
  altering public-mode HTML output; `TASK-109` re-runs after fresh captures and cross-family delta review.

## 2026-12-26 — REPAIR-B04-VISUAL: Batch 04 visual defects, editor focus race and full-page capture framing

- `RUN-20261226T111658Z-a4a59365` (R2, `claude-cli` worker in linked worktree, integrated by conductor on `main`);
  12/12 required checks `PASS` (`format-display`, `format-usage`, `client-sharing-logic`, `client-journey-render`,
  `client-journey-styles`, `project-check --full .`, 5 Batch 04 E2E specs, `codemap-check`); `check-boundary` `PASS`
  (`effectiveRisk=R2`).
- Fixes: (1) `formatWibInstantWithSeconds` + `formatLostLinkChoice` (opaque ID suffix, full ID on suffix collision) +
  `submitDisabled` neutral `"Continue"` button until an ambiguous lost-link radio is chosen (defense-in-depth form guard
  kept); (2) `client-journey-document.ts` preview mode renders `data-cj-freshness="preview"` (`"Not published yet"` /
  `"Preview of Version N"`) and footer `Status: Not published yet` (reusing `.cj-badge--unknown`; `client-journey-styles.ts`
  and public-mode HTML untouched); (3) `client-publication-page.tsx` moves invalid-field focus in a committed `useEffect`
  (`focusInvalidSeq`), verified under `delayRenders(page)`; (4) `captureEvidenceScreenshot` temporarily anchors
  `[data-slot="mobile-tab-bar"]` at bottom and expands accessible `iframe[srcdoc]` height inside `try / finally` strictly
  after `saveUiGateSnapshot`, plus toast wait and `window.scrollTo(0, 0)` in `client-sharing-screen.spec.ts` /
  `client-layout-tabs.spec.ts`.
- Unit revert probes: `fix-a-suffix` and `fix-b-preview-status` both failed as expected and restored byte-exact.
  `client-journey-loop-exit.spec.ts` splits the two intentional preview/public status lines (`splitPublicationStatus`) while
  keeping all remaining content equal.

## 2026-12-26 — TASK-109: Batch 04 gate closed PASS on `a57d933`

- `RUN-20261226T114240Z-ec83bb35` (R2, `p1` on `main`, code commit `a57d933`): all `9/9` required checks passed on one
  frozen surface digest (`100f008a55e4`): `client-journey-loop-e2e` `10 passed`, `e2e-all` `327 passed`, `ui-gate-all`
  `814` snapshots across `29` groups (`0 FAIL`), `integration-all` `PASS`, `project-check` `VERIFIED (4/4)`, `ci-local`
  `PASS a57d93381c3d3226249e5365f145eebc9695a59f`, `codemap-check` `PASS` (`856/856`), `md-links` `PASS` (`1,394` links,
  `0` broken), `ledger-verify` `VERIFIED`; `check-boundary` `PASS` (`effectiveRisk=R2`).
- Cross-family visual verdict (`AGY gemini-4-neon-high`, `ai-ask review claude --png-manifest`): `46/46 ACCEPT` on
  `neon-delta` (`28` prior non-ACCEPT + `18` UI-changed companions) combined with `150` unchanged `ACCEPT` screens from
  `neon-01` → **`196/196 ACCEPT` (`APPROVE`)**.
- Evidence: `docs/evidence/batch-04/summary.md`, 25 refreshed PNGs in `docs/evidence/batch-04/screens/client-journey-loop/`,
  and `docs/spec/12-acceptance-and-traceability.md` `## Batch 04 scenario status`. (Earlier `RUN-20261226T114240Z-ec83bb35`
  first pass changed `summary.md` afterwards, so all 9 checks were cleanly re-run against the frozen final `summary.md`.)

## Local pre-development baseline

2026-12-25, base `e77a89a`, worktree `docs/hybrid-messages`; documentation changes only.
Node 24.22.3, pnpm 12.21.0. Used `CI=true`, `WRANGLER_SEND_METRICS=false`
and `heavy-run --lock dotteam-env --` for each command.

| Command | Observed result |
|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts` | PASS; 392 packages, no lockfile change |
| `pnpm typecheck` and `pnpm lint` | Both exited 0 |
| `pnpm test --project unit` | 678/678 tests, 54 files |
| `pnpm test --project integration` | 2,614/2,614 tests, 137 files; local workerd, synthetic auth and D1/R2 fixtures |
| `pnpm build` | PASS; local client and Worker output |

The [test setup](apps/web/tests/helpers/db-apply-migrations.ts) migrates test
D1, not interactive developer state. No secret values inspected, deployment,
production verification or dependency approval. System Chrome is installed;
the browser smoke preflight was denied by the local sensitive-path guard before
Playwright launched. E2E, the full UI gate and independent visual review remain
unverified in this run. These results do not close TASK-109 or test proposed
Messages behavior. Re-run the checks on the eventual integration revision.

### Earlier verification evidence carried from STATUS.md

- 2026-12-20 TASK-056 (`RUN-20261220T163936Z-60b2dbd5`, R4): shared
  `requireSecret`, helper typecheck, TASK-034 guard nits; FK lines 1 → 1 (none
  to remove); R4 review `cc/claude-fable-5-2` `high` `APPROVE`, both Lows fixed.
- 2026-12-20 TASK-055 (`RUN-20261220T165308Z-0a93c365`, R2): Batch 02 routes,
  project tabs, nav entries, `format.ts`, focus/tooltip/Retry polish; scope
  expanded to the `project-directory-ui` peek/Back race (wait before Back).

### Design handoff — 2026-12-26

The owner accepted the six [V2 product choices](docs/PRD.md#approved-hybrid-direction) and requested V3 finishing. [DEC-034](DECISIONS.md) records the constraints. The [V3 reference](docs/spec/03-design-system.md#v3-visual-handoff) covers 40 static desktop/mobile pairs. The baseline comparison now uses an enabled team room instead of requiring a DM. DEC-033 and Wave 1 dependencies remain separate (`TASK-109` subsequently closed `PASS` on `a57d933` via `RUN-20261226T114240Z-ec83bb35`). Historical review records remain bound to their original files. No test data reset, application change, independent verdict or release is implied by the static V3 package.

### Browser gate handoff

**2026-12-26 — preflight recovered (historical; `TASK-109` closed `PASS` on `a57d933`).** With owner permission, Playwright discovery found 326 tests in 37 files. A fresh archive of `e77a89a` with offline frozen dependencies, no pre-existing preview state and no reused browser profile passed `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test app-boot.spec.ts` (6/6, one worker, Chrome 159.0.8154.112). The existing state and sensitive-path guard were left intact. This supersedes the earlier smoke blocker, not the full delivery gate.

Separate local evidence at the same revision: all 814 HTML hashes in `design/compare/verification-e77a89a/snapshot-hashes.json` matched 29 groups and exactly the 814 PASS paths in `ui-verdicts.txt`. The prior full run recorded 326 passes. All 196 synthetic PNGs in `design/compare/b04-combined-e77a89a` passed checksum verification; the gallery maps 187 Batch 04 HTML states plus nine additional views. The 25 tracked [exit PNGs](docs/evidence/batch-04/screens/client-journey-loop/) are not the full gallery. This is an integrity check, not a new full run or independent visual verdict. Keep these artifacts private.

Use the following checklist for final-revision verification or recovery.

1. Use an owner-authorized isolated runner. If a new denial occurs, resolve it with the owner. Keep
   the sensitive-path guard enabled. Do not read live credentials, change
   auth defaults or reuse an interactive browser profile.
2. For the final Batch 04 revision, verify an isolated synthetic test workspace
   and permission to reset its disposable state. [Playwright](apps/web/playwright.config.ts)
   uses a dedicated local preview. The [preparer](apps/web/tests/e2e/prepare-state.mjs)
   resets its test state; do not substitute the developer database.
3. Run the existing TASK-109 full E2E contract. The
   [snapshot helper](apps/web/tests/e2e/helpers/ui-gate-snapshot.ts) writes
   rendered HTML into ignored output. Record revision, browser version,
   fixture, screen groups and widths. A smoke subset cannot establish coverage.
4. Compare fresh inputs with the expected 814 captures and required role,
   mode and viewport coverage. Investigate missing, stale or unexpected files
   before running the [UI gate](apps/web/tests/e2e/ui-gate.mjs). The checker
   enumerates available HTML, not the expected inventory. Reject any FAIL
   or ERROR. Do not alter thresholds to match the sample.
5. Keep independent visual review separate from automated geometry checks.
   Record the real verdict on fresh PNGs and remaining TASK-109 checks before
   changing Batch 04 status. Neither this note nor prior screenshots close it.

### Pre-development preparation — 2026-12-26

Fast-forwarded `main` to `b7d18d2` (`docs/hybrid-messages`), applied the six V3
preflight polish edits (`docs/spec/03`, `08`, `12`), marked `DEC-033` technical
entry `Accepted` with staged contracts `TASK-110`–`121` in
[`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md)
(gated on `TASK-133` closure plus explicit owner authorization; `TASK-117` DMs
`DEFERRED`), and authored Batch 05 Integrations contracts (`TASK-122`–`127` in
[`TASKS.md`](TASKS.md), `TASK-128`–`133` plus `B05-L1-01`–`10` /
`B05-L2-01`–`06` in
[`docs/research/2026-12-26-batch-05-tranche-b.md`](docs/research/2026-12-26-batch-05-tranche-b.md)).
Independent cross-family cold review (`ai-ask review gemini`, Claude Sonnet)
closed **4/4 `APPROVE`** across targeted delta passes (`p3-review-1a`,
`p3-review-2b`, `p4-review-1b`, `p5-review-2a`). Zero application code,
migrations, or packages were modified; waiting on explicit owner trigger before
starting `TASK-122`.

## 2026-12-27 — Batch 05 start; UI gate runs its snapshots in a pool

- `REPAIR-UI-GATE-CONCURRENCY` (`RUN-20261227T030922Z-ad3d67b6`, R2, 4/4 checks
  `PASS`): `ui-gate.mjs` gates 32 snapshots at a time instead of one. Each check
  has its own Chrome profile and port and mostly waits, so the full set (814
  snapshots, all `PASS`) went from over an hour to about 2.5 minutes with about
  4 busy CPU threads and 7 GB at peak. Checks, thresholds, summary order and exit
  codes did not change; the breach fixtures of `ui-gate-root` still fail.
- Orchestration (`DEC-035`): Claude workers take backend tasks, the `agy` CLI in
  the owner's panel 2 may take UI/UX tasks, and a reviewer never shares the
  implementer's model family.
- `TASK-122` (`RUN-20261227T044327Z-c2e02213`, R3, `PASS`): shared contracts for
  tokens, repository mappings, Activity and GitHub evidence; `docs/openapi.json`
  generated from them; migration `0008` (four new tables, no old table touched).
  The first independent review (`gemini-4-neon`) asked for changes: a `.GIT`
  repository name was accepted, the database allowed a token lifetime under one
  day, and several tests were too loose. The corrected delta was approved. The
  reviewer's objections to approved scope routes and to secret reveal were not
  taken: the accepted contract lists both. New error code `PAYLOAD_TOO_LARGE`
  (`413`). No route accepts a token before `TASK-123`.
- `REPAIR-UI-DIALOG-CONTROLS` (`RUN-20261227T051553Z-c95cfd46`, R2, `PASS`,
  built by `agy`): a UI audit found that on phones the Suspend dialog pushed its
  buttons below the screen when the member owned many projects. All command
  dialogs now share `ui/responsive-dialog.tsx`: only the body scrolls. Inputs,
  selects, tabs, checkboxes and the sheet close button are at least 44 px below
  768 px; primary buttons use the brand hover and pressed tokens. The full
  browser suite and the UI gate passed on `main`. The smaller audit findings
  (project table at tablet width, search tabs, task project name) are still open.
- `TASK-123` (`RUN-20261227T055919Z-54750140`, R3, `PASS`, 11/11 checks): REST
  accepts personal access tokens on the routes of `PAT_SCOPE_ROUTES` only; every
  request reads token and member from D1, a bad token never falls back to the
  cookie, and suspension or removal revokes all tokens in the same batch. The
  independent review (`gemini-4-neon`) needed three passes. Corrected: a revoke
  with a version from the future could write over the first revocation stamp in a
  race (now the SQL root condition `integration_active`); `?dryrun=1` in another
  letter case was ignored and committed; a reused idempotency key was answered as
  a version conflict; 13 gaps in tests. Not taken: a dry-run refusal before the
  scope check is the contract's order. Local development needs a new
  `GITHUB_WEBHOOK_MASTER_SECRET` (at least 32 characters) in `apps/web/.dev.vars`.
- `REPAIR-E2E-SHARDS` (`RUN-20261227T065138Z-54e47e91`, R3 by the diff, `PASS`,
  review `gemini-4-neon` `APPROVE`): `run-shards.mjs` builds once and runs the
  browser suite in 8 isolated processes, 3 minutes instead of 12.6. It fails
  unless every listed test ran exactly once and passed. The runner assumes one
  Playwright project; a second one needs the project in its test key. Known
  flaky test: `task-collab-screen.spec.ts:325`, a focus race, repaired in
  `REPAIR-UI-SCREENS`.
- `TASK-128` (`RUN-20261227T072914Z-a4ab4bea`, R3, `PASS`): signed GitHub pull
  request and check events attach candidate evidence to open tasks of the mapped
  project, never a status. The independent review (`gemini-4-neon`) approved the
  source unchanged and asked twice for stricter tests: every refusal, replay,
  race and ordering test now compares all tables, and a write before the batch
  is caught. A check whose `details_url` is not on `github.com` (external CI)
  never attaches; this is the accepted URL rule.
- `TASK-124` (`RUN-20261227T080110Z-b0478fae`, R3, `PASS`): tokens (owner) and
  repository mappings (owner and scoped leaders), secret reveal with a committed
  audit row, the Activity log and the strict dry run. A dry run executes the real
  command over a D1 binding that cannot write, so there is no second validator.
  The first review (`gemini-4-neon`) found that SQL comments and bracket quotes
  could pass a write off as a read; the check now fails closed. The corrected
  delta was approved. A dry run of an already committed request answers with no
  changes. Every new audit action must be listed in `ACTIVITY_FIELDS`; a test
  fails otherwise. The Activity page reads the whole log per page (p95 17 ms for
  an owner and 25 ms for a Director over 50,000 events on local D1; hosted D1
  not measured).
- `TASK-125` (`RUN-20261227T080521Z-918ed964`, R3, `PASS`): stateless `/mcp` with
  34 tools over the REST services, protocol revision `2026-07-28` only. The first
  review (`gemini-4-neon`) found that the tool list ignored the member's role and
  that the tests accepted unmarked stored text; both corrected and approved. A
  person whose role may not use a tool gets the answer for an unknown tool. The
  Worker bundle grew from 662 KB to 816 KB gzip (+23 %) through the MCP packages.
  The first `project-check` failed because the audit-action scan read the server
  version `1.0.0` as an action name; the pattern now needs a leading letter.
- `REPAIR-UI-SCREENS` (`RUN-20261227T085620Z-ab5e794e`, R2, `PASS`; `agy` UI
  lane): the open audit findings on seven screens, including the focus race of
  `task-collab-screen.spec.ts:325`. Reviewed by fresh Claude contexts (code:
  Sonnet; screens from the PNGs), two rounds each, because the Claude CLI route
  answers `401 Invalid API key` until the owner logs in again. The first
  `project-check` failed under parallel load with its output not kept; the
  unchanged tree then passed all 4,323 tests and the repeated check. Keep the log
  of every `project-check`.
- `TASK-126` (`RUN-20261227T095303Z-6bab4c31`, R3, `PASS`): `packages/cli`, the
  `dotteam` client and the stdio MCP proxy, run by Node without a build. The
  token comes from the environment only and never reaches arguments, output or a
  redirect; an unknown write outcome names its idempotency key. Two review rounds
  (`gemini-4-neon`) found lost answers after a signal, success codes for failed
  output and tests that relied on timing; all corrected, the last fix confirmed.
  Specification `2026-07-28` has no handshake, so a request without its version in
  `_meta` is refused by `/mcp` with or without the header. Root `pnpm test` now
  goes through `scripts/test.sh`: the CLI suite (about 30 s) runs only without
  arguments. Start the ledger run before a patch is applied, never after.
- `TASK-129` (`RUN-20261227T100734Z-0bd823cf`, R3, `PASS`): a person accepts
  GitHub evidence on the task; until then no reader that decides something counts
  it. The first review (`gemini-4-neon`) found that the tests passed without the
  assignee rule and that a stored link could leave the mapped repository; the
  worker then found that a leader could accept evidence on their own task. The
  assignee is now refused before and inside the write, whatever their role.
  `provider`, `event` and `sourceState` stay marked as untrusted text for MCP
  clients, because their contracts allow free text. A new required field in a
  shared answer also needs the CLI test data (`packages/cli/tests`).
- `TASK-127` (`RUN-20261227T114157Z-0248e285`, R2, `PASS`): one command table runs
  over the web API, the real `dotteam`, its stdio proxy and `/mcp` and compares
  answers, refusals and every table. Found and repaired here: `--dry-run` without
  `--expected-version` read the version first and so touched `last_used_at`; the
  CLI now refuses it. The official MCP client 2.6.0 reaches `/mcp` only with
  `versionNegotiation` `auto` or pinned to `2026-07-28`. Posting an update twice
  with one key and another version answers `422 UPDATE_ALREADY_POSTED` on every
  transport and writes nothing. Three review rounds (`gemini-4-neon`), last
  `APPROVE`.
- `TASK-130` (`RUN-20261227T115920Z-027fd5c4`, R2, `PASS`): Settings >
  Integrations, built by the `agy` lane in four rounds; code read by fresh Claude
  Sonnet contexts, the last corrections (by `p1`) by `gemini-4-neon`. Lessons:
  TanStack Query pauses requests offline unless `networkMode` is `always`; a
  dialog frame with `overflow-hidden` can still be scrolled by focus, so it is
  `overflow-clip`; a field that is disabled while a command runs cannot take the
  focus in the `catch` block. `project-check` failed once: the parity fixture of
  `TASK-127` stamped rows in the same second as the write under test, so the list
  order fell back to a random id. The fixture rows are now backdated.
- `TASK-131` (`RUN-20261227T130849Z-033e713b`, R2, `PASS`): Settings > Activity,
  started by the `agy` lane (two rounds, read by fresh Claude Sonnet contexts) and
  finished by a Claude worker and `p1` (read by `gemini-4-neon`). Every audit
  action has one sentence and record type; a unit test compares that map with
  `ACTIVITY_FIELDS`. Old rows stay after a failed read only for the same user and
  role. Lane 2: the drawer shows version and mutation ID but no request ID, which
  the log does not store. Not taken from the visual review: a type line under
  invitation rows (the sentence already says it) and an ellipsis on a value that
  is stored in full. A sharded run failed once on
  `project-tasks-screen.spec.ts:425` (focus after "Move to", cause unknown); the
  two later full runs passed.
- `TASK-132` (`RUN-20261227T132613Z-d3ace2e2`, R3, `PASS`): refused credentials,
  revocation, planted instructions and client leakage for the integrations, and
  every documented operation of `docs/openapi.json` checked against the real
  Worker. Found and repaired: a filter that ends on 9999-12-31 failed with `500`
  (`wibEndOfDay()` now gives the end of that day), and the document missed a `422`
  and the `413` of `/mcp`. Three review rounds (`gemini-4-neon`), last `APPROVE`.
