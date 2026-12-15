# Assets & Renewals — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-12 · G · AC-13, AC-14, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Know who holds an asset, its condition, and what renewal or maintenance action is due.

## Original composition study

![Assets & Renewals desktop and narrow composition](../candidates/modules/12-assets.svg)

[Open full-size SVG](../candidates/modules/12-assets.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [Snipe-IT getting started](https://snipe-it.readme.io/docs/getting-started) | Asset checkout/check-in, assigned-item view and upcoming events | Source text reviewed this pass |
| [ERPNext asset movement](https://docs.frappe.io/erpnext/asset-movement) | Custody history | Carried from existing reference index |
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | Table configuration and record context | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Registry with physical/digital tabs, category/condition/custodian/renewal filters, compact list; detail with custody history, maintenance and linked procurement. |
| Tablet | Adapt table to name, custody, condition or due date; drawer for history. |
| Mobile | Asset search and category list, full detail; clear assign/return actions and renewal reminders; QR is optional later. |

## Interaction and visual states

**Primary journey:** Assign or return individually tracked asset, record condition, then inspect custody history; renewal may create request, not payment.

**Required state studies:** Available, assigned, under maintenance, retired, conflicting assignment, expired license, no renewal date.

**Reject:** Passwords or API keys, duplicated custody, automatic subscription purchase, license seat assumptions.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
