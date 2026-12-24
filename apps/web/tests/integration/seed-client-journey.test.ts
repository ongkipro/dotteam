import { env } from "cloudflare:workers";
import {
  FINAL_HANDOVER_DEFAULT_DAYS,
  type ClientJourneyResponse,
  type ClientSnapshot,
  type ShareLinkListResponse,
} from "@dotteam/shared/contracts/client-journey";
import { instantToEpochMs } from "@dotteam/shared";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { previewClientJourney } from "../../src/lib/client-journey/draft-preview";
import { publishClientJourney } from "../../src/lib/client-journey/publication-commands";
import type { SeedShareUrl } from "../../src/lib/dev-seed/seed-client-journey";
import {
  SEED_CLIENT_ARCHIVED_PROJECT,
  SEED_CLIENT_FINITE_PLAN,
  SEED_CLIENT_JOURNEY_KEY_PREFIX,
  SEED_CLIENT_JOURNEY_PLANS,
  SEED_CLIENT_WITHDRAWAL_REASON,
  SEED_FINITE_FIRST_PUBLISH_KEY,
  SEED_STALE_PUBLISHED_DAYS_AGO,
  seedClientJourneyKey,
  type SeedClientJourneyPlan,
} from "../../src/lib/dev-seed/seed-client-journey-dataset";
import type { SeedTableCounts } from "../../src/lib/dev-seed/seed-counts";
import {
  SEED_KPI_RETAINER_PROJECT_KEY,
  SEED_SHARED_LAUNCH_PROJECT_KEY,
  SEED_STRATEGIC_PROJECT_KEY,
} from "../../src/lib/dev-seed/seed-dataset";
import { SEED_DELIVERY_TASK_PROJECT_KEY } from "../../src/lib/dev-seed/seed-execution-dataset";
import { countSeedTables, seedSyntheticWorkspace } from "../../src/lib/dev-seed/seed-synthetic";
import { cookieHeaderFrom, getApi, signIn } from "../helpers/auth-fixtures";
import {
  SEEDED_PROJECT_ROWS,
  SEED_RUN_TIMEOUT_MS,
  SEED_TEST_PASSWORD,
  ZERO_SEED_CREATED,
  expectedClientJourneyCreated,
  resetSeedState,
  runSeed,
  seedPersona,
  userIdByEmail,
  withHiddenShareUrls,
} from "../helpers/seed-fixture";

// TASK-107 client-journey seed on the local test D1: written only through the
// guarded TASK-100/101 services as the project leaders, idempotent, and each
// share URL shown once (never in a log, an error or a stored row). The pages
// are read back through the public route with those URLs. Assertions compare
// booleans or token-free text, so a failure message never carries a token.

const TOKEN_TEXT = /[A-Za-z0-9_-]{43}/;
const CONSOLE_METHODS = ["debug", "error", "info", "log", "warn"] as const;

function projectName(key: string): string {
  const found = SEEDED_PROJECT_ROWS.find((candidate) => candidate.key === key);
  if (found === undefined) {
    throw new Error(`unknown seed project ${key}`);
  }
  return found.name;
}

function planOf(key: string): SeedClientJourneyPlan {
  const plan = SEED_CLIENT_JOURNEY_PLANS.find((candidate) => candidate.projectKey === key);
  if (plan === undefined) {
    throw new Error(`no client-journey plan for ${key}`);
  }
  return plan;
}

async function rows<T>(sql: string, ...binds: unknown[]): Promise<T[]> {
  const { results } = await env.DB.prepare(sql)
    .bind(...binds)
    .all<T>();
  return results;
}

async function projectId(key: string): Promise<string> {
  const [row] = await rows<{ id: string }>("SELECT id FROM project WHERE name = ?", projectName(key));
  if (row === undefined) {
    throw new Error(`project ${key} is not seeded`);
  }
  return row.id;
}

async function payloads(key: string): Promise<ClientSnapshot[]> {
  const stored = await rows<{ payload: string }>(
    "SELECT payload_json AS payload FROM client_publication WHERE project_id = ? ORDER BY pub_version",
    await projectId(key),
  );
  return stored.map((row) => JSON.parse(row.payload) as ClientSnapshot);
}

/** The page behind the share URL a run returned for `key`. */
async function page(urls: readonly SeedShareUrl[], key: string): Promise<{ status: number; html: string; path: string }> {
  const url = urls.find((entry) => entry.project === projectName(key));
  if (url === undefined) {
    throw new Error(`no share URL for ${key}`);
  }
  const response = await getApi(url.path);
  return { status: response.status, html: await response.text(), path: url.path };
}

/** Everything the run wrote to the console, as one string. */
function captureConsole(): { text: () => string; restore: () => void } {
  const written: string[] = [];
  const spies = CONSOLE_METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      written.push(args.map(String).join(" "));
    }),
  );
  return { text: () => written.join("\n"), restore: () => spies.forEach((spy) => spy.mockRestore()) };
}

describe("seedSyntheticWorkspace client-journey data", { timeout: SEED_RUN_TIMEOUT_MS }, () => {
  let seedNow: number;
  let firstCounts: SeedTableCounts;
  let shareUrls: readonly SeedShareUrl[];
  let secondRun: Awaited<ReturnType<typeof runSeed>>;
  let consoleText: string;
  let directorCookie: string;
  let ctoCookie: string;

  async function journey(key: string, cookie = directorCookie): Promise<ClientJourneyResponse["journey"]> {
    const response = await getApi(`/api/v1/projects/${await projectId(key)}/client`, cookie);
    expect(response.status, key).toBe(200);
    return ((await response.json()) as ClientJourneyResponse).journey;
  }

  beforeAll(async () => {
    await resetSeedState();
    seedNow = Date.now();
    const captured = captureConsole();
    try {
      const first = await runSeed(SEED_TEST_PASSWORD, seedNow);
      if (!first.ok) {
        throw new Error(`seed refused: ${first.reason}`);
      }
      expect(first.created).toMatchObject(expectedClientJourneyCreated());
      firstCounts = first.counts;
      shareUrls = first.shareUrls;
      secondRun = await runSeed(SEED_TEST_PASSWORD, seedNow);
      consoleText = captured.text();
    } finally {
      captured.restore();
    }
    const cookieOf = async (key: "directorDelivery" | "ctoDesign", ip: string) => {
      const response = await signIn({ email: seedPersona(key).email, password: SEED_TEST_PASSWORD }, { ip });
      expect(response.status).toBe(200);
      return cookieHeaderFrom(response);
    };
    directorCookie = await cookieOf("directorDelivery", "198.51.100.171");
    ctoCookie = await cookieOf("ctoDesign", "198.51.100.172");
  }, SEED_RUN_TIMEOUT_MS);

  it("creates no publication, link or URL on a second run", async () => {
    expect(secondRun.ok).toBe(true);
    if (!secondRun.ok) {
      return;
    }
    expect(secondRun.shareUrls.length).toBe(0);
    expect(secondRun.created).toEqual(ZERO_SEED_CREATED);
    expect(secondRun.counts).toEqual(firstCounts);
    const expected = expectedClientJourneyCreated();
    expect(firstCounts).toMatchObject({
      client_journey: SEED_CLIENT_JOURNEY_PLANS.length,
      client_publication: expected.clientPublications,
      client_asset_withdrawal: 1,
      client_publication_withdrawal: 0,
      share_link: expected.shareLinks,
    });
  });

  it("returns one distinct share URL per link and shows it nowhere else", async () => {
    const linked = SEED_CLIENT_JOURNEY_PLANS.filter((plan) => plan.linkLabel !== null);
    expect(shareUrls.map((url) => url.project).toSorted()).toEqual(
      linked.map((plan) => projectName(plan.projectKey)).toSorted(),
    );
    expect(shareUrls.every((url) => /^\/p\/[A-Za-z0-9_-]{43}$/.test(url.path))).toBe(true);
    expect(new Set(shareUrls.map((url) => url.path)).size).toBe(linked.length);

    const tokens = shareUrls.map((url) => url.path.slice("/p/".length));
    expect(TOKEN_TEXT.test(consoleText)).toBe(false);
    for (const table of ["audit_event", "mutation_receipt", "outbox_event", "share_link", "client_journey", "client_publication"]) {
      const stored = JSON.stringify(await rows(`SELECT * FROM ${table}`));
      expect(tokens.some((token) => stored.includes(token)), table).toBe(false);
    }
  });

  it("writes every client-journey row through the guard as a project leader over `cli`", async () => {
    const leaders = new Map<string, string>();
    for (const plan of SEED_CLIENT_JOURNEY_PLANS) {
      expect(["directorDelivery", "ctoDesign"]).toContain(plan.leader);
      leaders.set(await projectId(plan.projectKey), await userIdByEmail(seedPersona(plan.leader as "ctoDesign").email));
    }
    const journeys = await rows<{ id: string; project: string; creator: string; version: number }>(
      "SELECT id, project_id AS project, created_by_user_id AS creator, version FROM client_journey",
    );
    expect(journeys).toHaveLength(SEED_CLIENT_JOURNEY_PLANS.length);
    for (const row of journeys) {
      const audits = await rows<{ actor: string; transport: string; action: string; mutation: string }>(
        `SELECT actor_id AS actor, transport, action, mutation_id AS mutation FROM audit_event
         WHERE resource_type = 'client_journey' AND resource_id = ?`,
        row.id,
      );
      const leader = leaders.get(row.project);
      expect(row.creator).toBe(leader);
      expect(audits.every((audit) => audit.actor === leader && audit.transport === "cli")).toBe(true);
      // One audited command per version of the row: nothing else ever wrote it.
      expect(audits).toHaveLength(row.version);
      expect(audits.filter((audit) => audit.action === "client_journey.draft_created")).toHaveLength(1);
      const [receipts] = await rows<{ total: number }>(
        `SELECT COUNT(*) AS total FROM mutation_receipt WHERE actor_id = ? AND idempotency_key LIKE ?
         AND mutation_id IN (SELECT value FROM json_each(?))`,
        leader,
        `${SEED_CLIENT_JOURNEY_KEY_PREFIX}%`,
        JSON.stringify(audits.map((audit) => audit.mutation)),
      );
      expect(receipts?.total).toBe(row.version);
    }
    expect(
      await rows(
        `SELECT (SELECT COUNT(*) FROM audit_event WHERE action = 'client_journey.published') AS published,
                (SELECT COUNT(*) FROM audit_event WHERE action = 'share_link.created' AND resource_id IN (SELECT id FROM share_link)) AS links`,
      ),
    ).toEqual([{ published: firstCounts.client_publication, links: firstCounts.share_link }]);
    // Every published deliverable, links included, has its asset row.
    expect(
      await rows(
        `SELECT d.value FROM client_publication p, json_each(p.payload_json, '$.deliverables') d
         WHERE NOT EXISTS (SELECT 1 FROM client_publication_asset a
           WHERE a.publication_id = p.id AND a.public_id = json_extract(d.value, '$.assetId'))`,
      ),
    ).toEqual([]);
    expect(await rows("SELECT id FROM project WHERE publication_cadence_days NOT BETWEEN 1 AND 30")).toEqual([]);
  });

  it("publishes the finite project's v1 at 50 % of three milestones and v2 at 40 % of four", async () => {
    const [first, second, ...rest] = await payloads(SEED_CLIENT_FINITE_PLAN.projectKey);
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      pubVersion: 1,
      progress: { percent: 50, basis: { baselineVersion: 1, milestoneCount: 3 } },
    });
    expect(second).toMatchObject({
      pubVersion: 2,
      health: { state: "at_risk" },
      progress: { percent: 40, basis: { baselineVersion: 2, milestoneCount: 4 } },
      releaseLog: [{ version: 1 }],
    });
    // The hidden milestone stays out of the list and inside the percentage.
    expect(first?.milestones).toHaveLength(2);
    expect(second?.milestones).toHaveLength(3);
    const { status, html } = await page(shareUrls, SEED_CLIENT_FINITE_PLAN.projectKey);
    expect(status).toBe(200);
    expect(html.includes("A shelf test joins the packaging plan")).toBe(true);
    expect(html.includes("Dielines approved")).toBe(false);
    expect(html.includes("Awaiting update")).toBe(false);
  });

  it("publishes the retainer with one Unknown KPI and no percentage", async () => {
    const [snapshot] = await payloads(SEED_KPI_RETAINER_PROJECT_KEY);
    expect(snapshot?.progress.reportingMode).toBe("retainer");
    const kpis = snapshot?.progress.reportingMode === "retainer" ? snapshot.progress.kpis : [];
    expect(kpis.map((kpi) => kpi.actual).toSorted()).toEqual([17, "Unknown"]);
    expect((await journey(SEED_KPI_RETAINER_PROJECT_KEY, ctoCookie)).history).toHaveLength(1);
    const { status, html } = await page(shareUrls, SEED_KPI_RETAINER_PROJECT_KEY);
    expect(status).toBe(200);
    expect(html.includes("Unknown")).toBe(true);
  });

  it("leaves the strategic project with a Director's draft that only the owner may publish", async () => {
    const strategic = await journey(SEED_STRATEGIC_PROJECT_KEY);
    expect(strategic).toMatchObject({
      draftVersion: 1,
      currentPublicationId: null,
      history: [],
      allowedActions: { editDraft: true, publish: false },
      draft: { headline: planOf(SEED_STRATEGIC_PROJECT_KEY).unpublishedDraft?.headline },
    });
    const id = await projectId(SEED_STRATEGIC_PROJECT_KEY);
    expect(await rows("SELECT id FROM share_link WHERE project_id = ?", id)).toEqual([]);
    const actorId = await userIdByEmail(seedPersona("directorDelivery").email);
    const preview = await previewClientJourney(env.DB, { actorId, projectId: id });
    expect(preview.ok).toBe(true);
    if (!preview.ok) {
      return;
    }
    const refusal = await publishClientJourney(env.DB, {
      actorId,
      projectId: id,
      transport: "cli",
      idempotencyKey: "test.strategic.publish",
      bodyText: JSON.stringify({ expectedVersion: 1, expectedSourceSignature: preview.sourceSignature }),
    });
    expect(refusal).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });

  it("shows the publication from 8 WIB days ago as Awaiting update", async () => {
    const stale = await journey(SEED_SHARED_LAUNCH_PROJECT_KEY);
    expect(stale.freshness).toMatchObject({
      state: "awaiting_update",
      daysSincePublication: SEED_STALE_PUBLISHED_DAYS_AGO,
      label: "Awaiting update",
    });
    const [published] = stale.history;
    expect(instantToEpochMs(published?.publishedAt ?? "")).toBe(
      Math.floor(seedNow / 1000) * 1000 - SEED_STALE_PUBLISHED_DAYS_AGO * 86_400_000,
    );
    const { status, html } = await page(shareUrls, SEED_SHARED_LAUNCH_PROJECT_KEY);
    expect(status).toBe(200);
    expect(html.includes("Awaiting update")).toBe(true);
  });

  it("withdraws the seeded file deliverable and keeps the other one", async () => {
    const portal = await journey(SEED_DELIVERY_TASK_PROJECT_KEY);
    const [current] = portal.history;
    expect(current?.status).toBe("current");
    expect(current?.deliverables).toMatchObject([
      { kind: "link", withdrawal: null },
      { kind: "pdf", title: "Acceptance notes", withdrawal: { reason: SEED_CLIENT_WITHDRAWAL_REASON } },
    ]);
    const { status, html, path } = await page(shareUrls, SEED_DELIVERY_TASK_PROJECT_KEY);
    expect(status).toBe(200);
    expect(html.includes("This file is no longer available.")).toBe(true);
    expect((await getApi(`${path}/assets/${current?.deliverables[1]?.assetId ?? ""}`)).status).toBe(404);
  });

  it("archives the completed project with its one link kept as Final Handover", async () => {
    const id = await projectId(SEED_CLIENT_ARCHIVED_PROJECT.key);
    expect(
      await rows("SELECT lifecycle, archived_at IS NOT NULL AS archived FROM project WHERE id = ?", id),
    ).toEqual([{ lifecycle: "completed", archived: 1 }]);
    const response = await getApi(`/api/v1/projects/${id}/share-links`, directorCookie);
    const list = (await response.json()) as ShareLinkListResponse;
    expect(list.items).toMatchObject([{ status: "active", finalHandover: true, pinnedPubVersion: 1 }]);
    expect(instantToEpochMs(list.items[0]?.expiresAt ?? "")).toBe(
      Math.floor(seedNow / 1000) * 1000 + FINAL_HANDOVER_DEFAULT_DAYS * 86_400_000,
    );
    const { status, html } = await page(shareUrls, SEED_CLIENT_ARCHIVED_PROJECT.key);
    expect(status).toBe(200);
    expect(html.includes("Kiosk support is complete")).toBe(true);
  });
});

describe("seedSyntheticWorkspace client-journey re-runs", { timeout: SEED_RUN_TIMEOUT_MS }, () => {
  beforeEach(resetSeedState, SEED_RUN_TIMEOUT_MS);

  /** `env.DB` with `prepare` going through `intercept` first. */
  function d1With(intercept: (sql: string) => D1PreparedStatement | null): D1Database {
    return {
      prepare: (sql: string) => intercept(sql) ?? env.DB.prepare(sql),
      batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    } as unknown as D1Database;
  }

  const seedOn = async (db: D1Database) =>
    withHiddenShareUrls(
      await seedSyntheticWorkspace(db, { password: SEED_TEST_PASSWORD }, { hashPassword, files: env.FILES }),
    );

  it("resumes an interrupted run, and refuses a state whose first publication is missing", async () => {
    const interrupted = d1With((sql) => {
      if (/^INSERT INTO "?share_link"?\s/.test(sql.trim())) {
        throw new Error("synthetic interruption");
      }
      return null;
    });
    await expect(seedOn(interrupted)).rejects.toThrow("synthetic interruption");
    const partial = await countSeedTables(env.DB);
    expect(partial).toMatchObject({ client_publication: 2, share_link: 0 });

    const resumed = await runSeed();
    const expected = expectedClientJourneyCreated();
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) {
      return;
    }
    expect(resumed.shareUrls.length).toBe(expected.shareLinks);
    expect(resumed.created).toMatchObject({
      clientPublications: expected.clientPublications - 2,
      shareLinks: expected.shareLinks,
    });

    // A second create under the committed key answers `share_link_already_created`: no link, no URL, no error.
    const linkKey = seedClientJourneyKey(SEED_CLIENT_FINITE_PLAN.projectKey, "link");
    let hidden = 0;
    const receiptHidden = d1With((sql) => {
      if (!sql.startsWith('select "resource_id" from "mutation_receipt"')) {
        return null;
      }
      const statement = env.DB.prepare(sql);
      return {
        bind: (...values: unknown[]) => {
          hidden += values.includes(linkKey) ? 1 : 0;
          return statement.bind(...values.map((value) => (value === linkKey ? "absent" : value)));
        },
      } as unknown as D1PreparedStatement;
    });
    const raced = await seedOn(receiptHidden);
    expect(hidden).toBe(1);
    expect(raced.ok && raced.shareUrls.length === 0).toBe(true);
    expect(raced).toMatchObject({ ok: true, created: ZERO_SEED_CREATED, counts: resumed.counts });

    // Seeded before TASK-107: the baseline was revised without a first publication.
    await env.DB.prepare("DELETE FROM mutation_receipt WHERE idempotency_key = ?")
      .bind(SEED_FINITE_FIRST_PUBLISH_KEY)
      .run();
    const before = await countSeedTables(env.DB);
    expect(await runSeed()).toEqual({ ok: false, reason: "NEEDS_FRESH_STATE" });
    expect(await countSeedTables(env.DB)).toEqual(before);
  });
});

afterAll(resetSeedState, SEED_RUN_TIMEOUT_MS);
