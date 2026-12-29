# 03 — Design System & Responsive Experience

[Back to index](../PRD.md)

## Visual direction (confirmed)

White-first, clean, visually engaging, modern and professional. Complex information behind a simple interface. Color is encouraged when it supports navigation, status, progress, team identity and data visualization. Do not make the entire product dark, monotonous, or a generic admin template. Light theme only initially. Client pages are editorial and premium. Use one component system and token source across desktop/tablet, mobile and client page; allow controlled client brand overrides.

Apple-inspired web craft is the cross-cutting design layer: clarity, purposeful hierarchy, approachable controls, consistent rhythm, polished feedback and adaptation. Apply [11 Apple-inspired design review](11-apple-design-review.md). Native Apple platform conventions are inspiration only, not mandatory web rules; user-confirmed white-first scope takes precedence over the third-party skill's dual-theme default.

Benchmark composition ([DEC-019](../../DECISIONS.md), [DEC-023](../../DECISIONS.md), [DEC-024](../../DECISIONS.md), [DEC-025](../../DECISIONS.md), [DEC-026](../../DECISIONS.md), [DEC-027](../../DECISIONS.md), [DEC-028](../../DECISIONS.md)): internal workspace views consolidate onto four primary references — shadcn-based Attio and Twenty data tables and peek drawers, Linear project milestones and deterministic health hierarchy adapted to a light layout, Basecamp contextual project home and check-ins, and Apple HIG craft and accessibility; Batch 06 Cluster E adds Notion Docs and Wikis reading views (excluding database builders) and standalone multi-division Process Street numbered linear checklists independent of knowledge articles (retiring n8n visual canvases); the no-login Client Project Journey adopts an Editorial Milestone and Release Log layout combining Attio Changelog and Dub Changelog adapted to the canonical light palette (permanently replacing rejected SharedStatus); Batch 07 Operational Finance adopts a two-tab light layout combining Mercury Accounting spreadsheet cash ledgers paired with the shared side peek drawer and Ramp Budget utilization views separating Total Budget, Actuals, and Committed spend (permanently replacing rejected Stripe); Batch 07 Assets, Digital Subscriptions, and Procurement reuses tabbed Attio and Twenty shadcn tables and the shared side peek drawer with Snipe-IT functional custody and renewal workflows (rejecting legacy Bootstrap chrome); Cluster F Integrations, AI Review, and Activity Audit Log pairs the shared light tables and side peek drawer with Vercel Activity Log chronological actor and transport rows and GitHub Status Checks evidence badges (explicitly excluding floating AI chatbots and unverified connected badges); monday.com is the visual benchmark for status, color and grouping on internal screens, on top of this composition ([DEC-053](../../DECISIONS.md)); Slack is the reference for how conversations behave ([DEC-054](../../DECISIONS.md)); the other secondary matrix products remain feature-scope references only. Use references to guide original design, not pixel-copying.

## A1a design baseline — owner-approved direction

Under [DEC-009](../../DECISIONS.md), the owner accepted the A1a indigo primary accent, English UI and responsive shell on 2026-12-15. The 33-color A1a baseline from `origin/design/preflight` (`dc017a0`, expanding the earlier 27-color draft on `main` `4aa794a` with explicit hover/pressed and pink/cyan text tokens) is preserved for subsequent review; module colors are contextual accents, not multiple competing themes. All colors are opaque sRGB. Final logo, individual rendered components, and screen acceptance remain separate decisions.

| Token | Value |
|---|---|
| canvas | #FFFFFF |
| surface | #F8FAFC |
| muted | #F1F5F9 |
| border | #E2E8F0 |
| control boundary | #7C8CA3 |
| text | #172033 |
| text-secondary | #475569 |
| text-muted | #596A82 |
| brand | #4F46E5 |
| brand hover | #4338CA |
| brand pressed | #3730A3 |
| brand decorative | #6366F1 |
| blue | #2563EB |
| violet | #7C3AED |
| teal | #0D9488 |
| teal text | #0F766E |
| success text | #15803D |
| warning text | #B45309 |
| danger text | #B91C1C |
| danger hover | #991B1B |
| danger pressed | #7F1D1D |
| info text | #1D4ED8 |
| pink text | #BE185D |
| cyan text | #0E7490 |
| soft indigo | #EEF2FF |
| soft blue | #EFF6FF |
| soft violet | #F5F3FF |
| soft green | #ECFDF5 |
| soft amber | #FFFBEB |
| soft red | #FEF2F2 |
| soft pink | #FDF2F8 |
| soft teal | #F0FDFA |
| soft cyan | #ECFEFF |

`border`, `brand decorative` and `teal` are decorative only; not approved for normal text, required control boundaries or standalone status. `control boundary` and `brand` are the candidate input boundary and focus indicator. Category accents use matching foreground/soft pairs only, or white canvas. Use dark text and semantic labels as well as color. A tinted badge is not a clickable control unless its boundary, state and focus are also identifiable. Use text/secondary/muted on the listed light surfaces, not arbitrary tinted combinations.

### Contrast matrix — A1a

The following is the explicit allowed pairing matrix for candidate text, controls and focus. Normal text has a 4.5:1 minimum (including small metadata); non-text boundaries and focus treatment use at least 3:1 against adjacent surfaces. Where a pair serves both purposes use the stronger minimum. This is a conservative design rule, not a claim of full WCAG conformance. The matrix covers solid colors only; opacity, images, gradients, custom branding, actual focus geometry, hover and disabled rendering require rendered review. Disabled controls use muted text on muted surface with a clear reason where relevant; no global opacity reduction. Decorative dividers are not control boundaries.

| Foreground | Background | Minimum | Calculated |
|---|---|---:|---:|
| text | canvas | 4.5 | 16.27 |
| text | surface | 4.5 | 15.55 |
| text | muted | 4.5 | 14.85 |
| text | soft indigo | 4.5 | 14.55 |
| text | soft blue | 4.5 | 14.95 |
| text | soft violet | 4.5 | 14.83 |
| text | soft green | 4.5 | 15.44 |
| text | soft amber | 4.5 | 15.69 |
| text | soft red | 4.5 | 14.87 |
| text | soft pink | 4.5 | 14.90 |
| text | soft teal | 4.5 | 15.60 |
| text | soft cyan | 4.5 | 15.64 |
| text-secondary | canvas | 4.5 | 7.58 |
| text-secondary | surface | 4.5 | 7.24 |
| text-secondary | muted | 4.5 | 6.92 |
| text-secondary | soft indigo | 4.5 | 6.78 |
| text-secondary | soft blue | 4.5 | 6.96 |
| text-secondary | soft violet | 4.5 | 6.91 |
| text-secondary | soft green | 4.5 | 7.19 |
| text-secondary | soft amber | 4.5 | 7.31 |
| text-secondary | soft red | 4.5 | 6.93 |
| text-secondary | soft pink | 4.5 | 6.94 |
| text-secondary | soft teal | 4.5 | 7.27 |
| text-secondary | soft cyan | 4.5 | 7.28 |
| text-muted | canvas | 4.5 | 5.51 |
| text-muted | surface | 4.5 | 5.27 |
| text-muted | muted | 4.5 | 5.03 |
| text-muted | soft indigo | 4.5 | 4.93 |
| text-muted | soft blue | 4.5 | 5.07 |
| text-muted | soft violet | 4.5 | 5.03 |
| text-muted | soft green | 4.5 | 5.23 |
| text-muted | soft amber | 4.5 | 5.32 |
| text-muted | soft red | 4.5 | 5.04 |
| text-muted | soft pink | 4.5 | 5.05 |
| text-muted | soft teal | 4.5 | 5.29 |
| text-muted | soft cyan | 4.5 | 5.30 |
| brand | soft indigo | 4.5 | 5.62 |
| brand | canvas | 4.5 | 6.29 |
| blue | soft blue | 4.5 | 4.75 |
| blue | canvas | 4.5 | 5.17 |
| violet | soft violet | 4.5 | 5.20 |
| violet | canvas | 4.5 | 5.70 |
| teal text | soft teal | 4.5 | 5.25 |
| teal text | canvas | 4.5 | 5.47 |
| success text | soft green | 4.5 | 4.76 |
| success text | canvas | 4.5 | 5.02 |
| warning text | soft amber | 4.5 | 4.84 |
| warning text | canvas | 4.5 | 5.02 |
| danger text | soft red | 4.5 | 5.91 |
| danger text | canvas | 4.5 | 6.47 |
| info text | soft blue | 4.5 | 6.16 |
| info text | canvas | 4.5 | 6.70 |
| pink text | soft pink | 4.5 | 5.53 |
| pink text | canvas | 4.5 | 6.04 |
| cyan text | soft cyan | 4.5 | 5.15 |
| cyan text | canvas | 4.5 | 5.36 |
| canvas | brand | 4.5 | 6.29 |
| canvas | brand hover | 4.5 | 7.90 |
| canvas | brand pressed | 4.5 | 9.93 |
| canvas | danger text | 4.5 | 6.47 |
| canvas | danger hover | 4.5 | 8.31 |
| canvas | danger pressed | 4.5 | 10.02 |
| control boundary | canvas | 3.0 | 3.42 |
| control boundary | surface | 3.0 | 3.27 |
| brand | surface | 3.0 | 6.01 |
| control boundary | muted | 3.0 | 3.12 |
| brand | muted | 3.0 | 5.74 |
| control boundary | soft indigo | 3.0 | 3.06 |
| control boundary | soft blue | 3.0 | 3.14 |
| brand | soft blue | 3.0 | 5.78 |
| control boundary | soft violet | 3.0 | 3.12 |
| brand | soft violet | 3.0 | 5.73 |
| control boundary | soft green | 3.0 | 3.25 |
| brand | soft green | 3.0 | 5.97 |
| control boundary | soft amber | 3.0 | 3.30 |
| brand | soft amber | 3.0 | 6.06 |
| control boundary | soft red | 3.0 | 3.13 |
| brand | soft red | 3.0 | 5.75 |
| control boundary | soft pink | 3.0 | 3.13 |
| brand | soft pink | 3.0 | 5.76 |
| control boundary | soft teal | 3.0 | 3.28 |
| brand | soft teal | 3.0 | 6.03 |
| control boundary | soft cyan | 3.0 | 3.29 |
| brand | soft cyan | 3.0 | 6.04 |

Recompute all rows with `python3 design/refs/contrast-check.py` from the repository root; the script reads this canonical document and rejects missing required pairs, below-threshold values and stale displayed ratios. All approved token values and foreground/background pairings must be declared in the structured A1a tables; prose notes never authorize unlisted color combinations. The former #64748B on muted surface was 4.34:1; use text-muted instead. Decorative border on white is approximately 1.23:1 and is deliberately excluded from control uses. Teal decorative on white is approximately 3.74:1; use teal text for readable tags.

Use [WCAG contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) and [non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). New foreground/background combinations or custom client colors must be explicitly checked before adoption. Recalculate actual rendered states during implementation.

| Module | Accent (icon/tag; not full page) |
|---|---|
| Overview / Reports | brand / soft indigo |
| My Work | blue / soft blue |
| Projects / AI | violet / soft violet |
| Communication | cyan text / soft cyan |
| Teams | teal text / soft teal |
| Workflow | warning text / soft amber (category label, not a warning) |
| Finance | success text / soft green (category label, not a success state) |
| Assets | warning text / soft amber (category label, not a warning) |
| Knowledge / Settings / Integrations | text-secondary / muted |
| Clients | pink text / soft pink |

Keep white canvas dominant, neutral grouping subtle and accents purposeful. More color is appropriate for charts, workflow and selected project cards where it communicates meaning. On internal screens color belongs to data: the shell, toolbars, dialogs and buttons never carry a status color, and indigo means an action or a selection. Use one dominant primary action per screen, with secondary actions visible at lower emphasis. Use meaningful illustrations only in empty states or actual deliverable previews.

Shell and semantic guardrails: the brand wordmark (`dotteam.`) and shell navigation chrome keep a single brand/neutral treatment and never recolor per module. Module accents apply only to contextual icons, tags, or category pills — never full-width tinted hero banners on daily operational views. On internal screens violet, cyan, green and amber mean a state ([status marks](#status-marks-and-groups)); a module whose accent in the table is one of them uses the Knowledge / Settings / Integrations accent there, while brand, blue, teal and pink stay. KPI stat-card strips belong only on summary or analytical views (Overview, Finance, Reports), not forced onto list, board, inbox, document, or settings surfaces. Financial outflows and debits never use `success text` green, currency columns right-align with `tabular-nums`, and every `At risk` or `Blocked` label surfaces a concise reason alongside its semantic status text.

## Status marks and groups

**Proposed, not built ([DEC-053](../../DECISIONS.md)).** These rules use the tokens above and change none of their values.

- **One map for task status,** the same on every internal screen. Words are those of the product; icons are Lucide.
  - Without color: `Backlog` (CircleDashed), `Ready` (Circle) and `Canceled` (CircleSlash).
  - With color: `In progress` cyan (CirclePlay), `In review` violet (Eye) and `Done` green (CircleCheck).
- **Project health** uses the same two forms: `On track` green (CircleCheck), `At risk` amber (TriangleAlert), `Off track` red (OctagonAlert), `Unknown` and `Closed` without color. At risk and Off track always show their reason in words.
- **Two forms.** A *block* is a rectangle with icon and word, never a pill, equally wide in its column: 140 by 32px as a control, 112 by 24px as a label. This is the painted size; the touch target of a control is 44px. A *line* is an icon and a word on plain ground. The block has these places and no other: task status in the task list, the lane heads of the board, the task panel, My Work and Overview, and health in the project list. Every other state is a line, and so is a task status that is only a fact beside a name, as in Search, Calendar, Activity and conversation rooms.
- **The fill of the block is open:** solid or soft. The owner decides after the pilot (`TASK-249`); until then no screen outside the pilot fills a status. States without color have no fill in either case.
- **One filled column per table** at most: status in task lists, health in the project list.
- **Exceptions** are an icon with a word and have no fill outside the health column of the project list, the one place where At risk and Off track are filled. Red: blocked, overdue, P0, off track, errors. Amber: due today, needs reassignment, at risk, warnings.
- **Color never speaks alone.** Every state keeps its icon and word and stays readable in greyscale and in forced colors.
- **A block with a chevron is a control** and opens the present moves; without one it is information. Under the pointer its word is underlined and its fill stays, because a hover fill would hide the status.
- **Groups.** The task list is grouped by status in the order In review, In progress, Ready, Backlog, Done, Canceled. Each group has a head line with icon, name and count and a 4px edge in the status color; the edge is absent on the phone. A count is exact only when the group is loaded to its end. `Group: None` gives the flat list in its present order.
- **Lists have no grid,** outer frame or vertical line. One light hairline stands between two rows, space between groups.
- **Limit:** at most five colored surfaces in a desktop view, as `design/admin-contract.json` measures it.

## Components and layout

- Prefer system font stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`); optionally properly licensed/self-hosted Inter or Geist after review. Do not embed Apple system font files. Desktop body 14px (dense metadata 12–13px), mobile body 16–17px; titles 20–28px, metrics 24–32px; use rem, comfortable line height and tabular numbers. These are DotTeam web tokens, not official Apple measurements.
- 4/8px spacing grid; proposed radius 6px controls, 8px cards, 12px larger panels. Thin neutral borders, subtle shadows for overlays only.
- shadcn/ui + Tailwind + Lucide proposed; shared tokens, accessible primitives, no default component look without design review.
- App shell: compact collapsible sidebar, breadcrumb, contextual header, command palette, role-scoped navigation, notification inbox, user/workspace menu.
- Tables: sticky header when helpful, sortable columns, filters, saved views, column control, pagination; dense but legible. Open record in drawer; deep links support full detail page.
- Kanban: white task cards without a status mark, column header that carries the [status mark](#status-marks-and-groups) and the count (muted for a status without color), priority icon, PIC/avatar, deadline, drag/drop with keyboard and touch alternative.
- Summary cards: short label, value, context, source period, drill-down. No decorative graphs; use line for time series, bar for comparisons, table for exact data.
- Communication: author/avatar, team, timestamp, threaded replies, mentions, linked evidence, pinned decision, composer; chronological feed with unread marker.
- Optional translucency only on isolated navigation or control surfaces after contrast/performance review; solid white content, opaque fallback and reduced-motion support. No glass on tables, task cards or finance content. Use original Lucide icons, not copied SF Symbols.
- Feedback: toast for successful write, inline error + recovery, skeleton loading, empty/no-access/offline/stale/partial-error states; preserve drafts.

### Interaction contract

Use visible labels, helper/error text and explicit saved/saving/failed states. A toast is not the only evidence of a save. Undo applies only to reversible actions; destructive, financial and publication actions follow their domain rules. Optimistic changes must roll back visibly when rejected. Keyboard focus returns to the invoking control after a drawer/dialog closes; Escape and browser Back have predictable behavior, and unsaved edits have explicit recovery. Avoid nested modal stacks and hover-only actions.

Deep links open a usable full detail view when no list context exists. Returning to a list restores authorized filters, sort, scroll position and selection where feasible. Table column/group preferences belong to the user; shared views do not override another user's permission. Long titles may truncate in lists only when the full text is accessible by keyboard/touch or detail; critical status, amounts and error text must remain readable.

Transitions are short and non-blocking; reduced motion removes nonessential movement. Announce async save/error/status changes accessibly without repeatedly interrupting reading. Focus, pressed, selected, disabled, loading and validation states are part of every interactive component specification. Disabled controls need a discoverable reason when the action exists but a condition is unmet; confidential actions the user cannot know about are omitted.

## V3 visual handoff

[DEC-034](../PRD.md#approved-hybrid-direction) fixes the product choices. The 2026-12-26 V3 book refines V2; it does not replace A1a, DEC-029, the route contracts or the runtime acceptance tests. The four-dot sign is provisional, not the final logo. Keep the existing wordmark and system font stack. Do not sample colors from the JPEGs or ship the proof font.

- **Reference identity:** request `Dotteam-Visual-Handoff-v3.zip` from the workspace owner via private transfer. Open `dotteam-visual-v3/Dotteam-Visual-Review.pdf` after verification. Archive SHA-256 `461b5230ab8cade69abe64e8ac9f178f9524cfd4edf9fe9ffbd1713e4d6467b5`. Confirm the archive digest before extracting, then check `SHA256SUMS` inside the extracted directory. The handoff is optional for repository checks. Never count these exports as application evidence.
- **Reading key:** 40 pairs in `screens/NN-1440.png` and `screens/NN-390.png`, rendered at 2×. Board NN is PDF page NN + 2. Pages 43–44 cover navigation and verification. Use the board number, not a screenshot coordinate, in review notes.
- **Shell (01–03, 07–09, 19, 29–30):** prioritize the next action; keep room counts apart from Inbox counts. In the proof, desktop rail/header are 234/64 px and headings 28/23 px on desktop/mobile. These are reference proportions, not new breakpoints. Follow “A1a component sizing and shell contract” below and let translated text wrap.
- **Discussion (04, 06, 10, 39–40):** keep actions attached to their message. Authorized progress, next milestone and audience share one context panel. A thread replaces the panel, never the room history. On narrow screens use one pane and restore the invoking message on Back. Never show an unusable Create action. When safe, direct members with no eligible rooms to their team lead, and never identify or offer access to a confidential destination.
- **Commitment (11, 21, 33–35):** 33 illustrates a user-confirmed state, not default consent. 34 only applies after confirmed creation and separate assignment failure. Retry assignment on the existing ID. Unknown creation results require reconciliation, not another create.
- **Review (12, 27, 36–38):** put the task timeline and accessible source beside the evidence instead of unrelated team statistics. Make history reachable on mobile. A stale revision returns to review. Changes requested and approved are alternatives.
- **Recovery (22–24, 32):** distinguish a local unsent draft from a submitted message with unknown delivery. The server checks current access on the next request. On the first denial, clear restricted information, including contextual panels, before any transition. HTTP refresh does not imply instant notification.
- **Conditional surfaces:** board 05 is disabled by default. Board 17 illustrates a later phase. Neither creates a navigation grant. Boards 13–16, 18, 20, 25–26, 28 and 31 illustrate related workflows only. No illustration creates a route, role, grant or delivery commitment.

## Workspace interaction patterns

**Proposed application of the existing design system.** Reuse existing tokens, shell geometry and component primitives. These rules do not add palette entries or change the contrast matrix.

- **Full page:** durable destinations, direct links, long forms and multi-step work. Provide one page title, scope and primary action. A full detail opened directly must work without list history.
- **Context drawer:** short task or record inspection from a list. Retain the selected row and filter state. On narrow screens use full-screen detail. Open a full page for extended editing rather than stacking drawers.
- **Split pane:** conversation and thread only when the content container fits. Do not open a fourth column to create a task. Replace the secondary surface and restore the thread on return.
- **Dialog:** short creation or confirmation that requires a decision. State the action, destination, audience and consequence. Keep focus inside, return it to the trigger and provide an explicit Cancel. Never nest confirmations.
- **Popover or bottom sheet:** temporary filters and menus; use a touch sheet when space is constrained. Keep equivalent labeled commands for keyboard and touch. Close the smallest active layer first.
- **Feedback:** use inline status for validation, uncertain outcomes and recoverable failures. A toast may supplement a confirmed save, not replace it. Only offer Undo when a server operation can safely reverse that exact change.

### Common interaction states

1. **Loading:** reserve the final layout without flashing another person's data. On slow refresh keep still-authorized content with its previous timestamp. Never show old content through an identity change.
2. **Empty:** distinguish first use (“Create your first project” only with a grant), no assignment (“No work assigned yet”), no matches (“Clear filters”) and a completed queue (“You’re caught up”). Do not suggest creating records to someone without permission.
3. **Stale or offline:** show last successful refresh when safe, Retry and the unavailable actions. Do not present a locally queued write as committed. Revalidate before restoring private content.
4. **Conflict:** retain authorized unsent edits, explain what changed and offer Review latest. Never silently overwrite another edit or repeat a submission whose outcome is unknown.
5. **Revoked or expired:** clear protected surfaces before redirect. Use neutral unavailable copy for an inaccessible record. After sign-in reopen only a validated internal destination.
6. **Success:** show the updated record and next action. Preserve the originating list position. If the row left the filter, focus the next row, previous row or list heading, in that order.

### Input, motion and reading order

Start with keyboard order matching the visual hierarchy. Provide a skip path to main content and a visible focus indicator. Use native links for destinations and buttons for actions. Do not bind single-letter shortcuts in editors. Escape closes a picker before its parent and never silently discards edits. Dialog dismissal with a dirty form requires an explicit discard choice. Do not announce every background refresh. Announce a meaningful count or completed action once.

Keep selected, unread, urgent and keyboard-focused states visually distinct without relying on hue. Avoid motion that shifts the reading anchor; disable animated scroll and transitions under reduced motion. Test long names, translated labels, 200% zoom, missing avatars, keyboard overlap, display cutouts and touch-only operation. The public page has no internal palette, shortcuts, recents or shell overlays.

## Conversation surfaces (proposed UI-11)

Use the existing shell, typography and semantic tokens for [Messages](04-screen-inventory.md#messages-and-linked-pages). Slack informs behavior, not brand or navigation. Prefer a flat chronological reading column to alternating chat bubbles. Keep the author, time and reply count legible at compact density. Use a labeled divider for unread position and a separate selected-row marker for keyboard focus. Never encode delivery failure or privacy by color alone.

- **Adaptation ([DEC-054](../../DECISIONS.md)).** The width of the content, not of the window, decides how many parts stand side by side. There is one side place, for a thread or for Details; a thread replaces Details, and closing it brings Details back. Never a fourth column.
- **Lines.** One hairline stands between two panes. Rooms and messages have no line between them and no frame; rows of data lists such as Threads and Saved (the saved messages of today) have one light hairline.
- **State.** A status in a room is a line from the [status map](#status-marks-and-groups), icon and word, never a filled block. Initials are neutral, without a color for each person.
- **Room row.** Name first, scope second, trailing unread count; a mention of the reader shows "@" with its number before the count of new messages, which can include the same message. Preserve accessible full names when truncating. Mark the current destination independently of unread state.
- **Message group.** Show author and time at each new group. Restart grouping at day and unread boundaries. Keep timestamps and actions accessible on individual messages without hover.
- **Composer.** Sticky within its own pane, above the safe area. Keep a visible destination and Send action as text grows. Cap editor growth before it covers the conversation; scroll inside the editor thereafter.
- **Source preview.** Visually separate restricted context from editable task fields. Label the audience in text. Never rely on a lock icon to explain who can see the title.

## Two responsive layouts

| Width (proposed starting point) | Layout |
|---|---|
| >=1440px | Expanded sidebar, main workspace, optional detail panel |
| 1024–1439px | Compact desktop, collapsible sidebar, drawer overlay |
| 768–1023px | Tablet adaptive rail, touch controls, split views only when space allows |
| <768px | Dedicated mobile app shell, bottom nav, stacked summaries, full-screen detail |

Use component/container constraints, not device detection alone. Desktop/tablet support pointer and keyboard; tablets also touch. Mobile is purpose-designed, not shrunk desktop: Home, Work, Projects, Inbox, More bottom nav; sticky contextual actions; touch targets target 44px; safe-area insets; compact list default; vertical workflow; no required horizontal page scrolling. Tables adapt to list/summary cards; full table is opt-in. PWA manifest and installability where supported; don't claim full offline write support. Keep draft locally only when safe; indicate offline/stale and reconcile server version on reconnect. Private cache must not outlive access.

| Surface | Required adaptation |
|---|---|
| App navigation | Desktop sidebar can collapse; tablet rail never forces a narrow unreadable detail column; mobile keeps five labeled destinations and contextual back navigation |
| Project tabs | Core tabs stay reachable; additional modules use a clearly labeled More menu instead of a horizontal page overflow |
| Data table / Kanban | Mobile defaults to a filtered list with equivalent status/assignment actions; drag-and-drop always has menu/keyboard alternatives |
| Timeline / workflow canvas | Mobile supplies a vertical stage/dependency list; optional bounded canvas can pan/zoom without trapping page scroll or hiding an equivalent text path |
| Detail / composer | Desktop contextual panel, tablet overlay or full page, mobile full-screen/sheet; on-screen keyboard must not cover composer controls or focused fields |
| Charts | Responsive with readable labels, accessible summary and source table; tooltip information also reachable without hover |
| Client landing | Independent white layout, primary status and publication time near the top; navigation never exposes internal app chrome |

Test browser mode as well as installed PWA mode. Installation, push support and background behavior are platform-dependent capabilities to verify, not reasons to block normal browser use. Default offline behavior is an honest unavailable/stale state and safe draft recovery; never show queued private mutations as committed. Logout/access loss clears applicable private state. The 44px touch target is DotTeam's design target, distinct from the WCAG 2.2 AA 24px minimum and its exceptions ([reference](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)).

### A1a component sizing and shell contract

The following values are starting points for original prototypes, not measured browser results or approved production tokens. Use rem for text and spacing so zoom/reflow remain usable; dimensions below are CSS pixel equivalents at a 16px root. Use system font stack first; no Apple fonts distributed.

Local component foundation and geometry contract ([DEC-029](../../DECISIONS.md)): when local UI implementation begins in TASK-019 and Batch 01 onward, the web workspace adopts selective UI primitives and geometry discipline from volum-admin as a local starter reference — porting locally owned shadcn new-york-v4 primitives pinned to single headless primitive library base radix (never mixing Radix UI and Base UI), TanStack Table DataTable, five-state DataState (loading, first-run empty, filtered-empty, permission-denied, error), Sheet side peek drawer, TanStack Router, TanStack Query, React Hook Form with Zod, THIRD-PARTY-NOTICES.md attribution when copying template primitives, and the volum-default.json anti-slop geometry contract (design/admin-contract.json measured locally via admin-geometry.mjs at 390, 1366, and 1536 px). This adoption strictly excludes Clerk, client-only demo auth stores or route guards, demo routes and fixtures, and any dark theme or upstream default palette, preserving server-side Better Auth on local D1 ([DEC-004](../../DECISIONS.md)), the canonical light A1a token palette ([DEC-009](../../DECISIONS.md)), the five-tab mobile PWA shell with 44px touch targets, and the independent editorial client landing page ([DEC-024](../../DECISIONS.md)). Functional Lucide icons only: Sparkles, Stars, lucide-sparkles, and magic-wand glyphs are strictly forbidden across all surfaces, including AI draft review queues.

| Role | Size / line height | Weight |
|---|---|---|
| Display / client hero | 32–40 / 40–48 | 650–700 |
| Internal page title | 24 / 32 | 600 |
| Section title | 18 / 24 | 600 |
| Row / card title | 14 / 20 desktop, 16 / 24 mobile | 500–600 |
| Body | 14 / 20 desktop, 16 / 24 mobile | 400 |
| Metadata | 12–13 / 16–20 | 400–500 |
| Metric | 28 / 36 | 600; tabular numbers |

Spacing: 4, 8, 12, 16, 20, 24, 32, 40, 48. Suggested controls: compact 32px, regular 36px, prominent 40px desktop; mobile primary and interactive targets 44px minimum design target. Desktop dense table rows 40–48px, mobile rows at least 52px with wrapping. Radius: 6 control, 8 card, 12 panel, full only for tags/avatars. Focus: 2px brand outline with 2px light offset against an approved adjacent surface, visible at all times needed; never remove outline without an equivalent. Use solid light backdrop around focus for colored buttons. Shadows limited to floating overlays, e.g. 0 8px 24px rgba(23,32,51,.10). Transition candidate 120–180ms; reduced motion removes nonessential motion. No essential information in hover.

| Component | Default / hover / active / disabled / feedback |
|---|---|
| Primary button | white on brand; hover brand hover; pressed brand pressed; disabled text-muted on muted; spinner plus label while pending |
| Secondary button | text on canvas with control boundary; hover surface; pressed muted; disabled as above |
| Destructive button | white on danger text; hover danger hover; pressed danger pressed; explicit confirmation by domain; never automatic retry |
| Input/select | text on canvas, placeholder text-muted, control boundary; focus ring; invalid danger text and explanatory message; disabled muted surface |
| Navigation row | text-secondary on canvas; hover surface; selected brand on soft indigo plus selected marker and accessible current state |
| Badge | matched foreground/soft pair; semantic icon and label; category and status visibly distinct |
| Drawer/dialog | solid canvas, labeled title, focus trap only for modal overlay, Escape/Back, save/failed/conflict and focus return |
| Metric/chart | explicit scope, period, source, freshness; readable labels and equivalent data table; no decorative placeholder metrics |

| Shell mode | Layout dimensions / behavior |
|---|---|
| Wide desktop (1440+) | 256px sidebar collapsible to a 48px icon rail (state kept per browser), 64px header, 24–32px main gutter; optional 360–420px detail when remaining content is readable |
| Compact desktop (1024–1439) | 256px sidebar or 48px icon rail (same per-browser state), 64px header, 20–24px gutter; contextual detail as overlay if needed |
| Tablet (768–1023) | 48px icon rail with tooltip and accessible-name labels, 64px header, 16–20px gutter; detail overlay/full page; portrait/landscape adapted by available width |
| Mobile (<768) | 64px contextual header, 16px gutter (12px at narrow widths if needed), five-tab bottom bar with ≥ 44×44px targets plus safe-area inset; full-page detail or sheet; keyboard open must not hide composer/action |
| Client landing | no internal shell; independent header, generous editorial spacing, status and publication time early; wide/narrow layouts follow spec 05 |

Shell geometry follows the `volum-default.json` contract in `design/admin-contract.json` adopted by [DEC-029](../../DECISIONS.md) (reconciled in `TASK-038`; the earlier 240/216px sidebar, 64px rail and 56px header values are superseded). These dimensions are not fixed widths on narrow or zoomed screens: use min/max and wrap; when space is insufficient collapse or stack. Desktop and tablet navigation offer workspace, My Work, Inbox, Projects, Updates, Calendar, Teams, Operations, Resources, Reports, Integrations, Settings according to grants and enabled modules. The mobile five destinations stay stable: Home, Work, Projects, Inbox, More; More groups authorized secondary destinations. Selected state, badge count, keyboard focus, collapsed rail accessible name, overlay dismissal and neutral denied route are explicitly reviewed. A parent group is not a permission grant. Scope and role remain unchanged on resize; show current workspace/team/filter in accessible text. Do not hide an urgent action by switching viewport; show count and a route to the same records.

### Approved UI locale and owner review

English UI (`en`) is the owner-approved initial locale; keep all UI labels/messages in a translation map and plan Indonesian (`id-ID`) as a supported locale, not mixed copy. Use locale-aware Intl formatting; accepted single organization timezone Asia/Jakarta (WIB, [DEC-013](../../DECISIONS.md)), IDR for synthetic finance examples, preserve date-only deadlines and currency semantics independently of locale. The owner accepted locale, accent and shell under DEC-009 on 2026-12-15. See [A1a review handoff](../../design/refs/a1a-review.md). Static contrast checks cover solid-color token pairs only; workflow completion authority stays in `STATUS.md` and `.delivery/`, and rendered screens, focus geometry, and component behavior remain unverified until real React and Vite shell verification in TASK-019 and Batch 01 ([DEC-018](../../DECISIONS.md), retiring standalone static HTML prototypes).

## Dashboard hierarchy

Owner: header → needs attention / decisions → 3–4 metrics → project portfolio → team updates → optional finance summary when the Finance module is enabled and authorized (omitted during Wave 1 per [DEC-018](../../DECISIONS.md)). Member: today's focus → tasks → blockers → recent projects → check-in. Team lead: workload and handovers, priorities, project health. Avoid identical dashboards for every persona.

Default summaries show a few actionable priorities and short updates with a visible total/expand action; never hide extra urgent items without a count. Every card explains value, period, scope, freshness and drill-down. Health, task priority and completion use distinct labels. A donut or percentage cannot replace the reason a project needs attention. Module configuration must preserve a stable default layout rather than introducing an unrestricted dashboard builder.

| Data state | Presentation contract |
|---|---|
| Loading | Neutral skeleton/pending state, no fabricated metrics |
| No records / no filter matches | Different message and relevant create/reset-filter action |
| Unknown | Explain missing basis or unconfigured metric; do not display 0% or zero money |
| Stale | Last successful computation/publication time, stale label and refresh/recovery action |
| Partial failure | Preserve successful sections and label the failed portion; totals cannot imply completeness |
| Offline / save failed / conflict | Keep permissible unsaved draft, explain outcome and recovery; never silently overwrite newer data |
| No access / access removed | Neutral denial, safe navigation and cleared private content; no leaked record names |
| Archived | Read-only status and authorized restoration path; do not disguise it as a deleted/error record |

Source copy uses consistent English technical terms; localization is explicit, not a mixture of two labels for the same state. Display full dates where ambiguity matters, timezone for timed commitments and currency for money. Client-facing copy translates internal terms into deliverable-oriented language without changing their meaning.

## Visual QA

At minimum test 360/390/430, 768/1024, 1280/1440/1920 widths, portrait/landscape tablet, text resizing at 200%, keyboard navigation, long text, empty and large lists, loading/error/offline, reduced motion, contrast and no page overflow. Also check reflow at 320 CSS pixels (for example 1280px at 400% zoom), with documented exceptions only for genuinely two-dimensional content and an accessible alternative where specified ([WCAG reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)). Sticky headers, bottom bars and sheets must not hide focused controls ([focus visibility guidance](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html)). Use real devices where available; record browser/viewport/fixture and untested conditions. Every screen review compares against tokens and benchmark goals, not arbitrary screenshot similarity.
