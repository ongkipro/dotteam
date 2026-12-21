import { addCalendarDays } from "@dotteam/shared";
import {
  UPDATE_PERIOD_LENGTH_MESSAGE,
  UPDATE_PERIOD_ORDER_MESSAGE,
  UPDATE_SUMMARY_EMPTY_MESSAGE,
  UPDATE_TEXT_TOO_LONG_MESSAGE,
  updateCommandResponseSchema,
} from "@dotteam/shared/contracts/updates";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  UPDATE_TASK_NOT_IN_PROJECT_MESSAGE,
  prepareCreateUpdate,
  type CreateUpdateCommand,
} from "../../src/lib/updates/update-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  UPDATE_PROJECTS,
  UPDATE_TASKS,
  UPDATE_TEAMS,
  UPDATE_USERS,
  countUpdateRows,
  projectUpdatesPath,
  removeFromTeam,
  restoreUpdateFixture,
  selectUpdateRows,
  setupUpdateApiFixture,
  updateApi,
  updatePath,
  type UpdateApiFixture,
} from "../helpers/update-fixture";

// TASK-064 update create (`B02-L2-15`): a member who sees the project writes
// a private draft with a WIB period of at most 31 days, a 1-4000 character
// summary and completed tasks of that project. The period and text bounds
// live in the shared contract, because the revision copy of an update
// (`project_update_revision.period_*`) is outside the guard's column scan.

let fixture: UpdateApiFixture;

beforeAll(async () => {
  fixture = await setupUpdateApiFixture();
});

beforeEach(async () => {
  await restoreUpdateFixture();
});

const VALID = {
  periodStart: "2026-12-14",
  periodEnd: "2026-12-20",
  summary: "Synthetic weekly summary",
  activeWork: "Synthetic active work",
  nextSteps: "Synthetic next steps",
  completedTaskIds: [UPDATE_TASKS.review],
};

function createDraft(member = fixture.staff, body: unknown = VALID, key = "create-key-1"): Promise<Response> {
  return updateApi(member, "POST", projectUpdatesPath(UPDATE_PROJECTS.p), { body, idempotencyKey: key });
}

describe("POST /api/v1/projects/:projectId/updates", () => {
  it("creates a draft with its completed tasks, audit, receipt and outbox, and no notification", async () => {
    const response = await createDraft();
    expect(response.status).toBe(201);
    const body = updateCommandResponseSchema.parse(await response.json());
    expect(body.version).toBe(1);
    expect(body.update).toMatchObject({
      project: { id: UPDATE_PROJECTS.p, name: `Synthetic ${UPDATE_PROJECTS.p}` },
      author: { id: UPDATE_USERS.staff },
      status: "draft",
      periodStart: "2026-12-14",
      periodEnd: "2026-12-20",
      summary: VALID.summary,
      activeWork: VALID.activeWork,
      nextSteps: VALID.nextSteps,
      completedTasks: [{ id: UPDATE_TASKS.review, title: `Synthetic ${UPDATE_TASKS.review}`, status: "in_review" }],
      postedAt: null,
      amendedAt: null,
      revisionCount: 0,
      revisions: [],
    });
    expect(await countUpdateRows()).toMatchObject({
      project_update: 1,
      project_update_task: 1,
      project_update_revision: 0,
      notification: 0,
      audit_event: 1,
      mutation_receipt: 1,
      outbox_event: 1,
    });
    const [audit] = await selectUpdateRows<{ action: string; actor_id: string }>(
      "SELECT action, actor_id FROM audit_event",
    );
    expect(audit).toEqual({ action: "update.created", actor_id: UPDATE_USERS.staff });
  });

  it("replays an identical retry and refuses the same key with another payload", async () => {
    const first = updateCommandResponseSchema.parse(await (await createDraft()).json());
    const retry = await createDraft();
    expect(retry.status).toBe(201);
    const replayed = updateCommandResponseSchema.parse(await retry.json());
    expect(replayed.mutationId).toBe(first.mutationId);
    expect(replayed.update.id).toBe(first.update.id);
    await expectApiError(await createDraft(fixture.staff, { ...VALID, summary: "Changed" }), 409, "IDEMPOTENCY_CONFLICT", {
      reason: "PAYLOAD_MISMATCH",
    });
    expect((await countUpdateRows()).project_update).toBe(1);
  });

  it("answers a hidden project and an absent one with the same 404 and writes nothing", async () => {
    const before = await countUpdateRows();
    await expectApiError(await createDraft(fixture.opsStaff), 404, "NOT_FOUND");
    await expectApiError(
      await updateApi(fixture.staff, "POST", projectUpdatesPath("update-project-absent"), {
        body: VALID,
        idempotencyKey: "create-key-absent",
      }),
      404,
      "NOT_FOUND",
    );
    expect(await countUpdateRows()).toEqual(before);
  });

  it("refuses a completed task of another project and writes nothing", async () => {
    const before = await countUpdateRows();
    await expectApiError(
      await createDraft(fixture.owner, { ...VALID, completedTaskIds: [UPDATE_TASKS.ops] }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { completedTaskIds: [UPDATE_TASK_NOT_IN_PROJECT_MESSAGE] } },
    );
    expect(await countUpdateRows()).toEqual(before);
  });

  it("accepts a 31-day period and refuses 32 days, an inverted period and a non-date", async () => {
    const start = "2026-12-01";
    expect((await createDraft(fixture.staff, { ...VALID, periodStart: start, periodEnd: addCalendarDays(start, 31) })).status).toBe(201);
    await expectApiError(
      await createDraft(fixture.staff, { ...VALID, periodStart: start, periodEnd: addCalendarDays(start, 32) }, "k-32"),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { periodEnd: [UPDATE_PERIOD_LENGTH_MESSAGE] } },
    );
    await expectApiError(
      await createDraft(fixture.staff, { ...VALID, periodStart: "2026-12-20", periodEnd: "2026-12-19" }, "k-inv"),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { periodEnd: [UPDATE_PERIOD_ORDER_MESSAGE] } },
    );
    const nonDate = await createDraft(fixture.staff, { ...VALID, periodStart: "2026-02-30" }, "k-date");
    const envelope = await expectApiError(nonDate, 422, "VALIDATION_FAILED", {
      fieldErrors: { periodStart: ["Use a calendar date in the form YYYY-MM-DD."] },
    });
    expect(envelope.fieldErrors).toBeDefined();
    expect((await countUpdateRows()).project_update).toBe(1);
  });

  it("stores a 4000-character summary verbatim and refuses 4001, blank and over-long sections", async () => {
    const summary = `  ${"s".repeat(3996)}\n `;
    const response = await createDraft(fixture.staff, { ...VALID, summary });
    expect(response.status).toBe(201);
    const [stored] = await selectUpdateRows<{ summary: string }>("SELECT summary FROM project_update");
    expect(stored?.summary).toBe(summary);
    await expectApiError(
      await createDraft(fixture.staff, { ...VALID, summary: "s".repeat(4001) }, "k-long"),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { summary: [UPDATE_TEXT_TOO_LONG_MESSAGE] } },
    );
    await expectApiError(await createDraft(fixture.staff, { ...VALID, summary: " \n\t" }, "k-blank"), 422, "VALIDATION_FAILED", {
      fieldErrors: { summary: [UPDATE_SUMMARY_EMPTY_MESSAGE] },
    });
    await expectApiError(
      await createDraft(fixture.staff, { ...VALID, nextSteps: "n".repeat(4001) }, "k-next"),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { nextSteps: [UPDATE_TEXT_TOO_LONG_MESSAGE] } },
    );
    expect((await countUpdateRows()).project_update).toBe(1);
  });

  it("answers unknown fields, including constructor and a raw __proto__ key, with 422", async () => {
    await expectApiError(await createDraft(fixture.staff, { ...VALID, status: "posted" }), 422, "VALIDATION_FAILED", {
      fieldErrors: { status: ["This field is not accepted."] },
    });
    await expectApiError(await createDraft(fixture.staff, { ...VALID, constructor: "x" }), 422, "VALIDATION_FAILED", {
      fieldErrors: { constructor: ["This field is not accepted."] },
    });
    const rawProto = `{"periodStart":"2026-12-14","periodEnd":"2026-12-20","summary":"s","__proto__":{"x":1}}`;
    // `expectApiError` compares the raw body, where `__proto__` is an own key.
    await expectApiError(await createDraft(fixture.staff, rawProto), 422, "VALIDATION_FAILED", {
      // An object literal `__proto__` key sets the prototype; JSON.parse makes an own key.
      fieldErrors: JSON.parse('{"__proto__":["This field is not accepted."]}') as Record<string, string[]>,
    });
    expect((await countUpdateRows()).project_update).toBe(0);
  });

  it("requires an Idempotency-Key", async () => {
    await expectApiError(
      await updateApi(fixture.staff, "POST", projectUpdatesPath(UPDATE_PROJECTS.p), { body: VALID }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] } },
    );
  });
});

describe("draft privacy", () => {
  it("shows a draft only to its author: 404 to the project's Director, the owner and a teammate", async () => {
    const created = updateCommandResponseSchema.parse(await (await createDraft()).json());
    const id = created.update.id;
    expect((await updateApi(fixture.staff, "GET", updatePath(id))).status).toBe(200);
    for (const reader of [fixture.director, fixture.owner, fixture.teammate, fixture.opsStaff]) {
      await expectApiError(await updateApi(reader, "GET", updatePath(id)), 404, "NOT_FOUND");
      await expectApiError(
        await updateApi(reader, "PATCH", updatePath(id), {
          body: { expectedVersion: 1, summary: "Hijack" },
          idempotencyKey: "hijack-1",
        }),
        404,
        "NOT_FOUND",
      );
      await expectApiError(
        await updateApi(reader, "POST", `${updatePath(id)}/post`, {
          body: { expectedVersion: 1 },
          idempotencyKey: "hijack-2",
        }),
        404,
        "NOT_FOUND",
      );
    }
    const list = (await (await updateApi(fixture.director, "GET", `${projectUpdatesPath(UPDATE_PROJECTS.p)}?status=draft`)).json()) as {
      items: unknown[];
    };
    expect(list.items).toEqual([]);
    const own = (await (await updateApi(fixture.staff, "GET", `${projectUpdatesPath(UPDATE_PROJECTS.p)}?status=draft`)).json()) as {
      items: { id: string }[];
    };
    expect(own.items.map((item) => item.id)).toEqual([id]);
  });
});

describe("create race", () => {
  function command(overrides: Partial<CreateUpdateCommand> = {}): CreateUpdateCommand {
    return {
      actorId: UPDATE_USERS.staff,
      transport: "web",
      projectId: UPDATE_PROJECTS.p,
      idempotencyKey: "race-key-1",
      bodyText: JSON.stringify(VALID),
      ...overrides,
    };
  }

  it("writes nothing when the author loses sight of the project after the checks", async () => {
    const prepared = await prepareCreateUpdate(env.DB, command());
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") return;
    const before = await countUpdateRows();
    await removeFromTeam(UPDATE_TEAMS.delivery, UPDATE_USERS.staff);
    expect(await prepared.commit()).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await countUpdateRows()).toEqual(before);
  });
});
