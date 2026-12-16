# 12 — Acceptance, Traceability and Validation Plan

[Back to index](../PRD.md)

Version: 1.2 | Reviewed: 2026-12-15 | Status: requirements and proposed test plan; no application test results

This document connects the original product brief to implementation evidence. A requirement is not complete merely because a screen, paragraph or tool name exists. Deliver the applicable UI, service, permissions, persistence, failure behavior and evidence together. Targets below are DotTeam proposals to validate in Batch 00, not measured capacity or vendor guarantees.

## Original-request coverage

| Request | Required interpretation | Specification / requirement | Delivery evidence |
|---|---|---|---|
| Private team workspace | One private organization; invitation-only people and scoped agents; optional brands/units | FR-05, FR-16; [01](01-product-benchmark.md), [08](08-security-quality.md) | AC-01, AC-02; no public registration |
| Project communication is the foundation | Project context, updates, threads, decisions, blockers and cross-team handover connect to execution | FR-02–05; [02](02-feature-specification.md) | AC-03, AC-04; usable daily loop |
| Updates, priority, tasks, progress and workflow maps | Distinct states, accountable owner, evidence, canonical ordering, baseline and understandable flow | FR-02, FR-04, FR-08; [02](02-feature-specification.md) | AC-03, AC-05, AC-06, AC-10 |
| Multi-user and multi-team | A user can work in multiple teams and shared projects without seeing unrelated work | FR-05; [06](06-architecture-data.md), [08](08-security-quality.md) | AC-01, AC-02, AC-14 |
| Complex capability, concise presentation | Persona summaries, controlled navigation, source drill-down, progressive disclosure and explicit unknown/stale states | FR-01, FR-13; [03](03-design-system.md), [04](04-screen-inventory.md) | AC-15, AC-17; usability targets |
| Finance and office/digital assets | Controlled operational finance, actual payments, inventory, custody, maintenance and renewals | FR-11–12; [02](02-feature-specification.md) | AC-12, AC-13 in operational release |
| Combined Monday, Linear, ClickUp, Trello, Notion and related benchmarks | Adopt useful patterns in one original system; no promise of full parity | [01](01-product-benchmark.md), [03](03-design-system.md) | Reviewed reference-to-component mapping; UI-01–10 |
| Attractive clean white UI | White content, readable hierarchy, controlled module accents, useful status/color and genuine deliverable previews | [03](03-design-system.md), [11](11-apple-design-review.md) | AC-17; actual visual evidence |
| Desktop responsive + tablet, and mobile web app | Two adaptive internal shells with shared data; touch-first mobile and installable PWA where supported | [03](03-design-system.md), [04](04-screen-inventory.md) | AC-16, AC-17 at agreed widths/devices |
| Client progress without login | Responsive Project Journey with approved snapshot, active unlisted link and no internal access | FR-06; [05](05-client-journey.md) | AC-07–09; UI-09–10 |
| Optional client outputs | Shareable live journey, milestone/deliverable view and versioned printable report; verified approval later if enabled | FR-06, FR-13; [05](05-client-journey.md) | AC-07, AC-09, AC-15 |
| MCP and/or CLI sync | Shared service and records; safe reads/writes, identity, conflict handling and tested client adapters | FR-07, FR-15; [07](07-api-cli-mcp.md) | AC-11, AC-18; pinned compatibility record |
| Entire hosted infrastructure on Cloudflare | Workers, D1 and private R2 foundation; additional Cloudflare services only as justified | [06](06-architecture-data.md), [10](10-cloudflare-platform.md) | AC-19, AC-20; runtime/restore/cost evidence |
| Apple system or Apple Design Skill inspiration | Web-adapted craft and accessibility review, preserving white scope and existing benchmarks | [11](11-apple-design-review.md) | AC-17; evidence-based review, no certification claim |
| Complete improved Markdown under docs | PRD entry point, linked focused specs, decision register and honest review evidence | [PRD](../PRD.md), [09](09-delivery-roadmap.md) | Internal links, coverage and consistency check |

## Shared synthetic fixture

Use synthetic names and records; never seed production client or staff data from the public repository. Fixtures MUST include an owner/manager, a member of Team A, a member of Team B, an unrelated user, a finance-only operator, a scoped agent and two unrelated clients. One shared project includes A+B; another is private to B. Distinguish membership from approval and finance capabilities. No real email, token, key or bank detail belongs in a fixture.

The finite-project example has approved baseline v1 with milestone weights 20, 30 and 50. With the first two verified complete, progress is 50%. Adding an approved fourth milestone of weight 25 creates baseline v2: those same completed milestones now give 40%, with the scope-change reason displayed internally. A client snapshot published under v1 remains 50% until a new publication is explicitly reviewed; old published versions retain their own baseline. A zero denominator displays Unknown. A retainer fixture shows period outcomes instead of a finite-project percentage. This is example arithmetic, not an existing project.

The finance fixture keeps a single currency: expected contract value IDR 20,000,000; actual receipts IDR 8,000,000; actual payments IDR 3,000,000. Period net cash movement is IDR 5,000,000 and must not be labeled profit or total revenue. A separate cost/revenue basis is necessary to calculate project margin. Store according to the explicit currency/minor-unit contract; formatting must not silently round stored amounts. The asset fixture has one active custodian and an acknowledged return before reassignment.

Include long names and descriptions, empty projects, many records, overdue and undated work, canceled items, reopened work, archived records, forbidden finance, failed uploads, revoked users and inaccessible attachments. A polished happy-path fixture alone is insufficient.

## End-to-end acceptance scenarios

| ID | Scenario | Required observable outcome |
|---|---|---|
| AC-01 | Invite and cross-team project | Only authorized invitations activate. A+B can collaborate on the shared project; unrelated user cannot discover it through detail, search, counters, exports or files. One accountable owner is preserved. |
| AC-02 | Transfer or remove a member | Open work is reassigned or explicitly unresolved. Next protected request fails after removal, including CLI/MCP, queued work rechecks and downloads; authorship/history remains. Saved or previously downloaded copies cannot be recalled. |
| AC-03 | Daily task execution | Member finds next work, starts, flags blocker, shares evidence and submits review. Blocked does not erase execution status; review criteria control Done; reopening records reason and invalidates dependent completion where required. |
| AC-04 | Communication and handover | Structured update reuses real tasks. Authorized mention creates one inbox item; reading/dismissing a notification does not resolve its task. Receiver can acknowledge/request changes on handover; decisions and edited content remain traceable. |
| AC-05 | Verified progress | The v1 fixture yields 50%, unknown differs from zero, canceled/excluded work follows baseline rules and health is independent. Unverified evidence or a passing CI job cannot approve a milestone automatically. |
| AC-06 | Scope and period change | Authorized scope revision creates v2 with reason and recalculates 40%; history is preserved. Retainer boundaries, overdue dates and report periods use the chosen timezone. |
| AC-07 | Preview and publication | Publisher previews an exact draft/source revision. Concurrent source/draft changes require revalidation. Successful publication atomically activates an immutable allowlisted version; internal edits remain unpublished. Page and printable/PDF report identify the same publication. |
| AC-08 | Client isolation | Known private fixture strings, internal IDs/URLs, finance, comments and drafts are absent from all public response payloads, metadata, previews, caches and accessible assets. Client A cannot read B. |
| AC-09 | Link, archive and action lifecycle | Random/expired/revoked links fail closed on the next request. Snapshot withdrawal, link rotation and archive behave separately and consistently. A final retained share requires explicit expiry. Viewing is never approval; any verified approval binds recipient and exact revision, resisting replay. |
| AC-10 | Workflow run | Run pins its definition/SOP revision; step ownership, dependencies and approvals determine transitions. Failed/retried step has one business effect. Visual graph has an equivalent accessible ordered view. |
| AC-11 | Web/CLI/MCP consistency | Same authorized action returns the committed resource/version in each transport. Duplicate retry is idempotent; concurrent stale version fails without lost update or false success audit. Revocation, pagination, JSON errors and each supported client version are exercised. |
| AC-12 | Operational finance | Draft/approve/payment/correction remain distinct. Fixture cash is IDR 5,000,000; duplicate payment import is rejected/deduplicated; unauthorized actor cannot read amounts or approve. Posted correction preserves original entry. |
| AC-13 | Asset custody and renewal | Two concurrent assignments cannot both succeed. Custody history, return/condition and retirement remain visible to authorized roles. Renewal can create a reminder/request; it never purchases or charges automatically. |
| AC-14 | Scoped search and inbox | Results, snippets, counts, saved views, related-record selectors and notification previews use current resource/field grants. A removed user or narrower agent cannot recover data through an old cursor or export. |
| AC-15 | Summary and report integrity | Overview/report use the same definitions, filters, timezone and source versions. Unknown/partial/stale states are honest; missing finance data is not zero. Source links work only for authorized viewers. AI-off does not break metrics. |
| AC-16 | PWA and degraded connection | Browser use needs no installation. Unsupported installation/push has a usable fallback. Offline/expired session never shows an uncommitted write as saved, never queues a sensitive action silently and clears disallowed private cache on sign-out/account switch. |
| AC-17 | Responsive and accessible UI | UI-01–10 support keyboard, touch, focus recovery, readable typography, white backgrounds and meaningful colors. Mobile has its own navigation/detail behavior; tablet works in both orientations. Approved numeric contrast and actual state/viewport evidence exist. |
| AC-18 | External event and agent control | Invalid webhook signature fails; duplicated/out-of-order events cannot overwrite a newer source state. Scoped agents cannot approve themselves, escalate grants, reveal secrets or follow malicious instructions in records. Delivery/provider failure is visible and retryable. |
| AC-19 | Hosted-runtime integrity | Selected Workers/D1/R2/auth versions run in staging; D1 conditional mutation/audit/outbox are atomic, uploads use a recoverable lifecycle, private routes bypass SPA fallback and every environment has isolated bindings. |
| AC-20 | Recovery and release | Restore database plus referenced immutable files into isolation; reconcile versions and pending jobs, preserve revoked-access policy and avoid replaying external side effects. Confirm release evidence, operator/rollback plan and measured usage/cost before live business data. |

When a scenario covers a later feature, record Deferred with its batch and dependency, not Pass. For example, the pilot can validate printed browser output while server-generated PDF, verified client approval and finance remain deferred. Every enabled path still needs its applicable security and failure checks.

AC-07–09 are expanded by AC-CJ-01–10 in [05 Client Journey](05-client-journey.md). AC-11 and AC-18 are expanded by AC-INT-01–12 in [07 API, CLI and MCP](07-api-cli-mcp.md). Keep these child checks attached to their parent scenario instead of creating contradictory copies of the acceptance rules.

## Proposed validation envelope and budgets

These numbers are **test assumptions** for a small private-team product with headroom, not the user's actual team size. Record or revise them in Batch 00 and pin the fixture/device/network/runtime in evidence. Do not silently claim support beyond the tested envelope.

| Dimension | Starting validation target |
|---|---|
| Data | 1 organization, 3 business units, 10 teams, 50 users, 100 projects (25 active), 10,000 tasks, 50,000 comments/updates and 5,000 file metadata records; file bodies stay in R2 |
| Concurrency | 20 active internal sessions plus 10 simultaneous client-page readers with a declared read/write mix; representative 15-minute steady run and a burst/conflict test |
| API | p95 ordinary bounded list/detail read <=750 ms; p95 ordinary mutation <=1,500 ms, measured client-to-Worker in the agreed region/network. Separate uploads, exports, PDF and provider calls from interactive endpoints. Errors/timeouts count; do not discard failures. |
| User feedback | Immediate visible pending state on action; navigation keeps shell/context. Show a recoverable error on failure and preserve permitted drafts. Never wait for a notification/AI job before acknowledging a committed task write. |
| First useful view | Core work/project and Client Journey summary usable within 3 seconds on the selected midrange phone and recorded mobile-network profile; report cold/warm results and p75. Heavy previews load after the summary. |
| Freshness | Own mutation reflected by response/refetch; foreground polling/invalidation budget initially <=30 seconds for other users' ordinary changes. Derived summary/job target <=60 seconds under normal test load, with visible as-of/lag when exceeded. Explicit refresh is available. |
| Access revocation | All subsequent protected server requests check authoritative current grants/link state; no grace period based on stale cache. An already rendered or downloaded copy is outside server recall. |
| Notification | In-app is the launch baseline. Deduplicate by recipient/event, recheck scope at display/delivery and distinguish queued/sent/failed/read. External email/push requires a separately verified adapter and consent/preferences. |
| Pagination and export | Before exposing a collection, record and enforce its default and maximum page size in the API contract as required by [07](07-api-cli-mcp.md). Limits may differ by payload; no collection defaults to unbounded results. Large exports are bounded jobs with current permissions and private expiry; the pilot may cap export size and explain the limit. |
| Recovery | Proposed coordinated D1+R2 recovery objective: RPO <=24 hours and RTO <=8 hours for the pilot. Confirm with a real restore exercise and business owner before production; tighter D1 Time Travel alone does not prove whole-system recovery. |
| Cost | Record expected requests/CPU, DB reads/writes/storage, file volume, jobs, logs, email and optional AI/PDF usage. Agree monthly budget, alerts and operator response before enabling paid/optional features; no assumed free operation. |

Avoid a polling storm: suspend/reduce background refresh, use scoped batched queries, back off after errors and measure database read cost. Freshness targets do not mandate WebSockets. Never use stale read replicas or KV to decide current access just to meet latency targets. Ordinary availability and cost targets must be agreed after the spike; this PRD does not invent a contractual SLA.

## Accessibility and usability evidence

Target WCAG 2.2 AA. Test readable reflow at 320 CSS pixels where applicable, 200% text resize, 400% browser zoom/reflow, keyboard-only use, visible/unobscured focus, screen-reader labels and meaningful reading order. Complex tables/graphs may use an appropriately labeled two-dimensional region, but the surrounding page and core task flow must reflow. Charts and workflow canvases need an equivalent readable list/table and a non-drag interaction path.

Test product layouts at 360/390/430, 768/1024 and 1280/1440/1920 widths plus tablet portrait/landscape. DotTeam's mobile touch target is 44 by 44 CSS pixels where practical; WCAG 2.2 AA target-size rules are a distinct minimum with exceptions. Verify applicable text/non-text contrast numerically; pale borders cannot be the only boundary of an essential control. Respect reduced motion, device safe areas and system text scaling. Use the [W3C WCAG 2.2 Recommendation](https://www.w3.org/TR/WCAG22/) for exact criteria, not a claim that Apple styling guarantees accessibility.

Run task-based sessions with representative owner, manager/member and client participants. Record whether they find next work/blocker in under 60 seconds, identify project owner/health/next milestone, post an evidence-based update and understand a client page without instruction. Report failures and fixture/sample limitations; no invented satisfaction or productivity statistics. User preference for clean/concise must be tested with realistic data, not empty attractive cards.

## Evidence and scope rules

Every implementation batch records baseline commit, changed requirements/AC IDs, design reference, deployed/tested commit, exact commands or reproducible steps, actual results, unresolved issues and recovery path. Use [09 Roadmap](09-delivery-roadmap.md), `docs/evidence/` (created on the first executed visual or runtime artifact in `TASK-011` / `TASK-019`) and the repository delivery contract: task contracts in root [TASKS.md](../../TASKS.md) cite these AC IDs as their primary requirement, and run evidence is recorded in `.delivery/` through `delivery-ledger`. Artifact paths and actual run IDs must exist. A documentation review can establish coverage and consistency only; it cannot establish runtime, security, accessibility or visual quality.

Status vocabulary: Proposed, Implemented/unverified, Verified with evidence, Blocked with reason, Deferred with target batch. There is no blanket product Pass while any required enabled path is unverified. The [review record](../research/2026-12-15-prd-review.md) lists the gaps addressed by this revision and decisions still awaiting real measurements.
