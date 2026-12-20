# TASK-045 verification: UI-01 Workspace Overview (Batch 01 slice)

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-045`,
based on `main` `d08f8d0`. `p1` records the ledger checks during integration.
Every account and project is synthetic (`example.test`): the seeded owner and
TASK-041 personas, plus one invited Staff member with no team that the suite
creates in each run. Every expected number comes from the persona's own
project list API in the same test (walking `nextCursor` per filter), never from
hard-coded seed counts, because other suites in the same run create projects.

## Browser proof (`e2e:workspace-overview`, `vite preview`, system Chrome)

`heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test workspace-overview`:
`tests/e2e/workspace-overview-screen.spec.ts`, 6 tests, pass. They prove:

- **Owner (leader layout)**: one `h1` ("Overview"); the scope line reads
  "All workspace projects · as of HH:mm WIB" with the time of the summary's
  `computedAt` in Asia/Jakarta (`<time datetime>` holds the instant); sections
  in the order Needs attention → Project counts → Recently updated. Needs
  attention lists the needs-owner projects (at most five; a counted "View all"
  only when more exist). The four counts (Active, Draft, On hold, Needs owner)
  equal the rows the list API returns for the same filter; Active and On hold
  read `0` on the draft-only seed. Recently updated shows the five newest rows
  of the same list, each linking to UI-03, then "View all N projects". No
  chart, sparkline, progress bar, meter, percentage, Finance, Workload, Health,
  Updates or Check-in text. Count values are 28 px `tabular-nums`. At 390 px
  every count link, list row and Refresh is at least 44 px tall and nothing
  scrolls sideways.
- **Drill-downs**: each count link lands on `/app/projects` with exactly its
  typed `projectDirectorySearchSchema` search (`lifecycle=active`,
  `lifecycle=draft`, `lifecycle=on_hold`, `needsOwner=true`, nothing else) and
  UI-02 then lists (after every Load more) exactly the number the count shows,
  for the owner and for Ops Staff. A recent row opens that project's UI-03.
- **Delivery Director**: the leader layout with the non-owner scope line; the
  Director's scope has no needs-owner project, so Needs attention shows
  "Nothing needs attention"; counts and recent list equal the Director's API.
- **Ops Staff (Staff layout)**: Your projects first, then Project counts; no
  Needs attention section. The Draft count is lower than the owner's and at
  least the seeded Ops projects; no Delivery project name appears; Active and
  On hold read `0 projects`. At 390 px Your projects still sits above the
  counts.
- **No projects**: an invited Staff member in no team sees one "No projects
  yet" state and no section.
- **Loading**: with every project request held, the counts, Needs attention
  and Recently updated sections show neutral skeletons, no digit in the counts
  section and no "as of" time.
- **Partial failure**: with the summary failing (`503` on every retry), the
  counts section shows "Project counts could not be loaded." with Retry and no
  digit (never `0`); the scope line has no time; Needs attention and Recently
  updated stay. Retry recovers the counts.
- **Stale after a failed refresh**: Refresh while the summary fails keeps the
  last counts and the header time, adds "Could not refresh. These counts are
  as of HH:mm WIB." with Retry; Retry recovers.
- **Failed lists**: with the list endpoint failing, Needs attention and
  Recently updated each show their own error with Retry while the counts stay.

Mutation probes (hash-checked `cp -p` backup and byte-identical restore, each
`RESTORED byte-identical`):

| Probe | Failing test |
|---|---|
| Counts render `0` when the summary failed (error branch bypassed, `0` fallback) | loading and partial failure ("Project counts could not be loaded." missing; received `Active0 projects…`) |
| Count links drop the typed search (`search={{}}`) | owner (drill-down search for Active) |
| Staff layout puts the counts before Your projects | Ops Staff (section order) |
| On hold links to `lifecycle=active` | Ops Staff (drill-down search for On hold) |

## UI gate (`gate:workspace-overview`)

`heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/workspace-overview`:
22 snapshots, 22 PASS, 0 FAIL, exit 0 (ui-audit `--surface admin` with
`design/admin-contract.json`, plus the light-canvas check). Advisory warnings
only: `transition-all` from the shared shell `SidebarTrigger` and `Button`;
`primary-actions` (4–6 button-like controls in the first desktop viewport:
shell account menu, sidebar collapse, Refresh and, in error states, Retry);
`duration` for the loading skeleton's bounded 2 s pulse (two cycles, WCAG
2.2.2); `touch-target` 36 px for the shared `DataState` Retry at 390 px.

## Screenshots (390 / 1366 / 1536)

`leader-owner`, `nothing-needs-attention`, `staff-ops`, `no-projects`,
`loading`, `partial-failure`, `stale` at 390, 1366 and 1536 px, plus
`list-failure` at 1366 px, in this directory.

## Static and full-suite checks

- `heavy-run --lock dotteam-env -- pnpm run typecheck`: pass.
- `heavy-run --lock dotteam-env -- pnpm run lint`: pass.
- `heavy-run --lock dotteam-env -- pnpm test`: 65 files, 1202 tests, pass.
- `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test`
  (full suite, once): 77 passed, 2 failed. Both failures are specs outside
  this task's paths that still expect the old `/app` placeholder text "Not
  available yet": `app-boot.spec.ts` "each declared Batch 01 path mounts its
  own route" and `session-auth-pages.spec.ts` "/sign-in › the owner signs in
  from idle through submitting to /app". The proposed one-line changes for
  `p1` were proven on temporary copies (17 of 17 pass, copies deleted).
