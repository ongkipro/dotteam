# Batch 05 evidence summary — Integrations

Date: 2026-12-27 (WIB) · Scope: `TASK-122`–`TASK-132` and the repairs below · Gate: `TASK-133` · Local only
([`DEC-030`](../../../DECISIONS.md)) · Final Batch 05 code commit: `9045f53` (`TASK-133` adds the exit scenario, its
screens, this summary and the `docs/spec/12` status on top)

Sources: `.delivery/runs/*.jsonl` (read only), `BUILD-LOG.md`, `git log` and the checks below. Implementers were Claude
workers and, for the UI work marked below, the `agy` CLI (`gemini-4-neon`). A reviewer never shared the implementer's model family
([`DEC-035`](../../../DECISIONS.md)). No ChatGPT/OpenAI model was used.

## Tasks

| Task | Requirement | Commit | Ledger run | Risk | Review | Result |
|---|---|---|---|---|---|---|
| `REPAIR-UI-GATE-CONCURRENCY` bounded snapshot pool | `AC-17` | `746e71b` | `RUN-20261227T030922Z-ad3d67b6` | R2 | not required (R2) | `PASS` |
| `TASK-122` contracts, OpenAPI, migration `0008` | `AC-11` | `ec0c54f` | `RUN-20261227T044327Z-c2e02213` | R3 | Neon changes required → delta `APPROVE` | `PASS` |
| `REPAIR-UI-DIALOG-CONTROLS` dialog footers, mobile controls | `AC-17` | `af09942` | `RUN-20261227T051553Z-c95cfd46` | R2 | fresh Claude contexts | `PASS` |
| `TASK-123` scoped tokens, guard v5, atomic revocation | `AC-02` | `969a8f4` | `RUN-20261227T055919Z-54750140` | R3 | Neon, three passes, last `APPROVE` | `PASS` |
| `REPAIR-E2E-SHARDS` browser suite in isolated shards | `AC-17` | `7947da0` | `RUN-20261227T065138Z-54e47e91` | R3 | Neon `APPROVE` | `PASS` |
| `TASK-128` signed GitHub webhooks | `AC-18` | `42051ba` | `RUN-20261227T072914Z-a4ab4bea` | R3 | Neon source `APPROVE`, tests tightened twice | `PASS` |
| `TASK-124` Integrations and Activity API, dry run | `AC-11` | `cc96d36` | `RUN-20261227T080110Z-b0478fae` | R3 | Neon changes required → delta `APPROVE` | `PASS` |
| `TASK-125` stateless `/mcp` | `AC-11` | `86b1fb7` | `RUN-20261227T080521Z-918ed964` | R3 | Neon changes required → delta `APPROVE` | `PASS` |
| `REPAIR-UI-SCREENS` audit findings on seven screens | `AC-17` | `420f387` | `RUN-20261227T085620Z-ab5e794e` | R2 | fresh Claude contexts, two rounds | `PASS` |
| `TASK-126` `dotteam` CLI and stdio MCP proxy | `AC-11` | `4b3ae03` | `RUN-20261227T095303Z-6bab4c31` | R3 | Neon changes required twice → `APPROVE` | `PASS` |
| `TASK-129` human acceptance of GitHub evidence | `AC-18` | `53f46e9` | `RUN-20261227T100734Z-0bd823cf` | R3 | Neon changes required → delta `APPROVE` | `PASS` |
| `TASK-127` web, CLI and MCP parity, client matrix | `AC-11` | `0737960` | `RUN-20261227T114157Z-0248e285` | R2 | Neon, three rounds, last `APPROVE` | `PASS` |
| `TASK-130` Integrations page | `AC-11` | `5665f66` | `RUN-20261227T115920Z-027fd5c4` | R4 (effective) | fresh Claude Sonnet; `p1` corrections by Neon `APPROVE` | `PASS` |
| `TASK-131` Activity page | `AC-17` | `20c0da3` | `RUN-20261227T130849Z-033e713b` | R2 | fresh Claude Sonnet for the `agy` rounds; Claude corrections by Neon, last open point is one stricter test (below) | `PASS` |
| `TASK-132` security, OpenAPI parity, GitHub isolation | `AC-INT-02` | `9045f53` | `RUN-20261227T132613Z-d3ace2e2` | R3 | Neon, three rounds, last `APPROVE` | `PASS` |
| `TASK-133` exit scenario and gate (this document) | `AC-11` | this commit | `RUN-20261227T134915Z-e7cf22dc` | R3 | Neon changes required three times, all points corrected, last `APPROVE`; visual verdict below | `PASS` |

The `agy` CLI built `REPAIR-UI-DIALOG-CONTROLS`, `REPAIR-UI-SCREENS` and `TASK-130`, and began `TASK-131`.

## Exit scenario (`integrations-loop`)

[`integrations-loop-exit.spec.ts`](../../../apps/web/tests/e2e/integrations-loop-exit.spec.ts) runs one serial story on
a local Worker with synthetic records. The CLI is the real `dotteam` process, the MCP client is the official SDK client,
and GitHub deliveries are signed by the test.

| Step | Observable outcome |
|---|---|
| 1 | The owner creates tokens and a repository mapping in the UI; each secret is shown once; a Director is limited to their scope and Staff get the neutral not-found |
| 2 | The CLI lists, dry-runs without a change, commits, replays one result for one key and exits `4` on a stale version |
| 3 | The MCP client negotiates `2026-07-28` over stdio and `/mcp` and sees 15 tools for the Staff token |
| 4 | A forged signature gets `401`; a signed delivery adds one candidate; a duplicate adds nothing; review without accepted evidence is refused on all four transports |
| 5 | A person accepts the evidence in the UI; tokens are refused with `403` |
| 6 | Activity shows seven events with their real transports (web 3, CLI 2, MCP 1, GitHub 1), limited by project visibility |
| 7 | Token revocation and member suspension deny the next CLI and MCP request; no secret appears in the 33 saved snapshots |

Not covered by this scenario: member removal and token expiry (covered by integration suites), concurrent races (covered
by `cli-mcp-parity-safety`), GitHub `check_run` events (covered by `TASK-128` suites), and other MCP clients.

## Gate checks

Results from `RUN-20261227T134915Z-e7cf22dc`.

| Check | Command | Result |
|---|---|---|
| `integrations-loop-exit-e2e` | `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test integrations-loop-exit` | `7 passed` |
| `e2e-all` | `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/run-shards.mjs` | `PASS`: every listed test ran exactly once and passed |
| `ui-gate-all` | `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` | `PASS` (`0 FAIL`) |
| `integration-all` | `heavy-run --lock dotteam-env -- pnpm test --project integration` | `PASS` (exit `0`) |
| `project-check` | `heavy-run --lock dotteam-env -- project-check --full .` | `PASS` (4/4) |
| `ci-local` | `TMPDIR=$HOME/.cache/ci-local-tmp ci-local` | `PASS` on the last commit before this one, which holds all product code |
| `codemap-check` | `codemap --root . --check` | `PASS` |
| `md-links` | `python3 -B scripts/check-md-links.py` | `PASS` (`0` broken) |
| `ledger-verify` | `delivery-ledger --repo . verify` | `VERIFIED` |

## Screens and visual verdict

The 33 exit-scenario PNGs (eleven views at `390`, `1366` and `1536 px`) are in
[`screens/integrations-loop/`](screens/integrations-loop/), captured on `9045f53` with synthetic data. `ui-gate-all`
checks the saved snapshots of every screen against `design/admin-contract.json`.

| Views | Built by | Reviewer (fresh context) | Result |
|---|---|---|---|
| Integrations as owner, Director, after a revocation, and Staff not found (12 PNGs) | `agy` | Claude Sonnet | `12/12 ACCEPT` |
| Activity as owner and Director, GitHub drawer, drawer without private details, Staff not found (15 PNGs) | `agy`, then Claude | Claude Sonnet, all 15; `AGY gemini-4-neon-high`, 8 of them | `15/15` and `8/8 ACCEPT` |
| Task sheet with GitHub evidence as a candidate and accepted (6 PNGs) | Claude | `AGY gemini-4-neon-high` | `6/6 ACCEPT` |

The visual review of `TASK-131` before its integration asked for one correction, made there: the drawer named a task
record twice.

## Carried items

- **Owner action:** local webhook use needs `GITHUB_WEBHOOK_MASTER_SECRET` (at least 32 characters) in the ignored
  `apps/web/.dev.vars`. The tests bring their own synthetic value.
- A check from an external CI whose `details_url` is not on `github.com` never attaches. This is the accepted URL rule.
- When a project's only leader is the assignee, another leader or the owner must accept the evidence.
- The Worker bundle grew from 662 KB to 816 KB gzip through the MCP packages.
- MCP clients other than the official SDK client are `Not tested`
  ([client matrix](mcp-client-matrix.md)).
- `REPAIR-UI-LOWS`, open when the gate closed, is `PASS` (`RUN-20261227T143844Z-c8c7caa1`): the check-in card kept no typed
  note when the day changed during a save; small layout fixes; one stricter Activity test for a five-digit year.
- Deferred: hosted GitHub deliveries and remote MCP authorization (`TASK-013`, `TASK-014`), exports (Batches 06–07).
