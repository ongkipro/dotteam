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
| First use | No assigned teams/projects, profile setup (fixed `Asia/Jakarta` WIB organization timezone per [DEC-013](../../DECISIONS.md)), first project creation with owner and template/blank choice |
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
| F Finance | Overview, `IDR`-primary ledger entries, direct-post expense/receipt/refund detail, `owner`-only append-only correction requests, invoice draft/issue/void, payment allocation, budget, project margin, export ([DEC-016](../../DECISIONS.md), [DEC-021](../../DECISIONS.md); disabled behind module registry during Wave 1 per [DEC-018](../../DECISIONS.md)) |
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

| Screen | Primary layout / secondary pattern ([DEC-019](../../DECISIONS.md)) | Required reading order and primary action | Route candidate and acceptance |
|---|---|---|---|
| UI-01 | `Linear` (white-canvas adaptation); `shadcn/ui` + `Attio`/`Twenty` summary | Scope + period → attention/decisions → 3–4 relevant metrics → projects → updates (disabled Wave 1 modules such as Finance omitted per [DEC-018](../../DECISIONS.md)). Member: next work → blockers → check-in. Open highest-priority action. | /app; AC-03, AC-14–17 |
| UI-02 | `shadcn/ui` + `Attio`/`Twenty` table & peek drawer; `Linear` project properties | Search/filter → list/cards → owner, health reason, next milestone, date → detail. Create project for granted role. | /app/projects; AC-01, AC-14, AC-17 |
| UI-03 | `Linear` (white-canvas) project overview & weighted milestones; `Basecamp` contextual project home | Project identity and accountable owner → deterministic WIB base health + 1-line factual reason (plus override attribution & 7-day expiry when active per [DEC-022](../../DECISIONS.md)) + verified progress basis → current focus → next milestone/action → recent update → tabs. Open next action or post update. | /app/projects/:id; AC-03–06, AC-15, AC-17 |
| UI-04 | `Basecamp` contextual project updates & handover cards; `Linear` chronology | Project context → pinned decision/current blockers → chronological update threads & handover cards (sender keeps custody until receiver `Acknowledge`, `24h` WIB escalation per [DEC-022](../../DECISIONS.md)) → composer; link task/evidence. Post update, mention or offer handover. | /app/projects/:id/updates; AC-04, AC-14, AC-17 |
| UI-05 | `Linear` (white-canvas) priority queue & My Work; `shadcn/ui` + `Attio`/`Twenty` dense list | Today/upcoming/overdue/backlog → priority/deadline/status → task quick actions → detail. Start eligible task. | /app/work; AC-03, AC-14, AC-16–17 |
| UI-06 | `shadcn/ui` + `Attio`/`Twenty` right-hand peek drawer & structured record properties | Title/status/priority → owner/dates → acceptance/checklist → blockers/dependencies → evidence (`>= 1` ready item mandatory before `In review` per [DEC-022](../../DECISIONS.md)) → activity. Submit review or Reviewer-only `Done` / `Request Changes`. | /app/tasks/:id; AC-03, AC-05, AC-16–17 |
| UI-07 | `Linear` multi-team properties; `shadcn/ui` + `Attio`/`Twenty` scoped table | Team scope → assigned work/blockers → project handovers → members → workload basis. Acknowledge handover or assign work. | /app/teams/:id; AC-01–04, AC-14, AC-17 |
| UI-08 | Standalone multi-division `Process Street` numbered linear ordered step checklist & `Linear` weighted milestones (retiring `n8n` node canvas per [DEC-023](../../DECISIONS.md); 100% independent of `FR-09` docs with optional `nullable doc_id`, own `WorkflowVersion` `pinned_version`, flexible R2/URL/checklist evidence across all non-dev & dev divisions, and `nullable project_id` project or team/org scope per [DEC-028](../../DECISIONS.md)); `Apple HIG` mobile vertical stage list | Project or team/org scope & active run `WorkflowVersion` `pinned_version` → numbered ordered steps (left) + built-in instructions, optional linked doc, flexible evidence, and division approval (right) → blocked/review states. Open stage detail. | /app/projects/:id/workflow, /app/workflows, or timeline; AC-05–06, AC-10, AC-17 |
| UI-09 | `Attio Changelog` + `Dub Changelog` pure-white Editorial Milestone & Release Log ([DEC-024](../../DECISIONS.md); `#FFFFFF` + `#4F46E5`, zero internal admin chrome; `SharedStatus` rejected; [05 Client Journey](05-client-journey.md) functional contract binding) | Brand and project → published status/time (or honest `Awaiting update` after `> 7` days WIB without auto-publish) → phase/progress basis (`Finite` weighted milestone % vs `Retainer` Period KPI Targets vs Actuals hiding `0–100%` bar) + planned delivery → journey → latest update/approved media → next action/contact. Wave 1 read-only unlisted link + browser `Print PDF`. | /p/:token; AC-07–09, AC-CJ-01–10, AC-17 |
| UI-10 | `shadcn/ui` + `Attio`/`Twenty` internal publish editor previewing the [DEC-024](../../DECISIONS.md) `Attio Changelog` + `Dub Changelog` editorial client snapshot (`requiresOwnerApproval` publish gate per [DEC-020](../../DECISIONS.md)) | Publication status → select allowed fields/revisions → edit summary & log `manually recorded external approval` → preview exact draft → explicit publish/revoke (plus archive default revocation or `30`-day default / `90`-day max `Final Handover` expiry) → history. Preview first. | /app/projects/:id/client; AC-07–09, AC-CJ-03–05, AC-17 |

Screen routes are proposed and may be adjusted when the router contract is implemented. Unavailable or disabled Wave 1 destinations must be visibly deferred or omitted; no fake success. Tokens, locale, and shell baseline were established in TASK-010 ([DEC-009](../../DECISIONS.md)), and standalone static HTML prototypes (`TASK-011`) were retired under [DEC-018](../../DECISIONS.md) so `UI-01` and `UI-02` verify directly on real responsive React/Vite application shells in Batch 01; future reference coverage is not permission to start unscheduled module implementation.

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
| Daily execution / member + reviewer | UI-01 → UI-05 → UI-06 → attach `>= 1` ready evidence item → `In review` → Reviewer `Done` sign-off → once-daily WIB auto-populated check-in ([DEC-022](../../DECISIONS.md)) | Unassigned triage, missing evidence blocks `In review`, `Staff` self-`Done` denied (`403`), required blocker, `Request Changes` preserves prior evidence, conflict or reopen | AC-03–05, AC-16 |
| Cross-team coordination / leads | UI-03/07 → UI-04 offer handover → inbox → receiver review → acknowledge → next task | Sender retains custody while `Offered`/`Changes Requested`; `> 24h` WIB unacknowledged escalates to leadership Inbox; unread/read does not acknowledge ([DEC-022](../../DECISIONS.md)) | AC-04, AC-14 |
| Project planning / manager | UI-02 create → UI-03 brief/owner & deterministic WIB health → UI-08 milestones → two-track `In-Scope` vs `Out-of-Scope` triage ([DEC-023](../../DECISIONS.md)) | Duplicate/invalid field, cyclic dependency, `Out-of-Scope` `ScopeChange` denied without `owner` when `requiresOwnerApproval = true` ([DEC-020](../../DECISIONS.md)), unknown progress | AC-01, AC-05–06, AC-10 |
| Publish / manager + client | UI-03 → UI-10 draft/preview → publish → UI-09 via active link | Stale preview, revoked link, withdrawn snapshot, inaccessible asset, no publication | AC-07–09, AC-CJ-01–10 |
| Knowledge & standalone Workflow / authorized member | Independent `FR-09` Knowledge (`Notion Docs/Wikis` without DB builder) → search → versioned doc → optional linked task; OR standalone `FR-08` multi-division `Workflow` (`Process Street` linear checklist with own built-in instructions, own `WorkflowVersion` `pinned_version`, flexible R2/URL/checklist evidence, optional `nullable doc_id`, and `nullable project_id` project or team/division/org scope per [DEC-023](../../DECISIONS.md) and [DEC-028](../../DECISIONS.md)) | Archived/forbidden doc, standalone workflow runs with zero `FR-09` doc and/or `project_id = NULL`, `v2` template edit does not mutate active `v1` run without audited opt-in, failed step, missing flexible evidence/input | AC-10, AC-14 |
| Expense / finance + `owner` (`Paduka`) | 2-tab pure-white Finance view ([DEC-025](../../DECISIONS.md)): Tab 1 `Mercury Accounting` `Cash Ledger` + `Attio`/`Twenty` Side Peek Drawer (`Finance` operator records direct-post `Recorded` `amount_idr` entry with Wise transaction-date FX assist or bank-settled `IDR` override + receipt PDF preview) → separate *termin* payment allocation (`Unpaid → Partial → Paid`, anti-over-allocation) → optional `owner`-only append-only correction; Tab 2 `Ramp Budget` (`Total Budget` vs `Actuals` vs `Committed` + orange `Overage`) & separate `Estimated Project Gross Margin` report | `Staff` denied (`403 FORBIDDEN`) on ledgers/contracts/salaries/invoices/budgets/margins (`UI-09` exposes `0%` internal costs); unilateral `Director`/`CTO` strategic `Budget` approval (`requiresOwnerApproval = true`) or `Recorded` correction approval denied (`403 FORBIDDEN`); `owner` self-correction requires mandatory audit reason; `Invoice` issue creates zero cash movement; `Void` requires linked reversing record + audit reason; Wise outage saves with `pending_fx_sync`; over-allocation & duplicate import rejected ([DEC-016](../../DECISIONS.md), [DEC-021](../../DECISIONS.md), [DEC-025](../../DECISIONS.md)) | AC-12, AC-15 |
| Asset / operations | Tabbed pure-white `Attio`/`Twenty` + `shadcn/ui` registry (`Physical Assets`, `Digital Subscriptions / Domains`, `Procurement`) + Side Peek Drawer ([DEC-026](../../DECISIONS.md), disabled in Wave 1 per [DEC-018](../../DECISIONS.md)) → `Assign` → `Return + physical condition inspection + Acknowledge` (mandatory before reassignment & normal offboarding) → immutable custody history; `H-30` & `H-7` WIB Inbox renewal alerts (`used_seats <= seat_capacity`, `vault_pointer_only`); `Requested → Approved → Ordered → Received / Canceled` idempotent procurement | Overlapping physical custody rejected, `Staff` denied (`403 FORBIDDEN`) on unilateral assignment or procurement approval (own-custody read only), unilateral `Director`/`CTO` strategic procurement approval (`requiresOwnerApproval = true`) denied (`403`), zero auto-created `Recorded` cash entries on renewal alerts, passwords/API keys/tokens strictly rejected (`vault_pointer_only`), duplicate asset creation on `Received` prevented ([DEC-026](../../DECISIONS.md)) | AC-13 |
| Report / owner or scoped member | Overview → scope/period → metric drill-down → report/print | Stale/unknown/partial data; restricted totals and exports | AC-14–15 |
| Agent / authorized human | Pure-white `Attio`/`Twenty` + `shadcn/ui` table & Side Peek Drawer paired with `Vercel Activity Log` (`Web`/`CLI`/`MCP`/`GitHub` actor/transport rows) and `GitHub Status Checks` evidence badges (zero floating AI chatbots per [DEC-027](../../DECISIONS.md)) → scoped read, side-effect-free CLI `--dry-run`, or proposal-only `draft_proposed` → explicit human review → committed update (`expectedVersion` + `24h` idempotency window) | Next-request D1 revocation across all transports (zero KV grace period), `403 FORBIDDEN` on agent task `Done` / milestone / baseline / client publish / finance correction / role / purge actions, untrusted retrieved content prompt-injection blocked, `HMAC-SHA256` + `delivery_id` GitHub evidence never auto-`Done`/auto-publish, 100% deterministic core fallback when AI is off ([DEC-027](../../DECISIONS.md)) | AC-11, AC-18 |
| Offboard / owner | Members → suspend/remove → transfer responsibilities → next protected request denied | Prior downloaded copies cannot be recalled; pending jobs recheck scope | AC-02, AC-14, AC-16 |

Common design proof: narrow/wide screenshots using synthetic records; keyboard/touch path; visible selected state, source context, pending/saved/rejected outcome and recovery. AC-17 applies to every enabled UI surface. AC-19/20 remain runtime/operations gates, not visual prototype claims.

## Prototype import / Google AI Studio handoff

A separate interactive frontend prototype may use synthetic data to explore the journeys. It is a research/design artifact, not the production repository or a substitute for accepted A1a tokens ([DEC-009](../../DECISIONS.md)) and real React/Vite UI verification ([DEC-018](../../DECISIONS.md)). Do not import directly into main, execute the production queue, create cloud resources, add real data or bypass DEC-005/006. Export only with owner authorization; review the actual source, dependency/license inventory, routes, state ownership, UI-01–10 mapping, visual evidence, dead actions, role simulation and publication isolation before selecting reusable components. The canonical Cloudflare architecture and task queue remain unchanged. If no export is available, record that limitation and use original references rather than claiming the live preview has been audited.

## Screen specification template

Each screen spec records purpose, persona, permission, route, source query/version, primary action, layout variants, component list, filter/sort, state transitions, empty/loading/error/stale states, mobile interaction, accessibility, privacy-safe telemetry, acceptance tests, and annotated reference screenshots. Record which choices are confirmed versus proposed. Include one realistic long-content fixture and one failure/permission scenario, not only a populated happy path. Mock data must be synthetic. Record the approved design reference and version in existing design/evidence folders if available; missing references must be declared rather than invented.

## Done for a UI batch

The enforcing gate is the owned workflow: `admin-dashboard` (internal) or `design-taste` (client page) critique, then `ui-validation` with `ui-audit check` at the agreed widths; Apple-inspired findings from [11 Apple-inspired design review](11-apple-design-review.md) are recorded within that review, not as a separate gate; critical accessibility failures resolved; design tokens approved; all named variants reviewed; realistic fixtures; no overflow; usable keyboard/touch; permission errors explicit; loading/empty states present; visual evidence at agreed widths; feedback incorporated; implementation only after design review. Do not claim production quality from a static concept alone.
