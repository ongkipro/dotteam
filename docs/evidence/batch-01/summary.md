# Batch 01 evidence summary — core workspace

Date: 2026-12-20 (WIB) · Scope: `TASK-032`–`TASK-053` and the `TASK-043` reopen · Gate: `TASK-048` · Local only ([`DEC-030`](../../../DECISIONS.md)) ·
Final Batch 01 code commit: `7ae0c59`

Sources: `.delivery/runs/*.jsonl` (read only), `BUILD-LOG.md` 2026-12-20 entries, `git log`, the gate pre-pass logs and the
cross-family visual verdict below. Implementers were Claude Opus 5.5 (`high`) worker children (`9router-fantastico`,
then `antigravity` after the 2026-12-20 rate-limit failover; `TASK-053` by an ACP `antigravity/claude-opus-5-5` child); every independent review ran on `antigravity/gemini-4-neon`
(`high`). No ChatGPT/OpenAI model was used.

## Tasks

| Task | Requirement | Commit | Ledger run | Risk | Review | Result |
|---|---|---|---|---|---|---|
| `TASK-033` domain schema v1 | `AC-01` | `3f9ebb9` | `RUN-20261219T212042Z-362280a7` | R3 | `APPROVE` | `PASS` |
| `TASK-032` client toolchain, A1a theme, routes | `AC-17` | `db5fb48` | `RUN-20261219T212911Z-e1bfbf67` | R2 | `APPROVE` | `PASS` |
| `TASK-036` guarded mutation hardening | `AC-INT-04` | `d39e5ef` | `RUN-20261219T215855Z-eb1275fe` | R3 | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-050` actor scope and project visibility | `AC-INT-02` | `ce7dbc0` | `RUN-20261219T221818Z-d89e76be` | R3 | `APPROVE` | `PASS` |
| `TASK-035` error envelope, request ids, cursors | `AC-INT-12` | `38f9e30` | `RUN-20261219T222744Z-9f47e8e0` | R3 | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-049` radix primitives, `DataState`, UI gate | `AC-17` | `556afe6` | `RUN-20261219T231648Z-4f0df014` | R2 | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-039` project Web API | `AC-INT-03` | `579379c` | `RUN-20261219T234644Z-b5204911` | R3 | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-034` static guards | `AC-19` | `24165c1` | `RUN-20261220T000919Z-bb4fef6a` | R2 | `APPROVE` | `PASS` |
| `TASK-042` audited idempotent file actions | `AC-INT-03` | `a24f74f` | `RUN-20261220T005159Z-ab41faeb` | R3 | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-040` teams, directory, invitation list | `AC-01` | `0e4584f` | `RUN-20261220T013831Z-db073143` (first run `RUN-20261220T013757Z-4f21d857` closed `FAIL`: wrong requirement ID, no check recorded) | R3 | `APPROVE` | `PASS` |
| `TASK-037` auth pages and session boundary | `AC-01` | `4c98b7a` | `RUN-20261220T014952Z-97e536b4` | R3 | `APPROVE` | `PASS` |
| `TASK-051` member administration API | `AC-02` | `21886af` | `RUN-20261220T030213Z-1d645161` | R3 | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-038` responsive app shell | `AC-17` | `b76f3d3` | `RUN-20261220T033132Z-2f4e59bf` | R3 | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-043` PWA, service worker, style CSP | `AC-16` | `6807436` | `RUN-20261220T042220Z-04646b73` | R3 | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-041` synthetic local seed | `AC-01` | `b030431` | `RUN-20261220T052957Z-167970ae` | R3 | `APPROVE` (3 Low fixed in run, delta `APPROVE`) | `PASS` |
| `TASK-052` Teams settings screen | `AC-01` | `aaa0552` | `RUN-20261220T065238Z-4aee211f` (first run `RUN-20261220T065217Z-70e94483` closed `FAIL`: wrong requirement ID, no check recorded) | R2 | not required (R2) | `PASS` |
| `TASK-044` project directory with create | `UI-02` | `186e67f` | `RUN-20261220T073900Z-f1ed56cc` | R2 | not required (R2) | `PASS` |
| `TASK-046` project overview | `UI-03` | `d08f8d0` | `RUN-20261220T080346Z-554109ba` | R3 (auth spec edit) | `APPROVE` | `PASS` |
| `TASK-045` workspace overview | `UI-01` | `44e8ac3` | `RUN-20261220T092745Z-305109ad` | R3 (auth spec edit) | `REQUEST_CHANGES` → `APPROVE` | `PASS` |
| `TASK-047` Members and invitations settings | `AC-02` | `301c486` | `RUN-20261220T110359Z-39744219` | R3 | `APPROVE` (1 Low, 2 Info carried) | `PASS` |
| `TASK-053` visual-gate fixes (disabled controls, outline border, select ellipsis) | `AC-17` | `09bd3c6` | `RUN-20261220T123930Z-aeeca662` | R2 | not required (R2); probes 3/3 | `PASS` |
| `TASK-043` reopen: offline Retry control boundary | `AC-16` | `7ae0c59` | `RUN-20261220T141922Z-1a38c0f6` | R3 | `APPROVE` (2 Info carried) | `PASS` |
| `TASK-048` Batch 01 gate (this document) | `AC-17` | this commit | `RUN-20261220T143023Z-4b515702` (earlier runs closed `FAIL` with no check recorded: `RUN-20261220T113329Z-4b2c4526` on `301c486`, three screens rejected → `TASK-053`; `RUN-20261220T134510Z-24c332e2` on `09bd3c6`, offline Retry border rejected → `TASK-043` reopen) | R2 | visual verdict below | see ledger |

Governance commits without code: `38139db` (Batch 01 contracts), `756b764` (status rotation), `0b37341` (tranche B
roll), `939b290` (spec 03 compact desktop row restored after `contrast-check` failed at the Wave 1.4 gate; `TASK-041`
paths widened), `c856767` (flat route paths in screen contracts), `1d6546b` (`TASK-053` queued after the first visual verdict), `9868217` (second verdict recorded, `TASK-043` reopened). Wave end gates (`project-check --full`, ledger
verify, `codemap`, md-links, `ai-policy-lint`, unwrapped `ci-local`) passed after Waves 1.0 (`db5fb48`), 1.1 (`38f9e30`),
1.2 (`24165c1`), 1.3 (`4c98b7a`), 1.4 (`939b290`, after the `contrast-check` fix) and 1.7 (`301c486`); Waves 1.5 and 1.6
have no separate gate record in `BUILD-LOG.md` and are covered by the 1.7 gate and this one.

## Gate checks on the final commit

Every check below ran on `7ae0c59` (documentation edits of this task only on top); the ledger run records the same
commands.

| Check | Command | Result |
|---|---|---|
| `project-check` | `heavy-run --lock dotteam-env -- project-check --full .` | VERIFIED (4/4: typecheck, lint, `unit` + `integration` Vitest, build) |
| `codemap-check` | `codemap --root . --check` | 365 of 365 eligible files mapped |
| `ci-local` | `TMPDIR=$HOME/.cache/tmp ci-local --rev 7ae0c59…` (not inside `heavy-run`) | PASS |
| `e2e-all` | `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` | 107 passed |
| `ui-gate-all` | `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` | 192 snapshots, 192 PASS, 0 FAIL (advisory WARN only: shared `Button` `transition-all`, primary-action count under an open dialog) |
| `md-links` | `python3 -B scripts/check-md-links.py` | 0 broken |
| `ledger-verify` | `delivery-ledger --repo . verify` | VERIFIED |

## Screens and UI-gate snapshots

The e2e run writes the snapshots to `design/compare/ui-gate/<group>/` (ignored); `ui-gate-all` audits all of them at
their own width. The PNGs in [`screens/`](screens/) were rendered from those snapshots on the final commit for the
visual verdict (52 of the 192).

| Screen (contract list) | Snapshot group | Roles covered | Widths | Snapshots |
|---|---|---|---|---|
| Sign-in, invite, reset (idle, submitting, error, rate limited, success) | `session` | signed out | 390, 1366, 1536 | 45 |
| Access removed; signed-in `/app` | `session` | suspended member; owner | 390, 1366, 1536 | 6 |
| Shell, `/app/work`, `/app/more` (390), unknown `/app/*`, 768 px rail | `shell` | owner, Staff | 390, 768, 1366, 1536 | 16 |
| `/app` workspace overview | `workspace-overview` | owner/leader, Ops Staff | 390, 1366, 1536 | 22 |
| `/app/projects` directory and create | `project-directory` | owner, Staff | 390, 1366, 1536 | 29 |
| Project overview and owner assignment | `project-overview` | owner, Director, Staff | 390, 1366, 1536 | 27 |
| Settings → Teams | `team-admin` | owner; Director not-found | 390, 1366, 1536 | 14 |
| Settings → Members and invitations | `member-admin` | owner; Director not-found | 390, 1366, 1536 | 27 |
| Offline page | `pwa` | any | 390, 1366, 1536 | 3 |
| Root and app not-found | `ui-gate-root` | any | 390, 1366, 1536 | 6 |

`/app/inbox` has no snapshot of its own: it renders the same `ShellNotAvailableYet` component as `/app/work` (gated
above) and its route mount is asserted by `app-boot.spec.ts` (`e2e-all`). Its real screen arrives in Batch 02.

## Cross-family visual verdict (`DEC-031` (7))

Three verdicts ran on rendered PNGs of the final commit at each attempt (none reused):

| Attempt | Commit | Reviewer | Result |
|---|---|---|---|
| 1 | `301c486` | `antigravity/gemini-4-neon` (`high`), separate `pi -p` process | REJECT: `workspace-overview/loading-1366` and `project-overview/assign-conflict-owner-1366` (disabled buttons faded by `opacity-50`), `member-admin/offboarding-transfer-required-1366` (select label clipped mid-glyph) → `TASK-053` |
| 2 | `09bd3c6` | `antigravity/gemini-4-neon` (`high`), pinned reviewer subagent | The three fixes accepted; REJECT: `pwa/offline-390` and `pwa/offline-1536` (Retry outline on the `#E2E8F0` hairline) → `TASK-043` reopen |
| 3 | `7ae0c59` | `9router-fantastico/cc/claude-fable-5-2` (`high`), fresh reviewer subagent | **ACCEPT**: 52/52 screenshots and all eight groups (session/auth, shell, workspace overview, project directory, project overview, teams settings, members settings, offline) |

Attempt 3 used the `DEC-031` (4) tertiary reviewer: the Antigravity Gemini pool (Neon, then Hydrogen) answered
"Individual quota reached" (reset in about 12 h). Fable 5.2 is a different model from the Claude Opus 5.5
implementers and ran in a fresh context with no build history, but it is the same vendor family, so this last
verdict is weaker on cross-family independence than attempts 1 and 2. It checked the five previously rejected
screens closely and confirmed the fixes in source (`offline.css` `#7C8CA3`, `button.tsx` muted disabled state).
Full records stay outside the repository in the `p1` scratch directory (`task048-visual-1.md`, `-2.md`, `-3.md`).

Attempt 3 Low/Info notes (carried, none rejects a screen): `alert.tsx` description uses `text-destructive/90` (a tint
outside A1a) and `button.tsx` destructive hover uses `/90` instead of the `#991B1B` danger hover; the team-remove
refusal keeps the question title above a run-on red list; overview counts are links with no resting affordance;
`Reset filters` appears twice on the filtered-empty directory; `New project` sits above the denied state; the
read-only invite URL field clips (Copy link covers it); the header shows "Settings" above a Director's not-found;
snapshot fixtures differ in capture order.

## Carried into Batch 02

- Test hygiene: about 33 pre-existing `workerd` "uncaught exception / FOREIGN KEY constraint failed" lines in the full
  `pnpm test` log (6 from `d1-schema`); the suite exits 0, but the noise can hide real errors.
- UX polish: neutral tooltip instead of the `TASK-049` `bg-primary` tooltip, focus-ring offset, `scroll-padding-top`
  for the sticky 64 px header, 44 px `DataState` Retry at 390 px, `tw-animate-css` overlay animations if adopted.
- `TASK-047` review (UX only): `owned-projects` 403 inside offboarding dialogs should switch to not-owner; disable
  submit when the reload after 409 finds nothing; edit-teams per-change key reuse on add→remove→add (safe 409).
- `TASK-046`: a background refetch answering 404 keeps the cached project until reload. `TASK-052`: the header reads
  "Settings" above a Director's not-found; e2e leaves `Synthetic Team <id>` rows for later suites in the same run.
- `TASK-045`: `app-boot.spec.ts` waits for `networkidle`; replace with an explicit ready assertion once a route keeps a
  persistent stream.
- Earlier follow-ups: `TASK-034` static-guard Low nits, `OBSERVABILITY.md` `X-Request-Id` note, shared
  `requireSecret`, `tests/integration/tsconfig.json` `../helpers/perm-*.ts`.
- `TASK-053`: `disabled:opacity-50` remains in `input`, `textarea`, `checkbox`, `dropdown-menu` items, `label`, `tabs`,
  `sidebar` and the `select` chevron (none disabled on a Batch 01 screen); the shared `openMemberAction` e2e helper reads
  only the first directory page; the `project-directory-ui` peek/Back test failed once in a full run and passed 4/4
  repeats and the next full runs (flake to watch).
- `TASK-043` reopen review (Info): `.offline-retry` has no explicit pressed (`:active`) state; border style and width are
  not asserted separately.
- First visual verdict Lows: toolbar above the directory permission-denied state, one `en` date format, one owner role
  label, a "Back to sign in" exit on the invalid recovery link.
- Deferred to Batch 09: `viewport-fit=cover` device validation; hosted Brotli `Content-Encoding` check of the
  precached offline page; human usability sessions.
