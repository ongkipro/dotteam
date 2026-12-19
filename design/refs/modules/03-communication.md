# Project Communication — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-03 · A2 / UI-04; B / D expansion · AC-03, AC-04, AC-14, AC-17** | Candidate research, not approved UI or new requirements. Reviewed 2026-12-15; updated 2026-12-19 ([DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md)).

> **Owner decision alignment (2026-12-19 — [DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md)):** `Basecamp` contextual project home + `Linear` white-canvas chronology (`#FFFFFF` + `#4F46E5`) are primary layout drivers, while `Slack` threads and Activity remain secondary feature-scope references only (no full chat replacement). `Handover` retains sending team/owner custody until receiver `Acknowledge` (`Request Changes` keeps sender custody), triggering an automated `24h` `Asia/Jakarta` WIB escalation to leadership Inbox if unacknowledged; once-daily WIB auto-populated check-ins summarize linked tasks/evidence/blockers with zero duplicate manual reporting; rendered UI verification executes directly on real React/Vite shells (`TASK-011` static HTML retired).

## Design job

Coordinate project work asynchronously with traceable decisions, evidence and handovers.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Basecamp features](https://basecamp.com/features) | Primary contextual project home, handover cards, and auto-populated check-ins ([DEC-019](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md)) | Carried from existing reference index |
| [Linear project updates](https://linear.app/docs/initiative-and-project-updates) | Primary white-canvas structured health and update chronology ([DEC-019](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md)) | Carried from existing reference index |
| [Slack threads](https://slack.com/help/articles/115000769927-Use-threads-to-organize-discussions) | Secondary feature-scope reference only (thread-specific context and notification preferences; [DEC-019](../../../DECISIONS.md)) | Source text reviewed this pass |
| [Slack Activity](https://slack.com/help/articles/19693583638803-Get-your-work-done-from-the-Activity-view) | Secondary feature-scope reference only (dense/detailed inbox and filters; [DEC-019](../../../DECISIONS.md)) | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Project breadcrumb and pinned decision/blocker, main chronological update stream with authors and evidence; optional thread inspector; composer anchored to project. |
| Tablet | Stack thread inspector or overlay it; retain visible project title and active thread subject. |
| Mobile | Project updates list opens full-page thread; sticky composer respects keyboard and safe areas; assigned actions appear separately in inbox. |

## Interaction and visual states

**Primary journey:** Post structured update from selected task evidence; mention authorized teammate; offer handover and receiver acknowledges or requests changes.

**Required state studies:** Draft not saved, edit conflict, mention outside scope, unread vs action pending, requested changes, withdrawn access.

**Reject:** Detached chat clone, duplicate task reporting, unread count treated as completion, unscoped mention suggestions.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
