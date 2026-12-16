# Architecture — dotteam

Updated: 2026-12-17
Expected stack: React + Vite UI, Hono on Cloudflare Workers, D1 + Drizzle, private R2 (DEC-003, Proposed; local toolchain pinned in DEC-008, Accepted)

This file records the system **as built**. The proposed design lives in
[`docs/spec/06-architecture-data.md`](docs/spec/06-architecture-data.md) and
[`docs/spec/10-cloudflare-platform.md`](docs/spec/10-cloudflare-platform.md).
When the code and those documents differ, this file describes the code and the
spec is reconciled or superseded through `DECISIONS.md`.

## Selected capabilities

| Capability | Decision | Proven operational |
|---|---|---|
| Hosting | Cloudflare only (DEC-002, Accepted) | No |
| Database | D1 + Drizzle (DEC-003, Proposed) | No |
| Authentication | Invite-only Better Auth on D1 (DEC-004, Proposed) | No |
| File storage | Private R2 (DEC-003, Proposed) | No |
| Deployment target | Cloudflare Workers via Wrangler (DEC-003, Proposed) | No |

## Current system

Local foundation scaffold only (`TASK-001`, verified in [docs/evidence/task-001/verification.md](docs/evidence/task-001/verification.md)):

- **Worker (`worker/index.ts`)**: Hono application exported as `ExportedHandler<Env>` serving `GET /api/health` (`200` JSON + `Cache-Control: no-store`), `404` JSON on unknown `/api/*` paths, and `ASSETS.fetch` fallback for non-API requests.
- **Client shell (`index.html`, `src/app/`)**: minimal white React 19 + Vite 8 placeholder shell displaying the product name (`DotTeam`) only, verified at `390x844` and `1440x900` without overflow or console errors.
- **Shared workspace (`packages/shared/`)**: `@dotteam/shared` exporting unbuilt TypeScript constants and the `/api/health` contract.
- **Local bindings & test harness (`wrangler.jsonc`, `vitest.config.ts`)**: synthetic local `DB` (D1, `migrations_dir: "drizzle"`), `FILES` (R2), and `ASSETS` bindings (`nodejs_compat`, `compatibility_date: "2026-12-01"`, no `account_id`, routes, or secrets), exercised by Vitest projects `unit` (Node) and `integration` (`@cloudflare/vitest-plugin` `workerd` runtime with config-defined `APP_ENV: "test"`).

No product features, authentication, database tables/migrations, R2 upload flows, CLI/MCP adapters, CI workflows, or hosted Cloudflare deployments exist yet (`src/db/`, `src/lib/`, `src/components/ui/`, `packages/cli/`, `drizzle/`, `public/`, `.github/workflows/` remain reserved skeletons).

## Boundaries

Planned trust boundaries, to be recorded here as each one is implemented:

1. Browser (internal workspace) → Worker API: authenticated session, D1 membership check per request.
2. CLI and MCP clients → Worker API: scoped credentials, same domain services.
3. Anonymous client link holder → publication service: allowlisted snapshot only.
4. Worker → D1 and R2: bindings per environment; no public bucket.
5. GitHub → webhook endpoint: signature-verified provider events.

## Threats and controls

Not applicable yet: no component handles authentication, data, uploads,
webhooks or share links. The planned controls are specified in
[`docs/spec/08-security-quality.md`](docs/spec/08-security-quality.md); add a
row here in the same change that implements each boundary (first expected in
TASK-004, TASK-006, TASK-007 and TASK-009).

| Boundary or component | Threat (STRIDE category) | Response: mitigate / eliminate / transfer / accept | Enforced in, tested by |
|---|---|---|---|
| — | — | — | — |

## Data

No schema, migrations or hosted store exist yet; local synthetic `DB` (D1) and
`FILES` (R2) bindings exist in `wrangler.jsonc` for local runtime tests only.
Planned invariants (scoped constraints, integer minor-unit money, versioned
mutations, append-only audit and publications) are in `docs/spec/06` §Logical
data model.

## Decisions

Accepted constraints are indexed in `DECISIONS.md`. ADRs will live in `docs/adr/`;
`ADR-0001` is reserved for the Batch 00a runtime result (`TASK-012`), and no ADR
file exists yet.

## Verification

`heavy-run --lock dotteam-env -- project-check --full .` (`VERIFIED` on `TASK-001`: `typecheck`, `lint`, `test` across `unit` and `integration`, and `build`), `codemap --root . --check`, and `python3 scripts/check-md-links.py`.
