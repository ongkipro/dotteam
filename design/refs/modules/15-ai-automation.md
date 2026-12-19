# AI & Automation — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-15 · I / advanced · AC-11, AC-15, AC-18** | **Accepted Cluster F (`FR-15`, Batch 08) visual & behavioral direction ([DEC-027](../../../DECISIONS.md), 2026-12-19)**: pure-white `Attio`/`Twenty` + `shadcn/ui` proposal review queue & Side Peek Drawer paired with `Vercel Activity Log` chronological run rows and `GitHub Status Checks` evidence badges (disabled behind module registry in Wave 1 per [DEC-018](../../../DECISIONS.md)); rendered screen approval requires real React/Vite verification in Batch 08. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decisions ([DEC-018](../../../DECISIONS.md), [DEC-027](../../../DECISIONS.md), 2026-12-19):** AI summaries and automation remain disabled behind the capability/module registry during Wave 1. Batch 08 uses DotTeam's structured pure-white `Attio`/`Twenty` + `shadcn/ui` draft review queue, Side Peek Drawer, and `Vercel Activity Log` run history — **explicitly rejecting floating AI chat-bot widgets across operational screens**. Scoped AI/MCP agents are strictly **proposal-only (`draft_proposed`)** or permitted low-risk evidence writers (`403 FORBIDDEN` on task `Done` self-approval, milestone verification, `ScopeChange`/baseline approval, client publish/revoke, finance correction recording/approval, user/role grants, and purges); retrieved documents, comments, and provider payloads are treated strictly as **untrusted data**; and **100% of core operations execute deterministically** when AI is disabled or unavailable.

## Design job

Review scoped agent outputs and execution evidence; approve only where human authority is appropriate.

## Source references and selective adoption

| Official source | Pattern to adopt / historical status ([DEC-027](../../../DECISIONS.md)) | Provenance |
|---|---|---|
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | **Accepted primary review-queue table & Side Peek Drawer chrome ([DEC-019](../../../DECISIONS.md), [DEC-027](../../../DECISIONS.md)):** pure-white `draft_proposed` review queue with provenance inspector drawer | Accepted 2026-12-19 (Cluster F Dotflow decision) |
| [Vercel Activity Log](https://vercel.com/docs/activity-log) | **Accepted Cluster F chronological execution/audit log benchmark ([DEC-027](../../../DECISIONS.md)):** actor/transport (`MCP`/`AI`), run status, target version, and retry trail | Accepted 2026-12-19 (Cluster F Dotflow decision) |
| [GitHub Status Checks](https://docs.github.com/en/pull-requests/reference/status-checks) ([pull requests](https://docs.github.com/en/pull-requests/get-started/about-pull-requests)) | **Accepted Cluster F evidence badge benchmark ([DEC-027](../../../DECISIONS.md)):** linked PR/CI evidence cards attached strictly as candidate evidence | Source text reviewed 2026-12-15; accepted 2026-12-19 |
| [n8n executions](https://docs.n8n.io/workflows/executions/all-executions/) | Historical execution-log/retry concept only (visual node-wiring canvas builder retired per [DEC-023](../../../DECISIONS.md); use DotTeam pinned-version rule) | Source text reviewed 2026-12-15 |
| [Vercel deployments](https://vercel.com/docs/deployments) | Secondary feature-scope comparison for run logs and status | Source text reviewed 2026-12-15 |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction ([DEC-027](../../../DECISIONS.md)) |
|---|---|
| Desktop | Pure-white `Attio`/`Twenty` + `shadcn/ui` agent scope & `draft_proposed` review queue; right-hand Side Peek Drawer showing provenance, untrusted-source boundary, proposed diff, and explicit human accept/edit/reject actions; `Vercel Activity Log` run history and `GitHub Status Checks` evidence below. Zero floating AI chat-bot widgets. |
| Tablet | Queue and selected `draft_proposed` item full width; provenance Side Peek Drawer overlay; deterministic core operations unaffected if AI is off. |
| Mobile | `draft_proposed` review list, full-page review with source references and explicit human accept/reject/edit actions; no floating AI chat-bot overlay or unattended high-risk approval. |

## Interaction and visual states

**Primary journey ([DEC-016](../../../DECISIONS.md), [DEC-020](../../../DECISIONS.md), [DEC-027](../../../DECISIONS.md)):** Scoped AI/MCP agent generates a `draft_proposed` summary/proposal from authorized read context (treating all retrieved content strictly as untrusted data) → human reviewer inspects provenance and edits/accepts explicitly; failed runs show retry eligibility; strictly `403 FORBIDDEN` on agent task `Done` self-approval, milestone verification, `ScopeChange`/baseline approval, client publication/revocation, finance correction recording/approval, user/role grants, and purges; 100% deterministic core workspace operation when AI is disabled or unavailable.

**Required state studies:** AI disabled/unavailable (100% deterministic core fallback), missing source, stale draft (`409 VERSION_CONFLICT`), high-risk tool denied (`403 FORBIDDEN`), untrusted-content prompt-injection blocked, revoked MCP credential denied on next request, failed event, human review pending.

**Reject:** Floating AI chat-bot widgets on operational screens, fake AI confidence, unsupported tool execution, prompt-injection privilege escalation, sensitive source data leakage, agent self-approval, unverified "green connected" badges.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
