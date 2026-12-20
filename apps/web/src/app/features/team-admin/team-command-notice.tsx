import type { OwnerTeamListItem } from "@dotteam/shared/contracts/teams";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** A dialog-level outcome that is not tied to one field. */
export interface TeamNotice {
  /** `conflict`: the team changed meanwhile; `refusal`: the API refused the change; `error`: it did not complete. */
  tone: "conflict" | "refusal" | "error";
  title: string;
  text: string;
}

const CONFLICT_TITLE = "This team changed";
const CONFLICT_LEAD = "Someone else changed this team while this dialog was open.";

/**
 * The `409 VERSION_CONFLICT` notice. With the reloaded team the dialog now
 * holds its latest version and `nextStep` says what saving again does;
 * without it the user closes the dialog to see the latest list.
 */
export function versionConflictNotice(latest: OwnerTeamListItem | null, nextStep: string): TeamNotice {
  return {
    tone: "conflict",
    title: CONFLICT_TITLE,
    text:
      latest === null
        ? `${CONFLICT_LEAD} Close this dialog to see the latest version, then try again.`
        : `${CONFLICT_LEAD} ${nextStep}`,
  };
}

export function errorNotice(text: string): TeamNotice {
  return { tone: "error", title: "Not saved", text };
}

export function TeamCommandNotice({ notice }: { notice: TeamNotice }) {
  const Icon = notice.tone === "conflict" ? TriangleAlert : CircleAlert;
  return (
    <Alert
      data-notice={notice.tone}
      variant={notice.tone === "conflict" ? "default" : "destructive"}
      className={notice.tone === "conflict" ? "[&>svg]:text-warning-text" : undefined}
    >
      <Icon aria-hidden="true" />
      <AlertTitle>{notice.title}</AlertTitle>
      <AlertDescription className={notice.tone === "conflict" ? "text-text-secondary" : undefined}>
        {notice.text}
      </AlertDescription>
    </Alert>
  );
}
