import type { PersonalAccessToken } from "@dotteam/shared/contracts/integrations";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { usePersonalAccessTokenList } from "../../api/integrations";
import { CreateTokenDialog } from "./create-token-dialog";
import { isForbiddenError, listLoadErrorDescription, sortTokensActiveFirst } from "./integration-logic";
import { RevokeTokenDialog } from "./revoke-token-dialog";
import { TokenTable } from "./token-table";

type OpenTokenDialog = { kind: "create" } | { kind: "revoke"; token: PersonalAccessToken };

const ACTION_BUTTON = "h-11 md:h-9";

/**
 * Owner-only Access tokens section (`ui.integrations`, TASK-130). Mounted only
 * when `role === "owner"` so non-owners never render or fetch tokens.
 */
export function TokensSection({ onForbidden }: { onForbidden: () => void }) {
  const query = usePersonalAccessTokenList({ enabled: true });
  const [dialog, setDialog] = useState<OpenTokenDialog | null>(null);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const forbidden = query.isError && isForbiddenError(query.error);
  useEffect(() => {
    if (forbidden) onForbidden();
  }, [forbidden, onForbidden]);

  const openRevoke = useCallback((token: PersonalAccessToken, trigger: HTMLElement) => {
    returnFocusRef.current = trigger;
    setDialog({ kind: "revoke", token });
  }, []);

  function openCreate() {
    returnFocusRef.current = createButtonRef.current;
    setDialog({ kind: "create" });
  }

  const closeDialog = () => setDialog(null);
  const items = sortTokensActiveFirst(query.data?.pages.flatMap((page) => page.items) ?? []);
  const staleListError = query.data !== undefined && query.isError && !query.isFetchNextPageError;

  if (forbidden) return null;

  return (
    <section aria-labelledby={headingId} data-slot="tokens-section" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-0.5">
          <h2
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            className="rounded-sm text-lg font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Access tokens
          </h2>
          <p className="text-sm text-text-secondary">
            Let a member&apos;s command-line tool or AI assistant connect to dotteam. Each token is shown only once.
          </p>
        </div>
        <Button ref={createButtonRef} type="button" className={ACTION_BUTTON} onClick={openCreate}>
          <Plus aria-hidden="true" />
          Create token
        </Button>
      </div>

      {query.isPending ? (
        <DataState
          state="loading"
          label="Loading access tokens…"
          rows={3}
          className="[&_[data-slot=skeleton]]:animate-none"
        />
      ) : null}
      {query.isError && query.data === undefined ? (
        <DataState
          state="error"
          title="Access tokens could not be loaded."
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
          title="No access tokens yet"
          description="Create a token so a member's command-line tool or AI assistant can connect to dotteam."
          className="rounded-lg border border-border px-4"
        />
      ) : null}
      {query.data !== undefined && items.length > 0 ? (
        <div className="flex flex-col gap-3">
          <TokenTable tokens={items} onRevoke={openRevoke} />
          {query.isFetchNextPageError ? (
            <p role="alert" className="text-sm text-danger-text">
              More access tokens could not be loaded. Try again.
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
                {query.isFetchingNextPage ? "Loading…" : "Load more tokens"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {dialog?.kind === "create" ? (
        <CreateTokenDialog
          returnFocusRef={returnFocusRef}
          fallbackFocusRef={headingRef}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === "revoke" ? (
        <RevokeTokenDialog
          token={dialog.token}
          returnFocusRef={returnFocusRef}
          fallbackFocusRef={headingRef}
          onClose={closeDialog}
        />
      ) : null}
    </section>
  );
}
