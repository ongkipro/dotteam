# TASK-001 Verification Evidence — Toolchain and Workspace Scaffold

- **Task:** `TASK-001` (`AC-19`; constraints `DEC-003`, `DEC-007`, `DEC-008`)
- **Date:** 2026-12-17
- **Baseline commit:** `78690d5` (`main`)
- **Worktree:** `~/Projects/.worktrees/dotteam/task-001`

## Pinned Toolchain Versions

| Component | Version / Constraint |
|---|---|
| Node.js | `>=24.0.0` (`engines`, verified on `v24.22.3`) |
| pnpm | `pnpm@12.21.0` (`packageManager`, `engines >=12.0.0`) |
| TypeScript | `6.0.3` (`<6.1.0` required by `typescript-eslint@8.76.0`) |
| Vite | `8.4.4` + `@vitejs/plugin-react@5.2.0` |
| Cloudflare Vite plugin | `@cloudflare/vite-plugin@1.72.2` (`wrangler.jsonc` mode) |
| Wrangler | `4.173.1` (`compatibility_date: "2026-12-01"`, `nodejs_compat`) |
| Hono / React | `hono@5.0.3`, `react@19.3.1`, `react-dom@19.3.1` |
| Vitest / Workers pool | `vitest@5.1.2` + `@cloudflare/vitest-plugin@1.11.3` (upstream rename of deprecated `@cloudflare/vitest-pool-workers`) |
| ESLint | `eslint@10.17.0`, `@eslint/js@10.0.1`, `typescript-eslint@8.76.0` |

## Static, Test, and Build Verification

- `pnpm install --frozen-lockfile`: exit `0` (lockfile passes pnpm supply-chain policies; zero mutations).
- `pnpm run cf-typegen`: generated `worker-configuration.d.ts` from `wrangler.jsonc` (`--strict-vars=false`, yielding `DB: D1Database`, `FILES: R2Bucket`, `ASSETS: Fetcher`, `APP_ENV: string`).
- `pnpm test --project unit`: passed (`tests/unit/health.test.ts`, Node Vitest, exercising unbuilt TypeScript exports from `@dotteam/shared`).
- `pnpm test --project integration`: passed (`tests/integration/health.test.ts`, `workerd` runtime via `@cloudflare/vitest-plugin`, asserting `GET /api/health` 200 JSON + `Cache-Control: no-store`, unknown `/api/*` 404 JSON, local D1 query `SELECT 1`, local R2 `put`/`get`, and config-defined `APP_ENV === "test"` without `.dev.vars`).
- `heavy-run --lock dotteam-env -- project-check --full .`: `project-check: VERIFIED (4/4 checks passed)` (`typecheck`, `lint`, `test`, `build`).

## Local Runtime & Browser Proof

Server command: `pnpm exec vite --host 127.0.0.1 --port 4187 --strictPort` (loopback only; synthetic local bindings; cleanly terminated after capture).

- `GET http://127.0.0.1:4187/api/health`:
  - Status: `HTTP/1.1 200 OK`
  - Headers: `content-type: application/json`, `cache-control: no-store`
  - Body: `{"ok":true,"service":"dotteam","runtime":"cloudflare-workers"}`

| Viewport | Screenshot | Background | Heading / Elements in `<main>` | Horizontal Overflow | Console / Page Errors |
|---|---|---|---|---|---|
| `390x844` (narrow) | [placeholder-390.png](placeholder-390.png) | `rgb(255, 255, 255)` | `DotTeam` (`["H1"]` only; no designed components) | `false` (`390 <= 390`) | `0` errors |
| `1440x900` (wide) | [placeholder-1440.png](placeholder-1440.png) | `rgb(255, 255, 255)` | `DotTeam` (`["H1"]` only; no designed components) | `false` (`1440 <= 1440`) | `0` errors |

## Non-Scope / Unverified Boundaries

- Auth, database migrations/schema, designed product UI, GitHub Actions CI (`TASK-002`), and staging/production deployment (`TASK-013`+) are out of scope for `TASK-001`.
- `AC-19` remains `Proposed` overall until remaining Batch 00a/00b spike tasks complete.
