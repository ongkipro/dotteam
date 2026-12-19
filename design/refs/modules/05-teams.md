# Team Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-05 · A3 / UI-07 · AC-01, AC-02, AC-04, AC-14, AC-17** | Candidate research, not approved UI or new requirements. Reviewed 2026-12-15; updated 2026-12-19 ([DEC-015](../../../DECISIONS.md), [DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md), [DEC-020](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md), [DEC-026](../../../DECISIONS.md)).

> **Owner decision alignment (2026-12-19 — [DEC-015](../../../DECISIONS.md), [DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md), [DEC-020](../../../DECISIONS.md), [DEC-022](../../../DECISIONS.md), [DEC-026](../../../DECISIONS.md)):** `Linear` multi-team properties (white-canvas `#FFFFFF` + `#4F46E5`) + `Attio`/`Twenty` + `shadcn/ui` scoped tables and Side Peek Drawer are primary layout drivers, while `monday`, `ClickUp`, and `Asana` remain secondary feature-scope references only. Operational authority follows the accepted `Director`/`CTO`/`Staff`/`owner` (`Paduka`) hierarchy (`owner`-exclusive org user/invitation/role administration). `Handover` retains sender custody until receiver `Acknowledge` (`24h` WIB escalation to leadership Inbox), and normal offboarding requires transferring open project/task ownership alongside physical asset `Return + physical condition inspection + Acknowledge` before completing offboarding; rendered UI verification executes directly on real React/Vite shells (`TASK-011` static HTML retired).

## Design job

Coordinate cross-team work and handovers using actual assignments, not inferred productivity.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Linear projects](https://linear.app/docs/projects) | Primary white-canvas multi-team properties and project grouping ([DEC-019](../../../DECISIONS.md)) | Aligned 2026-12-19 |
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Primary `shadcn/ui` + `Attio`/`Twenty` scoped member/handover tables and Side Peek Drawer ([DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [monday portfolio](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Secondary feature-scope reference only (portfolio scope, status and milestones; [DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [ClickUp task views](https://help.clickup.com/hc/en-us/articles/6310172583831-Use-Task-views) | Secondary feature-scope reference only (multiple views of work; [DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Asana timeline](https://help.asana.com/s/article/plan-and-execute-projects-with-timeline) | Secondary feature-scope reference only (dated bars, milestones and dependencies; [DEC-019](../../../DECISIONS.md)) | Source text reviewed this pass |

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
