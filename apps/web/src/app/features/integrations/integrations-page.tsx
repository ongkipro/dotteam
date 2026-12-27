import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { sessionQueryKeys } from "../session/session-query";
import { GithubSection } from "./github-section";
import { TokensSection } from "./token-section";

/** Shown when the API refuses the page (`403`): neutral wording, no data. */
const NOT_AVAILABLE_TITLE = "This page is not available.";

export type IntegrationsRole = "owner" | "director" | "cto";

/**
 * Integrations settings page (`ui.integrations`, TASK-130): owner sees Access
 * tokens and GitHub repositories; Director and CTO see scoped GitHub
 * repositories only (Access tokens is neither mounted nor fetched).
 */
export function IntegrationsPage({ role }: { role: IntegrationsRole }) {
  const queryClient = useQueryClient();
  const [forbidden, setForbidden] = useState(false);

  const handleForbidden = useCallback(() => {
    setForbidden(true);
  }, []);

  useEffect(() => {
    if (forbidden) {
      void queryClient.invalidateQueries({ queryKey: sessionQueryKeys.me });
    }
  }, [forbidden, queryClient]);

  if (forbidden) {
    return <DataState state="not-available" title={NOT_AVAILABLE_TITLE} />;
  }

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-xl font-semibold text-foreground md:text-2xl">Integrations</h1>
      {role === "owner" ? <TokensSection onForbidden={handleForbidden} /> : null}
      <div className={role === "owner" ? "border-t border-border pt-6" : undefined}>
        <GithubSection onForbidden={handleForbidden} />
      </div>
    </div>
  );
}
