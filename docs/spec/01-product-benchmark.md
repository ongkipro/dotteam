# 01 — Product Direction and Benchmark

[Index](../PRD.md)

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

## Outcomes and proposed measurement

- A user can find their next task and blocker quickly; target <60 seconds in usability testing.
- Updates should reuse task evidence rather than require duplicate entry.
- Managers can find project owner, health, next milestone and action needed from portfolio.
- Clients can understand current stage and latest published update without training.
- Track check-in completion, stale project updates, overdue tasks, blocker age, time to publish, report duplication and permission failures. Establish baseline before committing to numerical business targets.

## Non-goals

No public multi-tenant SaaS; no full Slack replacement, full ERP, payroll/tax engine, unrestricted custom database builder, autonomous financial approvals, native mobile app before PWA validation, or mandatory client login for read-only progress. Avoid speculative AI scores, vanity metrics and fabricated progress.
