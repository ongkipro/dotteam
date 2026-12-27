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
- Current state: local development. Read [STATUS.md](STATUS.md) for the active
  gate, [TASKS.md](TASKS.md) for dependencies and [ARCHITECTURE.md](ARCHITECTURE.md)
  for the as-built Worker, React client, shared contracts, D1 and R2 boundaries.
  The [hybrid proposal](docs/PRD.md#hybrid-workspace-blueprint) is not runtime
  evidence. Do not describe any feature as implemented until `STATUS.md`
  records executed evidence.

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
| Code and module map | [`CODEMAP.md`](CODEMAP.md) (`codemap --find <terms>`, verified by `codemap --check`) |
| Release boundary and rollback | [`RELEASE.md`](RELEASE.md) |
| Post-deploy probes and runbook | [`OBSERVABILITY.md`](OBSERVABILITY.md) |
| Durable implementation history | [`BUILD-LOG.md`](BUILD-LOG.md) |
| Execution evidence | `.delivery/` (written only by `delivery-ledger`) |
| Review records and research | `docs/research/` |
| Runtime, screenshot and restore evidence | `docs/evidence/` (created on first executed artifact in `TASK-019`) |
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

Present in the local workspace (see [development paths](CODEMAP.md#development-paths)):

| Path | Owner / content |
|---|---|
| `docs/` | Canonical PRD (`docs/PRD.md`), spec pack (`docs/spec/01`–`12`), research (`docs/research/`), archived task contracts (`docs/archive/`) and runtime/screenshot evidence (`docs/evidence/task-NNN/`, since `TASK-019`); `docs/adr/` holds `ADR-0001` |
| `design/refs/` | Candidate visual reference library, A1a review record and contrast checker; `design/compare/` is ignored output |
| `scripts/` | Repository helper scripts (`check-md-links.py`, later smoke/restore scripts; no secrets) |
| `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml` | Thin root workspace orchestration manifests (`apps/*`, `packages/*`, `TASK-019`); no Vite, Vitest, Wrangler, TypeScript, ESLint or HTML configs at repository root |
| `apps/web/` | Encapsulated web + Worker package (`package.json`, `wrangler.jsonc`, `worker-configuration.d.ts`, `vite.config.ts`, `vitest.config.ts`, `eslint.config.js`, `tsconfig*.json`, `index.html`, `.dev.vars.example`; `TASK-019`) |
| `apps/web/src/app/` | React/Vite shell, TanStack file routes, feature screens and browser API adapters; route tree is generated |
| `apps/web/worker/` | Cloudflare Worker entry (`apps/web/worker/index.ts`), Hono routing, Worker-first routes |
| `apps/web/tests/unit`, `apps/web/tests/integration` | Node and `workerd` Vitest test layers (per `docs/spec/08`) |
| `packages/shared/` | Shared domain logic, contract types and validation schemas. A shared schema does not grant a transport access. |
| `packages/cli/` | `@dotteam/cli`: the `dotteam` terminal client and local stdio MCP proxy (`TASK-126`); Node runs its TypeScript directly, no build |

Supporting paths already present ([DEC-010](DECISIONS.md)):

| Path | Owner / content |
|---|---|
| `apps/web/drizzle.config.ts` | Drizzle Kit config (created in `TASK-005`) |
| `apps/web/src/components/ui/` | Shared shadcn/ui-based components (`apps/web/components.json` pinned to `base: "radix"` per [DEC-029](DECISIONS.md)), selective `volum-admin` primitives, and A1a tokens (created in Batch 01; `design/admin-contract.json` holds the `volum-default.json` geometry contract measured locally via `admin-geometry.mjs` at `390, 1366, 1536` px) |
| `apps/web/src/db/` | Drizzle D1 schema and query adapters (created in `TASK-005`) |
| `apps/web/src/lib/` | Domain and application services, integrations (created in `TASK-003`) |
| `apps/web/drizzle/` | Generated D1 migrations and `meta/` (created in `TASK-005`) |
| `apps/web/public/` | Static assets and PWA manifest (created in `TASK-004` / Batch 01) |
| `apps/web/tests/helpers`, `apps/web/tests/e2e` | Prefix-split test helpers (from `TASK-003`, `DEC-031`) and browser E2E suites (feature batches) |
| `.github/workflows/` | CI workflows with no production bindings for untrusted PRs (created in `TASK-002`) |

Proposed Messages paths belong to [the development structure](docs/spec/09-delivery-roadmap.md#development-structure), not this inventory.

Create a new top-level directory, additional `apps/*` workspace or `packages/mcp` only through a
`DECISIONS.md` entry ([DEC-010](DECISIONS.md)). Create planned directories only when their first real file
lands; do not commit empty `.gitkeep` placeholder directories.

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

Governance and documentation checks:

```bash
resume-brief                                               # before resuming any session
diff-risk                                                  # risk floor of the working-tree change (R0-R4)
delivery-ledger --repo . verify                            # ledger integrity
codemap --root . --check                                   # code map completeness and links
ai-memory-check .                                          # dotfiles Markdown & link target check (skips code fences)
ai-policy-lint --task-contracts TASKS.md docs/archive/*.md # task contract schema check
python3 -B design/refs/contrast-check.py                   # 33-token A1a palette and 84-pair solid contrast check
python3 -B scripts/check-md-links.py                       # relative Markdown links, #heading anchors and hygiene
```

Workspace toolchain commands (active since `TASK-019`; root `package.json` forwards to `apps/web/`, and `typecheck` also covers `packages/shared`):

```bash
pnpm install --frozen-lockfile        # deterministic workspace install (Node >=24 LTS, pnpm 12.21.0)
pnpm run dev                          # local apps/web Vite + Cloudflare Worker dev server
pnpm run build                        # production apps/web client + Worker bundle
pnpm run preview                      # build and preview local Worker bundle
pnpm run cf-typegen                   # regenerate apps/web/worker-configuration.d.ts from apps/web/wrangler.jsonc
pnpm run typecheck                    # strict tsc --noEmit across apps/web and packages/*
pnpm run lint                         # ESLint flat config (typescript-eslint)
pnpm test                             # CLI suite, then Vitest in apps/web (unit on Node, integration on workerd); any argument runs apps/web only
pnpm --dir packages/cli test          # CLI and stdio MCP proxy suite (the real binary against a local HTTP server)
pnpm test --project unit              # pure Node unit tests in apps/web
pnpm test --project integration       # Workers runtime integration tests (local D1/R2, no .dev.vars)
heavy-run --lock dotteam-env -- project-check --full .  # typecheck + lint + test + build gate
heavy-run --lock dotteam-env -- node apps/web/tests/e2e/run-shards.mjs  # full Playwright suite: one build, 8 isolated shards, every listed test exactly once
```

The run protocol for a task (`delivery-ledger start … finish`) is in
[`TASKS.md`](TASKS.md).

Heavy builds, browsers and suites run through `heavy-run --lock dotteam-env -- <cmd>`.
When hosted Actions is unavailable, verify a commit with `ci-local`.
Development secrets come only from `secrets-env`; local Worker secrets live in
an ignored `apps/web/.dev.vars`, never in tracked files.

## Test strategy

Documentation checks (`scripts/check-md-links.py --self-test`, `design/refs/contrast-check.py --self-test`, `codemap --root . --check`, `ai-policy-lint --task-contracts`) run alongside the application test layers inside `apps/web/` (active since `TASK-019`):

| Layer | Command | Real versus substituted dependencies |
|---|---|---|
| Static | `pnpm run typecheck && pnpm run lint` | None |
| Unit | `pnpm test --project unit` | Node Vitest; pure domain rules (progress, transitions, money, permissions) |
| Integration | `pnpm test --project integration` | Vitest in `workerd` via `@cloudflare/vitest-plugin` with config-defined test bindings and local D1/R2 (real SQLite semantics; no `.dev.vars`) |
| Browser | Playwright / `agent-browser` + `admin-geometry.mjs` (`volum-default.json` geometry contract at `390, 1366, 1536` px per [DEC-029](DECISIONS.md)) on critical journeys (`docs/spec/12`, planned for feature batches; `TASK-019` covers placeholder shell render); full suite `node apps/web/tests/e2e/run-shards.mjs`, one spec `pnpm --dir apps/web exec playwright test <spec>` | Local Worker + synthetic fixture; each shard has its own port and local D1/R2 state |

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
  reviewer agent must pass the change before integration. Per
  [DEC-031](DECISIONS.md) the reviewer is a separate fresh cross-family agent:
  primary `antigravity/gemini-4-neon` (`high`), then `antigravity/gemini-4-hydrogen`
  (`high`) when Neon quota is exhausted, then a separate fresh Claude reviewer
  (`9router-fantastico/cc/claude-fable-5-2` or `antigravity/claude-opus-5-5`,
  `high`) when the Antigravity Gemini pool is exhausted. No ChatGPT/OpenAI
  model is used. Self-review never counts; record the real reviewer
  model/provider in `delivery-ledger review-boundary`.
- Autonomous local execution ([DEC-031](DECISIONS.md), [DEC-032](DECISIONS.md)):
  `p1` is the single orchestrator and the only writer on `main`. It briefs up to
  3 `worker` subagents (`acceptanceRole: writer`) with a `writer` working brief;
  each works in its own worktree under `~/Projects/.worktrees/dotteam/task-NNN`
  (branch `work/task-NNN`) from committed `main` and returns a code-only patch.
  `p1` integrates one task at a time on `main` in dependency order through that
  task's own `delivery-ledger` run, runs checks under
  `heavy-run --lock dotteam-env`, obtains the independent review, finishes the
  run and commits locally (explicit `git add <paths>`, noreply identity, no AI
  or `Co-Authored-By` trailers). Never `git push`, `git commit --amend`,
  `git reset --hard` or `git checkout -- <file>` without a separate explicit
  owner request. Parallel rules A1–A8: children never edit `CODEMAP.md`,
  `ARCHITECTURE.md`, `DECISIONS.md`, `STATUS.md`, `BUILD-LOG.md`, `TASKS.md`,
  `docs/spec/**` or `.delivery/**`; one lockfile writer per wave; one Drizzle
  migration writer at a time; test helpers split by prefix; shared config
  pre-declared by the wave anchor; no shared canonical contract owner between
  concurrent children; heavy suites serialized; at most 3 writer children.
  Execution continues from `TASK-019` through `Batch 08` and stops only on a
  `DEC-031` (8) hard gate: local `Batch 08` finished `PASS`, real external
  secrets, system-wide `sudo`, destructive action outside this repository and
  its worktrees, a resolution that would overturn `DEC-002` or `DEC-030`, or
  every non-ChatGPT reviewer/implementer quota exhausted after retry. Every
  documentation edit applies `writer` `preservation.md` and `technical.md`.
- Two-lane autonomous decisions ([DEC-031](DECISIONS.md) (10)): never halt on an
  in-scope decision or repairable obstacle. **Lane 1** (technical, tooling,
  versions, D1, auth/security mechanics, CI, tests, performance): pick the best
  `~/dotfiles` recommendation (`CORE.md`, `ai-memory-route`, `development-kit`,
  `native-first`, the owning skill), prove it with checks, log it in
  `DECISIONS.md`, an ADR or `BUILD-LOG.md`. **Lane 2** (business logic,
  workflow, role/rule edge cases, UI/UX): run the Dotflow 4-part evaluation
  from `.agents/skills/dotflow/SKILL.md` with `admin-product-ux`,
  `admin-dashboard` or `design-taste`, adopt its recommendation without
  contradicting an `Accepted` decision, keep the record in the ignored
  `design/compare/dotflow/decision-records/`, and log a summary in
  `DECISIONS.md` or `BUILD-LOG.md`. Neither lane may weaken security,
  validation, data integrity or accessibility.
- The repository is public: synthetic fixtures only. No real staff, client or
  financial data, account IDs, domains, tokens or `.env`/`.dev.vars` content.
- Local foundation standards ([DEC-029](DECISIONS.md), aligned with `~/dotfiles` `25a9c2e`): selectively adopt `volum-admin` (`~/Projects/volum-admin`) UI primitives and the `volum-default.json` geometry contract (`design/admin-contract.json` measured locally via `admin-geometry.mjs` at `390, 1366, 1536` px, `THIRD-PARTY-NOTICES.md` attribution when copying template primitives; strictly exclude `@clerk/react`, `src/stores/auth-store.ts`, `_authenticated` client-only demo guards, demo routes/fixtures, and dark theme/default palette); pin `apps/web/components.json` to single headless primitive library `base: "radix"` (never mix `@radix-ui/react-*` and `@base-ui/react`); use functional `lucide-react` icons only (zero `Sparkles` / `Stars` / `lucide-sparkles` / magic-wand glyphs anywhere, including `FR-15` AI draft queues); parse Rupiah (`amount_idr`) strings solely via strict `parseRupiah()` (`/^(?:[0-9]+|[0-9]{1,3}(?:\.[0-9]{3})+)$/` + safe integer bounds, strictly forbidding `z.coerce.number().int()` and JS `Number()` coercion); route security-sensitive `Better Auth` flows (`sign-in`, `password reset`, `invite accept`) through the Worker `/api/auth/*` HTTP handler (`auth.handler(request)`) with `BETTER_AUTH_URL` matching the serving origin (never direct `auth.api.*` calls bypassing rate-limit/origin middleware); format all SQLite/D1 UTC text timestamps and range predicates uniformly via `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` (never space-delimited `datetime('now', ...)`); and restore worktree mutation probes strictly from a pre-probe byte backup (`cp` + hash check), never `git checkout -- <file>`.
- Approval gates & 100% local-first development ([DEC-030](DECISIONS.md)): development runs **100% locally** from `Batch 00a` (`TASK-019`, `TASK-002`..`009`, `TASK-012` local `ADR-0001`) straight through `Batches 01–08` on local Vite + local `workerd` D1/R2 with zero Cloudflare login, zero remote bindings, and zero `wrangler deploy`. `wrangler deploy`, provisioning Cloudflare resources (`--location apac` for D1/R2, optional `locationHint: "apac-se"` DO, hosted `observability` logs+traces export), Billing confirmation ([DEC-012](DECISIONS.md)), DNS, paid features, remote D1 writes, `PUBLIC → PRIVATE` repository visibility switch ([DEC-006](DECISIONS.md)), `TASK-013`–`015`, `Batch 09` production gates, and `git push` all require an explicit owner request (local commits follow the standing approval in [DEC-031](DECISIONS.md)) and wait for the **Final Post-Development Deployment Phase** ([DEC-030](DECISIONS.md)). Local `apps/web/wrangler.jsonc` with synthetic identifiers is allowed in the public repository during local development.
- The separate `dottask` project is permanently independent ([DEC-005](DECISIONS.md));
  do not migrate, reuse or connect `dottask` data.

## Definition of done

On top of each task's acceptance and verification: the commands that cover the
changed surface pass; the applicable `AC-*` scenarios carry one of the
`docs/spec/12` status labels (Proposed, Implemented/unverified, Verified with
evidence, Blocked with reason, Deferred with target batch); `ARCHITECTURE.md` threats and
`OBSERVABILITY.md` runbook entries are updated or confirmed unchanged; `CODEMAP.md`
entries are updated (`codemap --changed <base>` / `codemap --root . --check`); UI work
has rendered narrow and wide evidence in `docs/evidence/`.
