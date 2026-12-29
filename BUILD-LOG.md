# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

Older entries: [`docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md`](docs/archive/BUILD-LOG-2026-12-15-to-2026-12-17.md), [`docs/archive/BUILD-LOG-2026-12-19-predev.md`](docs/archive/BUILD-LOG-2026-12-19-predev.md), [`docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md`](docs/archive/BUILD-LOG-2026-12-19-to-2026-12-20-batch-00a.md), [`docs/archive/BUILD-LOG-2026-12-20-batch-01.md`](docs/archive/BUILD-LOG-2026-12-20-batch-01.md), [`docs/archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md`](docs/archive/BUILD-LOG-2026-12-20-to-2026-12-21-batch-02a.md), [`docs/archive/BUILD-LOG-2026-12-21-to-2026-12-22-batch-02b.md`](docs/archive/BUILD-LOG-2026-12-21-to-2026-12-22-batch-02b.md), [`docs/archive/BUILD-LOG-2026-12-22-to-2026-12-23-batch-03.md`](docs/archive/BUILD-LOG-2026-12-22-to-2026-12-23-batch-03.md) and [`docs/archive/BUILD-LOG-2026-12-23-to-2026-12-26-batch-04.md`](docs/archive/BUILD-LOG-2026-12-23-to-2026-12-26-batch-04.md).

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
- `TASK-133` (`RUN-20261227T134915Z-e7cf22dc`, R3, `PASS`): Batch 05 gate. One
  serial browser scenario takes a token, the real CLI, an MCP client, a signed
  GitHub delivery, a person's acceptance, Activity and two revocations. Four
  review rounds (`gemini-4-neon`) sharpened it: probes now start directly after a
  revocation, and every refusal is compared whole and scanned for secrets. All
  nine gate checks passed on one tree, 33 of 33 screens were accepted
  ([summary](docs/evidence/batch-05/summary.md)).
- `REPAIR-UI-LOWS` (`RUN-20261227T143844Z-c8c7caa1`, R2, `PASS`): calendar edges,
  cut names and dates in lists, and the check-in card. The `agy` lane did the first
  two rounds (read by fresh Claude Sonnet contexts); its patches of the card still
  lost typed text, so a Claude worker rewrote the card as one pure reducer, read by
  `gemini-4-neon`. Lesson: a form that shares its record with other windows and
  crosses midnight needs one model with every event, not effects that watch each
  other. The last review still named three rare orders without data loss after a
  double failure or under focus; they are queued as `REPAIR-CHECKIN-ORDERS`.
- `TASK-110` (`RUN-20261227T151031Z-9105f173`, R3, `PASS`): the conversation
  contract. Two review rounds of the source and three of the tests
  (`gemini-4-neon`), all last `APPROVE`. Lane 1: `taskAudienceCanonicalString()`
  parses its own input, duplicates go before the 250 limit, and the room schemas
  refuse a preview, count or action that the access does not allow. The installed
  Zod counts code points in `.max()`, which tests with astral characters pin.
  Found on the way: session commands read a body of any size (`REPAIR-BODY-LIMIT`).
- `TASK-111` (`RUN-20261227T151500Z-b5240e68`, R3, `PASS`): migration `0009`,
  storage of rooms and messages. Schema `APPROVE` in the first round, its tests in
  the third (`gemini-4-neon`). Lane 1: every reference to a message that also names
  a room is one composite key; the search key has no upper length, because NFKC can
  lengthen a text; caps of the rate limit are guard conditions, not a `CHECK`. The
  upgrade test compares with a fresh database of the same slice, so a later
  migration does not break it. Lists and limits come from the shared contract.
- `TASK-191` (`RUN-20261227T152831Z-61484d5a`, R3, `PASS`): Activity knows the
  resource types `conversation` and `message`, owner-only, before anything writes
  them. `gemini-4-neon` `APPROVE` in the first round. A list without a type filter
  leaves `message` out in the page SQL, so limits and cursors never count such rows.
- `REPAIR-CHECKIN-ORDERS` (`RUN-20261227T153656Z-594c7eac`, R2, `PASS`): the last
  rare event orders of the check-in card. A refused save stays unanswered when a
  refetch finds the window's own earlier save, and one focus rule replaces the
  special cases. Checks: reducer unit tests, `repair-ui-screens` in the browser,
  typecheck and lint.
- `CODEMAP.md`: the five entries that had grown to 7–51 KB in one line
  (`apps/web/src`, `apps/web/tests`, `apps/web/src/db`, `apps/web/worker`,
  `packages/shared`) are split into one entry per module or file, without dropping
  text, and a `Feature paths` table leads from each screen to its adapter, Worker
  route, service, contract and tests. `codemap --find` now names the module
  instead of the folder. New modules get their own entry and table row.
- `TASK-188` (`RUN-20261227T155137Z-363eb24f`, R3, `PASS`): the guarded mutation
  knows rooms, messages and tasks from messages. Every rule of `HM-R2` is a
  condition inside the write itself, and the rate count, notifications and follow
  are fixed set-based statements. `gemini-4-neon` asked for one source change
  (`message_mention` is `createOnly`) and 19 test additions; the delta round was
  `APPROVE`. Lane 1: room access has one SQL text (`conversation-access-sql.ts`)
  that reads, guard and outbox recheck share. Open observation: the broad
  integration run logs one untraced `workerd` FOREIGN KEY message while every test
  passes.
- `REPAIR-BODY-LIMIT` (`RUN-20261227T160443Z-b9b11b62`, R3, `PASS`): every
  `/api/v1` command body is capped at 2 MiB (`413 PAYLOAD_TOO_LARGE`), counted in
  arriving bytes after the member gate; only the two uploads keep their own cap.
  Hono's `bodyLimit` was not used: in 5.0.3 it trusts a present `Content-Length`.
  The largest valid body of the present contracts is 1,588,700 bytes, measured by a
  test that fails for a request schema without a bound. `gemini-4-neon` asked to
  drop the exemption of the file delete and to make that measurement fail closed;
  the delta round was `APPROVE`.
- `TASK-112` (`RUN-20261227T161906Z-6bd78d9b`, R3, `PASS`): rooms, history and
  threads can be read behind `HYBRID_MESSAGES`, which is empty by default. A read is
  one D1 batch that records an owner's oversight first (`DEC-036`). First review
  round (`gemini-4-neon`): two source findings (cursors at the edges of a list,
  excerpt cut before whitespace collapsed), two in the API document, nine test
  gaps; all closed, then `APPROVE`. Kept against one finding: capabilities document
  `404`, because every API request on another host answers it.
- `TASK-194` (`RUN-20261227T162712Z-2d0eddba`, R3, `PASS`): rooms can be opened,
  renamed and archived, each as one guarded write. Opening what exists returns the
  room, writes nothing and uses no quota. Source `APPROVE` in the first round
  (`gemini-4-neon`), tests in the second after four gaps (receipt withheld after lost
  authority, used key, CTO, hour rollover). Integration added the `413` that the
  request size cap brings to a route with a hand-written list of errors. An archived
  channel keeps its name and there is no unarchive: `TASK-193` shows that.
- `TASK-189` (`RUN-20261227T163920Z-cf73ad2f`, R3, `PASS`): members send messages,
  one-level replies and up to 20 mentions, at most 30 a minute per room, as one
  guarded write. The first review (`gemini-4-neon`) found no defect in the command,
  two gaps in the API document and five in the tests; the delta was `APPROVE`. One
  finding was wrong: the test helper fills the present and the next rate window.
  Lane 1: the room is part of the replay digest, or one key would replay the
  receipt of another room.
- `TASK-113` (`RUN-20261227T173109Z-dafa4d0e`, R3, `PASS`): mentions, replies and
  follows raise Inbox items in the transaction of the send; room progress, thread
  progress and follow/mute are three personal records that only move forward. Lists,
  counts and mark-read test current membership inside each statement. Source `APPROVE`
  in the first round (`gemini-4-neon`), tests on the delta after eight gaps; the visual
  review made the failed Mark read text use the error color. Repair on the way: the
  parity test used the UTC date where the server compares WIB dates, so it failed
  every night from 00:00 to 07:00 WIB.
- `TASK-115` (`RUN-20261227T183414Z-ff5716b6`, R3, `PASS`): a web session makes a
  task from a message after it confirmed who sees both sides. The revision is
  compared before the write and the guarded insert compares both exact member sets
  again. Saves are private; a hidden source answers like none. Source `APPROVE` in the
  first round (`gemini-4-neon`); tests after fifteen gaps, most of them rows in which
  only one of the two lists changes. The outbox row holds the source message ID,
  because the guard writes the same children to audit and outbox; it holds no text,
  room or person.
- `TASK-114` (`RUN-20261227T185045Z-30e327c3`, R2, `PASS`): first Messages screen, off
  by default. Reviewed like an R3 because it holds private text (`gemini-4-neon`, five
  rounds, and a visual round with four changes). Defects found and closed: automatic
  reads under oversight, room text kept in the cache after access was lost, a retry
  with a used key, focus lost after the dialog, and unseen messages marked read when a
  read had failed. The last kind showed only after the mocks were replaced by the real
  unread route. Lane 1: readiness gates use settled results (`errorUpdateCount`,
  `isFetchedAfterMount`), never `failureCount`; evidence images are written only when
  an environment variable names the folder, or a recorded check voids itself.
- `TASK-119` (`RUN-20261227T203025Z-d3e149c4`, R3, `PASS`): message search with `instr()`
  inside the rooms of the reader, session only and off by default; no FTS5. Items and
  count are one batch, so a lost membership empties both. `gemini-4-neon` `APPROVE` on
  the source, then on the delta after nine findings in tests and measuring script.
  Lane 1: integrated before its screen dependency `TASK-116`, because nothing in it
  touches the screen. Measured locally with 50,000 messages: p95 52 to 60 ms, over the
  750 ms budget only when 20 members of every room search without a pause, so
  `TASK-192` debounces. The first `project-check` failed on two tests that this change
  does not touch: a page compared across a minute change (repair follows with
  `TASK-190`), and one stdio parity test whose cause is open; the second run passed.
- `TASK-190` (`RUN-20261227T231223Z-3e6493f0`, R3, `PASS`): threads on the room route,
  the project Discussion tab with Start discussion, links from and to the Inbox, a
  Messages filter inside the Inbox query, the Unread filter and Copy link. `gemini-4-neon`:
  tests and look `APPROVE` in round 2, the source in round 6. The last rounds were all
  about one rule, when a message counts as read: rows of a burst are in the layout before
  they are painted, a room under a thread on a phone scrolls unseen, the button to the end
  jumps, and opening near the end follows the last bit. Lane 1: what was not in view from
  the first unread message to the end stays unread; `use-read-mark.ts` and
  `message-stream.tsx` hold it for rooms and threads, with four tests that fail on the
  earlier code. Repair on the way: `client-leakage-github.test.ts` compared a page across a
  minute change.
- `TASK-193` (`RUN-20261228T001422Z-91f3c3f2`, R2, `PASS`): rename and archive of a team
  channel, and mentions in rooms and threads. `gemini-4-neon` asked for changes in round 1
  (four in the source, one focus rule, five in the tests, five in the look) and gave
  `APPROVE` on the delta. Lane 2: the text holds a plain `@Name`; the draft holds the person
  and the range, and any edit of the name ends the mention, so nobody is alerted whose name
  left the text. Equal names show role and team. Repair on the way: after the last page of
  earlier messages the focus could be lost, because it was checked one frame after the
  answer and not after the button had gone. Not tried: a real phone keyboard and Safari.
- `TASK-116` (`RUN-20261228T013629Z-939b6388`, R2, `PASS`): Create task from a message,
  Save, the Saved list, linked tasks and the source line on Task detail. `gemini-4-neon`
  round 1: nine points in the source, four in the tests, four accepted in the look; round 2:
  look `PASS`, code one point left (the room answer can say oversight before the room list
  does), closed with one more condition that had no third round. Its test also passes
  without that line, because the room and message reads already refuse; the line is an
  extra layer. 22 of 26 probes went red; open are the confirmation rule (its probe ran
  beside the wrong test) and one focus case, both repeated with `TASK-118`. Lane 2:
  the confirmation is the audience revision, so another project, a conflict or a failed
  check asks again; a lost answer repeats the same body and key. Lane 1: a refused page of
  a list replaces all held pages. Wave H.3 closed before it with `ci-local` `PASS` on
  `1852881` (83 CLI and 5,875 application tests).
- Code map repair (2026-12-28, documentation only, on the owner's request): `CODEMAP.md` now has
  an entry for every source and test file (871 entries, before 375), none above 600 characters,
  and five more Feature paths rows. An audit against the code corrected ten wrong or old
  statements, among them three guard type names that never existed and the claim that Settings is
  owner-only. In a test of 70 plain searches the right file is in the first three results 67
  times (before 9); the queries were written by the same author, so real use may score lower.
  Notes come mostly from file headers, exports and test titles, checked on two samples.
- `TASK-192` (`RUN-20261228T084549Z-24a6a21c`, R2, `PASS`): Messages as a result type of its own
  in Search, with its own request, count and failure. `gemini-4-neon`: code `APPROVE` in round 3
  (the last point was a `0` shown while a refused search was tried again), look `APPROVE`. All 22
  mutation probes went red. Lane 2: a seventh tab beside All and not merged into it, because its
  count and its failure must stay apart; the team, project and closed filters do not apply to
  messages and the page says so. Open: a room opened from Search has only the browser's Back.
- `TASK-118` (`RUN-20261228T090121Z-d9d2fd20`, R2, `PASS`): Recent conversations on Overview,
  saved messages in My Work, channels and a member's open tasks on the team page, and an Inbox
  that says when its Messages filter could not be loaded. `gemini-4-neon`: code `APPROVE`; look
  `APPROVE` in round 2 after four changes (task list as one block with its member, muted busy
  button, due state once, one style for failed sections). All 29 mutation probes went red, and
  the `TASK-116` probes P7, P8 and P23 that were open are red too, with one more focus test.
  Lane 2: Overview lists only rooms the person is a member of; an oversight channel shows no
  preview or count and only a click reads it. Lane 1: a member's tasks are read per project,
  at most 20 projects with 50 tasks each, and the page names what it could not read. Open: My
  Work titles are 24 px high on a phone beside a 44 px Open button.
- Code map, second pass (2026-12-28, documentation only): readers compared 871 entries and table
  rows with their files (some long documents only in part) and a second reader checked each
  proposal: 198 corrections, 52 of them wrong statements. 788 notes were then reworded to say
  first what a file is for; a further check corrected 44 of those. The search numbers of the first
  pass were too kind, because their author wrote the queries. In blind tests with 120 new queries
  each, the right file was in the first three results 75 times before this pass and 80 times
  after it. `codemap --find` compares words, not meanings, so everyday synonyms still miss.
- `TASK-120` (`RUN-20261228T105711Z-379690e5`, R2, `PASS`): a palette behind a header button and Ctrl/Cmd+K with
  favorites, recent items, rooms, projects and pages by name, and New task, New team channel and
  New project from where the person is. `gemini-4-neon`: code `APPROVE` after closing test points;
  look `APPROVE` in round 3 (a fade over the list was replaced by a 1 px line). All 29 mutation
  probes went red. Lane 2: favorites and recent items are pointers in memory only, never stored in
  the browser; a name shows only after this opening confirmed it; a room read under oversight is
  never kept; no command creates a direct message. Open: a result opened from Search has only the
  browser's Back.
- `REPAIR-MESSAGES-ZOOM` (`RUN-20261228T133838Z-72baa79e`, R2, `PASS`): a room, a thread and Saved fit a window of 683x384
  (1366x768 at 200% zoom) and 390x664. The page was longer than the window because `sr-only` texts
  in the stream were placed against the page; the stream is now their containing block. Below 30rem
  of height the headers and the composer give up padding, and focus rings in headers and row actions
  are drawn inside. The spec is red in 5 of 5 cases without the repair and green with it; 8 of 8
  probes went red. `gemini-4-neon`: code `APPROVE`; look `CHANGES REQUIRED` with two points. A cut
  focus ring is refuted by measurement (ring 160-204 inside a clip of 157-208). Little room to read is
  true (73 px on arrival, 51 px with a two-line draft; the contract asks for 60 and 44) and stays
  open as A13 of the [UI queue](docs/research/2026-12-28-ui-refinement-queue.md) for `TASK-245`. Gotcha:
  measure a focus style after its 0.15 s transition.
- `REPAIR-MESSAGES-CONTINUITY` (`RUN-20261228T135715Z-b787771f`, R2, `PASS`): six repairs. A visit shows nothing of an earlier one
  before it is confirmed; threads open and are read by their own count (`thread.unreadReplies`, the only
  new field); denied rooms and threads open again from every way in; a failed question about the
  features keeps the page and its forms; a refused list or discussion asks which features are on;
  `Create task` never starts with a closed project, and a message without an answer stands once with
  the right sentence. No permission rule, write or migration changed. 39 of 39 probes went red.
  Open: a refused room does not say so on other open pages before their refresh; an unfollowed thread
  counts as read when its end was seen. Gotchas: TanStack Query sets an error back to pending when it
  fetches without data; `fetchStatus: "paused"` is no error, so offline first reads need an own branch.
- `TASK-121` (`RUN-20261228T160244Z-b8c75b99`, R3, `PASS`): the gate of Hybrid Messages. One browser walk proves the whole path (room, thread,
  mention, Inbox, task from a message, way back, saved, search, lost right), a second one proves the way back to a
  workspace without Messages: with every flag off no request, link, tab, section or palette entry of Messages is left,
  and the stored rows stay. An open page showed a new message 51 ms (p95) after the send was confirmed to the reader's
  read. All 638 browser tests pass in 8 shards. `gemini-4-neon`: code `APPROVE` after two rounds, look `APPROVE` on the
  second look. The full suite found four things that the single specs had not: the Refresh button of Overview did not look
  busy (repaired), and three checks were stale or raced (Search has seven type tabs, a second team name that starts with
  "Design", a window that grew while the thread was open). Open: a stored recent room after a switch-off and a page that
  is open while the flags change are not measured; the owner's look at a thread that opens at its end goes to `TASK-245`.
  Gotcha: run the full browser suite before the last task of a wave, not only its own specs. The computer lost power
  during the run; files written shortly before were zeroed in a worktree and restored from Git.
- `TASK-134` (`RUN-20261229T140349Z-ca1ebf79`, R3, `PASS`): first task of Batch 06, rules only. Who decides, skips and
  manages a workflow step, when its proof is complete, pause and resume dates in WIB days, and the move of a
  running workflow to a newer version (at most 49 changed step rows); rejecting a request or a scope change with a reason;
  a retainer without a plan version. No screen or route uses them yet. `gemini-4-neon`: `APPROVE` after three
  rounds. Every mutation probe of both rounds went red.
- `TASK-195` (`RUN-20261229T141103Z-7f2e58b4`, R3, `PASS`): the request and answer forms of documents, workflow templates, runs, scopes
  and the module switch, before any table or route. A reader without draft rights gets another answer shape that never says a
  draft exists. The JSON body limit rises from 2 to 6 MiB, because a draft with 30 steps takes about 3.9 MiB when a client
  escapes every character. `gemini-4-neon`: `APPROVE` for source and tests after one round of findings.
- `TASK-196` (`RUN-20261229T141321Z-ac9ec37a` `FAIL`, `RUN-20261229T142012Z-4dae34c6`, R3, `PASS`): the request and answer forms of clients, requests and scope changes, saved views
  and the CSV export of projects. No route uses them yet. `gemini-4-neon`: `APPROVE` after two rounds; the last finding was a
  test that also passed with an empty list of problems. The first run is `FAIL` for
  procedure only: the commit was made before the checks ran, so the same content was checked again in a second run. Gotcha: a
  pipe hides the exit code of the closing script; `commit.sh` now refuses while a run is open.
- `TASK-135` (`RUN-20261229T142140Z-80ac770c`, R3, `PASS`): migration `0010` with 19 tables for documents, workflows, clients, requests, scope changes
  and saved views, and `notification` rebuilt for the new kinds with order and content kept. Every check, unique key and foreign
  key has a refused insert. `gemini-4-neon`: `APPROVE`; the findings of the test packets were closed in a second round.
- `REPAIR-SEARCH-DIGITS` (`RUN-20261229T145207Z-cdcfc99f`, R2, `PASS`): a word of digits in an address (`?q=2026`, `1e5`, 20 digits) reached the screens as a
  number and was dropped. The router now keeps text as text; the four flags and numbers are named in one place. Invariant: a new
  flag or number in an address joins `TYPED_PARAMS` or its route accepts digit text. `gemini-4-neon`: `APPROVE` in round two.
- `REPAIR-OFFLINE-COMMANDS` (`RUN-20261229T150405Z-cfb40d10`, R2, `PASS`): without a network a form stayed busy and its command was sent by itself later. Commands
  now fail at once with the text kept, and the retry uses the same key; read marks still wait for the network. `gemini-4-neon`:
  `APPROVE` in round two. The new browser tests are red on the old code.
- `TASK-197` (`RUN-20261229T153414Z-cb2a7456`, R3, `PASS`): who sees and who leads a record of the organization, a team or a project, as one predicate in
  SQL text and in Drizzle form, with a parity test over both. `gemini-4-neon`: `APPROVE`.
- `TASK-199` (`RUN-20261229T154306Z-896c4133`, R3, `PASS`): eleven new event types in the activity log. A request that moves to a hidden project takes its
  whole history with it; texts, amounts and e-mail addresses are never listed. `gemini-4-neon`: `APPROVE`.
- `TASK-136` (`RUN-20261229T155449Z-473e7487`, R3, `PASS`): the guarded write learns the new roots, one companion update in the same batch and the conditions
  of the process records; free text and amounts stay out of audit, outbox and receipt. `gemini-4-neon`: `APPROVE` after two rounds.
- `TASK-137` (`RUN-20261229T161225Z-b04e2f9f`, R3, `PASS`): 64 routes of the process modules mounted behind the member gate, a module switch for the owner,
  and the isolation catalogue read from the code. A module that is off answers like an unknown address. The handlers follow in
  their own tasks. `gemini-4-neon`: `APPROVE` after two rounds.
- `TASK-206` (`RUN-20261229T162443Z-b8b3f498`, R3, `PASS`): documents are shown from Markdown without raw HTML; addresses pass one list of allowed forms, and
  share links of the own origin stay plain text because they carry a token. New dependency `marked` 18.4.1 with a lockfile entry.
  `gemini-4-neon`: `APPROVE` after two rounds.
- `TASK-201` (`RUN-20261229T163131Z-d6c166ee`, R3, `PASS`): files belong to a document or prove a workflow step, and are read under the right of that record.
  `gemini-4-neon`: `APPROVE`.
- `TASK-202` (`RUN-20261229T164004Z-958e7c83`, R2, `PASS`): navigation entries that follow the module switches, a More menu on project pages, and the empty routes
  of the next screens. `gemini-4-neon`: `APPROVE` for the code and the pictures.
- `TASK-205` (`RUN-20261229T165452Z-98238651`, R3, `PASS`): two lists for pickers: where a person may create a record, and who may be named there. Neither names a
  hidden project or person. `gemini-4-neon`: `APPROVE`.
- `TASK-198` (`RUN-20261229T171524Z-d6348f78`, R3, `PASS`): Inbox items of workflow runs and requests, closed when their step or decision is done and absent once
  access is lost. `gemini-4-neon`: `APPROVE` after two rounds. Gotcha: an item without a project is no longer always a message.
- `TASK-138` (`RUN-20261229T174118Z-bfd1a123`, R3, `PASS`): the documents API: outline, reading, creating, saving and moving. Who may not see drafts gets the
  published version and no sign of a draft. `gemini-4-neon`: `APPROVE` after two rounds.
- `TASK-139` (`RUN-20261229T180257Z-39fd0c74`, R3, `PASS`): workflow templates with drafts and published versions; a running workflow keeps the version it started
  with. `gemini-4-neon`: `APPROVE` after four rounds.
- `TASK-140` (`RUN-20261229T181120Z-49a8e3bc`, R3, `PASS`): workflow runs: start, proof, ticks and finishing a step, each as one guarded write on the version of the
  run. Runbook entry `workflow-runs` added. `gemini-4-neon`: `APPROVE` after four rounds.
- `TASK-207` (`RUN-20261229T182039Z-67e54464`, R3, `PASS`): approval, return, failure, retry, skip, pause and cancel of a run, and a new person for a step. A person
  never approves their own proof; only the owner may. `gemini-4-neon`: `APPROVE` after two rounds.
