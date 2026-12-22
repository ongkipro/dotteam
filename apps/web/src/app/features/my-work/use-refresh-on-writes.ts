import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { myWorkQueryKeys } from "../../api/inbox";
import { checkinQueryKeys } from "../../api/updates";

// While My Work is open, every confirmed write made on it (a Start, or any
// command inside `TaskDetailSheet`: status, edit, assignment, evidence,
// blockers, comments) refreshes My Work and today's check-in auto list, which
// both derive from task state. The task hooks refresh only task queries, so
// My Work listens on the mutation cache instead of changing them. A check-in
// submit is a write too; its extra My Work read is cheap and keeps the rule
// "any confirmed write" free of a per-hook list.

export function useRefreshOnWrites(): void {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") return;
        void queryClient.invalidateQueries({ queryKey: myWorkQueryKeys.all });
        void queryClient.invalidateQueries({ queryKey: checkinQueryKeys.today() });
      }),
    [queryClient],
  );
}
