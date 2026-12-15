# Reports & Analytics — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-13 · H / report expansion · AC-14, AC-15, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Compare periods and discover the source of each metric without manually duplicating reports.

## Original composition study

![Reports & Analytics desktop and narrow composition](../candidates/modules/13-reports.svg)

[Open full-size SVG](../candidates/modules/13-reports.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [monday portfolio](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Portfolio scope, status and milestones | Carried from existing reference index |
| [Stripe balance summary](https://docs.stripe.com/reports/balance) | Period selection, reconciled totals and itemized breakdown; not DotTeam accounting rules | Source text reviewed this pass |
| [Teamwork profitability](https://support.teamwork.com/projects/reports/profitability-report) | Project cost and revenue reporting | Carried from existing reference index |
| [Statusbrew report structure](https://statusbrew.com/help/articles/understanding-reports) | Reporting period, source and widgets | Source text reviewed this pass |
| [Statusbrew shared reports](https://statusbrew.com/help/articles/shared-links-for-reports) | Read-only shared reports and expiry; live-data policy is not adopted | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Scope/period/source/freshness controls; summary narrative and a few metrics; labeled comparison chart only when real data exists; drill-down table and print/export actions. |
| Tablet | Chart and table stack; filter toolbar collapses without losing current selection. |
| Mobile | Short highlights and scope first; chart with text alternative; drill-down lists; print/share only authorized reports. |

## Interaction and visual states

**Primary journey:** Select period, open a source metric, verify same records and export filtered result. Client report uses approved snapshot version, not internal live report.

**Required state studies:** Partial report, unknown actual, stale data, empty period, restricted metric, export failure.

**Reject:** Random independent numbers, unlabeled axes, charts for decoration, leaking restricted totals, external link showing live private data.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
