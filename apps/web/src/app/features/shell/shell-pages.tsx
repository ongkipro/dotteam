import { Link, useMatches } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import { DataState } from "@/components/data-state/data-state";
import { SignOutButton } from "../session/sign-out-button";
import { accountRoleLabel } from "./account-menu";
import { shellNavItemsFor } from "./nav-registry";
import { useShellNotFound } from "./shell-not-found";
import { useShellFeatures } from "./use-shell-features";
import { useShellMe } from "./use-shell-me";

// Pages the shell itself owns. Each renders the page's single `<main>`;
// `data-route-id` names the matched file route.

function useRouteId(): string | undefined {
  return useMatches({ select: (matches) => matches.at(-1)?.routeId });
}

/**
 * Any unknown `/app/*` path or a page the role may not use: a neutral state
 * inside the shell that names no record, under a header without a section title.
 */
export function ShellNotFound() {
  useShellNotFound();
  return (
    <main data-shell-state="not-found" className="bg-background px-4 md:px-6">
      <DataState state="not-available" title="This page is not available." />
    </main>
  );
}

/**
 * A declared route whose screen lands in a later task: a neutral line inside
 * the shell, under the section's header title. `data-route-id` names the
 * matched file route so the app-boot test proves the path mounts its own route.
 */
export function ShellNotAvailableYet() {
  return (
    <main data-route-id={useRouteId()} className="bg-background px-4 py-6 md:px-6">
      <p className="text-text-secondary">Not available yet</p>
    </main>
  );
}

/**
 * Mobile More (`/app/more`): the secondary destinations the role may use
 * (Updates, Calendar, Teams and Search for everyone, Messages while rooms are
 * on, Settings for owner, Director and CTO)
 * and the account with Sign out.
 */
export function MorePage() {
  const me = useShellMe();
  const items = shellNavItemsFor(me.membership.role, "more", useShellFeatures());
  const accountHeadingId = useId();
  return (
    <main data-route-id={useRouteId()} className="flex flex-col gap-6 bg-background p-4 md:p-6">
      <h1 className="sr-only">More</h1>
      {items.length > 0 ? (
        <nav aria-label="More destinations">
          <ul className="divide-y divide-border rounded-lg border border-border">
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <Link
                    to={item.to}
                    className="flex min-h-11 items-center gap-3 rounded-lg px-4 text-foreground outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Icon aria-hidden="true" className="size-5 text-text-secondary" />
                    <span className="flex-1">{item.label}</span>
                    <ChevronRight aria-hidden="true" className="size-4 text-text-secondary" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
      <section aria-labelledby={accountHeadingId} className="flex flex-col gap-3">
        <h2 id={accountHeadingId} className="text-sm font-semibold text-text-secondary">
          Account
        </h2>
        <div className="grid gap-0.5">
          <p className="font-medium text-foreground">{me.user.name}</p>
          <p className="break-all text-text-secondary">{me.user.email}</p>
          <p className="text-text-secondary">Role: {accountRoleLabel(me.membership.role)}</p>
        </div>
        <div>
          <SignOutButton />
        </div>
      </section>
    </main>
  );
}
