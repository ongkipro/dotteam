import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withdrawClientAsset, withdrawClientPublication } from "../../src/lib/client-journey/publication-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  CP,
  command,
  director,
  expectNoWrite,
  fileItem,
  publish,
  publishableFile,
  resetClientPublicationRows,
  saveDraft,
  setupClientPublicationFixture,
  siteDraft,
  storedJourney,
} from "../helpers/client-publication-fixture";
import { FILES_API_PATH, sendFileRequest } from "../helpers/files-fixtures";
import type { PlanApiFixture, PlanApiMember } from "../helpers/milestone-fixture";

// TASK-100 published-file tombstone guard (`B04-L2-13`, `security.file-access`):
// `DELETE /api/v1/files/:fileId` is 422 `file_published` for every role while a
// client link can serve a revision of the file.

let fixture: PlanApiFixture;

beforeAll(async () => {
  fixture = await setupClientPublicationFixture();
});

beforeEach(async () => {
  await resetClientPublicationRows();
});

const FILE = "cp-published";

const tombstone = (member: PlanApiMember, key?: string) =>
  sendFileRequest("DELETE", `${FILES_API_PATH}/${FILE}`, member.cookie, key === undefined ? {} : { idempotencyKey: key });

async function deletedAt(): Promise<string | null> {
  const row = await env.DB.prepare("SELECT deleted_at AS deletedAt FROM file_object WHERE id = ?").bind(FILE).first<{ deletedAt: string | null }>();
  return row!.deletedAt;
}

async function expectPublishedRefusal(): Promise<void> {
  await expectNoWrite(async () => {
    for (const member of [fixture.staffDelivery, fixture.directorDelivery, fixture.owner]) {
      await expectApiError(await tombstone(member), 422, "TRANSITION_REJECTED", { reason: "file_published" });
    }
  });
  expect(await deletedAt()).toBeNull();
}

/** The Staff uploader's file, published in the current version; its second revision is not published. */
async function publishFile() {
  await publishableFile(FILE, ["image/png", "image/png"], fixture.staffDelivery.userId);
  await saveDraft(siteDraft({ deliverables: [fileItem(`${FILE}-r1`)] }));
  return (await publish()).publication;
}

async function withdrawAsset(publicationId: string, assetId: string) {
  const outcome = await withdrawClientAsset(env.DB, {
    ...command({ expectedVersion: (await storedJourney()).version, reason: "Synthetic" }),
    publicationId,
    assetId,
  });
  expect(outcome.ok).toBe(true);
}

/** Pins `publicationId` with a `Final Handover` link, as the TASK-101 archive does. */
async function pinHandover(publicationId: string, expiresAt: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO share_link (id, project_id, token_hash, label, expires_at, final_handover, pinned_publication_id, created_by_user_id)
     VALUES ('cp-handover', ?, ?, 'Handover', ?, 1, ?, ?)`,
  )
    .bind(CP.site, "a".repeat(64), expiresAt, publicationId, director)
    .run();
}

describe("published-file tombstone guard", () => {
  it("refuses every role while the file is in the current publication, then allows it after the deliverable is withdrawn", async () => {
    const publication = await publishFile();
    await expectPublishedRefusal();
    await withdrawAsset(publication.id, publication.deliverables[0]!.assetId);
    expect((await tombstone(fixture.staffDelivery, "cp-tombstone")).status).toBe(200);
    expect(await deletedAt()).not.toBeNull();
    expect((await tombstone(fixture.staffDelivery, "cp-tombstone")).status).toBe(200);
  });

  it("allows the tombstone once the publication is withdrawn or replaced", async () => {
    const publication = await publishFile();
    await saveDraft(siteDraft());
    await publish();
    expect((await tombstone(fixture.staffDelivery)).status).toBe(200);

    await env.DB.prepare("UPDATE file_object SET deleted_at = NULL, deleted_by_user_id = NULL").run();
    await saveDraft(siteDraft({ deliverables: [fileItem(`${FILE}-r1`)] }));
    const again = await publish();
    expect(again.publication.deliverables[0]!.assetId).toBe(publication.deliverables[0]!.assetId);
    await expectPublishedRefusal();
    await withdrawClientPublication(env.DB, {
      ...command({ expectedVersion: again.version, reason: "Synthetic" }),
      publicationId: again.publication.id,
    });
    expect((await tombstone(fixture.directorDelivery)).status).toBe(200);
  });

  it("keeps a version pinned by a non-revoked Final Handover link, expired or not, and frees it on revocation", async () => {
    const publication = await publishFile();
    await saveDraft(siteDraft());
    await publish();
    await pinHandover(publication.id, "2099-01-01T00:00:00Z");
    await expectPublishedRefusal();
    await env.DB.prepare("UPDATE share_link SET created_at = '2026-01-01T00:00:00Z', expires_at = '2026-01-02T00:00:00Z'").run();
    await expectPublishedRefusal();
    await env.DB.prepare(
      "UPDATE share_link SET status = 'revoked', revoked_at = '2026-12-20T00:00:00Z', revoked_by_user_id = created_by_user_id",
    ).run();
    expect((await tombstone(fixture.staffDelivery)).status).toBe(200);
  });

  it("frees a pinned version once it is withdrawn", async () => {
    const publication = await publishFile();
    await pinHandover(publication.id, "2099-01-01T00:00:00Z");
    await withdrawClientPublication(env.DB, {
      ...command({ expectedVersion: (await storedJourney()).version, reason: "Synthetic" }),
      publicationId: publication.id,
    });
    expect((await tombstone(fixture.staffDelivery)).status).toBe(200);
  });

  it("keeps hidden and absent files a 404 and unpublished files deletable", async () => {
    await publishFile();
    await expectApiError(await tombstone(fixture.staffOps), 404, "NOT_FOUND");
    await publishableFile("cp-free");
    expect((await sendFileRequest("DELETE", `${FILES_API_PATH}/cp-free`, fixture.directorDelivery.cookie)).status).toBe(200);
  });
});
