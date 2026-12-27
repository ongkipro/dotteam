# MCP client matrix (TASK-127)

Which MCP clients were run against `/mcp`, with which versions, and what they
negotiated. Recorded 2026-12-27 on a local Worker in `workerd` with synthetic
data. A client that was not run is `Not tested`; nothing here is inferred.

## Versions under test

Read from the installed packages by the test run, not from a manifest.

| Part | Version |
|---|---|
| `@modelcontextprotocol/client` | 2.6.0 |
| `@modelcontextprotocol/server` | 2.6.0 |
| `@modelcontextprotocol/core` | 2.6.0 |
| MCP server name and version | `dotteam` 1.0.0 |
| Protocol revision served | `2026-07-28` only |
| Node.js (CLI, stdio proxy and client) | 24.22.3 |
| `workerd` | 1.20261208.1 |
| `@cloudflare/vitest-plugin` | 1.11.3 |

## Results

The revision is the `MCP-Protocol-Version` header of every HTTP request and the
`supportedVersions` of the `server/discover` answer, both read on the wire. Each
row that ran is one entry of [`observed.json`](../task-127/observed.json), and
the test asserts its first request, revision, tool count and refusal.

| Client | Transport | Client setting | First request | Negotiated | Tools listed | Result |
|---|---|---|---|---|---|---|
| Official SDK client 2.6.0 | Streamable HTTP to `/mcp` | `versionNegotiation.mode: { pin: "2026-07-28" }` | `server/discover` | `2026-07-28` | 34 | Pass |
| Official SDK client 2.6.0 | Streamable HTTP to `/mcp` | `versionNegotiation.mode: "auto"` | `server/discover` | `2026-07-28` | 34 | Pass |
| Official SDK client 2.6.0 | Streamable HTTP to `/mcp` | none (the client's default) | `initialize` for `2025-11-25` | none | - | Refused as intended: HTTP 400, JSON-RPC `-32022` |
| Official SDK client 2.6.0 | `dotteam mcp serve --stdio` | `versionNegotiation.mode: { pin: "2026-07-28" }` | `server/discover` | `2026-07-28` | 34 | Pass |
| Official SDK client 2.6.0 | `dotteam mcp serve --stdio` | `versionNegotiation.mode: "auto"` | `server/discover` | `2026-07-28` | 34 | Pass |
| Official SDK client 2.6.0 | `dotteam mcp serve --stdio` | none (the client's default) | `initialize` for `2025-11-25` | none | - | Refused as intended: HTTP 400 from `/mcp`, JSON-RPC `-32022` at the client |
| Raw JSON-RPC lines | `dotteam mcp serve --stdio` | `_meta` with `2026-07-28` | `server/discover` | `2026-07-28` | 34 | Pass |
| Claude Code | any | - | - | - | - | Not tested |
| Codex CLI | any | - | - | - | - | Not tested |
| Gemini CLI | any | - | - | - | - | Not tested |
| MCP Inspector | any | - | - | - | - | Not tested |
| Any other external client | any | - | - | - | - | Not tested |

A client must speak `2026-07-28`. The official client does so only when
`versionNegotiation` is set: without it, version 2.6.0 still starts with the
2025 handshake, which `/mcp` refuses on purpose.

## What else ran with these clients

The pinned client sent every tool over both transports and got the record,
version, audit row and refusal of the web API and, where the command exists, of
the `dotteam` binary. Replay, conflict, race, dry-run, revocation and stdout
checks are in the same suite:

- [Command parity](../../../apps/web/tests/integration/cli-mcp-parity.test.ts)
- [Retries, races, dry runs and revocation](../../../apps/web/tests/integration/cli-mcp-parity-safety.test.ts)
- [Stdout of the stdio proxy and this matrix](../../../apps/web/tests/integration/cli-mcp-parity-stdio.test.ts)

## Repeat

```bash
DOTTEAM_PARITY_EVIDENCE=1 heavy-run --lock dotteam-env -- pnpm test --project integration cli-mcp-parity
```

The variable only adds one step: the run writes its raw observations to
`observed.json`, the source of the tables above.
