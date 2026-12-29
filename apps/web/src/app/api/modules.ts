import { moduleRegistryResponseSchema, type ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "./client";

// Module registry read (`ui.navigation`, TASK-202, DEC-018): which optional
// modules are on. The shell and every page of a module share this one query.

/** Invalidate it when a page learns from a `404` that its module may be off. */
export const MODULES_QUERY_KEY = ["modules"] as const;

const MODULES_STALE_MS = 60_000;

export type ModulesReading =
  | { state: "loading" }
  | { state: "failed"; retry: () => void; retrying: boolean }
  | { state: "known"; enabled: ReadonlySet<ModuleRegistryId> };

/**
 * `failed` starts once the first read and its retries are over, and lasts until
 * an answer arrives, also while `retry` runs. A later failed refresh keeps the
 * last answer: it must not close a page that somebody is typing in.
 */
export function useModules(): ModulesReading {
  const { data, errorUpdateCount, isFetching, refetch } = useQuery({
    queryKey: MODULES_QUERY_KEY,
    queryFn: ({ signal }) => apiRequest("/api/v1/modules", { schema: moduleRegistryResponseSchema, signal }),
    staleTime: MODULES_STALE_MS,
  });
  if (data !== undefined) return { state: "known", enabled: new Set(data.enabled) };
  if (errorUpdateCount === 0) return { state: "loading" };
  return { state: "failed", retry: () => void refetch(), retrying: isFetching };
}
