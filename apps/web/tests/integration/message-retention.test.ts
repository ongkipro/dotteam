import { messageSearchResponseSchema } from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { ROOMS, conversationApi, insertMessages, readHistory, resetConversationRows, setupConversationFixture } from "../helpers/conversation-fixture";
import {
  COORD_TEAMS,
  removeTeamMembership,
  setMemberStatus,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { run } from "../helpers/db-mutation-conversation-fixture";
import { everyRow } from "../helpers/integrations-security-fixture";
import { runJobsScheduledTick } from "../helpers/jobs-fixture";
import { searchPath } from "../helpers/search-fixture";

// TASK-119 (AC-26, `HM-L1-02`, DEC-027): message search over the life of a
// message. Bodies are kept, so an old message stays findable for the members
// of its room; a person who left finds nothing, also after a restore once
// their revocation is applied; a message that is gone leaves no hit or count.

let fixture: CoordinationApiFixture;
let staff: CoordinationApiMember;
let dual: CoordinationApiMember;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupConversationFixture();
  ({ deliveryStaff: staff, dualStaff: dual } = fixture);
}, 60_000);

beforeEach(async () => {
  await env.DB.batch(["job_run", "mutation_receipt", "outbox_event"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  await resetConversationRows(fixture);
  await insertMessages([
    { id: "old", room: ROOMS.delivery, sequence: 1, body: "Comet of long ago", at: "2020-01-01T00:00:00Z" },
    { id: "old-reply", room: ROOMS.delivery, sequence: 2, root: "old", sender: dual.userId, body: "Comet answer", at: "2020-01-02T00:00:00Z" },
    { id: "archived", room: ROOMS.archived, sequence: 1, body: "Comet in the archive", at: "2020-01-03T00:00:00Z" },
  ]);
});

async function found(member: CoordinationApiMember) {
  const response = await conversationApi(member, searchPath({ q: "comet", type: "message" }));
  expect(response.status).toBe(200);
  const { items, count } = messageSearchResponseSchema.parse(await response.json());
  expect(count).toBe(items.length);
  return items;
}
const idsFor = async (member: CoordinationApiMember) => (await found(member)).map(({ messageId }) => messageId);
const ALL = ["archived", "old-reply", "old"];

describe("retention", () => {
  it("keeps every message through the cleanup job, which only removes ended rate windows", async () => {
    await run(
      `INSERT INTO conversation_rate_limit (bucket_kind, actor_id, scope_id, window_start, request_count, expires_at)
       VALUES ('message_send', ?, ?, '2020-01-01T00:00:00Z', 1, '2020-01-01T00:01:00Z')`,
      staff.userId,
      ROOMS.delivery,
    );
    const { message, conversation } = await everyRow();
    await runJobsScheduledTick();
    const after = await everyRow();
    expect(after.conversation_rate_limit).toEqual([]);
    expect([after.message, after.conversation]).toEqual([message, conversation]);
    expect(await idsFor(staff)).toEqual(ALL);
  });

  it("finds a message until it is gone, and then neither hit nor count is left", async () => {
    await run("INSERT INTO message_save (actor_id, message_id) VALUES (?, 'old-reply')", staff.userId);
    await run("DELETE FROM message_save");
    expect(await idsFor(staff)).toEqual(ALL);
    // As an approved removal would: there is no second copy of the text to clean.
    await run("DELETE FROM message WHERE id = 'old-reply'");
    expect(await idsFor(staff)).toEqual(["archived", "old"]);
  });
});

describe("offboarding and restore", () => {
  it("takes the messages from the person who left, not the person's messages from the room", async () => {
    await removeTeamMembership(COORD_TEAMS.delivery, dual.userId);
    expect(await idsFor(dual)).toEqual([]);
    await setMemberStatus(dual.userId, "suspended");
    await expectApiError(await conversationApi(dual, searchPath({ q: "comet", type: "message" })), 403, "FORBIDDEN");
    expect((await found(staff)).find(({ messageId }) => messageId === "old-reply")?.sender).toEqual({ id: dual.userId, name: dual.name });
  });

  /** Replaces every row of the database with those of `snapshot`, as `conversation-inbox.test.ts` does. */
  async function restore(snapshot: Awaited<ReturnType<typeof everyRow>>): Promise<void> {
    const tables = Object.entries(snapshot).filter(([name]) => name !== "R2 objects");
    await env.DB.batch([
      env.DB.prepare("PRAGMA defer_foreign_keys = on"),
      ...tables.map(([table]) => env.DB.prepare(`DELETE FROM "${table}"`)),
      ...tables.flatMap(([table, rows]) =>
        (rows as Record<string, unknown>[]).map((row) =>
          env.DB.prepare(
            `INSERT INTO "${table}" (${Object.keys(row).map((column) => `"${column}"`).join()}) VALUES (${Object.keys(row).map(() => "?").join()})`,
          ).bind(...Object.values(row)),
        ),
      ),
    ]);
  }

  it("stays denied once the revocations are applied to the restored snapshot, and works for the others", async () => {
    const revoke = async () => {
      await removeTeamMembership(COORD_TEAMS.delivery, dual.userId);
      await setMemberStatus(fixture.deliveryDirector.userId, "suspended");
    };
    const snapshot = await everyRow();
    await revoke();
    await restore(snapshot);
    expect(await everyRow()).toEqual(snapshot);
    // Why traffic stays closed until then.
    expect(await idsFor(dual)).toEqual(ALL);
    await revoke();
    expect(await idsFor(dual)).toEqual([]);
    await expectApiError(await conversationApi(fixture.deliveryDirector, searchPath({ q: "comet", type: "message" })), 403, "FORBIDDEN");
    // Restored rows need no index to be built again.
    expect(await idsFor(staff)).toEqual(ALL);
    expect((await readHistory(staff, ROOMS.delivery)).items.map(({ id }) => id)).toEqual(["old"]);
  });
});
