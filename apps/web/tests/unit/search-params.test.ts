import { projectDirectorySearchSchema } from "@dotteam/shared/contracts/projects";
import { taskPrioritySchema } from "@dotteam/shared/contracts/tasks";
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { expect, it } from "vitest";
import { roomListSearchOf, roomSearchOf } from "../../src/app/features/messages/messages-search";
import { parseSearch } from "../../src/app/search-params";

// REPAIR-SEARCH-DIGITS: the search of an address as the routes receive it,
// through a real router with the parse rule of the app and its own way to write.

/** What the route gets for `search`, and the address the router makes of it. */
async function opened(search: string, validateSearch: (search: Record<string, unknown>) => object) {
  const rootRoute = createRootRoute();
  const page = createRoute({ getParentRoute: () => rootRoute, path: "/page", validateSearch });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [`/page${search}`] }),
    parseSearch,
  });
  await router.load();
  return {
    search: router.state.matches.at(-1)?.search as Record<string, unknown>,
    written: (next: Record<string, unknown>) => router.options.stringifySearch(next),
  };
}

const WORDS = [
  "2026", "0012", "1e5", "-0", "1.50", "true", "false", "null", "12345678901234567890", "[1,2]", '{"a":1}', " 7 ", 'say "hi"', '"', "Q3 2026", "a+b&c=d%",
];

const directory = (search: Record<string, unknown>) => projectDirectorySearchSchema.parse(search);
/** `priority` as the project tasks route reads it; that route itself is covered in the browser. */
const withPriority = (search: Record<string, unknown>) => ({ ...search, priority: taskPrioritySchema.optional().catch(undefined).parse(search.priority) });

it.each(WORDS)("text comes through as typed: %s", async (word) => {
  const typed = await opened(`?q=${encodeURIComponent(word)}`, directory);
  expect(typed.search.q).toBe(word);
  // The address that the router writes, which a reload and a shared link read again.
  const again = await opened(typed.written({ q: word }), directory);
  expect(again.search.q).toBe(word);
});

it("reads the quoted addresses of before", async () => {
  expect((await opened("?q=%222026%22&teamId=%2242%22", directory)).search).toMatchObject({ q: "2026", teamId: "42" });
});

it("keeps every other text parameter too", async () => {
  expect((await opened("?teamId=42", directory)).search).toMatchObject({ teamId: "42" });
  expect((await opened("?thread=12&at=1e5&from=inbox", roomSearchOf)).search).toEqual({ thread: "12", at: "1e5", from: "inbox" });
});

it("keeps flags and numbers as such", async () => {
  expect((await opened("?q=1&needsOwner=true", directory)).search).toMatchObject({ q: "1", needsOwner: true });
  expect((await opened("?q=1&priority=0", withPriority)).search).toMatchObject({ q: "1", priority: 0 });
  expect((await opened("?unread=true", roomListSearchOf)).search).toEqual({ unread: true });
  expect(parseSearch("?includeClosed=true")).toEqual({ includeClosed: true });
});

it("reads the last one of a repeated parameter, also from the address that the router writes", async () => {
  const { search, written } = await opened("?q=1&q=2026", directory);
  expect(search.q).toBe("2026");
  expect((await opened(written(search), directory)).search.q).toBe("2026");
});
