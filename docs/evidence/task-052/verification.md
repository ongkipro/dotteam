# TASK-052 verification: Teams settings screen

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-052`,
based on `main` `c856767`. `p1` records the ledger checks during integration.
Every account and team is synthetic (`example.test`): the bootstrapped e2e
owner, the TASK-041 seed personas (Delivery, Engineering and Ops teams) and
teams this suite creates under fresh `Synthetic Team <id>` names. The seeded
teams are only read or refused, never changed.

## Browser proof (`e2e:team-admin`, `vite preview`, system Chrome)

`heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test team-admin`:
`tests/e2e/team-admin-settings.spec.ts`, 9 tests, all pass. They prove:

- as `owner`, `/app/settings/teams` has one `<main data-route-id="/app/settings/teams">`,
  a Settings sections row with Members and Teams (Teams `aria-current="page"`,
  Members links to `/app/settings/members`) while the shell keeps Settings
  current, and a Teams table with Team, Members and Actions columns; member
  counts are plain `text-secondary` text (`N members`), no badge; no
  horizontal overflow at 390, 1366 and 1536 px;
- create: empty name refused on the client, then created with a UUID
  `Idempotency-Key`; the dialog closes, focus returns to Create team and the
  row shows `0 members`; a duplicate name (other case and spacing) shows
  "A team with this name already exists." under the field, and a retry in the
  same open dialog sends the same key, different from the earlier dialog's;
- rename from the row's actions menu updates the row, focus returns to that
  row's actions button; add member (Choose a member. without a choice, then an
  active seed member) shows `1 member`; remove member lists the team's members,
  asks for confirmation (no DELETE before Remove member, Back returns to the
  list) and shows `0 members` after exactly one DELETE;
- removing the Delivery Director from Delivery is refused with `422`
  `ACCOUNTABLE_OWNER_OUTSIDE_TEAMS`: the dialog shows "This member cannot be
  removed yet" with the project names and "Reassign the owner first.", offers
  no Remove member button, closes on Escape with focus back on the actions
  button, and the Delivery count is unchanged;
- a rename saved from a second signed-in owner context turns the first
  context's open rename dialog into `409`: "This team changed … It is now
  named “<name> B”"; the typed name survives, the dialog now holds the latest
  version, and saving again succeeds;
- a Director on `/app/settings/teams` gets the shell not-found state
  ("This page is not available.", one `<main>`, no settings tabs, no table, no
  Settings item) and the page sends no `/api/v1/teams` or `/api/v1/members`
  request; the Director's `POST /api/v1/teams` with a same-origin `Origin` is
  `403 FORBIDDEN` without an origin reason;
- states: loading (skeleton plus "Loading teams…" status, no table), empty
  ("No teams yet" with Create team as the one primary action), error after the
  query's 5xx retries ("Teams could not be loaded." with Retry that recovers),
  and a non-owner list row shape or a `403` list answer show only
  "This page is not available.";
- below 768 px the dialog fills the viewport (0, 0, 390 x 844); at 768 px it is
  512 px wide and centered; Escape closes it and returns focus; Create team and
  row action buttons are at least 44 px high at 390 px;
- CSP (`DEC-004` style-src measurement): with the current
  `STATIC_APP_CONTENT_SECURITY_POLICY` the row menu, the modal Add member
  dialog and its member select produce zero `securitypolicyviolation` events;
  a probe with `'unsafe-inline'` removed shows the non-modal row menu injects
  nothing, the modal dialog's scroll lock (react-remove-scroll) injects one
  `style-src-elem` inline element (`.with-scroll-bars-hidden {…`), and the
  Radix select one (`[data-radix-select-viewport]{…`).

## UI gate (`gate:team-admin`)

`heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/team-admin`:
14 snapshots, all PASS (0 fail; one advisory `transition-all` WARN from the
ported Button primitive): `teams-owner` 390/1366/1536, `create-duplicate`
390/1366/1536, `remove-refusal` 390/1366/1536, `director-not-found`
390/1366/1536, `teams-empty` 1366, `create-dialog` 390.

## Screenshots

In this directory, from the spec run: `teams-owner-{390,1366,1536}.png`,
`create-duplicate-{390,1366,1536}.png`, `remove-refusal-{390,1366,1536}.png`,
`director-not-found-{390,1366,1536}.png`, `teams-empty-1366.png`,
`create-dialog-390.png`.

## Mutation probes

Each probe: `cp -p` backup, SHA-256 before, one source edit, the named test,
`cp -p` restore, SHA-256 equal to the original (all four restored
byte-identically).

1. Route gate `role !== "owner"` changed to `role === "cto"`: the Director test
   fails (no not-found state).
2. Remove dialog list button calls the command directly (no confirmation step):
   the create/rename/add/remove test fails.
3. `VERSION_CONFLICT` mapped to the generic failure message: the second-context
   conflict test fails.
4. Create sends a fresh idempotency key per submit instead of one per open
   dialog: the create/rename/add/remove test fails on the same-key assertion.

## Whole-repository checks

- `heavy-run --lock dotteam-env -- pnpm run typecheck`: pass.
- `heavy-run --lock dotteam-env -- pnpm run lint`: pass.
- `heavy-run --lock dotteam-env -- pnpm test`: 65 files, 1202 tests pass.
- `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test`:
  67 pass, 1 expected failure: `app-boot.spec.ts` "each declared Batch 01 path
  mounts its own route" still asserts the `/app/settings/teams` placeholder
  text "Not available yet" (its `data-route-id` check passes); `p1` patches
  that assertion during integration.

## Not verified

- Project-list refresh after a team command: the page invalidates every
  `projects` query on success, but no project query is active on this page in
  Batch 01, so the browser cannot observe the refetch here.
- The shell header shows the section title "Settings" above the Director's
  not-found state (shell behavior from `TASK-038`); no team data is shown.
