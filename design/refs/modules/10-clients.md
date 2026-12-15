# Client Management — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-10 · E · AC-06, AC-07, AC-14, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Find client context, agreed scope and decisions; keep changes from silently altering delivery.

## Original composition study

![Client Management desktop and narrow composition](../candidates/modules/10-clients.svg)

[Open full-size SVG](../candidates/modules/10-clients.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Table configuration and record context | Carried from existing reference index |
| [Teamwork profitability](https://support.teamwork.com/projects/reports/profitability-report) | Project cost and revenue reporting | Carried from existing reference index |
| [ManyRequests client experience](https://help.manyrequests.com/en/articles/5440247-client-experience-and-client-view) | Client-oriented delivery context; login is not adopted | Carried from existing reference index |
| [Statusbrew shared reports](https://statusbrew.com/help/articles/shared-links-for-reports) | Read-only shared reports and expiry; live-data policy is not adopted | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Directory table; profile header with contacts and permitted actions; tabs for projects, requests, contract metadata, deliverables; detail drawer for change impact. |
| Tablet | Profile overview stacked; fewer table columns with full detail on selection. |
| Mobile | Client list to full profile; linked projects and requests prioritized; scope-change form uses stepwise sections. |

## Interaction and visual states

**Primary journey:** Capture request, triage, inspect scope/time/cost impact, approve revision only under proper grants; preserve publication history.

**Required state studies:** Missing contact, request deferred/rejected, approved change, stale revision, inaccessible contract, no published page.

**Reject:** Full sales CRM clone, unapproved scope changes, exposing private contact/costs in public page.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
