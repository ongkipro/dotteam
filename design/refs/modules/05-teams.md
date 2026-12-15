# Team Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-05 · A3 / UI-07 · AC-01, AC-02, AC-04, AC-14, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Coordinate cross-team work and handovers using actual assignments, not inferred productivity.

## Original composition study

![Team Management desktop and narrow composition](../candidates/modules/05-teams.svg)

[Open full-size SVG](../candidates/modules/05-teams.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [monday portfolio](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Portfolio scope, status and milestones | Carried from existing reference index |
| [ClickUp task views](https://help.clickup.com/hc/en-us/articles/6310172583831-Use-Task-views) | Multiple views of work | Carried from existing reference index |
| [Asana timeline](https://help.asana.com/s/article/plan-and-execute-projects-with-timeline) | Dated bars, milestones and dependencies | Source text reviewed this pass |
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Table configuration and record context | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Team switcher and membership context; open work/blockers and handovers above member table; workload by assigned counts, estimates or availability only if basis exists. |
| Tablet | Member list and team summary; drawer for member details; handovers remain above secondary roster. |
| Mobile | Team selector, work and handover sections, member list; full-page member detail. |

## Interaction and visual states

**Primary journey:** Open receiving-team handover, acknowledge/request changes; inspect assigned tasks; membership transfer belongs to authorized settings.

**Required state studies:** Multiple memberships, no capacity data, unresolved reassignment, receiver unavailable, no access.

**Reject:** Employee scores, task counts as utilization, exposing unrelated teams or finance.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
