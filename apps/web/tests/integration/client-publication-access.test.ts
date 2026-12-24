import {
  clientJourneyResponseSchema,
  clientPreviewResponseSchema,
  clientPublicationCommandResponseSchema,
  deliverableCandidatesResponseSchema,
  emptyClientJourneyDraft,
  saveClientDraftResponseSchema,
} from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DUPLICATE_DELIVERABLE_MESSAGE, prepareSaveClientDraft, saveClientDraft } from "../../src/lib/client-journey/draft-commands";
import { UNKNOWN_FIELD_MESSAGE } from "../../src/lib/projects/project-create";
import { expectApiError } from "../helpers/api-envelope";
import {
  CP,
  attachEvidence,
  clientPath,
  clientWrite,
  command,
  expectNoWrite,
  fileItem,
  insertSyntheticFile,
  linkItem,
  markTombstoned,
  publish,
  publishBody,
  publishableFile,
  resetClientPublicationRows,
  saveDraft,
  setupClientPublicationFixture,
  siteDraft,
  storedJourney,
  withdrawEvidence,
} from "../helpers/client-publication-fixture";
import { planApi, type PlanApiFixture, type PlanApiMember } from "../helpers/milestone-fixture";

// TASK-100 routes over HTTP: roles and visibility on every route (`B04-L2-01`,
// 404 before 403 before 422/409), the shared draft (`B04-L2-02`) and the
// deliverable candidates (`B04-L2-07`).

let fixture: PlanApiFixture;

beforeAll(async () => {
  fixture = await setupClientPublicationFixture();
});

beforeEach(async () => {
  await resetClientPublicationRows();
});

const save = (member: PlanApiMember, body: unknown, key?: string | null) =>
  clientWrite(member, clientPath("/draft"), body, { method: "PUT", key });

describe("roles and visibility", () => {
  /** Every route with a valid request, so only authority can refuse it. */
  async function everyRoute() {
    await saveDraft(siteDraft({ deliverables: [linkItem("https://staging.dotteam.test/")] }));
    const { publication, version } = await publish();
    const target = `/publications/${publication.id}`;
    const assetId = publication.deliverables[0]!.assetId;
    const withdrawal = { expectedVersion: version, reason: "Synthetic reason" };
    return (projectId: string): [string, (member: PlanApiMember) => Promise<Response>][] => [
      ["state", (m) => planApi(m, clientPath("", projectId))],
      ["preview", (m) => planApi(m, clientPath("/preview", projectId))],
      ["candidates", (m) => planApi(m, clientPath("/deliverable-candidates", projectId))],
      ["draft", (m) => clientWrite(m, clientPath("/draft", projectId), { draft: siteDraft(), expectedVersion: version }, { method: "PUT" })],
      ["publish", (m) => clientWrite(m, clientPath("/publications", projectId), { expectedVersion: version, expectedSourceSignature: "s1" })],
      ["withdraw", (m) => clientWrite(m, clientPath(`${target}/withdraw`, projectId), withdrawal)],
      ["withdraw asset", (m) => clientWrite(m, clientPath(`${target}/assets/${assetId}/withdraw`, projectId), withdrawal)],
      [
        "approval",
        (m) =>
          clientWrite(m, clientPath(`${target}/approvals`, projectId), {
            expectedVersion: version,
            approverName: "Client",
            channel: "email",
            evidenceReference: "Mail",
            approvedOn: wibDate(publication.publishedAt),
          }),
      ],
    ];
  }

  it("answers Staff 403 and a leader or Staff outside the project the absent project's 404 on every route", async () => {
    const routes = await everyRoute();
    await expectNoWrite(async () => {
      for (const [, send] of routes(CP.site)) {
        await expectApiError(await send(fixture.staffDelivery), 403, "FORBIDDEN");
        await expectApiError(await send(fixture.ctoEng), 404, "NOT_FOUND");
        await expectApiError(await send(fixture.staffOps), 404, "NOT_FOUND");
      }
      for (const [, send] of routes("cp-absent")) {
        await expectApiError(await send(fixture.ctoEng), 404, "NOT_FOUND");
        await expectApiError(await send(fixture.directorDelivery), 404, "NOT_FOUND");
      }
    });
  });

  it("refuses before it reads the body, and refuses a publication of another project like an absent one", async () => {
    await saveDraft(siteDraft());
    const { publication } = await publish();
    await saveDraft(siteDraft({ milestones: [] }), { projectId: CP.other });
    await expectNoWrite(async () => {
      await expectApiError(await clientWrite(fixture.staffDelivery, clientPath("/publications"), "{", { key: null }), 403, "FORBIDDEN");
      for (const id of [publication.id, "cp-absent"]) {
        for (const suffix of ["withdraw", "assets/iso-absent-asset-000/withdraw", "approvals"]) {
          await expectApiError(
            await clientWrite(fixture.directorDelivery, clientPath(`/publications/${id}/${suffix}`, CP.other), {}),
            404,
            "NOT_FOUND",
          );
        }
      }
    });
  });

  it("serves the whole flow to a leader over HTTP with contract-shaped answers", async () => {
    const leader = fixture.directorDelivery;
    const empty = clientJourneyResponseSchema.parse(await (await planApi(leader, clientPath())).json()).journey;
    expect(empty).toMatchObject({
      draft: emptyClientJourneyDraft(),
      draftVersion: null,
      currentPublicationId: null,
      freshness: null,
      history: [],
    });

    const saved = await save(leader, { draft: siteDraft(), expectedVersion: null });
    expect(saved.status).toBe(200);
    expect(saveClientDraftResponseSchema.parse(await saved.json())).toMatchObject({ version: 1, draft: siteDraft() });

    const shown = clientPreviewResponseSchema.parse(await (await planApi(leader, clientPath("/preview"))).json());
    const published = await clientWrite(leader, clientPath("/publications"), publishBody(shown, "First version"));
    expect(published.status).toBe(201);
    const { publication, version } = clientPublicationCommandResponseSchema.parse(await published.json());
    expect(publication).toMatchObject({ pubVersion: 1, status: "current", changeNote: "First version", contentHash: shown.contentHash });

    const approval = await clientWrite(leader, clientPath(`/publications/${publication.id}/approvals`), {
      expectedVersion: version,
      approverName: "Synthetic Client",
      channel: "whatsapp",
      evidenceReference: "Chat of today",
      approvedOn: wibDate(publication.publishedAt),
    });
    expect(approval.status).toBe(201);
    const approved = clientPublicationCommandResponseSchema.parse(await approval.json());

    const withdrawn = await clientWrite(leader, clientPath(`/publications/${publication.id}/withdraw`), {
      expectedVersion: approved.version,
      reason: "Wrong photo",
    });
    expect(withdrawn.status).toBe(200);
    const state = clientJourneyResponseSchema.parse(await (await planApi(leader, clientPath())).json()).journey;
    expect(state).toMatchObject({ currentPublicationId: null, freshness: null, draftVersion: 4 });
    expect(state.history).toHaveLength(1);
    expect(state.history[0]).toMatchObject({
      status: "withdrawn",
      withdrawal: { reason: "Wrong photo", withdrawnBy: { id: leader.userId, name: leader.name } },
      approvals: [{ approverName: "Synthetic Client", recordedBy: { id: leader.userId, name: leader.name } }],
    });
  });

  it("shows no guard, audit or source value in the state answer", async () => {
    await saveDraft(siteDraft());
    await publish();
    const text = await (await planApi(fixture.directorDelivery, clientPath())).text();
    expect(text).not.toMatch(/source_versions|sourceVersions|payload_json|projectVersion|last_mutation/);
  });
});

/** The WIB calendar date of a UTC instant. */
function wibDate(instant: string): string {
  return new Date(Date.parse(instant) + 7 * 3_600_000).toISOString().slice(0, 10);
}

describe("draft", () => {
  it("creates once, then needs the current version, and replays a retry", async () => {
    const leader = fixture.directorDelivery;
    const first = { draft: siteDraft(), expectedVersion: null };
    const created = await (await save(leader, first, "draft-key")).json();
    expect(await expectNoWrite(async () => (await save(leader, first, "draft-key")).json())).toEqual(created);
    await expectNoWrite(async () => {
      await expectApiError(await save(leader, first), 409, "VERSION_CONFLICT");
      await expectApiError(await save(leader, { ...first, draft: siteDraft({ headline: "Other" }) }, "draft-key"), 409, "IDEMPOTENCY_CONFLICT", {
        reason: "PAYLOAD_MISMATCH",
      });
      await expectApiError(await save(leader, { ...first, expectedVersion: 7 }), 409, "VERSION_CONFLICT");
    });
    expect((await save(leader, { draft: siteDraft({ headline: "Second" }), expectedVersion: 1 })).status).toBe(200);
    await expectApiError(await save(leader, { ...first, expectedVersion: 1 }), 409, "VERSION_CONFLICT");
    const { draft } = clientJourneyResponseSchema.parse(await (await planApi(leader, clientPath())).json()).journey;
    expect(draft.headline).toBe("Second");
  });

  it("answers a version conflict for an update before the first save", async () => {
    await expectNoWrite(async () =>
      expectApiError(await save(fixture.directorDelivery, { draft: siteDraft(), expectedVersion: 1 }), 409, "VERSION_CONFLICT"),
    );
  });

  it("gives the loser of two concurrent first saves a version conflict", async () => {
    const [one, two] = await Promise.all(
      ["One", "Two"].map((headline) => prepareSaveClientDraft(env.DB, command({ draft: siteDraft({ headline }), expectedVersion: null }))),
    );
    if (one?.status !== "ready" || two?.status !== "ready") throw new Error("both saves should pass their checks");
    expect((await one.commit()).ok).toBe(true);
    expect(await two.commit()).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect((await storedJourney()).version).toBe(1);
  });

  it("names invalid fields by their draft path and refuses unknown keys and duplicate deliverables", async () => {
    const leader = fixture.directorDelivery;
    const revision = await publishableFile("cp-file-a");
    await expectNoWrite(async () => {
      const invalid = await save(leader, {
        draft: { ...siteDraft({ headline: "x".repeat(121), nextAction: { owner: "client", text: "", dueDate: "2027-02-30" } }), html: "<b>" },
        expectedVersion: null,
      });
      await expectApiError(invalid, 422, "VALIDATION_FAILED", {
        fieldErrors: {
          "draft.headline": ["Use at most 120 characters."],
          "draft.nextAction.dueDate": ["Use a calendar date in the form YYYY-MM-DD."],
          "draft.html": [UNKNOWN_FIELD_MESSAGE],
        },
      });
      const duplicates = siteDraft({
        deliverables: [fileItem(revision), linkItem("https://a.dotteam.test/"), fileItem(revision), linkItem("https://a.dotteam.test/")],
      });
      await expectApiError(await save(leader, { draft: duplicates, expectedVersion: null }), 422, "VALIDATION_FAILED", {
        fieldErrors: {
          "draft.deliverables.2.fileRevisionId": [DUPLICATE_DELIVERABLE_MESSAGE],
          "draft.deliverables.3.url": [DUPLICATE_DELIVERABLE_MESSAGE],
        },
      });
      expect((await save(leader, { draft: siteDraft(), expectedVersion: null }, null)).status).toBe(422);
    });
  });

  it("refuses a save on an archived project, in SQL too", async () => {
    await saveDraft(siteDraft());
    const prepared = await prepareSaveClientDraft(env.DB, command({ draft: siteDraft(), expectedVersion: 1 }));
    await env.DB.prepare("UPDATE project SET archived_at = '2026-12-20T03:00:00Z', archived_by_user_id = owner_user_id WHERE id = ?")
      .bind(CP.site)
      .run();
    const refused = { ok: false, code: "TRANSITION_REJECTED", reason: "project_archived" };
    if (prepared.status !== "ready") throw new Error("the save should pass its checks");
    expect(await expectNoWrite(prepared.commit)).toEqual(refused);
    expect(await saveClientDraft(env.DB, command({ draft: siteDraft(), expectedVersion: 1 }))).toEqual(refused);
  });
});

describe("deliverable candidates", () => {
  it("lists live revisions with non-withdrawn evidence of this project only", async () => {
    await publishableFile("cp-image");
    await publishableFile("cp-pdf", ["application/pdf"]);
    await attachEvidence("cp-image-r1", CP.otherTask);
    await insertSyntheticFile("cp-later", ["image/png", "image/png"]);
    await attachEvidence("cp-later-r1");
    await insertSyntheticFile("cp-foreign", ["image/png"], fixture.owner.userId);
    await attachEvidence("cp-foreign-r1", CP.otherTask);
    await insertSyntheticFile("cp-withdrawn");
    await withdrawEvidence(await attachEvidence("cp-withdrawn-r1"));
    await publishableFile("cp-deleted");
    await markTombstoned("cp-deleted");

    const response = await planApi(fixture.directorDelivery, clientPath("/deliverable-candidates"));
    expect(response.status).toBe(200);
    const { items } = deliverableCandidatesResponseSchema.parse(await response.json());
    expect(items.map((item) => [item.fileRevisionId, item.kind, item.task.id]).sort()).toEqual([
      ["cp-image-r1", "image", CP.siteTask],
      ["cp-later-r1", "image", CP.siteTask],
      ["cp-pdf-r1", "pdf", CP.siteTask],
    ]);
  });
});
