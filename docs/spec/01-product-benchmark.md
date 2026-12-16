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
| [Monday.com](https://monday.com/) | Portfolio, connected boards concept, status colors, timeline, cross-team workload, templates, dashboard widgets, automation | Excess color, unrestricted board configuration |
| [Linear](https://linear.app/) | Compact sidebar, typography, inbox, triage, My Work, priority, project updates, health, cycles, detail panels, keyboard navigation | Engineering-only terminology, monochrome-only appearance |
| [ClickUp](https://clickup.com/) | Tasks/subtasks/checklists, custom statuses and fields, dependencies, assigned comments, recurring tasks, saved views, reporting, workload | Deep nesting, all controls visible at once |
| [Trello](https://trello.com/) | Drag/drop Kanban, labels, quick add, readable cards, board filters, templates | Flat data without project relationships |
| [Notion](https://www.notion.com/) | Wiki, editor, linked records, views, document templates, permissions, comments, gallery | Unbounded schema creation for regulated/core records |
| [Basecamp](https://basecamp.com/) | Project home, message boards, async check-ins, files, calendar, project updates, uncertainty-aware progress | Unstructured chat as primary record |
| [Asana](https://asana.com/) | Goals, milestones, dependency planning and timeline | Excessive planning layers |
| [Attio](https://attio.com/) | Relational data tables, inline edit, filters, avatars, record drawer | Generic CRM customization surface |
| [Teamwork](https://www.teamwork.com/) | Client delivery, project budget, costing, resource allocation, profitability | Full professional-services automation |
| [ManyRequests](https://www.manyrequests.com/) | Client requests, deliverables, branded presentation | Mandatory account for read-only progress |
| [SharedStatus](https://sharedstatus.com/) | Unlisted no-login progress sharing concept | Expose raw internal project |
| [Statusbrew](https://statusbrew.com/) | Client content preview and reporting inspiration | Social scheduling suite |
| [Vercel](https://vercel.com/) | Status, technical activity, deployment health, clean hierarchy | Developer-only dashboard |
| [Stripe](https://stripe.com/) | Polished finance UI, transaction details, analytical charts | Payment processing / accounting platform cloning |
| [ERPNext](https://erpnext.com/) | Finance records, expenses, procurement, assets | Full accounting, tax, payroll at launch |
| [Snipe-IT](https://snipeitapp.com/) | Asset assignment, lifecycle, custody | Dedicated ITSM replacement |
| [n8n](https://n8n.io/) | Node-based workflow, execution history | Arbitrary script execution by ordinary users |
| [Process Street](https://www.process.st/) | Executable SOPs, recurring processes, conditional steps and approvals | General-purpose process complexity |
| [GitHub](https://github.com/) | CLI ergonomics, PR/commit/CI evidence, events and audit | Duplicate source control |
| [Slack](https://slack.com/) | Mentions, threads, notifications | Full real-time chat replacement |
| [Plane](https://plane.so/) | Open-source architecture and work-item concepts | Copy code without license review |

## Product DNA

Visual layout: Linear + Attio + Vercel. Color and progress: Monday + ClickUp. Task interaction: Trello + Linear. Communication: Basecamp + Slack threads. Knowledge: Notion. Finance: Stripe + Teamwork + ERPNext. Workflow: n8n + Process Street. Client journey: polished agency portfolio + status timeline. API experience: GitHub CLI + MCP.

Apple HIG and the independent Apple Design Skill provide a cross-cutting craft and accessibility review lens (see [11 Apple-inspired design review](11-apple-design-review.md)); they complement rather than replace the productivity benchmarks. Design priority is coherence, not a literal mashup. White canvas with restrained, purposeful colors; project communication is more important than widget count.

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
