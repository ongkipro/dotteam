# API, CLI & Integrations — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-07 · I / Integration expansion; early read-only slice · AC-11, AC-14, AC-18** | **Accepted Cluster F (`FR-07`) visual & behavioral direction ([DEC-027](../../../DECISIONS.md), 2026-12-19)**: pure-white `Attio`/`Twenty` + `shadcn/ui` tables and Side Peek Drawer on `#FFFFFF` + `#4F46E5` ([DEC-009](../../../DECISIONS.md)) paired with `Vercel Activity Log` chronological `Web`/`CLI`/`MCP`/`GitHub` event rows and `GitHub Status Checks` evidence badges; rendered screen approval still requires real React/Vite verification in Batch 05. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decision ([DEC-027](../../../DECISIONS.md), 2026-12-19):** Web, CLI (`dotteam`, including side-effect-free `--dry-run`), and MCP (`stdio` local bridge and remote Streamable HTTP) share one domain validation and concurrency boundary (`expectedVersion` + `24`-hour default idempotency replay window, technical receipts auto-purged at `30 days`) with **immediate next-request D1 revocation** across all transports (zero KV grace period). GitHub webhooks require `HMAC-SHA256` raw-body verification, explicit repo-to-project mapping, `delivery_id` deduplication, and out-of-order protection; merged PRs and green `GitHub Status Checks` attach strictly as candidate **`Evidence`** on linked tasks and **never** auto-transition tasks to `Done`, auto-verify milestones, or auto-publish to `UI-09`. Explicitly rejects unverified "green connected" badges and floating AI chatbots.

## Design job

Understand integration scope, version, source evidence and failures without exposing credentials.

## Source references and selective adoption

| Official source | Pattern to adopt / historical status ([DEC-027](../../../DECISIONS.md)) | Provenance |
|---|---|---|
| [Attio table views](https://attio.com/help/reference/managing-your-data/views/create-and-manage-table-views) | **Accepted primary table & Side Peek Drawer chrome ([DEC-019](../../../DECISIONS.md), [DEC-027](../../../DECISIONS.md)):** pure-white connection/webhook tables and right-hand inspection drawer on `#FFFFFF` + `#4F46E5` | Accepted 2026-12-19 (Cluster F Dotflow decision) |
| [Vercel Activity Log](https://vercel.com/docs/activity-log) | **Accepted Cluster F primary benchmark ([DEC-027](../../../DECISIONS.md)):** chronological actor/transport (`Web` / `CLI` / `MCP` / `GitHub`) event list with timestamp, version, and request ID | Source text reviewed 2026-12-15; accepted 2026-12-19 |
| [GitHub Status Checks](https://docs.github.com/en/pull-requests/reference/status-checks) ([pull requests](https://docs.github.com/en/pull-requests/get-started/about-pull-requests)) | **Accepted Cluster F primary evidence badge benchmark ([DEC-027](../../../DECISIONS.md)):** PR/commit/CI status-check evidence attached strictly as candidate `Evidence` (never auto-`Done` or auto-publish) | Accepted 2026-12-19 (Cluster F Dotflow decision) |
| [Vercel deployments](https://vercel.com/docs/deployments) | Secondary feature-scope comparison for source commit, logs and delivery status | Source text reviewed 2026-12-15 |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction ([DEC-027](../../../DECISIONS.md)) |
|---|---|
| Desktop | Pure-white `Attio`/`Twenty` + `shadcn/ui` connection/webhook table and right-hand Side Peek Drawer showing verified `HMAC-SHA256` delivery status, repo-to-project mapping, scope, error, and retry state; chronological `Vercel Activity Log` rows tagging `Web`/`CLI`/`MCP`/`GitHub` transport and `24h` idempotency receipt state; `GitHub Status Checks` evidence badges grouped by task/PR/commit; CLI (`dotteam --dry-run`) / MCP (`stdio` & Streamable HTTP) setup in readable code blocks. |
| Tablet | Compact connection rows, chronological `Vercel Activity Log` stream, and full-width Side Peek Drawer for `GitHub Status Checks` evidence; code blocks scroll locally. |
| Mobile | Integration status list with real delivery timestamps; detail screen for scope, `GitHub Status Checks` evidence, and safe CLI/MCP snippets; copy only placeholders and safe values. |

## Interaction and visual states

**Primary journey ([DEC-027](../../../DECISIONS.md)):** Inspect `Vercel Activity Log` actor/transport event and committed version, inspect signed `GitHub Status Checks` PR/CI evidence attached to a task (human Reviewer still performs `Done` sign-off per [DEC-022](../../../DECISIONS.md)), verify side-effect-free CLI `--dry-run`, or request authorized retry within the `24h` idempotency window; revoking a member or agent credential takes effect on the very next request across Web/CLI/MCP (zero KV grace period).

**Required state studies:** Not connected, expired/revoked scope (next-request D1 denial across Web/CLI/MCP), invalid `HMAC-SHA256` webhook rejected, `delivery_id` duplicate retry dedup, out-of-order GitHub event ignored, green CI attached as candidate `Evidence` without auto-`Done`, `24h` idempotency replay vs `IDEMPOTENCY_CONFLICT`, side-effect-free CLI `--dry-run`, unsupported client.

**Reject:** Green connected label without verified delivery evidence, plaintext secrets, floating AI chat-bot widgets, CI success auto-transitioning tasks to `Done` or auto-verifying milestones, auto-publishing private repo data to `UI-09`, KV revocation grace period, real external effects in prototype.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
