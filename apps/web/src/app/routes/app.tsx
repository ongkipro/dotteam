import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Outlet,
  useRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { DataState } from "@/components/data-state/data-state";
import { AccessRemoved } from "../features/session/access-removed";
import {
  AccessRemovedError,
  meQueryOptions,
  requireSession,
} from "../features/session/session-query";
import { SignOutButton } from "../features/session/sign-out-button";

/**
 * `/app` layout: the session boundary (TASK-037). Every private route renders
 * only after `/api/v1/me` confirms an active member; `401` goes to
 * `/sign-in?next=`, `403` to the neutral access-removed screen.
 */
export const Route = createFileRoute("/app")({
  beforeLoad: ({ context, location }) => requireSession(context.queryClient, location.href),
  component: AppLayout,
  errorComponent: AppBoundaryError,
});

/**
 * Minimal signed-in bar (64 px, the `volum-default` header height) until the
 * shell (TASK-038) replaces it and moves sign-out into its user menu.
 */
function AppLayout() {
  const { data: me } = useQuery(meQueryOptions);
  return (
    <>
      <header className="flex h-16 items-center justify-end gap-3 border-b border-border bg-background px-4">
        {me ? (
          <p className="min-w-0 truncate text-sm text-text-secondary">
            Signed in as <span className="font-medium text-foreground">{me.user.name}</span>
          </p>
        ) : null}
        <SignOutButton />
      </header>
      <Outlet />
    </>
  );
}

function AppBoundaryError({ error }: ErrorComponentProps) {
  const router = useRouter();
  if (error instanceof AccessRemovedError) {
    return <AccessRemoved />;
  }
  return (
    <main className="min-h-dvh bg-background p-6">
      <DataState
        state="error"
        title="The workspace could not be loaded."
        onRetry={() => void router.invalidate()}
      />
    </main>
  );
}
