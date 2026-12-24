import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import {
  projectDetailResponseSchema,
  projectListResponseSchema,
  projectSummaryResponseSchema,
  type ProjectListResponse,
} from "@dotteam/shared/contracts/projects";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { getApi } from "../helpers/auth-fixtures";
import {
  PROJECT_TEAMS,
  PROJECT_USERS,
  insertProjects,
  memberName,
  projectApi,
  resetProjectRows,
  setupProjectApiFixture,
  type ProjectApiFixture,
  type SeededProject,
} from "../helpers/project-fixture";

// TASK-039 project reads: list, detail and summary through the TASK-050
// predicate, for the owner and for non-owners on every read path. TASK-096:
// every row carries `archivedAt` and the detail `allowedActions.clientJourney`
// comes from `clientJourneyRights()`. TASK-101: archived projects stay out of
// the list, the summary and their cursors unless `archived=include`.

const PROJECTS_PATH = "/api/v1/projects";
const SUMMARY_PATH = "/api/v1/projects/summary";

type Persona = keyof ProjectApiFixture;

let fixture: ProjectApiFixture;

// P1 X owned by owner; P2 Y owned by CTO Y (needs owner); P3 Z owned by owner;
// P4 X+Y owned by Director X; P5 W owned by Director X. Newest first: P1..P5.
const FIXTURE_PROJECTS = (ownerUserId: string): SeededProject[] => [
  {
    id: "project-p1",
    name: "Alpha Delivery",
    ownerUserId,
    teamIds: [PROJECT_TEAMS.x],
    updatedAt: "2026-12-05T00:00:00Z",
    lifecycle: "active",
  },
  {
    id: "project-p2",
    name: "Beta Engineering",
    ownerUserId: PROJECT_USERS.ctoY,
    teamIds: [PROJECT_TEAMS.y],
    updatedAt: "2026-12-04T00:00:00Z",
    needsOwner: true,
  },
  {
    id: "project-p3",
    name: "Gamma Ops",
    ownerUserId,
    teamIds: [PROJECT_TEAMS.z],
    updatedAt: "2026-12-03T00:00:00Z",
    lifecycle: "on_hold",
  },
  {
    id: "project-p4",
    name: "Delta Shared Launch",
    ownerUserId: PROJECT_USERS.directorX,
    teamIds: [PROJECT_TEAMS.y, PROJECT_TEAMS.x],
    updatedAt: "2026-12-02T00:00:00Z",
    lifecycle: "completed",
  },
  {
    id: "project-p5",
    name: "Epsilon Design",
    ownerUserId: PROJECT_USERS.directorX,
    teamIds: [PROJECT_TEAMS.w],
    updatedAt: "2026-12-01T00:00:00Z",
    lifecycle: "canceled",
  },
];

/** Visible project ids per persona, newest first. */
const VISIBLE: Readonly<Record<Persona, readonly string[]>> = {
  owner: ["project-p1", "project-p2", "project-p3", "project-p4", "project-p5"],
  directorX: ["project-p1", "project-p4", "project-p5"],
  ctoY: ["project-p2", "project-p4"],
  staffX: ["project-p1", "project-p4"],
  staffZ: ["project-p3"],
};
const PERSONAS = Object.keys(VISIBLE) as Persona[];
const PROJECT_IDS = VISIBLE.owner;

beforeAll(async () => {
  fixture = await setupProjectApiFixture();
});

beforeEach(async () => {
  await resetProjectRows();
  await insertProjects(FIXTURE_PROJECTS(fixture.owner.userId), fixture.owner.userId);
});

async function listAs(persona: Persona, query = ""): Promise<ProjectListResponse> {
  const response = await projectApi(fixture[persona], `${PROJECTS_PATH}${query}`);
  expect(response.status).toBe(200);
  return projectListResponseSchema.parse(await response.json());
}

describe("GET /api/v1/projects/:projectId", () => {
  it("returns the allowlisted detail fields with version", async () => {
    const response = await projectApi(fixture.staffX, `${PROJECTS_PATH}/project-p4`);

    expect(response.status).toBe(200);
    const raw = (await response.json()) as { project: Record<string, unknown> };
    expect(Object.keys(raw.project).sort()).toEqual(
      [
        "id",
        "name",
        "lifecycle",
        "reportingMode",
        "needsOwner",
        "requiresOwnerApproval",
        "owner",
        "teams",
        "startDate",
        "targetDate",
        "updatedAt",
        "version",
        "brief",
        "publicationCadenceDays",
        "updateCadenceDays",
        "onHoldReviewDate",
        "createdAt",
        "health",
        "progress",
        "nextMilestone",
        "archivedAt",
        "allowedActions",
      ].sort(),
    );
    expect(projectDetailResponseSchema.parse(raw).project).toMatchObject({
      id: "project-p4",
      name: "Delta Shared Launch",
      lifecycle: "completed",
      owner: { id: PROJECT_USERS.directorX, name: memberName(PROJECT_USERS.directorX) },
      teams: [
        { id: PROJECT_TEAMS.x, name: "Delivery" },
        { id: PROJECT_TEAMS.y, name: "Engineering" },
      ],
      version: 1,
      brief: "",
    });
  });

  it.each(PERSONAS.flatMap((persona) => PROJECT_IDS.map((id) => [persona, id] as const)))(
    "as %s, %s is readable exactly when the predicate shows it",
    async (persona, projectId) => {
      const response = await projectApi(fixture[persona], `${PROJECTS_PATH}/${projectId}`);

      if (VISIBLE[persona].includes(projectId)) {
        expect(response.status).toBe(200);
        expect(projectDetailResponseSchema.parse(await response.json()).project.id).toBe(projectId);
      } else {
        await expectApiError(response, 404, "NOT_FOUND");
      }
    },
  );

  it("answers a hidden project exactly like an absent id", async () => {
    const hidden = await projectApi(fixture.staffZ, `${PROJECTS_PATH}/project-p1`);
    const absent = await projectApi(fixture.staffZ, `${PROJECTS_PATH}/project-absent`);

    const hiddenBody = await expectApiError(hidden, 404, "NOT_FOUND");
    const absentBody = await expectApiError(absent, 404, "NOT_FOUND");
    expect({ ...hiddenBody, requestId: "" }).toEqual({ ...absentBody, requestId: "" });
    expect([...hidden.headers.keys()].sort()).toEqual([...absent.headers.keys()].sort());
  });

  it("answers 404 for an over-long id without querying it", async () => {
    const response = await projectApi(fixture.owner, `${PROJECTS_PATH}/${"p".repeat(129)}`);

    await expectApiError(response, 404, "NOT_FOUND");
  });

  it("answers 401 without a session", async () => {
    await expectApiError(await getApi(`${PROJECTS_PATH}/project-p1`), 401, "AUTH_REQUIRED");
  });
});

describe("GET /api/v1/projects", () => {
  it.each(PERSONAS)("as %s, lists exactly the visible projects newest first", async (persona) => {
    const page = await listAs(persona);

    expect(page.items.map((item) => item.id)).toEqual(VISIBLE[persona]);
    expect(page.nextCursor).toBeNull();
  });

  it("returns allowlisted list rows with version and without the brief", async () => {
    const response = await projectApi(fixture.owner, PROJECTS_PATH);
    const raw = (await response.json()) as { items: Record<string, unknown>[] };

    for (const item of raw.items) {
      expect(Object.keys(item).sort()).toEqual(
        [
          "id",
          "name",
          "lifecycle",
          "reportingMode",
          "needsOwner",
          "requiresOwnerApproval",
          "owner",
          "teams",
          "startDate",
          "targetDate",
          "updatedAt",
          "version",
          "health",
          "progress",
          "nextMilestone",
          "archivedAt",
        ].sort(),
      );
    }
    expect(projectListResponseSchema.parse(raw).items[1]).toMatchObject({
      id: "project-p2",
      needsOwner: true,
      owner: { id: PROJECT_USERS.ctoY, name: memberName(PROJECT_USERS.ctoY) },
      teams: [{ id: PROJECT_TEAMS.y, name: "Engineering" }],
      version: 1,
    });
  });

  it.each([
    ["q matching a word", "owner", "?q=delta", ["project-p4"]],
    ["q normalized like stored names", "owner", `?q=${encodeURIComponent("  DELTA   shared ")}`, ["project-p4"]],
    ["q matching inside a word", "owner", "?q=sign", ["project-p5"]],
    ["blank q as no filter", "owner", "?q=%20%20", VISIBLE.owner],
    ["q with LIKE wildcards taken literally", "owner", "?q=%25", []],
    ["lifecycle", "owner", "?lifecycle=active", ["project-p1"]],
    ["teamId", "owner", `?teamId=${PROJECT_TEAMS.y}`, ["project-p2", "project-p4"]],
    ["needsOwner=true", "owner", "?needsOwner=true", ["project-p2"]],
    ["needsOwner=false", "ctoY", "?needsOwner=false", ["project-p4"]],
    ["teamId without widening visibility", "staffX", `?teamId=${PROJECT_TEAMS.y}`, ["project-p4"]],
    ["q without widening visibility", "staffZ", "?q=a", ["project-p3"]],
    ["combined filters", "owner", `?q=e&teamId=${PROJECT_TEAMS.x}&lifecycle=completed`, ["project-p4"]],
  ] as const)("filters by %s", async (_label, persona, query, expected) => {
    const page = await listAs(persona, query);

    expect(page.items.map((item) => item.id)).toEqual(expected);
  });

  it.each([
    ["an unknown lifecycle", "?lifecycle=archived", "lifecycle"],
    ["a non-boolean needsOwner", "?needsOwner=yes", "needsOwner"],
    ["an over-long q", `?q=${"q".repeat(121)}`, "q"],
    ["an empty teamId", "?teamId=", "teamId"],
    ["an unknown health state", "?health=critical", "health"],
  ] as const)("answers 422 for %s", async (_label, query, field) => {
    const response = await projectApi(fixture.owner, `${PROJECTS_PATH}${query}`);

    const body = await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: { [field]: [expect.any(String)] },
    });
    expect(Object.keys(body.fieldErrors ?? {})).toEqual([field]);
  });
});

describe("GET /api/v1/projects/summary", () => {
  it.each(PERSONAS)("as %s, counts exactly the visible projects", async (persona) => {
    const response = await projectApi(fixture[persona], SUMMARY_PATH);

    expect(response.status).toBe(200);
    const { summary } = projectSummaryResponseSchema.parse(await response.json());
    const visible = FIXTURE_PROJECTS(fixture.owner.userId).filter((seeded) =>
      VISIBLE[persona].includes(seeded.id),
    );
    const countOf = (lifecycle: string) =>
      visible.filter((seeded) => (seeded.lifecycle ?? "draft") === lifecycle).length;
    expect(summary).toEqual({
      total: visible.length,
      lifecycleCounts: {
        draft: countOf("draft"),
        active: countOf("active"),
        on_hold: countOf("on_hold"),
        completed: countOf("completed"),
        canceled: countOf("canceled"),
      },
      needsOwner: visible.filter((seeded) => seeded.needsOwner).length,
      healthCounts: {
        // Active/on_hold with no overdue items or blockers compute on_track; empty draft is unknown; closed are omitted.
        on_track: countOf("active") + countOf("on_hold"),
        at_risk: 0,
        off_track: 0,
        unknown: countOf("draft"),
      },
      computedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      timeZone: "Asia/Jakarta",
    });
  });

  it("agrees with the filtered list for each lifecycle, health and needs-owner count", async () => {
    const response = await projectApi(fixture.directorX, SUMMARY_PATH);
    const { summary } = projectSummaryResponseSchema.parse(await response.json());

    for (const [lifecycle, total] of Object.entries(summary.lifecycleCounts)) {
      expect((await listAs("directorX", `?lifecycle=${lifecycle}`)).items).toHaveLength(total);
    }
    for (const [health, total] of Object.entries(summary.healthCounts)) {
      expect((await listAs("directorX", `?health=${health}`)).items).toHaveLength(total);
    }
    expect((await listAs("directorX", "?needsOwner=true")).items).toHaveLength(summary.needsOwner);
  });

  it("is zero for a member who sees nothing", async () => {
    await resetProjectRows();
    await insertProjects(
      FIXTURE_PROJECTS(fixture.owner.userId).filter((seeded) => seeded.id !== "project-p3"),
      fixture.owner.userId,
    );

    const response = await projectApi(fixture.staffZ, SUMMARY_PATH);
    const { summary } = projectSummaryResponseSchema.parse(await response.json());

    expect(summary.total).toBe(0);
    expect(summary.needsOwner).toBe(0);
    expect(Object.values(summary.lifecycleCounts)).toEqual([0, 0, 0, 0, 0]);
    expect((await listAs("staffZ")).items).toEqual([]);
  });
});

describe("GET /api/v1/projects paging", () => {
  // 60 projects: even ones on team X, odd ones on team Z; pairs share an
  // `updated_at`, so the `id` tiebreaker decides their order.
  const PAGED: SeededProject[] = Array.from({ length: 60 }, (_, index) => ({
    id: `project-page-${String(index).padStart(2, "0")}`,
    name: `Paged project ${String(index).padStart(2, "0")}`,
    ownerUserId: PROJECT_USERS.directorX,
    teamIds: [index % 2 === 0 ? PROJECT_TEAMS.x : PROJECT_TEAMS.z],
    updatedAt: `2026-11-${String(1 + Math.floor(index / 2)).padStart(2, "0")}T08:00:00Z`,
  }));
  const NEWEST_FIRST = PAGED.toSorted((left, right) =>
    left.updatedAt === right.updatedAt
      ? right.id.localeCompare(left.id)
      : right.updatedAt.localeCompare(left.updatedAt),
  ).map((seeded) => seeded.id);

  beforeEach(async () => {
    await resetProjectRows();
    await insertProjects(PAGED, fixture.owner.userId);
  });

  async function collect(persona: Persona, query: string): Promise<{ ids: string[]; sizes: number[] }> {
    const ids: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const separator = query === "" ? "?" : "&";
      const suffix: string = cursor ? `${separator}cursor=${encodeURIComponent(cursor)}` : "";
      const page = await listAs(persona, `${query}${suffix}`);
      ids.push(...page.items.map((item) => item.id));
      sizes.push(page.items.length);
      cursor = page.nextCursor;
    } while (cursor);
    return { ids, sizes };
  }

  it("pages 60 projects gaplessly and without duplicates, 25 by default", async () => {
    const { ids, sizes } = await collect("owner", "");

    expect(sizes).toEqual([25, 25, 10]);
    expect(ids).toEqual(NEWEST_FIRST);
    expect(new Set(ids).size).toBe(60);
  });

  it("pages only visible projects for a non-owner", async () => {
    const { ids, sizes } = await collect("staffX", "?limit=7");

    const expected = NEWEST_FIRST.filter((id) => Number(id.slice(-2)) % 2 === 0);
    expect(ids).toEqual(expected);
    expect(sizes).toEqual([7, 7, 7, 7, 2]);
  });

  it("pages a filtered list with the filter kept on every page", async () => {
    const { ids } = await collect("owner", `?teamId=${PROJECT_TEAMS.z}&limit=4`);

    expect(ids).toEqual(NEWEST_FIRST.filter((id) => Number(id.slice(-2)) % 2 === 1));
  });

  it("answers 422 for a cursor used with another filter or by another member", async () => {
    const first = await listAs("owner", "?q=paged&limit=5");
    const cursor = encodeURIComponent(first.nextCursor ?? "");

    const otherFilter = await projectApi(fixture.owner, `${PROJECTS_PATH}?q=project&limit=5&cursor=${cursor}`);
    await expectApiError(otherFilter, 422, "VALIDATION_FAILED", {
      fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
    });
    const otherMember = await projectApi(fixture.directorX, `${PROJECTS_PATH}?q=paged&limit=5&cursor=${cursor}`);
    await expectApiError(otherMember, 422, "VALIDATION_FAILED", {
      fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
    });
  });

  it("keeps a cursor valid for an equivalent normalized q", async () => {
    const first = await listAs("owner", "?q=paged&limit=5");
    const cursor = encodeURIComponent(first.nextCursor ?? "");

    const second = await listAs("owner", `?q=${encodeURIComponent(" PAGED ")}&limit=5&cursor=${cursor}`);

    expect(second.items.map((item) => item.id)).toEqual(NEWEST_FIRST.slice(5, 10));
  });
});

const ARCHIVED_AT = "2026-12-21T03:00:00Z";

async function archiveProject(projectId: string, archivedByUserId: string): Promise<void> {
  await env.DB.prepare("UPDATE project SET archived_at = ?, archived_by_user_id = ? WHERE id = ?")
    .bind(ARCHIVED_AT, archivedByUserId, projectId)
    .run();
}

async function requireOwnerApproval(projectId: string): Promise<void> {
  await env.DB.prepare("UPDATE project SET requires_owner_approval = 1 WHERE id = ?").bind(projectId).run();
}

async function clientJourneyActionsAs(persona: Persona, projectId: string) {
  const response = await projectApi(fixture[persona], `${PROJECTS_PATH}/${projectId}`);
  expect(response.status).toBe(200);
  return projectDetailResponseSchema.parse(await response.json()).project.allowedActions.clientJourney;
}

const NO_CLIENT_JOURNEY_ACTIONS = {
  view: false,
  editDraft: false,
  publish: false,
  manageLinks: false,
  archive: false,
  unarchive: false,
};

describe("TASK-096 archivedAt and allowedActions.clientJourney", () => {
  it("carries archivedAt on list rows and the detail, null until archived", async () => {
    await archiveProject("project-p4", PROJECT_USERS.directorX);

    const page = await listAs("owner", "?archived=include");
    expect(Object.fromEntries(page.items.map((item) => [item.id, item.archivedAt]))).toEqual({
      "project-p1": null,
      "project-p2": null,
      "project-p3": null,
      "project-p4": ARCHIVED_AT,
      "project-p5": null,
    });
    const detail = await projectApi(fixture.staffX, `${PROJECTS_PATH}/project-p4`);
    expect(projectDetailResponseSchema.parse(await detail.json()).project.archivedAt).toBe(ARCHIVED_AT);
    const open = await projectApi(fixture.staffX, `${PROJECTS_PATH}/project-p1`);
    expect(projectDetailResponseSchema.parse(await open.json()).project.archivedAt).toBeNull();
  });

  it("gives Staff every clientJourney action false, archived or not", async () => {
    expect(await clientJourneyActionsAs("staffX", "project-p1")).toEqual(NO_CLIENT_JOURNEY_ACTIONS);
    expect(await clientJourneyActionsAs("staffX", "project-p4")).toEqual(NO_CLIENT_JOURNEY_ACTIONS);
    await archiveProject("project-p4", PROJECT_USERS.directorX);
    expect(await clientJourneyActionsAs("staffX", "project-p4")).toEqual(NO_CLIENT_JOURNEY_ACTIONS);
    expect(await clientJourneyActionsAs("staffZ", "project-p3")).toEqual(NO_CLIENT_JOURNEY_ACTIONS);
  });

  it("lets a leader edit, publish and manage links on an open project but not archive it", async () => {
    for (const persona of ["owner", "directorX"] as const) {
      expect(await clientJourneyActionsAs(persona, "project-p1")).toEqual({
        view: true,
        editDraft: true,
        publish: true,
        manageLinks: true,
        archive: false,
        unarchive: false,
      });
    }
    expect(await clientJourneyActionsAs("ctoY", "project-p2")).toMatchObject({ view: true, publish: true, archive: false });
  });

  it("keeps publish owner-only on a requiresOwnerApproval project", async () => {
    await requireOwnerApproval("project-p1");

    expect(await clientJourneyActionsAs("directorX", "project-p1")).toEqual({
      view: true,
      editDraft: true,
      publish: false,
      manageLinks: true,
      archive: false,
      unarchive: false,
    });
    expect(await clientJourneyActionsAs("owner", "project-p1")).toMatchObject({ publish: true, editDraft: true });
  });

  it("offers archive on completed and canceled projects only", async () => {
    expect(await clientJourneyActionsAs("ctoY", "project-p4")).toMatchObject({ archive: true, unarchive: false });
    expect(await clientJourneyActionsAs("directorX", "project-p5")).toMatchObject({ archive: true, unarchive: false });
    expect(await clientJourneyActionsAs("owner", "project-p3")).toMatchObject({ archive: false });
  });

  it("refuses draft edits and publishing on an archived project and keeps link management and unarchive", async () => {
    await archiveProject("project-p5", PROJECT_USERS.directorX);

    for (const persona of ["owner", "directorX"] as const) {
      expect(await clientJourneyActionsAs(persona, "project-p5")).toEqual({
        view: true,
        editDraft: false,
        publish: false,
        manageLinks: true,
        archive: false,
        unarchive: true,
      });
    }
  });
});

describe("TASK-101 archived directory filter", () => {
  async function summaryAs(persona: Persona, query = "") {
    const response = await projectApi(fixture[persona], `${SUMMARY_PATH}${query}`);
    expect(response.status).toBe(200);
    return projectSummaryResponseSchema.parse(await response.json()).summary;
  }

  it("leaves archived projects out of the list by default and adds them with archived=include", async () => {
    await archiveProject("project-p4", PROJECT_USERS.directorX);
    await archiveProject("project-p5", PROJECT_USERS.directorX);

    for (const persona of PERSONAS) {
      const visible = VISIBLE[persona];
      const live = visible.filter((id) => id !== "project-p4" && id !== "project-p5");
      expect((await listAs(persona)).items.map((item) => item.id)).toEqual(live);
      expect((await listAs(persona, "?archived=include")).items.map((item) => item.id)).toEqual(visible);
    }
    expect((await listAs("owner", "?lifecycle=completed")).items).toEqual([]);
    expect((await listAs("owner", "?lifecycle=completed&archived=include")).items).toHaveLength(1);
  });

  it("counts archived projects in the summary with archived=include only", async () => {
    const before = await summaryAs("owner");
    // An open project cannot be archived through the API; the stamp is written
    // directly so the health and needs-owner counts are covered as well.
    for (const id of ["project-p1", "project-p2", "project-p4"]) await archiveProject(id, PROJECT_USERS.directorX);

    expect(await summaryAs("owner")).toMatchObject({
      total: 2,
      lifecycleCounts: { draft: 0, active: 0, on_hold: 1, completed: 0, canceled: 1 },
      needsOwner: 0,
      healthCounts: { on_track: 1, at_risk: 0, off_track: 0, unknown: 0 },
    });
    expect(await summaryAs("owner", "?archived=include")).toEqual({ ...before, computedAt: expect.any(String) });
  });

  it("rejects a cursor minted without archived=include when it is used with it, and the reverse", async () => {
    await archiveProject("project-p5", PROJECT_USERS.directorX);
    const cursorOf = async (query: string) => encodeURIComponent((await listAs("owner", query)).nextCursor ?? "");
    const withoutArchived = await cursorOf("?limit=2");
    const withArchived = await cursorOf("?limit=2&archived=include");

    for (const query of [`?limit=2&archived=include&cursor=${withoutArchived}`, `?limit=2&cursor=${withArchived}`]) {
      await expectApiError(await projectApi(fixture.owner, `${PROJECTS_PATH}${query}`), 422, "VALIDATION_FAILED", {
        fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
      });
    }
    const next = await listAs("owner", `?limit=2&archived=include&cursor=${withArchived}`);
    expect(next.items.map((item) => item.id)).toEqual(["project-p3", "project-p4"]);
  });

  it("answers 422 for any other archived value on the list and the summary", async () => {
    for (const path of [PROJECTS_PATH, SUMMARY_PATH]) {
      for (const value of ["only", "", "true"]) {
        await expectApiError(await projectApi(fixture.owner, `${path}?archived=${value}`), 422, "VALIDATION_FAILED", {
          fieldErrors: { archived: [expect.any(String)] },
        });
      }
    }
  });
});
