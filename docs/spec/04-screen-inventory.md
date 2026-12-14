# 04 — Screen Inventory and Design Batches

[Back to index](../PRD.md)

Design small batches; do not generate all possible screens (including the previously discussed 113-screen scope) upfront. The list below is a proposed catalog, not an inventory of existing screens. A route may contain multiple contextual states; avoid turning every modal into a standalone page.

## Batch A — first ten high-value design surfaces

| ID | Screen | Desktop/tablet | Mobile | Acceptance |
|---|---|---|---|---|
| UI-01 | Workspace Overview | Summary grid, portfolio, action required, updates | Today's focus, stacked summary, recent projects | Owner sees risks; member sees scoped priorities; metrics expose basis/freshness |
| UI-02 | Project Directory | Search, table/cards, team/status filters | Searchable cards, filter sheet | Find project across authorized teams |
| UI-03 | Project Overview | Header, health, milestones, current focus, tabs | Header + core tabs/More + summary | Owner, lifecycle, health, stage and next action are distinct and clear |
| UI-04 | Project Communication | Thread feed and composer, pinned decisions | Full-screen thread, composer | Post update, mention, handover and reference task |
| UI-05 | My Work & Priorities | Dense list, grouped status, quick edit | Today/upcoming/overdue, touch actions | Update status without losing context |
| UI-06 | Task Detail | Contextual drawer, fields and activity | Full-screen detail, bottom-sheet actions | Acceptance criteria, blocker, evidence, review |
| UI-07 | Team Workspace | Team filter, project list, workload summary, updates | Team switcher, members, priorities | Cross-team access correctly scoped; unknown capacity is labeled |
| UI-08 | Workflow & Timeline | Milestone list, read-only map/timeline first | Vertical stages and dependencies | Current/next stage, owner and blocker understandable; map and list agree |
| UI-09 | Client Project Journey | Editorial white landing page | Responsive vertical journey | No login, approved snapshot only |
| UI-10 | Client Editor & Preview | Form, live preview, publish history | Draft editor, preview and publish confirmation | Preview exact published fields; revoke available |

Design Batch A in small subgroups: A1 shell/UI-01–02; A2 UI-03–06 (project, communication, My Work and task); A3 UI-07–08; A4 UI-09–10. Review each subgroup against its acceptance criteria before extending it. The visual workflow builder, advanced capacity planning and unrestricted dashboard customization are not prerequisites for these first surfaces.

## Supporting flows required by the first slice

These are essential states/components of the relevant batch, not another large screen-generation target. A polished overview cannot substitute for them.

| Flow | Required variants |
|---|---|
| Internal access | Invitation accept/expired/revoked, login, session expired, no access, logout; no public signup |
| First use | No assigned teams/projects, profile/timezone setup, first project creation with owner and template/blank choice |
| Quick execution | Create/edit task, assign, set priority/date, submit evidence, review/change request, failed upload/save and conflict |
| Coordination | Inbox read/unread/action needed, mention picker, blocker, handover acknowledgment and internal update draft/post |
| Publication | Nothing published, draft/preview, permission failure, stale preview, publish confirmation, revoked/expired link |
| Recovery | Empty/no matches, partial load, offline, access removed, archived/read-only and retry without duplicate action |

Reuse shared forms, sheets and detail states from [03 Design system](03-design-system.md). All supporting variants must be reachable using keyboard and touch. Create/edit is permission-scoped and can be omitted when unauthorized, but an authorized first user must be able to complete the full flow.

## Subsequent screen groups

| Group | Candidate surfaces |
|---|---|
| B Work | Kanban, task creation, inbox, triage, daily check-in, weekly update, calendar, saved views, bulk actions |
| C Planning | Milestone detail, Gantt/timeline, dependencies, workflow builder, execution run, approval queue, template library |
| D Knowledge | Wiki home, doc editor, SOP detail, linked records, search, files, decision log, meeting notes |
| E Clients | Client directory/profile, requests, scope/change request, deliverables, approval, report history |
| F Finance | Overview, transactions, expense detail/draft/approval, invoice, payment, budget, project margin, export |
| G Assets | Registry, asset detail, assignment/return, maintenance, renewal, purchase request, QR label |
| H Management | Business units, invitations/users, roles, team settings, vendor records, idea intake/triage, goals, reports |
| I Integrations | API tokens, MCP/CLI setup, agent registry, GitHub mapping, webhook history, audit, system status |

## Navigation and proposed route conventions

Internal shell: Overview / My Work / Inbox / Projects / Updates / Calendar; Teams; Operations (Workflows, Clients); Resources (Finance, Assets, Knowledge); Reports; Integrations; Settings. Role and team scope determine visibility. Mobile Home / Work / Projects / Inbox / More.

This is the full information architecture, not a requirement to expose every destination on day one. Render only enabled and authorized modules; core daily-work destinations stay stable. Team/project switchers and filter chips make current scope explicit. Selecting a team changes scope, not identity or authorization. Finance and administrative destinations require their own grants. The client page has its own presentation and never inherits internal navigation or a global workspace search.

| User context | Landing emphasis | Secondary access |
|---|---|---|
| Owner/manager | Attention, decisions, portfolio and latest team updates | Finance only if permitted, reports, operational modules |
| Member | Today's work, assignments, blockers and check-in | Participating projects/teams, knowledge, own preferences |
| Operations/finance | Assigned approvals, operational records and renewals | Project context within existing grants |
| Client link | Current published stage, update, deliverables and next action | Approved history/contact/download only |

Illustrative routes (not current endpoints): /app, /app/projects, /app/projects/:id, /app/projects/:id/updates, /app/tasks/:id, /app/teams/:id, /app/projects/:id/client, /p/:token. Use stable opaque IDs and deep links; never treat URL identifiers as authorization. Avoid duplicating the same records across route implementations.

URL-driven selection and filters SHOULD survive refresh and browser Back where safe. Do not place secrets or confidential filter content in shareable query strings. Opening a detail directly uses the same component/service as opening its drawer; closing a contextual detail returns to the prior authorized list. Permission is rechecked on direct navigation and after session/membership changes, not inferred from a visible menu item.

## Screen specification template

Each screen spec records purpose, persona, permission, route, source query/version, primary action, layout variants, component list, filter/sort, state transitions, empty/loading/error/stale states, mobile interaction, accessibility, privacy-safe telemetry, acceptance tests, and annotated reference screenshots. Record which choices are confirmed versus proposed. Include one realistic long-content fixture and one failure/permission scenario, not only a populated happy path. Mock data must be synthetic. Record the approved design reference and version in existing design/evidence folders if available; missing references must be declared rather than invented.

## Done for a UI batch

The enforcing gate is the owned workflow: `admin-dashboard` (internal) or `design-taste` (client page) critique, then `ui-validation` with `ui-audit check` at the agreed widths; Apple-inspired findings from [11 Apple-inspired design review](11-apple-design-review.md) are recorded within that review, not as a separate gate; critical accessibility failures resolved; design tokens approved; all named variants reviewed; realistic fixtures; no overflow; usable keyboard/touch; permission errors explicit; loading/empty states present; visual evidence at agreed widths; feedback incorporated; implementation only after design review. Do not claim production quality from a static concept alone.

