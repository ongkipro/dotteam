# Code Map — dotteam

The table of contents of this repository: where each part of the system,
contract, specification, runtime entry point, and test suite lives, and the rule
that holds there. Development records (`TASKS.md`, `STATUS.md`, `DECISIONS.md`,
`.delivery/`) keep their own files, indexed by `AGENTS.md`; this map links them,
never copies them.

- **Find before scanning:** `codemap --find <terms>` (from anywhere in the
  repository) ranks the entries below; open the named path instead of searching
  the tree.
- **Keep it current:** after a task, `codemap --changed <base>` lists the
  entries whose paths changed (re-read their notes) and changed paths no entry
  covers (add one). `codemap --check` fails on an unlinked member, a broken
  link, or an entry without a note. Run `codemap --root .` to refresh the
  inventory table below.
- **Entry shape:** a list item whose link points to a tracked path, then a colon
  and what it owns and the rule that holds there. Describe only what exists
  today.

<!-- codemap:coverage
*
src/*
worker/*
packages/*
tests/*
scripts/*
design/refs/*
!**/.*
!**/*.md
!**/*.lock
!**/pnpm-lock.yaml
!**/package-lock.json
!docs/evidence/**
!docs/archive/**
!docs/research/**
-->

<!-- codemap:inventory:start (rendered by codemap; do not edit) -->

| Coverage pattern | Members |
|---|---|
| `*` | 18 |
| `src/*` | 1 |
| `worker/*` | 1 |
| `packages/*` | 1 |
| `tests/*` | 2 |
| `scripts/*` | 1 |
| `design/refs/*` | 1 |

<!-- codemap:inventory:end -->

## Quick find

One line per question an engineer or agent asks most, pointing at its owner.

- [Product requirements and domain scope](docs/PRD.md): canonical PRD v1.2 (`FR-01`..`FR-16`); never create a second PRD (`DEC-001`).
- [Task statuses, blockers, milestones, and progress math](docs/spec/02-feature-specification.md): canonical 6 task statuses + orthogonal `Blocked` flag, weighted milestone formula, handovers, finance, and asset rules.
- [Color tokens, contrast matrix, and responsive shell rules](docs/spec/03-design-system.md): A1a 33-token palette, 84 solid-color contrast pairs, 10 module accents, and shell guardrails (`DEC-009`).
- [Verify color token contrast automatically](design/refs/contrast-check.py): AST validator checking all 33 tokens, 84 contrast pairs, and 34 negative self-test cases.
- [Screen contracts, navigation IA, and flow maps](docs/spec/04-screen-inventory.md): `UI-01`..`UI-10` composition, single internal sidebar IA, and synchronization flowcharts.
- [No-login Client Project Journey and snapshot rules](docs/spec/05-client-journey.md): air-gapped allowlist DTO serialization, immutable `PublicSnapshot`, and independent `ShareLink` revocation (`AC-CJ-01`..`10`).
- [Logical data model, D1 batch atomicity, and D1-R2 consistency](docs/spec/06-architecture-data.md): core ERD, `last_mutation_id` guarded D1 batches, 2-phase R2 uploads, and outbox/inbox consistency.
- [API, CLI, and MCP shared contract](docs/spec/07-api-cli-mcp.md): `/api/v1` parity, `expectedVersion` concurrency, caller idempotency keys, CLI verbs, and MCP transports (`AC-INT-01`..`12`).
- [RBAC, invite-only auth, offboarding, and security gates](docs/spec/08-security-quality.md): next-request D1 revocation, upload validation, privacy headers, and threat controls.
- [Cloudflare Workers, D1, R2, and recovery boundaries](docs/spec/10-cloudflare-platform.md): Workers runtime limits, `run_worker_first` routing, Better Auth on D1, and isolated restore rehearsal.
- [Acceptance scenarios and synthetic fixture](docs/spec/12-acceptance-and-traceability.md): `AC-01`..`AC-20` and deterministic synthetic numbers (`50%` v1, `40%` v2, `IDR 5,000,000` net cash).
- [Executable task queue and run protocol](TASKS.md): sole open work queue (`TASK-*`) and `delivery-ledger` run commands.
- [Current workflow state and blockers](STATUS.md): single workflow-state authority (`READY` / `IMPLEMENTING` / `BLOCKED`) and active review metadata.
- [Architectural and product decisions](DECISIONS.md): single decision index (`DEC-001`..`DEC-009`; future `ADR-NNNN` files under `docs/adr/`).

## System and development

- [AGENTS.md](AGENTS.md): repository-specific operating rules, skill routing, real `pnpm` commands, test strategy, and definition of done.
- [ARCHITECTURE.md](ARCHITECTURE.md): as-built system description, boundaries, and threat register; describes only what exists in code today.
- [PRD.md](PRD.md): root index pointing to canonical `docs/PRD.md`; never duplicates requirements.
- [TASKS.md](TASKS.md): sole open execution queue for Batch 00 and beyond; finished contracts archive to `docs/archive/`.
- [STATUS.md](STATUS.md): authoritative workflow state, blockers, and verification evidence (kept under 12 KB).
- [DECISIONS.md](DECISIONS.md): canonical decision register (`DEC-001`..`DEC-009`); `ADR-0001` reserved for `TASK-012`.
- [RELEASE.md](RELEASE.md): release boundary, risk tier, and rollback contract reserved for hosted releases.
- [OBSERVABILITY.md](OBSERVABILITY.md): post-deploy HTTP probe contract and incident runbook.
- [BUILD-LOG.md](BUILD-LOG.md): durable chronological record of completed work and verification outcomes.
- [README.md](README.md): repository overview, quick links, and local scaffold quickstart.
- [docs/spec/01-product-benchmark.md](docs/spec/01-product-benchmark.md): approved 21-product benchmark matrix and synthesis rules.
- [docs/spec/09-delivery-roadmap.md](docs/spec/09-delivery-roadmap.md): Batches 00–09 boundaries, first vertical slice, and open-decision ownership.
- [docs/spec/11-apple-design-review.md](docs/spec/11-apple-design-review.md): Apple HIG craft and accessibility review lens (non-native web adaptation).

## Entry points

- [worker](worker): Cloudflare Worker backend directory; Hono entry point only until routing/auth/domain tasks land.
- [worker/index.ts](worker/index.ts): Hono Worker default export (`ExportedHandler<Env>`) serving `GET /api/health` (`Cache-Control: no-store`), JSON `404` on unknown `/api/*`, and `ASSETS` fallback.
- [index.html](index.html): HTML shell entry point for the Vite React client application.
- [src](src): frontend source root; only `src/app` has code today, while `src/components`, `src/db`, and `src/lib` are reserved skeletons.
- [src/app](src/app): Vite React application root (`main.tsx`, `App.tsx`); currently renders only the minimal white `DotTeam` placeholder shell (`TASK-001`).

## Features and modules

- [packages](packages): pnpm workspace packages shared across Web, CLI, and MCP (`DEC-007`).
- [packages/shared](packages/shared): `@dotteam/shared` workspace package exporting unbuilt TypeScript source (`src/index.ts`) for product constants and `/api/health` contract.
- [packages/cli](packages/cli): reserved skeleton for the `dotteam` terminal client and local stdio MCP bridge (Batch 05).
- [src/components](src/components): reserved skeleton for shared UI components (`src/components/ui`, populated from Batch 01).
- [src/lib](src/lib): reserved skeleton for pure domain and application services (`TASK-003` onward).
- [design](design): visual reference library (candidate benchmark references plus recorded A1a owner approval) and contrast verification tooling.
- [design/refs/README.md](design/refs/README.md): index of candidate official benchmark references and A1a/A1b review rules.
- [design/refs/a1a-review.md](design/refs/a1a-review.md): recorded owner A1a approval (`#4F46E5` primary indigo, `en` UI with `id-ID` readiness, 3-tier shell).
- [design/refs/visual-quality.md](design/refs/visual-quality.md): anti-slop visual guardrails and layout density standards for review prototypes.
- [design/refs/modules](design/refs/modules): 16 SVG-free module reference notes (`01-overview.md`..`16-administration.md`).
- [public](public): reserved skeleton for static public assets and PWA manifest (`TASK-004` / Batch 01).

## Data

- [src/db](src/db): reserved skeleton for Drizzle D1 schema and query adapters (`TASK-005` onward).
- [drizzle](drizzle): reserved skeleton (`drizzle/meta/`) for generated SQLite/D1 migrations (single migration source starting in `TASK-005`).

## Configuration and build

- [package.json](package.json): root workspace manifest pinning Node `>=24.0.0`, `pnpm@12.21.0`, React 19, Hono 5, Vite 8, Wrangler 4, TypeScript 6.0, ESLint 10, and Vitest 5 (`DEC-008`).
- [pnpm-workspace.yaml](pnpm-workspace.yaml): pnpm workspace declaration (`packages/*`) and explicit `allowBuilds: false` policy for `esbuild` and `workerd`.
- [wrangler.jsonc](wrangler.jsonc): Protected Cloudflare Worker config (`compatibility_date: 2026-12-01`, `nodejs_compat`, `ASSETS`, synthetic local `DB` D1 and `FILES` R2 bindings; no `account_id`, routes, or secrets).
- [worker-configuration.d.ts](worker-configuration.d.ts): generated Worker runtime and `Env` types produced by `pnpm run cf-typegen` (`wrangler types --strict-vars=false`); never edit by hand.
- [vite.config.ts](vite.config.ts): Vite build and dev config pairing `@vitejs/plugin-react` with `@cloudflare/vite-plugin` (`wrangler.jsonc` mode).
- [vitest.config.ts](vitest.config.ts): multi-project Vitest config defining `unit` (Node) and `integration` (`@cloudflare/vitest-plugin` `workerd` pool with self-contained test bindings, zero `.dev.vars` dependency).
- [eslint.config.js](eslint.config.js): ESLint 10 flat config (`eslint/config` `defineConfig`) with `@eslint/js` and `typescript-eslint` recommended rules.
- [tsconfig.json](tsconfig.json): shared strict TypeScript base compiler options (`ES2023`, `Bundler` resolution, `noEmit`, `noUncheckedIndexedAccess`).
- [tsconfig.app.json](tsconfig.app.json): browser DOM + React JSX TypeScript config for `src/app` and `@dotteam/shared`.
- [tsconfig.worker.json](tsconfig.worker.json): Cloudflare Workers runtime TypeScript config for `worker/`, `@dotteam/shared`, and `worker-configuration.d.ts`.
- [tsconfig.node.json](tsconfig.node.json): Node TypeScript config for root Vite/Vitest configs and `tests/unit`.
- [scripts](scripts): repository helper scripts (no secrets or production credentials).
- [scripts/check-md-links.py](scripts/check-md-links.py): deterministic checker validating all relative Markdown links across the repository.

## Tests

- [tests](tests): multi-layer test suite following `docs/spec/08` and `AGENTS.md` §Test strategy.
- [tests/unit](tests/unit): pure Node Vitest suite (`pnpm test --project unit`); currently verifies `@dotteam/shared` health contract (`health.test.ts`).
- [tests/integration](tests/integration): `workerd` Vitest integration suite (`pnpm test --project integration`) with its own `tsconfig.json`; currently verifies `/api/health`, `/api/*` 404 JSON, local D1/R2 bindings, and config-defined `APP_ENV === "test"`.
- [tests/e2e](tests/e2e): reserved skeleton for browser Playwright end-to-end journey tests (`docs/spec/12`).
- [tests/helpers](tests/helpers): reserved skeleton for shared synthetic test fixtures (`TASK-003` onward).
