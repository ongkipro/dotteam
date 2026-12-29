import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  addContact,
  clientOf,
  clientPath,
  committed,
  createClient,
  linkProject,
  resetClientRows,
  send,
  setupClientFixture,
} from "../helpers/client-record-fixture";
import { COORD_PROJECTS, type CoordinationApiFixture } from "../helpers/coordination-fixture";
import { readRows } from "../helpers/db-process-rows";
import {
  PUBLIC_NOW,
  PUBLIC_USER,
  comparable,
  insertPublicLink,
  pagePath,
  publishVersion,
  requestPublic,
} from "../helpers/public-journey-fixture";

// TASK-141 (AC-INT-04, DEC-040 (4)): the client directory and the published
// client page are two things. No command here changes a byte of the page.

const PROJECT = COORD_PROJECTS.shared;
let people: CoordinationApiFixture;
let token = "";
beforeAll(async () => {
  people = await setupClientFixture();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, 'Synthetic publisher', 'publisher@dotteam.test')").bind(PUBLIC_USER),
    env.DB.prepare("INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES ('journey-shared', ?, '{}', ?)").bind(
      PROJECT,
      PUBLIC_USER,
    ),
  ]);
  await publishVersion({ projectId: PROJECT, journeyId: "journey-shared" }, 1);
  token = (await insertPublicLink(PROJECT)).token;
}, 60_000);
beforeEach(resetClientRows);
afterEach(() => {
  vi.useRealTimers();
});

/** The page at one fixed minute, which it prints, and the stored rows behind it. */
async function published() {
  vi.useFakeTimers({ toFake: ["Date"], now: PUBLIC_NOW });
  try {
    return {
      page: await comparable(await requestPublic(pagePath(token))),
      journey: await readRows("SELECT * FROM client_journey ORDER BY id"),
      publications: await readRows("SELECT * FROM client_publication ORDER BY id"),
      links: await readRows("SELECT id, status, version FROM share_link ORDER BY id"),
    };
  } finally {
    vi.useRealTimers();
  }
}

it("the published client page keeps its bytes through linking, renaming, archiving and unlinking", async () => {
  const before = await published();
  expect(before.page.status).toBe(200);
  expect(before.page.body).toContain("Client headline");
  const client = await createClient(people.owner, "Directoryname", {
    contractReference: "Directoryreference",
    contractStartOn: "2026-02-03",
    contractEndOn: "2027-02-03",
    servicePackage: "Directorypackage",
    scopeSummary: "Directoryscope",
    notes: "Directorynote",
  });
  await addContact(people.owner, client.id, "Directoryperson", {
    roleTitle: "Directoryrole",
    email: "directory@example.test",
    phone: "directory 0811",
  });
  await linkProject(people.owner, PROJECT, client.id);
  expect(await published()).toEqual(before);
  await committed(await send(people.owner, "PATCH", clientPath(client.id), { name: "Renameddirectory", notes: "Directorynotes", expectedVersion: 1 }));
  expect(await published()).toEqual(before);
  await committed(await send(people.owner, "POST", clientPath(client.id, "/archive"), { expectedVersion: 2 }));
  expect((await clientOf(people.owner, client.id)).projects).toHaveLength(1);
  expect(await published()).toEqual(before);
  await linkProject(people.owner, PROJECT, null);
  expect(await published()).toEqual(before);
  expect(before.page.body.toLowerCase()).not.toContain("directory");
});
