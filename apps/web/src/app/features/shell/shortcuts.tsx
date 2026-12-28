import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Command } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { projectQueryKeys } from "../../api/projects";
import type { MeResponse } from "../session/session-query";
import type { ShortcutForm } from "./shortcut-form";
import { changeShortcuts, noteRecent } from "./shortcut-store";
import { ShortcutsPalette, type ShortcutFormRequest } from "./shortcuts-palette";

/** Something open over the page that keeps the keys for itself. */
const OPEN_LAYER = "[role=dialog][data-state=open], [role=alertdialog][data-state=open], [role=menu][data-state=open], [role=listbox][data-state=open]";

const KEYS = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K";

type View = "palette" | { form: ShortcutFormRequest; Form: typeof ShortcutForm } | null;

/**
 * The way to the command palette from every page (`ui.shortcuts`, TASK-120): a
 * button in the header and Ctrl/Cmd+K. Notes the projects the person opens; a
 * room notes itself, because only it knows whether it is read as a member.
 * Nothing of one person stays open for another.
 */
export function Shortcuts({ me, contentId }: { me: MeResponse; contentId: string }) {
  const actorId = me.user.id;
  const queryClient = useQueryClient();
  const { projectId, conversationId } = useParams({ strict: false });
  const [view, setView] = useState<View>(null);
  const [shownTo, setShownTo] = useState(actorId);
  if (shownTo !== actorId) {
    setShownTo(actorId);
    setView(null);
  }
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** What had the focus before the palette. */
  const origin = useRef<HTMLElement | null>(null);
  /** Another one for each time the palette opens. */
  const opening = useRef({});

  // Whatever another person left is gone, also when nobody signed out.
  useEffect(() => changeShortcuts(queryClient, actorId, (held) => held), [queryClient, actorId]);
  useEffect(() => {
    if (projectId === undefined) return undefined;
    // Its page reads the project; an address alone opens nothing.
    const queryHash = hashKey(projectQueryKeys.detail(projectId));
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success" || event.query.queryHash !== queryHash) return;
      unsubscribe();
      noteRecent(queryClient, actorId, { kind: "project", id: projectId });
    });
    return unsubscribe;
  }, [queryClient, actorId, projectId]);

  function open() {
    const focused = document.activeElement;
    origin.current = focused instanceof HTMLElement && focused !== document.body ? focused : null;
    opening.current = {};
    setView("palette");
  }

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    if (event.defaultPrevented || event.isComposing) return;
    if (view !== "palette" && document.querySelector(OPEN_LAYER) !== null) return;
    event.preventDefault();
    if (event.repeat) return;
    if (view === "palette") setView(null);
    else open();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  /** Focus after the palette or its form: where it was, else on the button. */
  function returnFocus() {
    origin.current?.focus();
    if (document.activeElement !== origin.current) buttonRef.current?.focus();
  }

  /** Another page takes the place of the origin; the content region stays. */
  function leave() {
    origin.current = document.getElementById(contentId);
    setView(null);
  }

  async function openForm(form: ShortcutFormRequest) {
    const askedIn = opening.current;
    const { ShortcutForm: Form } = await import("./shortcut-form");
    // The palette was closed meanwhile, and maybe opened again, by this person or another one.
    if (opening.current !== askedIn) return;
    setView((shown) => (shown === "palette" ? { form, Form } : shown));
  }

  let current = null;
  if (projectId !== undefined) current = { kind: "project", id: projectId } as const;
  else if (conversationId !== undefined) current = { kind: "room", id: conversationId } as const;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label="Shortcuts"
        aria-haspopup="dialog"
        aria-expanded={view === "palette"}
        aria-keyshortcuts="Control+K Meta+K"
        data-slot="shortcuts-button"
        onClick={open}
        className="inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium text-text-secondary outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:h-9"
      >
        <Command aria-hidden="true" className="size-4" />
        <span className="max-md:hidden">Shortcuts</span>
        <kbd className="font-sans text-xs text-text-secondary max-md:hidden">{KEYS}</kbd>
      </button>
      {view === "palette" ? (
        <ShortcutsPalette
          me={me}
          current={current}
          onClose={() => setView(null)}
          onLeave={leave}
          onForm={openForm}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // A form that takes over has the focus already.
            if (document.querySelector(OPEN_LAYER) === null) returnFocus();
          }}
        />
      ) : null}
      {view !== null && view !== "palette" ? (
        <view.Form
          form={view.form}
          me={me}
          returnFocusRef={{
            // Looked up when the form closes: the origin may be gone by then.
            get current() {
              const element = origin.current;
              return element?.isConnected && element.checkVisibility() ? element : buttonRef.current;
            },
          }}
          onClose={(leaves) => (leaves ? leave() : setView(null))}
        />
      ) : null}
    </>
  );
}
