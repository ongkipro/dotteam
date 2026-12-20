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
import { displayNameSchema, newPasswordSchema, PASSWORD_HINT } from "./password-policy";

/** One message for a missing, unknown, expired, revoked or already used invitation. */
export const INVITATION_INVALID_MESSAGE =
  "This invitation link is not valid. Ask the workspace owner for a new one.";

const acceptSchema = z.object({ name: displayNameSchema, password: newPasswordSchema });
type AcceptValues = z.infer<typeof acceptSchema>;

/**
 * `/invite#token=…`: the invited person chooses a display name and password.
 * Email, role and inviter come only from the stored invitation on the
 * Worker; the page sends nothing else. A rejected token ends in the single
 * invalid-link state; it is never retried with the same token.
 */
export function InvitePage() {
  const token = useFragmentToken();
  const [outcome, setOutcome] = useState<AuthOutcome | null>(token === null ? "rejected" : null);
  const form = useForm<AcceptValues>({
    resolver: zodResolver(acceptSchema),
    defaultValues: { name: "", password: "" },
  });
  const submitting = form.formState.isSubmitting;
  const state = authPageStateOf(submitting, outcome);

  async function onSubmit(values: AcceptValues) {
    if (token === null) return;
    setOutcome(null);
    setOutcome(await postAuth(AUTH_PATHS.acceptInvitation, { token, ...values }));
    form.resetField("password");
  }

  if (outcome === "ok") {
    return (
      <AuthLayout title="Your account is ready" state={state}>
        <p className="text-text-secondary">Sign in with your email and the password you chose.</p>
        <Button asChild className="h-11 w-full md:h-9">
          <Link to={SIGN_IN_PATH}>Continue to sign in</Link>
        </Button>
      </AuthLayout>
    );
  }
  if (outcome === "rejected") {
    return (
      <AuthLayout title="Invitation not valid" state={state}>
        <p role="alert" className="text-text-secondary">
          {INVITATION_INVALID_MESSAGE}
        </p>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Join the workspace" state={state}>
      <Form {...form}>
        <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-4">
          <AuthOutcomeMessage outcome={outcome} rejectedMessage={INVITATION_INVALID_MESSAGE} />
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input autoComplete="name" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Password</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="new-password" {...field} />
                </FormControl>
                <FormDescription>{PASSWORD_HINT}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" disabled={submitting} className="h-11 w-full md:h-9">
            {submitting ? "Creating account…" : "Create account"}
          </Button>
        </form>
      </Form>
    </AuthLayout>
  );
}
