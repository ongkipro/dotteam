import { clientSnapshotSchema, type ClientSnapshot } from "@dotteam/shared/contracts/client-journey";
import { describe, expect, it } from "vitest";
import {
  CLIENT_JOURNEY_DRAFT_BANNER,
  CLIENT_JOURNEY_EXTERNAL_LINK_NOTE,
  CLIENT_JOURNEY_NO_ACTION_LABEL,
  CLIENT_JOURNEY_NO_BASIS_LABEL,
  CLIENT_JOURNEY_UNAVAILABLE_FILE_LABEL,
  formatCalendarDate,
  formatWibDateTime,
  renderClientJourneyDocument,
  type ClientJourneyRenderOptions,
} from "../../src/lib/client-journey/render";
import {
  CLIENT_JOURNEY_RENDER_FIXTURES,
  FIXTURE_NOW,
  fixtureAssetUrl,
  renderFixture,
} from "../e2e/fixtures/client-journey/render-fixtures";

// `ui.client-journey-render` (TASK-098, `B04-L1-04`, `B04-L1-05`,
// `B04-L2-03`, `B04-L2-11`): escaped `hono/html` document from a
// `clientSnapshotSchema` DTO only.

const SECTION_ORDER = ["cj-status", "cj-progress", "cj-journey", "cj-update", "cj-deliverables", "cj-next", "cj-log", "cj-contact"];

function options(overrides: Partial<ClientJourneyRenderOptions> = {}): ClientJourneyRenderOptions {
  return { mode: "public", assetUrl: fixtureAssetUrl, now: FIXTURE_NOW, cadenceDays: 7, ...overrides };
}

function render(snapshot: ClientSnapshot, overrides: Partial<ClientJourneyRenderOptions> = {}): string {
  return renderClientJourneyDocument(snapshot, options(overrides));
}

/** The document with tags, attribute values and the inline style/script removed: what a reader sees as text. */
function visibleText(document: string): string {
  return document
    .replace(/<style>[\s\S]*?<\/style>/g, " ")
    .replace(/<script>[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
}

/** The document without the bodies of its own inline `<style>` and `<script>`. */
function markupOnly(document: string): string {
  return document.replace(/<style>[\s\S]*?<\/style>/g, "<style></style>").replace(/<script>[\s\S]*?<\/script>/g, "<script></script>");
}

/** Every start tag with its attribute values emptied, so escaped text inside a value cannot look like an attribute. */
function startTags(document: string): string[] {
  return (markupOnly(document).match(/<[a-z][^>]*>/gi) ?? []).map((tag) => tag.replace(/="[^"]*"/g, '=""'));
}

/** The body of one `<section id="…">`. */
function sectionOf(document: string, id: string): string {
  const match = new RegExp(`<section class="[^"]*" id="${id}"[\\s\\S]*?</section>`).exec(document);
  if (!match) throw new Error(`no section ${id}`);
  return match[0];
}

/** Every `href` and `src` value, entity-decoded for `&amp;` and `&quot;`. */
function urls(document: string): string[] {
  return [...document.matchAll(/\s(?:href|src)="([^"]*)"/g)].map((match) => match[1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
}

const finite = renderFixture("finite-50").snapshot;

describe("renderClientJourneyDocument input", () => {
  it("renders every Visual Contract fixture from a DTO that parses with clientSnapshotSchema", () => {
    expect(CLIENT_JOURNEY_RENDER_FIXTURES.map((fixture) => fixture.name)).toEqual([
      "finite-50",
      "finite-no-baseline",
      "retainer-unknown",
      "awaiting-update",
      "at-risk",
      "unavailable-deliverable",
      "no-action",
      "long-content",
    ]);
    for (const fixture of CLIENT_JOURNEY_RENDER_FIXTURES) {
      expect(clientSnapshotSchema.safeParse(fixture.snapshot).success, fixture.name).toBe(true);
      const document = render(fixture.snapshot, { now: fixture.now, cadenceDays: fixture.cadenceDays });
      expect(document.startsWith("<!doctype html>\n<html lang=\"en\">"), fixture.name).toBe(true);
    }
  });

  it("is deterministic for the same DTO, mode and clock", () => {
    expect(render(finite)).toBe(render(structuredClone(finite)));
  });

  it("throws on anything but a clientSnapshotSchema DTO, so no extra field can reach the page", () => {
    const sentinel = "SENTINEL-internal-provenance-7f3a";
    const withExtra = { ...finite, publisherEmail: sentinel } as unknown as ClientSnapshot;
    expect(() => render(withExtra)).toThrow();
    const withNestedExtra = {
      ...finite,
      health: { ...finite.health!, overrideReason: sentinel },
    } as unknown as ClientSnapshot;
    expect(() => render(withNestedExtra)).toThrow();
    const withHttpLink = {
      ...finite,
      deliverables: [{ kind: "link", assetId: "stagingPreviewLink004", title: "Staging", url: "http://example.com/", available: true }],
    } as unknown as ClientSnapshot;
    expect(() => render(withHttpLink)).toThrow();
  });

  it("renders no internal id, schema field or computed provenance as text", () => {
    const text = visibleText(render(finite));
    for (const deliverable of finite.deliverables) expect(text).not.toContain(deliverable.assetId);
    expect(text).not.toMatch(/schemaVersion|floor_whole_percent|reportingMode|computedAt|assetId|available/);
    expect(text).not.toContain("2026-12-23T07:00:00Z");
  });

  it("validates its options", () => {
    for (const cadenceDays of [0, 31, 1.5, Number.NaN]) {
      expect(() => render(finite, { cadenceDays }), String(cadenceDays)).toThrow(/cadenceDays/);
    }
    expect(() => render(finite, { cadenceDays: 1 })).not.toThrow();
    expect(() => render(finite, { cadenceDays: 30 })).not.toThrow();
    expect(() => render(finite, { now: -1 })).toThrow(/now/);
    expect(() => render(finite, { now: 1.5 })).toThrow(/now/);
    expect(() => render(finite, { mode: "admin" as "public" })).toThrow(/mode/);
    for (const bad of ["//evil.example/x", "/\\evil.example/x", "https://evil.example/x", "assets/x", " /x", "/x y", "javascript:alert(1)", "/x\u0000"]) {
      expect(() => render(finite, { assetUrl: () => bad }), bad).toThrow(/root-relative/);
    }
  });
});

describe("renderClientJourneyDocument escaping", () => {
  const payload = `<script>alert("x")</script>`;
  const quotes = `" onmouseover="alert(1)' x='`;
  const hostile: ClientSnapshot = {
    ...finite,
    headline: `${payload} & co`,
    objective: `${quotes}<img src=x onerror=alert(1)>`,
    health: { state: "at_risk", riskNote: `</p><script>alert(2)</script>`, computedAt: "2026-12-23T07:00:00Z" },
    milestones: [{ title: `<b>bold</b>`, status: "active", targetDate: null }],
    latestUpdate: { summary: `<iframe src="https://evil.example"></iframe>`, details: `<a href="javascript:alert(3)">x</a>` },
    deliverables: [
      { kind: "image", assetId: "homepageDesignAsset01", title: `<svg onload=alert(4)>`, altText: `alt" onerror="alert(5)`, available: true },
      { kind: "link", assetId: "stagingPreviewLink004", title: "Staging", url: `https://example.com/a"onmouseover="alert(6)'<x>`, available: true },
    ],
    nextAction: { owner: "client", text: `<style>body{display:none}</style>`, dueDate: null },
    contact: { name: `<marquee>Name</marquee>`, channel: `mailto:x@example.com"><a href="https://evil.example">` },
    releaseLog: [{ version: 2, publishedAt: "2026-12-16T03:00:00Z", headline: `<h1>Old</h1>`, summary: `'single' "double"` }],
  };

  it("escapes <script>, tag and quote payloads in text and attribute values", () => {
    expect(clientSnapshotSchema.safeParse(hostile).success).toBe(true);
    const document = render(hostile);
    // The only elements are the renderer's own: one style, one print script, the wordmark and the image.
    expect(document.match(/<script\b/g)).toHaveLength(1);
    expect(document.match(/<style\b/g)).toHaveLength(1);
    expect(document.match(/<img\b/g)).toHaveLength(2);
    for (const tag of ["iframe", "svg", "marquee", "b", "x"]) expect(document).not.toMatch(new RegExp(`<${tag}\\b`));
    expect(startTags(document).filter((tag) => /\son[a-z]+\s*=/i.test(tag))).toEqual([]);
    // Two hrefs: the icon link and the escaped https deliverable link; the `javascript:` payload stays text.
    expect(startTags(document).filter((tag) => /\shref=/.test(tag))).toHaveLength(2);
    expect(urls(document).filter((url) => url.startsWith("javascript:"))).toEqual([]);
    expect(document.match(/<h1\b/g)).toHaveLength(1);
    expect(document).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co");
    expect(document).toContain('alt="alt&quot; onerror=&quot;alert(5)"');
    expect(document).toContain("&#39;single&#39; &quot;double&quot;");
    // The quoted link stays one escaped attribute value.
    expect(document).toContain('href="https://example.com/a&quot;onmouseover=&quot;alert(6)&#39;&lt;x&gt;" rel="noopener noreferrer"');
    // Contact is plain text, never a link.
    expect(sectionOf(document, "cj-contact")).not.toContain("<a ");
  });

  it("emits no URL other than /brand/*, assetUrl() results and https deliverable links", () => {
    const allowed = new Set([
      "/brand/dotteam-monogram.svg",
      "/brand/dotteam-wordmark.svg",
      ...finite.deliverables.filter((d) => d.kind !== "link").map((d) => fixtureAssetUrl(d.assetId)),
      "https://staging.example.com/northwind",
    ]);
    const found = urls(render(finite));
    expect(found.filter((url) => !allowed.has(url))).toEqual([]);
    expect(new Set(found)).toEqual(allowed);
    expect(render(finite)).not.toMatch(/\/app\b|\/api\//);
  });
});

describe("renderClientJourneyDocument structure (B04-L2-11)", () => {
  it("orders header, at most 8 sections and footer, with the freshness badge inside the status hero", () => {
    const document = render(finite);
    const header = document.indexOf("<header");
    const main = document.indexOf("<main");
    const footer = document.indexOf("<footer");
    expect(header).toBeGreaterThan(0);
    expect(main).toBeGreaterThan(header);
    expect(footer).toBeGreaterThan(main);
    const ids = [...document.matchAll(/<section class="[^"]*" id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids).toEqual(SECTION_ORDER);
    expect(document.match(/<section\b/g)!.length).toBeLessThanOrEqual(8);
    expect(sectionOf(document, "cj-status")).toContain("data-cj-freshness=");
    expect(sectionOf(document, "cj-status")).toContain("data-cj-summary");
    expect(document.indexOf("data-cj-summary")).toBeLessThan(document.indexOf('class="cj-card-media"'));
    expect(document.slice(header, main)).toContain('<img class="cj-wordmark" src="/brand/dotteam-wordmark.svg" alt="dotteam."');
    expect(document.slice(header, main)).toMatch(/<h1 class="cj-title">Storefront relaunch for Northwind Tea<\/h1>/);
  });

  it("omits the contact section when the snapshot has no contact", () => {
    const ids = [...render(renderFixture("no-action").snapshot).matchAll(/<section class="[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(SECTION_ORDER.slice(0, -1));
  });

  it("uses a generic title and the unlisted meta tags", () => {
    const document = render(finite);
    expect(document).toContain("<title>Project journey · DotTeam</title>");
    expect(document).toContain('<meta name="robots" content="noindex, noarchive">');
    expect(document).toContain('<meta name="referrer" content="no-referrer">');
    expect(document).toContain('<meta name="color-scheme" content="light">');
    expect(document).not.toMatch(/user-scalable|maximum-scale/);
  });
});

describe("renderClientJourneyDocument progress (B04-L2-03)", () => {
  it("shows a finite percent with the full-scope basis line, whatever milestones are visible", () => {
    const progress = sectionOf(render(finite), "cj-progress");
    expect(progress).toContain("<span class=\"cj-percent\" data-cj-percent>50%</span>");
    expect(progress).toContain('<progress class="cj-bar" max="100" value="50"');
    // 4 visible milestones, 6 agreed: hiding never changes the denominator.
    expect(finite.milestones).toHaveLength(4);
    expect(progress).toContain("Progress covers all 6 agreed milestones (baseline version 2)");
  });

  it("shows stages without a percentage before the first baseline", () => {
    const document = render(renderFixture("finite-no-baseline").snapshot);
    const progress = sectionOf(document, "cj-progress");
    expect(progress).toContain(CLIENT_JOURNEY_NO_BASIS_LABEL);
    expect(progress).not.toMatch(/<progress|%/);
    expect(sectionOf(document, "cj-journey")).toContain("In progress");
  });

  it("points to the milestones below only when the version shares milestones", () => {
    const note = "The milestones below show where the work stands.";
    const noBaseline = renderFixture("finite-no-baseline").snapshot;
    expect(noBaseline.milestones.length).toBeGreaterThan(0);
    expect(sectionOf(render(noBaseline), "cj-progress")).toContain(note);
    const withoutMilestones = render({ ...noBaseline, milestones: [] });
    expect(sectionOf(withoutMilestones, "cj-progress")).toContain(CLIENT_JOURNEY_NO_BASIS_LABEL);
    expect(sectionOf(withoutMilestones, "cj-progress")).not.toContain(note);
    expect(sectionOf(withoutMilestones, "cj-journey")).toContain("No milestones are shared in this version.");
  });

  it("shows the retainer KPI table with Unknown and no percent bar", () => {
    const document = render(renderFixture("retainer-unknown").snapshot);
    const progress = sectionOf(document, "cj-progress");
    expect(progress).toContain('<table class="cj-kpis" role="table" data-cj-kpis>');
    expect(progress).toContain('<span class="cj-unknown">Unknown</span>');
    expect(progress).toContain('<td role="cell" class="cj-num"><span class="cj-figure">12,000</span> sessions</td>');
    expect(progress).toContain('<td role="cell" class="cj-num"><span class="cj-figure">9,450</span> sessions</td>');
    expect(progress).toContain("Source: CRM report pending");
    // The narrow layout changes the table's display, so its semantics must be explicit.
    expect(progress).not.toMatch(/<(?:table|thead|tbody|tr|th|td)(?![^>]* role=)[^>]*>/);
    expect(markupOnly(document)).not.toMatch(/<progress|cj-bar|role="progressbar"|data-cj-percent/);
    expect(progress).not.toContain("%");
  });
});

describe("renderClientJourneyDocument health, freshness and dates", () => {
  it("shows the health label with its risk note, and Unknown as Unknown", () => {
    const status = sectionOf(render(renderFixture("at-risk").snapshot), "cj-status");
    expect(status).toContain('<span class="cj-badge cj-badge--at-risk">At risk</span>');
    expect(status).toContain("Risk note:</span> Payment gateway approval is late");
    const unknown = sectionOf(render({ ...finite, health: { state: "unknown", riskNote: null, computedAt: "2026-12-23T07:00:00Z" } }), "cj-status");
    expect(unknown).toContain('<span class="cj-badge cj-badge--unknown">Unknown</span>');
    const closed = sectionOf(render(renderFixture("no-action").snapshot), "cj-status");
    expect(closed).not.toContain("data-cj-health");
    expect(closed).toContain("<dt>Project status</dt><dd>Completed</dd>");
  });

  it("computes freshness with computePublicationFreshness and the given cadence", () => {
    const awaiting = renderFixture("awaiting-update");
    const stale = sectionOf(render(awaiting.snapshot, { cadenceDays: 7 }), "cj-status");
    expect(stale).toContain('data-cj-freshness="awaiting_update"');
    expect(stale).toContain(">Awaiting update</span><span>Last published 16 Dec 2026, 10:00 WIB · Version 2</span>");
    // 8 WIB days since publication: current again on a 14-day cadence, and on day 7 of a 7-day cadence.
    expect(sectionOf(render(awaiting.snapshot, { cadenceDays: 14 }), "cj-status")).toContain('data-cj-freshness="current"');
    const daySeven = Date.parse("2026-12-23T16:59:59Z");
    expect(sectionOf(render(awaiting.snapshot, { now: daySeven }), "cj-status")).toContain('data-cj-freshness="current"');
    expect(sectionOf(render(awaiting.snapshot, { now: daySeven + 1000 }), "cj-status")).toContain('data-cj-freshness="awaiting_update"');
    expect(sectionOf(render(finite), "cj-status")).toContain(">Current</span><span>Published 23 Dec 2026, 14:05 WIB · Version 3</span>");
  });

  it("shows instants in WIB and date-only targets unshifted", () => {
    expect(formatWibDateTime("2026-12-23T17:30:00Z")).toBe("24 Dec 2026, 00:30 WIB");
    expect(formatCalendarDate("2027-01-31")).toBe("31 Jan 2027");
    const document = render({ ...finite, publishedAt: "2026-12-23T17:30:00Z" });
    expect(sectionOf(document, "cj-status")).toContain("Published 24 Dec 2026, 00:30 WIB");
    expect(sectionOf(document, "cj-journey")).toContain("Target 31 Jan 2027");
    expect(sectionOf(document, "cj-progress")).toContain("<dt>Planned delivery</dt><dd>31 Jan 2027</dd>");
    expect(sectionOf(document, "cj-next")).toContain("Due 5 Jan 2027");
  });

  it("prints version, publication date, reporting period, WIB time zone and generation time in the footer", () => {
    const footer = /<footer[\s\S]*<\/footer>/.exec(render(finite))![0];
    expect(footer).toContain("<dt>Version</dt><dd>Version 3</dd>");
    expect(footer).toContain("<dt>Published</dt><dd>23 Dec 2026, 14:05 WIB</dd>");
    // No-break spaces keep each date whole, so a narrow column only breaks after the dash.
    expect(footer).toContain("<dt>Reporting period</dt><dd>1\u00a0Dec\u00a02026\u00a0– 31\u00a0Dec\u00a02026</dd>");
    expect(footer).toContain("<dt>Time zone</dt><dd>Asia/Jakarta (WIB)</dd>");
    expect(footer).toContain("<dt>Generated</dt><dd>24 Dec 2026, 09:00 WIB</dd>");
    expect(footer).toContain('<button type="button" class="cj-print" id="cj-print" hidden>Print PDF</button>');
  });
});

describe("renderClientJourneyDocument deliverables and next action", () => {
  it("renders public image, pdf and external link cards", () => {
    const deliverables = sectionOf(render(finite), "cj-deliverables");
    expect(deliverables).toContain(`src="${fixtureAssetUrl("homepageDesignAsset01")}" alt="Homepage with the winter tea collection above the fold" loading="lazy"`);
    expect(deliverables).toContain(`<a class="cj-card-action" href="${fixtureAssetUrl("contentPlanDocument03")}">Download PDF`);
    expect(deliverables).toContain('href="https://staging.example.com/northwind" rel="noopener noreferrer">Visit staging.example.com');
    expect(deliverables).toContain(CLIENT_JOURNEY_EXTERNAL_LINK_NOTE);
  });

  it("renders a withdrawn or unavailable deliverable as the unavailable card without media or link", () => {
    const deliverables = sectionOf(render(renderFixture("unavailable-deliverable").snapshot), "cj-deliverables");
    expect(deliverables.match(/data-cj-deliverable="unavailable"/g)).toHaveLength(3);
    expect(deliverables).toContain(CLIENT_JOURNEY_UNAVAILABLE_FILE_LABEL);
    expect(deliverables).not.toContain(fixtureAssetUrl("homepageDesignAsset01"));
    expect(deliverables).not.toContain(fixtureAssetUrl("contentPlanDocument03"));
    expect(deliverables).not.toContain("staging.example.com");
    expect(deliverables).toContain(fixtureAssetUrl("checkoutFlowAsset0002"));
  });

  it("says No action needed when nothing is needed from the client", () => {
    const next = sectionOf(render(renderFixture("no-action").snapshot), "cj-next");
    expect(next).toContain(`data-cj-next-action="none">${CLIENT_JOURNEY_NO_ACTION_LABEL}</p>`);
    expect(sectionOf(render(finite), "cj-next")).toContain("Action needed from you");
  });
});

describe("renderClientJourneyDocument preview mode (B04-L1-05)", () => {
  it("adds the draft banner, omits the print script and button, and renders pdf and link cards without href", () => {
    const document = render(finite, { mode: "preview" });
    expect(document).toContain(`<p class="cj-draft-banner" data-cj-draft-banner>${CLIENT_JOURNEY_DRAFT_BANNER}</p>`);
    expect(document).not.toMatch(/<script\b/);
    expect(document).not.toContain("cj-print\"");
    const deliverables = sectionOf(document, "cj-deliverables");
    expect(deliverables).not.toMatch(/<a\b|href=/);
    expect(deliverables).toContain("Link · staging.example.com");
    expect(deliverables).toContain("PDF document");
    // Images still load from assetUrl (the session-gated file route in UI-10).
    expect(deliverables).toContain(`src="${fixtureAssetUrl("homepageDesignAsset01")}"`);
    // The only href left is the icon link in <head>.
    expect(urls(document).filter((url) => !url.startsWith("/brand/") && !url.startsWith("/p/"))).toEqual([]);
    expect([...document.matchAll(/\shref="/g)]).toHaveLength(1);
  });

  it("says Not published yet instead of a freshness badge and a publication date", () => {
    const document = render(finite, { mode: "preview" });
    const status = sectionOf(document, "cj-status");
    expect(status).toContain(
      '<p class="cj-freshness" data-cj-freshness="preview"><span class="cj-badge cj-badge--unknown">Not published yet</span><span>Preview of Version 3</span></p>',
    );
    expect(status).not.toContain(">Current<");
    expect(status).not.toContain("cj-badge--current");
    expect(status).not.toContain("Published ");
    // A stale `publishedAt` on the draft's snapshot claims no "Awaiting update" either.
    const stale = sectionOf(render(renderFixture("awaiting-update").snapshot, { mode: "preview" }), "cj-status");
    expect(stale).toContain('data-cj-freshness="preview"');
    expect(stale).not.toContain("Awaiting update");
    const footer = /<footer[\s\S]*<\/footer>/.exec(document)![0];
    expect(footer).toContain("<div><dt>Version</dt><dd>Version 3</dd></div>\n<div><dt>Status</dt><dd>Not published yet</dd></div>");
    expect(footer).not.toContain("<dt>Published</dt>");
    expect(footer).not.toContain("23 Dec 2026, 14:05 WIB");
    expect(markupOnly(document)).not.toContain(">Current<");
  });

  it("never shows the banner or loses the print script in public mode", () => {
    const document = render(finite);
    expect(document).not.toContain(CLIENT_JOURNEY_DRAFT_BANNER);
    expect(document).not.toContain("Not published yet");
    expect(document).not.toContain('data-cj-freshness="preview"');
    expect(document).not.toContain("<dt>Status</dt>");
    expect(document.match(/<script>/g)).toHaveLength(1);
  });
});
