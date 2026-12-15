# Administration & Settings — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-16 · H; invite/access foundation earlier · AC-01, AC-02, AC-14, AC-16, AC-17, AC-20** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Manage authorized membership, scope, preferences and recovery with explicit impact.

## Original composition study

![Administration & Settings desktop and narrow composition](../candidates/modules/16-administration.svg)

[Open full-size SVG](../candidates/modules/16-administration.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Plane project settings](https://docs.plane.so/projects/project-settings) | Contextual settings and feature visibility | Source text reviewed this pass |
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Table configuration and record context | Carried from existing reference index |
| [Vercel Activity Log](https://vercel.com/docs/activity-log) | Chronological event list with actor and time | Source text reviewed this pass |
| [Apple HIG layout](https://developer.apple.com/design/human-interface-guidelines/layout) | Adaptive hierarchy and grouping | Carried from existing reference index |
| [Apple HIG tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars?changes=_5) | Stable labeled destinations | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Grouped settings navigation, focused record forms and members table; current role/scope and audit history; sensitive actions require clear confirmation. |
| Tablet | Settings rail collapses; full-width forms; role grants in focused panel. |
| Mobile | More → grouped settings list; full-page forms with visible save/cancel, confirmation sheet; no dense permission matrix forced onto phone. |

## Interaction and visual states

**Primary journey:** Invite authorized user, inspect team membership/grants, transfer unfinished work and remove access; review audit. Simulated roles are never real authorization.

**Required state studies:** Expired invitation, revoked session, pending changes, forbidden settings, unresolved reassignment, audit unavailable.

**Reject:** Role switcher as security, hidden consequential effects, unscoped audit, changing owner decisions from appearance settings.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
