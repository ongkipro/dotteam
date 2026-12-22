import { WORKLOAD_BASIS, WORKLOAD_CAPACITY_LABEL } from "@dotteam/shared/contracts/coordination";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

// Workload basis (`ui.coordination-kit`, TASK-086, AC-15, `B03-L2-01`):
// workload counts are coordination signals over projects the reader can see,
// never hours, capacity or an employee performance measure. The copy is the
// shared contract's, which the Team Workspace response also carries.

export function WorkloadDisclaimer({ className }: { className?: string }) {
  return (
    <p
      data-slot="workload-disclaimer"
      className={cn("flex min-w-0 items-start gap-2 text-sm text-text-secondary", className)}
    >
      <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-text-muted" />
      <span className="min-w-0">
        <span className="font-medium text-foreground">{WORKLOAD_CAPACITY_LABEL}</span>. {WORKLOAD_BASIS}
      </span>
    </p>
  );
}
