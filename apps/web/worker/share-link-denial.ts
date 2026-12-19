/**
 * Neutral denial for `/p/*` client publication routes (docs/spec/05).
 *
 * Every unknown, revoked, expired or unavailable token receives this exact
 * body and status: no token echo, no project, client or asset metadata.
 * Share-link storage does not exist yet, so every token is unknown.
 */

export const SHARE_LINK_DENIAL_STATUS = 404 as const;

export const SHARE_LINK_DENIAL_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, noarchive" />
    <title>Link unavailable</title>
  </head>
  <body>
    <main>
      <h1>This link is unavailable</h1>
      <p>Ask your project contact for a current link.</p>
    </main>
  </body>
</html>
`;
