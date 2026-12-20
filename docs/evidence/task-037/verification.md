# TASK-037 verification: sign-in, invitation and recovery pages with the session boundary

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-037`,
based on `main` `24165c1`. `p1` records the ledger checks during integration.
Every account is synthetic (`example.test`); the preview Worker takes
`BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` from the Playwright process env.

## Browser proof (`e2e:session`, `vite preview`, system Chrome)

`tests/e2e/session-auth-pages.spec.ts` and `tests/e2e/session-boundary.spec.ts`
(17 tests) pass. They prove:

- the owner signs in through `/api/auth/sign-in/email` and lands on `/app`;
- a wrong password, an unknown email and a suspended member (`401`,
  `FAILED_TO_CREATE_SESSION`) show the same message; `429` shows retry guidance;
  no link, sign-up or social entry point exists on `/sign-in`;
- an invitation hand-off URL (`/invite#token=…`) creates the account, and the
  new member signs in; a missing, query-string, unknown or used token shows one
  invalid-link state (a query-string token sends no request);
- an owner-issued recovery URL (`/reset-password#token=…`) sets a new password,
  ends the member's existing session and rejects the old password; a missing,
  unknown, used or suspended-member token shows one invalid-link state;
- after reading, the token is gone from the address bar and never appears in
  `location.search`, `history.state`, `localStorage`, `sessionStorage`,
  `document.cookie`, any request URL, any `Referer` or the console;
- a signed-out visit to `/app/projects/synthetic-project-1` goes to
  `/sign-in?next=/app/projects/synthetic-project-1` and returns there after
  sign-in; `https://evil.example/app`, `//evil.example/app`,
  `/\evil.example/app` and `/sign-in` as `next` land on `/app`;
- sign-out ends the session (`/api/v1/me` → `401`), and Back into `/app` asks
  the Worker again (one `401`) without ever rendering the cached member name;
- a member suspended while signed in sees the access-removed screen on the next
  `/api/v1/me` answer (tab focus) and on a fresh `/app` load, and can sign out;
- a session revoked while the page is open sends the next query to
  `/sign-in?next=/app/inbox`, and signing in returns there.

`tests/e2e/app-boot.spec.ts` (6 tests) also passes: the auth paths mount their
own page, every `/app/*` path mounts its placeholder after an owner sign-in, and
a signed-out `/app/settings/teams` lands on `/sign-in?next=/app/settings/teams`.

## UI gate (`gate:session`)

`node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/session` exits `0`:
48 of 48 snapshots pass (16 page states at 390, 1366 and 1536 px). The only
remaining advisory is `transition-all` on the ported `Button` primitive.

| Page | States |
|---|---|
| `/sign-in` | idle, submitting, error, rate-limited |
| `/invite` | idle, submitting, error (invalid link), rate-limited, success |
| `/reset-password` | idle, submitting, error (invalid link), rate-limited, success |
| `/app` | signed in (temporary sign-out bar until `TASK-038`), access removed |

Screenshots: `<state>-<width>.png` in this directory, for example
[`sign-in-error-1366.png`](sign-in-error-1366.png),
[`reset-idle-390.png`](reset-idle-390.png) and
[`app-access-removed-1366.png`](app-access-removed-1366.png).
