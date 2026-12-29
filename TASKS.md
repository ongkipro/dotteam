# Tasks — dotteam

Updated: 2026-12-29

Keep this file under 50 KB with open work only, listed in execution order.
Finished contracts move to `docs/archive/TASKS-<date>.md` (see
`~/.config/ai/policies/planning-artifacts.md` → Hot files). Never renumber or
reuse a task ID once a task has started.

Every task has exactly one primary requirement from `docs/PRD.md` or
`docs/spec/05`, `07`, `12` (`FR-*`, `UI-*`, `AC-*`, `AC-CJ-*`, `AC-INT-*`;
DEC-001); other IDs are constraints. Declared risk is never below the
`diff-risk` floor of the task's paths (`wrangler`, `drizzle`, `.github/workflows`,
auth and money paths are R3). R3 tasks need a separate independent reviewer
agent before integration. Per `DEC-031`, contracts that `p1` authors inside
`docs/PRD.md`, `docs/spec/01`–`12` and accepted `DEC-*` are pre-accepted; a task
enters execution when its dependencies passed and `STATUS.md` shows
`State: READY`.

Run protocol (one task per worktree under `~/Projects/.worktrees/dotteam/`):

```bash
delivery-ledger --repo . start --task TASK-NNN --requirement <ID> --risk <R> \
  --job <job> --capability <skill> --worker <agent-id> \
  --model <model> --provider <provider> --reasoning-effort <effort> \
  --allow '<glob>' [--allow '<glob>' ...] [--protect '<glob>'] \
  [--require-check <name> ...]
delivery-ledger --repo . record --check <name> --command '<cmd>'   # required checks: status comes from the exit code
delivery-ledger --repo . check-boundary                           # exit 2 = REVIEW_REQUIRED (every R3 task)
delivery-ledger --repo . review-boundary --reviewer <id> --reviewer-model <m> \
  --reviewer-provider <p> --reviewer-reasoning <e>                 # separate reviewer agent, after its PASS
delivery-ledger --repo . finish --result PASS|FAIL|BLOCKED --detail "<summary>"
```

Bind every name in a task's **Regression Checks** with `--require-check`.
Parallel work follows `DEC-031`: up to 3 `worker` subagents implement tasks in
their own worktrees and return code-only patches; `p1` runs the ledger protocol
above on `main` one task at a time in dependency order and commits locally
after each `PASS` (zero `git push`).

Use `record --status` only for observations that are not bound with
`--require-check`.

`STATUS.md` and `BUILD-LOG.md` are updated before `start` or after `finish`,
not inside a bounded run, unless a task lists them in `Allowed Paths`.

## In progress

No task is in progress.

## Pending

**Batch 04 — Client Project Journey (closed locally, `TASK-109` `PASS` on `a57d933`).** Tranche A (`TASK-096`–`099`) is archived in [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md), Tranche B1 (`TASK-100`–`105`) in [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md), and Tranche B2 (`TASK-106`–`109`, `REPAIR-B04-SNAPSHOT`, `REPAIR-B04-VISUAL`) in [`docs/archive/TASKS-2026-12-26.md`](docs/archive/TASKS-2026-12-26.md). Evidence: [`docs/evidence/batch-04/summary.md`](docs/evidence/batch-04/summary.md).

Batch 03 is done and archived in [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) and [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md).

Verification shorthand, expanded literally by `p1` into one `delivery-ledger
record --check <name> --command '<cmd>'` per token: `int:<f>` → check
`<f>-tests`, `heavy-run --lock dotteam-env -- pnpm test --project integration
<f>`; `unit:<f>` → `<f>-unit`, `pnpm test --project unit <f>`; `e2e:<f>` →
`<f>-e2e`, `heavy-run --lock dotteam-env -- pnpm --dir apps/web exec playwright
test <f>`; `gate:<f>` → `<f>-ui-gate`, `heavy-run --lock dotteam-env -- node
apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/<f>`; `project-check` →
`heavy-run --lock dotteam-env -- project-check --full .`; `codemap-check` →
`codemap --root . --check`; `typecheck` → `pnpm typecheck`; `lint` → `pnpm
lint`; `cli:<f>` → `<f>-cli-tests`, `pnpm --dir packages/cli test <f>`. The UI gate is `ui-audit check --surface admin --contract
design/admin-contract.json` (including geometry) on each snapshot at its own
width, 390/1366/1536 px (`DEC-031` (7)). Each wave ends with `project-check`,
`codemap-check`, `delivery-ledger --repo . verify` and `ci-local`; integration
and browser suites never run together (A7).

**Batch 05 — Integrations closed `PASS` with `TASK-133` on 2026-12-27** ([summary](docs/evidence/batch-05/summary.md); contracts in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md)). The repairs `REPAIR-UI-LOWS`, `REPAIR-CHECKIN-ORDERS` and `REPAIR-BODY-LIMIT` closed `PASS` after it.

**Hybrid Messages (`DEC-033`, `DEC-034`, `DEC-036`–`DEC-039`) closed `PASS` with `TASK-121` on 2026-12-29** ([summary](docs/evidence/task-121/summary.md)). Decisions, shared rules (`HM-R*`) and registers stay in [`docs/research/2026-12-26-hybrid-messages-queue.md`](docs/research/2026-12-26-hybrid-messages-queue.md); the contracts are archived in [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md), [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md) and [`docs/archive/TASKS-2026-12-29.md`](docs/archive/TASKS-2026-12-29.md). `TASK-117` (DMs) stays `DEFERRED`.

**Batch 06 — Knowledge and Process (`DEC-023`, `DEC-028`, `DEC-040`–`DEC-043`; in execution).** Decisions, shared rules (`KP-R*`), registers and all 42 contracts stay in [`docs/research/2026-12-27-batch-06-queue.md`](docs/research/2026-12-27-batch-06-queue.md). `p1` integrates one task at a time in dependency order.

**Batch 06, part 2 (wave K.2).**

### TASK-206: Safe Markdown reading
- **Requirement:** AC-16 (constraints: AC-14, `DEC-019`, `DEC-032` (11))
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `native-first`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/markdown/**`, `apps/web/src/components/markdown/**`, `apps/web/package.json`, `pnpm-lock.yaml`, `apps/web/tests/unit/markdown-*.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.markdown`
- **Accepted Invariants:** `src/lib/markdown/markdown-tokens.ts` is the only file that imports `marked` (exact version, at least 14 days old, no dependencies; `18.4.1` on 2026-12-27) and calls the lexer only. The renderer in `components/markdown/` is a `.ts` file with `createElement`, like `components/execution/comment-body.ts`, so Node tests can run it. No HTML string is ever made: raw HTML is shown as text, an image becomes a link with its alt text. It renders headings (from level 2), paragraphs, lists, task marks, tables, quotes, code, rules, strong, emphasis, strike and links. A link target is first told apart: with a scheme of its own only `https:` and `mailto:` pass; without one it is parsed against our origin and passes only when the origin is still ours and the normalized path starts with `/app/` or `/files/`. These become links, with `rel="noopener noreferrer"` for foreign ones. Control characters, a backslash and a leading `//` are refused before parsing. Links and images pass the same check; a refused target shows its label or alt text without a link. Inside a link, another link or an image is plain text. More than 12 levels, too many tokens (a fixed budget) or a lexer error shows the whole plain source; no text is ever cut. `plainTextOf()` gives the search text and excerpt. Step instructions use the same renderer. The only lockfile writer of the batch.
- **Depends On:** TASK-137
- **Done when:** (1) 40 hostile inputs (`<script>`, `<img onerror>`, `javascript:` in links and images, `data:`, `vbscript:`, `/\evil.example/app/`, encoded and mixed-case schemes, `//host`, `http:`, `/api/v1/x`, `/app/../api/v1/x`, `foo/bar`, control characters, nested links, a linked image, comments, reference links) give no script, event attribute, image, unsafe `href` or link inside a link (`unit:markdown`). (2) 50,000 characters of nested brackets, emphasis or list marks render within 1 second (`unit:markdown`). (3) A source test finds no `dangerouslySetInnerHTML` and no second import of `marked` in `apps/web/src` (`unit:markdown`). (4) Every supported element has one expected tree (`unit:markdown`). (5) The install from the lockfile and the build pass (`project-check`). (6) `plainTextOf()` drops the marks, keeps raw HTML as text and gives the same words as the page; for deep nesting, a full token budget and a lexer error, page and `plainTextOf()` hold the whole source (`unit:markdown`).
- **Verification:** `unit:markdown`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `markdown-unit`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** Rendered text can run a script or load a foreign resource.
- **Rollback/Migration State:** Revert the commit and the lockfile together.
- **Non-Scope:** Screens, inline images, syntax highlighting, an HTML output.
- **Escalation Conditions:** The version misses the time limit: lower the token budget, so more texts show as plain source, and record it (Lane 1). Never cut the text.

### TASK-201: Files of documents and run proof
- **Requirement:** AC-14 (constraints: AC-01, AC-20, `DEC-027`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/lib/files/file-read-scope.ts`, `apps/web/src/db/file-store.ts`, `apps/web/worker/files.ts`, `apps/web/src/lib/tasks/task-evidence.ts`, `apps/web/tests/integration/{files-read-scope*,files-access,files-process*}.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/guarded-columns.ts`, `packages/shared/src/contracts/**`
- **Canonical Contract Owners:** `security.file-read-scope`
- **Accepted Invariants:** `fileReadableByActorSql` keeps one bound parameter and gains two branches: a file attached to a document the actor can read, and a file that is proof, also withdrawn proof, of a run the actor can read; both use the predicates of `TASK-197`. A file attached to an unpublished organization document stays closed to others until it is published. `fileInUseSql` stands beside `filePublishedSql` inside the tombstone statement: removal is refused while a revision is proof that is not withdrawn on a `completed` step, or on an `active`, `in_review` or `failed` step of a run that is not `canceled`, or is attached to a published document, archived or not. To remove it, the person withdraws the proof or takes the attachment off first. The answer is `422 TRANSITION_REJECTED` with `file_in_use`, written like `file_published`. `isOwnLiveFileRevision` becomes an export. Turning a module off does not take away a download or a protection.
- **Depends On:** TASK-137
- **Done when:** (1) A document attachment, active proof and withdrawn proof are readable by each scope reader and `404` for an outsider and after leaving the team (`int:files-read-scope`). (2) A file of an organization draft is `404` for Staff and opens after publishing (`int:files-process`). (3) Removing proof of an active, waiting or completed step, or a file of a published document, also an archived one, is `422 file_in_use` and keeps the file; after withdrawing or detaching it works, and so does proof of the open step of a canceled run (`int:files-process`). (4) With `knowledge` and `workflows` off, downloads and the refusal stay the same (`int:files-process`). (5) The rule still binds one parameter and older file tests pass unchanged (`int:files-read-scope`, `int:files-access`).
- **Verification:** `int:files-read-scope`, `int:files-access`, `int:files-process`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `files-read-scope-tests`, `files-access-tests`, `files-process-tests`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A file is readable outside its record.
- **Rollback/Migration State:** Revert the commit.
- **Non-Scope:** The race of removal and completion (`TASK-140`), upload, public files, attachments API.
- **Escalation Conditions:** The read plan exceeds the budget test: add the condition per branch, do not widen the budget.

### TASK-202: Navigation, project More menu and empty routes
- **Requirement:** AC-17 (constraints: AC-14, `DEC-018`, `DEC-023`, `DEC-029`, `DEC-035`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-product-ux`, `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/api/modules.ts`, `apps/web/src/app/features/shell/**`, `apps/web/src/app/features/project-tabs/project-layout.tsx`, `apps/web/src/app/routes/{app.knowledge.index,app.knowledge.$documentId,app.workflows.index,app.workflows.$workflowId,app.workflows.runs.$runId,app.clients.index,app.clients.$clientId,app.requests,app.projects.$projectId.workflow,app.projects.$projectId.requests}.tsx`, `apps/web/src/app/routeTree.gen.ts`, `apps/web/tests/unit/{shell-nav-registry,project-more-tabs}.test.ts`, `apps/web/tests/e2e/{shell-navigation,client-layout-tabs,app-boot}.spec.ts`, `docs/evidence/task-202/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/**`, `apps/web/src/db/**`, `apps/web/src/lib/**`, `apps/web/drizzle/**`, `packages/**`
- **Canonical Contract Owners:** `ui.navigation`, `ui.project-tabs`
- **Accepted Invariants:** The only writer of the route tree and the shell in this batch. Entries follow `GET /modules`; Clients is absent for Staff. A module that is off has no entry and sends no request for its records. The ten routes decide in this order: `GET /modules` loads: skeleton; it failed: error with `Retry`; module off: `ShellNotFound`, for Staff on client routes too; Staff on a client route: the `403` state of `KP-R8` without a client request; otherwise the page, `ShellNotAvailableYet` until its task lands. The entries of Hybrid Messages and the Discussion tab stay where they are.
- **Depends On:** TASK-137
- **Visual Contract:** **Sidebar:** after Teams the group "Operations" (Workflows, Requests, Clients), then "Resources" (Knowledge), then Search and Settings; `SidebarGroupLabel`, 12 px; on the 48 px rail a separator and a tooltip per icon. Icons `Workflow`, `MessageSquarePlus`, `Building2`, `BookOpen`. **390 px:** the five bottom tabs stay; the More screen lists the groups with 44 px rows. **Project tabs:** a last item "More" opens a `DropdownMenu` with Workflow, Requests, Documents (Knowledge with this project chosen); on Workflow or Requests the trigger shows that name and the active underline; Documents leaves the project for `/app/knowledge?scopeType=project&projectId=<id>`. Each item is absent while its module is off. An empty group or menu is not rendered. While `GET /modules` loads nothing jumps; if it fails the groups stay absent and an open module page shows the error state. **Rejected if** a second navigation, a new color or a sideways page scroll appears.
- **Done when:** (1) `owner`, Director and Staff see exactly their entries at all four widths; switching a module off removes its entry at the next read and its direct URL is `ShellNotFound`; with all modules off no empty group and no `More` item is drawn; Staff on `/app/clients` read "You do not have access to clients.", and `ShellNotFound` while `clients` is off (`e2e:shell-navigation`). (2) `More` works with Enter, arrows and Escape, returns focus, holds only the items of modules that are on, and Documents opens the address above (`e2e:client-layout-tabs`). (3) A failed `GET /modules` keeps all older pages working, and an open module page shows the error with `Retry`, not `ShellNotFound` (`e2e:shell-navigation`). (4) Registry order and role lists are pinned (`unit:shell-nav-registry`, `unit:project-more-tabs`).
- **Verification:** `unit:shell-nav-registry`, `unit:project-more-tabs`, `e2e:shell-navigation`, `e2e:client-layout-tabs`, `e2e:app-boot`, `gate:shell`, `gate:client-layout`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `shell-nav-registry-unit`, `project-more-tabs-unit`, `shell-navigation-e2e`, `client-layout-tabs-e2e`, `app-boot-e2e`, `shell-ui-gate`, `client-layout-ui-gate`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A later task must edit the shell or the route tree.
- **Rollback/Migration State:** Not applicable: no data. Reverting the screen leaves records intact.
- **Non-Scope:** Page content, badges, a module settings page.
- **Escalation Conditions:** Messages changed the order of the groups: keep it and place Operations after Teams (Lane 2).

### TASK-205: Scope and people lists for pickers
- **Requirement:** AC-14 (constraints: AC-01, `DEC-028`)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `workers-best-practices`, `testing-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/resource-scopes.ts`, `apps/web/src/lib/permissions/scope-read.ts`, `apps/web/tests/helpers/isolation-routes-resource-scopes.ts`, `apps/web/tests/integration/resource-scope-api*.test.ts`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/worker/index.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `packages/shared/src/contracts/**`, `docs/openapi.json`
- **Canonical Contract Owners:** `api.resource-scopes`
- **Accepted Invariants:** `KP-R1` to `KP-R4`. The list shows only scopes the caller reads, sorted by name, with `canLead` and `acceptsWrites`, on request only one team and its projects (both lists empty when the caller cannot read that team); it says `truncated` and offers `q` instead of a second page. People are the active readers of one scope with ID, name and role. `canLead` is leadership of that scope (`KP-R1`), not the role. Both lists come from the predicates of `TASK-197`, not from `listProjects`.
- **Depends On:** TASK-137
- **Done when:** (1) Every persona gets exactly the scopes of `KP-R1`; a closed project has `acceptsWrites: false`, a Director outside a team does not get that team, and `canLead` is false for Staff everywhere and for a Director on a project they read without being in one of its teams (`int:resource-scope-api`). (2) People of a scope never include a suspended, removed or outside member, and the raw JSON holds no e-mail address (`int:resource-scope-api`). (3) People of a hidden and an absent team or project give the same `404`, also with a cursor made before leaving; in the catalogue the people route is `detail` and the list `collection`, without a hidden team or project in an outsider's answer (`int:resource-scope-api`, `int:cross-team-isolation`). (4) The 51st team sets `truncated` and is found with `q`; `teamId` leaves only that team and its projects, and a hidden or absent one gives the same two empty lists, also when the hidden team takes part in a project the caller reads (`int:resource-scope-api`).
- **Verification:** `int:resource-scope-api`, `int:cross-team-isolation`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `resource-scope-api-tests`, `cross-team-isolation-tests`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** A picker offers a scope or person the write then refuses.
- **Rollback/Migration State:** Revert the commit.
- **Non-Scope:** Screens, member administration.
- **Escalation Conditions:** More than 100 parameters are needed: change the query, not the limit.

### TASK-198: Inbox items of runs and requests
- **Requirement:** AC-14 (constraints: AC-01, AC-02, AC-18, `DEC-032` (6))
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `application-security`, `testing-engineering`, `admin-product-ux`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `packages/shared/src/contracts/inbox.ts`, `apps/web/src/lib/inbox/**`, `apps/web/worker/inbox.ts`, `apps/web/src/app/features/inbox/**`, `docs/openapi.json`, `apps/web/tests/integration/inbox-api*.test.ts`, `apps/web/tests/e2e/inbox-screen.spec.ts`, `docs/evidence/task-198/**`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/**`, `apps/web/worker/public-journey.ts`, `apps/web/worker/auth.ts`, `apps/web/drizzle/**`, `apps/web/src/db/**`, `apps/web/src/lib/permissions/**`
- **Canonical Contract Owners:** `domain.inbox-read`
- **Accepted Invariants:** `KP-R5`, `KP-R6`. List, count, mark-read and read-all show a new kind only while the source that `KP-R6` names for it is readable (`TASK-197`) and its module is on. Such an item has the optional fields `run` (ID, name, step) or `request` (ID, title) and a scope label; `project` is `null` when there is none. When the reader cannot see the project of a request, `project` and scope label are both `null` and the item says `projectHidden: true`. Mark-read of an item that is not listed for the reader is the `404` of an absent one and writes nothing. "Solved" follows the table of `KP-R6` and its `state_version` rule from current rows, inside the list statement. A token gets the older kinds only, in list and count. No new job and no reminder. A row opens `/app/workflows/runs/<run>?step=<step>` or `/app/requests?request=<request>`.
- **Depends On:** TASK-137, TASK-202
- **Visual Contract:** The present Inbox layout at 390, 768, 1366 and 1536 px with new labels: "Step assigned", "Approval requested", "Step returned", "Run failed", "New request", "Scope change to decide", "Request answered", "Scope change decided". The second line is the project, "Team <name>" or "Whole company"; a request with a hidden project has none.
- **Done when:** (1) Each of the 8 kinds appears and counts as unread. Each of the 6 kinds that ask for an action is solved by every event its row names, by a newer `state_version` and by a closed project, the step kinds also by a canceled run; the 2 updates are not solved by any of these (`int:inbox-api`). A second scope change on the same request does not reopen the item of the first; a moved request leaves the list of the former triage owner (`int:inbox-api`). (2) After leaving the team, item and count are gone, also through an old cursor, read-all does not mark the hidden row, and marking it alone is `404` without a write (`int:inbox-api`). (3) With the module off the items and their count are gone, marking one is `404`, read-all leaves them alone, and they come back unread when it is on (`int:inbox-api`). (4) A token sees neither item nor higher count (`int:inbox-api`). (5) A capturer who cannot see the project gets neither project nor team name in the raw JSON; `request_decided` stays, while both scope change kinds and `request_triage_requested` about that project are gone from list and count (`int:inbox-api`). (6) Both links reach their route (`TASK-202`), rows without a project show the scope label, and older rows look the same; rows of the new kinds come from an intercepted answer that passes the contract, because no API makes them yet (`e2e:inbox-screen`). (7) Submit, return, fail and retry in turn leave a person at most one open step item; a leader who submitted the second attempt has no open review item of the first; a former run owner has no open `workflow_run_failed`, also after a second failure. After a second round caused by the reader, who gets no new item, the first item stays solved: the `owner` submits the second attempt; the triage owner rejects the own scope change; a run owner fails a step again; a step person retries the own step. Ticks and `start_triage` solve nothing (`int:inbox-api`).
- **Verification:** `int:inbox-api`, `int:cross-team-isolation`, `e2e:inbox-screen`, `gate:inbox`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Regression Checks:** `inbox-api-tests`, `cross-team-isolation-tests`, `inbox-screen-e2e`, `inbox-ui-gate`, `openapi-check`, `typecheck`, `lint`, `project-check`
- **Reopen Conditions:** An item shows for someone who cannot open its source.
- **Rollback/Migration State:** Revert the commit; the rows stay.
- **Non-Scope:** Writing notices (each lane), e-mail, push, reminders.
- **Escalation Conditions:** The list plan leaves its budget test: split the count, do not drop a rule.

**Deferred hosted work (unchanged).**

### TASK-013: Staging environment, deploy workflow and smoke script
- **Requirement:** AC-19 (constraints: AC-20, DEC-006, DEC-012, DEC-030, `docs/spec/10` §Route and binding plan)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `wrangler`, `github-actions`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`, `scripts/**`, `OBSERVABILITY.md`, `docs/evidence/**`, `STATUS.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/wrangler.jsonc`, `.github/workflows/**`
- **Canonical Contract Owners:** `platform.environments`, `delivery.deploy`
- **Blocked by:** Completion of 100% local full-stack development across `Batches 01–08` (`DEC-030`), owner deploy approval, Cloudflare Billing page confirmation for Workers Paid (`DEC-012`), repository switch to PRIVATE (`DEC-006`)
- **Accepted Invariants:** Staging has its own Worker, D1, R2 and secrets; synthetic data only; preview and `workers.dev` hosts enforce the same routing and authorization; when hosted resources are created in this Final Deployment Phase, D1 and R2 provision in Asia-Pacific via `--location apac` (`locationHint: "apac-se"` if Durable Objects are adopted) and hosted `wrangler.jsonc` enables `observability.enabled: true` and `observability.traces.enabled: true` (`DEC-030`).
- **Depends On:** TASK-012
- **Regression Checks:** `staging-smoke`
- **Done when:** The staging smoke script exits 0 against staging for health, routing headers and a denied unauthenticated request.
- **Verification:** `scripts/staging-smoke.sh`
- **Reopen Conditions:** A staging binding or secret is shared with another environment.
- **Rollback/Migration State:** Staging only; teardown steps recorded in `docs/evidence/`.
- **Non-Scope:** Production
- **Escalation Conditions:** Plan limits or cost exceed the owner-approved budget.

### TASK-014: Remote MCP authorization (read-only)
- **Requirement:** AC-INT-09 (constraints: AC-INT-02, AC-18, DEC-004, DEC-010, DEC-027, DEC-030, `docs/spec/07` §MCP tools and transports)
- **Risk Level:** R3 (auth floor)
- **Job:** implementation
- **Capability:** `workers-best-practices`, `better-auth-security`, `application-security`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `apps/web/drizzle/**`, `packages/shared/**`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `apps/web/tests/integration/**`, `docs/evidence/**`, `DECISIONS.md`, `ARCHITECTURE.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/drizzle/**`
- **Canonical Contract Owners:** `integration.mcp`, `identity.oauth`
- **Blocked by:** TASK-013 (deferred to Final Deployment Phase per `DEC-030`; local `stdio`/localhost MCP grant & D1 revocation tests run locally during `Batch 05`)
- **Accepted Invariants:** The MCP endpoint and its OAuth metadata run inside the single Worker; grants and immediate next-request revocation are D1-backed with zero KV grace period across Web/CLI/MCP and proposal-only MCP guardrails (`403 FORBIDDEN` on high-risk actions per `DEC-027`); adopting a KV-backed OAuth provider or a second Worker requires a new `DECISIONS.md` entry first; negotiated protocol versions are recorded per tested client.
- **Depends On:** TASK-013
- **Regression Checks:** `mcp-auth-tests`
- **Done when:** Integration tests cover discovery, audience mismatch, revoked grant and scope denial; one pinned MCP client completes authenticated read-only calls against staging, recorded in `docs/evidence/`.
- **Verification:** `pnpm test --project integration mcp`
- **Reopen Conditions:** A tool call succeeds after grant revocation.
- **Rollback/Migration State:** Staging only
- **Non-Scope:** Write tools, local stdio bridge (Batch 05)
- **Escalation Conditions:** No supported client works with the single-Worker design.

### TASK-015: D1 + R2 restore rehearsal and cost estimate
- **Requirement:** AC-20 (constraints: `DEC-017`, `DEC-021`, `DEC-027`, `DEC-030`, `docs/spec/10` §Recovery and releases, §Observability and operating budget)
- **Risk Level:** R3
- **Job:** implementation
- **Capability:** `cloudflare`, `observability-engineering`
- **Execution Class:** precision
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `scripts/**`, `docs/evidence/**`, `OBSERVABILITY.md`, `docs/spec/12-acceptance-and-traceability.md`, `CODEMAP.md`
- **Protected Paths:** None
- **Canonical Contract Owners:** `operations.recovery`, `operations.cost`
- **Blocked by:** TASK-013 (deferred to Final Deployment Phase per `DEC-030`)
- **Accepted Invariants:** Restore targets an isolated database and bucket using the weekly encrypted D1 export, SHA-256 checksum manifest, and physical immutable copies of referenced active R2 objects (`DEC-017`, `DEC-021`, `DEC-027`); jobs and notifications stay paused; revoked credentials and share links stay revoked after restore; no external effect is replayed.
- **Depends On:** TASK-013
- **Regression Checks:** `restore-rehearsal`
- **Done when:** A timed restore of the encrypted D1 export, SHA-256 checksum manifest, and physical immutable R2 object copies is recorded against the accepted weekly backup policy (`12` weekly backups, `RPO <= 7 days`, `RTO <= 4 hours` per `DEC-017`, `DEC-021`, and `DEC-027`), and measured staging usage produces a monthly cost estimate the owner reviews.
- **Verification:** `scripts/restore-rehearsal.sh` against staging, evidence in `docs/evidence/`
- **Reopen Conditions:** Restore reactivates a revoked credential or link.
- **Rollback/Migration State:** Isolated copies only
- **Non-Scope:** Production backups
- **Escalation Conditions:** Recovery objectives cannot be met on the chosen plan.

Local Batches 02–08 in `docs/spec/09` get their contracts when the previous
batch reaches its last wave; `TASK-013`–`015` and `Batch 09` hosted release
gates execute in the Deferred Final Post-Development Deployment Phase
(`DEC-030`).

## Done

Finished task contracts are archived without renumbering in [`docs/archive/TASKS-2026-12-16.md`](docs/archive/TASKS-2026-12-16.md) (`TASK-010`), [`docs/archive/TASKS-2026-12-17.md`](docs/archive/TASKS-2026-12-17.md) (`TASK-001`, `TASK-016`, `TASK-017`, `TASK-018`), [`docs/archive/TASKS-2026-12-19.md`](docs/archive/TASKS-2026-12-19.md) (`TASK-020`, `TASK-011` skipped/retired, `TASK-021`–`TASK-030`), [`docs/archive/TASKS-2026-12-19-b.md`](docs/archive/TASKS-2026-12-19-b.md), [`docs/archive/TASKS-2026-12-20.md`](docs/archive/TASKS-2026-12-20.md) (Batch 00a: `TASK-019`, `TASK-002`–`TASK-009`, `TASK-012`), [`docs/archive/TASKS-2026-12-20-b.md`](docs/archive/TASKS-2026-12-20-b.md) (Batch 01 tranche A: `TASK-032`–`TASK-037`, `TASK-039`, `TASK-040`, `TASK-042`, `TASK-049`, `TASK-050`), [`docs/archive/TASKS-2026-12-20-c.md`](docs/archive/TASKS-2026-12-20-c.md) (Batch 01 tranche B: `TASK-038`, `TASK-041`, `TASK-043`–`TASK-048`, `TASK-051`–`TASK-053`), [`docs/archive/TASKS-2026-12-21.md`](docs/archive/TASKS-2026-12-21.md) (Batch 02 tranche A: `TASK-054`–`TASK-062`), [`docs/archive/TASKS-2026-12-22.md`](docs/archive/TASKS-2026-12-22.md) (Batch 02 tranche B: `TASK-063`–`TASK-075`), [`docs/archive/TASKS-2026-12-22-b.md`](docs/archive/TASKS-2026-12-22-b.md) (Batch 03 tranche A: `TASK-076`–`TASK-082`), [`docs/archive/TASKS-2026-12-22-c.md`](docs/archive/TASKS-2026-12-22-c.md) (Batch 03 tranche B1: `TASK-083`–`TASK-090`, `REPAIR-B03-LOWS`), [`docs/archive/TASKS-2026-12-23.md`](docs/archive/TASKS-2026-12-23.md) (Batch 03 tranche B2: `TASK-091`–`TASK-095`, `REPAIR-W36-DIALOG-BOX`, `REPAIR-TASK-ASSIGNEE-OVERFLOW`, `REPAIR-B03-VISUAL`, `REPAIR-B03-TIMELINE-DIALOG`), [`docs/archive/TASKS-2026-12-24.md`](docs/archive/TASKS-2026-12-24.md) (Batch 04 tranche A: `TASK-096`–`TASK-099`) and [`docs/archive/TASKS-2026-12-24-b.md`](docs/archive/TASKS-2026-12-24-b.md) (Batch 04 tranche B1: `TASK-100`–`TASK-105`), and [`docs/archive/TASKS-2026-12-27.md`](docs/archive/TASKS-2026-12-27.md) (`REPAIR-UI-GATE-CONCURRENCY`, Batch 05, Hybrid Messages part 1 up to `TASK-189`), and [`docs/archive/TASKS-2026-12-28.md`](docs/archive/TASKS-2026-12-28.md) (Hybrid Messages up to `TASK-120` and its repairs), and [`docs/archive/TASKS-2026-12-29.md`](docs/archive/TASKS-2026-12-29.md) (`TASK-121`).
