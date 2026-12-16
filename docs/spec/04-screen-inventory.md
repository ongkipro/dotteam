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

Illustrative routes (not current endpoints): /app, /app/projects, /app/projects/:id, /app/projects/:id/updates, /app/updates, /app/tasks/:id, /app/teams/:id, /app/settings/members, /app/settings/roles, /app/projects/:id/client, /p/:token. Use stable opaque IDs and deep links; never treat URL identifiers as authorization. Avoid duplicating the same records across route implementations.

Synchronization boundaries for shared destinations (derived from `docs/spec/02` §Project communication operating model, `docs/spec/06` §Identity, access and record lifecycle, and `docs/spec/09` Batch 02):
- **Updates (`/app/updates` vs `/app/projects/:id/updates`):** top-level `/app/updates` is an authorized cross-project roll-up plus the person-scoped Daily Check-in and Weekly Summary view backed by the exact same Update and Check-in records, whether authored in `UI-04` (`/app/projects/:id/updates`) or via `/app/updates` (preventing duplicate reporting per `docs/spec/09` Batch 02).
- **Teams vs Organization Administration (`/app/teams/:id` vs `/app/settings/*`):** `/app/teams/:id` (`UI-07`) owns team-level operational coordination (assigned work, blockers, handovers, workload), while organization-wide invitations, role grants, and member suspension/offboarding live under `Settings` (`/app/settings/members`, `/app/settings/roles`) so no active project is left without an accountable owner (urgent security suspension places ownerless projects `On hold` with a `needs-owner` action per `docs/spec/06`).

URL-driven selection and filters SHOULD survive refresh and browser Back where safe. Do not place secrets or confidential filter content in shareable query strings. Opening a detail directly uses the same component/service as opening its drawer; closing a contextual detail returns to the prior authorized list. Permission is rechecked on direct navigation and after session/membership changes, not inferred from a visible menu item.

## Screen-level composition and reference contract

The [candidate UI reference library](../../design/refs/README.md) identifies exact official product pages and an original layout study. Apply these as visual research, not approved screenshots. The canonical tokens are in spec 03, interaction/business rules in specs 02, 05 and 07, and scenario IDs in spec 12. The following screen contracts specify the design job and navigation; they do not introduce a second set of requirements.

| Screen | Primary layout / secondary pattern | Required reading order and primary action | Route candidate and acceptance |
|---|---|---|---|
| UI-01 | Linear shell; monday portfolio | Scope + period → attention/decisions → 3–4 relevant metrics → projects → updates. Member: next work → blockers → check-in. Open highest-priority action. | /app; AC-03, AC-14–17 |
| UI-02 | Attio table; Linear project list | Search/filter → list/cards → owner, health reason, next milestone, date → detail. Create project for granted role. | /app/projects; AC-01, AC-14, AC-17 |
| UI-03 | Linear project overview; monday milestone strip | Project identity and accountable owner → health + verified progress basis → current focus → next milestone/action → recent update → tabs. Open next action or post update. | /app/projects/:id; AC-03–06, AC-15, AC-17 |
| UI-04 | Basecamp updates; Linear chronology | Project context → pinned decision/current blockers → chronological update threads → composer; link task/evidence. Post update, mention or offer handover. | /app/projects/:id/updates; AC-04, AC-14, AC-17 |
| UI-05 | Linear My Issues; ClickUp grouped views | Today/upcoming/overdue/backlog → priority/deadline/status → task quick actions → detail. Start eligible task. | /app/work; AC-03, AC-14, AC-16–17 |
| UI-06 | Attio record preview; Trello task card | Title/status/priority → owner/dates → acceptance/checklist → blockers/dependencies → evidence → activity. Submit review or request changes by role. | /app/tasks/:id; AC-03, AC-05, AC-16–17 |
| UI-07 | monday portfolio; ClickUp team grouping | Team scope → assigned work/blockers → project handovers → members → workload basis. Acknowledge handover or assign work. | /app/teams/:id; AC-01–04, AC-14, AC-17 |
| UI-08 | monday timeline; Process Street steps | Project milestone basis → current stage/owner → ordered dates/dependencies → blocked/review states → evidence. Open stage detail. | /app/projects/:id/workflow or timeline; AC-05–06, AC-10, AC-17 |
| UI-09 | Original editorial landing; client-oriented presentation | Brand and project → published status/time → phase/progress basis + planned delivery → journey → latest update/approved media → next action/contact. Read; optional print. | /p/:token; AC-07–09, AC-CJ-01–10, AC-17 |
| UI-10 | Attio-style editor; focused preview | Publication status → select allowed fields/revisions → edit summary → preview exact draft → explicit publish/revoke → history. Preview first. | /app/projects/:id/client; AC-07–09, AC-CJ-03–05, AC-17 |

Screen routes are proposed and may be adjusted when the router contract is implemented. In a review prototype, unavailable destinations must be visibly deferred or omitted; no fake success. First two screens belong to TASK-010/011 and A1; future reference coverage is not permission to start their implementation.

## Navigation and end-to-end user flow maps

These diagrams are design communication aids derived from existing requirements, not executable state machines. Arrows indicate intended navigation/action paths; eligibility and failure rules remain in the canonical functional, publication and security specs. Use the same record and IDs in every view; navigation is not authorization. Client route and internal route are separate.

```mermaid
flowchart TD
  I[Invite / sign in] --> A{Active authorized membership?}
  A -->|No| E[Neutral denial or recovery]
  A -->|Yes| O[UI-01 Workspace overview]
  O --> W[UI-05 My Work]
  O --> P[UI-02 Project directory]
  O --> T[UI-07 Team workspace]
  O --> N[Inbox / search]
  W --> D[UI-06 Task detail]
  P --> H[UI-03 Project overview]
  T --> H
  N --> D
  N --> H
  H --> D
  H --> U[UI-04 Project updates]
  H --> M[UI-08 Workflow / timeline]
  H --> C[UI-10 Client editor if granted]
  C --> V[Preview exact draft]
  V --> B[Explicit authorized publish]
  B --> R[Publication receipt]
  H --> LM[Separate authorized share-link management]
  LM -.-> L[Client link request]
  K[Client opens unlisted URL] --> L
  L --> G{Active link and available approved publication?}
  G -->|Yes| S[UI-09 Published client journey]
  G -->|No| X[Neutral unavailable state]
  S -->|next request| L
```

Desktop/tablet detail can open in a drawer; direct links render the same record in a full view. Mobile uses Home/Work/Projects/Inbox/More, contextual Back and full-screen details or sheets. More exposes authorized resources and settings; it must never act as a permission grant. A client has no internal navigation even if the client URL is opened in the same browser as a staff session.

```mermaid
flowchart TD
  R[Brief / request] --> P[Project and baseline]
  P --> Q[Prioritized task / assignee]
  Q --> W[Ready / In progress]
  W --> B{Required blocker?}
  B -->|Yes| K[Record owner and next action]
  K --> L[Resolve blocker]
  L --> W
  B -->|No| E[Evidence and acceptance checklist]
  E --> S[Submit for review]
  S --> C{Authorized review}
  C -->|Changes requested| W
  C -->|Accepted, criteria satisfied, and no required open blocker| D[Done]
  D --> J{Eligible milestone with required criteria and independent approval?}
  J -->|Yes| M[Verify milestone]
  J -->|"No: milestone stays unverified"| U[Recompute summary and progress]
  M --> U
  U --> Z[Post structured update when needed]
  Z --> H[Optional cross-team handover]
  Z --> V[Optional client draft]
  H --> A{Receiver acknowledges?}
  A -->|Changes requested| H
  A -->|Acknowledged| N[Next eligible work]
```

```mermaid
flowchart TD
  I[Internal task / milestone / evidence] --> D[Client draft: allowlisted fields and pinned assets]
  D --> P[Preview exact draft and source revisions]
  P --> G{Authorized publish and unchanged basis?}
  G -->|No| F[Conflict / denial: prior publication remains]
  F --> D
  G -->|Yes| S[Immutable published snapshot]
  S --> T["Publication receipt; link management is separate"]
  T -. authorized share .-> K[Authorized active share link]
  L[Client requests unlisted link] --> A{Link and selected publication available?}
  K -. resolves on request .-> A
  A -->|Yes| C[Read-only client landing / print]
  A -->|No| X["Unavailable; no internal data"]
  I --> N[Later internal changes]
  N --> D
  N --> Q[Existing published version unchanged]
  K --> R[Authorized link revoke]
  S --> W[Authorized snapshot withdrawal]
  R --> Y[Next request rechecks link and publication]
  W --> Y
  C --> Y
  Y --> A
```

Publishing is not the same as granting access, and an active link is not proof that a usable publication exists. Rechecking the link and selected publication applies to subsequent page, asset and print/report requests; previously downloaded or saved files cannot be recalled. Revoking one link does not revoke another authorized link. Client viewing is not approval. A correction produces a new publication; withdrawal never silently falls back to an older version. A verified client action is optional and follows spec 05.

## Journey-to-screen crosswalk

Use these scripts for design walkthroughs and later browser tests. Every row points to existing acceptance scenarios; there is no new execution queue. Scope failure, unknown state and recovery are part of the review, not separate decorative screens.

| Journey / actor | Entry → path → outcome | Failure or alternate path | Existing acceptance |
|---|---|---|---|
| Invite/first use / owner + member | Invite → accept → profile/scope → UI-01 → authorized project | Expired/revoked invitation, no assigned projects, access denial | AC-01–02, AC-14 |
| Daily execution / member + reviewer | UI-01 → UI-05 → UI-06 → evidence → review → UI-03/04 update | Unassigned triage, required blocker, changes requested, conflict or reopen | AC-03–05, AC-16 |
| Cross-team coordination / leads | UI-03/07 → UI-04 offer handover → inbox → receiver review → acknowledge → next task | Receiver requests changes; unread/read does not acknowledge | AC-04, AC-14 |
| Project planning / manager | UI-02 create → UI-03 brief/owner → UI-08 milestones → assignment | Duplicate/invalid field, cyclic dependency, scope change and unknown progress | AC-01, AC-05–06, AC-10 |
| Publish / manager + client | UI-03 → UI-10 draft/preview → publish → UI-09 via active link | Stale preview, revoked link, withdrawn snapshot, inaccessible asset, no publication | AC-07–09, AC-CJ-01–10 |
| Knowledge/SOP / authorized member | Knowledge → search → document revision → linked task or workflow run | Archived/forbidden doc, failed step, missing input | AC-10, AC-14 |
| Expense / finance + approver | Finance list → draft → submit → authorized approval → record actual payment → report | Rejection, self-approval denied, partial payment, correction, duplicate import | AC-12, AC-15 |
| Asset / operations | Asset register → assign → return → reassign → history; renewal reminder | Conflicting custody, failed upload, no automatic purchase | AC-13 |
| Report / owner or scoped member | Overview → scope/period → metric drill-down → report/print | Stale/unknown/partial data; restricted totals and exports | AC-14–15 |
| Agent / authorized human | Integration setup → scoped read/draft → human review → committed update | Revoked scope, stale version, idempotent retry, provider failure | AC-11, AC-18 |
| Offboard / owner | Members → suspend/remove → transfer responsibilities → next protected request denied | Prior downloaded copies cannot be recalled; pending jobs recheck scope | AC-02, AC-14, AC-16 |

Common design proof: narrow/wide screenshots using synthetic records; keyboard/touch path; visible selected state, source context, pending/saved/rejected outcome and recovery. AC-17 applies to every enabled UI surface. AC-19/20 remain runtime/operations gates, not visual prototype claims.

## Prototype import / Google AI Studio handoff

A separate interactive frontend prototype may use synthetic data to explore the journeys. It is a research/design artifact, not the production repository or a substitute for TASK-010/011. Do not import directly into main, execute the production queue, create cloud resources, add real data or bypass DEC-005/006. Export only with owner authorization; review the actual source, dependency/license inventory, routes, state ownership, UI-01–10 mapping, visual evidence, dead actions, role simulation and publication isolation before selecting reusable components. The canonical Cloudflare architecture and task queue remain unchanged. If no export is available, record that limitation and use original references rather than claiming the live preview has been audited.

## Screen specification template

Each screen spec records purpose, persona, permission, route, source query/version, primary action, layout variants, component list, filter/sort, state transitions, empty/loading/error/stale states, mobile interaction, accessibility, privacy-safe telemetry, acceptance tests, and annotated reference screenshots. Record which choices are confirmed versus proposed. Include one realistic long-content fixture and one failure/permission scenario, not only a populated happy path. Mock data must be synthetic. Record the approved design reference and version in existing design/evidence folders if available; missing references must be declared rather than invented.

## Done for a UI batch

The enforcing gate is the owned workflow: `admin-dashboard` (internal) or `design-taste` (client page) critique, then `ui-validation` with `ui-audit check` at the agreed widths; Apple-inspired findings from [11 Apple-inspired design review](11-apple-design-review.md) are recorded within that review, not as a separate gate; critical accessibility failures resolved; design tokens approved; all named variants reviewed; realistic fixtures; no overflow; usable keyboard/touch; permission errors explicit; loading/empty states present; visual evidence at agreed widths; feedback incorporated; implementation only after design review. Do not claim production quality from a static concept alone.

