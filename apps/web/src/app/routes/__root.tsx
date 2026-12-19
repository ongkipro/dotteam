import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { DataState } from "@/components/data-state/data-state";
import { Toaster } from "@/components/ui/sonner";

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  notFoundComponent: NotFound,
});

function RootLayout() {
  return (
    <>
      <Outlet />
      <Toaster />
    </>
  );
}

/** Any URL outside the declared routes: a neutral, honest state, no app chrome. */
function NotFound() {
  return (
    <main className="min-h-dvh bg-background p-6">
      <DataState state="not-available" title="This page is not available." />
    </main>
  );
}
