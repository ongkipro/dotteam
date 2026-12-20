import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { AUTH_PATHS, postAuth, type AuthOutcome } from "../session/auth-request";
import { APP_HOME_PATH, safeNextPath } from "../session/next-path";
import { AuthLayout } from "./auth-layout";
import { AuthOutcomeMessage, authPageStateOf } from "./auth-outcome";

/** One message for a wrong password, an unknown email and an inactive member. */
export const SIGN_IN_REJECTED_MESSAGE =
  "Sign-in failed. Check your email and password. If this keeps happening, contact the workspace owner.";

const signInSchema = z.object({
  email: z.string().trim().min(1, "Enter your email.").max(254, "Enter a valid email."),
  password: z.string().min(1, "Enter your password."),
});
type SignInValues = z.infer<typeof signInSchema>;

/**
 * `/sign-in`: email and password only. No sign-up, social login or self-service
 * reset exists; recovery is an owner-issued link (DEC-032). After success the
 * query cache is cleared and the browser goes to the validated `next` path.
 */
export function SignInPage({ next }: { next: string | undefined }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<AuthOutcome | null>(null);
  const form = useForm<SignInValues>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: "", password: "" },
  });
  const submitting = form.formState.isSubmitting;

  async function onSubmit(values: SignInValues) {
    setOutcome(null);
    const result = await postAuth(AUTH_PATHS.signIn, values);
    if (result !== "ok") {
      setOutcome(result);
      form.resetField("password");
      return;
    }
    // A previous person's data must never show under this session.
    queryClient.clear();
    // Re-checked here as well: only a same-origin `/app` path is ever followed.
    await navigate({ href: safeNextPath(next) ?? APP_HOME_PATH, replace: true });
  }

  return (
    <AuthLayout title="Sign in" state={authPageStateOf(submitting, outcome)}>
      <Form {...form}>
        <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-4">
          <AuthOutcomeMessage outcome={outcome} rejectedMessage={SIGN_IN_REJECTED_MESSAGE} />
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="username" inputMode="email" {...field} />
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
                  <Input type="password" autoComplete="current-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" disabled={submitting} className="h-11 w-full md:h-9">
            {submitting ? "Signing in…" : "Sign in"}
          </Button>
        </form>
      </Form>
      <p className="text-sm text-text-secondary">
        Forgot your password? Ask the workspace owner for a recovery link.
      </p>
    </AuthLayout>
  );
}
