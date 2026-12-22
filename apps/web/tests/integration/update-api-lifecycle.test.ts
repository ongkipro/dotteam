import {
  UPDATE_ALREADY_POSTED_REASON,
  UPDATE_PERIOD_LENGTH_MESSAGE,
  UPDATE_PERIOD_ORDER_MESSAGE,
  UPDATE_NO_CHANGE_MESSAGE,
  projectUpdateDetailResponseSchema,
  projectUpdateListResponseSchema,
  updateCommandResponseSchema,
  updateSuggestedBlockerSchema,
  updateSuggestionsResponseSchema,
  type UpdateCommandResponse,
} from "@dotteam/shared/contracts/updates";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  UPDATE_TASK_ALREADY_REFERENCED_MESSAGE,
  UPDATE_TASK_NOT_REFERENCED_MESSAGE,
  editUpdate,
  prepareEditUpdate,
  preparePostUpdate,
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
  seedStatusChange,
  selectUpdateRows,
  setActivityTime,
  setupUpdateApiFixture,
  updateApi,
  updatePath,
  type UpdateApiFixture,
  type UpdateApiMember,
} from "../helpers/update-fixture";

// TASK-064 update post, edit, amend, reads and suggestions (`B02-L2-15`,
// DEC-022): posting writes revision 1 and a posted update never returns to
// draft; an amendment changes the current row and appends a revision; a
// second post is 422 `TRANSITION_REJECTED` `UPDATE_ALREADY_POSTED`; a stale
// version is 409; reads re-check the TASK-050 predicate on every page.

let fixture: UpdateApiFixture;
let keyCounter = 0;

beforeAll(async () => {
  fixture = await setupUpdateApiFixture();
});

beforeEach(async () => {
  await restoreUpdateFixture();
});

function nextKey(): string {
  keyCounter += 1;
  return `lifecycle-key-${keyCounter}`;
}

async function command(response: Response, status = 200): Promise<UpdateCommandResponse> {
  expect(response.status).toBe(status);
  return updateCommandResponseSchema.parse(await response.json());
}

async function draft(member: UpdateApiMember = fixture.staff, overrides: Record<string, unknown> = {}): Promise<UpdateCommandResponse> {
  return command(
    await updateApi(member, "POST", projectUpdatesPath(UPDATE_PROJECTS.p), {
      body: {
        periodStart: "2026-12-14",
        periodEnd: "2026-12-20",
        summary: "Synthetic summary",
        completedTaskIds: [UPDATE_TASKS.review],
        ...overrides,
      },
      idempotencyKey: nextKey(),
    }),
    201,
  );
}

function post(member: UpdateApiMember, updateId: string, expectedVersion: number, key = nextKey()): Promise<Response> {
  return updateApi(member, "POST", `${updatePath(updateId)}/post`, { body: { expectedVersion }, idempotencyKey: key });
}

function edit(member: UpdateApiMember, updateId: string, body: Record<string, unknown>, key = nextKey()): Promise<Response> {
  return updateApi(member, "PATCH", updatePath(updateId), { body, idempotencyKey: key });
}

describe("POST /api/v1/updates/:updateId/post", () => {
  it("posts a draft with revision 1 and refuses a second post with UPDATE_ALREADY_POSTED", async () => {
    const created = await draft();
    const posted = await command(await post(fixture.staff, created.update.id, 1));
    expect(posted.version).toBe(2);
    expect(posted.update).toMatchObject({ status: "posted", revisionCount: 1, amendedAt: null });
    expect(posted.update.postedAt).toMatch(/Z$/);
    expect(posted.update.revisions).toEqual([
      {
        revisionNumber: 1,
        periodStart: "2026-12-14",
        periodEnd: "2026-12-20",
        summary: "Synthetic summary",
        activeWork: "",
        nextSteps: "",
        createdAt: expect.stringMatching(/Z$/),
      },
    ]);
    await expectApiError(await post(fixture.staff, created.update.id, 2), 422, "TRANSITION_REJECTED", {
      reason: UPDATE_ALREADY_POSTED_REASON,
    });
    expect(await countUpdateRows()).toMatchObject({ project_update_revision: 1, notification: 0, audit_event: 2 });
  });

  it("replays a retried post with the same key after it committed", async () => {
    const created = await draft();
    const key = nextKey();
    const first = await command(await post(fixture.staff, created.update.id, 1, key));
    const retry = await command(await post(fixture.staff, created.update.id, 1, key));
    expect(retry.mutationId).toBe(first.mutationId);
    expect(retry.update.postedAt).toBe(first.update.postedAt);
    expect((await countUpdateRows()).project_update_revision).toBe(1);
  });

  it("answers a stale version with 409 and a version ahead with 409", async () => {
    const created = await draft();
    await command(await edit(fixture.staff, created.update.id, { expectedVersion: 1, summary: "Edited" }));
    await expectApiError(await post(fixture.staff, created.update.id, 1), 409, "VERSION_CONFLICT");
    await expectApiError(await post(fixture.staff, created.update.id, 9), 409, "VERSION_CONFLICT");
    expect((await countUpdateRows()).project_update_revision).toBe(0);
  });

  it("writes nothing when the author loses sight of the project between the checks and the write", async () => {
    const created = await draft();
    const prepared = await preparePostUpdate(env.DB, {
      actorId: UPDATE_USERS.staff,
      transport: "web",
      updateId: created.update.id,
      idempotencyKey: "post-race",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
    });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") return;
    const before = await countUpdateRows();
    await removeFromTeam(UPDATE_TEAMS.delivery, UPDATE_USERS.staff);
    expect(await prepared.commit()).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await countUpdateRows()).toEqual(before);
  });
});

describe("PATCH /api/v1/updates/:updateId", () => {
  it("edits a draft's sent fields and its task references without a revision", async () => {
    const created = await draft();
    const edited = await command(
      await edit(fixture.staff, created.update.id, {
        expectedVersion: 1,
        nextSteps: "Synthetic next",
        addCompletedTaskIds: [UPDATE_TASKS.work],
        removeCompletedTaskIds: [UPDATE_TASKS.review],
      }),
    );
    expect(edited.version).toBe(2);
    expect(edited.update).toMatchObject({
      status: "draft",
      summary: "Synthetic summary",
      nextSteps: "Synthetic next",
      revisionCount: 0,
      amendedAt: null,
      completedTasks: [{ id: UPDATE_TASKS.work }],
    });
    const [audit] = await selectUpdateRows<{ action: string }>(
      "SELECT action FROM audit_event ORDER BY rowid DESC LIMIT 1",
    );
    expect(audit?.action).toBe("update.edited");
  });

  it("amends a posted update: the current row changes, a revision is appended, earlier revisions stay", async () => {
    const created = await draft();
    await command(await post(fixture.staff, created.update.id, 1));
    const amended = await command(await edit(fixture.staff, created.update.id, { expectedVersion: 2, summary: "Amended" }));
    expect(amended.update).toMatchObject({ status: "posted", summary: "Amended", revisionCount: 2 });
    expect(amended.update.amendedAt).toMatch(/Z$/);
    expect(amended.update.revisions.map(({ revisionNumber, summary }) => ({ revisionNumber, summary }))).toEqual([
      { revisionNumber: 2, summary: "Amended" },
      { revisionNumber: 1, summary: "Synthetic summary" },
    ]);
    const [audit] = await selectUpdateRows<{ action: string }>(
      "SELECT action FROM audit_event ORDER BY rowid DESC LIMIT 1",
    );
    expect(audit?.action).toBe("update.amended");
  });

  it("replays a retried amendment with the same key", async () => {
    const created = await draft();
    await command(await post(fixture.staff, created.update.id, 1));
    const key = nextKey();
    const first = await command(await edit(fixture.staff, created.update.id, { expectedVersion: 2, summary: "Amended" }, key));
    const retry = await command(await edit(fixture.staff, created.update.id, { expectedVersion: 2, summary: "Amended" }, key));
    expect(retry.mutationId).toBe(first.mutationId);
    expect(retry.update.amendedAt).toBe(first.update.amendedAt);
    expect((await countUpdateRows()).project_update_revision).toBe(2);
  });

  it("replays amendment 1 after amendment 2 committed a second later", async () => {
    const created = await draft();
    await command(await post(fixture.staff, created.update.id, 1));
    const base = { actorId: UPDATE_USERS.staff, transport: "web" as const, updateId: created.update.id };
    const firstBody = JSON.stringify({ expectedVersion: 2, summary: "Amendment 1" });
    const at = Date.parse("2026-12-21T03:00:00Z");
    const first = await editUpdate(env.DB, { ...base, idempotencyKey: "amend-1", bodyText: firstBody, now: at });
    expect(first.ok).toBe(true);
    const second = await editUpdate(env.DB, {
      ...base,
      idempotencyKey: "amend-2",
      bodyText: JSON.stringify({ expectedVersion: 3, summary: "Amendment 2" }),
      now: at + 1000,
    });
    expect(second.ok && second.update.amendedAt).toBe("2026-12-21T03:00:01Z");
    const before = await countUpdateRows();
    const retry = await editUpdate(env.DB, { ...base, idempotencyKey: "amend-1", bodyText: firstBody, now: at + 5000 });
    expect(retry.ok && retry.replayed).toBe(true);
    expect(retry.ok && first.ok && retry.mutationId).toBe(first.ok && first.mutationId);
    // The replay re-reads the current row: amendment 2 stays.
    expect(retry.ok && retry.update.summary).toBe("Amendment 2");
    expect(await countUpdateRows()).toEqual(before);
    // Another request under amendment 1's key is still a mismatch.
    expect(
      await editUpdate(env.DB, {
        ...base,
        idempotencyKey: "amend-1",
        bodyText: JSON.stringify({ expectedVersion: 2, summary: "Changed" }),
      }),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "PAYLOAD_MISMATCH" });
  });

  it("checks a single period bound against the stored other bound", async () => {
    const created = await draft();
    // Stored period 2026-12-14..2026-12-20; 2027-01-15 is 32 days after the start.
    await expectApiError(
      await edit(fixture.staff, created.update.id, { expectedVersion: 1, periodEnd: "2027-01-15" }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { periodEnd: [UPDATE_PERIOD_LENGTH_MESSAGE] } },
    );
    await expectApiError(
      await edit(fixture.staff, created.update.id, { expectedVersion: 1, periodStart: "2026-12-21" }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { periodStart: [UPDATE_PERIOD_ORDER_MESSAGE] } },
    );
    const edited = await command(await edit(fixture.staff, created.update.id, { expectedVersion: 1, periodEnd: "2027-01-14" }));
    expect(edited.update.periodEnd).toBe("2027-01-14");
  });

  it("answers a stale amendment with 409 and leaves rows unchanged", async () => {
    const created = await draft();
    await command(await post(fixture.staff, created.update.id, 1));
    await command(await edit(fixture.staff, created.update.id, { expectedVersion: 2, summary: "First" }));
    const before = await countUpdateRows();
    await expectApiError(await edit(fixture.staff, created.update.id, { expectedVersion: 2, summary: "Second" }), 409, "VERSION_CONFLICT");
    expect(await countUpdateRows()).toEqual(before);
  });

  it("refuses a status field, an empty change, a repeated and an unreferenced task", async () => {
    const created = await draft();
    const id = created.update.id;
    await expectApiError(await edit(fixture.staff, id, { expectedVersion: 1, summary: "Edited", status: "draft" }), 422, "VALIDATION_FAILED", {
      fieldErrors: { status: ["This field is not accepted."] },
    });
    await expectApiError(await edit(fixture.staff, id, { expectedVersion: 1 }), 422, "VALIDATION_FAILED", {
      fieldErrors: { body: [UPDATE_NO_CHANGE_MESSAGE] },
    });
    await expectApiError(
      await edit(fixture.staff, id, { expectedVersion: 1, addCompletedTaskIds: [UPDATE_TASKS.review] }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { addCompletedTaskIds: [UPDATE_TASK_ALREADY_REFERENCED_MESSAGE] } },
    );
    await expectApiError(
      await edit(fixture.staff, id, { expectedVersion: 1, removeCompletedTaskIds: [UPDATE_TASKS.work] }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { removeCompletedTaskIds: [UPDATE_TASK_NOT_REFERENCED_MESSAGE] } },
    );
  });

  it("answers another member's posted update with 403 for an edit; a hidden one with 404", async () => {
    const created = await draft();
    await command(await post(fixture.staff, created.update.id, 1));
    await expectApiError(
      await edit(fixture.director, created.update.id, { expectedVersion: 2, summary: "Not mine" }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      await edit(fixture.opsStaff, created.update.id, { expectedVersion: 2, summary: "Hidden" }),
      404,
      "NOT_FOUND",
    );
  });

  it("writes nothing when the author loses sight of the project between the checks and the write", async () => {
    const created = await draft();
    const prepared = await prepareEditUpdate(env.DB, {
      actorId: UPDATE_USERS.staff,
      transport: "web",
      updateId: created.update.id,
      idempotencyKey: "edit-race",
      bodyText: JSON.stringify({ expectedVersion: 1, summary: "Late" }),
    });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") return;
    const before = await countUpdateRows();
    await removeFromTeam(UPDATE_TEAMS.delivery, UPDATE_USERS.staff);
    expect(await prepared.commit()).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await countUpdateRows()).toEqual(before);
  });
});

describe("update reads", () => {
  it("lists posted updates newest first across pages and re-checks visibility on every page", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const created = await draft();
      await command(await post(fixture.staff, created.update.id, 1));
      ids.push(created.update.id);
    }
    // Distinct `posted_at` instants, oldest first.
    for (const [index, id] of ids.entries()) {
      await env.DB.prepare("UPDATE project_update SET posted_at = ? WHERE id = ?")
        .bind(`2026-12-2${index}T03:00:00Z`, id)
        .run();
    }
    const first = projectUpdateListResponseSchema.parse(
      await (await updateApi(fixture.director, "GET", `${projectUpdatesPath(UPDATE_PROJECTS.p)}?limit=2`)).json(),
    );
    expect(first.items.map(({ id }) => id)).toEqual([ids[2], ids[1]]);
    expect(first.nextCursor).not.toBeNull();
    const second = projectUpdateListResponseSchema.parse(
      await (
        await updateApi(
          fixture.director,
          "GET",
          `${projectUpdatesPath(UPDATE_PROJECTS.p)}?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
        )
      ).json(),
    );
    expect(second.items.map(({ id }) => id)).toEqual([ids[0]]);

    // The feed shows the same updates to a member of the project's team, none to Ops.
    const feed = projectUpdateListResponseSchema.parse(await (await updateApi(fixture.teammate, "GET", "/api/v1/updates")).json());
    expect(feed.items.map(({ id }) => id)).toEqual([ids[2], ids[1], ids[0]]);
    const opsFeed = projectUpdateListResponseSchema.parse(await (await updateApi(fixture.opsStaff, "GET", "/api/v1/updates")).json());
    expect(opsFeed.items).toEqual([]);

    // A reader removed from the team between pages gets 404 on the next page.
    await removeFromTeam(UPDATE_TEAMS.delivery, UPDATE_USERS.director);
    const firstAsStaff = projectUpdateListResponseSchema.parse(
      await (await updateApi(fixture.teammate, "GET", `${projectUpdatesPath(UPDATE_PROJECTS.p)}?limit=1`)).json(),
    );
    await removeFromTeam(UPDATE_TEAMS.delivery, UPDATE_USERS.teammate);
    await expectApiError(
      await updateApi(
        fixture.teammate,
        "GET",
        `${projectUpdatesPath(UPDATE_PROJECTS.p)}?limit=1&cursor=${encodeURIComponent(firstAsStaff.nextCursor ?? "")}`,
      ),
      404,
      "NOT_FOUND",
    );
    // The project's owner keeps reading after leaving the team.
    expect((await updateApi(fixture.director, "GET", projectUpdatesPath(UPDATE_PROJECTS.p))).status).toBe(200);
  });

  it("refuses a cursor replayed under another status filter", async () => {
    for (let index = 0; index < 2; index += 1) {
      await draft();
    }
    const drafts = projectUpdateListResponseSchema.parse(
      await (await updateApi(fixture.staff, "GET", `${projectUpdatesPath(UPDATE_PROJECTS.p)}?status=draft&limit=1`)).json(),
    );
    expect(drafts.nextCursor).not.toBeNull();
    const replay = await updateApi(
      fixture.staff,
      "GET",
      `${projectUpdatesPath(UPDATE_PROJECTS.p)}?status=posted&limit=1&cursor=${encodeURIComponent(drafts.nextCursor ?? "")}`,
    );
    expect(replay.status).toBe(422);
  });

  it("reads a posted update in detail for the project's team and 404 for Ops", async () => {
    const created = await draft();
    await command(await post(fixture.staff, created.update.id, 1));
    const detail = projectUpdateDetailResponseSchema.parse(
      await (await updateApi(fixture.owner, "GET", updatePath(created.update.id))).json(),
    );
    expect(detail.update.revisions).toHaveLength(1);
    await expectApiError(await updateApi(fixture.opsDirector, "GET", updatePath(created.update.id)), 404, "NOT_FOUND");
    await expectApiError(await updateApi(fixture.staff, "GET", updatePath("update-absent")), 404, "NOT_FOUND");
  });
});

describe("GET /api/v1/projects/:projectId/updates/suggestions", () => {
  it("suggests tasks done in the WIB period and still done, and unresolved blockers", async () => {
    const doneEntry = await seedStatusChange(UPDATE_USERS.staff, UPDATE_TASKS.review, "done");
    // 2026-12-20 23:30 WIB, inside a period ending 2026-12-20.
    await setActivityTime(doneEntry, "2026-12-20T16:30:00Z");
    // Done after the period (2026-12-21 00:30 WIB): not suggested.
    const lateEntry = await seedStatusChange(UPDATE_USERS.staff, UPDATE_TASKS.work, "done");
    await setActivityTime(lateEntry, "2026-12-20T17:30:00Z");
    // Done in the period, then reopened: not suggested.
    const reopenedEntry = await seedStatusChange(UPDATE_USERS.teammate, UPDATE_TASKS.other, "done");
    await setActivityTime(reopenedEntry, "2026-12-18T03:00:00Z");
    await seedStatusChange(UPDATE_USERS.teammate, UPDATE_TASKS.other, "in_progress");
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO blocker (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date, status)
         VALUES ('update-blocker-open', ?, ?, ?, ?, 'Synthetic impact', 'Synthetic action', '2026-12-22', 'mitigating')`,
      ).bind(UPDATE_TASKS.other, UPDATE_PROJECTS.p, UPDATE_USERS.staff, UPDATE_USERS.director),
      env.DB.prepare(
        `INSERT INTO blocker (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date, status, resolution_reason, resolved_by_user_id, resolved_at)
         VALUES ('update-blocker-resolved', ?, ?, ?, ?, 'Synthetic impact', 'Synthetic action', '2026-12-21', 'resolved', 'Synthetic reason', ?, '2026-12-19T03:00:00Z')`,
      ).bind(UPDATE_TASKS.other, UPDATE_PROJECTS.p, UPDATE_USERS.staff, UPDATE_USERS.director, UPDATE_USERS.director),
    ]);
    const before = await countUpdateRows();
    const response = await updateApi(
      fixture.director,
      "GET",
      `${projectUpdatesPath(UPDATE_PROJECTS.p)}/suggestions?periodStart=2026-12-14&periodEnd=2026-12-20`,
    );
    expect(response.status).toBe(200);
    const body = updateSuggestionsResponseSchema.parse(await response.json());
    expect(body.completedTasks).toEqual([
      {
        task: { id: UPDATE_TASKS.review, title: `Synthetic ${UPDATE_TASKS.review}` },
        assignee: { id: UPDATE_USERS.staff, name: `Synthetic ${UPDATE_USERS.staff}` },
        doneAt: "2026-12-20T16:30:00Z",
      },
    ]);
    expect(body.openBlockers).toEqual([
      {
        id: "update-blocker-open",
        task: { id: UPDATE_TASKS.other, title: `Synthetic ${UPDATE_TASKS.other}` },
        status: "mitigating",
        impact: "Synthetic impact",
        nextAction: "Synthetic action",
        followUpDate: "2026-12-22",
        required: false,
        critical: false,
        owner: { id: UPDATE_USERS.director, name: `Synthetic ${UPDATE_USERS.director}` },
      },
    ]);
    expect(body.completedTasksTruncated).toBe(false);
    expect(await countUpdateRows()).toEqual(before);
    await expectApiError(
      await updateApi(fixture.opsStaff, "GET", `${projectUpdatesPath(UPDATE_PROJECTS.p)}/suggestions?periodStart=2026-12-14&periodEnd=2026-12-20`),
      404,
      "NOT_FOUND",
    );
  });

  it("orders same-second done entries by rowid, never by their random ids (B03-L1-08)", async () => {
    // All in 2026-12-19 10:00 WIB, inserted as other done, review done, work
    // done, other reopened, other done again. Each id runs against insertion
    // order, so an id tie-break in either the "last done entry" check or the
    // list order would pick other's first done entry or list review before work.
    const entries: [string, string][] = [
      [await seedStatusChange(UPDATE_USERS.teammate, UPDATE_TASKS.other, "done"), "update-activity-9"],
      [await seedStatusChange(UPDATE_USERS.staff, UPDATE_TASKS.review, "done"), "update-activity-3"],
      [await seedStatusChange(UPDATE_USERS.staff, UPDATE_TASKS.work, "done"), "update-activity-2"],
      [await seedStatusChange(UPDATE_USERS.teammate, UPDATE_TASKS.other, "in_progress"), "update-activity-8"],
      [await seedStatusChange(UPDATE_USERS.teammate, UPDATE_TASKS.other, "done"), "update-activity-1"],
    ];
    await env.DB.batch(
      entries.map(([id, newId]) =>
        env.DB.prepare("UPDATE task_activity SET id = ?, created_at = '2026-12-19T03:00:00Z' WHERE id = ?").bind(newId, id),
      ),
    );

    const response = await updateApi(
      fixture.director,
      "GET",
      `${projectUpdatesPath(UPDATE_PROJECTS.p)}/suggestions?periodStart=2026-12-14&periodEnd=2026-12-20`,
    );
    expect(response.status).toBe(200);
    const body = updateSuggestionsResponseSchema.parse(await response.json());
    expect(body.completedTasks.map(({ task }) => task.id)).toEqual([
      UPDATE_TASKS.other,
      UPDATE_TASKS.work,
      UPDATE_TASKS.review,
    ]);
    expect(body.completedTasks.every(({ doneAt }) => doneAt === "2026-12-19T03:00:00Z")).toBe(true);
  });
});

describe("update person contract (TASK-079)", () => {
  const blockerSuggestion = {
    id: "update-blocker-open",
    task: { id: UPDATE_TASKS.other, title: "Synthetic task" },
    status: "open",
    impact: "Synthetic impact",
    nextAction: "Synthetic action",
    followUpDate: "2026-12-22",
    required: false,
    critical: false,
  };

  it("rejects an empty or blank person name and accepts a display name", () => {
    for (const name of ["", "   "]) {
      expect(
        updateSuggestedBlockerSchema.safeParse({ ...blockerSuggestion, owner: { id: UPDATE_USERS.director, name } }).success,
      ).toBe(false);
    }
    expect(
      updateSuggestedBlockerSchema.safeParse({
        ...blockerSuggestion,
        owner: { id: UPDATE_USERS.director, name: `Synthetic ${UPDATE_USERS.director}` },
      }).success,
    ).toBe(true);
  });
});
