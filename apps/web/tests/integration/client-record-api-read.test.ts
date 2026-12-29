import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  CLIENTS,
  addContact,
  archiveClient,
  clientOf,
  clientPath,
  clientsOf,
  contactPath,
  createClient,
  directoryCommands,
  linkProject,
  recordPath,
  refused,
  removalCommitted,
  resetClientRows,
  runSql,
  send,
  sendCommand,
  setupClientFixture,
  type Command,
} from "../helpers/client-record-fixture";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  setMemberStatus,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { insertStatement } from "../helpers/db-process-rows";
import { everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-141 (AC-14, `KP-R1`, `KP-R3`, DEC-023, DEC-040): who gets which answer on
// every client route, and what a leader reads of the directory.

const messages = [expect.any(String)] as string[];
/** Longer than any stored id, and than a statement may bind as one. */
const LONG_IDS = ["x".repeat(129), "x".repeat(1500), "\u{1f600}".repeat(100)];
let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupClientFixture();
}, 60_000);
beforeEach(resetClientRows);

const leaders = () => [people.owner, people.deliveryDirector, people.designCto];
const staff = () => [people.deliveryStaff, people.designStaff, people.dualStaff, people.opsStaff];
const namesOf = async (member: CoordinationApiMember, query = "") => (await clientsOf(member, query)).items.map(({ name }) => name);
/** Adds the read of the client to its commands. */
const everyRoute = (clientId: string, contactId: string, version = 1): Command[] => [
  ["GET", clientPath(clientId), {}],
  ...Object.values(directoryCommands(clientId, contactId, version)),
];
/** The routes without a client in their path. */
const otherRoutes = (clientId: string): Command[] => [
  ["GET", CLIENTS, {}],
  ["GET", recordPath(COORD_PROJECTS.delivery), {}],
  ["PUT", recordPath(COORD_PROJECTS.delivery), { clientId, expectedVersion: 1 }],
];
/** `GET` takes no body. */
const sendRoute = (member: CoordinationApiMember, [method, path, body]: Command, key?: string | null) =>
  send(member, method, path, method === "GET" ? undefined : body, { key });

describe("who reads and writes the directory", () => {
  it("is every leader, for every client, whoever made it", async () => {
    const [first, ...others] = leaders() as [CoordinationApiMember, ...CoordinationApiMember[]];
    const client = await createClient(first, "Shared by leaders");
    const contact = await addContact(first, client.id, "Person");
    for (const member of others) {
      expect(await clientOf(member, client.id)).toEqual({ ...client, contacts: [contact] });
      expect(await namesOf(member)).toEqual(["Shared by leaders"]);
    }
    // Every leader writes to a client and a contact that another one made.
    for (const [index, member] of leaders().entries()) {
      const maker = leaders()[(index + 1) % 3]!;
      const own = await createClient(maker, `Of ${maker.userId}`);
      const person = await addContact(maker, own.id, "Person");
      await addContact(member, own.id, "Second person");
      const open = directoryCommands(own.id, person.id);
      const edited = directoryCommands(own.id, person.id, 2, 2);
      const closed = directoryCommands(own.id, person.id, 3);
      for (const command of [open.update, open.updateContact, edited.archive, closed.unarchive]) {
        const answer = await sendCommand(member, command!);
        expect(answer.status, `${member.userId}: ${await answer.text()}`).toBe(200);
      }
      await removalCommitted(await sendCommand(member, edited.removeContact!));
    }
  });

  it("is no Staff member: one 403 for an existing, an archived and an absent client, on every route, also with an old version", async () => {
    const client = await createClient(people.owner, "Closed to Staff");
    const contact = await addContact(people.owner, client.id, "Person");
    const archived = await archiveClient(people.owner, await createClient(people.owner, "Archived"));
    // Neither the project they work in nor owning it opens the directory.
    await linkProject(people.owner, COORD_PROJECTS.delivery, client.id);
    await runSql("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.deliveryStaff, COORD_PROJECTS.delivery);
    const bodies = new Set<string>();
    for (const member of staff()) {
      for (const query of ["", "?status=all", "?q=closed", "?q=nothing"]) {
        bodies.add(await refused(() => send(member, "GET", `${CLIENTS}${query}`), 403, "FORBIDDEN"));
      }
      for (const [clientId, contactId, version] of [
        [client.id, contact.id, 1],
        [client.id, "absent-contact", 9],
        [archived.id, contact.id, archived.version],
        ["absent-client", contact.id, 1],
        ...LONG_IDS.map((id) => [id, id, 1] as const),
      ] as const) {
        for (const route of everyRoute(clientId, contactId, version)) {
          bodies.add(await refused(() => sendRoute(member, route), 403, "FORBIDDEN"));
        }
      }
      // A taken name is told to a leader only.
      bodies.add(await refused(() => send(member, "POST", CLIENTS, { name: client.name }), 403, "FORBIDDEN"));
    }
    expect(bodies.size).toBe(1);
  }, 60_000);

  it("gives an absent client and an over-long id one 404 on every route", async () => {
    const bodies = new Set<string>();
    for (const member of leaders()) {
      for (const id of ["absent-client", ...LONG_IDS]) {
        // Everything but creating a client, which names none.
        for (const route of everyRoute(id, id).filter(([, path]) => path !== CLIENTS)) {
          bodies.add(await refused(() => sendRoute(member, route), 404, "NOT_FOUND"));
        }
      }
    }
    expect(bodies.size).toBe(1);
  });

  it("changes with the role and the membership of the person at once", async () => {
    const client = await createClient(people.owner, "Follows the role");
    const contact = await addContact(people.owner, client.id, "Person");
    await setMemberRole(COORD_USERS.opsStaff, "cto");
    expect((await clientOf(people.opsStaff, client.id)).name).toBe("Follows the role");
    await setMemberRole(COORD_USERS.opsStaff, "staff");
    await refused(() => send(people.opsStaff, "GET", clientPath(client.id)), 403, "FORBIDDEN");
    await setMemberStatus(COORD_USERS.deliveryDirector, "suspended");
    const bodies = new Set<string>();
    for (const route of [...everyRoute(client.id, contact.id), ...otherRoutes(client.id)]) {
      bodies.add(await refused(() => sendRoute(people.deliveryDirector, route), 403, "FORBIDDEN"));
    }
    expect(bodies.size).toBe(1);
  });

  it("takes no token on any route, not even of the owner", async () => {
    const client = await createClient(people.owner, "No token");
    const contact = await addContact(people.owner, client.id, "Person");
    // The first use of a token stamps it; every other value of every table stays.
    const rows = async () => {
      const { personal_access_token: tokens = [], ...others } = await everyRow();
      return { ...others, tokens: tokens.map((token) => ({ ...(token as object), last_used_at: null })) };
    };
    for (const transportScope of ["cli", "mcp", "both"] as const) {
      const { token } = await insertPat({ userId: people.owner.userId, transportScope });
      const before = await rows();
      for (const [method, path, body] of [...everyRoute(client.id, contact.id), ...otherRoutes(client.id)]) {
        await expectApiError(await patApi(token, path, { method, body }), 403, "FORBIDDEN");
        expect(await rows(), `${method} ${path}`).toEqual(before);
      }
    }
  });
});

describe("linked projects", () => {
  it("are named and counted only as far as the leader reads them", async () => {
    const client = await createClient(people.owner, "Three projects");
    for (const id of [COORD_PROJECTS.shared, COORD_PROJECTS.delivery, COORD_PROJECTS.designPrivate]) {
      await linkProject(people.owner, id, client.id);
    }
    await runSql("UPDATE project SET client_id = ? WHERE id = ?", client.id, COORD_PROJECTS.archive);
    const project = (id: string, name: string, canUnlink: boolean, version = 2) => ({ id, name, version, canUnlink });
    const archive = project(COORD_PROJECTS.archive, "Orbit Archive", false, 1);
    const delivery = project(COORD_PROJECTS.delivery, "Orbit Delivery Portal", true);
    const design = project(COORD_PROJECTS.designPrivate, "Orbit Design Secret", true);
    const shared = project(COORD_PROJECTS.shared, "Orbit Shared Launch", true);
    const seen = async (member: CoordinationApiMember) => {
      const { projects } = await clientOf(member, client.id);
      expect((await clientsOf(member)).items[0]?.projectCount).toBe(projects.length);
      return projects;
    };
    expect(await seen(people.owner)).toEqual([archive, delivery, design, shared]);
    expect(await seen(people.deliveryDirector)).toEqual([archive, delivery, shared]);
    expect(await seen(people.designCto)).toEqual([design, shared]);

    // The one outside a project gets the same bytes as if it were not linked.
    const read = async (path: string) => (await send(people.deliveryDirector, "GET", path)).text();
    const paths = [CLIENTS, clientPath(client.id)];
    const withHidden = await Promise.all(paths.map(read));
    await runSql("UPDATE project SET client_id = NULL WHERE id = ?", COORD_PROJECTS.designPrivate);
    expect(await Promise.all(paths.map(read))).toEqual(withHidden);
    await runSql("UPDATE project SET client_id = ? WHERE id = ?", client.id, COORD_PROJECTS.designPrivate);

    // A project they are accountable for without leading it is read, not unlinked.
    await runSql("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.deliveryDirector, COORD_PROJECTS.designPrivate);
    expect(await seen(people.deliveryDirector)).toEqual([archive, delivery, { ...design, canUnlink: false }, shared]);
    // An archived project of an open lifecycle is closed too.
    await runSql("UPDATE project SET archived_at = '2026-12-01T00:00:00Z', archived_by_user_id = ? WHERE id = ?", people.owner.userId, COORD_PROJECTS.shared);
    expect((await seen(people.owner)).find(({ id }) => id === shared.id)).toEqual({ ...shared, canUnlink: false });
    // Without the team, none of its projects is left.
    await runSql("UPDATE project SET owner_user_id = ?", people.owner.userId);
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    expect(await seen(people.deliveryDirector)).toEqual([]);
  });
});

describe("the list", () => {
  it("shows what a client has now, by name, and archived ones only when asked for", async () => {
    const beta = await createClient(people.owner, "beta", { servicePackage: "Monthly", contractEndOn: "2026-05-31", notes: "Not listed" });
    const alpha = await createClient(people.owner, "Alpha");
    const old = await archiveClient(people.owner, await createClient(people.owner, "An old one"));
    await addContact(people.owner, beta.id, "Stays");
    const leaves = await addContact(people.owner, beta.id, "Leaves");
    await removalCommitted(await send(people.owner, "DELETE", contactPath(beta.id, leaves.id), { expectedVersion: 1 }));
    await linkProject(people.owner, COORD_PROJECTS.delivery, beta.id);
    const plain = { servicePackage: "", contractEndOn: null, contactCount: 0, projectCount: 0 };
    const items = {
      alpha: { id: alpha.id, name: "Alpha", status: "active", ...plain },
      old: { id: old.id, name: "An old one", status: "archived", ...plain },
      beta: { id: beta.id, name: "beta", status: "active", servicePackage: "Monthly", contractEndOn: "2026-05-31", contactCount: 1, projectCount: 1 },
    };
    expect(await clientsOf(people.owner)).toEqual({ ok: true, items: [items.alpha, items.beta], nextCursor: null });
    expect((await clientsOf(people.owner, "?status=active")).items).toEqual([items.alpha, items.beta]);
    expect((await clientsOf(people.owner, "?status=archived")).items).toEqual([items.old]);
    expect((await clientsOf(people.owner, "?status=all")).items).toEqual([items.alpha, items.old, items.beta]);
  });

  it("finds a name in any case, as plain text, and never a contact or another field", async () => {
    const client = await createClient(people.owner, "Kopi 100% Asli", { notes: "hiddennote", contractReference: "hiddenref", servicePackage: "hiddenpack" });
    await addContact(people.owner, client.id, "Wayan Contact", { email: "wayan@example.test", phone: "0812", roleTitle: "Buyer" });
    await createClient(people.owner, "Teh_Lain");
    for (const [q, names] of [
      ["KOPI  100", ["Kopi 100% Asli"]],
      ["%", ["Kopi 100% Asli"]],
      ["_", ["Teh_Lain"]],
      ["wayan", []],
      ["0812", []],
      ["buyer", []],
      ["hidden", []],
    ] as const) {
      expect(await namesOf(people.owner, `?q=${encodeURIComponent(q)}`), q).toEqual(names);
    }
  });

  it("pages without gap or repetition, with equal beginnings and names whose key is longer than a cursor", async () => {
    // The comparison key of this character has four, so these names differ far behind the 120 that a cursor carries.
    const long = "\u3300".repeat(119);
    for (const name of ["Same", "same", "SAME"]) await archiveClient(people.owner, await createClient(people.owner, name));
    for (const name of [`${long}b`, `${long}a`, long]) await createClient(people.owner, name);
    const whole = (await clientsOf(people.owner, "?status=all")).items.map(({ id }) => id);
    expect(new Set(whole).size).toBe(6);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await clientsOf(people.owner, `?status=all&limit=1${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      paged.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(paged).toEqual(whole);
  });

  it("refuses the cursor of another query or person, and an old cursor after the role was lost", async () => {
    for (const name of ["One", "Three", "Two"]) await createClient(people.owner, name);
    const { nextCursor } = await clientsOf(people.deliveryDirector, "?limit=1");
    const next = (query = "") => `${CLIENTS}?limit=1&cursor=${encodeURIComponent(nextCursor ?? "")}${query}`;
    const refusal = { fieldErrors: { cursor: messages } };
    expect(await (await send(people.deliveryDirector, "GET", next())).json()).toMatchObject({ items: [{ name: "Three" }] });
    for (const query of ["&status=all", "&q=t"]) {
      await refused(() => send(people.deliveryDirector, "GET", next(query)), 422, "VALIDATION_FAILED", refusal);
    }
    await refused(() => send(people.designCto, "GET", next()), 422, "VALIDATION_FAILED", refusal);
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    await refused(() => send(people.deliveryDirector, "GET", next()), 403, "FORBIDDEN");
  });

  it("names every wrong part of a query, for a person who is no leader too", async () => {
    for (const [query, field] of [
      ["status=open", "status"],
      [`q=${"x".repeat(121)}`, "q"],
      ["limit=0", "limit"],
      ["cursor=broken", "cursor"],
      ["contact=wayan", "contact"],
    ] as const) {
      for (const member of [people.owner, people.deliveryStaff]) {
        await refused(() => send(member, "GET", `${CLIENTS}?${query}`), 422, "VALIDATION_FAILED", { fieldErrors: { [field]: messages } });
      }
    }
  });
});

it("orders contacts by name, then id, and shows no removed one", async () => {
  const { id } = await createClient(people.owner, "Ordered");
  await env.DB.batch(
    (
      [
        ["z-first", "Ayu"],
        ["b-second", "Budi"],
        ["a-second", "Budi"],
        ["gone", "Aaron"],
      ] as const
    ).map(([contactId, name]) => insertStatement("client_contact", { id: contactId, client_id: id, name })),
  );
  await removalCommitted(await send(people.owner, "DELETE", contactPath(id, "gone"), { expectedVersion: 1 }));
  expect((await clientOf(people.owner, id)).contacts.map((contact) => contact.id)).toEqual(["z-first", "a-second", "b-second"]);
});
