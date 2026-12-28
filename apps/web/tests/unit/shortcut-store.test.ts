import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  changeShortcuts,
  emptyShortcuts,
  isFavorite,
  noteRecent,
  withFavoriteToggled,
  withOnly,
  withRecent,
  type Shortcuts,
} from "../../src/app/features/shell/shortcut-store";

const room = (id: string) => ({ kind: "room", id }) as const;
const project = (id: string) => ({ kind: "project", id }) as const;
const held = (client: QueryClient) => client.getQueryData<Shortcuts>(["shortcuts"]);

describe("recent items and favorites of a session (TASK-120)", () => {
  it("holds each target once, newest first, and a bounded number", () => {
    let shortcuts = emptyShortcuts("a");
    for (const target of [room("1"), project("1"), room("2"), room("1")]) shortcuts = withRecent(shortcuts, target);
    expect(shortcuts.recents).toEqual([room("1"), room("2"), project("1")]);
    for (let index = 0; index < 50; index += 1) shortcuts = withRecent(shortcuts, project(`p${index}`));
    expect(shortcuts.recents).toHaveLength(20);
    expect(shortcuts.recents[0]).toEqual(project("p49"));
  });

  it("adds and removes a favorite", () => {
    const added = withFavoriteToggled(emptyShortcuts("a"), room("1"));
    expect(isFavorite(added, room("1"))).toBe(true);
    expect(isFavorite(added, project("1"))).toBe(false);
    expect(withFavoriteToggled(added, room("1")).favorites).toEqual([]);
  });

  it("forgets what is out of reach, of the one kind that was asked for", () => {
    let shortcuts = withFavoriteToggled(emptyShortcuts("a"), room("gone"));
    for (const target of [room("gone"), room("open"), project("gone")]) shortcuts = withRecent(shortcuts, target);
    const checked = withOnly(shortcuts, "room", new Set(["open"]));
    expect(checked).toEqual({ actorId: "a", recents: [project("gone"), room("open")], favorites: [] });
    expect(withOnly(checked, "room", new Set(["open"]))).toBe(checked);
  });

  it("drops everything of another person, and everything with the cache", () => {
    const client = new QueryClient();
    noteRecent(client, "a", room("1"));
    changeShortcuts(client, "b", (shortcuts) => shortcuts);
    expect(held(client)).toEqual(emptyShortcuts("b"));
    noteRecent(client, "a", room("2"));
    expect(held(client)?.recents).toEqual([room("2")]);
    client.clear();
    expect(held(client)).toBeUndefined();
  });
});
