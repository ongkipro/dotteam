# 02 — Functional Specification

[Back to index](../PRD.md)

## Common rules

Every module MUST have summary, searchable/filterable records, scoped detail, and activity where relevant. Design summary first: status, meaningful metrics, changes, completed work, current work, blockers, next steps, action required, last updated, evidence. Provide drill-down to source records. No duplicate manual report entry. A summary records its scope, period/timezone, calculation/publication timestamp and source versions; missing data is unknown, not zero. Filters and permissions apply to totals as well as rows. AI wording is optional; deterministic source facts remain available when AI fails.

Task priority P0 urgent, P1 high, P2 normal, P3 low has configurable labels but stable semantic ordering. Priority, execution status and health are independent. Domain P0/P1/P2 below describes delivery importance, not a task priority or a promise that every listed capability ships immediately.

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

## Membership, scope and configuration

The hierarchy is organization → optional business unit → projects and operational records. Teams participate in many projects; users belong to many teams. A task has one accountable assignee (or is visibly unassigned in triage) and may have collaborators/followers. A project has one accountable owner and can include several teams. Team membership grants only the access specified by project/resource rules, never automatic finance or client-publication authority.

Invitations are pending, accepted, expired or revoked; only a valid invitation can create an active membership. Acceptance sets display name, locale and relevant teams. Admins can suspend/revoke access, transfer ownership and reassign outstanding approvals/work without deleting authorship history. A departing member must not leave an active project without an accountable owner. Rejoining does not automatically restore old privileged grants. Sessions/tokens and retained client links follow [08 Security and quality](08-security-quality.md).

Settings are scoped: personal profile, notification preferences, locale and saved views; team membership/capacity; project template, reporting cadence, workflow and client sharing; organization brand, roles, retention, fixed organization timezone (`Asia/Jakarta`, read-only per [DEC-013](../../DECISIONS.md)) and enabled operational modules. A module toggle changes available functionality, not authorization. Existing records are retained; disabling a module requires handling dependent jobs/actions and must not erase history. Core communication, permissions and audit cannot be disabled.

Technical identifiers and source copy are English, with translatable UI strings. English (`en`) is the accepted initial UI locale ([DEC-009](../../DECISIONS.md)); Indonesian (`id-ID`) is a supported target localization rather than an Indonesian-only interface. Choose client-page language per project. Store timestamps in UTC and display them explicitly labeled `WIB` (`Asia/Jakarta`, `UTC+07:00`) as the single organization-wide timezone, with no per-user timezone setting ([DEC-013](../../DECISIONS.md)). Distinguish date-only deadlines from timed events; do not turn a date-only deadline into a previous-day date for another timezone. Currency is always explicit; locale does not convert money.

## Project communication operating model

Project overview is the home for brief, current focus, health, owner, next milestone and unresolved actions. Tabs: Overview, Tasks, Updates, Workflow, Timeline, Files, Team, Finance, Client Journey, Activity. Hide irrelevant or unauthorized tabs server-side as well as in UI.

Project update schema: author, project, period, summary, completed task references, active work, blockers (owner + next action), decisions, next steps, visibility, timestamps, optional attachments. Threaded comments attach to project/update/task/decision, not an unrelated chat stream. Mentions notify only authorized recipients; assigned comments become actionable inbox items. Handover names sender, receiving team/owner, deliverables, acceptance criteria, pending items and acknowledgment. A decision records context, options, rationale, approver and related records. Editing preserves history; resolving a blocker does not silently delete its history.

Daily check-in suggests completed and active tasks from actual records; member confirms a brief note and blockers. Weekly summary aggregates authorized records, highlights changes and stale data. Owner can see missing updates without turning activity count into employee performance.

| Record | Lifecycle and required behavior |
|---|---|
| Internal update | Draft → posted → amended with edit history; posting internally never publishes to a client |
| Assigned comment | Open → acknowledged → resolved/reopened; resolving does not delete the discussion or complete its linked task |
| Blocker | Open → mitigating → resolved; owner, impact, next action and target follow-up required; record resolution evidence/reason |
| Handover | Draft → offered → acknowledged or changes requested → closed/canceled; receiver acknowledgment required before sender treats the handoff as accepted |
| Decision | Proposed → approved/rejected → superseded; preserve context and link replacement decision rather than rewrite the rationale |

Inbox separates action-required items from informational updates. Mentions, assignments, review requests, handovers and due reminders deep-link to their source; deduplicate by recipient/source event. Read/unread is not resolved/unresolved. Notification preferences and quiet periods reduce delivery noise, while outstanding obligations remain visible in My Work/approvals. Recheck recipient access before sending and opening a notification; unauthorized titles, snippets and counts must not survive access removal. In-app notifications are the baseline; external push/email is optional and must be validated before promising it.

## Execution and state

Task execution status (with orthogonal `Blocked` flag):

```mermaid
stateDiagram-v2
    [*] --> Backlog
    Backlog --> Ready : Triage and assign accountable assignee
    Ready --> InProgress : Start work
    InProgress --> InReview : Submit evidence and checklist
    InReview --> InProgress : Reviewer requests changes
    InReview --> Done : Authorized acceptance, criteria satisfied, and no required open blocker
    Done --> InProgress : Authorized reopen with recorded reason
    Backlog --> Canceled : Cancel with reason
    Ready --> Canceled : Cancel with reason
    InProgress --> Canceled : Cancel with reason
    InReview --> Canceled : Cancel with reason
    Canceled --> [*]
    Done --> [*]

    note right of InReview
        Blocked is an orthogonal flag derived from open Blocker records
        across any non-terminal status (Backlog, Ready, InProgress, InReview).
        It preserves execution status and prevents transition to Done
        until every required blocker is resolved with evidence or reason.
    end note
```

Project lifecycle (independent of archive retention, health, and weighted progress):

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Active : Accountable owner and brief confirmed
    Active --> OnHold : Pause with reason and next review date
    OnHold --> Active : Resume work
    Active --> Completed : Agreed deliverables accepted
    Draft --> Canceled : Cancel with reason
    Active --> Canceled : Cancel with reason
    OnHold --> Canceled : Cancel with reason

    note right of Completed
        Archive is a separate read-only retention action, not deletion.
        Per spec 05, archiving revokes active client links by default unless
        explicitly frozen with expiry, and never settles linked finance or asset records.
        Health and weighted progress remain independent of lifecycle.
    end note
```

Default task status: Backlog → Ready → In progress → In review → Done, with Canceled as a terminal alternative. Blocked is an orthogonal flag derived from active blocker records, preserving the current execution status; it is not a competing status. A required unresolved blocker prevents completion. Review may request changes and return work to In progress. Reopening or cancellation records a reason. Custom workflows map onto these canonical status classes and preserve completion/approval rules. A dependency cycle is invalid, including on edits. Start with finish-to-start dependencies; any permitted override requires an authorized reason and visible impact. Due dates follow the date/time rules above; overdue excludes done/canceled. Completion requires applicable acceptance criteria and approval/evidence rules; GitHub CI can be evidence but does not by itself prove business acceptance.

Project lifecycle is Draft, Active, On hold, Completed or Canceled; archive is a separate retention/read-only action for routine project work. Lifecycle is independent of health and percentage. Start requires an owner and brief; finite-project completion requires the agreed deliverables and acceptance. Put a project on hold with reason and next review date; preserve original dates when the plan changes. Archive removes it from default active views, retains history and applies the explicit client-share disposition in [05 Client Journey](05-client-journey.md); it is not deletion. Linked invoices/payments, asset returns and retention corrections retain their own authorized lifecycle: archiving a project neither settles debts nor retires assets nor blocks a legitimate later receipt/return.

Recurring tasks use a template, schedule/timezone and occurrence key. Each occurrence is its own task with history; retries must not create duplicate occurrences. Changes affect future occurrences unless an authorized explicit edit targets an existing one. On an unavailable/removed assignee, surface a reassignment action rather than silently dropping work. Templates copy structure, never historic approvals, private attachments or client share tokens. Bulk operations show affected scope and per-record failure/conflict results; no optimistic UI success for rejected writes.

Workload initially shows assigned work, deadlines and blockers by team/person. Capacity/utilization requires an explicit period, availability and compatible estimates; a count of tasks must not be labeled hours, utilization or personal performance. Calendar views derive from the same task/milestone dates rather than duplicate events. Optional time entries, advanced capacity, recurring templates and custom fields are staged extensions; typed custom fields cannot replace canonical status, currency, ownership or permission rules. Goals record owner, period, target, actual/source and linked projects; no AI-inferred actuals or invented business scoring.

Milestone has positive weight, planned dates, completion criteria and approved completion state. Proposed progress for finite projects:

`progress = 100 × sum(weight × verified_fraction) / sum(weight)`

Fractions use agreed measurable completion rules, bounded from 0 to 1, default binary approved/unapproved for a milestone. Zero denominator = unknown, not zero. Do not infer percentages from chat, time elapsed or AI. Scope/baseline revisions record reason and approver; excluding or canceling a milestone changes the denominator only through an approved baseline revision. Recompute current progress when verified work or scope changes; preserve historical baselines and published values. A correction is an appended new calculation/publication with its reason, never an overwrite of the earlier snapshot. Project health is separate from completion; use rules for overdue critical milestones, unresolved blockers, or missed planned dates, with manual override + rationale. Retainers use period goals and KPI actuals, not artificial 100% completion.

## Workflow map vs execution

A visual map describes dependencies and handoffs; an executable workflow version defines authorized steps, condition evaluation, approval gates and transition rules. Start with linear templates, then conditional branches. Running instances pin versions. Failed actions display retry state; retries are idempotent. No raw arbitrary code execution by ordinary users.

An active step has an owner, due condition, inputs, expected output and evidence/approval rule. Branches and skipped steps require an explicit reason; progress does not assume every branch must execute. A failed/canceled run cannot be marked successfully completed; previously completed steps and evidence remain in history and are invalidated or reversed only by an explicit authorized domain action. Pause/resume, retry and cancel retain execution history. Recurring runs are independent instances, not hidden dependency cycles. Canvas, timeline and mobile stage list are views of the same versioned model.

## Intake, knowledge and search

Ideas/internal requests follow Captured → Triage → Accepted, Deferred or Rejected; acceptance links to an existing or newly created task/project with an owner and rationale. Converting an idea must preserve the original discussion and must not create duplicate projects on retry. Client requests follow the same intake discipline with visibility boundaries. A scope change records requested change, impact on deliverables/dates/cost, decision and approver before updating a project baseline. A proposed change never silently alters published client progress or committed budget.

Knowledge records support draft/published/archived status, owner, review date, revision history and linked tasks/SOP steps. Restore creates a new revision. Files have upload/processing/available/failed state, metadata, authorized preview/download and explicit attachment links; a failed upload is not valid evidence. Deleting/unlinking a file used by approved evidence or a client snapshot requires dependency handling. Full collaborative live editing and arbitrary schema building are outside the initial knowledge slice.

Global search spans authorized projects, tasks, updates, decisions, docs and enabled operational records. Results, snippets, counts, suggestions and recent searches obey source permissions; query from a team/project preserves visible scope. Exclude archived records by default and provide an explicit authorized archive filter. Saved views store filters/sort/grouping, not a copy of records, and cannot widen access. Optional imports require mapping, preview, duplicate handling and per-row errors; exports retain scope, period, currency and source timestamp. No live vendor sync is implied by benchmark names.

## Finance and resources

Operational finance tracks actual receipt/payment separately from contract value, invoiced, outstanding, planned and accrual data. Multi-currency follows ISO 4217 with `IDR` and `USD` as primary currencies and integer minor units; each entry locks the latest daily FX rate for its recorded date via the Wise Rates API and stores the fetched rate, timestamp, provider/source identifier, and source→target currency pair per entry so later outages or provider changes never rewrite history ([DEC-014](../../DECISIONS.md)), with no implicit conversion. Cash flow = actual inflows minus actual outflows in reporting period. Project gross profit estimate = contract revenue basis minus direct estimated/actual costs (label basis); avoid calling cash flow profit. Finance-only permission, direct-post `Recorded` ledger entries (`Expense/reimbursement`, `Receipt/payment`, `Refund`) with `owner` (`Paduka`)-approved append-only correction requests ([DEC-016](../../DECISIONS.md)), and auditable attachments. No claim of statutory accounting compliance.

| Finance object | Required states / reconciliation |
|---|---|
| Expense/reimbursement | Direct-post as `Recorded` with no pre-post approval step (regardless of recorder); editing creates an append-only correction request applied only after `owner` (`Paduka`) approval, preserving the original entry and audit trail ([DEC-016](../../DECISIONS.md)); payment state stays separate and derives from actual payment allocations |
| Invoice record | Draft → issued → void where permitted; unpaid/partial/paid and outstanding balance derive from allocations, with overdue derived from due date |
| Receipt/payment | Amount, currency, date, account/reference, counterparty and allocation; recording an approval or sending an invoice does not create cash movement |
| Correction | `owner` (`Paduka`)-approved append-only correcting/reversing request linked to the original; preserve the original amount, locked FX rate/timestamp/source/pair ([DEC-014](../../DECISIONS.md)), and audit rather than overwrite a posted transaction ([DEC-016](../../DECISIONS.md)) |
| Refund | Direct-post `Recorded` cash movement linked to the original payment/receipt (new entry with no pre-post approval step per [DEC-016](../../DECISIONS.md)), preserving the original entry and audit trail |
| Budget | Versioned plan and approved revisions; commitments, estimated cost and actual paid cost remain separate columns/bases |

Partial payments must reconcile without double counting; the same payment cannot be allocated beyond its available amount. Reports must not sum unrelated currencies without an explicitly selected conversion basis. Project margin labels its revenue and cost basis and excludes hidden data from unauthorized summaries. Correction approval requires the `owner` (`Paduka`) role ([DEC-016](../../DECISIONS.md)); agents never self-approve or apply unapproved corrections. Keeping `Invoice` (`Draft → issued → void`, where voiding a posted invoice uses a linked reversing record rather than deletion) and `Budget` versioned plans outside the direct-post ledger rule is an agent interpretation open for owner confirmation before Batch 07. Owner self-correction exception vs second-approver rule, unavailability fallback, transaction-vs-creation FX date rule, and Wise outage fallback remain open before Batch 07. Payment processing, bank syncing, payroll and tax filing are not implied.

Asset records include type, serial/reference, custodian, assignment dates, location at appropriate scope, purchase/warranty metadata, condition, lifecycle, maintenance and renewal date. Digital assets: domain, license, hosting, subscription, account ownership metadata; secrets belong in vault, never record password/API key. Procurement requests link to approved expenses and asset creation. Renewals surface upcoming actions.

Physical lifecycle distinguishes active, maintenance, lost and retired; custody separately records available/assigned/returned with dates and acknowledgment. One individually tracked asset cannot have overlapping active assignments; reassignment preserves prior custody and condition. Maintenance keeps request, owner, schedule, work/evidence and closure. Digital licenses/subscriptions include seat capacity/assignment where relevant, renewal owner, due date, billing interval and cancel/renew decision; a reminder or auto-renew flag is not a confirmed payment. Procurement follows request → approval → order → received/canceled; approved receipt creates/links assets once. Retirement does not delete cost/custody history. Depreciation accounting and warehouse stock management are future decisions, not requirements of this asset register.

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
| Finance expense | New ledger entry posts directly as `Recorded`; editing creates an append-only correction request that cannot apply without `owner` (`Paduka`) approval ([DEC-016](../../DECISIONS.md)), preserving the original entry |
| Asset reassignment | Current custodian changes; prior custody retained |
| Report export | Same filtered metrics and permissions as source view |
| Membership removal | Access closes, notification/search results are reauthorized, work is reassigned and authorship remains |
| Task blocked during review | Blocker remains visible, execution status is retained, completion is refused until required blocker is resolved |
| Repeated scheduled job | One occurrence/notification/result for the same idempotency scope; failure is visible and retryable |
| Idea/request conversion | Source conversation survives, new work has owner, retry does not duplicate it |
| Scope change | Unapproved request leaves agreed baseline, budget and published snapshot unchanged |
| Partial payment | Remaining invoice/expense balance and cash totals reconcile; approval alone has no cash effect |
| Asset return | Current custody closes and history remains; overlapping assignment is rejected |
| Empty/stale summary | Unknown/partial/stale is explicit, timestamp and source drill-down remain available |

Release-level scenarios, synthetic fixtures and request traceability are maintained in [12 Acceptance and traceability](12-acceptance-and-traceability.md). These criteria describe required future behavior; they are not test results.
