import { zodResolver } from "@hookform/resolvers/zod";
import { createTeamRequestSchema, type OwnerTeamListItem } from "@dotteam/shared/contracts/teams";
import { useState, type RefObject } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useCreateTeam, useRenameTeam } from "../../api/teams";
import { useTeamCommandFollowUp } from "./team-admin-queries";
import { teamCommandFailure } from "./team-command-failure";
import {
  errorNotice,
  TeamCommandNotice,
  versionConflictNotice,
  type TeamNotice,
} from "./team-command-notice";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  TeamDialog,
} from "./team-dialog";

/** The create body is exactly the team name; rename reuses its rules. */
const teamNameFormSchema = createTeamRequestSchema;
type TeamNameValues = z.input<typeof teamNameFormSchema>;

export type TeamNameDialogProps = {
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
} & ({ mode: "create" } | { mode: "rename"; team: OwnerTeamListItem });

/**
 * Create a team, or rename one at the version the dialog opened with. One
 * idempotency key per open dialog, reused by every retry in it; a duplicate
 * name shows under the field, a stale version as a conflict notice that
 * offers to save against the latest version.
 */
export function TeamNameDialog(props: TeamNameDialogProps) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [team, setTeam] = useState(props.mode === "rename" ? props.team : null);
  const [notice, setNotice] = useState<TeamNotice | null>(null);
  const createTeam = useCreateTeam();
  const renameTeam = useRenameTeam();
  const followUp = useTeamCommandFollowUp();
  const form = useForm<TeamNameValues>({
    resolver: zodResolver(teamNameFormSchema),
    defaultValues: { name: team?.name ?? "" },
  });
  const pending = createTeam.isPending || renameTeam.isPending;

  async function onSubmit(values: TeamNameValues) {
    setNotice(null);
    try {
      if (team === null) {
        const result = await createTeam.mutateAsync({ name: values.name, idempotencyKey });
        await followUp.committed();
        toast.success(`Team “${result.team.name}” created.`);
      } else {
        const result = await renameTeam.mutateAsync({
          teamId: team.id,
          name: values.name,
          expectedVersion: team.version,
          idempotencyKey,
        });
        await followUp.committed();
        toast.success(`Team renamed to “${result.team.name}”.`);
      }
      props.onClose();
    } catch (error) {
      await followUp.refused(error);
      const failure = teamCommandFailure(error, "name");
      switch (failure.kind) {
        case "field":
          form.setError("name", { message: failure.message }, { shouldFocus: true });
          break;
        case "version-conflict": {
          // Only a rename sends a version.
          const latest = team === null ? null : await followUp.reloadTeam(team);
          if (latest !== null) setTeam(latest);
          setNotice(
            versionConflictNotice(
              latest,
              `It is now named “${latest?.name ?? ""}”. Save again to rename the latest version, or cancel.`,
            ),
          );
          break;
        }
        case "message":
          setNotice(errorNotice(failure.message));
          break;
      }
    }
  }

  const isCreate = team === null;
  return (
    <TeamDialog
      title={isCreate ? "Create team" : "Rename team"}
      description={isCreate ? "Choose a unique name. Add members after the team exists." : `Current name: ${team.name}`}
      returnFocusRef={props.returnFocusRef}
      onClose={props.onClose}
    >
      <Form {...form}>
        <form noValidate onSubmit={form.handleSubmit(onSubmit)} className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Team name</FormLabel>
                  <FormControl>
                    <Input autoComplete="off" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            {notice ? <TeamCommandNotice notice={notice} /> : null}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending} className={DIALOG_BUTTON}>
                {isCreate ? (pending ? "Creating…" : "Create team") : pending ? "Saving…" : "Save name"}
              </Button>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </form>
      </Form>
    </TeamDialog>
  );
}
