import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { percentile, type JourneyLoad } from "../e2e/client-journey-network-profile";

// TASK-108: the rules that decide PASS or FAIL in
// `scripts/benchmark-client-journey.mjs`. The measurement itself is the
// `client-journey-benchmark` check.

type Outcome = "ok" | "timeout" | "network" | "wrong-status" | "wrong-body";

interface ReadSample {
  kind: string;
  outcome: Outcome;
  status: number;
  ms: number;
  reader?: number;
}

interface Report {
  phases: { name: string; samples: ReadSample[]; elapsedS: number; thinkMs: number; loadBefore: number; loadAfter: number }[];
  mobile: { cold: JourneyLoad[]; warm: JourneyLoad[]; cpuSlowdowns: number[] };
  plans: { route: string; index: number; steps: string[] }[];
  [key: string]: unknown;
}

interface BenchmarkModule {
  READ_BUDGET_MS: number;
  READ_TIMEOUT_MS: number;
  timedRead(kind: string, url: string, check: (response: Response, body: Buffer) => boolean, timeoutMs?: number): Promise<ReadSample>;
  summarizeReads(samples: ReadSample[]): { count: number; failed: number; outcomes: Record<string, number>; p50: number; p95: number; max: number };
  planViolations(steps: string[]): string[];
  evaluateBudgets(report: Report): { name: string; measured: string; pass: boolean }[];
  assertNoShareAddress(text: string, tokens: string[]): void;
  renderReport(report: Report): string;
}

const SCRIPT_URL = new URL("../../scripts/benchmark-client-journey.mjs", import.meta.url).href;
const benchmark = (await import(SCRIPT_URL)) as BenchmarkModule;

const okRead = (ms: number): ReadSample => ({ kind: "page", outcome: "ok", status: 200, ms, reader: 0 });
const okReads = (count: number, ms: number) => Array.from({ length: count }, () => okRead(ms));

describe("percentile", () => {
  it("takes the slow tail by nearest rank, whatever the order", () => {
    const values = Array.from({ length: 100 }, (_, index) => 100 - index);
    expect(percentile(values, 0.95)).toBe(95);
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile([10, 1, 9, 2, 8, 3, 7, 4, 6, 5], 0.75)).toBe(8);
    expect(percentile([42], 0.95)).toBe(42);
  });

  it("is NaN without values", () => {
    expect(percentile([], 0.95)).toBeNaN();
  });
});

describe("timedRead", () => {
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === "/hang") return;
      if (request.url === "/hang-body") {
        response.writeHead(200).write("half a ");
        return;
      }
      if (request.url === "/drop") {
        request.socket.destroy();
        return;
      }
      if (request.url === "/redirect") {
        response.writeHead(302, { Location: "/page" }).end();
        return;
      }
      response.writeHead(request.url === "/missing" ? 404 : 200).end("the page");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const isPage = (_response: Response, body: Buffer) => body.toString() === "the page";

  it.each([
    ["/page", "ok", 200],
    ["/missing", "wrong-status", 404],
    ["/redirect", "wrong-status", 302],
    ["/hang", "timeout", 0],
    ["/hang-body", "timeout", 200],
    ["/drop", "network", 0],
  ] as const)("reads %s as %s", async (path, outcome, status) => {
    expect(await benchmark.timedRead("page", `${origin}${path}`, isPage, 300)).toMatchObject({ kind: "page", outcome, status });
  });

  it("fails a 200 answer with the wrong body", async () => {
    expect(await benchmark.timedRead("media", `${origin}/page`, () => false, 300)).toMatchObject({ outcome: "wrong-body", status: 200 });
  });
});

describe("summarizeReads", () => {
  it("counts every failure and keeps a fast one out of the fast tail", () => {
    const failures: ReadSample[] = [
      { kind: "page", outcome: "wrong-status", status: 404, ms: 1 },
      { kind: "page", outcome: "wrong-body", status: 200, ms: 1 },
      { kind: "media", outcome: "network", status: 0, ms: 1 },
      { kind: "media", outcome: "timeout", status: 0, ms: 10_050 },
    ];
    const stats = benchmark.summarizeReads([...okReads(16, 20), ...failures]);
    expect(stats).toMatchObject({
      count: 20,
      failed: 4,
      outcomes: { ok: 16, "wrong-status": 1, "wrong-body": 1, network: 1, timeout: 1 },
      p50: 20,
      p95: benchmark.READ_TIMEOUT_MS,
      max: 10_050,
    });
  });
});

/** Plan of the media statement as SQLite reports it at volume, shortened to its lookup kinds. */
const MEDIA_PLAN = [
  "SEARCH l USING INDEX share_link_token_hash_uq (token_hash=?)",
  "SEARCH j USING INDEX client_journey_project_id_uq (project_id=?)",
  "SEARCH p USING INDEX sqlite_autoindex_project_1 (id=?)",
  "SEARCH pub USING INDEX sqlite_autoindex_client_publication_1 (id=?)",
  "CORRELATED SCALAR SUBQUERY 1",
  "SEARCH w USING COVERING INDEX client_publication_withdrawal_publication_id_uq (publication_id=?)",
  "SCAN d VIRTUAL TABLE INDEX 3:",
];

describe("planViolations", () => {
  it("accepts indexed lookups and the scan of the served payload", () => {
    expect(benchmark.planViolations(MEDIA_PLAN)).toEqual([]);
  });

  it.each([
    ["the link", 0, "SCAN l"],
    ["the publication", 3, "SCAN pub"],
    ["the link by another index", 0, "SCAN l USING INDEX share_link_project_id_idx"],
    ["the publication through an automatic index", 3, "SEARCH pub USING AUTOMATIC COVERING INDEX (id=?)"],
  ])("reports %s without its index", (_name, index, step) => {
    const violations = benchmark.planViolations(MEDIA_PLAN.with(index, step));
    expect(violations).toContain(step);
    expect(violations).toHaveLength(2);
  });

  it("reports a plan that never looks up the link", () => {
    expect(benchmark.planViolations([])).toHaveLength(2);
  });
});

const load = (summaryMs: number): JourneyLoad => ({
  summaryMs,
  lcpMs: summaryMs,
  fcpMs: summaryMs,
  ttfbMs: 160,
  loadMs: summaryMs,
  documentBytes: 20_000,
  mediaRequests: 2,
});

function passingReport(): Report {
  const phase = (name: string) => ({ name, samples: okReads(100, 40), elapsedS: 30, thinkMs: 0, loadBefore: 1, loadAfter: 2 });
  return {
    startedAt: "2026-12-25T00:00:00.000Z",
    command: "node benchmark",
    commit: "0000000",
    changedPaths: [],
    cpu: "Test CPU",
    cpuCount: 8,
    memoryGb: 16,
    versions: { Node: "v24" },
    volume: "50 users",
    countsMatch: true,
    readers: 1,
    mediaBytes: [480_000, 480_000],
    isContractRun: true,
    chrome: "157",
    mobileLoad: [1, 1],
    phases: [phase("Steady"), phase("Burst")],
    mobile: { cold: Array.from({ length: 10 }, () => load(900)), warm: Array.from({ length: 10 }, () => load(500)), cpuSlowdowns: [4] },
    plans: [1, 2, 3, 1].map((index, position) => ({ route: position < 3 ? "Page" : "Media", index, steps: MEDIA_PLAN })),
  };
}

const failedBudgets = (report: Report) => benchmark.evaluateBudgets(report).filter((row) => !row.pass).map((row) => row.name);

describe("evaluateBudgets", () => {
  it("passes a run inside every budget", () => {
    expect(failedBudgets(passingReport())).toEqual([]);
  });

  it("fails one failed read while the percentiles still pass", () => {
    const report = passingReport();
    report.phases[1]!.samples[0] = { kind: "media", outcome: "wrong-status", status: 503, ms: 5, reader: 0 };
    expect(failedBudgets(report)).toEqual([expect.stringMatching(/^Burst: failed reads/)]);
    expect(benchmark.renderReport(report)).toMatch(/Burst: failed reads.*\| 1 of 100 \| FAIL \|/);
  });

  it("fails a read p95 over the budget", () => {
    const report = passingReport();
    report.phases[0]!.samples.splice(0, 6, ...okReads(6, benchmark.READ_BUDGET_MS + 1));
    expect(failedBudgets(report)).toEqual([expect.stringMatching(/^Steady: read p95/)]);
  });

  it.each(["cold", "warm"] as const)("fails three %s summaries over 3 s out of ten, and passes two", (visit) => {
    const report = passingReport();
    report.mobile[visit].splice(0, 2, load(3_001), load(3_001));
    expect(failedBudgets(report)).toEqual([]);
    report.mobile[visit][2] = load(3_001);
    expect(failedBudgets(report)).toEqual([expect.stringContaining(`Phone, ${visit}`)]);
  });

  it("fails a statement without its index and a missing statement", () => {
    const report = passingReport();
    report.plans[3]!.steps = MEDIA_PLAN.with(0, "SCAN l");
    expect(failedBudgets(report)).toEqual(["Public statements without index use"]);
    expect(benchmark.renderReport(report)).toContain("VIOLATION SCAN l");
    const incomplete = passingReport();
    incomplete.plans.pop();
    expect(failedBudgets(incomplete)).toEqual(["Public statements without index use"]);
  });

  it("fails what was not measured", () => {
    const report = passingReport();
    for (const phase of report.phases) phase.samples = [];
    report.mobile = { cold: [], warm: [], cpuSlowdowns: [] };
    report.plans = [];
    expect(benchmark.evaluateBudgets(report).filter((row) => row.pass)).toEqual([]);
  });
});

describe("share addresses", () => {
  const token = "synthetic-token";

  it("refuses text with a token or a share address, without repeating it", () => {
    expect(() => benchmark.assertNoShareAddress(`see ${token}`, [token])).toThrow(/^(?!.*synthetic-token)/);
    expect(() => benchmark.assertNoShareAddress("see /p/anything", [])).toThrow();
  });

  it("writes a report without a share address", () => {
    expect(() => benchmark.assertNoShareAddress(benchmark.renderReport(passingReport()), [])).not.toThrow();
  });

  it("labels a shortened run", () => {
    expect(benchmark.renderReport({ ...passingReport(), isContractRun: false })).toContain("not acceptance evidence");
    expect(benchmark.renderReport(passingReport())).not.toContain("not acceptance evidence");
  });
});
