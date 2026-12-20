import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { AUTH_PATHS, postAuth, type AuthOutcome } from "../session/auth-request";
import { SIGN_IN_PATH } from "../session/next-path";
import { AuthLayout } from "./auth-layout";
import { AuthOutcomeMessage, authPageStateOf } from "./auth-outcome";
import { useFragmentToken } from "./fragment-token";
import { newPasswordSchema, PASSWORD_HINT } from "./password-policy";

/** One message for a missing, unknown, expired or already used recovery link. */
export const RECOVERY_INVALID_MESSAGE =
  "This recovery link is not valid. Ask the workspace owner for a new one.";

const resetSchema = z
  .object({ newPassword: newPasswordSchema, confirmPassword: z.string() })
  .refine((values) => values.confirmPassword === values.newPassword, {
    path: ["confirmPassword"],
    message: "The passwords do not match.",
  });
type ResetValues = z.infer<typeof resetSchema>;

/**
 * `/reset-password#token=…`: redeems an owner-issued recovery link (DEC-032)
 * through Better Auth's `/api/auth/reset-password`. Every session of the
 * account ends on success (`revokeSessionsOnPasswordReset`), so the person
 * signs in again with the new password.
 */
export function ResetPasswordPage() {
  const token = useFragmentToken();
  const [outcome, setOutcome] = useState<AuthOutcome | null>(token === null ? "rejected" : null);
  const form = useForm<ResetValues>({
    resolver: zodResolver(resetSchema),
    defaultValues: { newPassword: "", confirmPassword: "" },
  });
  const submitting = form.formState.isSubmitting;
  const state = authPageStateOf(submitting, outcome);

  async function onSubmit(values: ResetValues) {
    if (token === null) return;
    setOutcome(null);
    setOutcome(
      await postAuth(AUTH_PATHS.resetPassword, { token, newPassword: values.newPassword }),
    );
    form.reset();
  }

  if (outcome === "ok") {
    return (
      <AuthLayout title="Password changed" state={state}>
        <p className="text-text-secondary">Sign in with your new password.</p>
        <Button asChild className="h-11 w-full md:h-9">
          <Link to={SIGN_IN_PATH}>Continue to sign in</Link>
        </Button>
      </AuthLayout>
    );
  }
  if (outcome === "rejected") {
    return (
      <AuthLayout title="Recovery link not valid" state={state}>
        <p role="alert" className="text-text-secondary">
          {RECOVERY_INVALID_MESSAGE}
        </p>
        {/* No dead end: the person can still reach sign-in from here. */}
        <Button asChild variant="outline" className="h-11 w-full md:h-9">
          <Link to={SIGN_IN_PATH}>Back to sign in</Link>
        </Button>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Choose a new password" state={state}>
      <Form {...form}>
        <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-4">
          <AuthOutcomeMessage outcome={outcome} rejectedMessage={RECOVERY_INVALID_MESSAGE} />
          <FormField
            control={form.control}
            name="newPassword"
            render={({ field }) => (
              <FormItem>
                <FormLabel>New password</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="new-password" {...field} />
                </FormControl>
                <FormDescription>{PASSWORD_HINT}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="confirmPassword"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Confirm new password</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="new-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" disabled={submitting} className="h-11 w-full md:h-9">
            {submitting ? "Saving…" : "Save new password"}
          </Button>
        </form>
      </Form>
    </AuthLayout>
  );
}
