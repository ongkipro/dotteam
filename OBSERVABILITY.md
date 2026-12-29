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

### public-journey-unavailable (/p/* 503)
- Symptom and impact: a client link answers the neutral 503 page "This page is temporarily unavailable". No project, client or asset data is exposed. Every /p/* response (404, 503 and served pages) carries a fresh Worker-generated X-Request-Id; a client-sent value is never echoed. A 404 is the neutral denial for every unknown, malformed or wrong-method request and is not logged.
- Check: take X-Request-Id from the 503 response and search the Worker logs for `public journey unavailable <requestId>`. The line holds only that label and the request id, never the URL, path, token or error text, so correlate by time with D1 and R2 status. Never ask a client to send the link itself. A stored payload that fails `clientSnapshotSchema`, or a `publication_cadence_days` above 30, also gives this 503 for that project only.
- Mitigation: restore the failing dependency or fix the handler, then reload the page.
- Rollback: RELEASE.md Rollback-Command; no migration involved.
- Escalation: owner; Cloudflare status page for D1/R2 incidents.

### public-media-missing (/p/* deliverable 404 with a log line)
- Symptom and impact: a published image or PDF does not load; the client gets the neutral 404 while the page still renders. No data is exposed.
- Check: search the Worker logs for `public media object missing <requestId>`: the R2 object of a live, published revision is absent or its size differs from `file_revision.byte_size`. The line holds only the label and request id; find the file by time and by comparing the publication's `client_publication_asset` revisions with R2. An ordinary denial is never logged.
- Mitigation: restore the object under the same key, or withdraw the deliverable so the page shows the unavailable card.
- Rollback: RELEASE.md Rollback-Command; no migration involved.
- Escalation: owner; Cloudflare status page for R2 incidents.

### scheduled-jobs (job_run failures)
- Symptom and impact: a `job_run` row ends `failed` (`GET /api/v1/jobs` as `owner` shows `lastRun.status = "failed"`), outbox events stay `pending` or reach `failed`, handover escalations or upload/retention cleanup stop advancing. No user data is lost: every job is idempotent and resumes on the next tick.
- Check: `GET /api/v1/jobs` (owner session); Worker logs for "job <name> aborted", "outbox dispatch failed <eventId>", "outbox event with an unknown resource type", "handover escalation failed <handoverId>", "orphan cleanup: <n> R2 delete(s) failed"; D1 `SELECT status, COUNT(*) FROM outbox_event GROUP BY status`.
- Mitigation: fix the logged cause, then `POST /api/v1/jobs/<jobName>/run` as `owner`; an outbox event marked `failed` after 5 attempts needs a code fix (it is never retried automatically). An R2 outage only delays orphan cleanup (rows are kept until their object is deleted).
- Rollback: RELEASE.md Rollback-Command; no migration involved (tables from 0006).
- Escalation: owner; Cloudflare status page for D1/R2 incidents.

### scoped-reads (search and coordination reads)
- Symptom and impact: `GET /api/v1/search`, `/team-workspaces*`, `/calendar`, `/weekly-summary` or `/checkins/missing` answers 503; the read fails closed and exposes no data.
- Check: search the Worker log for `unhandled worker error <requestId>`; the message `scoped read binds N parameters, above the D1 limit of 100` means a scoped read gained parameters that grow with data.
- Mitigation: fix the statement in `src/lib/search` or `src/lib/coordination` so its parameter count stays fixed; never raise the limit.
- Rollback: RELEASE.md Rollback-Command; no migration involved.
- Escalation: owner.

### mcp-endpoint (an MCP client cannot connect or a tool refuses)
- Symptom and impact: a client reports a protocol, authorization or tool error. The web app and REST keep working.
- Check: HTTP 401 is a missing, expired or revoked token; 403 a token without MCP transport; 400 usually a client that does not speak protocol revision `2026-07-28`; 413 a body over 1 MiB. A tool error with `FORBIDDEN` means the name is unknown, outside the token's scope or not allowed for the member's role; the answer does not say which. Failures inside the Worker log only the error name and request id.
- Mitigation: issue a token with transport `mcp` or `both` and the needed scopes; update the client; retry a write only with the same `idempotencyKey`.
- Rollback: answer 404 from the `/mcp` handler; no schema change. Revoking a token stops it on the next request.
- Escalation: owner.

### github-webhook (deliveries fail or attach nothing)
- Symptom and impact: GitHub shows red deliveries, or a pull request or check does not appear as candidate evidence. Tasks keep working; evidence can be added by hand.
- Check: Worker logs hold one line `github webhook delivery <requestId> <outcome>` per delivery. `not_configured` (503): `GITHUB_WEBHOOK_MASTER_SECRET` is unset or shorter than 32 characters. `bad_signature` (401): the secret in GitHub is not the mapping's. `not_found` (404): the mapping is revoked or its creator is no longer an active member. `payload_too_large` (413). `validation_failed` (422): headers or body are not a GitHub delivery, for example a form-encoded webhook. `failed` (503): D1 refused the batch and nothing was stored. For a 200 without evidence read `integration_receipt.outcome` by `delivery_id`: `ignored` (author, fork, URL, event, or no open task named), `out_of_order`, `duplicate`, `unmapped` (another repository).
- Mitigation: set the secret, copy the mapping's secret into GitHub again, choose content type `application/json`, or create a new mapping with an active member. Then use GitHub's Redeliver; a repeated delivery never adds a second row.
- Rollback: revoke the mapping or unset the master secret; stored evidence stays. No migration involved.
- Escalation: owner; GitHub status page for missing deliveries.

### conversation-reads (a room or its history does not open)
- Symptom and impact: room routes answer 404 for everyone, or 503 for the owner only. No other feature is affected.
- Check: 404 on every room route means `rooms` is missing from `HYBRID_MESSAGES`; `GET /api/v1/conversations/capabilities` shows the active names. 503 for the owner while members still read means that the insert of `conversation.oversight_read` fails: find `unhandled worker error <requestId>` and check writes to `audit_event`. 429 on `POST /api/v1/conversations` means that the leader opened 10 channels in this UTC hour; `Retry-After` gives the wait and `conversation_rate_limit` (`team_room_create`) holds the count. 429 on a send means that one person passed 30 messages a minute in one room (`message_send`). Missing message alerts in the Inbox: check the `rooms` flag, the person's current membership and `thread_subscription.choice` (`mute` stops reply alerts, not mentions). 409 on a thread subscription means a stale version: read it again.
- Mitigation: restore the flag, or the writes to `audit_event`; never bypass the record (`DEC-036`).
- Rollback: remove `rooms` from `HYBRID_MESSAGES`; records stay.
- Escalation: owner.

### message-task-bridge (a task cannot be made from a message, or saves are missing)
- Symptom and impact: 404, 409 or 422 on the audience, source or save routes. Tasks without a source are not affected.
- Check: 404 for everyone means `taskLinking` or `saves` is missing from `HYBRID_MESSAGES`. Repeated 409 means that the audience keeps changing: read it again and confirm. 422 on `sourceMessageId` can mean more than 250 people in one list.
- Mitigation: restore the flag; never bypass the audience check.
- Rollback: remove the flag; links and saves stay stored.
- Escalation: owner.

### message-search (message search is slow or finds nothing)
- Symptom and impact: searches for messages take long or answer 404 or 503. The other search types are not affected.
- Check: 404 for everyone means that `messageSearch` is missing from `HYBRID_MESSAGES`. 503 means that the D1 batch failed: find `unhandled worker error <requestId>`. When it is slow, run `apps/web/scripts/benchmark-message-search.mjs` locally and compare plans and p95 with `docs/evidence/task-119/message-search.json`.
- Mitigation: remove `messageSearch` from `HYBRID_MESSAGES`; rooms and messages keep working.
- Rollback: the same. After a restore apply the revocations before traffic opens; there is no search index to rebuild.
- Escalation: owner.

### messages-rollback (Messages turned off or on again)
- Symptom and impact: after `HYBRID_MESSAGES` changes, people miss rooms, or see a Messages entry or an error while it is off. Tasks, Inbox, search and projects keep working.
- Check: `GET /api/v1/conversations/capabilities` must list the intended flags; every other Messages route answers the unknown-route `404` while its flag is off. Turning a flag off deletes no row; unread message alerts stay unread and return with the flag.
- Mitigation: set the flags, restart the Worker (they are read at start), and reload open pages (an open page may keep its last capabilities answer; not measured in `TASK-121`). Never delete conversation rows to turn Messages off.
- Rollback: remove the flags from `HYBRID_MESSAGES`; every record comes back when they return (`hybrid-continuity-rollback.spec.ts`, `docs/evidence/task-121/summary.md`).
- Escalation: owner.

### workflow-runs (a run does not start, or a step does not move)
- Symptom and impact: 404, 409 or 422 on `/api/v1/workflow-runs` routes. Templates and tasks are not affected.
- Check: 404 on every run route for everyone, the `owner` too, means that the `workflows` module is off (`GET /api/v1/modules`). 409 on a start means that a newer version was published: read the template again. Repeated 409 on a step means that somebody else changed the run: read it again. 422 has a `reason`: `PROJECT_CLOSED`, `RUN_NOT_ACTIVE`, `STEP_NOT_CURRENT`, or missing proof or open ticks. A step whose person left shows `needsReassignment`. 503: find `unhandled worker error <requestId>`.
- Mitigation: switch the module on, or let a scope leader name another person; never edit run rows by hand.
- Rollback: switch the module off, then revert the commit. Runs stay stored.
- Escalation: owner.

After user-visible downtime, data loss, or a manual rollback, add a short
blameless note to `BUILD-LOG.md`: impact, cause, fix, and the check that now catches it.
