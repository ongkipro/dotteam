# Workflow & Planning — Visual Reference

[Reference index](../README.md) · [Quality review](../visual-quality.md) · [Canonical PRD](../../../docs/PRD.md) · [Screen inventory](../../../docs/spec/04-screen-inventory.md)

**FR-08 · A3 UI-08; Batch 06 Cluster E (5C) · AC-05, AC-06, AC-10, AC-17** | Accepted standalone multi-division workflow direction ([DEC-023](../../../DECISIONS.md), [DEC-028](../../../DECISIONS.md)): `Process Street` numbered linear ordered step checklist independent of `FR-09` docs (`nullable doc_id`, `nullable project_id`); candidate research, not approved rendered screens. Reviewed 2026-12-15; updated 2026-12-19.

> **Owner decisions ([DEC-023](../../../DECISIONS.md), [DEC-028](../../../DECISIONS.md), 2026-12-19):** `FR-08` `Workflow` adopts the **`Process Street` numbered linear ordered step checklist** pattern (numbered checklist on the left + built-in step instructions, flexible evidence, and division approval action on the right; collapsing to a clean vertical ordered step list on mobile) and **retires complex `n8n`-style node-wiring visual canvas builders**. Per `DEC-028`, `FR-08` `Workflow` stands **100% independently of `FR-09` Knowledge/SOP documents** — owning its own step instructions and own `WorkflowVersion` `pinned_version` (linking an `FR-09` `Document` via `nullable doc_id` is strictly optional) — serves all non-dev and dev divisions (Marketing/Ads, Content/SEO, Design/Branding, Ops/HR/Admin, Finance/Procurement, E-Commerce/Shopify, Software Dev) with flexible evidence (validated R2 file/photo/PDF, external URL, or checklist), and supports dual execution scope via **`nullable project_id`** (project-scoped OR team/division/organization-scoped operational runs). Publishing `v2` applies to new runs only unless `Director`, `CTO`, or `owner` performs an explicit audited opt-in upgrade.

## Design job

Know what stage is active, what gates it, who owns it and what happens next.

## Source references and selective adoption

| Official source | Pattern to study | Provenance |
|---|---|---|
| [monday timeline](https://support.monday.com/hc/en-us/articles/360017206280-The-Timeline-Widget) | Secondary feature-scope comparison for time-based milestone view ([DEC-019](../../../DECISIONS.md)) | Carried from existing reference index |
| [Asana timeline](https://help.asana.com/s/article/plan-and-execute-projects-with-timeline) | Secondary feature-scope comparison for dated milestones and dependencies ([DEC-019](../../../DECISIONS.md)) | Source text reviewed 2026-12-15 |
| [Process Street workflow creation](https://www.process.st/help/docs/making-workflows/) | **Accepted Cluster E (5C) primary workflow benchmark ([DEC-023](../../../DECISIONS.md)):** numbered linear ordered step checklist, instructions, required evidence, approvals, and `pinned_version` | Carried from existing reference index; accepted 2026-12-19 |
| [n8n executions](https://docs.n8n.io/workflows/executions/all-executions/) | Historical execution-log/retry reading only; **visual node-wiring canvas retired for operational project workflows per [DEC-023](../../../DECISIONS.md)** | Source text reviewed 2026-12-15; canvas retired 2026-12-19 |
| [n8n data mapping UI](https://docs.n8n.io/data/data-mapping/data-mapping-ui/) | Historical reading only; **visual node-wiring canvas retired for operational project workflows per [DEC-023](../../../DECISIONS.md)** | Source text reviewed 2026-12-15; canvas retired 2026-12-19 |

The source pages are reading/viewing targets, not copied UI assets. No signed-in vendor walkthrough, pixel-level comparison or license permission for external screenshots was established.

## Responsive composition

| Surface | Design direction ([DEC-023](../../../DECISIONS.md), [DEC-028](../../../DECISIONS.md)) |
|---|---|
| Desktop | Versioned workflow header showing scope badge (Project OR Team/Division/Org when `project_id = NULL`) and `WorkflowVersion` `pinned_version` vs latest template; `Process Street`-style numbered linear ordered step checklist on the left and active step's built-in instructions, optional linked `FR-09` doc (`nullable doc_id`), flexible evidence uploader (R2 file/photo/PDF, external URL, or checklist), and division approval action on the right; no `n8n`-style node-wiring visual canvas. |
| Tablet | Readable numbered step list alongside selected step built-in instructions/flexible evidence when space permits; detail drawer overlay when narrow. |
| Mobile | Clean vertical ordered step list first, with scope, owner, due date, flexible evidence attachment, and permitted division approval action in full-page detail/sheet. |

## Interaction and visual states

**Primary journey ([DEC-023](../../../DECISIONS.md), [DEC-028](../../../DECISIONS.md)):** Start standalone multi-division run (project-scoped OR team/division/org-scoped with `project_id = NULL`, zero required `FR-09` document) pinning `WorkflowVersion` `v1` (`pinned_version = 1`) → step through numbered linear checklist → attach flexible evidence (R2 file/photo/PDF, URL, or checklist) and complete division approval gate → retry failed execution idempotently; publishing template `v2` leaves in-flight `v1` runs untouched unless `Director`, `CTO`, or `owner` executes an explicit audited opt-in migration.

**Required state studies:** Standalone run with `doc_id = NULL` and `project_id = NULL` (e.g., Ops/HR offboarding or Marketing campaign launch), optional `doc_id` reference link, non-dev R2 photo/PDF/URL/checklist evidence, blocked step, missing required evidence/input, review rejected, failed run, unknown date, template `v2` available notice on pinned `v1` run (explicit opt-in migration vs keep `v1`).

**Reject:** Complex `n8n`-style node-wiring visual canvas builders ([DEC-023](../../../DECISIONS.md)), forcing an `FR-09` document prerequisite before authoring/running a workflow ([DEC-028](../../../DECISIONS.md)), restricting evidence to GitHub PRs, forcing fake client projects for internal operational routines, silently mutating active `v1` runs when `v2` publishes, anonymous automation, unsupported cycle, arbitrary retry or auto-approval.

## Review handoff

- Start with the primary journey and one representative detail view; add dense, long-content and failure variants in its approved subgroup.
- Use shared shell/tokens/components from spec 03, with white canvas, restrained accents and Apple-inspired craft. Public client view is the exception to internal shell.
- Compare the same role, fixture, scope and state across widths. Use actual linked records and semantic status labels rather than decorative placeholders.
- Assess against the [quality rubric](../visual-quality.md) and existing acceptance IDs; record screenshot and interaction evidence in the appropriate task review. This document does not declare an acceptance scenario passed.
