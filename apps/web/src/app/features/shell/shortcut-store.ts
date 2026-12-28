import { useQuery, type QueryClient } from "@tanstack/react-query";

// Recent items and favorites of one person (`ui.shortcuts`, TASK-120, AC-28):
// pointers without a title, in memory only. They live in the query cache, so
// they are gone with everything else private at sign-out and at the end of a
// session. The palette resolves a title from what the person can open now.

const SHORTCUTS_KEY = ["shortcuts"] as const;

export interface ShortcutTarget {
  kind: "room" | "project";
  id: string;
}

export interface Shortcuts {
  actorId: string;
  /** Newest first, each target once. */
  recents: readonly ShortcutTarget[];
  favorites: readonly ShortcutTarget[];
}

/** How many recent items show. */
export const RECENTS_SHOWN = 5;
/** More are held, so an item out of reach does not take the place of one that shows. */
const RECENTS_HELD = 20;

const isSame = (a: ShortcutTarget) => (b: ShortcutTarget) => a.kind === b.kind && a.id === b.id;

export function emptyShortcuts(actorId: string): Shortcuts {
  return { actorId, recents: [], favorites: [] };
}

export function withRecent(shortcuts: Shortcuts, target: ShortcutTarget): Shortcuts {
  const others = shortcuts.recents.filter((held) => !isSame(target)(held));
  return { ...shortcuts, recents: [target, ...others].slice(0, RECENTS_HELD) };
}

export function isFavorite(shortcuts: Shortcuts, target: ShortcutTarget): boolean {
  return shortcuts.favorites.some(isSame(target));
}

export function withFavoriteToggled(shortcuts: Shortcuts, target: ShortcutTarget): Shortcuts {
  const favorites = isFavorite(shortcuts, target)
    ? shortcuts.favorites.filter((held) => !isSame(target)(held))
    : [target, ...shortcuts.favorites];
  return { ...shortcuts, favorites };
}

/** Forgets the targets of `kind` that the person cannot open any more, so they do not come back with a new grant. */
export function withOnly(shortcuts: Shortcuts, kind: ShortcutTarget["kind"], openIds: ReadonlySet<string>): Shortcuts {
  const stays = (target: ShortcutTarget) => target.kind !== kind || openIds.has(target.id);
  if (shortcuts.recents.every(stays) && shortcuts.favorites.every(stays)) return shortcuts;
  return { ...shortcuts, recents: shortcuts.recents.filter(stays), favorites: shortcuts.favorites.filter(stays) };
}

function shortcutsOf(held: Shortcuts | undefined, actorId: string): Shortcuts {
  return held?.actorId === actorId ? held : emptyShortcuts(actorId);
}

export function changeShortcuts(queryClient: QueryClient, actorId: string, change: (shortcuts: Shortcuts) => Shortcuts): void {
  // They wait as long as the session lasts.
  queryClient.setQueryDefaults(SHORTCUTS_KEY, { gcTime: Infinity });
  const held = queryClient.getQueryData<Shortcuts>(SHORTCUTS_KEY);
  const next = change(shortcutsOf(held, actorId));
  if (next !== held) queryClient.setQueryData<Shortcuts>(SHORTCUTS_KEY, next);
}

/** The person opened a room or a project. */
export function noteRecent(queryClient: QueryClient, actorId: string, target: ShortcutTarget): void {
  changeShortcuts(queryClient, actorId, (shortcuts) => withRecent(shortcuts, target));
}

export function useStoredShortcuts(actorId: string): Shortcuts {
  const { data } = useQuery<Shortcuts>({
    queryKey: SHORTCUTS_KEY,
    // Only written by `changeShortcuts`.
    queryFn: () => emptyShortcuts(actorId),
    enabled: false,
    gcTime: Infinity,
  });
  return shortcutsOf(data, actorId);
}
