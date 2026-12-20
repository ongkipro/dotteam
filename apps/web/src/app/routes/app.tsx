import {
  createFileRoute,
  Outlet,
  useRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { DataState } from "@/components/data-state/data-state";
import { AccessRemoved } from "../features/session/access-removed";
import { AccessRemovedError, requireSession } from "../features/session/session-query";
import { AppShell } from "../features/shell/app-shell";
import { ShellNotFound } from "../features/shell/shell-pages";
import { useShellMe } from "../features/shell/use-shell-me";

/**
 * `/app` layout: the session boundary (TASK-037). Every private route renders
 * only after `/api/v1/me` confirms an active member; `401` goes to
 * `/sign-in?next=`, `403` to the neutral access-removed screen. An unknown
 * `/app/*` path passes the same boundary, then shows a neutral not-found
 * state inside the shell (TASK-038).
 */
export const Route = createFileRoute("/app")({
  beforeLoad: ({ context, location }) => requireSession(context.queryClient, location.href),
  component: AppLayout,
  errorComponent: AppBoundaryError,
  notFoundComponent: ShellNotFound,
});

/** The responsive shell (TASK-038) around every private page. */
function AppLayout() {
  const me = useShellMe();
  return (
    <AppShell me={me}>
      <Outlet />
    </AppShell>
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
