import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Non-data states of a list, panel or screen (`docs/spec/03` "Data state"):
 * a neutral skeleton while loading (no fabricated values), an empty state with
 * an optional create or reset-filter action, an error with a user-initiated
 * retry (never automatic), and an honest "not available" line.
 */
export type DataStateProps = { className?: string } & (
  | { state: "loading"; label?: string; rows?: number }
  | { state: "empty"; title: string; description?: string; action?: ReactNode }
  | {
      state: "error";
      title?: string;
      description?: string;
      onRetry: () => void;
      retrying?: boolean;
    }
  | { state: "not-available"; title?: string; description?: string }
);

const DEFAULT_LOADING_ROWS = 3;

/** Retry is a 44 x 44 px touch target below 768 px; the contract's 36 px button from `md`. */
const RETRY_BUTTON_CLASS = "h-11 min-w-11 md:h-9";

export function DataState(props: DataStateProps) {
  const className = cn("flex w-full flex-col items-start gap-2 py-6", props.className);

  switch (props.state) {
    case "loading":
      // The live region is a non-busy child: `aria-busy` on the region itself
      // would hold back its announcement until the busy state ends.
      return (
        <div data-slot="data-state" data-status="loading" aria-busy="true" className={className}>
          <span role="status" aria-live="polite" className="sr-only">
            {props.label ?? "Loading…"}
          </span>
          {Array.from({ length: props.rows ?? DEFAULT_LOADING_ROWS }, (_, index) => (
            <Skeleton key={index} aria-hidden="true" className="h-5 w-full" />
          ))}
        </div>
      );
    case "empty":
      return (
        <div data-slot="data-state" data-status="empty" className={className}>
          <p className="font-medium text-foreground">{props.title}</p>
          {props.description ? (
            <p className="text-text-secondary">{props.description}</p>
          ) : null}
          {props.action ? <div className="pt-2">{props.action}</div> : null}
        </div>
      );
    case "error":
      return (
        <div data-slot="data-state" data-status="error" role="alert" className={className}>
          <p className="font-medium text-foreground">
            {props.title ?? "This could not be loaded."}
          </p>
          <p className="text-text-secondary">
            {props.description ?? "Check your connection, then try again."}
          </p>
          <div className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={props.onRetry}
              disabled={props.retrying}
              className={RETRY_BUTTON_CLASS}
            >
              {props.retrying ? "Retrying…" : "Retry"}
            </Button>
          </div>
        </div>
      );
    case "not-available":
      return (
        <div data-slot="data-state" data-status="not-available" className={className}>
          <p className="text-text-secondary">{props.title ?? "Not available yet"}</p>
          {props.description ? (
            <p className="text-text-secondary">{props.description}</p>
          ) : null}
        </div>
      );
  }
}
