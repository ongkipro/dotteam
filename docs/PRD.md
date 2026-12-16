# DotTeam — Product Requirements Document (PRD)

Version: 1.2 | Date: 2026-12-15 | Status: reviewed requirements baseline; implementation unverified

**Connected Teams. Clear Progress.**

Private project communication and business workspace with scoped AI integration. Multi-user, multi-team, multi-project. Complex capabilities, simple experience. Cloudflare-native infrastructure. White-first, colorful and polished Apple-inspired web UI combined with productivity benchmarks. Desktop/tablet responsive workspace and dedicated mobile PWA. Premium no-login Client Project Journey. Web, CLI and MCP use one business engine.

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

The first product loop is **brief → prioritized work → team communication → evidence → review → trustworthy progress → optional client publication**. Finance, assets, knowledge and automation attach to that loop. They must not overwhelm a member's daily workspace. The validation envelope, measurable acceptance scenarios and coverage of the original brief are defined in [12 Acceptance and traceability](spec/12-acceptance-and-traceability.md).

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

P0 means a foundational domain, not every capability in first release. These domain priorities are separate from a task's P0–P3 urgency. Saved views, complex custom fields, full capacity planning, recurring automation, bulk imports and all-client compatibility are not automatically launch commitments. [Detailed requirements and acceptance examples](spec/02-feature-specification.md) and the [release boundary](spec/09-delivery-roadmap.md) determine what a batch must deliver.

### 2.1 Organization, ownership and lifecycle

One private organization can contain optional business units/brands and multiple teams. A project has one accountable owner and can involve several teams. A task may be visibly unassigned in Backlog/triage; execution requires one accountable assignee, with optional collaborators. Offboarding can create an explicit needs-reassignment state without rewriting authorship or claiming work is complete. Membership alone does not grant finance, organization administration or client publication rights. Project-specific membership and resource grants support cross-team work without exposing unrelated projects. There is no public tenant onboarding.

Invitation, activation, suspension, team transfer, removal and ownership transfer require explicit states and an audit trail. Removing access affects subsequent API, CLI, MCP, search, notification and file requests; old links or a hidden menu never establish permission. Preserve business authorship after offboarding. Reassign unfinished work instead of silently deleting it.

Keep independent dimensions: project lifecycle, delivery health, verified completion, task status, task priority, blocker state and publication state. A blocked task retains its execution status. Archiving removes records from active work while retaining authorized history; client sharing is revoked by default unless an authorized, expiring final-handover snapshot is deliberately retained.

### 2.2 Scope and reporting consistency

Ideas and requests enter triage before becoming assigned work. Approved changes to deliverables, cost or dates create a scope/baseline revision with reason and decision owner. New work cannot silently change a published commitment. Reopen and correction paths preserve prior evidence, approvals and published versions.

Every summary is scoped to the viewer and period, has an as-of timestamp, states whether data is complete/stale/unknown and links to authorized source records. Zero, unknown, not applicable and unavailable are distinct. An unavailable finance query must not appear as zero cash. AI narration remains a labeled draft; authoritative metrics still work when AI is disabled. Technical identifiers and source copy are English; English (`en`) is the accepted initial UI locale ([DEC-009](../DECISIONS.md)), with Indonesian (`id-ID`) localization supported when selected. Dates, deadlines and recurring work follow explicit timezone rules rather than the hosting server's timezone.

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

White-first confirmed, controlled color accents encouraged. Primary indigo (`#4F46E5`) accepted under [DEC-009](../DECISIONS.md); use semantic status labels/icons, accessible contrast, system typography or licensed open alternatives. Apple-inspired, not an Apple clone. No dark-first theme, excessive glass, heavy generic dashboard decoration or copied Apple assets. Summary first, details on demand. Show the most relevant three to five items per summary section with a scoped drill-down; do not render every optional module on every dashboard. Navigation adapts to role, enabled modules and available screen width without changing the underlying records. [Design system](spec/03-design-system.md) · [Screen inventory](spec/04-screen-inventory.md) · [Apple review](spec/11-apple-design-review.md) · [Candidate visual reference library](../design/refs/README.md).

## 4. Core flows

- Internal: invite → assign cross-team project → task/priority → execution → update/thread → resolve blocker/handover → review evidence → milestone completion → summary.
- Client: select approved fields and actual deliverables → draft → preview as client → authorized publish → share revocable unlisted link → view latest published snapshot → optional verified approval → revoke/republish.
- AI/CLI: authenticate scoped identity → retrieve task/project/SOP → execute authorized mutation → validate and audit → return committed version/evidence. Human approval for high-risk actions.
- Finance/assets: scoped draft → review/approval → record actual payment or assignment → audit → summary. No autonomous financial decisions.

Progress is derived deterministically from verified weighted milestones and acceptance criteria; no AI-invented percentage. Retainer/campaign reports use actual period KPIs and completed work instead of forcing 100%. Current state, changes, blockers, next actions and timestamp are consistent across Web/CLI/MCP and reports. Client data is a curated snapshot, not raw internal records. Anyone holding an active no-login link can view the approved content; protect sensitive projects with additional verification.

Client publication and access are separate lifecycles: an approved snapshot may exist without an active share link; revoking one link need not erase history; withdrawing a snapshot removes its availability to all readers of that publication. Preview must bind to source and draft versions so concurrent edits cannot cause an unseen publication. Reading a page is never client acceptance. Verified approval, if enabled, names the exact deliverable/publication revision and an independently verified recipient; it still does not require a general client account. Downloaded PDFs/files cannot be recalled by later link revocation.

## 5. Infrastructure and non-functional requirements

Hosted infrastructure MUST use Cloudflare. Default proposed stack: React/TypeScript/Vite + Hono/Workers static assets/API + D1 SQLite/Drizzle + private R2; Queues/Cron when needed, optional Durable Objects/Workflows/KV/Workers AI/AI Gateway. MCP authenticated remote Streamable HTTP on Workers plus local stdio; CLI runs locally with shared SDK. GitHub Actions and Wrangler for CI/deploy. Better Auth candidate requires a compatibility spike. No external hosted application database or VPS by default.

Core access and records must work without an external AI provider, push service or paid email dependency. In-app notifications and a secure manually shared invitation are the fallback; Cloudflare email capability, account plan, sender configuration and delivery behavior must be verified before promising automated invitations or approval messages. Do not equate successful enqueue with successful delivery. MCP protocol, SDK and client versions must be pinned and tested together; transport compatibility is a recorded result, not a blanket promise.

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

Design the first ten high-value screens in small reviewed subgroups; never generate all 113 screens upfront. First vertical slice: two users across teams, one project, task/evidence/review, progress, published client link and revocation, plus an unrelated user who must be denied access. Validate the same record in Web/CLI/MCP as adapters become available. Each batch requires acceptance criteria, functional and permission tests, responsive design evidence, documentation and rollback/recovery. Foundational security, accessibility and failure behavior apply to every batch; Batch 09 adds broader release hardening rather than postponing those requirements. [Roadmap and open decisions](spec/09-delivery-roadmap.md).

Pilot release covers the daily internal loop, minimum multi-team permissions, responsive shells, deterministic summaries, a basic Client Journey and a verified read-only CLI/MCP slice. Operational release adds scoped knowledge, executable workflows, client change requests, finance and assets. Automation expansion adds richer reports, integrations and AI drafts after the underlying records are reliable. These are delivery boundaries, not dates or feature-completion claims.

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
| [12 Acceptance and traceability](spec/12-acceptance-and-traceability.md) | Original-request coverage, end-to-end scenarios, measurable targets and evidence |

## 9. Authority and change control

This is the canonical entry point, superseding the prior dot/ documentation location. Existing repo code, migrations and verified evidence are implementation truth; these specifications describe desired behavior, not completed features. Confirmed: private multi-user/team project hub, communication-first, complete data with concise summaries, two responsive layouts, white-first with appealing benchmark colors, no-login client journey, CLI/MCP, Cloudflare infrastructure, incremental batches. Primary indigo (`#4F46E5`), English UI (`id-ID`-ready), 3-tier responsive shell ([DEC-009](../DECISIONS.md)) and clean `apps/web` + `packages/*` monorepo boundary ([DEC-010](../DECISIONS.md)) are accepted; candidate toolchain versions ([DEC-011](../DECISIONS.md)), final logo, runtime stack ADR (`ADR-0001`), auth adapter ([DEC-004](../DECISIONS.md)) and Cloudflare plan remain proposed until validated. MUST = requirement; SHOULD = recommendation; MAY = optional. Use `docs/adr` (created on the first ADR in `TASK-012`), `docs/evidence` (created on first executed evidence in `TASK-011`/`TASK-019`), and existing `docs/research`, `docs/archive` for subsequent work; record decisions and changes with dates and evidence. Execution and state live in the repository root contract: [TASKS.md](../TASKS.md) is the sole work queue, [STATUS.md](../STATUS.md) the workflow state, [DECISIONS.md](../DECISIONS.md) the decision index and [ARCHITECTURE.md](../ARCHITECTURE.md) the as-built record; root PRD.md only points here. Requirement IDs keep the FR/UI/AC series of this pack. Do not deploy or install third-party skills just because a specification names them.

Review baseline: commit [eb582fbf4e4aef4364e816568e0cb34cfb52f528](https://github.com/ongkipro/dotteam/commit/eb582fbf4e4aef4364e816568e0cb34cfb52f528), containing the 1.1 documentation and source skeleton. The [2026-12-15 review record](research/2026-12-15-prd-review.md) distinguishes resolved documentation gaps from implementation gates. No runtime compatibility, functional tests, final visual design or deployed infrastructure is verified by this documentation change.
