# Client Project Journey — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-06 · A4 / UI-09/10 · AC-07–09, AC-CJ-01–10, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Let a client understand approved progress, current risk and next step in one no-account visit.

## Original composition study

![Client Project Journey desktop and narrow composition](../candidates/modules/06-client-journey.svg)

[Open full-size SVG](../candidates/modules/06-client-journey.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [SharedStatus for agencies](https://sharedstatus.com/agencies) | No-account progress summary and ordered milestones; adopt curated DotTeam snapshots | Source text reviewed this pass |
| [ManyRequests client experience](https://help.manyrequests.com/en/articles/5440247-client-experience-and-client-view) | Client-oriented delivery context; login is not adopted | Carried from existing reference index |
| [Statusbrew shared reports](https://statusbrew.com/help/articles/shared-links-for-reports) | Read-only shared reports and expiry; live-data policy is not adopted | Source text reviewed this pass |
| [Apple HIG layout](https://developer.apple.com/design/human-interface-guidelines/layout) | Adaptive hierarchy and grouping | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Independent editorial white page; compact brand and objective; verified progress and date context above media; horizontal roadmap or readable stage list, approved preview, next action and contact. Editor separate internal split view with explicit publish/link management. |
| Tablet | Stack progress and delivery facts; use readable timeline; editor inspector becomes overlay; preserve no-login shell. |
| Mobile | Brand, title, published time, stage and progress above heavy content; vertical journey, approved media, client-safe next action and print. No internal bottom navigation. |

## Interaction and visual states

**Primary journey:** Manager selects allowlisted fields and asset revisions, previews exact draft, publishes and manages link separately; client reads snapshot; internal changes remain unpublished.

**Required state studies:** No publication, revoked/expired link, stale publication, unknown progress, retainer KPI, no action needed, withdrawn asset, stale preview conflict.

**Reject:** Logged-in admin shell, public raw data, auto-publish on task change, fictional deliverable as real work, unexplained risk.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
