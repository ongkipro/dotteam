import { Alert, AlertDescription } from "@/components/ui/alert";
import type { AuthOutcome } from "../session/auth-request";
import type { AuthPageState } from "./auth-layout";

export const RATE_LIMITED_MESSAGE = "Too many attempts. Wait a minute, then try again.";
export const UNAVAILABLE_MESSAGE = "The service is temporarily unavailable. Try again shortly.";

/** Page state for a form that is submitting or holds the last submit outcome. */
export function authPageStateOf(submitting: boolean, outcome: AuthOutcome | null): AuthPageState {
  if (submitting) return "submitting";
  switch (outcome) {
    case null:
      return "idle";
    case "ok":
      return "success";
    case "rejected":
      return "error";
    case "rate-limited":
      return "rate-limited";
    case "unavailable":
      return "unavailable";
  }
}

/**
 * The one message for a failed submit. A rejection always shows the page's
 * single neutral text, whatever the server's reason was, so the copy never
 * tells a wrong password from an unknown, suspended or removed account.
 */
export function AuthOutcomeMessage({
  outcome,
  rejectedMessage,
}: {
  outcome: AuthOutcome | null;
  rejectedMessage: string;
}) {
  if (outcome === null || outcome === "ok") {
    return null;
  }
  const message =
    outcome === "rejected"
      ? rejectedMessage
      : outcome === "rate-limited"
        ? RATE_LIMITED_MESSAGE
        : UNAVAILABLE_MESSAGE;
  // Inline in the card (no nested bordered box).
  return (
    <Alert
      variant={outcome === "rejected" ? "destructive" : "default"}
      data-outcome={outcome}
      className="border-0 p-0"
    >
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
