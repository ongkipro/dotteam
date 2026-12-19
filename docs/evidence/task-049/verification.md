# TASK-049 verification: ported UI primitives, DataState and UI-gate harness

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-049`,
based on `main` `38f9e30`. `p1` records the ledger checks during integration.

## Rendered evidence (`vite preview`, system Chrome, `e2e:ui-gate-root`)

| Width | `/` | Undeclared path (root `notFoundComponent`) |
|---|---|---|
| 390 × 844 | [`root-390.png`](root-390.png) | [`not-found-390.png`](not-found-390.png) |
| 1366 × 768 | [`root-1366.png`](root-1366.png) | [`not-found-1366.png`](not-found-1366.png) |
| 1536 × 864 | [`root-1536.png`](root-1536.png) | [`not-found-1536.png`](not-found-1536.png) |

`/` shows a white canvas with the centered `dotteam.` wordmark. The Sonner
live region is mounted from `__root.tsx` with no toast list, and the page
records a cumulative layout shift of `0`, no horizontal or vertical overflow,
and no console errors, warnings or failed requests. The undeclared path shows
the `DataState` `not-available` line "This page is not available." on white.

## UI gate (`gate:ui-gate-root`)

`node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/ui-gate-root`
exits `0`. All six snapshots (`root` and `not-found` at 390, 1366 and 1536 px)
pass these checks: the `ui-audit check --surface admin --contract
design/admin-contract.json` floor gates, the `volum-default` geometry contract
(root font, text floor, radius, shadow, gradient, icon tile, accent surfaces),
and the A1a light-canvas check under the light and the dark color scheme.

The spec copies each breach fixture into a temporary directory and gates it at
1366 px. `ui-gate.mjs` exits `1` with exactly these failed checks:

| Fixture | Failed checks |
|---|---|
| `ui-gate-gradient.html` | `gradient` |
| `ui-gate-radius.html` | `radius` (12 px) |
| `ui-gate-tiny-text.html` | `tiny-text`, `text-floor` (11 px) |
| `ui-gate-icon-tile.html` | `icon-tile` |
| `ui-gate-dark.html` | `light-canvas` (dark color-scheme variant; `ui-audit` alone passes it) |
| `ui-gate-scrim-opaque.html` | `light-canvas` (opaque `dialog-overlay`) |
| `ui-gate-scrim-unslotted.html` | `light-canvas` (the 50 % scrim color on an element that is not a modal overlay) |

The gate exits `0` on `ui-gate-scrim.html` (an open dialog over the compiled
`bg-foreground/50` `dialog-overlay` scrim, alpha 0.50 below the 0.75 limit)
and on `ui-gate-offscreen.html` (a dark box entirely outside the viewport;
only the in-viewport part of a box counts toward the 10 % share). It exits `2`
on a snapshot narrower than 320 px.

`DataState` `loading` is server-rendered through Vite with the app aliases and
checked in Chrome: the container carries `aria-busy="true"` and no role, and
the `role="status"` `aria-live="polite"` text "Loading…" sits on a non-busy
child, so the busy state does not hold back its announcement.

Mutation probes (hash-checked `cp -p` backup and restore) each make the named
test fail: the status role back on the busy container; the scrim exemption
removed; the 320 px floor removed; the full box area instead of its
in-viewport part.

## Static checks

- `(cd apps/web && shadcn info --json) | jq -e '.config.base == "radix"'` prints `true`.
- `rg -n 'dark:|next-themes|@base-ui' apps/web/src/components/ui` finds no match.
- `design/admin-contract.json` is byte-identical (`cmp`) to the `admin-dashboard` `volum-default.json`.
- The MIT notice in `apps/web/THIRD-PARTY-NOTICES.md` is identical (`diff`) to the `volum-admin` upstream notice.
- After the build and the e2e run, `src/app/routeTree.gen.ts` is byte-identical to its state before the run.
