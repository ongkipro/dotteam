# Project Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-02 · A1 UI-02 / A2 UI-03 · AC-01, AC-05, AC-06, AC-17** | Candidate research, not approved UI or new requirements. Reviewed 2026-12-15; updated 2026-12-19 ([DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md), [DEC-020](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md), [DEC-024](../../../DECISIONS.md)).

> **Owner decision alignment (2026-12-19 — [DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md), [DEC-020](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md), [DEC-024](../../../DECISIONS.md)):** `Linear` (white-canvas structural adaptation on `#FFFFFF` + `#4F46E5`, never dark theme) + `Attio`/`Twenty` + `shadcn/ui` tables and right-hand Side Peek Drawer are primary layout drivers, while `monday` and `Asana` remain secondary feature-scope references only. Project health is deterministic in `Asia/Jakarta` WIB (`On track` / `At risk` / `Off track` + 1-line factual reason) with optional 7-day expiring audited `Director`/`CTO`/`owner` override always showing computed base health (`Staff` `403 FORBIDDEN`). `Finite` projects (`reporting_mode = 'finite'`) report `weighted_milestone_pct`, whereas `Retainer` projects (`reporting_mode = 'retainer'`) hide artificial `0–100%` lifecycle progress bars and show `period_kpi_summary` (missing actuals labeled `Unknown`, never `0`). Strategic projects support optional per-project `requiresOwnerApproval` gating baseline/scope changes and client publication to `owner` (`Paduka`); rendered UI verification executes directly on real React/Vite shells (`TASK-011` static HTML retired).

## Design job

Understand project health, current phase and accountable next action; find or open any permitted project.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Linear projects](https://linear.app/docs/projects) | Primary white-canvas project summary, weighted milestones, and deterministic health ([DEC-019](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md)) | Carried from existing reference index |
| [monday portfolio](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Secondary feature-scope reference only (portfolio scope, status and milestones; [DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Asana timeline](https://help.asana.com/s/article/plan-and-execute-projects-with-timeline) | Secondary feature-scope reference only (dated bars, milestones and dependencies; [DEC-019](../../../DECISIONS.md)) | Source text reviewed this pass |
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Primary table configuration, Side Peek Drawer, and record context ([DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Directory table with project/owner/health/next dated milestone; detail shows header, compact journey strip, current focus and project tabs; side panel for owner/evidence. |
| Tablet | Adapt columns to project plus owner/health; place secondary fields in detail; collapse optional inspector. |
| Mobile | Searchable project list; full-page project overview with Overview, Tasks, Updates and More; vertical milestones; sticky contextual action only when required. |

## Interaction and visual states

**Primary journey:** Open directory row, inspect milestones and related work; create from template only for granted role; return to previous search.

**Required state studies:** Draft, on hold, canceled, overdue stage, unknown progress, revised target, no results, unauthorized.

**Reject:** Treating project health as completion or hiding risk behind a progress bar; separate databases per view.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
