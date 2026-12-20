import { useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useState } from "react";

// Invitation and recovery hand-off links carry their single-use token in the
// URL fragment (`/invite#token=…`, `/reset-password#token=…`; see
// `invitationHandOffUrl` and `recoveryHandOffUrl`), which browsers never send
// to a server or in a Referer. The page reads it once into memory and removes
// it from the address bar; it is never copied into a query string, storage
// or a log. A `?token=` query parameter is ignored.

/** Longest token the Worker accepts (`MAX_TOKEN_INPUT_LENGTH` in identity-plugin.ts). */
const TOKEN_MAX_LENGTH = 256;

export function readFragmentToken(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return token !== null && token.length > 0 && token.length <= TOKEN_MAX_LENGTH ? token : null;
}

/**
 * The hand-off token of the current page, read from the fragment on first
 * render; the fragment is then replaced away in the same history entry, so
 * Back, a reload or a shared screenshot of the address bar cannot expose it.
 * A link opened later in the same tab changes only the fragment (no page
 * load); the page then reloads, so the new token starts from a clean state.
 */
export function useFragmentToken(): string | null {
  const router = useRouter();
  const [token] = useState(() => readFragmentToken(window.location.hash));
  useLayoutEffect(() => {
    if (window.location.hash !== "") {
      router.history.replace(`${window.location.pathname}${window.location.search}`);
    }
    const onHashChange = () => {
      if (readFragmentToken(window.location.hash) !== null) {
        window.location.reload();
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [router]);
  return token;
}
