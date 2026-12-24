import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  APPROVAL_ASSET_MESSAGE,
  APPROVAL_BEFORE_PUBLICATION_MESSAGE,
  APPROVAL_IN_FUTURE_MESSAGE,
  prepareRecordExternalApproval,
  recordExternalApproval,
} from "../../src/lib/client-journey/external-approval-commands";
import { prepareSaveClientDraft } from "../../src/lib/client-journey/draft-commands";
import {
  prepareWithdrawClientAsset,
  prepareWithdrawClientPublication,
  withdrawClientAsset,
  withdrawClientPublication,
} from "../../src/lib/client-journey/publication-commands";
import { readClientJourney } from "../../src/lib/client-journey/publication-read";
import { createDb } from "../../src/db/client";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import {
  CP,
  command,
  director,
  expectNoWrite,
  fileItem,
  linkItem,
  publish,
  publishableFile,
  resetClientPublicationRows,
  saveDraft,
  setupClientPublicationFixture,
  siteDraft,
  storedJourney,
  storedPublications,
  storedSnapshot,
  type ServiceOptions,
} from "../helpers/client-publication-fixture";
import { PLAN_USERS, wibDateOffset } from "../helpers/milestone-fixture";

// TASK-100 withdrawal (AC-CJ-09, `B04-L2-06`) and manually recorded external
// approvals (AC-CJ-06, `B04-L2-10`).

beforeAll(async () => {
  await setupClientPublicationFixture();
});

beforeEach(async () => {
  await resetClientPublicationRows();
});

const run = (sql: string, ...params: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...params)
    .run();

async function withdraw(publicationId: string, options: ServiceOptions & { expectedVersion?: number } = {}) {
  const expectedVersion = options.expectedVersion ?? (await storedJourney()).version;
  return withdrawClientPublication(env.DB, {
    ...command({ expectedVersion, reason: "Wrong content" }, options),
    publicationId,
  });
}

async function withdrawAsset(publicationId: string, assetId: string, options: ServiceOptions = {}) {
  return withdrawClientAsset(env.DB, {
    ...command({ expectedVersion: (await storedJourney()).version, reason: "Wrong file" }, options),
    publicationId,
    assetId,
  });
}

async function approve(publicationId: string, overrides: Record<string, unknown> = {}, options: ServiceOptions = {}) {
  return recordExternalApproval(env.DB, {
    ...command(
      {
        expectedVersion: (await storedJourney()).version,
        approverName: "Synthetic Client",
        channel: "email",
        evidenceReference: "Mail of the review",
        approvedOn: "2026-12-10",
        ...overrides,
      },
      options,
    ),
    publicationId,
  });
}

async function readState(now?: number) {
  const scope = await loadActorScope(createDb(env.DB), director);
  const journey = await readClientJourney(env.DB, scope!, CP.site, now);
  return journey!;
}

const WITHDRAWN = { ok: false, code: "TRANSITION_REJECTED", reason: "publication_withdrawn" };

describe("publication withdrawal", () => {
  it("clears the current pointer, keeps the row, and a re-publish creates v3 without the withdrawn entry", async () => {
    await saveDraft(siteDraft());
    const first = await publish();
    await saveDraft(siteDraft({ headline: "Second" }));
    const second = await publish();
    const stored = await storedPublications();
    const outcome = await withdraw(second.publication.id);
    expect(outcome).toMatchObject({ ok: true, publication: { status: "withdrawn", withdrawal: { reason: "Wrong content" } } });
    expect(await storedJourney()).toMatchObject({ current_publication_id: null, last_published_at: second.publication.publishedAt });
    expect(await storedPublications()).toEqual(stored);
    expect((await readState()).history.map((entry) => [entry.pubVersion, entry.status])).toEqual([
      [2, "withdrawn"],
      [1, "superseded"],
    ]);

    expect((await publish()).publication.pubVersion).toBe(3);
    expect((await storedSnapshot(3)).releaseLog.map((entry) => entry.version)).toEqual([1]);
    expect((await storedPublications())[2]!.previous_publication_id).toBeNull();
    expect(first.publication.status).toBe("current");
  });

  it("keeps the pointer when a superseded version is withdrawn", async () => {
    await saveDraft(siteDraft());
    const first = await publish();
    const second = await publish();
    expect(await withdraw(first.publication.id)).toMatchObject({ ok: true });
    expect((await storedJourney()).current_publication_id).toBe(second.publication.id);
    expect((await readState()).freshness).toMatchObject({ state: "current" });
  });

  it("replays a retry, refuses a second withdrawal and decides a race in SQL", async () => {
    await saveDraft(siteDraft());
    const { publication, version } = await publish();
    const racing = await prepareWithdrawClientPublication(env.DB, {
      ...command({ expectedVersion: version, reason: "Late" }),
      publicationId: publication.id,
    });
    const options = { expectedVersion: version, key: "cp-withdraw" };
    const first = await withdraw(publication.id, options);
    await expectNoWrite(async () => {
      expect(await withdraw(publication.id, options)).toEqual(first);
      expect(await withdraw(publication.id)).toEqual(WITHDRAWN);
      if (racing.status !== "ready") throw new Error("the racing withdrawal should pass its checks");
      expect(await racing.commit()).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    });
  });

  it("stays open to a leader on a strategic and on an archived project", async () => {
    await saveDraft(siteDraft({ deliverables: [linkItem("https://a.dotteam.test/")] }));
    const { publication } = await publish();
    await run(
      "UPDATE project SET requires_owner_approval = 1, archived_at = '2026-12-20T03:00:00Z', archived_by_user_id = owner_user_id WHERE id = ?",
      CP.site,
    );
    expect(await withdrawAsset(publication.id, publication.deliverables[0]!.assetId)).toMatchObject({ ok: true });
    expect(await withdraw(publication.id)).toMatchObject({ ok: true });
  });

  it("requires a reason", async () => {
    await saveDraft(siteDraft());
    const { publication, version } = await publish();
    const outcome = await expectNoWrite(() =>
      withdrawClientPublication(env.DB, { ...command({ expectedVersion: version, reason: "  " }), publicationId: publication.id }),
    );
    expect(outcome).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: { reason: ["Enter a reason."] } });
  });
});

describe("deliverable withdrawal", () => {
  it("withdraws one deliverable of one version and keeps the publication current", async () => {
    const image = await publishableFile("cp-image");
    await saveDraft(siteDraft({ deliverables: [fileItem(image), linkItem("https://a.dotteam.test/")] }));
    const first = await publish();
    const second = await publish();
    const [asset, other] = second.publication.deliverables;
    const payload = (await storedPublications())[1];
    const outcome = await withdrawAsset(second.publication.id, asset!.assetId);
    expect(outcome).toMatchObject({
      ok: true,
      publication: {
        status: "current",
        deliverables: [
          { assetId: asset!.assetId, withdrawal: { reason: "Wrong file", withdrawnBy: { id: director } } },
          { assetId: other!.assetId, withdrawal: null },
        ],
      },
    });
    expect((await storedPublications())[1]).toEqual(payload);
    // The same public id in v1 stays available: a withdrawal names one version.
    const v1 = (await readState()).history.find((entry) => entry.id === first.publication.id)!;
    expect(v1.deliverables.map((item) => item.withdrawal)).toEqual([null, null]);
    await expectNoWrite(async () => {
      expect(await withdrawAsset(second.publication.id, asset!.assetId)).toEqual({
        ok: false,
        code: "TRANSITION_REJECTED",
        reason: "asset_unavailable",
      });
      expect(await withdrawAsset(second.publication.id, "cp-absent-asset-000")).toEqual({ ok: false, code: "NOT_FOUND" });
    });
    await withdraw(second.publication.id);
    expect(await expectNoWrite(() => withdrawAsset(second.publication.id, other!.assetId))).toEqual(WITHDRAWN);
  });
});

describe("external approvals", () => {
  // 18:30 UTC on 9 December is 10 December in WIB.
  const PUBLISHED = Date.parse("2026-12-09T18:30:00Z");
  const NOW = Date.parse("2026-12-11T18:30:00Z");

  /** v1 with an image and a link, v2 with the link only, both published on 10 December WIB. */
  async function twoVersions() {
    const image = await publishableFile("cp-image");
    await run("UPDATE project SET created_at = '2026-12-09T00:00:00Z' WHERE id = ?", CP.site);
    await saveDraft(siteDraft({ deliverables: [fileItem(image), linkItem("https://a.dotteam.test/")] }));
    const first = await publish({ now: PUBLISHED });
    await saveDraft(siteDraft({ deliverables: [linkItem("https://a.dotteam.test/")] }));
    const second = await publish({ now: PUBLISHED });
    return { first: first.publication, second: second.publication };
  }

  it("records the claimed approver apart from the recorder and changes nothing else", async () => {
    const { first } = await twoVersions();
    const stateOf = () =>
      env.DB.prepare(
        `SELECT (SELECT group_concat(status || version) FROM task) AS tasks, (SELECT group_concat(status || version) FROM milestone) AS milestones,
                (SELECT group_concat(lifecycle || version) FROM project) AS projects`,
      ).first();
    const before = await stateOf();
    const asset = first.deliverables[0]!.assetId;
    const outcome = await approve(first.id, { assetId: asset, note: "Said yes" }, { now: NOW });
    expect(outcome).toMatchObject({
      ok: true,
      publication: {
        approvals: [
          {
            assetId: asset,
            approverName: "Synthetic Client",
            channel: "email",
            evidenceReference: "Mail of the review",
            approvedOn: "2026-12-10",
            note: "Said yes",
            recordedBy: { id: director },
          },
        ],
      },
    });
    expect(await approve(first.id, { approvedOn: "2026-12-12" }, { now: NOW })).toMatchObject({ ok: true });
    expect(await stateOf()).toEqual(before);
    const approvals = (await readState()).history.find((entry) => entry.id === first.id)!.approvals;
    expect(approvals.map((entry) => entry.assetId)).toEqual([asset, null]);
  });

  it("refuses a future WIB date, a date before the publication and another version's deliverable", async () => {
    const { first, second } = await twoVersions();
    const refusal = (field: string, message: string) => ({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { [field]: [message] },
    });
    await expectNoWrite(async () => {
      expect(await approve(first.id, { approvedOn: "2026-12-13" }, { now: NOW })).toEqual(refusal("approvedOn", APPROVAL_IN_FUTURE_MESSAGE));
      expect(await approve(first.id, { approvedOn: "2026-12-09" }, { now: NOW })).toEqual(
        refusal("approvedOn", APPROVAL_BEFORE_PUBLICATION_MESSAGE),
      );
      expect(await approve(second.id, { assetId: first.deliverables[0]!.assetId }, { now: NOW })).toEqual(
        refusal("assetId", APPROVAL_ASSET_MESSAGE),
      );
    });
    // The publication's own WIB day, although its UTC date is the day before.
    expect(await approve(first.id, { approvedOn: "2026-12-10" }, { now: NOW })).toMatchObject({ ok: true });
  });

  it("refuses a withdrawn version and a stale journey version", async () => {
    const { first } = await twoVersions();
    await withdraw(first.id);
    await expectNoWrite(async () => {
      expect(await approve(first.id, {}, { now: NOW })).toEqual(WITHDRAWN);
      expect(await approve(first.id, { expectedVersion: 1 }, { now: NOW })).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    });
  });
});

describe("authority and state at commit", () => {
  /** Every command but publish, past its checks against the current version. */
  async function inFlightCommands() {
    await saveDraft(siteDraft({ deliverables: [linkItem("https://a.dotteam.test/")] }));
    const { publication, version } = await publish();
    const publicationId = publication.id;
    const withdrawal = { expectedVersion: version, reason: "Synthetic" };
    const prepared = {
      draft: await prepareSaveClientDraft(env.DB, command({ draft: siteDraft(), expectedVersion: version })),
      withdraw: await prepareWithdrawClientPublication(env.DB, { ...command(withdrawal), publicationId }),
      withdrawAsset: await prepareWithdrawClientAsset(env.DB, {
        ...command(withdrawal),
        publicationId,
        assetId: publication.deliverables[0]!.assetId,
      }),
      approval: await prepareRecordExternalApproval(env.DB, {
        ...command({
          expectedVersion: version,
          approverName: "Synthetic Client",
          channel: "email",
          evidenceReference: "Mail",
          approvedOn: wibDateOffset(0),
        }),
        publicationId,
      }),
    };
    return { publicationId, prepared };
  }

  it.each([
    ["demoted to Staff", `UPDATE member SET role = 'staff' WHERE user_id = '${director}'`, "FORBIDDEN"],
    [
      "moved out of the project",
      `UPDATE project SET owner_user_id = '${PLAN_USERS.ctoEng}' WHERE id = '${CP.site}'; DELETE FROM project_team WHERE project_id = '${CP.site}'`,
      "NOT_FOUND",
    ],
  ])("refuses every command of a leader %s", async (_name, change, code) => {
    const { prepared } = await inFlightCommands();
    for (const statement of change.split("; ")) {
      await run(statement);
    }
    await expectNoWrite(async () => {
      for (const [name, attempt] of Object.entries(prepared)) {
        if (attempt.status !== "ready") throw new Error(`${name} decided early`);
        expect(await attempt.commit(), name).toEqual({ ok: false, code });
      }
    });
    await run("UPDATE member SET role = 'director' WHERE user_id = ?", director);
  });

  it("refuses withdrawals and approvals of a publication withdrawn before the commit", async () => {
    const { publicationId, prepared } = await inFlightCommands();
    await insertPublicationWithdrawalRow(publicationId);
    await expectNoWrite(async () => {
      for (const name of ["withdraw", "withdrawAsset", "approval"] as const) {
        const attempt = prepared[name];
        if (attempt.status !== "ready") throw new Error(`${name} decided early`);
        expect(await attempt.commit(), name).toEqual(WITHDRAWN);
      }
    });
  });
});

/** The withdrawal row alone, without the journey version bump a command adds. */
async function insertPublicationWithdrawalRow(publicationId: string): Promise<void> {
  await run(
    "INSERT INTO client_publication_withdrawal (id, publication_id, project_id, reason, withdrawn_by_user_id) VALUES ('cp-w', ?, ?, 'Direct', ?)",
    publicationId,
    CP.site,
    director,
  );
}

describe("state read", () => {
  it("reports Awaiting update once the cadence has passed", async () => {
    await run("UPDATE project SET publication_cadence_days = 3 WHERE id = ?", CP.site);
    await saveDraft(siteDraft());
    const { publication } = await publish();
    const at = (days: number) => readState(Date.parse(publication.publishedAt) + days * 86_400_000);
    expect((await at(3)).freshness).toEqual({ state: "current", daysSincePublication: 3, cadenceDays: 3, label: null });
    expect((await at(4)).freshness).toEqual({
      state: "awaiting_update",
      daysSincePublication: 4,
      cadenceDays: 3,
      label: "Awaiting update",
    });
  });

  it("lists the newest 50 publications", async () => {
    await saveDraft(siteDraft());
    await publish();
    const [row] = await storedPublications();
    await env.DB.batch(
      Array.from({ length: 51 }, (_, index) =>
        env.DB.prepare(
          `INSERT INTO client_publication (id, project_id, pub_version, payload_json, content_hash, source_versions_json, published_by_user_id, published_at)
           VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`,
        ).bind(`cp-bulk-${index}`, CP.site, index + 2, row!.payload_json, row!.content_hash, director, row!.published_at),
      ),
    );
    const { history } = await readState();
    expect([history.length, history[0]!.pubVersion, history[49]!.pubVersion]).toEqual([50, 52, 3]);
  });
});
