import { blockerListResponseSchema, type Blocker } from "@dotteam/shared/contracts/blockers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  BLOCKER_PROJECTS,
  BLOCKER_TASKS,
  BLOCKER_TEAMS,
  BLOCKER_USERS,
  addBlockerTeamMember,
  blockerApi,
  blockerMemberName,
  insertBlockerRow,
  removeBlockerTeamMember,
  resetBlockerRows,
  setupBlockerApiFixture,
  wibDateFromToday,
  type BlockerApiFixture,
  type BlockerApiMember,
} from "../helpers/blocker-fixture";

// TASK-061 `GET /api/v1/projects/:projectId/blockers?status&cursor&limit`
// (FR-03, AC-14): the TASK-050 predicate decides visibility, a hidden project
// is the same 404 as an absent one and no hidden blocker is ever listed; plus
// the routing of the four blocker routes next to the task and project routes.

let fixture: BlockerApiFixture;

beforeAll(async () => {
  fixture = await setupBlockerApiFixture();
});

beforeEach(async () => {
  await resetBlockerRows();
});

function listPath(projectId: string, query = ""): string {
  return `/api/v1/projects/${projectId}/blockers${query}`;
}

async function listAs(member: BlockerApiMember, projectId: string, query = "") {
  const response = await blockerApi(member, "GET", listPath(projectId, query));
  expect(response.status).toBe(200);
  return blockerListResponseSchema.parse(await response.json());
}

async function notFoundShape(response: Response) {
  const envelope = await expectApiError(response, 404, "NOT_FOUND");
  return { ...envelope, requestId: undefined };
}

describe("GET /api/v1/projects/:projectId/blockers", () => {
  beforeEach(async () => {
    await insertBlockerRow({ id: "blocker-a", followUpDate: wibDateFromToday(3) });
    await insertBlockerRow({ id: "blocker-b", followUpDate: wibDateFromToday(1), status: "mitigating", critical: true });
    await insertBlockerRow({ id: "blocker-c", followUpDate: wibDateFromToday(1), status: "resolved" });
    await insertBlockerRow({ id: "blocker-ops", taskId: BLOCKER_TASKS.ops, raisedByUserId: BLOCKER_USERS.opsStaff });
  });

  it("lists the project's blockers by follow-up date, then id, with the field allowlist", async () => {
    const page = await listAs(fixture.teammate, BLOCKER_PROJECTS.p);

    expect(page.items.map((item) => item.id)).toEqual(["blocker-b", "blocker-c", "blocker-a"]);
    expect(page.nextCursor).toBeNull();
    const critical = page.items[0] as Blocker;
    expect(critical).toMatchObject({
      task: { id: BLOCKER_TASKS.t, title: `Synthetic ${BLOCKER_TASKS.t}` },
      projectId: BLOCKER_PROJECTS.p,
      status: "mitigating",
      critical: true,
      required: true,
      owner: { id: BLOCKER_USERS.assignee, name: blockerMemberName(BLOCKER_USERS.assignee) },
    });
    expect(JSON.stringify(page)).not.toContain("@dotteam.test");
  });

  it("filters by status", async () => {
    expect((await listAs(fixture.assignee, BLOCKER_PROJECTS.p, "?status=open")).items.map((item) => item.id)).toEqual([
      "blocker-a",
    ]);
    expect(
      (await listAs(fixture.assignee, BLOCKER_PROJECTS.p, "?status=resolved")).items.map((item) => item.id),
    ).toEqual(["blocker-c"]);
  });

  it("never lists a blocker of a project the caller cannot see", async () => {
    const ops = await listAs(fixture.opsStaff, BLOCKER_PROJECTS.ops);
    expect(ops.items.map((item) => item.id)).toEqual(["blocker-ops"]);

    const all = await listAs(fixture.owner, BLOCKER_PROJECTS.p);
    expect(all.items.map((item) => item.id)).not.toContain("blocker-ops");
  });

  it("answers an Ops-only member with the same 404 as an absent project", async () => {
    const absent = await notFoundShape(await blockerApi(fixture.assignee, "GET", listPath("blocker-project-absent")));

    expect(await notFoundShape(await blockerApi(fixture.opsStaff, "GET", listPath(BLOCKER_PROJECTS.p)))).toEqual(absent);
    expect(await notFoundShape(await blockerApi(fixture.opsDirector, "GET", listPath(BLOCKER_PROJECTS.p)))).toEqual(
      absent,
    );
  });

  it("pages gaplessly with a signed cursor bound to the filters", async () => {
    for (let index = 0; index < 4; index += 1) {
      await insertBlockerRow({ id: `blocker-tie-${index}`, followUpDate: wibDateFromToday(1) });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?limit=2${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;
      const page = await listAs(fixture.director, BLOCKER_PROJECTS.p, query);
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(seen).toEqual([
      "blocker-b",
      "blocker-c",
      "blocker-tie-0",
      "blocker-tie-1",
      "blocker-tie-2",
      "blocker-tie-3",
      "blocker-a",
    ]);

    const first = await listAs(fixture.director, BLOCKER_PROJECTS.p, "?limit=2");
    const reused = await blockerApi(
      fixture.director,
      "GET",
      listPath(BLOCKER_PROJECTS.p, `?status=open&limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`),
    );
    await expectApiError(reused, 422, "VALIDATION_FAILED", {
      fieldErrors: { cursor: ["Cursor is invalid or does not match this list."] },
    });
  });

  it("answers page 2 with 404 and no rows after the caller leaves the project's team", async () => {
    const first = await listAs(fixture.teammate, BLOCKER_PROJECTS.p, "?limit=2");
    expect(first.items.map((item) => item.id)).toEqual(["blocker-b", "blocker-c"]);
    expect(first.nextCursor).not.toBeNull();

    await removeBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.teammate);
    try {
      const second = await blockerApi(
        fixture.teammate,
        "GET",
        listPath(BLOCKER_PROJECTS.p, `?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`),
      );
      const envelope = await expectApiError(second, 404, "NOT_FOUND");
      expect(JSON.stringify(envelope)).not.toContain("blocker-a");
    } finally {
      await addBlockerTeamMember(BLOCKER_TEAMS.delivery, BLOCKER_USERS.teammate);
    }
  });

  it("refuses an unknown status with 422", async () => {
    const response = await blockerApi(fixture.director, "GET", listPath(BLOCKER_PROJECTS.p, "?status=closed"));
    const envelope = await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: expect.any(Object) as never,
    });
    expect(Object.keys(envelope.fieldErrors ?? {})).toEqual(["status"]);
  });
});

describe("blocker routing next to the task and project routes", () => {
  it("reaches each blocker handler under the /api/v1 gate", async () => {
    // A handler answers with its own validation error; the fallback would be 404.
    await expectApiError(
      await blockerApi(fixture.assignee, "POST", `/api/v1/tasks/${BLOCKER_TASKS.t}/blockers`, { body: {} }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] } },
    );
    await insertBlockerRow({ id: "blocker-route" });
    await expectApiError(
      await blockerApi(fixture.assignee, "PATCH", "/api/v1/blockers/blocker-route", { body: {} }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] } },
    );
    await expectApiError(
      await blockerApi(fixture.assignee, "POST", "/api/v1/blockers/blocker-route/resolve", { body: {} }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] } },
    );
    expect((await blockerApi(fixture.assignee, "GET", listPath(BLOCKER_PROJECTS.p))).status).toBe(200);
  });

  it("leaves the project detail route and unregistered blocker paths and methods to their owners", async () => {
    expect((await blockerApi(fixture.assignee, "GET", `/api/v1/projects/${BLOCKER_PROJECTS.p}`)).status).toBe(200);
    for (const [method, path] of [
      ["GET", "/api/v1/blockers/blocker-route"],
      ["DELETE", "/api/v1/blockers/blocker-route"],
      ["PUT", "/api/v1/blockers/blocker-route/resolve"],
      ["POST", "/api/v1/blockers/blocker-route/reopen"],
      ["GET", `/api/v1/tasks/${BLOCKER_TASKS.t}/blockers/extra`],
      ["POST", `/api/v1/projects/${BLOCKER_PROJECTS.p}/blockers`],
    ] as const) {
      await expectApiError(await blockerApi(fixture.assignee, method, path, { body: method === "GET" ? undefined : {} }), 404, "NOT_FOUND");
    }
  });

  it("requires a session like every /api/v1 route", async () => {
    const anonymous = { userId: "none", cookie: "" };
    await expectApiError(await blockerApi(anonymous, "GET", listPath(BLOCKER_PROJECTS.p)), 401, "AUTH_REQUIRED");
  });
});
