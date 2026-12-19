# Business Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-14 · H; Batch 06 Cluster E (5A) · AC-01, AC-06, AC-14, AC-15, AC-17** | Accepted Cluster E Intake Triage direction ([DEC-023](../../../DECISIONS.md)): `Twenty` / `Attio` + `shadcn/ui` white table and right-hand triage peek drawer; candidate research, not approved rendered screens. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decision ([DEC-023](../../../DECISIONS.md), 2026-12-19):** Idea and internal request intake (`FR-14`) reuses the **`Twenty` / `Attio` + `shadcn/ui`** white table and right-hand detail/triage peek drawer (5A, excluding unrestricted database/schema builders) and enforces idempotent two-track `Captured → Triage` routing (`In-Scope` → `Task` without baseline change vs `Out-of-Scope` `ScopeChange` with schedule + `IDR` impact honoring `requiresOwnerApproval` per [DEC-020](../../../DECISIONS.md)).

## Design job

Connect business units, goals, ideas and internal requests to accountable project work.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | **Accepted Cluster E (5A) `Twenty` / `Attio` + `shadcn/ui` benchmark ([DEC-019](../../../DECISIONS.md), [DEC-023](../../../DECISIONS.md)):** clean white table, quick filters, and right-hand triage peek drawer | Carried from existing reference index; accepted 2026-12-19 |
| [Notion views and filters](https://www.notion.com/help/views-filters-and-sorts) | Historical reading only; unrestricted free-form database builders explicitly excluded ([DEC-023](../../../DECISIONS.md)) | Carried from existing reference index |
| [monday portfolio](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Secondary feature-scope comparison for portfolio/unit scope ([DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Plane work item views](https://docs.plane.so/core-concepts/views) | Secondary feature-scope comparison for saved filters over shared records ([DEC-019](../../../DECISIONS.md)) | Source text reviewed 2026-12-15 |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Business-unit scope and goals/requests list; selected record detail with target, actual/source or decision; linked project and vendor context. |
| Tablet | Stack goal summary and request list; filter by unit; detail overlay. |
| Mobile | More → business unit or goal/request list; capture idea quickly, then review in detail. |

## Interaction and visual states

**Primary journey ([DEC-020](../../../DECISIONS.md), [DEC-023](../../../DECISIONS.md)):** Capture idea/internal request (`Captured → Triage`, idempotent preserving original context) → route Track 1 `In-Scope` (create/link accountable `Task` without baseline change) OR Track 2 `Out-of-Scope` (`ScopeChange` recording schedule + `IDR` cost/contract impact and mandatory audit reason, honoring `requiresOwnerApproval` before `Baseline` revision); open goal data source.

**Required state studies:** Unassigned request, Track 1 `In-Scope` conversion, Track 2 `Out-of-Scope` `ScopeChange` gated by `requiresOwnerApproval`, deferred/rejected, unknown goal actual, archived unit, access denied.

**Reject:** Unrestricted database builder ([DEC-023](../../../DECISIONS.md)), vanity score, duplicated project record on retry, unapproved baseline mutation, undefined goal measurement.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
