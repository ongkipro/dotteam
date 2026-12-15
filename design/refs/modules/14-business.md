# Business Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-14 · H · AC-01, AC-06, AC-14, AC-15, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Connect business units, goals, ideas and internal requests to accountable project work.

## Original composition study

![Business Management desktop and narrow composition](../candidates/modules/14-business.svg)

[Open full-size SVG](../candidates/modules/14-business.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Table configuration and record context | Carried from existing reference index |
| [Notion views and filters](https://www.notion.com/help/views-filters-and-sorts) | Linked database views | Carried from existing reference index |
| [monday portfolio](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Portfolio scope, status and milestones | Carried from existing reference index |
| [Plane work item views](https://docs.plane.so/core-concepts/views) | Saved filters and layouts over shared records | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Business-unit scope and goals/requests list; selected record detail with target, actual/source or decision; linked project and vendor context. |
| Tablet | Stack goal summary and request list; filter by unit; detail overlay. |
| Mobile | More → business unit or goal/request list; capture idea quickly, then review in detail. |

## Interaction and visual states

**Primary journey:** Capture idea/request, triage, link to task or project and preserve original context; open goal data source.

**Required state studies:** Unassigned request, deferred/rejected, unknown goal actual, archived unit, access denied.

**Reject:** Unrestricted database builder, vanity score, duplicated project record, undefined goal measurement.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
