# TASK-047 verification: Members and invitations settings screen

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-047`,
based on `main` `d08f8d0`. `p1` records the ledger checks during integration.
Every account, team, project and invitation is synthetic (`example.test`): the
seeded owner and TASK-041 personas are only read; each run invites fresh
members and creates its own teams and projects through the owner's API.

## Browser proof (`e2e:member-admin`, `vite preview`, system Chrome)

`heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test member-admin`:
`member-admin-settings.spec.ts` (7), `member-admin-links.spec.ts` (4) and
`member-admin-offboarding.spec.ts` (5), 16 tests, pass. They prove:

- **Owner only, settings tabs**: `/app/settings/members` renders one `<main>`
  whose first child is the `settings-nav` row (Members current, Teams). A
  seeded Director gets the shell's neutral "This page is not available." with
  no tabs, table or Invite button, and sends no request to `/api/v1/members`,
  `/api/v1/invitations` or `/api/v1/teams`; the API refuses the Director's
  invitation and suspension (`403`).
- **Member table**: Member, Role, Status, Teams, Actions; status and role are
  plain text (no badge, transparent cell); the owner row reads "Workspace
  owner" and has no actions menu; an active member offers Change role, Edit
  teams, Issue recovery link, Suspend and Remove; a suspended one Reinstate and
  Remove. No `bg-destructive` outside a confirmation. Below 768 px role, status
  and teams fold into the member cell and nothing scrolls sideways at 390, 1366
  or 1536 px.
- **States**: with the directory request held, a still skeleton (computed
  `animation-name: none`) and "Loading members…" show no fabricated row; a
  `503` shows "Members could not be loaded." with a Retry that recovers; an
  empty invitation list shows first-run guidance; invitations failing alone
  keep the member table; a directory answered with the non-owner row shape or
  `403` shows the not-available line and none of its data.
- **Invite (one-time URL)**: the dialog validates email and role on the client
  (no request), shows `409` registered and `409` pending on the Email field,
  `400 VALIDATION_FAILED` on Role and `429` as an inline alert, all parsed from
  Better Auth `{ code, message }` bodies. A created link (`/invite#token=…`) is
  shown once with Copy (focus moves to Copy; the clipboard gets exactly the
  URL), and is accepted once in a second browser context; the reused link is
  refused. A link to another origin is never shown.
- **Recovery (one-time URL)**: confirmation first, then the reset link
  (`/reset-password#token=…`, 60 minutes) with Copy; the member resets the
  password once in a second context, the old session ends (`401`) and the reused
  link is refused (`400`). A member suspended behind the open confirmation gets
  `409 MEMBER_NOT_ACTIVE` inline with no issue button; `400` and `429` stay
  inline and retryable.
- **URL dropped on close**: after Done or Escape, neither the URL nor its
  token appears in the document, form values, the TanStack Query and mutation
  caches, `localStorage`, `sessionStorage`, `document.cookie`, the address bar,
  `history.state`, console output or any request the page sent. Reopening
  Invite member shows an empty form; reopening Issue recovery link asks for
  confirmation again; neither brings the old link back.
- **Revoke**: confirmation before any request; Cancel sends nothing and returns
  focus; a revoked link is refused by the accept page; an invitation revoked
  elsewhere while the dialog is open is refused inline (`409`) without a retry.
- **Suspend**: the confirmation lists the open projects the member owns; an
  empty reason is refused on the client (nothing sent); the command sends one
  idempotency key and the reason; the member's next request in their own
  context fails; every cached `members`, `teams` and `projects` query is
  invalidated or refetched; the project flags `needsOwner`. Reinstate restores
  the member and the project.
- **Remove**: one "New owner for <project>" picker per open project, offering
  only the workspace owner and active Directors/CTOs sharing a project team,
  never the leaving member; reason and owners are required. A project created
  behind the open dialog returns `422 TRANSFER_REQUIRED`, named inline with its
  own picker; the retry reuses the idempotency key and succeeds; ownership moves
  as chosen, the member becomes Removed with no teams and their session ends.
- **Too many owned projects**: a truncated owned-project list shows "Too many
  projects for one suspension" with no confirm button or reason field; a `422
  TOO_MANY_OWNED_PROJECTS` on removal shows the API's message inline and ends
  the dialog's retries.
- **Change role and edit teams**: Director → CTO without transfer; CTO → Staff
  requires a new owner per project; edit teams adds and removes memberships and
  invalidates member directory, team and project queries; a removal that would
  leave a project owner outside its teams is refused inline (`422`) naming the
  project.
- **Conflict**: a role change from another context turns an open suspension
  into an inline `409` conflict that keeps the reason; saving again applies to
  the newer version with the same idempotency key.
- **Responsive dialogs and focus**: dialogs fill 390 x 844 below 768 px and are
  512 px wide and centred at 768 px; Escape returns focus to Invite member or to
  the row's actions button; touch targets are at least 44 px at 390 px.
- **CSP**: under the served `STATIC_APP_CONTENT_SECURITY_POLICY`, zero
  `securitypolicyviolation` events with the row menu, the invite dialog and its
  role select open.

Mutation probes (hash-checked `cp -p` backup, byte-identical restore verified
by `sha256sum` after each probe):

| Probe | Failing test |
|---|---|
| Invite dialog writes the accept URL into the query cache (`setQueryData`) | invite: "query and mutation cache" |
| Invite dialog keeps the issued link in a module variable and restores it on reopen | invite: reopened form not shown |
| Members route rendered for a Director as well as the owner | Director not-found test |
| `teamsChanged` no longer invalidates project queries | change role / edit teams: project detail not refreshed |
| TASK-051 command hook no longer invalidates project queries | suspend: project detail not refreshed |
| Suspension sent without a reason | suspend: a request was sent with an empty reason |
| Owner row offers row actions again | owner table test |
| Recovery dialog copies the reset URL into `sessionStorage` | recovery: "sessionStorage" |

## UI gate (`gate:member-admin`)

`heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/member-admin`:
27 snapshots, 27 PASS, 0 FAIL, exit 0 (ui-audit `--surface admin` with
`design/admin-contract.json`, plus the light-canvas check). Advisory warnings
only: `transition-all` from the shared `Button` primitive (shell sidebar
toggle, Invite member, row actions); `primary-actions` where an open dialog's
submit sits over the page's Invite member button (the scrim covers the page,
which the static count does not see).

Snapshots and screenshots (this folder), at 390, 1366 and 1536 px where listed:
`settings-members-owner` (3), `settings-director-not-found` (3),
`settings-loading` (3), `settings-error` (1366), `settings-invitations-empty`
(1366), `settings-invite-form` (3), `settings-invite-link-shown` (3, a
synthetic never-issued link), `settings-suspend-dialog` (390),
`offboarding-suspend-confirm` (3), `offboarding-transfer-required` (3),
`offboarding-conflict` (3).

## Project checks

- `heavy-run --lock dotteam-env -- pnpm run typecheck`: pass.
- `heavy-run --lock dotteam-env -- pnpm run lint`: pass.
- `heavy-run --lock dotteam-env -- pnpm test`: 65 files, 1202 tests pass.
- `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test session`:
  17 tests pass.
- `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test`
  (whole suite once): 97 pass, 1 fail. The failure is the expected placeholder
  assertion for `/app/settings/members` in `app-boot.spec.ts` ("each declared
  Batch 01 path mounts its own route"), outside this task's paths; the route
  entry needs `hasScreen: true`.

Not verified: real devices, tablet portrait/landscape, 200 % text resize,
screen readers beyond role and name queries; independent visual verdict
(`DEC-031` (7)) is pending.
