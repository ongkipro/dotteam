# A1a — Design Foundation Review

[Canonical design system](../../docs/spec/03-design-system.md) · [Reference library](README.md) · [Visual quality](visual-quality.md) · [Task queue](../../TASKS.md) · [Decision register](../../DECISIONS.md)

Baseline: design/preflight 50614275f060f3cd444cdc118657a60ab3c0b9d1. Research candidate for TASK-010; not an executed delivery run.

## Proposed owner decisions

| Item | Recommended candidate | Why |
|---|---|---|
| Primary brand | Indigo #4F46E5 with controlled semantic/module colors | Existing candidate direction; high contrast with white; cohesive across modules |
| Locale | English UI initially, Indonesian localization-ready | Matches current specs and examples; avoids mixed state labels |
| Typography | System font stack, 14px desktop / 16px mobile body | Native platform rendering without font dependency |
| Shell | White desktop/sidebar, tablet rail, mobile five tabs | Same records, distinct responsive ergonomics |
| Client | Separate editorial white layout | No internal navigation; approved publication only |

The owner confirmed white-first and mobile/client direction previously; exact accent, locale and shell remain pending explicit acceptance. All colors and sizes in spec 03 are proposals until DEC-009 records acceptance.

## Evidence and boundary

The canonical matrix enumerates 84 opaque sRGB contrast pairs. Source arithmetic was computed for each and compared with the applicable threshold; use the committed Python checker to repeat the check against the canonical spec. The exact Python checker (Git blob b35f89dfd7c7470ec8fbc07931d30ef17ba32c9a) was executed locally against a reconstructed Markdown fixture containing all 33 color rows and 84 contrast rows read back from the candidate tree. It passed all 84 pairs; the lowest normal-text ratio is 4.75:1 and the lowest non-text threshold pair is 3.06:1. Negative tests correctly rejected a missing pair, a failing color, and a stale displayed ratio. This is a scoped fixture test, not a full repository checkout or delivery-ledger run. Browser rendering, keyboard, actual focus visibility, contrast of composited layers, screen review and locale fit are unverified. No ledger, independent review, TASK-010 completion, A1b prototype or deployment is claimed. No change to PRD, TASKS, STATUS, DECISIONS or source application code.

## Next review

Owner selects accent, locale and shell. Record acceptance in DEC-009 through the existing delivery workflow, run contrast-check and complete TASK-010 evidence; then proceed to TASK-011 static original UI-01/02 wide/narrow prototypes. Review owner and member across widths with the same authorized fixtures and failure states; use the existing required ui-audit and screenshot gates. Do not skip these gates or generate later screens in this batch.
