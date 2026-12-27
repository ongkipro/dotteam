import { zodResolver } from "@hookform/resolvers/zod";
import { formatRoleLabel } from "../../lib/format";
import { INVITABLE_ROLES } from "@dotteam/shared/contracts/members";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { createInvitation, identityRefusal } from "./identity-request";
import { formatWibInstant } from "../../lib/format";
import { useMemberCommandFollowUp } from "./member-admin-queries";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  errorNotice,
  MemberCommandNotice,
  MemberDialog,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  type MemberNotice,
} from "./member-dialog";
import { OneTimeLink } from "./one-time-link";

/** Same plausibility rule as the Worker's `normalizeAuthEmail` (TASK-007). */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX_LENGTH = 254;

const inviteFormSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, "Enter an email address.")
    .max(EMAIL_MAX_LENGTH, "Enter a valid email address.")
    .regex(EMAIL_PATTERN, "Enter a valid email address."),
  role: z.enum(INVITABLE_ROLES, "Choose Director, CTO or Staff."),
});
type InviteValues = z.infer<typeof inviteFormSchema>;

/** The created invitation as this dialog shows it, once. */
interface IssuedInvitation {
  email: string;
  acceptUrl: string;
  expiresAt: string;
}

export interface InviteDialogProps {
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Invites a person by email with a role below `owner` (TASK-008
 * `POST /api/auth/invitation/create`). The accept URL is held only in this
 * component's state, shown once with a copy button, and dropped when the
 * dialog closes (the page unmounts it). `400`, `403`, `409` and `429` stay
 * inline.
 */
export function InviteDialog({ returnFocusRef, onClose }: InviteDialogProps) {
  const queryClient = useQueryClient();
  const followUp = useMemberCommandFollowUp();
  const [issued, setIssued] = useState<IssuedInvitation | null>(null);
  const [notice, setNotice] = useState<MemberNotice | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const form = useForm<InviteValues>({
    resolver: zodResolver(inviteFormSchema),
    defaultValues: { email: "", role: "staff" },
  });
  const submitting = form.formState.isSubmitting;

  // The form unmounts when the link appears; focus moves to its Copy button.
  useEffect(() => {
    if (issued !== null) copyButtonRef.current?.focus();
  }, [issued]);

  async function onSubmit(values: InviteValues) {
    setNotice(null);
    const result = await createInvitation(queryClient, { email: values.email, role: values.role });
    if (result.ok) {
      setIssued({
        email: result.data.invitation.email,
        acceptUrl: result.data.acceptUrl,
        expiresAt: result.data.invitation.expiresAt,
      });
      await followUp.invitationsChanged();
      return;
    }
    await followUp.refusedWithStatus(result.failure.status);
    const refusal = identityRefusal(result.failure);
    if (refusal.kind === "field") {
      form.setError(refusal.field, { message: refusal.message }, { shouldFocus: true });
    } else {
      setNotice(errorNotice(refusal.message));
    }
  }

  if (issued !== null) {
    return (
      <MemberDialog
        title="Invitation link"
        description={
          <>
            Send this link to <strong className="font-semibold text-foreground">{issued.email}</strong> yourself.
            DotTeam sends no email.
          </>
        }
        returnFocusRef={returnFocusRef}
        onClose={onClose}
      >
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <OneTimeLink
              label="Invitation link"
              url={issued.acceptUrl}
              copyButtonRef={copyButtonRef}
              note={`Shown only once: it disappears when you close this dialog. It works once and expires ${formatWibInstant(issued.expiresAt)}.`}
            />
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" className={DIALOG_BUTTON}>
                  Done
                </Button>
              </DialogClose>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </div>
      </MemberDialog>
    );
  }

  return (
    <MemberDialog
      title="Invite member"
      description="The invited person chooses their name and password through a one-time link that expires after 7 days."
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      <Form {...form}>
        <form noValidate onSubmit={form.handleSubmit(onSubmit)} className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email</FormLabel>
                  <FormControl>
                    <Input type="email" inputMode="email" autoComplete="off" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Role</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger ref={field.ref} onBlur={field.onBlur} className="w-full">
                        <SelectValue placeholder="Choose a role" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {INVITABLE_ROLES.map((role) => (
                        <SelectItem key={role} value={role}>
                          {formatRoleLabel(role)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            {notice ? <MemberCommandNotice notice={notice} /> : null}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={submitting} className={DIALOG_BUTTON}>
                {submitting ? "Creating link…" : "Create invitation link"}
              </Button>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </form>
      </Form>
    </MemberDialog>
  );
}
