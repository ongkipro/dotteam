# AI & Automation — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-15 · I / advanced · AC-11, AC-15, AC-18** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Review scoped agent outputs and execution evidence; approve only where human authority is appropriate.

## Original composition study

![AI & Automation desktop and narrow composition](../candidates/modules/15-ai-automation.svg)

[Open full-size SVG](../candidates/modules/15-ai-automation.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [n8n executions](https://docs.n8n.io/workflows/executions/all-executions/) | Run filters, failures and retry options; use DotTeam pinned-version rule | Source text reviewed this pass |
| [GitHub pull requests](https://docs.github.com/en/pull-requests/get-started/about-pull-requests) | Conversation, changes, checks and review evidence | Source text reviewed this pass |
| [Vercel deployments](https://vercel.com/docs/deployments) | Deployment detail, source commit, logs and status | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Agent/task scope and connection status; draft/review queue main; side panel with provenance, proposed change and editable draft; run logs below. |
| Tablet | Queue and selected draft full width; source inspector overlay. |
| Mobile | Draft review list, full-page review with source references, explicit accept/reject/edit actions; no unattended high-risk approval. |

## Interaction and visual states

**Primary journey:** Generate or inspect draft from scoped source, review/edit, accept as draft update; failed runs show retry eligibility; no autonomous publication/expense approval.

**Required state studies:** AI unavailable, missing source, stale draft, tool denied, failed event, human review pending.

**Reject:** Fake AI confidence, unsupported tool execution, raw prompt injection, sensitive source data, self-approval.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
