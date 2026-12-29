import { Link, useMatches } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useModules } from "../../api/modules";
import { SignOutButton } from "../session/sign-out-button";
import { accountRoleLabel } from "./account-menu";
import { shellNavSectionsFor, type ShellNavSection } from "./nav-registry";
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

/** One section of More: a list of 44 px rows under its label; skeleton rows hold its place while the modules load. */
function MoreSection({ section }: { section: ShellNavSection }) {
  const labelId = useId();
  if (section.pending > 0) {
    return (
      <div data-slot="shell-nav-pending" aria-hidden="true" className="flex flex-col gap-2">
        <Skeleton className="h-5 w-24 animate-none bg-border" />
        <div className="divide-y divide-border rounded-lg border border-border">
          {Array.from({ length: section.pending }, (_, index) => (
            <div key={index}>
              <div className="flex h-11 items-center px-4">
                <Skeleton className="h-4 w-32 animate-none bg-border" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {section.label === null ? null : (
        <h2 id={labelId} className="text-sm leading-5 font-semibold text-text-secondary">
          {section.label}
        </h2>
      )}
      <ul
        aria-labelledby={section.label === null ? undefined : labelId}
        className="divide-y divide-border rounded-lg border border-border"
      >
        {section.items.map((item) => {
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
    </div>
  );
}

/**
 * Mobile More (`/app/more`): the secondary destinations the role may use
 * (Updates, Calendar, Teams and Search for everyone, Messages while rooms are
 * on, the modules that are on under Operations and Resources, Settings for
 * owner, Director and CTO) and the account with Sign out.
 */
export function MorePage() {
  const me = useShellMe();
  const sections = shellNavSectionsFor(
    me.membership.role,
    "more",
    useShellFeatures(),
    useModules().state === "loading",
  );
  const accountHeadingId = useId();
  return (
    <main data-route-id={useRouteId()} className="flex flex-col gap-6 bg-background p-4 md:p-6">
      <h1 className="sr-only">More</h1>
      {sections.length > 0 ? (
        <nav aria-label="More destinations" className="flex flex-col gap-4">
          {sections.map((section) => (
            <MoreSection key={section.id} section={section} />
          ))}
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
