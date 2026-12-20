import { AuthLayout } from "../auth-pages/auth-layout";
import { SignOutButton } from "./sign-out-button";

/**
 * Neutral screen for a signed-in browser whose membership is no longer active
 * (`403` from `/api/v1/me`). It names no workspace record, says nothing about
 * why, and offers sign-out, which ends the session cookie.
 */
export function AccessRemoved() {
  return (
    <AuthLayout title="Access removed" state="access-removed">
      <p className="text-text-secondary">
        You no longer have access to this workspace. If you think this is a mistake, contact
        the workspace owner.
      </p>
      <SignOutButton />
    </AuthLayout>
  );
}
