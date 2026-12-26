import {
  AWAITING_UPDATE_LABEL,
  PROJECT_HEALTH_LABELS,
  PROJECT_LIFECYCLE_LABELS,
  computePublicationFreshness,
  epochMsToInstant,
} from "@dotteam/shared";
import {
  PUBLICATION_CADENCE_DAYS_MAX,
  clientLinkUrlSchema,
  clientSnapshotSchema,
  type ClientMilestoneStatus,
  type ClientSnapshot,
  type ClientSnapshotDeliverable,
  type ClientSnapshotProgress,
} from "@dotteam/shared/contracts/client-journey";
import { PROJECT_HEALTH_UNKNOWN_LABEL } from "@dotteam/shared/contracts/projects";
import { html, raw } from "hono/html";
import {
  WIB_TIME_ZONE_LABEL,
  formatCalendarDate,
  formatMeasure,
  formatPeriod,
  formatWibDateTime,
} from "./client-journey-format";
import { CLIENT_JOURNEY_PRINT_BUTTON_ID, CLIENT_JOURNEY_PRINT_SCRIPT } from "./client-journey-print-script";
import { CLIENT_JOURNEY_STYLES } from "./client-journey-styles";

// `UI-09` Client Journey document (`ui.client-journey-render`, TASK-098;
// docs/spec/05, `B04-L1-04`, `B04-L1-05`, `B04-L2-03`, `B04-L2-11`): one
// server-rendered, escaped `hono/html` document from a `clientSnapshotSchema`
// DTO, used by the preview endpoint (`mode: "preview"`, TASK-100) and by
// `/p/:token` (`mode: "public"`, TASK-102). It reads nothing but the DTO and
// its options: every DTO value goes through `hono/html` escaping, and the only
// URLs in the markup are the fixed `/brand/*` assets, `assetUrl()` results and
// re-validated `https:` deliverable links.

export type ClientJourneyRenderMode = "public" | "preview";

export interface ClientJourneyRenderOptions {
  /** `public` adds the print script; `preview` adds the draft banner and renders no deliverable `href`. */
  readonly mode: ClientJourneyRenderMode;
  /** Root-relative URL of a deliverable's media (`/p/<token>/assets/<id>` or the session-gated file route). */
  readonly assetUrl: (assetId: string) => string;
  /** Render clock in epoch ms (`B04-L1-16`): freshness and the generation time. */
  readonly now: number;
  /** The project's `publication_cadence_days` (`1`–`30`) for `computePublicationFreshness`. */
  readonly cadenceDays: number;
}

/** Fixed banner of the preview mode (`B04-L1-05`). */
export const CLIENT_JOURNEY_DRAFT_BANNER = "Draft preview — not published";
/** Status of the preview mode, in place of the freshness badge and the publication date. */
const CLIENT_JOURNEY_NOT_PUBLISHED_LABEL = "Not published yet";
/** Generic document title: link unfurlers and print headers see no project wording. */
export const CLIENT_JOURNEY_DOCUMENT_TITLE = "Project journey · DotTeam";
export const CLIENT_JOURNEY_NO_ACTION_LABEL = "No action needed";
export const CLIENT_JOURNEY_NO_BASIS_LABEL = "Progress basis not set yet";
export const CLIENT_JOURNEY_UNAVAILABLE_FILE_LABEL = "This file is no longer available.";
export const CLIENT_JOURNEY_UNAVAILABLE_LINK_LABEL = "This link is no longer available.";
export const CLIENT_JOURNEY_EXTERNAL_LINK_NOTE = "Opens an external site";

const WORDMARK_PATH = "/brand/dotteam-wordmark.svg";
const ICON_PATH = "/brand/dotteam-monogram.svg";

/** A root-relative path: one leading `/`, never `//` or `/\` (protocol-relative), no whitespace or controls. */
// eslint-disable-next-line no-control-regex
const ROOT_RELATIVE_PATH = /^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/;

const MILESTONE_STATUS_LABELS: Readonly<Record<ClientMilestoneStatus, string>> = {
  completed: "Completed",
  active: "In progress",
  upcoming: "Upcoming",
  blocked: "Blocked",
};

type Markup = Exclude<ReturnType<typeof html>, Promise<unknown>>;

/** `hono/html` with a synchronous result: every template here interpolates strings, numbers and markup only. */
function markup(strings: TemplateStringsArray, ...values: unknown[]): Markup {
  const result = html(strings, ...values);
  if (result instanceof Promise) {
    throw new TypeError("client journey markup must render synchronously.");
  }
  return result;
}

function validateOptions(options: ClientJourneyRenderOptions): void {
  if (options.mode !== "public" && options.mode !== "preview") {
    throw new RangeError("renderClientJourneyDocument: mode must be public or preview.");
  }
  if (typeof options.assetUrl !== "function") {
    throw new TypeError("renderClientJourneyDocument: assetUrl must be a function.");
  }
  if (!Number.isSafeInteger(options.now) || options.now < 0) {
    throw new RangeError("renderClientJourneyDocument: now must be epoch milliseconds.");
  }
  if (
    !Number.isSafeInteger(options.cadenceDays) ||
    options.cadenceDays < 1 ||
    options.cadenceDays > PUBLICATION_CADENCE_DAYS_MAX
  ) {
    throw new RangeError(`renderClientJourneyDocument: cadenceDays must be a whole number from 1 to ${PUBLICATION_CADENCE_DAYS_MAX}.`);
  }
}

function mediaUrl(options: ClientJourneyRenderOptions, assetId: string): string {
  const url = options.assetUrl(assetId);
  if (typeof url !== "string" || !ROOT_RELATIVE_PATH.test(url)) {
    throw new RangeError("renderClientJourneyDocument: assetUrl must return a root-relative path.");
  }
  return url;
}

/** The host of a deliverable link, or `null` unless it is still a valid `https:` URL. */
function httpsHost(url: string): string | null {
  if (!clientLinkUrlSchema.safeParse(url).success) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.host : null;
  } catch {
    return null;
  }
}

/** Plain text in paragraphs: a blank line starts a new paragraph, single line breaks stay (`pre-line`). */
function paragraphs(text: string): Markup[] {
  return text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => markup`<p>${part}</p>`);
}

function section(id: string, title: string, body: Markup): Markup {
  return markup`<section class="cj-section" id="${id}" aria-labelledby="${id}-title">
<h2 id="${id}-title">${title}</h2>
<div class="cj-section-body">${body}</div>
</section>`;
}

function healthBadge(health: NonNullable<ClientSnapshot["health"]>): Markup {
  if (health.state === "unknown") {
    return markup`<span class="cj-badge cj-badge--unknown">${PROJECT_HEALTH_UNKNOWN_LABEL}</span>`;
  }
  const modifier = health.state.replace("_", "-");
  return markup`<span class="cj-badge cj-badge--${modifier}">${PROJECT_HEALTH_LABELS[health.state]}</span>`;
}

function statusSection(snapshot: ClientSnapshot, options: ClientJourneyRenderOptions): Markup {
  const freshness = computePublicationFreshness(snapshot.publishedAt, epochMsToInstant(options.now), options.cadenceDays);
  const published = formatWibDateTime(snapshot.publishedAt);
  // A preview is a draft: its `publishedAt` is no publication, so it claims neither a date nor freshness.
  const freshnessLine =
    options.mode === "preview"
      ? markup`<p class="cj-freshness" data-cj-freshness="preview"><span class="cj-badge cj-badge--unknown">${CLIENT_JOURNEY_NOT_PUBLISHED_LABEL}</span><span>Preview of Version ${snapshot.pubVersion}</span></p>`
      : freshness.state === "awaiting_update"
        ? markup`<p class="cj-freshness" data-cj-freshness="awaiting_update"><span class="cj-badge cj-badge--awaiting">${AWAITING_UPDATE_LABEL}</span><span>Last published ${published} · Version ${snapshot.pubVersion}</span></p>`
        : markup`<p class="cj-freshness" data-cj-freshness="current"><span class="cj-badge cj-badge--current">Current</span><span>Published ${published} · Version ${snapshot.pubVersion}</span></p>`;
  const objective = snapshot.objective.trim() === "" ? "" : markup`<p class="cj-objective">${snapshot.objective}</p>`;
  const health = snapshot.health
    ? markup`<div><dt>Health</dt><dd data-cj-health="${snapshot.health.state}">${healthBadge(snapshot.health)}</dd></div>`
    : "";
  const riskNote = snapshot.health?.riskNote
    ? markup`<p class="cj-risk-note"><span class="cj-risk-note-label">Risk note:</span> ${snapshot.health.riskNote}</p>`
    : "";
  return markup`<section class="cj-section cj-status" id="cj-status" aria-labelledby="cj-status-title" data-cj-summary>
<h2 id="cj-status-title" class="cj-sr-only">Status</h2>
<div class="cj-status-body">
${freshnessLine}
${objective}
<dl class="cj-facts">${health}<div><dt>Project status</dt><dd>${PROJECT_LIFECYCLE_LABELS[snapshot.lifecycle]}</dd></div></dl>
${riskNote}
</div>
</section>`;
}

/** A KPI value whose number never breaks across lines; only its unit may wrap in a narrow column. */
function kpiValue(value: number, unit: string): Markup {
  const [figure, ...unitWords] = formatMeasure(value, unit).split(" ");
  return markup`<span class="cj-figure">${figure}</span>${unitWords.length === 0 ? "" : ` ${unitWords.join(" ")}`}`;
}

function progressBody(progress: ClientSnapshotProgress, hasMilestones: boolean): Markup {
  const measured = markup`<p class="cj-meta">Measured ${formatWibDateTime(progress.computedAt)}</p>`;
  if (progress.reportingMode === "retainer") {
    if (progress.kpis.length === 0) {
      return markup`<p class="cj-note">No period targets are shared in this version.</p>${measured}`;
    }
    const rows = progress.kpis.map((kpi) => {
      const actual =
        kpi.actual === "Unknown"
          ? markup`<span class="cj-unknown">Unknown</span>`
          : kpiValue(kpi.actual, kpi.unit);
      const source = kpi.measurementSource.trim() === "" ? "" : markup`<br><span class="cj-meta">Source: ${kpi.measurementSource}</span>`;
      return markup`<tr role="row"><td role="cell"><span class="cj-kpi-name">${kpi.name}</span><br><span class="cj-meta">${formatPeriod(kpi.periodStart, kpi.periodEnd)}</span>${source}</td><td role="cell" class="cj-num">${kpiValue(kpi.target, kpi.unit)}</td><td role="cell" class="cj-num">${actual}</td></tr>`;
    });
    // The narrow layout changes the table's `display`, and some browsers then drop its semantics without explicit roles.
    return markup`<p class="cj-note">Period targets compared with approved actuals. A missing actual shows as Unknown.</p>
<div class="cj-kpis-scroll"><table class="cj-kpis" role="table" data-cj-kpis><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Measure</th><th scope="col" role="columnheader" class="cj-num">Target</th><th scope="col" role="columnheader" class="cj-num">Actual</th></tr></thead><tbody role="rowgroup">${rows}</tbody></table></div>
${measured}`;
  }
  if (progress.basis === null || progress.percent === null) {
    return markup`<p class="cj-next-owner" data-cj-progress-basis="none">${CLIENT_JOURNEY_NO_BASIS_LABEL}</p>
${hasMilestones ? markup`<p class="cj-note">The milestones below show where the work stands.</p>` : ""}
${measured}`;
  }
  const count = progress.basis.milestoneCount;
  return markup`<div class="cj-percent-row"><span class="cj-percent" data-cj-percent>${progress.percent}%</span><span class="cj-note">verified complete</span></div>
<progress class="cj-bar" max="100" value="${progress.percent}" aria-label="Verified progress ${progress.percent}%"></progress>
<p class="cj-note" data-cj-progress-basis="baseline">Progress covers all ${count} agreed ${count === 1 ? "milestone" : "milestones"} (baseline version ${progress.basis.baselineVersion}), rounded down to a whole percent.</p>
${measured}`;
}

function scheduleFacts(snapshot: ClientSnapshot): Markup | "" {
  const facts: Markup[] = [];
  if (snapshot.schedule.startDate) {
    facts.push(markup`<div><dt>Start date</dt><dd>${formatCalendarDate(snapshot.schedule.startDate)}</dd></div>`);
  }
  if (snapshot.schedule.targetDate) {
    facts.push(markup`<div><dt>Planned delivery</dt><dd>${formatCalendarDate(snapshot.schedule.targetDate)}</dd></div>`);
  }
  if (snapshot.reportingPeriod) {
    facts.push(
      markup`<div><dt>Reporting period</dt><dd>${formatPeriod(snapshot.reportingPeriod.start, snapshot.reportingPeriod.end)}</dd></div>`,
    );
  }
  return facts.length === 0 ? "" : markup`<dl class="cj-facts">${facts}</dl>`;
}

function journeyBody(snapshot: ClientSnapshot): Markup {
  if (snapshot.milestones.length === 0) {
    return markup`<p class="cj-note">No milestones are shared in this version.</p>`;
  }
  const stages = snapshot.milestones.map((milestone) => {
    const target = milestone.targetDate ? markup`<span>Target ${formatCalendarDate(milestone.targetDate)}</span>` : "";
    return markup`<li class="cj-stage cj-stage--${milestone.status}"><span class="cj-stage-dot" aria-hidden="true"></span><h3 class="cj-stage-title">${milestone.title}</h3><p class="cj-stage-meta"><span class="cj-stage-status">${MILESTONE_STATUS_LABELS[milestone.status]}</span>${target}</p></li>`;
  });
  return markup`<ol class="cj-rail">${stages}</ol>`;
}

function updateBody(snapshot: ClientSnapshot): Markup {
  const update = snapshot.latestUpdate;
  if (!update) {
    return markup`<p class="cj-note">No update text is shared in this version.</p>`;
  }
  const details =
    update.details.trim() === ""
      ? ""
      : markup`<details class="cj-details"><summary>Read the full update</summary><div class="cj-prose">${paragraphs(update.details)}</div></details>`;
  return markup`<div class="cj-prose">${paragraphs(update.summary)}</div>${details}`;
}

function deliverableCard(deliverable: ClientSnapshotDeliverable, options: ClientJourneyRenderOptions): Markup {
  const title = markup`<h3 class="cj-card-title">${deliverable.title}</h3>`;
  if (!deliverable.available) {
    const label = deliverable.kind === "link" ? CLIENT_JOURNEY_UNAVAILABLE_LINK_LABEL : CLIENT_JOURNEY_UNAVAILABLE_FILE_LABEL;
    return markup`<li class="cj-card cj-card--unavailable" data-cj-deliverable="unavailable">${title}<p class="cj-card-kind">${label}</p></li>`;
  }
  switch (deliverable.kind) {
    case "image":
      return markup`<li class="cj-card" data-cj-deliverable="image"><img class="cj-card-media" src="${mediaUrl(options, deliverable.assetId)}" alt="${deliverable.altText}" loading="lazy" decoding="async" width="480" height="360">${title}<p class="cj-card-kind">Image</p></li>`;
    case "pdf":
      if (options.mode === "preview") {
        return markup`<li class="cj-card" data-cj-deliverable="pdf">${title}<p class="cj-card-kind">PDF document · download on the published page</p></li>`;
      }
      return markup`<li class="cj-card" data-cj-deliverable="pdf">${title}<p class="cj-card-kind">PDF document</p><a class="cj-card-action" href="${mediaUrl(options, deliverable.assetId)}">Download PDF<span class="cj-sr-only">: ${deliverable.title}</span></a></li>`;
    case "link": {
      const host = httpsHost(deliverable.url);
      if (host === null) {
        return markup`<li class="cj-card cj-card--unavailable" data-cj-deliverable="unavailable">${title}<p class="cj-card-kind">${CLIENT_JOURNEY_UNAVAILABLE_LINK_LABEL}</p></li>`;
      }
      if (options.mode === "preview") {
        return markup`<li class="cj-card" data-cj-deliverable="link">${title}<p class="cj-card-kind">Link · ${host}</p></li>`;
      }
      return markup`<li class="cj-card" data-cj-deliverable="link">${title}<p class="cj-card-kind">Link · ${host}</p><a class="cj-card-action cj-external-link" href="${deliverable.url}" rel="noopener noreferrer">Visit ${host}<span class="cj-sr-only">: ${deliverable.title}</span></a><p class="cj-card-kind">${CLIENT_JOURNEY_EXTERNAL_LINK_NOTE}</p></li>`;
    }
  }
}

function deliverablesBody(snapshot: ClientSnapshot, options: ClientJourneyRenderOptions): Markup {
  if (snapshot.deliverables.length === 0) {
    return markup`<p class="cj-note">No deliverables are shared in this version.</p>`;
  }
  return markup`<ul class="cj-gallery">${snapshot.deliverables.map((deliverable) => deliverableCard(deliverable, options))}</ul>`;
}

function nextActionBody(snapshot: ClientSnapshot): Markup {
  const next = snapshot.nextAction;
  if (next.owner === "none") {
    return markup`<p class="cj-next-owner" data-cj-next-action="none">${CLIENT_JOURNEY_NO_ACTION_LABEL}</p><p class="cj-note">Nothing is needed from you right now.</p>`;
  }
  const owner = next.owner === "client" ? "Action needed from you" : "Next step by the project team";
  const due = next.dueDate ? markup`<p class="cj-meta">Due ${formatCalendarDate(next.dueDate)}</p>` : "";
  return markup`<p class="cj-next-owner" data-cj-next-action="${next.owner}">${owner}</p><div class="cj-prose">${paragraphs(next.text)}</div>${due}`;
}

function releaseLogBody(snapshot: ClientSnapshot): Markup {
  if (snapshot.releaseLog.length === 0) {
    return markup`<p class="cj-note">This is the first published version.</p>`;
  }
  const entries = snapshot.releaseLog.map((entry) => {
    const summary = entry.summary.trim() === "" ? "" : markup`<div class="cj-prose">${paragraphs(entry.summary)}</div>`;
    return markup`<li><p class="cj-meta">Version ${entry.version} · ${formatWibDateTime(entry.publishedAt)}</p><h3 class="cj-log-headline">${entry.headline}</h3>${summary}</li>`;
  });
  return markup`<ol class="cj-log">${entries}</ol>`;
}

function contactSection(snapshot: ClientSnapshot): Markup | "" {
  if (!snapshot.contact) return "";
  const channel =
    snapshot.contact.channel.trim() === "" ? "" : markup`<dt>Channel</dt><dd>${snapshot.contact.channel}</dd>`;
  return section("cj-contact", "Contact", markup`<dl class="cj-contact"><dt>Name</dt><dd>${snapshot.contact.name}</dd>${channel}</dl>`);
}

function footer(snapshot: ClientSnapshot, options: ClientJourneyRenderOptions): Markup {
  const period = snapshot.reportingPeriod
    ? formatPeriod(snapshot.reportingPeriod.start, snapshot.reportingPeriod.end)
    : "Not set";
  const print =
    options.mode === "public"
      ? markup`<button type="button" class="cj-print" id="${CLIENT_JOURNEY_PRINT_BUTTON_ID}" hidden>Print PDF</button>`
      : "";
  const published =
    options.mode === "preview"
      ? markup`<div><dt>Status</dt><dd>${CLIENT_JOURNEY_NOT_PUBLISHED_LABEL}</dd></div>`
      : markup`<div><dt>Published</dt><dd>${formatWibDateTime(snapshot.publishedAt)}</dd></div>`;
  return markup`<footer class="cj-footer"><div class="cj-wrap">
<dl class="cj-footer-facts" data-cj-print-facts>
<div><dt>Version</dt><dd>Version ${snapshot.pubVersion}</dd></div>
${published}
<div><dt>Reporting period</dt><dd>${period}</dd></div>
<div><dt>Time zone</dt><dd>${WIB_TIME_ZONE_LABEL}</dd></div>
<div><dt>Generated</dt><dd>${formatWibDateTime(epochMsToInstant(options.now))}</dd></div>
</dl>
<p class="cj-footer-note">${options.mode === "preview" ? "Draft preview of the next version; clients see it only after it is published." : "A read-only snapshot of one published version, shared through DotTeam."}</p>
${print}
</div></footer>`;
}

/**
 * The full `UI-09` HTML document for one publication snapshot. The DTO is
 * re-parsed with `clientSnapshotSchema` (an unknown key, a missing field or an
 * invalid value throws), so nothing outside the allowlisted snapshot can
 * reach the page. Throws on invalid options or an `assetUrl()` result that is
 * not a root-relative path.
 */
export function renderClientJourneyDocument(dto: ClientSnapshot, options: ClientJourneyRenderOptions): string {
  validateOptions(options);
  const snapshot = clientSnapshotSchema.parse(dto);
  const banner =
    options.mode === "preview" ? markup`<p class="cj-draft-banner" data-cj-draft-banner>${CLIENT_JOURNEY_DRAFT_BANNER}</p>` : "";
  const script = options.mode === "public" ? markup`<script>${raw(CLIENT_JOURNEY_PRINT_SCRIPT)}</script>` : "";
  const document = markup`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="robots" content="noindex, noarchive">
<meta name="referrer" content="no-referrer">
<title>${CLIENT_JOURNEY_DOCUMENT_TITLE}</title>
<link rel="icon" href="${ICON_PATH}" type="image/svg+xml">
<style>${raw(CLIENT_JOURNEY_STYLES)}</style>
</head>
<body data-cj-mode="${options.mode}">
<header class="cj-header">${banner}<div class="cj-wrap">
<img class="cj-wordmark" src="${WORDMARK_PATH}" alt="dotteam." width="106" height="24">
<h1 class="cj-title">${snapshot.headline}</h1>
</div></header>
<main class="cj-main"><div class="cj-wrap">
${statusSection(snapshot, options)}
${section("cj-progress", "Progress", markup`${progressBody(snapshot.progress, snapshot.milestones.length > 0)}${scheduleFacts(snapshot)}`)}
${section("cj-journey", "Milestones", journeyBody(snapshot))}
${section("cj-update", "Latest update", updateBody(snapshot))}
${section("cj-deliverables", "Deliverables", deliverablesBody(snapshot, options))}
${section("cj-next", "Next action", nextActionBody(snapshot))}
${section("cj-log", "Release log", releaseLogBody(snapshot))}
${contactSection(snapshot)}
</div></main>
${footer(snapshot, options)}
${script}
</body>
</html>
`;
  return document.toString();
}
