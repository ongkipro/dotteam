# Assets & Renewals — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-12 · G · AC-13, AC-14, AC-17** | **Accepted Cluster D (`FR-12`, Batch 07) visual & behavioral direction ([DEC-026](../../../DECISIONS.md), 2026-12-19)**: pure-white tabbed `Attio`/`Twenty` + `shadcn/ui` tables and Side Peek Drawer on `#FFFFFF` + `#4F46E5` ([DEC-009](../../../DECISIONS.md)) selectively adopting `Snipe-IT` functional `Checkout / Check-in (Return)` custody and `Upcoming Renewals`; disabled behind the module registry during Wave 1 ([DEC-018](../../../DECISIONS.md)); rendered screen approval still requires real React/Vite verification in Batch 07. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decisions ([DEC-018](../../../DECISIONS.md), [DEC-026](../../../DECISIONS.md), 2026-12-19):** Assets, Digital Subscriptions / Domains, and Procurement stay disabled behind the capability/module registry during Wave 1 (omitted from Wave 1 navigation and `UI-01` dashboards). Batch 07 reuses DotTeam's pure-white `Attio` / `Twenty` + `shadcn/ui` tabbed tables (`Physical Assets`, `Digital Subscriptions / Domains`, `Procurement`) and right-hand Side Peek Drawer while adopting `Snipe-IT` functional `Checkout / Check-in (Return)` custody and `Upcoming Renewals` patterns — explicitly rejecting `Snipe-IT`'s legacy Bootstrap/AdminLTE chrome, statutory depreciation accounting, and bulk warehouse stock ERP. Behavioral rules bind: non-overlapping physical custody (`Return + physical condition inspection + Acknowledge` mandatory before reassignment and normal offboarding per [DEC-022](../../../DECISIONS.md), preserving history after `Retired`); digital subscriptions/domains (`used_seats <= seat_capacity`, default `H-30` & `H-7` WIB Inbox renewal alerts with zero auto-pay `Recorded` cash entries, strict `vault_pointer_only` zero passwords/API keys/recovery codes); and idempotent procurement (`Requested → Approved → Ordered → Received / Canceled` honoring `requiresOwnerApproval`, `Staff` `403 FORBIDDEN` on assignment/approval with own-custody read only, creating/linking the resulting asset once on `Received`).

## Design job

Know who holds an asset, its condition, and what renewal or maintenance action is due.

## Source references and selective adoption

| Official source | Pattern to adopt / historical status ([DEC-026](../../../DECISIONS.md)) | Provenance |
|---|---|---|
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | **Accepted primary UI table & Side Peek Drawer chrome ([DEC-019](../../../DECISIONS.md), [DEC-026](../../../DECISIONS.md)):** pure-white tabbed tables (`Physical Assets`, `Digital Subscriptions / Domains`, `Procurement`), semantic pills, quick filters, and right-hand detail peek drawer on `#FFFFFF` + `#4F46E5` | Accepted 2026-12-19 (Cluster D Dotflow decision) |
| [Snipe-IT getting started](https://snipe-it.readme.io/docs/getting-started) | **Accepted functional workflow benchmark ([DEC-026](../../../DECISIONS.md)):** non-overlapping `Checkout / Check-in (Return + condition inspection + Acknowledge)` custody, assigned-item view, and `Upcoming Renewals` (`H-30` & `H-7` WIB Inbox alerts); **legacy Bootstrap/AdminLTE visual chrome, depreciation, and warehouse stock ERP explicitly rejected** | Source text reviewed 2026-12-15; functional pattern accepted 2026-12-19 |
| [ERPNext asset movement](https://docs.frappe.io/erpnext/asset-movement) | Historical secondary feature-scope comparison for custody transfer history only ([DEC-019](../../../DECISIONS.md), [DEC-026](../../../DECISIONS.md)) | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction ([DEC-026](../../../DECISIONS.md)) |
|---|---|
| Desktop | Pure-white `Attio`/`Twenty` + `shadcn/ui` tabbed registry (`Physical Assets`, `Digital Subscriptions / Domains`, `Procurement`) with category/condition/custodian/renewal filters, compact table rows, and right-hand Side Peek Drawer showing `physical_state` vs `custody_state`, `Checkout / Return + condition check + Acknowledge` actions, immutable custody history, `used_seats / seat_capacity`, `H-30`/`H-7` WIB renewal status, `vault_pointer_only` link, and linked idempotent procurement status. |
| Tablet | Preserve 3-tab switcher; adapt table to asset/subscription name, `custody_state` / `used_seats`, condition, or WIB renewal due date; overlay Side Peek Drawer for return inspection, custody history, and procurement approval. |
| Mobile | Tab switcher, search, and category list; full-sheet detail with clear `Assign` / `Return + condition check + Acknowledge` actions, `H-30`/`H-7` WIB renewal reminders (zero auto-pay), `vault_pointer_only` link, and own-custody view for `Staff`; QR is optional later. |

## Interaction and visual states

**Primary journey ([DEC-026](../../../DECISIONS.md)):** Authorized operator assigns an `Available` physical asset → enforces explicit `Return + physical condition inspection + Acknowledge` before reassignment or normal staff offboarding ([DEC-022](../../../DECISIONS.md)) → retains immutable custody/condition history even after `Retired`. On `Digital Subscriptions / Domains`, tracks `used_seats <= seat_capacity`, `renewal_owner`, explicit `Renew`/`Cancel`, `vault_pointer_only` link, and default `H-30` & `H-7` WIB Inbox renewal alerts (zero auto-created `Recorded` cash ledger entries). On `Procurement`, advances `Requested → Approved → Ordered → Received / Canceled` (`Director`/`CTO` standard division approval; `owner` required when `requiresOwnerApproval = true`; `Staff` `403 FORBIDDEN` on assignment/approval with own-custody read only) and creates/links the resulting `Asset` idempotently (exactly once) on `Received`.

**Required state studies:** `Available` vs `Assigned` physical asset, `Maintenance`/`Lost`/`Retired` with preserved custody history, rejected overlapping assignment, `Return + condition check + Acknowledge` gate blocking normal offboarding, `used_seats == seat_capacity` full-seat rejection, `H-30` & `H-7` WIB renewal alerts without cash auto-post, `vault_pointer_only` secret-field rejection, `403 FORBIDDEN` for `Staff` assignment/procurement approval and unilateral `Director`/`CTO` strategic procurement approval, idempotent duplicate `Received` retry creating one asset.

**Reject:** `Snipe-IT` legacy Bootstrap/AdminLTE visual chrome, statutory depreciation accounting, bulk warehouse stock ERP, storing passwords/API keys/tokens/recovery codes, overlapping active custodians, automatic subscription cash deductions (`auto_renew` auto-pay), duplicate asset creation on procurement `Received`, license seat assumptions.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
