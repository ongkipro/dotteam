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
| text | #172033 |
| text-secondary | #475569 |
| text-muted | #64748B |
| brand | #4F46E5 |
| brand decorative | #6366F1 |
| blue | #2563EB |
| violet | #7C3AED |
| teal | #0D9488 |
| success text | #15803D |
| warning text | #B45309 |
| danger text | #B91C1C |
| info text | #1D4ED8 |
| soft indigo / blue / violet | #EEF2FF / #EFF6FF / #F5F3FF |
| soft green / amber / red | #ECFDF5 / #FFFBEB / #FEF2F2 |
| soft pink / teal / cyan | #FDF2F8 / #F0FDFA / #ECFEFF |

Brand indigo remains a proposal. Test contrast for every foreground/surface pair (including hover/disabled and custom client colors); do not use light accent colors for small text on white without verification. Status never color-only: icon + label. Separate category color from health/priority meaning.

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

White-heavy composition (rough guide 70% white, 20% neutral structure, 10% accents); no strict quota. More color for charts, workflow and selected project cards where useful. One primary action per screen. Use meaningful illustrations only in empty states or actual deliverable previews.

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

## Two responsive layouts

| Width (proposed starting point) | Layout |
|---|---|
| >=1440px | Expanded sidebar, main workspace, optional detail panel |
| 1024–1439px | Compact desktop, collapsible sidebar, drawer overlay |
| 768–1023px | Tablet adaptive rail, touch controls, split views only when space allows |
| <768px | Dedicated mobile app shell, bottom nav, stacked summaries, full-screen detail |

Use component/container constraints, not device detection alone. Desktop/tablet support pointer and keyboard; tablets also touch. Mobile is purpose-designed, not shrunk desktop: Home, Work, Projects, Inbox, More bottom nav; sticky contextual actions; touch targets target 44px; safe-area insets; compact list default; vertical workflow; no required horizontal page scrolling. Tables adapt to list/summary cards; full table is opt-in. PWA manifest and installability where supported; don't claim full offline write support. Keep draft locally only when safe; indicate offline/stale and reconcile server version on reconnect. Private cache must not outlive access.

## Dashboard hierarchy

Owner: header → needs attention / decisions → 3–4 metrics → project portfolio → team updates → optional finance summary if authorized. Member: today's focus → tasks → blockers → recent projects → check-in. Team lead: workload and handovers, priorities, project health. Avoid identical dashboards for every persona.

## Visual QA

At minimum test 360/390/430, 768/1024, 1280/1440/1920 widths, portrait/landscape tablet, browser zoom 200%, keyboard navigation, long text, empty and large lists, loading/error/offline, reduced motion, contrast and no overflow. Real devices where available. Every screen review compares against tokens and benchmark goals, not arbitrary screenshot similarity.
