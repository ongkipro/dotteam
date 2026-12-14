# DotTeam — Master Product Specification

Version: 1.0 | Date: 2026-12-15 | Status: proposed implementation baseline

**Connected Teams. Clear Progress.**

Private, multi-user, multi-team project communication and business workspace. Complex capabilities, simple experience. White-first, attractive color accents, summary-first information, detail on demand. Desktop/tablet responsive workspace and dedicated mobile web app; branded, no-login client project journey. Web, CLI and MCP share one business engine.

## Reading order

| Document | Purpose |
|---|---|
| [01 Product & benchmark](01-product-benchmark.md) | Product positioning, adopted features, non-goals |
| [02 Feature specification](02-feature-specification.md) | Functional modules, communication, progress and acceptance |
| [03 Design system](03-design-system.md) | Visual language, colors, desktop/tablet/mobile layouts |
| [04 Screen inventory](04-screen-inventory.md) | Screen batches, responsive patterns and UI states |
| [05 Client journey](05-client-journey.md) | Published progress landing page, templates and privacy |
| [06 Architecture & data](06-architecture-data.md) | Proposed technical architecture, data model and consistency |
| [07 API, CLI & MCP](07-api-cli-mcp.md) | Integration contracts and AI operating model |
| [08 Security & quality](08-security-quality.md) | Authorization, QA, evidence and release gates |
| [09 Delivery roadmap](09-delivery-roadmap.md) | Incremental implementation, priorities and open decisions |

## Authority and scope

- User-confirmed product direction: internal team workspace, project-centered communication, comprehensive but concise information, multiple teams and users, desktop/tablet and mobile web app, white background with appealing benchmark-inspired UI, client progress without mandatory login, MCP/CLI, incremental batches.
- Proposed engineering and design details in this package are not claims about implemented functionality. Treat current executable code, migrations, tests and verified delivery evidence as implementation truth. Reconcile conflicts through explicit decisions and ADRs.
- Repository inspection at baseline commit `75a3534790f2ab3215f0e5bb4385273136e6faa1`: skeleton folders include `src/app`, `src/components/ui`, `src/db`, `src/lib`, `packages/cli`, `packages/shared`, `drizzle`, `docs/spec`, `docs/adr`, `design/refs`, `tests`, and `.delivery`. Most inspected source paths contain only placeholders; do not assume stack or features are already implemented.
- This folder is the requested consolidated product/design brief. Existing folders remain intact. Later implementation ADRs, evidence and technical specs can live in their existing repository locations and link back here; avoid duplicating competing requirements.
- Repository is public at inspection. Use synthetic fixtures; no actual employee, client, financial, credential or operational secrets in tracked files.
- MUST = requirement; SHOULD = recommended default; MAY = optional. P0 = foundation, P1 = expansion, P2 = advanced. No feature is complete until verified.

## One-minute product summary

A project is the communication and execution hub: brief, tasks, updates, milestones, decisions, files, teams and linked business records. Owners see business health and actions; members see their priorities; clients receive a curated project journey; agents use scoped tools. Operational data is recorded once and reused for summaries and reports. Finance and asset registers extend the workspace without turning it into full ERP.

Start with a small, polished end-to-end slice (project, task, update, handover, publish). Do not design or implement all screens in one batch.
