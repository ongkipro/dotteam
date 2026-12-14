# 07 — API, CLI, MCP and AI Integration

[Back to index](../PRD.md)

All names and examples here are proposed contracts, not existing endpoints or executable commands. Implement shared schemas and permission tests before external writes.

## Service contract

Versioned API (candidate /api/v1), authenticated internal access; separate public snapshot read boundary. Cursor pagination, bounded filter and search, typed IDs, consistent timestamps and money, structured errors (code/message/requestId, optional fieldErrors, no sensitive internals). Mutation uses expected version when updating, idempotency key for retries and correlation ID. Return committed data and version, not optimistic success alone. HTTP semantics and MCP tool errors map to same domain errors. Unauthorized objects fail closed, with non-enumerating errors for sensitive resources.

Candidate operations: projects list/get/create/update, tasks list/get/create/transition, updates create/list, check-in submit, milestones verify, summaries read, workflow run/step, finance draft/read, asset read/assign, knowledge search, client draft/preview/publish/revoke, audit read. Exact paths, schema, auth and compatibility policy to be defined in implementation spec.

## CLI experience

```bash
# Illustrative commands
dotteam login
dotteam whoami
dotteam today
dotteam inbox
dotteam priorities
dotteam blockers
dotteam summary --weekly --format markdown
dotteam project list
dotteam project show DT-001
dotteam task list --mine --json
dotteam task show DT-104
dotteam task start DT-104
dotteam task submit DT-104
dotteam update create
dotteam checkin
dotteam workflow status
dotteam finance summary
dotteam expense draft
dotteam asset list
dotteam asset renewals
dotteam client preview DT-001
dotteam report weekly --format markdown
dotteam mcp serve --stdio
```

CLI follows GitHub CLI-style discoverability: help, consistent verbs, table/JSON/Markdown output, script-safe nonzero exit codes, no prompts in noninteractive mode, stable stdout for machine data and stderr for diagnostics. Sensitive values never echoed; use OS credential store or approved token mechanism. Login/logout/token revocation, scoped profile selection. Confirm consequential actions in interactive mode; scripts require explicit authorized flag where policy allows. CLI uses API rather than database credentials. If offline, show error/stale data explicitly; no silent queued financial mutations.

## MCP tools

| Domain | Proposed tools |
|---|---|
| Context | get_workspace_context, get_executive_summary, get_my_priorities |
| Project | list_projects, get_project_context, get_project_health, get_project_summary |
| Work | list_tasks, get_task, create_task, update_task, submit_for_review |
| Communication | post_project_update, submit_daily_checkin, list_blockers, get_daily_summary |
| Team | get_team_workload |
| Workflow | list_workflows, start_workflow, get_workflow_status, complete_step |
| Knowledge | search_knowledge, get_sop |
| Finance | get_financial_summary, get_project_finance, create_expense_draft |
| Assets | list_assets, get_asset, get_renewals |
| Client | draft_client_update, preview_client_update |
| Reports | get_weekly_summary, get_risk_summary, generate_report |

Tools MUST have explicit schemas, descriptions, scope, read/write and destructive classifications, bounded results, pagination, expected version/idempotency as appropriate and response provenance. No generic arbitrary SQL, shell, unrestricted URL fetch or admin tool. Tool descriptions and records are untrusted data; protect against instruction injection in project docs. Use resource subscriptions/notifications only when client supports them and permission checks remain intact.

Transport plan: local stdio via CLI for terminal clients (calls remote scoped API), remote Streamable HTTP for team agents on Cloudflare Workers. Evaluate Agents SDK createMcpHandler and documented OAuth authorization/resource-server flow; verify client compatibility. Never deploy the authless example for internal business tools. See [10 Cloudflare platform](10-cloudflare-platform.md). Candidate clients: Claude Code, Codex CLI, Gemini CLI, Cursor, Antigravity, Pi, DotAgent; verify actual versions/auth/transport separately. Do not promise compatibility before smoke tests.

Illustrative stdio configuration (client-specific syntax must be verified):
```json
{
  "mcpServers": {
    "dotteam": {
      "command": "dotteam",
      "args": ["mcp", "serve", "--stdio"]
    }
  }
}
```
Remote endpoint candidate: `https://app.<your-domain>/mcp`. Use scoped identity, not owner credentials. For remote connections evaluate OAuth-compatible authorization with supported clients; reject unknown origins, enforce TLS, rate limits, session expiry and token audience.

## Human and agent operations

Web, CLI and MCP read/write common authorized records. AI may retrieve task/project/SOP context, draft summaries, propose priorities, post authorized updates and submit work evidence. AI must not grant permissions, approve its own work/expenses, publish client snapshots, delete permanently or perform financial decisions by default. Manager reviews suggested changes. Human-specific approval requires independent actor and authenticated action; tool call is not approval.

GitHub flow: project/task links repo → start scoped task → branch/PR references → CI checks recorded as evidence → reviewer checks acceptance criteria → authorized completion. Verify signed webhook, dedup event, map repository/project, keep original URL and actor/source timestamps. CI green is evidence, not business acceptance. Do not expose private repository content to client page.

## Integration acceptance

1. Same task mutation from Web, CLI and MCP yields same validation, data version, audit and visibility.
2. Token revocation/expiry and cross-team unauthorized request fail in every transport.
3. Duplicate mutation/event does not create duplicate records.
4. Conflict returns actionable error and no lost update.
5. AI provider unavailable: core task/summary/finance still functional.
6. MCP tool cannot escalate its scope using an ID or malicious document.
7. Client publication requires human-approved snapshot; direct internal access denied.
8. Test JSON output, CLI errors, local stdio, remote auth and per-client smoke test before release.
