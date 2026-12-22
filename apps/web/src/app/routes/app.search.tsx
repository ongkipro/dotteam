import { createFileRoute } from "@tanstack/react-router";
import { canonicalSearchPage, searchPageSearchSchema, type SearchPageSearch } from "../features/search/search-definitions";
import { SearchPage } from "../features/search/search-page";

/**
 * `/app/search`: authorized global search (TASK-090, B03-L2-12). Query, tab,
 * filters and `Include closed` live in the URL, so a search survives refresh
 * and Back; each change replaces the entry rather than stepping through
 * every keystroke.
 */
export const Route = createFileRoute("/app/search")({
  validateSearch: searchPageSearchSchema,
  component: SearchRoute,
});

function SearchRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  function changeSearch(next: SearchPageSearch) {
    void navigate({ search: canonicalSearchPage(next), replace: true });
  }
  return <SearchPage search={search} onSearchChange={changeSearch} />;
}
