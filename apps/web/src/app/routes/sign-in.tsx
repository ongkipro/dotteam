import { createFileRoute } from "@tanstack/react-router";
import { SignInPage } from "../features/auth-pages/sign-in-page";
import { safeNextPath } from "../features/session/next-path";

export const Route = createFileRoute("/sign-in")({
  // `next` survives only as a same-origin `/app` path. TanStack Router merges
  // the raw search params under this result, so an unusable `next` must be
  // overwritten with `undefined`, not merely left out.
  validateSearch: (search: Record<string, unknown>): { next?: string } => ({
    next: safeNextPath(search.next) ?? undefined,
  }),
  component: SignInRoute,
});

function SignInRoute() {
  const { next } = Route.useSearch();
  return <SignInPage next={next} />;
}
