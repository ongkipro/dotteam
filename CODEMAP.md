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
- [Task statuses, blockers, milestones, and progress math](docs/spec/02-feature-specification.md): canonical 6 task statuses + orthogonal `Blocked` flag, mandatory `In review` evidence gate, deterministic WIB project health + 7-day override (`DEC-022`), weighted milestone formula, handovers, standalone multi-division pinned workflows (`nullable project_id`, optional `nullable doc_id`) & two-track triage (`DEC-023`, `DEC-028`), `IDR`-primary finance, *termin* anti-over-allocation, 3 separated financial bases & role isolation (`DEC-021`, `DEC-025`), and non-overlapping asset custody, `H-30`/`H-7` WIB renewals (zero auto-pay, `vault_pointer_only`), & idempotent procurement (`DEC-026`).
- [Color tokens, contrast matrix, and responsive shell rules](docs/spec/03-design-system.md): A1a 33-token palette, 84 solid-color contrast pairs, 10 module accents, shell guardrails (`DEC-009`), and selective `volum-admin` `base: "radix"` / `volum-default.json` geometry standards (`DEC-029`).
- [Verify color token contrast automatically](design/refs/contrast-check.py): AST validator checking all 33 tokens, 84 contrast pairs, and 34 negative self-test cases.
- [Screen contracts, navigation IA, and flow maps](docs/spec/04-screen-inventory.md): `UI-01`..`UI-10` composition, single internal sidebar IA, and synchronization flowcharts.
- [No-login Client Project Journey and snapshot rules](docs/spec/05-client-journey.md): pure-white `Attio Changelog` + `Dub Changelog` Editorial Milestone & Release Log (`DEC-024`), air-gapped allowlist DTO serialization, 7-day WIB `Awaiting update` freshness, `Retainer` KPI vs `Finite` weighted progress, Wave 1 read-only + `Print PDF` + manual external approval, immutable `PublicSnapshot` (`requiresOwnerApproval`), and independent `ShareLink` revocation with `30`-day default (`90`-day max) post-archive `Final Handover` expiry (`AC-CJ-01`..`10`).
- [Logical data model, D1 batch atomicity, and D1-R2 consistency](docs/spec/06-architecture-data.md): core ERD, `last_mutation_id` guarded D1 batches, 2-phase R2 uploads, and outbox/inbox consistency.
- [API, CLI, and MCP shared contract](docs/spec/07-api-cli-mcp.md): `/api/v1` parity, `expectedVersion` concurrency, `24`-hour caller idempotency window, side-effect-free CLI `--dry-run`, next-request D1 revocation, proposal-only AI/MCP + 100% deterministic fallback, signed `HMAC-SHA256` GitHub evidence-only webhooks, and MCP transports (`AC-INT-01`..`12`, `DEC-027`).
- [RBAC, invite-only auth, offboarding, and security gates](docs/spec/08-security-quality.md): next-request D1 revocation, `/api/auth/*` HTTP handler enforcement, `parseRupiah()` & SQLite ISO-8601 `strftime` (`DEC-029`), upload validation, privacy headers, threat controls, tiered `permanent_append_only` + `24h`/`30d`/`12w` post-retention purge schedule (`DEC-027`), and local-first vs deferred hosted gates (`DEC-030`).
- [Cloudflare Workers, D1, R2, and recovery boundaries](docs/spec/10-cloudflare-platform.md): local `workerd` D1/R2 development (`Batch 00a`–`08`) vs deferred Final Deployment Phase (`--location apac`, hosted `observability`, `TASK-013`–`015` per `DEC-030`), `run_worker_first` routing, Better Auth `/api/auth/*` + SQLite ISO-8601 `strftime` (`DEC-029`), and isolated restore rehearsal.
- [Acceptance scenarios and synthetic fixture](docs/spec/12-acceptance-and-traceability.md): `AC-01`..`AC-20` and deterministic synthetic numbers (`50%` v1, `40%` v2, `IDR 5,000,000` net cash).
- [Executable task queue and run protocol](TASKS.md): sole open work queue (`TASK-*`) and `delivery-ledger` run commands.
- [Current workflow state and blockers](STATUS.md): single workflow-state authority (`READY` / `IMPLEMENTING` / `BLOCKED`) and active review metadata.
- [Architectural and product decisions](DECISIONS.md): single decision index (`DEC-001`..`DEC-030`; future `ADR-NNNN` files under `docs/adr/`).

## System and development

- [AGENTS.md](AGENTS.md): repository-specific operating rules, skill routing, pre-dev verification commands, planned `apps/web/` monorepo layout (`DEC-010`), `DEC-029` local foundation guardrails, `DEC-030` local-first delivery policy, test strategy, and definition of done.
- [ARCHITECTURE.md](ARCHITECTURE.md): as-built system description, pre-development `DEC-001`..`DEC-030` baseline, boundaries, and threat register; describes only what exists on disk today.
- [PRD.md](PRD.md): root index pointing to canonical `docs/PRD.md`; never duplicates requirements.
- [TASKS.md](TASKS.md): sole open execution queue for Batch 00 and beyond, with `DEC-031` standing acceptance and the Batch 00a parallel wave plan; finished contracts archive to `docs/archive/`.
- [STATUS.md](STATUS.md): authoritative workflow state, blockers, and verification evidence (kept under 12 KB).
- [DECISIONS.md](DECISIONS.md): canonical decision register (`DEC-001`..`DEC-032`) opening with a one-line index; `DEC-031` autonomous local execution protocol with the two-lane `~/dotfiles` + Dotflow decision rule, `DEC-032` Batch 00a–08 technical defaults; `ADR-0001` reserved for `TASK-012`.
- [RELEASE.md](RELEASE.md): release boundary, risk tier, and rollback contract reserved for hosted releases.
- [OBSERVABILITY.md](OBSERVABILITY.md): post-deploy HTTP probe contract and incident runbook.
- [BUILD-LOG.md](BUILD-LOG.md): durable chronological record of completed work and verification outcomes.
- [README.md](README.md): repository overview, `DEC-001`..`DEC-030` pre-development baseline, quick links, and verification quickstart.
- [docs/spec/01-product-benchmark.md](docs/spec/01-product-benchmark.md): approved 21-product benchmark matrix and synthesis rules.
- [docs/spec/09-delivery-roadmap.md](docs/spec/09-delivery-roadmap.md): local `Batch 00a`–`08` vs deferred Final Deployment Phase (`DEC-030`), first vertical slice, and open-decision ownership.
- [docs/spec/11-apple-design-review.md](docs/spec/11-apple-design-review.md): Apple HIG craft and accessibility review lens (non-native web adaptation).
- [docs/archive](docs/archive): immutable finished task contracts (`TASKS-YYYY-MM-DD.md`, with a `-b` suffix when one date needs a second file) moved out of `TASKS.md` without renumbering, plus retired ledger-only records such as `TASK-BOOTSTRAP`.
- [docs/research](docs/research): dated PRD, UI/UX flow audit, and review records.

Planned documentation directories (`docs/evidence/` for executed visual/runtime verification in `TASK-019` and `docs/adr/` for `ADR-0001` in `TASK-012`) are created only when their first real artifact lands.

## Entry points

No runtime or UI entry points exist on disk yet; `apps/web/` (Cloudflare Worker + React/Vite shell) and `packages/shared/` land in `TASK-019` (`DEC-010`).

## Features and modules

- [design](design): visual reference library (candidate benchmark references plus recorded A1a owner approval) and contrast verification tooling.
- [design/refs/README.md](design/refs/README.md): index of candidate official benchmark references, A1a baseline, four consolidated Wave 1 internal UI benchmarks (`DEC-019`), Batch 04 Client Journey `Attio Changelog` + `Dub Changelog` benchmark (`DEC-024`), three Batch 06 Cluster E benchmarks including standalone multi-division `FR-08` workflow (`DEC-023`, `DEC-028`), Batch 07 Operational Finance `Mercury Accounting` + `Ramp Budget` 2-tab benchmark (`DEC-025`), Batch 07 Cluster D Assets/Subscriptions/Procurement `Attio`/`Twenty`+`shadcn` + `Snipe-IT` functional workflows (`DEC-026`), and Cluster F Integrations/AI/Audit `Vercel Activity Log` + `GitHub Status Checks` (`DEC-027`; all visual benchmark slots resolved).
- [design/refs/a1a-review.md](design/refs/a1a-review.md): recorded owner A1a approval (`#4F46E5` primary indigo, `en` UI with `id-ID` readiness, 3-tier shell).
- [design/refs/visual-quality.md](design/refs/visual-quality.md): anti-slop visual guardrails, `volum-default.json` + `admin-geometry.mjs` (`390/1366/1536`) / `base: "radix"` / zero-`Sparkles` rules (`DEC-029`), and layout density standards.
- [design/refs/modules](design/refs/modules): 16 SVG-free module reference notes (`01-overview.md`..`16-administration.md`) aligned with `DEC-001`..`DEC-028`.

## Data

No database schema, migrations, or local bindings exist on disk yet (`apps/web/wrangler.jsonc` lands in `TASK-019`; `apps/web/src/db/` and `apps/web/drizzle/` land in `TASK-005`).

## Configuration and build

- [scripts](scripts): repository helper scripts (no secrets or production credentials).
- [scripts/check-md-links.py](scripts/check-md-links.py): deterministic checker validating relative Markdown links, `#heading` anchors, code-fence exclusion, repo-root confinement, and invisible-character/conflict-marker hygiene.

Workspace manifests (`package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`) and encapsulated web/Worker configs inside `apps/web/` (`wrangler.jsonc`, `worker-configuration.d.ts`, `vite.config.ts`, `vitest.config.ts`, `eslint.config.js`, `tsconfig*.json`, `index.html`) land in `TASK-019` (`DEC-010`, `DEC-011`).

## Tests

Pre-development deterministic self-tests run via `python3 -B design/refs/contrast-check.py --self-test` and `python3 -B -O scripts/check-md-links.py --self-test`. Application Vitest suites (`apps/web/tests/unit` and `apps/web/tests/integration`) land in `TASK-019`.
