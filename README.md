# DotTeam

> **Status:** Specification, not yet built | **Repo:** [ongkipro/dotteam](https://github.com/ongkipro/dotteam)
> **Stack (proposed):** React + Vite, Hono on Cloudflare Workers, D1, R2 | **Started:** 2026-12-15 | **Updated:** 2026-12-15

## Overview

**Connected Teams. Clear Progress.** A private, invite-only workspace for
project communication, tasks, progress and supporting business records across
multiple teams, with a no-login client progress page and one business engine
shared by Web, CLI and MCP. Hosted entirely on Cloudflare.

Nothing in this repository runs yet. The documents describe required behavior;
`STATUS.md` records what is actually verified.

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
# No runnable project yet; setup commands arrive with TASK-001.
```

## Environment

- **Production:** not provisioned
- **Staging:** not provisioned
- **Local:** not available until TASK-001
