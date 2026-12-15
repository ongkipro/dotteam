# Knowledge & Documents — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-09 · D · AC-10, AC-14, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Find the current trusted document, understand its revision and link it to work.

## Original composition study

![Knowledge & Documents desktop and narrow composition](../candidates/modules/09-knowledge.svg)

[Open full-size SVG](../candidates/modules/09-knowledge.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Notion views and filters](https://www.notion.com/help/views-filters-and-sorts) | Linked database views | Carried from existing reference index |
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Table configuration and record context | Carried from existing reference index |
| [Plane work item views](https://docs.plane.so/core-concepts/views) | Saved filters and layouts over shared records | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Knowledge tree/search, centered article or editor with readable line length, contextual revision/related-record inspector; structured list for docs and files. |
| Tablet | Tree in collapsible rail, document main view, revision panel as drawer. |
| Mobile | Search-first document list; readable full-page article/editor; outline and attachments as sheet; preserve unsaved draft safely. |

## Interaction and visual states

**Primary journey:** Open current SOP revision, follow task/project link, edit draft and publish if permitted; distinguish pinned workflow revision from latest.

**Required state studies:** Archived, no result, draft conflict, inaccessible attachment, outdated review date, missing file.

**Reject:** Blank unrestricted database builder, unreadable editor toolbar, source revision omitted, unauthorized search snippets.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
