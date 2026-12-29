import type { ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import { useMatches } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { useModules } from "../../api/modules";
import { SHELL_CONTENT_ID } from "./app-shell";
import { shellModuleItem } from "./nav-registry";
import { ShellNotFound } from "./shell-pages";
import { useShellMe } from "./use-shell-me";

/**
 * The gate around every page of an optional module (TASK-202, `KP-R8`), in this
 * order: the modules load, or could not be read; the module is off, which is the
 * neutral not-found for everybody; the role may not open it. `children` mount
 * only after that, so a page needs no check of its own and asks the API for
 * nothing before. A route of a module has no loader for the same reason: a link
 * preload would run it.
 */
export function ModulePage({ module, children }: { module: ModuleRegistryId; children: ReactNode }) {
  const reading = useModules();
  const role = useShellMe().membership.role;
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const mainRef = useRef<HTMLElement>(null);
  const retriedRef = useRef(false);
  const settled = reading.state === "known" || (reading.state === "failed" && !reading.retrying);

  // Retry is disabled while it runs and gone after an answer, so it loses the focus.
  useEffect(() => {
    if (!settled || !retriedRef.current) return;
    retriedRef.current = false;
    if (document.activeElement !== document.body) return;
    const target = mainRef.current?.querySelector("button") ?? document.getElementById(SHELL_CONTENT_ID);
    target?.focus({ preventScroll: true });
  }, [settled]);

  const { label, roles } = shellModuleItem(module);
  if (reading.state === "known") {
    if (!reading.enabled.has(module)) return <ShellNotFound />;
    if (roles.includes(role)) return children;
  }
  return (
    <main
      ref={mainRef}
      data-route-id={routeId}
      data-module-state={reading.state === "known" ? "no-access" : reading.state}
      className="bg-background p-4 md:p-6"
    >
      <h1 className="sr-only">{label}</h1>
      {reading.state === "loading" ? (
        <DataState
          state="loading"
          label={`Loading ${label}…`}
          rows={4}
          className="py-0 [&_[data-slot=skeleton]]:animate-none"
        />
      ) : reading.state === "failed" ? (
        <DataState
          state="error"
          title={`${label} could not be loaded.`}
          onRetry={() => {
            retriedRef.current = true;
            reading.retry();
          }}
          retrying={reading.retrying}
          className="py-0"
        />
      ) : (
        <DataState
          state="not-available"
          title={`You do not have access to ${label.toLowerCase()}.`}
          className="py-0"
        />
      )}
    </main>
  );
}
