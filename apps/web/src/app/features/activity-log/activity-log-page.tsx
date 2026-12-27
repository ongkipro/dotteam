import type { ActivityItem, ActivityListQuery } from "@dotteam/shared/contracts/activity";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { useActivityList } from "../../api/activity";
import { sessionQueryKeys } from "../session/session-query";
import { useShellTier } from "../shell/use-shell-tier";
import { ActivityDrawer } from "./activity-drawer";
import { ActivityList, ActivityLoadingList } from "./activity-list";
import {
  activityLoadErrorDescription,
  applyActivityFilterPatch,
  EMPTY_ACTIVITY_SEARCH,
  hasActiveActivityFilters,
  isActivityForbiddenError,
  type ActivityRole,
  type ActivitySearchState,
} from "./activity-logic";
import { ActivityToolbar } from "./activity-toolbar";

type ActivityViewState = "loading" | "error" | "denied" | "empty" | "filtered-empty" | "list";

/** Shown to a person who had this page open and lost the right to it during the visit. */
export function ActivityAccessLost() {
  return (
    <div data-activity-state="denied" className="flex flex-col gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold text-foreground md:text-2xl">Activity</h1>
      </div>
      <div
        role="alert"
        data-status="not-available"
        className="flex flex-col items-start gap-3 rounded-lg border border-border bg-background px-4 py-8"
      >
        <div className="grid gap-1">
          <p className="text-base font-medium text-foreground">You no longer have access to activity</p>
          <p className="text-sm text-text-secondary">Your role or workspace access may have changed.</p>
        </div>
        <Button asChild variant="outline" className="h-11 md:h-9">
          <Link to="/app">Back to workspace</Link>
        </Button>
      </div>
    </div>
  );
}

/**
 * Settings > Activity page (`ui.activity-log`, TASK-131): chronological audit
 * events grouped by WIB day with URL-synced filters, cursor paging, stale-list
 * refresh alert, and a Side Peek Drawer for server-allowed field values.
 */
export function ActivityLogPage({
  userId,
  role,
  filters,
  onFiltersChange,
}: {
  userId: string;
  role: ActivityRole;
  filters: ActivityListQuery;
  onFiltersChange: (next: ActivitySearchState) => void;
}) {
  const queryClient = useQueryClient();
  const mobile = useShellTier() === "tabs";
  const query = useActivityList({ userId, role }, filters);
  const [selected, setSelected] = useState<ActivityItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [resetVersion, setResetVersion] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const forbidden = query.isError && isActivityForbiddenError(query.error);

  useEffect(() => {
    if (forbidden) {
      setDrawerOpen(false);
      void queryClient.invalidateQueries({ queryKey: sessionQueryKeys.me });
    }
  }, [forbidden, queryClient]);

  const items: ActivityItem[] = query.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = hasActiveActivityFilters(filters);
  const staleListError = !forbidden && query.data !== undefined && query.isError && !query.isFetchNextPageError;

  function changeFilters(patch: Partial<ActivityListQuery>) {
    onFiltersChange(applyActivityFilterPatch(filters, patch));
  }

  function clearFilters() {
    setResetVersion((current) => current + 1);
    onFiltersChange(EMPTY_ACTIVITY_SEARCH);
  }

  function openDrawer(item: ActivityItem, trigger: HTMLButtonElement) {
    triggerRef.current = trigger;
    setSelected(item);
    setDrawerOpen(true);
  }

  function handleCloseAutoFocus(event: Event) {
    const target = triggerRef.current;
    if (target?.isConnected) {
      event.preventDefault();
      target.focus();
    }
  }

  let viewState: ActivityViewState;
  if (forbidden) viewState = "denied";
  else if (query.isPending) viewState = "loading";
  else if (query.isError && query.data === undefined) viewState = "error";
  else if (items.length === 0) viewState = filtered ? "filtered-empty" : "empty";
  else viewState = "list";

  if (viewState === "denied") return <ActivityAccessLost />;

  return (
    <div data-activity-state={viewState} className="flex flex-col gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold text-foreground md:text-2xl">Activity</h1>
        <p className="text-sm text-text-secondary">
          {role === "owner"
            ? "Organization activity across Web, CLI, MCP, and GitHub."
            : "Showing activity for projects you can see."}
        </p>
      </div>

      <ActivityToolbar
        role={role}
        filters={filters}
        resetVersion={resetVersion}
        onChange={changeFilters}
        onClear={clearFilters}
        showClear={viewState !== "filtered-empty"}
        mobile={mobile}
      />

      {staleListError ? (
        <div
          role="alert"
          data-slot="stale-list-alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm"
        >
          <p className="text-foreground">
            This list may be out of date.{" "}
            <span className="text-text-secondary">{activityLoadErrorDescription(query.error)}</span>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-11 md:h-9"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching ? "Retrying…" : "Retry"}
          </Button>
        </div>
      ) : null}

      {viewState === "loading" ? <ActivityLoadingList /> : null}

      {viewState === "error" ? (
        <DataState
          state="error"
          title="Activity could not be loaded."
          description={activityLoadErrorDescription(query.error)}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}

      {viewState === "empty" ? (
        <DataState
          state="empty"
          title="No activity yet"
          description="Changes made through Web, CLI, MCP, and GitHub will appear here."
          className="rounded-lg border border-border px-4"
        />
      ) : null}

      {viewState === "filtered-empty" ? (
        <DataState
          state="empty"
          title="No matching activity"
          description="No events match the current filters."
          className="rounded-lg border border-border px-4"
          action={
            <Button
              type="button"
              variant="outline"
              onClick={clearFilters}
              className="h-11 md:h-9"
            >
              Clear filters
            </Button>
          }
        />
      ) : null}

      {viewState === "list" ? (
        <ActivityList
          items={items}
          selectedId={drawerOpen ? (selected?.id ?? null) : null}
          hasNextPage={Boolean(query.hasNextPage)}
          isFetchingNextPage={query.isFetchingNextPage}
          isFetchNextPageError={query.isFetchNextPageError}
          onSelect={openDrawer}
          onLoadMore={() => void query.fetchNextPage()}
        />
      ) : null}

      <ActivityDrawer
        item={selected}
        role={role}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onCloseAutoFocus={handleCloseAutoFocus}
      />
    </div>
  );
}
