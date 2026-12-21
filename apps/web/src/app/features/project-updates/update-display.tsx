import type { ProjectUpdate } from "@dotteam/shared/contracts/updates";
import { cn } from "@/lib/utils";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";

// Display pieces shared by the UI-04 feed, the `/app/updates` roll-up and the
// UI-01 "Latest updates" list (`ui.project-updates`). Narrative text is plain
// text: rendered as a text node with its line breaks kept, never as HTML or
// Markdown. Calendar days use `formatCalendarDate`, instants WIB.

/** "Jan 5, 2027 – Jan 11, 2027" (one day: "Jan 11, 2027"). */
export function updatePeriodText(update: Pick<ProjectUpdate, "periodStart" | "periodEnd">): string {
  return update.periodStart === update.periodEnd
    ? formatCalendarDate(update.periodEnd)
    : `${formatCalendarDate(update.periodStart)} – ${formatCalendarDate(update.periodEnd)}`;
}

/** Whether a posted update was amended after posting (`amendedAt` set, a second revision exists). */
export function isAmended(update: Pick<ProjectUpdate, "amendedAt">): boolean {
  return update.amendedAt !== null;
}

/** Plain text with its line breaks; long words wrap. */
export function PlainText({ text, className, slot }: { text: string; className?: string; slot?: string }) {
  return <p data-slot={slot} className={cn("break-words whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]", className)}>{text}</p>;
}

/** The visible "Amended" word with the WIB time of the latest amendment. */
export function AmendedLabel({ amendedAt }: { amendedAt: string }) {
  return (
    <span data-slot="update-amended" className="text-sm font-medium text-text-secondary">
      Amended{" "}
      <time dateTime={amendedAt} className="font-normal tabular-nums">
        {formatWibInstant(amendedAt)}
      </time>
    </span>
  );
}
