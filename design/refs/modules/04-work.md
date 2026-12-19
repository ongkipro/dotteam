# Work Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-04 · A2 UI-05/06; B expansion · AC-03, AC-05, AC-14, AC-16, AC-17** | Candidate research, not approved UI or new requirements. Reviewed 2026-12-15; updated 2026-12-19 ([DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md), [DEC-020](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md)).

> **Owner decision alignment (2026-12-19 — [DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md), [DEC-020](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md)):** `Linear` white-canvas priority queue (`#FFFFFF` + `#4F46E5`, never dark theme) + `Attio`/`Twenty` + `shadcn/ui` right-hand Side Peek Drawer are primary layout drivers, while `ClickUp`, `Trello`, and `Plane` remain secondary feature-scope references only. Transitioning `In progress → In review` requires `>= 1` ready `Evidence` item; only an authorized Reviewer (`Director`/`CTO`/`owner` or designated project reviewer) can sign off `Done` (`Staff` self-`Done` returns `403 FORBIDDEN`; `Request Changes` returns the task to `In progress` with the same assignee while preserving prior evidence); rendered UI verification executes directly on real React/Vite shells (`TASK-011` static HTML retired).

## Design job

Find, execute, review and unblock work without losing task context.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Linear My Issues](https://linear.app/docs/my-issues) | Primary white-canvas personal work priority queue ([DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Primary `shadcn/ui` + `Attio`/`Twenty` dense list and right-hand Side Peek Drawer ([DEC-019](../../../DECISIONS.md)) | Aligned 2026-12-19 |
| [ClickUp task views](https://help.clickup.com/hc/en-us/articles/6310172583831-Use-Task-views) | Secondary feature-scope reference only (multiple views of work; [DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Trello cards and lists](https://support.atlassian.com/trello/docs/add-and-customize-cards-and-lists/) | Secondary feature-scope reference only (card hierarchy and list actions; [DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Plane work item views](https://docs.plane.so/core-concepts/views) | Secondary feature-scope reference only (saved filters and layouts over shared records; [DEC-019](../../../DECISIONS.md)) | Source text reviewed this pass |
| [Plane create work items](https://docs.plane.so/introduction/tutorials/create-work-items) | Secondary feature-scope reference only (peek drawer and full record view concepts; [DEC-019](../../../DECISIONS.md)) | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | List as dense default; board with compact labeled columns and task cards; drawer exposes status, priority, owner, dates, acceptance, evidence and activity. |
| Tablet | Two or three board columns in scoped scroll region; list alternative; drawer as overlay. |
| Mobile | Work tab grouped by Today, Upcoming, Overdue; list default with full-screen detail and menu-based status changes; no mandatory drag. |

## Interaction and visual states

**Primary journey:** Open task, start, flag blocker without changing execution status, add evidence, submit review; reviewer accepts or requests changes.

**Required state studies:** Required blocker, dependency, unknown dates, overdue, review rejected, conflict, no assignments, offline draft.

**Reject:** Drag-only actions, priority conflated with status, tasks complete before acceptance, status color without label.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
