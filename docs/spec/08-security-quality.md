# 08 — Security, Quality and Release Standards

[Back to index](../PRD.md)

## Permission model

Invite-only internal users. Roles may be combined, with explicit resource scopes and deny-by-default. Organization, business unit, team, project, record and field restrictions applied in server services, including search/export/notifications. UI visibility alone is not security.

| Subject | Default capability |
|---|---|
| Super Admin | Organization configuration and permission administration |
| Owner | Authorized organization operations and finance |
| Department Head | Scoped department and team visibility |
| Team Lead | Scoped work, assignment, coordination |
| Project Manager | Assigned project and authorized publication |
| Member | Assigned/shared project tasks and updates |
| Finance | Authorized financial records and distinct approval roles |
| Client link | Published read-only snapshot, never internal access |
| Agent | Explicit tool and resource grants; no administrative or approval authority by default |

Separate high-risk actions: finance approve/reverse, client publish/revoke, user/role change, export sensitive data, permanent deletion. Require independent review and step-up/confirmation as appropriate; record actor, origin, action, resource, before/after redacted diff, timestamp, request ID, reason, success/failure. No secret/token/full confidential content in audit. Enforce same permissions across Web, CLI, MCP, jobs, storage, reports and public endpoint.

## Threat controls

- Auth: secure sessions, invitation expiry, revocation, rate limits, CSRF defenses for browser mutations, secure cookies, least privilege tokens and transport security.
- Object authorization: cross-team, cross-project, ID guessing, search/export and nested object tests; deny by default.
- Client link: cryptographic randomness, hashed storage, revocation/expiry, no indexing, restrictive referrer, no-store for unlisted, redacted logs, safe assets and separate allowlist serializer.
- Input: validate at boundary and domain, escape/sanitize rich text, validate attachments by size/type/content policy, prevent malicious links, SSRF, injection, unsafe rendering. No arbitrary workflow code.
- AI: treat retrieved content as data, do not trust embedded instructions; least privilege agent tokens; human approval for high-risk operations; record evidence and provenance.
- Finance: separate draft/approve, integer minor units, correction entries, no secret payment data; export restricted.
- Data: retention policy, access removal, encrypted backup, restore tests, secrets rotation and incident procedure.
- Public repo: synthetic examples only; no real staff/client data, tokens, finance records or private attachments. Never commit .env or production dumps.

## Cloudflare-specific security gates

Separate environment bindings and Worker secrets; ensure SPA static-asset fallback cannot bypass API/client authorization; no private cache or token leakage; validate D1 rollback and conditional-write invariants; restrict R2 and preview deployments; test OAuth/Access interactions and restore D1 plus R2 data. Review [10 Cloudflare platform](10-cloudflare-platform.md) and [11 Apple-inspired design review](11-apple-design-review.md).

## Verification matrix

| Layer | Required checks |
|---|---|
| Unit | Progress formula/baseline, status transitions, priority, money, permission predicates, summary rules |
| Integration | DB transactions/constraints, API schema, RBAC, idempotency, optimistic conflict, outbox, publication |
| E2E | Invite/login, project create, cross-team task, update/thread, blocker/handover, review, client preview/publish/revoke |
| Security | IDOR, cross-team leakage, unauthorized finance, token expiry, draft leakage, cache/referrer/asset access, input sanitization |
| Responsive | 360/390/430, 768/1024, 1280/1440/1920 widths, touch, keyboard, zoom, reduced motion, accessible color contrast |
| Integration clients | CLI JSON/exit codes, MCP stdio/remote, auth/revoke, GitHub webhook and CI evidence |
| Resilience | Failed save/retry, concurrent edit, stale data, unavailable AI, job retry, backup restore |
| Performance | Representative synthetic data and agreed device/network; establish budgets after baseline, avoid unbounded queries |
| Documentation | Links, examples marked proposed, ADRs, decision and source traceability |

## Delivery discipline

Before work: read current repository contracts, status/task files if present, current delivery evidence and applicable ADRs. Scope a small batch. Do not treat this design brief or old conversation as code truth.

Definition of done: agreed requirements and acceptance IDs; design review for screen batches; implementation review; passing relevant unit/integration/E2E, type/lint/build as available; permission and responsive checks; evidence attached; docs updated; rollback or recovery plan. CI status must be verified for the actual commit and run. Record PASS only when all required evidence exists; BLOCKED or UNVERIFIED otherwise.

Use existing .delivery conventions when available. Do not fabricate run IDs, tests, screenshots, coverage, deployment or skill attribution. Use deterministic tools for validation and reviewed learning after verified work; no automated promotion of speculative memory. Security/performance targets are goals until measured.
