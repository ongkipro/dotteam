# 09 — Delivery Roadmap and Decision Register

[Back to index](../PRD.md)

## Guiding rule

Build by mature, small batches. First prove the communication loop, then deepen operational modules. A visually complete set of static screens is not a working product; every implementation slice must close the data, permission, interaction and QA loop. Do not begin by producing all 113 screens.

| Batch | Scope | Exit gate |
|---|---|---|
| 00 Foundation | Audit repo, establish ADRs, auth/RBAC, domain contracts, design tokens, shell, synthetic fixtures, CI baseline | Architecture and permission contract reviewed; design direction approved; tests executable |
| 01 Core workspace | First design subgroup: overview, project directory, project home; responsive shell; project creation/read | Owner/member views scoped; desktop/tablet/mobile approved |
| 02 Daily execution | Task detail, priority, My Work, Kanban, comments, check-ins, inbox, blockers | End-to-end task → evidence → review → update; no duplicate reporting |
| 03 Team coordination | Multi-team membership, handover, workload, portfolio, timeline/milestones, progress rules | Cross-team coordination and isolation tests; progress deterministic |
| 04 Client Journey | Branded landing page, snapshot, preview/publish/revoke, progress and deliverables | No-login share works; negative leakage tests; mobile/desktop visual review |
| 05 Integrations | Shared API contract tests, CLI, MCP, GitHub evidence, webhooks | Same scoped mutation/read across transports; identity/revocation tests |
| 06 Knowledge/process | Wiki, files, SOP, workflow templates, approvals, client directory | Versioned SOP/steps, document access, linked client records |
| 07 Business data | Operational finance, expenses, invoice/budget, assets, licenses/renewals, procurement | Money/approval tests; custody/audit; no full accounting claims |
| 08 Intelligence | Reports, summary engine expansion, scheduled automation, AI drafts | Deterministic metrics, provenance, human controls; AI-offline fallback |
| 09 Hardening | Accessibility, load, security, restore, release evidence, UX refinement | Verified release criteria; no unresolved high-severity failures |

Design API/CLI/MCP contracts and permission model at Batch 00; implement a thin read-only integration early once core records exist rather than defer all AI validation to Batch 05. Batch 04 client UI can be prototyped with Batch A design before backend publication is available. Each batch is a proposal, no fixed timeline or cost yet.

## First vertical slice

Invite two users across two teams → create project → assign task → submit update with evidence → manager review → approved milestone progress → preview/publish curated no-login client link → client views snapshot → revoke link. Scope finance and assets out of first slice. Use one deterministic summary and demonstrate same scoped read over CLI/MCP as soon as adapter available.

## Product/design acceptance targets

- Summary-first: current focus, progress basis, health, blocker and next action visible without opening multiple modules.
- White canvas, controlled colors, original visual identity; no dark primary theme.
- Desktop/tablet adaptive workspace and separate touch-first mobile shell; consistent domain behavior.
- Project-centered threaded communication, structured update, decision and handover.
- Client no-account page via revocable link, approved content only.
- Private internal team with multiple teams/users, not public SaaS.
- Web, CLI and MCP share source data, validation and permission.
- No fabricated KPI/progress and no sensitive data in repo.
- Design review per small subgroup; test before extending.

## Open decisions before implementation

| Decision | Proposed default / validation |
|---|---|
| Stack/runtime/hosting | Cloudflare-native confirmed; React/Vite/Hono, D1/Drizzle recommended; compatibility and cost spike, then ADR |
| Auth | Invite-only; evaluate provider and remote MCP auth support |
| Brand | White-first confirmed; Apple-inspired design review plus existing benchmark matrix; indigo/module accents proposed; confirm visual identity/logo |
| Role granularity | Scoped RBAC/resource grants, separate approval; validate real team responsibilities |
| Progress | Weighted milestones, default binary verification; validate non-finite project reporting |
| Data/privacy | Public repo contains specs only; determine deployment privacy, retention, backups and client disclosure |
| Client publish cadence | Manager-controlled publication; optional reminders; define SLA per project |
| Finance scope | Operational cash/budget records; determine currencies, approval limits, reporting basis |
| Workflow engine | Start linear template + approval, expand graph/conditions after validation |
| MCP clients | Test supported client versions/transport/auth; no blanket compatibility promise |
| Mobile PWA | Validate installability, notification support and cache strategy on target devices |
| Performance | Agree representative volume and device/network budgets; measure baseline |
| Existing design references | Review actual design/refs before importing external screenshots or approving components |

## Documentation and change control

This package captures the conversation's combined product brief, not a backlog of completed tasks. Use docs/PRD.md as index, avoid redundant copies. Update requirements with reason and date; maintain ADRs in docs/adr, technical implementation specs in docs/spec, evidence in docs/evidence and delivery metadata according to repository conventions. A code change must reconcile requirements and tests, not merely update prose. No unrequested production deployments, feature flags or permission changes.

## Proposed next work

Review Batch 00 and A1 screen direction with realistic synthetic fixtures. Then implement and validate one small end-to-end communication flow. Expand only after the team can use it with confidence.
