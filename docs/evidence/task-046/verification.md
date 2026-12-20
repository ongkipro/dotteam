# TASK-046 verification: UI-03 Project Overview (Batch 01 slice)

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-046`,
based on `main` `c856767`. `p1` records the ledger checks during integration.
Every account and project is synthetic (`example.test`): the seeded owner and
TASK-041 personas, plus three leaders, one team and two projects the suite
creates through the owner's API in each run.

## Browser proof (`e2e:project-overview`, `vite preview`, system Chrome)

`heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test project-overview`:
`tests/e2e/project-overview-screen.spec.ts`, 6 tests, pass. They prove:

- **Owner, finite project** (`Shared Delivery Platform`): the name is the only
  `h1`; Lifecycle, Accountable owner, Teams, Reporting mode, Start date and
  Target date are separate labelled values (11 `dl` cells on the page, no
  combined badge); Health and Progress both read `Unknown` with the basis
  "No verified milestones yet", in text colour with a secondary-colour basis,
  with no `progressbar`/`meter` and no percentage anywhere in `<main>`; Brief
  and Details (client update cadence, created and last updated in WIB) render;
  no button exists in `<main>` (no edit or lifecycle action), only the
  Projects back link. At 390 px every property stacks into one column, the back
  link is at least 44 px tall and nothing scrolls sideways.
- **Requires owner approval** (`Core Platform Rewrite`): the label shows apart
  from Lifecycle; a single team is labelled "Team"; a missing date reads
  "Not set".
- **Member** (seeded Delivery Staff): the `retainer` project reads `Unknown`
  with "No period KPIs recorded yet" and never mentions milestones; the empty
  brief shows the "No brief yet" empty state; the 120-character name wraps over
  at least three lines at 390 px without sideways scroll; no button in `<main>`.
- **Unrelated member and unknown id** (seeded Ops Staff on a Delivery project,
  then `synthetic-project-1`): the detail API answers `404` and the page shows
  the same neutral "This project is not available." state; neither the id nor
  the project name appears in `<main>`.
- **Loading and error**: with the detail request held, a still skeleton (no
  running animation) and a "Loading project…" status show no project value;
  when every attempt fails, the error state appears with Retry, which recovers
  the overview once the API answers again.
- **Needs owner, seeded** (`Warehouse Safety Review`): Ops Staff sees the notice
  "Odin Ops Director can no longer act as accountable owner. Only the workspace
  owner can assign a new accountable owner." and no button. The owner sees
  "Assign owner" (44 px, above the 390 px tab bar), opens a dialog that fills
  the 390 x 844 viewport, offers the workspace owner and never the suspended
  Director, names a missing choice inline (`aria-invalid` group), is 512 px wide
  and centred at 1366 px, and returns focus to Assign owner on Escape. With the
  dialog open on the built preview, zero `securitypolicyviolation` events and
  zero CSP console lines are recorded under the served policy.
- **Needs owner, fixture** (fresh team with two Directors and a CTO; two
  projects owned by the first Director, then suspended): the second Director
  sees the notice without any action. The owner's dialog lists exactly the
  workspace owner, the Director and the CTO. The chosen Director is suspended
  before submit: `422` shows "The accountable owner must be an active member."
  under the choices and the list refreshes without them; choosing the CTO
  succeeds in the same dialog with the same `Idempotency-Key` (two `PUT`s, one
  key), the notice disappears, the owner value reads the CTO, takes focus, a
  toast confirms, and a reload keeps it. On the second project the owner is
  reassigned behind the open dialog: `409` shows the conflict message with
  Reload project (Assign disabled); Reload closes the dialog, clears the notice
  and shows the new owner with focus on it.

Mutation probes (hash-checked `cp -p` backup and byte-identical restore, each
`RESTORED byte-identical`):

| Probe | Failing test |
|---|---|
| Assign offered to every non-Staff role (`!== "staff"`) | fixture test (Director sees an action) |
| `Unknown` replaced by `0 %` | owner finite test |
| Not-found description echoes the project id | unrelated member test |
| A new idempotency key on every submit | fixture test (two keys) |

## UI gate (`gate:project-overview`)

`heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/project-overview`:
27 snapshots, 27 PASS, 0 FAIL (ui-audit `--surface admin` with
`design/admin-contract.json`, plus the light-canvas check). Advisory warnings
only: `transition-all` from the shared `Button` and shell primitives;
`primary-actions` where the open dialog's submit sits over the notice's
button; `touch-target` 36 px for the shared `DataState` Retry at 390 px;
`h1-length` for the seeded 120-character name.

Snapshots and screenshots (this folder), at 390, 1366 and 1536 px where listed:
`finite-owner` (3), `owner-approval-owner` (390, 1366), `retainer-staff` (390,
1366), `empty-brief-staff` (390, 1536), `long-name-staff` (390),
`not-found-staff` (3), `loading-owner` (390, 1366), `error-owner` (390, 1366),
`needs-owner-staff` (3), `needs-owner-director` (1366), `assign-dialog-owner`
(3), `assign-error-owner` (390, 1366), `assign-conflict-owner` (1366).

## Project checks

- `heavy-run --lock dotteam-env -- pnpm run typecheck`: pass.
- `heavy-run --lock dotteam-env -- pnpm run lint`: pass.
- `heavy-run --lock dotteam-env -- pnpm test`: 65 files, 1202 tests pass.
- `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test`
  (whole suite once): 59 pass, 2 fail, 4 not run. The two failures are the
  expected placeholder assertions on `/app/projects/synthetic-project-1` in
  `app-boot.spec.ts` ("each declared Batch 01 path mounts its own route") and
  `session-boundary.spec.ts` ("a signed-out visit to /app goes to /sign-in?next=
  and returns there after sign-in"), outside this task's paths; the four not
  run are the later serial tests of `session-boundary.spec.ts`. Temporary
  copies of both files with the proposed replacement assertions passed (6 and
  6 tests, including the four serial ones) and were deleted.

Not verified: real devices, tablet portrait/landscape, 200 % text resize and
reduced motion beyond the still skeleton; independent visual verdict
(`DEC-031` (7)) is pending.
