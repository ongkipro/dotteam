# 05 — Client Project Journey

[Back to index](../PRD.md)

## Product concept

Optional per project. A premium white-background landing page that feels like an agency case study plus delivery tracker, not a cut-down admin dashboard. Clients MUST be able to read published project progress without an account. The page is responsive independently of the internal app. A client link is not a login session and does not confer internal access.

## Information architecture

| Section | Required content / behavior |
|---|---|
| Header | Agency/brand logo, project name, compact navigation; optional client logo with consent |
| Hero | Project title, concise objective, selected cover or actual deliverable preview, health, latest published timestamp |
| Progress at a glance | Verified completion for finite scope, current phase, start date, planned delivery, date confidence / revised target when applicable |
| Journey | Completed, active, upcoming and blocked stages; labels and dates, desktop horizontal roadmap or step timeline, mobile vertical |
| Latest update | Short client-friendly summary, completed outputs, current work, next step |
| Deliverables | Approved screenshots, before/after, files, staging links or videos; accessible descriptions and secure access |
| Next actions | Client information or decision needed, due date, contact / verified approval action |
| Update history | Published milestones and prior reports; never raw internal activity |
| Contact | Assigned public-facing contact and authorized channels |
| Footer | Branding, last publication date, optional report download |

Use editorial typography, white canvas, Apple-inspired clarity and craft (not native OS chrome), soft accent surfaces, high-quality real work previews (no misleading stock mockup claimed as delivery), short readable sections, restrained animation, semantic status. Client can reach the main progress summary above fold on common mobile widths. A fixed percentage is not mandatory: if evidence is insufficient show stage and status. No internal sidebar or employee workload.

## Templates

| Project type | Client-facing progress |
|---|---|
| Website / ecommerce | Discovery, design, development, integration, QA/SEO, launch, handover; actual preview |
| Software | Agreed features, releases, testing, roadmap and evidence |
| Branding | Brief, concepts, revisions, approval, final asset delivery |
| Digital marketing | Current campaign period, planned activities, actual approved KPI and next action |
| SEO | Audit, changes, approved measurement with date and source |
| Content | Calendar, previews, review/publication status |
| Retainer | Period objectives, completed work, actual outcomes; no artificial 100% lifecycle |
| General | Custom milestones and deliverables |

## Publishing pipeline

1. Internal team updates tasks, milestones, decisions and evidence through Web/CLI/MCP.
2. Metrics engine computes verified progress and candidate summary from authorized source records.
3. Manager drafts client summary (AI optional), selects explicitly allowed fields and assets, checks wording.
4. Preview as client uses same serializer and visual renderer as published page.
5. Authorized publisher validates snapshot and records version, actor, timestamp, source versions and content hash.
6. Stable link points to latest published version. Subsequent internal edits do not automatically leak; page shows last publication time. Republish is explicit. Rollback creates an audited new publication referencing prior approved snapshot.
7. Optional notifications contain minimal data and link. Do not leak token in analytics or email preview if not necessary.

Published DTO allowlist: public title, approved objective, brand assets, display-safe milestones, selected progress basis and health, public dates, update body, approved deliverables, next action, public contact, publication time/version. Exclude internal comments, task descriptions, staff salaries, direct costs, margin, private attachments, raw logs, private URLs, credentials, AI traces and unpublished risks. Invoices only in a separately authorized view or approved non-sensitive summary; no payment details by default. Render sanitized rich text and validated URLs.

## Access modes

| Mode | Use |
|---|---|
| Unlisted secure link (default) | Read-only, no account; anyone possessing active link can view approved content |
| PIN protected (optional) | Additional friction for sensitive projects; rate-limit and protect verification |
| Verified email/action link (optional) | Approval or consequential actions; short-lived, single-use, scoped |
| Explicit public | Only when deliberately opted in and cleared for public release |
| Revoked/expired | Deny access with neutral message and contact instruction |

Generate at least 128 bits of cryptographically random token entropy; hash token at rest. Store scope, expiry, creator, created/revoked timestamps, version and access mode. Never expose internal project IDs as an authorization mechanism. Rotate/revoke links, invalidate caches and asset URLs promptly. For unlisted pages set noindex/noarchive, restrictive referrer policy, private/no-store caching and avoid third-party trackers. robots/noindex are not authentication. Link forwarding remains a risk; no secrets or sensitive client data in no-login snapshots. Protected assets served via authorization-aware endpoint or narrowly scoped expiring signed URLs; revocation limitations of signed URLs must be accounted for. Redact tokens from application logs, analytics and crash reports. Do not store client link as a public GitHub fixture.

## Output variants

Live page, share link, printable/PDF progress report, weekly executive summary, milestone timeline, deliverable gallery, approval request, handover report. PDF uses same published version (not direct internal query); includes publication date and source version. Agency branding configurable per business unit within accessible token constraints.

## Acceptance and abuse cases

- No login required for active unlisted link; revoked, expired and random tokens fail closed.
- Client A cannot fetch B or internal project via guessed IDs, API, files, cache, search or HTML metadata.
- Draft or updated private fields remain absent in response payload, not merely hidden in UI.
- Preview matches publish; publish requires permission; failed validation preserves last version.
- Approval uses verified scoped identity/action, idempotency and audit; viewing is not approval.
- Page works on 360px through desktop, readable without horizontal scrolling, keyboard navigable, accessible timeline.
- If progress is unknown or schedule changed, display explicit state and timestamp; never infer completion from marketing copy.
