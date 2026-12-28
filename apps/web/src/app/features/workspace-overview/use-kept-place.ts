import { useRouter, type AnyRouter, type HistoryState } from "@tanstack/react-router";
import { useEffect, type RefObject } from "react";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The control of an attention screen that was opened, to come back to. */
    attentionPlace?: AttentionPlace;
    /** The team member whose open tasks show. */
    workloadOf?: string;
  }
}

/** A link or a task title in a section: enough to find it again, and no text of a record. */
interface AttentionPlace {
  section: string;
  /** The address of a link, or the task that a title opens. */
  target: string;
}

/** On the screen while a section may yet be added. */
const PENDING = "[data-sections-pending]";
const CONTROLS = "a[href], button:not(:disabled)";

/** Notes something in the history entry of this screen, which Back and a reload bring again. */
export function noteInEntry(router: AnyRouter, state: Pick<HistoryState, "attentionPlace" | "workloadOf">): void {
  void router.navigate({
    to: ".",
    search: true,
    hash: true,
    state: (entry: HistoryState) => ({ ...entry, ...state }),
    replace: true,
    // The person stays where they are: a title may open a drawer over the page.
    resetScroll: false,
  });
  router.history.flush();
}

/** Sections keep their heading; ids are made anew on every visit. */
function sectionOf(control: Element): string {
  return control.closest("section")?.querySelector("h2")?.textContent ?? "";
}

function targetOf(control: Element): string | undefined {
  const href = control.getAttribute("href");
  if (href !== null) return href;
  if (!control.hasAttribute("data-peek-trigger")) return undefined;
  return control.closest("[data-task-id]")?.getAttribute("data-task-id") ?? undefined;
}

function controlsOf(root: Element, section: string): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(CONTROLS)].filter((control) => sectionOf(control) === section);
}

function controlAt(root: Element, { section, target }: AttentionPlace): HTMLElement | undefined {
  const same = [...root.querySelectorAll<HTMLElement>(CONTROLS)].filter((control) => targetOf(control) === target);
  // A task may stand in another group by now.
  return same.find((control) => sectionOf(control) === section) ?? same[0];
}

/** The heading of the section, or of the page when the section is gone. The page does not scroll. */
function focusHeading(root: Element, section: string): void {
  const headings = [...root.querySelectorAll<HTMLElement>("section h2")];
  const heading = headings.find(({ textContent }) => textContent === section) ?? root.closest("main")?.querySelector<HTMLElement>("h1");
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/**
 * Keeps the person's place in `ref`, a list of sections that load and refresh
 * on their own. Back finds the control that was opened; a control that goes
 * away with the focus hands it to its successor, else to the heading. Whoever
 * moved the focus themselves keeps it.
 */
export function useKeptPlace(ref: RefObject<HTMLElement | null>): void {
  const router = useRouter();
  useEffect(() => {
    const root = ref.current;
    if (root === null) return undefined;
    let wanted = router.history.location.state.attentionPlace;
    let last: { control: HTMLElement; section: string; target: string | undefined; index: number } | null = null;

    function check(root: HTMLElement): void {
      const active = document.activeElement;
      if (wanted !== undefined) {
        const place = wanted;
        const found = active === document.body ? controlAt(root, place) : undefined;
        const stillLoads = root.matches(PENDING) || root.querySelector("[aria-busy=true]") !== null;
        if (active === document.body && found === undefined && stillLoads) return;
        wanted = undefined;
        if (found !== undefined) found.focus();
        else if (active === document.body) focusHeading(root, place.section);
        return;
      }
      if (last === null || (last.control.isConnected && !last.control.matches(":disabled"))) return;
      const { control, section, target, index } = last;
      last = null;
      if (active !== document.body && active !== control) return;
      const same = target === undefined ? undefined : controlAt(root, { section, target });
      const controls = controlsOf(root, section);
      const next = same ?? (control.isConnected ? undefined : (controls[index] ?? controls.at(-1)));
      if (next === undefined) focusHeading(root, section);
      else next.focus();
    }
    function onFocus({ target }: FocusEvent): void {
      // Whoever moves the focus while the screen loads stays there.
      wanted = undefined;
      if (!(target instanceof HTMLElement) || !target.matches(CONTROLS)) return;
      const section = sectionOf(target);
      last = { control: target, section, target: targetOf(target), index: controlsOf(root!, section).indexOf(target) };
    }
    function onPointer({ target }: PointerEvent): void {
      // A press on the control that has the focus fires no `focusin` again.
      if (!(target instanceof Node) || !last?.control.contains(target)) last = null;
      wanted = undefined;
    }
    function onClick(event: MouseEvent): void {
      const control = event.target instanceof Element ? event.target.closest(CONTROLS) : null;
      const target = control === null ? undefined : targetOf(control);
      // These open another tab or window; this page stays.
      const elsewhere = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
      if (control === null || target === undefined || elsewhere) return;
      // Before the control adds its own entry.
      noteInEntry(router, { attentionPlace: { section: sectionOf(control), target } });
    }
    const observer = new MutationObserver(() => check(root));
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "aria-busy", "data-sections-pending"] });
    root.addEventListener("focusin", onFocus);
    root.addEventListener("click", onClick, true);
    document.addEventListener("pointerdown", onPointer, true);
    check(root);
    return () => {
      observer.disconnect();
      root.removeEventListener("focusin", onFocus);
      root.removeEventListener("click", onClick, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [ref, router]);
}
