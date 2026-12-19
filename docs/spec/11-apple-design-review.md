# 11 — Apple-Inspired Web Design & Agent Review

[Back to index](../PRD.md)

## Role

Use Apple Human Interface Guidelines (HIG) as a design-craft and accessibility lens, with the existing product benchmarks unchanged. DotTeam is a browser-based team workspace, not a native iOS/macOS app; adopt useful foundations and adapt platform patterns, never impose native chrome on every screen. Use the independent [Apple Design Skill](https://github.com/dickwu/apple-design-skill) as an optional agent reviewer/build reference. Reviewed README, SKILL.md, NOTICE.md, references/web-build.md and references/tokens.md at upstream commit [244c4464ceac61de5aedbf5e406fe4734bade999](https://github.com/dickwu/apple-design-skill/tree/244c4464ceac61de5aedbf5e406fe4734bade999). The repo provides review methodology and web examples, not a drop-in React component system or official Apple endorsement.

## Precedence and product signature

1. User-approved PRD, white-first scope, product usability and security.
2. Web accessibility and actual browser/device behavior.
3. DotTeam tokens and original components.
4. HIG-inspired review plus product benchmarks.

Preserve white backgrounds and the four consolidated primary internal workspace drivers per [DEC-019](../../DECISIONS.md) (`shadcn/ui` + `Attio`/`Twenty` data tables and peek drawers, `Linear` white-canvas project/milestone density, `Basecamp` contextual project communication, and `Apple HIG` craft and accessibility), the pure-white Editorial Milestone & Release Log benchmark (`Attio Changelog` + `Dub Changelog`) accepted for Client Project Journey (`#5`, `UI-09`) in [DEC-024](../../DECISIONS.md) (permanently replacing rejected `SharedStatus`), Batch 06 Cluster E benchmarks (including standalone multi-division `Process Street` linear workflow checklists independent of `FR-09` docs) in [DEC-023](../../DECISIONS.md) and [DEC-028](../../DECISIONS.md), the 2-tab pure-white Operational Finance (`#6`, `FR-11`, Batch 07) composition combining `Mercury Accounting` (`Cash Ledger` + `Attio`/`Twenty` peek drawer) and `Ramp Budget` (`Budget vs Actuals & Utilization`) accepted in [DEC-025](../../DECISIONS.md) (permanently replacing rejected `Stripe`), Batch 07 Assets, Digital Subscriptions & Procurement (`FR-12`) tabbed `Attio`/`Twenty` + `shadcn/ui` tables and Side Peek Drawer adopting `Snipe-IT` functional custody and renewals (rejecting Bootstrap chrome) in [DEC-026](../../DECISIONS.md), and Cluster F Integrations, AI Review & Activity Audit Log (`FR-07`, `FR-15`, `FR-16`) pairing shared tables and drawers with `Vercel Activity Log` chronological rows and `GitHub Status Checks` evidence badges (excluding floating AI chatbots) in [DEC-027](../../DECISIONS.md). All visual benchmark slots are resolved. Apple influence should show in layout rhythm, precise type, readable grouping, consistent controls, tactile feedback and purposeful transitions. No excessive blur, heavy gradients or rounded-card soup. One signature visual motif: a clean, compact project journey/progress strip reused across dashboard, project and client page with appropriate detail. Proposed radius and typography remain in design system; do not silently replace tokens with upstream values.

Desktop/tablet: macOS-inspired sidebar/toolbar and optional split detail, adapted to browser keyboard navigation. Mobile: iOS-inspired bottom tabs, grouped lists, accessible sheets, safe areas, visible back navigation; no fake device status bar. Client: editorial white landing page with real work visuals, no app navigation chrome. Respect system text scaling and reduced motion; light-only in initial scope is an explicit DotTeam override of upstream's light/dark recommendation. Glass-like effects optional only on navigation/control layer, never data content; test solid fallback and contrast. Use system font stack or licensed open fonts and Lucide, no Apple logos, SF font embedding or SF Symbols assets.

## Agent use and dependency policy

The upstream repository is third-party. Inspect skill text/scripts/dependencies and licensing before installing. Its MIT license does not cover Apple's reproduced guideline text (upstream NOTICE). Do not copy the HIG pages or font/icon assets into this public repository. Prefer official Apple HIG links and a pinned, reviewed agent-side reference; marketplace plugin omits reproduced HIG pages. Installation is optional and not performed by this documentation update. Upstream documents examples:

```bash
# Inspect available skill before installation; review pinned revision separately.
npx skills add dickwu/apple-design-skill --list
# Example install, only after review/approval:
npx skills add dickwu/apple-design-skill -a codex
```

Do not execute an unreviewed install or script automatically. Use per-agent supported installation and verify versions, or consult the upstream references read-only. Read only relevant references (accessibility, layout, typography, color, then navigation/actions/lists/forms as needed). Web-build track is HTML/CSS guidance; translate to React/shadcn components rather than importing a second design system. Never invent HIG citations; cite actual page/heading or identify recommendation as judgment. Official reference: [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/).

## Per-screen review protocol

Before building: identify persona, screen job, priority content, device constraints, benchmark, signature pattern, component states and tokens. Build narrow and wide intentionally; test tablet and long text. Review accessibility, web navigation conventions, visual craft, interaction feedback and concise copy. Use numeric contrast checks rather than screenshot estimates. Project target 4.5:1 for normal text, 3:1 large text and non-text UI as applicable to WCAG AA; aim 4.5:1 for all text where feasible, and 44px mobile hit targets. Do not convey status only by color. Test screen-reader labels, focus order, keyboard alternatives for drag/drop, zoom, safe areas and reduced motion. Record actual screenshot/DOM evidence for each finding. Critique generic patterns before approval.

The 44px mobile target is a DotTeam choice; WCAG 2.2 AA Target Size (Minimum) uses 24 CSS pixels with specified exceptions. Do not call every 32px desktop control an AA failure merely because it differs from a native Apple guideline. Conversely, testing at 360px and 200% zoom alone does not establish reflow conformance: include 320 CSS-pixel reflow/400% equivalent and the documented two-dimensional exceptions. Sticky navigation and sheets must preserve focused controls; test mouse, keyboard and touch without relying on hover-only controls. The token calculations in [03 Design system](03-design-system.md) are arithmetic checks, not a rendered accessibility audit.

Report format: severity Critical/High/Medium/Low, screen and viewport, observed issue, evidence/source heading, recommended fix, verification result. Critical includes accessibility or inability to complete core task; resolve before release. No claim of Apple certification or completed accessibility testing from a mockup. Review each design batch before implementation and again after real interaction. Use this agent instruction:

```text
Read docs/PRD.md and the linked design, screen and client specs.
Use the approved Apple-inspired review lens plus the DotTeam benchmark matrix.
Preserve the white-first brand, project communication hierarchy and responsive web scope.
Evaluate only the current small batch; load relevant guideline references.
Build with existing shared React components and tokens, not a second UI system.
Report evidence-based findings and verify accessibility, desktop/tablet/mobile and states.
```

## Evidence and reference discipline

| Kind | How to use it |
|---|---|
| User requirement | Treat white-first, multi-team, two responsive experiences, no-login client view and concise summaries as product constraints |
| Official guideline | Cite the exact available heading; distinguish native Apple guidance from web accessibility criteria |
| Third-party skill advice | Identify it as an independent method; do not let its default theme, tooling or script override the product contract |
| DotTeam design judgment | Label proposed tokens, motion, density and signature pattern as local decisions to evaluate |
| Measured evidence | Record viewport, browser, actual foreground/background, interaction and result; leave untested states unverified |

Official references consulted for this review (2026-12-15): [Apple HIG Color, including inclusive color](https://developer.apple.com/design/human-interface-guidelines/color), [WCAG Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html), [Focus Not Obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html), and [Target Size (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html). These references support targeted design checks; they do not constitute a complete WCAG audit. No new skill was installed and no runtime screen was tested by this documentation review.
