# TASK-121: hybrid continuity and fallback

Revision: main `6dec9d3` with the `TASK-121` patch (both specs, this folder). Local Vite preview of one build, real Worker, local D1, synthetic people. Nothing hosted was used.

- Walk: [`hybrid-continuity.spec.ts`](../../../apps/web/tests/e2e/hybrid-continuity.spec.ts), one story in which every test continues the one before it. Gate group `hybrid-continuity`.
- Rollback: [`hybrid-continuity-rollback.spec.ts`](../../../apps/web/tests/e2e/hybrid-continuity-rollback.spec.ts). Gate group `hybrid-continuity-rollback`.
- Run of both specs and both gates on their final text: walk 13 of 13 tests passed, rollback 7 of 7, the six `messages-off*` specs 6 of 6 (`DOTTEAM_E2E_MESSAGES=off`); gate `hybrid-continuity` 60 of 60 pages PASS, gate `hybrid-continuity-rollback` 42 of 42 PASS. Eight deliberate faults in the product (four per spec) each made a test of these specs fail.
- Screens: [`screens/`](screens/) at 390, 1366 and 1536 px. Measurements: [`rooms.json`](rooms.json), written by [`measure-rooms.mjs`](measure-rooms.mjs).

## Fixture

- **Story** (walk): the Owner, a lead (Director), Sari and Bima (Staff), an outsider who is only in the second team, a leaver who is in both, and a newcomer who is invited during the walk. Two teams share one active project. One channel with a long name, one project discussion, one thread.
- **Garden** (rollback): the Owner, a lead, a reader and a helper. One team, one project, a channel, a discussion, a thread, two mentions, two saves, read progress, a followed thread and a task made from a message.

## The 18 journeys

The names are those of [Workspace journeys](../../spec/12-acceptance-and-traceability.md#workspace-journeys). "Walk" is the test of `hybrid-continuity.spec.ts` whose title starts with the number. "In depth" names the specs that already prove the states and counterexamples of the journey; they run in the full suite. All rows are of that revision.

| # | Journey | Result | Fixture and test | In depth | Artifact |
|---|---|---|---|---|---|
| 01 | Invite → sign in → first workspace | Verified with evidence | Story, walk "01, 03" | `session-auth-pages`, `messages-shell` | `screens/room-list-*.png` |
| 02 | Overview → today's priorities → task → return | Verified with evidence | Story, walk "02, 07, 08, 17, 18" | `workspace-attention` | `screens/overview-*.png` |
| 03 | Messages → room → thread → reply | Verified with evidence | Story, walk "01, 03" | `messages-shell`, `messages-thread` | `screens/thread-*.png` |
| 04 | Message → task → assign → request review | Verified with evidence | Story, walk "04, 09" | `message-task-bridge` | `screens/task-from-message-*.png` |
| 05 | Inbox mention → exact reply → Back | Verified with evidence | Story, walk "05, 16" | `messages-thread` | `screens/inbox-messages-*.png` |
| 06 | Project → discussion → decision → update | Verified with evidence | Story, walk "06" | `messages-thread`, `project-updates-screen` | `screens/room-*.png` |
| 07 | Task → blocker → escalation → resolution | Verified with evidence | Story, walk "02, 07, 08, 17, 18" | `task-collab-screen` | `screens/task-from-message-*.png` |
| 08 | Handover → changes → acknowledgment → resume | Verified with evidence | Story, walk "02, 07, 08, 17, 18" | `coordination-loop-exit` | `screens/task-from-message-*.png` |
| 09 | Task → ready evidence → review → changes → Done | Verified with evidence | Story, walk "04, 09" | `daily-loop-exit` | `screens/my-work-*.png` |
| 10 | Project → client preview → publish → revoke | Verified with evidence | Story, walk "10" | `client-journey-loop-exit` | the test itself: rendered text and raw body |
| 11 | Palette → scoped search → result → return | Verified with evidence | Story, walk "11, 12" | `workspace-shortcuts`, `message-search` | `screens/search-messages-*.png` |
| 12 | Save → resume original → remove | Verified with evidence | Story, walk "11, 12" | `message-task-bridge` | `screens/saved-*.png` |
| 13 | Team → eligible person → DM → project coordination | Deferred with target batch (`TASK-117`) | Story and one stored `dm` room, walk "13 deferred" | none | Direct messages are `TASK-117`, which is deferred. The test proves the fallback below. |
| 14 | Offline → reconnect → reconcile | Verified with evidence | Story, walk "14" | `messages-shell` | the test itself: stored rows and both screens |
| 15 | Permission revoked → safe exit | Verified with evidence | Story, walk "15" | `messages-shell`, `messages-thread`, `message-task-bridge` | the test itself: six screens and the API |
| 16 | Desktop → mobile → resume context | Verified with evidence | Story, walk "05, 16" | `messages-shell` | `screens/room-390.png` |
| 17 | Lead → workload → reassignment | Verified with evidence | Story, walk "02, 07, 08, 17, 18" | `workspace-attention` | `screens/team-*.png` |
| 18 | Director → project risk → intervention | Verified with evidence | Story, walk "02, 07, 08, 17, 18" | `workspace-attention` | `screens/overview-*.png` |

Three more tests belong to AC-29: an ended session leaves nothing of a room on the page and signing in returns to it; every screen of the story has no sideways scroll at 390, 768, 1366 and 1536 px, with Send free in room and thread; and the same at 200% zoom (683 x 384).

The 200% zoom check found a defect of the Messages screen: on arrival at 683 x 384 the composer of room and thread lay under the fixed tab bar, because the page kept a minimum height of 384 px. The walk scrolls the page before it looks, so it passes either way; the defect is repaired and proven separately in `REPAIR-MESSAGES-ZOOM` (`messages-zoom.spec.ts`).

## Rollback on the same database

One database, three servers of the same build: the features on, then every flag off, then on again.

- **Off, API.** `GET /api/v1/conversations/capabilities` answers `200` with all flags `false`. For a member, a lead and the Owner, each of the 17 operations of Messages (compared with `docs/openapi.json`), a discussion, a direct room, `/direct-messages` and a task request with only one of its two source fields answer the same `404` as an unknown route. No row of the database changes; only sessions may note their last use.
- **Off, screens.** Overview, My Work, Inbox, task detail, search, Team Workspace and project show their own content, and no entry, failure, message text or id of Messages. No request asks for a feature, no request fails, and every answer is read before the screen is left. Links kept from before show "This page is not available." and nothing of Messages either.
- **Off, palette.** Opened while off, the palette asks for no room, offers no option, link or button of Messages, and lists the project just opened among its recent items. This does not cover a room that was stored as recent before the switch: recent items are kept per browser origin, the off server runs on another port, so the test starts with none.
- **Off, work goes on.** Tasks are made and the Inbox is marked read; the rows of Messages and its unread alerts stay as they are.
- **On again.** The reader gets the same rooms, history, thread, saves, search hits, task source and audience as before, the message alerts are still unread, and all 17 operations work.

## Direct messages stay off

`capabilities` says `dms: false`. A stored `dm` room answers its own participant and the Owner on every room, message, save, audience and task route with the same `404` as an unknown room and an unknown route, and no row is written, no recorded read either. `POST /api/v1/conversations` with `kind: "dm"` is `422` while rooms are on, because the contract has no such kind (`HM-R2` step 3), and `404` while they are off. Lists and search leave the room out. No button, link or text on Messages, Team Workspace or in the palette offers a direct message, and the primary navigation still holds every earlier entry.

## Freshness and local p95

Measured by [`measure-rooms.mjs`](measure-rooms.mjs) into [`rooms.json`](rooms.json): the built Worker in local `workerd` with local D1 and the client on the same machine, one organization with 10 teams, 50 people, 100 projects, 130 rooms and 50,000 messages. The test queue pinned the job to four cores (8 of the 32 logical CPUs) and ran nothing beside it. 100 requests per route after one that is not counted; no request failed. Local numbers say nothing about the network of a hosted region.

| What | p95 here | Budget (`TASK-110`, spec 08) | `TASK-119` |
|---|---|---|---|
| Room list (20 rows / 100 rows) | 21.4 / 35.0 ms | read 750 ms | not measured |
| Room, newest messages, around a message, thread | 13.6, 14.0, 14.4, 14.0 ms | read 750 ms | not measured |
| Saved messages, task source, task audience | 13.2, 11.8, 12.5 ms | read 750 ms | not measured |
| Inbox filtered to messages, unread count | 15.8, 14.9 ms | read 750 ms | not measured |
| Message search (every room, one team, Owner) | not measured again | read 750 ms | 51.5 to 59.9, 15.4, 40.2 ms |
| Mark a room read, save, task from a message | 15.5, 15.1, 27.9 ms | mutation 1,500 ms | not measured |
| Send a message | not measured again | mutation 1,500 ms | 9.1 ms |
| 20 sessions refreshing list, room and history with a pause of about 1 s | 64.9 ms (300 requests) | read 750 ms | search under the same load: 71 ms |
| Sent to read by another person (send, then list and history) | 51.2 ms, 25 of 25 on the first read | freshness 30 s | sent to found in search: 59.6 ms, 50 of 50 |

Freshness on screen is the refresh interval of the client: an open room, its list and the Inbox read again every 25 s (`MESSAGE_FRESHNESS_SECONDS` minus 5) while the page is visible, and again when a hidden page becomes visible (`comeBack` in the specs). With a server path of about 50 ms, another person's message shows within about 25 s, inside the 30 s budget. `TASK-119` found one case over budget, searches without a pause from 20 sessions (p95 921.7 ms), which the screen avoids by waiting for the typing to stop; the room routes above were not affected. FTS5 and sockets stay unneeded.

## Open

- **A search address of digits only is dropped.** The router reads a page address such as `/app/search?q=11865525` (only digits, or a form like `1e5…`) as a number, and the search page then starts empty. Addresses that the app writes itself are quoted and work. Found by this walk when its random token had only digits; the specs now start their token with a letter. A product repair with its own test for digits follows after this gate.
