# Visual Quality Review — DotTeam

[Reference index](README.md) · [Canonical design system](../../docs/spec/03-design-system.md) · [Apple-inspired review](../../docs/spec/11-apple-design-review.md) · [Acceptance](../../docs/spec/12-acceptance-and-traceability.md)

Candidate research guidance; not a parallel requirement set or task queue. No scores have been assigned to unrendered candidates. Existing TASK-010/011 gates and owner decisions remain authoritative. Review each subgroup before expanding.

## Design direction

One design language: Linear/Attio structure, monday/ClickUp purposeful color, Trello task cards, Basecamp/Slack contextual communication, Notion content hierarchy, Stripe financial clarity, Vercel/GitHub evidence and status, n8n/Process Street workflow, original editorial no-login client journey, Apple HIG craft and accessibility. White canvas throughout. DEC-009 records owner-approved indigo #4F46E5, English UI and responsive shell. Final logo and individual screen/component approval remain pending. Do not introduce competing component libraries or imitate native OS chrome.

## Component reference recipe

| Pattern | Reference | Composition | Reject |
|---|---|---|---|
| App shell | Linear + Apple HIG | Desktop collapsible sidebar, tablet adaptive rail, mobile five labeled tabs | Shrunk sidebar on phone, nav changes role scope, module-recolored brand wordmark or full-width tinted hero banner |
| Summary | monday + Stripe | One decision strip, few metrics with period/source, drill-down | Equal-card bento dashboard or fake trend |
| Tables / search | Attio + Plane | Useful columns, filters, row selection, detail drawer, restore query/position | Full-width overflow, duplicate data per view |
| Task card / Kanban | Trello + ClickUp | Title, status/priority separately, owner and due date; menu alternative | Drag-only control, color-only state |
| Thread / composer | Basecamp + Slack | Project context, author/time, evidence, action distinction | Detached chat, reading equals completion |
| Stage / workflow | Asana + n8n | Dated sequence, owner, dependencies; equivalent ordered list | Diagram-only understanding, automatic approval |
| Document | Notion | Readable line length, revision/owner, linked work | Unrestricted schema builder, inaccessible toolbar |
| Ledger / report | Stripe + Teamwork | Currency/period/basis, actual vs planned, source rows, right-aligned tabular-nums amounts; neutral/signed outflows | Cash equals profit, no unknown state, outflows colored success-green |
| Assets | Snipe-IT + ERPNext | Condition/custody/renewal and history | Secret storage, two active custodians |
| Client publication | SharedStatus + original editorial | Objective, published/evidence times, status, roadmap, approved preview/action | Internal shell, live private data, invented progress, admin KPI/table boxes, internal milestone weights, or unexplained risk |
| Settings / audit | Attio + Vercel | Grouped settings, explicit impact, chronology, scope | Hidden destructive actions, unscoped records |

## Review rubric (proposed qualitative guide)

Use 0 = fails or missing, 1 = partially resolved, 2 = meets the criterion with observed evidence. Do not sum this into a production-readiness score; any failed required task gate or severe accessibility, data disclosure, misleading progress or unusable primary action blocks approval. Mark unobserved criteria UNVERIFIED, not 0 or 2.

| Dimension | Questions |
|---|---|
| Hierarchy | Is the primary job and next action obvious without reading secondary widgets? Is the summary source and freshness clear? |
| Craft | Consistent typography, rhythm, alignment, white canvas, semantic accent and restrained surfaces? Original rather than generic template? |
| Information density | Can the user scan realistic content? Does a drawer or expansion preserve context rather than crowd the page? |
| Responsive | Same role/scope/data at 320/390/768/1024/1440 and other spec widths; actual tablet orientation; mobile touch-first? |
| Interaction | Primary and secondary actions behave honestly, with keyboard alternative, validation, pending/failed states and focus recovery? |
| Data integrity | Same fixture across views; unknown vs zero, health vs progress, approval vs payment, publish vs share separated? |
| Accessibility | Check actual contrast, keyboard/focus, labels, reflow, target size, reduced motion and status beyond color per spec 03/11? |
| Client quality | If applicable, no-account independent editorial page with safe fields, published snapshot, approved media, next action and neutral unavailable state? |

## Evidence recipe

1. Identify module, screen ID (when existing), role, device, current source revision and approved scope.
2. Record relevant official source page, exact pattern and original adaptation. Reuse the module references instead of accumulating unrelated screenshots.
3. Capture original rendered screenshots at task-required widths, including long/dense and alternate states. Include actual browser dimensions and fixture IDs. Do not present SVG as screenshot evidence.
4. Walk through primary path and negative path; inspect keyboard/touch, focus, contrast, errors, back navigation, permissions and related records. Record actual observations and reproduction steps.
5. Log findings with severity, evidence path, expected vs observed, fix, retest and remaining limitations. Store executed evidence under docs/evidence; approved references under relevant subgroup only after review.
6. Use TASK-010/011 and existing delivery workflow. Later domains remain candidates until their scheduled design reviews. No new work queue, runtime test claim or independent-review verdict is created by this library.

## Reference provenance

The module pages distinguish source text inspected this pass from links carried over from the prior research index. Official vendor pages are linked rather than redistributed. Wireframe SVG schematics are intentionally omitted per `development-kit` §3 so generic template boxes do not bias layout; visual proof begins with browser-inspected `ui-audit teardown` references and rendered static HTML prototypes (`ui-audit check` + Playwright screenshots) in TASK-011 and subsequent subgroups. All examples are fictional and must be reconciled with the canonical synthetic fixture before prototype testing.
