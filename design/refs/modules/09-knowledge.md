# Knowledge & Documents — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-09 · D; Batch 06 Cluster E (5B) · AC-10, AC-14, AC-17** | Accepted Cluster E Knowledge & Docs direction ([DEC-023](../../../DECISIONS.md), [DEC-028](../../../DECISIONS.md)): `Notion Docs / Wikis` reading-focused tree and editor (explicitly excluding free-form database builders; standalone and independent of `FR-08` workflows); candidate research, not approved rendered screens. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decisions ([DEC-023](../../../DECISIONS.md), [DEC-028](../../../DECISIONS.md), 2026-12-19):** Knowledge & SOP Documents adopt the **`Notion Docs / Wikis`** clean left folder/outline tree, centered white versioned reading/editor view, and linked-task/revision inspector, while **explicitly excluding** unrestricted free-form user database or schema builders. Per `DEC-028`, `FR-09` Knowledge & Documents and `FR-08` `Workflow` are **completely independent domains**: `FR-09` documents stand on their own without requiring a workflow, and `FR-08` workflows own their own step instructions and `WorkflowVersion` `pinned_version` without requiring an `FR-09` document (`nullable doc_id` on a workflow step is strictly an optional reference link).

## Design job

Find the current trusted document, understand its revision and link it to work.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Notion views and filters](https://www.notion.com/help/views-filters-and-sorts) | **Accepted Cluster E (5B) `Notion Docs / Wikis` benchmark ([DEC-023](../../../DECISIONS.md)):** left folder/outline tree, centered white versioned SOP reading/editor view, and linked-task/revision inspector (**free-form database/schema builder explicitly excluded**) | Carried from existing reference index; scoped 2026-12-19 |
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Structured list/table chrome (`shadcn/ui` + `Attio`/`Twenty` per [DEC-019](../../../DECISIONS.md)) for document & file index | Carried from existing reference index |
| [Plane work item views](https://docs.plane.so/core-concepts/views) | Secondary feature-scope comparison for saved filters over shared records ([DEC-019](../../../DECISIONS.md)) | Source text reviewed 2026-12-15 |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Knowledge tree/search, centered article or editor with readable line length, contextual revision/related-record inspector; structured list for docs and files. |
| Tablet | Tree in collapsible rail, document main view, revision panel as drawer. |
| Mobile | Search-first document list; readable full-page article/editor; outline and attachments as sheet; preserve unsaved draft safely. |

## Interaction and visual states

**Primary journey ([DEC-023](../../../DECISIONS.md), [DEC-028](../../../DECISIONS.md)):** Browse left folder/outline tree → open current versioned document in centered white reading/editor view → inspect linked tasks, optional referencing workflow steps (`nullable doc_id`), and revisions → publish new doc `v2` if permitted without silently mutating active `v1` workflow runs (whose own `WorkflowVersion` `pinned_version` stays intact unless explicitly upgraded by `Director`/`CTO`/`owner`).

**Required state studies:** Standalone doc with zero linked workflows, optional `nullable doc_id` reference from a workflow step, archived, no result, draft conflict, inaccessible attachment, outdated review date, missing file, active workflow run pinned to `v1` while a referenced doc `v2` is published.

**Reject:** Unrestricted free-form user database/schema builder ([DEC-023](../../../DECISIONS.md)), mandatory coupling between `FR-09` documents and `FR-08` workflows ([DEC-028](../../../DECISIONS.md)), unreadable editor toolbar, source revision omitted, unauthorized search snippets.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
