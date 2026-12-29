import { CLIENT_CONTACTS_MAX } from "@dotteam/shared/contracts/clients";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_DATES_MESSAGE, CLIENT_NAME_TAKEN_MESSAGE } from "../../src/lib/clients/client-commands";
import { CONTACT_LIMIT_MESSAGE } from "../../src/lib/clients/contact-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  CLIENTS,
  ONE_COMMAND,
  addContact,
  archiveClient,
  clientOf,
  clientPath,
  clientsOf,
  committed,
  contactCommitted,
  contactPath,
  createClient,
  directoryCommands,
  linkProject,
  recordPath,
  refused,
  refusedAfter,
  removalCommitted,
  resetClientRows,
  rowsWritten,
  runSql,
  send,
  sendCommand,
  setupClientFixture,
  switchClients,
  writesNothing,
  type Command,
} from "../helpers/client-record-fixture";
import { GUARDED_WRITE, beforeBatch, writeTogether } from "../helpers/conversation-race";
import { COORD_PROJECTS, COORD_USERS, setMemberRole, type CoordinationApiFixture } from "../helpers/coordination-fixture";
import { insertStatement, readRows } from "../helpers/db-process-rows";
import { everyRow } from "../helpers/integrations-security-fixture";

// TASK-141 (AC-14, AC-INT-04, DEC-025, DEC-040, DEC-041): the commands of the
// client directory and its contacts. Who gets which answer and what a leader
// reads is in `client-record-api-read.test.ts`, the client of a project in
// `client-record-api-project.test.ts`.

const messages = [expect.any(String)] as string[];
const NAME_TAKEN = { fieldErrors: { name: [CLIENT_NAME_TAKEN_MESSAGE] } };
const ARCHIVED = { reason: "CLIENT_ARCHIVED" };
let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupClientFixture();
}, 60_000);
beforeEach(resetClientRows);
afterEach(() => {
  vi.restoreAllMocks();
});

const clientRow = async (id: string) => (await readRows("SELECT * FROM client WHERE id = ?", id))[0];
const contactRow = async (id: string) => (await readRows("SELECT * FROM client_contact WHERE id = ?", id))[0];

/** Every text a log line can carry: nested values, and an error with its stack, cause and own fields. */
function textsOf(value: unknown, seen = new Set<unknown>()): string {
  if (typeof value !== "object" || value === null) return String(value);
  if (seen.has(value)) return "";
  seen.add(value);
  return Reflect.ownKeys(value)
    .map((key) => `${String(key)}=${textsOf(Reflect.get(value, key), seen)}`)
    .join(" ");
}

describe("a client with its contacts", () => {
  /** Everything a person types into a client or a contact, each text findable by its first word. */
  const CLIENT = {
    contractReference: "Refplant 2026/7",
    contractStartOn: "2026-01-05",
    contractEndOn: "2026-12-30",
    servicePackage: "Packplant monthly",
    scopeSummary: "Scopeplant\nsecond line",
    notes: "Noteplant",
  };
  const CONTACT = { roleTitle: "Roleplant lead", email: "mailplant@example.test", phone: "+62 811 5550 199" };
  const PLANTED = ["nameplant", "renamedplant", "refplant", "packplant", "scopeplant", "noteplant", "newnoteplant", "personplant", "otherplant", "roleplant", "newroleplant", "mailplant", "newmailplant", "5550", "7770"];

  it("goes through every command, and no typed text reaches audit, outbox, receipts or the log", async () => {
    const logged: unknown[][] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => void logged.push(parts));
    }
    const leader = people.deliveryDirector;
    const created = await committed(await send(leader, "POST", CLIENTS, { name: "  Nameplant   Ltd ", ...CLIENT }), 201);
    const id = created.client.id;
    expect(created).toEqual({
      ok: true,
      version: 1,
      mutationId: expect.any(String) as string,
      client: {
        id: expect.any(String) as string,
        name: "Nameplant   Ltd",
        status: "active",
        ...CLIENT,
        contacts: [],
        projects: [],
        allowedActions: { edit: true, archive: true, unarchive: false, addContact: true, editContact: true, removeContact: true },
        version: 1,
        updatedAt: expect.any(String) as string,
      },
    });
    expect(await clientRow(id)).toMatchObject({ name_normalized: "nameplant ltd", created_by_user_id: leader.userId, status: "active" });

    const edited = await committed(
      await send(leader, "PATCH", clientPath(id), { name: "Renamedplant", contractEndOn: null, notes: "Newnoteplant", expectedVersion: 1 }),
    );
    expect(edited.client).toEqual({
      ...created.client,
      name: "Renamedplant",
      contractEndOn: null,
      notes: "Newnoteplant",
      version: 2,
      updatedAt: expect.any(String) as string,
    });

    const added = await contactCommitted(await send(leader, "POST", clientPath(id, "/contacts"), { name: " Personplant ", ...CONTACT }), 201);
    expect(added).toEqual({
      ok: true,
      version: 1,
      mutationId: expect.any(String) as string,
      contact: { id: expect.any(String) as string, name: "Personplant", ...CONTACT, version: 1 },
    });
    const contactId = added.contact.id;
    const changed = await contactCommitted(
      await send(leader, "PATCH", contactPath(id, contactId), {
        name: "Otherplant",
        roleTitle: "Newroleplant",
        email: "newmailplant@example.test",
        phone: "7770",
        expectedVersion: 1,
      }),
    );
    expect(changed).toMatchObject({
      version: 2,
      contact: { id: contactId, name: "Otherplant", roleTitle: "Newroleplant", email: "newmailplant@example.test", phone: "7770", version: 2 },
    });
    expect((await clientOf(leader, id)).contacts).toEqual([changed.contact]);

    await linkProject(leader, COORD_PROJECTS.delivery, id);
    const archived = await archiveClient(leader, await clientOf(leader, id));
    await committed(await send(leader, "POST", clientPath(id, "/unarchive"), { expectedVersion: archived.version }));

    expect(await removalCommitted(await send(leader, "DELETE", contactPath(id, contactId), { expectedVersion: 2 }))).toEqual({
      ok: true,
      id: contactId,
      status: "removed",
    });
    // The row stays, without a value of the person.
    expect(await contactRow(contactId)).toMatchObject({ client_id: id, status: "removed", name: "Removed contact", role_title: "", email: "", phone: "", version: 3 });
    expect((await clientOf(leader, id)).contacts).toEqual([]);

    // A refused and a failed command log nothing of it either.
    await expectApiError(await send(leader, "POST", CLIENTS, { name: "Renamedplant", ...CLIENT }), 422, "VALIDATION_FAILED", NAME_TAKEN);
    const open = await clientOf(leader, id);
    const person = { name: "Personplant", ...CONTACT };
    await expectApiError(await send(leader, "PATCH", clientPath(id), { ...CLIENT, expectedVersion: 1 }), 409, "VERSION_CONFLICT");
    await expectApiError(await send(leader, "PATCH", contactPath(id, contactId), { ...person, expectedVersion: 3 }), 404, "NOT_FOUND");
    for (const [method, path, body] of [
      ["POST", CLIENTS, { name: "Nameplant", ...CLIENT }],
      ["PATCH", clientPath(id), { name: "Nameplant", notes: "Noteplant", expectedVersion: open.version }],
      ["POST", clientPath(id, "/contacts"), person],
    ] as const) {
      const failing = beforeBatch(GUARDED_WRITE, () => Promise.reject(new Error("D1_ERROR: synthetic failure")));
      await expectApiError(await send(leader, method, path, body, { DB: failing.DB }), 503, "TEMPORARILY_UNAVAILABLE");
      expect(failing.fired()).toBe(true);
    }
    expect(logged.length).toBeGreaterThan(0);

    const audit = await readRows<{ action: string }>("SELECT action FROM audit_event ORDER BY rowid");
    const actions = [
      "client.created",
      "client.updated",
      "client_contact.created",
      "client_contact.updated",
      "project.client_changed",
      "client.archived",
      "client.unarchived",
      "client_contact.removed",
    ];
    expect(audit.map(({ action }) => action)).toEqual(actions);
    const tables = await everyRow();
    for (const table of ["audit_event", "outbox_event", "mutation_receipt"]) {
      expect(tables[table], table).toHaveLength(actions.length);
    }
    const texts = {
      written: JSON.stringify([tables.audit_event, tables.outbox_event, tables.mutation_receipt]).toLowerCase(),
      logged: textsOf(logged).toLowerCase(),
    };
    for (const planted of PLANTED) {
      expect(texts.written, planted).not.toContain(planted);
      expect(texts.logged, planted).not.toContain(planted);
    }
    // Personal data stands in `client_contact` only, and after the removal nowhere.
    const everything = JSON.stringify(tables).toLowerCase();
    for (const personal of ["personplant", "otherplant", "roleplant", "mailplant", "5550", "7770"]) {
      expect(everything, personal).not.toContain(personal);
    }
  });

  it("needs a name only, and keeps an empty text empty", async () => {
    const client = await createClient(people.owner, "Bare");
    expect(client).toMatchObject({ contractReference: "", contractStartOn: null, contractEndOn: null, servicePackage: "", scopeSummary: "", notes: "" });
    expect(await addContact(people.owner, client.id, "Bare person")).toMatchObject({ roleTitle: "", email: "", phone: "" });
  });

  it("names only the columns that an edit changed", async () => {
    const client = await createClient(people.owner, "Columns", { notes: "Old" });
    const contact = await addContact(people.owner, client.id, "Person", { phone: "1" });
    await committed(await send(people.owner, "PATCH", clientPath(client.id), { name: "Columns", notes: "New", expectedVersion: 1 }));
    await contactCommitted(await send(people.owner, "PATCH", contactPath(client.id, contact.id), { name: "Person", phone: "2", expectedVersion: 1 }));
    const outbox = await readRows<{ payload_json: string }>("SELECT payload_json FROM outbox_event WHERE event_type LIKE '%.updated' ORDER BY rowid");
    expect(outbox.map(({ payload_json }) => JSON.parse(payload_json) as unknown)).toEqual([
      { columns: ["notes"], children: [] },
      { columns: ["phone"], children: [] },
    ]);
  });

  it("checks the request of every command first", async () => {
    const { id } = await createClient(people.owner, "Shapes");
    const contact = await addContact(people.owner, id, "Person");
    // Also for somebody who is no leader, and before an id is looked at.
    for (const [clientId, contactId] of [
      [id, contact.id],
      [id, "absent-contact"],
      ["absent-client", "absent-contact"],
    ] as const) {
      const wrong: [Command, string[]][] = [
        [["POST", CLIENTS, { name: " ", extra: 1 }], ["extra", "name"]],
        [["POST", CLIENTS, { name: "x".repeat(121), notes: "x".repeat(4001) }], ["name", "notes"]],
        [["POST", CLIENTS, { name: "Dates", contractStartOn: "2026-02-02", contractEndOn: "2026-02-01" }], ["contractEndOn"]],
        [["PATCH", clientPath(clientId), { expectedVersion: 1 }], ["body"]],
        [["PATCH", clientPath(clientId), { notes: "x" }], ["expectedVersion"]],
        [["POST", clientPath(clientId, "/archive"), {}], ["expectedVersion"]],
        [["POST", clientPath(clientId, "/unarchive"), { expectedVersion: 0 }], ["expectedVersion"]],
        [["POST", clientPath(clientId, "/contacts"), { name: "Person", email: "no address" }], ["email"]],
        [["PATCH", contactPath(clientId, contactId), { expectedVersion: 1 }], ["body"]],
        [["DELETE", contactPath(clientId, contactId), { expectedVersion: 1, reason: "x" }], ["reason"]],
      ];
      for (const member of [people.owner, people.deliveryStaff]) {
        for (const [command, fields] of wrong) {
          const fieldErrors = Object.fromEntries(fields.map((field) => [field, messages]));
          await refused(() => sendCommand(member, command), 422, "VALIDATION_FAILED", { fieldErrors });
        }
        for (const command of Object.values(directoryCommands(clientId, contactId))) {
          await refused(() => sendCommand(member, command, { key: null }), 422, "VALIDATION_FAILED", { fieldErrors: { idempotencyKey: messages } });
        }
      }
    }
  });
});

describe("the name of a client", () => {
  it("is used by one active client, whatever its case and spaces", async () => {
    const first = await createClient(people.owner, "Taken Name");
    const second = await createClient(people.designCto, "Second");
    const taken = "  TAKEN    name";
    await refused(() => send(people.designCto, "POST", CLIENTS, { name: taken }), 422, "VALIDATION_FAILED", NAME_TAKEN);
    await refused(() => send(people.designCto, "PATCH", clientPath(second.id), { name: taken, expectedVersion: 1 }), 422, "VALIDATION_FAILED", NAME_TAKEN);
    // Its own name in another form is free, and an archived client gives its name up.
    const own = await committed(await send(people.owner, "PATCH", clientPath(first.id), { name: "taken NAME", expectedVersion: 1 }));
    expect(own.client.name).toBe("taken NAME");
    const archived = await archiveClient(people.owner, own.client);
    await archiveClient(people.owner, await createClient(people.owner, "Taken name"));
    const renamed = await committed(await send(people.designCto, "PATCH", clientPath(second.id), { name: "Taken name", expectedVersion: 1 }));
    await refused(
      () => send(people.owner, "POST", clientPath(archived.id, "/unarchive"), { expectedVersion: archived.version }),
      422,
      "TRANSITION_REJECTED",
      { reason: "CLIENT_NAME_TAKEN" },
    );
    await archiveClient(people.owner, renamed.client);
    const back = await committed(await send(people.owner, "POST", clientPath(archived.id, "/unarchive"), { expectedVersion: archived.version }));
    expect(back.client).toMatchObject({ status: "active", name: "taken NAME", version: archived.version + 1 });
  });

  it("goes to one of two people who create it at once", async () => {
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all(
        [people.owner, people.designCto].map((member, index) => send(member, "POST", CLIENTS, { name: "Race" }, { DB: databases[index]?.DB })),
      );
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 422]);
    await expectApiError(answers.find(({ status }) => status === 422) as Response, 422, "VALIDATION_FAILED", NAME_TAKEN);
    expect(written).toEqual({ ...ONE_COMMAND, client: 1 });
    expect((await clientsOf(people.owner)).items.map(({ name }) => name)).toEqual(["Race"]);
  });

  it("goes to one of a renamed and an unarchived client", async () => {
    const archived = await archiveClient(people.owner, await createClient(people.owner, "Wanted"));
    const other = await createClient(people.owner, "Other");
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all([
        send(people.owner, "PATCH", clientPath(other.id), { name: "Wanted", expectedVersion: 1 }, { DB: databases[0]?.DB }),
        send(people.designCto, "POST", clientPath(archived.id, "/unarchive"), { expectedVersion: archived.version }, { DB: databases[1]?.DB }),
      ]);
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    const [rename, unarchive] = answers as [Response, Response];
    if (rename.status === 200) await expectApiError(unarchive, 422, "TRANSITION_REJECTED", { reason: "CLIENT_NAME_TAKEN" });
    else {
      await expectApiError(rename, 422, "VALIDATION_FAILED", NAME_TAKEN);
      expect(unarchive.status).toBe(200);
    }
    expect(written).toEqual({ ...ONE_COMMAND, client: 0 });
    expect((await clientsOf(people.owner, "?q=wanted")).items).toHaveLength(1);
  });

  it.each(["rename", "unarchive"])("that was taken between check and write refuses the %s", async (kind) => {
    const client = await createClient(people.owner, kind === "rename" ? "Mine" : "Late");
    const { version } = kind === "rename" ? client : await archiveClient(people.owner, client);
    const take = () => insertStatement("client", { id: "late", name: "Late", name_normalized: "late", created_by_user_id: people.owner.userId }).run();
    if (kind === "rename") {
      const body = { name: "Late", expectedVersion: version };
      await refusedAfter(take, (DB) => send(people.owner, "PATCH", clientPath(client.id), body, { DB }), 422, "VALIDATION_FAILED", NAME_TAKEN);
    } else {
      const attempt = (DB: D1Database) => send(people.owner, "POST", clientPath(client.id, "/unarchive"), { expectedVersion: version }, { DB });
      await refusedAfter(take, attempt, 422, "TRANSITION_REJECTED", { reason: "CLIENT_NAME_TAKEN" });
    }
  });
});

describe("editing", () => {
  it("writes nothing when nothing changed, after the version and the state", async () => {
    const client = await createClient(people.owner, "Same", { notes: "Kept", contractEndOn: "2026-05-01" });
    const contact = await addContact(people.owner, client.id, "Person", { email: "person@example.test" });
    const same = { name: "Same", notes: "Kept", contractStartOn: null, contractEndOn: "2026-05-01" };
    const sameContact = { name: "Person", email: "person@example.test", phone: "" };
    await writesNothing(async () => {
      expect(await committed(await send(people.owner, "PATCH", clientPath(client.id), { ...same, expectedVersion: 1 }))).toEqual({
        ok: true,
        client: { ...client, contacts: [contact] },
        version: 1,
        mutationId: null,
      });
      expect(await contactCommitted(await send(people.owner, "PATCH", contactPath(client.id, contact.id), { ...sameContact, expectedVersion: 1 }))).toEqual({
        ok: true,
        contact,
        version: 1,
        mutationId: null,
      });
    });
    await refused(() => send(people.owner, "PATCH", clientPath(client.id), { ...same, expectedVersion: 2 }), 409, "VERSION_CONFLICT");
    await refused(() => send(people.owner, "PATCH", contactPath(client.id, contact.id), { ...sameContact, expectedVersion: 2 }), 409, "VERSION_CONFLICT");
    const { version } = await archiveClient(people.owner, client);
    await refused(() => send(people.owner, "PATCH", clientPath(client.id), { ...same, expectedVersion: version }), 422, "TRANSITION_REJECTED", ARCHIVED);
    await refused(() => send(people.owner, "PATCH", contactPath(client.id, contact.id), { ...sameContact, expectedVersion: 1 }), 422, "TRANSITION_REJECTED", ARCHIVED);
  });

  it("compares one date with the stored other one, after the version and the state, and names every wrong field", async () => {
    const client = await createClient(people.owner, "Dates", { contractStartOn: "2026-03-01", contractEndOn: "2026-06-30" });
    await createClient(people.owner, "Used");
    const patch = (body: object, expectedVersion = 1) => send(people.owner, "PATCH", clientPath(client.id), { ...body, expectedVersion });
    const dates = { contractEndOn: [CLIENT_DATES_MESSAGE] };
    await refused(() => patch({ contractStartOn: "2026-07-01" }), 422, "VALIDATION_FAILED", { fieldErrors: dates });
    await refused(() => patch({ contractEndOn: "2026-02-28" }), 422, "VALIDATION_FAILED", { fieldErrors: dates });
    await refused(() => patch({ contractEndOn: "2026-02-28", name: "Used" }), 422, "VALIDATION_FAILED", {
      fieldErrors: { ...dates, ...NAME_TAKEN.fieldErrors },
    });
    await refused(() => patch({ contractEndOn: "2026-02-28", name: "Used" }, 2), 409, "VERSION_CONFLICT");
    // The same day, an open end and both dates moved are fine.
    await committed(await patch({ contractEndOn: "2026-03-01" }));
    await committed(await patch({ contractEndOn: null }, 2));
    await committed(await patch({ contractStartOn: "2027-01-01" }, 3));
    const { client: moved } = await committed(await patch({ contractStartOn: "2025-01-01", contractEndOn: "2025-02-01" }, 4));
    expect(moved).toMatchObject({ contractStartOn: "2025-01-01", contractEndOn: "2025-02-01", version: 5 });
    const { version } = await archiveClient(people.owner, moved);
    await refused(() => patch({ contractEndOn: "2024-01-01" }, version), 422, "TRANSITION_REJECTED", ARCHIVED);
  });

  it("writes one of two edits sent at once, of a client and of a contact, and the other is a conflict", async () => {
    const client = await createClient(people.owner, "Edits");
    const contact = await addContact(people.owner, client.id, "Person");
    for (const [path, table, field] of [
      [clientPath(client.id), "client", "notes"],
      [contactPath(client.id, contact.id), "client_contact", "phone"],
    ] as const) {
      const databases = writeTogether(2);
      let answers: Response[] = [];
      const written = await rowsWritten(async () => {
        answers = await Promise.all(
          [people.owner, people.deliveryDirector].map((member, index) =>
            send(member, "PATCH", path, { [field]: `Text ${index}`, expectedVersion: 1 }, { DB: databases[index]?.DB }),
          ),
        );
      });
      expect(databases.every(({ fired }) => fired())).toBe(true);
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
      const winner = answers.findIndex(({ status }) => status === 200);
      await expectApiError(answers[1 - winner] as Response, 409, "VERSION_CONFLICT");
      expect(written).toEqual({ ...ONE_COMMAND, [table]: 0 });
      const { id } = table === "client" ? client : contact;
      expect(await readRows(`SELECT ${field} AS text, version FROM ${table} WHERE id = ?`, id)).toEqual([{ text: `Text ${winner}`, version: 2 }]);
    }
  });

  it("never judges a date by a version of the client that is gone", async () => {
    // The client moves to version 2 after it was read, and the request already names version 2.
    const client = await createClient(people.owner, "Planned", { contractEndOn: "2026-06-30" });
    let clientRead = false;
    let guardStarted = false;
    let moved = false;
    let before: unknown;
    const DB = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare") {
          return (query: string) => {
            clientRead ||= query.includes('FROM "client" AS "record"');
            guardStarted ||= query.includes("mutation_receipt");
            return target.prepare(query);
          };
        }
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            const result = await target.batch(statements);
            if (clientRead && !moved) {
              // The read the command plans from is done, and nothing of the guard has run.
              expect(guardStarted).toBe(false);
              moved = true;
              await committed(await send(people.owner, "PATCH", clientPath(client.id), { contractEndOn: "2026-01-31", expectedVersion: 1 }));
              before = await everyRow();
            }
            return result;
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const late = await send(people.owner, "PATCH", clientPath(client.id), { contractStartOn: "2026-02-01", expectedVersion: 2 }, { DB });
    expect([moved, guardStarted]).toEqual([true, true]);
    await expectApiError(late, 409, "VERSION_CONFLICT");
    expect(await everyRow()).toEqual(before);
  });
});

describe("an archived client", () => {
  it("takes no edit and no contact, gives a contact up, and opens again", async () => {
    const leader = people.deliveryDirector;
    const client = await createClient(leader, "Closed");
    const contact = await addContact(leader, client.id, "Person", { phone: "0811" });
    const gone = await addContact(leader, client.id, "Gone");
    await removalCommitted(await send(leader, "DELETE", contactPath(client.id, gone.id), { expectedVersion: 1 }));
    await refused(() => sendCommand(leader, directoryCommands(client.id, contact.id).unarchive!), 422, "TRANSITION_REJECTED", { reason: "CLIENT_NOT_ARCHIVED" });
    const { version } = await archiveClient(leader, client);
    expect(await clientOf(leader, client.id)).toMatchObject({
      status: "archived",
      contacts: [contact],
      allowedActions: { edit: false, archive: false, unarchive: true, addContact: false, editContact: false, removeContact: true },
    });
    const { update, archive, addContact: add, updateContact, removeContact, unarchive } = directoryCommands(client.id, contact.id, version);
    // A contact that is gone is absent before the client is archived.
    for (const contactId of [gone.id, "absent-contact"]) {
      for (const contactVersion of [1, 2]) {
        const absent = directoryCommands(client.id, contactId, version, contactVersion);
        for (const command of [absent.updateContact, absent.removeContact]) {
          await refused(() => sendCommand(leader, command!), 404, "NOT_FOUND");
        }
      }
    }
    for (const command of [update, archive, add, updateContact]) {
      await refused(() => sendCommand(leader, command!), 422, "TRANSITION_REJECTED", ARCHIVED);
    }
    // The state comes after the version and before the fields.
    const stale = directoryCommands(client.id, contact.id, version + 1, 2);
    for (const command of [stale.update, stale.archive, stale.unarchive, stale.updateContact, stale.removeContact]) {
      await refused(() => sendCommand(leader, command!), 409, "VERSION_CONFLICT");
    }
    await createClient(leader, "Used");
    await refused(() => send(leader, "PATCH", clientPath(client.id), { name: "Used", expectedVersion: version }), 422, "TRANSITION_REJECTED", ARCHIVED);
    await removalCommitted(await sendCommand(leader, removeContact!));
    expect(await contactRow(contact.id)).toMatchObject({ status: "removed", phone: "" });
    const open = await committed(await sendCommand(leader, unarchive!));
    expect(open.client).toMatchObject({ status: "active", contacts: [], allowedActions: { edit: true, unarchive: false, addContact: true } });
  });

  it("refuses a write that was planned while it was open", async () => {
    const client = await createClient(people.owner, "Late");
    const contact = await addContact(people.owner, client.id, "Person");
    const { update, archive, addContact: add, updateContact } = directoryCommands(client.id, contact.id);
    for (const command of [update, archive, add, updateContact]) {
      await runSql("UPDATE client SET status = 'active' WHERE id = ?", client.id);
      const close = () => runSql("UPDATE client SET status = 'archived' WHERE id = ?", client.id);
      await refusedAfter(close, (DB) => sendCommand(people.owner, command!, { DB }), 422, "TRANSITION_REJECTED", ARCHIVED);
    }
  });
});

describe("contacts", () => {
  const fill = (clientId: string, count: number) =>
    env.DB.batch(
      Array.from({ length: count }, (_, index) => insertStatement("client_contact", { id: `filled-${index}`, client_id: clientId, name: `Filled ${index}` })),
    );
  const LIMIT = { fieldErrors: { name: [CONTACT_LIMIT_MESSAGE] } };

  it("are at most 50, also when two people add one at once", async () => {
    const { id } = await createClient(people.owner, "Full");
    await fill(id, CLIENT_CONTACTS_MAX - 1);
    const databases = writeTogether(2);
    let answers: Response[] = [];
    const written = await rowsWritten(async () => {
      answers = await Promise.all(
        [people.owner, people.designCto].map((member, index) =>
          send(member, "POST", clientPath(id, "/contacts"), { name: `Last ${index}` }, { DB: databases[index]?.DB }),
        ),
      );
    });
    expect(databases.every(({ fired }) => fired())).toBe(true);
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 422]);
    await expectApiError(answers.find(({ status }) => status === 422) as Response, 422, "VALIDATION_FAILED", LIMIT);
    expect(written).toEqual({ ...ONE_COMMAND, client_contact: 1 });
    const full = await clientOf(people.owner, id);
    expect(full.contacts).toHaveLength(CLIENT_CONTACTS_MAX);
    expect(full.allowedActions).toMatchObject({ addContact: false, editContact: true });
    await refused(() => send(people.owner, "POST", clientPath(id, "/contacts"), { name: "One more" }), 422, "VALIDATION_FAILED", LIMIT);

    // A removed contact is not counted.
    await removalCommitted(await send(people.owner, "DELETE", contactPath(id, "filled-0"), { expectedVersion: 1 }));
    await addContact(people.owner, id, "In its place");
    expect((await clientsOf(people.owner)).items[0]?.contactCount).toBe(CLIENT_CONTACTS_MAX);
  });

  it("that are removed, of another client or absent are one 404, after the receipt and before the version", async () => {
    const one = await createClient(people.owner, "One");
    const two = await createClient(people.owner, "Two");
    const own = await addContact(people.owner, one.id, "Own");
    const foreign = await addContact(people.owner, two.id, "Foreign");
    const removal = { expectedVersion: 1 };
    expect((await removalCommitted(await send(people.owner, "DELETE", contactPath(one.id, own.id), removal, { key: "removed-once" }))).id).toBe(own.id);
    const bodies = new Set<string>();
    for (const contactId of [own.id, foreign.id, "absent-contact", "-", "\u{1f600}".repeat(200)]) {
      for (const expectedVersion of [1, 2, 7]) {
        const { updateContact, removeContact } = directoryCommands(one.id, contactId, 1, expectedVersion);
        for (const command of [updateContact, removeContact]) {
          bodies.add(await refused(() => sendCommand(people.owner, command!), 404, "NOT_FOUND"));
        }
      }
      if (contactId !== own.id) {
        await refused(() => send(people.owner, "DELETE", contactPath(one.id, contactId), removal, { key: "removed-once" }), 409, "IDEMPOTENCY_CONFLICT", {
          reason: "PAYLOAD_MISMATCH",
        });
      }
    }
    // An absent client is the same answer, and comes before the receipt.
    for (const options of [{}, { key: "removed-once" }]) {
      bodies.add(await refused(() => send(people.owner, "DELETE", contactPath("absent-client", own.id), removal, options), 404, "NOT_FOUND"));
    }
    expect(bodies.size).toBe(1);
  });

  it("a lost answer to a removal is recovered with its key and holds no value of the person", async () => {
    const { id } = await createClient(people.owner, "Lost");
    const contact = await addContact(people.owner, id, "Vanished person", { email: "vanished@example.test", phone: "0811" });
    const remove = (key?: string) => send(people.owner, "DELETE", contactPath(id, contact.id), { expectedVersion: 1 }, { key });
    const first = await (await remove("lost-answer")).text();
    await writesNothing(async () => {
      const again = await remove("lost-answer");
      expect(again.status).toBe(200);
      expect(await again.text()).toBe(first);
    });
    expect(JSON.parse(first)).toEqual({ ok: true, id: contact.id, status: "removed" });
    await refused(() => remove(), 404, "NOT_FOUND");
    expect(JSON.stringify(await everyRow()).toLowerCase()).not.toContain("vanished");
  });

  it("removed between check and write take no edit and no second removal", async () => {
    const { id } = await createClient(people.owner, "Late contact");
    for (const kind of ["updateContact", "removeContact"] as const) {
      const contact = await addContact(people.owner, id, "Person");
      const remove = async () => removalCommitted(await send(people.deliveryDirector, "DELETE", contactPath(id, contact.id), { expectedVersion: 1 }));
      await refusedAfter(remove, (DB) => sendCommand(people.owner, directoryCommands(id, contact.id)[kind]!, { DB }), 404, "NOT_FOUND");
    }
  });
});

/** Sends every command once, each with a key, on a client that is alive at the end. */
async function sendEach(member: CoordinationApiFixture["owner"]) {
  const sent: { command: Command; key: string; status: number; answer: string }[] = [];
  const record = async (command: Command, status = 200) => {
    const key = `once-${sent.length}`;
    const response = await sendCommand(member, command, { key });
    const answer = await response.text();
    expect(response.status, answer).toBe(status);
    sent.push({ command, key, status, answer });
    return JSON.parse(answer) as { client: { id: string }; contact: { id: string } };
  };
  const { client } = await record(["POST", CLIENTS, { name: "Retried", notes: "A" }], 201);
  const at = (rest = "") => clientPath(client.id, rest);
  await record(["PATCH", at(), { notes: "B", expectedVersion: 1 }]);
  const kept = (await record(["POST", at("/contacts"), { name: "Kept", phone: "1" }], 201)).contact;
  await record(["PATCH", contactPath(client.id, kept.id), { phone: "2", expectedVersion: 1 }]);
  await record(["POST", at("/archive"), { expectedVersion: 2 }]);
  await record(["POST", at("/unarchive"), { expectedVersion: 3 }]);
  const gone = await addContact(member, client.id, "Gone");
  await record(["DELETE", contactPath(client.id, gone.id), { expectedVersion: 1 }]);
  await record(["PUT", recordPath(COORD_PROJECTS.delivery), { clientId: client.id, expectedVersion: 1 }]);
  return { sent, clientId: client.id, contactId: kept.id };
}

describe("a retry", () => {
  it("of each command gives the first version and mutation with the record as it is now, and its key fits no other request", async () => {
    const { sent, clientId } = await sendEach(people.deliveryDirector);
    const now = await clientOf(people.deliveryDirector, clientId);
    await writesNothing(async () => {
      for (const { command, key, status, answer } of sent) {
        const response = await sendCommand(people.deliveryDirector, command, { key });
        expect(response.status).toBe(status);
        const [method, path, body] = command;
        const first = JSON.parse(answer) as object;
        const isRecord = method !== "DELETE" && method !== "PUT";
        const record = !isRecord ? {} : path.includes("/contacts") ? { contact: now.contacts[0] } : { client: now };
        expect(await response.json()).toEqual({ ...first, ...record });
        // Any other value of any field makes it another request, also where it asks for what is stored already.
        for (const [field, value] of Object.entries(body)) {
          const other = { ...body, [field]: typeof value === "number" ? 40 : "Other" };
          const answered = await send(people.deliveryDirector, method, path, other, { key });
          await expectApiError(answered, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
        }
      }
    });
    // A contact of another client is another request too.
    const second = await createClient(people.deliveryDirector, "Second");
    await refused(
      () => send(people.deliveryDirector, "POST", clientPath(second.id, "/contacts"), { name: "Kept", phone: "1" }, { key: sent[2]!.key }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
  });

  it("of adding or changing a contact that was removed since is 404", async () => {
    const { sent, clientId, contactId } = await sendEach(people.owner);
    await removalCommitted(await send(people.owner, "DELETE", contactPath(clientId, contactId), { expectedVersion: 2 }));
    for (const { command, key } of [sent[2]!, sent[3]!]) {
      await refused(() => sendCommand(people.owner, command, { key }), 404, "NOT_FOUND");
    }
  });

  it("after the right to the directory was lost is 403, never the stored record", async () => {
    const { sent } = await sendEach(people.deliveryDirector);
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    const bodies = new Set<string>();
    const own = sent.filter(({ command: [method] }) => method !== "PUT");
    const sendAll = async () => {
      for (const { command, key } of own) {
        const [method, path, body] = command;
        const other = "name" in body ? { ...body, name: "Other" } : { ...body, expectedVersion: 40 };
        bodies.add(await refused(() => sendCommand(people.deliveryDirector, command, { key }), 403, "FORBIDDEN"));
        // Neither that the key was used for something else nor that it is too old is told.
        bodies.add(await refused(() => send(people.deliveryDirector, method, path, other, { key }), 403, "FORBIDDEN"));
      }
    };
    await sendAll();
    await runSql("UPDATE mutation_receipt SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-25 hours')");
    await sendAll();
    expect(bodies.size).toBe(1);
  });

  it("while the module is off is the neutral 404, for the owner too, before the request or its key is read", async () => {
    const { sent, clientId } = await sendEach(people.owner);
    const absent = await refused(() => send(people.owner, "GET", clientPath("absent-client")), 404, "NOT_FOUND");
    await switchClients(0);
    for (const member of [people.owner, people.deliveryStaff]) {
      for (const { command, key } of sent) {
        const [method, path] = command;
        expect(await refused(() => sendCommand(member, command, { key }), 404, "NOT_FOUND")).toBe(absent);
        expect(await refused(() => sendCommand(member, command, { key: null }), 404, "NOT_FOUND")).toBe(absent);
        expect(await refused(() => send(member, method, path, { extra: 1 }), 404, "NOT_FOUND")).toBe(absent);
      }
      for (const path of [CLIENTS, `${CLIENTS}?unknown=1`, clientPath(clientId), recordPath(COORD_PROJECTS.delivery)]) {
        expect(await refused(() => send(member, "GET", path), 404, "NOT_FOUND")).toBe(absent);
      }
    }
    await switchClients(1);
    expect((await clientOf(people.owner, clientId)).notes).toBe("B");
  });
});

it("a leader who is made Staff between check and write writes nothing, with any command", async () => {
  const client = await createClient(people.owner, "Demoted");
  const contact = await addContact(people.owner, client.id, "Person");
  const demote = () => setMemberRole(COORD_USERS.deliveryDirector, "staff");
  const commands = directoryCommands(client.id, contact.id);
  for (const [name, command] of Object.entries(commands)) {
    await setMemberRole(COORD_USERS.deliveryDirector, "director");
    await runSql("UPDATE client SET status = ? WHERE id = ?", name === "unarchive" ? "archived" : "active", client.id);
    await refusedAfter(demote, (DB) => sendCommand(people.deliveryDirector, command, { DB }), 403, "FORBIDDEN");
  }
});
