# Work Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-04 · A2 UI-05/06; B expansion · AC-03, AC-05, AC-14, AC-16, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Find, execute, review and unblock work without losing task context.

## Original composition study

![Work Management desktop and narrow composition](../candidates/modules/04-work.svg)

[Open full-size SVG](../candidates/modules/04-work.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Linear My Issues](https://linear.app/docs/my-issues) | Personal work grouping | Carried from existing reference index |
| [ClickUp task views](https://help.clickup.com/hc/en-us/articles/6310172583831-Use-Task-views) | Multiple views of work | Carried from existing reference index |
| [Trello cards and lists](https://support.atlassian.com/trello/docs/add-and-customize-cards-and-lists/) | Card hierarchy and list actions | Carried from existing reference index |
| [Plane work item views](https://docs.plane.so/core-concepts/views) | Saved filters and layouts over shared records | Source text reviewed this pass |
| [Plane create work items](https://docs.plane.so/introduction/tutorials/create-work-items) | Peek drawer and full record view | Source text reviewed this pass |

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
