# DotTeam

> **Status:** Pre-development specification & A1a design baseline (pure architecture/docs phase; monorepo scaffold queued in `TASK-019`) | **Repo:** [ongkipro/dotteam](https://github.com/ongkipro/dotteam)
> **Stack (proposed):** React + Vite, Hono on Cloudflare Workers, D1, R2 | **Started:** 2026-12-15 | **Updated:** 2026-12-17

## Overview

**Connected Teams. Clear Progress.** A private, invite-only workspace for
project communication, tasks, progress and supporting business records across
multiple teams, with a no-login client progress page and one business engine
shared by Web, CLI and MCP. Hosted entirely on Cloudflare.

The repository is currently in its pure pre-development specification and
design-token phase: no application code, workspace manifests or `node_modules`
are installed yet. The clean `apps/web/` + `packages/shared/` Cloudflare Worker
and Vite workspace scaffold is queued in `TASK-019` ([DEC-010](./DECISIONS.md)).
Product features remain specifications until `STATUS.md` records executed
evidence.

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

- **Production:** not provisioned
- **Staging:** not provisioned
- **Local:** pre-development specification & design-token verification only (`apps/web` Vite + Cloudflare Worker scaffold lands in `TASK-019`)
