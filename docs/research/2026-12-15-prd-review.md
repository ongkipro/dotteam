# DotTeam PRD 1.2 — End-to-End Documentation Review

Date: 2026-12-15 (Asia/Jakarta)

Review baseline: [eb582fbf4e4aef4364e816568e0cb34cfb52f528](https://github.com/ongkipro/dotteam/commit/eb582fbf4e4aef4364e816568e0cb34cfb52f528). Scope: all 12 existing Markdown documents, the original product discussion and the source skeleton visible at that commit. Result: revised [PRD](../PRD.md), improved existing specifications and a new [acceptance/traceability specification](../spec/12-acceptance-and-traceability.md). This record describes documentation verification, not a working application or deployed release.

## Preserved product decisions

Private internal multi-user/multi-team workspace; project communication as the core; tasks, priorities, workflows, verified progress and supporting business data; rich capability with concise summaries; attractive white UI using the combined benchmarks; desktop/tablet plus dedicated mobile web/PWA experience; optional no-account Client Project Journey; shared Web/CLI/MCP records; all hosted infrastructure on Cloudflare; Apple-inspired web craft; complete Markdown documentation under docs/.

The documentation remains English. UI source terminology is coherent and localizable; the final product locale, exact brand identity and deployment configuration remain implementation decisions. No additional SaaS, payroll, full accounting, automatic payment, mandatory client login or native-app commitment was introduced.

## Findings and changes

| Review finding | Significance | Resolution / source of truth |
|---|---|---|
| Feature lists did not consistently explain lifecycle, owner or failure behavior | High: different interfaces could implement different meanings | [02](../spec/02-feature-specification.md) defines invitation, communication, task/project, intake, finance and asset states; ownership and offboarding in [06](../spec/06-architecture-data.md)/[08](../spec/08-security-quality.md) |
| Task Blocked, priority, project lifecycle, health and progress could be conflated | High: misleading work status and completion | Blocked is orthogonal; canonical statuses and one accountable assignee during execution; separate project lifecycle/archive/health/progress |
| Scope changes and historical recomputation could rewrite a published commitment | High: client reports could lose a trustworthy history | Versioned baselines, bounded fractions, explicit exclusions, current recomputation and immutable historical publications in [02](../spec/02-feature-specification.md)/[05](../spec/05-client-journey.md) |
| Preview, publish, withdrawal, link revocation and output access lacked complete separation | High: stale preview or unintended data exposure | Independent immutable snapshot/share lifecycles, conflict detection, atomic publication, no fallback on withdrawal, revision-pinned assets, explicit browser-print limitations |
| A no-login view could be mistaken for verified approval | High: consequential action attributed to an unverified viewer | Read-only launch; optional exact-version verified actions; external manual evidence clearly records its internal author and claimed source |
| Sync and retry semantics were ambiguous | High: duplicated or lost work after timeouts | One shared service; canonical expectedVersion; scoped idempotency; caller-known reconciliation handle; CLI dry-run/output rules; explicit compatibility matrix in [07](../spec/07-api-cli-mcp.md) |
| D1 batch wording did not fully explain zero-row conditions | High: false success audit/outbox or inconsistent records | Guard success side effects as part of the same tested mutation; distinguish atomic SQL batch from D1/R2 lifecycle in [06](../spec/06-architecture-data.md)/[10](../spec/10-cloudflare-platform.md) |
| Restore could revive old credentials/links or replay past external actions | High: security and duplicate-delivery risk | Pause/reconcile/reissue procedure, delivery receipts and coordinated DB/file manifest recovery in [08](../spec/08-security-quality.md)/[10](../spec/10-cloudflare-platform.md) |
| Membership, file, search, export and PWA boundaries needed a common policy | High: access removed in one view could remain elsewhere | Current authoritative grants; scope on snippets/counts/exports/jobs; initial PWA has no business-data cache; Worker-first protected routing |
| Small text/control colors were not safe in all proposed uses | Medium: insufficient legibility | Muted text updated, required control border separated from decoration, teal text token added and numeric checks documented in [03](../spec/03-design-system.md) |
| Responsive scope described widths more than behavior | Medium: mobile could become a shrunken desktop | Specific navigation, detail, table/board, tabs, workflow, chart and keyboard adaptations; supporting access/edit/error flows in [03](../spec/03-design-system.md)/[04](../spec/04-screen-inventory.md) |
| Full Cloudflare lacked a concrete identity/email dependency decision | Medium: invitations/recovery could depend on an assumed service | In-app baseline, explicit auth/recovery spike, current Email Service plan/account verification and no hidden external provider |
| Finance and asset capabilities lacked reconciliation semantics | Medium: false cash/profit or conflicting custody | Approval vs payment, partial allocations/corrections, budget vs actual, currency basis, unique custody and renewal/procurement lifecycle |
| Release priority and validation lacked traceable gates | Medium: scope expansion or premature completion claims | Pilot/operational/automation boundaries, prerequisite security, decision ownership and [20 end-to-end scenarios](../spec/12-acceptance-and-traceability.md) with proposed test envelope |

Cross-document review also reconciled unassigned triage, urgent owner suspension, completed steps in failed workflows, archive with outstanding finance/asset obligations, optional versus required PDF/approval capabilities, pagination limits not yet selected, canonical expectedVersion and the scope of the Batch 00 spike.

## Verification performed for this documentation change

- Read the baseline PRD and all 11 supporting specifications; compare the revised package against the complete explicit requirements represented in the traceability table.
- Review all revised documents together for conflicting terminology, permission boundaries, release scope and factual/proposed distinctions.
- Check relative Markdown targets, balanced fences, JSON example syntax, consistent table columns, conflict markers and final newlines.
- Check FR-01–16, UI-01–10 and AC-01–20 presence; client and integration specifications add AC-CJ-01–10 and AC-INT-01–12 respectively.
- Recalculate the documented contrast pairs from sRGB relative luminance. Results: old muted pair 4.34:1, replacement 5.03:1; brand on white 6.29:1; teal text on soft teal 5.25:1; control boundary on white 3.42:1. These are arithmetic checks, not rendered UI certification.
- Verify selected unstable technical statements against primary documentation listed below. Benchmark names remain inspiration, not a verified feature-parity assessment.

Local structural validation result: 14 Markdown documents, 110 relative links checked, zero broken links/structural errors, one valid JSON example and all required FR/UI/AC identifiers present. Contrast arithmetic matched the ratios above. This result is limited to the documentation checks described here; it is not a CI or application-test result.

The repository baseline contains source/test placeholders, not a runnable product. No application unit/integration/E2E, rendered responsive testing, real auth flow, MCP client compatibility run, restore drill, budget measurement or deployment was performed for this Markdown-only revision. No skill was installed, no production resource was provisioned and no user/client data was added.

## Primary references checked

| Area | Reference | What it supports |
|---|---|---|
| Web accessibility | [WCAG 2.2](https://www.w3.org/TR/WCAG22/) | Contrast, reflow, focus and pointer-target criteria; distinct from native Apple conventions |
| Apple craft | [HIG Color](https://developer.apple.com/design/human-interface-guidelines/color) | Meaningful, inclusive use of color; [11](../spec/11-apple-design-review.md) preserves the pinned independent skill review |
| Cloudflare D1 | [Limits](https://developers.cloudflare.com/d1/platform/limits/), [database API](https://developers.cloudflare.com/d1/worker-api/d1-database/), [read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/) | Plan-dependent capacity, atomic batch behavior and consistency decisions |
| Cloudflare routing/recovery | [Asset binding](https://developers.cloudflare.com/workers/static-assets/binding/), [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/), [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/) | Worker-first routing and distinct DB/object recovery controls |
| Notification delivery | [Email Service](https://developers.cloudflare.com/email-service/), [Queue delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) | Sending Beta/plan conditions and at-least-once queue delivery |
| Auth candidate | [Better Auth Cloudflare guide](https://better-auth.com/docs/guides/cloudflare), [D1 support](https://better-auth.com/blog/1-5) | Documented integration options and KV limitation, not proof of chosen-plugin compatibility |
| MCP | [Streamable HTTP revision](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http), [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization), [Cloudflare authorization](https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/) | Explicit protocol-version and authorization constraints |
| GitHub events | [Webhook validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) | Signature verification before accepting provider events |

Reviewed 2026-12-15. Source checks support documented behavior at review time; they do not establish configured account availability, actual costs, licensing approval for copying assets or product readiness. Recheck versions/plans during implementation.

## Remaining implementation decisions

The requirements are ready for a scoped implementation kickoff. Actual auth factors/recovery, library and MCP client versions, project-specific roles/approval limits, brand/locale, Cloudflare account plan, update cadence, numeric operational targets, retention and recovery must be selected or measured at the decision points in [09](../spec/09-delivery-roadmap.md). The new acceptance targets are explicit proposals, not guarantees or current team-size facts. Final visual attractiveness and everyday usefulness still require real screens, realistic content and task-based review.

The next bounded implementation is Batch 00 plus the first design subgroup, followed by one complete daily-work/client-progress slice. This review does not authorize unrelated production changes or claim those batches are already complete.
