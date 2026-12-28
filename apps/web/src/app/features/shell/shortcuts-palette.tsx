import { PROJECT_LIFECYCLE_LABELS } from "@dotteam/shared";
import type { ConversationListItem } from "@dotteam/shared/contracts/conversations";
import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Bookmark, FolderKanban, MessagesSquare, Pin, PinOff, Plus, Search, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RESPONSIVE_DIALOG_FRAME } from "@/components/ui/responsive-dialog";
import { cn } from "@/lib/utils";
import { openRoomAnew, type ChannelTeam } from "../../api/conversations";
import { canCreateProject } from "../project-directory/create-project-form";
import { isClosedProjectLifecycle } from "../project-tasks/task-moves";
import { isSearchableQuery } from "../search/search-definitions";
import type { MeResponse } from "../session/session-query";
import { shellNavItemsFor } from "./nav-registry";
import {
  changeShortcuts,
  isFavorite,
  RECENTS_SHOWN,
  useStoredShortcuts,
  withFavoriteToggled,
  type ShortcutTarget,
} from "./shortcut-store";
import { useShellFeatures } from "./use-shell-features";
import { useShortcutTargets } from "./use-shortcut-targets";

// The command palette (`ui.shortcuts`, TASK-120, AC-28, docs/spec/04 "Search,
// create and return"): favorites, recent items and what the person may create;
// typing finds rooms, projects and pages by name and leads to the full search.
// Moving through the options asks for nothing and stores nothing. A command
// opens a page or a form and never writes by itself.

/** A form that a command opens. */
export type ShortcutFormRequest =
  | { kind: "channel"; teams: readonly ChannelTeam[] }
  | { kind: "project" }
  | { kind: "task"; projectId: string };

interface Option {
  key: string;
  label: string;
  detail?: string;
  icon: LucideIcon;
  run: () => void;
  /** Acts on its list and opens nothing, so it does not look like an item. */
  quiet?: boolean;
}

interface Group {
  title: string;
  options: Option[];
  /** All matches; more than `options` when the list is cut. */
  total?: number;
}

/** Part of the list is below what shows. */
const hasMoreBelow = (area: HTMLElement) => area.scrollHeight - area.scrollTop - area.clientHeight > 1;

/** Matches of one kind that show; the full search has them all. */
const MATCHES_SHOWN = 6;
/** Room and project names, read aloud and shown, never cut. */
const NAME_CLASS = "min-w-0 [overflow-wrap:anywhere]";

function roomDetail(room: ConversationListItem): string {
  const parts = [room.kind === "team" ? `Team: ${room.team.name}` : "Project discussion"];
  if (room.readOnlyReason !== null) parts.push(room.kind === "team" ? "Archived" : "Project closed");
  if (room.access === "oversight") parts.push("Not a member, reading is recorded");
  return parts.join(" · ");
}

/** Archived or closed, else nothing. */
function projectState({ archivedAt, lifecycle }: ProjectListItem): string | undefined {
  if (archivedAt !== null) return "Archived";
  return isClosedProjectLifecycle(lifecycle) ? PROJECT_LIFECYCLE_LABELS[lifecycle] : undefined;
}

/** In a list of projects only their state; among rooms also what it is. */
function projectDetail(project: ProjectListItem, amongProjects: boolean): string | undefined {
  const state = projectState(project);
  if (amongProjects) return state;
  return state === undefined ? "Project" : `Project · ${state}`;
}

export function ShortcutsPalette({
  me,
  current,
  onClose,
  onLeave,
  onForm,
  onCloseAutoFocus,
}: {
  me: MeResponse;
  /** The room or project the person is in. */
  current: ShortcutTarget | null;
  onClose: () => void;
  /** Closes for a page that opens. */
  onLeave: () => void;
  /** Resolves when the form is there, which takes the place of the palette. */
  onForm: (form: ShortcutFormRequest) => Promise<void>;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const actorId = me.user.id;
  const { role } = me.membership;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const shortcuts = useStoredShortcuts(actorId);
  const { featuresPending, featuresUnknown, rooms, projects, channelTeams, teamsFailed, savesOn, messageSearchOn, retry } =
    useShortcutTargets(me);
  const navItems = shellNavItemsFor(role, "sidebar", useShellFeatures());
  const [text, setText] = useState("");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  /** What a command that keeps the palette open did. */
  const [said, setSaid] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const typed = text.trim();
  const wanted = typed.toLocaleLowerCase("en");
  const matches = (label: string) => label.toLocaleLowerCase("en").includes(wanted);

  function roomOption(room: ConversationListItem, group: string): Option {
    return {
      key: `${group}-room-${room.id}`,
      label: room.name,
      detail: roomDetail(room),
      icon: MessagesSquare,
      run: () => {
        onLeave();
        // Only this choice reads the room, which is recorded under oversight.
        openRoomAnew(queryClient, room.id, room.access);
        void navigate({ to: "/app/messages/$conversationId", params: { conversationId: room.id } });
      },
    };
  }

  function projectOption(project: ProjectListItem, group: string): Option {
    return {
      key: `${group}-project-${project.id}`,
      label: project.name,
      detail: projectDetail(project, group === "match"),
      icon: FolderKanban,
      run: () => {
        onLeave();
        void navigate({ to: "/app/projects/$projectId", params: { projectId: project.id } });
      },
    };
  }

  /** The record behind a pointer, if the person can open it now; never a room under oversight. */
  function find(target: ShortcutTarget) {
    return target.kind === "room"
      ? rooms?.items?.find(({ id, access }) => id === target.id && access === "member")
      : projects.items?.find(({ id }) => id === target.id);
  }

  function pointerOptions(targets: readonly ShortcutTarget[], group: string): Option[] {
    return targets.flatMap((target) => {
      const found = find(target);
      if (found === undefined) return [];
      return [target.kind === "room" ? roomOption(found as ConversationListItem, group) : projectOption(found as ProjectListItem, group)];
    });
  }

  function clear(what: "recents" | "favorites") {
    changeShortcuts(queryClient, actorId, (held) => ({ ...held, [what]: [] }));
    setActiveKey(null);
    setSaid(what === "recents" ? "Recent items cleared." : "Favorites cleared.");
  }

  function openForm(form: ShortcutFormRequest) {
    onForm(form).catch(() => setSaid("The form could not be loaded. Check your connection, then choose it again."));
  }

  const actions: Option[] = [];
  const currentRecord = current === null ? undefined : find(current);
  const currentProject = current?.kind === "project" ? (currentRecord as ProjectListItem | undefined) : undefined;
  if (currentProject !== undefined && currentProject.archivedAt === null && !isClosedProjectLifecycle(currentProject.lifecycle)) {
    actions.push({
      key: "new-task",
      label: "New task",
      detail: `In ${currentProject.name}`,
      icon: Plus,
      run: () => openForm({ kind: "task", projectId: currentProject.id }),
    });
  }
  if (channelTeams.length > 0) {
    actions.push({ key: "new-channel", label: "New team channel", icon: Plus, run: () => openForm({ kind: "channel", teams: channelTeams }) });
  }
  if (canCreateProject(role)) {
    actions.push({ key: "new-project", label: "New project", icon: Plus, run: () => openForm({ kind: "project" }) });
  }
  if (savesOn) {
    actions.push({
      key: "saved",
      label: "Saved messages",
      icon: Bookmark,
      run: () => {
        onLeave();
        void navigate({ to: "/app/messages/saved" });
      },
    });
  }
  if (current !== null && currentRecord !== undefined) {
    const held = isFavorite(shortcuts, current);
    actions.push({
      key: "favorite",
      label: held ? "Remove from favorites" : "Add to favorites",
      detail: currentRecord.name,
      icon: held ? PinOff : Pin,
      run: () => {
        changeShortcuts(queryClient, actorId, (stored) => withFavoriteToggled(stored, current));
        setSaid(held ? "Removed from favorites." : "Added to favorites until you sign out or close this page.");
      },
    });
  }

  const recents = pointerOptions(shortcuts.recents, "recent").slice(0, RECENTS_SHOWN);
  const favorites = pointerOptions(shortcuts.favorites, "favorite");
  const clearRecents: Option = { key: "clear-recents", label: "Clear recent items", icon: X, quiet: true, run: () => clear("recents") };
  const clearFavorites: Option = { key: "clear-favorites", label: "Clear favorites", icon: X, quiet: true, run: () => clear("favorites") };

  let groups: Group[];
  if (typed === "") {
    groups = [
      { title: "Favorites", options: favorites.length === 0 ? [] : [...favorites, clearFavorites] },
      { title: "Recent", options: recents.length === 0 ? [] : [...recents, clearRecents] },
      { title: "Actions", options: actions },
    ];
  } else {
    const roomMatches = rooms?.items?.filter((room) => matches(room.name) || (room.kind === "team" && matches(room.team.name))) ?? [];
    const projectMatches = projects.items?.filter(({ name }) => matches(name)) ?? [];
    const clears = [...(recents.length === 0 ? [] : [clearRecents]), ...(favorites.length === 0 ? [] : [clearFavorites])];
    const searches: Option[] = [];
    if (isSearchableQuery(text)) {
      const search = (key: string, label: string, type?: "message"): Option => ({
        key,
        label,
        icon: Search,
        run: () => {
          onLeave();
          void navigate({ to: "/app/search", search: { q: typed, type } });
        },
      });
      searches.push(search("search", `Search everything for “${typed}”`));
      if (messageSearchOn) searches.push(search("search-messages", `Search messages for “${typed}”`, "message"));
    }
    groups = [
      {
        title: "Conversations",
        options: roomMatches.slice(0, MATCHES_SHOWN).map((room) => roomOption(room, "match")),
        total: roomMatches.length,
      },
      {
        title: "Projects",
        options: projectMatches.slice(0, MATCHES_SHOWN).map((project) => projectOption(project, "match")),
        total: projectMatches.length,
      },
      { title: "Actions", options: [...actions, ...clears].filter(({ label }) => matches(label)) },
      {
        title: "Pages",
        options: navItems
          .filter(({ label }) => matches(label))
          .map(({ id, label, to, icon }) => ({
            key: `page-${id}`,
            label,
            icon,
            run: () => {
              onLeave();
              void navigate({ to });
            },
          })),
      },
      { title: "Search", options: searches },
    ];
  }
  groups = groups.filter(({ options }) => options.length > 0);
  const options = groups.flatMap((group) => group.options);
  // The chosen option may be gone with the access.
  const active = options.find(({ key }) => key === activeKey) ?? options[0];
  const optionId = (key: string) => `${listId}-${key}`;

  // Only what the keys chose moves the list, not a refresh and not the pointer.
  const byKeys = useRef(false);
  useEffect(() => {
    if (!byKeys.current || activeKey === null) return;
    byKeys.current = false;
    document.getElementById(`${listId}-${activeKey}`)?.scrollIntoView({ block: "nearest" });
  }, [activeKey, listId]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // The keys belong to the input method while it composes.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (active === undefined) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      byKeys.current = true;
      setActiveKey(options[(options.indexOf(active) + step + options.length) % options.length]!.key);
    } else if (event.key === "Enter") {
      event.preventDefault();
      // A key still held from opening the palette chooses nothing.
      if (!event.repeat) active?.run();
    }
  }

  const loading = featuresPending || [rooms, projects].some((read) => read !== null && read.items === undefined && !read.failed);
  const roomsFailed = rooms?.failed ? (rooms.items === undefined ? "loaded" : "refreshed") : null;
  const projectsFailed = projects.failed ? (projects.items === undefined ? "loaded" : "refreshed") : null;
  const failures = [
    ...(roomsFailed !== null && roomsFailed === projectsFailed
      ? [`Conversations and projects could not be ${roomsFailed}.`]
      : [
          ...(roomsFailed === null ? [] : [`Conversations could not be ${roomsFailed}.`]),
          ...(projectsFailed === null ? [] : [`Projects could not be ${projectsFailed}.`]),
        ]),
    ...(teamsFailed ? ["Teams could not be loaded, so no new channel is offered."] : []),
  ];
  const known = !loading && failures.length === 0;
  let note: string | null = null;
  if (loading) note = typed === "" ? "Checking what you can open…" : `Looking through ${rooms === null ? "" : "conversations and "}projects…`;
  else if (known && typed === "" && recents.length === 0) {
    note = featuresUnknown ? "Some recent items may be missing." : "What you open in this session shows here.";
  }
  else if (known && typed !== "" && groups.every(({ title }) => title === "Search")) {
    // While the features are not known, conversations were not looked through.
    note = featuresUnknown ? "No project, action or page has this name." : "No matching items or actions.";
  }

  const scrollRef = useRef<HTMLDivElement>(null);
  /** More of the list is below what shows. */
  const [more, setMore] = useState(false);
  // Its size changes with the list and with the window; a scroll is caught below.
  // The groups lie in one listbox, a child observed here that changes size with them.
  useEffect(() => {
    const area = scrollRef.current;
    if (area === null) return undefined;
    const observer = new ResizeObserver(() => setMore(hasMoreBelow(area)));
    observer.observe(area);
    for (const child of area.children) observer.observe(child);
    return () => observer.disconnect();
    // Again when a part of the list comes or goes.
  }, [options.length, failures.length, note, said]);

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        data-slot="shortcuts-palette"
        className={cn(RESPONSIVE_DIALOG_FRAME, "gap-3 p-0 pb-4 md:top-20 md:max-h-[min(36rem,calc(100dvh-8rem))] md:max-w-xl md:translate-y-0")}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (event.isComposing) event.preventDefault();
        }}
      >
        <DialogHeader className="min-h-15 justify-end px-4 text-start sm:min-h-12 md:px-6">
          <DialogTitle className="flex h-11 items-center sm:h-8">Shortcuts</DialogTitle>
          <DialogDescription className="sr-only">
            Open a recent item, start something new, or type a name. Use the arrow keys to move and Enter to choose.
          </DialogDescription>
        </DialogHeader>
        <div className="shrink-0 px-4 md:px-6">
          <Input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Find a shortcut"
            aria-expanded={options.length > 0}
            aria-controls={options.length > 0 ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={active === undefined ? undefined : optionId(active.key)}
            placeholder="Type a name or an action"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setActiveKey(null);
              setSaid("");
            }}
            onKeyDown={onKeyDown}
            className="h-11 text-base md:h-9 md:text-sm"
          />
        </div>
        <div
          ref={scrollRef}
          data-slot="shortcuts-scroll"
          data-more={more}
          onScroll={(event) => setMore(hasMoreBelow(event.currentTarget))}
          className={cn(
            // The line is always there, so nothing moves when it shows.
            "mt-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto border-b px-4",
            // A line where the list goes on below; no fade, so the text keeps its contrast.
            more ? "border-border" : "border-transparent",
          )}
        >
          <p role="status" data-slot="shortcuts-said" className={said === "" ? "sr-only" : "px-2 text-sm text-text-secondary"}>
            {said}
          </p>
          {failures.length === 0 ? null : (
            <div role="alert" data-slot="shortcuts-failed" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 pb-2 text-sm">
              <p className="text-danger-text">{failures.join(" ")}</p>
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                onClick={() => {
                  // This button goes away with the failure.
                  inputRef.current?.focus();
                  retry();
                }}
              >
                Try again
              </Button>
            </div>
          )}
          {note === null ? null : (
            <p data-slot="shortcuts-note" className="px-2 pb-2 text-sm text-text-secondary">
              {note}
            </p>
          )}
          {options.length === 0 ? null : (
            <div id={listId} role="listbox" aria-label="Shortcuts" className="flex flex-col gap-3">
              {groups.map((group) => (
                <div key={group.title} role="group" aria-labelledby={`${listId}-${group.title}`} className="flex flex-col gap-0.5">
                  <p id={`${listId}-${group.title}`} className="px-2 text-xs font-semibold text-text-secondary">
                    {group.title}
                    {group.total !== undefined && group.total > group.options.length
                      ? `, ${group.options.length} of ${group.total}. Type more to narrow.`
                      : ""}
                  </p>
                  {group.options.map((option) => {
                    const Icon = option.icon;
                    return (
                      <div
                        key={option.key}
                        id={optionId(option.key)}
                        role="option"
                        aria-selected={option === active}
                        data-shortcut={option.key}
                        // The focus stays in the field.
                        onMouseDown={(event) => event.preventDefault()}
                        onPointerMove={() => {
                          if (option !== active) setActiveKey(option.key);
                        }}
                        onClick={option.run}
                        className={cn(
                          "flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm text-foreground md:min-h-9",
                          option === active && "bg-soft-indigo text-brand",
                        )}
                      >
                        <Icon aria-hidden="true" className="size-4 shrink-0 text-text-secondary" />
                        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                          <span className={cn(NAME_CLASS, "font-medium", option.quiet && option !== active && "text-text-secondary")}>
                            {option.label}
                          </span>
                          {option.detail === undefined ? null : (
                            <span className={cn(NAME_CLASS, "text-text-secondary")}>{option.detail}</span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
