# A1a — Design Foundation Review

[Canonical design system](../../docs/spec/03-design-system.md) · [Reference library](README.md) · [Visual quality](visual-quality.md) · [Task queue](../../TASKS.md) · [Decision register](../../DECISIONS.md)

Baseline: design/preflight 50614275f060f3cd444cdc118657a60ab3c0b9d1. Research candidate for TASK-010; not an executed delivery run.

## Owner decisions — accepted 2026-12-15

| Item | Accepted direction / review baseline | Why |
|---|---|---|
| Primary brand | Indigo #4F46E5 with controlled semantic/module colors | Existing candidate direction; high contrast with white; cohesive across modules |
| Locale | English UI initially, Indonesian localization-ready | Matches current specs and examples; avoids mixed state labels |
| Typography | System font stack, 14px desktop / 16px mobile body | Native platform rendering without font dependency |
| Shell | White desktop/sidebar, tablet rail, mobile five tabs | Same records, distinct responsive ergonomics |
| Client | Separate editorial white layout | No internal navigation; approved publication only |

Owner explicitly approved primary brand indigo, UI language en and the proposed responsive shell on 2026-12-15. Recorded in DEC-009; no palette change. The typography and sizing values are the A1a review baseline, subject to rendered review; no approval of a final logo or individual screens is implied.

## Evidence and boundary

The canonical matrix enumerates 84 opaque sRGB contrast pairs. Source arithmetic was computed for each and compared with the applicable threshold; use the committed Python checker to repeat the check against the canonical spec. The exact Python checker (Git blob b35f89dfd7c7470ec8fbc07931d30ef17ba32c9a) was executed locally against a reconstructed Markdown fixture containing all 33 color rows and 84 contrast rows read back from the candidate tree. It passed all 84 pairs; the lowest normal-text ratio is 4.75:1 and the lowest non-text threshold pair is 3.06:1. Negative tests correctly rejected a missing pair, a failing color, and a stale displayed ratio. This is a scoped fixture test, not a full repository checkout or delivery-ledger run. Browser rendering, keyboard, actual focus visibility, contrast of composited layers, screen review and locale fit are unverified. No ledger, independent review, TASK-010 completion, A1b prototype or deployment is claimed. This follow-up changes DEC-009 and associated design references only; PRD, TASKS, STATUS, source application code and ledger remain unchanged.

## Follow-up verification and gate status — 2026-12-15

- Read the current canonical 33 color rows and 84 contrast pairs from commit e3fc1fc. Recomputed all values: 84/84 pass; minimum normal text 4.7493:1; minimum non-text pair 3.0601:1. No color values, thresholds, or displayed ratios changed.
- Executed the exact Python checker locally (git hash-object matched b35f89dfd7c7470ec8fbc07931d30ef17ba32c9a) against a reconstructed fixture of the 33/84 canonical rows. Exit 0. Negative cases missing pair, failing color, and stale displayed ratio each exited 1. This is a scoped check, not a checkout-bound delivery run.
- Formal task execution remains blocked: STATUS is PLANNED, no active delivery run, the owner-specific checkout/global policy and delivery-ledger, ui-audit, resume-brief, heavy-run and independent reviewer are not available in this connector environment. Direct raw GitHub download failed DNS resolution. No status or ledger edit and no fabricated review/verification result. The decision is accepted; TASK-010 content requirements are prepared, but formal gate remains pending.

## Next review

In the owner's dotfiles environment, reconcile the design branch into the approved worktree path, confirm queue acceptance and READY, run the required TASK-010 ledger check and boundary workflow, then finish only if its gates pass. TASK-011 depends on TASK-010 and is R3: produce UI-01/02 HTML candidates only in the authorized task run, capture required 320/390/768/1024/1440px screenshots, run ui-audit, record independent review and owner findings. Separate local design exploration is allowed by spec 04, but is not task execution or integration evidence. Do not skip gates.
