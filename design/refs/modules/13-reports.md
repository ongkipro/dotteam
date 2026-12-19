# Reports & Analytics — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-13 · H / report expansion · AC-14, AC-15, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Compare periods and discover the source of each metric without manually duplicating reports.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [monday portfolio](https://support.monday.com/hc/en-us/articles/13337066797202-The-portfolio-solution) | Portfolio scope, status and milestones | Carried from existing reference index |
| [Mercury Accounting](https://mercury.com/accounting-integrations) | **Accepted Batch 07 financial cash-ledger report benchmark ([DEC-025](../../../DECISIONS.md)):** `IDR`-primary `Net Cash Movement` (`net_cash_idr`) and tabular drill-down ledger (never labeled `Profit` or total revenue) | Accepted 2026-12-19 (Cluster C Dotflow decision) |
| [Ramp Budgets](https://ramp.com/budgets) | **Accepted Batch 07 budget-utilization report benchmark ([DEC-025](../../../DECISIONS.md)):** `Total Budget` vs `Actuals` vs `Committed`, monthly `Jan`–`Dec` comparison bars, and Division/Project/Category `Remaining` vs orange `Overage` utilization rows | Accepted 2026-12-19 (Cluster C Dotflow decision) |
| [Stripe balance summary](https://docs.stripe.com/reports/balance) | Historical source-text reading only; **not adopted as a visual benchmark** ([DEC-019](../../../DECISIONS.md); permanently replaced by `Mercury Accounting` + `Ramp Budget` per [DEC-025](../../../DECISIONS.md)) | Source text reviewed 2026-12-15; rejected 2026-12-19 |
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

**Primary journey:** Select period, open a source metric, verify same records and export filtered result. Financial reports strictly separate `Net Cash Movement` (`net_cash_idr`), `Budget Utilization` (`Total Budget` vs `Actual Paid + Committed Unpaid` / orange `Overage`), and `Estimated Project Gross Margin` (`Approved Contract Value IDR - Direct Paid & Committed Costs`, keeping shared overhead/SaaS at company/division scope), while denying `Staff` (`403 FORBIDDEN`) on financial reports and scoping `Director`/`CTO` to assigned divisions/projects ([DEC-025](../../../DECISIONS.md)). Client report uses approved snapshot version, not internal live report.

**Required state studies:** Partial report, unknown actual, stale data, empty period, restricted metric (`Staff` `403 FORBIDDEN` on financial reports), `Budget` `Overage` highlight without mixing unpaid `Committed` into `Net Cash Movement`, export failure.

**Reject:** Random independent numbers, unlabeled axes, charts for decoration, equating `Net Cash Movement` with `Profit`, mixing unpaid `Committed` commitments into cash balances, leaking restricted totals to `Staff` or `UI-09`, external link showing live private data.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
