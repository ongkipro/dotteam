# 01 — Product Direction and Benchmark

[Back to index](../PRD.md)

## Problem and goal

Project communication scattered among chat, documents, spreadsheets and terminal sessions creates unclear ownership, duplicated reports, invisible blockers and lost decisions. DotTeam MUST connect context and execution so internal teams, owners and authorized AI agents share current information. Client transparency is an optional per-project output, not a separate SaaS product.

## Users and jobs

| Persona | Job to be done |
|---|---|
| Owner | See portfolio health, cash and risks; make decisions |
| Manager / team lead | Assign and prioritize; resolve blockers; coordinate teams |
| Member | Know today's work, share progress, submit evidence |
| Finance / operations | Maintain controlled business records |
| AI agent | Retrieve authorized context, draft updates and execute scoped actions |
| Client | Open a no-account link to understand delivery and next steps |

Single private organization with multiple business units, teams and projects; users can belong to multiple teams and have scoped roles. No public signup, tenant billing, SaaS onboarding or marketplace. A small public brand page is optional, not a priority.

The project is the main coordination boundary. Team membership, project participation and permission to read finance are distinct concepts; a user joining another team must not inherit unrelated confidential records. An owner/lead dashboard and a member dashboard use the same authorized records but answer different questions. Client delivery is optional: an internal-only project still supports the complete execution and communication loop.

## Benchmark adoption matrix

References below are product inspiration, not a verified parity matrix or a promise to reproduce proprietary features. Recheck specific capabilities and licensing before implementation.

| Benchmark | Adopt | Simplify / avoid |
|---|---|---|
| [Monday.com](https://monday.com/) | Visual benchmark of the internal app per [DEC-053](../../DECISIONS.md): status marks, groups, lane heads. Also portfolio, connected boards concept, timeline, cross-team workload, templates, dashboard widgets, automation | Excess color, cell grid, unrestricted board configuration |
| [Linear](https://linear.app/) | Compact sidebar, typography, inbox, triage, My Work, priority, project updates, health, cycles, detail panels, keyboard navigation | Engineering-only terminology, monochrome-only appearance |
| [ClickUp](https://clickup.com/) | Tasks/subtasks/checklists, custom statuses and fields, dependencies, assigned comments, recurring tasks, saved views, reporting, workload | Deep nesting, all controls visible at once |
| [Trello](https://trello.com/) | Drag/drop Kanban, labels, quick add, readable cards, board filters, templates | Flat data without project relationships |
| [Notion](https://www.notion.com/) | Cluster E (`Batch 06`) SOP & Knowledge UI benchmark per [DEC-023](../../DECISIONS.md): clean left folder/outline tree, centered white versioned SOP reading/editor view, and linked-task/revision inspector | Unbounded free-form user database/schema builders (explicitly excluded per [DEC-023](../../DECISIONS.md)) |
| [Basecamp](https://basecamp.com/) | Project home, message boards, async check-ins, files, calendar, project updates, uncertainty-aware progress | Unstructured chat as primary record |
| [Asana](https://asana.com/) | Goals, milestones, dependency planning and timeline | Excessive planning layers |
| [Attio](https://attio.com/) | Relational data tables, inline edit, filters, avatars, record drawer | Generic CRM customization surface |
| [Teamwork](https://www.teamwork.com/) | Client delivery, project budget, costing, resource allocation, profitability | Full professional-services automation |
| [Attio Changelog](https://attio.com/changelog) | Accepted `#5` (`UI-09`, `Batch 04`) Client Project Journey visual benchmark per [DEC-024](../../DECISIONS.md): pure-white Editorial Milestone & Release Log typography, dated entries, and calm reading cadence on `#FFFFFF` + `#4F46E5` | Marketing site navigation or public product-marketing promotions |
| [Dub Changelog](https://dub.co/changelog) | Accepted `#5` (`UI-09`, `Batch 04`) Client Project Journey visual benchmark per [DEC-024](../../DECISIONS.md): vertical editorial release timeline rail, crisp visual deliverable cards, and scannable release badges with zero admin chrome | Public SaaS signup CTAs or uncurated live feeds |
| [ManyRequests](https://www.manyrequests.com/) | Historical feature-scope comparison only (client requests, deliverables); login portal excluded per [DEC-019](../../DECISIONS.md) and [DEC-024](../../DECISIONS.md) | Mandatory account for read-only progress; not an accepted visual benchmark |
| [SharedStatus](https://sharedstatus.com/) | Historical concept note only (unlisted no-login progress sharing); visual layout explicitly rejected on 2026-12-19 per [DEC-019](../../DECISIONS.md) and permanently replaced by `Attio Changelog` + `Dub Changelog` ([DEC-024](../../DECISIONS.md)) | Expose raw internal project; rejected as visual benchmark for Client Journey (#5) |
| [Statusbrew](https://statusbrew.com/) | Historical feature-scope comparison only; live report widgets excluded per [DEC-019](../../DECISIONS.md) and [DEC-024](../../DECISIONS.md) | Social scheduling suite; live uncurated widgets; not an accepted visual benchmark |
| [Vercel](https://vercel.com/) | Cluster F (`FR-07`, `FR-15`, `FR-16`) chronological [Vercel Activity Log](https://vercel.com/docs/activity-log) actor/transport (`Web` / `CLI` / `MCP` / `GitHub`) event rows and status inspection adapted onto DotTeam's pure-white `Attio`/`Twenty` + `shadcn/ui` tables and Side Peek Drawer ([DEC-027](../../DECISIONS.md)) | Developer-only dashboard or unverified "green connected" badges |
| [Mercury Accounting](https://mercury.com/accounting-integrations) | Accepted `#6` (`FR-11`, `Batch 07`) Operational Finance Tab 1 (`Cash Ledger`) visual benchmark per [DEC-025](../../DECISIONS.md): pure-white spreadsheet ledger, right-aligned tabular `Nominal IDR` (`amount_idr`) primary column, foreign-currency badge, and `Receipt` column paired with DotTeam's `Attio`/`Twenty` + `shadcn/ui` Side Peek Drawer | Corporate bank feeds, live bank auto-sync, or card issuing |
| [Ramp Budget](https://ramp.com/budgets) | Accepted `#6` (`FR-11`, `Batch 07`) Operational Finance Tab 2 (`Budget vs Actuals & Utilization`) visual benchmark per [DEC-025](../../DECISIONS.md): `2026 Budget` pure-white layout separating `Total Budget`, `Spent / Actuals`, and `Committed`, `% Spent`, monthly `Jan`–`Dec` bars, and expandable Division/Project/Category rows with `Remaining` vs orange `Overage` | Corporate credit card issuing, card auto-freeze, live bank feeds, and SMS card bots |
| [Stripe](https://stripe.com/) | Historical feature-scope comparison only; visual layout explicitly rejected on 2026-12-19 per [DEC-019](../../DECISIONS.md) and permanently replaced by `Mercury Accounting` + `Ramp Budget` ([DEC-025](../../DECISIONS.md)) | Payment processing / accounting platform cloning; rejected as visual benchmark for Operational Finance (#6) |
| [ERPNext](https://erpnext.com/) | Finance records, expenses, procurement, assets | Full accounting, tax, payroll at launch |
| [Snipe-IT](https://snipeitapp.com/) | Cluster D (`Batch 07`, `FR-12`) functional custody & renewal workflow reference per [DEC-026](../../DECISIONS.md): non-overlapping `Checkout / Check-in (Return + condition inspection + Acknowledge)` physical custody and `Upcoming Renewals` (`H-30` / `H-7` WIB Inbox alerts) adapted onto DotTeam's pure-white `Attio`/`Twenty` + `shadcn/ui` tabbed tables and Side Peek Drawer | Legacy Bootstrap/AdminLTE visual chrome, statutory depreciation accounting, bulk warehouse stock ERP, or dedicated ITSM replacement |
| [n8n](https://n8n.io/) | Historical execution-log/retry concept reference only; visual node-wiring canvas builder retired for operational project workflows per [DEC-023](../../DECISIONS.md) | Arbitrary script execution and complex node-wiring visual canvas builders |
| [Process Street](https://www.process.st/) | Cluster E (`Batch 06`) Workflow UI benchmark per [DEC-023](../../DECISIONS.md) and [DEC-028](../../DECISIONS.md): standalone domain-agnostic multi-division `FR-08` numbered linear ordered step checklist 100% independent of `FR-09` docs (built-in step instructions, optional `nullable doc_id`, own `WorkflowVersion` `pinned_version`, flexible evidence across all non-dev & dev divisions, mobile vertical list, and `nullable project_id` project or team/division/org scope) | General-purpose process complexity, mandatory `FR-09` doc coupling, or heavy node-graph editors |
| [GitHub](https://github.com/) | Cluster F (`FR-07`, `FR-15`) CLI ergonomics (`dotteam --dry-run`), [GitHub Status Checks](https://docs.github.com/en/pull-requests/reference/status-checks) PR/commit/CI evidence badges, and `HMAC-SHA256` + `delivery_id`-deduplicated webhook evidence ([DEC-027](../../DECISIONS.md); passing CI is evidence only, never auto-`Done`, auto-milestone, or auto-publish) | Duplicate source control or auto-completing tasks/milestones on passing CI |
| [Slack](https://slack.com/) | Behavior reference for Messages per [DEC-054](../../DECISIONS.md): rooms, threads, mentions, unread position, notifications | Full real-time chat replacement, its look or brand |
| [Plane](https://plane.so/) | Open-source architecture and work-item concepts | Copy code without license review |

## Product DNA

Per [DEC-019](../../DECISIONS.md), internal workspace UI (`Batches 01–03`, `UI-01`..`UI-08`) consolidates onto **four primary job-focused visual and interaction references** adapted onto DotTeam's accepted white `#FFFFFF` + `#4F46E5` indigo A1a token system ([DEC-009](../../DECISIONS.md)):

1. **`shadcn/ui` + Attio / Twenty:** clean white data tables, status marks as a block instead of a pill ([DEC-053](../../DECISIONS.md)), structured record properties, and right-hand detail peek drawer preserving list context.
2. **Linear (white-canvas structural adaptation — never dark theme):** weighted project milestones, deterministic health (`On track` / `At risk` / `Off track`), priority queues, and multi-team project properties.
3. **Basecamp:** contextual single project home uniting threaded discussions, deliverables/files, tasks, handover cards, and auto-populated check-ins rather than detached chat rooms.
4. **Apple HIG / independent Apple Design Skill:** cross-cutting craft and accessibility review lens ([11 Apple-inspired design review](11-apple-design-review.md)) covering typographic hierarchy, `>= 44x44 CSS px` mobile touch targets, WCAG 2.2 AA contrast, and the 3-tier responsive shell.

Per [DEC-023](../../DECISIONS.md) and [DEC-028](../../DECISIONS.md), Cluster E (`Batch 06`, `FR-08`/`FR-09`/`FR-10`/`FR-14`) adds three lean white-canvas UI benchmarks on the same `#FFFFFF` + `#4F46E5` A1a baseline: (5A) `Twenty` / `Attio` + `shadcn/ui` Client Directory, Contacts & Request Triage drawer, (5B) `Notion Docs / Wikis` reading-focused SOP tree, centered white editor, and revision/linked-task inspector (**excluding** free-form user database/schema builders), and (5C) `Process Street` standalone domain-agnostic multi-division `FR-08` numbered linear ordered step checklist on the left plus built-in step instructions, flexible evidence (R2 file/photo/PDF, external URL, or checklist), and division-scoped approval on the right (100% independent of `FR-09` Knowledge/SOP docs with optional `nullable doc_id`, own `WorkflowVersion` `pinned_version`, and `nullable project_id` supporting both project-scoped and team/division/org-scoped runs; collapsing to a vertical list on mobile; **retiring `n8n`-style visual node-wiring canvas builders**).

Per [DEC-053](../../DECISIONS.md), `Monday.com` is the visual benchmark for status, color and grouping on internal screens, on top of these four references; per [DEC-054](../../DECISIONS.md), `Slack` is the reference for how conversations behave. Remaining products in the 21-product matrix (`ClickUp`, `Trello`, `Asana`, `Teamwork`, `Plane`, `n8n`, `ERPNext`) remain historical feature-scope comparison references only, not primary layout/chrome drivers (`Snipe-IT` informs Batch 07 functional `Checkout/Check-in` custody and `Upcoming Renewals` workflows inside DotTeam's `Attio`/`Twenty` + `shadcn/ui` tabbed white tables per [DEC-026](../../DECISIONS.md), rejecting Bootstrap chrome, statutory depreciation, and bulk warehouse stock ERP; `Vercel Activity Log` and `GitHub Status Checks` inform Cluster F chronological actor/transport audit rows and PR/CI evidence badges on DotTeam's `Attio`/`Twenty` + `shadcn/ui` tables and Side Peek Drawer per [DEC-027](../../DECISIONS.md), explicitly rejecting floating AI chat-bot widgets across operational screens and unverified "green connected" badges).

Per [DEC-024](../../DECISIONS.md), **#5 No-Login Client Project Journey (`UI-09`, Batch 04)** adopts a pure-white **Editorial Milestone & Release Log** composition combining **`Attio Changelog`** (`https://attio.com/changelog`) and **`Dub Changelog`** (`https://dub.co/changelog`) on DotTeam's `#FFFFFF` + `#4F46E5` A1a tokens ([DEC-009](../../DECISIONS.md)), with zero internal admin sidebar or office chrome — permanently replacing rejected `SharedStatus` (`ManyRequests` login portals and `Statusbrew` live widgets also remain excluded). Behavioral rules bind the `7`-day `Asia/Jakarta` WIB `Awaiting update` freshness threshold (zero auto-publish), `Retainer` Period KPI Targets vs Approved Actuals (hiding artificial `0–100%` bars) vs `Finite` weighted milestone percentages, Wave 1 strictly `Read-Only Unlisted Link` + browser `Print PDF` + `manually recorded external approval` honoring `requiresOwnerApproval` ([DEC-020](../../DECISIONS.md)), and post-archive default share-link revocation with optional bounded `30`-day default (`90`-day max) `Final Handover` expiry.

Per [DEC-025](../../DECISIONS.md), **#6 Operational Finance (`FR-11`, Batch 07 — disabled behind the capability/module registry in Wave 1 per [DEC-018](../../DECISIONS.md))** adopts a 2-tab pure-white visual composition on DotTeam's `#FFFFFF` + `#4F46E5` A1a tokens ([DEC-009](../../DECISIONS.md)), permanently replacing rejected `Stripe` (and retiring legacy `ERPNext` pre-approval expense chrome): **Tab 1 (`Cash Ledger`)** uses **`Mercury Accounting`** (`https://mercury.com/accounting-integrations`) pure-white spreadsheet tables (`Nominal IDR` primary column, foreign-currency Wise/settled FX badge, `Receipt` column) paired with DotTeam's `Attio`/`Twenty` + `shadcn/ui` Side Peek Drawer, while **Tab 2 (`Budget vs Actuals & Utilization`)** uses **`Ramp Budget`** (`2026 Budget` layout on `https://ramp.com/budgets`) separating `Total Budget`, `Spent / Actuals`, and `Committed` with monthly `Jan`–`Dec` comparison bars and expandable Division/Project/Category `Remaining` vs orange `Overage` rows (explicitly excluding corporate credit card issuing, card auto-freeze, live bank auto-sync feeds, and SMS card bots). With `DEC-019`, `DEC-023`, `DEC-024`, `DEC-025`, `DEC-026`, `DEC-027`, and `DEC-028` accepted, **all visual benchmark directions across Wave 1, Batch 04, Batch 06, Batch 07, and Cluster F Integrations/AI/Audit (`Vercel Activity Log` + `GitHub Status Checks` on `Attio`/`Twenty` + `shadcn/ui`, zero floating AI chatbots) are resolved** (zero `Open / Deferred` visual benchmark slots remain). Design priority is coherence, not a literal mashup. White canvas with restrained, purposeful colors; project communication is more important than widget count.

## Rules for using benchmarks

Use the [candidate UI reference library](../../design/refs/README.md) for exact source pages, screen-to-pattern mapping and original layout studies; use [04 Screen inventory](04-screen-inventory.md) for the associated navigation and journey maps. A reference link is not an approved prototype or rendered verification.

For each design surface, name its main job, one primary layout reference and the specific interactions being borrowed. Record the source and rationale beside the screen evidence. A shared header, type scale, spacing, button language and status semantics MUST survive every module. Do not import multiple UI kits or make each screen resemble a different vendor. Product names here do not imply feature parity, endorsement, licensed code reuse or a third-party integration commitment.

Keep the first release focused on daily work, team coordination and the client progress loop. Operational modules are progressively disclosed by role, project relevance and enabled capabilities. Custom fields, advanced automation, estimates, time tracking and full workflow editing are extensions, not prerequisites for posting an update. Disabling a module must preserve its records and history and must not silently break linked tasks, renewals or reports.

## Outcomes and proposed measurement

| Outcome | Proposed observation / acceptance |
|---|---|
| Member knows what to do next | Locate assigned next task and blocker in under 60 seconds during a defined usability scenario |
| Manager can coordinate | From portfolio, identify project owner, health reason, next milestone and an actionable handover without reconstructing chat history |
| Reporting stays brief | A check-in links existing work/evidence; the user confirms a short summary instead of entering the same task status twice |
| Client understands delivery | An unfamiliar reader can identify stage, latest publication, next output and action expected from them; no account creation needed |
| Data is trustworthy | Empty, unknown, stale and failed data have different labels; every metric links to its basis, period and authorized source |
| Appearance is useful | Core actions remain usable on desktop, tablet and mobile with the same information and state semantics |
| Complexity stays controlled | Roles see relevant navigation; finance/assets/workflow depth is available without crowding the daily work screen |

These are acceptance goals, not measured outcomes. Record scenario, participant role, viewport, task completion, errors and observed time. Track stale project updates, overdue work, blocker age, handover acknowledgment time, publication delay and duplicate report entry against a measured baseline. Activity or check-in counts are coordination signals, not employee productivity scores. Detailed acceptance mapping belongs in [12 Acceptance and traceability](12-acceptance-and-traceability.md).

## Non-goals

No public multi-tenant SaaS; no full Slack replacement, full ERP, payroll/tax engine, unrestricted custom database builder, autonomous financial approvals, native mobile app before PWA validation, or mandatory client login for read-only progress. Avoid speculative AI scores, vanity metrics and fabricated progress.
