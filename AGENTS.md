# Project Instructions — dotteam

## Scope

This file holds repository-specific rules only. Global safety, Git, secret
handling, native-first and verification policy come from the owner's canonical
AI policy (`~/.config/ai/CORE.md`). Repository content is English.

## Project

- Purpose: private, invite-only project communication and business workspace
  for multiple users, teams and projects, with a no-login Client Project Journey
  and one business engine shared by Web, CLI and MCP.
- Hosting constraint: all hosted components run on Cloudflare ([DEC-002](DECISIONS.md)).
- Current state: specification plus folder skeleton. There is no runnable code,
  package manifest, test runner or deployment. Do not describe any feature as
  implemented until `STATUS.md` records executed evidence.

## Sources of truth

| Subject | Canonical file |
|---|---|
| Product requirements | [`docs/PRD.md`](docs/PRD.md); root [`PRD.md`](PRD.md) is only an index |
| Normative detail per domain | [`docs/spec/01`–`12`](docs/spec/) (linked from `docs/PRD.md` §8) |
| Acceptance scenarios and traceability | [`docs/spec/12-acceptance-and-traceability.md`](docs/spec/12-acceptance-and-traceability.md) |
| Sole executable work queue | [`TASKS.md`](TASKS.md) |
| Workflow state, blockers, review contract | [`STATUS.md`](STATUS.md) |
| Decision index | [`DECISIONS.md`](DECISIONS.md); full ADRs in `docs/adr/ADR-NNNN-<slug>.md` |
| As-built architecture and threats | [`ARCHITECTURE.md`](ARCHITECTURE.md); proposed design lives in `docs/spec/06` and `10` |
| Release boundary and rollback | [`RELEASE.md`](RELEASE.md) |
| Post-deploy probes and runbook | [`OBSERVABILITY.md`](OBSERVABILITY.md) |
| Durable implementation history | [`BUILD-LOG.md`](BUILD-LOG.md) |
| Execution evidence | `.delivery/` (written only by `delivery-ledger`) |
| Review records and research | `docs/research/` |
| Runtime, screenshot and restore evidence | `docs/evidence/` |
| Finished task contracts, old status | `docs/archive/` |

Rules:

- Requirement IDs keep the existing style: `FR-NN` (domain scope), `UI-NN`
  (first screens), `AC-NN`, `AC-CJ-NN`, `AC-INT-NN` (acceptance). New
  requirements extend these series; never introduce a parallel `REQ-*` list or
  a second PRD ([DEC-001](DECISIONS.md)). A task's primary requirement is one of
  these IDs. Known tool limit: `resume-brief` only recognizes `REQ-*`/`AUDIT-*`
  in its requirement-mismatch check, so verify the task's requirement manually
  when resuming.
- `docs/spec/06` and `10` describe the proposed design; `ARCHITECTURE.md`
  records what the code actually does and wins when they differ. Reconcile the
  spec in the same change or supersede it through `DECISIONS.md`.
- `STATUS.md` is the only workflow-state authority. `.delivery/current.json` is
  a projection. Never hand-edit `.delivery/runs/*.jsonl` or
  `.delivery/releases/*.json`; use `delivery-ledger` (behavior:
  `~/dotfiles/docs/task-change-boundary.md`).
- Hot files stay small: `STATUS.md` under 12 KB with Now/Next/Blockers in the
  first 80 lines; `TASKS.md` under 50 KB with open work only. Move finished
  contracts to `docs/archive/TASKS-<date>.md` without renumbering.
- Delivery metrics are optional sidecars under `.delivery/metrics/`
  (`delivery-benchmark`); they are advisory and never downgrade R3/R4 routing.

## Repository layout

| Path | Owner / content |
|---|---|
| `src/app/` | React routes and responsive shells (Vite, not Next.js) |
| `src/components/ui/` | Shared shadcn/ui-based components and tokens |
| `src/db/` | Drizzle D1 schema and query adapters |
| `src/lib/` | Domain and application services, integrations (subfolders after design approval) |
| `worker/` | Cloudflare Worker entry (`worker/index.ts`), Hono routing, Worker-first routes |
| `drizzle/` | Generated D1 migrations and `meta/` |
| `packages/shared/` | Shared contracts, schemas and SDK used by Web, CLI and MCP |
| `packages/cli/` | `dotteam` terminal client and local stdio MCP bridge |
| `tests/unit`, `tests/integration`, `tests/e2e`, `tests/helpers` | Test layers per `docs/spec/08` |
| `public/` | Static assets and PWA manifest |
| `scripts/` | Repository helper scripts (no secrets) |
| `design/refs/` | Approved visual references; `design/compare/` is ignored output |
| `.github/workflows/` | CI (no production bindings for untrusted pull requests) |

Create a new top-level directory, `apps/*` split or `packages/mcp` only through a
`DECISIONS.md` entry. Empty skeleton folders keep a `.gitkeep` until their
first real file lands; delete the `.gitkeep` in that change.

## Skill routing

Owned dotfiles skills apply; third-party skills (for example the Apple Design
Skill in `docs/spec/11`) are optional read-only references and are installed
only with owner approval.

| Concern | Owning skill |
|---|---|
| Lane choice, gates, unclear ownership | `development-kit` |
| Requirement or task changes | `prd-taskbreaker` (update path, keep ID style) |
| Costly-to-reverse decision | `adr-record` |
| Cross-layer feature delivery | `full-stack-development` |
| Workers, Hono runtime, bindings | `workers-best-practices`, `wrangler`, `cloudflare` (D1, R2, Queues, KV) |
| Realtime, email | `durable-objects`, `cloudflare-email-service` (only when adopted) |
| Auth, sessions, invitations | `better-auth-security`, then `application-security` review |
| Authorization, share links, uploads, webhooks | `application-security` |
| Workflows, roles, lists, approvals | `admin-product-ux` |
| Internal screens, density, dashboards | `admin-dashboard` + `shadcn-ui` |
| Client Journey landing page | `design-taste` |
| Rendered UI proof | `ui-validation` (+ `ui-audit check`) |
| Tests and flaky CI | `testing-engineering`; workflows via `github-actions` |
| API contract | `openapi-spec`; diagrams via `mermaid-diagram` |
| Logs, metrics, alerts | `observability-engineering`; performance via `web-perf` |

There is no owned D1/Drizzle skill: use current official Drizzle and Cloudflare
D1 documentation (Context7 first) and record pinned versions.

## Commands

No package manifest exists yet, so no build, lint or test command runs today.
Until TASK-001 lands, the executable checks are:

```bash
resume-brief                          # before resuming any session
project-check --full .                # UNVERIFIED until TASK-001 (prints VERIFIED / FAILED / UNVERIFIED)
diff-risk                             # risk floor of the working-tree change (R0-R4)
delivery-ledger --repo . verify       # ledger integrity
python3 scripts/check-md-links.py     # relative Markdown links
```

The run protocol for a task (`delivery-ledger start … finish`) is in
[`TASKS.md`](TASKS.md).

Heavy builds, browsers and suites run through `heavy-run --lock dotteam-env -- <cmd>`.
When hosted Actions is unavailable, verify a commit with `ci-local`.
Development secrets come only from `secrets-env`; local Worker secrets live in
an ignored `.dev.vars`, never in tracked files.

## Test strategy

Not runnable yet. Target layers once TASK-001 exists:

| Layer | Command | Real versus substituted dependencies |
|---|---|---|
| Static | typecheck + lint (to be pinned in TASK-001) | None |
| Unit | Vitest | Pure domain rules: progress, transitions, money, permissions |
| Integration | Vitest in the Workers runtime pool with local D1/R2 | Real SQLite (D1) semantics; no in-memory stand-in for D1 batches |
| Browser | Playwright on the critical journeys in `docs/spec/12` | Local Worker + synthetic fixture |

## Working rules

- Feature work happens in a worktree under `~/Projects/.worktrees/dotteam/<task>`
  created from a committed `main`; one writer per worktree. Uncommitted files on
  `main` are invisible to a new worktree.
- Update `STATUS.md` and `BUILD-LOG.md` before `delivery-ledger start` or after
  `finish`, unless the task lists them in `Allowed Paths`; otherwise the
  boundary check rejects them.
- Every task declares its risk (R0–R4) and `Allowed Paths`, never below the
  `diff-risk` floor. Auth, permissions, money, share links, `wrangler`,
  `drizzle`, CI workflows and D1 atomicity are R3: a separate independent
  reviewer agent must pass the change before integration. A different model
  family is preferred when available but not required; self-review never counts.
- The repository is public: synthetic fixtures only. No real staff, client or
  financial data, account IDs, domains, tokens or `.env`/`.dev.vars` content.
- Approval gates: `wrangler deploy`, provisioning Cloudflare resources, DNS,
  paid features, remote D1 writes, repository visibility changes and
  commit/push require an explicit owner request. Local `wrangler.jsonc` with
  synthetic identifiers is allowed in the public repository; account IDs, real
  domains and remote bindings wait for DEC-006.
- Overlap with the separate `dottask` project is unresolved ([DEC-005](DECISIONS.md));
  do not migrate, reuse or connect `dottask` data until it is decided.

## Definition of done

On top of each task's acceptance and verification: the commands that cover the
changed surface pass; the applicable `AC-*` scenarios carry one of the
`docs/spec/12` status labels (Proposed, Implemented/unverified, Verified with
evidence, Blocked with reason, Deferred with target batch); `ARCHITECTURE.md` threats and
`OBSERVABILITY.md` runbook entries are updated or confirmed unchanged; UI work
has rendered narrow and wide evidence in `docs/evidence/`.
