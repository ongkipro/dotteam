import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { useEffect } from "react";

interface ItemPage<Item> {
  items: Item[];
  nextCursor: string | null;
}

/**
 * Follows `nextCursor` until a small reference list (teams, the member
 * directory) is complete, so a filter or choice list never silently misses
 * entries past the first page. `items` is `undefined` until every page loaded.
 */
export function useCompleteList<Item>(
  query: UseInfiniteQueryResult<InfiniteData<ItemPage<Item>>>,
): { items: Item[] | undefined; isError: boolean; retry: () => void } {
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage, data, refetch } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);

  const complete = data !== undefined && !hasNextPage;
  return {
    items: complete ? data.pages.flatMap((page) => page.items) : undefined,
    isError,
    retry: () => void (data === undefined ? refetch() : fetchNextPage()),
  };
}
