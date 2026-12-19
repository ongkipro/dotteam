# Administration & Settings — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-16 · H; invite/access foundation earlier · AC-01, AC-02, AC-14, AC-16, AC-17, AC-20** | **Accepted Cluster F (`FR-16`) visual & behavioral direction ([DEC-020](../../../DECISIONS.md), [DEC-027](../../../DECISIONS.md), 2026-12-19)**: pure-white `Attio`/`Twenty` + `shadcn/ui` tables & Side Peek Drawer paired with `Vercel Activity Log` chronological `Web`/`CLI`/`MCP`/`GitHub` audit rows; rendered screen approval requires real React/Vite verification. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decisions ([DEC-020](../../../DECISIONS.md), [DEC-027](../../../DECISIONS.md), 2026-12-19):** Organization-wide user/invitation/role administration and manual permanent deletion (*hard purge*) are **exclusive to `owner` (`Paduka`)** (`403 FORBIDDEN` to non-owners and agents). Suspending a member or revoking an agent/CLI credential in D1 takes effect on **the very next request** across Web, CLI, and MCP (zero KV cache grace period). Core business records, `IDR` financial ledgers/invoices/budgets/receipts, `AuditEvent` history, physical asset custody history, and published `PublicSnapshot` history follow **`permanent_append_only`** retention (zero automated cron deletion; manual unreferenced *hard purge* requires a mandatory non-empty audit reason and zero active dependencies), while ephemeral technical artifacts auto-purge on schedule (`24h` orphan/failed R2 upload reservations; `30d` expired/revoked sessions, expired single-use invitations, and technical idempotency/webhook receipts; `12` weekly encrypted D1+R2 backup generations).

## Design job

Manage authorized membership, scope, preferences and recovery with explicit impact.

## Source references and selective adoption

| Official source | Pattern to adopt / historical status ([DEC-027](../../../DECISIONS.md)) | Provenance |
|---|---|---|
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | **Accepted primary table & Side Peek Drawer chrome ([DEC-019](../../../DECISIONS.md), [DEC-027](../../../DECISIONS.md)):** pure-white member/credential/retention tables and detail drawer | Accepted 2026-12-19 (Cluster F Dotflow decision) |
| [Vercel Activity Log](https://vercel.com/docs/activity-log) | **Accepted Cluster F chronological audit log benchmark ([DEC-027](../../../DECISIONS.md)):** actor, transport (`Web`/`CLI`/`MCP`/`GitHub`), resource, version, and request ID | Source text reviewed 2026-12-15; accepted 2026-12-19 |
| [Plane project settings](https://docs.plane.so/projects/project-settings) | Secondary feature-scope comparison for contextual settings and module visibility ([DEC-018](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md)) | Source text reviewed 2026-12-15 |
| [Apple HIG layout](https://developer.apple.com/design/human-interface-guidelines/layout) | Cross-cutting adaptive hierarchy, grouping, and accessibility review lens ([DEC-009](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Apple HIG tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars?changes=_5) | Stable labeled mobile destinations ([DEC-009](../../../DECISIONS.md), [DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction ([DEC-027](../../../DECISIONS.md)) |
|---|---|
| Desktop | Pure-white grouped settings navigation (`Attio`/`Twenty` + `shadcn/ui`), focused member/invitation/credential tables with Side Peek Drawer, chronological `Vercel Activity Log` (`Web`/`CLI`/`MCP`/`GitHub` actor/transport rows), and explicit tiered retention/cleanup visibility (`permanent_append_only` vs `24h`/`30d`/`12w` schedules); `owner`-exclusive manual unreferenced *hard purge* requires reference check and mandatory non-empty audit reason. |
| Tablet | Settings rail collapses; full-width forms and `Vercel Activity Log` table; role grants and purge dependency summary in focused Side Peek Drawer. |
| Mobile | More → grouped settings list; full-page forms with visible save/cancel, explicit confirmation sheet for revocation or `owner`-only manual purge; no dense permission matrix forced onto phone. |

## Interaction and visual states

**Primary journey ([DEC-020](../../../DECISIONS.md), [DEC-027](../../../DECISIONS.md)):** `owner` (`Paduka`) invites authorized user, inspects team membership/grants, transfers unfinished work/asset custody ([DEC-022](../../../DECISIONS.md), [DEC-026](../../../DECISIONS.md)) and revokes access (next-request D1 enforcement across Web/CLI/MCP, zero KV grace period); reviews chronological `Vercel Activity Log` (`Web`/`CLI`/`MCP`/`GitHub`); inspects tiered retention schedules (`24h` orphan R2 uploads, `30d` expired/revoked sessions/invitations/technical receipts, `12`-week backup rotation) or executes `owner`-only audited manual *hard purge* on verified unreferenced drafts. Simulated roles are never real authorization.

**Required state studies:** Expired invitation (auto-purged at `30d`), revoked session/agent token (immediate next-request D1 denial across Web/CLI/MCP), pending changes, forbidden settings (`403 FORBIDDEN` for non-owners/agents), unresolved reassignment or active asset custody blocking normal offboarding, referenced record blocking manual *hard purge*, audit unavailable.

**Reject:** Role switcher as security, floating AI chatbots, automated cron deletion of core business/finance/`AuditEvent`/custody/`PublicSnapshot` records, non-owner manual purge, hidden consequential effects, unscoped audit, changing owner decisions from appearance settings.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
