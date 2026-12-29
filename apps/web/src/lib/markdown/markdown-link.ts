// The one check of a Markdown link target (`ui.markdown`, TASK-206). Links and
// images share it. The answer is always the parsed address, never the typed
// one: a browser reads `https:/api/v1/x` or `app/x` differently from a parser
// that does not know the page it stands on.

export interface SafeLink {
  href: string;
  /** Leaves DotTeam: needs `rel="noopener noreferrer"`. */
  foreign: boolean;
}

/** Control characters, a backslash anywhere, or a leading `//`. */
const REFUSED = /[\p{Cc}\\]|^\s*\/\//u;
const OWN_SCHEME = /^[a-z][a-z\d+.-]*:/i;

/**
 * The link for a target of a text, or `null` when it may not become one.
 * `origin` is the origin of the app. An address of ours follows one rule,
 * written short (`/app/x`) or in full (`https://…/app/x`), and comes back short.
 */
export function safeLink(target: string, origin: string): SafeLink | null {
  if (REFUSED.test(target)) return null;
  const absolute = OWN_SCHEME.test(target);
  const url = URL.parse(target, absolute ? undefined : origin);
  if (url === null) return null;

  if (absolute) {
    if (url.protocol === "mailto:") return { href: url.href, foreign: true };
    // A name before the host (`https://dotteam.example@evil.example`) only serves to mislead.
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
    if (url.origin !== origin) return { href: url.href, foreign: true };
  } else if (url.origin !== origin) return null;

  // `/files/..%2fapi/v1/x` leaves the folder for a server that decodes the path.
  if (!/^\/(?:app|files)\//.test(url.pathname) || /%(?:2f|5c)/i.test(url.pathname)) return null;
  return { href: `${url.pathname}${url.search}${url.hash}`, foreign: false };
}
