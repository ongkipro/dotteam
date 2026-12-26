# DotTeam

> **Status:** [Local development](STATUS.md) — `Batches 00a–04` closed locally; `Batch 05` (`TASK-122`–`133`) and accepted `DEC-033` Hybrid Messages (`TASK-110`–`121`) queued, awaiting development start | **Repo:** [ongkipro/dotteam](https://github.com/ongkipro/dotteam)
> **Local stack:** React + Vite, Hono on Cloudflare Workers, D1, R2 (`ADR-0001`) | **Started:** 2026-12-15 | **Updated:** 2026-12-26

## Overview

**Connected Teams. Clear Progress.** A private, invite-only workspace for
project communication, tasks, progress and supporting business records across
multiple teams, with a no-login client progress page and one business engine
intended for Web, CLI and MCP. Cloudflare is the target, not a live deployment.

Read the [as-built architecture](ARCHITECTURE.md#local-development-topology)
and [development map](CODEMAP.md#development-paths) before changing a module.
Local `Batches 00a–04` are closed with executed evidence (`TASK-109` `PASS` on `a57d933`). The owner accepted the [hybrid design direction](docs/PRD.md#approved-hybrid-direction) (`DEC-034`), and the technical entry and scheduling insertion point for `FR-03` Messages are accepted in [`DEC-033`](DECISIONS.md) ([queue record](docs/research/2026-12-26-hybrid-messages-queue.md)). The [V3 reference](docs/spec/03-design-system.md#v3-visual-handoff) is static. Batch 05 (`TASK-122`–`133`) is queued next in [`TASKS.md`](TASKS.md); `TASK-110`–`121` stay staged after `TASK-133` and before Batch 06. Implementation awaits two explicit owner gates: (1) the start command for Batch 05 (`TASK-122`–`133`), and (2) separate authorization for Hybrid Messages (`TASK-110`–`121`) after `TASK-133` closes `PASS` (unless explicitly covered by the Batch 05 start command).

Pre-development product, UI benchmark, security,
business-logic, local foundation (`DEC-029`), and 100% local-first delivery
sequencing (`DEC-030`, running `Batch 00a` through `Batches 01–08` locally on
Vite + `workerd` D1/R2 while deferring all hosted Cloudflare provisioning and
deployment to the Final Post-Development Deployment Phase) decisions
(`DEC-001`–`DEC-030` in [`DECISIONS.md`](./DECISIONS.md)) are reconciled across
the PRD, spec pack, and reference library; `DEC-031` and `DEC-032` lock the
autonomous local execution protocol and technical defaults, and the workspace
layout follows [DEC-010](./DECISIONS.md). Product features remain
specifications until `STATUS.md` records executed evidence.

## Quick Links

- 📋 [Product requirements](./docs/PRD.md) — canonical PRD and [spec pack](./docs/spec/)
- ✅ [Tasks](./TASKS.md) — sole execution queue
- 📊 [Status](./STATUS.md) — current workflow state and blockers
- 🏗️ [Architecture](./ARCHITECTURE.md) — the shape actually built
- 🗺️ [Code map](./CODEMAP.md) — repository table of contents and module owners
- 📝 [Decisions](./DECISIONS.md) — decision index and ADR links
- 🚀 [Release](./RELEASE.md) — release boundary and rollback evidence
- 📡 [Observability](./OBSERVABILITY.md) — post-deploy probes and runbook
- 📜 [Build log](./BUILD-LOG.md) — durable history
- 🤖 [Agents](./AGENTS.md) — repository rules and skill routing for AI CLIs

## Quickstart

```bash
git clone https://github.com/ongkipro/dotteam
cd dotteam
pnpm install --frozen-lockfile
pnpm run typecheck && pnpm run lint && pnpm test
pnpm run dev
python3 -B scripts/check-md-links.py
python3 -B design/refs/contrast-check.py
```

## Environment

- **Production:** not provisioned (deferred to Final Post-Development Deployment Phase per [DEC-030](./DECISIONS.md))
- **Staging:** not provisioned (deferred to Final Post-Development Deployment Phase per [DEC-030](./DECISIONS.md))
- **Local:** `apps/web` Vite + local `workerd` D1/R2 workspace (`pnpm install --frozen-lockfile`, then `pnpm run dev`), powering 100% local full-stack development across `Batch 00a` and `Batches 01–08` per [DEC-030](./DECISIONS.md)
