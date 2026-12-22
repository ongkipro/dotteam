import { cn } from "@/lib/utils";

// Decorative status dot of the coordination kit (`ui.coordination-kit`,
// TASK-086). Always paired with visible status text, so color is never the
// only signal; `unknown` is a hollow ring rather than a color.

export type StatusDotTone = "success" | "warning" | "danger" | "info" | "neutral" | "unknown";

const DOT_TONES: Readonly<Record<StatusDotTone, string>> = {
  success: "bg-success-text",
  warning: "bg-warning-text",
  danger: "bg-danger-text",
  info: "bg-info-text",
  neutral: "bg-text-muted",
  unknown: "border border-control-boundary bg-canvas",
};

export function StatusDot({ tone, className }: { tone: StatusDotTone; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-slot="status-dot"
      data-tone={tone}
      className={cn("size-2 shrink-0 rounded-full", DOT_TONES[tone], className)}
    />
  );
}
