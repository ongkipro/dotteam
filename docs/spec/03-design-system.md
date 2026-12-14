# 03 — Design System & Responsive Experience

[Back to index](../PRD.md)

## Visual direction (confirmed)

White-first, clean, visually engaging, modern and professional. Complex information behind a simple interface. Color is encouraged when it supports navigation, status, progress, team identity and data visualization. Do not make the entire product dark, monotonous, or a generic admin template. Light theme only initially. Client pages are editorial and premium. Use one component system and token source across desktop/tablet, mobile and client page; allow controlled client brand overrides.

Apple-inspired web craft is the cross-cutting design layer: clarity, purposeful hierarchy, approachable controls, consistent rhythm, polished feedback and adaptation. Apply [11 Apple-inspired design review](11-apple-design-review.md). Native Apple platform conventions are inspiration only, not mandatory web rules; user-confirmed white-first scope takes precedence over the third-party skill's dual-theme default.

Benchmark composition: Linear layout/interaction, Monday and ClickUp color/progress/widgets, Trello cards, Notion content hierarchy, Attio data table/drawer, Basecamp human communication, Stripe finance/charts, Vercel status and n8n workflow canvas. Use references to guide original design, not pixel-copying.

## Proposed tokens (validate contrast)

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
| brand decorative | #6366F1 |
| blue | #2563EB |
| violet | #7C3AED |
| teal | #0D9488 |
| teal text | #0F766E |
| success text | #15803D |
| warning text | #B45309 |
| danger text | #B91C1C |
| info text | #1D4ED8 |
| soft indigo / blue / violet | #EEF2FF / #EFF6FF / #F5F3FF |
| soft green / amber / red | #ECFDF5 / #FFFBEB / #FEF2F2 |
| soft pink / teal / cyan | #FDF2F8 / #F0FDFA / #ECFEFF |

Brand indigo remains a proposal. Test contrast for every foreground/surface pair (including hover/disabled and custom client colors); do not use light accent colors for small text on white without verification. Status never color-only: icon + label. Separate category color from health/priority meaning.

The light `border` token is a decorative divider, not the sole visual boundary of an input or focus indicator. Use the stronger control boundary or another verified treatment where identification depends on contrast. Teal accent is suitable for decoration; use `teal text` for small text on its approved soft surface. Static sRGB contrast calculation on 2026-12-15 gives the following checks; these do not certify rendered screens, opacity, gradients or custom branding:

| Foreground / background | Ratio | Intended use |
|---|---|---|
| #596A82 / #F1F5F9 | 5.03:1 | Muted body text on muted surface; replaces the former #64748B pair at 4.34:1 |
| #4F46E5 / #FFFFFF | 6.29:1 | Brand text on white or white text on solid primary button |
| #0F766E / #F0FDFA | 5.25:1 | Teal tag text; #0D9488 on white is 3.74:1 and is not the normal-text token |
| #7C8CA3 / #FFFFFF | 3.42:1 | Required control boundary; #E2E8F0 on white is decorative at 1.23:1 |

Use [WCAG contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) for text and [non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html) where applicable. Recalculate the actual rendered foreground/background and focus states during implementation.

| Module | Accent (icon/tag; not full page) |
|---|---|
| Overview / Reports | Indigo |
| My Work | Blue |
| Projects / AI | Violet |
| Communication | Cyan |
| Teams | Teal |
| Workflow | Orange |
| Finance | Green |
| Assets | Amber |
| Knowledge / Settings | Slate |
| Clients | Pink |

Keep white canvas dominant, neutral grouping subtle and accents purposeful. More color is appropriate for charts, workflow and selected project cards where it communicates meaning. Use one dominant primary action per screen, with secondary actions visible at lower emphasis. Use meaningful illustrations only in empty states or actual deliverable previews.

## Components and layout

- Prefer system font stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`); optionally properly licensed/self-hosted Inter or Geist after review. Do not embed Apple system font files. Desktop body 14px (dense metadata 12–13px), mobile body 16–17px; titles 20–28px, metrics 24–32px; use rem, comfortable line height and tabular numbers. These are DotTeam web tokens, not official Apple measurements.
- 4/8px spacing grid; proposed radius 6px controls, 8px cards, 12px larger panels. Thin neutral borders, subtle shadows for overlays only.
- shadcn/ui + Tailwind + Lucide proposed; shared tokens, accessible primitives, no default component look without design review.
- App shell: compact collapsible sidebar, breadcrumb, contextual header, command palette, role-scoped navigation, notification inbox, user/workspace menu.
- Tables: sticky header when helpful, sortable columns, filters, saved views, column control, pagination; dense but legible. Open record in drawer; deep links support full detail page.
- Kanban: white task cards, muted column header, status dot, priority icon, PIC/avatar, deadline, drag/drop with keyboard and touch alternative.
- Summary cards: short label, value, context, source period, drill-down. No decorative graphs; use line for time series, bar for comparisons, table for exact data.
- Communication: author/avatar, team, timestamp, threaded replies, mentions, linked evidence, pinned decision, composer; chronological feed with unread marker.
- Optional translucency only on isolated navigation or control surfaces after contrast/performance review; solid white content, opaque fallback and reduced-motion support. No glass on tables, task cards or finance content. Use original Lucide icons, not copied SF Symbols.
- Feedback: toast for successful write, inline error + recovery, skeleton loading, empty/no-access/offline/stale/partial-error states; preserve drafts.

### Interaction contract

Use visible labels, helper/error text and explicit saved/saving/failed states. A toast is not the only evidence of a save. Undo applies only to reversible actions; destructive, financial and publication actions follow their domain rules. Optimistic changes must roll back visibly when rejected. Keyboard focus returns to the invoking control after a drawer/dialog closes; Escape and browser Back have predictable behavior, and unsaved edits have explicit recovery. Avoid nested modal stacks and hover-only actions.

Deep links open a usable full detail view when no list context exists. Returning to a list restores authorized filters, sort, scroll position and selection where feasible. Table column/group preferences belong to the user; shared views do not override another user's permission. Long titles may truncate in lists only when the full text is accessible by keyboard/touch or detail; critical status, amounts and error text must remain readable.

Transitions are short and non-blocking; reduced motion removes nonessential movement. Announce async save/error/status changes accessibly without repeatedly interrupting reading. Focus, pressed, selected, disabled, loading and validation states are part of every interactive component specification. Disabled controls need a discoverable reason when the action exists but a condition is unmet; confidential actions the user cannot know about are omitted.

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

## Dashboard hierarchy

Owner: header → needs attention / decisions → 3–4 metrics → project portfolio → team updates → optional finance summary if authorized. Member: today's focus → tasks → blockers → recent projects → check-in. Team lead: workload and handovers, priorities, project health. Avoid identical dashboards for every persona.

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

