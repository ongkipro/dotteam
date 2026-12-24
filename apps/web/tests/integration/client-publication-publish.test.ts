import { contentHash } from "@dotteam/shared";
import { CLIENT_DELIVERABLES_MAX, clientSnapshotSchema } from "@dotteam/shared/contracts/client-journey";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { previewClientJourney } from "../../src/lib/client-journey/draft-preview";
import { preparePublishClientJourney, publishClientJourney } from "../../src/lib/client-journey/publication-commands";
import { renderClientJourneyDocument } from "../../src/lib/client-journey/render";
import { RISK_NOTE_REQUIRED_MESSAGE, DELIVERABLE_UNAVAILABLE_MESSAGE } from "../../src/lib/client-journey/snapshot-build";
import {
  CP,
  INTERNAL_WORDS,
  attachEvidence,
  clientRowCounts,
  command,
  director,
  expectNoWrite,
  fileItem,
  insertSyntheticFile,
  linkItem,
  markTombstoned,
  preview,
  publish,
  publishBody,
  publishableFile,
  resetClientPublicationRows,
  saveDraft,
  setupClientPublicationFixture,
  siteDraft,
  storedJourney,
  storedPublications,
  storedSnapshot,
  withdrawEvidence,
  type ServiceOptions,
} from "../helpers/client-publication-fixture";
import { PLAN_TEAMS, PLAN_USERS, planApi, seedPlanBlocker, seedPlanUpdate, utcHoursAgo, wibDateOffset, type PlanApiFixture } from "../helpers/milestone-fixture";

// TASK-100 snapshot and publish (AC-07, AC-CJ-03, AC-CJ-04, AC-INT-03,
// AC-INT-04; `B04-L1-01`, `B04-L1-05`, `B04-L1-06`, `B04-L2-03`): preview and
// publication are the same snapshot, a publication never changes, and every
// refusal, before or inside the guarded batch, writes nothing.

let fixture: PlanApiFixture;

beforeAll(async () => {
  fixture = await setupClientPublicationFixture();
});

beforeEach(async () => {
  await resetClientPublicationRows();
});

const SOURCES_CHANGED = { ok: false, code: "VERSION_CONFLICT", reason: "sources_changed" };

async function readyPublish(options: ServiceOptions = {}) {
  const prepared = await preparePublishClientJourney(env.DB, command(publishBody(await preview(options)), options));
  if (prepared.status !== "ready") {
    throw new Error(`publish decided early: ${JSON.stringify(prepared.outcome)}`);
  }
  return prepared;
}

const run = (sql: string, ...params: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...params)
    .run();

describe("preview and publication", () => {
  it("share one content hash and one document for the same draft, sources and clock", async () => {
    const image = await publishableFile("cp-image");
    const pdf = await publishableFile("cp-pdf", ["application/pdf"]);
    await saveDraft(
      siteDraft({ deliverables: [fileItem(image), fileItem(pdf, "Contract summary"), linkItem("https://staging.dotteam.test/a")] }),
    );
    const now = Math.floor(Date.now() / 1000) * 1000;
    const shown = await preview({ now });
    const outcome = await publishClientJourney(env.DB, command(publishBody(shown, "First"), { now }));
    expect(outcome).toMatchObject({ ok: true, version: 2 });

    const [row] = await storedPublications();
    expect(row).toMatchObject({
      pub_version: 1,
      content_hash: shown.contentHash,
      change_note: "First",
      previous_publication_id: null,
      published_by_user_id: director,
      published_at: new Date(now).toISOString().replace(".000Z", "Z"),
    });
    const snapshot = clientSnapshotSchema.parse(JSON.parse(row!.payload_json));
    expect(snapshot).toMatchObject({ pubVersion: 1, publishedAt: row!.published_at });
    expect(await contentHash(snapshot)).toBe(shown.contentHash);
    const files = new Map([
      [snapshot.deliverables[0]!.assetId, "/files/cp-image/revisions/cp-image-r1"],
      [snapshot.deliverables[1]!.assetId, "/files/cp-pdf/revisions/cp-pdf-r1"],
    ]);
    const stored = renderClientJourneyDocument(snapshot, {
      mode: "preview",
      now,
      cadenceDays: 7,
      assetUrl: (assetId) => files.get(assetId) ?? "/missing",
    });
    expect(stored).toBe(shown.html);
    expect(shown.html).toContain("/files/cp-image/revisions/cp-image-r1");
    expect(await storedJourney()).toEqual({ version: 2, current_publication_id: row!.id, last_published_at: row!.published_at });
  });

  it("carries the allowlisted fields and no internal wording, id, person or file name", async () => {
    const image = await publishableFile("cp-image");
    await seedPlanBlocker({ id: "cp-blocker", projectId: CP.site, taskId: CP.siteTask, required: false });
    await saveDraft(siteDraft({ deliverables: [fileItem(image)] }));
    const { publication } = await publish();
    const snapshot = await storedSnapshot(1);
    expect(snapshot).toEqual({
      schemaVersion: 1,
      pubVersion: 1,
      publishedAt: publication.publishedAt,
      headline: "Launch is on schedule",
      objective: "A faster public site.",
      lifecycle: "active",
      schedule: { startDate: null, targetDate: null },
      reportingPeriod: null,
      timeZone: "Asia/Jakarta",
      health: { state: "on_track", riskNote: null, computedAt: publication.publishedAt },
      progress: {
        reportingMode: "finite",
        basis: { baselineVersion: 1, milestoneCount: 2 },
        percent: 50,
        rounding: "floor_whole_percent",
        computedAt: publication.publishedAt,
      },
      milestones: [
        { title: "Design approved", status: "completed", targetDate: wibDateOffset(10) },
        { title: "Site live", status: "active", targetDate: wibDateOffset(20) },
      ],
      latestUpdate: { summary: "Design is approved.", details: "Next we build the pages." },
      deliverables: [
        { kind: "image", assetId: publication.deliverables[0]!.assetId, title: "Approved artwork", altText: "Synthetic artwork", available: true },
      ],
      nextAction: { owner: "client", text: "Send the final photos.", dueDate: "2027-01-15" },
      contact: { name: "Synthetic Contact", channel: "hello@dotteam.test" },
      releaseLog: [],
    });
    const text = JSON.stringify(snapshot);
    for (const word of [...Object.values(INTERNAL_WORDS), ...Object.values(CP), "Synthetic impact", "cp-image", director]) {
      expect(text).not.toContain(word);
    }
  });

  it("keeps a deliverable's public id across publications and never repeats a random one", async () => {
    const image = await publishableFile("cp-image");
    const deliverables = [fileItem(image), linkItem("https://staging.dotteam.test/")];
    await saveDraft(siteDraft({ deliverables }));
    const first = await publish();
    await saveDraft(siteDraft({ headline: "Second", deliverables: [...deliverables].reverse() }));
    const second = await publish();
    const ids = (from: typeof first) => from.publication.deliverables.map((item) => item.assetId).sort();
    expect(ids(second)).toEqual(ids(first));
    expect(new Set(ids(first)).size).toBe(2);
    expect(ids(first).every((id) => /^[A-Za-z0-9_-]{43}$/.test(id))).toBe(true);
  });

  it("re-publishes unchanged content as a new version with the same hash and lists earlier versions", async () => {
    await saveDraft(siteDraft());
    const first = await publish();
    const second = await publish();
    expect(second.publication).toMatchObject({ pubVersion: 2, status: "current" });
    const [v1, v2] = await storedPublications();
    expect(v2!.previous_publication_id).toBe(v1!.id);
    expect((await storedSnapshot(2)).releaseLog).toEqual([
      { version: 1, publishedAt: first.publication.publishedAt, headline: "Launch is on schedule", summary: "Design is approved." },
    ]);
  });
});

describe("progress, health and stages", () => {
  it("publishes 50 % of baseline v1, then 40 % of v2 after an expansion, with v1 unchanged", async () => {
    await saveDraft(siteDraft());
    await publish();
    const [before] = await storedPublications();
    const response = await planApi(fixture.directorDelivery, `/api/v1/projects/${CP.site}/baselines`, {
      body: {
        expectedVersion: 1,
        reason: "Added scope",
        addMilestones: [{ name: "Extra scope", weight: 25, targetDate: wibDateOffset(30) }],
      },
      idempotencyKey: "cp-baseline-v2",
    });
    expect(response.status).toBe(201);
    await publish();
    expect((await storedSnapshot(2)).progress).toMatchObject({ percent: 40, basis: { baselineVersion: 2, milestoneCount: 3 } });
    expect((await storedPublications())[0]).toEqual(before);
    expect((await storedSnapshot(1)).progress).toMatchObject({ percent: 50, basis: { baselineVersion: 1, milestoneCount: 2 } });
  });

  it("counts a hidden milestone in the progress basis and keeps its wording out", async () => {
    const draft = siteDraft();
    draft.milestones[1] = { milestoneId: CP.launch, publicTitle: "Do not show", visible: false };
    await saveDraft(draft);
    await publish();
    const snapshot = await storedSnapshot(1);
    expect(snapshot.milestones).toHaveLength(1);
    expect(snapshot.progress).toMatchObject({ percent: 50, basis: { milestoneCount: 2 } });
    expect(JSON.stringify(snapshot)).not.toContain("Do not show");
  });

  it("leaves an excluded milestone out although the draft still shows it, and an unstarted one upcoming", async () => {
    await saveDraft(siteDraft());
    await run("UPDATE milestone SET status = 'excluded', verified_at = NULL, verified_by_user_id = NULL WHERE id = ?", CP.kickoff);
    await run("UPDATE task SET status = 'ready' WHERE id = ?", CP.siteTask);
    await publish();
    expect((await storedSnapshot(1)).milestones).toEqual([{ title: "Site live", status: "upcoming", targetDate: wibDateOffset(20) }]);
    await run("DELETE FROM milestone_task");
    await publish();
    expect((await storedSnapshot(2)).milestones[0]!.status).toBe("upcoming");
    await run("UPDATE milestone SET start_date = ? WHERE id = ?", wibDateOffset(0), CP.launch);
    await publish();
    expect((await storedSnapshot(3)).milestones[0]!.status).toBe("active");
  });

  it("publishes no percentage before the first baseline", async () => {
    await saveDraft(siteDraft({ milestones: [] }), { projectId: CP.other });
    await publish({ projectId: CP.other });
    expect(await storedSnapshot(1, CP.other)).toMatchObject({
      progress: { basis: null, percent: null },
      health: { state: "on_track" },
    });
  });

  it("publishes retainer KPIs with `Unknown` for a missing actual and no percentage", async () => {
    await saveDraft(siteDraft({ milestones: [] }), { projectId: CP.retainer });
    await publish({ projectId: CP.retainer });
    const { progress } = await storedSnapshot(1, CP.retainer);
    expect(progress).toMatchObject({
      reportingMode: "retainer",
      kpis: [{ name: "Qualified leads", target: 40, actual: "Unknown", unit: "leads" }],
    });
    expect(progress).not.toHaveProperty("percent");
  });

  it("needs a risk note for At risk and Off track, and never publishes the note otherwise", async () => {
    await saveDraft(siteDraft({ riskNote: "Only for risky states" }));
    await publish();
    expect((await storedSnapshot(1)).health).toMatchObject({ state: "on_track", riskNote: null });

    await seedPlanBlocker({ id: "cp-blocker", projectId: CP.site, taskId: CP.siteTask, required: true, critical: true, createdAt: utcHoursAgo(72) });
    const version = await saveDraft(siteDraft());
    const refusal = {
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: "risk_explanation_required",
      fieldErrors: { "draft.riskNote": [RISK_NOTE_REQUIRED_MESSAGE] },
    };
    expect(await previewClientJourney(env.DB, { actorId: director, projectId: CP.site })).toEqual(refusal);

    await saveDraft(siteDraft({ riskNote: "A supplier is late." }));
    const { sourceSignature } = await preview();
    await saveDraft(siteDraft());
    expect(
      await expectNoWrite(() =>
        publishClientJourney(env.DB, command({ expectedVersion: version + 2, expectedSourceSignature: sourceSignature })),
      ),
    ).toEqual(refusal);

    await saveDraft(siteDraft({ riskNote: "A supplier is late." }));
    await publish();
    const snapshot = await storedSnapshot(2);
    expect(["at_risk", "off_track"]).toContain(snapshot.health!.state);
    expect(snapshot.health!.riskNote).toBe("A supplier is late.");
    expect(snapshot.milestones.map((row) => row.status)).toEqual(["completed", "blocked"]);
  });

  it("computes the same health as the project health read, with and without an override", async () => {
    await saveDraft(siteDraft({ riskNote: "Known risk." }));
    const states: (string | null)[] = [];
    const compare = async () => {
      await publish();
      const snapshots = await storedPublications();
      const health = (JSON.parse(snapshots.at(-1)!.payload_json) as { health: { state: string } | null }).health;
      const read = await planApi(fixture.directorDelivery, `/api/v1/projects/${CP.site}/health`);
      expect(read.status).toBe(200);
      expect(health?.state ?? null).toBe(((await read.json()) as { health: { effective: string | null } }).health.effective);
      states.push(health?.state ?? null);
    };
    await compare();
    await run(
      `INSERT INTO project_health_override (id, project_id, health, reason, actor_user_id, actor_role, expires_at)
       VALUES ('cp-override', ?, 'off_track', 'Secret override reason', ?, 'director', ?)`,
      CP.site,
      director,
      new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d+Z$/, "Z"),
    );
    await compare();
    expect(JSON.stringify(await storedSnapshot(2))).not.toContain("Secret override reason");
    // A newer expired override never hides an older one that still applies.
    await run(
      `INSERT INTO project_health_override (id, project_id, health, reason, actor_user_id, actor_role, created_at, expires_at)
       SELECT 'cp-override-expired', project_id, 'at_risk', 'Synthetic', actor_user_id, actor_role,
              strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 hours'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 minutes')
       FROM project_health_override`,
    );
    await run("UPDATE project_health_override SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 days') WHERE id = 'cp-override'");
    await compare();
    await run("UPDATE project_health_override SET created_at = '2026-12-01T00:00:00Z', expires_at = '2026-12-02T00:00:00Z'");
    await run("UPDATE project SET created_at = '2026-10-01T00:00:00Z' WHERE id = ?", CP.site);
    await compare();
    await run("UPDATE project SET lifecycle = 'completed' WHERE id = ?", CP.site);
    await compare();
    expect(states.slice(0, 3)).toEqual(["on_track", "off_track", "off_track"]);
    expect(states[3]).not.toBe("on_track");
    expect(states[4]).toBeNull();
  });
});

describe("update clock of the published health", () => {
  const activate = () =>
    run(
      `INSERT INTO project_lifecycle_event (id, project_id, from_lifecycle, to_lifecycle, actor_user_id, created_at)
       VALUES ('cp-activated', ?, 'on_hold', 'active', ?, ?)`,
      CP.site,
      director,
      utcHoursAgo(1),
    );
  const postUpdate = () => seedPlanUpdate({ id: "cp-new-update", projectId: CP.site, postedAt: utcHoursAgo(1) });

  it.each([
    ["latest activation", activate],
    ["latest posted update", postUpdate],
  ])("starts at the %s when everything else is old, like the project health read", async (_name, restart) => {
    const old = utcHoursAgo(60 * 24);
    await run("UPDATE project SET created_at = ? WHERE id = ?", old, CP.site);
    await seedPlanUpdate({ id: "cp-old-update", projectId: CP.site, postedAt: old });
    await saveDraft(siteDraft({ riskNote: "Known risk." }));
    const states = async () => {
      const { publication } = await publish();
      const read = await planApi(fixture.directorDelivery, `/api/v1/projects/${CP.site}/health`);
      const { health } = (await read.json()) as { health: { effective: string | null } };
      return [(await storedSnapshot(publication.pubVersion)).health!.state, health.effective];
    };
    const [stale, staleRead] = await states();
    expect(stale).toBe(staleRead);
    expect(stale).not.toBe("on_track");
    await restart();
    expect(await states()).toEqual(["on_track", "on_track"]);
  });
});

describe("incomplete drafts", () => {
  it("names every missing field and ignores a listed milestone that is no longer planned", async () => {
    const image = await publishableFile("cp-image");
    const pdf = await publishableFile("cp-pdf", ["application/pdf"]);
    await saveDraft({
      ...siteDraft({
        headline: "",
        latestUpdate: { summary: "", details: "Details" },
        nextAction: { owner: "agency", text: "", dueDate: null },
        contact: { name: "", channel: "Phone" },
        milestones: [
          { milestoneId: CP.launch, publicTitle: "", visible: true },
          { milestoneId: "cp-gone", publicTitle: "", visible: true },
        ],
        deliverables: [
          { kind: "file", fileRevisionId: image, title: "", altText: "" },
          { kind: "file", fileRevisionId: pdf, title: "Summary", altText: "" },
        ],
      }),
    });
    const outcome = await previewClientJourney(env.DB, { actorId: director, projectId: CP.site });
    expect(outcome).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(Object.keys("fieldErrors" in outcome ? outcome.fieldErrors : {}).sort()).toEqual([
      "draft.contact.name",
      "draft.deliverables.0.altText",
      "draft.deliverables.0.title",
      "draft.headline",
      "draft.latestUpdate.summary",
      "draft.milestones.0.publicTitle",
      "draft.nextAction.text",
    ]);
  });

  it("refuses a preview before the first save", async () => {
    expect(await previewClientJourney(env.DB, { actorId: director, projectId: CP.site })).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { "draft.headline": ["Enter a headline."] },
    });
  });
});

describe("time between preview and publish", () => {
  const MINUTE = 60_000;
  const now = Math.floor(Date.now() / 1000) * 1000;
  const instant = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

  /** Computed health `At risk` under an `On track` override that expires at `now + 1 minute`; the draft has a risk note. */
  async function overrideAboutToExpire() {
    await seedPlanBlocker({
      id: "cp-blocker",
      projectId: CP.site,
      taskId: CP.siteTask,
      required: true,
      createdAt: utcHoursAgo(72, now),
    });
    await run(
      `INSERT INTO project_health_override (id, project_id, health, reason, actor_user_id, actor_role, created_at, expires_at)
       VALUES ('cp-override', ?, 'on_track', 'Synthetic', ?, 'director', ?, ?)`,
      CP.site,
      director,
      instant(now - 86_400_000),
      instant(now + MINUTE),
    );
    await saveDraft(siteDraft({ riskNote: "A supplier is late." }));
  }

  it("answers sources_changed when a health override expired, then publishes a new preview", async () => {
    await overrideAboutToExpire();
    const later = now + 2 * MINUTE;
    const body = publishBody(await preview({ now }));
    expect(await expectNoWrite(() => publishClientJourney(env.DB, command(body, { now: later })))).toEqual(SOURCES_CHANGED);
    await publish({ now: later });
    expect((await storedSnapshot(1)).health).toMatchObject({ state: "at_risk", riskNote: "A supplier is late." });
  });

  it("answers sources_changed when WIB midnight starts a milestone without tasks", async () => {
    const tomorrow = wibDateOffset(1);
    const midnight = Date.parse(`${tomorrow}T00:00:00+07:00`);
    await run("DELETE FROM milestone_task");
    await run("UPDATE milestone SET start_date = ? WHERE id = ?", tomorrow, CP.launch);
    await saveDraft(siteDraft());
    const body = publishBody(await preview({ now: midnight - MINUTE }));
    expect(await expectNoWrite(() => publishClientJourney(env.DB, command(body, { now: midnight + MINUTE })))).toEqual(SOURCES_CHANGED);
    expect(await publishClientJourney(env.DB, command(body, { now: midnight - 1_000 }))).toMatchObject({ ok: true });
    expect((await storedSnapshot(1)).milestones[1]!.status).toBe("upcoming");
  });

  it("publishes minutes after the preview when nothing else changed", async () => {
    await saveDraft(siteDraft());
    const shown = await preview({ now });
    const outcome = await publishClientJourney(env.DB, command(publishBody(shown), { now: now + 5 * MINUTE }));
    expect(outcome).toMatchObject({ ok: true, publication: { contentHash: shown.contentHash, publishedAt: instant(now + 5 * MINUTE) } });
  });

  it("replays a committed publish after the override expired", async () => {
    await overrideAboutToExpire();
    const body = publishBody(await preview({ now }));
    const first = await publishClientJourney(env.DB, command(body, { now, key: "cp-timed" }));
    expect(first.ok).toBe(true);
    expect(await expectNoWrite(() => publishClientJourney(env.DB, command(body, { now: now + 2 * MINUTE, key: "cp-timed" })))).toEqual(first);
    expect((await storedSnapshot(1)).health).toMatchObject({ state: "on_track" });
  });

  it("answers sources_changed for a malformed signature", async () => {
    await saveDraft(siteDraft());
    const { draftVersion, sourceSignature } = await preview();
    const fields = sourceSignature.slice(0, sourceSignature.lastIndexOf("."));
    for (const expectedSourceSignature of ["x", ".", fields, `${fields}.`, `${sourceSignature}0`, "é".repeat(512)]) {
      const attempt = () => publishClientJourney(env.DB, command({ expectedVersion: draftVersion, expectedSourceSignature }));
      expect(await expectNoWrite(attempt), expectedSourceSignature).toEqual(SOURCES_CHANGED);
    }
  });
});

describe("publish guards", () => {
  it("answers sources_changed when a source moves after the preview", async () => {
    const leader = fixture.directorDelivery;
    const draftUpdate = await planApi(leader, `/api/v1/projects/${CP.site}/updates`, {
      body: { periodStart: wibDateOffset(-6), periodEnd: wibDateOffset(0), summary: "Weekly", nextSteps: "Next" },
      idempotencyKey: "cp-update",
    });
    const { update } = (await draftUpdate.json()) as { update: { id: string; version: number } };
    const post = (path: string, body: unknown, method: "POST" | "PATCH" = "POST") => () =>
      planApi(leader, `/api/v1${path}`, { method, body, idempotencyKey: `cp-${crypto.randomUUID()}` });
    const changes: [string, string, () => Promise<Response>][] = [
      [
        "a raised blocker",
        CP.site,
        post(`/tasks/${CP.siteTask}/blockers`, { impact: "Late", nextAction: "Call", followUpDate: wibDateOffset(2), critical: true }),
      ],
      ["a posted update", CP.site, post(`/updates/${update.id}/post`, { expectedVersion: update.version })],
      ["a KPI edit", CP.retainer, post(`/projects/${CP.retainer}/period-kpis/${CP.kpi}`, { expectedVersion: 1, actual: 12 }, "PATCH")],
      [
        "a baseline revision",
        CP.site,
        post(`/projects/${CP.site}/baselines`, {
          expectedVersion: 1,
          reason: "Scope",
          addMilestones: [{ name: "More", weight: 25, targetDate: wibDateOffset(30) }],
        }),
      ],
      ["a linked task's status", CP.other, post(`/tasks/${CP.otherTask}/transitions`, { to: "canceled", expectedVersion: 1, reason: "Dropped" })],
    ];
    await saveDraft(siteDraft({ riskNote: "Known risk." }));
    await saveDraft(siteDraft({ milestones: [] }), { projectId: CP.retainer });
    await saveDraft(siteDraft({ milestones: [] }), { projectId: CP.other });
    for (const [name, projectId, change] of changes) {
      const body = publishBody(await preview({ projectId }));
      const inFlight = await readyPublish({ projectId });
      const changed = await change();
      expect(changed.status, `${name}: ${await changed.clone().text()}`).toBeLessThan(300);
      await expectNoWrite(async () => {
        expect(await publishClientJourney(env.DB, command(body, { projectId })), name).toEqual(SOURCES_CHANGED);
        expect(await inFlight.commit(), `${name}, in flight`).toEqual(SOURCES_CHANGED);
      });
      expect(await storedPublications(projectId)).toEqual([]);
    }
  });

  it("asks for a new preview, not for a risk note, when a source change made the project risky", async () => {
    await saveDraft(siteDraft());
    const body = publishBody(await preview());
    await seedPlanBlocker({ id: "cp-late", projectId: CP.site, taskId: CP.siteTask, required: true, createdAt: utcHoursAgo(72) });
    expect(await expectNoWrite(() => publishClientJourney(env.DB, command(body)))).toEqual(SOURCES_CHANGED);
    expect(await previewClientJourney(env.DB, { actorId: director, projectId: CP.site })).toMatchObject({ reason: "risk_explanation_required" });
  });

  it("answers sources_changed when a milestone is verified after the preview", async () => {
    await run("UPDATE task SET status = 'done' WHERE id = ?", CP.siteTask);
    await saveDraft(siteDraft());
    const inFlight = await readyPublish();
    const response = await planApi(fixture.directorDelivery, `/api/v1/projects/${CP.site}/milestones/${CP.launch}/verify`, {
      body: { expectedVersion: 1 },
      idempotencyKey: "cp-verify",
    });
    expect(response.status, await response.clone().text()).toBeLessThan(300);
    expect(await expectNoWrite(inFlight.commit)).toEqual(SOURCES_CHANGED);
    expect(await storedPublications()).toEqual([]);
    await publish();
    expect((await storedSnapshot(1)).progress).toMatchObject({ percent: 100 });
  });

  it("reads the signature in the same batch as the sources", async () => {
    await saveDraft(siteDraft());
    const batches: string[][] = [];
    const prepared: string[] = [];
    const d1 = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare") {
          return (sql: string) => {
            prepared.push(sql);
            return target.prepare(sql);
          };
        }
        if (property === "batch") {
          return (statements: D1PreparedStatement[]) => {
            batches.push(prepared.splice(0));
            return target.batch(statements);
          };
        }
        return Reflect.get(target, property) as unknown;
      },
    });
    const outcome = await previewClientJourney(d1, { actorId: director, projectId: CP.site });
    expect(outcome.ok).toBe(true);
    const signed = batches.filter((batch) => batch.some((sql) => sql.includes("signature_project")));
    expect(signed).toHaveLength(1);
    expect(prepared.filter((sql) => sql.includes("signature_project"))).toEqual([]);
    for (const table of ['"milestone_task"', '"blocker"', '"project_update"', '"project_period_kpi"', '"project_baseline_milestone"', "json_each"]) {
      expect(signed[0]!.some((sql) => sql.includes(table)), table).toBe(true);
    }
  });

  it.each([
    ["a withdrawn evidence row", async () => withdrawEvidence("cp-file-r1@cp-task-site")],
    ["a tombstoned file", async () => markTombstoned("cp-file")],
  ])("answers asset_unavailable after %s, before and inside the batch", async (_name, change) => {
    await publishableFile("cp-file");
    await saveDraft(siteDraft({ deliverables: [linkItem("https://a.dotteam.test/"), fileItem("cp-file-r1")] }));
    const body = publishBody(await preview());
    const inFlight = await readyPublish();
    await change();
    await expectNoWrite(async () => {
      expect(await publishClientJourney(env.DB, command(body))).toEqual({
        ok: false,
        code: "TRANSITION_REJECTED",
        reason: "asset_unavailable",
        fieldErrors: { "draft.deliverables.1.fileRevisionId": [DELIVERABLE_UNAVAILABLE_MESSAGE] },
      });
      expect(await inFlight.commit()).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "asset_unavailable" });
    });
  });

  it("answers asset_unavailable for a later unattached revision and another project's file", async () => {
    await insertSyntheticFile("cp-later", ["image/png", "image/png"]);
    await attachEvidence("cp-later-r1");
    await insertSyntheticFile("cp-foreign", ["image/png"], fixture.owner.userId);
    await attachEvidence("cp-foreign-r1", CP.otherTask);
    for (const revision of ["cp-later-r2", "cp-foreign-r1", "cp-absent"]) {
      await saveDraft(siteDraft({ deliverables: [fileItem(revision)] }));
      expect(await previewClientJourney(env.DB, { actorId: fixture.owner.userId, projectId: CP.site }), revision).toMatchObject({
        ok: false,
        reason: "asset_unavailable",
      });
      const { version } = await storedJourney();
      expect(
        await expectNoWrite(() =>
          publishClientJourney(env.DB, command({ expectedVersion: version, expectedSourceSignature: "s1" }, { actorId: fixture.owner.userId })),
        ),
      ).toMatchObject({ ok: false, reason: "asset_unavailable" });
    }
  });

  it("lets only the owner publish a strategic project, in SQL too", async () => {
    await saveDraft(siteDraft());
    const inFlight = await readyPublish();
    await run("UPDATE project SET requires_owner_approval = 1 WHERE id = ?", CP.site);
    const body = publishBody(await preview());
    await expectNoWrite(async () => {
      expect(await publishClientJourney(env.DB, command(body))).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await inFlight.commit()).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await publishClientJourney(env.DB, command({}))).toEqual({ ok: false, code: "FORBIDDEN" });
    });
    expect(await publishClientJourney(env.DB, command(body, { actorId: fixture.owner.userId }))).toMatchObject({ ok: true });
  });

  it("refuses an archived project and a leader demoted, suspended or moved out before the commit", async () => {
    await saveDraft(siteDraft());
    const body = publishBody(await preview());
    // The accountable owner always sees the project, so another member owns it here.
    await run("UPDATE project SET owner_user_id = ? WHERE id = ?", PLAN_USERS.directorDual, CP.site);
    const cases: [string, string, unknown][] = [
      [
        `UPDATE project SET archived_at = '2026-12-20T03:00:00Z', archived_by_user_id = owner_user_id, version = version + 1 WHERE id = '${CP.site}'`,
        "UPDATE project SET archived_at = NULL, archived_by_user_id = NULL",
        { ok: false, code: "TRANSITION_REJECTED", reason: "project_archived" },
      ],
      [
        `UPDATE member SET role = 'staff' WHERE user_id = '${director}'`,
        `UPDATE member SET role = 'director' WHERE user_id = '${director}'`,
        { ok: false, code: "FORBIDDEN" },
      ],
      [
        `UPDATE member SET status = 'suspended' WHERE user_id = '${director}'`,
        `UPDATE member SET status = 'active' WHERE user_id = '${director}'`,
        { ok: false, code: "FORBIDDEN" },
      ],
      [
        `UPDATE project_team SET team_id = '${PLAN_TEAMS.ops}' WHERE project_id = '${CP.site}'`,
        `UPDATE project_team SET team_id = '${PLAN_TEAMS.delivery}' WHERE project_id = '${CP.site}'`,
        { ok: false, code: "NOT_FOUND" },
      ],
    ];
    for (const [change, restore, refusal] of cases) {
      const inFlight = await readyPublish();
      await run(change);
      await expectNoWrite(async () => {
        expect(await inFlight.commit(), change).toEqual(refusal);
        expect(await publishClientJourney(env.DB, command(body)), change).toEqual(refusal);
      });
      await run(restore);
    }
    await publish();
  });

  it("commits one of two concurrent publishes", async () => {
    await saveDraft(siteDraft());
    const attempts = [await readyPublish(), await readyPublish()];
    const outcomes = await Promise.all(attempts.map((attempt) => attempt.commit()));
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(outcomes.find((outcome) => !outcome.ok)).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect((await storedPublications()).map((row) => row.pub_version)).toEqual([1]);
  });

  it("answers a stale or future draft version with a plain conflict", async () => {
    await saveDraft(siteDraft());
    const body = publishBody(await preview());
    await saveDraft(siteDraft({ headline: "Edited meanwhile" }));
    await expectNoWrite(async () => {
      expect(await publishClientJourney(env.DB, command(body))).toEqual({ ok: false, code: "VERSION_CONFLICT" });
      expect(await publishClientJourney(env.DB, command({ ...body, expectedVersion: 9 }))).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    });
  });

  it("replays the stored publication for a retry, also after later changes and for a concurrent retry", async () => {
    await saveDraft(siteDraft());
    const body = publishBody(await preview());
    const first = await publishClientJourney(env.DB, command(body, { key: "cp-publish" }));
    if (!first.ok) throw new Error("publish refused");
    await saveDraft(siteDraft({ headline: "Edited after" }));
    const latest = await publish();
    await expectNoWrite(async () => {
      const replay = await publishClientJourney(env.DB, command(body, { key: "cp-publish" }));
      expect(replay).toMatchObject({
        ok: true,
        version: first.version,
        mutationId: first.mutationId,
        publication: { id: first.publication.id, pubVersion: 1, status: "superseded" },
      });
      expect(await publishClientJourney(env.DB, command({ ...body, changeNote: "Other" }, { key: "cp-publish" }))).toEqual({
        ok: false,
        code: "IDEMPOTENCY_CONFLICT",
        reason: "PAYLOAD_MISMATCH",
      });
    });
    expect(latest.publication.pubVersion).toBe(2);

    const retry = command(publishBody(await preview()), { key: "cp-publish-3" });
    const attempts = [await preparePublishClientJourney(env.DB, retry), await preparePublishClientJourney(env.DB, retry)];
    const outcomes = [];
    for (const attempt of attempts) {
      if (attempt.status !== "ready") throw new Error("publish decided early");
      outcomes.push(await attempt.commit());
    }
    expect(outcomes[1]).toEqual(outcomes[0]);
    expect(await storedPublications()).toHaveLength(3);
  });

  it("publishes the most deliverables a draft allows in one batch with one ledger entry", async () => {
    const files = [];
    for (let index = 0; index < CLIENT_DELIVERABLES_MAX; index += 1) {
      files.push(fileItem(await publishableFile(`cp-many-${index}`), `Artwork ${index}`));
    }
    await saveDraft(siteDraft({ deliverables: files }));
    const before = await clientRowCounts();
    await publish();
    expect(await clientRowCounts()).toEqual({
      ...before,
      client_publication: 1,
      client_publication_asset: CLIENT_DELIVERABLES_MAX,
      audit_event: before.audit_event! + 1,
      mutation_receipt: before.mutation_receipt! + 1,
      outbox_event: before.outbox_event! + 1,
      journeyVersions: before.journeyVersions! + 1,
    });
  });
});
