const BETTER_AUTH_SECRET_MIN_LENGTH = 32;
/** The `BETTER_AUTH_SECRET` value shipped in `apps/web/.dev.vars.example`. */
const BETTER_AUTH_SECRET_EXAMPLE_PLACEHOLDER =
  "replace-with-local-random-secret-of-32-plus-characters";

/**
 * Returns the trimmed `BETTER_AUTH_SECRET`; throws (fail closed) when it is
 * missing, shorter than 32 characters after trimming, or still the
 * `.dev.vars.example` placeholder. Shared by Better Auth (`create-auth.ts`)
 * and the cursor key (`src/lib/api/cursor.ts`) so both apply one rule set.
 */
export function requireSecret(secret: string | undefined): string {
  const trimmed = secret?.trim() ?? "";
  if (trimmed.length < BETTER_AUTH_SECRET_MIN_LENGTH) {
    throw new Error(
      `BETTER_AUTH_SECRET must be at least ${BETTER_AUTH_SECRET_MIN_LENGTH} characters`,
    );
  }
  if (trimmed === BETTER_AUTH_SECRET_EXAMPLE_PLACEHOLDER) {
    throw new Error("BETTER_AUTH_SECRET still holds the .dev.vars.example placeholder");
  }
  return trimmed;
}
