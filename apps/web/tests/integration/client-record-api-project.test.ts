import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CLIENT_NOT_LINKABLE_MESSAGE } from "../../src/lib/clients/project-client";
import { expectApiError } from "../helpers/api-envelope";
import {
  ONE_COMMAND,
  archiveClient,
  clientOf,
  committed,
  clientPath,
  createClient,
  linkCommitted,
  linkProject,
  recordOf,
  recordPath,
  refused,
  refusedAfter,
  resetClientRows,
  rowsWritten,
  runSql,
  send,
  setupClientFixture,
  switchClients,
  writesNothing,
  type SendOptions,
} from "../helpers/client-record-fixture";
import { writeTogether } from "../helpers/conversation-race";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { readRows } from "../helpers/db-process-rows";

// TASK-141 (AC-14, DEC-040 (4), `B06-L1-12`): the client of a project, read by
// every reader of the project and changed by those who lead it.

const messages = [expect.any(String)] as string[];
const NOT_LINKABLE = { fieldErrors: { clientId: [CLIENT_NOT_LINKABLE_MESSAGE] } };
const CLOSED = { reason: "PROJECT_CLOSED" };
const { shared, delivery, designPrivate, ops, archive } = COORD_PROJECTS;
let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupClientFixture();
}, 60_000);
beforeEach(resetClientRows);

const put = (member: CoordinationApiMember, projectId: string, clientId: string | null, expectedVersion = 1, options?: SendOptions) =>
  send(member, "PUT", recordPath(projectId), { clientId, expectedVersion }, options);
const projectRow = async (id: string) =>
  (await readRows<{ client_id: string | null; version: number }>("SELECT client_id, version FROM project WHERE id = ?", id))[0];

describe("reading the client of a project", () => {
  it("gives a leader the client and what they may do, Staff the name, and others the 404 of an absent project", async () => {
    const client = await createClient(people.owner, "Known client", { notes: "Hidden notes", servicePackage: "Hidden package" });
    await linkProject(people.owner, shared, client.id);
    const leader = (link: boolean) => ({
      ok: true,
      access: "leader",
      client: { id: client.id, name: "Known client", status: "active" },
      allowedActions: { link, unlink: link },
    });
    const reader = { ok: true, access: "staff", client: { name: "Known client" }, allowedActions: { link: false, unlink: false } };
    for (const member of [people.owner, people.deliveryDirector, people.designCto]) expect(await recordOf(member, shared)).toEqual(leader(true));
    for (const member of [people.deliveryStaff, people.designStaff, people.dualStaff]) expect(await recordOf(member, shared)).toEqual(reader);
    // A project that is hidden stays hidden when it has a client.
    await runSql("UPDATE project SET client_id = ? WHERE id IN (?, ?)", client.id, designPrivate, archive);
    const bodies = new Set<string>();
    for (const [member, projectId] of [
      [people.designCto, archive],
      [people.opsStaff, shared],
      [people.opsStaff, "absent-project"],
      [people.owner, "absent-project"],
      [people.deliveryDirector, designPrivate],
      [people.deliveryDirector, ops],
      [people.owner, "x".repeat(1500)],
      [people.deliveryStaff, "\u{1f600}".repeat(100)],
    ] as const) {
      bodies.add(await refused(() => send(member, "GET", recordPath(projectId)), 404, "NOT_FOUND"));
    }
    expect(bodies.size).toBe(1);

    // A project without a client.
    expect(await recordOf(people.owner, ops)).toEqual({ ok: true, access: "leader", client: null, allowedActions: { link: true, unlink: false } });
    expect(await recordOf(people.opsStaff, ops)).toEqual({ ...reader, client: null });
    // Accountable for the project without leading it: read, no action. The role decides what is told.
    await runSql("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.deliveryDirector, designPrivate);
    expect(await recordOf(people.deliveryDirector, designPrivate)).toEqual(leader(false));
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    expect(await recordOf(people.deliveryDirector, designPrivate)).toEqual(reader);
  });

  it("offers nothing for a closed project, and shows an archived client as it is", async () => {
    const client = await createClient(people.owner, "Stays linked");
    for (const id of [shared, delivery]) await linkProject(people.owner, id, client.id);
    await archiveClient(people.owner, client);
    const stays = { client: { id: client.id, name: "Stays linked", status: "archived" } };
    expect(await recordOf(people.owner, shared)).toMatchObject({ ...stays, allowedActions: { link: true, unlink: true } });
    await runSql("UPDATE project SET archived_at = '2026-12-01T00:00:00Z', archived_by_user_id = ? WHERE id = ?", people.owner.userId, shared);
    await runSql("UPDATE project SET lifecycle = 'canceled' WHERE id = ?", delivery);
    for (const id of [shared, delivery]) {
      expect(await recordOf(people.owner, id)).toMatchObject({ ...stays, allowedActions: { link: false, unlink: false } });
      expect(await recordOf(people.deliveryStaff, id)).toMatchObject({ client: { name: "Stays linked" } });
    }
  });
});

describe("changing the client of a project", () => {
  it("links, replaces and unlinks, in one command each, also to and from an archived client", async () => {
    const first = await createClient(people.owner, "First");
    const second = await createClient(people.owner, "Second");
    let answer = { version: 0 } as Awaited<ReturnType<typeof linkCommitted>>;
    for (const [member, client, version] of [
      [people.deliveryDirector, first, 1],
      [people.owner, second, 2],
      [people.designCto, null, 3],
    ] as const) {
      const written = await rowsWritten(async () => {
        answer = await linkCommitted(await put(member, shared, client?.id ?? null, version));
      });
      expect(written).toEqual({ ...ONE_COMMAND, project: 0 });
      expect(answer).toEqual({
        ok: true,
        access: "leader",
        client: client === null ? null : { id: client.id, name: client.name, status: "active" },
        allowedActions: { link: true, unlink: client !== null },
        version: version + 1,
        mutationId: expect.any(String) as string,
      });
      expect(await projectRow(shared)).toEqual({ client_id: client?.id ?? null, version: version + 1 });
    }
    // The other row of the project stays as it was: no other column changed, and no client row either.
    expect(await clientOf(people.owner, first.id)).toEqual(first);
    await linkProject(people.owner, shared, first.id);
    await archiveClient(people.owner, first);
    expect((await linkProject(people.owner, shared, null)).client).toBeNull();
  });

  it("refuses an archived, an absent and an over-long client with the same error, also the archived one it has", async () => {
    const archived = await archiveClient(people.owner, await createClient(people.owner, "Archived"));
    for (const id of [archived.id, "absent-client", "x".repeat(128), "\u{1f600}".repeat(100)]) {
      await refused(() => put(people.owner, shared, id), 422, "VALIDATION_FAILED", NOT_LINKABLE);
    }
    await runSql("UPDATE project SET client_id = ? WHERE id = ?", archived.id, shared);
    await refused(() => put(people.owner, shared, archived.id), 422, "VALIDATION_FAILED", NOT_LINKABLE);
  });

  it("refuses a client that was archived between check and write", async () => {
    const client = await createClient(people.owner, "Late");
    const close = async () => archiveClient(people.designCto, client);
    await refusedAfter(close, (DB) => put(people.owner, shared, client.id, 1, { DB }), 422, "VALIDATION_FAILED", NOT_LINKABLE);
    expect(await projectRow(shared)).toEqual({ client_id: null, version: 1 });
  });

  it("writes nothing when the project has that client already, or none", async () => {
    const client = await createClient(people.owner, "Same");
    await writesNothing(async () => {
      expect(await linkCommitted(await put(people.owner, shared, null))).toMatchObject({ client: null, version: 1, mutationId: null });
    });
    await linkProject(people.owner, shared, client.id);
    await writesNothing(async () => {
      expect(await linkCommitted(await put(people.owner, shared, client.id, 2))).toMatchObject({ client: { id: client.id }, version: 2, mutationId: null });
    });
    await refused(() => put(people.owner, shared, client.id, 1), 409, "VERSION_CONFLICT");
    await runSql("UPDATE project SET lifecycle = 'completed' WHERE id = ?", shared);
    await refused(() => put(people.owner, shared, client.id, 2), 422, "TRANSITION_REJECTED", CLOSED);
  });

  it("is refused in a closed project, after the version and before the client is judged", async () => {
    const client = await createClient(people.owner, "For closed ones");
    const archived = await archiveClient(people.owner, await createClient(people.owner, "Archived"));
    const closings = ["lifecycle = 'completed'", "lifecycle = 'canceled'", "archived_at = '2026-12-01T00:00:00Z', archived_by_user_id = owner_user_id"];
    for (const [index, closing] of closings.entries()) {
      await runSql("UPDATE project SET lifecycle = 'active', archived_at = NULL, archived_by_user_id = NULL, version = 1, client_id = NULL WHERE id = ?", shared);
      const close = () => runSql(`UPDATE project SET ${closing} WHERE id = ?`, shared);
      // Closed between check and write.
      await refusedAfter(close, (DB) => put(people.owner, shared, client.id, 1, { DB }), 422, "TRANSITION_REJECTED", CLOSED);
      for (const id of [client.id, archived.id, "absent-client", null]) {
        await refused(() => put(people.owner, shared, id), 422, "TRANSITION_REJECTED", CLOSED);
        await refused(() => put(people.owner, shared, id, 2), 409, "VERSION_CONFLICT");
      }
      await runSql("UPDATE project SET client_id = ? WHERE id = ?", client.id, shared);
      await refused(() => put(people.owner, shared, null), 422, "TRANSITION_REJECTED", CLOSED);
      expect((await projectRow(shared))?.version, String(index)).toBe(1);
    }
    await refused(() => put(people.deliveryDirector, archive, client.id), 422, "TRANSITION_REJECTED", CLOSED);
  });

  it("needs the lead of the project: 403 for its other readers, 404 for everybody else, whatever version and client they send", async () => {
    const client = await createClient(people.owner, "Not for them");
    await runSql("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.deliveryDirector, designPrivate);
    await runSql("UPDATE project SET client_id = ?", client.id);
    const forbidden = new Set<string>();
    const absent = new Set<string>();
    for (const clientId of [client.id, "absent-client", null]) {
      for (const version of [1, 9]) {
        for (const [member, projectId] of [
          [people.deliveryStaff, shared],
          [people.dualStaff, shared],
          [people.deliveryDirector, designPrivate],
          [people.deliveryStaff, archive],
        ] as const) {
          forbidden.add(await refused(() => put(member, projectId, clientId, version), 403, "FORBIDDEN"));
        }
        for (const [member, projectId] of [
          [people.opsStaff, shared],
          [people.designCto, delivery],
          // Closed and hidden is hidden.
          [people.designCto, archive],
          [people.opsStaff, archive],
          [people.deliveryDirector, ops],
          [people.owner, "absent-project"],
          [people.owner, "x".repeat(1500)],
        ] as const) {
          absent.add(await refused(() => put(member, projectId, clientId, version), 404, "NOT_FOUND"));
        }
      }
    }
    expect([forbidden.size, absent.size]).toEqual([1, 1]);
  });

  it("checks the request before the project", async () => {
    for (const projectId of [shared, "absent-project"]) {
      for (const [body, fields] of [
        [{ expectedVersion: 1 }, ["clientId"]],
        [{ clientId: "", expectedVersion: 0, extra: 1 }, ["clientId", "expectedVersion", "extra"]],
        [{ clientId: "x".repeat(129), expectedVersion: 1 }, ["clientId"]],
      ] as const) {
        const fieldErrors = Object.fromEntries(fields.map((field) => [field, messages]));
        for (const member of [people.owner, people.deliveryStaff]) {
          await refused(() => send(member, "PUT", recordPath(projectId), body), 422, "VALIDATION_FAILED", { fieldErrors });
        }
      }
      for (const member of [people.owner, people.deliveryStaff]) {
        await refused(() => put(member, projectId, null, 1, { key: null }), 422, "VALIDATION_FAILED", { fieldErrors: { idempotencyKey: messages } });
      }
    }
  });

  it("writes one of two links sent at once, and the other is a conflict", async () => {
    const clients = [await createClient(people.owner, "One"), await createClient(people.owner, "Two")];
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all(
        [people.deliveryDirector, people.designCto].map((member, index) => put(member, shared, clients[index]!.id, 1, { DB: databases[index]?.DB })),
      );
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = answers.findIndex(({ status }) => status === 200);
    await expectApiError(answers[1 - winner] as Response, 409, "VERSION_CONFLICT");
    expect(written).toEqual({ ...ONE_COMMAND, project: 0 });
    expect(await projectRow(shared)).toEqual({ client_id: clients[winner]!.id, version: 2 });
  });

  it.each([
    ["the role", 403, "FORBIDDEN", () => setMemberRole(COORD_USERS.deliveryDirector, "staff")],
    ["the team", 404, "NOT_FOUND", () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector)],
  ] as const)("is refused to a leader who loses %s between check and write", async (_what, status, code, lose) => {
    const client = await createClient(people.owner, "Lost right");
    await refusedAfter(lose, (DB) => put(people.deliveryDirector, shared, client.id, 1, { DB }), status, code);
  });
});

describe("a retried link", () => {
  it("gives the first version and mutation with the client as it is now", async () => {
    const client = await createClient(people.owner, "Retried");
    const first = await linkCommitted(await put(people.deliveryDirector, shared, client.id, 1, { key: "retried" }));
    await committed(await send(people.owner, "PATCH", clientPath(client.id), { name: "Renamed since", expectedVersion: 1 }));
    await linkProject(people.owner, shared, null);
    await linkProject(people.owner, shared, client.id);
    const retry = (projectId: string = shared, clientId: string | null = client.id) => put(people.deliveryDirector, projectId, clientId, 1, { key: "retried" });
    await writesNothing(async () => {
      expect(await linkCommitted(await retry())).toEqual({ ...first, client: { id: client.id, name: "Renamed since", status: "active" } });
    });
    for (const attempt of [() => retry(delivery), () => retry(shared, null)]) {
      await refused(attempt, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    }
    await runSql("UPDATE project SET lifecycle = 'completed' WHERE id = ?", shared);
    expect(await linkCommitted(await retry())).toMatchObject({ version: 2, allowedActions: { link: false, unlink: false } });
    await switchClients(0);
    const off = await refused(() => retry(), 404, "NOT_FOUND");
    expect(await refused(() => put(people.owner, shared, null, 1, { key: null }), 404, "NOT_FOUND")).toBe(off);
    await switchClients(1);
    // Out of the project, the receipt is not looked at.
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    expect(await refused(() => retry(), 404, "NOT_FOUND")).toBe(off);
  });

  it("tells somebody who is Staff now no more than Staff reads", async () => {
    const client = await createClient(people.owner, "Before the demotion");
    const { mutationId } = await linkCommitted(await put(people.deliveryDirector, shared, client.id, 1, { key: "demoted" }));
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    await writesNothing(async () => {
      const answer = await put(people.deliveryDirector, shared, client.id, 1, { key: "demoted" });
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({
        ok: true,
        access: "staff",
        client: { name: "Before the demotion" },
        allowedActions: { link: false, unlink: false },
        version: 2,
        mutationId,
      });
    });
  });
});
