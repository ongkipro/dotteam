// First import: configures zod before any module builds a schema (CSP, see the module).
import "./pwa/zod-jitless";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerServiceWorker } from "./pwa/register-service-worker";
import { queryClient } from "./query-client";
import { routeTree } from "./routeTree.gen";
import { parseSearch } from "./search-params";
import "./styles/index.css";

const router = createRouter({
  routeTree,
  parseSearch,
  context: { queryClient },
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);

// Development keeps no service worker: Vite serves unhashed modules there.
if (import.meta.env.PROD) {
  registerServiceWorker();
}
