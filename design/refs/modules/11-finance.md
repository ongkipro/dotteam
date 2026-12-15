# Operational Finance — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-11 · F · AC-12, AC-14, AC-15, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Read cash movement and obligations with explicit basis; review or record an authorized financial event.

## Original composition study

![Operational Finance desktop and narrow composition](../candidates/modules/11-finance.svg)

[Open full-size SVG](../candidates/modules/11-finance.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Stripe balance summary](https://docs.stripe.com/reports/balance) | Period selection, reconciled totals and itemized breakdown; not DotTeam accounting rules | Source text reviewed this pass |
| [Stripe dashboard search](https://docs.stripe.com/dashboard/search) | Record lookup and expanded results | Source text reviewed this pass |
| [Teamwork profitability](https://support.teamwork.com/projects/reports/profitability-report) | Project cost and revenue reporting | Carried from existing reference index |
| [ERPNext project expenses](https://docs.frappe.io/erpnext/project-expense-claims) | Link costs to projects | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Period/currency/unit toolbar; prominent net cash movement and receipts/payments comparison; itemized transaction table and detail; separate approval and payment sections. |
| Tablet | Two metrics plus compact ledger; detail drawer overlays; retain amount/currency and status. |
| Mobile | Period selector, cash movement summary and transaction list; full detail for invoice or expense; approval and payment are distinct actions. |

## Interaction and visual states

**Primary journey:** Draft expense → authorized approval → record actual payment; inspect partial settlement and correction; trace totals to source records.

**Required state studies:** Draft, rejected, approved unpaid, partially paid, correction, unknown balance, missing records, duplicate import.

**Reject:** Revenue equals cash, cash flow equals profit, approved equals paid, arbitrary currency aggregation, private amounts in public.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
