# 04 — Screen Inventory and Design Batches

[Back to index](../PRD.md)

Design small batches; do not generate all possible screens (including the previously discussed 113-screen scope) upfront. The list below is a proposed catalog, not an inventory of existing screens. A route may contain multiple contextual states; avoid turning every modal into a standalone page.

## Batch A — first ten high-value design surfaces

| ID | Screen | Desktop/tablet | Mobile | Acceptance |
|---|---|---|---|---|
| UI-01 | Workspace Overview | Summary grid, portfolio, action required, updates | Today's focus, stacked summary, recent projects | Owner sees risks; member sees scoped priorities |
| UI-02 | Project Directory | Search, table/cards, team/status filters | Searchable cards, filter sheet | Find project across authorized teams |
| UI-03 | Project Overview | Header, health, milestones, current focus, tabs | Header + tabs + summary | Owner, stage and next action immediately clear |
| UI-04 | Project Communication | Thread feed and composer, pinned decisions | Full-screen thread, composer | Post update, mention, handover and reference task |
| UI-05 | My Work & Priorities | Dense list, grouped status, quick edit | Today/upcoming/overdue, touch actions | Update status without losing context |
| UI-06 | Task Detail | Contextual drawer, fields and activity | Full-screen detail, bottom-sheet actions | Acceptance criteria, blocker, evidence, review |
| UI-07 | Team Workspace | Team filter, project list, workload, updates | Team switcher, members, priorities | Cross-team access correctly scoped |
| UI-08 | Workflow & Timeline | Milestone list, canvas/timeline | Vertical stages and dependencies | Current/next stage understandable |
| UI-09 | Client Project Journey | Editorial white landing page | Responsive vertical journey | No login, approved snapshot only |
| UI-10 | Client Editor & Preview | Form, live preview, publish history | Draft editor, preview and publish confirmation | Preview exact published fields; revoke available |

Design Batch A in 2–4 screen subgroups if needed: A1 shell/overview/project directory; A2 project detail/communication/task; A3 team/workflow; A4 client editor and landing page. Review and approve each subgroup before proceeding.

## Subsequent screen groups

| Group | Candidate surfaces |
|---|---|
| B Work | Kanban, task creation, inbox, triage, daily check-in, weekly update, calendar, saved views, bulk actions |
| C Planning | Milestone detail, Gantt/timeline, dependencies, workflow builder, execution run, approval queue, template library |
| D Knowledge | Wiki home, doc editor, SOP detail, linked records, search, files, decision log, meeting notes |
| E Clients | Client directory/profile, requests, scope/change request, deliverables, approval, report history |
| F Finance | Overview, transactions, expense detail/draft/approval, invoice, payment, budget, project margin, export |
| G Assets | Registry, asset detail, assignment/return, maintenance, renewal, purchase request, QR label |
| H Management | Business units, users, roles, team settings, vendor records, ideas, goals, reports |
| I Integrations | API tokens, MCP/CLI setup, agent registry, GitHub mapping, webhook history, audit, system status |

## Navigation and proposed route conventions

Internal shell: Overview / My Work / Inbox / Projects / Updates / Calendar; Teams; Operations (Workflows, Clients); Resources (Finance, Assets, Knowledge); Reports; Integrations; Settings. Role and team scope determine visibility. Mobile Home / Work / Projects / Inbox / More.

Illustrative routes (not current endpoints): /app, /app/projects, /app/projects/:id, /app/projects/:id/updates, /app/tasks/:id, /app/teams/:id, /app/projects/:id/client, /p/:token. Use stable opaque IDs and deep links; never treat URL identifiers as authorization. Avoid duplicating the same records across route implementations.

## Screen specification template

Each screen spec records purpose, persona, permission, route, source query, primary action, layout variants, component list, filter/sort, state transitions, empty/loading/error/stale states, mobile interaction, accessibility, telemetry, acceptance tests, and annotated reference screenshots. Mock data must be synthetic. Record approved design reference and version in existing design/evidence folders if available.

## Done for a UI batch

Apple-inspired review findings recorded using [11 Apple-inspired design review](11-apple-design-review.md); critical accessibility failures resolved; design tokens approved; all named variants reviewed; realistic fixtures; no overflow; usable keyboard/touch; permission errors explicit; loading/empty states present; visual evidence at agreed widths; feedback incorporated; implementation only after design review. Do not claim production quality from a static concept alone.
