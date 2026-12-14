# DotTeam — Product Requirements Document (PRD)

Version: 1.1 | Date: 2026-12-15 | Status: proposed implementation baseline

**Connected Teams. Clear Progress.**

Private AI-native project communication and business workspace. Multi-user, multi-team, multi-project. Complex capabilities, simple experience. Cloudflare-native infrastructure. White-first, colorful and polished Apple-inspired web UI combined with best-in-class productivity benchmarks. Desktop/tablet responsive workspace and dedicated mobile PWA. Premium no-login Client Project Journey. Web, CLI and MCP use one business engine.

## 1. Problem and product objectives

Project communication fragmented across chat, documents, spreadsheets and AI terminals causes missed decisions, unclear responsibilities, repeated reporting and inconsistent progress. DotTeam centralizes project context, daily execution, handover, decisions, evidence and company data. The owner sees concise actions and portfolio health; team members know their priorities; clients receive curated delivery transparency. Private internal tool, not a public SaaS.

| Persona | Core job |
|---|---|
| Owner | Understand business/project health, risks, approvals and cash |
| Manager/lead | Prioritize, coordinate multiple teams, resolve blockers |
| Member | Execute tasks, communicate and share evidence quickly |
| Operations/finance | Maintain authorized business and asset records |
| Agent | Read scoped context, execute authorized actions and draft summaries |
| Client | View the approved project journey without creating an account |

Success targets for usability testing: next task/blocker discoverable in under a minute; owner can identify risks, milestone and next action in one overview; update reused rather than duplicated; client can understand published status without training. Measure real baselines before setting business outcome commitments.

## 2. Product requirements by domain

| ID | Domain | Required scope | Priority |
|---|---|---|---|
| FR-01 | Overview | Personal/owner summaries, project health, priorities, alerts, approvals, activity | P0 |
| FR-02 | Project | Brief, owner, cross-team membership, milestones, deliverables, timeline, health, evidence | P0 |
| FR-03 | Communication | Contextual threads, mentions, daily/weekly updates, decisions, blockers, handover | P0 |
| FR-04 | Work | Tasks/subtasks/checklists, priority, statuses, Kanban/list, dependencies, reviews | P0 |
| FR-05 | Team | Invite-only multi-user, multi-team, scoped membership, workload | P0 |
| FR-06 | Client Journey | Branded white landing, progress, stages, previews, publish/revoke, no login by default | P0 |
| FR-07 | Integration | Shared API, CLI, MCP, GitHub evidence, events | P0 |
| FR-08 | Workflow | Maps, templates, versioned steps, approvals, execution | P1 |
| FR-09 | Knowledge | Wiki, docs, SOP, linked records, files, search | P1 |
| FR-10 | Clients | Directory, contacts, contracts, scope, requests, linked projects | P1 |
| FR-11 | Finance | Income, expenses, cash flow, budgets, invoices, direct cost, profitability basis | P1 |
| FR-12 | Assets | Physical/digital inventory, custody, renewal, maintenance, procurement | P1 |
| FR-13 | Reports | Daily/weekly/monthly summaries, project/team/financial reports, export | P1 |
| FR-14 | Business | Business units, brand, goals, ideas, decisions, vendor records | P1 |
| FR-15 | AI/automation | Scoped agents, summary drafts, triggers, approvals, execution logs | P2 |
| FR-16 | Admin | Auth, authorization, audit, retention, backups, settings | P0 |

P0 means a foundational domain, not every capability in first release. [Detailed requirements and acceptance examples](spec/02-feature-specification.md).

## 3. Experience and benchmark

| Reference | Adoption |
|---|---|
| Linear + Attio + Vercel | Compact layout, navigation, data/detail and status |
| Monday.com + ClickUp | Color, portfolio, workload and comprehensive execution |
| Trello | Visual task simplicity |
| Basecamp + Slack | Contextual communication, threads and check-ins |
| Notion | Knowledge and structured content |
| Asana + Teamwork + Plane | Milestones, delivery, architecture inspiration |
| Stripe + ERPNext + Snipe-IT | Finance and asset clarity |
| n8n + Process Street | Workflow map and execution |
| ManyRequests + SharedStatus + Statusbrew | Client-facing presentation |
| GitHub | CLI ergonomics, PR and CI evidence |
| Apple HIG / independent Apple Design Skill | Cross-cutting craft and web accessibility review |

Two internal responsive experiences: desktop/tablet workspace with compact sidebar, tables, panels, Kanban and timeline; mobile PWA with bottom navigation, stacked summaries, touch-first lists, vertical journey and full-screen/sheet details. Same contracts and tokens; not separate databases. Client landing page is a distinct responsive presentation, white/editorial, no admin chrome.

White-first confirmed, controlled color accents encouraged. Primary indigo proposed; use semantic status labels/icons, accessible contrast, system typography or licensed open alternatives. Apple-inspired, not an Apple clone. No dark-first theme, excessive glass, heavy generic dashboard decoration or copied Apple assets. Summary first, details on demand. [Design system](spec/03-design-system.md) · [Screen inventory](spec/04-screen-inventory.md) · [Apple review](spec/11-apple-design-review.md).

## 4. Core flows

- Internal: invite → assign cross-team project → task/priority → execution → update/thread → resolve blocker/handover → review evidence → milestone completion → summary.
- Client: select approved fields and actual deliverables → draft → preview as client → authorized publish → share revocable unlisted link → view latest published snapshot → optional verified approval → revoke/republish.
- AI/CLI: authenticate scoped identity → retrieve task/project/SOP → execute authorized mutation → validate and audit → return committed version/evidence. Human approval for high-risk actions.
- Finance/assets: scoped draft → review/approval → record actual payment or assignment → audit → summary. No autonomous financial decisions.

Progress is derived deterministically from verified weighted milestones and acceptance criteria; no AI-invented percentage. Retainer/campaign reports use actual period KPIs and completed work instead of forcing 100%. Current state, changes, blockers, next actions and timestamp are consistent across Web/CLI/MCP and reports. Client data is a curated snapshot, not raw internal records. Anyone holding an active no-login link can view the approved content; protect sensitive projects with additional verification.

## 5. Infrastructure and non-functional requirements

Hosted infrastructure MUST use Cloudflare. Default proposed stack: React/TypeScript/Vite + Hono/Workers static assets/API + D1 SQLite/Drizzle + private R2; Queues/Cron when needed, optional Durable Objects/Workflows/KV/Workers AI/AI Gateway. MCP authenticated remote Streamable HTTP on Workers plus local stdio; CLI runs locally with shared SDK. GitHub Actions and Wrangler for CI/deploy. Better Auth candidate requires a compatibility spike. No external hosted application database or VPS by default.

Single logical data source, scoped RBAC plus resource/field permissions, deterministic metrics, validation across every transport, atomic writes and auditable history. D1 constraints, environment bindings, private file storage, revocation, no-store client snapshots, monitoring, backup/restore and cost validation are release requirements. Accessibility target WCAG 2.2 AA, representative responsive layouts, graceful failures and measurable performance budgets. [Architecture & data](spec/06-architecture-data.md) · [Cloudflare platform](spec/10-cloudflare-platform.md) · [API/CLI/MCP](spec/07-api-cli-mcp.md) · [Security & quality](spec/08-security-quality.md).

## 6. Delivery roadmap and acceptance

| Batch | Scope |
|---|---|
| 00 | Repo audit, Cloudflare compatibility spike, contracts, permissions, tokens |
| 01 | Responsive shell, overview, project directory/home |
| 02 | My Work, tasks, priorities, comments, updates and evidence |
| 03 | Teams, handover, milestones, workflow map and portfolio |
| 04 | Client Journey and secure publication |
| 05 | CLI/MCP/GitHub integration expansion; thin read-only slice earlier |
| 06 | Knowledge, SOP, executable workflow and client records |
| 07 | Finance, assets, subscriptions and procurement |
| 08 | Reports, automation and AI summaries |
| 09 | Accessibility, security, load, restore and release hardening |

Design the first ten high-value screens in small reviewed subgroups; never generate all 113 screens upfront. First vertical slice: two users across teams, one project, task/evidence/review, progress, published client link and revocation. Validate the same record in Web/CLI/MCP as adapters become available. Each batch requires acceptance criteria, functional and permission tests, responsive design evidence, documentation and rollback/recovery. [Roadmap and open decisions](spec/09-delivery-roadmap.md).

## 7. Non-goals and constraints

No public SaaS registration, billing or marketplace; no full Slack, ERP, payroll/tax engine; no unrestricted schema builder, native apps before PWA validation, mandatory client account for read-only progress, autonomous AI approval, or premature microservices. Preserve repo conventions, original visual identity and verified evidence. Repository is public at inspection: no real company/client/financial records or credentials in source/docs.

## 8. Detailed specifications (normative scope)

| Document | Purpose |
|---|---|
| [01 Product benchmark](spec/01-product-benchmark.md) | 21 benchmarks and product differentiation |
| [02 Feature specification](spec/02-feature-specification.md) | Detailed functional scope, states and acceptance |
| [03 Design system](spec/03-design-system.md) | Tokens, color, desktop/tablet and mobile |
| [04 Screen inventory](spec/04-screen-inventory.md) | First ten screens, routes, design batches |
| [05 Client Journey](spec/05-client-journey.md) | Landing page, snapshot, access and outputs |
| [06 Architecture & data](spec/06-architecture-data.md) | Cloudflare stack, relationships, consistency |
| [07 API, CLI & MCP](spec/07-api-cli-mcp.md) | Integration contracts and agent restrictions |
| [08 Security & quality](spec/08-security-quality.md) | Authorization, tests, release gates |
| [09 Delivery roadmap](spec/09-delivery-roadmap.md) | Batches and open decisions |
| [10 Cloudflare platform](spec/10-cloudflare-platform.md) | Runtime, services, limits, recovery and spike |
| [11 Apple design review](spec/11-apple-design-review.md) | Independent skill evaluation and review protocol |

## 9. Authority and change control

This is the canonical entry point, superseding the prior dot/ documentation location. Existing repo code, migrations and verified evidence are implementation truth; these specifications describe desired behavior, not completed features. Confirmed: private multi-user/team project hub, communication-first, complete data with concise summaries, two responsive layouts, white-first with appealing benchmark colors, no-login client journey, CLI/MCP, Cloudflare infrastructure, incremental batches. Apple-inspired review direction requested; exact branding, libraries and plan remain proposed until validated. MUST = requirement; SHOULD = recommendation; MAY = optional. Use existing docs/adr, docs/evidence, docs/research, docs/archive for subsequent work; record decisions and changes with dates and evidence. Do not deploy or install third-party skills just because a specification names them.

Baseline inspected: commit 180707290126d27be2dff094cf2cd0e66a403055 (prior docs and source skeleton). No runtime compatibility, functional tests or deployed infrastructure verified by this documentation change.
