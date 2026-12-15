# Command Center — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-01 · A1 / UI-01 · AC-14, AC-15, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Find the next decision or next assigned action without reading the whole workspace.

## Original composition study

![Command Center desktop and narrow composition](../candidates/modules/01-overview.svg)

[Open full-size SVG](../candidates/modules/01-overview.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Linear projects](https://linear.app/docs/projects) | Project summary and milestones | Carried from existing reference index |
| [monday portfolio](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Portfolio scope, status and milestones | Carried from existing reference index |
| [Apple HIG layout](https://developer.apple.com/design/human-interface-guidelines/layout) | Adaptive hierarchy and grouping | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Scope and freshness in the toolbar; a prominent decision strip; three small metrics; portfolio on the left and action queue on the right; recent update list beneath. Member replaces the portfolio lead with today's next task and blocker. |
| Tablet | Collapse rail; keep decision before portfolio; two metrics per row, action queue moves above secondary updates. |
| Mobile | Home tab; same role and filters as desktop; decision/next work first, then two compact metrics and short project list. |

## Interaction and visual states

**Primary journey:** Metric source opens a filtered list; action opens the original task or approval; Back restores period and filters.

**Required state studies:** No assignments vs no matches; partial finance failure; stale data; unknown metric; role removal.

**Reject:** Equal-card bento grid, invented trend, owner data on member home, scope changes by viewport.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
