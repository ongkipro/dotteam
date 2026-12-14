# 02 — Functional Specification

[Back to index](../PRD.md)

## Common rules

Every module MUST have summary, searchable/filterable records, scoped detail, and activity where relevant. Design summary first: status, meaningful metrics, changes, completed work, current work, blockers, next steps, action required, last updated, evidence. Provide drill-down to source records. No duplicate manual report entry. Priority P0 urgent, P1 high, P2 normal, P3 low (configurable labels but stable semantic ordering). Priority and status are independent.

## 16 domains

| Domain / priority | Capabilities |
|---|---|
| Command Center / P0 | Executive and personal summaries, active portfolio, today's priorities, needs attention, risk, pending approvals, team updates, global search, quick actions, calendar, command palette |
| Projects / P0 | Directory, brief, owner, client, teams, objectives, phases, milestones, deliverables, target dates, dependencies, templates, health, progress, acceptance criteria, archive |
| Communication / P0 | Project discussions, threads, mentions, pinned announcements, daily/weekly check-in, assigned comments, meeting notes, decision log, blockers, handover, activity, notification preferences |
| Work / P0 | Task, subtask, checklist, priority, status, assignee, followers, dates, attachments, dependencies, recurring tasks, templates, bulk actions, saved views, optional estimates/time tracking, review and evidence |
| Teams / P0 | Multi-user membership, multi-team membership, departments, business units, role scopes, team dashboard, capacity, workload, availability, priorities, progress |
| Client Journey / P0 | Branded no-login landing page, milestones, public updates, deliverable previews, current phase, target date, next actions, share links, preview, publish, revoke, optional PIN, PDF and approval links |
| Integration / P0 | Versioned API, shared SDK/contracts, CLI, MCP, GitHub repos/commits/PR/CI, webhooks, import/export, credentials metadata |
| Workflow / P1 | Process map, nodes, dependencies, templates, conditional branches, approvals, assigned steps, SOP links, recurring runs, versions, execution history, retry/failure handling |
| Knowledge / P1 | Wiki, editor, project docs, SOP, templates, linked records, hierarchy, version history, permissions, search, bookmarks, file management |
| Clients / P1 | Client and contact directory, linked projects, history, contract, scope, service package, requests/change requests, notes/documents |
| Finance / P1 | Income, expenses, cash flow, project budget/cost, invoice records, receivables/payables, payment history, reimbursement, expense approval, recurring costs, profitability and attachments |
| Assets / P1 | Physical/digital register, custody, assignment, history, QR labels, condition, maintenance, warranty, license/domain/hosting/AI subscriptions, renewals, procurement, retirement |
| Reports / P1 | Daily/weekly/monthly, portfolio, project, team, risk, finance, assets, KPI, period comparison, PDF/CSV/Markdown export |
| Business / P1 | Business units, brands, goals, vendor records, internal requests, idea vault, decisions, policies, procurement, company calendar |
| AI & Automation / P2 | Agent registry, scoped context, summary drafts, task suggestions, blocker detection, priority suggestions, triggers, scheduled jobs, execution logs, approvals |
| Administration / P0 | Invite-only auth, role and resource grants, sessions, tokens, audit, backup/restore, retention, branding, notifications, system health |

P0 denotes a foundational domain, not that every listed capability ships in the initial slice.

## Project communication operating model

Project overview is the home for brief, current focus, health, owner, next milestone and unresolved actions. Tabs: Overview, Tasks, Updates, Workflow, Timeline, Files, Team, Finance, Client Journey, Activity. Hide irrelevant or unauthorized tabs server-side as well as in UI.

Project update schema: author, project, period, summary, completed task references, active work, blockers (owner + next action), decisions, next steps, visibility, timestamps, optional attachments. Threaded comments attach to project/update/task/decision, not an unrelated chat stream. Mentions notify only authorized recipients; assigned comments become actionable inbox items. Handover names sender, receiving team/owner, deliverables, acceptance criteria, pending items and acknowledgment. A decision records context, options, rationale, approver and related records. Editing preserves history; resolving a blocker does not silently delete its history.

Daily check-in suggests completed and active tasks from actual records; member confirms a brief note and blockers. Weekly summary aggregates authorized records, highlights changes and stale data. Owner can see missing updates without turning activity count into employee performance.

## Execution and state

Default task status: Backlog → Ready → In progress → In review → Done; Blocked and Canceled are explicit states/flags with reason. Reopening records reason. Custom workflows map onto canonical status classes. A dependency cycle is invalid. Due dates are timezone-aware; overdue excludes done/canceled. Completion requires applicable acceptance criteria and approval/evidence rules; GitHub CI can be evidence but does not by itself prove business acceptance.

Milestone has positive weight, planned dates, completion criteria and approved completion state. Proposed progress for finite projects:

`progress = 100 × sum(weight × verified_fraction) / sum(weight)`

Fractions use agreed measurable completion rules, default binary approved/unapproved for a milestone. Zero denominator = unknown, not zero. Do not infer percentages from chat, time elapsed or AI. Scope/baseline revisions recorded with reason; historical progress can change only through auditable recomputation. Project health is separate from completion; use rules for overdue critical milestones, unresolved blockers, or missed planned dates, with manual override + rationale. Retainers use period goals and KPI actuals, not artificial 100% completion.

## Workflow map vs execution

A visual map describes dependencies and handoffs; an executable workflow version defines authorized steps, condition evaluation, approval gates and transition rules. Start with linear templates, then conditional branches. Running instances pin versions. Failed actions display retry state; retries are idempotent. No raw arbitrary code execution by ordinary users.

## Finance and resources

Operational finance tracks actual receipt/payment separately from contract value, invoiced, outstanding, planned and accrual data. Currency + integer minor units, exchange-rate source/date for conversions, no implicit conversion. Cash flow = actual inflows minus actual outflows in reporting period. Project gross profit estimate = contract revenue basis minus direct estimated/actual costs (label basis); avoid calling cash flow profit. Finance-only permission, approved corrections/reversals and auditable attachments. No claim of statutory accounting compliance.

Asset records include type, serial/reference, custodian, assignment dates, location at appropriate scope, purchase/warranty metadata, condition, lifecycle, maintenance and renewal date. Digital assets: domain, license, hosting, subscription, account ownership metadata; secrets belong in vault, never record password/API key. Procurement requests link to approved expenses and asset creation. Renewals surface upcoming actions.

## Acceptance examples

| Flow | Required result |
|---|---|
| Multi-team project | Authorized members from both teams see shared context; others cannot |
| Task update | Same task version visible in Web, CLI and MCP; event and audit recorded |
| Check-in | Completed tasks suggested from records, not copied as fabricated claims |
| Blocker | Owner, reason and next action surfaced in inbox and portfolio |
| Milestone | Completion validated; progress deterministic; old baseline retained |
| Handover | Receiver acknowledges, related deliverables and decision preserved |
| Client publish | Curated snapshot changes only after authorized publish |
| Finance expense | Draft cannot become approved without proper permission |
| Asset reassignment | Current custodian changes; prior custody retained |
| Report export | Same filtered metrics and permissions as source view |
