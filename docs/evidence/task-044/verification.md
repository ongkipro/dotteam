# TASK-044 verification: UI-02 Project Directory with create project

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-044`,
based on `main` `c856767`. `p1` records the ledger checks during integration.
Every account and project is synthetic (`example.test`): the seeded owner,
Director, Ops Staff and Delivery Staff personas from `TASK-041` (31 seeded
projects) plus a newly invited Staff member in no team for the first-run empty
state.

## Browser proof (`e2e:project-directory`, `vite preview`, system Chrome)

`tests/e2e/project-directory-ui.spec.ts` (6 tests) and
`tests/e2e/project-directory-csp.spec.ts` (2 tests) pass (`8 passed`, `60.0s`).
They prove:

- **Table, cursor paging, search and URL filters (owner, 1366 px):** single
  `<main data-route-id="/app/projects/">`, white `#FFFFFF` `DataTable`
  (40 px header, 14 px cells, `tabular-nums` dates, lifecycle rendered as text,
  no KPI strip, chart or unexplained health dot); `Load more` pages by cursor
  across all 31 seeded projects; a 120-character project name truncates with a
  tooltip on hover while short names show no tooltip; search (`q`) and filter
  chips (`lifecycle`, `teamId`, `needsOwner`) live in the URL, combine cleanly,
  survive reload, reset cleanly, and fall back to "no filter" on invalid query
  values (`?lifecycle=archived&needsOwner=maybe`).
- **Peek and Back preservation:** opening a row by keyboard (`Enter`) or pointer
  opens the right `Sheet` peek (owner, teams, start/target dates, reporting
  mode, WIB updated timestamp, fetched brief, `Open project`), keeping the
  filtered list underneath; closing via `Escape` or the close button returns
  focus to the row's trigger button; navigating to `/app/projects/<id>` and
  pressing browser Back restores the exact search and filter URL and list.
- **Create project (Director):** "New project" opens a modal dialog (full screen
  at 390 px), restricts teams to the caller's own (Delivery only for Delivery
  Director, pre-selected when single), defaults accountable owner to the caller
  from the `TASK-040` member directory, omits `requiresOwnerApproval` for
  non-owners, validates with the shared `createProjectRequestSchema` inline
  before sending any request, keeps entries and handles `422` (inline field
  errors), `409` (`IDEMPOTENCY_CONFLICT` with "Check the project list" /
  "Submit as a new project" recovery), `403`, `400` and `503` honestly, reuses
  one `Idempotency-Key` per open form across retries (generating a fresh key on
  explicit recovery or reopening), invalidates project queries on `201`, shows a
  toast and navigates to `/app/projects/<id>` where Back shows the new project
  first.
- **Role visibility and first-run empty state:** Ops Staff sees only Ops
  projects (zero Delivery rows), Delivery Staff sees only Delivery projects,
  neither sees a "New project" button (desktop or mobile), and an invited Staff
  member in no team renders the `first-run-empty` `DataState` with no create
  action.
- **Runtime `DataState` states:** `loading` (held list request), `error` with
  working `Retry`, `denied` (`403` neutral refusal naming no project),
  `filtered-empty` with working `Reset filters` and `first-run-empty` all render
  and recover at runtime.
- **Mobile (390 px):** cards replace the table with zero horizontal overflow,
  long names wrap onto multiple lines, primary controls meet the 44 px touch
  target floor, the bottom filter sheet applies live with removable chips and
  focus return, and the owner's "New project" dialog fills `390 x 844` with all
  teams and `requiresOwnerApproval`.

## CSP measurement with modal Radix overlays (`project-directory-csp.spec.ts`)

Measured on the built preview (`/app/projects`) with the app's first modal Radix
overlays opened sequentially (filter `DropdownMenu`, right `Sheet` peek with
`body[data-scroll-locked]`, `New project` `Dialog`, `Accountable owner`
`Select` listbox, and 390 px mobile filter `Sheet`):

- **Current policy (`STATIC_APP_CONTENT_SECURITY_POLICY`, keeping
  `style-src 'self' 'unsafe-inline'`):** `0` `securitypolicyviolation` events
  and `0` CSP console errors.
- **Strict probe (`'unsafe-inline'` replaced with `'report-sample'`):**
  all violations are `style-src-elem` (`blockedURI: "inline"`), with zero
  script, stylesheet file or style-attribute violations:
  - on page load: `sonner` 2's injected `<style>` (`[data-sonner-toaster]...`);
  - when modal overlays open: `react-remove-scroll-bar`'s scroll-lock `<style>`
    (`.with-scroll-bars-hidden { ... }` / `body[data-scroll-locked]` with
    computed scrollbar gap) on every modal overlay, plus Radix `Select`'s
    injected viewport scrollbar `<style>` (`[data-radix-select-viewport]...`).

This confirms at runtime what `ARCHITECTURE.md` previously noted from source
only for `react-remove-scroll`, and additionally measures Radix `Select`'s
injected `<style>` element.

## Mutation probes (hash-checked `cp -p` backup and restore)

Four mutation probes were run against `project-directory-ui.spec.ts`, each
backed up before mutation and restored byte-identically with matching SHA-256
hashes:

1. Adding `"staff"` to `PROJECT_CREATOR_ROLES` in `create-project-form.ts`
   failed the Staff role-difference test (`59077126fcc8...` restored identically).
2. Replacing `validateSearch: projectDirectorySearchSchema` with `() => ({})` in
   `app.projects.index.tsx` failed the owner directory test on the invalid URL
   query fallback (`92b1598913f2...` restored identically).
3. Regenerating `newIdempotencyKey()` inside `submit()` in
   `create-project-dialog.tsx` failed the Director create test's
   `Idempotency-Key` reuse assertion (`634612688d43...` restored identically).
4. Dropping `peekTrigger.current?.focus()` in `project-directory-page.tsx`
   failed the peek focus-return test (`2c9b9736ef30...` restored identically).

## UI gate (`gate:project-directory`)

`heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/project-directory`
exits `0`: 29 of 29 snapshots pass `ui-audit` (`--surface admin --contract design/admin-contract.json`)
and the A1a light-canvas check under both light and dark `prefers-color-scheme`.

| State | Snapshots |
|---|---|
| List, owner | 390, 1366, 1536 px |
| List, Ops Staff | 390, 1366, 1536 px |
| Filtered empty | 390, 1366, 1536 px |
| First-run empty | 390, 1366, 1536 px |
| Loading | 390, 1366, 1536 px |
| Error with retry | 390, 1366, 1536 px |
| Denied (403) | 390, 1366, 1536 px |
| Peek open, owner | 390, 1366, 1536 px |
| Create dialog with inline field errors | 390, 1366, 1536 px |
| Create dialog, owner (full-screen mobile) | 390 px |
| Mobile filter sheet | 390 px |

Screenshots: `<state>-<width>.png` in this directory, for example
[`list-owner-1366.png`](list-owner-1366.png),
[`list-owner-390.png`](list-owner-390.png),
[`list-staff-1366.png`](list-staff-1366.png),
[`peek-owner-1366.png`](peek-owner-1366.png),
[`create-errors-1366.png`](create-errors-1366.png),
[`create-owner-390.png`](create-owner-390.png),
[`filter-sheet-390.png`](filter-sheet-390.png),
[`filtered-empty-1366.png`](filtered-empty-1366.png),
[`first-run-empty-1366.png`](first-run-empty-1366.png),
[`loading-1366.png`](loading-1366.png),
[`error-1366.png`](error-1366.png) and
[`denied-1366.png`](denied-1366.png).

## Workspace checks

- `heavy-run --lock dotteam-env -- pnpm run typecheck`: PASS
- `heavy-run --lock dotteam-env -- pnpm run lint`: PASS
- `heavy-run --lock dotteam-env -- pnpm test`: PASS (`65` files, `1202` tests)
- `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test`:
  `66 passed`, `1 failed` — only the expected `tests/e2e/app-boot.spec.ts:92:1`
  placeholder check (`toHaveText("Not available yet")` on `/app/projects`),
  left untouched for `p1` to patch during integration per supervisor decision.
