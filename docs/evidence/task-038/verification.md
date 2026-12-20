# TASK-038 verification: responsive three-tier app shell and navigation registry

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-038`,
based on `main` `0b37341`. `p1` records the ledger checks during integration.
Every account is synthetic (`example.test`): the seeded owner and a Staff
member invited through the owner's API in each run.

## Unit proof (`unit:shell`)

`tests/unit/shell-nav-registry.test.ts` and `tests/unit/shell-sidebar-preference.test.ts`
(14 tests) pass. They prove:

- the registry offers Overview, Projects and Settings to `owner`, Overview and
  Projects to Director, CTO and Staff, Settings in More only to `owner`, and
  nothing to a role outside the allow-lists;
- the registry holds only the enabled Batch 01 destinations (`DEC-018`) and the
  five mobile tabs Home, Work, Projects, Inbox, More in that order;
- Settings is current on every `/app/settings/*` path, Overview only on `/app`,
  Projects on its section, More on `/app/more` and the Settings pages;
- the collapse preference stores only `"true"` or `"false"` under one key and
  falls back to expanded when storage is empty, invalid or blocked.

Mutation probes (hash-checked `cp -p` backup and restore): offering Settings to
`staff` fails the registry test; defaulting the preference to collapsed fails
the preference test.

## Browser proof (`e2e:shell`, `vite preview`, system Chrome)

`tests/e2e/shell-navigation.spec.ts` (8 tests after the review fix pass added the collapsed-sidebar and 768 px rail account-menu test; corrected in `TASK-048`) passes. It proves:

- at 1366 px the owner sees a 256 px `#F8FAFC` sidebar with a `#E2E8F0`
  hairline, a 64 px header, Overview, Projects and Settings on one line each,
  Settings linking to `/app/settings/members` and current (`aria-current="page"`,
  brand on soft indigo) on `/app/settings/teams`; no search, notification or
  command palette control exists;
- the keyboard reaches the skip link (which focuses the content region),
  Overview, Projects, Settings, the account menu and the collapse control in
  that order, each nav item with a 2 px brand focus ring; the account menu
  opens from the keyboard, closes on Escape and returns focus to its trigger;
- collapsing gives a 48 px sidebar, persists across reloads in `localStorage`
  and turns labels into tooltips; expanding restores 256 px;
- at 768 and 1023 px a fixed 48 px rail shows tooltip labels (pointer and
  keyboard), has no collapse control and no tabs, ignores the sidebar shortcut
  and leaves the stored preference untouched;
- at 390 px five labelled tabs, each at least 44 x 44 px on one line, sit at the
  bottom above `env(safe-area-inset-bottom)`, and the content keeps clear of
  them; More lists Settings for `owner` and Sign out, which ends the session;
- an invited Staff member never sees Settings (sidebar, rail or More) and signs
  out from the desktop account menu;
- an unknown `/app/*` path redirects a signed-out visit to `/sign-in?next=` and
  shows a neutral not-found state inside the shell after sign-in; every state
  has exactly one `<main>`, one header and one primary navigation.

Mutation probes: letting the rail write the preference fails the rail test;
removing the `/app` `notFoundComponent` fails the unknown-path test.

`tests/e2e/session-*.spec.ts` and `tests/e2e/app-boot.spec.ts` pass after
following Sign out into the account menu and More; the whole Playwright suite
(46 tests at `TASK-038`; corrected in `TASK-048`) passes.

## UI gate (`gate:shell`)

`node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/shell` exits `0`:
16 of 16 snapshots pass. The only advisory is `transition-all` on the ported
`Button` primitive. `gate:session` (48 snapshots, now with the shell on `/app`)
also exits `0`.

| State | Snapshots |
|---|---|
| Work, owner (expanded sidebar, tabs) | 390, 1366, 1536 px |
| Work, owner, expanded and collapsed | 1366, 1536 px |
| Projects, owner, rail | 768 px |
| Work, invited Staff | 390, 1366, 1536 px |
| More, owner and Staff | 390 px |
| Unknown path (not found) | 390, 1366, 1536 px |

Screenshots: `<state>-<width>.png` in this directory, for example
[`work-owner-1366.png`](work-owner-1366.png),
[`work-owner-collapsed-1366.png`](work-owner-collapsed-1366.png),
[`projects-owner-rail-768.png`](projects-owner-rail-768.png),
[`work-owner-390.png`](work-owner-390.png),
[`more-owner-390.png`](more-owner-390.png) and
[`not-found-owner-1366.png`](not-found-owner-1366.png).
