import type { ActivityTransport } from "@dotteam/shared/contracts/activity";
import { GitBranch, Globe, Plug, Terminal, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ACTIVITY_TRANSPORT_LABELS } from "./activity-logic";

const TRANSPORT_ICONS: Readonly<Record<ActivityTransport, LucideIcon>> = {
  web: Globe,
  cli: Terminal,
  mcp: Plug,
  github: GitBranch,
};

/** Neutral outline badge naming the event source with a functional Lucide icon plus text. */
export function TransportBadge({
  transport,
  className,
}: {
  transport: ActivityTransport;
  className?: string;
}) {
  const Icon = TRANSPORT_ICONS[transport];
  return (
    <Badge
      variant="outline"
      data-transport={transport}
      className={cn("gap-1.5 font-normal whitespace-nowrap text-foreground", className)}
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0 text-text-secondary" />
      {ACTIVITY_TRANSPORT_LABELS[transport]}
    </Badge>
  );
}
