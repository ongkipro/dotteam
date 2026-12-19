# A1a — Design Foundation Review

[Canonical design system](../../docs/spec/03-design-system.md) · [Reference library](README.md) · [Visual quality](visual-quality.md) · [Task queue](../../TASKS.md) · [Decision register](../../DECISIONS.md)

Baseline: main `4aa794a` with owner-approved A1a inputs reconciled from `origin/design/preflight` (`dc017a0`), executed locally in worktree `task-010` on 2026-12-16 for TASK-010.

## Owner decisions — accepted 2026-12-15

| Item | Accepted direction / review baseline | Why |
|---|---|---|
| Primary brand | Indigo #4F46E5 with controlled semantic/module colors | Existing candidate direction; high contrast with white; cohesive across modules |
| Locale | English UI initially, Indonesian localization-ready | Matches current specs and examples; avoids mixed state labels |
| Typography | System font stack, 14px desktop / 16px mobile body | Native platform rendering without font dependency |
| Shell | White desktop/sidebar, tablet rail, mobile five tabs | Same records, distinct responsive ergonomics |
| Client | Separate editorial white layout | No internal navigation; approved publication only |

Owner explicitly approved primary brand indigo, UI language en and the proposed responsive shell on 2026-12-15. Recorded in DEC-009 against the 33-color A1a baseline (`origin/design/preflight` `dc017a0`, expanding the earlier 27-color draft on `main` `4aa794a` with explicit interactive and text-contrast tokens). The typography and sizing values are the A1a review baseline, subject to rendered review; no approval of a final logo or individual screens is implied.

## Evidence and boundary

The canonical matrix in [03-design-system.md](../../docs/spec/03-design-system.md) enumerates 33 opaque sRGB tokens and 84 explicit solid-color contrast pairs. `python3 design/refs/contrast-check.py` runs directly against the canonical spec in this checkout and verifies all 84 pairs (minimum normal-text ratio 4.75:1 against 4.5:1 target; minimum non-text control/focus ratio 3.06:1 against 3.0:1 target) and exits non-zero on missing pairs, below-threshold values, or stale displayed ratios. Candidate wireframe SVGs from `origin/design/preflight` were intentionally omitted per owner decision and `development-kit` §3; rendered visual evidence starts with browser-inspected references (`ui-audit teardown`) and static HTML prototypes (`ui-audit check` + Playwright captures) in TASK-011.

This TASK-010 run stays strictly within its declared `Allowed Paths` (`DECISIONS.md`, `docs/spec/03-design-system.md`, `design/refs/**`). Browser rendering, keyboard navigation, actual focus geometry, contrast of composited layers, locale text expansion, and UI-01/UI-02 screen approval remain UNVERIFIED until TASK-011 and implementation. No application code, component library, or deployment is claimed.

## Local verification and gate status — 2026-12-16

- Executed `python3 design/refs/contrast-check.py` directly against canonical `docs/spec/03-design-system.md` inside worktree `task-010`: all 33 opaque sRGB tokens, 84 solid-color contrast pairs, 10 module accent pairs, and 9 rendered Markdown AST tables pass (exit 0); `python3 design/refs/contrast-check.py --self-test` verifies rejection of all 34 negative regression cases (indented/unpiped/detached rows, extra/lowercase/bold/blockquoted/glued/short-separator contrast tables, raw/italic/HTML-tagged/quoted-attribute hex and CSS color literals inside or outside A1a, multi-line or formatted/colon-syntax/spaceless-slash unapproved Component pairs and hover/placeholder states, missing/extra/renamed/unapproved/annotated module accents, missing/malformed decorative tokens, missing pairs, and stale ratios).
- Executed `python3 scripts/check-md-links.py` across the repository: 0 broken relative Markdown links after removing wireframe SVG embeds (exit 0).
- Added explicit anti-overtheming and semantic-color guardrails to `docs/spec/03-design-system.md` and `design/refs/visual-quality.md` (stable brand wordmark, no full-width tinted module banners, summary-only KPI strips, neutral/signed right-aligned outflows, explicit risk reasons).
- Deferred the `docs/spec/04-screen-inventory.md` Mermaid publication/link-lifecycle refinements staged on `origin/design/preflight` (`dc017a0`) out of TASK-010 (subsequently reconciled onto `main` in TASK-016, commit `85b69c4`).
- Workflow completion authority stays in `STATUS.md` and `.delivery/`: TASK-010 closes only after independent R3 review approval and a successful `delivery-ledger finish`.

## Next review

Proceed to TASK-011 (R3, depending on TASK-010): run targeted browser `ui-audit teardown` on the primary A1 references (Linear, Attio, monday), apply any A1b screen-contract refinements to `docs/spec/04-screen-inventory.md` (flow diagrams reconciled in TASK-016), produce original static HTML candidates under `design/refs/a1/` using only TASK-010 tokens and synthetic edge-case fixtures, capture rendered screenshots at 320/390/768/1024/1440 px, pass `ui-audit check --surface admin`, and record independent review and owner findings in `docs/evidence/`. Do not skip gates.

**2026-12-19 update ([DEC-018](../../DECISIONS.md)):** The owner retired standalone static HTML review prototypes (`TASK-011` skipped/archived without merging). Rendered UI verification (`AC-17`, `ui-validation`) now executes directly against real responsive React/Vite application shells in `apps/web/` starting with `TASK-019` (placeholder shell) and Batch 01 (`UI-01`/`UI-02`), using the accepted `DEC-009` A1a token baseline and the four primary internal benchmarks consolidated in [DEC-019](../../DECISIONS.md).
