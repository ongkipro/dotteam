import { useLayoutEffect, type RefObject } from "react";

/**
 * When the control that has the focus goes away, for example because a refresh
 * finds the room archived, focus goes to the heading of its own pane. For a
 * component that is taken out as a whole with `ref`: its cleanup runs while
 * the element is still there and still says whether it has the focus.
 */
export function useKeptFocus(ref: RefObject<HTMLElement | null>, headingId: string): void {
  useLayoutEffect(() => {
    const element = ref.current!;
    return () => {
      if (!element.contains(document.activeElement)) return;
      // After the change is in the page; whoever moved the focus on purpose goes first.
      queueMicrotask(() => {
        if (document.activeElement === document.body) document.getElementById(headingId)?.focus();
      });
    };
  }, [ref, headingId]);
}
