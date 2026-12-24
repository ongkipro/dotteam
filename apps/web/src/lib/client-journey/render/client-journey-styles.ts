// The one stylesheet of the `UI-09` Client Journey document (`B04-L1-04`,
// `B04-L1-12`): a TypeScript string inlined in a single `<style>` element and
// allowed by its SHA-256 hash in the `/p/*` CSP, so the page needs no Worker
// `?raw` CSS import and no `'unsafe-inline'`. Every color is an A1a token
// declared under its `src/app/styles/theme.css` name
// (tests/unit/client-journey-styles.test.ts fails on any changed or extra
// hex); system fonts only; a 16 px body at every width; no motion unless the
// reader allows it. `@media print` hides the print button, keeps cards
// unbroken and keeps the footer facts (version, publication date, reporting
// period, WIB time zone, generation time) and, in preview mode, the draft
// banner, so a printed draft never looks published.
//
// The wordmark SVG centers its text, so its inner padding depends on the
// reader's system font. The header sets the same text, hidden, in the same
// font at the drawn size (32 of 40 units at 24 px, so 19.2 px) and centers the
// image on it, which puts the visible logo on the left edge of the `h1`.
//
// KPI numbers and `Unknown` never break inside. Up to 30rem the KPI table puts
// target and actual below each measure, which leaves room for ten digits at
// 320 px; at 200 % text such numbers scroll inside the table, not the page.
//
// Never inject a runtime value into this string, and never add a `style`
// attribute to the markup: the CSP allows this exact text only. After any
// edit, update `CLIENT_JOURNEY_STYLE_CSP_SOURCE` to the value the unit test
// prints.

export const CLIENT_JOURNEY_STYLES = `:root {
  color-scheme: light;
  --color-canvas: #FFFFFF;
  --color-surface: #F8FAFC;
  --color-muted: #F1F5F9;
  --color-border: #E2E8F0;
  --color-control-boundary: #7C8CA3;
  --color-text: #172033;
  --color-text-secondary: #475569;
  --color-text-muted: #596A82;
  --color-brand: #4F46E5;
  --color-brand-hover: #4338CA;
  --color-success-text: #15803D;
  --color-warning-text: #B45309;
  --color-danger-text: #B91C1C;
  --color-soft-indigo: #EEF2FF;
  --color-soft-green: #ECFDF5;
  --color-soft-amber: #FFFBEB;
  --color-soft-red: #FEF2F2;
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --radius-sm: 4px;
  --radius-md: 6px;
  --radius-lg: 8px;
}
@page { margin: 16mm; }
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; background: var(--color-canvas); }
body {
  margin: 0;
  background: var(--color-canvas);
  color: var(--color-text);
  font-family: var(--font-sans);
  font-size: 1rem;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
h1, h2, h3, p, ol, ul, dl, dd, figure { margin: 0; }
h3 { font-size: 1rem; line-height: 1.4; font-weight: 600; }
img { max-width: 100%; }
a { color: var(--color-brand); text-decoration-thickness: 1px; text-underline-offset: 0.2em; }
a:hover { color: var(--color-brand-hover); }
:focus-visible { outline: 2px solid var(--color-brand); outline-offset: 2px; border-radius: var(--radius-sm); }
.cj-sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
.cj-wrap { width: 100%; max-width: 64rem; margin: 0 auto; padding: 0 1.25rem; }
.cj-draft-banner {
  margin: 0;
  padding: 0.75rem 1.25rem;
  background: var(--color-soft-amber);
  color: var(--color-warning-text);
  font-weight: 600;
  text-align: center;
}
.cj-header .cj-wrap { padding-top: 1.5rem; padding-bottom: 0.5rem; }
.cj-header .cj-wrap { display: grid; grid-template-columns: max-content minmax(0, 1fr); }
.cj-header .cj-wrap::before {
  content: "dotteam.";
  grid-area: 1 / 1;
  visibility: hidden;
  height: 24px;
  font-size: 19.2px;
  line-height: 24px;
  font-weight: 650;
  letter-spacing: -0.3px;
}
.cj-wordmark { grid-area: 1 / 1; justify-self: center; display: block; width: 106px; max-width: none; height: 24px; margin: 0 -25px; }
.cj-title {
  grid-column: 1 / -1;
  margin-top: 1.25rem;
  font-size: clamp(2rem, 1.6rem + 1.6vw, 2.5rem);
  line-height: 1.15;
  font-weight: 650;
  letter-spacing: -0.015em;
  text-wrap: balance;
}
.cj-main { padding-bottom: 2.5rem; }
.cj-section { padding-top: 2rem; }
.cj-section > h2 {
  margin-bottom: 0.75rem;
  font-size: 1.25rem;
  line-height: 1.3;
  font-weight: 650;
}
.cj-section-body > * + * { margin-top: 0.75rem; }
.cj-status { padding-top: 1rem; }
.cj-status-body > * + * { margin-top: 1rem; }
.cj-freshness { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.75rem; color: var(--color-text-secondary); }
.cj-badge {
  display: inline-block;
  padding: 0.125rem 0.5rem;
  border-radius: var(--radius-md);
  font-size: 0.875rem;
  line-height: 1.5;
  font-weight: 600;
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
.cj-badge--current, .cj-badge--on-track { background: var(--color-soft-green); color: var(--color-success-text); }
.cj-badge--awaiting, .cj-badge--at-risk { background: var(--color-soft-amber); color: var(--color-warning-text); }
.cj-badge--off-track { background: var(--color-soft-red); color: var(--color-danger-text); }
.cj-badge--unknown { background: var(--color-muted); color: var(--color-text-secondary); }
.cj-objective { font-size: 1.125rem; line-height: 1.55; max-width: 44rem; }
.cj-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); gap: 0.75rem 1.5rem; }
.cj-facts dt { color: var(--color-text-muted); font-size: 0.875rem; line-height: 1.5; }
.cj-facts dd { font-weight: 500; }
.cj-risk-note { max-width: 44rem; padding-left: 0.875rem; border-left: 3px solid var(--color-warning-text); }
.cj-risk-note-label { font-weight: 600; }
.cj-percent-row { display: flex; align-items: baseline; gap: 0.75rem; flex-wrap: wrap; }
.cj-percent { font-size: 2.5rem; line-height: 1.1; font-weight: 650; font-variant-numeric: tabular-nums; }
.cj-bar {
  display: block;
  width: 100%;
  max-width: 44rem;
  height: 0.5rem;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--color-border);
  color: var(--color-brand);
  appearance: none;
  -webkit-appearance: none;
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
.cj-bar::-webkit-progress-bar { background: var(--color-border); border-radius: var(--radius-sm); }
.cj-bar::-webkit-progress-value { background: var(--color-brand); border-radius: var(--radius-sm); }
.cj-bar::-moz-progress-bar { background: var(--color-brand); border-radius: var(--radius-sm); }
.cj-note { color: var(--color-text-secondary); max-width: 44rem; }
.cj-meta { color: var(--color-text-muted); font-size: 0.875rem; line-height: 1.5; }
.cj-kpis-scroll { overflow-x: auto; }
.cj-kpis { width: 100%; max-width: 44rem; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.cj-kpis th { padding: 0 0.5rem 0.5rem 0; color: var(--color-text-muted); font-size: 0.875rem; font-weight: 500; text-align: left; }
.cj-kpis td { padding: 0.75rem 0.5rem 0.75rem 0; border-top: 1px solid var(--color-border); vertical-align: top; }
.cj-kpis .cj-num { text-align: right; padding-right: 0; padding-left: 0.5rem; }
.cj-kpi-name { font-weight: 600; }
.cj-unknown { color: var(--color-text-secondary); font-weight: 600; }
.cj-figure, .cj-unknown { white-space: nowrap; }
.cj-rail { list-style: none; padding: 0; max-width: 44rem; }
.cj-stage { position: relative; padding: 0 0 1.25rem 1.75rem; }
.cj-stage::before {
  content: "";
  position: absolute;
  left: 0.3125rem;
  top: 0.5rem;
  bottom: -0.5rem;
  width: 2px;
  background: var(--color-border);
}
.cj-stage:last-child { padding-bottom: 0; }
.cj-stage:last-child::before { display: none; }
.cj-stage-dot {
  position: absolute;
  left: 0;
  top: 0.375rem;
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 50%;
  border: 2px solid var(--color-control-boundary);
  background: var(--color-canvas);
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
.cj-stage--completed .cj-stage-dot { border-color: var(--color-brand); background: var(--color-brand); }
.cj-stage--active .cj-stage-dot { border-color: var(--color-brand); background: var(--color-soft-indigo); }
.cj-stage--blocked .cj-stage-dot { border-color: var(--color-danger-text); background: var(--color-danger-text); }
.cj-stage-meta { display: flex; flex-wrap: wrap; gap: 0 0.75rem; font-size: 0.875rem; line-height: 1.5; color: var(--color-text-secondary); }
.cj-stage-status { font-weight: 600; }
.cj-stage--completed .cj-stage-status { color: var(--color-success-text); }
.cj-stage--active .cj-stage-status { color: var(--color-brand); }
.cj-stage--blocked .cj-stage-status { color: var(--color-danger-text); }
.cj-prose { max-width: 44rem; }
.cj-prose p { white-space: pre-line; }
.cj-prose > * + * { margin-top: 0.75rem; }
.cj-details summary {
  padding: 0.625rem 0;
  color: var(--color-brand);
  font-weight: 600;
  cursor: pointer;
}
.cj-details[open] summary { margin-bottom: 0.25rem; }
.cj-gallery {
  list-style: none;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr));
  gap: 1rem;
}
.cj-card {
  padding: 1rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-canvas);
  break-inside: avoid;
}
.cj-card > * + * { margin-top: 0.5rem; }
.cj-card-media {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: 4 / 3;
  object-fit: contain;
  border-radius: var(--radius-md);
  background: var(--color-surface);
}
.cj-card-title { line-height: 1.4; }
.cj-card-kind { color: var(--color-text-muted); font-size: 0.875rem; line-height: 1.5; }
.cj-card-action { display: inline-block; padding: 0.625rem 0; font-weight: 600; }
.cj-card--unavailable { align-self: start; border-style: dashed; border-color: var(--color-control-boundary); }
.cj-card--unavailable .cj-card-title { color: var(--color-text-secondary); }
.cj-next-owner { font-weight: 600; }
.cj-log { list-style: none; padding: 0; max-width: 44rem; }
.cj-log > li + li { margin-top: 1.25rem; }
.cj-contact { display: grid; gap: 0.25rem 1.5rem; grid-template-columns: max-content minmax(0, 1fr); max-width: 44rem; }
.cj-contact dt { color: var(--color-text-muted); }
.cj-footer { background: var(--color-surface); }
.cj-footer .cj-wrap { padding-top: 1.5rem; padding-bottom: 2rem; }
.cj-footer-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: 0.75rem 1.5rem; }
.cj-footer-facts dt { color: var(--color-text-muted); font-size: 0.875rem; line-height: 1.5; }
.cj-footer-facts dd { font-weight: 500; }
.cj-footer-note { margin-top: 1rem; color: var(--color-text-muted); font-size: 0.875rem; line-height: 1.5; }
.cj-print {
  margin-top: 1.25rem;
  min-height: 2.75rem;
  padding: 0 1.25rem;
  border: 1px solid var(--color-control-boundary);
  border-radius: var(--radius-md);
  background: var(--color-canvas);
  color: var(--color-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.cj-print:hover { background: var(--color-muted); }
.cj-print[hidden] { display: none; }
@media (max-width: 30rem) {
  .cj-kpis, .cj-kpis tbody { display: block; }
  .cj-kpis thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
  .cj-kpis tbody tr { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem 1.5rem; padding: 0.75rem 0; border-top: 1px solid var(--color-border); }
  .cj-kpis td, .cj-kpis .cj-num { padding: 0; border-top: 0; text-align: left; }
  .cj-kpis td:first-child { grid-column: 1 / -1; }
  .cj-kpis .cj-num::before { display: block; color: var(--color-text-muted); font-size: 0.875rem; line-height: 1.5; }
  .cj-kpis td:nth-child(2)::before { content: "Target"; }
  .cj-kpis td:nth-child(3)::before { content: "Actual"; }
}
@media (min-width: 768px) {
  .cj-wrap { padding: 0 2.5rem; }
  .cj-section { padding-top: 2.5rem; }
  .cj-header .cj-wrap { padding-top: 2rem; }
}
@media (min-width: 1024px) {
  .cj-section:not(.cj-status) {
    display: grid;
    grid-template-columns: 13rem minmax(0, 1fr);
    column-gap: 3rem;
    align-items: start;
  }
  .cj-section:not(.cj-status) > h2 { margin-bottom: 0; padding-top: 0.125rem; }
}
@media (prefers-reduced-motion: no-preference) {
  a, .cj-print { transition-property: color, background-color; transition-duration: 150ms; transition-timing-function: ease-out; }
}
@media print {
  body { font-size: 11pt; }
  .cj-print { display: none; }
  .cj-wrap { max-width: none; padding: 0; }
  .cj-section { padding-top: 1.25rem; }
  .cj-section > h2 { break-after: avoid; }
  .cj-stage, .cj-log > li, .cj-kpis tr, .cj-card, .cj-facts, .cj-footer-facts { break-inside: avoid; }
  .cj-footer { background: none; border-top: 1px solid var(--color-border); }
  .cj-footer .cj-wrap { padding-top: 1rem; padding-bottom: 0; }
  a { color: inherit; }
  .cj-external-link::after { content: " (" attr(href) ")"; font-weight: 400; }
}
`;

/**
 * CSP `style-src` source of `CLIENT_JOURNEY_STYLES` (`'sha256-<base64>'` of
 * its UTF-8 bytes); tests/unit/client-journey-styles.test.ts recomputes it.
 */
export const CLIENT_JOURNEY_STYLE_CSP_SOURCE = "'sha256-jMBWASAd37d4CF1udiWnlTIzq3QA4JX+21AYHPg70Ok='";
