# Observability Contract — dotteam

Updated: 2026-12-20
Status: REQUIRED

Probe format:

```text
Probe: <name>|<url>|<expected-status>|<contains-or-TBD>|<max-latency-ms>
```

The expected status may be an exact code (`200`) or an inclusive range
(`200-299`). Every configured probe is mandatory. Use stable, non-secret public
endpoints only; private-network probes require an explicit local-test override.

Probe: app|TBD|200-399|TBD|2000
Probe: health|TBD|200-299|TBD|1000

No environment is deployed. The health probe will target the Worker route
`/api/health` planned for TASK-019. `Probe:` lines are reserved for
production and are filled in before the first production release; staging is
verified by `scripts/staging-smoke.sh` in TASK-013, which may add staging
runbook notes here but no `Probe:` line.
Probe targets for the client page must use a synthetic fixture link, never a
real share token.

## Recommended production probes

Add probes for database connectivity, background jobs, queue/worker health, or a
critical-error sentinel when the application exposes stable HTTP endpoints for
them. Keep vendor-specific credentials and query tokens out of this file.

Examples:

```text
Probe: database|https://example.com/health/db|200-299|ok|750
Probe: background-jobs|https://example.com/health/workers|200-299|ok|1000
Probe: critical-errors|https://example.com/health/errors|200-299|critical_errors=0|1000
```

## Runbook

Add an entry for each probe or alert whose failure needs
more than `RELEASE.md` Rollback-Command; when an entry becomes a fixed command
sequence, move it into a script and name the script.

```text
### <probe-name>
- Symptom and impact:
- Check: <command or URL>
- Mitigation:
- Rollback: RELEASE.md Rollback-Command; migration phase (expand/migrate/contract) and whether it reverses
- Escalation: <owner or provider status page>
```

### api-request-id (API error triage)
- Symptom and impact: a user or the SPA reports an API failure, typically 503 TEMPORARILY_UNAVAILABLE. Every /api/* and /mcp/* response carries a Worker-generated X-Request-Id header (a client-sent X-Request-Id is never reused), and every Worker-generated JSON error body carries the same value as requestId (the SPA exposes it as ApiError.requestId).
- Check: take requestId from the error body or the X-Request-Id response header and search the Worker logs for it. logFailure writes `<message> <requestId> <error message>` ("unhandled worker error", "auth gate failed closed", "file upload|tombstone|download failed closed"); worker/files.ts also logs "attached file revision has no object <requestId> <revisionId>" and "file object size differs from its revision <requestId> <revisionId>". Locally: the `pnpm run dev` console. After deployment (owner request, DEC-030): `wrangler tail --search <requestId>`. An unusable BETTER_AUTH_SECRET (missing, shorter than 32 characters after trimming, or the .dev.vars.example placeholder; the shared requireSecret rule) answers 503 on every /api/v1/* and /files/* route with "auth gate failed closed <requestId> BETTER_AUTH_SECRET …" and on /api/auth/* with "unhandled worker error <requestId> …", because createAuth refuses the secret before any handler runs. The "cursor key unavailable" line (no requestId) in src/lib/api/page-request.ts is defence in depth behind that gate.
- Mitigation: fix the cause named in the log line; for the secret case, set a valid BETTER_AUTH_SECRET (secrets-env locally, `wrangler secret put` after deployment) and retry.
- Rollback: RELEASE.md Rollback-Command; no migration involved.
- Escalation: owner; Cloudflare status page for platform-wide 5xx.

After user-visible downtime, data loss, or a manual rollback, add a short
blameless note to `BUILD-LOG.md`: impact, cause, fix, and the check that now catches it.
