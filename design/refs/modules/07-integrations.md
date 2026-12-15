# API, CLI & Integrations — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-07 · I / Integration expansion; early read-only slice · AC-11, AC-14, AC-18** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Understand integration scope, version, source evidence and failures without exposing credentials.

## Original composition study

![API, CLI & Integrations desktop and narrow composition](../candidates/modules/07-integrations.svg)

[Open full-size SVG](../candidates/modules/07-integrations.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [GitHub pull requests](https://docs.github.com/en/pull-requests/get-started/about-pull-requests) | Conversation, changes, checks and review evidence | Source text reviewed this pass |
| [Vercel deployments](https://vercel.com/docs/deployments) | Deployment detail, source commit, logs and status | Source text reviewed this pass |
| [Vercel Activity Log](https://vercel.com/docs/activity-log) | Chronological event list with actor and time | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Connection list and details with capability, last successful event, scope, error and retry status; GitHub evidence grouped by task/commit/PR/check; CLI/MCP setup in readable code blocks. |
| Tablet | Compact connection rows and full-width evidence panel; code blocks scroll locally. |
| Mobile | Integration status list; detail screen for scope and setup; copy only placeholders and safe values. |

## Interaction and visual states

**Primary journey:** Inspect failed event and committed version, check evidence or request authorized retry; no test connection or token creation presented as real in mock.

**Required state studies:** Not connected, expired/revoked scope, failed delivery, retry dedup, out-of-order event, unsupported client.

**Reject:** Green connected label without evidence, plaintext secrets, CI success equals milestone approval, real external effects in prototype.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
