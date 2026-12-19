# 08 — Security, Quality and Release Standards

[Back to index](../PRD.md)

## Permission model

Invite-only internal users. Effective access requires an active organization membership, an allowed action, an eligible resource scope and an allowed field. Roles may be combined only within their grants; explicit restrictions win. Organization, business unit, team, project, record and field restrictions apply in server services, including search/export/notifications. UI visibility alone is not security. Project sharing grants only the specified project capabilities, not all data owned by participating teams or all associated client/finance records.

| Subject | Default capability |
|---|---|
| Super Admin | Organization configuration and permission administration; sensitive business access remains explicitly granted and audited |
| Owner | Authorized organization operations and finance (technical role `owner`, display label `Paduka`, full audited access per [DEC-015](../../DECISIONS.md); still bound by publication and finance integrity rules) |
| Department Head | Scoped department and team visibility |
| Team Lead | Scoped work, assignment, coordination |
| Project Manager | Assigned project and authorized publication |
| Member | Assigned/shared project tasks and updates |
| Finance | Authorized financial records and distinct approval roles |
| Client link | Published read-only snapshot, never internal access |
| Agent | Explicit tool and resource grants; no administrative or approval authority by default |

These subjects are permission templates, not a fixed job-title list. They map to the PRD personas (Owner; Manager/lead → Department Head, Team Lead, Project Manager; Member; Operations/finance → Finance; Agent; Client) and align with [DEC-015](../../DECISIONS.md): internal job titles (`Director`, `CTO`, `Staff`) plus divisions map onto these permission templates inside one private internal company workspace (organization name/domain withheld while `PUBLIC` under [DEC-006](../../DECISIONS.md)), while the `owner` (`Paduka`) role holds full audited access. The exact mapping and granular per-action/resource grant matrix for non-owner roles remain open in [09](09-delivery-roadmap.md) before the first shared project. Super Admin is an administrative capability that can be held by the Owner, not a separate persona.

Separate high-risk actions: finance correction/reversal approval, client publish/revoke, user/role change, export sensitive data, permanent deletion. Define the approval rule per action rather than showing a generic confirmation for every ordinary edit. Client publishing requires an authorized human and explicit reviewed snapshot; drafting and publishing MAY be performed by the same authorized manager unless a stricter project policy applies. Per [DEC-016](../../DECISIONS.md), new finance ledger entries (`Expense/reimbursement`, `Receipt/payment`, `Refund`) post directly as `Recorded` with no pre-post approval step regardless of recorder, while editing a posted entry creates an append-only correction request requiring explicit `owner` (`Paduka`) role approval (preserving the original entry and audit trail). Only `owner` (`Paduka`) approves corrections; non-owner roles cannot approve any correction. Whether `owner` (`Paduka`) self-corrects under an audited reason or delegates a second approver (and the unavailability fallback) must be recorded explicitly before Batch 07. Agents cannot create their own exception, apply unapproved corrections, or approve their own output. Permission changes and destructive actions require authenticated confirmation/step-up as specified by the chosen auth implementation.

Record actor, origin, action, resource, before/after redacted diff, timestamp, request/mutation ID, reason and outcome. No secret/token/full confidential content in audit. Enforce identical rules across Web, CLI, MCP, jobs, storage, reports and public endpoints. Runtime application principals cannot edit audit rows; operational administrator access to infrastructure is a separate trust boundary, not a claim of tamper-proof storage.

## Authentication, invitation and offboarding contract

| Flow | Required behavior |
|---|---|
| Bootstrap | One controlled owner setup; disable public organization/account activation paths |
| Invitation | Intended organization and verified identity, bounded role/scope, random single-use token stored hashed, expiry/revoke/reissue, no role elevation through acceptance payload |
| Sign-in/session | Auth provider performs credential verification; secure HttpOnly cookies, appropriate SameSite/CSRF behavior, explicit allowed origins and audiences; no custom password crypto |
| Recovery | Verified recovery path that does not weaken invite-only access or privileged factors; account enumeration resistant; lost privileged access has an audited recovery procedure |
| Privileged identity | Prefer MFA/passkeys for owners/admin/finance; chosen factors and step-up flow must pass Worker/browser/CLI compatibility tests before claiming support |
| Disable/revoke | Every new authorization decision after committed suspension/revocation uses authoritative state; existing JWT/cookie validity alone is insufficient |
| Offboard | End sessions/delegated credentials; transfer or flag open responsibilities/custody; preserve original authorship; recheck delayed jobs and notification recipients |

Auth/session libraries are candidates until pinned and tested. D1-backed membership/revocation checks are required at the application boundary; neither an optional Cloudflare Access policy nor a cached signed session substitutes for them. Do not use eventually consistent KV as the authoritative session/revocation store. Browser, service-token and human OAuth identities have distinct credential types, audiences and scopes. Store bearer/refresh tokens with an approved secret mechanism and minimize exposure; hash opaque tokens when server-side plaintext is unnecessary.

Permission changes affect the next request; data already rendered, copied or downloaded cannot be retracted. Long-lived streams must reauthorize or close on permission changes before sending additional protected data. Background tasks use the authorized service identity and initiating scope; stale grants do not survive inside an old queued payload. The application fails closed if authoritative permission state is unavailable.

## Threat controls

- Auth: rate-limit sign-in, invite verification, recovery, token endpoints and client PIN separately; use validated deployment IP metadata, not arbitrary forwarded browser headers. Turnstile is optional abuse mitigation and never authorization.
- Object authorization: cross-team, cross-project, ID guessing, search/export and nested object tests; deny by default.
- Client link: cryptographic randomness, hashed storage, revocation/expiry, no indexing, restrictive referrer, no-store for unlisted, redacted logs, safe assets and separate allowlist serializer.
- Input: validate at boundary and domain, sanitize rich text, allowlist URL schemes, parameterize SQL, and enforce a restrictive CSP compatible with the app. Do not embed untrusted HTML, SVG or remote frames as trusted UI. Block arbitrary workflow code, unrestricted server URL fetching and archive extraction; approved integration fetches need SSRF/redirect protections.
- AI: treat retrieved content as data, do not trust embedded instructions; least privilege agent tokens; human approval for high-risk operations; record evidence and provenance.
- Finance: direct-post `Recorded` ledger entries with `owner` (`Paduka`)-approved append-only corrections ([DEC-016](../../DECISIONS.md)), integer minor units, recorded-date FX rate lock ([DEC-014](../../DECISIONS.md)), no secret payment data; export restricted.
- Data: retention policy, access removal, encrypted backup, restore tests, secrets rotation and incident procedure.
- Public repo: synthetic examples only; no real staff/client data, tokens, finance records or private attachments. Never commit .env or production dumps.

## Upload, publication and browser privacy

- Validate upload ownership, allowed types, byte limits and actual file signature; do not trust extension or MIME headers alone. Use unguessable immutable object keys and a scoped upload reservation. Oversized, incomplete or rejected objects cannot become attachments; clean them up safely. Do not claim malware scanning exists until a real compatible scanner is configured and verified.
- Internal attachments remain private R2 objects. Default dangerous/active formats to rejection or download-only handling from an isolated origin with safe Content-Disposition and nosniff. An authorized upload is not automatically safe to render. Published previews require an explicit approved revision; inspect metadata as part of publication, including accidental personal/contact information.
- Prefer Worker-mediated downloads for protected/unlisted assets so every new request checks revocation. If signed R2 URLs are used, restrict object/method/expiry and disclose that the URL can remain usable until expiry; such a path cannot claim immediate next-request revocation. PDF/report generation uses the same snapshot/permissions as its screen and fails safely on missing files.
- Cache fingerprinted app assets only. Private API payloads, protected files, unlisted snapshots and client-action responses use explicit no-store behavior across browser/CDN/service worker. The initial PWA caches no business content and has no offline write queue. Clear memory and any approved scoped storage on logout/account switch; verify cross-account isolation in the same browser. Offline means unavailable, not a silent stale authorized copy.
- Keep share/invite/action tokens out of logs, analytics, error reports, source maps and third-party embeds. Use restrictive Referrer-Policy, frame protections and noindex/noarchive on unlisted output; metadata/Open Graph must not reveal confidential content. A client copy/share action is deliberate; messaging link previews can reveal any content accessible to the link holder.
- File revocation prevents future authorized reads; it cannot erase previously downloaded files, PDFs, screenshots or forwarded content. Client public-release mode is a separate explicit decision, never a conversion caused by an expired private link.

## Cloudflare-specific security gates

Separate environment bindings and Worker secrets. Route protected API, auth, files, client publication and MCP through Worker code before static asset fallback, including direct navigation requests. Use explicit CORS origins; do not combine wildcard origins with credentialed access. Test production host, preview host and workers.dev exposure; an alternate URL must not bypass the intended perimeter. Source maps/diagnostics accessible publicly must contain no secrets or private fixtures.

Validate D1 batch rollback and conditional-write side effects, and treat a client timeout as an unknown mutation outcome. Restrict R2 reads, preview deployments and deployment credentials. Untrusted pull-request code must not receive production bindings or secrets. Schema migrations are reviewed deployment steps, never automatic on a public request. Releasing an older Worker version is not a database rollback; use compatible expand/contract migrations and a recovery plan.

Test OAuth/Access interactions, fail-closed revocation and D1 plus R2 restoration. A restored database can contain old active credentials, old share links or already-dispatched outbox events: keep traffic/jobs paused until revoked principals/links and side-effect receipts have been reconciled; reissue credentials when history is uncertain. Review [10 Cloudflare platform](10-cloudflare-platform.md) and [11 Apple-inspired design review](11-apple-design-review.md).

## Retention and incident readiness

Before real staff/client/finance data, record retention and deletion rules for each class: content/files, drafts, audit, sessions/tokens, logs, delivery receipts, financial records and backups (weekly D1+R2 backup retention of 12 weekly backups and target `RTO <= 4 hours` are accepted in [DEC-017](../../DECISIONS.md); per-class deletion/purge schedules remain open). State who can export/purge, whether archive is reversible, and how backups eventually expire. Do not promise statutory accounting or privacy compliance from a generic retention number. Archive and account removal preserve needed historical attribution while minimizing personal data exposure.

An initial incident runbook must name an owner and steps to contain access, disable shares/agents/jobs, rotate affected secrets, preserve redacted evidence, assess affected records, restore safely and document required follow-up. Break-glass access is time-bounded, reasoned and audited; it does not bypass financial or publication integrity. [12 Acceptance and traceability](12-acceptance-and-traceability.md) holds the accepted backup/RTO targets ([DEC-017](../../DECISIONS.md)) and remaining proposed performance/recovery targets; a restore drill, not provider durability marketing, demonstrates recovery.

## Verification matrix

| Layer | Required checks |
|---|---|
| Unit | Progress formula/baseline, status transitions, priority, money/allocation, permission predicates, summary/date rules |
| Integration | Scoped DB constraints, atomic batches, zero-row side effects, concurrent payment allocation/custody, recurring occurrence dedup, API schema, RBAC, idempotency, unknown outcome/retry, outbox, publication/file revisions |
| E2E | Invite/login, project create, cross-team task, update/thread, blocker/handover, review, client preview/publish/revoke |
| Security | IDOR across every query path, unauthorized finance, invite hijack, next-request revoke, draft leakage, cache/referrer/asset access, file/rich-text attacks |
| Responsive | 360/390/430, 768/1024, 1280/1440/1920 widths, touch, keyboard, zoom, reduced motion, accessible color contrast |
| Integration clients | CLI JSON/exit codes, MCP stdio/remote, auth/revoke, GitHub webhook and CI evidence |
| Resilience | Failed save/retry, concurrent edit, stale data, unavailable AI/email, duplicate/out-of-order jobs, D1/R2 reconciliation, restored credentials/events |
| Performance | Representative synthetic data and agreed device/network; establish budgets after baseline, avoid unbounded queries |
| Documentation | Links, examples marked proposed, ADRs, decision and source traceability |

Mandatory negative scenarios include a removed user opening a previously loaded task/file, an unrelated team learning a project title through search counts, a conflicting approval producing an outbox event, a published attachment changing after an internal replacement, logout followed by another account on the same PWA, and restoration unintentionally reactivating a revoked client link. Record actual outcomes and evidence per environment; synthetic screenshots do not prove these behaviors.

## Delivery discipline

Before work: read current repository contracts, status/task files if present, current delivery evidence and applicable ADRs. Scope a small batch. Do not treat this design brief or old conversation as code truth.

Definition of done: agreed requirements and acceptance IDs; design review for screen batches; implementation review; passing relevant unit/integration/E2E, type/lint/build as available; permission and responsive checks; evidence attached; docs updated; rollback or recovery plan. CI status must be verified for the actual commit and run. Record PASS only when all required evidence exists; BLOCKED or UNVERIFIED otherwise.

Use existing .delivery conventions when available. Do not fabricate run IDs, tests, screenshots, coverage, deployment or skill attribution. Use deterministic tools for validation and reviewed learning after verified work; no automated promotion of speculative memory. Security/performance targets are goals until measured.
