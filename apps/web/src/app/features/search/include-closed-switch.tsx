import { useId } from "react";
import { cn } from "@/lib/utils";

// `Include closed` switch of the Search screen (`ui.search`, TASK-090,
// `B03-L2-12`). The shadcn kit has no switch primitive, so this is a native
// `button` with `role="switch"` and `aria-checked`; its state is also in
// words ("Off"/"On"), never shape or color alone. Default off.

export function IncludeClosedSwitch({
  checked,
  onCheckedChange,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const labelId = useId();
  return (
    <div className="flex min-h-11 items-center gap-2 md:min-h-9">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        data-slot="include-closed-switch"
        onClick={() => onCheckedChange(!checked)}
        className="inline-flex min-h-11 items-center gap-2 rounded-md px-1 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9"
      >
        <span
          aria-hidden="true"
          className={cn(
            "relative inline-flex h-5 w-9 shrink-0 items-center rounded-[10px] border transition-colors",
            checked ? "border-brand bg-brand" : "border-control-boundary bg-muted",
          )}
        >
          <span
            className={cn(
              "absolute size-3.5 rounded-[7px] bg-canvas shadow-xs transition-[left]",
              checked ? "left-[18px]" : "left-[2px] border border-control-boundary",
            )}
          />
        </span>
        <span id={labelId}>Include closed</span>
        <span aria-hidden="true" className="text-text-secondary">
          {checked ? "On" : "Off"}
        </span>
      </button>
    </div>
  );
}
