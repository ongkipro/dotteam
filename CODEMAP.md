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
apps/*
apps/web/*
packages/*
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
| `*` | 2 |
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
- [Architectural and product decisions](DECISIONS.md): single decision index (`DEC-001`..`DEC-011`; future `ADR-NNNN` files under `docs/adr/`).

## System and development

- [AGENTS.md](AGENTS.md): repository-specific operating rules, skill routing, pre-dev verification commands, planned `apps/web/` monorepo layout (`DEC-010`), test strategy, and definition of done.
- [ARCHITECTURE.md](ARCHITECTURE.md): as-built system description, boundaries, and threat register; describes only what exists on disk today.
- [PRD.md](PRD.md): root index pointing to canonical `docs/PRD.md`; never duplicates requirements.
- [TASKS.md](TASKS.md): sole open execution queue for Batch 00 and beyond; finished contracts archive to `docs/archive/`.
- [STATUS.md](STATUS.md): authoritative workflow state, blockers, and verification evidence (kept under 12 KB).
- [DECISIONS.md](DECISIONS.md): canonical decision register (`DEC-001`..`DEC-011`); `ADR-0001` reserved for `TASK-012`.
- [RELEASE.md](RELEASE.md): release boundary, risk tier, and rollback contract reserved for hosted releases.
- [OBSERVABILITY.md](OBSERVABILITY.md): post-deploy HTTP probe contract and incident runbook.
- [BUILD-LOG.md](BUILD-LOG.md): durable chronological record of completed work and verification outcomes.
- [README.md](README.md): repository overview, quick links, and pre-development verification quickstart.
- [docs/spec/01-product-benchmark.md](docs/spec/01-product-benchmark.md): approved 21-product benchmark matrix and synthesis rules.
- [docs/spec/09-delivery-roadmap.md](docs/spec/09-delivery-roadmap.md): Batches 00–09 boundaries, first vertical slice, and open-decision ownership.
- [docs/spec/11-apple-design-review.md](docs/spec/11-apple-design-review.md): Apple HIG craft and accessibility review lens (non-native web adaptation).
- [docs/archive](docs/archive): immutable finished task contracts (`TASKS-YYYY-MM-DD.md`) moved out of `TASKS.md` without renumbering.
- [docs/research](docs/research): dated PRD, UI/UX flow audit, and review records.

Planned documentation directories (`docs/evidence/` for executed visual/runtime verification in `TASK-011`/`TASK-019` and `docs/adr/` for `ADR-0001` in `TASK-012`) are created only when their first real artifact lands.

## Entry points

No runtime or UI entry points exist on disk yet; `apps/web/` (Cloudflare Worker + React/Vite shell) and `packages/shared/` land in `TASK-019` (`DEC-010`).

## Features and modules

- [design](design): visual reference library (candidate benchmark references plus recorded A1a owner approval) and contrast verification tooling.
- [design/refs/README.md](design/refs/README.md): index of candidate official benchmark references and A1a/A1b review rules.
- [design/refs/a1a-review.md](design/refs/a1a-review.md): recorded owner A1a approval (`#4F46E5` primary indigo, `en` UI with `id-ID` readiness, 3-tier shell).
- [design/refs/visual-quality.md](design/refs/visual-quality.md): anti-slop visual guardrails and layout density standards for review prototypes.
- [design/refs/modules](design/refs/modules): 16 SVG-free module reference notes (`01-overview.md`..`16-administration.md`).

## Data

No database schema, migrations, or local bindings exist on disk yet (`apps/web/wrangler.jsonc` lands in `TASK-019`; `apps/web/src/db/` and `apps/web/drizzle/` land in `TASK-005`).

## Configuration and build

- [scripts](scripts): repository helper scripts (no secrets or production credentials).
- [scripts/check-md-links.py](scripts/check-md-links.py): deterministic checker validating relative Markdown links, `#heading` anchors, code-fence exclusion, repo-root confinement, and invisible-character/conflict-marker hygiene.

Workspace manifests (`package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`) and encapsulated web/Worker configs inside `apps/web/` (`wrangler.jsonc`, `worker-configuration.d.ts`, `vite.config.ts`, `vitest.config.ts`, `eslint.config.js`, `tsconfig*.json`, `index.html`) land in `TASK-019` (`DEC-010`, `DEC-011`).

## Tests

Pre-development deterministic self-tests run via `python3 -B design/refs/contrast-check.py --self-test` and `python3 -B -O scripts/check-md-links.py --self-test`. Application Vitest suites (`apps/web/tests/unit` and `apps/web/tests/integration`) land in `TASK-019`.
