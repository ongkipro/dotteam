# Batch 04 evidence summary — Client Project Journey

Date: 2026-12-26 (WIB) · Scope: `TASK-096`–`TASK-108`, `REPAIR-B04-SNAPSHOT`, and `REPAIR-B04-VISUAL` · Gate: `TASK-109`
· Local only ([`DEC-030`](../../../DECISIONS.md)) · Final Batch 04 code commit: `a57d933` (`TASK-109` adds this summary,
refreshed exit-scenario PNGs, and `docs/spec/12` closure on top)

Sources: `.delivery/runs/*.jsonl` (read only), `BUILD-LOG.md`, `git log`, the gate checks below,
[`client-journey-envelope.md`](client-journey-envelope.md), and the cross-family visual verdicts below. Batch 04
implementers were Claude worker children and `claude-cli` (`REPAIR-B04-VISUAL`). R3 diff reviews ran on fresh
`antigravity/gemini-4-neon` (`high`) contexts; Batch 04 visual acceptance ran on fresh `AGY gemini-4-neon-high`
(`ai-ask review claude --png-manifest`). No ChatGPT/OpenAI model was used.

## Tasks

| Task | Requirement | Commit | Ledger run | Risk | Review | Result |
|---|---|---|---|---|---|---|
| `TASK-096` domain schema v4, migration `0007`, contracts | `AC-07` | `833de47` | `RUN-20261223T213910Z-8640a782` | R3 | Neon `APPROVE_WITH_EDITS` (applied) | `PASS` |
| `TASK-097` mutation guard v4, share-link tokens, `/p/*` plumbing | `AC-08` | `c86bb17` | `RUN-20261224T044842Z-7ad0fa74` | R3 | Neon `APPROVE_WITH_EDITS` (applied) | `PASS` |
| `TASK-098` public journey renderer, print CSS, public UI gate | `UI-09` | `be6c1b7` | `RUN-20261224T050801Z-6ba7ccbc` | R2 | not required (R2) | `PASS` |
| `TASK-099` project `Client` tab, dialog close target, coordination dedupes | `UI-10` | `cad26d0` | `RUN-20261224T052311Z-ca645daa` | R2 | not required (R2) | `PASS` |
| `TASK-102` public `/p/:token` page and media routes | `AC-08` | `db83cea` | `RUN-20261224T071731Z-c9d5efae` | R3 | Neon `APPROVE_WITH_EDITS` → delta `APPROVE` | `PASS` |
| `TASK-101` share links, archive with `Final Handover`, cadence | `AC-09` | `f85e784` | `RUN-20261224T074037Z-fe80bded` | R3 | Neon `APPROVE_WITH_EDITS` → delta `APPROVE` | `PASS` |
| `TASK-100` client draft, exact preview, publish, withdrawal, approvals | `AC-07` | `4866753` | `RUN-20261224T080854Z-18df8ce2` | R3 | Neon `APPROVE_WITH_EDITS` → delta `APPROVE` | `PASS` |
| `TASK-104` client sharing screens, archived directory filter | `UI-10` | `de9cb02` | `RUN-20261224T131448Z-a8a97f72` | R3 | Neon `APPROVE_WITH_EDITS` → delta `APPROVE` | `PASS` |
| `TASK-103` publication editor, sandboxed preview, history, withdrawals | `UI-10` | `7868a0e` | `RUN-20261224T151106Z-962f7896` | R2 | not required (R2) | `PASS` |
| `TASK-105` public page browser checks and narrow layout fixes | `UI-09` | `83b6d07` | `RUN-20261224T161535Z-01d09b72` | R2 | not required (R2) | `PASS` |
| `TASK-106` client leakage, isolation and lifecycle negative suite | `AC-08` | `c7f36c6` | `RUN-20261224T201137Z-95ee67ab` | R2 | not required (R2) | `PASS` |
| `TASK-107` synthetic client-journey dev seed | `FR-06` | `c7d1919` | `RUN-20261224T221202Z-b7a42888` | R3 | Neon `APPROVE_WITH_EDITS` ×2 (applied) | `PASS` |
| `TASK-108` local speed envelope (10 readers + mobile profile) | `FR-06` | `991247c` | `RUN-20261224T231501Z-9aeff93d` | R2 | not required (R2) | `PASS` |
| `REPAIR-B04-SNAPSHOT` preview-frame image rewrite and live checkbox state | `AC-17` | `927d37d` | `RUN-20261225T015233Z-fcc1893d` | R2 | not required (R2) | `PASS` |
| `REPAIR-B04-VISUAL` address-lost disambiguation/submit, preview status honesty, editor focus race, capture framing | `AC-17` | `a57d933` | `RUN-20261226T111658Z-a4a59365` | R2 | not required (R2) | `PASS` |
| `TASK-109` Batch 04 gate and evidence (this document) | `AC-17` | this commit | `RUN-20261226T114240Z-ec83bb35` (attempt 1 `RUN-20261224T235404Z-1b2f3ce6` `FAIL`; attempt 2 `RUN-20261225T022226Z-ebc685e5` `BLOCKED`) | R2 | not required (R2); visual verdict below | `PASS` |

Governance, follow-up doc and wave-gate commits in range: `6731588`, `1974a42`, `cc64806`, `ce1ae8f`, `2c1bd4d`,
`a464da0`, `de035ab`, `71c8b33`, `da1d57f`, `a98a5fc`, `071e6a9`, `50b5518`, `b377363`, `243b6f1`, `49e7e94`, `e77a89a`,
and `27e17fc`. `TASK-109` attempt 1 failed on 17 static snapshot-helper defects (`REPAIR-B04-SNAPSHOT`); attempt 2 was
interrupted by a host reboot at `341/814` snapshots after `326/326` Playwright tests passed (`e77a89a` checkpoint); the
full `196`-PNG audit on `e77a89a` (`neon-01`) found 2 product defects, 1 intermittent focus race and 3 capture framing
artifacts (`REPAIR-B04-VISUAL`), all fixed in `a57d933`.

## Exit scenario (`client-journey-loop`)

[`client-journey-loop-exit.spec.ts`](../../../apps/web/tests/e2e/client-journey-loop-exit.spec.ts) runs against real
records created through the Worker API (`client-journey-loop-fixture.ts` isolates personas and checks leaked text).

| Test | Observable outcome |
|---|---|
| 1 | Director drafts, previews (`Not published yet`, `Preview of Version 1`) and publishes `v1` at `50%`; client page matches preview content with `Current` and `Published` metadata |
| 2 | Anonymous browser opens `/p/:token` at `360`, `390`, `1366`, and `1536 px` with zero internal chrome, internal URLs, or horizontal scroll |
| 3 | Source change between preview and publish returns `409 sources_changed` and preserves `v1`; fresh preview publishes `v2` |
| 4 | `requiresOwnerApproval`: Director sees no publish control and receives `403`; `owner` publishes |
| 5 | Retainer project displays Period KPI table with `Unknown` actuals and zero `0–100%` progress bar |
| 6 | Withdrawn deliverable disappears along with its media; withdrawn `v2` returns the single neutral `404` without falling back to `v1` |
| 7 | Revoked link denies the next page and media request while another link on the project keeps serving |
| 8 | Archive retains one `Final Handover` link for `30` days pinned to its version; unarchive reactivates nothing and a newer version never moves the pinned link |
| 9 | Zero private sentinel text appears in any public page/media response; zero saved snapshots contain a 43-character share token |
| 10 | Print emulation displays version, reporting period, and WIB generation time while hiding the `Print PDF` button |

## Speed envelope (`TASK-108`)

Full report and `EXPLAIN QUERY PLAN` output: [`client-journey-envelope.md`](client-journey-envelope.md) (measured on
`b377363`, local `workerd`, Batch 03 synthetic volume, 10 concurrent anonymous readers alone).

| Budget | Target | Measured | Result |
|---|---|---|---|
| Steady: read p95 (page + media, failures counted) | `<= 750 ms` | `80 ms` (`n=16,164`, `0` failed) | `PASS` |
| Burst: read p95 (page + media, failures counted) | `<= 750 ms` | `150 ms` (`n=6,000`, `0` failed) | `PASS` |
| Phone, cold: summary visible (`p75` of 10) | `<= 3,000 ms` | `304 ms` | `PASS` |
| Phone, warm: summary visible (`p75` of 10) | `<= 3,000 ms` | `269 ms` | `PASS` |
| Public statements without index use | `0` of `4` | `0` violations in `4` statements | `PASS` |

## Gate checks on the final commit (`a57d933`)

Exact results from `RUN-20261226T114240Z-ec83bb35`.

| Check | Command | Result |
|---|---|---|
| `client-journey-loop-e2e` | `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test client-journey-loop` | `10 passed` |
| `e2e-all` | `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright test` | `327 passed` |
| `ui-gate-all` | `heavy-run --lock dotteam-env -- node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate` | `814 snapshots, 29 groups, 0 FAIL` |
| `integration-all` | `heavy-run --lock dotteam-env -- pnpm test --project integration` | `PASS` (exit `0`) |
| `project-check` | `heavy-run --lock dotteam-env -- project-check --full .` | `VERIFIED (4/4 checks passed)` |
| `codemap-check` | `codemap --root . --check` | `PASS` (exit `0`) |
| `ci-local` | `TMPDIR=$HOME/.cache/ci-local-tmp ci-local` (not inside `heavy-run`) | `PASS a57d93381c3d3226249e5365f145eebc9695a59f` |
| `md-links` | `python3 -B scripts/check-md-links.py` | `PASS` (`0` broken) |
| `ledger-verify` | `delivery-ledger --repo . verify` | `VERIFIED` (exit `0`) |

## Screens and UI-gate snapshots

The `e2e-all` run writes HTML snapshots across `29` groups into the git-ignored `design/compare/ui-gate/`; `ui-gate-all`
checks every internal snapshot against `design/admin-contract.json` (`390/1366/1536 px`) and every `public-*` snapshot
under `--surface public` without the admin contract (`360/390/1366/1536 px`), plus the A1a light-canvas check on all
snapshots. The 25 exit-scenario PNGs are committed in [`screens/client-journey-loop/`](screens/client-journey-loop/);
all `196` fresh Batch 04 PNGs (`editor` `48`, `layout` `9`, `loop` `41`, `public` `21`, `render` `35`, `sharing` `42`)
were captured at `a57d933` into the git-ignored `design/compare/b04-combined-a57d933/`.

| Screen | Snapshot group | PNGs reviewed |
|---|---|---|
| Publication editor (`UI-10`) | `client-editor` | 48 |
| Client tab layout & RBAC denial (`UI-10`) | `client-layout` | 9 |
| Exit scenario (`UI-09` & `UI-10`) | `client-journey-loop` | 41 |
| Public client page (`UI-09`, live API) | `public-journey` | 21 |
| Public renderer & print states (`UI-09`) | `client-journey-render` | 35 |
| Sharing, rotate, lost-address & archive (`UI-10`) | `client-sharing` | 42 |

## Cross-family visual verdict (`DEC-031` (7))

Fresh `AGY gemini-4-neon-high` reviewers (`ai-ask review claude --png-manifest`) inspected every full-size PNG
independently (zero steering, SHA-256 verified before each batch, synthetic data only).

| Run | Code commit | Reviewer | Scope | Result |
|---|---|---|---|---|
| Attempt 1 | `991247c` | `2× antigravity/gemini-4-neon high` | `148` PNGs | `131/148 ACCEPT` (`17` rejected: snapshot helper bugs fixed in `REPAIR-B04-SNAPSHOT`) |
| Audit (`neon-01`) | `e77a89a` | `AGY gemini-4-neon-high` (`25` batches) | `196/196` PNGs | `168 ACCEPT · 26 REJECT · 2 PENDING` → `CHANGES REQUIRED` (`REPAIR-B04-VISUAL`) |
| Delta (`neon-delta`) | `a57d933` | `AGY gemini-4-neon-high` (`6` batches) | `46` PNGs (`28` non-ACCEPT + `18` UI-changed companions) | **`46/46 ACCEPT`** (`0` unreviewed) |

Combined final coverage on `a57d933`: **`196/196 ACCEPT` (`APPROVE`)** — `150` unchanged `ACCEPT` screens from `neon-01`
plus `46` re-verified `ACCEPT` screens from `neon-delta`. All defects from `neon-01` are resolved:

- Duplicate minute-precision radio labels and active destructive CTA in `address-lost-choice-{390,1366,1536}` (`new-link-dialog.tsx`, `sharing-dialog.tsx`, `sharing-logic.ts`, `lib/format.ts`).
- Preview-mode `"Current"` / `"Published"` status contradiction in `preview-finite-50-{390,1366}` and editor preview frames (`client-journey-document.ts`).
- Intermittent invalid-field focus race at `client-editor-screen.spec.ts:196` (`client-publication-page.tsx` `focusInvalidSeq` committed effect, verified under `delayRenders`).
- Full-page capture framing artifacts (`MobileTabBar` `fixed bottom-0` + Sonner toast overlap + clipped `iframe[srcdoc]` + missing `window.scrollTo(0, 0)` in `client-sharing-screen.spec.ts` / `client-layout-tabs.spec.ts`), fixed solely in test harness `captureEvidenceScreenshot` without altering app chrome.

## Carried items

- Deployment carry (before hosted observability in Batch 09): Cloudflare invocation logs record the full URL, so a
  `/p/*` link token would appear in them. Disable or redact invocation logs for `/p/*` before enabling hosted logs.
- Advisory notes from earlier verdicts (non-blocking): phone `Draft`/`Preview` button emphasis, sharing dialogs without
  a corner `×`, and an archived project preview banner still reading `"Draft preview — not published"`.
- `TASK-108` non-measured items: hosted latency, real devices, 10 readers alongside 20 internal sessions (Batch 08),
  lazy-loaded image timing on the throttled phone profile, and INP.
- Deferred by plan: CLI/MCP (`Batch 05`), baseline exports (`Batches 05–07`), saved views (`Batch 06`), custody
  (`Batch 07`), verified client actions and server-generated PDF (later extensions), hosted p95, restore rehearsal,
  `TASK-013`–`015`, and human task-based usability sessions (`Batch 09`).

## Owner review (asynchronous, `DEC-031` (7))

Key screens to open at native size (committed exit PNGs in [`screens/client-journey-loop/`](screens/client-journey-loop/)):

- **Editor & exact preview (`UI-10`):** `editor-preview-director-390.png`, `editor-preview-director-1366.png`,
  `sources-changed-director-1366.png`, `owner-approval-director-1366.png`, `history-withdrawn-director-1366.png`.
- **Sharing, revocation & archive (`UI-10`):** `sharing-active-director-390.png`, `sharing-revoked-director-1366.png`,
  `archive-final-handover-director-1366.png`, `archived-director-390.png`.
- **No-login client page & print (`UI-09`):** `public-finite-v1-390.png`, `public-finite-v1-1366.png`,
  `public-retainer-390.png`, `public-deliverable-withdrawn-1366.png`, `public-final-handover-1366.png`,
  `print-finite-a4.png`.
- **Private full gallery (local only, do not commit or publish):**
  `design/compare/b04-combined-a57d933/sharing/client-sharing-address-lost-choice-{390,1366}.png` and
  `design/compare/b04-combined-a57d933/render/preview-finite-50-{390,1366}.png`.
