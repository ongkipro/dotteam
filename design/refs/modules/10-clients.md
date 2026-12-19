# Client Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-10 · E; Batch 06 Cluster E (5A) · AC-06, AC-07, AC-14, AC-17** | Accepted Cluster E Client Directory & Request Triage direction ([DEC-023](../../../DECISIONS.md)): `Twenty` / `Attio` + `shadcn/ui` white table and right-hand triage peek drawer; candidate research, not approved rendered screens. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decision ([DEC-023](../../../DECISIONS.md), 2026-12-19):** Client Directory, Contacts, and Intake Triage reuse the internal **`Twenty` / `Attio` + `shadcn/ui`** clean white table, quick filters, and right-hand detail/triage peek drawer (no separate heavy sales CRM). Requests follow two-track `Captured → Triage` routing: Track 1 `In-Scope` creates/links an accountable `Task` without baseline change; Track 2 `Out-of-Scope` `ScopeChange` records schedule + `IDR` cost/contract impact and mandatory audit reason, honoring per-project `requiresOwnerApproval` ([DEC-020](../../../DECISIONS.md)).

## Design job

Find client context, agreed scope and decisions; keep changes from silently altering delivery.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | **Accepted Cluster E (5A) `Twenty` / `Attio` + `shadcn/ui` benchmark ([DEC-019](../../../DECISIONS.md), [DEC-023](../../../DECISIONS.md)):** clean white data table, quick filters, and right-hand detail/triage peek drawer | Carried from existing reference index; accepted 2026-12-19 |
| [Teamwork profitability](https://support.teamwork.com/projects/reports/profitability-report) | Secondary feature-scope comparison for project cost vs revenue reporting basis ([DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [ManyRequests client experience](https://help.manyrequests.com/en/articles/5440247-client-experience-and-client-view) | Historical reading only; login portal is not adopted ([DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Statusbrew shared reports](https://statusbrew.com/help/articles/shared-links-for-reports) | Historical reading only; live-data report widgets are not adopted ([DEC-019](../../../DECISIONS.md)) | Source text reviewed 2026-12-15 |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Directory table; profile header with contacts and permitted actions; tabs for projects, requests, contract metadata, deliverables; detail drawer for change impact. |
| Tablet | Profile overview stacked; fewer table columns with full detail on selection. |
| Mobile | Client list to full profile; linked projects and requests prioritized; scope-change form uses stepwise sections. |

## Interaction and visual states

**Primary journey ([DEC-020](../../../DECISIONS.md), [DEC-023](../../../DECISIONS.md)):** Capture client request (`Captured → Triage`) in right-hand triage drawer → classify Track 1 `In-Scope` (bug fix/minor clarification → create/link accountable `Task` without altering `baseline_version`, `Budget`, or `PublicSnapshot`) OR Track 2 `Out-of-Scope` (`ScopeChange` recording schedule + `IDR` cost/contract impact and mandatory non-empty audit reason → `Director`/`CTO` approves on standard projects, or `owner` / `Paduka` exclusively when `requiresOwnerApproval = true`, preserving immutable prior baseline and publication history).

**Required state studies:** Missing contact, Track 1 `In-Scope` conversion, Track 2 `Out-of-Scope` `ScopeChange` pending `owner` approval (`requiresOwnerApproval = true`; unilateral `Director`/`CTO` approval denied `403 FORBIDDEN`), deferred/rejected request, stale revision, inaccessible contract, no published page.

**Reject:** Separate heavy sales CRM clone, unapproved scope changes silently altering baseline/snapshot, unilateral `Director`/`CTO` approval on `requiresOwnerApproval = true` projects, exposing private contact/costs in public page.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
