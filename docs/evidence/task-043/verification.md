# TASK-043 verification: PWA manifest, static asset cache and style CSP

Local only (`DEC-030`). Worker child run in `~/Projects/.worktrees/dotteam/task-043`,
based on `main` `0b37341`. The R3 fix pass (review 1) ran on `main` over
`b76f3d3`, which contains the `TASK-038` shell. `p1` records the ledger checks
during integration.

## Rendered evidence (`vite preview`, system Chrome, `e2e:pwa`)

The offline fallback is what the service worker returns for a signed-in
navigation to `/app/work` after the browser context goes offline:

| Width | Offline fallback for `/app/work` |
|---|---|
| 390 × 844 | [`offline-390.png`](offline-390.png) |
| 1366 × 768 | [`offline-1366.png`](offline-1366.png) |
| 1536 × 864 | [`offline-1536.png`](offline-1536.png) |

The page is white and shows the `dotteam.` wordmark, the heading "You're
offline", one line of explanation and a Retry link. It shows no app chrome, no
session name and no route content. Retry reloads the address that failed. It
is 44 px high below 768 px and 36 px from 768 px. The maskable icon is
[`icon-maskable-512.png`](icon-maskable-512.png). `pwa-render-icons.mjs`
renders it from the `d.` monogram in system Chrome.

## UI gate (`gate:pwa`)

`node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/pwa` exits `0`.
`offline-390`, `offline-1366` and `offline-1536` pass the `ui-audit` floor
gates (0 fail, 0 warn). They also pass the `volum-default` geometry contract:
root font 16, text floor, button height 36, radius 6, touch target 44,
gradient, icon tile and accent surfaces. The light-canvas check passes under
the light and the dark color scheme.

## Playwright (`e2e:pwa`, 13 tests)

- `pwa-service-worker.spec.ts`: `PRECACHE_URLS` and `PRECACHE_REVISION` in
  `public/sw.js` match the files in `public/`. The served HTML links the
  manifest, `theme-color` `#FFFFFF` and the icons. The manifest returns
  `application/manifest+json`. The icons are white PNGs of the declared size,
  and the maskable mark stays within 40 % of the edge from the center. `/sw.js`
  sends `no-cache`. The manifest, offline page and hashed assets send the
  static security headers and never `no-store` or `private`. `/api/health`
  stays `private, no-store`. The worker is registered as
  `/sw.js?build=<entry chunk>` with scope `/` and `updateViaCache: none`, and
  it precaches only the 8 offline files. An offline navigation gets the
  offline page, never a stored app page, and Retry loads the live page. After
  a signed-in visit, no cache holds a private URL or a page. Direct
  navigations to `/api`, `/files`, `/p`, `/mcp` and `/.well-known`, fetches
  to `/files` and `/p`, and non-GET requests are not answered by the worker.
  The worker itself never requests a private URL. `/assets/*` is cache-first.
  The asset cache never stores the SPA HTML fallback, keeps at most 100
  entries and evicts the oldest first. Synthetic `/assets/` answers that are
  `private`, `no-store` or redirected (a `302` to the real entry chunk) reach
  the page through the worker, but none is stored. Playwright routes the
  worker's own requests in Chromium; a storable marker fetched last proves
  the store ran. The redirected `/offline.html` precache answer is stored as
  a plain copy (not `redirected`) without `Content-Encoding` and
  `Content-Length`. The local server sends `Content-Length: 1031` and no
  `Content-Encoding`. A new build's worker deletes the other `dotteam-` caches
  and keeps foreign caches.
- `pwa-csp.spec.ts`: the chosen policy gives zero `securitypolicyviolation`
  events and zero CSP console lines on these pages and actions:
  - `/`, `/sign-in`, `/invite`, `/reset-password`, an undeclared path and
    `/offline.html`;
  - every `/app/*` placeholder, signed in;
  - a sonner error toast;
  - the shell account menu at 1366 px, opened on every run: a Radix popover
    (`aria-haspopup="dialog"`, non-modal) that must appear as the `Account`
    dialog and close on Escape.

  The built app has no modal Radix overlay yet: `src/app` uses no dialog,
  alert dialog, sheet, select or dropdown menu. The sidebar sheet renders only
  below 768 px, where the shell shows bottom tabs and no sidebar. The
  `react-remove-scroll` style element of a modal overlay is therefore still a
  cause found by reading the source (`react-style-singleton@2.2.3`), not
  measured.

  The probe removes `'unsafe-inline'`, signs in and opens the account menu.
  It measured 6 violations, all `style-src-elem` `inline`, 2 on each of `/`,
  `/sign-in` and `/app/work`. Both come from sonner's `__insertCSS`: it
  appends an empty `<style>` element, which is blocked (empty sample, hash
  `sha256-47DEQpj8…` of the empty string), and then adds its CSS, which is
  blocked again (sample `[data-sonner-toaster][dir=ltr],html[dir=`).
  Opening the account popover adds 0 violations, so no overlay violation is
  observed in the current app. `'unsafe-inline'` stays for sonner alone,
  and for modal overlays once they ship.

## Mutation probes

Each probe used a `cp -p` backup, a SHA-256 check before the mutation and
after the restore (`hash-ok` every time), and no `git checkout`.

| Probe | Mutation | Result |
|---|---|---|
| m1 | Navigation responses written to the cache | Killed: the signed-in test finds `/app`, `/app/projects`, … in the Cache API |
| m2 | `/p` removed from the pass-through list | Killed: `/p/synthetic-token` navigation `fromServiceWorker` is true |
| m3 | Activation keeps the other `dotteam-` caches | Killed: activation test |
| m4 | `text/html` answers stored under `/assets/*` | Killed: `/assets/synthetic-missing-file.js` found in the asset cache |
| m5 | Asset cap raised to 1000 | Killed: eviction test |
| m6 | `/sw.js` rule removed from `_headers` | Killed: `routing.test.ts` (2 tests) and the e2e header test |
| m7 | `zod-jitless` import removed from `main.tsx` | Killed: `script-src` `eval` violations on every page |
| m8 | `offline.html` edited without a new `PRECACHE_REVISION` | Killed: revision test |
| m9 | `'unsafe-inline'` dropped from `_headers` and `STATIC_APP_SECURITY_HEADERS` | Killed: more than 180 `style-src-elem` violations, and the probe test fails |

R3 review 1 fix pass (same backup and hash rule; every restore `hash-ok`):

| Probe | Mutation | Result |
|---|---|---|
| f1 | `!response.redirected &&` removed from `isStorableAsset` | Killed: `/assets/synthetic-redirected.js` found in the asset cache |
| f2 | `isPrivateResponse` always false | Killed: `/assets/synthetic-private.js` and `/assets/synthetic-no-store.js` found in the asset cache |
| f3 | Both `headers.delete(…)` lines removed from `precache()` | Killed: the precache test reads `content-length: "1031"` on the stored `/offline.html`. The offline navigation test still passes, because Chrome serves the stored body correctly anyway |
| f4 | Only `headers.delete("Content-Encoding")` removed | Not caught by `e2e:pwa`: the local server does not compress, and Playwright does not route the followed redirect, so no test can serve an encoded `/offline`. Caught only by the `routing.test.ts` source check |
| f5 | Old guard put back on the overlay step (`button[aria-haspopup='menu']`) | Not caught: the CSP test passes and the account menu is never opened. This is the silent skip the review found |
| f6 | Unconditional step, account menu trigger missing | Killed: `toHaveAttribute` finds no element |

## Reopen 2026-12-20 — offline Retry control boundary (`RUN-20261220T141922Z-1a38c0f6`)

The second `TASK-048` visual verdict (`antigravity/gemini-4-neon`, `high`) rejected
`pwa/offline-390` and `pwa/offline-1536`: the Retry outline used the decorative
`#E2E8F0` hairline instead of the `#7C8CA3` control boundary (`docs/spec/03`).
`public/offline.css` now uses `#7C8CA3`, `public/sw.js` `PRECACHE_REVISION` moved to
`37f60fd8e8fe5035` (the revision test demanded it after the CSS change), and the
offline navigation test asserts the computed border colour on all four sides at
390, 1366 and 1536 px. `offline-390.png`, `offline-1366.png` and `offline-1536.png`
were re-captured from that test.

| Probe | Mutation | Result |
|---|---|---|
| r1 | Retry border back to `#E2E8F0` (run with `-g "offline navigation"` so the revision test does not fail first) | Killed: `retryBorder` expected four `rgb(124, 140, 163)` (restored, hash ok) |
| r2 | CSS changed without a new `PRECACHE_REVISION` | Killed: revision test (`set PRECACHE_REVISION … "37f60fd8e8fe5035"`) |
