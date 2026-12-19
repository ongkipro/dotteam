# Client Project Journey — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-06 · A4 / UI-09/10 · AC-07–09, AC-CJ-01–10, AC-17** | **Accepted Cluster A (`#5`, `UI-09`) visual & behavioral direction ([DEC-024](../../../DECISIONS.md), 2026-12-19)**: pure-white Editorial Milestone & Release Log combining `Attio Changelog` + `Dub Changelog` on `#FFFFFF` + `#4F46E5` ([DEC-009](../../../DECISIONS.md)); rendered screen approval still requires real React/Vite verification in Batch 04. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decision ([DEC-024](../../../DECISIONS.md), 2026-12-19, resolving `#5 Open / Deferred` in [DEC-019](../../../DECISIONS.md)):** Client Project Journey (`UI-09`) adopts a pure-white **Editorial Milestone & Release Log** combining **[Attio Changelog](https://attio.com/changelog)** and **[Dub Changelog](https://dub.co/changelog)** adapted onto DotTeam's `#FFFFFF` + `#4F46E5` A1a tokens with zero internal admin sidebar/chrome, permanently replacing rejected `SharedStatus` (`ManyRequests` login portals and `Statusbrew` live report widgets also remain excluded). Behavioral rules bind: `7`-day `Asia/Jakarta` WIB `Awaiting update` (`Menunggu Pembaruan`) freshness threshold with zero auto-publish; `Retainer` (`reporting_mode = 'retainer'`) Period KPI Targets vs Approved Actuals hiding artificial `0–100%` progress bars vs `Finite` (`reporting_mode = 'finite'`) `weighted_milestone_pct`; Wave 1 strictly `Read-Only Unlisted Link` + responsive browser `Print PDF` + `manually recorded external approval` honoring `requiresOwnerApproval` ([DEC-020](../../../DECISIONS.md)); and project `Archive` revoking active links by default unless an authorized leader explicitly retains a frozen `Final Handover` snapshot expiring in `30` days default (`90` days max, never unbounded).

## Design job

Let a client understand approved progress, current risk and next step in one no-account visit.

## Source references and selective adoption

| Official source | Pattern to adopt / historical status ([DEC-024](../../../DECISIONS.md)) | Provenance |
|---|---|---|
| [Attio Changelog](https://attio.com/changelog) | **Accepted `#5` (`UI-09`) primary visual benchmark ([DEC-024](../../../DECISIONS.md)):** pure-white editorial typography, calm dated release entries, spacious reading hierarchy, and crisp status metadata on `#FFFFFF` + `#4F46E5` | Accepted 2026-12-19 (Cluster A Dotflow decision) |
| [Dub Changelog](https://dub.co/changelog) | **Accepted `#5` (`UI-09`) primary visual benchmark ([DEC-024](../../../DECISIONS.md)):** vertical editorial release timeline rail, scannable release badges, and clean approved deliverable visual cards with zero internal admin chrome | Accepted 2026-12-19 (Cluster A Dotflow decision) |
| [SharedStatus for agencies](https://sharedstatus.com/agencies) | Historical concept note only; **visual layout explicitly rejected by owner on 2026-12-19 ([DEC-019](../../../DECISIONS.md)) and permanently replaced by `Attio Changelog` + `Dub Changelog` ([DEC-024](../../../DECISIONS.md))** | Source text reviewed 2026-12-15; rejected 2026-12-19 |
| [ManyRequests client experience](https://help.manyrequests.com/en/articles/5440247-client-experience-and-client-view) | Historical reading only; login portal excluded ([DEC-019](../../../DECISIONS.md), [DEC-024](../../../DECISIONS.md)) | Carried from existing reference index |
| [Statusbrew shared reports](https://statusbrew.com/help/articles/shared-links-for-reports) | Historical reading only; live-data report widgets excluded ([DEC-019](../../../DECISIONS.md), [DEC-024](../../../DECISIONS.md)) | Source text reviewed 2026-12-15 |
| [Apple HIG layout](https://developer.apple.com/design/human-interface-guidelines/layout) | Cross-cutting adaptive hierarchy, typography, and accessibility review lens ([DEC-009](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction ([DEC-024](../../../DECISIONS.md)) |
|---|---|
| Desktop | Pure-white `Attio Changelog` + `Dub Changelog` Editorial Milestone & Release Log (`#FFFFFF` + `#4F46E5`, zero internal sidebar); compact brand, objective, latest publication timestamp (or honest `Awaiting update` / `Menunggu Pembaruan` freshness badge when `> 7` days WIB), `Finite` `weighted_milestone_pct` or `Retainer` `period_kpi_summary` (hiding `0–100%` bar) above media; vertical release-log timeline, approved deliverable previews, next action, contact, and responsive browser `Print PDF`. `UI-10` stays a separate internal `shadcn/ui` + `Attio`/`Twenty` split publish editor with `requiresOwnerApproval` enforcement and archive `Final Handover` (`30`-day default / `90`-day max) link controls. |
| Tablet | Stack progress/KPI summary and delivery facts; preserve vertical editorial release timeline; `UI-10` editor inspector becomes overlay; preserve no-login shell. |
| Mobile | Brand, title, published time / `Awaiting update` freshness badge, stage and `Finite` progress or `Retainer` KPI summary above heavy content; single-column editorial vertical release log, approved media, client-safe next action and browser `Print PDF`. No internal bottom navigation. |

## Interaction and visual states

**Primary journey:** Authorized publisher (`Director`, `CTO`, or `owner` — strictly `owner` when `requiresOwnerApproval = true` per [DEC-020](../../../DECISIONS.md) and [DEC-024](../../../DECISIONS.md)) selects allowlisted fields and asset revisions in `UI-10`, previews the exact `Attio Changelog` + `Dub Changelog` editorial draft, publishes, logs external WhatsApp/email sign-offs as `manually recorded external approval`, and manages links separately (default revocation on project `Archive`, or explicit frozen `Final Handover` expiring in `30` days default / `90` days max); client reads Wave 1 read-only snapshot + browser `Print PDF`; internal changes never auto-publish.

**Required state studies:** No publication, revoked/expired link, `> 7` days WIB stale publication (`Awaiting update` / `Menunggu Pembaruan`), unknown progress/KPI actual (`Unknown`, never `0`), `Retainer` `period_kpi_summary` (no `0–100%` bar) vs `Finite` `weighted_milestone_pct`, `Final Handover` frozen archive snapshot with bounded expiry countdown, no action needed, withdrawn asset, stale preview conflict, and `403 FORBIDDEN` unilateral `Director`/`CTO` publish attempt on `requiresOwnerApproval = true`.

**Reject:** Logged-in admin shell, `SharedStatus` layout, `ManyRequests` login gate, `Statusbrew` live widgets, artificial `0–100%` progress bar on retainer projects, public raw data, auto-publish on task change, unbounded post-archive share links, fictional deliverable as real work, unexplained risk.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
