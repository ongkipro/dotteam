import { useMatches } from "@tanstack/react-router";

/**
 * Neutral placeholder for a declared Batch 01 route whose screen has not
 * landed yet. `data-route-id` names the matched file route so the app-boot
 * e2e test can prove each path mounts its own route.
 */
export function NotAvailableYet() {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  return (
    <main data-route-id={routeId} className="min-h-dvh bg-background p-6">
      <p className="text-text-secondary">Not available yet</p>
    </main>
  );
}
