# DotTeam — UI/UX Reference Library

Reviewed 2026-12-15 | Baseline: [8c5d05b](https://github.com/ongkipro/dotteam/commit/8c5d05b9e44d32bf0da0963d78c678d3326f97e4) | Status: candidate references, not owner-approved screen designs.

Start with the [canonical PRD](../../docs/PRD.md), [benchmark adoption matrix](../../docs/spec/01-product-benchmark.md), [design tokens](../../docs/spec/03-design-system.md), [screen and flow inventory](../../docs/spec/04-screen-inventory.md), and [Apple-inspired review](../../docs/spec/11-apple-design-review.md). The existing 21-product matrix remains authoritative for product inspiration. This index turns selected benchmark patterns into actionable visual study targets; it is not a second design system or a claim of feature parity.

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

The remaining existing benchmarks (including Asana, Stripe, Vercel, SharedStatus, Statusbrew, Snipe-IT, n8n, GitHub, Slack and Plane) remain in spec 01. Their specific screen references should be revisited during the relevant later design subgroup; this audit did not verify their live interfaces. The no-login client contract is DotTeam's own requirement, not borrowed from a logged-in portal. For API, AI, auth and financial behavior, the relevant domain spec wins over any external UI pattern.

## Original layout composition study

![DotTeam layout studies — internal desktop, mobile and client journey](candidates/layout-composition.svg)

This original vector schematic is a non-interactive visual planning reference using fictional text and the proposed brand accents. It establishes relative hierarchy only, not final dimensions, a high-fidelity prototype, validated contrast in every state, or an approved logo. Desktop and tablet use the internal shell; mobile uses a dedicated app shell; the public client page is a separate presentation without internal navigation.

- Desktop: white sidebar and top bar, scope/period, compact summary row, portfolio table and action queue, then contextual updates. Member variant replaces owner metrics with next work and blockers. On tablet collapse the sidebar and move secondary panels below.
- Mobile: top-level Home / Work / Projects / Inbox / More, first actionable work above overview, readable list, vertical progress and touch-first details. No imitation system status bar.
- Client: white editorial page, brand/project title, last publication, verified stage/progress and planned delivery, journey, approved preview and next action. Do not put a decorative hero ahead of the essential summary. Mobile stacks the same public sections without app tabs.

## Review records and approved assets

| Stage | Expected artifact | Status |
|---|---|---|
| Research | This candidate source index and schematic | Available, unapproved |
| TASK-010 | Accepted tokens, locale, shell contract and executable contrast check | Pending |
| TASK-011 | Original static HTML UI-01/02 prototypes under a1/, wide/narrow evidence and owner review | Pending |
| A2–A4 | UI-03–10 references, interactive flow and appropriate visual evidence | Future design groups |
| AI Studio export | Separate prototype export, provenance, route/screen mapping and review | Not present in audited main |

Before approving a reference, record its screen ID, source URL/title, inspection date, exact pattern, original design adaptation, viewport, fixture, owner decision, and license/reuse constraints if an image is stored. Candidate schematics are not approved production references. Store approved screen assets in their subgroup directory after review; do not rename or overwrite a previously approved artifact without a reason. Record actual validation in [docs/evidence](../../docs/evidence/), not here. Never mark a screenshot, source link or AI-generated mockup as proof of an implemented feature.

See the [repository/UI flow audit](../../docs/research/2026-12-15-ui-ux-flow-audit.md) for scope and limitations.
