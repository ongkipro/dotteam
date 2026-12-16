# Build Log — dotteam

Record only durable implementation changes, validation evidence, and gotchas that the next maintainer needs. Temporary task narration belongs in neither this file nor global memory.

## 2026-12-15 — Development contract initialized

- Ran `project-init --repo . --stack existing-repository`: added the root
  contract files and initialized `.delivery/`. `project-check --full` returned
  UNVERIFIED (exit 2) because no project configuration exists; the ledger run
  records this honestly.
- Root `PRD.md` is an index to the canonical `docs/PRD.md` (DEC-001); the
  existing `FR`/`UI`/`AC` requirement IDs are kept.
- Stack, auth and database choices are recorded as Proposed decisions
  (DEC-003, DEC-004), not as operational capabilities; `project-init` itself
  recorded `none` because the existing-repository profile does not select them.
- Skeleton aligned with `docs/spec/06`: added `worker/`; removed placeholder
  `.gitkeep` files from folders that now hold content; `docs/adr/` is created
  with the first ADR. `.gitignore` drops Next.js, Astro and Vercel entries.
- Independent review of the whole kit by `google-ai-ultra/gemini-4-neon`
  (xhigh), verdict NOT READY with 26 findings. Each tool-related claim was
  checked against the dotfiles source before acting (`production-gate` needs an
  exact `## Pending` heading; `ai-policy-lint` requires Canonical Contract
  Owners and Reopen Conditions; `diff-risk` puts `wrangler`, `drizzle`, CI and
  money paths at R3; `delivery-ledger start` needs resolved model, provider and
  reasoning for R1+; `project-check` prints `VERIFIED`; `resume-brief` only
  parses `REQ-*`; reviewer eligibility allows the same model family).
- Applied: task queue rewritten as TASK-001 to TASK-015 with complete contract
  fields, risk at or above the `diff-risk` floor, auth schema owned by Better
  Auth (spike tables in TASK-005), oversized tasks split, Batch 00 step mapping,
  Batch 00b split into staging, remote MCP and restore tasks; DEC-005/DEC-006
  gates narrowed to what they actually block; ADR supersession rule; D1
  mutation-id guard, Worker-first `/.well-known/*` and `/mcp/*`, streamed R2
  uploads, Better Auth instantiation/CPU/rate-limit notes and the MCP OAuth KV
  conflict recorded in `docs/spec/06`, `07`, `10`; UI gate unified in
  `docs/spec/04`; added `scripts/check-md-links.py`.
- Not applied: removing the remaining empty skeleton folders (owner asked for
  the full structure); `FR-16` as CI requirement (CI is not in its scope, AC-19
  kept); re-verifying the MCP 2026-07-28 revision claim, which stays a Batch 00b
  check in TASK-014.
- Second Neon xhigh pass: READY WITH FIXES; 20 of 26 resolved, rejected items
  accepted, 5 new findings (run protocol needs `record --command` and
  `review-boundary`; `ui-audit check` takes one file with `--surface admin`;
  TASK-010/011 risk raised to the `diff-risk` file-count floor; stale task IDs
  in `ARCHITECTURE.md`/`OBSERVABILITY.md`; five `Allowed Paths` gaps). All five
  verified against the dotfiles CLIs and applied.
- Checks after the fixes: `python3 scripts/check-md-links.py` 153 links, 0
  broken; `ai-policy-lint --task-contracts TASKS.md` exit 0;
  `delivery-ledger --repo . verify` VERIFIED; `project-check --full .`
  UNVERIFIED (no code yet, expected).

## 2026-12-16 — TASK-010 A1a design foundation (SVG-free)

- Executed `TASK-010` (`RUN-20261216T164259Z-4c067562`, R3 due to 23-file
  `diff-risk` floor) in worktree `~/Projects/.worktrees/dotteam/task-010` from
  `main` (`4aa794a`), reconciling the owner-approved A1a artifacts from
  `origin/design/preflight` (`dc017a0`) strictly inside `TASK-010` `Allowed
  Paths` (`DECISIONS.md`, `docs/spec/03-design-system.md`, `design/refs/**`).
- Recorded `DEC-009` A1a refinement (`#4F46E5` primary indigo, `en` UI with
  `id-ID` localization readiness, responsive shell per `docs/spec/03`) against
  the 33-color A1a baseline (`dc017a0`, expanding the earlier 27-color draft on
  `4aa794a`), and added explicit anti-overtheming and semantic-color guardrails
  (stable brand wordmark, no full-width tinted module banners, summary-only KPI
  strips, neutral/signed right-aligned outflows, explicit risk reasons).
- Deliberately omitted all wireframe SVG schematics
  (`design/refs/candidates/**/*.svg`) and removed `layout-composition.svg` and
  all `.svg` embeds per owner decision and `development-kit` §3; real visual
  proof starts with browser `ui-audit teardown`, static HTML prototypes,
  `ui-audit check --surface admin`, and Playwright captures in `TASK-011`.
- Kept `docs/spec/04-screen-inventory.md` untouched in `TASK-010`; the Mermaid
  publication/link-lifecycle refinements staged on `origin/design/preflight`
  (`dc017a0`) remain queued for `TASK-011`, which owns `04-screen-inventory.md`
  in `Allowed Paths`.
- Hardened `design/refs/contrast-check.py` through independent R3 review rounds
  with `openai/gpt-6.3-astra` (`high`, `codex-r3-reviewer`), closing indented/
  unpiped/detached/glued/short-separator table rows, heading-bounded A1a +
  full-document table/hex/CSS-color/HTML/AST checks (`markdown_it` 9-table
  parity), exact 33-token / 84-pair / 10-module / 8-component validation,
  module-note allowlisting, and 34 in-memory negative regression cases in
  `--self-test` (`VERDICT: APPROVE`).
- Archived `TASK-010` contract to `docs/archive/TASKS-2026-12-16.md` and removed
  `docs/archive/.gitkeep`. Confirmed `AC-17` stays `Proposed` (static contrast
  verified; rendered browser proof pending `TASK-011`) and `ARCHITECTURE.md`
  threats / `OBSERVABILITY.md` runbook entries remain unchanged.
