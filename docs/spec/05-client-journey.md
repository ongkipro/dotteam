# 05 — Client Project Journey

[Back to index](../PRD.md)

## Product concept and release boundary

Optional per project. Per [DEC-024](../../DECISIONS.md), the no-login Client Project Journey (`UI-09`, `FR-06`, Batch 04) adopts a pure-white **Editorial Milestone & Release Log** composition combining **`Attio Changelog`** (`https://attio.com/changelog`) and **`Dub Changelog`** (`https://dub.co/changelog`) adapted onto DotTeam's `#FFFFFF` + `#4F46E5` indigo A1a token baseline ([DEC-009](../../DECISIONS.md)), with zero internal admin sidebar or office chrome — permanently replacing rejected `SharedStatus` (`ManyRequests` login portals and `Statusbrew` live-data widgets also remain excluded). Clients MUST be able to read published project progress without an account. The page is responsive independently of the internal app. A share link grants access only to its approved publication scope; it is not an internal login or proof of a viewer's identity.

Per [DEC-024](../../DECISIONS.md), Wave 1 (`Batch 04`) ships strictly as a **`Read-Only Unlisted Link`** with manager preview/publish, milestones or retainer KPI summary, latest update, approved deliverables, next action, responsive browser **`Print PDF`** output, and manual logging of external approvals (`manually recorded external approval`). Do not delay Wave 1 to build client accounts, OTP login, or verified server-side client action flows: PIN access, verified client actions, automated notifications, server-generated PDFs and an explicitly public case-study mode remain later opt-in extensions with their own release gates. Read-only progress must remain usable when these extensions are unavailable.

## Information architecture

| Section | Required content / behavior |
|---|---|
| Header | Agency/brand logo, project name, compact section navigation; optional client logo with permission |
| Hero | Concise objective, selected cover or actual deliverable preview, health, latest publication timestamp |
| Progress at a glance | Verified weighted milestone completion (`weighted_milestone_pct`) for `Finite` projects (`reporting_mode = 'finite'`), or **Period KPI Targets vs Approved Actuals** (`period_kpi_summary`, hiding artificial `0–100%` lifecycle progress bars; missing actuals labeled `Unknown`, never `0`) for `Retainer` projects (`reporting_mode = 'retainer'`, [DEC-024](../../DECISIONS.md)); current phase, start date, planned delivery and revised target when applicable |
| Journey | Completed, active, upcoming and blocked stages; text labels and dates, desktop roadmap or step timeline, mobile vertical timeline |
| Latest update | Short client-friendly summary, completed outputs, current work and next step; expandable supporting detail |
| Deliverables | Approved screenshots, before/after, files, staging links or videos; accessible descriptions, version and availability |
| Next actions | Client information or decision needed, responsible party, due date and contact or verified action; explicit “No action needed” state |
| Update history | Approved publications and milestone changes selected for client visibility; never raw internal activity |
| Contact | Assigned public-facing contact and approved channels |
| Footer | Branding, publication date, report period where relevant and optional report download |

Use editorial typography (`Attio Changelog` + `Dub Changelog` Editorial Milestone & Release Log per [DEC-024](../../DECISIONS.md)), a white `#FFFFFF` canvas with `#4F46E5` primary accent ([DEC-009](../../DECISIONS.md)), Apple-inspired clarity, soft accents, real work previews and restrained motion. The main summary must be reachable before decorative content on a common mobile viewport. Details expand progressively; a large gallery must not delay the status summary. No internal sidebar, employee workload or invented stock mockup presented as actual delivery. Use semantic labels and icons as well as color. Cover missing data, paused/canceled/completed projects, stale updates, missing files, slow loading, unavailable service and expired links with deliberate UI states. A failure must not render a previous private response or a false empty success.

## Templates

| Project type | Client-facing progress |
|---|---|
| Website / ecommerce | Discovery, design, development, integration, QA/SEO, launch, handover; actual preview |
| Software | Agreed features, releases, testing, roadmap and evidence |
| Branding | Brief, concepts, revisions, approval, final asset delivery |
| Digital marketing | Current campaign period, planned activities, approved actual KPIs and next action |
| SEO | Audit, completed changes, approved measurements with date and source |
| Content | Calendar, previews, review/publication status |
| Retainer | Period objectives, completed work, actual outcomes; no artificial 100% lifecycle |
| General | Custom milestones and deliverables |

Templates configure sections and labels, not separate progress engines or security rules. Reuse the same published contract across desktop, mobile, history and reports.

## Progress, freshness and scope

- Use the verified weighted-milestone formula in [02 Feature specification](02-feature-specification.md) for `Finite` projects (`reporting_mode = 'finite'`, `weighted_milestone_pct`). Store the agreed baseline, source cutoff, computed time and rounding rule with the publication. Displayed progress uses the whole agreed client scope; filtering the visible milestone list MUST NOT silently change the denominator. If the basis cannot be explained safely, show stages and status without a percentage.
- Approved completion, project lifecycle and delivery health are separate. A project can be 80% complete and blocked; reaching 100% does not prove payment, client acceptance or operational handover. Per [DEC-024](../../DECISIONS.md), `Retainer` projects (`reporting_mode = 'retainer'`) MUST hide artificial `0–100%` lifecycle progress bars and display **Period KPI Targets vs Approved Actuals** (`period_kpi_summary` — reporting period, target, verified actual, unit and measurement source; missing actuals are explicitly labeled `Unknown`, never `0`).
- Show publication time separately from evidence/measurement time. Display the reporting timezone (`Asia/Jakarta` WIB per [DEC-013](../../DECISIONS.md)), preserve date-only deadlines as dates, and never shift a deadline simply by converting it to midnight UTC. Show planned and revised delivery dates with an approved explanation where relevant.
- Per [DEC-024](../../DECISIONS.md), the default expected publication cadence is **`7` calendar days** in `Asia/Jakarta` WIB (configurable per project). Once more than `7` calendar days elapse since the last approved publication without a new publish, `UI-09` MUST display an explicit, honest **`Awaiting update`** (`awaiting_update` / `Menunggu Pembaruan`) freshness label above the last published snapshot; do not silently renew “On track” or claim that a published snapshot is live. Internal workspace edits NEVER auto-publish to `UI-09`; changes appear only after another authorized publication.
- Scope changes create a new baseline with a reason. A later percentage may decrease legitimately; preserve prior published values and explain the approved scope change. Never rewrite history to make progress appear continuous.

## Publication lifecycle and pipeline

Publication and share-link states are separate. A project can have an approved publication with no active link, or an active link while no publication is available.

```mermaid
sequenceDiagram
    participant Team as Internal Team (Web/CLI/MCP)
    participant Core as Domain Services and D1/R2
    participant Mgr as Authorized Publisher (UI-10)
    participant Pub as Publication Service
    participant Client as Client Browser (/p/:token)

    Team->>Core: Mutate task, milestone, baseline, or R2 file
    Note over Core,Pub: Internal edits never auto-publish — existing snapshot stays unchanged
    Mgr->>Pub: Save draft and Preview as client (allowlist DTO serializer)
    Pub-->>Mgr: Draft preview bound to source revisions and pinned R2 FileRevision
    Mgr->>Pub: Publish (expectedVersion and idempotencyKey)
    alt Stale source/draft version, missing asset, or unauthorized actor
        Pub-->>Mgr: 409 VERSION_CONFLICT or 403 FORBIDDEN (prior PublicSnapshot remains active)
    else Validated and authorized
        Pub->>Core: Atomic D1 batch (PublicSnapshot vN+1, pointer, Audit, Outbox)
        Pub-->>Mgr: Publication receipt (ShareLink management stays separate)
    end
    Client->>Pub: GET /p/:token and GET /p/:token/files/:rev
    Pub->>Core: Authoritative D1 check (hashed ShareLink token active, non-withdrawn snapshot, pinned FileRevision)
    alt Active link AND available snapshot
        Pub-->>Client: Read-only HTML/media (private, no-store, noindex, no-referrer)
    else Invalid, expired, revoked link, OR withdrawn snapshot
        Pub-->>Client: Neutral unavailable response (no fallback to vN, no internal data)
    end
```

| Record | States / rule |
|---|---|
| Draft | Editable working version; never public; includes source versions and selected assets |
| Published snapshot | Immutable approved payload, monotonically increasing project publication version, content hash and audit receipt |
| Superseded snapshot | Previous publication; retained as history, readable externally only when explicitly included in the permitted history |
| Withdrawn snapshot | Unavailable to client requests, including history and report routes; retained internally according to retention policy |
| Share link | Active, expired or revoked; one project and one allowed publication policy, independent of draft state |

1. Team updates tasks, milestones, decisions and evidence through Web/CLI/MCP. Deterministic metrics produce candidate values; AI may draft wording but cannot invent evidence or publish.
2. A manager selects explicitly allowed fields and assets, confirms the reporting period, progress basis, next action and audience, and saves a versioned draft.
3. “Preview as client” uses the same allowlist serializer and renderer as publication. Preview itself requires internal permission, is marked as a draft, and cannot be used as a public share URL.
4. At publish, recheck actor permission, expected draft version, referenced source versions, milestone baseline and asset availability. Per [DEC-020](../../DECISIONS.md) and [DEC-024](../../DECISIONS.md), on strategic projects with `requiresOwnerApproval = true`, publishing a new `PublicSnapshot` requires explicit `owner` (`Paduka`) sign-off (`403 FORBIDDEN` on unilateral `Director`/`CTO` publication). A changed source or conflicting publication returns a review-required conflict instead of overwriting another manager's work. A configured independent-review rule must be satisfied.
5. Commit the immutable snapshot, latest-publication pointer, audit record and outbox event atomically. Retried publish uses the same idempotency key and returns the existing receipt. Failure preserves the prior publication and creates no success notification. Record the publisher, time, source versions, approved asset versions and hash internally; expose only safe publication identifiers externally.
6. The stable link resolves the latest non-withdrawn publication selected by the project pointer. Internal edits and future scheduled work do not auto-publish. Optional notifications happen after commit and contain minimal content.
7. A correction or rollback creates a new publication after revalidating fields, source basis and assets. It records the reason and prior publication reference. Withdrawing the current publication clears its public availability; the system MUST NOT silently fall back to an older snapshot. Revoking a single link does not revoke unrelated active links; a project-wide revoke action covers all links.

Per [DEC-024](../../DECISIONS.md), archiving a project revokes all active client `ShareLink` grants and disables pending client actions by default (`default revoke`). An authorized leader (`Director`, `CTO`, or `owner`, honoring `requiresOwnerApproval` where enabled) may explicitly opt to retain a frozen **`Final Handover`** snapshot with a mandatory bounded expiry defaulting to **`30` days** (configurable up to **`90` days maximum**, never unbounded or eternal). Reopening an archived project MUST NOT silently reactivate previously revoked or expired links. The frozen handover snapshot must not expose newly archived private records.

## Published data boundary and assets

The public DTO allowlist includes only approved title/objective, brand assets, display-safe milestones, progress basis and health, public dates, update text, approved deliverables, next action, public contact, reporting timezone/period and publication time/version. Private source IDs, publisher identity details and internal provenance remain in the protected publication record. The client receives a safe explanation of metric sources without direct internal record access.

Exclude internal comments, task descriptions, staff salaries, direct costs, margin, private attachments/URLs, raw logs, credentials, AI traces and unpublished risks. Invoices require a separately authorized view or an explicitly approved non-sensitive summary; payment details are excluded by default. Sanitize rich text and validate URL schemes. A client-safe title cannot make a private attached file safe.

Each approved deliverable references an immutable file/preview version and an explicit publication grant. Validate file type, content policy and accessible alternative text. Uploads remain unavailable until validation completes. Internal source files stay private; publication never makes an R2 bucket public. Removing or withdrawing an approved asset must also deny dependent download/history/report routes. Show an unavailable state instead of substituting the current private file. Staging links must have an approved client access policy of their own; DotTeam must not strip another system's authentication.

## Access modes and revocation

| Mode | Use |
|---|---|
| Unlisted link (default) | Read-only, no account; anyone possessing an active link can view the allowed content |
| PIN protected (extension) | Additional verification and rate limiting for a share link; PIN is not proof of a named approver |
| Verified action (extension) | Named recipient proves control of an approved channel for a specific consequential action; no DotTeam account required |
| Explicit public (extension) | Separate deliberate publishing choice after clearance for public release; never an automatic conversion from unlisted |
| Revoked/expired/unavailable | Neutral denial without project, client or asset metadata |

Generate at least 128 bits of cryptographically random token entropy and hash tokens at rest. Store project/scope, expiry, creator, timestamps, access mode and revocation state. Validate the active grant on authoritative reads for HTML/data, history, media, downloads and PDF generation; guessed project IDs never authorize access. Newly initiated requests after revocation must fail closed. Rotate leaked links and handle all active links in project-wide revocation. PIN sessions, if implemented, must remain tied to the live share grant and expire on revocation.

Unlisted responses require `noindex`/`noarchive`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store` and no third-party trackers. Exclude their data and media from service-worker/offline caches. Index directives are not access control. Use generic social preview metadata and suppress automatic unfurling in integrations we control. An external preview service possessing a bearer link may still read it; no-login access cannot prove that a visitor is human. Do not log complete token URLs in app telemetry, crash reports or analytics; validate platform log settings before release. A shared URL can still enter a recipient's browser history or messaging system.

Prefer authorization-aware Worker file endpoints when prompt revocation matters. Signed object URLs remain usable until their expiry unless separately invalidated; document the limit and do not promise immediate revocation for that mode. Revocation cannot recall downloaded PDFs, screenshots, already-rendered content or messages. Avoid placing secrets or sensitive personal/financial information in no-login content at all.

## Client feedback and verified actions

The first release offers approved contact channels. Optional feedback or change-request intake creates a pending internal request with source and verification status; it cannot directly change project scope, task completion, finance or published health. Anonymous feedback is labeled unverified and requires moderation/rate limits; no anonymous uploads by default.

Approval, rejection or acceptance requires a server-validated, short-lived, single-use action grant bound to recipient, project, exact publication/deliverable version or hash, action and expiry. A page view, read receipt, PIN or typed name is not approval. Show the exact item and consequence before confirmation; record action, version, verification method and receipt. New versions invalidate pending approvals for the replaced item; replay returns the prior receipt without another transition. Feedback and approvals do not grant access to internal records. Email/action delivery is available only after the selected Cloudflare-compatible channel is configured and verified; otherwise use the approved manual workflow. Do not claim a legal electronic-signature product.

Per [DEC-024](../../DECISIONS.md), Wave 1 ships strictly read-only unlisted access without client login/OTP or verified server-side action flows: client approvals obtained outside DotTeam (e.g., WhatsApp or email) are logged manually as external evidence by an authorized internal user, recording authenticated recorder, claimed external approver, source/channel, evidence reference, date and the exact publication/deliverable version. The claimed external approver is distinguished from the authenticated recorder. Label this as **`manually recorded external approval`**, never a server-verified client identity/action. An authorized reviewer applies the internal acceptance policy; importing a message or AI assertion cannot satisfy that gate automatically.

## Output variants and measurement

Live page, share link, printable progress report, weekly summary, milestone timeline, deliverable gallery and final handover use the same approved snapshot. Responsive browser **`Print PDF`** is the Wave 1 PDF path ([DEC-024](../../DECISIONS.md)); server-generated PDFs are a later capability. Include reporting period, publication version/date and generation time. Browser print uses the already-authorized rendered snapshot and cannot revoke or recall content already delivered to the browser. Server-generated reports recheck authorization when queued, executed and downloaded, and stop producing accessible output if the grant is revoked. Saved reports remain historical artifacts and cannot be recalled remotely.

Optional usage measurement is aggregated first-party viewing/error information with defined retention and no raw token or unnecessary personal identifier. A page load, bot visit or notification delivery is not proof that a named client read or accepted work. Agency branding may vary by business unit within the shared accessible design system.

## Acceptance and abuse cases

| ID | Required result |
|---|---|
| AC-CJ-01 | Active unlisted link opens without login; invalid, expired, revoked and unpublished scopes return no sensitive data |
| AC-CJ-02 | Client A cannot fetch B, internal drafts, files or metadata through guessed IDs, history, reports, cache or search |
| AC-CJ-03 | Preview/publish use one serializer; changing source or draft versions before publish returns conflict; failed publish preserves prior snapshot |
| AC-CJ-04 | Repeated publish creates one version/event; correction creates a new version; withdrawal never falls back silently |
| AC-CJ-05 | Revocation denies subsequent page/data/media/report requests and invalidates PIN sessions; signed-link/download limitations are visible to publishers |
| AC-CJ-06 | Progress agrees with its baseline, rounding and evidence cutoff; missing data, revised scope, overdue review and retainer periods display honestly |
| AC-CJ-07 | Verified action cannot approve another version/recipient/project; replay is harmless; anonymous feedback cannot approve anything |
| AC-CJ-08 | 360px through desktop works without page-level horizontal scrolling, with keyboard, readable timeline and reduced motion; summary precedes heavy media |
| AC-CJ-09 | Published asset withdrawal and project archive follow explicit access policy; no stale private response is served by offline/cache fallback |
| AC-CJ-10 | Printed/PDF output matches one published version and authorized filters; revoked background job cannot produce a new accessible report |
