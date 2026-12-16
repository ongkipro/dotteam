# DotTeam

> **Status:** Foundation scaffold (`TASK-001` local toolchain only; product features not yet built) | **Repo:** [ongkipro/dotteam](https://github.com/ongkipro/dotteam)
> **Stack (proposed):** React + Vite, Hono on Cloudflare Workers, D1, R2 | **Started:** 2026-12-15 | **Updated:** 2026-12-17

## Overview

**Connected Teams. Clear Progress.** A private, invite-only workspace for
project communication, tasks, progress and supporting business records across
multiple teams, with a no-login client progress page and one business engine
shared by Web, CLI and MCP. Hosted entirely on Cloudflare.

Only the local toolchain scaffold (`/api/health` Worker route and white
placeholder shell) runs today. Product features remain specifications until
`STATUS.md` records executed evidence.

## Quick Links

- 📋 [Product requirements](./docs/PRD.md) — canonical PRD and [spec pack](./docs/spec/)
- ✅ [Tasks](./TASKS.md) — sole execution queue
- 📊 [Status](./STATUS.md) — current workflow state and blockers
- 🏗️ [Architecture](./ARCHITECTURE.md) — the shape actually built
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
pnpm test
pnpm run dev
```

## Environment

- **Production:** not provisioned
- **Staging:** not provisioned
- **Local:** Vite + Cloudflare Worker dev server (`/api/health` + placeholder shell) and Vitest `unit`/`integration` (`workerd`) suites with synthetic local bindings
