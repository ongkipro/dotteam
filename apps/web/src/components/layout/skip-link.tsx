import type { MouseEvent, ReactNode } from "react";

export interface SkipLinkProps {
  /** `id` of the content region; it needs `tabIndex={-1}` to take focus. */
  targetId: string;
  children: ReactNode;
}

/**
 * First focusable element of a page: hidden until focused, then moves keyboard
 * focus to the content region. Focus is moved by script instead of by the
 * `#fragment` navigation, so the router sees no location change and the
 * address bar keeps its path.
 */
export function SkipLink({ targetId, children }: SkipLinkProps) {
  function skip(event: MouseEvent<HTMLAnchorElement>) {
    const target = document.getElementById(targetId);
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  return (
    <a
      href={`#${targetId}`}
      onClick={skip}
      className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:start-2 focus-visible:top-2 focus-visible:z-50 focus-visible:rounded-md focus-visible:bg-background focus-visible:px-4 focus-visible:py-2 focus-visible:text-sm focus-visible:font-medium focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {children}
    </a>
  );
}
