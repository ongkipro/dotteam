# 09 — Delivery Roadmap and Decision Register

[Back to index](../PRD.md)

## Guiding rule

Build by mature, small batches. First prove the communication loop, then deepen operational modules. A visually complete set of static screens is not a working product; every implementation slice must close the data, permission, interaction and QA loop. Do not begin by producing all 113 screens.

| Batch | Scope | Exit gate |
|---|---|---|
| 00 Foundation | Audit repo, establish ADRs, minimum invite/membership/revocation, auth/RBAC, domain contracts, design tokens, shell, synthetic fixtures, CI baseline | Architecture and permission contract reviewed; design direction recorded; tests executable; Cloudflare spike evidence |
| 01 Core workspace | First design subgroup: overview, project directory, project home; responsive shell; project creation/read | Owner/member views scoped; desktop/tablet/mobile approved |
| 02 Daily execution | Task detail, priority, My Work, Kanban, comments, check-ins, inbox, blockers | End-to-end task → evidence → review → update; no duplicate reporting |
| 03 Team coordination | Expand team management, handover, workload, portfolio, timeline/milestones, progress rules | Cross-team coordination and isolation tests; progress deterministic; baseline changes audited |
| 04 Client Journey | Branded landing page, snapshot, preview/publish/revoke, progress and deliverables | No-login share works; negative leakage tests; mobile/desktop visual review |
| 05 Integrations | Shared API contract tests, CLI, MCP, GitHub evidence, webhooks | Same scoped mutation/read across transports; identity/revocation tests |
| 06 Knowledge/process | Wiki, files, SOP, workflow templates, approvals, client directory, idea/request triage and scope changes | Versioned SOP/steps, document access, linked client records and approved scope revisions |
| 07 Business data | Operational finance, expenses, invoice/budget, assets, licenses/renewals, procurement | Money/approval tests; custody/audit; no full accounting claims |
| 08 Intelligence | Reports, summary engine expansion, scheduled automation, AI drafts | Deterministic metrics, provenance, human controls; AI-offline fallback |
| 09 Hardening | Accessibility, load, security, restore, release evidence, UX refinement | Verified release criteria; no unresolved high-severity failures |

Design API/CLI/MCP contracts and permission model at Batch 00; implement a thin read-only integration early once core records exist rather than defer all AI validation to Batch 05. Minimum multi-team membership and isolation exist before storing any project records; Batch 03 expands coordination rather than introducing security for the first time. Batch 04 client UI can be prototyped with Batch A design before backend publication is available. Each batch is a proposal, no fixed timeline or cost yet.

Security, accessibility, scoped search, failed-save behavior and observability apply to every enabled feature. Batch 09 broadens verification and operational readiness; it does not defer these controls until the end. Supporting invite/login/session-expired/forbidden/settings screens are prerequisites even when they are not among the first ten showcase screens.

## Release boundaries

| Release | Must be usable | Explicitly later unless the pilot depends on it |
|---|---|---|
| Foundation evidence (Batch 00) | Actual Cloudflare runtime/auth/data/routing spike, synthetic fixtures, documented decisions and executable checks | Production rollout, real records and complete UI |
| Internal pilot (Batches 01–03) | Invite and role scopes; team/project membership; task/list/basic board; updates/threads; blocker/handover; evidence/review; deterministic progress; inbox and basic authorized search; desktop/tablet/mobile; thin read-only CLI/MCP | General custom schema, complex workload optimization, scheduled automation, full offline edits, finance/assets |
| Client pilot (Batch 04 plus necessary integration slice) | Same internal loop; white Client Journey, preview/publish/revoke, approved assets, read-only no-account access and print CSS | Server-generated PDF, verified client actions, custom domains, third-party analytics, automatic publishing |
| Operational release (Batches 05–07) | Safe scoped writes through verified adapters, client records/requests, SOP/workflow execution, controlled finance/assets and baseline exports | Full accounting/payroll, payment execution, every external tool/client or unrestricted workflow scripting |
| Automation expansion (Batch 08) | Stable source data, reports, authorized recurring jobs and labeled AI drafts with failure/budget controls | Autonomous high-risk actions or agent self-approval |

A core deterministic summary exists in the pilot; Batch 08 adds richer reporting and narration. Client verified actions remain optional and must pass their identity/version/replay checks before being enabled. Features shown in a design but deferred in implementation must be marked as such, not presented as working actions. Use a capability/module registry so unavailable modules do not clutter navigation or return invented metrics.

## First vertical slice

Invite two users across two teams → create project → assign task → submit update with evidence → manager review → approved milestone progress → preview/publish curated no-login client link → client views snapshot → revoke link. Include an unrelated user/agent who must be denied access. Scope finance and assets out of first slice. Use one deterministic summary and demonstrate same scoped read over CLI/MCP as soon as adapter available. This slice spans the pilot batches; it is not a promise that all modules ship in Batch 01.

Then test the unhappy path: concurrent task edit, rejected review, reopened milestone, missing upload, stale publication preview, removed team member, revoked client asset request and duplicated event. [12 Acceptance and traceability](12-acceptance-and-traceability.md) defines AC-01–20 and a shared synthetic fixture. Batch evidence references the applicable IDs and records deferred cases honestly.

## Product/design acceptance targets

- Summary-first: current focus, progress basis, health, blocker and next action visible without opening multiple modules.
- White canvas, controlled colors, original visual identity; no dark primary theme.
- Desktop/tablet adaptive workspace and separate touch-first mobile shell; consistent domain behavior.
- Project-centered threaded communication, structured update, decision and handover.
- Client no-account page via revocable link, approved content only.
- Private internal team with multiple teams/users, not public SaaS.
- Web, CLI and MCP share source data, validation and permission.
- No fabricated KPI/progress and no sensitive data in repo.
- Design review per small subgroup; test before extending.

## Open decisions before implementation

| Decision | Proposed default / validation |
|---|---|
| Stack/runtime/hosting | Cloudflare-native confirmed ([DEC-002](../../DECISIONS.md)); clean `apps/web` + `packages/*` monorepo boundary accepted ([DEC-010](../../DECISIONS.md)); candidate toolchain versions recorded ([DEC-011](../../DECISIONS.md)) for `TASK-019`; React/Vite/Hono + D1/Drizzle + R2 proposed ([DEC-003](../../DECISIONS.md)) pending Batch 00a spike and `ADR-0001` (`TASK-012`) |
| Auth | Invite-only; evaluate provider and remote MCP auth support |
| Brand | White-first, primary indigo `#4F46E5`, English UI (`id-ID`-ready) and 3-tier shell accepted ([DEC-009](../../DECISIONS.md)); confirm final visual identity/logo and rendered screens |
| Role granularity | Partially resolved 2026-12-17 ([DEC-015](../../DECISIONS.md), Accepted): single private internal company workspace (org name/domain withheld under [DEC-006](../../DECISIONS.md)), `owner` (`Paduka`) role with full audited access, job-title roles (`Director`, `CTO`, `Staff`) plus divisions mapped onto [08](08-security-quality.md) permission templates; granular non-owner action/resource grants and offboarding transfer rules remain Open before first shared project |
| Progress | Weighted milestones, default binary verification; validate non-finite project reporting |
| Data/privacy | Partially resolved ([DEC-006](../../DECISIONS.md), [DEC-017](../../DECISIONS.md)): `PUBLIC` repo holds synthetic specs and local Batch 00a spike only; weekly encrypted D1 export + referenced R2 revision manifest to a separate private R2 backup bucket (12 weekly backups retained, D1 Time Travel 30 days on Workers Paid, target `RTO <= 4 hours`). Confirm 7-day coordinated backup RPO trade-off vs prior 24h proposal in `TASK-015`; deployment privacy, per-class deletion/purge schedules and client disclosure remain Open before Batch 00b/live data |
| Client publish cadence | Manager-controlled publication; optional reminders; define SLA per project |
| Finance scope | Partially resolved 2026-12-17 ([DEC-014](../../DECISIONS.md), [DEC-016](../../DECISIONS.md)): ISO 4217 multi-currency (`IDR`/`USD` primary) with recorded-date Wise Rates API daily FX lock; direct-post `Recorded` ledger entries (`Expense/reimbursement`, `Receipt/payment`, `Refund`) with `owner` (`Paduka`)-approved append-only correction requests and separate payment status; confirming `Invoice`/`Budget` scope, owner self-correction/unavailability fallback, FX date/outage/base-currency rules, and reporting basis definitions remain Open before Batch 07 |
| Workflow engine | Start linear template + approval, expand graph/conditions after validation |
| MCP clients | Test supported client versions/transport/auth; no blanket compatibility promise |
| Mobile PWA | Validate installability, notification support and cache strategy on target devices |
| Performance | Agree representative volume and device/network budgets; measure baseline |
| Existing design references | Review actual design/refs before importing external screenshots or approving components |
| Relationship to dottask | Resolved 2026-12-17 ([DEC-005](../../DECISIONS.md), Accepted): permanent separation from `dottask`; no data migration, shared database or cross-system integration |
| Repository visibility | Resolved 2026-12-17 ([DEC-006](../../DECISIONS.md), Accepted): remain `PUBLIC` for synthetic specs and local Batch 00a spike; switch to `PRIVATE` before hosted configuration (account IDs, real domains, remote bindings) or non-synthetic data in Batch 00b / TASK-013 |

### Decision ownership and trigger

Confirmed constraints do not need repeated approval: private multi-user/team scope, white responsive experiences, no-login read-only client journey, Cloudflare hosting, API/CLI/MCP integration, benchmark combination and docs/ location. Unverified runtime/application library versions, protocol versions and cost estimates remain proposals until verified (distinct from accepted [DEC-009](../../DECISIONS.md) A1a color tokens and [DEC-010](../../DECISIONS.md) workspace layout; candidate toolchain pins in [DEC-011](../../DECISIONS.md) bind once re-verified in `TASK-019`). Routine implementation decisions inside these constraints can be recorded in an ADR and carried forward; escalate only a material change in scope, cost, risk or user experience.

| Decision needing evidence | Accountable role | Latest decision point | Required record |
|---|---|---|---|
| Auth/runtime/SDK and MCP compatibility | Technical owner | Batch 00, before real access | Tested versions, Workers behavior, token/role revocation and supported client matrix |
| Role/grant and approval separation | Product owner + technical owner | Before first shared project | High-level hierarchy (`owner` / `Paduka` full audited access, `Director`/`CTO`/`Staff` + divisions mapped onto [08](08-security-quality.md) templates) in [DEC-015](../../DECISIONS.md) and finance correction approval in [DEC-016](../../DECISIONS.md); granular non-owner action/resource matrix, owner self-correction/unavailability fallback, and offboarding transfer rules remain Open |
| UI locale, brand accent and density | Product owner + design owner | First design subgroup | Locale (`en`, `id-ID`-ready), accent (`#4F46E5`) and tokens accepted in [DEC-009](../../DECISIONS.md); rendered density and real-state screen evidence due in TASK-011 |
| Working timezone and date-only semantics | Product owner + technical owner | Before due dates or recurring jobs | Resolved 2026-12-17 ([DEC-013](../../DECISIONS.md), Accepted): single organization-wide timezone `Asia/Jakarta` (WIB, `UTC+07:00`); no per-user timezone setting; date-only deadlines stay calendar dates in `Asia/Jakarta` with explicit `WIB` display labels |
| Client access and publication cadence | Project owner | Before sharing a project | Allowed fields/assets, publisher, expiry, stale-update policy and optional approval identity |
| Baseline/health definitions | Project owner | Before reporting progress | Agreed milestones, criteria, weights, scope-change and override rules |
| Plan/usage, monthly cost and optional services | Technical owner + business owner | Before enabling paid features or production | Plan direction in [DEC-012](../../DECISIONS.md) (Workers Paid `USD 5/month` base + PAYG, no separate spend ceiling, mandatory app-level alerts); dashboard Billing confirmation, representative usage forecast and failure behavior remain Open |
| Retention, export and recovery | Business owner + technical owner | Before live records | Backup cadence, retention and RTO accepted in [DEC-017](../../DECISIONS.md) (weekly encrypted D1+R2 export, 12 weekly backups, 30-day D1 Time Travel on Workers Paid, `RTO <= 4 hours`); 7-day coordinated backup RPO trade-off, per-class deletion/purge rules and demonstrated D1+R2 restore (`TASK-015`) remain Open |
| Finance approval limits and reporting basis | Finance owner | Before enabling finance | Currencies/Wise FX lock ([DEC-014](../../DECISIONS.md)) and direct-post + `owner` (`Paduka`)-approved append-only correction flow ([DEC-016](../../DECISIONS.md)) accepted; `Invoice`/`Budget` carve-out confirmation, FX date/outage/base-currency rules, owner self-correction fallback, and cash/revenue/cost reporting basis definitions remain Open |

Decision ownership describes responsibilities, not newly created user accounts or assigned staff. No choice in this table requires installing a skill, provisioning paid resources or deploying during a documentation task.

## Documentation and change control

This package captures the conversation's combined product brief, not a backlog of completed tasks. Use docs/PRD.md as index, avoid redundant copies. Update requirements with reason and date; maintain ADRs in docs/adr, technical implementation specs in docs/spec and evidence in docs/evidence. Batches become task contracts only in root [TASKS.md](../../TASKS.md); workflow state lives in [STATUS.md](../../STATUS.md), decisions in [DECISIONS.md](../../DECISIONS.md) and run evidence in `.delivery/` written by `delivery-ledger`. Batch 00 is executed as 00a (local spike, no Cloudflare resources) and 00b (staging, remote MCP auth and restore rehearsal, after owner approval). A code change must reconcile requirements and tests, not merely update prose. No unrequested production deployments, feature flags or permission changes.

## Proposed next work

Review Batch 00 and A1 screen direction with realistic synthetic fixtures. Then implement and validate one small end-to-end communication flow. Expand only after the team can use it with confidence.
