# Decision Register — dotteam

Updated: 2026-12-17

Record accepted decisions that materially constrain product behavior,
architecture, security, data, operations, or delivery. Repository evidence must
support each decision; AI output alone is not evidence. Status values:
`Accepted` (owner-confirmed constraint), `Proposed` (needs the named evidence
before it binds), `Open` (owner decision pending; blocks the work it names).

| ID | Status | Decision | Drivers | Evidence | Supersedes |
|---|---|---|---|---|---|
| DEC-001 | Accepted | `docs/PRD.md` is the canonical PRD and `docs/spec/01`–`12` its normative pack; root `PRD.md` is an index only. Requirement IDs keep the `FR-NN` / `UI-NN` / `AC-NN` / `AC-CJ-NN` / `AC-INT-NN` style; no parallel `REQ-*` series. Root `TASKS.md` is the sole execution queue. | One source of truth; the pack predates the dotfiles contract and is already cross-linked | `docs/PRD.md` §8–9; commit `eb582fb` moved `dot/` to `docs/`; `docs/research/2026-12-15-prd-review.md` | — |
| DEC-002 | Accepted | All hosted application infrastructure runs on Cloudflare; no external application database or VPS by default. | Owner constraint | `docs/PRD.md` §5, §9; `docs/spec/10` | — |
| DEC-003 | Proposed | Runtime stack: React + TypeScript + Vite (Cloudflare Vite plugin) for the UI, Hono on one Worker with static assets, D1 + Drizzle, private R2. This deliberately departs from the dotfiles defaults (PostgreSQL + Drizzle; Next.js for integrated admin) because DEC-002 excludes an external database. Superseded by an `ADR-0001` row after the Batch 00a spike (TASK-012); it never becomes Accepted under this ID. | DEC-002; D1 limits and SQLite semantics must be proven | `docs/spec/06`, `docs/spec/10` §Batch 00 | — |
| DEC-004 | Proposed | Authentication: invite-only Better Auth hosted in the Worker on a supported D1 path; authoritative D1 membership/revocation check on every request; no KV for sessions or revocation. | Single identity across Web, CLI and MCP; next-request revocation | `docs/spec/08` §Authentication; `docs/spec/10` §Identity; TASK-007 and TASK-008 record version, adapter, CPU time, rate-limit storage and recovery method here | — |
| DEC-005 | Accepted | Permanent separation from the separate `dottask` system: `dottask` remains an independent lightweight CLI task and IDR ledger app, while `dotteam` builds its own multi-team project communication, Client Journey and operational domain on Cloudflare with no data migration, shared database or cross-system integration. | Avoid two coupled systems or forced migration; clean domain boundaries | Owner decision 2026-12-17; `docs/spec/09` §Open decisions | — |
| DEC-006 | Accepted | Repository visibility stays `PUBLIC` during synthetic specifications and the local Batch 00a spike (synthetic fixtures and local identifiers only; zero account IDs, real domains, secrets or non-synthetic data), and transitions to `PRIVATE` before the first commit containing hosted staging configuration or remote bindings (Batch 00b / `TASK-013`). | Public CI convenience during synthetic local phase; protect hosted topology before Batch 00b | Owner decision 2026-12-17; `gh repo view` reports PUBLIC on 2026-12-15 | — |
| DEC-007 | Accepted | Modular monolith inside the existing skeleton (`src/`, `worker/`, `packages/shared`, `packages/cli`, `drizzle/`, `tests/`); no `apps/*` split, microservices or `packages/mcp` without a new decision. | Lowest coordination cost; one business engine | `docs/spec/06` §Existing repository alignment | — |
| DEC-008 | Accepted | `pnpm@12.21.0` workspace (`packageManager`), Node `>=24.0.0` LTS (`engines`, verified on `v24.22.3`), TypeScript `6.0.3` (`<6.1.0` for `typescript-eslint@8.76.0`), Vite `8.4.4` with `@cloudflare/vite-plugin@1.72.2` (`wrangler.jsonc` mode) and Wrangler `4.173.1`, ESLint `10.17.0` flat config, and Vitest `5.1.2` with projects `unit` (Node) and `integration` (`@cloudflare/vitest-plugin@1.11.3`, Cloudflare's upstream rename of deprecated `@cloudflare/vitest-pool-workers`) using config-defined test bindings. | Workspace support, lockfile determinism, zero `.dev.vars` dependency in CI, and compatibility with `wrangler.jsonc` | [TASK-001 verification](docs/evidence/task-001/verification.md); `package.json`; `vitest.config.ts` | — |
| DEC-009 | Accepted | Light, white-first UI with controlled color accents; Apple-inspired craft review as a lens, not an Apple clone or certification; desktop/tablet workspace plus separate mobile PWA shell; no-login client page. A1a refinement accepted 2026-12-15: primary indigo `#4F46E5`, English UI (`en`) with Indonesian localization readiness, responsive shell as specified in `docs/spec/03` (desktop sidebar, tablet adaptive rail, mobile five tabs, independent client landing). Exact logo and rendered screen/component approval remain separate. | Explicit owner approval of A1a; preserve existing visual direction | `docs/PRD.md` §3, §9; `docs/spec/03`, `docs/spec/11`; [A1a owner decision and verification](design/refs/a1a-review.md) | — |

DEC-009 refinement history: the prior accepted white-first direction deferred exact brand accent, locale and shell details until the first design subgroup. The owner explicitly resolved those choices on 2026-12-15 against the 33-color A1a baseline (`origin/design/preflight` `dc017a0`, expanding the earlier 27-color draft on `main` `4aa794a` with explicit hover/pressed and text-contrast tokens). This refinement does not approve rendered screens, change the delivery state, or waive TASK-010/011 verification. Older proposal wording in PRD/roadmap is resolved for those three choices by this entry; other open decisions remain open.

When a decision needs detailed alternatives or consequences, record a full ADR
in `docs/adr/` and add one row here whose ID is the `ADR-NNNN` number, linked to
the file, with no second ID (the first planned one is
`docs/adr/ADR-0001-cloudflare-runtime-stack.md`, TASK-012). This file is the
only decision index. Never rewrite history silently: mark the old decision
superseded or deprecated and add the new one. Product-level open decisions with
their owners and decision points remain listed in `docs/spec/09` §Open decisions;
this register records them once they are made.
