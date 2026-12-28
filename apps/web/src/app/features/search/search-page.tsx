import {
  SEARCH_QUERY_MIN_LENGTH,
  SEARCH_QUERY_RAW_MAX_LENGTH,
  SEARCH_TYPES,
  type SearchCounts,
  type SearchItem,
  type SearchType,
} from "@dotteam/shared/contracts/search";
import { Link, useMatches } from "@tanstack/react-router";
import { CircleAlert, Search } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { HandoverStatusBadge } from "@/components/coordination/handover-badges";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useConversationCapabilities } from "../../api/conversations";
import { useProjectList } from "../../api/projects";
import { useMessageSearch, useSearch } from "../../api/search";
import { useTeamList } from "../../api/teams";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import { useCompleteList } from "../project-directory/use-complete-list";
import { TOUCH_BUTTON } from "../task-detail/task-command-dialog";
import { IncludeClosedSwitch } from "./include-closed-switch";
import { MessageResults, messageSearchCount, messageSearchState } from "./message-results";
import {
  isSearchableQuery,
  SEARCH_PAGE_TYPES,
  SEARCH_KIND_LABELS,
  SEARCH_TAB_LABELS,
  searchRequestOf,
  searchResultLink,
  searchStatusText,
  tabCount,
  type SearchPageSearch,
} from "./search-definitions";

// Authorized global search (`ui.search`, TASK-090, AC-01, AC-14,
// `B03-L2-12`): one query over the projects, tasks, milestones, posted
// updates and handovers the viewer sees, with entity tabs and their scoped
// counts from the server, a team and a project filter and an `Include
// closed` switch (off by default: completed/canceled projects and canceled
// tasks and handovers stay out). Results page with the server's cursor and
// deep-link to their own screens. A hidden team or project filter gives zero
// results and zero counts, exactly as the server answers. Messages (TASK-192,
// AC-26) is a tab of its own while `messageSearch` is on: its own request, its
// own count and its own failure, which leaves the other types as they are.

/** `data-search-state` of the page `main`. */
export type SearchState = "initial" | "loading" | "error" | "empty" | "results";

const SEARCH_DEBOUNCE_MS = 300;
const ANY_VALUE = "any";
const TAB_CLASS = "relative h-auto min-h-11 min-w-11 flex-none px-3 md:h-full md:min-h-7.5";

function QueryField({
  value,
  withMessages,
  onSearch,
}: {
  value: string | undefined;
  withMessages: boolean;
  onSearch: (q: string | undefined) => void;
}) {
  const id = useId();
  const hintId = useId();
  const [draft, setDraft] = useState(value ?? "");
  // The last value this field wrote to the URL; any other URL value (Back, a link) replaces the draft.
  const written = useRef(value ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const fromUrl = value ?? "";
    if (fromUrl !== written.current) {
      written.current = fromUrl;
      setDraft(fromUrl);
    }
  }, [value]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  function commit(next: string) {
    if (timer.current) clearTimeout(timer.current);
    const q = next.trim() === "" ? "" : next;
    written.current = q;
    onSearch(q === "" ? undefined : q);
  }

  function change(next: string) {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => commit(next), SEARCH_DEBOUNCE_MS);
  }

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        commit(draft);
      }}
      className="flex flex-col gap-1.5"
    >
      <Label htmlFor={id}>Search</Label>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
        />
        <Input
          id={id}
          type="search"
          value={draft}
          maxLength={SEARCH_QUERY_RAW_MAX_LENGTH}
          autoComplete="off"
          aria-describedby={hintId}
          onChange={(event) => change(event.target.value)}
          className="h-11 ps-9 md:h-9"
        />
      </div>
      <p id={hintId} className="text-sm text-text-secondary">
        Projects, tasks, milestones, updates{withMessages ? ", handovers and messages" : " and handovers"} you can see. At least {SEARCH_QUERY_MIN_LENGTH} characters.
      </p>
    </form>
  );
}

function FilterSelect({
  label,
  anyLabel,
  value,
  options,
  onChange,
  name,
}: {
  label: string;
  anyLabel: string;
  value: string | undefined;
  options: readonly { value: string; label: string }[] | undefined;
  onChange: (value: string | undefined) => void;
  name: string;
}) {
  const id = useId();
  // A filter value the options do not hold (a hidden team, a stale link) stays honest.
  const known = value === undefined || options === undefined || options.some((option) => option.value === value);
  return (
    <div data-search-filter={name} className="flex min-w-0 flex-col gap-1.5 sm:w-56">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value ?? ANY_VALUE} onValueChange={(next) => onChange(next === ANY_VALUE ? undefined : next)}>
        <SelectTrigger id={id} className="h-11 w-full md:h-9">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-h-80">
          <SelectItem value={ANY_VALUE}>{anyLabel}</SelectItem>
          {!known && value !== undefined ? <SelectItem value={value}>Unavailable selection</SelectItem> : null}
          {(options ?? []).map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ResultMeta({ item }: { item: SearchItem }) {
  const parts: ReactNode[] = [];
  if (item.kind !== "project") parts.push(<span key="project">{item.project.name}</span>);
  if (item.kind === "task" && item.dueDate !== null) {
    parts.push(
      <span key="due">
        Due{" "}
        <time dateTime={item.dueDate} className="tabular-nums">
          {formatCalendarDate(item.dueDate)}
        </time>
      </span>,
    );
  }
  if (item.kind === "milestone") {
    parts.push(
      <span key="target">
        Target{" "}
        <time dateTime={item.targetDate} className="tabular-nums">
          {formatCalendarDate(item.targetDate)}
        </time>
      </span>,
    );
  }
  parts.push(
    <span key="updated">
      {item.kind === "update" ? "Posted " : "Updated "}
      <time dateTime={item.kind === "update" ? item.postedAt : item.updatedAt} className="tabular-nums">
        {formatWibInstant(item.kind === "update" ? item.postedAt : item.updatedAt)}
      </time>
    </span>,
  );
  return (
    <p className="text-sm text-text-secondary [overflow-wrap:anywhere]">
      {parts.flatMap((part, index) => (index === 0 ? [part] : [" · ", part]))}
    </p>
  );
}

function ResultRow({ item }: { item: SearchItem }) {
  const link = searchResultLink(item);
  return (
    <li data-search-result={item.kind} data-result-id={item.id} className="flex flex-col gap-1 px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-text-secondary">{SEARCH_KIND_LABELS[item.kind]}</span>
        <Link
          {...link}
          className="inline-flex min-h-11 items-center rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
        >
          {item.title}
        </Link>
        {item.kind === "handover" ? (
          <HandoverStatusBadge status={item.status} />
        ) : (
          <span data-slot="search-result-status" className="text-sm text-foreground">
            {searchStatusText(item)}
          </span>
        )}
      </div>
      {item.kind === "update" && item.snippet !== "" ? (
        <p className="text-sm break-words text-foreground [overflow-wrap:anywhere]">{item.snippet}</p>
      ) : null}
      <ResultMeta item={item} />
    </li>
  );
}

/** Tab label plus its scoped count (none before a search ran): "Handovers, 4" to a screen reader. */
function TabLabel({ type, counts }: { type: SearchType; counts: SearchCounts | undefined }) {
  const count = counts === undefined ? undefined : tabCount(counts, type);
  return (
    <>
      {SEARCH_TAB_LABELS[type]}
      {count === undefined ? null : (
        <span data-slot="search-tab-count" data-count={count} className="tabular-nums text-text-secondary">
          <span className="sr-only">, </span>
          {count}
        </span>
      )}
    </>
  );
}

/** The Messages tab: its count, or that it is unknown because the search failed; never a `0` in its place. */
function MessagesTabLabel({ count, failed }: { count: number | undefined; failed: boolean }) {
  return (
    <>
      {SEARCH_TAB_LABELS.message}
      {failed ? (
        <span data-slot="search-messages-failed" className="inline-flex text-danger-text">
          <CircleAlert aria-hidden="true" className="size-4" />
          <span className="sr-only">, could not be searched</span>
        </span>
      ) : count === undefined ? null : (
        <span data-slot="search-messages-count" data-count={count} className="tabular-nums text-text-secondary">
          <span className="sr-only">, </span>
          {count}
        </span>
      )}
    </>
  );
}

/** Moves the focus to All when the Messages type goes away with it. */
function useFocusAfterMessages(withMessages: boolean) {
  const within = useRef(false);
  useLayoutEffect(() => {
    if (withMessages || !within.current) return;
    within.current = false;
    if (document.activeElement === document.body) document.querySelector<HTMLElement>("[data-search-tab=all]")?.focus();
  }, [withMessages]);
  return {
    onFocus: ({ target }: FocusEvent<HTMLElement>) => {
      within.current = target.closest("[data-search-tab=message], [data-slot=message-results]") !== null;
    },
    // Not sent for an element that React removes, which is the case above.
    onBlur: ({ target }: FocusEvent<HTMLElement>) => {
      if (document.activeElement !== target) within.current = false;
    },
  };
}

export function SearchPage({
  search,
  onSearchChange,
}: {
  search: SearchPageSearch;
  onSearchChange: (next: SearchPageSearch) => void;
}) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const searchable = isSearchableQuery(search.q);
  const request = searchRequestOf(search);
  const results = useSearch(request, { enabled: searchable });
  const teams = useCompleteList(useTeamList());
  const projects = useCompleteList(useProjectList({}));
  const capabilities = useConversationCapabilities();
  const withMessages = capabilities.data?.messageSearch === true;
  const messages = useMessageSearch(search.q ?? "", { enabled: searchable && withMessages });
  const messagesFocus = useFocusAfterMessages(withMessages);
  const messagesState = searchable ? messageSearchState(messages) : "initial";
  const type = search.type === "message" && !withMessages ? "all" : (search.type ?? "all");
  // A link to Messages before the page knows whether there are any.
  const undecided = search.type === "message" && capabilities.isPending && capabilities.fetchStatus !== "paused";
  const includeClosed = search.includeClosed === true;

  const items = results.data?.pages.flatMap((page) => page.items) ?? [];
  const counts = searchable ? results.data?.pages[0]?.counts : undefined;
  let state: SearchState;
  if (!searchable) state = "initial";
  else if (type === "message") state = messagesState;
  else if (undecided || results.isPending) state = "loading";
  else if (results.isError && results.data === undefined) state = "error";
  else state = items.length === 0 ? "empty" : "results";

  function patch(next: Partial<SearchPageSearch>) {
    onSearchChange({ ...search, ...next });
  }

  const teamOptions = teams.items?.map((team) => ({ value: team.id, label: team.name }));
  const projectOptions = projects.items
    ?.filter((project) => search.teamId === undefined || project.teams.some((team) => team.id === search.teamId))
    .map((project) => ({ value: project.id, label: project.name }));

  // Messages may match while All is empty: they have their own tab and count.
  const nothing =
    withMessages && type === "all" ? "No project, task, milestone, update or handover you can see" : "Nothing you can see";

  let content;
  if (state === "initial") {
    content = (
      <DataState
        state="empty"
        title="Search your workspace"
        description={`Enter at least ${SEARCH_QUERY_MIN_LENGTH} characters. Only what you can open appears here.`}
        className="py-0"
      />
    );
  } else if (type === "message") {
    content = <MessageResults q={search.q} query={messages} state={state} />;
  } else if (state === "loading") {
    content = <DataState state="loading" label="Searching…" rows={3} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (state === "error") {
    content = (
      <DataState
        state="error"
        title="Search could not be completed."
        onRetry={() => void results.refetch()}
        retrying={results.isFetching}
        className="py-0"
      />
    );
  } else if (state === "empty") {
    content = (
      <DataState
        state="empty"
        title="No results"
        description={
          includeClosed
            ? `${nothing} matches this search and these filters, including closed projects and canceled items.`
            : `${nothing} matches this search and these filters. Closed projects and canceled tasks and handovers are hidden; turn on Include closed to search them too.`
        }
        className="py-0"
      />
    );
  } else {
    content = (
      <>
        <ul data-slot="search-results" className="flex flex-col divide-y divide-border rounded-lg border border-border bg-background">
          {items.map((item) => (
            <ResultRow key={`${item.kind}:${item.id}`} item={item} />
          ))}
        </ul>
        {results.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            className={`${TOUCH_BUTTON} self-start`}
            disabled={results.isFetchingNextPage}
            onClick={() => void results.fetchNextPage()}
          >
            {results.isFetchingNextPage ? "Loading more…" : "Load more results"}
          </Button>
        ) : null}
        {results.isFetchNextPageError ? (
          <p role="alert" className="text-sm text-danger-text">
            More results could not be loaded. Try again.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <main
      data-route-id={routeId}
      data-search-state={state}
      data-include-closed={includeClosed ? "true" : "false"}
      className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-5xl min-w-0 flex-col gap-6">
        <h1 className="text-2xl leading-8 font-semibold text-foreground">Search</h1>
        <QueryField value={search.q} withMessages={withMessages} onSearch={(q) => patch({ q })} />
        <div data-slot="search-filters" className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end">
          <FilterSelect
            name="team"
            label="Team"
            anyLabel="All teams"
            value={search.teamId}
            options={teamOptions}
            onChange={(teamId) => patch({ teamId, projectId: undefined })}
          />
          <FilterSelect
            name="project"
            label="Project"
            anyLabel="All projects"
            value={search.projectId}
            options={projectOptions}
            onChange={(projectId) => patch({ projectId })}
          />
          <IncludeClosedSwitch checked={includeClosed} onCheckedChange={(next) => patch({ includeClosed: next })} />
        </div>
        {includeClosed ? (
          <p data-slot="search-closed-note" className="text-sm text-text-secondary">
            Including completed and canceled projects and canceled tasks and handovers.
          </p>
        ) : null}
        <Tabs {...messagesFocus} value={type} onValueChange={(next) => patch({ type: SEARCH_PAGE_TYPES.find((value) => value === next) ?? "all" })}>
          {/* Wrap on phones so all entity types and counts stay visible with 44 px targets; seven also wrap beside the sidebar. */}
          <TabsList
            aria-label="Result types"
            className={cn(
              "relative flex h-auto w-full flex-wrap justify-start gap-1 p-1 md:h-9 md:w-fit md:flex-nowrap md:gap-0 md:p-0.75",
              withMessages && "md:h-auto md:min-h-9 md:flex-wrap",
            )}
          >
            {SEARCH_TYPES.map((value) => (
              <TabsTrigger
                key={value}
                value={value}
                data-search-tab={value}
                className={TAB_CLASS}
              >
                <TabLabel type={value} counts={counts} />
              </TabsTrigger>
            ))}
            {withMessages ? (
              <TabsTrigger value="message" data-search-tab="message" className={TAB_CLASS}>
                <MessagesTabLabel count={messageSearchCount(messages)} failed={messagesState === "error"} />
              </TabsTrigger>
            ) : null}
          </TabsList>
          {SEARCH_PAGE_TYPES.filter((value) => value !== "message" || withMessages).map((value) => (
            <TabsContent key={value} value={value} className="flex flex-col gap-3 pt-2">
              <h2 className="sr-only">
                {SEARCH_TAB_LABELS[value]} results
              </h2>
              {value === type ? content : null}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </main>
  );
}
