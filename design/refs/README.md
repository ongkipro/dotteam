# DotTeam — UI/UX Reference Library

Reviewed 2026-12-15 | Baseline: [8c5d05b](https://github.com/ongkipro/dotteam/commit/8c5d05b9e44d32bf0da0963d78c678d3326f97e4) | Status: candidate references, not owner-approved screen designs.

Start with the [canonical PRD](../../docs/PRD.md), [benchmark adoption matrix](../../docs/spec/01-product-benchmark.md), [design tokens](../../docs/spec/03-design-system.md), [screen and flow inventory](../../docs/spec/04-screen-inventory.md), and [Apple-inspired review](../../docs/spec/11-apple-design-review.md). The existing 21-product matrix remains authoritative for product inspiration. This index turns selected benchmark patterns into actionable visual study targets; it is not a second design system or a claim of feature parity.

## A1a foundation — owner decision accepted

Review the [A1a owner handoff](a1a-review.md) and [canonical design system](../../docs/spec/03-design-system.md). The color-pair checker is [contrast-check.py](contrast-check.py). DEC-009 records the accepted indigo accent, English UI and responsive shell; the palette is unchanged. The formal TASK-010 delivery gate remains pending; candidate screens are not approved.

## Module-level visual library

Added 2026-12-15 against design/preflight baseline [ede5b5f](https://github.com/ongkipro/dotteam/commit/ede5b5fdad2a53fbe7eba30fea5a9c694ec21bd1). The 16 domain pages below cover all FR-01–16 areas, without adding requirements. Each has a specific source study, original desktop/narrow composition, tablet adaptation, primary journey, alternate states and rejection conditions. **Candidate only**; no approved tokens, production implementation or browser evidence. [Visual quality rubric and component recipes](visual-quality.md).

| Domain | Reference guide | Original composition |
|---|---|---|
| FR-01 Command Center | [Study](modules/01-overview.md) | [SVG](candidates/modules/01-overview.svg) |
| FR-02 Project Management | [Study](modules/02-projects.md) | [SVG](candidates/modules/02-projects.svg) |
| FR-03 Project Communication | [Study](modules/03-communication.md) | [SVG](candidates/modules/03-communication.svg) |
| FR-04 Work Management | [Study](modules/04-work.md) | [SVG](candidates/modules/04-work.svg) |
| FR-05 Team Management | [Study](modules/05-teams.md) | [SVG](candidates/modules/05-teams.svg) |
| FR-06 Client Project Journey | [Study](modules/06-client-journey.md) | [SVG](candidates/modules/06-client-journey.svg) |
| FR-07 API, CLI & Integrations | [Study](modules/07-integrations.md) | [SVG](candidates/modules/07-integrations.svg) |
| FR-08 Workflow & Planning | [Study](modules/08-workflow.md) | [SVG](candidates/modules/08-workflow.svg) |
| FR-09 Knowledge & Documents | [Study](modules/09-knowledge.md) | [SVG](candidates/modules/09-knowledge.svg) |
| FR-10 Client Management | [Study](modules/10-clients.md) | [SVG](candidates/modules/10-clients.svg) |
| FR-11 Operational Finance | [Study](modules/11-finance.md) | [SVG](candidates/modules/11-finance.svg) |
| FR-12 Assets & Renewals | [Study](modules/12-assets.md) | [SVG](candidates/modules/12-assets.svg) |
| FR-13 Reports & Analytics | [Study](modules/13-reports.md) | [SVG](candidates/modules/13-reports.svg) |
| FR-14 Business Management | [Study](modules/14-business.md) | [SVG](candidates/modules/14-business.svg) |
| FR-15 AI & Automation | [Study](modules/15-ai-automation.md) | [SVG](candidates/modules/15-ai-automation.svg) |
| FR-16 Administration & Settings | [Study](modules/16-administration.md) | [SVG](candidates/modules/16-administration.svg) |

The prior overview board remains useful for the A1 role/viewport comparison; these module boards complement it rather than replace it. Later module designs are research only and do not bypass TASK-010/011, owner decisions or approved delivery sequencing. All 21 existing product benchmarks now have specific source study targets across the module pages, plus Apple HIG/Apple Design Skill through the existing design spec. Actual visual inspection and product walkthroughs remain unverified. The new official source-text research covers Stripe, Vercel, n8n, Asana, Slack, SharedStatus, Snipe-IT, GitHub, Plane and Statusbrew. Live-report behavior and vendor authorization policies are not imported into DotTeam.

## How to use these references

For each screen, open the exact linked product documentation, identify the named pattern, then build an original DotTeam composition using the existing design tokens. Most linked product articles include illustrative images or demonstrations; review them in the browser when designing. This audit checked source text and image descriptions, not the actual rendered pixels or a signed-in product. Links are intentionally used instead of republishing third-party screenshots in this public repository. Do not copy logos, illustrations, UI assets, licensed fonts, proprietary components or client data. If a source is unavailable or changes, record a replacement and reason.

| Pattern / screen | Source inspected 2026-12-15 | Transfer to DotTeam | Do not copy |
|---|---|---|---|
| UI-01 portfolio and health | [monday portfolio solution](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Scope filter, health distribution, owner, status and drill-down; strong but controlled status color | Vendor dashboard or visibility behavior; DotTeam counts/titles are scoped |
| UI-02 project directory | [Linear projects](https://linear.app/docs/projects), [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Searchable rows, useful properties, preview drawer, clear context | All vendor columns, permanent wide table on mobile |
| UI-03 project home | [Linear projects](https://linear.app/docs/projects), [Linear updates](https://linear.app/docs/initiative-and-project-updates) | Project summary, milestones, current update and health reason | Treating a task percentage as verified delivery |
| UI-04 project communication | [Basecamp features](https://basecamp.com/features), [Linear updates](https://linear.app/docs/initiative-and-project-updates) | Async check-ins, contextual chronology, brief status, discussion and linked evidence | Full chat clone or duplicate manual reporting |
| UI-05 My Work and inbox | [Linear My issues](https://linear.app/docs/my-issues), [Linear Inbox](https://linear.app/docs/inbox) | Personal assignments, meaningful ordering, actionable notification versus other updates | Engineering-only terminology or a dark screenshot's theme |
| UI-06 task detail | [Trello cards and lists](https://support.atlassian.com/trello/docs/add-and-customize-cards-and-lists/), [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Compact card, editable fields, checklist, contextual record preview and full-page deep link | Drag-only interaction or unscoped bulk edit |
| UI-07 team workspace | [monday portfolio solution](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution), [ClickUp task views](https://help.clickup.com/hc/en-us/articles/6310172583831-Use-Task-views) | Team grouping, assigned work, available views and relevant project health | Treating task counts as utilization or employee scores |
| UI-08 workflow and timeline | [monday Timeline widget](https://support.monday.com/hc/en-us/articles/360017206280-The-Timeline-Widget), [Process Street workflow creation](https://www.process.st/help/docs/making-workflows/) | Planned dates, stage sequence, distinct process definition/run, approval steps | A complex visual editor as a pilot prerequisite |
| UI-09 client landing | [ManyRequests client experience](https://help.manyrequests.com/en/articles/5440247-client-experience-and-client-view), [Apple HIG layout](https://developer.apple.com/design/human-interface-guidelines/layout) | Client-oriented language, deliverables and clear hierarchy, editorial white presentation | ManyRequests uses login; DotTeam read-only journey deliberately uses an approved unlisted snapshot without an account |
| UI-10 publish editor | [Notion database views](https://www.notion.com/help/views-filters-and-sorts), [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Select/review records in context, focused inspector, split preview on wide screens | Direct internal records becoming public; snapshot rules come from spec 05 |
| Work expansion | [ClickUp task views](https://help.clickup.com/hc/en-us/articles/6310172583831-Use-Task-views), [Trello add a card](https://support.atlassian.com/trello/docs/adding-cards) | List/board/calendar over same task data, quick capture, readable cards | Separate databases for every view |
| Knowledge / linked records | [Notion views and filters](https://www.notion.com/help/views-filters-and-sorts) | Table, board and side/full-page detail patterns | Unrestricted schema or duplicate record store |
| Finance / reports | [Teamwork profitability report](https://support.teamwork.com/projects/reports/profitability-report), [ERPNext project expenses](https://docs.frappe.io/erpnext/project-expense-claims) | Period, source, cost/revenue basis, amount hierarchy, project-linked expenses | Vendor billing formulas as DotTeam rules; infer private rates |
| Assets / procurement | [ERPNext asset record](https://docs.frappe.io/erpnext/asset), [ERPNext asset movement](https://docs.frappe.io/erpnext/asset-movement) | Register, condition, custody and transfer history, source records | Full ERP/depreciation engine |
| Mobile/tablet cross-cutting | [Apple HIG layout](https://developer.apple.com/design/human-interface-guidelines/layout), [Apple HIG tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars?changes=_5) | Responsive grouping, progressive disclosure, stable labeled destinations, safe areas | Native OS chrome, Apple font assets, platform-only effects |

The historical table above covers the first research pass; the module-level library now links specific sources for the remaining benchmarks. Their rendered interfaces and signed-in workflows still require review in the relevant design subgroup. The no-login client contract is DotTeam's own requirement, not borrowed from a logged-in portal. For API, AI, auth and financial behavior, the relevant domain spec wins over any external UI pattern.

## Candidate compositions — pre-task revision

![Owner and member home on desktop and mobile, tablet directory, alternate states and client publication](candidates/layout-composition.svg)

The [full-size board](candidates/layout-composition.svg) uses synthetic examples. English, indigo, typography and compact symbols are illustrative, not owner decisions, production tokens or final icons. Read the panels as separate role/publication scenarios, not one live dataset. The owner desktop and mobile panels intentionally represent the same scoped summary and period; changing viewport must not change its meaning. The client panel represents an independent published cutoff, not the latest internal state. This supersedes the composition in the historical audit, not the [screen contracts](../../docs/spec/04-screen-inventory.md).

| Screen | Reading order and behavior to preserve |
|---|---|
| UI-01 owner | Scope, period, data time and completeness → decision with deadline → scoped metrics and sources → portfolio → updates. On mobile open the same filtered records from the summary. |
| UI-01 member | Next assigned task → blocker thread → check-in → upcoming work or recent project. Opening a task leads to evidence and review, not automatic completion. Both roles use both device families. |
| UI-02 directory | Search and team/status filters → owner, health reason and next dated milestone → detail. Creation appears only with permission. Collapse the tablet rail into mobile tabs and stack rows as cards; preserve filters and return position. |
| UI-09 client | Approved publication time and version → objective, health, weighted progress and dates → stages → approved work → responsible party, deadline and contact. Read-only, without internal navigation or internal source links. |

**Guardrails for the next review**

- Use the [design system](../../docs/spec/03-design-system.md) for actual sizes, icons, focus, keyboard alternatives and reflow. A rail is not a compressed desktop sidebar. Keep the five mobile tabs stable and actions reachable with the keyboard open.
- Scope counts, search, team links and actions to current grants. Distinguish no assignments from no matching results (clear filters). On access loss clear private content before showing neutral navigation. Loading is not zero; label stale or incomplete data and isolate retries.
- For the [client journey](../../docs/spec/05-client-journey.md), omit percentages without a safe basis. Show revised dates when applicable, an explicit no-action state when appropriate, and no previous snapshot on revoked, expired or withdrawn access. A missing preview never falls back to a private file.
- These sketches do not validate interaction, device sizes, contrast, permissions or publication behavior. A1 still requires separate desktop and mobile directory examples, tablet home, long and dense fixtures, error paths and browser verification. The public panel is a direction for A4, not an approved shortcut past A1–A3. Use the following preflight review matrix to make the next prototype review concrete.


## Preflight review matrix — evidence still required

Rechecked branch `design/preflight` at [8465af5](https://github.com/ongkipro/dotteam/commit/8465af5f5496f2976bab7a7da80fc01db6b9ddc5), with `main` at [4aa794a](https://github.com/ongkipro/dotteam/commit/4aa794aaa9191be13dd682b5b0470db716fc43d6). The revised candidate improves role-specific hierarchy, scoped data, the tablet directory, alternate states and publication wording. Source review found residual inconsistencies in scope labels and publication flow. The candidate has been adjusted to align owner scope across widths, distinguish publication from measurement time, and explain a client-safe risk. Navigation diagrams now explicitly distinguish publication, link access, and optional milestones. No new product scope or approved design is implied.

| Surface | What to demonstrate in the next original prototype | Review rejection condition |
|---|---|---|
| Owner overview, UI-01 | Same owner fixture on desktop, tablet and mobile; same scope, period, counts, next decision, reason and source links. Desktop may use a table and mobile a short stacked list. | Viewport changes data scope or hides urgent actions without a visible count; decorative KPI replaces actionable context. |
| Member overview, UI-01 | Same member fixture on all widths; next assigned action, linked blocker, check-in and project context; clear access and empty states. | Desktop is an owner dashboard with metrics removed; reading an update marks work complete. |
| Project directory, UI-02 | Desktop/tablet table or adapted rows plus mobile list; long project names, owner, status/health reason, next dated milestone, scope filters and permitted create action; Back restores filter/position. | Dense horizontal page overflow, misleading health/progress, unauthorized project preview, no distinction between no records and no matches. |
| Project communication, UI-03/04 (A2) | Current focus, concise summary and thread anchored to task/evidence; post an update and navigate back without losing draft; actionable mention and handover are distinct. | Generic detached chat; duplicate progress input; role or context lost. |
| Task and workflow, UI-05–08 (A2/A3) | Same task status and blocker flag across list, detail and workflow. Pending review, requested changes, dependency and evidence states; mobile vertical stage list. | Blocked erases execution status; drag-only controls; task completion auto-approves milestone. |
| Client journey, UI-09/10 (A4) | Original editorial wide and narrow composition: compact brand and objective, progress/phase and approved health reason above heavy media, milestone dates, approved versioned deliverable thumbnail or safe unavailable state, latest update, next action/contact and print. Include retainer, no-action, stale, no-publication and revoked-link states. | Admin shell, private source links, stock preview presented as work, unexplained risk, invented percentage, revoked route serving an older version. |
| Cross-cutting | Visible focus, keyboard and touch, accessible control boundaries, semantic colors, long content and safe reflow; record source/version and actual evidence for each supported width. | An SVG or source reading is presented as a passed browser or permission test. |

A1 review should compare desktop 1440/1024, tablet 768 (both orientations where possible), mobile 390/320 and larger/narrower states required by spec 03 and TASK-011. Compare the same fixture and user across widths, then compare distinct roles at the same width. Use existing TASK-010/011 acceptance and the later subgroup gates; this matrix does not create another task queue.

The candidate board is deliberately not a full UI inventory. The next design work should produce separate, inspectable screen references rather than packing more tiny panels into one overview SVG. The Apple-inspired layer should improve typography, hierarchy and feedback without replacing the Monday/ClickUp semantic color language or the Linear/Attio compact layouts. Accent, locale and shell were accepted in DEC-009; do not treat this as final logo, component sizing or screen approval before the required checks. No exported Google AI Studio project is present in the reviewed branches.

## Review records and approved assets

| Stage | Expected artifact | Status |
|---|---|---|
| Research | This candidate source index and schematic | Available, unapproved |
| TASK-010 | Accepted accent, locale, shell contract and executable contrast check | Owner decision accepted; 84 scoped checks passed; formal delivery gate pending |
| TASK-011 | Original static HTML UI-01/02 prototypes under a1/, wide/narrow evidence and owner review | Pending |
| A2–A4 | UI-03–10 references, interactive flow and appropriate visual evidence | Future design groups |
| AI Studio export | Separate prototype export, provenance, route/screen mapping and review | Not present in audited main |

Before approving a reference, record its screen ID, source URL/title, inspection date, exact pattern, original design adaptation, viewport, fixture, owner decision, and license/reuse constraints if an image is stored. Candidate schematics are not approved production references. Store approved screen assets in their subgroup directory after review; do not rename or overwrite a previously approved artifact without a reason. Record actual validation in [docs/evidence](../../docs/evidence/), not here. Never mark a screenshot, source link or AI-generated mockup as proof of an implemented feature.

See the [repository/UI flow audit](../../docs/research/2026-12-15-ui-ux-flow-audit.md) for scope and limitations.
