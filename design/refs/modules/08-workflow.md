# Workflow & Planning — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-08 · A3 UI-08 map; C execution expansion · AC-05, AC-06, AC-10, AC-17** | Candidate research, not approved UI or new requirements. Review date: 2026-12-15.

## Design job

Know what stage is active, what gates it, who owns it and what happens next.

## Original composition study

![Workflow & Planning desktop and narrow composition](../candidates/modules/08-workflow.svg)

[Open full-size SVG](../candidates/modules/08-workflow.svg). Original non-interactive study; synthetic labels and values are illustrative, not an interconnected fixture or rendered application evidence. Use the canonical design tokens and actual fixture before approving implementation. Tablet adaptation is specified below, not separately rendered in this board.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [monday timeline](https://support.monday.com/hc/en-us/articles/360017206280-The-Timeline-Widget) | Time-based overview | Carried from existing reference index |
| [Asana timeline](https://help.asana.com/s/article/plan-and-execute-projects-with-timeline) | Dated bars, milestones and dependencies | Source text reviewed this pass |
| [Process Street workflow creation](https://www.process.st/help/docs/making-workflows/) | Workflow definition and steps | Carried from existing reference index |
| [n8n executions](https://docs.n8n.io/workflows/executions/all-executions/) | Run filters, failures and retry options; use DotTeam pinned-version rule | Source text reviewed this pass |
| [n8n data mapping UI](https://docs.n8n.io/data/data-mapping/data-mapping-ui/) | Selected-node parameter and input context | Source text reviewed this pass |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction |
|---|---|
| Desktop | Versioned workflow header; stage graph or timeline main area; selected-stage inspector and run history; distinguish definition and execution. Pilot read-only map first. |
| Tablet | Readable stage list alongside selected step only when space permits; graph optional. |
| Mobile | Vertical ordered steps first, owner/due/evidence and permitted action on detail; accessible list matches graph. |

## Interaction and visual states

**Primary journey:** Open stage, inspect dependencies and evidence, submit/approve eligible step, retry failed execution with idempotency; retain pinned definition revision.

**Required state studies:** Blocked step, missing input, review rejected, failed run, unknown date, definition revision mismatch.

**Reject:** Canvas required on mobile, anonymous automation, unsupported cycle, arbitrary retry or auto-approval.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
