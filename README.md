# DotTeam

> **Status:** Pre-development specification & A1a design baseline (pure architecture/docs phase; monorepo scaffold queued in `TASK-019`) | **Repo:** [ongkipro/dotteam](https://github.com/ongkipro/dotteam)
> **Stack (proposed):** React + Vite, Hono on Cloudflare Workers, D1, R2 | **Started:** 2026-12-15 | **Updated:** 2026-12-19

## Overview

**Connected Teams. Clear Progress.** A private, invite-only workspace for
project communication, tasks, progress and supporting business records across
multiple teams, with a no-login client progress page and one business engine
shared by Web, CLI and MCP. Hosted entirely on Cloudflare.

The repository is currently in its pure pre-development specification and
design-token phase: no application code, workspace manifests or `node_modules`
are installed yet. Pre-development product, UI benchmark, security,
business-logic, local foundation (`DEC-029`), and 100% local-first delivery
sequencing (`DEC-030`, running `Batch 00a` through `Batches 01–08` locally on
Vite + `workerd` D1/R2 while deferring all hosted Cloudflare provisioning and
deployment to the Final Post-Development Deployment Phase) decisions
(`DEC-001`–`DEC-030` in [`DECISIONS.md`](./DECISIONS.md)) are reconciled across
the PRD, spec pack, and reference library ahead of `TASK-019`. The clean
`apps/web/` + `packages/shared/` Cloudflare Worker and Vite workspace scaffold
is queued in `TASK-019` ([DEC-010](./DECISIONS.md)). Product features remain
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
python3 -B scripts/check-md-links.py
python3 -B design/refs/contrast-check.py
```

## Environment

- **Production:** not provisioned (deferred to Final Post-Development Deployment Phase per [DEC-030](./DECISIONS.md))
- **Staging:** not provisioned (deferred to Final Post-Development Deployment Phase per [DEC-030](./DECISIONS.md))
- **Local:** pre-development specification & design-token verification only (`apps/web` Vite + local `workerd` D1/R2 scaffold lands in `TASK-019`, powering 100% local full-stack development across `Batch 00a` and `Batches 01–08` per [DEC-030](./DECISIONS.md))
