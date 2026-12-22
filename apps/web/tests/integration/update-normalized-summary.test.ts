import { normalizeName } from "@dotteam/shared/contracts/common";
import { updateCommandResponseSchema } from "@dotteam/shared/contracts/updates";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  UPDATE_PROJECTS,
  projectUpdatesPath,
  restoreUpdateFixture,
  selectUpdateRows,
  setupUpdateApiFixture,
  updateApi,
  updatePath,
  type UpdateApiFixture,
} from "../helpers/update-fixture";

// TASK-078 (`B03-L1-05`): `update-commands.ts` writes `normalizeName(summary)`
// into `project_update.summary_normalized` on both draft create and summary
// edit, so TASK-084 search matches non-ASCII and whitespace variants through
// `instr(summary_normalized, ?)`.

let fixture: UpdateApiFixture;

beforeAll(async () => {
  fixture = await setupUpdateApiFixture();
});

beforeEach(async () => {
  await restoreUpdateFixture();
});

async function storedSummary(updateId: string) {
  const [row] = await selectUpdateRows<{ summary: string; summary_normalized: string }>(
    "SELECT summary, summary_normalized FROM project_update WHERE id = ?",
    updateId,
  );
  return row;
}

describe("project_update.summary_normalized on create and edit", () => {
  it("stores normalizeName(summary) on create, updates it on summary edit, and preserves it on non-summary edits", async () => {
    const initialSummary = "  Überblick\t  Phase\u00A01   Ready  ";
    const createdResponse = await updateApi(fixture.staff, "POST", projectUpdatesPath(UPDATE_PROJECTS.p), {
      body: {
        periodStart: "2026-12-14",
        periodEnd: "2026-12-20",
        summary: initialSummary,
        activeWork: "Drafting copy",
        nextSteps: "Review with design",
        completedTaskIds: [],
      },
      idempotencyKey: "norm-create-1",
    });
    expect(createdResponse.status).toBe(201);
    const created = updateCommandResponseSchema.parse(await createdResponse.json());
    expect(await storedSummary(created.update.id)).toEqual({
      summary: initialSummary,
      summary_normalized: "überblick phase 1 ready",
    });
    expect((await storedSummary(created.update.id))?.summary_normalized).toBe(normalizeName(initialSummary));

    // Editing another field without `summary` preserves `summary_normalized`.
    const keepResponse = await updateApi(fixture.staff, "PATCH", updatePath(created.update.id), {
      body: { expectedVersion: created.version, nextSteps: "Ship after review" },
      idempotencyKey: "norm-edit-keep",
    });
    expect(keepResponse.status).toBe(200);
    const kept = updateCommandResponseSchema.parse(await keepResponse.json());
    expect(await storedSummary(created.update.id)).toEqual({
      summary: initialSummary,
      summary_normalized: "überblick phase 1 ready",
    });

    // Editing `summary` rewrites `summary_normalized` with `normalizeName`.
    const revisedSummary = "  CAFÉ   Launch  Check\t\nDone ";
    const editedResponse = await updateApi(fixture.staff, "PATCH", updatePath(created.update.id), {
      body: { expectedVersion: kept.version, summary: revisedSummary },
      idempotencyKey: "norm-edit-summary",
    });
    expect(editedResponse.status).toBe(200);
    expect(await storedSummary(created.update.id)).toEqual({
      summary: revisedSummary,
      summary_normalized: "café launch check done",
    });
    expect((await storedSummary(created.update.id))?.summary_normalized).toBe(normalizeName(revisedSummary));
  });
});
