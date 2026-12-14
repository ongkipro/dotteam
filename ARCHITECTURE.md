# Architecture — dotteam

Updated: 2026-12-15
Expected stack: React + Vite UI, Hono on Cloudflare Workers, D1 + Drizzle, private R2 (DEC-003, Proposed)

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

Nothing is built. The repository holds documentation and an empty folder
skeleton (`src/`, `worker/`, `packages/`, `drizzle/`, `tests/`, `public/`,
`scripts/`). There are no runtime components, data stores or integrations.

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

No data store exists. Planned invariants (scoped constraints, integer minor-unit
money, versioned mutations, append-only audit and publications) are in
`docs/spec/06` §Logical data model.

## Decisions

Accepted constraints are indexed in `DECISIONS.md`. ADRs live in `docs/adr/`;
ADR-0001 records the Batch 00a runtime result (TASK-012).

## Verification

`project-check --full .` (UNVERIFIED until TASK-001 adds a package manifest).
