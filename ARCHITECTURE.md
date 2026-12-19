# Architecture — dotteam

Updated: 2026-12-19
Expected stack: React + Vite UI, Hono on Cloudflare Workers, D1 + Drizzle, private R2 (DEC-003, Proposed; clean `apps/web` + `packages/*` monorepo boundary in DEC-010, Accepted; candidate toolchain pins in DEC-011, Proposed; local foundation standards in DEC-029, Accepted; 100% local-first development through `Batches 01–08` with hosted deployment deferred to the final phase in DEC-030, Accepted)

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

Pre-development specification and design-token repository only (`TASK-018` removed the premature root-level `TASK-001` scaffold so the repository stays pure documentation until the monorepo scaffold lands in `TASK-019`):

- **Governance contracts (repository root)**: `AGENTS.md`, `PRD.md`, `TASKS.md`, `STATUS.md`, `DECISIONS.md`, `RELEASE.md`, `OBSERVABILITY.md`, `BUILD-LOG.md`, `ARCHITECTURE.md`, `CODEMAP.md`, `README.md`, and `.delivery/` ledger evidence.
- **Canonical specifications (`docs/`)**: `docs/PRD.md`, normative specs `docs/spec/01`–`12`, research notes (`docs/research/`), and archived task contracts (`docs/archive/`).
- **Design reference baseline & deterministic validators (`design/refs/`, `scripts/`)**: SVG-free A1a reference notes, owner decision record (`design/refs/a1a-review.md`), `design/refs/contrast-check.py` (33 tokens, 84 contrast pairs, 34 negative self-tests), and `scripts/check-md-links.py` (relative link, `#heading` anchor, root-confinement, and hygiene checks).

No application code, workspace manifests, `node_modules`, runtime bindings, authentication, database tables/migrations, R2 upload flows, CLI/MCP adapters, CI workflows, or hosted Cloudflare deployments exist on disk yet. Planned monorepo directories (`apps/web/`, `packages/shared/`, `packages/cli/`, `.github/workflows/`, `docs/evidence/`, `docs/adr/`) are created only when their owning tasks (`TASK-019`, `TASK-002`..`015`) land per `DEC-010`.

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

No schema, migrations, runtime bindings or hosted store exist on disk yet (synthetic local `DB` D1 and `FILES` R2 bindings land in `apps/web/wrangler.jsonc` during `TASK-019`).
Planned invariants (scoped constraints, integer minor-unit money, versioned
mutations, append-only audit and publications) are in `docs/spec/06` §Logical
data model.

## Decisions

Accepted pre-development product, UI benchmark, security, retention,
business-logic, local `~/dotfiles` `25a9c2e` foundation (`DEC-029`), and 100%
local-first delivery sequencing (`DEC-030` — running `Batch 00a` through
`Batches 01–08` on local Vite + local `workerd` D1/R2 while deferring all
hosted Cloudflare provisioning, `--location apac`, hosted `observability`
logs+traces export, `TASK-013`–`015`, Billing confirmation, and `PRIVATE` switch
to the Final Post-Development Deployment Phase) decisions (`DEC-001`–`DEC-030`)
are indexed in `DECISIONS.md` and reconciled across the PRD, spec pack, and
module references ahead of `TASK-019`. ADRs will live in `docs/adr/`;
`ADR-0001` is reserved for the local `Batch 00a` runtime result (`TASK-012`),
and no ADR file exists yet.

## Verification

Active pre-development gates: `codemap --root . --check`, `python3 -B scripts/check-md-links.py`, `python3 -B -O scripts/check-md-links.py --self-test`, `python3 -B design/refs/contrast-check.py --self-test`, `ai-memory-check .`, `ai-policy-lint --task-contracts TASKS.md docs/archive/*.md`, and `delivery-ledger --repo . verify`. Workspace build and test gating (`heavy-run --lock dotteam-env -- project-check --full .`) activates in `TASK-019`.
