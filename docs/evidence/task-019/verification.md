# TASK-019 verification — workspace monorepo scaffold

Date: 2026-12-19 · Run: `RUN-20261219T164426Z-98769253` · Local only (`DEC-030`)

## Runtime (local `vite preview` on `workerd`, port 4319)

| Request | Status | Content-Type | Cache-Control | Body |
|---|---|---|---|---|
| `GET /api/health` | 200 | `application/json` | `no-store` | `{"ok":true,"service":"dotteam","runtime":"cloudflare-workers"}` |
| `GET /api/x` | 404 | `application/json` | `no-store` | `{"ok":false,"error":"NOT_FOUND"}` |
| `GET /api` | 404 | `application/json` | `no-store` | `{"ok":false,"error":"NOT_FOUND"}` (after R3 fix) |
| `GET /` | 200 | `text/html` | — | `<title>DotTeam</title>` SPA entry |

## Placeholder shell render

| Viewport | Artifact | Result |
|---|---|---|
| 390 × 844 | [`placeholder-390.png`](placeholder-390.png) | White page, `DotTeam` heading, no designed components |
| 1440 × 900 | [`placeholder-1440.png`](placeholder-1440.png) | Same |

Browser checks (`agent-browser`): `document.title` = `DotTeam`, `h1` = `DotTeam`,
`main` background `rgb(255, 255, 255)`, console messages `[]`, page errors `[]`.

Review fix (R3 finding 3): `run_worker_first` now also lists the bare `/api`
path, and an integration test asserts `GET /api` returns the JSON `404`.

## Gates

The `delivery-ledger` run records the executed results of
`heavy-run --lock dotteam-env -- project-check --full .` (typecheck, lint,
`unit` + `integration` tests, build), `pnpm test --project integration`, and
`codemap --root . --check`.
