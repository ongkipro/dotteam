import { useMatches } from "@tanstack/react-router";
import { useId, type ReactNode } from "react";

/** Visible states of an auth page (TASK-037 Visual Contract), exposed as `data-auth-state`. */
export type AuthPageState =
  | "idle"
  | "submitting"
  | "error"
  | "rate-limited"
  | "unavailable"
  | "success"
  | "access-removed";

export interface AuthLayoutProps {
  title: string;
  state: AuthPageState;
  children: ReactNode;
}

/**
 * Shell of the public auth pages and the access-removed screen: white page,
 * `dotteam.` wordmark and one card at most 400 px wide. No sign-up or social
 * entry point exists anywhere in it. `data-route-id` names the matched file
 * route (as `NotAvailableYet` does) so the route tests can tell pages apart.
 */
export function AuthLayout({ title, state, children }: AuthLayoutProps) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const titleId = useId();
  return (
    <main
      data-route-id={routeId}
      data-auth-state={state}
      className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-4 py-10"
    >
      <img src="/brand/dotteam-wordmark.svg" alt="dotteam." width={132} height={30} />
      <section
        aria-labelledby={titleId}
        className="flex w-full max-w-[400px] flex-col gap-5 rounded-lg border border-border bg-card p-6"
      >
        <h1 id={titleId} className="text-xl font-semibold text-foreground">
          {title}
        </h1>
        {children}
      </section>
    </main>
  );
}
