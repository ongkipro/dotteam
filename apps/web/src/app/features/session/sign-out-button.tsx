import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AUTH_PATHS, postAuth } from "./auth-request";
import { SIGN_IN_PATH } from "./next-path";

const SIGN_OUT_FAILED_MESSAGE = "Sign-out did not complete. Try again.";

/**
 * Ends the session through `/api/auth/sign-out`, then leaves the private view
 * and clears the query cache, so no `/api/v1/me` or other private data is
 * left for the next person at this browser. A `4xx` means the session is
 * already gone and is treated as signed out; a network or server failure
 * keeps the user here with a retry message.
 */
export function SignOutButton() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);

  async function signOut() {
    setPending(true);
    const outcome = await postAuth(AUTH_PATHS.signOut, {});
    if (outcome === "unavailable" || outcome === "rate-limited") {
      setPending(false);
      toast.error(SIGN_OUT_FAILED_MESSAGE);
      return;
    }
    // Leave first, then clear: a still-mounted private view would refetch
    // into the emptied cache. A pushed entry keeps Back pointing at `/app`,
    // which then asks the Worker again and returns to `/sign-in`.
    await navigate({ to: SIGN_IN_PATH });
    queryClient.clear();
  }

  return (
    <Button
      type="button"
      variant="outline"
      onClick={signOut}
      disabled={pending}
      className="h-11 md:h-9"
    >
      {pending ? "Signing out…" : "Sign out"}
    </Button>
  );
}
