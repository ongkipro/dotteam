import type { GithubMapping } from "@dotteam/shared/contracts/integrations";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { useGithubMappingList } from "../../api/integrations";
import { CreateMappingDialog } from "./create-mapping-dialog";
import { GithubTable, type GithubMappingAction } from "./github-table";
import { isForbiddenError, listLoadErrorDescription, sortMappingsActiveFirst } from "./integration-logic";
import { RevealSecretDialog } from "./reveal-secret-dialog";
import { RevokeMappingDialog } from "./revoke-mapping-dialog";

type OpenGithubDialog =
  | { kind: "create" }
  | { kind: GithubMappingAction; mapping: GithubMapping };

const ACTION_BUTTON = "h-11 md:h-9";

/**
 * GitHub repositories section (`ui.integrations`, TASK-130): visible to owner,
 * Director and CTO, scoped by the server to projects the caller can see.
 */
export function GithubSection({ onForbidden }: { onForbidden: () => void }) {
  const query = useGithubMappingList();
  const [dialog, setDialog] = useState<OpenGithubDialog | null>(null);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const forbidden = query.isError && isForbiddenError(query.error);
  useEffect(() => {
    if (forbidden) onForbidden();
  }, [forbidden, onForbidden]);

  const openAction = useCallback(
    (action: GithubMappingAction, mapping: GithubMapping, trigger: HTMLElement) => {
      returnFocusRef.current = trigger;
      setDialog({ kind: action, mapping });
    },
    [],
  );

  function openCreate() {
    returnFocusRef.current = createButtonRef.current;
    setDialog({ kind: "create" });
  }

  const closeDialog = () => setDialog(null);
  const items = sortMappingsActiveFirst(query.data?.pages.flatMap((page) => page.items) ?? []);
  const staleListError = query.data !== undefined && query.isError && !query.isFetchNextPageError;

  if (forbidden) return null;

  return (
    <section aria-labelledby={headingId} data-slot="github-mappings-section" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-0.5">
          <h2
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            className="rounded-sm text-lg font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            GitHub repositories
          </h2>
          <p className="text-sm text-text-secondary">
            GitHub activity is attached to tasks as suggested evidence. A person always reviews it.
          </p>
        </div>
        <Button ref={createButtonRef} type="button" className={ACTION_BUTTON} onClick={openCreate}>
          <Plus aria-hidden="true" />
          Map repository
        </Button>
      </div>

      {query.isPending ? (
        <DataState
          state="loading"
          label="Loading GitHub repositories…"
          rows={3}
          className="[&_[data-slot=skeleton]]:animate-none"
        />
      ) : null}
      {query.isError && query.data === undefined ? (
        <DataState
          state="error"
          title="GitHub repositories could not be loaded."
          description={listLoadErrorDescription(query.error)}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}
      {staleListError ? (
        <div
          role="alert"
          data-slot="stale-list-alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm"
        >
          <p className="text-foreground">
            This list may be out of date.{" "}
            <span className="text-text-secondary">{listLoadErrorDescription(query.error)}</span>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={ACTION_BUTTON}
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching ? "Retrying…" : "Retry"}
          </Button>
        </div>
      ) : null}
      {query.data !== undefined && items.length === 0 ? (
        <DataState
          state="empty"
          title="No GitHub repositories mapped"
          description="Map a repository to generate a webhook URL and secret for suggested evidence."
          className="rounded-lg border border-border px-4"
        />
      ) : null}
      {query.data !== undefined && items.length > 0 ? (
        <div className="flex flex-col gap-3">
          <GithubTable mappings={items} onAction={openAction} />
          {query.isFetchNextPageError ? (
            <p role="alert" className="text-sm text-danger-text">
              More GitHub repositories could not be loaded. Try again.
            </p>
          ) : null}
          {query.hasNextPage ? (
            <div>
              <Button
                type="button"
                variant="outline"
                className={ACTION_BUTTON}
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage ? "Loading…" : "Load more repositories"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {dialog?.kind === "create" ? (
        <CreateMappingDialog
          returnFocusRef={returnFocusRef}
          fallbackFocusRef={headingRef}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === "reveal-secret" ? (
        <RevealSecretDialog
          mapping={dialog.mapping}
          returnFocusRef={returnFocusRef}
          fallbackFocusRef={headingRef}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === "revoke" ? (
        <RevokeMappingDialog
          mapping={dialog.mapping}
          returnFocusRef={returnFocusRef}
          fallbackFocusRef={headingRef}
          onClose={closeDialog}
        />
      ) : null}
    </section>
  );
}
