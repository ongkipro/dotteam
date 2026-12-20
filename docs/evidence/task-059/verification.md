# TASK-059 verification

Worker run (worktree `task-059` at `cb01c05`, before integration):

- typecheck, lint: exit 0. Unit `format-usage`, `ui-primitives-tokens`, `format-display`: 3 files, 23 tests passed.
- Full Playwright: 116 passed. UI gate (`design/compare/ui-gate`): 206 PASS, 0 FAIL. `project-check --full`: VERIFIED.
- Mutation probes 1–9 (opacity back in `input.tsx`, local `Intl.DateTimeFormat`, `"Workspace owner"` literal,
  denied toolbar, missing Back to sign in, owned-projects 403, `noNewerVersion` dropped, double Reset, team-remove
  question kept): each caught; every file restored with a matching sha256.

Integration by `p1` on `main` (`5f8b771` + this change, run `RUN-20261220T193222Z-37afdf42`), all under
`heavy-run --lock dotteam-env`:

- p1 changes: `assign-owner-dialog.tsx` disabled owner rows are muted surface and text instead of
  `has-[:disabled]:opacity-70`, with a unit scan for disabled-state opacity in the six TASK-059 feature dirs (probe:
  `opacity-70` restored fails it). After the review measured a clipped Updated cell (1024 px: time 158 px in a 136 px
  cell, table scrolled 751/718; 1100 px clipped; 1200 px fits exactly), the Updated instant wraps only between date and
  time (`UpdatedText`, `whitespace-normal` on the `<time>`, two `whitespace-nowrap` spans; text unchanged), with an
  e2e check at 1024 and 1100 px (no cell overflow, time inside the cell, 2 lines; probe: `whitespace-normal` removed →
  overflow 34 px, caught). The new offboarding one-line check tolerates sub-pixel heights (`< 1.5` line heights; it had
  failed once at 20.00003 px against 20 px); `--repeat-each 5`: 5 passed.
- After the R3 review (`APPROVE`, Low 1): a second no-newer-version test drives Change role and Reinstate (a 409
  keeps Save role / Reinstate member disabled with the one-line reason; one request sent); `--repeat-each 3`: 3 passed;
  probes removing `noNewerVersion` from the disabled condition of `reinstate-member-dialog.tsx` and
  `change-role-dialog.tsx`: both caught, both files restored with a matching sha256.
- Final counts live in the ledger, not here: the 8 required checks (`unit-format-usage`, `unit-ui-primitives`,
  `e2e-ui-primitives`, `e2e-member-admin`, `e2e-project-directory`, `e2e-session`, `ui-gate-all`, `project-check`)
  are recorded against the final tree in `.delivery/runs/RUN-20261220T193222Z-37afdf42.jsonl`, and the full
  Playwright and gate counts of that tree are in `BUILD-LOG.md`. Before the Low 1 test, the same tree passed full
  Playwright 116/116 and the gate with 206 snapshots, 0 FAIL. Earlier runs on the pre-fix tree: one flake each in
  `project-overview-screen.spec.ts:451` (background refetch 404; `--repeat-each 3`: 24 passed) and the offboarding
  one-line check above.
- Updated column on the final tree (owner, sidebar expanded 256 px): 1024, 1100 and 1200 px wrap to two lines with no
  cell or table overflow (td scroll = client: 136/136, 151/151, 170/170); 1280 and 1366 px stay on one line.

Screenshots (all from the final full Playwright run): `screens/<group>/<state>-{390,1366,1536}.png` for
project-directory (denied, filtered-empty, list-owner, peek-owner), member-admin (offboarding-not-owner,
offboarding-no-newer-version, offboarding-transfer-required, settings-members-owner), session-auth (reset-error),
team-admin (remove-refusal), workspace-overview (leader-owner, staff-ops), project-overview (assign-dialog-owner) and
pwa-service (offline); `ui-primitives/` disabled input, destructive pressed, offline Retry pressed, disabled primary and
secondary, outline refresh, transfer-required ellipsis.
