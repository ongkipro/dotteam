# DotTeam — UI/UX Reference and Flow Audit

Date: 2026-12-15 | Inspected main at [8c5d05b9e44d32bf0da0963d78c678d3326f97e4](https://github.com/ongkipro/dotteam/commit/8c5d05b9e44d32bf0da0963d78c678d3326f97e4).

## Findings

| Area | Baseline finding | Documentation action |
|---|---|---|
| Product definition | Canonical PRD 1.2, 12 specs, 21 benchmarks already exist | Preserve requirements and decisions; link specific references |
| Design evidence | design/refs contained only .gitkeep; no screenshot, approved mockup or static HTML prototype | Candidate [reference library](../../design/refs/README.md), original schematic, explicit approval status |
| Screen guidance | UI-01–10 had purpose, adaptation and acceptance, but no precise source-per-screen or reading order | Extend [04 Screen inventory](../spec/04-screen-inventory.md) with composition/action/route crosswalk |
| Flow guidance | State rules and AC scenarios were present but dispersed | Add three navigation/daily-work/client-publication Mermaid maps and 11 journey scripts; reuse AC IDs |
| Design workflow | TASK-010 tokens/shell and TASK-011 static prototypes are planned with owner review and ui-audit | Keep existing [TASKS](../../TASKS.md), [STATUS](../../STATUS.md), [DECISIONS](../../DECISIONS.md) and gate semantics unchanged |
| Prototype | No Google AI Studio source or rendered output in the inspected branch; source folders contain placeholders | Document export review boundary; no claim of an inspected preview |
| Architecture | Cloudflare stack remains proposed; dottask boundary and hosted configuration decisions remain open | No change to decisions, deployment, data, runtime or production queue |

## Research and limitations

Reviewed current relevant docs: AGENTS, STATUS, DECISIONS, TASKS, BUILD-LOG, PRD, architecture summary and specs 01, 02, 03, 04, 05, 09, 11 and 12 for design/flow. Checked official source text and available image descriptions for Apple layout/tab bars, Linear projects/updates/My Issues/Inbox, monday portfolio/timeline, Attio tables, ClickUp task views, Trello cards, Notion views, Basecamp features, ManyRequests client view, Process Street workflow, Teamwork profitability and ERPNext asset/expense patterns (exact links in the reference library). ManyRequests has client login; do not adopt that requirement for the DotTeam no-account read-only page. External product screenshots were not downloaded, republished or independently visually compared; no account-based product walkthrough was performed. Other benchmark links remain research targets for later design batches.

The original SVG is a schematic proposal, not an approved mockup or actual browser screenshot. No runtime, responsive, accessibility, package, production-security or UX task testing is performed by this documentation change. No changes to task status, ledger, or owner decisions. The local dotfiles tooling was not available in this connector-based review; do not invent a delivery run or independent reviewer verdict.

## Next actions (not execution queue)

1. Owner reviews the candidate library and confirms the proposed brand/locale/shell direction through TASK-010.
2. TASK-011 produces original A1 static prototypes with actual wide/narrow visual evidence and required ui-audit; include failure and dense-data fixtures.
3. After owner review, use A2–A4 journey scripts to design each small group. Do not implement all screens together.
4. If Google AI Studio output becomes available, audit its actual exported source and preview against the same screen and AC IDs before adopting any component. Keep production architecture and unresolved decisions unchanged.

No new normative requirement IDs or task contracts are introduced.
